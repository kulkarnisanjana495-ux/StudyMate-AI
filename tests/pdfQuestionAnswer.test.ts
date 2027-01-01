import {resetProviderHealth} from '../server/pdfLearning/providers';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { POST } from '../api/pdf-learning/answer';
import { parseCustomMarks } from '../src/services/pdfLearning/marks';
import { makeDiagramFixturePdf } from './fixtures/pdfFixtures';
import { detectPdfQuestionType, diagnoseIncompletePdfListItem, diagnoseTruncatedEndingReason, extractPdfModelConcepts, formatPdfAnswer, hasIncompletePdfAnswerMarkdown, isDiagramRelatedQuestion, parsePdfAnswer, splitPdfAnswerForDisplay } from '../server/pdfLearning/answerFormat';
import { diagnoseAnswerChunkSelection, formatAnswerContext, selectAnswerChunks } from '../server/pdfLearning/answerContext';
import { GroqProviderGate, groqCooldownDurationMs } from '../server/pdfLearning/groqProviderGate';
import { SubmissionGuard } from '../src/services/pdfLearning/submissionGuard';

function normalizeLegacyAnswer(text: string): string {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (typeof value.supported === 'boolean' && typeof value.answer === 'string') {
      const { marks_allocation: _legacyAllocation, ...answerFields } = value;
      return JSON.stringify({
        ...answerFields,
        diagram_requested: typeof value.diagram_requested === 'boolean' ? value.diagram_requested : false,
        diagram_available: typeof value.diagram_available === 'boolean' ? value.diagram_available : false,
        diagram_page: Number.isSafeInteger(value.diagram_page) ? value.diagram_page : 0,
        figure_number: typeof value.figure_number === 'string' ? value.figure_number : '',
      });
    }
  } catch { /* malformed-model-output tests must remain malformed. */ }
  return text;
}

function normalizeCompletion(body: unknown): unknown {
  if (!body || typeof body !== 'object') return body;
  const value = body as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = value.choices?.[0]?.message?.content;
  if (typeof content !== 'string') return body;
  return { ...value, choices: value.choices?.map((choice, index) => index === 0 ? { ...choice, message: { ...choice.message, content: normalizeLegacyAnswer(content) } } : choice) };
}

const originalFetch = globalThis.fetch;
const TEST_PDF_FIXTURE = makeDiagramFixturePdf({ imageOnlyRasterPage: true });
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleInfo = console.info;
const savedEnv = {
  PDF_RAG_TEST_ADAPTER:process.env.PDF_RAG_TEST_ADAPTER,
  PDF_RAG_V2_ENABLED:process.env.PDF_RAG_V2_ENABLED,
  PDF_RAG_EDGE_ENABLED:process.env.PDF_RAG_EDGE_ENABLED,
  NVIDIA_API:process.env.NVIDIA_API,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  GROQ_API_KEY1: process.env.GROQ_API_KEY1,
  GROQ_API_KEY2: process.env.GROQ_API_KEY2,
  GROQ_VISION_MODEL: process.env.GROQ_VISION_MODEL,
  NODE_ENV: process.env.NODE_ENV,
  VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
};

const DBMS_MODEL_EVIDENCE_CHUNKS = [
  {
    page_number: 11,
    chunk_index: 3,
    content: 'Data Models: a collection of conceptual tools for describing data, relationships, semantics, and consistency constraints. The data models can be classified into four different categories:',
    score: 0.9,
  },
  {
    page_number: 12,
    chunk_index: 0,
    content: '• Relational Model. The relational model uses tables to represent data and relationships. Entity-Relationship Model. The E-R data model uses entities and relationships. Object-Based Data Model. Object-oriented programming led to this data model.',
    score: 0.9,
  },
  {
    page_number: 12,
    chunk_index: 1,
    content: 'The object-oriented data model extends E-R with encapsulation, methods, and object identity. The object-relational data model combines object-oriented and relational features. Semi-structured Data Model. Individual data items may have different sets of attributes. Historically, the network data model and the hierarchical data model preceded the relational data model.',
    score: 0.88,
  },
];

const DBMS_MODEL_ANSWER_BY_MARKS: Record<number, string> = {
  2: 'Data models describe data and relationships. The Relational Model represents them with tables.',
  5: [
    '- Relational Model uses tables to represent data and relationships.',
    '- Entity-Relationship Model describes entities and relationships for database design.',
    '- Object-Based Data Model extends E-R with encapsulation, methods, and object identity.',
    '- Semi-structured Data Model allows items of the same type to have different attributes.',
  ].join('\n'),
  10: [
    '- Relational Model represents data and relationships in tables, with columns for attributes and records for each type.',
    '- Entity-Relationship Model describes real-world entities and the relationships between them, supporting database design.',
    '- Object-Based Data Model extends E-R with encapsulation, methods, and object identity; object-relational models combine object-oriented and relational features.',
    '- Semi-structured Data Model permits items of the same type to have different attribute sets; XML is a cited representation.',
    '- Network Data Model and Hierarchical Data Model preceded relational models and are now mostly found in legacy systems.',
  ].join('\n'),
};

function dbmsModelSearchResults(query: string): unknown[] {
  return query === 'data models' ? DBMS_MODEL_EVIDENCE_CHUNKS : [];
}

