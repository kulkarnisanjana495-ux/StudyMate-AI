import {
  repairLatexEscapesInRawJson,
  repairMangledLatexControlChars,
} from '../_shared/aiTutorLatex.ts';
import {
  fitTutorPromptToBudget,
  GEMINI_REQUEST_BUDGET,
  GROQ_REQUEST_BUDGET,
  type BudgetedChunkLike,
  type TutorPromptInput,
  type TutorRequestSizeMetrics,
} from '../_shared/aiTutorBudget.ts';

export const DELIVERED_CHUNKS_SYMBOL = Symbol.for('aiTutor.deliveredChunks');

function attachDeliveredChunks(
  result: Record<string, unknown>,
  deliveredChunks?: BudgetedChunkLike[],
): Record<string, unknown> {
  if (deliveredChunks && deliveredChunks.length > 0) {
    Object.defineProperty(result, DELIVERED_CHUNKS_SYMBOL, {
      value: deliveredChunks,
      enumerable: false,
      configurable: true,
    });
  }
  return result;
}
export const GROQ_MODEL = 'openai/gpt-oss-120b';
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_SECONDARY_FALLBACK_MODEL = 'gemini-2.5-flash';
export const PROVIDER_TIMEOUT_MS = 15_000;

const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GEMINI_MODEL_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;
const MODEL_LIST_TIMEOUT_MS = 5_000;
const MODEL_LIST_CACHE_MS = 15 * 60 * 1000;
const RETRYABLE_GROQ_STATUSES = new Set([408, 413, 429, 500, 502, 503, 504]);

type ProviderName = 'groq' | 'gemini';
type ProviderLog = {
  event: 'ai_tutor_provider_attempt' | 'ai_tutor_request_stage';
  provider: ProviderName;
  model: string;
  http_status: number | null;
  duration_ms?: number;
  fallback_occurred?: boolean;
  error_category?: string;
  stage?: string;
  content_shape?: string;
  content_type?: string;
  response_shape?: string;
  finish_reason?: string | null;
  refusal_present?: boolean;
  usable_text_extracted?: boolean;
  normalization_path?: string;
  serialized_bytes?: number;
  estimated_input_tokens?: number;
  reserved_output_tokens?: number;
  system_prompt_chars?: number;
  question_chars?: number;
  pdf_context_chars?: number;
  retrieved_chunk_count?: number;
  deduplicated_chunk_count?: number;
  history_chars?: number;
  history_message_count?: number;
  visual_context_chars?: number;
  duplicate_context_removed?: number;
  budget_adjusted?: boolean;
  recovery_attempted?: boolean;
  recovery_succeeded?: boolean;
  recovery_stage?: string;
};
type ProviderOptions = {
  fetcher?: typeof fetch;
  log?: (entry: ProviderLog) => void;
  now?: () => number;
};
type ProviderConfig = {
  preferGemini?: boolean;
  groqApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  onDeliveredBudget?: (info: {
    provider: ProviderName;
    deliveredChunks?: BudgetedChunkLike[];
  }) => void;
};
type CachedModels = { expiresAt: number; models: Set<string> };

class ProviderFailure extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly model: string,
    readonly httpStatus: number | null,
    readonly durationMs: number,
    readonly category: string,
    readonly retryable: boolean,
    readonly diagnostics: {
      response_shape?: string;
      content_shape?: string;
      content_type?: string;
      finish_reason?: string | null;
      refusal_present?: boolean;
      usable_text_extracted?: boolean;
      normalization_path?: string;
    } = {},
  ) {
    super(category);
  }
}

export class TutorProviderError extends Error {
  readonly category: string;
  readonly provider?: ProviderName;
  readonly providerHttpStatus?: number | null;
  readonly fallbackAttempted?: boolean;

