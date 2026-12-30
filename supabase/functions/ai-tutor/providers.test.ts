import assert from 'node:assert/strict';
import test from 'node:test';
import { createTutorProvider, GROQ_MODEL, TutorProviderError } from './providers.ts';
import { selectTutorAnswer } from './answerSelection.ts';
import { STRICT_DIAGRAM_JSON_SCHEMA } from '../_shared/aiTutorDiagram.ts';

const config = { groqApiKey: 'groq-test-secret', geminiApiKey: 'gemini-test-secret' };
const modelListResponse = () => jsonResponse({ data: [{ id: GROQ_MODEL }] });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function groqResponse(value: unknown, status = 200): Response {
  return jsonResponse({
    choices: [{ message: { content: JSON.stringify(value) } }],
  }, status);
}

function groqContentResponse(content: unknown, finishReason: unknown = 'stop', messageFields = {}): Response {
  return jsonResponse({
    choices: [{ finish_reason: finishReason, message: { content, ...messageFields } }],
  });
}

function geminiResponse(value: unknown, status = 200): Response {
  return jsonResponse({
    candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }],
  }, status);
}

function harness(responses: Array<Response | Error>) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const logs: Array<Record<string, unknown>> = [];
  const provider = createTutorProvider({
    fetcher: async (input, init = {}) => {
      requests.push({ url: String(input), init });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (!next) throw new Error('Unexpected provider request.');
      return next;
    },
    log: (entry) => logs.push(entry),
  });
  return { provider, requests, logs };
}

test('Groq success returns immediately without calling Gemini', async () => {
  const expected = {
    answer: 'A clear explanation.',
    source_pages: [],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  };
  const { provider, requests } = harness([modelListResponse(), groqResponse(expected)]);

  const result = await provider('General question with follow-up context.', 5000, config);

  assert.deepEqual(result, expected);
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /\/models$/);
  assert.match(requests[1].url, /\/chat\/completions$/);
});

test('Groq and Gemini escaped answer breaks become Markdown line breaks for new answers', async () => {
  const answer = 'Definition\\n\\n## Advantages\\n- First\\n- Second';
  const groqHarness = harness([modelListResponse(), groqResponse({ answer })]);
  const groqGenerated = await groqHarness.provider('Explain from PDF.', 5000, config);
  assert.match(selectTutorAnswer(true, true, groqGenerated).answer, /Definition\n\n## Advantages\n- First/);

  const geminiHarness = harness([modelListResponse(), jsonResponse({}, 503), jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answer }) }] } }] })]);
  const geminiGenerated = await geminiHarness.provider('Explain generally.', 5000, config);
  assert.match(selectTutorAnswer(false, false, geminiGenerated).answer, /Definition\n\n## Advantages\n- First/);
});

test('Groq text content blocks are extracted as JSON', async () => {
  const expected = {
    answer: 'Text block answer.',
    source_pages: [],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  };
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse([{ type: 'text', text: JSON.stringify(expected) }], 'stop'),
  ]);

  assert.deepEqual(await provider('Explain this topic.', 5000, config), expected);
  assert.equal(logs[0].response_shape, 'choices_message');
  assert.equal(logs[0].content_shape, 'array');
  assert.equal(logs[0].content_type, 'json_text');
  assert.equal(logs[0].finish_reason, 'stop');
  assert.equal(logs[0].usable_text_extracted, true);
});

test('Groq plain text response is normalized to the Tutor answer structure', async () => {
  const { provider } = harness([
    modelListResponse(),
    groqContentResponse('A plain-language explanation.', 'stop'),
  ]);

  assert.deepEqual(await provider('Explain this topic.', 5000, config), {
    answer: 'A plain-language explanation.',
    insufficient_evidence: false,
    general_knowledge_answer: '',
    source_pages: [],
  });
});

