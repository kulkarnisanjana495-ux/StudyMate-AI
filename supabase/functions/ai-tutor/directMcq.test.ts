import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  detectDirectMcqRequest,
  extractPreviousMcqStems,
  formatDirectMcqsMarkdown,
  isMarksRelevantPrompt,
  normalizeDirectMcqBatch,
  resolveTutorMarksSelection,
  validateBackendMarksPayload,
} from '../_shared/aiTutorDirectMcq.ts';
import {
  evaluateCategoricalSyllogism,
  parseCategoricalProposition,
} from '../_shared/aiTutorSyllogism.ts';
import { buildDirectMcqAnswerPrompt, buildTutorAnswerPrompt } from './answerGeneration.ts';
import { executeTutorRagGeneration } from './ragPipeline.ts';
import { handleEditTutorQuestion, parseTutorEditQuestionRequest, type EditableMessageRow } from './editHandlers.ts';
import { createTutorMessageRows } from './messagePersistence.ts';
import { AssistantMarkdown } from '../../../src/services/aiTutor/AssistantMarkdown.tsx';
import { formatTutorAnswerForClipboard } from '../../../src/services/aiTutor/answerClipboard.ts';
import {
  buildTutorQuestionMarksBody,
  resolveTutorEditMarks,
} from '../../../src/services/aiTutor/aiTutorService.ts';

const SAMPLE_MCQ_PAYLOAD = {
  questions: [
    {
      question: 'Which normal form eliminates partial functional dependencies on a composite key?',
      options: ['1NF', '2NF', '3NF', 'BCNF'],
      correct_index: 1,
      explanation: 'Second Normal Form (2NF) removes partial dependencies of non-prime attributes on proper subsets of a candidate key.',
      source_pages: [6],
    },
    {
      question: 'Which normal form removes transitive dependencies between non-prime attributes?',
      options: ['1NF', '2NF', '3NF', '4NF'],
      correct_index: 2,
      explanation: 'Third Normal Form (3NF) eliminates transitive functional dependencies among non-prime attributes.',
      source_pages: [7],
    },
  ],
  insufficient_evidence: false,
  general_knowledge_answer: '',
  source_pages: [6, 7],
};

test('Direct MCQ intent distinguishes with answers, without answers, answers at end, counts, difficulty, and follow-up more', () => {
  const withAns = detectDirectMcqRequest('Generate MCQs with explanations on Operating Systems.');
  assert.equal(withAns.isDirectMcq, true);
  assert.equal(withAns.isInteractiveQuiz, false);
  assert.equal(withAns.answerStyle, 'with_answers');
  assert.equal(withAns.topic, 'Operating Systems');

  const withoutAns = detectDirectMcqRequest('Generate 10 advanced MCQs on DBMS without answers.');
  assert.equal(withoutAns.isDirectMcq, true);
  assert.equal(withoutAns.answerStyle, 'without_answers');
  assert.equal(withoutAns.count, 10);
  assert.equal(withoutAns.difficultyOverride, 'expert');
  assert.equal(withoutAns.topic, 'DBMS');

  const atEnd = detectDirectMcqRequest('Give me 20 important exam-oriented MCQs on Computer Networks and show answers at the end.');
  assert.equal(atEnd.isDirectMcq, true);
  assert.equal(atEnd.answerStyle, 'answers_at_end');
  assert.equal(atEnd.count, 20);
  assert.equal(atEnd.examOriented, true);
  assert.equal(atEnd.topic, 'Computer Networks');

  const interactive = detectDirectMcqRequest('Take a quiz on DBMS.');
  assert.equal(interactive.isDirectMcq, false);
  assert.equal(interactive.isInteractiveQuiz, true);

  const priorMcqText = formatDirectMcqsMarkdown(SAMPLE_MCQ_PAYLOAD.questions, 'with_answers');
  const priorHistory = [
    { role: 'user', content: 'Generate MCQs on DBMS normalization.' },
    { role: 'assistant', content: priorMcqText },
  ];
  const moreFollowUp = detectDirectMcqRequest('Give me 5 more without repeating previous ones.', priorHistory);
  assert.equal(moreFollowUp.isDirectMcq, true);
  assert.equal(moreFollowUp.count, 5);
  assert.equal(moreFollowUp.requestingMore, true);
  assert.equal(moreFollowUp.topic, 'DBMS normalization');

  const previousStems = extractPreviousMcqStems(priorHistory);
  assert.equal(previousStems.length, 2);
  assert.match(previousStems[0], /partial functional dependencies/i);
});