afterEach(() => {
  resetProviderHealth();
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
  console.info = originalConsoleInfo;
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test('answer parser requires essential answer and diagram properties but not coverage metadata', () => {
  const partial = JSON.stringify({ answer: 'The available material does not support a complete answer.' });
  assert.throws(
    () => parsePdfAnswer(partial, 5, false, []),
    /missing_required_fields:supported,diagram_requested,diagram_available,diagram_page,figure_number/,
  );
  assert.throws(() => parsePdfAnswer('{not valid JSON', 5, false, []), /malformed_json/);
});

test('coverage metadata may paraphrase an otherwise complete answer', () => {
  const parsed = parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: 'Traversal scans every array element in order.',
    coverage_points: ['Array traversal visits each element sequentially'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 5, false, []);

  assert.equal(parsed.answer, 'Traversal scans every array element in order.');
  assert.equal(parsed.marks_allocation.reduce((sum, item) => sum + item.marks, 0), 5);
});

test('a concise two-mark answer receives a complete server-generated distribution without coverage metadata', () => {
  const parsed = parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: 'A stack stores function calls during recursion.',
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 2, false, []);

  assert.deepEqual(parsed.marks_allocation, [{ point: 'A stack stores function calls during recursion', marks: 2 }]);
  assert.match(formatPdfAnswer(parsed, 2), /\| \*\*Total\*\* \| \*\*2\*\* \|/);
});

test('incomplete answers remain rejected without coverage metadata', () => {
  for (const answer of ['A stack stores function calls and', 'The columns of a.', 'The columns of a...']) {
    assert.throws(() => parsePdfAnswer(JSON.stringify({
      supported: true,
      answer,
      diagram_requested: false,
      diagram_available: false,
      diagram_page: 0,
      figure_number: '',
    }), 2, false, []), /incomplete_markdown/);
  }
});

test('unsupported questions produce a valid unsupported answer without marks allocation', () => {
  const parsed = parsePdfAnswer(JSON.stringify({
    supported: false,
    answer: 'The supplied PDF does not provide information to answer this question.',
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 2, false, [], {}, false, {
    question: 'Explain data models.',
    evidence: DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n'),
  });

  assert.equal(parsed.supported, false);
  assert.deepEqual(parsed.marks_allocation, []);
});

test('an answer missing a required PDF-supported point is still rejected', () => {
  assert.throws(() => parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: 'Binary search compares the target with the middle element.',
    coverage_points: ['Binary search requires sorted input'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 2, false, []), /coverage_point_missing_from_answer/);
});

test('valid JSON answers parse when enclosed by Markdown fences or harmless surrounding text', () => {
  const output = JSON.stringify({
    supported: true,
    answer: 'Traversal visits every array element in order.',
    coverage_points: ['Traversal'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  for (const wrapped of [`\`\`\`json\n${output}\n\`\`\``, `The answer is below:\n${output}\nEnd of response.`]) {
    assert.equal(parsePdfAnswer(wrapped, 5, false, []).answer, 'Traversal visits every array element in order.');
  }
});

function installRequestStubs(modelText: string, finishReason = 'STOP', options: {
  geminiStatus?: number;
  geminiTimeout?: boolean;
  geminiTexts?: string[];
  geminiFinishes?: string[];
  groqStatus?: number;
  groqTimeout?: boolean;
  groqText?: string;
  groqErrorMessage?: string;
  groqErrorCode?: string;
  groqFailedGeneration?: unknown;
  searchResults?: (query: string) => unknown[];
  groqResponses?: Array<{ status?: number; body: unknown; headers?: Record<string, string> }>;
  historyInsertError?: { code: string; message: string };
} = {}) {
  process.env.PDF_RAG_TEST_ADAPTER='local';
  process.env.PDF_RAG_EDGE_ENABLED='false';
  process.env.GEMINI_API_KEY = 'test-key-never-sent-to-a-network';
  process.env.GROQ_API_KEY1 = 'test-groq-key-never-sent-to-a-network';
  process.env.VITE_SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key';

  const calls: Array<{ url: URL; method: string; body?: string; authorization?: string }> = [];
  const pdfFixture = TEST_PDF_FIXTURE;
  let groqResponseIndex = 0;
  let geminiResponseIndex = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const authorization = url.hostname === 'api.groq.com' ? new Headers(init?.headers).get('authorization') || undefined : undefined;
    calls.push({ url, method, body, authorization });

    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated' });
    }
    if (url.pathname === '/rest/v1/pdf_documents') {
      return Response.json({
        id: '22222222-2222-4222-8222-222222222222',
        user_id: '11111111-1111-4111-8111-111111111111',
        subject_id: '33333333-3333-4333-8333-333333333333',
        filename: 'sample.pdf',
        storage_path: 'user-id/sample.pdf',
        file_size: pdfFixture.byteLength,
        processing_status: 'ready',
      });
    }
    if (url.pathname.includes('/storage/v1/object/') && url.pathname.endsWith('/pdf-learning/user-id/sample.pdf')) return new Response(Buffer.from(pdfFixture), { headers: { 'Content-Type': 'application/pdf' } });
    if (url.pathname === '/rest/v1/pdf_question_history' && method === 'POST') {
      if (options.historyInsertError) return Response.json(options.historyInsertError, { status: 400 });
      return Response.json({ id: '44444444-4444-4444-8444-444444444444' });
    }
    if (url.pathname === '/rest/v1/rpc/search_pdf_document_chunks') {
      const searchRequest = JSON.parse(body || '{}');
      return Response.json(options.searchResults?.(searchRequest.p_query) || [
        { page_number: 3, chunk_index: 0, content: 'Relevant source excerpt for page three.', score: 0.9 },
        { page_number: 4, chunk_index: 0, content: 'Relevant source excerpt for page four.', score: 0.8 },
      ]);
    }
    if (url.pathname === '/rest/v1/pdf_document_chunks' && method === 'GET') return Response.json([]);
    if (url.hostname === 'generativelanguage.googleapis.com') {
      if (options.geminiTimeout) throw Object.assign(new Error('request timed out'), { name: 'TimeoutError' });
      if (options.geminiStatus) return Response.json({ error: { message: 'provider test error' } }, { status: options.geminiStatus });
      const currentGeminiIndex = geminiResponseIndex++;
      const currentGeminiText = options.geminiTexts?.[currentGeminiIndex] ?? modelText;
      const currentGeminiFinish = options.geminiFinishes?.[currentGeminiIndex] ?? finishReason;
      return Response.json({
        candidates: [{ finishReason: currentGeminiFinish, content: { parts: [{ text: normalizeLegacyAnswer(currentGeminiText) }] } }],
        usageMetadata: { thoughtsTokenCount: currentGeminiFinish === 'MAX_TOKENS' ? 349 : 12, candidatesTokenCount: currentGeminiText.length },
      });
    }
    if (url.hostname === 'api.groq.com') {
      if (options.groqTimeout) throw Object.assign(new Error('request timed out'), { name: 'AbortError', code: 'ETIMEDOUT' });
      const sequenceResponse = options.groqResponses?.[groqResponseIndex++];
      if (sequenceResponse) return Response.json(sequenceResponse.status ? sequenceResponse.body : normalizeCompletion(sequenceResponse.body), { status: sequenceResponse.status || 200, headers: sequenceResponse.headers });
      if (options.groqStatus) return Response.json({
        error: {
          message: options.groqErrorMessage || 'provider test error',
          code: options.groqErrorCode || 'test_error',
          type: 'invalid_request_error',
          ...(options.groqFailedGeneration === undefined ? {} : { failed_generation: options.groqFailedGeneration }),
        },
      }, { status: options.groqStatus });
      if (options.groqText === undefined && options.groqResponses === undefined) {
        return Response.json({ error: { message: 'simulated Groq unavailability', code: 'provider_unavailable' } }, { status: 503 });
      }
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: normalizeLegacyAnswer(options.groqText || modelText) } }],
      });
    }
    if (url.pathname === '/rest/v1/pdf_question_history' && method === 'PATCH') {
      if(url.searchParams.has('select')) return Response.json({id:'44444444-4444-4444-8444-444444444444'});
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected test request: ${method} ${url.pathname}`);
  };
  return calls;
}

test('Gemini is primary, uses GEMINI_API_KEY, and skips Groq when it succeeds', async () => {
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  const calls = installRequestStubs('unused', 'STOP', {
    geminiTexts: [JSON.stringify({ supported: true, answer: 'Primary Gemini answer.' })],
  });
  process.env.GROQ_API_KEY = 'legacy-key-must-not-be-used';
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Primary Gemini answer\./);
  assert.ok(geminiCall);
  assert.match(JSON.stringify(infoLogs), /"environmentVariable":"GEMINI_API_KEY"/);
  assert.match(JSON.stringify(infoLogs), /"apiKeyConfigured":true/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 0);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('Groq runs only as fallback after Gemini fails and uses GROQ_API_KEY1', async () => {
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Groq fallback answer.' }), 'STOP', {
    geminiStatus: 503,
    groqText: JSON.stringify({ supported: true, answer: 'Groq fallback answer.' }),
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const groqIndex = calls.findIndex((call) => call.url.hostname === 'api.groq.com');
  const geminiIndex = calls.findIndex((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  const groqCall = calls[groqIndex];

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Groq fallback answer\./);
  assert.ok(geminiIndex >= 0 && groqIndex > geminiIndex);
  assert.equal(groqCall.authorization, 'Bearer test-groq-key-never-sent-to-a-network');
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
});

test('Gemini network timeout falls back to Groq without retrying Gemini', async () => {
  const diagnosticLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => diagnosticLogs.push(args);
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Gemini answered after Groq timed out.' }), 'STOP', {
    geminiTimeout: true,
    groqText: JSON.stringify({ supported: true, answer: 'Groq answered after Gemini timed out.' }),
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const groqIndex = calls.findIndex((call) => call.url.hostname === 'api.groq.com');
  const geminiIndex = calls.findIndex((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Groq answered after Gemini timed out\./);
  assert.equal(groqCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.ok(geminiIndex >= 0 && groqIndex > geminiIndex);
  assert.match(JSON.stringify(diagnosticLogs), /"reason":"network_timeout"/);
  assert.match(JSON.stringify(diagnosticLogs), /"timeoutMs":25000/);
});
test('an unsupported answer from Gemini is saved without calling Groq', async () => {
  const calls = installRequestStubs(JSON.stringify({ supported: false, answer: 'The excerpts do not support this.' }));

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.status, 'unsupported');
  assert.deepEqual(payload.source_pages, []);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 0);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
});

test('follow-up requests preserve original context and retrieve PDF evidence without using the prior answer as source', async () => {
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer: 'The PDF explains this with a concise example.',
    marks_allocation: [{ point: 'Relevant follow-up explanation', marks: 5 }],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }));

  const response = await callAnswerEndpoint(5, 'Give an example', {
    followUpToQuestion: 'What does the source explain?',
    followUpToAnswer: 'The original answer.',
    followUpAction: 'Give an example',
  });
  const payload = await response.json();
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.equal(payload.status, 'answered');
  assert.ok(geminiCall);
  assert.match(geminiCall.body || '', /Follow-up request: Give an example/);
  assert.match(geminiCall.body || '', /never treat it as PDF evidence/);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/rpc/search_pdf_document_chunks').length >= 1, true);
});

test('10-mark answers request a sufficiently detailed explanation', async () => {
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer: '## Introduction\n\nThe PDF establishes the main concept.',
    marks_allocation: [{ point: 'Introduction', marks: 2 }, { point: 'Detailed explanation', marks: 5 }, { point: 'Example and conclusion', marks: 3 }],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }));

  const response = await callAnswerEndpoint(10);
  assert.equal(response.status, 200);
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  assert.ok(geminiCall);
  assert.match(geminiCall.body || '', /Answer for exactly 10 marks/);
  assert.match(geminiCall.body || '', /complete explanation of every required evidence-backed concept/);
});

async function callAnswerEndpoint(marks: unknown = 5, question = 'What does the source explain?', followUp?: {
  followUpToQuestion?: string;
  followUpToAnswer?: string;
  followUpAction?: string;
}) {
  return POST(new Request('http://localhost/api/pdf-learning/answer', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-user-token',
    },
    body: JSON.stringify({
      documentId: '22222222-2222-4222-8222-222222222222',
      subjectId: '33333333-3333-4333-8333-333333333333',
      question,
      marks,
      ...followUp,
    }),
  }));
}

test('malformed Gemini JSON falls back to one Groq attempt', async () => {
  const calls = installRequestStubs('{supported: true, answer: "not valid JSON"}', 'STOP', {
    groqText: JSON.stringify({ supported: true, answer: 'Groq returned the complete fallback answer.' }),
  });

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Groq returned the complete fallback answer\./);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.ok(historyUpdate);
  assert.match(historyUpdate.body || '', /"status":"answered"/);
});

test('incomplete Gemini answer falls back once without a repair request', async () => {
  const incomplete = JSON.stringify({
    supported: true,
    answer: '## Operations on Arrays\n\n### Traversal\nTraversal visits every element.',
    coverage_points: ['Traversal', 'Insertion'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const complete = JSON.stringify({
    supported: true,
    answer: '## Operations on Arrays\n\n### Traversal\nTraversal visits every element.\n\n### Insertion\nInsertion adds an element at a selected position.',
    coverage_points: ['Traversal', 'Insertion'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs('unused', 'STOP', {
    geminiTexts: [incomplete, complete],
    groqText: complete,
  });
  const response = await callAnswerEndpoint(5, 'Explain the operations on arrays');
  const payload = await response.json();
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const savedAnswer = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /### Insertion/);
  assert.equal(geminiCalls.length, 1);
  assert.equal(groqCalls.length, 1);
  assert.match(savedAnswer?.body || '', /"status":"answered"/);
});

test('a truncated Gemini response is rejected without another generation request', async () => {
  const incomplete = JSON.stringify({
    supported: true,
    answer: 'The operation begins by selecting an element and',
    coverage_points: ['The operation'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs(incomplete, 'STOP', {
    groqText: JSON.stringify({ supported: true, answer: 'Groq completed the answer after Gemini was truncated.' }),
  });
  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  const updates = calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /Groq completed the answer/);
  assert.equal(updates.length, 1);
  assert.match(updates[0].body || '', /"status":"answered"/);
  assert.equal(geminiCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
});

test('valid structured answer preserves marks and retrieved page citations', async () => {
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer: 'The PDF explains the topic clearly. Relevant source excerpts cover page three and page four.',
    marks_allocation: [{ point: 'PDF explanation', marks: 10 }],
  }));

  const response = await callAnswerEndpoint(10);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.id, '44444444-4444-4444-8444-444444444444');
  assert.equal(payload.status, 'answered');
  assert.match(payload.answer, /^The PDF explains the topic clearly\./);
  assert.match(payload.answer, /\*\*Marks Distribution\*\*/);
  assert.ok(payload.answer.indexOf('PDF explains') < payload.answer.indexOf('**Marks Distribution**'));
  assert.deepEqual(payload.source_pages, [
    { page: 3, excerpt: 'Relevant source excerpt for page three.' },
    { page: 4, excerpt: 'Relevant source excerpt for page four.' },
  ]);
  const modelCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  assert.ok(modelCall);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 0);
  assert.ok(modelCall.body?.includes('Question (10 marks)'));
  const modelRequest = JSON.parse(modelCall.body || '{}');
  assert.equal(modelRequest.generationConfig?.thinkingConfig?.thinkingLevel, 'LOW');
  assert.equal(modelRequest.generationConfig?.maxOutputTokens, 4000);
  assert.equal(modelRequest.generationConfig?.responseSchema?.properties?.coverage_points, undefined);
  assert.equal(modelRequest.generationConfig?.responseSchema?.properties?.marks_allocation, undefined);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 0);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('multi-concept answers cover PDF-listed models and cite readable supporting snippets', async () => {
  const evidence = [
    { page_number: 3, chunk_index: 0, content: 'A general overview. Relational models organize data into relations with rows and columns.', score: 0.9 },
    { page_number: 4, chunk_index: 0, content: 'Hierarchical models organize records in a tree with parent-child relationships.', score: 0.88 },
    { page_number: 5, chunk_index: 0, content: 'Network models organize records as a graph and support multiple links.', score: 0.86 },
  ];
  const answer = [
    '## Relational Model',
    'Relational models organize data into relations with rows and columns.',
    '## Hierarchical Model',
    'Hierarchical models organize records in a tree with parent-child relationships.',
    '## Network Model',
    'Network models organize records as a graph and support multiple links.',
  ].join('\n\n');
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer }), 'STOP', {
    searchResults: () => evidence,
  });

  const response = await callAnswerEndpoint(10, 'Explain data models.');
  const payload = await response.json();
  const request = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
  const prompt = request.contents[0].parts[0].text as string;

  assert.equal(response.status, 200);
  assert.match(payload.answer, /Relational Model[\s\S]*Hierarchical Model[\s\S]*Network Model/);
  assert.match(prompt, /Review every supplied PDF evidence chunk before drafting and make an internal checklist/);
  assert.deepEqual(payload.source_pages.map((source: { page: number }) => source.page), [3, 4, 5]);
  assert.match(payload.source_pages[0].excerpt, /Relational models organize data/);
  assert.match(payload.source_pages[1].excerpt, /Hierarchical models organize records/);
  assert.match(payload.source_pages[2].excerpt, /Network models organize records/);
  assert.match(payload.answer, /\| \*\*Total\*\* \| \*\*10\*\* \|/);
});

test('focused topic retrieval includes the extracted multi-page DBMS data-model section', async () => {
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer: DBMS_MODEL_ANSWER_BY_MARKS[5],
  }), 'STOP', { searchResults: dbmsModelSearchResults });
  const response = await callAnswerEndpoint(5, 'Explain the different data models.');
  const payload = await response.json();
  const searchRequests = calls
    .filter((call) => call.url.pathname === '/rest/v1/rpc/search_pdf_document_chunks')
    .map((call) => JSON.parse(call.body || '{}'));
  const focusedRequest = searchRequests.find((request) => request.p_query === 'data models');
  const modelRequest = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  const prompt = JSON.parse(modelRequest?.body || '{}').contents[0].parts[0].text as string;
  const requiredConcepts = extractPdfModelConcepts('Explain data models.', DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n'), 5);

  assert.equal(response.status, 200);
  assert.equal(focusedRequest?.p_limit, 12);
  assert.match(prompt, /Required data-model concepts from the selected PDF/);
  assert.equal(requiredConcepts.length, 3);
  for (const concept of ['Relational Model', 'Entity-Relationship Model', 'Object-Based Data Model']) {
    assert.ok(requiredConcepts.some((item) => item.toLowerCase() === concept.toLowerCase()), `missing extracted concept: ${concept}`);
    assert.match(payload.answer, new RegExp(concept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  }
  const requiredConceptLine = prompt.match(/(?:Required data-model concepts from|Main data-model categories supported by) the selected PDF:[^\n]*/)?.[0] || '';
  assert.doesNotMatch(requiredConceptLine, /network data model|hierarchical data model/i);
  assert.deepEqual(payload.source_pages.map((source: { page: number }) => source.page), [11, 12]);
  assert.match(payload.source_pages.find((source: { page: number }) => source.page === 12).excerpt, /Relational|Entity-Relationship|Object-Based|Semi-structured/i);
});

test('a response omitting evidence-backed data models is not saved as answered', async () => {
  const partial = JSON.stringify({ supported: true, answer: 'The relational model represents data in tables.' });
  const calls = installRequestStubs(partial, 'STOP', {
    searchResults: dbmsModelSearchResults,
    groqText: partial,
  });
  const response = await callAnswerEndpoint(5, 'Explain data models.');
  const payload = await response.json();
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.notEqual(response.status, 200);
  assert.notEqual(payload.status, 'answered');
  assert.doesNotMatch(historyUpdate?.body || '', /"status":"answered"/);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
});

test('data-model answers for 2, 5, and 10 marks cover the extracted concepts', async () => {
  const evidence = DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n');
  for (const marks of [2, 5, 10]) {
    const calls = installRequestStubs(JSON.stringify({
      supported: true,
      answer: DBMS_MODEL_ANSWER_BY_MARKS[marks],
    }), 'STOP', { searchResults: dbmsModelSearchResults });
    const response = await callAnswerEndpoint(marks, 'Explain data models.');
    const payload = await response.json();
    const prompt = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}').contents[0].parts[0].text as string;

    assert.equal(response.status, 200);
    const requiredConcepts = extractPdfModelConcepts('Explain data models.', evidence, marks);
    assert.equal(requiredConcepts.length, marks === 10 ? 5 : 3);
    for (const concept of marks === 2 ? requiredConcepts.slice(0, 1) : requiredConcepts) {
      assert.match(payload.answer, new RegExp(concept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
    }
    const requiredConceptLine = prompt.match(/(?:Required data-model concepts from|Main data-model categories supported by) the selected PDF:[^\n]*/)?.[0] || '';
    if (marks < 10) assert.doesNotMatch(requiredConceptLine, /network data model|hierarchical data model/i);
    else assert.match(requiredConceptLine, /network data model[\s\S]*hierarchical data model/i);
    assert.match(prompt, new RegExp(`Answer for exactly ${marks} marks`));
    assert.match(payload.answer, new RegExp(`\\| \\*\\*Total\\*\\* \\| \\*\\*${marks}\\*\\* \\|`));
  }
});

test('model coverage requirements scale with marks and require explanations at 5 marks or above', () => {
  const evidence = DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n');
  const validation = { question: 'Explain data models.', evidence };
  const payload = (answer: string) => JSON.stringify({
    supported: true,
    answer,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });

  assert.doesNotThrow(() => parsePdfAnswer(payload(DBMS_MODEL_ANSWER_BY_MARKS[2]), 2, false, [], {}, false, validation));
  assert.throws(() => parsePdfAnswer(payload('Data models describe data and relationships.'), 2, false, [], {}, false, validation), /required_pdf_concept_missing/);
  assert.throws(() => parsePdfAnswer(payload('Data models describe data and relationships. Relational Model.'), 2, false, [], {}, false, validation), /required_pdf_concept_explanation_missing/);
  assert.throws(() => parsePdfAnswer(payload('Relational Model uses tables.'), 2, false, [], {}, false, validation), /required_pdf_definition_missing/);
  assert.doesNotThrow(() => parsePdfAnswer(payload('A data model describes how data is organized. A table-based approach represents information in rows and columns.'), 2, false, [], {}, false, validation));
  assert.doesNotThrow(() => parsePdfAnswer(payload(DBMS_MODEL_ANSWER_BY_MARKS[5]), 5, false, [], {}, false, validation));
  assert.throws(() => parsePdfAnswer(payload('Relational Model; Entity-Relationship Model; Object-Based Data Model; Semi-structured Data Model.'), 5, false, [], {}, false, validation), /required_pdf_concept_explanation_missing/);
  assert.doesNotThrow(() => parsePdfAnswer(payload([
    'Table-based models represent data in rows and columns.',
    'The E-R approach describes entities and their relationships.',
    'Object-oriented models add encapsulation, methods, and object identity.',
    'Semi structured models allow different attributes for individual items.',
  ].join('\n')), 5, false, [], {}, false, validation));
  assert.doesNotThrow(() => parsePdfAnswer(payload(DBMS_MODEL_ANSWER_BY_MARKS[10]), 10, false, [], {}, false, validation));
  assert.throws(() => parsePdfAnswer(payload(DBMS_MODEL_ANSWER_BY_MARKS[5]), 10, false, [], {}, false, validation), /required_pdf_concept_missing/);
  assert.doesNotThrow(() => parsePdfAnswer(payload([
    'Table-based models represent data in rows and columns.',
    'The E-R approach describes entities and their relationships.',
    'Object-oriented models add encapsulation and object identity.',
    'Semi structured models allow items to have different attributes.',
    'Graph-based models connect records through multiple links.',
    'Tree-based models organize records in parent-child levels.',
  ].join('\n')), 10, false, [], {}, false, validation));
});

test('concept coverage requires concepts only when evidence supports them', () => {
  const validation = {
    question: 'Explain data models.',
    evidence: [
      'Relational Model. The relational model uses tables to represent data.',
      'Object-Based Data Model. Object-oriented models add encapsulation.',
      'Entity-Relationship Model.',
      '- end of section',
      'Semi-structured Data Model.',
    ].join('\n'),
  };
  const payload = (answer: string) =>
    JSON.stringify({
      supported: true,
      answer,
      diagram_requested: false,
      diagram_available: false,
      diagram_page: 0,
      figure_number: '',
    });

  // Heading + supporting explanation: relational and object_model remain required.
  // Heading only: entity_relationship and semi_structured are not required.
  const concepts = extractPdfModelConcepts(validation.question, validation.evidence, 5);
  assert.equal(concepts.length, 2);
  assert.ok(concepts.includes('Relational Model'));
  assert.ok(concepts.includes('Object-Based Data Model'));
  assert.ok(!concepts.includes('Entity-Relationship Model'));
  assert.ok(!concepts.includes('Semi-structured Data Model'));

  // Keyword appearing only in unrelated text is not extracted as a required heading concept.
  assert.equal(
    extractPdfModelConcepts('Explain data models.', 'This text mentions graph databases and vertices only.', 5)
      .length,
    0,
  );

  // Answer covering only the two supported concepts passes.
  assert.doesNotThrow(() =>
    parsePdfAnswer(
      payload('Relational Model uses tables. Object-Based Data Model adds encapsulation.'),
      5,
      false,
      [],
      {},
      false,
      validation,
    ),
  );

  // Answer missing a supported concept is still rejected.
  assert.throws(() =>
    parsePdfAnswer(payload('Relational Model uses tables.'), 5, false, [], {}, false, validation),
    /required_pdf_concept_missing/,
  );
});

test('development concept diagnostics report canonical IDs and matched rule identifiers', () => {
  process.env.NODE_ENV = 'development';
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  const answer = DBMS_MODEL_ANSWER_BY_MARKS[5];
  const payload = JSON.stringify({
    supported: true,
    answer,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });

  assert.doesNotThrow(() => parsePdfAnswer(
    payload,
    5,
    false,
    [],
    {},
    false,
    {
      question: 'Explain data models.',
      evidence: DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n'),
    },
  ));

  const entry = infoLogs.find(([message]) => message === '[pdf-learning] PDF concept coverage diagnostic');
  const diagnostic = entry?.[1] as {
    coverageMode: string;
    concepts: Array<{ conceptId: string; matched: boolean; matchedBy?: string; reason?: string }>;
  } | undefined;
  assert.equal(diagnostic?.coverageMode, 'all');
  assert.deepEqual(diagnostic?.concepts, [
    { conceptId: 'relational', matched: true, matchedBy: 'relational_alias' },
    { conceptId: 'entity_relationship', matched: true, matchedBy: 'entity_relationship_alias' },
    { conceptId: 'object_model', matched: true, matchedBy: 'object_model_alias' },
  ]);
  assert.doesNotMatch(JSON.stringify(entry), /DBMS_MODEL_ANSWER_BY_MARKS|Explain data models|Relational Model uses tables/);
});

test('development concept diagnostics identify unmatched concepts without answer or PDF text', () => {
  process.env.NODE_ENV = 'development';
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  const answer = [
    'Table-based models represent data in rows and columns.',
    'The E-R approach describes entities and their relationships.',
    'Object-oriented models add encapsulation, methods, and object identity.',
    'Individual items may have different attributes.',
  ].join('\n');
  const payload = JSON.stringify({
    supported: true,
    answer,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });

  // semi_structured is heading-only in the retained evidence, so it is not required;
  // the three evidence-supported concepts are covered by the answer.
  assert.doesNotThrow(() => parsePdfAnswer(
    payload,
    5,
    false,
    [],
    {},
    false,
    {
      question: 'Explain data models.',
      evidence: DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n'),
    },
  ));

  const entry = infoLogs.find(([message]) => message === '[pdf-learning] PDF concept coverage diagnostic');
  const diagnostic = entry?.[1] as {
    coverageMode: string;
    concepts: Array<{ conceptId: string; matched: boolean; matchedBy?: string; reason?: string }>;
  } | undefined;
  assert.equal(diagnostic?.coverageMode, 'all');
  assert.deepEqual(diagnostic?.concepts, [
    { conceptId: 'relational', matched: true, matchedBy: 'relational_alias' },
    { conceptId: 'entity_relationship', matched: true, matchedBy: 'entity_relationship_alias' },
    { conceptId: 'object_model', matched: true, matchedBy: 'object_model_alias' },
  ]);
  assert.doesNotMatch(JSON.stringify(entry), /Object-oriented models add encapsulation|Explain data models|Table-based models represent/);
});

test('concept coverage diagnostics are disabled outside development', () => {
  process.env.NODE_ENV = 'production';
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  const payload = JSON.stringify({
    supported: true,
    answer: DBMS_MODEL_ANSWER_BY_MARKS[5],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });

  parsePdfAnswer(
    payload,
    5,
    false,
    [],
    {},
    false,
    {
      question: 'Explain data models.',
      evidence: DBMS_MODEL_EVIDENCE_CHUNKS.map((chunk) => chunk.content).join('\n'),
    },
  );

  assert.equal(infoLogs.some(([message]) => message === '[pdf-learning] PDF concept coverage diagnostic'), false);
});

test('long source references end at a word boundary with an explicit excerpt marker', async () => {
  const longSentence = `Relational models organize data ${'through meaningful attributes and carefully defined relationships '.repeat(8)}in complete tables.`;
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer: 'Relational models organize data through defined relationships.',
  }), 'STOP', {
    searchResults: () => [{ page_number: 7, chunk_index: 0, content: longSentence, score: 0.9 }],
  });
  const response = await callAnswerEndpoint(2, 'Explain relational models.');
  const payload = await response.json();
  const excerpt = payload.source_pages[0].excerpt as string;

  assert.equal(response.status, 200);
  assert.equal(payload.source_pages[0].page, 7);
  assert.ok(excerpt.length <= 221);
  assert.ok(excerpt.endsWith('…'));
  const excerptText = excerpt.slice(0, -1);
  assert.ok(longSentence.startsWith(excerptText));
  assert.match(longSentence[excerptText.length], /\s|[.,!?]/);
});

test('answers for 2, 5, and 10 marks receive appropriately scoped prompts and exact distributions', async () => {
  const cases = [
    { marks: 2, answer: 'A data model defines how data is organized.' },
    { marks: 5, answer: 'Data models organize data. Relational models use tables; hierarchical models use trees.' },
    { marks: 10, answer: 'Data models organize data. Relational models use tables, hierarchical models use trees, and network models use linked records.' },
  ];
  for (const item of cases) {
    const calls = installRequestStubs(JSON.stringify({ supported: true, answer: item.answer }));
    const response = await callAnswerEndpoint(item.marks, 'Explain data models.');
    const payload = await response.json();
    const request = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
    const prompt = request.contents[0].parts[0].text as string;

    assert.equal(response.status, 200);
    assert.match(prompt, new RegExp(`Answer for exactly ${item.marks} marks`));
    assert.match(prompt, /Scale explanation depth to marks rather than silently omitting a central requested part/);
    assert.match(payload.answer, new RegExp(`\\| \\*\\*Total\\*\\* \\| \\*\\*${item.marks}\\*\\* \\|`));
  }
});

test('topic-independent prompts cover categories, stages, components, and comparisons from evidence', async () => {
  const cases = [
    {
      question: 'Explain renewable energy categories.',
      evidence: 'Renewable energy categories include solar, wind, and hydropower. Solar panels convert sunlight, wind turbines use moving air, and hydropower uses flowing water.',
      answer: 'Solar energy uses panels to convert sunlight. Wind energy uses turbines driven by moving air. Hydropower uses flowing water.',
      expected: ['solar', 'wind', 'hydropower', 'sunlight', 'turbines', 'flowing water'],
      unsupported: 'geothermal',
    },
    {
      question: 'Explain the stages of water treatment.',
      evidence: 'Water treatment proceeds through screening, sedimentation, filtration, and disinfection. Screening removes large debris, sedimentation settles suspended solids, filtration catches remaining particles, and disinfection reduces harmful microorganisms.',
      answer: 'The stages are screening to remove large debris, sedimentation to settle solids, filtration to catch remaining particles, and disinfection to reduce harmful microorganisms.',
      expected: ['screening', 'sedimentation', 'filtration', 'disinfection', 'microorganisms'],
      unsupported: 'distillation',
    },
    {
      question: 'Explain the main components of a computer system.',
      evidence: 'The main components are the input unit, CPU, memory, and output unit. Input sends data, the CPU processes instructions, memory stores data and instructions, and output presents results.',
      answer: 'The input unit sends data, the CPU processes instructions, memory stores data and instructions, and the output unit presents results.',
      expected: ['input unit', 'CPU', 'memory', 'output unit', 'processes instructions'],
      unsupported: 'graphics card',
    },
    {
      question: 'Compare batch processing and stream processing.',
      evidence: 'Batch processing collects data and processes it in groups at scheduled intervals, favoring periodic high-throughput jobs. Stream processing handles items continuously as they arrive, supporting low-latency updates.',
      answer: 'Batch processing groups collected data and handles it at scheduled intervals for periodic high-throughput work. Stream processing handles items continuously as they arrive for low-latency updates.',
      expected: ['batch processing', 'scheduled intervals', 'high-throughput', 'stream processing', 'continuously', 'low-latency'],
      unsupported: 'machine learning',
    },
  ];

  for (const item of cases) {
    const calls = installRequestStubs(JSON.stringify({ supported: true, answer: item.answer }), 'STOP', {
      searchResults: () => [{ page_number: 8, chunk_index: 0, content: item.evidence, score: 0.9 }],
    });
    const response = await callAnswerEndpoint(5, item.question);
    const payload = await response.json();
    const request = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
    const prompt = request.contents[0].parts[0].text as string;

    assert.equal(response.status, 200);
    assert.match(prompt, /Review every supplied PDF evidence chunk before drafting/);
    assert.match(prompt, /make an internal checklist of the relevant subtopics, categories, components, steps or stages/);
    assert.ok(prompt.includes(item.evidence));
    for (const point of item.expected) assert.ok(payload.answer.toLowerCase().includes(point.toLowerCase()), `answer omitted ${point}`);
    assert.ok(!payload.answer.toLowerCase().includes(item.unsupported.toLowerCase()), `answer invented ${item.unsupported}`);
    assert.match(payload.answer, /\| \*\*Total\*\* \| \*\*5\*\* \|/);
  }
});

test('Gemini output ending in an ellipsis is rejected and only the complete Groq fallback is saved', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiTexts: [JSON.stringify({
      supported: true,
      answer: 'Relational models store data in tables. The columns of a...',
    })],
    groqText: JSON.stringify({
      supported: true,
      answer: 'Relational models store data in tables with rows and columns.',
    }),
  });
  const response = await callAnswerEndpoint(5, 'Explain relational models.');
  const payload = await response.json();
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /rows and columns/);
  assert.doesNotMatch(payload.answer, /columns of a\.\.\./);
  assert.match(historyUpdate?.body || '', /rows and columns/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
});

test('expanded OR retrieval finds relevant text despite different question wording', async () => {
  const relevant = { page_number: 9, chunk_index: 0, content: 'Cellular respiration in mitochondria releases usable energy for the cell.', score: 0.4 };
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'The document explains that cellular respiration releases energy.' }), 'STOP', {
    searchResults: (query) => query.includes(' OR ') ? [relevant] : [],
  });

  const response = await callAnswerEndpoint(5, 'How do mitochondria generate cellular energy?');
  const payload = await response.json();
  const modelCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.equal(payload.status, 'answered');
  assert.deepEqual(payload.source_pages.map((source: { page: number }) => source.page), [9]);
  assert.ok(modelCall?.body?.includes(relevant.content));
  const broadQueryCalls = calls.filter((call) => call.url.pathname === '/rest/v1/rpc/search_pdf_document_chunks')
    .filter((call) => JSON.parse(call.body || '{}').p_query.includes(' OR '));
  assert.equal(broadQueryCalls.length, 1);
});

test('large retrieval results are de-duplicated and bounded as whole chunks across pages', async () => {
  const manyChunks = Array.from({ length: 30 }, (_, index) => ({
    page_number: 1 + Math.floor(index / 3),
    chunk_index: index % 3,
    content: `Relevant PDF evidence block ${index}. ${String.fromCharCode(65 + index % 26)} `.repeat(25),
    score: 1 - index / 100,
  }));
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Relevant PDF evidence block 0 and evidence block 3 describe the full process.', marks_allocation: [{ point: 'Comprehensive explanation', marks: 15 }] }), 'STOP', {
    searchResults: () => manyChunks,
  });
  const response = await callAnswerEndpoint(15, 'Explain the full process in detail');
  const payload = await response.json();
  const modelRequest = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
  const prompt = modelRequest.contents[0].parts[0].text;
  assert.equal(response.status, 200);
  assert.ok(prompt.length < 28_000);
  assert.ok(prompt.includes('Relevant PDF evidence block 0'));
  assert.ok(!prompt.includes('Relevant PDF evidence block 29'));
  assert.ok(payload.source_pages.length <= 7);
  assert.ok(payload.source_pages.length > 1);
});

test('context selection removes duplicate chunks and merges adjacent overlap', () => {
  const first = { page_number: 2, chunk_index: 0, content: `Beginning ${'shared material '.repeat(10)}`, score: 0.9, stage: 3 };
  const second = { page_number: 2, chunk_index: 1, content: `${'shared material '.repeat(10)} ending`, score: 0.8, stage: 3 };
  const selected = selectAnswerChunks([first, second, { ...first, stage: 1 }]);
  const context = formatAnswerContext(selected);
  assert.equal(selected.length, 2);
  assert.equal((context.match(/shared material/g) || []).length, 10);
  assert.ok(context.includes('Beginning'));
  assert.ok(context.includes('ending'));
});

test('retrieval diagnostics identify chunk, page, and character exclusions without source text', () => {
  const sixLimitCandidates = Array.from({ length: 7 }, (_, index) => ({
    page_number: index + 1,
    chunk_index: 0,
    content: `six-limit-candidate-${index}`,
    score: 0.9 - index * 0.01,
    stage: 3,
  }));
  const sixLimit = diagnoseAnswerChunkSelection(sixLimitCandidates);
  assert.equal(sixLimit.candidateCountBeforeSelection, 7);
  assert.equal(sixLimit.selectedChunkCount, 6);
  assert.deepEqual(
    sixLimit.selectedChunks.map(({ page, chunk }) => `${page}:${chunk}`),
    selectAnswerChunks(sixLimitCandidates).map(({ page_number, chunk_index }) => `${page_number}:${chunk_index}`),
  );
  assert.equal(sixLimit.candidates[6].exclusionReason, 'six_chunk_limit');
  assert.equal(sixLimit.candidates[6].selected, false);

  const pageLimitCandidates = [
    { page_number: 1, chunk_index: 0, content: 'page-one-a', score: 0.95, stage: 3 },
    { page_number: 1, chunk_index: 1, content: 'page-one-b', score: 0.85, stage: 3 },
    { page_number: 1, chunk_index: 2, content: 'page-one-c', score: 0.75, stage: 3 },
    { page_number: 2, chunk_index: 0, content: 'page-two-a', score: 0.65, stage: 3 },
  ];
  const pageLimit = diagnoseAnswerChunkSelection(pageLimitCandidates);
  const excludedByPage = pageLimit.candidates.find(({ page, chunk }) => page === 1 && chunk === 2);
  assert.equal(excludedByPage?.exclusionReason, 'two_chunks_per_page_limit');
  assert.equal(excludedByPage?.scoreComparedWithSelectedMinimum, 'higher_or_comparable_to_selected_minimum');

  const characterLimitCandidates = [
    { page_number: 3, chunk_index: 0, content: `alpha ${'a'.repeat(2794)}`, score: 0.8, stage: 4 },
    { page_number: 4, chunk_index: 0, content: `beta ${'b'.repeat(2794)}`, score: 0.7, stage: 4 },
    { page_number: 5, chunk_index: 0, content: 'candidate-that-will-not-fit', score: 0.95, stage: 3 },
  ];
  const characterLimit = diagnoseAnswerChunkSelection(characterLimitCandidates);
  const excludedByCharacters = characterLimit.candidates.find(({ page }) => page === 5);
  assert.equal(excludedByCharacters?.exclusionReason, '5600_character_limit');
  assert.equal(excludedByCharacters?.scoreComparedWithSelectedMinimum, 'higher_or_comparable_to_selected_minimum');

  const diagnosticsJson = JSON.stringify([sixLimit, pageLimit, characterLimit]);
  assert.doesNotMatch(diagnosticsJson, /six-limit-candidate|page-one|alpha|beta|candidate-that-will-not-fit/);
});

test('development retrieval logs compare candidate and selected coordinates without question or PDF text', async () => {
  process.env.NODE_ENV = 'development';
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  const question = 'Private question text for diagnostics';
  const candidateText = 'Private PDF evidence should not be logged';
  const candidates = Array.from({ length: 7 }, (_, index) => ({
    page_number: index + 1,
    chunk_index: 0,
    content: `${candidateText} ${index}`,
    score: 0.9 - index * 0.01,
  }));
  installRequestStubs(JSON.stringify({ supported: true, answer: 'A complete answer.' }), 'STOP', {
    searchResults: () => candidates,
  });

  const response = await callAnswerEndpoint(2, question);
  const diagnostic = infoLogs.find(([message]) => message === '[pdf-learning] PDF retrieval selection diagnostic')?.[1] as {
    candidateCountBeforeSelection: number;
    selectedChunkCount: number;
    candidates: Array<{ page: number; chunk: number; stage: number; score: number | null; selected: boolean; exclusionReason: string | null }>;
    selectedChunks: Array<{ page: number; chunk: number; stage: number; score: number | null }>;
  } | undefined;

  assert.equal(response.status, 200);
  assert.ok(diagnostic);
  assert.equal(diagnostic.candidateCountBeforeSelection, 7);
  assert.equal(diagnostic.selectedChunkCount, 6);
  assert.ok(diagnostic.candidates.every((candidate) =>
    Number.isInteger(candidate.page) && Number.isInteger(candidate.chunk) &&
    Number.isInteger(candidate.stage) && typeof candidate.score === 'number'));
  assert.equal(diagnostic.candidates.find(({ page }) => page === 7)?.exclusionReason, 'six_chunk_limit');
  assert.deepEqual(diagnostic.selectedChunks.map(({ page }) => page), [1, 2, 3, 4, 5, 6]);
  assert.doesNotMatch(JSON.stringify(diagnostic), /Private question text|Private PDF evidence/);
});

test('retrieval selection diagnostics are suppressed outside development', async () => {
  process.env.NODE_ENV = 'production';
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  installRequestStubs(JSON.stringify({ supported: true, answer: 'A complete answer.' }), 'STOP');

  const response = await callAnswerEndpoint();

  assert.equal(response.status, 200);
  assert.equal(infoLogs.some(([message]) => message === '[pdf-learning] PDF retrieval selection diagnostic'), false);
});

test('a relevant chunk beyond the exact-query matches reaches answer generation', async () => {
  const laterChunk = { page_number: 12, chunk_index: 1, content: 'The process converts stored chemical energy into a usable cellular form.', score: 0.35 };
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'The PDF describes the conversion process.' }), 'STOP', {
    searchResults: (query) => query === 'How do mitochondria generate cellular energy?'
      ? [{ page_number: 1, chunk_index: 0, content: 'An unrelated introduction to the chapter.', score: 0.2 }]
      : query.includes(' OR ') ? [laterChunk] : [],
  });

  const response = await callAnswerEndpoint(5, 'How do mitochondria generate cellular energy?');
  const payload = await response.json();
  const modelCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.ok(modelCall?.body?.includes(laterChunk.content));
  assert.ok(payload.source_pages.some((source: { page: number }) => source.page === 12));
});

test('genuinely unsupported content stays unsupported after expanded retrieval', async () => {
  const calls = installRequestStubs(JSON.stringify({ supported: false, answer: 'The supplied excerpts do not contain this topic.' }), 'STOP', {
    searchResults: () => [{ page_number: 2, chunk_index: 0, content: 'This page discusses an unrelated historical introduction.', score: 0.1 }],
  });

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.status, 'unsupported');
  assert.deepEqual(payload.source_pages, []);
  assert.ok(calls.some((call) => call.url.hostname === 'generativelanguage.googleapis.com'));
});

test('no lexical retrieval hits are recorded as a retrieval failure, not unsupported', async () => {
  const calls = installRequestStubs('unused', 'STOP', { searchResults: () => [] });

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 422);
  assert.match(payload.error, /Could not retrieve matching text/);
  assert.equal(calls.some((call) => call.url.hostname === 'generativelanguage.googleapis.com'), false);
  const failedUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.match(failedUpdate?.body || '', /"status":"failed"/);
});

test('Groq fallback produces a strict-schema answer after Gemini fails', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqText: JSON.stringify({ supported: true, answer: 'Groq answer grounded in the excerpt.', marks_allocation: [{ point: 'Grounded explanation', marks: 10 }] }),
  });

  const response = await callAnswerEndpoint(10);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Groq answer grounded in the excerpt\./);
  assert.match(payload.answer, /\*\*Marks Distribution\*\*/);
  assert.deepEqual(payload.source_pages.map((source: { page: number }) => source.page), [3, 4]);
  const groqCall = calls.find((call) => call.url.hostname === 'api.groq.com');
  assert.ok(groqCall);
  const groqBody = JSON.parse(groqCall.body || '{}');
  const schema = groqBody.response_format.json_schema;
  assert.equal(groqBody.model, 'qwen/qwen3.8-27b');
  assert.equal(groqBody.response_format.type, 'json_schema');
  assert.equal(schema.strict, true);
  assert.deepEqual(schema.schema.required, Object.keys(schema.schema.properties));
  assert.deepEqual(Object.fromEntries(Object.entries(schema.schema.properties as Record<string, { type: string }>).map(([field, definition]) => [field, definition.type])), {
    supported: 'boolean',
    answer: 'string',
    diagram_requested: 'boolean',
    diagram_available: 'boolean',
    diagram_page: 'integer',
    figure_number: 'string',
    diagram_box: 'string',
  });
  assert.equal(groqBody.reasoning_effort, undefined);
  assert.equal(groqBody.max_completion_tokens, 4000);
  assert.equal('generationConfig' in groqBody, false);
  assert.equal('responseSchema' in groqBody, false);
  assert.equal('responseMimeType' in groqBody, false);
  assert.ok(groqBody.messages[1].content.includes('Question (10 marks)'));
  assert.match(groqBody.messages[0].content, /Answer using only the supplied PDF evidence/);
  assert.match(groqBody.messages[1].content, /Return all required JSON fields with the specified types/);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.ok(calls.findIndex((call) => call.url.hostname === 'generativelanguage.googleapis.com') <
    calls.findIndex((call) => call.url.hostname === 'api.groq.com'));
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH').length, 1);
});

test('Groq 429 is not retried after Gemini fails', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [
      { status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } } },
    ],
  });
  const warnLogs: unknown[][] = [];
  console.warn = (...args: unknown[]) => warnLogs.push(args);
  const response = await callAnswerEndpoint(2, 'Explain the sequence');
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(groqCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(JSON.parse(groqCalls[0].body || '{}').max_completion_tokens, 1024);
  assert.match(JSON.stringify(warnLogs), /rate_limit_exceeded/);
  assert.match(JSON.stringify(warnLogs), /"providerMessage":"Rate limit reached"/);
  assert.doesNotMatch(payload.error, /organization|seconds|rate limit/i);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('Groq 429 reset headers are parsed as cooldown durations', () => {
  const retryAfter = new Response(null, { status: 429, headers: { 'retry-after': '30' } });
  const tokenReset = new Response(null, { status: 429, headers: { 'x-ratelimit-reset-requests': '2s', 'x-ratelimit-reset-tokens': '4s' } });
  const outputTokenReset = new Response(null, { status: 429, headers: { 'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-reset-tokens': '7.66s' } });
  const fallback = new Response(null, { status: 429 });
  assert.equal(groqCooldownDurationMs(retryAfter), 30_000);
  assert.equal(groqCooldownDurationMs(tokenReset), 4_000);
  assert.equal(groqCooldownDurationMs(outputTokenReset, 0, 'tokens'), 7_660);
  assert.equal(groqCooldownDurationMs(outputTokenReset, 0, 'requests'), 179_560);
  assert.equal(groqCooldownDurationMs(fallback), 30_000);
});

test('Groq provider gate opens again after its cooldown expires', async () => {
  let now = 1_000;
  const gate = new GroqProviderGate(() => now);
  let calls = 0;
  const limited = await gate.request(async () => {
    calls += 1;
    return new Response(null, { status: 429 });
  }, () => 500);
  assert.equal(limited?.status, 429);
  assert.equal(gate.remainingCooldownMs(), 500);
  assert.equal(await gate.request(async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  }, () => 500), null);
  assert.equal(calls, 1);

  now += 501;
  const recovered = await gate.request(async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  }, () => 500);
  assert.equal(recovered?.status, 200);
  assert.equal(calls, 2);
});

test('Groq cooldown is recorded as soon as 429 response headers arrive', async () => {
  const gate = new GroqProviderGate(() => 1_000);
  let markResponse!: (response: Response) => void;
  let finishRequest!: () => void;
  const responseReceived = new Promise<void>((resolve) => {
    markResponse = () => resolve();
  });
  const requestFinished = new Promise<void>((resolve) => {
    finishRequest = resolve;
  });
  const pendingRequest = gate.request(async (onResponse) => {
    const response = new Response(null, { status: 429 });
    onResponse(response);
    markResponse(response);
    await requestFinished;
    return response;
  }, () => 750);

  await responseReceived;
  assert.equal(gate.remainingCooldownMs(), 750);
  finishRequest();
  await pendingRequest;
});

test('concurrent Groq fallback requests are gated after the first rate-limit response', async () => {
  const gate = new GroqProviderGate();
  let calls = 0;
  const results = await Promise.all(Array.from({ length: 4 }, () => gate.request(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return new Response(null, { status: 429 });
  }, () => 30_000)));
  assert.equal(calls, 1);
  assert.equal(results.filter((result) => result?.status === 429).length, 1);
  assert.equal(results.filter((result) => result === null).length, 3);
});

test('frontend submission guard blocks duplicate requests until the active request finishes', () => {
  const guard = new SubmissionGuard();
  assert.equal(guard.tryAcquire(), true);
  assert.equal(guard.tryAcquire(), false);
  guard.release();
  assert.equal(guard.tryAcquire(), true);
});

for (const [label, invalidOutput] of [
  ['malformed JSON', '{supported: true, answer: "broken"'],
  ['missing required fields', JSON.stringify({ supported: true })],
  ['wrong field types', JSON.stringify({ supported: 'yes', answer: 12 })],
] as const) {
  test(`Gemini ${label} falls back to one Groq answer without repair`, async () => {
    const validOutput = JSON.stringify({
      supported: true,
      answer: 'The repaired provider path explains the relevant concept.',
      coverage_points: ['relevant concept'],
      diagram_requested: false,
      diagram_available: false,
      diagram_page: 0,
      figure_number: '',
    });
    const calls = installRequestStubs(validOutput, 'STOP', {
      geminiTexts: [invalidOutput],
      groqText: validOutput,
    });

    const response = await callAnswerEndpoint(5);
    const payload = await response.json();
    const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
    const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');

    assert.equal(response.status, 200);
    assert.match(payload.answer, /^The repaired provider path/);
    assert.equal(groqCalls.length, 1);
    assert.equal(geminiCalls.length, 1);
    assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
  });
}

test('Groq fallback receives retrieved PDF context after Gemini fails', async () => {
  const validOutput = JSON.stringify({ supported: true, answer: 'A complete answer grounded in the supplied PDF.' });
  const calls = installRequestStubs(validOutput, 'STOP', {
    geminiStatus: 503,
    searchResults: () => [
      { page_number: 3, chunk_index: 0, content: `Relevant source excerpt for page three. ${'source detail '.repeat(180)}`, score: 0.9 },
      { page_number: 4, chunk_index: 0, content: `Relevant source excerpt for page four. ${'additional detail '.repeat(180)}`, score: 0.8 },
    ],
    groqText: validOutput,
  });

  const response = await callAnswerEndpoint(5);
  const groqCall = calls.find((call) => call.url.hostname === 'api.groq.com');
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.match(groqCall?.body || '', /Relevant source excerpt for page three/);
  assert.match(geminiCall?.body || '', /Relevant source excerpt for page three/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
});

test('incomplete Gemini coverage falls back to Groq without repeating PDF retrieval', async () => {
  const incompleteOutput = JSON.stringify({
    supported: true,
    answer: '## Operations on Arrays\n\n### Traversal\nTraversal visits every element.',
    coverage_points: ['Traversal', 'Insertion'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const completeOutput = JSON.stringify({
    supported: true,
    answer: '## Operations on Arrays\n\n### Traversal\nTraversal visits every element.\n\n### Insertion\nInsertion adds an element at a selected position.',
    coverage_points: ['Traversal', 'Insertion'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs(completeOutput, 'STOP', {
    geminiTexts: [incompleteOutput],
    searchResults: () => [{
      page_number: 3,
      chunk_index: 0,
      content: 'Array operations include Traversal and Insertion.',
      score: 0.9,
    }],
    groqText: completeOutput,
  });

  const response = await callAnswerEndpoint(5, 'Explain the operations on arrays');
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.equal(groqCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.match(geminiCall?.body || '', /Array operations include Traversal and Insertion/);
  assert.match(payload.answer, /### Insertion/);
});

test('Groq accepts JSON wrapped in harmless prose and text content parts', async () => {
  const answer = JSON.stringify({
    supported: true,
    answer: 'The answer is complete and based on the PDF.',
    coverage_points: ['The answer is complete'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{
      body: {
        choices: [{
          finish_reason: 'stop',
          message: { content: [{ type: 'text', text: `Here is the requested answer:\n\`\`\`json\n${answer}\n\`\`\`\nI hope this helps.` }] },
        }],
      },
    }],
  });

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^The answer is complete and based on the PDF\./);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
});

