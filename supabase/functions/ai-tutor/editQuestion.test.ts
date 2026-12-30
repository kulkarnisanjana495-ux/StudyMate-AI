import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handleEditTutorQuestion,
  parseTutorEditQuestionRequest,
  type EditableMessageRow,
  type EditQuestionDependencies,
} from './editHandlers.ts';
import { executeTutorRagGeneration } from './ragPipeline.ts';
import { createTutorProvider, GROQ_MODEL } from './providers.ts';
import { sanitizeSharedConversationPayload } from '../_shared/aiTutorSharing.ts';

function createInMemoryEditDeps(
  initialMessages: EditableMessageRow[],
  options?: { shouldFailGeneration?: boolean },
) {
  let messages = initialMessages.map((msg) => ({ ...msg }));
  let capturedPriorContext: Array<{ role: string; content: string }> = [];
  let touchedConversation = false;

  const deps: EditQuestionDependencies = {
    findTargetMessage: async (conversationId, messageId, userId) => ({
      message:
        messages.find(
          (m) => m.id === messageId && m.conversation_id === conversationId && m.user_id === userId,
        ) || null,
    }),
    loadPriorMessages: async (conversationId, userId, beforeCreatedAt) => ({
      messages: messages
        .filter(
          (m) =>
            m.conversation_id === conversationId &&
            m.user_id === userId &&
            Date.parse(m.created_at) < Date.parse(beforeCreatedAt),
        )
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
        .map(({ role, content }) => ({ role, content })),
    }),
    generateReply: async (priorContext) => {
      capturedPriorContext = priorContext;
      if (options?.shouldFailGeneration) {
        throw new Error('AI provider unavailable');
      }
      return {
        answer: '## Updated Explanation\n\nRegenerated answer grounded in page 46 (p46).',
        sourcePages: [46],
        sourceVisuals: [
          {
            id: 'vis-46',
            document_id: 'doc-1',
            page_number: 46,
            storage_path: 'user-1/visuals/doc-1/page-46-fig-1.png',
            visual_type: 'architecture',
            title: 'Updated Architecture Diagram',
          },
        ],
      };
    },
    deleteMessagesAfter: async (conversationId, userId, afterCreatedAt) => {
      const threshold = Date.parse(afterCreatedAt);
      messages = messages.filter(
        (m) =>
          !(
            m.conversation_id === conversationId &&
            m.user_id === userId &&
            Date.parse(m.created_at) > threshold
          ),
      );
      return {};
    },
    updateEditedUserMessage: async (messageId, conversationId, userId, content, marksRequested) => {
      messages = messages.map((m) =>
        m.id === messageId && m.conversation_id === conversationId && m.user_id === userId
          ? { ...m, content, marks_requested: marksRequested }
          : m,
      );
      return {};
    },
    insertAssistantReply: async (row) => {
      messages.push({ ...row });
      return {};
    },
    loadConversationMessages: async (conversationId, userId) => ({
      messages: messages
        .filter((m) => m.conversation_id === conversationId && m.user_id === userId)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
    }),
    touchConversation: async () => {
      touchedConversation = true;
    },
  };

  return {
    deps,
    getMessages: () => messages,
    getCapturedPriorContext: () => capturedPriorContext,
    wasTouched: () => touchedConversation,
  };
}