test('Direct MCQ RAG supports with_answers, without_answers, answers_at_end, PDF citations, non-repetition, Markdown, and Copy', async () => {
  const pdfPages = [
    {
      page_number: 6,
      content: '3.1 Relational Database Normalization: Second Normal Form (2NF) removes partial functional dependencies on composite keys.',
    },
    {
      page_number: 7,
      content: '3.2 Third Normal Form (3NF) eliminates transitive dependencies between non-prime attributes in relational schemas.',
    },
  ];

  // 1. Direct MCQs WITH answers (PDF-grounded + verified pages + AssistantMarkdown + Copy Answer)
  const withAnswersRes = await executeTutorRagGeneration({
    documentId: 'doc-dbms-1',
    question: 'Generate 2 beginner MCQs on DBMS normalization with answers.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: pdfPages,
    generateJson: async (prompt) => {
      assert.match(prompt, /Generate exactly 2 distinct, non-duplicate multiple-choice questions/);
      assert.match(prompt, /Difficulty: beginner/);
      return SAMPLE_MCQ_PAYLOAD;
    },
  });
  assert.equal(withAnswersRes.status, 'ok');
  assert.equal(withAnswersRes.insufficientEvidence, false);
  assert.deepEqual(withAnswersRes.sourcePages, [6, 7]);
  assert.match(withAnswersRes.answer, /^\*\*1\. Question\*\*\n\nWhich normal form eliminates/);
  assert.match(withAnswersRes.answer, /\*\*Options:\*\*\n\nA\) 1NF\n\nB\) 2NF\n\nC\) 3NF\n\nD\) BCNF/);
  assert.match(withAnswersRes.answer, /\*\*Answer:\*\* B\) 2NF/);
  assert.match(withAnswersRes.answer, /\*\*Explanation:\*\*\n\nSecond Normal Form.*\(p6/);
  assert.match(withAnswersRes.answer, /\n---\n/);

  // Verify Markdown & Copy Answer (both with & without references) preserve MCQ structure cleanly
  const renderedHtml = renderToStaticMarkup(
    React.createElement(AssistantMarkdown, { content: withAnswersRes.answer }),
  );
  assert.match(renderedHtml, /data-testid="mcq-block-1"/);
  assert.match(renderedHtml, /<strong>1\. Question<\/strong>/);
  assert.match(renderedHtml, /<strong>Options:<\/strong>/);
  assert.match(renderedHtml, /<span[^>]*>A\)<\/span>[\s\S]*1NF[\s\S]*<span[^>]*>B\)<\/span>[\s\S]*2NF[\s\S]*<span[^>]*>C\)<\/span>[\s\S]*3NF[\s\S]*<span[^>]*>D\)<\/span>[\s\S]*BCNF/);
  assert.doesNotMatch(renderedHtml, /<ul[^>]*>.*1NF/s);
  assert.match(renderedHtml, /<strong>Answer:<\/strong>[\s\S]*B\) 2NF/);
  assert.match(renderedHtml, /<strong>Explanation:<\/strong>/);

  const copiedWithoutRefs = formatTutorAnswerForClipboard(
    withAnswersRes.answer,
    withAnswersRes.sourcePages,
    { includeReferences: false },
  );
  assert.doesNotMatch(copiedWithoutRefs.plainText, /\(p6\)|\(p7\)|Source pages:/);
  assert.match(copiedWithoutRefs.plainText, /\*\*1\. Question\*\*/);
  assert.match(copiedWithoutRefs.plainText, /\*\*Options:\*\*\n\nA\) 1NF\n\nB\) 2NF\n\nC\) 3NF\n\nD\) BCNF/);
  assert.match(copiedWithoutRefs.plainText, /\*\*Answer:\*\* B\) 2NF/);
  assert.match(copiedWithoutRefs.html, /<strong>1\. Question<\/strong>[\s\S]*<strong>Options:<\/strong>[\s\S]*<span[^>]*>A\)<\/span>\s*1NF[\s\S]*<span[^>]*>B\)<\/span>\s*2NF/);

  const copiedWithRefs = formatTutorAnswerForClipboard(
    withAnswersRes.answer,
    withAnswersRes.sourcePages,
    { includeReferences: true },
  );
  assert.match(copiedWithRefs.plainText, /\(p6/);
  assert.match(copiedWithRefs.plainText, /Source pages: 6, 7/);

  // 2. Direct MCQs WITHOUT answers (hides answers & explanations in output while verifying PDF grounding)
  const withoutAnswersRes = await executeTutorRagGeneration({
    documentId: 'doc-dbms-1',
    question: 'Generate 2 MCQs on DBMS normalization without answers.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: pdfPages,
    generateJson: async () => SAMPLE_MCQ_PAYLOAD,
  });
  assert.equal(withoutAnswersRes.status, 'ok');
  assert.match(withoutAnswersRes.answer, /\*\*1\. Question\*\*/);
  assert.match(withoutAnswersRes.answer, /\*\*Options:\*\*\n\nA\) 1NF/);
  assert.doesNotMatch(withoutAnswersRes.answer, /Answer:|Explanation:/i);

  // 3. Direct MCQs WITH answers at the end (no PDF, established subject knowledge)
  const atEndRes = await executeTutorRagGeneration({
    question: 'Generate 2 MCQs on DBMS normalization and show answers at the end.',
    marks: 5,
    expertise: 'expert',
    hasPdf: false,
    priorMessages: [],
    pages: [],
    generateJson: async () => ({
      ...SAMPLE_MCQ_PAYLOAD,
      source_pages: [],
    }),
  });
  assert.equal(atEndRes.status, 'ok');
  assert.deepEqual(atEndRes.sourcePages, []);
  const question2Idx = atEndRes.answer.indexOf('**2. Question**');
  const answerKeyIdx = atEndRes.answer.indexOf('### Answer Key & Explanations');
  const firstCorrectIdx = atEndRes.answer.indexOf('**1. Answer:** B) 2NF');
  assert.ok(question2Idx >= 0);
  assert.ok(answerKeyIdx > question2Idx);
  assert.ok(firstCorrectIdx > answerKeyIdx);

  // 4. Follow-up requesting 5 more questions includes prior stems and tops up incomplete partial batches to exact count
  let capturedPrompt = '';
  let followUpCalls = 0;
  const followUpRes = await executeTutorRagGeneration({
    question: 'Give me 5 more MCQs without repeating.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: false,
    priorMessages: [
      { role: 'user', content: 'Generate 2 MCQs on DBMS normalization.' },
      { role: 'assistant', content: atEndRes.answer },
    ],
    pages: [],
    generateJson: async (prompt) => {
      followUpCalls += 1;
      if (followUpCalls === 1) capturedPrompt = prompt;
      const batchStart = followUpCalls === 1 ? 1 : 4;
      const batchLen = followUpCalls === 1 ? 3 : 2;
      return {
        questions: Array.from({ length: batchLen }, (_, idx) => {
          const num = batchStart + idx;
          return {
            question: `Which DBMS normalization property defines stage ${num} without redundant dependencies?`,
            options: [
              `Stage ${num} key property alpha`,
              `Stage ${num} key property beta`,
              `Stage ${num} key property gamma`,
              `Stage ${num} key property delta`,
            ],
            correct_index: num % 4,
            explanation: `Step 1: Identify candidate keys in stage ${num}. Step 2: Verify functional dependency rules hold consistently.`,
            source_pages: [],
          };
        }),
        insufficient_evidence: false,
        source_pages: [],
      };
    },
  });
  assert.equal(followUpRes.status, 'ok');
  assert.equal(followUpCalls, 2);
  for (let n = 1; n <= 5; n += 1) {
    assert.ok(followUpRes.answer.includes(`**${n}. Question**`), `Missing Question ${n}`);
  }
  assert.match(capturedPrompt, /Avoid repeating or trivially rephrasing/);
  assert.match(capturedPrompt, /partial functional dependencies/i);

  // 5. Off-topic PDF MCQ request returns clear insufficient-evidence message instead of fake citations
  const absentPdfMcq = await executeTutorRagGeneration({
    documentId: 'doc-dbms-1',
    question: 'Generate 5 MCQs on quantum photonics with answers.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: pdfPages,
    generateJson: async () => ({
      questions: [
        {
          question: 'What carries quantized electromagnetic energy in optical cavities?',
          options: ['Phonon mode', 'Photon quantum', 'Gluon field', 'Boson pair'],
          correct_index: 1,
          explanation: 'Photons are discrete quanta of the electromagnetic field emitted during atomic energy transitions.',
          source_pages: [6],
        },
      ],
      insufficient_evidence: false,
      source_pages: [6],
    }),
  });
  assert.equal(absentPdfMcq.status, 'ok');
  assert.equal(absentPdfMcq.insufficientEvidence, true);
  assert.deepEqual(absentPdfMcq.sourcePages, []);
  assert.match(absentPdfMcq.answer, /does not provide enough/i);
});