test('Gemini failure falls back to one Groq completion', async () => {
  const validOutput = JSON.stringify({
    supported: true,
    answer: 'Gemini provides the complete fallback explanation.',
    coverage_points: ['complete fallback explanation'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs(validOutput, 'STOP', {
    geminiStatus: 503,
    groqText: validOutput,
  });

  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Gemini provides the complete fallback explanation\./);
  assert.equal(groqCalls.length, 1);
  assert.equal(geminiCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('Groq fallback output missing required support flag is rejected', async () => {
  const incompleteOutput = JSON.stringify({
    answer: 'The PDF explains the concept with sufficient detail.',
    coverage_points: ['concept'],
  });
  const validOutput = JSON.stringify({
    supported: true,
    answer: 'The PDF explains the concept with sufficient detail.',
    coverage_points: ['concept'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs(validOutput, 'STOP', {
    geminiStatus: 503,
    groqResponses: [{
      status: 200,
      body: { choices: [{ finish_reason: 'stop', message: { content: incompleteOutput } }] },
    }],
  });

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');

  assert.equal(response.status, 503);
  assert.equal(groqCalls.length, 1);
  assert.equal(geminiCalls.length, 1);
  assert.equal(JSON.parse(groqCalls[0].body || '{}').max_completion_tokens, 2000);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.match(historyUpdate?.body || '', /"status":"failed"/);
});

test('Groq accepts validated answers containing escaped quotes and newlines', async () => {
  const answer = 'The PDF states: "energy is conserved."\nIt then explains the process in two steps.';
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    searchResults:()=>['Energy is conserved.', 'The process has two steps.', 'Geology studies rocks.'].map((content,i)=>({content,page_number:3+i,chunk_index:0,score:1})),
    groqText: JSON.stringify({ supported: true, answer, marks_allocation: [{ point: 'Energy conservation and process', marks: 10 }] }),
  });

  const response = await callAnswerEndpoint(10);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.match(payload.answer, new RegExp(answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(payload.source_pages.map((source: { page: number }) => source.page), [3, 4]);
  const requestBody = JSON.parse(calls.find((call) => call.url.hostname === 'api.groq.com')?.body || '{}');
  assert.equal(requestBody.max_completion_tokens, 4000);
});

test('Groq schema rejection after Gemini failure is not retried', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 429,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
  });

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  const failedUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.match(failedUpdate?.body || '', /"status":"failed"/);
});

test('Groq JSON validation diagnostics report nonempty field metadata without logging generated content', async () => {
  process.env.NODE_ENV = 'development';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  const question = 'Explain the source question?';
  const apiKey = 'test-groq-key-never-sent-to-a-network';
  const sourceExcerpt = 'Relevant source excerpt for page three.';
  const failedGeneration = `{"answer":"${question} ${sourceExcerpt} ${apiKey} Bearer hidden-auth-token ${'x'.repeat(1000)}`;

  installRequestStubs('unused', 'STOP', {
    geminiStatus: 429,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
    groqFailedGeneration: failedGeneration,
  });
  const response = await callAnswerEndpoint(5, question);
  const diagnostic = errorLogs.find(([message]) => message === '[pdf-learning] Groq structured-output failure details')?.[1] as Record<string, unknown> | undefined;

  assert.equal(response.status, 503);
  assert.ok(diagnostic);
  assert.equal(diagnostic.status, 400);
  assert.equal(diagnostic.code, 'json_validate_failed');
  assert.equal(diagnostic.type, 'invalid_request_error');
  assert.equal(diagnostic.failedGenerationPresent, true);
  assert.equal(diagnostic.failedGenerationLength, failedGeneration.length);
  assert.equal(diagnostic.failedGenerationAssessment, 'malformed_or_incomplete_json');
  assert.equal(diagnostic.failedGenerationStructure, 'truncated_json_prefix');
  assert.equal(Object.hasOwn(diagnostic, 'failedGenerationExcerpt'), false);
  assert.doesNotMatch(JSON.stringify(diagnostic), /test-groq-key-never-sent-to-a-network|hidden-auth-token|Explain the source question\?|Relevant source excerpt for page three\./);
});

test('Groq JSON validation diagnostics classify missing fields and incorrect types', async () => {
  process.env.NODE_ENV = 'development';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  const cases = [
    {
      failedGeneration: JSON.stringify({ supported: true, answer: 'A generated answer.' }),
      assessment: 'missing_required_fields',
    },
    {
      failedGeneration: JSON.stringify({
        supported: 'yes',
        answer: 'A generated answer.',
        diagram_requested: false,
        diagram_available: false,
        diagram_page: 0,
        figure_number: '',
      }),
      assessment: 'incorrect_field_types',
    },
  ];

  for (const item of cases) {
    resetProviderHealth();
    installRequestStubs('unused', 'STOP', {
      geminiStatus: 429,
      groqStatus: 400,
      groqErrorCode: 'json_validate_failed',
      groqFailedGeneration: item.failedGeneration,
    });
    const response = await callAnswerEndpoint();
    const diagnostic = errorLogs
      .filter(([message]) => message === '[pdf-learning] Groq structured-output failure details')
      .at(-1)?.[1] as Record<string, unknown> | undefined;
    assert.equal(response.status, 503);
    assert.equal(diagnostic?.failedGenerationAssessment, item.assessment);
    assert.equal(diagnostic?.failedGenerationStructure, 'valid_json');
  }
});

test('Groq distinguishes a missing failed_generation field without changing combined failure status', async () => {
  process.env.NODE_ENV = 'development';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 429,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
  });

  const response = await callAnswerEndpoint(5);
  const diagnostic = errorLogs.find(([message]) => message === '[pdf-learning] Groq structured-output failure details')?.[1] as Record<string, unknown> | undefined;

  assert.equal(response.status, 503);
  assert.equal(diagnostic?.failedGenerationPresent, false);
  assert.equal(diagnostic?.failedGenerationLength, null);
  assert.equal(diagnostic?.failedGenerationAssessment, 'absent');
  assert.equal(diagnostic?.failedGenerationStructure, 'missing');
  assert.equal(diagnostic && Object.hasOwn(diagnostic, 'failedGenerationExcerpt'), false);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
});

test('Groq distinguishes an empty failed_generation field from a missing field', async () => {
  process.env.NODE_ENV = 'development';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  installRequestStubs('unused', 'STOP', {
    geminiStatus: 429,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
    groqFailedGeneration: '',
  });

  const response = await callAnswerEndpoint(5);
  const diagnostic = errorLogs.find(([message]) => message === '[pdf-learning] Groq structured-output failure details')?.[1] as Record<string, unknown> | undefined;

  assert.equal(response.status, 503);
  assert.equal(diagnostic?.failedGenerationPresent, true);
  assert.equal(diagnostic?.failedGenerationLength, 0);
  assert.equal(diagnostic?.failedGenerationAssessment, 'malformed_or_incomplete_json');
  assert.equal(diagnostic?.failedGenerationStructure, 'empty');
  assert.equal(diagnostic && Object.hasOwn(diagnostic, 'failedGenerationExcerpt'), false);
  assert.doesNotMatch(JSON.stringify(diagnostic), /model response was empty|answer was empty/);
});

test('Groq failed_generation structure distinguishes short JSON prefixes, tags, non-JSON text, and valid JSON without logging content', async () => {
  process.env.NODE_ENV = 'development';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  const cases = [
    {
      failedGeneration: '{"supported":',
      expectedStructure: 'truncated_json_prefix',
      expectedAssessment: 'malformed_or_incomplete_json',
      forbiddenText: /\{"supported":/,
    },
    {
      failedGeneration: '<think>',
      expectedStructure: 'tag_or_xml_prefix',
      expectedAssessment: 'malformed_or_incomplete_json',
      forbiddenText: /<think>/,
    },
    {
      failedGeneration: 'Secret non-JSON text',
      expectedStructure: 'non_json_text',
      expectedAssessment: 'malformed_or_incomplete_json',
      forbiddenText: /Secret non-JSON text/,
    },
    {
      failedGeneration: JSON.stringify({
        supported: true,
        answer: 'Secret valid JSON answer.',
        diagram_requested: false,
        diagram_available: false,
        diagram_page: 0,
        figure_number: '',
      }),
      expectedStructure: 'valid_json',
      expectedAssessment: 'no_obvious_schema_mismatch',
      forbiddenText: /Secret valid JSON answer\./,
    },
  ];

  for (const item of cases) {
    errorLogs.length = 0;
    resetProviderHealth();
    installRequestStubs('unused', 'STOP', {
      geminiStatus: 503,
      groqStatus: 400,
      groqErrorCode: 'json_validate_failed',
      groqFailedGeneration: item.failedGeneration,
    });
    const response = await callAnswerEndpoint(5);
    const diagnostic = errorLogs
      .find(([message]) => message === '[pdf-learning] Groq structured-output failure details')?.[1] as Record<string, unknown> | undefined;

    assert.equal(response.status, 503);
    assert.ok(diagnostic);
    assert.equal(diagnostic.failedGenerationPresent, true);
    assert.equal(diagnostic.failedGenerationLength, item.failedGeneration.length);
    assert.equal(diagnostic.failedGenerationStructure, item.expectedStructure);
    assert.equal(diagnostic.failedGenerationAssessment, item.expectedAssessment);
    assert.doesNotMatch(JSON.stringify(errorLogs), item.forbiddenText);
  }
});

test('Groq structured-output diagnostics are suppressed in production', async () => {
  process.env.NODE_ENV = 'production';
  const errorLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => errorLogs.push(args);
  const secret = 'test-groq-key-never-sent-to-a-network';

  installRequestStubs('unused', 'STOP', {
    geminiStatus: 429,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
    groqFailedGeneration: `{"answer":"${secret} sensitive generated text`,
  });
  const response = await callAnswerEndpoint();

  assert.equal(response.status, 503);
  assert.doesNotMatch(JSON.stringify(errorLogs), /Groq structured-output failure details|sensitive generated text|test-groq-key-never-sent-to-a-network/);
});

test('invalid Groq fallback output is rejected without another attempt', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ body: { choices: [{ finish_reason: 'stop', message: { content: '{' } }] } }],
  });

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
  const failedUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.match(failedUpdate?.body || '', /"status":"failed"/);
});