test('Groq Markdown-fenced JSON response is parsed and normalized', async () => {
  const { provider } = harness([
    modelListResponse(),
    groqContentResponse('```json\n{"answer":"Fenced answer.","source_pages":[2]}\n```'),
  ]);

  assert.deepEqual(await provider('Explain this topic.', 5000, config), {
    answer: 'Fenced answer.',
    source_pages: [2],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  });
});

test('Groq nested response wrapper is unwrapped while preserving nested Tutor fields', async () => {
  const actualShape = {
    response: {
      result: {
        answer: 'Nested provider answer.',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [7],
      },
    },
  };
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse(JSON.stringify(actualShape)),
  ]);

  assert.deepEqual(await provider('PDF explanation request.', 5000, config), {
    answer: 'Nested provider answer.',
    insufficient_evidence: false,
    general_knowledge_answer: '',
    source_pages: [7],
  });
  assert.equal(logs[0].response_shape, 'choices_message');
  assert.equal(logs[0].content_type, 'json_text');
  assert.equal(logs[0].normalization_path, 'json_wrapper:response.result');
  assert.equal(logs[0].usable_text_extracted, true);
});

test('Groq already-parsed Tutor objects are accepted without string coercion', async () => {
  const expected = {
    answer: 'Structured answer.',
    source_pages: [],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  };
  const { provider } = harness([modelListResponse(), groqContentResponse(expected)]);

  assert.deepEqual(await provider('Explain this topic.', 5000, config), expected);
});

test('Groq tutor JSON with a general-knowledge answer is recognized as usable text', async () => {
  const structured = {
    answer: '',
    insufficient_evidence: true,
    general_knowledge_answer: 'Fallback explanation.',
    source_pages: [],
  };
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse(JSON.stringify(structured)),
  ]);

  const normalized = await provider('General study question.', 5000, config);

  assert.deepEqual(selectTutorAnswer(false, false, normalized), {
    answer: 'Fallback explanation.',
    insufficientEvidence: true,
  });
  assert.equal(logs[0].normalization_path, 'json_tutor_object');
  assert.equal(logs[0].usable_text_extracted, true);
});

test('Groq wrapped tutor JSON keeps general-knowledge extraction usable', async () => {
  const structured = {
    response: {
      result: {
        insufficient_evidence: true,
        general_knowledge_answer: 'Nested fallback explanation.',
        source_pages: [],
      },
    },
  };
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse(JSON.stringify(structured)),
  ]);

  const normalized = await provider('Another general study question.', 5000, config);

  assert.deepEqual(selectTutorAnswer(false, false, normalized), {
    answer: 'Nested fallback explanation.',
    insufficientEvidence: true,
  });
  assert.equal(logs[0].normalization_path, 'json_wrapper:response.result');
  assert.equal(logs[0].usable_text_extracted, true);
});

test('Groq content blocks containing structured nested objects normalize correctly', async () => {
  const { provider } = harness([
    modelListResponse(),
    groqContentResponse([{
      type: 'text',
      text: JSON.stringify({ output: { final_answer: 'Text block nested answer.' } }),
    }]),
  ]);

  assert.equal(
    (await provider('Explain this topic.', 5000, config)).answer,
    'Text block nested answer.',
  );
});

test('Groq JSON without an answer fails with a parsing-stage diagnostic', async () => {
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse(JSON.stringify({ metadata: { format: 'tutor' } })),
  ]);

  await assert.rejects(
    provider('Explain this topic.', 5000, config),
    (error: unknown) => error instanceof TutorProviderError &&
      /provider_response_parsing: missing_answer_field/.test(error.message),
  );
  assert.equal(logs[0].error_category, 'missing_answer_field');
  assert.equal(logs[0].usable_text_extracted, false);
});

test('Groq insufficient-evidence JSON preserves general-knowledge fallback content', async () => {
  const { provider } = harness([
    modelListResponse(),
    groqContentResponse(JSON.stringify({
      response: {
        insufficient_evidence: true,
        general_knowledge_answer: 'A separate general-knowledge explanation.',
        answer: '',
        source_pages: [],
      },
    })),
  ]);

  assert.deepEqual(await provider('Explain this topic.', 5000, config), {
    insufficient_evidence: true,
    general_knowledge_answer: 'A separate general-knowledge explanation.',
    answer: '',
    source_pages: [],
  });
});

