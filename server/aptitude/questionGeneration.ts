import { interactive, measure, record, requestBudget } from './startTiming.ts';
import { adapters, providers as providerSlots, containsCredential, safeModel, penalize } from '../pdfLearning/providers.ts';
import { randomUUID } from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { APTITUDE_TOPIC_BY_ID } from '../../src/data/aptitudeSyllabus.ts';

export type Difficulty = 'easy' | 'medium' | 'hard' | 'mixed';
export interface PlannedQuestion { topicId: string; categoryId: string; difficulty: 'easy' | 'medium' | 'hard' }
export interface GenerationConfig {
  topicIds: string[];
  difficulty: Difficulty;
  questionCount: number;
  plan?: PlannedQuestion[];
  avoidQuestions?: string[];
  recentlyAttemptedQuestions?: string[];
}
export interface GeneratedQuestion {
  id: string; topicId: string; categoryId: string; difficulty: 'easy' | 'medium' | 'hard';
  question: string; options: [string, string, string, string]; correctOption: number; explanation: string; hint: string;
}
export interface AptitudeQuestionCandidate extends Omit<GeneratedQuestion, 'correctOption' | 'explanation'> {}
export interface QuestionSlot {
  topicId: string;
  categoryId: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionId?: string;
}
export interface QuestionSelection {
  slots: QuestionSlot[];
  bankQuestions: AptitudeQuestionCandidate[];
  generationPlan: PlannedQuestion[];
}
type GenerationStage = 'generation' | 'verification' | 'repair' | 'repair_verification' | 'replacement' | 'replacement_verification';
type AIProvider = string;
interface ProviderCredential { provider: AIProvider; key: string }
export class AptitudeGenerationError extends Error {
  constructor(
    public status: number,
    message: string,
    public readonly reason?: 'input_limit' | 'output_limit' | 'token_limit' | 'truncated_response' | 'invalid_json' | 'invalid_structure' | 'verification_failed',
    public readonly stage?: GenerationStage,
    public readonly verificationRule?: string,
    public readonly attemptedProviders?: AIProvider[],
  ) { super(message); }
}

const MODEL = 'gemini-3.8-flash';
const GROQ_MODEL = 'openai/gpt-oss-20b';
const NVIDIA_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const MAX_TOKENS = 8192;
const NVIDIA_BATCH_SIZE = 5;
const NVIDIA_MAX_OUTPUT_TOKENS = 8192;
const RETRY_DELAYS_MS = [300, 900] as const;
function trackFailure(key:string,response:Response){
  if([401,403,429].includes(response.status)||response.status>=500) {
    penalize(key,response.status,response.headers.get('retry-after'),true);
  }
}
const generationTokenBudget = (questionCount: number) => Math.min(MAX_TOKENS, Math.max(700, questionCount * 400));
const nvidiaGenerationTokenBudget = (questionCount: number) => Math.min(NVIDIA_MAX_OUTPUT_TOKENS, questionCount * 512);
const verificationTokenBudget = (questionCount: number) => Math.min(MAX_TOKENS, Math.max(350, questionCount * 180));
const difficultyAt = (config: GenerationConfig, index: number) =>
  config.difficulty === 'mixed' ? (['easy', 'medium', 'hard'] as const)[index % 3] : config.difficulty;

function buildContext(config: GenerationConfig) {
  return config.topicIds.map((id) => {
    const topic = APTITUDE_TOPIC_BY_ID.get(id);
    if (!topic) throw new AptitudeGenerationError(400, 'Select valid aptitude topics.');
    return { id, name: topic.name, categoryId: topic.categoryId, categoryName: topic.categoryName };
  });
}

export function buildQuestionPlan(config: GenerationConfig) {
  const topics = buildContext(config);
  if (!Number.isInteger(config.questionCount) || config.questionCount < 1 || config.questionCount > 60) {
    throw new AptitudeGenerationError(400, 'Choose between 1 and 60 questions.');
  }
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const plan = config.plan ?? Array.from({ length: config.questionCount }, (_, index) => {
    const topic = topics[index % topics.length];
    return { topicId: topic.id, categoryId: topic.categoryId, difficulty: difficultyAt(config, index) };
  });
  if (plan.length !== config.questionCount) throw new AptitudeGenerationError(400, 'The question plan does not match the requested question count.');
  return plan.map((item, index) => {
    const topic = topicById.get(item.topicId);
    if (!topic || topic.categoryId !== item.categoryId ||
        !['easy', 'medium', 'hard'].includes(item.difficulty) ||
        (config.difficulty !== 'mixed' && item.difficulty !== config.difficulty)) {
      throw new AptitudeGenerationError(400, 'The question plan contains a topic or difficulty outside the request.');
    }
    return { index, ...item };
  });
}

interface VerificationFinding {
  question: GeneratedQuestion;
  rule: string;
  detail: string;
  verifierCorrectOption?: number;
}

interface GenerationStats {
  generated: number;
  accepted: number;
  rejected: number;
  regenerated: number;
}

interface ValidatedDraftQuestion {
  question: GeneratedQuestion;
  planIndex: number;
}

interface DraftValidationResult {
  drafts: ValidatedDraftQuestion[];
  responseCount: number;
  rejectedCount: number;
}

interface VerifiedQuestionBatch {
  questions: GeneratedQuestion[];
  planIndexes: number[];
  rejectedCount: number;
  failureReasons: string[];
}

function generationPrompt(
  config: GenerationConfig,
  stage: 'generation' | 'repair' | 'replacement' = 'generation',
  targets: VerificationFinding[] = [],
): string {
  const plan = buildQuestionPlan(config);
  const planTopicIds = [...new Set(plan.map((item) => item.topicId))];
  const topics = buildContext({ ...config, topicIds: planTopicIds });
  const instruction = stage === 'repair'
    ? 'Correct only the supplied rejected questions. Keep each planned topic, category, and difficulty; fix the listed verification issue.'
    : stage === 'replacement'
      ? 'Create a new replacement only for each supplied rejected question. Keep its planned topic, category, and difficulty, and do not reuse its stem.'
      : 'Create original placement aptitude multiple-choice questions.';
  return [
    instruction + ' Return only one JSON object with a top-level "questions" array. Do not return a bare array or wrap the object in any other key.',
    'Each questions item must use these exact keys and types: topicId (string), categoryId (string), difficulty (easy|medium|hard), question (string), options (array of exactly four strings), correctOption (integer index 0-3), explanation (string), hint (string).',
    'If fewer questions can be completed within the response, include complete questions for the earliest plan entries in order; do not skip an entry.',
    'Use exactly the requested plan entries, including each topicId, categoryId and difficulty. No outside topic.',
    'Each item needs a clear standalone question, exactly four distinct plausible options, one correctOption index (0 to 3), a concise but useful worked explanation, and a short hint.',
    'Independently calculate numerical answers before choosing the correct option. Ensure the explanation agrees with the correct option. Generate fresh questions with varied wording, scenarios, values, and solution approaches; do not make a trivial number-only change to an earlier question.',
    'For Data Interpretation, include every value, unit, and assumption needed to solve the question in its own statement; do not rely on an unseen chart or table.',
    ...(targets.length ? ['Rejected questions and verification findings: ' + JSON.stringify(targets.map(({ question, rule, detail, verifierCorrectOption }) => ({
      topicId: question.topicId,
      categoryId: question.categoryId,
      difficulty: question.difficulty,
      question: question.question,
      options: question.options,
      correctOption: question.correctOption,
      explanation: question.explanation,
      failedRule: rule,
      verifierCorrectOption,
      verifierReason: detail,
    })))] : []),
    'Keep options and explanations concise; do not include Markdown fences.',
    'Plan: ' + JSON.stringify(plan),
    'Topic catalog: ' + JSON.stringify(topics),
    'Recently attempted question stems (do not repeat or trivially rephrase): ' +
      JSON.stringify((config.recentlyAttemptedQuestions || []).slice(0, 20).map((question) => question.slice(0, 240))),
  ].join('\n\n');
}