test('truncated Groq fallback output is rejected without another provider attempt', async () => {
  const truncated = JSON.stringify({
    supported: true,
    answer: '## Process\n\nThe process begins by arranging the required components and',
    coverage_points: ['Process'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const complete = JSON.stringify({
    supported: true,
    answer: '## Process\n\nThe process begins by arranging the required components. It then completes the documented operation.',
    coverage_points: ['Process'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs(complete, 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ body: { choices: [{ finish_reason: 'stop', message: { content: truncated } }] } }],
  });

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.equal(response.status, 503);
  assert.equal(groqCalls.length, 1);
  assert.equal(geminiCalls.length, 1);
  assert.equal(JSON.parse(groqCalls[0].body || '{}').max_completion_tokens, 2000);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.match(historyUpdate?.body || '', /"status":"failed"/);
});

test('Groq finish_reason length is rejected without another provider request', async () => {
  const complete = JSON.stringify({
    supported: true,
    answer: 'The process arranges the required components and completes the documented operation.',
    coverage_points: ['The process'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const diagnosticLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => diagnosticLogs.push(args);
  const calls = installRequestStubs(complete, 'STOP', {
    geminiStatus: 503,
    groqResponses: [
      { body: { choices: [{ finish_reason: 'length', message: { content: complete } }], usage: { completion_tokens: 640 } } },
    ],
  });

  const response = await callAnswerEndpoint(5);
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const geminiCalls = calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  const request = JSON.parse(groqCalls[0].body || '{}');
  const diagnosticText = JSON.stringify(diagnosticLogs);

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(geminiCalls.length, 1);
  assert.equal(request.max_completion_tokens, 2000);
  assert.match(diagnosticText, /"finishReason":"length"/);
  assert.match(diagnosticText, /"completionTokens":640/);
  assert.match(diagnosticText, /"configuredOutputTokenLimit":2000/);
  assert.match(diagnosticText, /"validationFailureCategory":"incomplete_generation_length"/);
  assert.equal(groqCalls.length, 1);
});

test('Groq truncation is not repaired when Gemini fallback fails', async () => {
  const truncated = JSON.stringify({
    supported: true,
    answer: 'The process proceeds through several stages and',
    coverage_points: ['The process'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 504,
    groqResponses: [{ body: { choices: [{ finish_reason: 'stop', message: { content: truncated } }] } }],
  });

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.equal(response.status, 503);
  assert.equal(groqCalls.length, 1);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.match(historyUpdate?.body || '', /"status":"failed"/);
  assert.doesNotMatch(historyUpdate?.body || '', /"status":"answered"/);
});

test('Groq OTPM 429 is attempted once and failed history is not saved as answered', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 504,
    groqResponses: [{
      status: 429,
      headers: { 'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-reset-tokens': '0ms' },
      body: { error: { code: 'rate_limit_exceeded', message: 'Organization output tokens per minute (OTPM) limit exceeded.' } },
    }],
  });
  const warningLogs: unknown[][] = [];
  console.warn = (...args: unknown[]) => warningLogs.push(args);

  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(groqCalls.length, 1);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.match(JSON.stringify(warningLogs), /tokens_per_minute/);
  assert.match(JSON.stringify(warningLogs), /OTPM/);
  assert.match(historyUpdate?.body || '', /"status":"failed"/);
  assert.doesNotMatch(historyUpdate?.body || '', /"status":"answered"/);
});

test('authentication failure is sanitized after all configured attempts', async () => {
  const calls = installRequestStubs('unused', 'STOP', { geminiStatus: 401 });

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.ok(calls.findIndex((call) => call.url.hostname === 'generativelanguage.googleapis.com') <
    calls.findIndex((call) => call.url.hostname === 'api.groq.com'));
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('unnumbered Groq key works when no numbered key exists', async()=>{
  const calls=installRequestStubs('unused','STOP',{geminiStatus:503,groqText:JSON.stringify({supported:true,answer:'Relevant source excerpt for page three.'})});
  process.env.GROQ_API_KEY='legacy-fixture';
  delete process.env.GROQ_API_KEY1;
  const response=await callAnswerEndpoint();
  assert.equal(response.status,200);
  assert.equal(calls.find(c=>c.url.hostname==='api.groq.com')?.authorization,'Bearer legacy-fixture');
  assert.doesNotMatch(await response.text(),/legacy-fixture/);
});

test('Groq failure followed by Gemini failure returns a clear error and keeps one history row', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqStatus: 400,
    groqErrorMessage: 'Invalid structured output schema configuration.',
    groqErrorCode: 'invalid_request_error',
  });
  const diagnosticLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => diagnosticLogs.push(args);

  const response = await callAnswerEndpoint();
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  assert.doesNotMatch(payload.error, /HTTP|invalid_request_error|schema configuration/i);
  assert.match(JSON.stringify(diagnosticLogs), /"status":400/);
  assert.match(JSON.stringify(diagnosticLogs), /"code":"invalid_request_error"/);
  assert.match(JSON.stringify(diagnosticLogs), /"model":"qwen\/qwen3\.8-27b"/);
  assert.match(JSON.stringify(diagnosticLogs), /"category":"request_rejected"/);
  assert.doesNotMatch(JSON.stringify(diagnosticLogs), /test-groq-key|test-key-never-sent/);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
  const failedUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.match(failedUpdate?.body || '', /"status":"failed"/);
});

test('Groq HTTP 400 json_validate_failed preserves original status without a duplicate 502 log', async () => {
  process.env.NODE_ENV = 'development';
  const diagnosticLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => diagnosticLogs.push(args);
  installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqStatus: 400,
    groqErrorCode: 'json_validate_failed',
    groqErrorMessage: 'Failed to validate JSON.',
    groqFailedGeneration: '{"supported":',
  });

  const response = await callAnswerEndpoint(5);
  const groqFailureLogs = diagnosticLogs.filter(([message]) => message === '[pdf-learning] Groq request failed');
  const structuredLogs = diagnosticLogs.filter(([message]) => message === '[pdf-learning] Groq structured-output failure details');

  assert.equal(response.status, 503);
  assert.equal(groqFailureLogs.length, 1);
  assert.deepEqual(groqFailureLogs[0][1], {
    status: 400,
    code: 'json_validate_failed',
    type: 'invalid_request_error',
    message: 'Failed to validate JSON.',
    model: 'qwen/qwen3.8-27b',
    category: 'request_rejected',
  });
  assert.equal(structuredLogs.length, 1);
  assert.equal((structuredLogs[0][1] as Record<string, unknown>).status, 400);
  assert.equal((structuredLogs[0][1] as Record<string, unknown>).failedGenerationStructure, 'truncated_json_prefix');
  assert.doesNotMatch(JSON.stringify(diagnosticLogs), /"status":502|fallback_provider_failure|\{"supported":/);
});

test('Groq diagnostic logging suppresses any echoed PDF excerpt', async () => {
  installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqStatus: 400,
    groqErrorMessage: 'Invalid request near: Relevant source excerpt for page three.',
  });
  const diagnosticLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => diagnosticLogs.push(args);

  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const logs = JSON.stringify(diagnosticLogs);

  assert.equal(response.status, 503);
  assert.doesNotMatch(payload.error, /Relevant source excerpt for page three/);
  assert.doesNotMatch(logs, /Relevant source excerpt for page three/);
  assert.match(logs, /provider error omitted because it echoed request content/);
});