test('Groq empty content is reported as an empty response with finish diagnostics', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    groqContentResponse(null, 'length'),
  ]);

  await assert.rejects(
    provider('Explain this topic.', 5000, config),
    (error: unknown) => error instanceof TutorProviderError &&
      /empty_content.*finish_reason=length/.test(error.message),
  );
  assert.equal(requests.length, 2);
  assert.equal(logs[0].http_status, 200);
  assert.equal(logs[0].error_category, 'empty_content');
  assert.equal(logs[0].response_shape, 'choices_message');
  assert.equal(logs[0].content_type, 'none');
  assert.equal(logs[0].finish_reason, 'length');
  assert.equal(logs[0].usable_text_extracted, false);
});

test('Groq refusal and content-filter responses are not reported as usable answers', async () => {
  const { provider, logs } = harness([
    modelListResponse(),
    groqContentResponse(null, 'content_filter', { refusal: 'private refusal detail' }),
  ]);

  await assert.rejects(provider('Explain this topic.', 5000, config), TutorProviderError);
  assert.equal(logs[0].error_category, 'provider_refusal');
  assert.equal(logs[0].refusal_present, true);
  assert.equal(logs[0].usable_text_extracted, false);
  assert.equal(JSON.stringify(logs).includes('private refusal detail'), false);
});

test('Gemini text parts parse normally and log safe response diagnostics', async () => {
  const expected = {
    answer: 'Gemini fallback answer.',
    source_pages: [3],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  };
  const { provider, logs } = harness([
    modelListResponse(),
    jsonResponse({ error: 'busy' }, 503),
    jsonResponse({
      candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify(expected) }] },
      }],
    }),
  ]);

  assert.deepEqual(await provider('PDF question with cited page context.', 5000, config), expected);
  const geminiLog = logs.find((entry) => entry.provider === 'gemini');
  assert.equal(geminiLog?.response_shape, 'candidates_content_parts');
  assert.equal(geminiLog?.content_shape, 'array');
  assert.equal(geminiLog?.content_type, 'json_text');
  assert.equal(geminiLog?.finish_reason, 'STOP');
  assert.equal(geminiLog?.usable_text_extracted, true);
});

test('Groq is not called when the authenticated model list omits the configured model', async () => {
  const { provider, requests, logs } = harness([jsonResponse({ data: [{ id: 'another-model' }] })]);

  await assert.rejects(provider('Explain this topic.', 5000, config), TutorProviderError);
  assert.equal(requests.length, 1);
  assert.equal(logs[0].error_category, 'model_not_available');
  assert.equal(logs[0].fallback_occurred, false);
});

test('Groq 429 triggers one Gemini fallback with the identical grounded prompt', async () => {
  const prompt = 'Follow-up question\nConversation history: prior answer\nPDF excerpts: [PDF page 4] evidence';
  const expected = {
    answer: 'Grounded answer.',
    source_pages: [4],
    insufficient_evidence: false,
    general_knowledge_answer: '',
  };
  const { provider, requests, logs } = harness([
    modelListResponse(),
    jsonResponse({ error: 'rate limited' }, 429),
    geminiResponse(expected),
  ]);

  const result = await provider(prompt, 5000, config);

  assert.deepEqual(result, expected);
  assert.equal(requests.length, 3);
  const groqBody = JSON.parse(String(requests[1].init.body));
  const geminiBody = JSON.parse(String(requests[2].init.body));
  assert.equal(groqBody.messages[0].content, prompt);
  assert.equal(geminiBody.contents[0].parts[0].text, prompt);
  assert.equal(logs[0].fallback_occurred, true);
  assert.equal(logs[1].fallback_occurred, true);
});

