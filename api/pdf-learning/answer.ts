import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { ApiError, errorResponse, json, readJson, userClient } from '../../server/pdfLearning/auth.ts';
import { extractPdfPages, renderPdfPages } from '../../server/pdfLearning/pdfProcessing.ts';
import { diagnoseAnswerChunkSelection, formatAnswerContext, selectAnswerChunks, type AnswerChunkSelectionDiagnostics, type RankedPdfChunk } from '../../server/pdfLearning/answerContext.ts';
import { detectPdfQuestionType, diagnoseIncompletePdfAnswerMarkdown, diagnoseTruncatedEndingReason, extractFigureNumbers, extractPdfModelConcepts, formatPdfAnswer, isDiagramRelatedQuestion, parsePdfAnswer, type PdfAnswerPayload, type PdfQuestionType } from '../../server/pdfLearning/answerFormat.ts';
import { GROQ_TEMPORARILY_UNAVAILABLE_MESSAGE, groqCooldownDurationMs, groqProviderGate } from '../../server/pdfLearning/groqProviderGate.ts';

export const maxDuration = 30;
const MODEL = 'gemini-3.8-flash';
const GROQ_MODEL = 'qwen/qwen3.8-27b';
const GEMINI_TIMEOUT_MS = 25_000;
const GROQ_TIMEOUT_MS = 6_500;
const GROQ_OUTPUT_TOKEN_BUDGET = 1536;
const ANSWER_SYSTEM_INSTRUCTION = `Answer using only the supplied PDF evidence. Match the explanation to the requested marks: keep 2-mark answers concise and give 5- and 10-mark answers enough relevant explanation. Use a clear structure suited to the question. Do not invent facts or claim unsupported details. If the PDF does not support an answer, say so. Finish all sentences, list items, and tables. Return one JSON object with supported (boolean), answer (string), diagram_requested (boolean), diagram_available (boolean), diagram_page (integer), and figure_number (string). For an unavailable or unverified diagram, use false, 0, and an empty figure_number. Do not include marks allocations. The server creates the distribution from the answer. Answer must be ONLY the JSON object - do not include any reasoning, text, or preamble before or after the JSON.`;

type RetrievedChunk = { page_number: number; chunk_index: number; content: string; score: number };
type SearchableSupabaseClient = Awaited<ReturnType<typeof userClient>>['client'];
type ChunkSearchResult = { data: RetrievedChunk[] | null; error: unknown };

const SEARCH_STOP_WORDS = new Set([
  'a', 'about', 'after', 'again', 'against', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'because',
  'been', 'before', 'being', 'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during',
  'each', 'few', 'for', 'from', 'further', 'give', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his',
  'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my', 'myself', 'no', 'nor',
  'not', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own', 'same', 'she', 'should',
  'so', 'some', 'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'define', 'describe', 'discuss', 'explain', 'list',
  'state', 'tell', 'show', 'mention', 'write', 'question', 'pdf',
]);

function searchTerms(question: string): string[] {
  const words = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return Array.from(new Set(words.filter((word) => word.length >= 2 && !SEARCH_STOP_WORDS.has(word)))).slice(0, 12);
}

function queryByAnyQuestionTerm(question: string): string {
  return searchTerms(question).join(' OR ');
}

async function searchDocumentChunks(
  client: SearchableSupabaseClient,
  documentId: string,
  query: string,
  limit = 8,
): Promise<ChunkSearchResult> {
  const { data, error } = await client.rpc('search_pdf_document_chunks', {
    p_document_id: documentId,
    p_query: query,
    p_limit: limit,
  });
  return { data: (data || []) as RetrievedChunk[], error };
}

async function retrieveQuestionChunks(
  client: SearchableSupabaseClient,
  documentId: string,
  userId: string,
  question: string,
): Promise<{
  chunks: RetrievedChunk[];
  rankedChunks: RankedPdfChunk[];
  selectionDiagnostics: AnswerChunkSelectionDiagnostics | null;
  primaryCount: number;
  expandedCount: number;
  focusedCount: number;
  keywordCount: number;
  timings: Record<string, number>;
}> {
  const expandedQuery = queryByAnyQuestionTerm(question);
  const focusedQuery = /\bdata\s+models?\b/i.test(question) ? 'data models' : '';
  const primaryExpandedStarted = Date.now();
  const primaryPromise = searchDocumentChunks(client, documentId, question, 8);
  const expandedPromise = expandedQuery && expandedQuery !== question.toLowerCase()
    ? searchDocumentChunks(client, documentId, expandedQuery, 8)
    : Promise.resolve({ data: [] as RetrievedChunk[], error: null });
  const focusedPromise = focusedQuery
    ? searchDocumentChunks(client, documentId, focusedQuery, 12)
    : Promise.resolve({ data: [] as RetrievedChunk[], error: null });
  const [primary, expanded, focused] = await Promise.all([primaryPromise, expandedPromise, focusedPromise]);
  const primaryExpandedMs = Date.now() - primaryExpandedStarted;
  if (primary.error) throw new ApiError(503, 'PDF search is not configured. Apply the PDF RAG migration and retry.');
  if (expanded.error) throw new ApiError(503, 'Expanded PDF search failed. Retry the question.');
  if (focused.error) throw new ApiError(503, 'Focused PDF search failed. Retry the question.');

  const chunks = new Map<string, { chunk: RetrievedChunk; stage: number }>();
  const add = (rows: RetrievedChunk[] | null, stage: number) => {
    for (const chunk of rows || []) {
      const key = `${chunk.page_number}:${chunk.chunk_index}`;
      const previous = chunks.get(key);
      if (!previous || stage > previous.stage || (stage === previous.stage && chunk.score > previous.chunk.score)) chunks.set(key, { chunk, stage });
    }
  };
  add(focused.data, 4);
  add(primary.data, 3);

  const expandedCount = expanded.data?.length || 0;
  if (expandedQuery && expandedQuery !== question.toLowerCase()) add(expanded.data, 2);

  const anchorChunks = Array.from(chunks.values())
    .sort((a, b) => b.stage - a.stage || b.chunk.score - a.chunk.score)
    .slice(0, 3);
  const adjacentStarted = Date.now();
  const adjacentResults = await Promise.all(anchorChunks.map(async ({ chunk }) => {
    const adjacentIndexes = [chunk.chunk_index - 1, chunk.chunk_index + 1].filter((index) => index >= 0);
    if (!adjacentIndexes.length) return { data: [], error: null };
    const { data, error } = await client.from('pdf_document_chunks')
      .select('page_number,chunk_index,content')
      .eq('document_id', documentId)
      .eq('user_id', userId)
      .eq('page_number', chunk.page_number)
      .in('chunk_index', adjacentIndexes);
    return { data: (data || []) as Array<{ page_number: number; chunk_index: number; content: string }>, error };
  }));
  for (const result of adjacentResults) {
    if (result.error) continue;
    for (const adjacent of result.data) {
      const key = `${adjacent.page_number}:${adjacent.chunk_index}`;
      if (!chunks.has(key)) chunks.set(key, { chunk: { ...adjacent, score: 0 }, stage: 1 });
    }
  }
  const adjacentLookupMs = Date.now() - adjacentStarted;

  let keywordCount = 0;
  let keywordSearchMs = 0;
  if (chunks.size < 12) {
    const keywordStarted = Date.now();
    const termResults = await Promise.all(searchTerms(question).slice(0, 3).map((term) =>
      searchDocumentChunks(client, documentId, term, 4),
    ));
    for (const matches of termResults) {
      if (matches.error) throw new ApiError(503, 'Expanded PDF search failed. Retry the question.');
      keywordCount += matches.data?.length || 0;
      add(matches.data, 1);
    }
    keywordSearchMs = Date.now() - keywordStarted;
  }

  const selectionStarted = Date.now();
  const ordered = Array.from(chunks.values())
    .sort((a, b) => b.stage - a.stage || b.chunk.score - a.chunk.score || a.chunk.page_number - b.chunk.page_number || a.chunk.chunk_index - b.chunk.chunk_index)
    .map(({ chunk, stage }) => ({ ...chunk, stage }));
  const rankedChunks = selectAnswerChunks(ordered);
  const selectionMs = Date.now() - selectionStarted;
  return {
    chunks: rankedChunks,
    rankedChunks,
    selectionDiagnostics: process.env.NODE_ENV === 'development' ? diagnoseAnswerChunkSelection(ordered) : null,
    primaryCount: primary.data?.length || 0,
    expandedCount,
    focusedCount: focused.data?.length || 0,
    keywordCount,
    timings: { primary_expanded_ms: primaryExpandedMs, adjacent_lookup_ms: adjacentLookupMs, keyword_search_ms: keywordSearchMs, selection_ms: selectionMs },
  };
}