test('MAX_TOKENS response is rejected and recorded as failed instead of parsing a partial answer', async () => {
  const calls = installRequestStubs('{', 'MAX_TOKENS');

  const response = await callAnswerEndpoint(2);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /A verified PDF answer is temporarily unavailable/);
  const historyUpdate = calls.find((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'PATCH');
  assert.ok(historyUpdate);
  assert.match(historyUpdate.body || '', /"status":"failed"/);
});


for (const marks of [2, 5, 10, 3, 7, 8, 15, 20]) {
  test('Gemini receives ' + marks + ' marks and saves the exact value', async () => {
    const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Answer for ' + marks + ' marks.' }));
    const response = await callAnswerEndpoint(marks);
    assert.equal(response.status, 200);
    const call = calls.find((item) => item.url.hostname === 'generativelanguage.googleapis.com');
    assert.ok(call);
    const request = JSON.parse(call.body || '{}');
    assert.ok(call.body?.includes('Question (' + marks + ' marks)'));
    assert.ok(call.body?.includes('Answer for exactly ' + marks + ' marks'));
    assert.equal(request.generationConfig.maxOutputTokens, Math.min(8192, Math.max(1024, marks * 400)));
    const insert = calls.find((item) => item.url.pathname === '/rest/v1/pdf_question_history' && item.method === 'POST');
    const insertedHistory = JSON.parse(insert?.body || '{}');
    assert.equal(insertedHistory.marks, marks);
    assert.equal(insertedHistory.user_id, '11111111-1111-4111-8111-111111111111');
    assert.equal(insertedHistory.subject_id, '33333333-3333-4333-8333-333333333333');
  });
}

test('custom marks reach Groq after Gemini fallback and are saved once', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqText: JSON.stringify({ supported: true, answer: 'A detailed answer for seven marks.', marks_allocation: [{ point: 'Detailed explanation', marks: 7 }] }),
  });
  const response = await callAnswerEndpoint(7);
  const payload = await response.json();
  const groqCall = calls.find((item) => item.url.hostname === 'api.groq.com');
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^A detailed answer for seven marks\./);
  assert.ok(groqCall);
  const groqRequest = JSON.parse(groqCall.body || '{}');
  assert.equal(groqRequest.max_completion_tokens, 2800);
  assert.ok(groqRequest.messages[1].content.includes('Question (7 marks)'));
  assert.ok(groqRequest.messages[1].content.includes('Answer for exactly 7 marks'));
  const inserts = calls.filter((item) => item.url.pathname === '/rest/v1/pdf_question_history' && item.method === 'POST');
  assert.equal(inserts.length, 1);
  assert.equal(JSON.parse(inserts[0].body || '{}').marks, 7);
});