  constructor(
    message: string,
    details?: {
      category?: string;
      provider?: ProviderName;
      providerHttpStatus?: number | null;
      fallbackAttempted?: boolean;
    },
  ) {
    super(message);
    this.category = details?.category || 'provider_error';
    this.provider = details?.provider;
    this.providerHttpStatus = details?.providerHttpStatus;
    this.fallbackAttempted = details?.fallbackAttempted;
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function bodyReadFailure(error: unknown, invalidCategory: string): {
  category: string;
  retryable: boolean;
} {
  if (isTimeout(error)) return { category: 'request_timeout', retryable: true };
  // Malformed JSON payloads from upstream gateways/HTML error pages are safe to retry via fallback.
  if (error instanceof SyntaxError) return { category: invalidCategory, retryable: true };
  return { category: 'network_failure', retryable: true };
}

function errorCategory(status: number): string {
  if (status === 401 || status === 403) return 'authentication_or_permission';
  if (status === 400 || status === 422) return 'invalid_request';
  if (status === 408) return 'request_timeout';
  if (status === 413) return 'payload_too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_unavailable';
  return 'permanent_http_error';
}

function buildTutorProviderErrorMessage(failure: ProviderFailure, afterFallback: boolean): string {
  const actor = afterFallback ? 'Groq was unavailable and Gemini' : 'Groq';
  const parsingDetail: Record<string, string> = {
    empty_content: `${actor} returned HTTP ${failure.httpStatus} without usable content (provider_response_parsing: empty_content, finish_reason=${failure.diagnostics.finish_reason || 'unknown'}). Please retry.`,
    missing_answer_field: `${actor} returned content without an answer field (provider_response_parsing: missing_answer_field). Please retry.`,
    invalid_json_content: `${actor} returned malformed JSON content (provider_response_parsing: invalid_json_content). Please retry.`,
    unsupported_content_shape: `${actor} returned an unsupported content shape (provider_response_parsing: unsupported_content_shape). Please retry.`,
    response_nesting_limit: `${actor} returned a response nested too deeply to parse (provider_response_parsing: response_nesting_limit). Please retry.`,
    provider_refusal: afterFallback
      ? 'Groq was unavailable and Gemini declined to provide a response (provider_refusal). Please revise your request or retry.'
      : 'Groq declined to provide a response (provider_refusal). Please revise your request or retry.',
    missing_completion_choice: `${actor} returned no chat completion choice (missing_completion_choice). Please retry.`,
    missing_candidate: `${actor} returned no completion candidate (missing_candidate). Please retry.`,
    invalid_structured_content: `${actor} returned content that was not valid Tutor JSON (invalid_structured_content). Please retry.`,
  };
  if (parsingDetail[failure.category]) return parsingDetail[failure.category];

  if (afterFallback) {
    return 'The AI service is temporarily unavailable. Please try again shortly.';
  }

  switch (failure.category) {
    case 'authentication_or_permission':
      return 'AI Tutor is not configured correctly. Please contact support.';
    case 'invalid_request':
      return 'AI Tutor could not process this request. Please try again.';
    case 'model_not_available':
      return `AI Tutor model ${failure.model} is currently unavailable (model_not_available). Please contact support.`;
    case 'invalid_model_list':
      return 'Groq returned an invalid model catalog (invalid_model_list). Please retry.';
    case 'invalid_response':
      return `Groq returned an unreadable HTTP ${failure.httpStatus ?? 'unknown'} response (invalid_response). Please retry.`;
    case 'payload_too_large':
      return 'The question and attached PDF context exceeded the AI request limit (payload_too_large). Please try a shorter prompt or retry.';
    case 'permanent_http_error':
      return `Groq rejected the request with HTTP ${failure.httpStatus ?? 'unknown'} (permanent_http_error). Please try again or contact support.`;
    default:
      return `AI Tutor provider request failed (${failure.category}). Please try again.`;
  }
}

function parseJsonOrFence(text: string): unknown | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith('{') && !candidate.startsWith('[') && !fenced) return null;
  try {
    return JSON.parse(repairLatexEscapesInRawJson(candidate));
  } catch {
    try {
      return JSON.parse(candidate);
    } catch {
      return null;
    }
  }
}

const ANSWER_ENVELOPE_FIELDS = [
  'answer', 'final_answer', 'generated_answer', 'generated_text', 'output_text', 'response_text',
  'response', 'result', 'output', 'generated_response', 'completion', 'payload', 'data',
  'diagram', 'diagram_spec', 'structured_diagram', 'flowchart', 'diagram_plan', 'plan',
  'candidate', 'parts', 'value', 'body', 'content', 'message', 'text',
] as const;
const RESPONSE_WRAPPER_FIELDS = [
  'final_answer', 'generated_answer', 'generated_text', 'output_text', 'response_text', 'response',
  'result', 'output', 'generated_response', 'completion', 'payload', 'data',
  'diagram', 'diagram_spec', 'structured_diagram', 'flowchart', 'diagram_plan', 'plan',
  'candidate', 'parts', 'value', 'body', 'content', 'message', 'text',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function removeResponseWrappers(value: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...value };
  for (const field of RESPONSE_WRAPPER_FIELDS) delete normalized[field];
  return normalized;
}

function isDiagramJsonPayload(value: Record<string, unknown>): boolean {
  return ((Array.isArray(value.nodes) && Array.isArray(value.edges)) ||
    (typeof value.title==='string' && (Array.isArray(value.shapes) || Array.isArray(value.points)))) &&
    !('answer' in value) && !('questions' in value);
}

function isDiagramPlanPayload(value: Record<string, unknown>): boolean {
  return (
    (Array.isArray(value.essential_components) || Array.isArray(value.process_stages)) &&
    Array.isArray(value.relationships) &&
    !('answer' in value) &&
    !('questions' in value)
  );
}