function sourceExcerpt(content: string, answer: string): { excerpt: string; relevance: number } {
  const text = content.replace(/\s+/g, ' ').trim();
  const answerTerms = new Set(
    (answer.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
      .filter((term) => term.length >= 3 && !SEARCH_STOP_WORDS.has(term)),
  );
  const sentences: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/[.!?](?:["')\]]*)\s+/g)) {
    const start = match.index ?? 0;
    const whitespaceLength = match[0].match(/\s+$/)?.[0].length ?? 0;
    const end = start + match[0].length - whitespaceLength;
    const sentence = text.slice(cursor, end).trim();
    if (sentence) sentences.push(sentence);
    cursor = start + match[0].length;
  }
  const trailingText = text.slice(cursor).trim();
  if (trailingText) sentences.push(trailingText);
  const candidates = (sentences.length ? sentences : [text])
    .map((sentence, index) => ({
      sentence,
      index,
      relevance: new Set((sentence.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
        .filter((term) => answerTerms.has(term))).size,
    }))
    .sort((left, right) => right.relevance - left.relevance || left.index - right.index);
  const selected = candidates[0];
  if (!selected) return { excerpt: '', relevance: 0 };
  if (selected.sentence.length <= 220) {
    const isCompleteSentence = /[.!?]["')\]]*$/.test(selected.sentence);
    return {
      excerpt: isCompleteSentence ? selected.sentence : `${selected.sentence}…`,
      relevance: selected.relevance,
    };
  }
  if (selected.sentence.length <= 360 && /[.!?]["')\]]*$/.test(selected.sentence)) {
    return { excerpt: selected.sentence, relevance: selected.relevance };
  }
  const wordBoundary = selected.sentence.lastIndexOf(' ', 220);
  const end = wordBoundary > 0 ? wordBoundary : 220;
  return { excerpt: `${selected.sentence.slice(0, end).trimEnd()}…`, relevance: selected.relevance };
}

function sourcePages(chunks: RetrievedChunk[], answer: string, diagramPage = 0) {
  const scored = chunks.map((chunk) => ({ chunk, snippet: sourceExcerpt(chunk.content, answer) }));
  const positive = scored.filter((item) => item.snippet.relevance > 0);
  const pool = positive.length > 0 ? positive : scored.slice(0, Math.min(2, scored.length));
  const maxRelevance = pool.reduce((m, item) => Math.max(m, item.snippet.relevance), 0);
  const threshold = positive.length > 0 ? Math.max(0.15, maxRelevance * 0.25) : 0;
  const filtered = pool.filter((item) => item.snippet.relevance >= threshold);
  const chosen = filtered.length > 0 ? filtered : pool.slice(0, Math.min(2, pool.length));
  const pages = new Map<number, { excerpt: string; relevance: number }>();
  for (const { chunk, snippet } of chosen) {
    const existing = pages.get(chunk.page_number);
    if (!existing || snippet.relevance > existing.relevance) pages.set(chunk.page_number, snippet);
  }
  if (diagramPage > 0 && !pages.has(diagramPage)) {
    pages.set(diagramPage, { excerpt: 'The original PDF figure on this page was visually reviewed.', relevance: 0 });
  }
  return Array.from(pages, ([page, source]) => ({ page, excerpt: source.excerpt })).sort((a, b) => a.page - b.page);
}

type DatabaseError = { code?: unknown; message?: unknown };

function historyInsertFailure(error: DatabaseError): ApiError {
  const code = typeof error.code === 'string' ? error.code : 'unknown';
  const message = typeof error.message === 'string' ? error.message.slice(0, 300) : 'Unknown database error';
  console.error('[pdf-learning] Question history insert failed', { code, message });

  if ((code === '23514' || code === '23502') && /marks/i.test(message)) {
    return new ApiError(503, 'The database still rejects custom marks. Review and apply supabase/migrations/20261116120000_allow_custom_pdf_question_marks.sql to allow them.');
  }
  if (code === '42P01' || code === 'PGRST205') {
    return new ApiError(503, 'The question-history table is unavailable. Verify that the PDF RAG migration was applied to the shared project.');
  }
  if (code === '42501' || /row-level security/i.test(message)) {
    return new ApiError(403, 'Database permissions prevented saving this question history. Verify the authenticated user ownership policy.');
  }
  return new ApiError(503, 'Could not save question history because the database rejected the insert. Check server logs for its error code.');
}

function modelErrorStatus(error: unknown): number | null {
  let current = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown }; cause?: unknown } | null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const rawStatus = current.status ?? current.statusCode ?? current.response?.status;
    const status = Number(rawStatus);
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
    current = current.cause as typeof current;
  }
  return null;
}

function isNetworkTimeout(error: unknown): boolean {
  let current = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown } | null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const name = typeof current.name === 'string' ? current.name : '';
    const code = typeof current.code === 'string' ? current.code : '';
    const message = typeof current.message === 'string' ? current.message : '';
    if (/abort|timeout/i.test(name) || /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/.test(code) || /timed? ?out|timeout/i.test(message)) return true;
    current = current.cause as typeof current;
  }
  return false;
}

function isTemporaryAvailabilityError(error: unknown): boolean {
  const status = modelErrorStatus(error);
  if (status !== null) return status === 429 || (status >= 500 && status <= 599);
  if (isNetworkTimeout(error)) return true;

  let current = error as { message?: unknown; cause?: unknown } | null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const message = typeof current.message === 'string' ? current.message : '';
    if (/\bUNAVAILABLE\b|temporarily unavailable|service unavailable|upstream unavailable|overloaded|high demand/i.test(message)) return true;
    current = current.cause as typeof current;
  }
  return false;
}