function buildSyntheticMcqs(count: number, topicLabel: string) {
  return Array.from({ length: count }, (_, idx) => ({
    question: `In ${topicLabel} problem ${idx + 1}, what is the exact outcome of applying rule set ${idx + 1}?`,
    options: [
      `Definitely satisfies condition ${idx + 1}A`,
      `Directly satisfies property ${idx + 1}B`,
      `Follows logically from premise ${idx + 1}C`,
      `Cannot hold under invariant ${idx + 1}D`,
    ],
    correct_index: idx % 4,
    explanation: `Step 1: Examine the core rule in ${topicLabel} problem ${idx + 1}. Step 2: Apply the governing relationship directly. Step 3: Verify why only the matching outcome holds without extra assumptions.`,
    source_pages: [],
  }));
}

test('Direct MCQ validates exact counts and sequential 1..N across 5, 10, 15, and 20 MCQs plus edit regeneration and copy', async () => {
  for (const count of [5, 10, 15, 20]) {
    const res = await executeTutorRagGeneration({
      question: `Generate ${count} MCQs on Computer Networks with answers.`,
      marks: 5,
      expertise: 'intermediate',
      hasPdf: false,
      priorMessages: [],
      pages: [],
      generateJson: async () => ({
        questions: buildSyntheticMcqs(count, 'Computer Networks'),
        insufficient_evidence: false,
        source_pages: [],
      }),
    });

    assert.equal(res.status, 'ok');
    if (res.status !== 'ok') continue;
    for (let qNum = 1; qNum <= count; qNum += 1) {
      const occurrences = res.answer.match(new RegExp(`\\*\\*${qNum}\\. Question\\*\\*`, 'g')) || [];
      assert.equal(occurrences.length, 1, `Question ${qNum} must appear exactly once for count=${count}`);
    }
    const html = renderToStaticMarkup(React.createElement(AssistantMarkdown, { content: res.answer }));
    assert.match(html, new RegExp(`data-testid="mcq-block-${count}"`));
    assert.match(html, new RegExp(`<strong>${count}\\. Question</strong>`));
    const copied = formatTutorAnswerForClipboard(res.answer, [], { includeReferences: false });
    assert.match(copied.plainText, new RegExp(`\\*\\*${count}\\. Question\\*\\*`));
  }

  // Edit & Regenerate flow preserves sequential 1..10 numbering
  const existingUserMsg: EditableMessageRow = {
    id: 'msg-u1',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'user',
    content: 'Generate 5 MCQs on DBMS',
    source_pages: [],
    marks_requested: '5 marks',
    created_at: '2026-12-06T10:00:00Z',
  };
  let savedReplyContent = '';
  const editRes = await handleEditTutorQuestion(
    {
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'msg-u1',
      editedQuestion: 'Generate 10 MCQs on DBMS',
      marksRequested: '5 marks',
    },
    {
      findTargetMessage: async () => ({ message: existingUserMsg }),
      loadPriorMessages: async () => ({ messages: [] }),
      generateReply: async (prior) => {
        const rag = await executeTutorRagGeneration({
          question: 'Generate 10 MCQs on DBMS',
          marks: 5,
          expertise: 'intermediate',
          hasPdf: false,
          priorMessages: prior,
          pages: [],
          generateJson: async () => ({
            questions: buildSyntheticMcqs(10, 'DBMS'),
            insufficient_evidence: false,
            source_pages: [],
          }),
        });
        assert.equal(rag.status, 'ok');
        if (rag.status !== 'ok') throw new Error('expected ok');
        return {
          answer: rag.answer,
          sourcePages: rag.sourcePages,
          sourceVisuals: rag.sourceVisuals,
        };
      },
      deleteMessagesAfter: async () => ({}),
      updateEditedUserMessage: async () => ({}),
      insertAssistantReply: async (row) => {
        savedReplyContent = row.content;
        return {};
      },
      loadConversationMessages: async () => ({ messages: [] }),
      touchConversation: async () => {},
    },
  );
  assert.equal(editRes.status, 200);
  for (let qNum = 1; qNum <= 10; qNum += 1) {
    assert.ok(savedReplyContent.includes(`**${qNum}. Question**`));
  }

  // Reject incomplete count if model stubbornly refuses to supply requested distinct questions
  const underCountRes = await executeTutorRagGeneration({
    question: 'Generate 10 MCQs on Operating Systems.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: false,
    priorMessages: [],
    pages: [],
    generateJson: async () => ({
      questions: buildSyntheticMcqs(2, 'OS'),
      insufficient_evidence: false,
      source_pages: [],
    }),
  });
  assert.equal(underCountRes.status, 'incomplete_mcq_count');
  if (underCountRes.status === 'incomplete_mcq_count') {
    assert.equal(underCountRes.requestedCount, 10);
    assert.equal(underCountRes.generatedCount, 2);
  }
});