test('editing a student question updates it in place, regenerates answer with PDF citations, clears dependent turns, and updates shared view', async () => {
  const userId = 'user-1111';
  const convId = 'conv-1111';
  const { deps, getCapturedPriorContext, wasTouched } = createInMemoryEditDeps([
    {
      id: 'q1',
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'What is stack sampling?',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: 'a1',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Stack sampling definition (p45).',
      source_pages: [45],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
    {
      id: 'q2',
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Explain particulate collection techniques.',
      source_pages: [],
      marks_requested: '10 marks',
      created_at: '2026-12-03T10:01:00.000Z',
    },
    {
      id: 'a2',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Old outdated answer on impaction.',
      source_pages: [45],
      marks_requested: '10 marks',
      created_at: '2026-12-03T10:01:00.001Z',
    },
    {
      id: 'q3',
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Downstream follow-up question depending on q2.',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:02:00.000Z',
    },
    {
      id: 'a3',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Downstream follow-up answer.',
      source_pages: [45],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:02:00.001Z',
    },
  ]);

  const result = await handleEditTutorQuestion(
    {
      userId,
      conversationId: convId,
      messageId: 'q2',
      editedQuestion: 'Explain isokinetic principle and stack sampling train design from page 46.',
      marksRequested: '10 marks',
    },
    deps,
  );

  assert.equal(result.status, 200);
  assert.ok('body' in result);
  assert.equal(result.body.edited_message_id, 'q2');
  assert.equal(wasTouched(), true);

  // Prior context contains ONLY q1 + a1 strictly before q2
  assert.deepEqual(getCapturedPriorContext(), [
    { role: 'user', content: 'What is stack sampling?' },
    { role: 'assistant', content: 'Stack sampling definition (p45).' },
  ]);

  // Updated messages preserve q1/a1, update q2 in place, replace a2 with new cited reply, and remove stale q3/a3
  const updated = result.body.messages;
  assert.equal(updated.length, 4);
  assert.equal(updated[0].id, 'q1');
  assert.equal(updated[1].id, 'a1');
  assert.equal(updated[2].id, 'q2');
  assert.equal(
    updated[2].content,
    'Explain isokinetic principle and stack sampling train design from page 46.',
  );
  assert.equal(updated[3].role, 'assistant');
  assert.match(updated[3].content, /Updated Explanation/);
  assert.deepEqual(updated[3].source_pages, [46]);
  assert.equal(updated[3].source_visuals?.[0]?.page_number, 46);

  // Shared conversation payload built from the updated messages reflects edits without edit controls
  const shared = sanitizeSharedConversationPayload(
    { created_at: '2026-12-03T11:00:00.000Z' },
    {
      title: 'Stack Sampling Chat',
      expertise_level: 'intermediate',
      active_mode: 'explanation',
      updated_at: '2026-12-03T10:05:00.000Z',
    },
    updated,
  );
  assert.equal(shared.messages.length, 4);
  assert.equal(shared.messages[2].content, updated[2].content);
  assert.match(shared.messages[3].content, /Updated Explanation/);
});

test('edit validation blocks empty questions, assistant messages, non-owners, and preserves history on AI error', async () => {
  const userId = 'user-1111';
  const convId = 'conv-1111';
  const initial: EditableMessageRow[] = [
    {
      id: 'q1',
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Original question text',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: 'a1',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Original assistant response.',
      source_pages: [1],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
  ];

  const { deps, getMessages } = createInMemoryEditDeps(initial);

  // 1. Empty question rejected cleanly
  const emptyRes = await handleEditTutorQuestion(
    { userId, conversationId: convId, messageId: 'q1', editedQuestion: '   ', marksRequested: '5 marks' },
    deps,
  );
  assert.equal(emptyRes.status, 400);

  // 2. Editing AI assistant answer forbidden cleanly
  const assistantRes = await handleEditTutorQuestion(
    { userId, conversationId: convId, messageId: 'a1', editedQuestion: 'Tamper answer', marksRequested: '5 marks' },
    deps,
  );
  assert.equal(assistantRes.status, 403);

  // 3. Another student cannot edit this question
  const intruderRes = await handleEditTutorQuestion(
    { userId: 'other-user', conversationId: convId, messageId: 'q1', editedQuestion: 'Hijack', marksRequested: '5 marks' },
    deps,
  );
  assert.equal(intruderRes.status, 404);

  // 4. AI generation failure does NOT delete or overwrite existing messages
  const { deps: failingDeps, getMessages: getFailingMessages } = createInMemoryEditDeps(initial, {
    shouldFailGeneration: true,
  });
  await assert.rejects(
    () =>
      handleEditTutorQuestion(
        {
          userId,
          conversationId: convId,
          messageId: 'q1',
          editedQuestion: 'Edited question awaiting retry',
          marksRequested: '5 marks',
        },
        failingDeps,
      ),
    /AI provider unavailable/,
  );
  assert.equal(getFailingMessages().length, 2);
  assert.equal(getFailingMessages()[0].content, 'Original question text');
  assert.equal(getFailingMessages()[1].content, 'Original assistant response.');
  assert.equal(getMessages().length, 2);
});

test('parseTutorEditQuestionRequest validates action, UUIDs, and payload fields', () => {
  const valid = parseTutorEditQuestionRequest({
    action: 'edit_question',
    conversation_id: '11111111-1111-4111-8111-111111111111',
    message_id: '22222222-2222-4222-8222-222222222222',
    question: '  Explain stack sampling in detail. ',
    marks: '10',
  });
  assert.ok(valid);
  assert.equal(valid.question, 'Explain stack sampling in detail.');
  assert.equal(valid.marks, '10');

  assert.equal(
    parseTutorEditQuestionRequest({
      action: 'wrong_action',
      conversation_id: '11111111-1111-4111-8111-111111111111',
      message_id: '22222222-2222-4222-8222-222222222222',
      question: 'Hello',
    }),
    null,
  );
  assert.equal(
    parseTutorEditQuestionRequest({
      action: 'edit_question',
      conversation_id: 'invalid-id',
      message_id: '22222222-2222-4222-8222-222222222222',
      question: 'Hello',
    }),
    null,
  );
});

test('captured runtime edit_question payload passes local dispatcher validation (failing only on stale v22 action allowlist)', async () => {
  const capturedPayload = {
    action: 'edit_question',
    conversation_id: '924f2f87-d881-4a7c-8cae-343f8d58b55a',
    custom_marks: 8,
    marks: 'custom',
    message_id: 'e77aeb1f-a9cf-4658-95a4-06a8d6d9346f',
    question:
      'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions. Discuss the design and working of a typical stack sampling train (isokinetic sampling).',
  };

  // Remote v22 condition rejected 'edit_question' before dispatcher update:
  assert.equal(['ask', 'generate_quiz'].includes(capturedPayload.action), false);

  // Updated local contract accepts the exact captured payload cleanly:
  assert.equal(['ask', 'edit_question', 'generate_quiz'].includes(capturedPayload.action), true);
  const parsed = parseTutorEditQuestionRequest(capturedPayload);
  assert.ok(parsed);
  assert.equal(parsed.conversationId, capturedPayload.conversation_id);
  assert.equal(parsed.messageId, capturedPayload.message_id);
  assert.equal(parsed.marks, 'custom');
  assert.equal(parsed.customMarks, 8);

  const { deps } = createInMemoryEditDeps([
    {
      id: capturedPayload.message_id,
      conversation_id: capturedPayload.conversation_id,
      user_id: 'student-1',
      role: 'user',
      content: 'Original stack sampling question.',
      source_pages: [],
      marks_requested: '8 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      conversation_id: capturedPayload.conversation_id,
      user_id: 'student-1',
      role: 'assistant',
      content: 'Old stack sampling response.',
      source_pages: [45],
      marks_requested: '8 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
  ]);

  const result = await handleEditTutorQuestion(
    {
      userId: 'student-1',
      conversationId: parsed.conversationId,
      messageId: parsed.messageId,
      editedQuestion: parsed.question,
      marksRequested: `${parsed.customMarks} marks`,
    },
    deps,
  );
  assert.equal(result.status, 200);
  assert.ok('body' in result);
  assert.equal(result.body.edited_message_id, capturedPayload.message_id);
  assert.equal(result.body.messages[0].content, capturedPayload.question);
  assert.equal(result.body.messages[1].role, 'assistant');
});

test('editing marks validates standard and custom marks strictly and updates marks_requested without changing question text', async () => {
  // Missing or invalid marks / missing custom_marks must never fall back silently to a default
  assert.equal(
    parseTutorEditQuestionRequest({
      action: 'edit_question',
      conversation_id: '11111111-1111-4111-8111-111111111111',
      message_id: '22222222-2222-4222-8222-222222222222',
      question: 'Explain stack sampling.',
      marks: '',
    }),
    null,
  );
  assert.equal(
    parseTutorEditQuestionRequest({
      action: 'edit_question',
      conversation_id: '11111111-1111-4111-8111-111111111111',
      message_id: '22222222-2222-4222-8222-222222222222',
      question: 'Explain stack sampling.',
      marks: 'custom',
    }),
    null,
  );

  // Changing custom 8 -> custom 15 without changing question text updates marks_requested and regenerates
  const userId = 'student-2';
  const convId = '11111111-1111-4111-8111-111111111111';
  const msgId = '22222222-2222-4222-8222-222222222222';
  const { deps } = createInMemoryEditDeps([
    {
      id: msgId,
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Explain stack sampling.',
      source_pages: [],
      marks_requested: '8 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Previous 8-mark answer.',
      source_pages: [45],
      marks_requested: '8 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
  ]);

  const parsedCustom15 = parseTutorEditQuestionRequest({
    action: 'edit_question',
    conversation_id: convId,
    message_id: msgId,
    question: 'Explain stack sampling.',
    marks: 'custom',
    custom_marks: 15,
  });
  assert.ok(parsedCustom15);
  assert.equal(parsedCustom15.customMarks, 15);

  const editRes = await handleEditTutorQuestion(
    {
      userId,
      conversationId: convId,
      messageId: msgId,
      editedQuestion: parsedCustom15.question,
      marksRequested: '15 marks',
    },
    deps,
  );
  assert.equal(editRes.status, 200);
  assert.ok('body' in editRes);
  assert.equal(editRes.body.messages[0].content, 'Explain stack sampling.');
  assert.equal(editRes.body.messages[0].marks_requested, '15 marks');
  assert.equal(editRes.body.messages[1].marks_requested, '15 marks');
});

test('Save & Regenerate with custom marks, PDF context, and prior turns recovers cleanly if Groq returns 413', async () => {
  const userId = 'student-413';
  const convId = '924f2f87-d881-4a7c-8cae-343f8d58b55a';
  const msgId = 'e77aeb1f-a9cf-4658-95a4-06a8d6d9346f';

  const parsed = parseTutorEditQuestionRequest({
    action: 'edit_question',
    conversation_id: convId,
    message_id: msgId,
    question: 'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions.',
    marks: 'custom',
    custom_marks: 8,
  });
  assert.ok(parsed);

  const initial: EditableMessageRow[] = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Earlier air pollution question.',
      source_pages: [3],
      marks_requested: '5 marks',
      created_at: '2026-12-03T09:50:00.000Z',
    },
    {
      id: '00000000-0000-4000-8000-000000000002',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Earlier answer discussing SO₂ and NOₓ emission monitoring.',
      source_pages: [3],
      marks_requested: '5 marks',
      created_at: '2026-12-03T09:50:01.000Z',
    },
    {
      id: msgId,
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Original question text',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: '00000000-0000-4000-8000-000000000004',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Stale response.',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
  ];

  const { deps, getMessages } = createInMemoryEditDeps(initial);

  const providerCalls: string[] = [];
  const groqBodies: Array<{ bytes: number; promptLength: number; maxCompletionTokens: number }> = [];
  const provider = createTutorProvider({
    fetcher: async (url, init = {}) => {
      providerCalls.push(String(url));
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: GROQ_MODEL }] }), { status: 200 });
      }
      if (String(url).includes('/chat/completions')) {
        const raw = String(init.body || '');
        const body = JSON.parse(raw) as { messages: Array<{ content: string }>; max_completion_tokens: number };
        groqBodies.push({
          bytes: raw.length,
          promptLength: body.messages[0].content.length,
          maxCompletionTokens: body.max_completion_tokens,
        });
        return new Response(JSON.stringify({ error: { message: 'TPM limit exceeded' } }), { status: 413 });
      }
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                answer: 'Isokinetic stack sampling maintains $\\frac{V_n}{V_s} = 1$ for particulate SO₂/NOₓ capture (p10).',
                source_pages: [10],
                insufficient_evidence: false,
                general_knowledge_answer: '',
              }),
            }],
          },
        }],
      }), { status: 200 });
    },
    log: () => {},
  });

  deps.generateReply = async (priorMessages) => {
    const ragResult = await executeTutorRagGeneration({
      question: parsed.question,
      marks: parsed.customMarks || 8,
      expertise: 'intermediate',
      hasPdf: true,
      documentStatus: 'ready',
      priorMessages,
      pages: Array.from({ length: 12 }, (_, idx) => ({
        page_number: idx + 1,
        content: Array.from({ length: 6 }, (__, sIdx) =>
          `Section ${idx + 1}.${sIdx + 1}: Isokinetic stack sampling at measurement traverse point ${idx * 6 + sIdx + 1} balances probe nozzle velocity Vn with stack velocity Vs while monitoring particulate emissions, SO2, and NOx.`
        ).join('\n'),
      })),
      generateJson: (prompt, maxTokens) =>
        provider(prompt, maxTokens, { groqApiKey: 'g', geminiApiKey: 'gem' }),
      generateJsonWithSpec: (promptSpec, maxTokens) =>
        provider(promptSpec, maxTokens, { groqApiKey: 'g', geminiApiKey: 'gem' }),
    });
    assert.equal(ragResult.status, 'ok');
    return {
      answer: ragResult.answer,
      sourcePages: ragResult.sourcePages,
      sourceVisuals: ragResult.sourceVisuals,
    };
  };

  const result = await handleEditTutorQuestion(
    {
      userId,
      conversationId: convId,
      messageId: msgId,
      editedQuestion: parsed.question,
      marksRequested: '8 marks',
    },
    deps,
  );

  assert.equal(result.status, 200);
  assert.ok('body' in result);
  // 1) /models, 2) Groq initial 413, 3) Groq strictly smaller compact retry 413, 4) Gemini fallback 200
  assert.equal(providerCalls.length, 4);
  assert.equal(groqBodies.length, 2);
  assert.ok(groqBodies[1].bytes < groqBodies[0].bytes);
  assert.ok(groqBodies[1].promptLength < groqBodies[0].promptLength);
  assert.ok(groqBodies[1].maxCompletionTokens < groqBodies[0].maxCompletionTokens);
  assert.equal(result.body.messages.length, 4);
  assert.equal(result.body.messages[2].marks_requested, '8 marks');
  assert.match(result.body.messages[3].content, /\\frac\{V_n\}\{V_s\} = 1/);
  assert.deepEqual(result.body.messages[3].source_pages, [10]);
  assert.deepEqual(getMessages().map((m) => m.id).slice(0, 3), [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    msgId,
  ]);
});