function nvidiaQuestionPrompt(
  config: GenerationConfig,
  stage: 'generation' | 'repair' | 'replacement',
  targets: VerificationFinding[] = [],
): string {
  const plan = buildQuestionPlan(config);
  const recentlyAttemptedQuestions = config.recentlyAttemptedQuestions || [];
  const assignments = plan.map(({ topicId, categoryId, difficulty }) => {
    const topic = APTITUDE_TOPIC_BY_ID.get(topicId);
    if (!topic) throw new AptitudeGenerationError(400, 'Select valid aptitude topics.');
    return {
      topic: topic.name,
      topicId,
      categoryId,
      difficulty,
    };
  });
  const instruction = stage === 'repair'
    ? 'Repair the listed rejected question(s), keeping their assigned topic and difficulty.'
    : stage === 'replacement'
      ? 'Generate replacement question(s) for the listed rejected question(s), keeping their assigned topic and difficulty.'
      : 'Generate original aptitude question(s), one for each assignment in order.';
  return [
    `${instruction} Generate exactly ${plan.length} question(s).`,
    `Assignments: ${JSON.stringify(assignments)}`,
    'Return only a JSON object shaped as {"questions":[{"topicId":"string","categoryId":"string","difficulty":"easy|medium|hard","question":"string","options":["string","string","string","string"],"correctOption":0,"explanation":"string","hint":"string"}]}.',
    'Each question must be clear and standalone, with exactly four distinct plausible options, one correct option index from 0 to 3, a meaningful worked explanation, and a useful hint.',
    'Generate fresh questions with varied wording, scenarios, values, and solution approaches; do not make a trivial number-only change to an earlier question.',
    ...(plan.some(({ categoryId }) => categoryId === 'data-interpretation')
      ? ['For Data Interpretation, state every value and assumption needed to solve the question.']
      : []),
    ...(recentlyAttemptedQuestions.length
      ? [`Recently attempted question stems (do not repeat or trivially rephrase): ${JSON.stringify(
        recentlyAttemptedQuestions.slice(0, 20).map((question) => question.slice(0, 240)),
      )}`]
      : []),
    ...(targets.length ? [`Rejected questions and failure rules: ${JSON.stringify(targets.map(({ question, rule, detail }) => ({
      topicId: question.topicId,
      difficulty: question.difficulty,
      question: question.question,
      options: question.options,
      correctOption: question.correctOption,
      explanation: question.explanation,
      failureRule: rule,
      failureReason: safeDiagnostic(detail),
    })))}`] : []),
  ].join('\n');
}

const questionSchema = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          topicId: { type: Type.STRING },
          categoryId: { type: Type.STRING },
          difficulty: { type: Type.STRING, enum: ['easy', 'medium', 'hard'] },
          question: { type: Type.STRING },
          options: { type: Type.ARRAY, items: { type: Type.STRING } },
          correctOption: { type: Type.INTEGER },
          explanation: { type: Type.STRING },
          hint: { type: Type.STRING },
        },
        required: ['topicId', 'categoryId', 'difficulty', 'question', 'options', 'correctOption', 'explanation', 'hint'],
      },
    },
  },
  required: ['questions'],
};

const groqQuestionSchema = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          topicId: { type: 'string' }, categoryId: { type: 'string' },
          difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
          question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } },
          correctOption: { type: 'integer' }, explanation: { type: 'string' }, hint: { type: 'string' },
        },
        required: ['topicId', 'categoryId', 'difficulty', 'question', 'options', 'correctOption', 'explanation', 'hint'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
};

function parseJson(text: string | undefined): unknown {
  if (!text?.trim()) throw new AptitudeGenerationError(502, 'The AI provider returned an empty question set. Please retry.', 'invalid_structure');
  const source = text.trim().replace(/^\uFEFF/, '');
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1]?.trim();
  for (const candidate of [fenced, source]) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch { /* Try extracting the JSON object below. */ }

    let start = candidate.indexOf('{');
    while (start >= 0) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < candidate.length; index++) {
        const character = candidate[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
          continue;
        }
        if (character === '"') inString = true;
        else if (character === '{') depth++;
        else if (character === '}' && --depth === 0) {
          try { return JSON.parse(candidate.slice(start, index + 1)); } catch { break; }
        }
      }
      start = candidate.indexOf('{', start + 1);
    }
  }
  throw new AptitudeGenerationError(502, 'The AI provider returned an invalid question format. Please retry.', 'invalid_json');
}

function normalizedQuestion(question: string): string {
  return question.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function isDuplicateQuestion(question: string, previousQuestions: string[]): boolean {
  const normalized = normalizedQuestion(question);
  const tokens = new Set(normalized.split(' ').filter((token) => token.length > 2));
  return previousQuestions.some((previous) => {
    const previousNormalized = normalizedQuestion(previous);
    if (normalized === previousNormalized) return true;
    const previousTokens = new Set(previousNormalized.split(' ').filter((token) => token.length > 2));
    const overlap = Array.from(tokens).filter((token) => previousTokens.has(token)).length;
    const union = new Set([...tokens, ...previousTokens]).size;
    return union > 0 && overlap / union >= 0.82;
  });
}

function numericOption(text: string): number | undefined {
  const match = /^([+-]?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+))?$/.exec(text.trim());
  if (!match || match[2] === '0') return;
  const value = Number(match[1]) / Number(match[2] ?? 1);
  if (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
}

// Apply exact checks only to self-contained arithmetic prompts with numeric choices.
export function arithmeticMismatch(item: Pick<GeneratedQuestion, 'question' | 'options' | 'correctOption'>) {
  const parts = /^(?:what is |calculate |evaluate |find )?(\d{1,7})\s*(% of|[+*\u00d7\u00f7\u2212/-])\s*(\d{1,7})\s*[?.]?$/i.exec(item.question.trim());
  if (!parts) return false;
  const a = Number(parts[1]), b = Number(parts[3]);
  const op = parts[2].toLowerCase();
  const expected = op === '% of' ? a*b/100 : op === '+' ? a+b : /[-\u2212]/.test(op) ? a-b :
    /[*\u00d7]/.test(op) ? a*b : a/b;
  const choices = item.options.map(numericOption);
  if (choices.includes(undefined)) return false;
  return choices[item.correctOption] !== expected || choices.filter(n => n === expected).length !== 1;
}

function validateQuestionDrafts(
  value: unknown,
  config: GenerationConfig,
  allowPartial: boolean,
): DraftValidationResult {
  const raw = Array.isArray(value)
    ? value
    : isRecord(value) ? value.questions : undefined;
  if (!Array.isArray(raw) || (allowPartial ? raw.length > config.questionCount : raw.length !== config.questionCount)) {
    throw new AptitudeGenerationError(502, 'The AI provider did not return the requested number of questions. Please retry.', 'invalid_structure');
  }
  const plan = buildQuestionPlan(config);
  const seenQuestions = [...(config.avoidQuestions || [])];
  const drafts: ValidatedDraftQuestion[] = [];
  let rejectedCount = 0;
  for (const [index, candidate] of raw.entries()) {
    try {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new AptitudeGenerationError(502, 'The AI provider returned an invalid question. Please retry.', 'invalid_structure');
      const q = candidate as Record<string, unknown>;
      const expected = plan[index];
      if (q.topicId !== expected.topicId || q.categoryId !== expected.categoryId || q.difficulty !== expected.difficulty) throw new AptitudeGenerationError(502, 'The AI provider returned a question outside the selected topics or difficulty. Please retry.', 'invalid_structure');
      if (typeof q.question !== 'string' || q.question.trim().length < 8 || q.question.length > 2000) throw new AptitudeGenerationError(502, 'The AI provider returned an invalid question statement. Please retry.', 'invalid_structure');
      if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 300)) throw new AptitudeGenerationError(502, 'The AI provider returned invalid answer options. Please retry.', 'invalid_structure');
      const options = q.options as string[];
      if (new Set(options.map((option) => numericOption(option) ?? option.trim().toLocaleLowerCase())).size !== 4) throw new AptitudeGenerationError(502, 'The AI provider returned duplicate answer options. Please retry.', 'invalid_structure');
      if (!Number.isInteger(q.correctOption) || Number(q.correctOption) < 0 || Number(q.correctOption) > 3) throw new AptitudeGenerationError(502, 'The AI provider returned an invalid answer key. Please retry.', 'invalid_structure');
      if (typeof q.explanation !== 'string' || q.explanation.trim().length < 30 || q.explanation.length > 1500) throw new AptitudeGenerationError(502, 'The AI provider returned an invalid explanation. Please retry.', 'invalid_structure');
      if (typeof q.hint !== 'string' || q.hint.trim().length < 5 || q.hint.length > 500) throw new AptitudeGenerationError(502, 'The AI provider returned an invalid hint. Please retry.', 'invalid_structure');
      if (isDuplicateQuestion(q.question, seenQuestions)) throw new AptitudeGenerationError(502, 'The AI provider returned duplicate or very similar questions. Please retry.', 'invalid_structure');
      seenQuestions.push(q.question);
      drafts.push({
        planIndex: index,
        question: {
          id: randomUUID(), topicId: expected.topicId, categoryId: expected.categoryId,
          difficulty: q.difficulty as GeneratedQuestion['difficulty'],
          question: q.question.trim(), options: options.map((option) => option.trim()) as GeneratedQuestion['options'],
          correctOption: Number(q.correctOption), explanation: q.explanation.trim(), hint: q.hint.trim(),
        },
      });
    } catch (error) {
      if (!allowPartial || !(error instanceof AptitudeGenerationError)) throw error;
      rejectedCount++;
    }
  }
  return { drafts, responseCount: raw.length, rejectedCount };
}