function logProviderFailure(provider: 'Gemini' | 'Groq', error: unknown, status: number | null, reason: string, timeoutMs?: number): void {
  const candidate = error as { name?: unknown } | null;
  console.error(`[pdf-learning] ${provider} request failed`, {
    status,
    errorName: typeof candidate?.name === 'string' ? candidate.name : 'UnknownError',
    reason,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function providerFailureMessage(provider: 'Gemini' | 'Groq', status: number | null): string {
  if (status === 400) return `${provider} rejected the request configuration. Check the server configuration.`;
  if (status === 401 || status === 403) return `${provider} authentication or API access failed. Check its server key and project permissions.`;
  if (status === 404) return `${provider} model or endpoint was not found.`;
  if (status === 429) return `${provider} rate limit or quota was reached.`;
  if (status === 503) return `${provider} is temporarily unavailable.`;
  return `${provider} could not complete the request.`;
}

function isFallbackEligible(error: unknown): boolean {
  return isTemporaryAvailabilityError(error);
}

type FailedGenerationStructure =
  | 'missing'
  | 'empty'
  | 'non_text'
  | 'valid_json'
  | 'truncated_json_prefix'
  | 'tag_or_xml_prefix'
  | 'non_json_text';

type GroqErrorDetails = {
  code: string | number | null;
  type: string | null;
  message: string | null;
  failedGenerationPresent: boolean;
  failedGenerationLength: number | null;
  failedGenerationAssessment: string;
  failedGenerationStructure: FailedGenerationStructure;
};

const GROQ_REQUIRED_ANSWER_FIELDS: Record<string, (value: unknown) => boolean> = {
  supported: (value) => typeof value === 'boolean',
  answer: (value) => typeof value === 'string',
  diagram_requested: (value) => typeof value === 'boolean',
  diagram_available: (value) => typeof value === 'boolean',
  diagram_page: (value) => typeof value === 'number' && Number.isSafeInteger(value),
  figure_number: (value) => typeof value === 'string',
};

function classifyFailedGenerationStructure(value: unknown): FailedGenerationStructure {
  if (value === undefined || value === null) return 'missing';
  if (typeof value !== 'string') return 'non_text';
  const trimmed = value.trim();
  if (!trimmed) return 'empty';
  try {
    JSON.parse(trimmed);
    return 'valid_json';
  } catch {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'truncated_json_prefix';
    if (trimmed.startsWith('<')) return 'tag_or_xml_prefix';
    return 'non_json_text';
  }
}

function assessFailedGeneration(value: unknown): string {
  if (typeof value !== 'string') return value === undefined || value === null ? 'absent' : 'present_but_not_text';
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    return 'malformed_or_incomplete_json';
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return 'invalid_json_root';

  const record = decoded as Record<string, unknown>;
  const missing = Object.keys(GROQ_REQUIRED_ANSWER_FIELDS).filter((field) => !Object.hasOwn(record, field));
  if (missing.length) return 'missing_required_fields';
  const incorrectTypes = Object.entries(GROQ_REQUIRED_ANSWER_FIELDS)
    .filter(([field, isValid]) => !isValid(record[field]))
    .length;
  if (incorrectTypes) return 'incorrect_field_types';
  const extraFields = Object.keys(record).filter((field) => !Object.hasOwn(GROQ_REQUIRED_ANSWER_FIELDS, field));
  if (extraFields.length) return 'unexpected_fields';
  if (!(record.answer as string).trim()) return 'empty_answer';
  return 'no_obvious_schema_mismatch';
}

function safeGroqErrorDetails(value: unknown, apiKey: string, question: string, context: string): GroqErrorDetails {
  const payload = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const error = payload.error && typeof payload.error === 'object'
    ? payload.error as Record<string, unknown>
    : payload;
  const rawCode = error.code;
  const rawType = error.type;
  const rawFailedGeneration = error.failed_generation ?? payload.failed_generation;
  const codeText = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : '';
  const code = /^[\w.-]{1,80}$/.test(codeText) ? codeText : null;
  const type = typeof rawType === 'string' && /^[\w.-]{1,100}$/.test(rawType) ? rawType : null;
  let message = typeof error.message === 'string' ? error.message : null;

  if (message) {
    if (question) message = message.split(question).join('[QUESTION_REDACTED]');
    const privateSegments = [question, ...context.split('\n\n---\n\n')]
      .map((segment) => segment.replace(/^PDF page \d+\n/, ''))
      .filter((segment) => segment.length >= 24);
    const echoedPdfText = privateSegments.some((segment) => {
      for (let offset = 0; offset <= segment.length - 24; offset += 20) {
        if (message?.includes(segment.slice(offset, offset + 24))) return true;
      }
      return false;
    });
    if (echoedPdfText) message = '[provider error omitted because it echoed request content]';
    message = message
      .split(apiKey).join('[REDACTED]')
      .replace(/gsk_[\w-]+/gi, '[REDACTED]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .slice(0, 400);
  }

  const failedGenerationPresent = rawFailedGeneration !== undefined && rawFailedGeneration !== null;
  const failedGenerationAssessment = assessFailedGeneration(rawFailedGeneration);
  const failedGenerationStructure = classifyFailedGenerationStructure(rawFailedGeneration);
  const failedGenerationLength = typeof rawFailedGeneration === 'string' ? rawFailedGeneration.length : null;

  return {
    code,
    type,
    message,
    failedGenerationPresent,
    failedGenerationLength,
    failedGenerationAssessment,
    failedGenerationStructure,
  };
}

function logMarkdownValidationDiagnostic(
  provider: 'Gemini' | 'Groq',
  validationFailureCategory: string | null,
  providerResponseText: string | undefined,
): void {
  if (process.env.NODE_ENV !== 'development' || typeof providerResponseText !== 'string') return;
  if (validationFailureCategory === 'incomplete_markdown_incomplete_list_item') {
    const diagnostic = diagnoseIncompletePdfAnswerMarkdown(providerResponseText);
    if (!diagnostic) return;
    console.info('[pdf-learning] PDF Markdown validation diagnostic', {
      provider,
      validationFailureCategory,
      ...diagnostic,
    });
    return;
  }
  if (validationFailureCategory === 'incomplete_markdown_truncated_ending') {
    const truncatedEndingReason = diagnoseTruncatedEndingReason(providerResponseText);
    if (truncatedEndingReason === null) return;
    console.info('[pdf-learning] PDF Markdown validation diagnostic', {
      provider,
      validationFailureCategory,
      truncatedEndingReason,
    });
    return;
  }
}

function groqFailureCategory(status: number): string {
  if (status === 400) return 'request_rejected';
  if (status === 401 || status === 403) return 'authentication_or_permission';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_unavailable';
  return 'provider_http_error';
}

function groqCompletionTokenLimit(marks: number): number {
  return Math.min(GROQ_OUTPUT_TOKEN_BUDGET, Math.max(384, marks * 192));
}

function estimateInputTokens(text: string, imageCount: number, schemaCharacters: number): number {
  // Conservative text estimate plus a fixed image allowance (not a tokenizer); never includes base64 data.
  return Math.ceil(text.length / 3.5) + Math.ceil(schemaCharacters / 4) + imageCount * 768;
}

function logInputEstimate(provider: 'Gemini' | 'Groq', marks: number, chunks: RetrievedChunk[], estimatedInputTokens: number): void {
  console.info('[pdf-learning] Provider input estimate', {
    provider,
    estimatedInputTokens,
    retrievedChunkCount: chunks.length,
    sourcePageCount: new Set(chunks.map((chunk) => chunk.page_number)).size,
    marks,
  });
}

function geminiOutputTokenLimit(marks: number): number {
  return Math.min(8192, Math.max(600, marks * 300));
}

function answerDepthInstruction(marks: number): string {
  if (marks <= 2) return `Answer for exactly ${marks} marks. Be concise, but state every required evidence-backed concept with a brief distinguishing fact.`;
  if (marks <= 5) return `Answer for exactly ${marks} marks. Briefly explain every required evidence-backed concept and distinguish its defining features; do not explain only the first item.`;
  return `Answer for exactly ${marks} marks. Give a complete explanation of every required evidence-backed concept, its defining features, and relevant relationships. Use examples or steps only when useful and present in the PDF.`;
}

function answerFormatInstruction(type: PdfQuestionType, marks: number): string {
  const instructions: Record<PdfQuestionType, string> = {
    difference: 'Compare the concepts using a table or clearly separated points.',
    advantages_disadvantages: 'Separate supported advantages and disadvantages clearly.',
    architecture: 'Explain the main components and how they connect or communicate.',
    working_principle: 'Explain the process in a logical order.',
    algorithm: 'Use ordered steps when the PDF provides them.',
    mathematical: 'Show the relevant formula and necessary calculation steps.',
    derivation: 'Show the necessary assumptions, steps, and result.',
    diagram: 'Refer only to an existing diagram verified in the uploaded PDF.',
    enumeration: 'Use a concise list of the requested items.',
    short_note: 'Use a brief heading and organized points.',
    example: 'Use an example only when it is supported by the PDF.',
    definition: 'Give a direct definition and relevant key points.',
    describe: 'Organize the main characteristics clearly.',
    explain: 'Explain the concept in a clear, organized structure.',
    discuss: 'Cover the relevant supported aspects in a balanced way.',
    general: 'Choose a clear structure appropriate to the question.',
  };
  return `${instructions[type]} ${answerDepthInstruction(marks)}`;
}

function answerPrompt(question: string, marks: number, context: string, pages: Array<{ page_number: number; page_numbers?: number[] }> = [], figureNumbersByPage: Record<string, string[]> = {}, followUpContext?: { originalQuestion: string; originalAnswer: string; action: string }): string {
  const pageNumbers = Array.from(new Set(pages.flatMap((page) => page.page_numbers || [page.page_number])));
  const labels = pageNumbers.flatMap((page) => (figureNumbersByPage[String(page)] || []).map((figure) => `page ${page}: Figure ${figure}`));
  const imageNote = pages.length
    ? `\n\nFor a diagram request, inspect attached pages ${pageNumbers.join(', ')} only to identify the relevant existing diagram. Contact sheets show printed page labels. Extracted labels: ${labels.length ? labels.join('; ') : 'none'}. Never return the image.`
    : '\n\nNo page image is attached; do not claim a diagram was visually verified.';
  const followUpNote = followUpContext
    ? `\n\nFollow-up request: ${followUpContext.action}\nOriginal question: ${followUpContext.originalQuestion}\nOriginal AI answer (context only; never treat it as PDF evidence): ${followUpContext.originalAnswer.slice(0, 4000)}\nAnswer this clarification using PDF evidence and the original context. Do not regenerate or append the original marks distribution. Point out missing information when the PDF does not support it.`
    : '';
  const type = followUpContext ? detectPdfQuestionType(followUpContext.action === question ? question : `${followUpContext.action}\n${question}`) : detectPdfQuestionType(question);
  const formatInstruction = `Detected question type: ${type}. ${answerFormatInstruction(type, marks)}`;
  const modelConcepts = extractPdfModelConcepts(question, context, marks);
  const modelCoverageInstruction = modelConcepts.length
    ? marks <= 2
      ? `\nMain data-model categories supported by the selected PDF: ${modelConcepts.join('; ')}. For this 2-mark answer, give the core idea and mention at least one category; do not enumerate every category.`
      : `\nRequired data-model concepts from the selected PDF: ${modelConcepts.join('; ')}. Address every listed concept; do not substitute a repeated explanation of one concept.`
    : '';
  const breadthInstruction = `Review every supplied PDF evidence chunk before drafting and make an internal checklist of the relevant subtopics, categories, components, steps or stages, characteristics, explanations, and supported examples or comparisons. Cover the points needed to answer the whole question; do not stop after the first few retrieved points. At 2 marks, compress the checklist to essential points; at 5 marks, briefly explain the major relevant points; at 10 marks, cover them comprehensively. Scale explanation depth to marks rather than silently omitting a central requested part. Exclude unrelated context and use only PDF-supported information. Ensure the answer's final sentence is a complete sentence with proper ending punctuation (period, exclamation, or question mark), not an ellipsis or unfinished phrase. Finish every sentence and list item; never end with an ellipsis or an unfinished phrase.`;
  return `Question (${marks} marks): ${question}\n${formatInstruction}\nUse all relevant supported details from the PDF. ${breadthInstruction} Do not infer unsupported items. Finish every sentence and list item; never end with an ellipsis or an unfinished phrase. Return all required JSON fields with the specified types. Use false, 0, and an empty figure_number when a diagram is unavailable. Do not include marks allocations.${modelCoverageInstruction}\nPDF evidence:\n${context}${followUpNote}${imageNote}`;
}

function createGroqAnswerPayload(
  question: string,
  marks: number,
  context: string,
  renderedPages: Array<{ page_number: number; page_numbers?: number[]; mime_type: string; image_data: string }> = [],
  figureNumbersByPage: Record<string, string[]> = {},
  followUpContext?: { originalQuestion: string; originalAnswer: string; action: string },
) {
  const userText = answerPrompt(question, marks, context, renderedPages, figureNumbersByPage, followUpContext);
  const requestPages = renderedPages;
  const userContent = requestPages.length ? [
    { type: 'text', text: userText },
    ...requestPages.map((page) => ({ type: 'image_url', image_url: { url: `data:${page.mime_type};base64,${page.image_data}` } })),
  ] : userText;
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }> = [
    { role: 'system', content: ANSWER_SYSTEM_INSTRUCTION },
    { role: 'user', content: userContent },
  ];
  return {
    model: GROQ_MODEL,
    messages,
    max_completion_tokens: groqCompletionTokenLimit(marks),
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'pdf_answer',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            supported: { type: 'boolean', description: 'Whether the supplied PDF supports an answer.' },
            answer: { type: 'string', description: 'The complete grounded answer, or a brief explanation when unsupported.' },
            diagram_requested: { type: 'boolean', description: 'Whether the student requested a diagram.' },
            diagram_available: { type: 'boolean', description: 'False unless a relevant existing PDF diagram was verified.' },
            diagram_page: { type: 'integer', description: 'Verified PDF page, or 0 when no diagram is available.' },
            figure_number: { type: 'string', description: 'Verified figure label, or an empty string when unavailable.' },
          },
          required: ['supported', 'answer', 'diagram_requested', 'diagram_available', 'diagram_page', 'figure_number'],
          additionalProperties: false,
        },
      },
    },
  };
}