test('Comprehensive scenarios: short/long PDF, multi-page concepts, heavy history, unchanged/modified edit, custom marks, formulas all fit Groq budget cleanly', async () => {
  const userId = 'student-suite';
  const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const editMsgId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const bigPages = [
    { page_number: 2, content: 'Absorption removes SO₂ via limestone wet scrubbing in packed towers. '.repeat(25) },
    { page_number: 5, content: 'Adsorption binds VOCs on activated carbon beds with thermal regeneration. '.repeat(25) },
    { page_number: 7, content: 'Condensation cools saturated vapors below dew point; combustion oxidizes CO and NOₓ control uses SCR ($\\eta = 1 - C_{out}/C_{in}$). '.repeat(25) },
    { page_number: 11, content: 'Background appendix tables and general thermodynamics filler. '.repeat(40) },
  ];

  const longHistory = Array.from({ length: 10 }, (_, idx) => ({
    id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    conversation_id: convId,
    user_id: userId,
    role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: idx % 2 === 0
      ? `Prior Q${idx}: Explain flue gas monitoring.`
      : `Prior detailed answer ${idx}: Covering SO₂, NOₓ, CO, and VOC emission measurement rules. `.repeat(20),
    source_pages: [2],
    marks_requested: '5 marks',
    created_at: `2026-12-03T10:0${idx}:00.000Z`,
  }));

  const targetRow: EditableMessageRow = {
    id: editMsgId,
    conversation_id: convId,
    user_id: userId,
    role: 'user',
    content: 'Discuss gaseous pollutant controls for SO₂, NOₓ, CO, and VOCs including absorption, adsorption, condensation, and combustion.',
    source_pages: [],
    marks_requested: '8 marks',
    created_at: '2026-12-03T10:20:00.000Z',
  };
  const staleReplyRow: EditableMessageRow = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    conversation_id: convId,
    user_id: userId,
    role: 'assistant',
    content: 'Stale reply that must be replaced.',
    source_pages: [2],
    marks_requested: '8 marks',
    created_at: '2026-12-03T10:20:00.001Z',
  };

  const { deps, getMessages } = createInMemoryEditDeps([...longHistory, targetRow, staleReplyRow]);
  const observedLogs: Array<Record<string, unknown>> = [];
  const groqBodies: Array<{ bytes: number; body: Record<string, unknown> }> = [];

  const provider = createTutorProvider({
    fetcher: async (url, init = {}) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: GROQ_MODEL }] }), { status: 200 });
      }
      const raw = String(init.body || '');
      groqBodies.push({ bytes: new TextEncoder().encode(raw).length, body: JSON.parse(raw) });
      return new Response(JSON.stringify({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              answer: '### Pollutant Controls\n- Absorption ($\\text{SO}_2$) (p2)\n- Adsorption (p5)\n- Condensation & Combustion ($\\eta = 1 - \\frac{C_{out}}{C_{in}}$) (p7)',
              source_pages: [2, 5, 7],
              insufficient_evidence: false,
              general_knowledge_answer: '',
            }),
          },
        }],
      }), { status: 200 });
    },
    log: (entry) => observedLogs.push(entry),
  });

  const runEditScenario = async (questionText: string, marksText: string) => {
    deps.generateReply = async (priorMessages) => {
      const ragResult = await executeTutorRagGeneration({
        question: questionText,
        marks: Number.parseInt(marksText, 10),
        expertise: 'intermediate',
        hasPdf: true,
        documentStatus: 'ready',
        priorMessages,
        pages: bigPages,
        generateJson: (prompt, maxTokens) =>
          provider(prompt, maxTokens, { groqApiKey: 'g', geminiApiKey: 'gem' }),
        generateJsonWithSpec: (spec, maxTokens) =>
          provider(spec, maxTokens, { groqApiKey: 'g', geminiApiKey: 'gem' }),
      });
      assert.equal(ragResult.status, 'ok');
      return {
        answer: ragResult.answer,
        sourcePages: ragResult.sourcePages,
        sourceVisuals: ragResult.sourceVisuals,
      };
    };
    return await handleEditTutorQuestion(
      {
        userId,
        conversationId: convId,
        messageId: editMsgId,
        editedQuestion: questionText,
        marksRequested: marksText,
      },
      deps,
    );
  };

  // Unchanged Edit with heavy history + multi-page PDF + custom 8 marks -> fits Groq on attempt 1
  const unchangedRes = await runEditScenario(targetRow.content, '8 marks');
  assert.equal(unchangedRes.status, 200);
  assert.ok('body' in unchangedRes);
  assert.deepEqual(unchangedRes.body.messages.at(-1)?.source_pages, [2, 5, 7]);
  assert.ok(groqBodies[0].bytes <= 26_000, `Expected <=26000 bytes, got ${groqBodies[0].bytes}`);
  const firstLog = observedLogs.find((l) => l.event === 'ai_tutor_provider_attempt');
  assert.ok(Number(firstLog?.estimated_input_tokens) <= 5_000);
  assert.equal(firstLog?.fallback_occurred, false);

  // Modified question with custom 12 marks -> stale answer removed, modified question + marks persisted
  const modifiedQuestion = 'Compare absorption, adsorption, condensation, and combustion with equations.';
  const modifiedRes = await runEditScenario(modifiedQuestion, '12 marks');
  assert.equal(modifiedRes.status, 200);
  assert.ok('body' in modifiedRes);
  const persistedMessages = getMessages();
  assert.equal(persistedMessages.some((m) => m.content === 'Stale reply that must be replaced.'), false);
  assert.equal(persistedMessages.find((m) => m.id === editMsgId)?.content, modifiedQuestion);
  assert.equal(persistedMessages.find((m) => m.id === editMsgId)?.marks_requested, '12 marks');
  assert.match(String(persistedMessages.at(-1)?.content), /\\frac\{C_\{out\}\}\{C_\{in\}\}/);
});