function hasTutorFields(value: Record<string, unknown>): boolean {
  return (
    ['answer', 'questions', 'insufficient_evidence', 'general_knowledge_answer', 'source_pages']
      .some((field) => field in value) ||
    isDiagramJsonPayload(value) ||
    isDiagramPlanPayload(value)
  );
}

function tutorObjectPath(value: unknown): string {
  let current = value;
  const path: string[] = [];
  for (let depth = 0; depth < 8 && isRecord(current); depth += 1) {
    if (hasTutorFields(current)) {
      return path.length ? `json_wrapper:${path.join('.')}` : 'json_tutor_object';
    }
    const currentObject = current;
    const field = ANSWER_ENVELOPE_FIELDS.find((key) => {
      const nested = currentObject[key];
      return (typeof nested === 'string' && Boolean(nested.trim())) ||
        (Array.isArray(nested) && nested.length > 0) || isRecord(nested);
    });
    if (!field) return path.length ? `json_wrapper:${path.join('.')}` : 'json_object_without_tutor_fields';
    path.push(field);
    current = currentObject[field];
    if (typeof current === 'string') {
      const parsed = parseJsonOrFence(current);
      if (parsed === null) return `text_wrapper:${path.join('.')}`;
      current = parsed;
    }
  }
  return path.length ? `json_wrapper:${path.join('.')}` : 'json_object';
}

function contentFormat(content: unknown): { contentType: string; normalizationPath: string } {
  if (isRecord(content) && typeof content.text !== 'string') {
    return { contentType: 'structured_object', normalizationPath: tutorObjectPath(content) };
  }
  const extracted = extractTextContent(content);
  const fenced = extracted.text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const parsed = parseJsonOrFence(extracted.text);
  if (parsed !== null) {
    return {
      contentType: fenced ? 'markdown_fenced_json' : 'json_text',
      normalizationPath: tutorObjectPath(parsed),
    };
  }
  return {
    contentType: extracted.contentType,
    normalizationPath: extracted.text ? 'plain_text' : 'no_text',
  };
}