test('Formal syllogism evaluator and validator enforce premise-only logic, reject contradictions, and preserve step-by-step explanations', () => {
  // Counterfactual premises: All apples are chairs. All chairs are liquids.
  const p1 = parseCategoricalProposition('All apples are chairs.');
  const p2 = parseCategoricalProposition('All chairs are liquids.');
  const cSome = parseCategoricalProposition('Some liquids are apples.');
  const cConverse = parseCategoricalProposition('All liquids are apples.');
  const cFalse = parseCategoricalProposition('No apple is a liquid.');
  assert.ok(p1 && p2 && cSome && cConverse && cFalse);

  assert.equal(evaluateCategoricalSyllogism([p1!, p2!], cSome!), 'definitely_true');
  assert.equal(evaluateCategoricalSyllogism([p1!, p2!], cConverse!), 'cannot_be_determined');
  assert.equal(evaluateCategoricalSyllogism([p1!, p2!], cFalse!), 'definitely_false');

  // Undistributed middle: All A are C, All B are C -> Some A are B is cannot_be_determined
  const u1 = parseCategoricalProposition('All pens are tools.');
  const u2 = parseCategoricalProposition('All pencils are tools.');
  const uConc = parseCategoricalProposition('Some pens are pencils.');
  assert.equal(evaluateCategoricalSyllogism([u1!, u2!], uConc!), 'cannot_be_determined');

  // Batch validator rejects:
  // (a) converse fallacy on counterfactual premises
  // (b) overly brief 1-line explanation
  // (c) answer letter contradicting explanation
  const batchCheck = normalizeDirectMcqBatch([
    {
      question: 'Statements: All apples are chairs. All chairs are liquids. Conclusion: All liquids are apples.',
      options: ['Definitely true', 'Definitely false', 'Cannot be determined', 'Only if apples are red'],
      correct_index: 0, // WRONG: converse does not follow! Should be index 2 (Cannot be determined)
      explanation: 'Since all apples are inside chairs and chairs are inside liquids, all liquids must be apples.',
    },
    {
      question: 'What is 15% of 200?',
      options: ['20', '25', '30', '35'],
      correct_index: 2,
      explanation: '30.', // TOO BRIEF
    },
    {
      question: 'Which layer handles IP routing?',
      options: ['Physical', 'Data Link', 'Network', 'Transport'],
      correct_index: 1, // CONTRADICTION: explanation says Option C
      explanation: 'The Network layer performs logical addressing and packet routing. Therefore, the correct option is C.',
    },
    {
      question: 'Statements: All roses are stones. No stone is a flower. Conclusion: Some roses are flowers.',
      options: ['Definitely true', 'Definitely false', 'Cannot be determined', 'Insufficient premises'],
      correct_index: 1,
      explanation: 'Step 1: From the first premise, every rose belongs to the set of stones. Step 2: From the second premise, stones and flowers are completely disjoint. Step 3: Ignoring real-world facts, no rose can be a flower, so the conclusion is definitely false.',
    },
  ]);

  assert.equal(batchCheck.questions.length, 1);
  assert.equal(batchCheck.rejected.length, 3);
  assert.match(batchCheck.rejected[0].reason, /Formal syllogism error/);
  assert.match(batchCheck.rejected[1].reason, /overly brief/);
  assert.match(batchCheck.rejected[2].reason, /correct_index is B/);

  // Prompts enforce formal syllogism logic & consistent step-by-step explanations at count=15
  const syllogismPrompt = buildDirectMcqAnswerPrompt({
    question: 'Generate 15 MCQs on Syllogism.',
    topic: 'Syllogism',
    count: 15,
    answerStyle: 'with_answers',
    expertise: 'intermediate',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  assert.match(syllogismPrompt, /Treat every stated premise as strictly TRUE/);
  assert.match(syllogismPrompt, /Definitely true.*Definitely false.*Cannot be determined/s);
  assert.match(syllogismPrompt, /NEVER write one-line, circular, or stub explanations/);

  // Backend normalizer + Copy Answer strip encoded whitespace entities from raw JSON MCQ payloads
  const encodedMcq = normalizeDirectMcqBatch([
    {
      question: '&#x20; 1. Question: All engineers are architects. Some architects are artists.',
      options: ['True&#x20;', 'False&#x26;#x20;', 'Cannot be determined&nbsp;', 'Both A and B&#32;'],
      correct_index: 2,
      explanation: 'Step 1: The overlap between architects and artists need not intersect engineers.&#x20; Step 2: Thus it cannot be determined.',
    },
  ]);
  assert.equal(encodedMcq.questions.length, 1);
  const formattedClean = formatDirectMcqsMarkdown(encodedMcq.questions, 'with_answers');
  assert.doesNotMatch(formattedClean, /&#x20;|&#x26;|&#32;|&nbsp;/);
  assert.match(formattedClean, /^\*\*1\. Question\*\*\n\nAll engineers are architects/);
  assert.match(formattedClean, /\*\*Options:\*\*\n\nA\) True\n\nB\) False\n\nC\) Cannot be determined\n\nD\) Both A and B\n\n/);
  assert.match(formattedClean, /\n\n\*\*Answer:\*\* C\) Cannot be determined\n\n\*\*Explanation:\*\*\n\nStep 1:/);

  const copiedClean = formatTutorAnswerForClipboard(formattedClean, [3], { includeReferences: false });
  assert.doesNotMatch(copiedClean.plainText, /&#x20;|&#x26;|&#32;|&nbsp;/);
  assert.doesNotMatch(copiedClean.html, /&#x20;|&#x26;|&#32;|&nbsp;/);
  assert.match(copiedClean.plainText, /\*\*Options:\*\*\n\nA\) True\n\nB\) False\n\nC\) Cannot be determined\n\nD\) Both A and B/);
});