export function validateGeneratedQuestions(value: unknown, config: GenerationConfig): GeneratedQuestion[] {
  return validateQuestionDrafts(value, config, false).drafts.map(({ question }) => question);
}

function describeQuestionPayload(value: unknown): string {
  if (Array.isArray(value)) return `array(length=${value.length})`;
  if (!isRecord(value)) return typeof value;
  const keys = Object.keys(value).slice(0, 12);
  const questions = value.questions;
  const questionsShape = Array.isArray(questions) ? `array(length=${questions.length})` : typeof questions;
  return `object(keys=${keys.join(',')},questions=${questionsShape})`;
}

const verificationSchema = {
  type: Type.OBJECT,
  properties: {
    checks: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: {
      id: { type: Type.STRING }, correctOption: { type: Type.INTEGER },
      answerIsCorrect: { type: Type.BOOLEAN }, explanationIsConsistent: { type: Type.BOOLEAN },
      reason: { type: Type.STRING },
    }, required: ['id', 'correctOption', 'answerIsCorrect', 'explanationIsConsistent', 'reason'] } },
  },
  required: ['checks'],
};
const groqVerificationSchema = {
  type: 'object', properties: { checks: { type: 'array', items: { type: 'object',
    properties: { id: { type: 'string' }, correctOption: { type: 'integer' }, answerIsCorrect: { type: 'boolean' }, explanationIsConsistent: { type: 'boolean' }, reason: { type: 'string' } },
    required: ['id', 'correctOption', 'answerIsCorrect', 'explanationIsConsistent', 'reason'], additionalProperties: false,
  } } }, required: ['checks'], additionalProperties: false,
};

function verificationPrompt(questions: GeneratedQuestion[]): string {
  const verificationItems = questions.map(({ id, question, options, explanation, topicId, difficulty }) => ({ id, question, options, explanation, topicId, difficulty }));
  return 'Independently solve every aptitude question using only its question and four options. Do not trust a hidden answer key (none is provided). Return exactly one check for each id, in any order, with the index of the mathematically/logically correct option, answerIsCorrect=true only if the question has exactly one defensible correct choice and matches the specified topic and difficulty, explanationIsConsistent=true only if the explanation shows the steps supporting that choice, and a concise reason for any failed check. If uncertain, mark false. Items: ' + JSON.stringify(verificationItems);
}

function errorStatus(error: unknown): number | null {
  let current = error as { status?: unknown; statusCode?: unknown; cause?: unknown } | null;
  for (let i=0; current && i<5; i++, current=current.cause as typeof current) {
    const status = Number(current.status ?? current.statusCode);
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
  }
  return null;
}
function isTransientProviderError(error: unknown): boolean {
  if (error instanceof AptitudeGenerationError && error.reason) return false;
  const status = errorStatus(error);
  if (status !== null) return [500, 502, 503, 504].includes(status);
  let current = error as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown } | null;
  for (let i = 0; current && i < 5; i++, current = current.cause as typeof current) {
    const details = `${String(current.name || '')} ${String(current.code || '')} ${String(current.message || '')}`;
    if (/AbortError|TimeoutError|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|UND_ERR|timed?\s*out|network error/i.test(details)) return true;
  }
  return false;
}
function safeFailure(error: unknown): string {
  return error instanceof AptitudeGenerationError
    ? error.message
    : error instanceof Error ? error.name : 'Unknown provider error';
}
function safeFailureDetails(error: unknown): string {
  const status = errorStatus(error);
  return `${safeFailure(error)}${status ? ` (HTTP ${status})` : ''}`;
}
function providerModel(provider: AIProvider): string {
  if(!['NVIDIA','Gemini','Groq'].includes(provider)) return adapters[provider].model;
  const override = process.env[provider.toUpperCase() + '_MODEL']?.trim();
  if (override && safeModel(override) === override) return override;
  return provider === 'Gemini' ? MODEL : provider === 'Groq' ? GROQ_MODEL : NVIDIA_MODEL;
}
function safeProviderDiagnostic(value: unknown): string {
  if (typeof value === 'string' && containsCredential(value)) return '[REDACTED]';
  if (typeof value !== 'string') return '';
  return value
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\b(?:gsk|sk|nvapi)-[0-9A-Za-z_-]{12,}\b/gi, '[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 240);
}
function classifyNvidiaTokenLimit(status: number, message: string): 'input_limit' | 'output_limit' | 'token_limit' | undefined {
  if (![400, 413, 422].includes(status)) return undefined;
  if (status === 413 || /(?:input|prompt|context).{0,40}(?:too long|too large|token|length|limit|window|exceed)|(?:maximum|max).{0,30}(?:context|prompt|input)/i.test(message)) {
    return 'input_limit';
  }
  if (/(?:output|completion).{0,40}(?:token|length|limit|maximum|max|exceed)|(?:max_tokens|max tokens)/i.test(message)) {
    return 'output_limit';
  }
  if (/token|tokens/i.test(message)) return 'token_limit';
  return undefined;
}
function logProviderRequest(
  provider: AIProvider,
  stage: GenerationStage,
  prompt: string,
  requestedBatchSize: number,
  outputTokenLimit: number,
  providerSettings: Record<string, number> = {},
): void {
  console.info('[aptitude] AI provider request', {
    provider, model: providerModel(provider), stage, requestedBatchSize,
    outputTokenLimit, promptCharacters: prompt.length, ...providerSettings,
  });
}
function isTransientGeminiError(error: unknown): boolean {
  if (error instanceof AptitudeGenerationError) return false;
  const status = errorStatus(error);
  if (status !== null) return [500, 502, 503, 504].includes(status);
  let current = error as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown } | null;
  for (let i = 0; current && i < 5; i++, current = current.cause as typeof current) {
    const details = `${String(current.name || '')} ${String(current.code || '')} ${String(current.message || '')}`;
    if (/AbortError|TimeoutError|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|UND_ERR|timed?\s*out|network error/i.test(details)) return true;
  }
  return false;
}

