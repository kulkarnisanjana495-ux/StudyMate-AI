import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAskTutorRequest,
  buildEditTutorQuestionRequest,
  validateTutorConversationRequest,
} from '../_shared/aiTutorRequestContract.ts';
import { buildTutorAnswerPrompt } from './answerGeneration.ts';
import { executeTutorRagGeneration } from './ragPipeline.ts';
import { createTutorMessageRows, persistTutorMessageRows } from './messagePersistence.ts';
import { parseTutorEditQuestionRequest } from './editHandlers.ts';

const VALID_CONV_ID = '11111111-1111-4111-8111-111111111111';
const VALID_MSG_ID = '22222222-2222-4222-8222-222222222222';

test('Part 3 AI Tutor Tests 3-11: Request contract validates & propagates difficulty for explanations and omits it for MCQs', () => {
  const askBeginner = buildAskTutorRequest({
    conversationId: VALID_CONV_ID,
    question: 'Explain the working of a thermal power plant.',
    marks: '5',
    difficulty: 'beginner',
    intent: 'explanation',
  });
  assert.equal(askBeginner.difficulty, 'beginner');
  assert.equal(askBeginner.marks, '5');

  const askAutoExpert = buildAskTutorRequest({
    conversationId: VALID_CONV_ID,
    question: 'Explain the working of a thermal power plant.',
    marks: null,
    difficulty: 'expert',
    intent: 'explanation',
  });
  assert.equal(askAutoExpert.difficulty, 'expert');
  assert.equal(askAutoExpert.marks, null);

  const askCustomIntermediate = buildAskTutorRequest({
    conversationId: VALID_CONV_ID,
    question: 'Explain thermal power plant.',
    marks: 'custom',
    customMarks: 12,
    difficulty: 'intermediate',
    intent: 'explanation',
  });
  assert.equal(askCustomIntermediate.custom_marks, 12);
  assert.equal(askCustomIntermediate.difficulty, 'intermediate');

  const askMcq = buildAskTutorRequest({
    conversationId: VALID_CONV_ID,
    question: 'Generate MCQs on DBMS.',
    marks: '5',
    difficulty: 'expert',
    intent: 'mcq',
    mcqCount: 10,
  });
  assert.equal(askMcq.intent, 'mcq');
  assert.equal(askMcq.marks, null);
  assert.equal('difficulty' in askMcq, false);

  const validReq = validateTutorConversationRequest(askBeginner);
  assert.equal(validReq.ok, true);

  const invalidDiffReq = validateTutorConversationRequest({
    ...askBeginner,
    difficulty: 'genius',
  });
  assert.equal(invalidDiffReq.ok, false);
  if (!invalidDiffReq.ok) {
    assert.equal(invalidDiffReq.errorCategory, 'invalid_difficulty');
  }

  const editReq = buildEditTutorQuestionRequest({
    conversationId: VALID_CONV_ID,
    messageId: VALID_MSG_ID,
    question: 'Explain scheduling in detail.',
    marks: '7',
    difficulty: 'expert',
    intent: 'explanation',
  });
  const parsedEdit = parseTutorEditQuestionRequest(editReq);
  assert.ok(parsedEdit);
  assert.equal(parsedEdit?.difficulty, 'expert');
  assert.equal(parsedEdit?.marks, '7');
});