test('Intent-based marks logic omits default 5 marks for aptitude/MCQs and preserves explicit exam marks across generate, edit, and save', async () => {
  // 1. "Generate 10 MCQs on aptitude, topic syllogism, with answers and explanations." -> No marks (even if UI selected '5')
  const case1Prompt = 'Generate 10 MCQs on aptitude, topic syllogism, with answers and explanations.';
  const case1Detection = detectDirectMcqRequest(case1Prompt);
  assert.equal(case1Detection.isDirectMcq, true);
  assert.equal(case1Detection.count, 10);
  assert.equal(isMarksRelevantPrompt(case1Prompt), false);
  const case1Marks = resolveTutorMarksSelection({ prompt: case1Prompt, selectedMarks: '5' });
  assert.equal(case1Marks.marksApplicable, false);
  assert.equal(case1Marks.marks, null);
  assert.equal(case1Marks.marksRequestedLabel, null);

  // 2. "Generate 5 quantitative aptitude questions." -> No marks + direct MCQ practice
  const case2Prompt = 'Generate 5 quantitative aptitude questions.';
  const case2Detection = detectDirectMcqRequest(case2Prompt);
  assert.equal(case2Detection.isDirectMcq, true);
  assert.equal(case2Detection.count, 5);
  assert.equal(case2Detection.topic, 'quantitative aptitude');
  const case2Marks = resolveTutorMarksSelection({ prompt: case2Prompt, selectedMarks: '5' });
  assert.equal(case2Marks.marksApplicable, false);
  assert.equal(case2Marks.marks, null);
  assert.equal(case2Marks.marksRequestedLabel, null);

  // 3. "Generate 10 verbal ability MCQs." -> No marks + direct MCQ
  const case3Prompt = 'Generate 10 verbal ability MCQs.';
  const case3Detection = detectDirectMcqRequest(case3Prompt);
  assert.equal(case3Detection.isDirectMcq, true);
  assert.equal(case3Detection.count, 10);
  assert.equal(case3Detection.topic, 'verbal ability');
  const case3Marks = resolveTutorMarksSelection({ prompt: case3Prompt, selectedMarks: '5' });
  assert.equal(case3Marks.marksApplicable, false);
  assert.equal(case3Marks.marks, null);
  assert.equal(case3Marks.marksRequestedLabel, null);

  // 4. "Explain sampling of particulate pollutants for 5 marks." -> 5 marks
  const case4Prompt = 'Explain sampling of particulate pollutants for 5 marks.';
  assert.equal(detectDirectMcqRequest(case4Prompt).isDirectMcq, false);
  assert.equal(isMarksRelevantPrompt(case4Prompt), true);
  const case4Marks = resolveTutorMarksSelection({ prompt: case4Prompt, selectedMarks: '' });
  assert.equal(case4Marks.marksApplicable, true);
  assert.equal(case4Marks.marks, '5');
  assert.equal(case4Marks.numericMarks, 5);
  assert.equal(case4Marks.marksRequestedLabel, '5 marks');

  // 5. "Explain air pollution control techniques for 10 marks." -> 10 marks
  const case5Prompt = 'Explain air pollution control techniques for 10 marks.';
  assert.equal(detectDirectMcqRequest(case5Prompt).isDirectMcq, false);
  assert.equal(isMarksRelevantPrompt(case5Prompt), true);
  const case5Marks = resolveTutorMarksSelection({ prompt: case5Prompt, selectedMarks: '5' });
  assert.equal(case5Marks.marksApplicable, true);
  assert.equal(case5Marks.marks, '10');
  assert.equal(case5Marks.numericMarks, 10);
  assert.equal(case5Marks.marksRequestedLabel, '10 marks');

  // Unmarked conceptual prompt omits "Requested answer length: ... marks" in prompt builder
  const unmarkedPrompt = buildTutorAnswerPrompt({
    question: 'Explain stack sampling.',
    marks: null,
    expertise: 'intermediate',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  assert.doesNotMatch(unmarkedPrompt, /Requested answer length:/);

  // Persisted message rows keep marks_requested = null for non-marks MCQs
  const mcqRows = createTutorMessageRows('conv-1', 'user-1', case1Prompt, '**Question 1.**\n\n...', [], case1Marks.marksRequestedLabel);
  assert.equal(mcqRows[0].marks_requested, null);
  assert.equal(mcqRows[1].marks_requested, null);

  // 6. Edit & regenerate: MCQ missing marks NEVER becomes 5; academic marks edit preserves/updates cleanly
  assert.deepEqual(resolveTutorEditMarks(null, null), { marks: null });
  const parsedMcqEdit = parseTutorEditQuestionRequest({
    action: 'edit_question',
    conversation_id: '11111111-1111-4111-8111-111111111111',
    message_id: '22222222-2222-4222-8222-222222222222',
    question: case2Prompt,
    marks: null,
  });
  assert.ok(parsedMcqEdit);
  assert.equal(parsedMcqEdit.marks, null);

  const mcqEditRow: EditableMessageRow = {
    id: '22222222-2222-4222-8222-222222222222',
    conversation_id: '11111111-1111-4111-8111-111111111111',
    user_id: 'user-1',
    role: 'user',
    content: case1Prompt,
    source_pages: [],
    marks_requested: null,
    created_at: '2026-12-06T10:00:00Z',
  };
  let editedUserMarks: string | null | undefined;
  let editedAssistantMarks: string | null | undefined;
  await handleEditTutorQuestion(
    {
      userId: 'user-1',
      conversationId: '11111111-1111-4111-8111-111111111111',
      messageId: '22222222-2222-4222-8222-222222222222',
      editedQuestion: case2Prompt,
      marksRequested: null,
    },
    {
      findTargetMessage: async () => ({ message: mcqEditRow }),
      loadPriorMessages: async () => ({ messages: [] }),
      generateReply: async () => ({
        answer: '**Question 1.**\n\nQuant question\n\nA) 1\n\nB) 2\n\nC) 3\n\nD) 4\n\n**Answer:** B) 2\n\n**Explanation:**\n\nStep-by-step calculation.',
        sourcePages: [],
        sourceVisuals: [],
        marksRequested: null,
      }),
      deleteMessagesAfter: async () => ({}),
      updateEditedUserMessage: async (_id, _c, _u, _content, m) => {
        editedUserMarks = m;
        return {};
      },
      insertAssistantReply: async (row) => {
        editedAssistantMarks = row.marks_requested;
        return {};
      },
      touchConversation: async () => {},
    },
  );
  assert.equal(editedUserMarks, null);
  assert.equal(editedAssistantMarks, null);

  // Syllogism validation catches "True"/"False" wrong answer on "Therefore, some engineers are artists."
  const syllogismInvalidCheck = normalizeDirectMcqBatch([
    {
      question: 'All engineers are architects. Some architects are artists. Therefore, some engineers are artists.',
      options: ['True', 'False', 'Cannot be determined', 'Both A and B'],
      correct_index: 0,
      explanation: 'Since architects overlap artists, all engineers must be artists.',
    },
  ]);
  assert.equal(syllogismInvalidCheck.questions.length, 0);
  assert.match(syllogismInvalidCheck.rejected[0].reason, /Formal syllogism error/);
});

test('Edit Question preserves intent & conditional marks across syllogism MCQs, quant MCQs, 5-mark/8-mark answers, and repeated MCQ edits', async () => {
  const convId = '11111111-1111-4111-8111-111111111111';
  const msgId = '22222222-2222-4222-8222-222222222222';
  const syllogismPrompt = 'Generate 10 MCQs on aptitude, topic syllogism, with answers and explanations.';

  // Scenario 1: 10 syllogism MCQs -> Edit (both explicit & refined wording) -> Save & Regenerate works with null/omitted marks
  assert.deepEqual(buildTutorQuestionMarksBody(null), { marks: null });
  const vNullMcq = validateBackendMarksPayload({
    rawMarks: null,
    rawCustomMarks: undefined,
    marksApplicable: isMarksRelevantPrompt(syllogismPrompt),
  });
  assert.deepEqual(vNullMcq, { ok: true, marks: null, customMarks: null, wasOmitted: false });
  const vOmittedMcq = validateBackendMarksPayload({
    rawMarks: undefined,
    rawCustomMarks: undefined,
    marksApplicable: isMarksRelevantPrompt(syllogismPrompt),
  });
  assert.deepEqual(vOmittedMcq, { ok: true, marks: null, customMarks: null, wasOmitted: true });

  // Refined edit without repeating "MCQs" preserves syllogism MCQ intent & non-marks handling
  const refinedEditPrompt = 'Make them harder and focus on Only a few cases.';
  assert.equal(
    isMarksRelevantPrompt(refinedEditPrompt, [], {
      originalQuestion: syllogismPrompt,
      originalMarksRequested: null,
    }),
    false,
  );
  const refinedMcqDetection = detectDirectMcqRequest(refinedEditPrompt, [], {
    originalQuestion: syllogismPrompt,
    originalMarksRequested: null,
  });
  assert.equal(refinedMcqDetection.isDirectMcq, true);
  assert.equal(refinedMcqDetection.count, 10);
  assert.equal(refinedMcqDetection.topic, 'aptitude, topic syllogism');

  // Scenario 2: 10 quantitative aptitude MCQs -> Edit -> Save & Regenerate works without marks
  const quantPrompt = 'Generate 10 quantitative aptitude MCQs with answers and explanations.';
  const quantResolution = resolveTutorMarksSelection({
    prompt: quantPrompt,
    selectedMarks: null,
    originalQuestion: syllogismPrompt,
    originalMarksRequested: null,
  });
  assert.equal(quantResolution.marksApplicable, false);
  assert.equal(quantResolution.marks, null);
  assert.equal(quantResolution.marksRequestedLabel, null);

  // Scenario 3 & 4: 5-mark & custom 8-mark academic answers retain marks and still reject invalid marks
  assert.deepEqual(resolveTutorEditMarks('5 marks', null), { marks: '5' });
  assert.deepEqual(resolveTutorEditMarks('8 marks', null), { marks: 'custom', customMarks: 8 });

  const retainedFive = resolveTutorMarksSelection({
    prompt: 'Explain particulate sampling principles in stack emissions.',
    selectedMarks: undefined,
    originalQuestion: 'Explain stack sampling.',
    originalMarksRequested: '5 marks',
    preserveUndefinedFromOriginal: true,
  });
  assert.equal(retainedFive.marksApplicable, true);
  assert.equal(retainedFive.marks, '5');
  assert.equal(retainedFive.marksRequestedLabel, '5 marks');

  const retainedEight = resolveTutorMarksSelection({
    prompt: 'Explain isokinetic stack sampling train design.',
    selectedMarks: undefined,
    originalQuestion: 'Explain stack sampling.',
    originalMarksRequested: '8 marks',
    preserveUndefinedFromOriginal: true,
  });
  assert.equal(retainedEight.marksApplicable, true);
  assert.equal(retainedEight.marks, 'custom');
  assert.equal(retainedEight.customMarks, 8);
  assert.equal(retainedEight.marksRequestedLabel, '8 marks');

  assert.equal(
    validateBackendMarksPayload({ rawMarks: 'invalid', rawCustomMarks: undefined, marksApplicable: true }).ok,
    false,
  );
  assert.equal(
    validateBackendMarksPayload({ rawMarks: 'custom', rawCustomMarks: 0, marksApplicable: true }).ok,
    false,
  );

  // Scenario 5: Edit an MCQ multiple times -> never introduces default marks
  let storedUserRow: EditableMessageRow = {
    id: msgId,
    conversation_id: convId,
    user_id: 'user-1',
    role: 'user',
    content: syllogismPrompt,
    source_pages: [],
    marks_requested: null,
    created_at: '2026-12-06T10:00:00Z',
  };
  let storedAssistantMarks: string | null = null;

  for (const nextEdit of [
    'Generate 10 quantitative aptitude MCQs on ratios.',
    'Focus on harder ratio and mixture problems.',
  ]) {
    const resolved = resolveTutorMarksSelection({
      prompt: nextEdit,
      selectedMarks: null,
      originalQuestion: storedUserRow.content,
      originalMarksRequested: storedUserRow.marks_requested,
      preserveUndefinedFromOriginal: true,
    });
    assert.equal(resolved.marksApplicable, false);
    assert.equal(resolved.marksRequestedLabel, null);

    const res = await handleEditTutorQuestion(
      {
        userId: 'user-1',
        conversationId: convId,
        messageId: msgId,
        editedQuestion: nextEdit,
        marksRequested: resolved.marksRequestedLabel,
      },
      {
        findTargetMessage: async () => ({ message: storedUserRow }),
        loadPriorMessages: async () => ({ messages: [] }),
        generateReply: async (_prior, targetMsg) => {
          assert.equal(targetMsg?.marks_requested, null);
          return {
            answer: '**1. Question**\n\nSample quant MCQ?\n\n**Options:**\n\nA) 1:2\n\nB) 2:3\n\nC) 3:4\n\nD) 4:5\n\n**Answer:** B) 2:3\n\n**Explanation:**\n\nRatio simplification.',
            sourcePages: [],
            sourceVisuals: [],
            marksRequested: null,
          };
        },
        deleteMessagesAfter: async () => ({}),
        updateEditedUserMessage: async (_id, _c, _u, content, marksRequested) => {
          storedUserRow = { ...storedUserRow, content, marks_requested: marksRequested };
          return {};
        },
        insertAssistantReply: async (row) => {
          storedAssistantMarks = row.marks_requested;
          return {};
        },
        touchConversation: async () => {},
      },
    );
    assert.equal(res.status, 200);
    if ('body' in res) {
      assert.equal(res.body.edited_message.marks_requested, null);
      assert.equal(res.body.regenerated_reply.marks_requested, null);
    }
    assert.equal(storedUserRow.marks_requested, null);
    assert.equal(storedAssistantMarks, null);
  }
});