test('Groq 503 triggers Gemini fallback', async () => {
  const { provider, requests } = harness([
    modelListResponse(),
    jsonResponse({ error: 'unavailable' }, 503),
    geminiResponse({ answer: 'Recovered answer.' }),
  ]);

  assert.equal((await provider('Explain this topic.', 5000, config)).answer, 'Recovered answer.');
  assert.equal(requests.length, 3);
  assert.match(requests[2].url, /generativelanguage\.googleapis\.com/);
});

test('all configured transient Groq statuses trigger one fallback', async () => {
  for (const status of [500, 502, 504]) {
    const { provider, requests } = harness([
      modelListResponse(),
      jsonResponse({ error: 'temporarily unavailable' }, status),
      geminiResponse({ answer: 'Recovered answer.' }),
    ]);

    assert.equal((await provider('Explain this topic.', 5000, config)).answer, 'Recovered answer.');
    assert.equal(requests.length, 3);
  }
});

test('Groq invalid credentials do not trigger Gemini', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    jsonResponse({ error: 'invalid api key' }, 401),
  ]);

  await assert.rejects(
    provider('Question text must not be logged.', 5000, config),
    (error: unknown) => error instanceof TutorProviderError && /contact support/.test(error.message),
  );
  assert.equal(requests.length, 2);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].fallback_occurred, false);
});

test('invalid Groq requests do not trigger Gemini', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    jsonResponse({ error: 'invalid request' }, 400),
  ]);

  await assert.rejects(provider('An explanation request.', 5000, config), TutorProviderError);
  assert.equal(requests.length, 2);
  assert.equal(logs[0].fallback_occurred, false);
  assert.equal(logs[0].error_category, 'invalid_request');
});

test('both providers failing returns a helpful retry message after one fallback', async () => {
  const { provider, requests } = harness([
    modelListResponse(),
    jsonResponse({ error: 'busy' }, 429),
    jsonResponse({ error: 'unavailable' }, 503),
  ]);

  await assert.rejects(
    provider('Question text.', 5000, config),
    (error: unknown) => error instanceof TutorProviderError && /temporarily unavailable.*try again shortly/i.test(error.message),
  );
  assert.equal(requests.length, 3);
});

test('Groq network failure triggers one Gemini fallback', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    new Error('network detail must not be logged'),
    geminiResponse({ answer: 'Fallback answer.' }),
  ]);

  assert.equal((await provider('Chat without a PDF.', 5000, config)).answer, 'Fallback answer.');
  assert.equal(requests.length, 3);
  assert.equal(logs[0].error_category, 'network_failure');
});

test('Groq timeout triggers one Gemini fallback', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    new DOMException('timeout detail must not be logged', 'TimeoutError'),
    geminiResponse({ answer: 'Fallback answer.' }),
  ]);

  assert.equal((await provider('Question with follow-up context.', 5000, config)).answer, 'Fallback answer.');
  assert.equal(requests.length, 3);
  assert.equal(logs[0].error_category, 'request_timeout');
});

test('explanation JSON is returned unchanged from Groq', async () => {
  const explanation = {
    answer: 'A beginner-level explanation.',
    insufficient_evidence: false,
    general_knowledge_answer: '',
    source_pages: [],
  };
  const { provider } = harness([modelListResponse(), groqResponse(explanation)]);

  assert.deepEqual(await provider('General chat without PDF.', 5000, config), explanation);
});

test('explanation and MCQ JSON shapes remain intact through provider switching', async () => {
  const mcq = {
    questions: [{
      question: 'Which option is correct?',
      options: ['A', 'B', 'C', 'D'],
      correct_index: 2,
      explanation: 'C is correct.',
      source_pages: [9],
    }],
  };
  const prompt = 'Expertise level: beginner. Topic: algebra. PDF excerpts: [PDF page 9]';
  const { provider } = harness([
    modelListResponse(),
    jsonResponse({ error: 'busy' }, 429),
    geminiResponse(mcq),
  ]);

  assert.deepEqual(await provider(prompt, 12000, config), {
    ...mcq,
    insufficient_evidence: false,
    general_knowledge_answer: '',
    source_pages: [],
  });
});