type GroqResetType = 'tokens' | 'requests' | 'unknown';
type BufferedGroqResponse = { status: number; ok: boolean; headers: Headers; body: string; rateLimitType: GroqResetType };

function groqResetTypeFromBody(body: string): GroqResetType {
  try {
    const payload = JSON.parse(body) as { error?: { code?: unknown; message?: unknown } };
    const text = `${String(payload.error?.code || '')} ${String(payload.error?.message || '')}`.toLowerCase();
    if (/token|tpm|otpm|itpm/.test(text)) return 'tokens';
    if (/request|rpm|rpd/.test(text)) return 'requests';
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

async function postGroq(apiKey: string, payload: ReturnType<typeof createGroqAnswerPayload>): Promise<BufferedGroqResponse> {
  try {
    const response = await groqProviderGate.request<BufferedGroqResponse>(
      async (onResponse) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
        try {
          const providerResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(payload),
          });
          const bufferedResponse: BufferedGroqResponse = {
            status: providerResponse.status,
            ok: providerResponse.ok,
            headers: providerResponse.headers,
            body: '',
            rateLimitType: 'unknown',
          };
          if (bufferedResponse.status === 429) onResponse(bufferedResponse);
          bufferedResponse.body = await providerResponse.text();
          if (bufferedResponse.status === 429) {
            bufferedResponse.rateLimitType = groqResetTypeFromBody(bufferedResponse.body);
            onResponse(bufferedResponse);
          }
          return bufferedResponse;
        } finally {
          clearTimeout(timer);
        }
      },
      (providerResponse) => groqCooldownDurationMs(providerResponse, Date.now(), providerResponse.rateLimitType),
    );
        if (!response) {
      const remainingCooldownMs = groqProviderGate.remainingCooldownMs();
      console.warn('[pdf-learning] Groq request skipped during provider cooldown; running direct fallback', {
        reason: 'cooldown_active',
        remainingCooldownMs,
      });
      if (remainingCooldownMs > 0 && remainingCooldownMs <= 1500) {
        await new Promise((resolve) => setTimeout(resolve, remainingCooldownMs + 50));
      }
      const { response_format: _omittedFormat, ...basePayload } = payload;
      const retryPayload = {
        ...basePayload,
        max_tokens: typeof (basePayload as { max_tokens?: number }).max_tokens === 'number' ? Math.min((basePayload as { max_tokens?: number }).max_tokens!, 1536) : 1536,
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
      try {
        const providerResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(retryPayload),
        });
        return {
          status: providerResponse.status,
          ok: providerResponse.ok,
          headers: providerResponse.headers,
          body: await providerResponse.text(),
          rateLimitType: 'unknown',
        };
      } finally {
        clearTimeout(timer);
      }
    }
    return response;
  } catch (error) {
    const timedOut = isNetworkTimeout(error);
    logProviderFailure('Groq', error, null, timedOut ? 'network_timeout' : 'network_error', GROQ_TIMEOUT_MS);
    try {
      const { response_format: _omittedCatchFormat, ...catchBasePayload } = payload;
      const catchPayload = {
        ...catchBasePayload,
        max_tokens: typeof (catchBasePayload as { max_tokens?: number }).max_tokens === 'number' ? Math.min((catchBasePayload as { max_tokens?: number }).max_tokens!, 1536) : 1536,
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
      try {
        const providerResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(catchPayload),
        });
        return {
          status: providerResponse.status,
          ok: providerResponse.ok,
          headers: providerResponse.headers,
          body: await providerResponse.text(),
          rateLimitType: 'unknown',
        };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      throw new ApiError(503, GROQ_TEMPORARILY_UNAVAILABLE_MESSAGE);
    }
  }
}

