import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantMarkdown } from '../../../src/services/aiTutor/AssistantMarkdown.tsx';
import {
  findLatestAssistantMessage,
  findPairedAssistantMessage,
  scrollToTutorAnswerById,
} from '../../../src/services/aiTutor/answerNavigation.ts';
import { classifyTutorMessageIntent } from '../../../src/services/aiTutor/intentDetection.ts';
import {
  buildAskTutorRequest,
  buildEditTutorQuestionRequest,
  buildGenerateTutorQuizRequest,
  validateTutorConversationRequest,
} from '../_shared/aiTutorRequestContract.ts';
import {
  classifyDiagramRequest,
  DIAGRAM_ONLY_DISCLAIMER,
  DIAGRAM_REQUEST_DISCLAIMER,
  isDiagramOrDrawRequest,
} from '../_shared/aiTutorVisuals.ts';
import { executeTutorRagGeneration } from './ragPipeline.ts';
import { handleEditTutorQuestion, parseTutorEditQuestionRequest, type EditableMessageRow } from './editHandlers.ts';
import { countMcqsInAssistantMessage } from '../_shared/aiTutorDirectMcq.ts';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const MSG_U1 = '22222222-2222-4222-8222-222222222222';
const MSG_A1 = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';

test('Shared request contract builds valid payloads and cleanly rejects obsolete regenerate_diagram action', () => {
  const askPayload = buildAskTutorRequest({
    conversationId: CONV_ID,
    question: 'Explain the working of a thermal power plant with a neat diagram.',
    marks: '10',
  });
  assert.deepEqual(validateTutorConversationRequest(askPayload), {
    ok: true,
    action: 'ask',
    conversationId: CONV_ID,
    messageId: null,
  });

  const editPayload = buildEditTutorQuestionRequest({
    conversationId: CONV_ID,
    messageId: MSG_U1,
    question: 'Explain hydroelectric power plant with a neat diagram.',
    marks: null,
  });
  assert.deepEqual(validateTutorConversationRequest(editPayload), {
    ok: true,
    action: 'edit_question',
    conversationId: CONV_ID,
    messageId: MSG_U1,
  });

  const quizPayload = buildGenerateTutorQuizRequest({
    conversationId: CONV_ID,
    topic: 'Operating Systems',
    questionCount: 10,
  });
  assert.deepEqual(validateTutorConversationRequest(quizPayload), {
    ok: true,
    action: 'generate_quiz',
    conversationId: CONV_ID,
    messageId: null,
  });

  // Removed regenerate_diagram action is rejected cleanly as invalid_action
  const obsoleteRegen = validateTutorConversationRequest({
    action: 'regenerate_diagram',
    conversation_id: CONV_ID,
    message_id: MSG_A1,
  });
  assert.equal(obsoleteRegen.ok, false);
  if (!obsoleteRegen.ok) assert.equal(obsoleteRegen.errorCategory, 'invalid_action');

  // Frontend guard blocks temporary / empty IDs before dispatch
  assert.throws(
    () => buildAskTutorRequest({ conversationId: 'temp-123', question: 'Hi', marks: null }),
    /Create or open a saved AI Tutor conversation/,
  );

  // Backend validator explicitly distinguishes invalid/missing fields
  const missingAction = validateTutorConversationRequest({ conversation_id: CONV_ID });
  assert.equal(missingAction.ok, false);
  if (!missingAction.ok) assert.equal(missingAction.errorCategory, 'missing_action');

  const missingConv = validateTutorConversationRequest({ action: 'ask' });
  assert.equal(missingConv.ok, false);
  if (!missingConv.ok) assert.equal(missingConv.errorCategory, 'missing_conversation_id');

  const badConv = validateTutorConversationRequest({ action: 'ask', conversation_id: 'temp-conv-id' });
  assert.equal(badConv.ok, false);
  if (!badConv.ok) assert.equal(badConv.errorCategory, 'invalid_conversation_id');
});