test('diagnostic logs omit API keys and student prompt content', async () => {
  const prompt = 'PRIVATE STUDENT QUESTION';
  const { provider, logs } = harness([
    modelListResponse(),
    groqResponse({ answer: 'Answer.' }),
  ]);

  await provider(prompt, 5000, config);

  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes(config.groqApiKey), false);
  assert.equal(serializedLogs.includes(config.geminiApiKey), false);
  assert.equal(serializedLogs.includes(prompt), false);
  assert.equal(logs[0].provider, 'groq');
  assert.equal(logs[0].model, GROQ_MODEL);
  assert.equal(typeof logs[0].duration_ms, 'number');
});

test('provider JSON parser repairs unescaped single-backslash LaTeX commands without turning them into tabs, formfeeds, or syntax errors', async () => {
  // Raw JSON emitted by LLM with single backslashes: \text, \frac, \sqrt, \neq, \beta
  const rawLlmContent =
    '{"answer":"Emissions include $\\text{SO}_2$, $\\text{NO}_x$, ratio $\\frac{a}{b}$, root $\\sqrt{x}$, $\\beta \\neq 0$, and $E = mc^2$.","insufficient_evidence":false,"general_knowledge_answer":"","source_pages":[8]}'
      .replace('\\\\text', '\\text')
      .replace('\\\\text', '\\text')
      .replace('\\\\frac', '\\frac')
      .replace('\\\\sqrt', '\\sqrt')
      .replace('\\\\beta', '\\beta')
      .replace('\\\\neq', '\\neq');

  const { provider } = harness([
    modelListResponse(),
    groqContentResponse(rawLlmContent, 'stop'),
  ]);

  const result = await provider('Explain emission equations.', 5000, config);
  assert.match(String(result.answer), /\$\\text\{SO\}_2\$/);
  assert.match(String(result.answer), /\$\\text\{NO\}_x\$/);
  assert.match(String(result.answer), /\$\\frac\{a\}\{b\}\$/);
  assert.match(String(result.answer), /\$\\sqrt\{x\}\$/);
  assert.match(String(result.answer), /\\beta \\neq 0/);
  assert.doesNotMatch(String(result.answer), /[\u0008\u0009\u000c]/);
});