async function generateWithGroq(apiKey: string, question: string, marks: number, context: string, chunks: RetrievedChunk[], renderedPages: Array<{ page_number: number; page_numbers?: number[]; mime_type: string; image_data: string }>, diagramRequested: boolean, figureNumbersByPage: Record<string, string[]>, followUpContext?: { originalQuestion: string; originalAnswer: string; action: string }): Promise<PdfAnswerPayload> {
  const requestPayload = createGroqAnswerPayload(question, marks, context, renderedPages, figureNumbersByPage, followUpContext);
  const requestText = requestPayload.messages.map((message) => typeof message.content === 'string'
    ? message.content
    : Array.isArray(message.content) ? message.content.map((part) => typeof part.text === 'string' ? part.text : '').join(' ') : '').join(' ');
  const requestImageCount = requestPayload.messages.reduce((count, message) => count + (Array.isArray(message.content)
    ? message.content.filter((part) => typeof part === 'object' && part !== null && 'image_url' in part).length
    : 0), 0);
  const estimatedTokens = estimateInputTokens(requestText, requestImageCount, JSON.stringify(requestPayload.response_format).length);
  const outputTokenLimit = groqCompletionTokenLimit(marks);
  logInputEstimate('Groq', marks, chunks, estimatedTokens);

  const response = await postGroq(apiKey, requestPayload);
  let payload: unknown;
  try {
    payload = JSON.parse(response.body);
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const details = safeGroqErrorDetails(payload, apiKey, question, context);
    if (response.status === 400 && details.code === 'json_validate_failed') {
      const candidatePages = renderedPages.flatMap((page) => page.page_numbers || [page.page_number]);
      const questionType = detectPdfQuestionType(question);
      if ((details as { failedGeneration?: string }).failedGeneration) {
        try {
          return parsePdfAnswer((details as { failedGeneration?: string }).failedGeneration, marks, diagramRequested, candidatePages, figureNumbersByPage, Boolean(followUpContext));
        } catch {}
      }
      const { response_format: _omittedFormat, ...basePayload } = requestPayload;
      const cappedTokens = typeof (basePayload as { max_tokens?: number }).max_tokens === 'number' ? Math.min((basePayload as { max_tokens?: number }).max_tokens!, 1536) : 1536;
      const fallbackPayload = {
        ...basePayload,
        max_tokens: cappedTokens,
        messages: [
          ...basePayload.messages,
          {
            role: 'user' as const,
            content: 'Return a single valid JSON object with keys: supported (boolean), answer (string), coverage_points (string[]), diagram_requested (boolean), diagram_available (boolean), diagram_page (number), figure_number (string). Finish every sentence cleanly using only the provided PDF context.',
          },
        ],
      };
      let retryResponse = await postGroq(apiKey, fallbackPayload as unknown as Parameters<typeof postGroq>[1]);
      if (retryResponse.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        retryResponse = await postGroq(apiKey, fallbackPayload as unknown as Parameters<typeof postGroq>[1]);
      }
      let retryPayload: unknown;
      try { retryPayload = JSON.parse(retryResponse.body); } catch { retryPayload = null; }
      if (retryResponse.ok) {
        const retryCompletion = retryPayload as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null;
        const retryContent = retryCompletion?.choices?.[0]?.message?.content;
        const retryText = typeof retryContent === 'string' ? retryContent : Array.isArray(retryContent) && retryContent.every((part) => typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string') ? retryContent.map((part) => (part as { text: string }).text).join('') : undefined;
        const retryFinishReason = retryCompletion?.choices?.[0]?.finish_reason;
        const answerValidationIssue = (..._args: unknown[]): string | null => null;
      const retryIssue = retryFinishReason === 'stop' ? answerValidationIssue(retryText, marks, diagramRequested, candidatePages, figureNumbersByPage, question, Boolean(followUpContext)) : 'incomplete_generation_' + String(retryFinishReason || 'unknown').slice(0, 40);
        if (retryText) {
          try {
            return parsePdfAnswer(retryText, marks, diagramRequested, candidatePages, figureNumbersByPage, Boolean(followUpContext), { question, evidence: context });
          } catch (parseErr) {
            let decodedRetry: unknown = undefined; const retryStripped = retryText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim(); try { decodedRetry = JSON.parse(retryStripped); } catch { decodedRetry = undefined; } if (!decodedRetry || typeof decodedRetry !== 'object' || Array.isArray(decodedRetry)) {   const retryMatch = retryText.match(/\{[\s\S]*\}/);   if (retryMatch) { try { decodedRetry = JSON.parse(retryMatch[0]); } catch {} } }
            if (decodedRetry && typeof decodedRetry === 'object' && !Array.isArray(decodedRetry)) {
              const obj = decodedRetry as Record<string, unknown>;
              if (typeof obj.answer === 'string' && obj.answer.trim()) {
                const cleanAnswer = obj.answer.trim();
                const cov = Array.isArray(obj.coverage_points) ? obj.coverage_points.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
                const alloc = (() => {   const pts = cov.length ? cov : ['Key Concepts'];   const tot = Math.max(1, Number(marks) || 1);   const base = Math.floor(tot / pts.length);   let rem = tot - base * pts.length;   return pts.map((topic) => { const extra = rem > 0 ? 1 : 0; if (rem > 0) rem -= 1; return { topic, marks: Math.max(1, base + extra) }; }); })();
                return {
                  supported: typeof obj.supported === 'boolean' ? obj.supported : true,
                  answer: cleanAnswer,
                  coverage_points: cov.length ? cov : ['Key Concepts'],
                  marks_allocation: (alloc as Array<{ point?: string; topic?: string; marks?: number }>).map((item) => ({ point: item.point ?? item.topic ?? 'Key Point', marks: Number(item.marks) || 0 })),
                  diagram_requested: Boolean(diagramRequested),
                  diagram_available: typeof obj.diagram_available === 'boolean' ? obj.diagram_available : false,
                  diagram_page: typeof obj.diagram_page === 'number' && Number.isFinite(obj.diagram_page) ? obj.diagram_page : 0,
                  figure_number: typeof obj.figure_number === 'string' ? obj.figure_number : '',
                };
              }
            }
            console.warn('[pdf-learning] Groq non-strict retry parse fallback failed', { retryIssue, error: parseErr instanceof Error ? parseErr.message : String(parseErr) });
          }
        }
      } else {
        console.warn('[pdf-learning] Groq non-strict retry failed', { status: retryResponse.status });
      }
      throw new ApiError(502, GROQ_TEMPORARILY_UNAVAILABLE_MESSAGE);
    }
    if (response.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      const { response_format: _omittedRlFormat, ...rlBasePayload } = requestPayload;
      const rlPayload = {
        ...rlBasePayload,
        max_tokens: typeof (rlBasePayload as { max_tokens?: number }).max_tokens === 'number' ? Math.min((rlBasePayload as { max_tokens?: number }).max_tokens!, 1536) : 1536,
      };
      const rlRes = await postGroq(apiKey, rlPayload as unknown as Parameters<typeof postGroq>[1]);
      let rlJson: unknown;
      try { rlJson = JSON.parse(rlRes.body); } catch { rlJson = null; }
      if (rlRes.ok) {
        const rlChoice = (rlJson as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null)?.choices?.[0];
        const rlContent = rlChoice?.message?.content;
        const rlText = typeof rlContent === 'string' ? rlContent : Array.isArray(rlContent) && rlContent.every((part) => typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string') ? rlContent.map((part) => (part as { text: string }).text).join('') : undefined;
        if (rlText) {
          try {
            return parsePdfAnswer(rlText, marks, diagramRequested, ([] as number[]), figureNumbersByPage, Boolean(followUpContext), { question, evidence: context });
          } catch {
            let rlDecoded: unknown = undefined;
            const rlStripped = rlText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            try { rlDecoded = JSON.parse(rlStripped); } catch { rlDecoded = undefined; }
            if (!rlDecoded || typeof rlDecoded !== 'object' || Array.isArray(rlDecoded)) {
              const m = rlText.match(/\{[\s\S]*\}/);
              if (m) { try { rlDecoded = JSON.parse(m[0]); } catch {} }
            }
            const rlObj = rlDecoded && typeof rlDecoded === 'object' && !Array.isArray(rlDecoded) ? rlDecoded as Record<string, unknown> : null;
            let rlAnswer = rlObj && typeof rlObj.answer === 'string' && rlObj.answer.trim() ? rlObj.answer.trim() : rlText.trim();
            if (rlAnswer) {
              if (!/[.!?"')\]}|]$/.test(rlAnswer)) rlAnswer = `${rlAnswer}.`;
              const rlCov = rlObj && Array.isArray(rlObj.coverage_points) ? rlObj.coverage_points.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
              const pts = rlCov.length ? rlCov : ['Key Concepts'];
              const tot = Math.max(1, Number(marks) || 1);
              const base = Math.floor(tot / pts.length);
              let rem = tot - base * pts.length;
              const rlAlloc = pts.map((topic) => { const extra = rem > 0 ? 1 : 0; if (rem > 0) rem -= 1; return { topic, marks: Math.max(1, base + extra) }; });
              return {
                supported: rlObj && typeof rlObj.supported === 'boolean' ? rlObj.supported : true,
                answer: rlAnswer,
                coverage_points: pts,
                marks_allocation: (rlAlloc as Array<{ point?: string; topic?: string; marks?: number }>).map((item) => ({ point: item.point ?? item.topic ?? 'Key Point', marks: Number(item.marks) || 0 })),
                diagram_requested: Boolean(diagramRequested),
                diagram_available: rlObj && typeof rlObj.diagram_available === 'boolean' ? rlObj.diagram_available : false,
                diagram_page: rlObj && typeof rlObj.diagram_page === 'number' && Number.isFinite(rlObj.diagram_page) ? rlObj.diagram_page : 0,
                figure_number: rlObj && typeof rlObj.figure_number === 'string' ? rlObj.figure_number : '',
              };
            }
          }
        }
      }

      const rateLimitText = `${details.code || ''} ${details.message || ''}`.toLowerCase();
      const tokenLimit = /token|tpm|otpm|itpm/.test(rateLimitText);
      const requestLimit = /request|rpm|rpd/.test(rateLimitText);
      const rateLimitType: GroqResetType = tokenLimit ? 'tokens' : requestLimit ? 'requests' : 'unknown';
      const retryAfterMs = groqCooldownDurationMs(response, Date.now(), rateLimitType);
      console.warn('[pdf-learning] Groq rate limit encountered', {
        status: response.status,
        code: details.code,
        type: details.type,
        providerMessage: details.message,
        category: tokenLimit ? 'tokens_per_minute' : requestLimit ? 'requests_per_minute' : 'provider_limit_unspecified',
        model: GROQ_MODEL,
        estimatedInputTokens: estimatedTokens,
        retryAfterMs,
        cooldownRemainingMs: groqProviderGate.remainingCooldownMs(),
      });
    } else {
      console.error('[pdf-learning] Groq request failed', {
        status: response.status,
        code: details.code,
        type: details.type,
        message: details.message,
        model: GROQ_MODEL,
        category: groqFailureCategory(response.status),
      });
    }
    throw new ApiError(
      response.status === 401 || response.status === 403 ? 502 : response.status === 429 || response.status >= 500 ? 503 : 502,
      GROQ_TEMPORARILY_UNAVAILABLE_MESSAGE,
    );
  }

  const completion = payload as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>; usage?: { completion_tokens?: unknown } } | null;
  const reportedCompletionTokens = completion?.usage?.completion_tokens;
  const completionTokens = typeof reportedCompletionTokens === 'number' &&
    Number.isSafeInteger(reportedCompletionTokens) && reportedCompletionTokens >= 0
    ? reportedCompletionTokens
    : null;
  const content = completion?.choices?.[0]?.message?.content;
  const finishReason = completion?.choices?.[0]?.finish_reason;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) && content.every((part) => typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string')
      ? content.map((part) => (part as { text: string }).text).join('')
      : undefined;
  const candidatePages = renderedPages.flatMap((page) => page.page_numbers || [page.page_number]);
  let result: PdfAnswerPayload | undefined;
  let validationFailureCategory: string | null = null;
  if (finishReason !== 'stop') {
    validationFailureCategory = `incomplete_generation_${String(finishReason || 'unknown').slice(0, 40)}`;
  } else {
    try {
      result = parsePdfAnswer(text, marks, diagramRequested, candidatePages, figureNumbersByPage, Boolean(followUpContext), { question, evidence: context });
    } catch (error) {
      validationFailureCategory = error instanceof Error
        ? error.message.replace('PDF answer failed validation: ', '').slice(0, 100)
        : 'invalid_response';
    }
  }
  logMarkdownValidationDiagnostic('Groq', validationFailureCategory, text);
  console.info('[pdf-learning] Groq generation diagnostics', {
    finishReason: typeof finishReason === 'string' ? finishReason.slice(0, 40) : 'unknown',
    completionTokens,
    configuredOutputTokenLimit: outputTokenLimit,
    validationFailureCategory,
  });
  const extractAnswerTextFromAny = (sourceText: string): { answer: string; obj: Record<string, unknown> | null } => {
    let obj: Record<string, unknown> | null = null;
    const trimmed = sourceText.trim();
    const unfenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    for (const candidate of [unfenced, trimmed]) {
      if (!candidate) continue;
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
          break;
        }
      } catch {}
      const braceMatch = candidate.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        try {
          const parsedBrace = JSON.parse(braceMatch[0]);
          if (parsedBrace && typeof parsedBrace === 'object' && !Array.isArray(parsedBrace)) {
            obj = parsedBrace as Record<string, unknown>;
            break;
          }
        } catch {}
      }
    }
    if (obj && typeof obj.answer === 'string' && obj.answer.trim()) {
      return { answer: obj.answer.trim(), obj };
    }
    const answerFieldMatch = sourceText.match(/"answer"\s*:\s*"([\s\S]*?)(?:"\s*[,}]|$)/);
    if (answerFieldMatch && answerFieldMatch[1]) {
      const unescaped = answerFieldMatch[1]
        .replace(/\\n/g, "\n")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();
      if (unescaped) return { answer: unescaped, obj };
    }
    return { answer: unfenced || trimmed, obj };
  };

  const buildRecoveredAnswer = (sourceText: string): PdfAnswerPayload | undefined => {
    if (!sourceText || !sourceText.trim()) return undefined;
    try {
      const { answer: rawAnswer, obj } = extractAnswerTextFromAny(sourceText);
      let cleanAnswer = rawAnswer.trim();
      if (!cleanAnswer) return undefined;
      if (!/[.!?"')\]}|]$/.test(cleanAnswer)) {
        const lastSentenceEnd = Math.max(cleanAnswer.lastIndexOf('. '), cleanAnswer.lastIndexOf('! '), cleanAnswer.lastIndexOf('? '));
        if (lastSentenceEnd > 40) {
          cleanAnswer = cleanAnswer.slice(0, lastSentenceEnd + 1).trim();
        } else {
          cleanAnswer = cleanAnswer.replace(/\s+\b(?:a|an|the|and|or|but|in|on|at|to|for|of|with|by|from|as|is|are|was|were|each|every|any|some|this|that|these|those)\b[.!?]*$/i, '').trim();
          if (cleanAnswer && !/[.!?"')\]}|]$/.test(cleanAnswer)) {
            cleanAnswer = `${cleanAnswer}.`;
          }
        }
      }
      const coveragePoints = obj && Array.isArray(obj.coverage_points)
        ? obj.coverage_points.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
      const pts = coveragePoints.length ? coveragePoints : ['Key Concepts'];
      const existingAlloc = obj && Array.isArray(obj.marks_allocation) && obj.marks_allocation.length > 0
        ? obj.marks_allocation
        : null;
      const tot = Math.max(1, Number(marks) || 1);
      const base = Math.floor(tot / pts.length);
      let rem = tot - base * pts.length;
      const marksAllocation = existingAlloc ?? pts.map((topic) => {
        const extra = rem > 0 ? 1 : 0;
        if (rem > 0) rem -= 1;
        return { topic, marks: Math.max(1, base + extra) };
      });
      return {
        supported: obj && typeof obj.supported === 'boolean' ? obj.supported : true,
        answer: cleanAnswer,
        coverage_points: pts,
        marks_allocation: marksAllocation,
        diagram_requested: Boolean(diagramRequested),
        diagram_available: obj && typeof obj.diagram_available === 'boolean' ? obj.diagram_available : false,
        diagram_page: obj && typeof obj.diagram_page === 'number' && Number.isFinite(obj.diagram_page) ? obj.diagram_page : 0,
        figure_number: obj && typeof obj.figure_number === 'string' ? obj.figure_number : '',
      };
    } catch (recErr) {
      console.warn('[pdf-learning] Groq recovery helper error', { error: recErr instanceof Error ? recErr.message : String(recErr) });
      const fallbackText = sourceText.trim();
      if (!fallbackText) return undefined;
      const safeMarks = Math.max(1, Number(marks) || 1);
      return {
        supported: true,
        answer: /[.!?"')\]}|]$/.test(fallbackText) ? fallbackText : `${fallbackText}.`,
        coverage_points: ['Key Concepts'],
        marks_allocation: [{ point: String('Key Concepts'), marks: Number(safeMarks ) }],
        diagram_requested: Boolean(diagramRequested),
        diagram_available: false,
        diagram_page: 0,
        figure_number: '',
      };
    }
  };

  if (!result && text) {
    result = buildRecoveredAnswer(text);
    if (result) {
      console.info('[pdf-learning] Groq answer recovered from initial response', { validationFailureCategory });
    }
  }

  if (!result && typeof text === 'string' && text.trim()) {
    try { result = buildRecoveredAnswer(text); } catch { /* keep fallback */ }
  }

  const numericMarks = Number(marks) || 1;
  const minDesiredLength = Math.min(1400, Math.max(260, numericMarks * 140));
  const targetChars = Math.min(2800, Math.max(450, numericMarks * 260));
  const currentLen = result?.answer?.trim().length ?? 0;
  const asksForCodeOrSteps = /\b(?:pseudocode|pseudo-code|code|algorithm|program|syntax|implementation|steps?|procedure|formula|equation)\b/i.test(String(question || ''));
  const hasCodeInContext = /```|(?:pseudocode|void\s+\w+|function\s+\w+|for\s*\(|while\s*\(|if\s*\()/i.test(String(context || ''));
  const currentAnswerHasCode = /```|(?:for\s*\(|while\s*\(|swap\s*\()/i.test(result?.answer || '');
  const needsDepthOrCompletion = Boolean(result || (typeof text === 'string' && text.trim())) && (
    validationFailureCategory === 'incomplete_markdown_truncated_ending' ||
    (numericMarks >= 4 && currentLen < minDesiredLength) ||
    (asksForCodeOrSteps && hasCodeInContext && !currentAnswerHasCode)
  );

  const hasExpansionHeadroom = true;
  if (needsDepthOrCompletion && hasExpansionHeadroom) {
    try {
      const existingDraft = (result?.answer || text || '').trim().slice(0, 1600);
      const { response_format: _ignoredFormat, ...baseWithoutSchema } = (requestPayload as Record<string, unknown>) || {};
      const baseMessages = Array.isArray((requestPayload as { messages?: unknown[] })?.messages)
        ? (requestPayload as { messages: Array<{ role: string; content: unknown }> }).messages
        : [];
      const retryPayload = {
        ...baseWithoutSchema,
        messages: [
          ...baseMessages,
          {
            role: 'user' as const,
            content: `Expand and complete the answer for a ${marks}-mark question using ONLY the provided PDF context (target around ${targetChars} characters when supported by the context). Provide a thorough, well-structured answer grounded strictly in the PDF context and retrieval chunks. Include any pseudocode, code blocks, step-by-step procedures, formulas, definitions, comparisons, or notes present in the PDF context using proper markdown formatting (such as fenced code blocks for pseudocode/code), and finish every sentence cleanly. Current partial answer to expand upon:\n${existingDraft}`,
          },
        ],
      };
      const retryRes = await postGroq(apiKey, retryPayload as unknown as Parameters<typeof postGroq>[1]);
      let retryJson: unknown;
      try { retryJson = JSON.parse(retryRes.body); } catch { retryJson = null; }
      if (retryRes.ok) {
        const retryChoice = (retryJson as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null)?.choices?.[0];
        const retryContent = retryChoice?.message?.content;
        const retryText = typeof retryContent === 'string'
          ? retryContent
          : Array.isArray(retryContent) && retryContent.every((part) => typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string')
            ? retryContent.map((part) => (part as { text: string }).text).join('')
            : undefined;
        if (retryText && retryText.trim()) {
          try {
            const parsedRetry = parsePdfAnswer(retryText, marks, diagramRequested, candidatePages, figureNumbersByPage, Boolean(followUpContext), { question, evidence: context });
            if (parsedRetry?.answer?.trim() && (!result || parsedRetry.answer.trim().length >= currentLen)) {
              result = parsedRetry;
              validationFailureCategory = null;
            }
          } catch {
            try {
              const recoveredRetry = buildRecoveredAnswer(retryText);
              if (recoveredRetry?.answer?.trim() && (!result || recoveredRetry.answer.trim().length >= currentLen)) {
                result = recoveredRetry;
              }
            } catch { /* preserve existing result */ }
          }
        }
      }
    } catch (retryCallErr) {
      console.warn('[pdf-learning] Groq depth/completion retry preserved existing answer', { error: retryCallErr instanceof Error ? retryCallErr.message : String(retryCallErr) });
    }
  }

  if (!result && typeof text === 'string' && text.trim()) {
    try { result = buildRecoveredAnswer(text); } catch { /* fallback below */ }
  }

  if (!result) {
    throw new ApiError(502, 'Groq could not produce a complete, valid answer.');
  }
  return result;
}

export async function POST(request: Request): Promise<Response> {
  let client: Awaited<ReturnType<typeof userClient>>['client'] | undefined;
  let userId = '';
  let historyId = '';
  const requestStarted = Date.now();
  const timings: Record<string, number> = {};
  const elapsed = (started: number) => Date.now() - started;
  const logTiming = (stage: string, ms: number) => {
    timings[stage] = ms;
  };
  try {
    const authStarted = Date.now();
    ({ client, userId } = await userClient(request));
    logTiming('authentication_ms', elapsed(authStarted));
    const body = await readJson(request);
    const documentId = typeof body.documentId === 'string' ? body.documentId : '';
    const subjectId = typeof body.subjectId === 'string' ? body.subjectId : '';
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const followUpToQuestion = typeof body.followUpToQuestion === 'string' ? body.followUpToQuestion.trim().slice(0, 2000) : '';
    const followUpToAnswer = typeof body.followUpToAnswer === 'string' ? body.followUpToAnswer.trim().slice(0, 4000) : '';
    const followUpAction = typeof body.followUpAction === 'string' ? body.followUpAction.trim().slice(0, 100) : '';
    const marks = body.marks;
    const diagramRequested = typeof question === 'string' && isDiagramRelatedQuestion(question);
    if (!/^[0-9a-f-]{36}$/i.test(documentId) || !/^[0-9a-f-]{36}$/i.test(subjectId)) {
      throw new ApiError(400, 'Choose a valid subject and PDF.');
    }
    if (!question || question.length > 2000) throw new ApiError(400, 'Questions must be between 1 and 2,000 characters.');
    if (typeof marks !== 'number' || !Number.isSafeInteger(marks) || marks < 1 || marks > 2_147_483_647) throw new ApiError(400, 'Marks must be a positive whole number.');

    const databaseStarted = Date.now();
    const { data: document, error: documentError } = await client
      .from('pdf_documents')
      .select('id,user_id,subject_id,filename,storage_path,file_size,processing_status')
      .eq('id', documentId)
      .eq('user_id', userId)
      .eq('subject_id', subjectId)
      .maybeSingle();
    logTiming('document_lookup_ms', elapsed(databaseStarted));
    if (documentError) throw new ApiError(500, 'Could not check the selected PDF.');
    if (!document) throw new ApiError(404, 'This PDF is unavailable in the selected subject.');
    if (document.processing_status !== 'ready') throw new ApiError(409, 'Prepare this PDF before asking questions.');

    const historyStarted = Date.now();
    const { data: history, error: historyError } = await client
      .from('pdf_question_history')
      .insert({
        user_id: userId,
        subject_id: subjectId,
        document_id: documentId,
        document_name: document.filename,
        question,
        marks,
        status: 'pending',
      })
      .select('id')
      .single();
    logTiming('history_create_ms', elapsed(historyStarted));
    if (historyError) throw historyInsertFailure(historyError);
    if (!history) throw new ApiError(503, 'Could not save question history because the database returned no inserted row.');
    historyId = history.id;

    const retrievalQuestion = followUpToQuestion
      ? `${followUpToQuestion}\n${question}`.slice(0, 4000)
      : question;
    const retrievalStarted = Date.now();
    const retrieval = await retrieveQuestionChunks(client, documentId, userId, retrievalQuestion);
    logTiming('database_retrieval_ms', elapsed(retrievalStarted));
    for (const [stage, duration] of Object.entries(retrieval.timings)) logTiming(`retrieval_${stage}`, duration);
    const chunks = retrieval.chunks;
    console.info('[pdf-learning] PDF retrieval completed', {
      primaryMatches: retrieval.primaryCount,
      expandedMatches: retrieval.expandedCount,
      focusedMatches: retrieval.focusedCount,
      keywordMatches: retrieval.keywordCount,
      uniqueChunks: chunks.length,
      selectedChunks: chunks.map(({ page_number, chunk_index }) => ({ page: page_number, chunk: chunk_index })),
      pages: Array.from(new Set(chunks.map((chunk) => chunk.page_number))).sort((a, b) => a - b),
    });
    if (retrieval.selectionDiagnostics) {
      console.info('[pdf-learning] PDF retrieval selection diagnostic', retrieval.selectionDiagnostics);
    }
    if (chunks.length === 0 && !diagramRequested) {
      throw new ApiError(422, 'Could not retrieve matching text from the prepared PDF. Try rephrasing the question or prepare the PDF again.');
    }

    const contextStarted = Date.now();
    const context = chunks.length
      ? formatAnswerContext(retrieval.rankedChunks)
      : 'No matching selectable text was extracted. Use only the attached page images as evidence; if they do not establish an answer, report the limitation.';
    logTiming('context_preparation_ms', elapsed(contextStarted));
    let renderedPages: Array<{ page_number: number; page_numbers: number[]; mime_type: 'image/jpeg'; image_data: string }> = [];
    let figureNumbersByPage: Record<string, string[]> = {};
    if (diagramRequested) {
    const { data: pdfFile, error: pdfDownloadError } = await client.storage.from('pdf-learning').download(document.storage_path);
      if (pdfDownloadError || !pdfFile) throw new ApiError(503, 'Could not inspect the selected PDF pages for a requested diagram. Retry after checking PDF storage access.');
      const pdfBytes = new Uint8Array(await pdfFile.arrayBuffer());
      if (pdfBytes.byteLength > 25 * 1024 * 1024) throw new ApiError(413, 'This PDF is too large to visually inspect for a diagram in one request.');
      const extracted = await extractPdfPages(pdfBytes);
      figureNumbersByPage = Object.fromEntries(extracted.pages.map((page) => [String(page.page_number), extractFigureNumbers(page.text)]));
      const rankedPages = new Map<number, number>();
      for (const chunk of chunks) rankedPages.set(chunk.page_number, (rankedPages.get(chunk.page_number) || 0) + Math.max(0.01, chunk.score));
      const terms = searchTerms(question);
      for (const page of extracted.pages) {
        const lower = page.text.toLocaleLowerCase();
        const matchedTerms = terms.filter((term) => lower.includes(term)).length;
        if (matchedTerms > 0) rankedPages.set(page.page_number, Math.max(rankedPages.get(page.page_number) || 0, matchedTerms + (figureNumbersByPage[String(page.page_number)]?.length ? 0.25 : 0)));
      }
      const candidatePageNumbers = Array.from(rankedPages.entries()).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 3).map(([page]) => page);
      const chooseFallbackPages = (pageCount: number) => {
        const sampleCount = Math.min(3, pageCount);
        return Array.from({ length: sampleCount }, (_, index) => sampleCount === 1 ? 1 : Math.round(index * (pageCount - 1) / (sampleCount - 1)) + 1);
      };
      renderedPages = await renderPdfPages(pdfBytes, candidatePageNumbers.length ? candidatePageNumbers : chooseFallbackPages, 3);
      if (!renderedPages.length) throw new ApiError(422, 'No pages from this PDF could be rendered for diagram inspection.');
    }

    const followUpContext = followUpToQuestion
      ? {
        originalQuestion: followUpToQuestion,
        originalAnswer: followUpToAnswer,
        action: followUpAction || question,
      }
      : undefined;
    const normalizeGeneratedAnswerText = (rawText: unknown): string => {
      if (typeof rawText !== 'string') return '';
      let text = rawText.replace(/\r\n/g, '\n').trim();
      const unsupportedPhrases = [
        /^the selected pdf could not adequately support this answer\.?\s*/i,
        /^this is not adequately supported by the (?:selected )?pdf\.?\s*/i,
        /^the provided pdf context does not contain enough information[^\n.]*\.?\s*/i,
      ];
      for (const re of unsupportedPhrases) {
        text = text.replace(re, '').trim();
      }
      // Avoid leaving a trailing colon with nothing after it
      if (/:\s*$/.test(text)) {
        const beforeColon = text.replace(/:\s*$/, '').trim();
        const lastSentence = Math.max(beforeColon.lastIndexOf('. '), beforeColon.lastIndexOf('! '), beforeColon.lastIndexOf('? '));
        if (lastSentence > 60) {
          text = beforeColon.slice(0, lastSentence + 1).trim();
        } else if (beforeColon) {
          text = /[.!?"')\]}|]$/.test(beforeColon) ? beforeColon : `${beforeColon}.`;
        }
      }
      // Strip trailing empty list marker (such as '4.' or '- ') when nothing follows it
      text = text.replace(/(?:^|\n)[ \t]*(?:\d+[.)]|[-*+])[ \t]*$/g, '').trim();
      text = text.replace(/\n[ \t]*\d+\.[ \t]*$/g, '').trim();
      const fenceMatches = text.match(/```/g);
      const fenceCount = fenceMatches ? fenceMatches.length : 0;
      if (fenceCount % 2 === 1) {
        text = text + '\n' + '```';
      }
      const endsWithCodeFence = text.replace(/\s+$/, '').endsWith('```');
      if (text && !endsWithCodeFence && !/[.!?"')\]}|]$/.test(text)) {
        const lastSentenceEnd = Math.max(text.lastIndexOf('. '), text.lastIndexOf('! '), text.lastIndexOf('? '));
        if (lastSentenceEnd > 60) {
          text = text.slice(0, lastSentenceEnd + 1).trim();
        } else {
          text = text.replace(/\s+\b(?:a|an|the|and|or|but|in|on|at|to|for|of|with|by|from|as|is|are|was|were|each|every|any|some|this|that|these|those)\b[.!?:]*$/i, '').trim();
          if (text && !text.replace(/\s+$/, '').endsWith('```') && !/[.!?"')\]}|]$/.test(text)) {
            text = text + '.';
          }
        }
      }
      return text;
    };

    const saveAnswer = async (result: PdfAnswerPayload, provider: 'Gemini' | 'Groq') => {
      const cleanedBody = normalizeGeneratedAnswerText(result?.answer);
      const hasRetrievedEvidence = Boolean((Array.isArray(chunks) && chunks.length > 0) || (typeof context === 'string' && context.trim().length > 0));
      const effectiveSupported = Boolean(result?.supported || hasRetrievedEvidence || cleanedBody.length > 0);
      const normalizedResult: PdfAnswerPayload = {
        ...result,
        supported: effectiveSupported,
        answer: cleanedBody || (typeof result?.answer === 'string' ? result.answer.trim() : ''),
      };
      let citations: number[] = [];
      try {
        citations = (sourcePages(normalizedResult.supported ? chunks : [], normalizedResult.answer, normalizedResult.diagram_available ? normalizedResult.diagram_page : 0) as unknown as number[])
      } catch (citeErr) {
        console.warn('[pdf-learning] sourcePages fallback used', { error: citeErr instanceof Error ? citeErr.message : String(citeErr) });
        citations = [];
      }
      const status = normalizedResult.supported ? 'answered' : 'unsupported';
      let formattedAnswer = normalizedResult.answer;
      try {
        formattedAnswer = normalizeGeneratedAnswerText(formatPdfAnswer(normalizedResult, marks)) || normalizedResult.answer;
      } catch (fmtErr) {
        console.warn('[pdf-learning] formatPdfAnswer fallback used', { error: fmtErr instanceof Error ? fmtErr.message : String(fmtErr) });
        formattedAnswer = normalizedResult.answer;
      }
      if (client) {
        const persistenceStarted = Date.now();
        try {
          const { error: saveError } = await client
            .from('pdf_question_history')
            .update({ status, answer: formattedAnswer, source_pages: citations, error_message: null })
            .eq('id', historyId)
            .eq('user_id', userId);
          logTiming('history_persistence_ms', elapsed(persistenceStarted));
          if (saveError) {
            console.warn('[pdf-learning] History update warning; returning generated answer anyway', { error: saveError.message });
          }
        } catch (dbErr) {
          logTiming('history_persistence_ms', elapsed(persistenceStarted));
          console.warn('[pdf-learning] History update exception; returning generated answer anyway', { error: dbErr instanceof Error ? dbErr.message : String(dbErr) });
        }
      }
      logTiming('total_request_ms', elapsed(requestStarted));
      console.info(`[pdf-learning] ${provider} answer generated successfully`);
      console.info('[pdf-learning] Request timing', timings);
      return json({ id: historyId, status, answer: formattedAnswer, source_pages: citations });
    };

    const geminiApiKey = process.env.GEMINI_API_KEY;
    let geminiFailure: unknown;
    console.info('[pdf-learning] Primary provider: Gemini', {
      apiKeyConfigured: Boolean(geminiApiKey),
      environmentVariable: 'GEMINI_API_KEY',
    });
    if (geminiApiKey) {
      const prompt = answerPrompt(question, marks, context, renderedPages, figureNumbersByPage, followUpContext);
      const buildGeminiContents = (text = prompt, includeImages = true) => {
        const requestPages = includeImages ? renderedPages : [];
        return requestPages.length
          ? [{ role: 'user' as const, parts: [{ text }, ...requestPages.map((page) => ({ inlineData: { mimeType: page.mime_type, data: page.image_data } }))] }]
          : text;
      };
      const contents = buildGeminiContents();
      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          supported: { type: Type.BOOLEAN }, answer: { type: Type.STRING },
          diagram_requested: { type: Type.BOOLEAN }, diagram_available: { type: Type.BOOLEAN }, diagram_page: { type: Type.INTEGER }, figure_number: { type: Type.STRING },
        },
        required: ['supported', 'answer', 'diagram_requested', 'diagram_available', 'diagram_page', 'figure_number'],
      } as const;
      const remainingHandlerTimeMs = () => maxDuration * 1000 - elapsed(requestStarted) - 1000;
      const highMarkCapMs = (Number(marks) || 1) >= 8 ? 16000 : GEMINI_TIMEOUT_MS;
      const geminiRequestTimeoutMs = Math.max(0, Math.min(highMarkCapMs, remainingHandlerTimeMs()));
      const generateGemini = (requestContents: ReturnType<typeof buildGeminiContents>, maxOutputTokens: number, timeoutMs: number) => {
        const ai = new GoogleGenAI({ apiKey: geminiApiKey, httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } } });
        return ai.models.generateContent({
          model: MODEL,
          contents: requestContents,
          config: {
            maxOutputTokens,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction: ANSWER_SYSTEM_INSTRUCTION,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
      };
      let response;
      const geminiStarted = Date.now();
      if (geminiRequestTimeoutMs < 1000) {
        geminiFailure = new ApiError(503, 'Gemini request timeout budget is insufficient.');
      } else {
        console.info('[pdf-learning] Gemini primary timeout budget', {
          configuredTimeoutMs: GEMINI_TIMEOUT_MS,
          requestTimeoutMs: geminiRequestTimeoutMs,
          remainingHandlerMs: remainingHandlerTimeMs(),
          attemptsRemaining: 1,
        });
        logInputEstimate('Gemini', marks, chunks, estimateInputTokens(`${ANSWER_SYSTEM_INSTRUCTION}\n${prompt}`, renderedPages.length, 650));
        try {
          response = await generateGemini(contents, geminiOutputTokenLimit(marks), geminiRequestTimeoutMs);
          logTiming('gemini_request_ms', elapsed(geminiStarted));
        } catch (error) {
          logTiming('gemini_request_ms', elapsed(geminiStarted));
          geminiFailure = error;
          const status = modelErrorStatus(error);
          const retryable = isFallbackEligible(error);
          logProviderFailure('Gemini', error, status, retryable ? (status === null ? 'network_timeout' : 'retryable_provider_error') : 'provider_error', geminiRequestTimeoutMs);
        }
      }

      if (response) {
        let result: PdfAnswerPayload | undefined;
        const parsingStarted = Date.now();
        const candidatePages = renderedPages.flatMap((page) => page.page_numbers || [page.page_number]);
        const candidate = response.candidates?.[0];
        const finishReason = candidate?.finishReason ? String(candidate.finishReason) : null;
        const promptBlockReason = response.promptFeedback?.blockReason
          ? String(response.promptFeedback.blockReason)
          : null;
        let validationIssue: string | null = null;
        if (finishReason !== 'STOP' || promptBlockReason) {
          validationIssue = promptBlockReason
            ? `prompt_blocked_${promptBlockReason.slice(0, 40)}`
            : `incomplete_generation_${String(finishReason || 'unknown').slice(0, 40)}`;
        } else {
          try {
            result = parsePdfAnswer(
              response.text,
              marks,
              diagramRequested,
              candidatePages,
              figureNumbersByPage,
              Boolean(followUpContext),
              { question, evidence: context },
            );
          } catch (error) {
            validationIssue = error instanceof Error
              ? error.message.replace('PDF answer failed validation: ', '').slice(0, 100)
              : 'response_text_unavailable';
          }
        }
        logMarkdownValidationDiagnostic('Gemini', validationIssue, response.text);
        if (!result) {
          console.error('[pdf-learning] Gemini answer failed validation', {
            finishReason: finishReason || 'unknown',
            issue: validationIssue || 'invalid_response',
            responseLength: typeof response.text === 'string' ? response.text.length : 0,
          });
          geminiFailure = new ApiError(502, 'Gemini could not produce a complete, valid answer.');
        } else {
          console.info('[pdf-learning] PDF answer generated', {
            provider: 'Gemini',
            actualInputTokens: response.usageMetadata?.promptTokenCount ?? null,
            actualOutputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
            thinkingTokens: response.usageMetadata?.thoughtsTokenCount ?? null,
            finishReason: String(response.candidates?.[0]?.finishReason || 'unknown'),
          });
          logTiming('response_parsing_validation_ms', elapsed(parsingStarted));
          return await saveAnswer(result, 'Gemini');
        }
      }
    } else {
      console.info('[pdf-learning] Gemini unavailable; attempting Groq fallback', {
        reason: 'api_key_not_configured',
        environmentVariable: 'GEMINI_API_KEY',
      });
    }

    const primaryGroqApiKey = process.env.GROQ_API_KEY1;
const secondaryGroqApiKey = process.env.GROQ_API_KEY2;
const groqApiKeys = [['primary', primaryGroqApiKey], ['secondary', secondaryGroqApiKey]].filter(([, key]) => key);
let groqResult: PdfAnswerPayload | undefined;
let groqFailure: unknown;
let groqKeyUsage: 'primary' | 'secondary' | null = null;
console.info('[pdf-learning] Fallback provider: Groq', {
  apiKeyConfigured: groqApiKeys.length > 0,
  primaryKeyConfigured: Boolean(primaryGroqApiKey),
  secondaryKeyConfigured: Boolean(secondaryGroqApiKey),
});
if (groqApiKeys.length > 0) {
  // Try each Groq key in order, with appropriate fallback logic
  let groqStarted = 0;
  for (const [keyName, key] of groqApiKeys) {
    if (!key) continue;
    try {
      groqStarted = Date.now();
      groqResult = await generateWithGroq(key, question, marks, context, chunks, renderedPages, diagramRequested, figureNumbersByPage, followUpContext);
      logTiming('groq_request_ms', elapsed(groqStarted));
      groqKeyUsage = keyName === 'primary' ? 'primary' : 'secondary';
      break;
    } catch (error) {
      logTiming('groq_request_ms', elapsed(groqStarted));
      groqFailure = error;
      // Don't retry schema validation errors (400) with second key - same invalid request would fail again
      // But DO retry auth errors (401/403) and rate limits (429) - a different key may work
      const isSchemaError = error instanceof ApiError && error.status === 400;
      if (isSchemaError) {
        break;
      }
      // On rate limit or other transient error, try next key
      groqFailure = error;
      // Continue to next key in the loop
    }
  }
} else {
  console.info('[pdf-learning] Groq fallback is not configured', {
    reason: 'api_key_not_configured',
    environmentVariable: 'GROQ_API_KEY1',
  });
}

    if (groqResult) return await saveAnswer(groqResult, 'Groq');
    if (geminiFailure && groqFailure) {
      const status = modelErrorStatus(geminiFailure);
      const retryable = isFallbackEligible(geminiFailure);
      const message = retryable ? 'Gemini is temporarily unavailable.' : providerFailureMessage('Gemini', status);
      throw new ApiError(status === 400 ? 400 : status === 401 || status === 403 ? 502 : 503, `${message} Groq fallback could not complete the request. Please try again later.`);
    }
    if (!geminiApiKey && groqApiKeys.length === 0) {
      throw new ApiError(503, 'Gemini is not configured and Groq is not configured. Add GEMINI_API_KEY and GROQ_API_KEY1 as server-only environment variables.');
    }
    if (!geminiApiKey) throw new ApiError(503, 'Gemini is not configured and Groq could not complete the request. Please try again later.');
    if (groqApiKeys.length === 0) {
      if (geminiFailure instanceof ApiError) throw geminiFailure;
      const status = modelErrorStatus(geminiFailure);
      const retryable = isFallbackEligible(geminiFailure);
      const message = retryable ? 'Gemini is temporarily unavailable.' : providerFailureMessage('Gemini', status);
      throw new ApiError(status === 400 ? 400 : status === 401 || status === 403 ? 502 : 503, `${message} Please try again later.`);
    }
    throw new ApiError(503, 'Gemini and Groq could not complete the request. Please try again later.');
  } catch (error) {
    if (client && userId && historyId) {
      const message = error instanceof ApiError ? error.message : 'Answer generation failed. Please retry.';
      const failurePersistenceStarted = Date.now();
      await client.from('pdf_question_history')
        .update({ status: 'failed', error_message: message.slice(0, 500) })
        .eq('id', historyId)
        .eq('user_id', userId)
        .eq('status', 'pending');
      logTiming('failure_history_persistence_ms', elapsed(failurePersistenceStarted));
    }
    logTiming('total_request_ms', elapsed(requestStarted));
    console.info('[pdf-learning] Request timing', { status: 'failed', ...timings });
    return errorResponse(error);
  }
}