test('All 10 mandatory manual-diagram & ordinary-tutor scenarios pass without automatic diagram generation', async () => {
  // Verify exact intent classification distinction across all 10 scenarios
  assert.equal(classifyDiagramRequest('Explain the working of a thermal power plant.'), 'none');
  assert.equal(classifyDiagramRequest('Explain the working of a thermal power plant with a neat labelled diagram.'), 'explain_and_draw');
  assert.equal(classifyDiagramRequest('Draw only a block diagram of a computer.'), 'draw_only');
  assert.equal(classifyDiagramRequest('Explain the OSI model with a diagram.'), 'explain_and_draw');
  assert.equal(classifyDiagramRequest('What is a flowchart?'), 'none');
  assert.equal(classifyDiagramRequest('Generate 10 MCQs on operating systems.'), 'none');
  assert.equal(classifyDiagramRequest('Explain the working of a transformer with a neat diagram.'), 'explain_and_draw');
  assert.equal(classifyDiagramRequest('Draw a flowchart to find the largest of three numbers.'), 'explain_and_draw');
  assert.equal(classifyDiagramRequest('Explain the working of a transformer with a diagram based on the uploaded PDF.'), 'explain_and_draw');
  assert.equal(classifyDiagramRequest('Hello.'), 'none');

  assert.equal(isDiagramOrDrawRequest('What is a flowchart?'), false);
  assert.equal(isDiagramOrDrawRequest('Draw only a labelled diagram of a transformer.'), true);
  assert.equal(classifyDiagramRequest('Give me only a flowchart.'), 'draw_only');
  assert.equal(classifyDiagramRequest('I need only the block diagram.'), 'draw_only');

  // Helper verifying zero diagram-generation calls occur per run
  const runScenario = async (input: {
    question: string;
    hasPdf?: boolean;
    pages?: Array<{ page_number: number; content: string }>;
    mockResponse: Record<string, unknown>;
    assertPrompt: (prompt: string) => void;
  }) => {
    let providerCalls = 0;
    const res = await executeTutorRagGeneration({
      documentId: input.hasPdf ? 'doc-1' : null,
      question: input.question,
      marks: 10,
      expertise: 'intermediate',
      hasPdf: Boolean(input.hasPdf),
      documentStatus: input.hasPdf ? 'ready' : null,
      priorMessages: [],
      pages: input.pages || [],
      visuals: [],
      generateJson: async () => ({}),
      generateJsonWithSpec: async (spec) => {
        providerCalls += 1;
        assert.notEqual(spec.responseSchema?.name, 'strict_tutor_diagram', 'Must NEVER invoke diagram schema generation');
        assert.notEqual(spec.responseSchema?.name, 'tutor_diagram_plan', 'Must NEVER invoke diagram planning');
        input.assertPrompt(spec.renderedPrompt);
        return input.mockResponse;
      },
    });
    assert.equal(providerCalls, 1, `Expected single answer generation call for: ${input.question}`);
    return res;
  };

  // Scenario 1: Ordinary explanation (no diagram request) -> NO disclaimer or forced drawing section
  const s1 = await runScenario({
    question: 'Explain the working of a thermal power plant.',
    assertPrompt: (prompt) => {
      assert.doesNotMatch(prompt, /Manual Diagram Guidance/);
      assert.doesNotMatch(prompt, /How to Draw the Diagram/);
    },
    mockResponse: {
      answer: '### Working of a Thermal Power Plant\n\nCoal heat boils water in a **Boiler**, expanding steam in a **Turbine** to drive a **Generator**.',
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s1.status, 'ok');
  if (s1.status === 'ok') {
    assert.equal(s1.structuredDiagram, null);
    assert.doesNotMatch(s1.answer, /cannot draw or generate a visual diagram directly/i);
  }

  // Scenario 2: Explanation + neat labelled diagram -> Disclaimer + complete explanation + ### How to Draw the Diagram
  const s2 = await runScenario({
    question: 'Explain the working of a thermal power plant with a neat labelled diagram.',
    assertPrompt: (prompt) => {
      assert.match(prompt, /Note: I cannot draw or generate a visual diagram directly/);
      assert.match(prompt, /### How to Draw the Diagram/);
    },
    mockResponse: {
      answer: [
        '### Working of a Thermal Power Plant',
        '',
        DIAGRAM_REQUEST_DISCLAIMER,
        '',
        '**Main Components & Working:**',
        '1. **Boiler & Furnace:** Coal combustion heats feedwater into high-pressure superheated steam.',
        '2. **Steam Turbine & Generator:** Steam expands through the turbine shaft to drive the generator, then feeds Step-Up Transformer and Switchyard.',
        '3. **Condenser & Cooling Tower:** Exhaust steam condenses in the condenser while cooling water removes rejected heat in a separate loop.',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw **Fuel + Air -> Combustion Furnace -> Boiler** on the upper left supplying steam rightward.',
        '2. Connect **Boiler -> Steam Turbine -> Condenser -> Feedwater Pump -> Feedwater Heater -> Boiler** in the main closed Rankine loop.',
        '3. Keep the **Electrical Path** (**Steam Turbine -> Generator -> Step-Up Transformer -> Switchyard -> Transmission Lines**) below the turbine and separate from the **Cooling-Water Loop** (**Cooling Tower -> Cooling Water Pump -> Condenser -> Cooling Tower**).',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s2.status, 'ok');
  if (s2.status === 'ok') {
    assert.equal(s2.structuredDiagram, null);
    assert.match(s2.answer, /Note: I cannot draw or generate a visual diagram directly/);
    assert.match(s2.answer, /### How to Draw the Diagram/);
    assert.doesNotMatch(s2.answer, /\[\[STRUCTURED_DIAGRAM/);
    const html2 = renderToStaticMarkup(React.createElement(AssistantMarkdown, { content: s2.answer }));
    assert.doesNotMatch(html2, /<svg[^>]*role="img"/);
    assert.match(html2, /How to Draw the Diagram/);
  }

  // Scenario 3: Draw ONLY block diagram of a computer -> DIAGRAM_ONLY_DISCLAIMER + components/labels/drawing steps
  const s3 = await runScenario({
    question: 'Draw only a block diagram of a computer.',
    assertPrompt: (prompt) => {
      assert.match(prompt, /I cannot generate a visual diagram directly, but I can provide the exact components/);
      assert.match(prompt, /### How to Draw the Diagram/);
    },
    mockResponse: {
      answer: [
        '### Computer Block Diagram Guide',
        '',
        DIAGRAM_ONLY_DISCLAIMER,
        '',
        '**Components & Labels:** Input Unit, Memory Unit, Control Unit (CU), Arithmetic Logic Unit (ALU), Output Unit.',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw **Input Unit** on the left pointing rightward into **Memory Unit**.',
        '2. Draw a large **CPU** enclosing **Control Unit** and **ALU**, with bidirectional data arrows to **Memory Unit** and dashed control arrows from **Control Unit** to Input, Memory, ALU, and Output.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s3.status, 'ok');
  if (s3.status === 'ok') {
    assert.equal(s3.structuredDiagram, null);
    assert.match(s3.answer, /I cannot generate a visual diagram directly, but I can provide the exact components/);
    assert.match(s3.answer, /### How to Draw the Diagram/);
  }

  // Scenario 4: OSI Model with a diagram
  const s4 = await runScenario({
    question: 'Explain the OSI model with a diagram.',
    assertPrompt: (prompt) => assert.match(prompt, /### How to Draw the Diagram/),
    mockResponse: {
      answer: [
        '### OSI Reference Model',
        '',
        'The 7-layer OSI model spans Application (L7) down to Physical (L1).',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Stack 7 horizontal rectangles vertically from **Layer 7: Application** at the top down to **Layer 1: Physical** at the bottom with adjacent bidirectional interface arrows.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s4.status, 'ok');
  if (s4.status === 'ok') {
    // Disclaimer is automatically guaranteed even if the model omitted it verbatim!
    assert.match(s4.answer, /Note: I cannot draw or generate a visual diagram directly/);
    assert.match(s4.answer, /### How to Draw the Diagram/);
  }

  // Scenario 5: "What is a flowchart?" -> NO disclaimer
  const s5 = await runScenario({
    question: 'What is a flowchart?',
    assertPrompt: (prompt) => {
      assert.doesNotMatch(prompt, /cannot draw or generate a visual diagram directly/i);
    },
    mockResponse: {
      answer: 'A **flowchart** is a graphical representation of an algorithm using standard symbols (ovals for Start/End, parallelograms for I/O, rectangles for Process, and diamonds for Decisions).',
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s5.status, 'ok');
  if (s5.status === 'ok') {
    assert.doesNotMatch(s5.answer, /cannot draw or generate a visual diagram directly/i);
  }

  // Scenario 6: "Generate 10 MCQs on operating systems." -> Direct MCQ generation without diagram disclaimer
  const s6 = await runScenario({
    question: 'Generate 10 MCQs on operating systems.',
    assertPrompt: (prompt) => {
      assert.match(prompt, /Generate exactly 10/);
      assert.doesNotMatch(prompt, /cannot draw or generate a visual diagram directly/i);
    },
    mockResponse: {
      questions: Array.from({ length: 10 }, (_, idx) => ({
        question: `OS conceptual question ${idx + 1}?`,
        options: ['Scheduling', 'Paging', 'Deadlock', 'Spooling'],
        correct_index: idx % 4,
        explanation: 'Step-by-step operating systems explanation confirming the valid mechanism.',
        source_pages: [],
      })),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s6.status, 'ok');
  if (s6.status === 'ok') {
    assert.equal(s6.structuredDiagram, null);
    assert.doesNotMatch(s6.answer, /cannot draw or generate a visual diagram/i);
    assert.match(s6.answer, /\*\*10\. Question\*\*/);
    assert.match(s6.answer, /OS conceptual question 10\?/);
  }

  // Scenario 7: Transformer with neat diagram (and strips stray ASCII diagram cleanly)
  const s7 = await runScenario({
    question: 'Explain the working of a transformer with a neat diagram.',
    assertPrompt: (prompt) => assert.match(prompt, /### How to Draw the Diagram/),
    mockResponse: {
      answer: [
        '### Working Principle of a Transformer',
        '',
        '```text',
        '+---------+     +---------+',
        '| Primary | --> |  Core   |',
        '+---------+     +---------+',
        '```',
        '',
        'Based on **Faraday’s Law of Mutual Induction**, AC in the primary winding produces alternating flux in the laminated iron core, inducing EMF in the secondary winding.',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw a rectangular laminated **Magnetic Core** in the center.',
        '2. Sketch **Primary Winding** coils on the left limb connected to **AC Supply**, and **Secondary Winding** coils on the right limb connected to **Load**, with dashed magnetic flux lines circulating around the core.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s7.status, 'ok');
  if (s7.status === 'ok') {
    assert.equal(s7.structuredDiagram, null);
    assert.match(s7.answer, /Note: I cannot draw or generate a visual diagram directly/);
    assert.doesNotMatch(s7.answer, /\+[-]+\+/);
    assert.match(s7.answer, /### How to Draw the Diagram/);
  }

  // Scenario 8: Flowchart to find largest of three numbers
  const s8 = await runScenario({
    question: 'Draw a flowchart to find the largest of three numbers.',
    assertPrompt: (prompt) => assert.match(prompt, /### How to Draw the Diagram/),
    mockResponse: {
      answer: [
        '### Algorithm & Flowchart: Largest of Three Numbers',
        '',
        DIAGRAM_REQUEST_DISCLAIMER,
        '',
        '**Step-by-Step Logic:** Compare A with B first, then compare the greater value with C.',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw oval **Start** at the top -> parallelogram **Read A, B, C**.',
        '2. Draw diamond **Is A > B?**: label left/down branch **Yes** leading to diamond **Is A > C?**, and right branch **No** leading to diamond **Is B > C?**.',
        '3. Label Yes/No branches to **Print A/B/C** parallelograms and converge all branches into oval **End**.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    },
  });
  assert.equal(s8.status, 'ok');
  if (s8.status === 'ok') {
    assert.equal(s8.structuredDiagram, null);
    assert.match(s8.answer, /Note: I cannot draw or generate a visual diagram directly/);
    assert.match(s8.answer, /### How to Draw the Diagram/);
  }

  // Scenario 9: Question based on an uploaded PDF requesting a diagram -> PDF citations preserved, ZERO visual diagram generated, disclaimer + drawing instructions shown
  const s9 = await runScenario({
    question: 'Explain the working of a transformer with a neat diagram based on the uploaded PDF.',
    hasPdf: true,
    pages: [
      {
        page_number: 4,
        content: 'A single-phase transformer transfers electrical energy via mutual induction across a laminated iron core linking Primary Winding and Secondary Winding.',
      },
    ],
    assertPrompt: (prompt) => {
      assert.match(prompt, /Cite only supplied page numbers: 4/);
      assert.match(prompt, /Note: I cannot draw or generate a visual diagram directly/);
      assert.doesNotMatch(prompt, /Retrieved PDF Diagrams/);
    },
    mockResponse: {
      answer: [
        '### Single-Phase Transformer',
        '',
        DIAGRAM_REQUEST_DISCLAIMER,
        '',
        'A single-phase transformer transfers AC power between **Primary Winding** and **Secondary Winding** via mutual induction inside a **Laminated Iron Core** (p4).',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw the rectangular **Laminated Iron Core** (p4).',
        '2. Wind primary turns on the left connected to AC input and secondary turns on the right connected to load, labeling circulating magnetic flux.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [4],
      claims: [
        {
          statement: 'Transformer transfers AC power via mutual induction inside a laminated iron core (p4).',
          chunk_ids: ['c1'],
          source_pages: [4],
        },
      ],
      selected_visual_ids: [],
    },
  });
  assert.equal(s9.status, 'ok');
  if (s9.status === 'ok') {
    assert.equal(s9.structuredDiagram, null);
    assert.deepEqual(s9.sourceVisuals, []);
    assert.deepEqual(s9.sourcePages, [4]);
    assert.ok(s9.sourceCitations.length >= 1);
    assert.match(s9.answer, /Note: I cannot draw or generate a visual diagram directly/);
    assert.match(s9.answer, /### How to Draw the Diagram/);
  }

  // Scenario 10: Greeting ("Hello.") -> handled directly with greeting intent and NO diagram disclaimer
  const helloIntent = classifyTutorMessageIntent('Hello.', {
    studentFirstName: 'Aarav',
    priorMessages: [],
  });
  assert.equal(helloIntent.kind, 'greeting');
  assert.doesNotMatch(helloIntent.reply || '', /cannot draw or generate a visual diagram/i);
});

test('Edit Question and Go to Answer continue working cleanly without diagram generation', async () => {
  let rows: EditableMessageRow[] = [
    {
      id: MSG_U1,
      conversation_id: CONV_ID,
      user_id: USER_ID,
      role: 'user',
      content: 'Explain thermal power plant.',
      source_pages: [],
      marks_requested: null,
      created_at: '2026-12-07T10:00:00.000Z',
    },
    {
      id: MSG_A1,
      conversation_id: CONV_ID,
      user_id: USER_ID,
      role: 'assistant',
      content: 'Boiler heats water into steam.',
      source_pages: [],
      marks_requested: null,
      created_at: '2026-12-07T10:00:01.000Z',
    },
  ];

  // Go to Answer navigation finds the reloaded message by stable ID
  const paired = findPairedAssistantMessage(rows, MSG_U1);
  assert.equal(paired?.id, MSG_A1);
  assert.equal(findLatestAssistantMessage(rows)?.id, MSG_A1);
  let scrolledTo = '';
  const navigated = scrollToTutorAnswerById(MSG_A1, {
    doc: {
      getElementById(id) {
        scrolledTo = id;
        return { scrollIntoView() {}, focus() {} } as unknown as HTMLElement;
      },
    },
  });
  assert.equal(navigated, true);
  assert.equal(scrolledTo, `tutor-answer-${MSG_A1}`);

  // Edit Question + Regenerate Answer replaces reply cleanly without structured_diagram
  const edited = await handleEditTutorQuestion(
    {
      conversationId: CONV_ID,
      messageId: MSG_U1,
      editedQuestion: 'Draw block diagram of a computer.',
      marksRequested: null,
      userId: USER_ID,
    },
    {
      findTargetMessage: async () => ({ message: rows[0] }),
      loadPriorMessages: async () => ({ messages: [] }),
      generateReply: async () => ({
        answer: `${DIAGRAM_REQUEST_DISCLAIMER}\n\nCPU coordinates Memory, ALU, Control Unit, Input Unit, and Output Unit.\n\n### How to Draw the Diagram\n\n1. Draw Input Unit -> Memory Unit <-> CPU -> Output Unit.`,
        sourcePages: [],
        sourceVisuals: [],
      }),
      deleteMessagesAfter: async (_c, _u, after) => {
        rows = rows.filter((m) => Date.parse(m.created_at) <= Date.parse(after));
        return {};
      },
      updateEditedUserMessage: async (_m, _c, _u, content) => {
        rows[0].content = content;
        return {};
      },
      insertAssistantReply: async (row) => {
        rows.push(row);
        return {};
      },
      touchConversation: async () => {},
    },
  );
  assert.equal('error' in edited, false);
  if (!('error' in edited)) {
    assert.equal(edited.body.edited_message.content, 'Draw block diagram of a computer.');
    assert.match(edited.body.regenerated_reply.content, /How to Draw the Diagram/);
    assert.doesNotMatch(edited.body.regenerated_reply.content, /\[\[STRUCTURED_DIAGRAM/);
  }
});

test('Conditional intent flow executes exact backend MCQ counts, Auto marks, PDF RAG grounding, and edit preservation', async () => {
  // 1. Contract accepts explicit intent & mcq_count while clearing marks on MCQ payloads
  const mcqAsk = buildAskTutorRequest({
    conversationId: CONV_ID,
    question: 'What is DBMS?',
    marks: '5',
    intent: 'mcq',
    mcqCount: 10,
  });
  assert.equal(mcqAsk.intent, 'mcq');
  assert.equal(mcqAsk.mcq_count, 10);
  assert.equal(mcqAsk.marks, null);
  assert.equal(validateTutorConversationRequest(mcqAsk).ok, true);

  // Contract rejects invalid intent & invalid mcq_count cleanly
  const badIntent = validateTutorConversationRequest({ ...mcqAsk, intent: 'invalid' });
  assert.equal(badIntent.ok, false);
  if (!badIntent.ok) assert.equal(badIntent.errorCategory, 'invalid_intent');

  const badCount = validateTutorConversationRequest({ ...mcqAsk, mcq_count: 0 });
  assert.equal(badCount.ok, false);
  if (!badCount.ok) assert.equal(badCount.errorCategory, 'invalid_mcq_count');

  // 2. Backend generates exact 10 MCQs when student chose MCQ -> 10 on open question "What is DBMS?"
  const ambiguousTurnedMcq = await executeTutorRagGeneration({
    question: 'What is DBMS?',
    marks: null,
    intentOverride: 'mcq',
    mcqCountOverride: 10,
    expertise: 'intermediate',
    hasPdf: false,
    priorMessages: [],
    pages: [],
    generateJson: async (prompt) => {
      assert.match(prompt, /Generate exactly 10 distinct, non-duplicate multiple-choice questions/);
      assert.doesNotMatch(prompt, /Requested answer length: 5 marks/);
      return {
        questions: Array.from({ length: 10 }, (_, idx) => ({
          question: `Which DBMS property verifies rule ${idx + 1} accurately?`,
          options: [`Atomicity ${idx}`, `Normalization ${idx}`, `Indexing ${idx}`, `Locking ${idx}`],
          correct_index: idx % 4,
          explanation: `Step 1: Inspect database rule ${idx + 1}. Step 2: Match the valid property accurately.`,
          source_pages: [],
        })),
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [],
      };
    },
  });
  assert.equal(ambiguousTurnedMcq.status, 'ok');
  if (ambiguousTurnedMcq.status === 'ok') {
    assert.equal(countMcqsInAssistantMessage(ambiguousTurnedMcq.answer), 10);
    assert.match(ambiguousTurnedMcq.answer, /\*\*10\. Question\*\*/);
  }

  // 3. Auto explanation omits marks-based limit/label cleanly
  const autoExplanation = await executeTutorRagGeneration({
    question: 'Explain the working of a thermal power plant.',
    marks: null,
    intentOverride: 'explanation',
    expertise: 'intermediate',
    hasPdf: false,
    priorMessages: [],
    pages: [],
    generateJson: async (prompt) => {
      assert.match(prompt, /without mentioning marks or exam-mark (?:padding|caps)/);
      return {
        answer: '### Working of a Thermal Power Plant\n\nFuel combustion produces steam in a boiler to drive a turbine.',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [],
      };
    },
  });
  assert.equal(autoExplanation.status, 'ok');

  // 4. Scenario 11: PDF-based MCQ with explicit count generates grounded MCQs citing exact PDF pages
  const pdfMcq = await executeTutorRagGeneration({
    documentId: 'doc-dbms-pdf',
    question: 'Generate 6 MCQs on DBMS normalization from this PDF.',
    marks: null,
    intentOverride: 'mcq',
    mcqCountOverride: 6,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: [
      {
        page_number: 4,
        content: 'Database normalization decomposes relations into 1NF, 2NF, 3NF, and BCNF to remove anomalies.',
      },
      {
        page_number: 5,
        content: 'Second Normal Form (2NF) removes partial dependencies while 3NF eliminates transitive dependencies.',
      },
    ],
    generateJson: async (prompt) => {
      assert.match(prompt, /Generate exactly 6 distinct/);
      assert.match(prompt, /\[PDF page 4\]/);
      return {
        questions: Array.from({ length: 6 }, (_, idx) => ({
          question: `According to the normalization notes, which rule applies in stage ${idx + 1}?`,
          options: [`1NF check ${idx}`, `2NF partial removal ${idx}`, `3NF transitive check ${idx}`, `BCNF check ${idx}`],
          correct_index: idx % 4,
          explanation: `Normalization in the uploaded notes defines 2NF for partial dependencies and 3NF for transitive dependencies (p5).`,
          source_pages: [4, 5],
        })),
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [4, 5],
      };
    },
  });
  assert.equal(pdfMcq.status, 'ok');
  if (pdfMcq.status === 'ok') {
    assert.equal(countMcqsInAssistantMessage(pdfMcq.answer), 6);
    assert.ok(pdfMcq.sourcePages.includes(4) || pdfMcq.sourcePages.includes(5));
  }

  // 5. Scenario 13: Edit request validator parses MCQ edits cleanly without requiring marks
  const parsedMcqEdit = parseTutorEditQuestionRequest({
    action: 'edit_question',
    conversation_id: CONV_ID,
    message_id: MSG_U1,
    question: 'What is Operating System?',
    marks: null,
    intent: 'mcq',
    mcq_count: 10,
  });
  assert.deepEqual(parsedMcqEdit, {
    conversationId: CONV_ID,
    messageId: MSG_U1,
    question: 'What is Operating System?',
    marks: null,
    intent: 'mcq',
    mcqCount: 10,
  });
});