test('Groq HTTP 413 payload_too_large reduces payload, retries Groq once, and recovers or falls back to Gemini', async () => {
  // Case A: Groq compact retry succeeds without needing Gemini
  const retrySuccessHarness = harness([
    modelListResponse(),
    jsonResponse({ error: { message: 'Request too large for TPM limit' } }, 413),
    groqResponse({
      answer: 'Recovered on compact Groq retry.',
      source_pages: [10],
      insufficient_evidence: false,
      general_knowledge_answer: '',
    }),
  ]);

  const retrySuccess = await retrySuccessHarness.provider(
    'Question\n\nPDF excerpts:\n[PDF page 10]\n' + 'Stack sampling detail. '.repeat(400),
    5000,
    config,
  );
  assert.equal(retrySuccess.answer, 'Recovered on compact Groq retry.');
  assert.equal(retrySuccessHarness.requests.length, 3);
  const firstGroqBody = JSON.parse(String(retrySuccessHarness.requests[1].init.body));
  const retryGroqBody = JSON.parse(String(retrySuccessHarness.requests[2].init.body));
  assert.ok(retryGroqBody.max_completion_tokens < firstGroqBody.max_completion_tokens);
  assert.equal(retrySuccessHarness.logs[0].error_category, 'payload_too_large');
  assert.equal(retrySuccessHarness.logs[0].recovery_attempted, true);
  assert.equal(retrySuccessHarness.logs[1].recovery_succeeded, true);
  assert.equal(retrySuccessHarness.logs[1].fallback_occurred, false);

  // Case B: If reduced Groq retry still returns 413, fall back cleanly to Gemini
  const geminiRecoveryHarness = harness([
    modelListResponse(),
    jsonResponse({ error: { message: 'Request too large for TPM limit' } }, 413),
    jsonResponse({ error: { message: 'Still over Groq TPM limit' } }, 413),
    geminiResponse({
      answer: 'Recovered via Gemini fallback with full grounded explanation.',
      source_pages: [10],
      insufficient_evidence: false,
      general_knowledge_answer: '',
    }),
  ]);

  const geminiResult = await geminiRecoveryHarness.provider('Large PDF prompt with prior conversation context.', 5000, config);
  assert.equal(geminiResult.answer, 'Recovered via Gemini fallback with full grounded explanation.');
  assert.equal(geminiRecoveryHarness.requests.length, 4);
  assert.equal(geminiRecoveryHarness.logs[0].error_category, 'payload_too_large');
  assert.equal(geminiRecoveryHarness.logs[1].fallback_occurred, true);
  assert.equal(geminiRecoveryHarness.logs[2].recovery_succeeded, true);
  assert.equal(geminiRecoveryHarness.logs[2].fallback_occurred, true);

  // Case C: HTTP 408 request_timeout still falls back directly to Gemini
  const timeoutHarness = harness([
    modelListResponse(),
    jsonResponse({ error: { message: 'Request timed out' } }, 408),
    geminiResponse({ answer: 'Recovered after Groq 408.' }),
  ]);
  const timeoutResult = await timeoutHarness.provider('Explain stack sampling.', 5000, config);
  assert.equal(timeoutResult.answer, 'Recovered after Groq 408.');
  assert.equal(timeoutHarness.requests.length, 3);
  assert.equal(timeoutHarness.logs[0].error_category, 'request_timeout');
  assert.equal(timeoutHarness.logs[0].fallback_occurred, true);
});