async function geminiJson(
  apiKey: string,
  prompt: string,
  schema: typeof questionSchema | typeof verificationSchema,
  tokens: number,
  stage: GenerationStage,
  requestedBatchSize: number,
): Promise<unknown> {
  const rateLimitInfo: { retryAfter: string | null; headers: Record<string, string> } = { retryAfter: null, headers: {} };
  const captureRateLimitHeaders: typeof fetch = async (input, init) => {
    const limit=AbortSignal.timeout(requestBudget());
    const signal=init?.signal?AbortSignal.any([limit,init.signal]):limit;
    const response = await fetch(input, {...init,signal,redirect:'error'});
    trackFailure(apiKey,response);
    if (response.status === 429) {
      rateLimitInfo.retryAfter = response.headers.get('retry-after')?.slice(0, 80) || null;
      for (const name of ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
        const value = response.headers.get(name);
        if (value) rateLimitInfo.headers[name] = value.slice(0, 80);
      }
    }
    return response;
  };
  logProviderRequest('Gemini', stage, prompt, requestedBatchSize, tokens);
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: requestBudget(),
      retryOptions: { attempts: 1 },
      fetch: captureRateLimitHeaders,
    },
  });
  let response: Awaited<ReturnType<typeof ai.models.generateContent>> | undefined;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      response = await ai.models.generateContent({
        model: providerModel('Gemini'), contents: prompt,
        config: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: tokens },
      });
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (errorStatus(error) === 429) {
        console.warn('[aptitude] Gemini rate limited; falling back without retry', {
          provider: 'Gemini', model: providerModel('Gemini'), stage, requestedBatchSize,
          outputTokenLimit: tokens, retryAfter: rateLimitInfo.retryAfter,
          rateLimitHeaders: rateLimitInfo.headers,
          providerError: safeProviderDiagnostic(message),
        });
        throw error;
      }
      if (/context.{0,30}(?:limit|length|window)|(?:input|prompt|request).{0,30}(?:too long|too large)|too many tokens/i.test(message)) {
        throw new AptitudeGenerationError(502, 'The AI request exceeded its token limit. Retrying with a smaller question batch.', 'output_limit', stage);
      }
      if (interactive() || attempt === RETRY_DELAYS_MS.length || !isTransientGeminiError(error)) {
        console.error('[aptitude] Gemini request failed', {
          provider: 'Gemini', model: providerModel('Gemini'), stage, requestedBatchSize,
          outputTokenLimit: tokens, httpStatus: errorStatus(error),
          attempts: attempt + 1, reason: safeFailure(error),
          providerError: safeProviderDiagnostic(message),
        });
        throw error;
      }
      console.warn('[aptitude] Retrying transient Gemini request', {
        provider: 'Gemini', model: providerModel('Gemini'), stage, requestedBatchSize,
        outputTokenLimit: tokens, httpStatus: errorStatus(error),
        retry: attempt + 1, maxRetries: RETRY_DELAYS_MS.length,
        providerError: safeProviderDiagnostic(message),
      });
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
  if (!response) throw new AptitudeGenerationError(503, 'Gemini did not return a response.');
  if (String(response.candidates?.[0]?.finishReason) === 'MAX_TOKENS') {
    throw new AptitudeGenerationError(502, 'The AI response exceeded its token limit. Retrying with a smaller question batch.', 'output_limit', stage);
  }
  return parseJson(response.text);
}

async function groqJson(
  apiKey: string,
  prompt: string,
  schema: typeof groqQuestionSchema | typeof groqVerificationSchema,
  tokens: number,
  stage: GenerationStage,
  requestedBatchSize: number,
): Promise<unknown> {
  logProviderRequest('Groq', stage, prompt, requestedBatchSize, tokens);
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestBudget());
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', redirect:'error', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: providerModel('Groq'), ...(providerModel('Groq') === GROQ_MODEL ? { reasoning_effort: 'low' } : {}), max_completion_tokens: Math.min(MAX_TOKENS, tokens),
          messages: [
            { role: 'system', content: 'Return only one JSON object conforming exactly to the requested schema. Follow every question/topic/difficulty requirement. Never add text or Markdown outside JSON.' },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'aptitude_response', strict: true, schema } },
        }),
      });
      trackFailure(apiKey,response);
      const responseBody = await response.text().catch(() => '');
      type GroqResponsePayload = {
        choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
        error?: { message?: string; code?: string; type?: string; param?: string };
      };
      let payload: GroqResponsePayload | null = null;
      try {
        const parsed: unknown = JSON.parse(responseBody);
        if (isRecord(parsed)) payload = parsed as GroqResponsePayload;
      } catch { /* Use bounded raw diagnostics below. */ }
      if (!response.ok) {
        const providerMessage = safeProviderDiagnostic(payload?.error?.message || responseBody);
        console.error('[aptitude] Groq provider returned an HTTP error', {
          provider: 'Groq', model: providerModel('Groq'), stage, requestedBatchSize,
          outputTokenLimit: tokens, httpStatus: response.status,
          providerCode: safeProviderDiagnostic(payload?.error?.code),
          providerType: safeProviderDiagnostic(payload?.error?.type),
          providerParameter: safeProviderDiagnostic(payload?.error?.param),
          providerMessage,
          retryAfter: response.headers.get('retry-after')?.slice(0, 80) || null,
        });
        if (response.status === 413 || (response.status === 400 && /context.{0,30}(?:limit|length|window)|(?:input|prompt|request).{0,30}(?:too long|too large)|too many tokens/i.test(providerMessage))) {
          throw new AptitudeGenerationError(502, 'The AI request exceeded its token limit. Retrying with a smaller question batch.', 'output_limit', stage);
        }
        throw new AptitudeGenerationError(response.status,
          response.status === 400
            ? 'Groq rejected the request (HTTP 400); see the sanitized server diagnostic.'
            : response.status === 401 || response.status === 403
              ? 'Groq authentication or project access failed. Check the server configuration.'
              : `Groq request failed (HTTP ${response.status}).`);
      }
      if (payload?.choices?.[0]?.finish_reason === 'length') {
        throw new AptitudeGenerationError(502, 'The AI response exceeded its token limit. Retrying with a smaller question batch.', 'output_limit', stage);
      }
      const text = payload?.choices?.[0]?.message?.content;
      return parseJson(typeof text === 'string' ? text : undefined);
    } catch (error) {
      if (error instanceof AptitudeGenerationError && error.reason === 'output_limit') throw error;
      if (!interactive() && !controller.signal.aborted && attempt < RETRY_DELAYS_MS.length && isTransientProviderError(error)) {
        console.warn('[aptitude] Retrying transient Groq request', {
          provider: 'Groq', model: providerModel('Groq'), stage, requestedBatchSize,
          outputTokenLimit: tokens, httpStatus: errorStatus(error),
          retry: attempt + 1, maxRetries: RETRY_DELAYS_MS.length,
        });
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        continue;
      }
      console.error('[aptitude] Groq request failed', {
        provider: 'Groq', model: providerModel('Groq'), stage, requestedBatchSize,
        outputTokenLimit: tokens, httpStatus: errorStatus(error),
        attempts: attempt + 1, reason: safeFailure(error),
      });
      if (error instanceof AptitudeGenerationError) throw error;
      throw new AptitudeGenerationError(503, 'Groq request failed or timed out.');
    } finally { clearTimeout(timer); }
  }
  throw new AptitudeGenerationError(503, 'Groq did not return a response.');
}