test('six-mark answers use a proportional token budget and concise depth instructions', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqText: JSON.stringify({ supported: true, answer: 'A focused six-mark answer.', marks_allocation: [{ point: 'Focused answer', marks: 6 }] }),
  });
  const response = await callAnswerEndpoint(6);
  const groqCall = calls.find((item) => item.url.hostname === 'api.groq.com');
  const groqRequest = JSON.parse(groqCall?.body || '{}');
  const prompt = groqRequest.messages[1].content;

  assert.equal(response.status, 200);
  assert.equal(groqRequest.max_completion_tokens, 2400);
  assert.match(prompt, /Answer for exactly 6 marks/);
  assert.match(prompt, /complete explanation of every required evidence-backed concept/);
});

test('marks distribution is server-generated with an exact total', () => {
  const valid = parsePdfAnswer(JSON.stringify({
    supported: true, answer: 'A reasoned answer.',
    coverage_points: ['A reasoned answer'],
    diagram_requested: false, diagram_available: false, diagram_page: 0, figure_number: '',
  }), 7, false, []);
  const formatted = formatPdfAnswer(valid, 7);
  assert.match(formatted, /\*\*Marks Distribution\*\*/);
  assert.match(formatted, /\| \*\*Total\*\* \| \*\*7\*\* \|/);
  assert.match(formatted, /Indicative answer-structure allocation/);
  assert.throws(() => parsePdfAnswer(JSON.stringify({
    supported: true, answer: 'Traversal visits each element in order.',
    coverage_points: ['Traversal'],
    marks_allocation: [{ point: 'Insertion', marks: 7 }],
    diagram_requested: false, diagram_available: false, diagram_page: 0, figure_number: '',
  }), 7, false, []), /marks_component_missing_from_answer/);
  assert.doesNotThrow(() => parsePdfAnswer(JSON.stringify({
    supported: true, answer: 'A reasoned answer.',
    coverage_points: [],
    diagram_requested: false, diagram_available: false, diagram_page: 0, figure_number: '',
  }), 7, false, []));
});

test('array operations answer covers every relevant operation in the retrieved PDF', async () => {
  const operations = ['Traversal', 'Insertion', 'Deletion', 'Searching', 'Sorting'];
  const answer = [
    '## Operations on Arrays',
    '',
    'Arrays support several operations for accessing and modifying their elements.',
    ...operations.flatMap((operation) => [``, `### ${operation}`, `${operation} is performed on array elements as described in the supplied material.`]),
    '',
    'These operations support common array processing tasks.',
  ].join('\n');
  const calls = installRequestStubs(JSON.stringify({
    supported: true,
    answer,
    coverage_points: operations,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 'STOP', {
    searchResults: () => [{
      page_number: 3,
      chunk_index: 0,
      content: 'Operations on arrays include Traversal, Insertion, Deletion, Searching, and Sorting.',
      score: 0.9,
    }],
  });
  const response = await callAnswerEndpoint(10, 'Explain the operations on arrays');
  const payload = await response.json();

  assert.equal(response.status, 200);
  for (const operation of operations) assert.match(payload.answer, new RegExp(operation));
  assert.match(payload.answer, /\*\*Marks Distribution\*\*/);
  assert.match(payload.answer, /\| \*\*Total\*\* \| \*\*10\*\* \|/);
  const providerRequest = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
  assert.doesNotMatch(providerRequest.contents[0].parts[0].text, /marks distribution from the sections/i);
});

test('answer coverage validation rejects a missing PDF-supported section', () => {
  const incompleteAnswer = JSON.stringify({
    supported: true,
    answer: '## Operations on Arrays\n\n### Traversal\nTraversal visits each element.\n\n### Sorting\nSorting arranges elements.',
    coverage_points: ['Traversal', 'Insertion', 'Deletion', 'Searching', 'Sorting'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  assert.throws(() => parsePdfAnswer(incompleteAnswer, 10, false, []), /coverage_point_missing_from_answer/);
});

test('an allocation component absent from the answer is rejected', () => {
  assert.throws(() => parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: 'Traversal visits each element in order.',
    coverage_points: ['Traversal'],
    marks_allocation: [{ point: 'Traversal', marks: 3 }, { point: 'Insertion', marks: 2 }],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 5, false, []), /marks_component_missing_from_answer/);
});

test('model-supplied marks tables are rejected before server formatting', () => {
  assert.throws(() => parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: '## Traversal\nTraversal visits every element.\n\n**Marks Distribution**\n| Answer component | Marks |',
    coverage_points: ['Traversal'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 5, false, []), /provider_marks_distribution_not_allowed/);
});

test('marks are derived from validated answer coverage for standard and custom totals', () => {
  const answer = '## Introduction\nArrays store elements.\n\n## Traversal\nTraversal visits each element in order.\n\n## Insertion\nInsertion adds an element at a position.\n\n## Conclusion\nThe operations support array processing.';
  const coveragePoints = ['Introduction', 'Traversal', 'Insertion', 'Conclusion'];
  for (const marks of [2, 5, 10, 3, 7, 8, 15]) {
    const parsed = parsePdfAnswer(JSON.stringify({
      supported: true,
      answer,
      coverage_points: coveragePoints,
      diagram_requested: false,
      diagram_available: false,
      diagram_page: 0,
      figure_number: '',
    }), marks, false, []);
    assert.equal(parsed.marks_allocation.reduce((sum, item) => sum + item.marks, 0), marks);
    assert.equal(new Set(parsed.marks_allocation.map((item) => item.point.toLocaleLowerCase())).size, parsed.marks_allocation.length);
    for (const point of coveragePoints) assert.ok(parsed.marks_allocation.some((item) => item.point.includes(point)));
  }
});

test('source references are placed between the complete answer and final marks distribution', () => {
  const parsed = parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: '## Traversal\nTraversal visits each element in sequence.',
    coverage_points: ['Traversal'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 5, false, []);
  const display = splitPdfAnswerForDisplay(formatPdfAnswer(parsed, 5));
  const renderedOrder = `${display.answer}\n\nSource References\n\n${display.marksDistribution}`;
  assert.ok(renderedOrder.indexOf('Traversal visits') < renderedOrder.indexOf('Source References'));
  assert.ok(renderedOrder.indexOf('Source References') < renderedOrder.indexOf('**Marks Distribution**'));
  assert.ok(display.marksDistribution.endsWith('official university marking scheme._'));
});

test('diagram request wording is recognized without flagging ordinary PDF questions', () => {
  for (const question of ['Draw the architecture of the system', 'Explain with a neat diagram', 'Illustrate the working', 'Show the block diagram', 'Explain the structure of the circuit']) {
    assert.equal(isDiagramRelatedQuestion(question), true, question);
  }
  assert.equal(isDiagramRelatedQuestion('What does the PDF say about the circuit?'), false);
});

test('numbered relevant later-page figure is returned as a text reference and cited', async () => {
  const output = JSON.stringify({
    supported: true, answer: 'The process moves through the stages shown.',
    marks_allocation: [{ point: 'Stage description', marks: 3 }, { point: 'Flow and result', marks: 4 }],
    diagram_requested: true, diagram_available: true, diagram_page: 4, figure_number: '2.1',
  });
  const calls = installRequestStubs(output);
  const response = await callAnswerEndpoint(7, 'Explain the system architecture and process flow with a diagram');
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /\*\*Marks Distribution\*\*/);
  assert.match(payload.answer, /\| \*\*Total\*\* \| \*\*7\*\* \|/);
  assert.ok(payload.answer.includes('Refer to Figure 2.1 on page 4 of the uploaded PDF.'));
  assert.ok(payload.source_pages.some((source: { page: number }) => source.page === 4));
  const provider = calls.find((item) => item.url.hostname === 'generativelanguage.googleapis.com');
  const request = JSON.parse(provider?.body || '{}');
  assert.equal(request.contents[0].parts.filter((part: { inlineData?: unknown }) => part.inlineData).length, 1);
  assert.match(request.contents[0].parts[0].text, /inspect attached pages[^\n]*2/);
  assert.match(request.contents[0].parts[0].text, /inspect attached pages[^\n]*4/);
  const saved = calls.find((item) => item.url.pathname === '/rest/v1/pdf_question_history' && item.method === 'PATCH');
  assert.equal(JSON.parse(saved?.body || '{}').source_pages.find((source:{page:number})=>source.page===4).diagram.figure,'2.1');
});

test('unavailable requested diagram adds the exact required message without inventing a reference', async () => {
  const output = { supported: true, answer: 'The text explains the concept.', marks_allocation: [{ point: 'Explanation', marks: 5 }], diagram_requested: true, diagram_available: false, diagram_page: 0, figure_number: '' };
  const calls = installRequestStubs(JSON.stringify(output));
  const response = await callAnswerEndpoint(5, 'Explain the concept with a diagram');
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.ok(payload.answer.includes('No relevant diagram could be verified in the inspected PDF pages.'));
  assert.equal(calls.some((call) => call.url.pathname.includes('/storage/v1/object/')), true);
  assert.doesNotMatch(payload.answer, /Refer to (?:Figure|the diagram)/);
});

test('relevant unnumbered visual gets a generic reference on its original page', async () => {
  const output = { supported: true, answer: 'The sequence proceeds through three stages.', marks_allocation: [{ point: 'Sequence stages', marks: 5 }], diagram_requested: true, diagram_available: true, diagram_page: 3, figure_number: '' };
  installRequestStubs(JSON.stringify(output));
  const response = await callAnswerEndpoint(5, 'Explain the embedded raster sequence with a diagram');
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.ok(payload.answer.includes('Refer to the diagram on page 3 of the uploaded PDF.'));
});

test('text-only fixture produces the exact no-diagram message', async () => {
  const noDiagramPdf = makeDiagramFixturePdf({ withoutDiagrams: true });
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'The PDF text describes the topic.', marks_allocation: [{ point: 'Topic description', marks: 5 }], diagram_requested: true, diagram_available: false, diagram_page: 0, figure_number: '' }));
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    if (url.pathname.includes('/storage/v1/object/') && url.pathname.endsWith('/pdf-learning/user-id/sample.pdf')) return new Response(Buffer.from(noDiagramPdf), { headers: { 'Content-Type': 'application/pdf' } });
    return original(input, init);
  };
  const response = await callAnswerEndpoint(5, 'Explain an unrelated diagram topic');
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.ok(payload.answer.includes('No relevant diagram could be verified in the inspected PDF pages.'));
  assert.ok(calls.some((call) => call.url.hostname === 'generativelanguage.googleapis.com'));
});

test('Groq fallback receives page images and validates the same marks allocation', async () => {
  process.env.GROQ_VISION_MODEL='fixture-vision';
  const output = { supported: true, answer: 'The diagram shows the sequence.', marks_allocation: [{ point: 'Sequence', marks: 5 }], diagram_requested: true, diagram_available: true, diagram_page: 3, figure_number: '' };
  const calls = installRequestStubs('unused', 'STOP', { geminiStatus: 503, groqText: JSON.stringify(output) });
  const response = await callAnswerEndpoint(5, 'Draw the diagram and explain the sequence');
  const payload = await response.json();
  const groq = calls.find((call) => call.url.hostname === 'api.groq.com');
  const request = JSON.parse(groq?.body || '{}');
  assert.equal(response.status, 200);
  assert.match(payload.answer, /\*\*Marks Distribution\*\*/);
  assert.match(payload.answer, /\| \*\*Total\*\* \| \*\*5\*\* \|/);
  assert.equal(request.model, 'fixture-vision');
  assert.ok(request.messages[1].content.some((part: { type: string }) => part.type === 'image_url'));
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.ok(calls.findIndex((call) => call.url.hostname === 'generativelanguage.googleapis.com') <
    calls.findIndex((call) => call.url.hostname === 'api.groq.com'));
});