test('Groq malformed HTTP 200 body triggers Gemini fallback and never leaks opaque catch-all error', async () => {
  const { provider, requests, logs } = harness([
    modelListResponse(),
    new Response('<html>502 Bad Gateway</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    geminiResponse({ answer: 'Recovered after malformed Groq JSON.' }),
  ]);

  const result = await provider('Explain stack sampling.', 5000, config);
  assert.equal(result.answer, 'Recovered after malformed Groq JSON.');
  assert.equal(requests.length, 3);
  assert.equal(logs[0].error_category, 'invalid_response');
  assert.equal(logs[0].fallback_occurred, true);
});

test('default Gemini fallback 404 retries once on stable secondary Gemini model', async () => {
  const { provider, requests } = harness([
    modelListResponse(),
    jsonResponse({ error: 'rate limited' }, 429),
    jsonResponse({ error: 'model not found' }, 404),
    geminiResponse({ answer: 'Recovered on secondary Gemini model.' }),
  ]);

  const result = await provider('Long PDF prompt.', 5000, config);
  assert.equal(result.answer, 'Recovered on secondary Gemini model.');
  assert.equal(requests.length, 4);
  assert.match(requests[3].url, /gemini-2\.5-flash:generateContent$/);
});

test('non-retryable model_not_available and permanent HTTP errors expose safe category metadata without generic message', async () => {
  const missingModelHarness = harness([jsonResponse({ data: [{ id: 'other-model' }] })]);
  await assert.rejects(
    missingModelHarness.provider('Explain stack sampling.', 5000, config),
    (error: unknown) =>
      error instanceof TutorProviderError &&
      error.category === 'model_not_available' &&
      /model_not_available/.test(error.message) &&
      error.message !== 'AI Tutor could not complete the request. Please contact support.',
  );

  const notFoundHarness = harness([
    modelListResponse(),
    jsonResponse({ error: 'endpoint missing' }, 404),
  ]);
  await assert.rejects(
    notFoundHarness.provider('Explain stack sampling.', 5000, config),
    (error: unknown) =>
      error instanceof TutorProviderError &&
      error.category === 'permanent_http_error' &&
      error.providerHttpStatus === 404 &&
      /HTTP 404 \(permanent_http_error\)/.test(error.message),
  );
});

test('strict diagram JSON prompts send additionalProperties:false schema to Groq, Gemini responseSchema on fallback, and preserve exact {nodes, edges} keys', async () => {
  const sampleDiagram = {
    nodes: [
      { id: 'boiler', label: 'Boiler', group: 'steam_circuit' },
      { id: 'turbine', label: 'Turbine', group: 'steam_circuit' },
    ],
    edges: [{ from: 'boiler', to: 'turbine', label: 'High-pressure steam' }],
  };
  const diagramPromptSpec = {
    kind: 'structured_tutor_prompt' as const,
    components: {
      systemInstructions: 'Return strict diagram JSON.',
      answerContract: 'Return {"nodes":[...],"edges":[...]}.',
      question: 'Draw boiler and turbine',
      priorMessages: [],
      chunks: [],
      pageNumbers: [],
    },
    renderedPrompt: 'Generate strict diagram JSON for boiler and turbine.',
    responseSchema: {
      name: 'strict_tutor_diagram',
      schema: STRICT_DIAGRAM_JSON_SCHEMA as unknown as Record<string, unknown>,
    },
  };

  // 1. Groq receives json_schema with strict: true & additionalProperties: false (wire bounds stripped), returning pure { nodes, edges }
  const groqSchemaHarness = harness([modelListResponse(), groqResponse(sampleDiagram)]);
  const groqOut = await groqSchemaHarness.provider(diagramPromptSpec, 1400, config);
  const groqBody = JSON.parse(String(groqSchemaHarness.requests[1].init.body));
  assert.equal(groqBody.response_format.type, 'json_schema');
  assert.equal(groqBody.response_format.json_schema.strict, true);
  assert.equal(groqBody.response_format.json_schema.schema.additionalProperties, false);
  assert.equal('minItems' in groqBody.response_format.json_schema.schema.properties.nodes, false);
  assert.deepEqual(Object.keys(groqOut).sort(), ['edges', 'nodes']);

  // 1b. If Groq rejects json_schema with HTTP 400, automatically fall back once to json_object on Groq
  const groqFallbackSchemaHarness = harness([
    modelListResponse(),
    jsonResponse({ error: { message: 'json_schema not supported' } }, 400),
    groqResponse(sampleDiagram),
  ]);
  const groq400Recovered = await groqFallbackSchemaHarness.provider(diagramPromptSpec, 1400, config);
  const retryBody = JSON.parse(String(groqFallbackSchemaHarness.requests[2].init.body));
  assert.equal(retryBody.response_format.type, 'json_object');
  assert.deepEqual(Object.keys(groq400Recovered).sort(), ['edges', 'nodes']);

  // 2. Gemini fallback receives responseSchema in generationConfig and returns pure { nodes, edges }
  const geminiSchemaHarness = harness([
    modelListResponse(),
    jsonResponse({ error: 'rate limited' }, 429),
    geminiResponse(sampleDiagram),
  ]);
  const geminiOut = await geminiSchemaHarness.provider(diagramPromptSpec, 1400, config);
  const geminiBody = JSON.parse(String(geminiSchemaHarness.requests[2].init.body));
  assert.equal(geminiBody.generationConfig.responseMimeType, 'application/json');
  assert.equal(geminiBody.generationConfig.responseSchema.type, 'object');
  assert.equal(geminiBody.generationConfig.responseSchema.properties.nodes.items.type, 'object');
  assert.equal('additionalProperties' in geminiBody.generationConfig.responseSchema, false);
  assert.deepEqual(Object.keys(geminiOut).sort(), ['edges', 'nodes']);
});

test('Tutor prefers Gemini and recovers on Groq after quota failure', async () => {
  const {provider,requests} = harness([jsonResponse({},429),modelListResponse(),groqResponse({answer:'Recovered'})]);
  assert.equal((await provider('Test',1000,{...config,preferGemini:true})).answer,'Recovered');
  assert.match(requests[0].url,/googleapis/);
  assert.match(requests.at(-1)!.url,/groq/);
});

test('Gemini-only configuration does not require a Groq key to reach the diagram model',async()=>{
  for(const preferGemini of [true,false]){
    const {provider,requests}=harness([geminiResponse({nodes:[],edges:[]})]);
    const reply=await provider('diagram',1000,{geminiApiKey:config.geminiApiKey,preferGemini});
    assert.deepEqual(reply,{nodes:[],edges:[]});
    assert.equal(requests.length,1);
    assert.match(requests[0].url,/googleapis/);
  }
});

import {generateFigure} from './figure.ts';

test('formatted Impinger answer uses actual diagram provider schema and survives Gemini quota failure',async()=>{
  const question='Draw and explain the Standard Impinger.';
  const answer=[
    '## Standard Impinger','### 1. Definition',
    'A standard impinger collects airborne particles by passing air through collecting liquid.',
    '### 2. Construction','- **Inlet tube**: directs air into the liquid.',
    '- **Glass bottle**: contains collecting liquid.','- **Outlet tube**: connects to the suction pump.',
    '### 3. Working Principle','The air enters through the inlet tube and leaves through the outlet tube.',
    '### 4. Applications','Air monitoring.'
  ].join('\n');
  const labels=['Inlet tube','Collecting liquid','Glass bottle','Outlet tube','Suction pump'];
  const plan={main_concept:'Standard Impinger',diagram_type:'engineering_block',
    essential_components:labels.map((label,i)=>({id:'n'+i,label,role:'essential',subsystem:'sampler'})),
    relationships:[[0,1,'air'],[2,1,'contains'],[1,3,'air'],[3,4,'air']].map(([a,b,label])=>({
      from:'n'+a,to:'n'+b,label,direction:'unidirectional',meaning:label}))};
  const {provider,requests}=harness([jsonResponse({},429),modelListResponse(),groqResponse(plan)]);
  const reasons:string[]=[];
  const result=await generateFigure(question,answer,'',[],(prompt,tokens,retry,spec)=>
    provider(spec??prompt,tokens,{...config,preferGemini:!retry}),code=>reasons.push(code),'10 marks');
  assert.deepEqual(reasons,[]);
  assert.equal(result?.nodes.length,5);
  const gemini=JSON.parse(String(requests[0].init.body));
  assert.ok(gemini.generationConfig.responseSchema.properties.shapes);
  assert.match(gemini.contents[0].parts[0].text,/10 marks/);
  assert.doesNotMatch(gemini.contents[0].parts[0].text,/Ground terminology and sequence in supplied PDF pages/);
  assert.equal(JSON.parse(String(requests.at(-1)!.init.body)).response_format.json_schema.name,'academic_illustration');
});

test('invalid generation switches to a compact graph and retains provider diagnostics',async()=>{
  const codes:string[]=[];
  const result=await generateFigure('Draw a signal chain','Microphone sends audio to the speaker via an amplifier.','',[],
    async (_prompt,_tokens,retry,spec)=>{
      if(!retry) throw Object.assign(new Error(),{category:'request_timeout'});
      assert.equal(spec?.responseSchema?.name,'strict_tutor_diagram');
      assert.doesNotMatch(spec!.components.answerContract,/essential_components/);
      return {nodes:[{id:'a',label:'Microphone'},{id:'b',label:'Amplifier'},{id:'c',label:'Speaker'}],
        edges:[{from:'a',to:'b',label:'audio'},{from:'b',to:'c',label:'audio'}]};
    },code=>codes.push(code));
  assert.deepEqual(codes,['provider_request_timeout']);
  assert.equal(result?.nodes.length,3);
});