async function nvidiaJson(
  apiKey: string,
  prompt: string,
  tokens: number,
  stage: GenerationStage,
  requestedBatchSize: number,
): Promise<unknown> {
  const model = providerModel('NVIDIA');
  const reasoningBudget = Math.min(128, Math.max(64, Math.floor(tokens / 8)));
  logProviderRequest('NVIDIA', stage, prompt, requestedBatchSize, tokens, { reasoningBudget });
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestBudget());
    try {
      const response = await fetch(NVIDIA_ENDPOINT, {
        method: 'POST', redirect:'error',
        signal: controller.signal,
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: 'Return only one JSON object. Follow every question, topic, difficulty, and verification requirement. Never add text or Markdown outside JSON.' },
            { role: 'user', content: prompt },
          ],
          max_tokens: Math.min(NVIDIA_MAX_OUTPUT_TOKENS, tokens),
          reasoning_budget: reasoningBudget,
          stream: false,
        }),
      });
      trackFailure(apiKey,response);
      const responseBody = await response.text().catch(() => '');
      type NvidiaResponsePayload = {
        choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
        error?: { message?: string; detail?: string };
        detail?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      let payload: NvidiaResponsePayload | null = null;
      try {
        const parsed: unknown = JSON.parse(responseBody);
        if (isRecord(parsed)) payload = parsed as NvidiaResponsePayload;
      } catch { /* Use bounded raw diagnostics below. */ }
      if (!response.ok) {
        const providerMessage = safeProviderDiagnostic(payload?.error?.message || payload?.error?.detail || payload?.detail || responseBody);
        const limitReason = classifyNvidiaTokenLimit(response.status, providerMessage);
        console.error('[aptitude] NVIDIA provider returned an HTTP error', {
          provider: 'NVIDIA', model, stage, requestedBatchSize,
          outputTokenLimit: tokens, promptCharacters: prompt.length,
          httpStatus: response.status, tokenLimitClassification: limitReason || 'not-a-token-limit',
          providerMessage,
          retryAfter: response.headers.get('retry-after')?.slice(0, 80) || null,
        });
        if (limitReason) {
          throw new AptitudeGenerationError(
            502,
            limitReason === 'input_limit'
              ? 'The NVIDIA input prompt exceeded its token limit. Retrying with a smaller question batch.'
              : limitReason === 'output_limit'
                ? 'The NVIDIA output exceeded its token limit. Retrying with a smaller question batch.'
                : 'The NVIDIA request exceeded a token limit. Retrying with a smaller question batch.',
            limitReason,
            stage,
          );
        }
        throw new AptitudeGenerationError(response.status, 'NVIDIA NIM could not generate a response.');
      }
      const finishReason = payload?.choices?.[0]?.finish_reason;
      const completionTokens = payload?.usage?.completion_tokens;
      if (finishReason === 'length' || finishReason === 'max_tokens' ||
          (completionTokens !== undefined && completionTokens >= tokens)) {
        console.warn('[aptitude] NVIDIA response reached its output-token limit', {
          provider: 'NVIDIA', model, stage, requestedBatchSize,
          outputTokenLimit: tokens, promptCharacters: prompt.length,
          promptTokens: payload?.usage?.prompt_tokens, completionTokens, finishReason,
        });
        throw new AptitudeGenerationError(502, 'The NVIDIA output exceeded its token limit. Retrying with a smaller question batch.', 'output_limit', stage);
      }
      const text = payload?.choices?.[0]?.message?.content;
      try {
        const parsed = parseJson(typeof text === 'string' ? text : undefined);
        console.info('[aptitude] NVIDIA response token usage', {
          provider: 'NVIDIA', model, stage, requestedBatchSize,
          promptTokens: payload?.usage?.prompt_tokens,
          completionTokens,
          totalTokens: payload?.usage?.total_tokens,
          outputTokenLimit: tokens,
        });
        return parsed;
      } catch (error) {
        if (error instanceof AptitudeGenerationError && error.reason === 'invalid_json' &&
            completionTokens !== undefined && completionTokens >= tokens) {
          console.warn('[aptitude] NVIDIA JSON response appears truncated at its output-token limit', {
            provider: 'NVIDIA', model, stage, requestedBatchSize,
            outputTokenLimit: tokens, promptCharacters: prompt.length,
            promptTokens: payload?.usage?.prompt_tokens, completionTokens, finishReason,
          });
          throw new AptitudeGenerationError(502, 'The NVIDIA response was truncated at its token limit. Retrying with a smaller question batch.', 'truncated_response', stage);
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof AptitudeGenerationError && ['input_limit', 'output_limit', 'token_limit', 'truncated_response'].includes(error.reason || '')) throw error;
      if (!interactive() && !controller.signal.aborted && attempt < RETRY_DELAYS_MS.length && isTransientProviderError(error)) {
        console.warn('[aptitude] Retrying transient NVIDIA request', {
          provider: 'NVIDIA', model, stage, requestedBatchSize,
          outputTokenLimit: tokens, httpStatus: errorStatus(error),
          retry: attempt + 1, maxRetries: RETRY_DELAYS_MS.length,
        });
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        continue;
      }
      console.error('[aptitude] NVIDIA request failed', {
        provider: 'NVIDIA', model, stage, requestedBatchSize,
        outputTokenLimit: tokens, httpStatus: errorStatus(error),
        attempts: attempt + 1, reason: safeFailure(error),
      });
      if (error instanceof AptitudeGenerationError) throw error;
      throw new AptitudeGenerationError(503, 'NVIDIA NIM request failed or timed out.');
    } finally { clearTimeout(timer); }
  }
  throw new AptitudeGenerationError(503, 'NVIDIA NIM did not return a response.');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function safeDiagnostic(value: unknown): string {
  return safeProviderDiagnostic(value).slice(0, 200);
}

function logStageFailure(
  provider: AIProvider,
  stage: GenerationStage,
  error: unknown,
  stats: GenerationStats,
  questionIds: string[] = [],
): void {
  console.error('[aptitude] AI question stage failed', {
    provider,
    httpStatus: errorStatus(error) ?? (error instanceof AptitudeGenerationError ? error.status : null),
    stage,
    reason: safeFailure(error),
    verificationRule: error instanceof AptitudeGenerationError ? error.verificationRule : undefined,
    questionIds,
    ...stats,
  });
}

function logVerificationFindings(
  provider: AIProvider,
  stage: GenerationStage,
  findings: VerificationFinding[],
  stats: GenerationStats,
): void {
  for (const finding of findings) {
    console.warn('[aptitude] Aptitude verification rejected question', {
      provider,
      httpStatus: 502,
      stage,
      questionId: finding.question.id,
      rule: finding.rule,
      verifierReason: safeDiagnostic(finding.detail),
      ...stats,
    });
  }
}

// Only registry-owned HTTPS endpoints with a compatible wire format are eligible.
async function registeredChat(provider:string,key:string,prompt:string,tokens:number) {
  const adapter=adapters[provider];
  if(!adapter || adapter.wire!=='chat' || !adapter.endpoint.startsWith('https://')) throw new Error('Incompatible provider');
  const response=await fetch(adapter.endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(requestBudget()),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model:providerModel(provider),messages:[{role:'user',content:prompt}],
      response_format:{type:'json_object'},max_tokens:tokens,stream:false}),
  });
  trackFailure(key,response);
  if(!response.ok)throw new AptitudeGenerationError(response.status,'Question provider unavailable.');
  return parseJson((await response.json())?.choices?.[0]?.message?.content);
}

async function generateDraftQuestions(
  provider: AIProvider,
  key: string,
  config: GenerationConfig,
  stage: 'generation' | 'repair' | 'replacement',
  stats: GenerationStats,
  targets: VerificationFinding[] = [],
  allowPartial = false,
): Promise<ValidatedDraftQuestion[]> {
  const plan = buildQuestionPlan(config).map(({ topicId, categoryId, difficulty }) => ({ topicId, categoryId, difficulty }));
  const prompt = provider === 'NVIDIA'
    ? nvidiaQuestionPrompt(config, stage, targets)
    : generationPrompt(config, stage, targets);
  const tokens = provider === 'NVIDIA'
    ? nvidiaGenerationTokenBudget(config.questionCount)
    : generationTokenBudget(config.questionCount);
  let draft: unknown;
  let responseReceived = false;
  try {
    draft = await measure('provider',provider === 'Gemini'
      ? geminiJson(key, prompt, questionSchema, tokens, stage, config.questionCount)
      : provider === 'Groq'
        ? groqJson(key, prompt, groqQuestionSchema, tokens, stage, config.questionCount)
        : provider==='NVIDIA' ? nvidiaJson(key, prompt, tokens, stage, config.questionCount)
        : registeredChat(provider,key,prompt,tokens));
    responseReceived = true;
    const checking=performance.now();
    const validation = validateQuestionDrafts(draft, config, allowPartial);
    record('validation',checking);
    console.info('[aptitude] Provider question response parsed', {
      provider, model: providerModel(provider), stage,
      requestedBatchSize: config.questionCount, providerReturnedCount: validation.responseCount,
      validQuestionCount: validation.drafts.length, rejectedQuestionCount: validation.rejectedCount,
      outputTokenLimit: tokens,
    });
    stats.generated += validation.drafts.length;
    stats.rejected += validation.rejectedCount;
    if (stage !== 'generation') stats.regenerated += validation.drafts.length;
    return validation.drafts;
  } catch (error) {
    if (provider === 'NVIDIA' && responseReceived) {
      console.warn('[aptitude] NVIDIA response failed question-set validation', {
        provider, model: providerModel(provider), stage,
        requestedBatchSize: config.questionCount, outputTokenLimit: tokens,
        payloadShape: describeQuestionPayload(draft), validationError: safeFailure(error),
        generated: stats.generated, accepted: stats.accepted,
        rejected: stats.rejected, regenerated: stats.regenerated,
      });
    }
    if (provider === 'NVIDIA' ||
        !(error instanceof AptitudeGenerationError) ||
        !['input_limit', 'output_limit', 'token_limit', 'truncated_response'].includes(error.reason || '') ||
        plan.length < 2) throw error;
    const midpoint = Math.ceil(plan.length / 2);
    const firstCount = midpoint;
    const secondCount = plan.length - midpoint;
    console.warn('[aptitude] Splitting token-limited question batch', {
      provider, model: providerModel(provider), stage, requestedBatchSize: plan.length,
      outputTokenLimit: tokens, retry: 1,
      reducedBatchSizes: [firstCount, secondCount],
      reducedOutputTokenLimits: [generationTokenBudget(firstCount), generationTokenBudget(secondCount)],
      ...stats,
    });
    const firstConfig = { ...config, questionCount: midpoint, plan: plan.slice(0, midpoint) };
    const secondConfig = { ...config, questionCount: plan.length - midpoint, plan: plan.slice(midpoint) };
    const first = await generateDraftQuestions(provider, key, firstConfig, stage, stats, targets.slice(0, midpoint));
    const second = await generateDraftQuestions(provider, key, secondConfig, stage, stats, targets.slice(midpoint));
    return [
      ...first,
      ...second.map((draft) => ({ ...draft, planIndex: draft.planIndex + midpoint })),
    ];
  }
}