test('incremental Save & Regenerate skips full-conversation DB reload and reports per-stage timings', async () => {
  const userId = 'student-fast';
  const convId = '11111111-1111-4111-8111-111111111111';
  const msgId = '22222222-2222-4222-8222-222222222222';
  const initial: EditableMessageRow[] = [
    {
      id: msgId,
      conversation_id: convId,
      user_id: userId,
      role: 'user',
      content: 'Explain ventilation controls.',
      source_pages: [],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.000Z',
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      conversation_id: convId,
      user_id: userId,
      role: 'assistant',
      content: 'Old response.',
      source_pages: [12],
      marks_requested: '5 marks',
      created_at: '2026-12-03T10:00:00.001Z',
    },
  ];
  const { deps } = createInMemoryEditDeps(initial);
  const fastDeps: EditQuestionDependencies = {
    findTargetMessage: deps.findTargetMessage,
    loadPriorMessages: deps.loadPriorMessages,
    generateReply: deps.generateReply,
    deleteMessagesAfter: deps.deleteMessagesAfter,
    updateEditedUserMessage: deps.updateEditedUserMessage,
    insertAssistantReply: deps.insertAssistantReply,
    touchConversation: deps.touchConversation,
  };

  const res = await handleEditTutorQuestion(
    {
      userId,
      conversationId: convId,
      messageId: msgId,
      editedQuestion: 'Explain ventilation controls.',
      marksRequested: '5 marks',
    },
    fastDeps,
  );

  assert.equal(res.status, 200);
  assert.ok('body' in res);
  assert.equal(res.body.messages, undefined);
  assert.equal(res.body.edited_message.id, msgId);
  assert.equal(res.body.edited_message.content, 'Explain ventilation controls.');
  assert.equal(res.body.regenerated_reply.role, 'assistant');
  assert.equal(res.body.stage_timings_ms.db_reload_ms, 0);
  assert.equal(typeof res.body.stage_timings_ms.generation_ms, 'number');
  assert.equal(typeof res.body.stage_timings_ms.db_write_ms, 'number');
  assert.equal(typeof res.body.stage_timings_ms.total_edit_handler_ms, 'number');
});