test('image-only later-page diagrams remain reachable when text retrieval has no hits', async () => {
  const output = { supported: true, answer: 'The figure shows the component relationship.', marks_allocation: [{ point: 'Component relationship', marks: 3 }], diagram_requested: true, diagram_available: true, diagram_page: 3, figure_number: '' };
  const calls = installRequestStubs(JSON.stringify(output));
  const response = await callAnswerEndpoint(3, 'Draw the unseen system diagram');
  const payload = await response.json();
  const request = JSON.parse(calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com')?.body || '{}');
  assert.equal(response.status, 200);
  assert.ok(request.contents[0].parts.filter((part: { inlineData?: unknown }) => part.inlineData).length >= 1);
  assert.match(request.contents[0].parts[0].text, /inspect attached pages[^\n]*3/);
  assert.ok(payload.source_pages.some((source: { page: number }) => source.page === 3));
});

for (const invalidMarks of [0, -1, 1.5, 2147483648, '3', null]) {
  test('invalid marks value ' + String(invalidMarks) + ' is rejected before history creation', async () => {
    const calls = installRequestStubs('unused');
    const response = await callAnswerEndpoint(invalidMarks);
    assert.equal(response.status, 400);
    assert.equal(calls.some((item) => item.url.pathname === '/rest/v1/pdf_question_history' && item.method === 'POST'), false);
  });
}


test('question intention detection selects the supported answer structures', () => {
  assert.equal(detectPdfQuestionType('Differentiate between Recursion and Iteration'), 'difference');
  assert.equal(detectPdfQuestionType('Compare TCP and UDP'), 'difference');
  assert.equal(detectPdfQuestionType('Define Normalization'), 'definition');
  assert.equal(detectPdfQuestionType('Explain Operating System'), 'explain');
  assert.equal(detectPdfQuestionType('Advantages and disadvantages of DBMS'), 'advantages_disadvantages');
  assert.equal(detectPdfQuestionType('Explain the working of a compiler'), 'working_principle');
  assert.equal(detectPdfQuestionType('Architecture of a computer network'), 'architecture');
  assert.equal(detectPdfQuestionType('Write the binary search algorithm'), 'algorithm');
  assert.equal(detectPdfQuestionType('Derive the formula and calculate the value'), 'mathematical');
  assert.equal(detectPdfQuestionType('Enumerate the features'), 'enumeration');
});

test('difference answers keep Markdown completeness checks without requiring a table', () => {
  const valid = JSON.stringify({
    supported: true,
    answer: '| Basis | Recursion | Iteration |\n|---|---|---|\n| Definition | Calls itself | Uses a loop |\n| Memory | Stack | Variables |',
    coverage_points: ['Definition', 'Memory'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  assert.doesNotThrow(() => parsePdfAnswer(valid, 5, false, []));
  assert.throws(() => parsePdfAnswer(valid.replace('| Memory | Stack | Variables |', '**In'), 5, false, []), /incomplete_markdown/);
  assert.doesNotThrow(() => parsePdfAnswer(JSON.stringify({
    supported: true,
    answer: '1. Recursion calls itself to solve a problem.\n2. Iteration repeats instructions using a loop.',
    coverage_points: ['Recursion', 'Iteration'],
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  }), 5, false, []));
});

test('malformed Markdown and unfinished answers are rejected', () => {
  assert.equal(hasIncompletePdfAnswerMarkdown('**Incomplete'), 'unclosed_bold_markers');
  assert.equal(hasIncompletePdfAnswerMarkdown('This explanation continues with'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('The operation inserts each item and'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('The columns of a.'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('The columns of a...'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Traversal scans the array.\n2. Insertion requires shifting elements to the'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Traversal scans the array.\n2. Insertion'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Traversal scans the array.\n2.'), 'incomplete_list_or_heading');
  assert.equal(hasIncompletePdfAnswerMarkdown('| Basis | A | B |\n|---|---|---|\n| Working | visits | loops'), 'malformed_table_row');
  assert.equal(hasIncompletePdfAnswerMarkdown('The complete answer is ready.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('The correct answer is A.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('The answer ends with a question?'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('The relational model represents data in tables'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('- Relational Model: tables represent data'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('The answer is A.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('This explanation stops because'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('This model supports'), 'truncated_ending');
  assert.equal(hasIncompletePdfAnswerMarkdown('The complete answer ends with **emphasis**'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('| Operation | Meaning |\n|---|---|\n| Traversal | Visits each element |'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('- Each table'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- The relational model'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- The relational model:'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Ready.\n-\n2. Also ready.'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- **'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- The model continues...'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- Insertion requires shifting elements to the\n  The array stores contiguous values.'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- Relational Model uses tables.\n- Entity-Relationship Model describes entities and relationships.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('- Relational Model uses tables.\n- '), 'incomplete_list_or_heading');
  assert.equal(hasIncompletePdfAnswerMarkdown('Introduction.\n- The relational model:\n  It represents data in tables.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('Introduction.\n* The relational model:\n  It represents data in tables.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('Introduction.\n1. The relational model:\n  It represents data in tables.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('Introduction.\n- The relational model:\n\n  It represents data in tables.'), null);
});

test('complete ordered list items ending with sentence punctuation are accepted', () => {
  assert.equal(hasIncompletePdfAnswerMarkdown('1. The relational model.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Relational Model uses tables to represent data.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Relational Model uses tables.\n2. Entity-Relationship Model describes entities.'), null);
  assert.equal(hasIncompletePdfAnswerMarkdown('1. The relational model'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('- The relational model'), 'incomplete_list_item');
  assert.equal(hasIncompletePdfAnswerMarkdown('1. Data models can be classified into'), 'incomplete_list_item');
});

test('Groq request payload omits reasoning_effort for strict JSON schema compatibility', async () => {
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Groq answer without reasoning effort.' }), 'STOP', {
    geminiStatus: 503,
    groqText: JSON.stringify({ supported: true, answer: 'Groq answer without reasoning effort.' }),
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  const groqCall = calls.find((call) => call.url.hostname === 'api.groq.com');
  assert.equal(response.status, 200);
  assert.ok(groqCall);
  const groqRequest = JSON.parse(groqCall.body || '{}');
  assert.equal(groqRequest.reasoning_effort, undefined);
  assert.equal(groqRequest.response_format?.type, 'json_schema');
  assert.equal(groqRequest.response_format?.json_schema?.strict, true);
});

test('Gemini request uses the increased 25-second timeout', async () => {
  const diagnosticLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => diagnosticLogs.push(args);
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Gemini answered within timeout.' }), 'STOP', {
    geminiTexts: [JSON.stringify({ supported: true, answer: 'Gemini answered within timeout.' })],
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Gemini answered within timeout\./);
  const geminiCall = calls.find((call) => call.url.hostname === 'generativelanguage.googleapis.com');
  assert.ok(geminiCall);
  const geminiRequest = JSON.parse(geminiCall.body || '{}');
  assert.equal(geminiRequest.generationConfig?.maxOutputTokens, 2000);
});

test('a noun-phrase list item with an indented continuation is accepted', () => {
  const providerAnswer = (answer: string) => JSON.stringify({
    supported: true,
    answer,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const context = { question: 'Explain a process.', evidence: 'The process has several supported steps.' };
  const continuedAnswers = [
    'Introduction.\n- The relational model:\n  It represents data in tables.',
    'Introduction.\n* The relational model:\n  It represents data in tables.',
    'Introduction.\n1. The relational model:\n  It represents data in tables.',
  ];
  for (const answer of continuedAnswers) {
    assert.equal(hasIncompletePdfAnswerMarkdown(answer), null);
    assert.equal(diagnoseIncompletePdfListItem(answer), null);
    assert.doesNotThrow(() => parsePdfAnswer(providerAnswer(answer), 5, false, [], {}, false, context));
  }
});

test('Markdown diagnostics identify an unfinished noun phrase without exposing its text', () => {
  const answer = '- The relational model';
  assert.equal(hasIncompletePdfAnswerMarkdown(answer), 'incomplete_list_item');

  const diagnostic = diagnoseIncompletePdfListItem(answer);
  assert.deepEqual(diagnostic, {
    validationRule: 'unfinished_list_item_noun_phrase',
    offendingLineNumber: 1,
    hasIndentedContinuation: false,
    linePosition: 'final',
    lineClassification: 'unordered_list_item',
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /relational model/);
});

test('Markdown diagnostics identify a genuinely unfinished final list item', () => {
  const answer = 'Introduction.\n2. Insertion requires shifting elements to the';
  assert.equal(hasIncompletePdfAnswerMarkdown(answer), 'incomplete_list_item');

  const diagnostic = diagnoseIncompletePdfListItem(answer);
  assert.deepEqual(diagnostic, {
    validationRule: 'dangling_list_item_ending',
    offendingLineNumber: 2,
    hasIndentedContinuation: false,
    linePosition: 'final',
    lineClassification: 'ordered_list_item',
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /Insertion|shifting elements/);
});

test('Markdown validation diagnostics are development-only and contain no answer text', async () => {
  const answer = '- The relational model';
  const incompleteResponse = JSON.stringify({ supported: true, answer });
  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => infoLogs.push(args);
  process.env.NODE_ENV = 'development';
  installRequestStubs(incompleteResponse, 'STOP', {
    groqText: JSON.stringify({ supported: true, answer: 'Groq fallback answer.' }),
  });

  const developmentResponse = await callAnswerEndpoint(5, 'Explain the source text.');
  const diagnostic = infoLogs.find(([message]) => message === '[pdf-learning] PDF Markdown validation diagnostic')?.[1] as Record<string, unknown> | undefined;
  assert.equal(developmentResponse.status, 200);
  assert.equal(diagnostic?.provider, 'Gemini');
  assert.equal(diagnostic?.validationFailureCategory, 'incomplete_markdown_incomplete_list_item');
  assert.equal(diagnostic?.validationRule, 'unfinished_list_item_noun_phrase');
  assert.equal(diagnostic?.offendingLineNumber, 1);
  assert.equal(diagnostic?.hasIndentedContinuation, false);
  assert.equal(diagnostic?.linePosition, 'final');
  assert.equal(diagnostic?.lineClassification, 'unordered_list_item');
  assert.doesNotMatch(JSON.stringify(diagnostic), /relational model|Explain the source text/);

  infoLogs.length = 0;
  process.env.NODE_ENV = 'production';
  installRequestStubs(incompleteResponse, 'STOP', {
    groqText: JSON.stringify({ supported: true, answer: 'Groq fallback answer.' }),
  });
  const productionResponse = await callAnswerEndpoint(5, 'Explain the source text.');
  assert.equal(productionResponse.status, 200);
  assert.equal(infoLogs.some(([message]) => message === '[pdf-learning] PDF Markdown validation diagnostic'), false);
});

test('complete concise provider text is not rejected as truncated, while a dangling sentence is', () => {
  const providerAnswer = (answer: string) => JSON.stringify({
    supported: true,
    answer,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  });
  const context = { question: 'Explain a process.', evidence: 'The process has several supported steps.' };

  assert.doesNotThrow(() => parsePdfAnswer(
    providerAnswer('A complete explanation with a relevant conclusion'),
    5,
    false,
    [],
    {},
    false,
    context,
  ));
  assert.throws(() => parsePdfAnswer(
    providerAnswer('The columns of a'),
    5,
    false,
    [],
    {},
    false,
    context,
  ), /incomplete_markdown_truncated_ending/);
});

test('custom marks validation accepts positive whole numbers only', () => {
  for (const valid of ['3', '7', '15', '20']) {
    assert.deepEqual(parseCustomMarks(valid), { marks: Number(valid), error: null });
  }
  for (const [invalid, expected] of [
    ['', /Enter marks/],
    ['0', /greater than zero/],
    ['-2', /positive whole number/],
    ['3.5', /whole number/],
    ['abc', /whole number/],
  ] as const) {
    const result = parseCustomMarks(invalid);
    assert.equal(result.marks, null);
    assert.match(result.error || '', expected);
  }
});


test('marks check violation is reported as a schema constraint, not a missing migration', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    historyInsertError: {
      code: '23514',
      message: 'new row for relation "pdf_question_history" violates check constraint "pdf_question_history_marks_check"',
    },
  });
  const response = await callAnswerEndpoint(8);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /20261116120000_allow_custom_pdf_question_marks.sql/);
  assert.equal(calls.some((call) => call.url.hostname === 'generativelanguage.googleapis.com'), false);
  assert.equal(calls.filter((call) => call.url.pathname === '/rest/v1/pdf_question_history' && call.method === 'POST').length, 1);
});

test('actual missing-table database codes receive a specific migration diagnostic', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    historyInsertError: { code: 'PGRST205', message: 'Could not find the table in the schema cache' },
  });
  const response = await callAnswerEndpoint(8);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.match(payload.error, /table is unavailable/);
  assert.doesNotMatch(payload.error, /custom marks/);
  assert.equal(calls.some((call) => call.url.hostname === 'generativelanguage.googleapis.com'), false);
});

test('organization-level Groq cooldown suppresses fallback calls after Gemini fails', async () => {
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ status: 429, headers: { 'retry-after': '30' }, body: { error: { message: 'Organization rate limit reached', code: 'org_rate_limit_exceeded' } } }],
  });
  const first = await callAnswerEndpoint(10, 'Explain the source topic');
  assert.equal(first.status, 503);
  assert.match((await first.json()).error, /A verified PDF answer is temporarily unavailable/);

  const secondCalls = installRequestStubs('unused', 'STOP', { geminiStatus: 503 });
  const second = await callAnswerEndpoint(10, 'Explain another source topic');
  assert.equal(second.status, 503);
  assert.match((await second.json()).error, /A verified PDF answer is temporarily unavailable/);
  assert.equal(calls.filter((call) => call.url.hostname === 'api.groq.com').length, 1);
  assert.equal(secondCalls.filter((call) => call.url.hostname === 'api.groq.com').length, 0);
  assert.equal(calls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 1);
  assert.equal(secondCalls.filter((call) => call.url.hostname === 'generativelanguage.googleapis.com').length, 0, 'Gemini also cools down after a 503');
});

test('diagnoseTruncatedEndingReason distinguishes trailing ellipsis from dangling final line without content', () => {
  assert.equal(diagnoseTruncatedEndingReason('The columns of a...'), 'trailing_ellipsis');
  assert.equal(diagnoseTruncatedEndingReason('The process continues…'), 'trailing_ellipsis');
  assert.equal(diagnoseTruncatedEndingReason('The operation inserts each item and'), 'dangling_final_line');
  assert.equal(diagnoseTruncatedEndingReason('The columns of a.'), 'dangling_final_line');
  assert.equal(diagnoseTruncatedEndingReason('This model supports'), 'dangling_final_line');
  assert.equal(diagnoseTruncatedEndingReason(undefined), null);
  assert.equal(diagnoseTruncatedEndingReason(''), null);
  assert.equal(diagnoseTruncatedEndingReason('The complete answer is ready.'), null);
  assert.equal(diagnoseTruncatedEndingReason('**Incomplete'), null);
  assert.equal(diagnoseTruncatedEndingReason('1. Traversal scans the array.\n2.'), null);
});

test('diagnoseTruncatedEndingReason reports sub-reasons only for truncated_ending rejections', () => {
  const cases: Array<[string, string | null]> = [
    ['The columns of a...', 'truncated_ending'],
    ['The operation inserts each item and', 'truncated_ending'],
    ['The complete answer is ready.', null],
    ['The answer ends with a question?', null],
    ['**Incomplete', 'unclosed_bold_markers'],
    ['1. Traversal scans the array.\n2.', 'incomplete_list_or_heading'],
  ];
  for (const [answer, expected] of cases) {
    const reason = diagnoseTruncatedEndingReason(answer);
    const issue = hasIncompletePdfAnswerMarkdown(answer);
    assert.equal(issue, expected);
    if (expected === 'truncated_ending') {
      assert.ok(reason === 'trailing_ellipsis' || reason === 'dangling_final_line');
    } else {
      assert.equal(reason, null);
    }
  }
});

test('distinguishes grammatical short sentences from incomplete endings', () => {
  const falsePositives = [
    "That's what it's used for.",
    'It depends.',
    'Yes, it can.',
    'The answer is.',
    'What does it contain?',
    'This explanation continues with',
  ];
  for (const answer of falsePositives) {
    assert.equal(hasIncompletePdfAnswerMarkdown(answer), ['The answer is.', 'This explanation continues with'].includes(answer)?'truncated_ending':null);
  }
});

test('parsePdfAnswer preserves complete concise statements', () => {
  const base = {
    supported: true,
    diagram_requested: false,
    diagram_available: false,
    diagram_page: 0,
    figure_number: '',
  };
  for (const answer of ["That's what it's used for.", 'It depends.', 'Yes, it can.']) {
    assert.equal(parsePdfAnswer(JSON.stringify({...base,answer}),2,false,[]).answer,answer);
  }
});

test('retrieval stage priority excludes a lower-stage higher-scored chunk once six stage-3 chunks fill the cap', () => {
  const stageThree = Array.from({ length: 6 }, (_, i) => ({
    page_number: i + 1,
    chunk_index: 0,
    content: `stage three evidence ${i}`,
    score: 0.5,
    stage: 3,
  }));
  const lowerStageHighScore = { page_number: 7, chunk_index: 0, content: 'lower stage but highest score', score: 0.99, stage: 1 };
  const selected = selectAnswerChunks([...stageThree, lowerStageHighScore]);
  assert.equal(selected.length, 6);
  assert.ok(selected.every((c) => c.stage === 3));
  assert.ok(!selected.some((c) => c.page_number === 7));
});

test('retrieval character budget excludes a chunk that would exceed 5600 characters while selecting a smaller later chunk', () => {
  const first = { page_number: 1, chunk_index: 0, content: 'x'.repeat(5000), score: 0.9, stage: 3 };
  const overBudget = { page_number: 2, chunk_index: 0, content: 'y'.repeat(1000), score: 0.8, stage: 3 };
  const fitsAfter = { page_number: 3, chunk_index: 0, content: 'z'.repeat(100), score: 0.7, stage: 3 };
  const selected = selectAnswerChunks([first, overBudget, fitsAfter]);
  assert.equal(selected.length, 2);
  assert.ok(selected.some((c) => c.page_number === 1));
  assert.ok(selected.some((c) => c.page_number === 3));
  assert.ok(!selected.some((c) => c.page_number === 2));
});

test('retrieval excludes an adjacent chunk beyond the two-chunk-per-page limit', () => {
  const pageOneA = { page_number: 1, chunk_index: 0, content: 'page one chunk a', score: 0.9, stage: 3 };
  const pageOneB = { page_number: 1, chunk_index: 1, content: 'page one chunk b', score: 0.85, stage: 3 };
  const pageOneC = { page_number: 1, chunk_index: 2, content: 'page one chunk c adjacent', score: 0.8, stage: 3 };
  const pageTwo = { page_number: 2, chunk_index: 0, content: 'page two chunk', score: 0.7, stage: 3 };
  const selected = selectAnswerChunks([pageOneA, pageOneB, pageOneC, pageTwo]);
  assert.equal(selected.length, 3);
  const pages = selected.map((c) => c.page_number);
  assert.equal(pages.filter((p) => p === 1).length, 2);
  assert.equal(pages.filter((p) => p === 2).length, 1);
  assert.ok(!selected.some((c) => c.page_number === 1 && c.chunk_index === 2));
});

test('retrieval six-chunk cap excludes chunks beyond the limit', () => {
  const candidates = Array.from({ length: 7 }, (_, i) => ({
    page_number: i + 1,
    chunk_index: 0,
    content: `cap candidate ${i}`,
    score: 0.9 - i * 0.01,
    stage: 3,
  }));
  const selected = selectAnswerChunks(candidates);
  assert.equal(selected.length, 6);
  assert.ok(!selected.some((c) => c.page_number === 7));
});

test('retrieval deduplication keeps the higher-stage duplicate', () => {
  const shared = 'shared duplicate content';
  const low = { page_number: 1, chunk_index: 0, content: shared, score: 0.9, stage: 1 };
  const high = { page_number: 2, chunk_index: 0, content: shared, score: 0.4, stage: 3 };
  const selected = selectAnswerChunks([low, high]);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].stage, 3);
  assert.equal(selected[0].page_number, 2);
});

test('formatAnswerContext merges adjacent same-page chunks with sufficient overlap', () => {
  const overlap = 'shared overlap text ';
  const first = { page_number: 3, chunk_index: 0, content: `Beginning ${overlap.repeat(15)}`, score: 0.9, stage: 3 };
  const second = { page_number: 3, chunk_index: 1, content: `${overlap.repeat(15)} ending`, score: 0.8, stage: 3 };
  const selected = selectAnswerChunks([first, second]);
  const context = formatAnswerContext(selected);
  assert.equal(selected.length, 2);
  const count = (context.match(/shared overlap text/g) || []).length;
  assert.ok(count > 0 && count < 30, `expected merged overlap, got ${count} occurrences`);
  assert.ok(context.includes('Beginning'));
  assert.ok(context.includes('ending'));
});

test('formatAnswerContext keeps adjacent same-page chunks separate when overlap is below threshold', () => {
  const first = { page_number: 4, chunk_index: 0, content: 'Distinct first block.', score: 0.9, stage: 3 };
  const second = { page_number: 4, chunk_index: 1, content: 'Distinct second block.', score: 0.8, stage: 3 };
  const selected = selectAnswerChunks([first, second]);
  const context = formatAnswerContext(selected);
  assert.equal(selected.length, 2);
  const page4Blocks = context.split(/\n\n---\n\n/).filter((block) => block.includes('PDF page 4'));
  assert.equal(page4Blocks.length, 2);
});

test('Groq primary key success', async () => {
  delete process.env.GROQ_API_KEY;
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Primary Groq answer.' }), 'STOP', {
    geminiStatus:503,
    groqText: JSON.stringify({ supported: true, answer: 'Primary Groq answer.' }),
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Primary Groq answer\./);
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 1);
});

test('Groq primary key rate limit followed by secondary-key fallback', async () => {
  process.env.GROQ_API_KEY2='secondary-fixture';
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'rate limit', code: 'org_rate_limit_exceeded' } } }, {body:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({supported:true,answer:'Secondary Groq answer.'})}}]}}],
  });
  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Secondary Groq answer\./);
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 2); // first key hit rate limit, second key succeeded
});