async function verifyQuestionBatch(
  provider: AIProvider,
  key: string,
  questions: GeneratedQuestion[],
  stage: GenerationStage,
): Promise<VerificationFinding[]> {
  const reviewPrompt = verificationPrompt(questions);
  const reviewTokens = verificationTokenBudget(questions.length);
  try {
    const review = await measure('verification',provider === 'Gemini'
      ? geminiJson(key, reviewPrompt, verificationSchema, reviewTokens, stage, questions.length)
      : provider === 'Groq'
        ? groqJson(key, reviewPrompt, groqVerificationSchema, reviewTokens, stage, questions.length)
        : provider==='NVIDIA' ? nvidiaJson(key, reviewPrompt, reviewTokens, stage, questions.length)
        : registeredChat(provider,key,reviewPrompt,reviewTokens));
    const checks = (review as { checks?: unknown })?.checks;
    if (!Array.isArray(checks)) {
      throw new AptitudeGenerationError(502, 'The independent verifier returned an invalid check set.', 'verification_failed', stage, 'invalid_check_set');
    }

    const expectedIds = new Set(questions.map((question) => question.id));
    const checksById = new Map<string, Record<string, unknown>>();
    const duplicateIds = new Set<string>();
    for (const value of checks) {
      if (!isRecord(value) || typeof value.id !== 'string') continue;
      if (!expectedIds.has(value.id)) {
        throw new AptitudeGenerationError(502, 'The independent verifier returned an unknown question id.', 'verification_failed', stage, 'unknown_question_id');
      }
      if (checksById.has(value.id)) duplicateIds.add(value.id);
      else checksById.set(value.id, value);
    }

    return questions.flatMap((question): VerificationFinding[] => {
      const check = checksById.get(question.id);
      let rule: string | undefined;
      if (duplicateIds.has(question.id)) rule = 'duplicate_check';
      else if (!check) rule = 'missing_check';
      else if (!Number.isInteger(check.correctOption) || Number(check.correctOption) < 0 || Number(check.correctOption) > 3) rule = 'invalid_correct_option';
      else if (check.correctOption !== question.correctOption) rule = 'correct_option_mismatch';
      else if (check.answerIsCorrect !== true) rule = 'answer_not_correct';
      else if (check.explanationIsConsistent !== true) rule = 'explanation_inconsistent';
      else if (typeof check.reason !== 'string') rule = 'missing_verifier_reason';
      else if (arithmeticMismatch(question)) rule = 'arithmetic_mismatch';
      if (!rule) return [];
      return [{
        question,
        rule,
        detail: safeDiagnostic(check?.reason) || `Verification rule failed: ${rule}.`,
        verifierCorrectOption: typeof check?.correctOption === 'number' ? check.correctOption : undefined,
      }];
    });
  } catch (error) {
    if (!(error instanceof AptitudeGenerationError) || error.reason !== 'output_limit' || questions.length < 2) throw error;
    const midpoint = Math.ceil(questions.length / 2);
    const firstCount = midpoint;
    const secondCount = questions.length - midpoint;
    console.warn('[aptitude] Splitting token-limited verification batch', {
      provider, model: providerModel(provider), stage, requestedBatchSize: questions.length,
      outputTokenLimit: reviewTokens, retry: 1,
      reducedBatchSizes: [firstCount, secondCount],
      reducedOutputTokenLimits: [verificationTokenBudget(firstCount), verificationTokenBudget(secondCount)],
    });
    const first = await verifyQuestionBatch(provider, key, questions.slice(0, midpoint), stage);
    const second = await verifyQuestionBatch(provider, key, questions.slice(midpoint), stage);
    return [...first, ...second];
  }
}

async function verifyQuestions(
  provider: AIProvider,
  key: string,
  questions: GeneratedQuestion[],
  stage: GenerationStage,
): Promise<VerificationFinding[]> {
  // Skip model review only for elementary calculations whose entire derivation
  // and unique answer are independently reproducible, including the units.
  questions=questions.filter(q=>{
    if(q.difficulty!=='easy'||q.topicId!=='percentages')return true;
    const m=/^What is (\d{1,3})% of (\d{1,6})\?$/i.exec(q.question);
    if(!m||!q.options.every(o=>numericOption(o)!==undefined)||arithmeticMismatch(q))return true;
    const expected=Number(m[1])*Number(m[2])/100;
    if(!Number.isInteger(expected))return true;
    q.explanation='Divide '+m[1]+' by 100 to convert the percentage, then multiply by '+m[2]+': '+m[1]+' / 100 x '+m[2]+' = '+expected+'.';
    q.hint='Convert the percentage to a fraction with denominator 100.';
    return false;
  });
  const batchSize = 5;
  const batches: GeneratedQuestion[][] = [];
  for (let start = 0; start < questions.length; start += batchSize) {
    batches.push(questions.slice(start, start + batchSize));
  }
  const findings: VerificationFinding[] = [];
  for (const batch of batches) findings.push(...await verifyQuestionBatch(provider, key, batch, stage));
  return findings;
}

function focusedConfig(
  config: GenerationConfig,
  targets: VerificationFinding[],
  currentQuestions: GeneratedQuestion[],
): GenerationConfig {
  const plan = targets.map(({ question }) => ({
    topicId: question.topicId,
    categoryId: question.categoryId,
    difficulty: question.difficulty,
  }));
  return {
    ...config,
    questionCount: plan.length,
    plan,
    avoidQuestions: [...new Set([
      ...(config.avoidQuestions || []),
      ...currentQuestions.map((question) => question.question),
    ])],
  };
}

function failedVerificationError(
  finding: VerificationFinding,
  stats: GenerationStats,
  stage: GenerationStage,
  attemptedProviders: AIProvider[],
): AptitudeGenerationError {
  const detail = safeDiagnostic(finding.detail) || finding.rule;
  return new AptitudeGenerationError(
    502,
    `Question ${finding.question.id} failed independent verification at ${stage}: ${finding.rule} (${detail}). Generated ${stats.generated}, accepted ${stats.accepted}, rejected ${stats.rejected}, regenerated ${stats.regenerated}. No incomplete attempt was saved.`,
    'verification_failed',
    stage,
    finding.rule,
    attemptedProviders,
  );
}