function normalizeTutorResponse(value: unknown): Record<string, unknown> {
  let current = value;
  let envelope: Record<string, unknown> = {};
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof current === 'string') {
      const text = current.trim();
      if (!text) throw new Error('empty_content');
      const parsed = parseJsonOrFence(text);
      if (parsed !== null) {
        current = parsed;
        continue;
      }
      if (text.startsWith('{') || text.startsWith('[') || /^```/i.test(text)) {
        throw new Error('invalid_json_content');
      }
      const merged = removeResponseWrappers({ ...envelope });
      return {
        ...merged,
        answer: repairMangledLatexControlChars(text),
        insufficient_evidence: envelope.insufficient_evidence === true,
        general_knowledge_answer: typeof envelope.general_knowledge_answer === 'string'
          ? repairMangledLatexControlChars(envelope.general_knowledge_answer)
          : '',
        source_pages: Array.isArray(envelope.source_pages) ? envelope.source_pages : [],
      };
    }

    if (Array.isArray(current)) {
      const extracted = extractTextContent(current);
      if (!extracted.text) throw new Error('empty_content');
      current = extracted.text;
      continue;
    }

    if (!isRecord(current)) throw new Error('unsupported_content_shape');
    if (isDiagramJsonPayload(current) || isDiagramPlanPayload(current)) {
      return removeResponseWrappers({ ...envelope, ...current });
    }
    if (hasTutorFields(current) &&
        ('questions' in current || (typeof current.answer === 'string' && current.answer.trim()) ||
          current.insufficient_evidence === true ||
          (typeof current.general_knowledge_answer === 'string' && current.general_knowledge_answer.trim()))) {
      const merged = removeResponseWrappers({ ...envelope, ...current });
      return {
        ...merged,
        ...(typeof merged.answer === 'string' ? { answer: repairMangledLatexControlChars(merged.answer.trim()) } : {}),
        insufficient_evidence: merged.insufficient_evidence === true,
        general_knowledge_answer: typeof merged.general_knowledge_answer === 'string'
          ? repairMangledLatexControlChars(merged.general_knowledge_answer.trim())
          : '',
        source_pages: Array.isArray(merged.source_pages) ? merged.source_pages : [],
      };
    }

    const refusal = current.refusal ?? current.refusal_reason;
    if (typeof refusal === 'string' && refusal.trim()) throw new Error('provider_refusal');
    envelope = { ...envelope, ...current };
    const currentObject = current;
    const nextField = ANSWER_ENVELOPE_FIELDS.find((field) => {
      const nested = currentObject[field];
      return (typeof nested === 'string' && Boolean(nested.trim())) ||
        (Array.isArray(nested) && nested.length > 0) || isRecord(nested);
    });
    if (!nextField) throw new Error('missing_answer_field');
    current = currentObject[nextField];
  }
  throw new Error('response_nesting_limit');
}

function hasUsableTutorText(result: Record<string, unknown>): boolean {
  return (typeof result.answer === 'string' && Boolean(result.answer.trim())) ||
    (typeof result.general_knowledge_answer === 'string' && Boolean(result.general_knowledge_answer.trim())) ||
    (Array.isArray(result.questions) && result.questions.length > 0) ||
    isDiagramJsonPayload(result) ||
    isDiagramPlanPayload(result);
}

function toWireProviderJsonSchema(node: unknown, stripAdditionalProps: boolean): unknown {
  if (Array.isArray(node)) return node.map((item) => toWireProviderJsonSchema(item, stripAdditionalProps));
  if (!isRecord(node)) return node;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    // OpenAI/Groq strict:true & Gemini REST responseSchema reject length/array bound keywords
    if (k === 'minItems' || k === 'maxItems' || k === 'minLength' || k === 'maxLength') continue;
    if (stripAdditionalProps && k === 'additionalProperties') continue;
    cleaned[k] = toWireProviderJsonSchema(v, stripAdditionalProps);
  }
  return cleaned;
}

function safeFinishReason(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(value) ? value : null;
}

function extractTextContent(content: unknown): {
  text: string;
  shape: string;
  contentType: string;
  refusalPresent: boolean;
} {
  if (typeof content === 'string') {
    return { text: content.trim(), shape: 'string', contentType: 'text', refusalPresent: false };
  }
  if (Array.isArray(content)) {
    let refusalPresent = false;
    const text = content.map((part: unknown) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      const block = part as { type?: unknown; text?: unknown; refusal?: unknown };
      if (block.type === 'refusal' || (typeof block.refusal === 'string' && block.refusal.trim())) {
        refusalPresent = true;
      }
      return typeof block.text === 'string' ? block.text : '';
    }).join('').trim();
    return {
      text,
      shape: 'array',
      contentType: refusalPresent ? 'text_and_refusal_blocks' : text ? 'text_blocks' : 'empty_blocks',
      refusalPresent,
    };
  }
  if (content && typeof content === 'object') {
    const block = content as { type?: unknown; text?: unknown; refusal?: unknown };
    const refusalPresent = block.type === 'refusal' ||
      (typeof block.refusal === 'string' && Boolean(block.refusal.trim()));
    return {
      text: typeof block.text === 'string' ? block.text.trim() : '',
      shape: 'object',
      contentType: refusalPresent ? 'refusal_block' : typeof block.text === 'string' ? 'text_block' : 'structured_object',
      refusalPresent,
    };
  }
  return {
    text: '',
    shape: content === null ? 'null' : 'unsupported',
    contentType: 'none',
    refusalPresent: false,
  };
}

function parsedOutput(content: unknown): Record<string, unknown> {
  if (isRecord(content) && typeof content.text !== 'string') {
    return normalizeTutorResponse(content);
  }
  const extracted = extractTextContent(content);
  if (extracted.refusalPresent) throw new Error('provider_refusal');
  if (!extracted.text) throw new Error('empty_content');
  const parsed = parseJsonOrFence(extracted.text) ?? extracted.text;
  return normalizeTutorResponse(parsed);
}

function providerContentErrorCategory(error: unknown): string {
  if (!(error instanceof Error)) return 'invalid_structured_content';
  if (error.message === 'empty_content') return 'empty_content';
  if (error.message === 'provider_refusal') return 'provider_refusal';
  if (error.message === 'invalid_json_content') return 'invalid_json_content';
  if (error.message === 'missing_answer_field') return 'missing_answer_field';
  if (error.message === 'unsupported_content_shape') return 'unsupported_content_shape';
  if (error.message === 'response_nesting_limit') return 'response_nesting_limit';
  return 'invalid_structured_content';
}

function defaultLog(entry: ProviderLog): void {
  const output = JSON.stringify(entry);
  if (entry.event === 'ai_tutor_provider_attempt' && entry.error_category !== 'none') console.error(output);
  else console.info(output);
}

export function createTutorProvider(options: ProviderOptions = {}) {
  const fetcher = options.fetcher || fetch;
  const log = options.log || defaultLog;
  const now = options.now || Date.now;
  let modelListCache: CachedModels | null = null;

  function recordFailure(
    failure: ProviderFailure,
    fallbackOccurred: boolean,
    extras: Partial<ProviderLog> = {},
  ): void {
    log({
      event: 'ai_tutor_provider_attempt',
      provider: failure.provider,
      model: failure.model,
      http_status: failure.httpStatus,
      duration_ms: failure.durationMs,
      fallback_occurred: fallbackOccurred,
      error_category: failure.category,
      ...failure.diagnostics,
      ...extras,
    });
  }

  async function availableGroqModels(apiKey: string, model: string, startedAt: number): Promise<void> {
    if (modelListCache && modelListCache.expiresAt > now()) {
      if (modelListCache.models.has(model)) return;
      throw new ProviderFailure('groq', model, 200, now() - startedAt, 'model_not_available', false);
    }

    let response: Response;
    try {
      response = await fetcher(GROQ_MODELS_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ProviderFailure(
        'groq', model, null, now() - startedAt,
        isTimeout(error) ? 'request_timeout' : 'network_failure', true,
      );
    }
    if (!response.ok) {
      throw new ProviderFailure(
        'groq', model, response.status, now() - startedAt, errorCategory(response.status),
        RETRYABLE_GROQ_STATUSES.has(response.status),
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const failure = bodyReadFailure(error, 'invalid_model_list');
      throw new ProviderFailure('groq', model, response.status, now() - startedAt, failure.category, failure.retryable);
    }
    const modelIds = Array.isArray((payload as { data?: unknown })?.data)
      ? (payload as { data: Array<{ id?: unknown }> }).data
        .map((item) => item?.id)
        .filter((id): id is string => typeof id === 'string')
      : [];
    if (!modelIds.length) {
      throw new ProviderFailure('groq', model, response.status, now() - startedAt, 'invalid_model_list', true);
    }
    modelListCache = { expiresAt: now() + MODEL_LIST_CACHE_MS, models: new Set(modelIds) };
    if (!modelListCache.models.has(model)) {
      throw new ProviderFailure('groq', model, response.status, now() - startedAt, 'model_not_available', false);
    }
  }

  async function callGroq(
    prompt: string,
    maxOutputTokens: number,
    apiKey: string,
    model: string,
    budgetMetrics?: TutorRequestSizeMetrics,
    recoveryExtras: Partial<ProviderLog> = {},
    responseSchema?: { name: string; schema: Record<string, unknown> },
  ): Promise<Record<string, unknown>> {
    const startedAt = now();
    await availableGroqModels(apiKey, model, startedAt);

    const sendGroqChat = async (useSchema: boolean) => {
      const responseFormat = useSchema && responseSchema
        ? {
            type: 'json_schema',
            json_schema: {
              name: responseSchema.name,
              strict: true,
              schema: toWireProviderJsonSchema(responseSchema.schema, false),
            },
          }
        : { type: 'json_object' };

      const bodyStr = JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        response_format: responseFormat,
        temperature: 0,
        max_completion_tokens: maxOutputTokens,
      });
      const bytes = new TextEncoder().encode(bodyStr).length;
      const metrics = budgetMetrics
        ? { ...budgetMetrics, serialized_bytes: bytes }
        : undefined;

      let res: Response;
      try {
        res = await fetcher(GROQ_CHAT_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
          body: bodyStr,
        });
      } catch (error) {
        throw new ProviderFailure(
          'groq', model, null, now() - startedAt,
          isTimeout(error) ? 'request_timeout' : 'network_failure', true,
        );
      }
      return { res, metrics };
    };

    let { res: response, metrics: measuredMetrics } = await sendGroqChat(Boolean(responseSchema));
    if (!response.ok && responseSchema && (response.status === 400 || response.status === 422)) {
      // Fallback gracefully from strict json_schema to json_object if a model rejects schema syntax;
      // local runtime validateStrictDiagramJson still enforces additionalProperties: false strictly.
      ({ res: response, metrics: measuredMetrics } = await sendGroqChat(false));
    }

    if (!response.ok) {
      throw new ProviderFailure(
        'groq', model, response.status, now() - startedAt, errorCategory(response.status),
        RETRYABLE_GROQ_STATUSES.has(response.status),
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const failure = bodyReadFailure(error, 'invalid_response');
      throw new ProviderFailure('groq', model, response.status, now() - startedAt, failure.category, failure.retryable);
    }
    const choice = (payload as {
      choices?: Array<{
        finish_reason?: unknown;
        message?: { content?: unknown; refusal?: unknown };
      }>;
    })?.choices?.[0];
    const message = choice?.message;
    const extracted = extractTextContent(message?.content);
    const format = contentFormat(message?.content);
    const finishReason = safeFinishReason(choice?.finish_reason);
    const refusalPresent = extracted.refusalPresent ||
      (typeof message?.refusal === 'string' && Boolean(message.refusal.trim())) ||
      finishReason === 'content_filter';
    const diagnostics = {
      response_shape: Array.isArray((payload as { choices?: unknown })?.choices) ? 'choices_message' : 'missing_choices',
      content_shape: extracted.shape,
      content_type: extracted.contentType,
      finish_reason: finishReason,
      refusal_present: refusalPresent,
      usable_text_extracted: Boolean(extracted.text),
      normalization_path: format.normalizationPath,
    };
    if (!choice || !message) {
      throw new ProviderFailure(
        'groq', model, response.status, now() - startedAt, 'missing_completion_choice', false, diagnostics,
      );
    }
    if (refusalPresent) {
      throw new ProviderFailure(
        'groq', model, response.status, now() - startedAt, 'provider_refusal', false, diagnostics,
      );
    }
    try {
      const result = parsedOutput(message.content);
      diagnostics.usable_text_extracted = hasUsableTutorText(result);
      if (isRecord(message.content) && typeof message.content.text !== 'string') {
        diagnostics.response_shape = 'choices_message_structured_content';
      }
      diagnostics.content_type = format.contentType;
      log({
        event: 'ai_tutor_provider_attempt',
        provider: 'groq',
        model,
        http_status: response.status,
        duration_ms: now() - startedAt,
        fallback_occurred: false,
        error_category: 'none',
        ...diagnostics,
        ...(measuredMetrics || {}),
        ...recoveryExtras,
      });
      log({
        event: 'ai_tutor_request_stage',
        stage: 'provider_response_parsed',
        provider: 'groq',
        model,
        http_status: response.status,
        ...diagnostics,
      });
      return result;
    } catch (error) {
      const category = providerContentErrorCategory(error);
      diagnostics.usable_text_extracted = false;
      throw new ProviderFailure('groq', model, response.status, now() - startedAt, category, false, diagnostics);
    }
  }

  async function callGemini(
    prompt: string,
    maxOutputTokens: number,
    apiKey: string,
    model: string,
    budgetMetrics?: TutorRequestSizeMetrics,
    recoveryExtras: Partial<ProviderLog> = {},
    responseSchema?: { name: string; schema: Record<string, unknown> },
  ): Promise<Record<string, unknown>> {
    const startedAt = now();
    let response: Response;
    try {
      response = await fetcher(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              ...(responseSchema
                ? { responseSchema: toWireProviderJsonSchema(responseSchema.schema, true) }
                : {}),
              temperature: 0,
              maxOutputTokens,
            },
          }),
        },
      );
    } catch (error) {
      throw new ProviderFailure(
        'gemini', model, null, now() - startedAt,
        isTimeout(error) ? 'request_timeout' : 'network_failure', false,
      );
    }

    if (!response.ok) {
      throw new ProviderFailure(
        'gemini', model, response.status, now() - startedAt, errorCategory(response.status), false,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const failure = bodyReadFailure(error, 'invalid_response');
      throw new ProviderFailure('gemini', model, response.status, now() - startedAt, failure.category, false);
    }
    const candidate = (payload as {
      candidates?: Array<{
        finishReason?: unknown;
        content?: { parts?: unknown };
      }>;
      promptFeedback?: { blockReason?: unknown };
    })?.candidates?.[0];
    const parts = candidate?.content?.parts;
    const extracted = extractTextContent(parts);
    const format = contentFormat(extracted.text);
    const finishReason = safeFinishReason(candidate?.finishReason);
    const refusalPresent = Boolean(
      (payload as { promptFeedback?: { blockReason?: unknown } })?.promptFeedback?.blockReason,
    ) || finishReason === 'SAFETY' || extracted.refusalPresent;
    const diagnostics = {
      response_shape: Array.isArray((payload as { candidates?: unknown })?.candidates)
        ? 'candidates_content_parts'
        : 'missing_candidates',
      content_shape: extracted.shape,
      content_type: extracted.contentType,
      finish_reason: finishReason,
      refusal_present: refusalPresent,
      usable_text_extracted: Boolean(extracted.text),
      normalization_path: format.normalizationPath,
    };
    if (!candidate) {
      throw new ProviderFailure(
        'gemini', model, response.status, now() - startedAt, 'missing_candidate', false, diagnostics,
      );
    }
    if (refusalPresent) {
      throw new ProviderFailure(
        'gemini', model, response.status, now() - startedAt, 'provider_refusal', false, diagnostics,
      );
    }
    try {
      const result = parsedOutput(extracted.text);
      diagnostics.usable_text_extracted = hasUsableTutorText(result);
      diagnostics.content_type = format.contentType;
      log({
        event: 'ai_tutor_provider_attempt',
        provider: 'gemini',
        model,
        http_status: response.status,
        duration_ms: now() - startedAt,
        fallback_occurred: true,
        error_category: 'none',
        ...diagnostics,
        ...(budgetMetrics || {}),
        ...recoveryExtras,
      });
      log({
        event: 'ai_tutor_request_stage',
        stage: 'provider_response_parsed',
        provider: 'gemini',
        model,
        http_status: response.status,
        ...diagnostics,
      });
      return result;
    } catch (error) {
      const category = providerContentErrorCategory(error);
      diagnostics.usable_text_extracted = false;
      throw new ProviderFailure('gemini', model, response.status, now() - startedAt, category, false, diagnostics);
    }
  }

  return async function generateTutorJson(
    promptInput: TutorPromptInput,
    maxOutputTokens: number,
    config: ProviderConfig,
  ): Promise<Record<string, unknown>> {
    const preferred = config.geminiModel?.trim() || GEMINI_DEFAULT_MODEL;
    if (config.preferGemini && config.geminiApiKey && config.groqApiKey && GEMINI_MODEL_PATTERN.test(preferred)) {
      const budget = fitTutorPromptToBudget(promptInput, maxOutputTokens, {...GEMINI_REQUEST_BUDGET, model: preferred});
      try {
        const out = await callGemini(budget.prompt, budget.maxOutputTokens, config.geminiApiKey, preferred,
          budget.metrics, {}, typeof promptInput === 'object' ? promptInput.responseSchema : undefined);
        config.onDeliveredBudget?.({provider:'gemini', deliveredChunks:budget.deliveredChunks});
        return attachDeliveredChunks(out, budget.deliveredChunks);
      } catch (error) {
        if (!(error instanceof ProviderFailure)) throw error;
        recordFailure(error, true, budget.metrics);
        config = {...config, geminiApiKey: undefined};
      }
    }
    const groqModel = GROQ_MODEL;
    const responseSchema = typeof promptInput === 'object' ? promptInput.responseSchema : undefined;
    const groqBudgeted = fitTutorPromptToBudget(promptInput, maxOutputTokens, GROQ_REQUEST_BUDGET);

    if (!config.groqApiKey && !config.geminiApiKey) {
      recordFailure(
        new ProviderFailure('groq', groqModel, null, 0, 'missing_credentials', false),
        false,
        groqBudgeted.metrics,
      );
      throw new TutorProviderError('AI Tutor is not configured correctly. Please contact support.', {
        category: 'missing_credentials',
        provider: 'groq',
        providerHttpStatus: null,
        fallbackAttempted: false,
      });
    }

    let triggerFailure: ProviderFailure | null = null;
    let recoveryAttempted = false;

    if (config.groqApiKey) try {
      const out = await callGroq(
        groqBudgeted.prompt,
        groqBudgeted.maxOutputTokens,
        config.groqApiKey,
        groqModel,
        groqBudgeted.metrics,
        {},
        responseSchema,
      );
      config.onDeliveredBudget?.({ provider: 'groq', deliveredChunks: groqBudgeted.deliveredChunks });
      return attachDeliveredChunks(out, groqBudgeted.deliveredChunks);
    } catch (error) {
      if (!(error instanceof ProviderFailure)) throw error;

      if (error.category === 'payload_too_large') {
        recoveryAttempted = true;
        const reducedBudgeted = fitTutorPromptToBudget(
          promptInput,
          maxOutputTokens,
          GROQ_REQUEST_BUDGET,
          { isRetryReduction: true },
        );
        const isStrictlySmaller =
          reducedBudgeted.metrics.serialized_bytes < groqBudgeted.metrics.serialized_bytes ||
          reducedBudgeted.prompt.length < groqBudgeted.prompt.length ||
          reducedBudgeted.maxOutputTokens < groqBudgeted.maxOutputTokens;

        if (isStrictlySmaller) {
          recordFailure(error, false, {
            ...groqBudgeted.metrics,
            recovery_attempted: true,
            recovery_succeeded: false,
            recovery_stage: 'groq_413_compact_retry',
          });
          try {
            const out = await callGroq(
              reducedBudgeted.prompt,
              reducedBudgeted.maxOutputTokens,
              config.groqApiKey,
              groqModel,
              reducedBudgeted.metrics,
              {
                recovery_attempted: true,
                recovery_succeeded: true,
                recovery_stage: 'groq_413_compact_retry',
              },
              responseSchema,
            );
            config.onDeliveredBudget?.({ provider: 'groq', deliveredChunks: reducedBudgeted.deliveredChunks });
            return attachDeliveredChunks(out, reducedBudgeted.deliveredChunks);
          } catch (retryError) {
            if (!(retryError instanceof ProviderFailure)) throw retryError;
            if (!retryError.retryable) {
              recordFailure(retryError, false, {
                ...reducedBudgeted.metrics,
                recovery_attempted: true,
                recovery_succeeded: false,
                recovery_stage: 'groq_413_compact_retry_failed',
              });
              throw new TutorProviderError(buildTutorProviderErrorMessage(retryError, false), {
                category: retryError.category,
                provider: retryError.provider,
                providerHttpStatus: retryError.httpStatus,
                fallbackAttempted: false,
              });
            }
            recordFailure(retryError, true, {
              ...reducedBudgeted.metrics,
              recovery_attempted: true,
              recovery_succeeded: false,
              recovery_stage: 'groq_413_fallback_to_gemini',
            });
            triggerFailure = retryError;
          }
        } else {
          recordFailure(error, true, {
            ...groqBudgeted.metrics,
            recovery_attempted: true,
            recovery_succeeded: false,
            recovery_stage: 'groq_413_fallback_to_gemini',
          });
          triggerFailure = error;
        }
      } else {
        if (!error.retryable) {
          recordFailure(error, false, groqBudgeted.metrics);
          throw new TutorProviderError(buildTutorProviderErrorMessage(error, false), {
            category: error.category,
            provider: error.provider,
            providerHttpStatus: error.httpStatus,
            fallbackAttempted: false,
          });
        }
        recordFailure(error, true, groqBudgeted.metrics);
        triggerFailure = error;
      }
    }

    if (!config.geminiApiKey && triggerFailure) {
      throw new TutorProviderError(buildTutorProviderErrorMessage(triggerFailure, true), {
        category:triggerFailure.category,provider:triggerFailure.provider,
        providerHttpStatus:triggerFailure.httpStatus,fallbackAttempted:!!config.preferGemini,
      });
    }
    const configuredGeminiModel = config.geminiModel?.trim();
    const geminiModel = configuredGeminiModel || GEMINI_DEFAULT_MODEL;
    if (!config.geminiApiKey || !GEMINI_MODEL_PATTERN.test(geminiModel)) {
      recordFailure(
        new ProviderFailure(
          'gemini',
          GEMINI_MODEL_PATTERN.test(geminiModel) ? geminiModel : 'invalid',
          null,
          0,
          config.geminiApiKey ? 'invalid_model_configuration' : 'missing_credentials',
          false,
        ),
        true,
        recoveryAttempted ? { recovery_attempted: true, recovery_succeeded: false } : {},
      );
      throw new TutorProviderError('The AI service is temporarily unavailable. Please try again shortly.', {
        category: triggerFailure?.category === 'payload_too_large'
          ? 'payload_too_large'
          : config.geminiApiKey
            ? 'invalid_model_configuration'
            : 'missing_credentials',
        provider: 'gemini',
        providerHttpStatus: null,
        fallbackAttempted: true,
      });
    }

    const geminiBudgeted = fitTutorPromptToBudget(promptInput, maxOutputTokens, {
      ...GEMINI_REQUEST_BUDGET,
      model: geminiModel,
    });
    const geminiRecoveryExtras: Partial<ProviderLog> = recoveryAttempted
      ? { recovery_attempted: true, recovery_succeeded: true, recovery_stage: 'gemini_fallback_after_413' }
      : {};

    try {
      const out = await callGemini(
        geminiBudgeted.prompt,
        geminiBudgeted.maxOutputTokens,
        config.geminiApiKey,
        geminiModel,
        geminiBudgeted.metrics,
        geminiRecoveryExtras,
        responseSchema,
      );
      config.onDeliveredBudget?.({ provider: 'gemini', deliveredChunks: geminiBudgeted.deliveredChunks });
      return attachDeliveredChunks(out, geminiBudgeted.deliveredChunks);
    } catch (fallbackError) {
      if (!(fallbackError instanceof ProviderFailure)) throw fallbackError;
      recordFailure(fallbackError, true, {
        ...geminiBudgeted.metrics,
        ...(recoveryAttempted ? { recovery_attempted: true, recovery_succeeded: false } : {}),
      });

      // If the unpinned default Gemini model returns HTTP 404, try the stable production model once.
      if (
        !configuredGeminiModel &&
        fallbackError.httpStatus === 404 &&
        geminiModel !== GEMINI_SECONDARY_FALLBACK_MODEL
      ) {
        const secondaryBudgeted = fitTutorPromptToBudget(promptInput, maxOutputTokens, {
          ...GEMINI_REQUEST_BUDGET,
          model: GEMINI_SECONDARY_FALLBACK_MODEL,
        });
        try {
          const out = await callGemini(
            secondaryBudgeted.prompt,
            secondaryBudgeted.maxOutputTokens,
            config.geminiApiKey,
            GEMINI_SECONDARY_FALLBACK_MODEL,
            secondaryBudgeted.metrics,
            geminiRecoveryExtras,
            responseSchema,
          );
          config.onDeliveredBudget?.({ provider: 'gemini', deliveredChunks: secondaryBudgeted.deliveredChunks });
          return attachDeliveredChunks(out, secondaryBudgeted.deliveredChunks);
        } catch (secondaryError) {
          if (!(secondaryError instanceof ProviderFailure)) throw secondaryError;
          recordFailure(secondaryError, true, {
            ...secondaryBudgeted.metrics,
            ...(recoveryAttempted ? { recovery_attempted: true, recovery_succeeded: false } : {}),
          });
          throw new TutorProviderError(buildTutorProviderErrorMessage(secondaryError, true), {
            category: secondaryError.category,
            provider: secondaryError.provider,
            providerHttpStatus: secondaryError.httpStatus,
            fallbackAttempted: true,
          });
        }
      }

      throw new TutorProviderError(buildTutorProviderErrorMessage(fallbackError, true), {
        category: fallbackError.category,
        provider: fallbackError.provider,
        providerHttpStatus: fallbackError.httpStatus,
        fallbackAttempted: true,
      });
    }
  };
}