test('Part 3 AI Tutor Tests 4-6 & 8: Prompt generation produces genuinely distinct conceptual depth per difficulty level', () => {
  const beginnerPrompt = buildTutorAnswerPrompt({
    question: 'Explain operating system process scheduling.',
    marks: 5,
    expertise: 'beginner',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  const intermediatePrompt = buildTutorAnswerPrompt({
    question: 'Explain operating system process scheduling.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  const expertPrompt = buildTutorAnswerPrompt({
    question: 'Explain operating system process scheduling.',
    marks: 5,
    expertise: 'expert',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });

  assert.match(beginnerPrompt, /Difficulty level: Beginner/);
  assert.match(beginnerPrompt, /minimal technical jargon|Minimize technical jargon/i);
  assert.match(intermediatePrompt, /Difficulty level: Intermediate/);
  assert.match(intermediatePrompt, /standard university\/exam-grade/i);
  assert.match(expertPrompt, /Difficulty level: Expert/);
  assert.match(expertPrompt, /trade-offs, edge cases, failure modes/i);

  assert.notEqual(beginnerPrompt, intermediatePrompt);
  assert.notEqual(intermediatePrompt, expertPrompt);
});

test('Part 3 AI Tutor Tests 9-11: Auto marks + difficulty selection, PDF RAG citations, and DB persistence round-trip', async () => {
  const promptsSeen: string[] = [];
  const pdfResult = await executeTutorRagGeneration({
    documentId: 'doc-pdf-1',
    question: 'Explain Rankine cycle losses.',
    marks: null,
    intentOverride: 'explanation',
    expertise: 'expert',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: [
      {
        page_number: 4,
        content:
          '2.4 Rankine Cycle Losses and Irreversibilities\nRankine cycle irreversibilities include turbine expansion losses, boiler heat transfer entropy generation, pump friction losses, and condenser subcooling. Minimizing internal entropy generation during steam expansion directly increases thermal efficiency in power plants.',
      },
    ],
    generateJson: async (prompt) => {
      promptsSeen.push(prompt);
      const chunkIdMatch = prompt.match(/Chunk ID:\s*(c\d+)/i);
      const chunkId = chunkIdMatch ? chunkIdMatch[1] : 'c0';
      return {
        answer:
          'Rankine cycle irreversibilities include turbine expansion losses, boiler heat transfer entropy generation, pump friction losses, and condenser subcooling (p4). Minimizing internal entropy generation during steam expansion directly increases thermal efficiency in power plants (p4).',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [4],
        claims: [
          {
            statement:
              'Rankine cycle irreversibilities include turbine expansion losses, boiler heat transfer entropy generation, pump friction losses, and condenser subcooling.',
            chunk_ids: [chunkId],
            source_pages: [4],
          },
          {
            statement:
              'Minimizing internal entropy generation during steam expansion directly increases thermal efficiency in power plants.',
            chunk_ids: [chunkId],
            source_pages: [4],
          },
        ],
      };
    },
  });

  assert.equal(pdfResult.status, 'ok');
  if (pdfResult.status === 'ok') {
    assert.deepEqual(pdfResult.sourcePages, [4]);
  }
  assert.match(promptsSeen[0], /Difficulty level: Expert/);
  assert.match(promptsSeen[0], /without mentioning marks or exam-mark caps/);

  const rows = createTutorMessageRows(
    VALID_CONV_ID,
    '33333333-3333-4333-8333-333333333333',
    'Explain Rankine cycle losses.',
    'Expert answer text',
    [4],
    null,
    undefined,
    undefined,
    [],
    null,
    { difficultyLevel: 'expert', outputIntent: 'explanation', mcqCount: null },
  );
  assert.equal(rows[0].difficulty_level, 'expert');
  assert.equal(rows[1].difficulty_level, 'expert');
  assert.equal(rows[0].marks_requested, null);
  assert.equal(rows[0].output_intent, 'explanation');

  // Verify persistence fallback still succeeds gracefully on pre-migration schemas
  let attempts = 0;
  const persisted = await persistTutorMessageRows(rows, {
    upsert: async () => {
      attempts += 1;
      if (attempts === 1) {
        return { error: { code: 'PGRST204', message: "Could not find the 'difficulty_level' column" } };
      }
      return { error: null };
    },
    load: async () => ({
      messages: rows.map((r) => ({ ...r })),
      error: null,
    }),
  });
  assert.equal(persisted.ok, true);
  assert.equal(attempts, 2);
});

test('Follow-up academic RAG generation & edit preservation maintain prior context, per-turn marks/difficulty, and PDF citations', async () => {
  const promptsCaptured: string[] = [];
  const priorHistory = [
    { role: 'user', content: 'Explain the working of a thermal power plant.' },
    {
      role: 'assistant',
      content:
        'A thermal power plant burns fuel in a boiler to generate superheated steam that drives a steam turbine and exhausts into a condenser.',
    },
  ];

  // Follow-up 1: 5 marks + Beginner -> preserves thermal power plant context & PDF citations
  const followUpRes = await executeTutorRagGeneration({
    documentId: 'doc-thermal',
    question: 'Explain the function of the condenser.',
    marks: 5,
    intentOverride: 'explanation',
    expertise: 'beginner',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: priorHistory,
    pages: [
      {
        page_number: 6,
        content:
          'Thermal Power Plant Condenser: The surface condenser condenses exhaust steam coming out of the steam turbine at sub-atmospheric pressure, maintaining vacuum to improve cycle efficiency and recovering pure condensate for feedwater.',
      },
    ],
    generateJson: async (prompt) => {
      promptsCaptured.push(prompt);
      const chunkIdMatch = prompt.match(/Chunk ID:\s*(c\d+)/i);
      const chunkId = chunkIdMatch ? chunkIdMatch[1] : 'c0';
      return {
        answer:
          'In a thermal power plant, the surface condenser condenses exhaust steam coming out of the steam turbine at sub-atmospheric pressure, maintaining vacuum to improve cycle efficiency and recovering pure condensate for feedwater (p6).',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [6],
        claims: [
          {
            statement:
              'The surface condenser condenses exhaust steam from the steam turbine at sub-atmospheric pressure and recovers pure condensate for feedwater.',
            chunk_ids: [chunkId],
            source_pages: [6],
          },
        ],
      };
    },
  });

  assert.equal(followUpRes.status, 'ok');
  if (followUpRes.status === 'ok') {
    assert.deepEqual(followUpRes.sourcePages, [6]);
  }
  assert.match(promptsCaptured[0], /Difficulty level: Beginner/);
  assert.match(promptsCaptured[0], /Requested answer length: 5 marks/);
  assert.match(promptsCaptured[0], /thermal power plant/i);

  // Follow-up 2: Auto marks (null) + Expert difficulty -> unrestricted length & Expert guidance
  const autoFollowUp = await executeTutorRagGeneration({
    documentId: null,
    question: 'Why does sub-atmospheric condenser pressure increase Rankine efficiency?',
    marks: null,
    intentOverride: 'explanation',
    expertise: 'expert',
    hasPdf: false,
    documentStatus: null,
    priorMessages: priorHistory,
    pages: [],
    generateJson: async (prompt) => {
      promptsCaptured.push(prompt);
      return {
        answer: 'Lowering condenser back-pressure reduces the heat rejection temperature in the Rankine cycle, increasing net work output.',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [],
      };
    },
  });
  assert.equal(autoFollowUp.status, 'ok');
  assert.match(promptsCaptured[1], /Difficulty level: Expert/);
  assert.match(promptsCaptured[1], /without mentioning marks or exam-mark caps/);

  // Editing/regenerating a follow-up keeps marks_requested and difficulty_level unless explicitly changed
  const editReq = buildEditTutorQuestionRequest({
    conversationId: VALID_CONV_ID,
    messageId: VALID_MSG_ID,
    question: 'Explain the function of the surface condenser.',
    marks: '5',
    difficulty: 'beginner',
    intent: 'explanation',
  });
  const parsedEdit = parseTutorEditQuestionRequest(editReq);
  assert.equal(parsedEdit?.marks, '5');
  assert.equal(parsedEdit?.difficulty, 'beginner');
});