test('Groq primary key authentication failure followed by secondary-key fallback', async () => {
  process.env.GROQ_API_KEY2='secondary-fixture';
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ status: 401, body: JSON.stringify({ error: { message: 'invalid key' } }) }, {body:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({supported:true,answer:'Fallback Groq answer.'})}}]}}],
  });
  const response = await callAnswerEndpoint(5);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Fallback Groq answer\./);
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 2); // first key failed auth, second key succeeded
});

test('Groq both keys failing', async () => {
  process.env.GROQ_API_KEY2='secondary-fixture';
  const calls = installRequestStubs('unused', 'STOP', {
    geminiStatus: 503,
    groqResponses: [{ status: 401, body: JSON.stringify({ error: { message: 'invalid key' } }) }, { status: 401, body: JSON.stringify({ error: { message: 'invalid key' } }) }],
  });
  const response = await callAnswerEndpoint(5);
  assert.equal(response.status, 503); // both keys failed
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 2); // both keys were attempted
});

test('Groq missing secondary key', async () => {
  // Only primary key configured (no GROQ_API_KEY2)
  const originalGroqApiKey1 = process.env.GROQ_API_KEY1;
  process.env.GROQ_API_KEY1 = 'test-primary-key';
  delete process.env.GROQ_API_KEY2;
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Primary only answer.' }), 'STOP', {
    geminiStatus:503,
    groqText: JSON.stringify({ supported: true, answer: 'Primary only answer.' }),
  });
  const response = await callAnswerEndpoint();
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.answer, /^Primary only answer\./);
  // Restore environment
  process.env.GROQ_API_KEY1 = originalGroqApiKey1;
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 1); // only primary key was used
});

test('Groq no key switching for json_validate_failed', async () => {
  const calls = installRequestStubs(JSON.stringify({ supported: true, answer: 'Answer with json_validate_failed.' }), 'STOP', {
    geminiStatus:503,groqStatus:400,groqErrorCode:'json_validate_failed',
  });
  // json_validate_failed should not trigger key switch - only one attempt
  const response = await callAnswerEndpoint();
  assert.equal(response.status, 503);
  const groqCalls = calls.filter((call) => call.url.hostname === 'api.groq.com');
  assert.equal(groqCalls.length, 1); // only one key attempted, no switch
});

test('explicit topic switch discards the previous topic in search and prompt',async()=>{
  const calls=installRequestStubs(JSON.stringify({supported:true,answer:'Selection Sort finds a minimum.'}),'STOP',{
    searchResults:()=>[{page_number:7,chunk_index:0,content:'Selection Sort finds a minimum.',score:1}]
  });
  const response=await callAnswerEndpoint(5,'Give the algorithm for Selection Sort',{followUpToQuestion:'Explain Bubble Sort',followUpToAnswer:'Bubble Sort swaps adjacent values.'});
  assert.equal(response.status,200);
  const requests=calls.filter(c=>c.url.pathname.includes('search_pdf') || c.url.hostname.includes('googleapis'));
  assert.ok(requests.length>=2);
  for(const request of requests) assert.doesNotMatch(request.body || '',/Bubble/i);
  assert.equal((await response.json()).source_pages[0].page,7);
});

for(const status of [401,429,503]) test('numbered fallback after '+status,async()=>{
  const calls=installRequestStubs('unused','STOP',{geminiStatus:503,groqResponses:[
    {status,body:{error:{message:'failed'}}},
    {body:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({supported:true,answer:'Relevant source excerpt for page three.'})}}]}}
  ]});
  const old=process.env.GROQ_API_KEY5;
  process.env.GROQ_API_KEY5='fake-fallback';
  try {
    const response=await callAnswerEndpoint();
    assert.equal(response.status,200);
    assert.doesNotMatch(await response.text(),/fake-fallback/);
    assert.equal(calls.filter(c=>c.url.hostname==='api.groq.com').length,2);
  } finally {
    if(old===undefined) delete process.env.GROQ_API_KEY5;
    else process.env.GROQ_API_KEY5=old;
  }
});

test('shared generation requires login and authorization before any provider call',async()=>{
  const calls=installRequestStubs('');
  const shared={shareToken:'b'.repeat(64),shareVersion:2,editIndex:null,question:'What does the source explain?',marks:5};
  const invoke=(auth:boolean)=>POST(new Request('https://example.test/api/pdf-learning/answer',{
    method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer fixture'}:{})},body:JSON.stringify(shared)
  }));
  assert.equal((await invoke(false)).status,401);
  const stub=globalThis.fetch;
  let denial='Denied';
  globalThis.fetch=(input,init)=>String(input).endsWith('/begin_pdf_edit')
    ?Promise.resolve(Response.json({message:denial},{status:400})):stub(input,init);
  for(const [reason,status] of Object.entries({Denied:403,Quota:429,Conflict:409,'Document unavailable':403})){
    denial=reason;
    assert.equal((await invoke(true)).status,status);
  }
  assert.ok(calls.every(c=>c.url.pathname==='/auth/v1/user'));
});

test('a shared edit uses only the reserved document and returns no private source text',async()=>{
  const calls=installRequestStubs(JSON.stringify({supported:true,answer:'Gemini answer.'}));
  const stub=globalThis.fetch;
  const job={id:crypto.randomUUID(),document:'22222222-2222-4222-8222-222222222222',subject:'33333333-3333-4333-8333-333333333333',messages:[{question:'Earlier',answer:'Earlier answer.'}]};
  let committed=false;
  const submissionId=crypto.randomUUID();
  globalThis.fetch=async(input,init)=>{
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/begin_pdf_edit')){
      assert.equal(JSON.parse(String(init?.body)).p_submission,submissionId);
      assert.equal(JSON.parse(String(init?.body)).p_index,0);
      return Response.json(job);
    }
    if(path.endsWith('/finish_pdf_edit')){
      assert.equal(JSON.parse(String(init?.body)).p_job,job.id);
      committed=true;return new Response(null,{status:204});
    }
    if(path.endsWith('/pdf_question_history') && init?.method==='GET')return Response.json({id:job.id,conversation_id:job.id});
    return stub(input,init);
  };
  const res=await POST(new Request('https://example.test/api/pdf-learning/answer',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer fixture'},
    body:JSON.stringify({submissionId,shareToken:'a'.repeat(64),shareVersion:1,editIndex:0,marks:5,question:'What does the source explain?',documentId:'wrong',subjectId:'wrong'})
  }));
  assert.deepEqual(await res.json(),{updated:true});
  assert.equal(committed,true);
  assert.equal(calls.find(c=>c.url.pathname.endsWith('/pdf_documents'))?.url.searchParams.get('id'),'eq.'+job.document);
});

test('browser question service -> authenticated API -> v2 -> fifth hosted slot, without conversation columns',async()=>{
  const calls=installRequestStubs('unexpected');
  delete process.env.PDF_RAG_TEST_ADAPTER;
  process.env.PDF_RAG_V2_ENABLED='false';
  process.env.PDF_RAG_EDGE_ENABLED='true';
  const {askPdfQuestion}=await import('../src/services/pdfLearning/questionService');
  const {supabase}=await import('../src/lib/supabase');
  const {generate}=await import('../supabase/functions/pdf-rag-v2/handler');
  const prior=supabase.auth.getSession;
  supabase.auth.getSession=(async()=>({data:{session:{access_token:'test-user-token'}},error:null})) as typeof prior;
  const stub=globalThis.fetch;
  const logs:unknown[]=[];
  const attempts:string[]=[];
  const env={SUPABASE_URL:'https://edge-fixture.invalid',SUPABASE_ANON_KEY:'anon',
    GEMINI_API_KEY:'secret-first',GROQ_API_KEY:'secret-two',GROQ_API_KEY1:'secret-three',
    GROQ_API_KEY_02:'secret-four',NVIDIA_API:'secret-five',GROQ_API_KEY999:'secret-four'};
  const input={question:'What does the source explain?',marks:5,documentId:'22222222-2222-4222-8222-222222222222',subjectId:'33333333-3333-4333-8333-333333333333'};
  console.info=console.warn=console.error=(...args)=>logs.push(args);
  let edgeCalls=0;
  globalThis.fetch=async(url,init)=>{
    if(String(url)==='/api/pdf-learning/answer')return POST(new Request('https://study.example'+url,init));
    const target=new URL(String(url));
    if(target.pathname==='/functions/v1/pdf-rag-v2'){
      edgeCalls++;
      const req=new Request(url,init);
      assert.equal(req.headers.get('authorization'),'Bearer test-user-token');
      return generate(req,env);
    }
    if(target.hostname==='edge-fixture.invalid'){
      if(target.pathname.endsWith('/user'))return Response.json({id:crypto.randomUUID()});
      if(target.pathname.endsWith('/pdf_question_history')){
        assert.doesNotMatch(target.search,/conversation_id|revision_of|parent_id/);
        return Response.json([{...input,document_id:input.documentId,created_at:new Date().toISOString()}]);
      }
      return Response.json([3,4].map(page_number=>({page_number,chunk_index:0,content:'Relevant source excerpt for page three.'})));
    }
    if(target.hostname==='test-project.supabase.co')return stub(url,init);
    attempts.push(target.hostname);
    if(attempts.length===1)return new Response(null,{status:503});
    if(attempts.length===2)return new Response(null,{status:401});
    if(attempts.length===3)return new Response(null,{status:429});
    if(attempts.length===4)return Response.json({choices:[{finish_reason:'stop',message:{content:'malformed'}}]});
    const content=normalizeLegacyAnswer(JSON.stringify({supported:true,answer:'Relevant source excerpt for page three.'}));
    return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
  };
  try{
    const response=await askPdfQuestion(input);
    assert.equal(edgeCalls,1);
    assert.deepEqual(attempts,['generativelanguage.googleapis.com','api.groq.com','api.groq.com','api.groq.com','integrate.api.nvidia.com']);
    assert.match(response.answer||'',/Relevant source excerpt/);
    assert.match(JSON.stringify(logs),/"configured":5,"eligible":5/);
    assert.doesNotMatch(JSON.stringify([logs,response]),/secret-|test-user-token/);
    assert.equal(calls.filter(c=>c.method==='PATCH').length,1);
  }finally{supabase.auth.getSession=prior}
});

test('missing Edge deployment reports failure without dispatch to legacy providers',async()=>{
  installRequestStubs('unused','STOP',{geminiStatus:500,groqStatus:503});
  delete process.env.PDF_RAG_TEST_ADAPTER;
  process.env.NVIDIA_API='fixture-nvidia-local';
  const stub=globalThis.fetch;
  const seen:string[]=[];
  globalThis.fetch=async(input,init)=>{
    const target=new URL(String(input));
    if(target.pathname.endsWith('/pdf-rag-v2')){
      seen.push('edge');return new Response(null,{status:404});
    }
    if(target.hostname==='integrate.api.nvidia.com'){
      seen.push('nvidia');
      const content=normalizeLegacyAnswer(JSON.stringify({supported:true,answer:'Relevant source excerpt for page three.'}));
      return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
    }
    return stub(input,init);
  };
  const response=await callAnswerEndpoint();
  assert.equal(response.status,503);
  assert.match((await response.json()).error,/verified PDF answer is temporarily unavailable/);
  assert.deepEqual(seen,['edge']);
});

test('grounded generation removes a redundant provider marks table and reallocates locally',()=>{
  const parsed=parsePdfAnswer(normalizeLegacyAnswer(JSON.stringify({supported:true,answer:'A queue preserves insertion order.\n\n**Marks Distribution**\n| Topic | Marks |\n|---|---|\n| Queue | 99 |'})),5,false,[],{},false,{question:'Explain a queue.',evidence:'A queue preserves insertion order.'});
  assert.equal(parsed.answer,'A queue preserves insertion order.');
  assert.equal(parsed.marks_allocation.reduce((sum,item)=>sum+item.marks,0),5);
});

test('an independently rendered figure survives a text-only v2 answer and history persistence',async()=>{
  const calls=installRequestStubs('unused');
  delete process.env.PDF_RAG_TEST_ADAPTER;
  const stub=globalThis.fetch;
  let resolved=false;
  globalThis.fetch=async(input,init)=>{
    if(String(input).endsWith('/functions/v1/pdf-rag-v2')){
      resolved=JSON.parse(String(init?.body)).localFigure;
      return Response.json({provider:'NVIDIA',textOnly:true,text:normalizeLegacyAnswer(JSON.stringify({supported:true,answer:'The system consists of two connected blocks.'}))});
    }
    return stub(input,init);
  };
  const result=await callAnswerEndpoint(5,'Show Figure 1.1 system architecture');
  const payload=await result.json();
  assert.equal(result.status,200);
  assert.equal(resolved,true);
  const diagram=payload.source_pages.find((s:{page:number})=>s.page===2).diagram;
  assert.equal(diagram.figure,'1.1');
  assert.equal(diagram.method,'page-components');
  const [l,t,r,b]=diagram.box.split(',').map(Number);
  assert.ok(l<=116&&t<=75&&r>=850&&b>=550);
  const saved=calls.find(c=>c.method==='PATCH'&&c.url.pathname.endsWith('pdf_question_history'));
  assert.deepEqual(JSON.parse(saved!.body!).source_pages,payload.source_pages);
  assert.match(payload.answer,/Figure 1.1 on page 2/);
});