async function generateAndVerify(
  provider: AIProvider,
  key: string,
  config: GenerationConfig,
  rescueProviders: ProviderCredential[],
): Promise<VerifiedQuestionBatch> {
  const stats: GenerationStats = { generated: 0, accepted: 0, rejected: 0, regenerated: 0 };
  let initialDrafts: ValidatedDraftQuestion[];
  try {
    initialDrafts = await generateDraftQuestions(provider, key, config, 'generation', stats, [], true);
  } catch (error) {
    logStageFailure(provider, 'generation', error, stats);
    throw error;
  }
  const initial = initialDrafts.map(({ question }) => question);
  if (!initial.length) return { questions: [], planIndexes: [], rejectedCount: stats.rejected, failureReasons: [] };
  const questions = [...initial];
  let unresolvedSlotIndexes: number[] = [];
  let failureReasons: string[] = [];
  let findings: VerificationFinding[];
  try {
    findings = await verifyQuestions(provider, key, initial, 'verification');
  } catch (error) {
    logStageFailure(provider, 'verification', error, stats, initial.map((question) => question.id));
    throw error;
  }
  stats.accepted = initial.length - findings.length;
  stats.rejected += findings.length;
  logVerificationFindings(provider, 'verification', findings, stats);

  if (findings.length) {
    const initialTargets = findings.map((finding) => ({
      finding,
      slotIndex: initial.findIndex((question) => question.id === finding.question.id),
    }));
    let repairs: GeneratedQuestion[] | undefined;
    try {
      repairs = (await generateDraftQuestions(
        provider, key, focusedConfig(config, findings, questions), 'repair', stats, findings,
      )).map(({ question }) => question);
    } catch (error) {
      logStageFailure(provider, 'repair', error, stats, findings.map((finding) => finding.question.id));
      if (!(error instanceof AptitudeGenerationError) || !error.reason) throw error;
    }

    const replacementTargets: Array<{ finding: VerificationFinding; slotIndex: number }> = [];
    const attemptedReplacementProviders = [provider];
    if (repairs) {
      let repairFindings: VerificationFinding[];
      try {
        repairFindings = await verifyQuestions(provider, key, repairs, 'repair_verification');
      } catch (error) {
        logStageFailure(provider, 'repair_verification', error, stats, repairs.map((question) => question.id));
        throw error;
      }
      const repairFailures = new Map(repairFindings.map((finding) => [finding.question.id, finding]));
      for (let index = 0; index < repairs.length; index++) {
        const repaired = repairs[index];
        const target = initialTargets[index];
        questions[target.slotIndex] = repaired;
        const failure = repairFailures.get(repaired.id);
        if (failure) {
          stats.rejected++;
          replacementTargets.push({ finding: failure, slotIndex: target.slotIndex });
        } else {
          stats.accepted++;
        }
      }
      logVerificationFindings(provider, 'repair_verification', repairFindings, stats);
    } else {
      replacementTargets.push(...initialTargets);
    }

    if (replacementTargets.length) {
      let pendingTargets = replacementTargets;
      const tryProviderReplacement = async (credential: ProviderCredential): Promise<void> => {
        if (!pendingTargets.length) return;
        if (!attemptedReplacementProviders.includes(credential.provider)) attemptedReplacementProviders.push(credential.provider);
        const targets = pendingTargets;
        const targetFindings = targets.map(({ finding }) => finding);
        let replacements: GeneratedQuestion[];
        try {
          replacements = (await generateDraftQuestions(
            credential.provider,
            credential.key,
            focusedConfig(config, targetFindings, questions),
            'replacement',
            stats,
            targetFindings,
          )).map(({ question }) => question);
        } catch (error) {
          logStageFailure(credential.provider, 'replacement', error, stats, targetFindings.map((finding) => finding.question.id));
          if (!(error instanceof AptitudeGenerationError) || !error.reason) throw error;
          return;
        }

        let replacementFailures: VerificationFinding[];
        try {
          replacementFailures = await verifyQuestions(credential.provider, credential.key, replacements, 'replacement_verification');
        } catch (error) {
          logStageFailure(credential.provider, 'replacement_verification', error, stats, replacements.map((question) => question.id));
          if (!(error instanceof AptitudeGenerationError) || !error.reason) throw error;
          return;
        }
        const failuresById = new Map(replacementFailures.map((finding) => [finding.question.id, finding]));
        const nextTargets: Array<{ finding: VerificationFinding; slotIndex: number }> = [];
        for (let index = 0; index < replacements.length; index++) {
          const replacement = replacements[index];
          const target = targets[index];
          questions[target.slotIndex] = replacement;
          const failure = failuresById.get(replacement.id);
          if (failure) {
            stats.rejected++;
            nextTargets.push({ finding: failure, slotIndex: target.slotIndex });
          } else {
            stats.accepted++;
          }
        }
        logVerificationFindings(credential.provider, 'replacement_verification', replacementFailures, stats);
        pendingTargets = nextTargets;
      };

      await tryProviderReplacement({ provider, key });
      for (const credential of rescueProviders) {
        if (!pendingTargets.length) break;
        await tryProviderReplacement(credential);
      }
      if (pendingTargets.length) {
        const failure = failedVerificationError(
          pendingTargets[0].finding,
          stats,
          'replacement_verification',
          attemptedReplacementProviders,
        );
        logStageFailure(provider, 'replacement_verification', failure, stats, pendingTargets.map(({ finding }) => finding.question.id));
      }
      unresolvedSlotIndexes = pendingTargets.map(({ slotIndex }) => slotIndex);
      failureReasons = pendingTargets.map(({ finding }) => finding.rule);
    }
  }

  const unresolvedSlots = new Set(unresolvedSlotIndexes);
  const verified = questions.flatMap((question, index) =>
    unresolvedSlots.has(index) ? [] : [{ question, planIndex: initialDrafts[index].planIndex }],
  );
  if (verified.length !== stats.accepted) {
    throw new AptitudeGenerationError(502, `The verified question batch is inconsistent. Generated ${stats.generated}, accepted ${stats.accepted}, rejected ${stats.rejected}, regenerated ${stats.regenerated}.`);
  }
  console.info('[aptitude] Aptitude question set independently verified', {
    provider, httpStatus: verified.length ? 200 : 502, stage: 'batch_complete',
    requestedBatchSize: config.questionCount, acceptedBatchSize: verified.length, ...stats,
  });
  return {
    questions: verified.map(({ question }) => question),
    planIndexes: verified.map(({ planIndex }) => planIndex),
    rejectedCount: stats.rejected,
    failureReasons,
  };
}

export async function generateAptitudeQuestions(config: GenerationConfig): Promise<{ questions: GeneratedQuestion[]; provider: AIProvider }> {
  buildContext(config);
  const plan = buildQuestionPlan(config);
  const resolving=performance.now();
  const providers:ProviderCredential[]=providerSlots(false).flatMap(slot=>{
    const wire=adapters[slot.provider].wire;
    const provider=slot.provider==='GEMINI'?'Gemini':slot.provider==='GROQ'?'Groq':slot.provider;
    return wire==='chat'||provider==='Gemini'||provider==='Groq'?[{provider,key:slot.key}]:[];
  }).sort((a,b)=>Number(b.provider==='NVIDIA')-Number(a.provider==='NVIDIA'));
  record('credentials',resolving);
  if (!providers.length) {
    throw new AptitudeGenerationError(503, 'No question provider is currently available. Please retry later.');
  }

  const maxGenerationRoundsPerBatch = interactive()?2:4;
  const questionsByPlanIndex = new Map<number, GeneratedQuestion>();
  let pendingPlan = plan.map(({ index, ...item }) => ({ index, ...item }));
  let successfulProvider: AIProvider = providers[0].provider;
  const failures: string[] = [];
  for (const credential of providers) {
    const batchSize = credential.provider === 'NVIDIA' ? NVIDIA_BATCH_SIZE : 10;
    let lastFailure: string | undefined;
    while (pendingPlan.length) {
      const currentBatch = pendingPlan.slice(0, batchSize);
      let missing = currentBatch;
      let requestBatchSize = batchSize;
      for (let round = 1; round <= maxGenerationRoundsPerBatch && missing.length; round++) {
        const requestPlan = missing.slice(0, requestBatchSize).map(({ index: _index, ...item }) => item);
        const batchConfig: GenerationConfig = {
          ...config,
          questionCount: requestPlan.length,
          plan: requestPlan,
          avoidQuestions: [
            ...(config.avoidQuestions || []),
            ...Array.from(questionsByPlanIndex.values(), (question) => question.question),
          ],
        };
        try {
          if (questionsByPlanIndex.size === 0 && credential.provider === 'NVIDIA') {
            console.info('[aptitude] Primary provider: NVIDIA');
          } else if (questionsByPlanIndex.size === 0 && credential.provider !== 'NVIDIA') {
            console.warn('[aptitude] NVIDIA is unconfigured or exhausted; using the next configured provider', { provider: credential.provider });
          } else {
            console.warn('[aptitude] Generating remaining Aptitude questions', {
              provider: credential.provider, requestedBatchSize: requestPlan.length, round,
            });
          }
          const batchResult = await generateAndVerify(credential.provider, credential.key, batchConfig, []);
          const completedIndexes = new Set<number>();
          for (let index = 0; index < batchResult.questions.length; index++) {
            const planIndex = batchResult.planIndexes[index];
            const slot = missing[planIndex];
            if (!slot || completedIndexes.has(planIndex)) {
              throw new AptitudeGenerationError(502, 'The provider returned an invalid question-to-plan mapping.');
            }
            completedIndexes.add(planIndex);
            questionsByPlanIndex.set(slot.index, batchResult.questions[index]);
          }
          missing = missing.filter((_, index) => !completedIndexes.has(index));
          if (completedIndexes.size) {
            round=0; // Progress is bounded by the five slots. Count only failed repairs.
            successfulProvider = credential.provider;
            lastFailure = undefined;
          } else {
            const reasons = batchResult.failureReasons.length ? ` (${batchResult.failureReasons.join(', ')})` : '';
            lastFailure = batchResult.rejectedCount
              ? `all ${batchResult.rejectedCount} returned questions failed validation or verification${reasons}`
              : 'the provider returned no verified questions';
          }
          console.info('[aptitude] Aptitude batch progress', {
            provider: credential.provider, requestedBatchSize: requestPlan.length,
            generated: batchResult.questions.length, accepted: completedIndexes.size,
            rejected: batchResult.rejectedCount, remainingInBatch: missing.length,
          });
        } catch (error) {
          lastFailure = safeFailureDetails(error);
          const status=errorStatus(error);
          if(isTransientProviderError(error)||status===404||status===408)penalize(credential.key,status);
          if(status===401||status===403)penalize(credential.key,status,null,true);
          console.error('[aptitude] Provider could not complete its Aptitude batch', {
            provider: credential.provider,
            httpStatus: errorStatus(error) ?? (error instanceof AptitudeGenerationError ? error.status : null),
            stage: error instanceof AptitudeGenerationError ? error.stage : undefined,
            requestedBatchSize: requestPlan.length, round,
            acceptedTotal: questionsByPlanIndex.size, reason: safeFailure(error),
          });
          if (credential.provider === 'NVIDIA' &&
              error instanceof AptitudeGenerationError &&
              ['input_limit', 'output_limit', 'token_limit', 'truncated_response'].includes(error.reason || '') &&
              requestPlan.length > 1) {
            requestBatchSize = Math.ceil(requestPlan.length/2);
            console.warn('[aptitude] Reducing NVIDIA retry size while preserving completed slots', {
              provider: credential.provider, model: providerModel(credential.provider),
              retryBatchSize: requestBatchSize,
              outputTokenLimit: nvidiaGenerationTokenBudget(requestBatchSize),
              acceptedTotal: questionsByPlanIndex.size,
            });
            round--;
            continue;
          }
          break;
        }
      }

      pendingPlan = [...missing, ...pendingPlan.slice(currentBatch.length)];
      if (missing.length) {
        lastFailure ||= `generation stopped with ${missing.length} questions still missing`;
        break;
      }
    }

    if (pendingPlan.length) {
      failures.push(`${credential.provider}: ${lastFailure || `${pendingPlan.length} questions remain incomplete`}`);
    } else {
      break;
    }
  }

  if (pendingPlan.length) {
    throw new AptitudeGenerationError(
      503,
      `Configured providers (${providers.map(({ provider }) => provider).join(', ')}) could not generate and verify the remaining ${pendingPlan.length} of ${config.questionCount} questions (${failures.join('; ')}). No incomplete attempt was saved. Please retry.`,
    );
  }
  const questions = plan.map(({ index }) => questionsByPlanIndex.get(index)).filter(
    (question): question is GeneratedQuestion => Boolean(question),
  );
  const seen = [...(config.avoidQuestions || [])];
  for (const question of questions) {
    if (isDuplicateQuestion(question.question, seen)) {
      throw new AptitudeGenerationError(503, 'The AI providers returned duplicate or very similar questions. No incomplete attempt was saved.');
    }
    seen.push(question.question);
  }
  if (questions.length !== config.questionCount) {
    throw new AptitudeGenerationError(503, 'The AI providers did not return the exact requested question count. No incomplete attempt was saved. Please retry.');
  }
  return { questions, provider: successfulProvider };
}

export function selectAptitudeQuestions(
  config: GenerationConfig,
  candidates: AptitudeQuestionCandidate[],
  retryQuestionIds?: string[],
): QuestionSelection {
  const plan = buildQuestionPlan(config);
  if (retryQuestionIds) {
    if (retryQuestionIds.length !== config.questionCount || new Set(retryQuestionIds).size !== retryQuestionIds.length) {
      throw new AptitudeGenerationError(400, 'The retry question set does not match the requested count.');
    }
    const byId = new Map(candidates.map((question) => [question.id, question]));
    const selected = retryQuestionIds.map((id) => byId.get(id));
    if (selected.some((question) => !question)) throw new AptitudeGenerationError(422, 'One or more retry questions are unavailable for this account.');
    const bankQuestions = selected as AptitudeQuestionCandidate[];
    if (bankQuestions.some((question) => !config.topicIds.includes(question.topicId)) ||
        bankQuestions.some((question, index) =>
          isDuplicateQuestion(question.question, bankQuestions.slice(0, index).map((item) => item.question)),
        )) {
      throw new AptitudeGenerationError(422, 'The retry questions do not match the selected topics or contain duplicates.');
    }
    return {
      slots: bankQuestions.map((question) => ({
        topicId: question.topicId, categoryId: question.categoryId, difficulty: question.difficulty, questionId: question.id,
      })),
      bankQuestions,
      generationPlan: [],
    };
  }

  const availableByTopicDifficulty = new Map<string, AptitudeQuestionCandidate[]>();
  for (const question of candidates) {
    const key = `${question.topicId}\u0000${question.difficulty}`;
    const available = availableByTopicDifficulty.get(key) || [];
    available.push(question);
    availableByTopicDifficulty.set(key, available);
  }
  const slots: QuestionSlot[] = [];
  const bankQuestions: AptitudeQuestionCandidate[] = [];
  const usedIds = new Set<string>();
  const usedStems: string[] = [];
  for (const item of plan) {
    const key = `${item.topicId}\u0000${item.difficulty}`;
    const available = availableByTopicDifficulty.get(key) || [];
    const candidateIndex = available.findIndex((question) =>
      !usedIds.has(question.id) && !isDuplicateQuestion(question.question, usedStems),
    );
    if (candidateIndex < 0) {
      slots.push({ topicId: item.topicId, categoryId: item.categoryId, difficulty: item.difficulty });
      continue;
    }
    const [question] = available.splice(candidateIndex, 1);
    usedIds.add(question.id);
    usedStems.push(question.question);
    bankQuestions.push(question);
    slots.push({ topicId: item.topicId, categoryId: item.categoryId, difficulty: item.difficulty, questionId: question.id });
  }
  // Keep balanced slots where possible, then reuse other eligible levels for Mixed.
  if (config.difficulty === 'mixed') {
    for (const slot of slots) {
      if (slot.questionId) continue;
      const spare = candidates.find(q => q.topicId === slot.topicId && q.categoryId === slot.categoryId &&
        !usedIds.has(q.id) && !isDuplicateQuestion(q.question, usedStems));
      if (!spare) continue;
      slot.questionId = spare.id;
      slot.difficulty = spare.difficulty;
      usedIds.add(spare.id);
      usedStems.push(spare.question);
      bankQuestions.push(spare);
    }
  }
  return { slots, bankQuestions, generationPlan: slots.filter(slot => !slot.questionId) };
}
