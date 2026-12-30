import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TutorClarificationCard } from '../../components/aiTutor/TutorClarificationCard';
import {
  classifyTutorMessageIntent,
  detectTutorIntent,
  extractExplicitDifficultyFromPrompt,
  extractStudentFirstName,
  extractTutorQuizCount,
  getTutorQuizTopic,
  resolvePendingClarificationReply,
  resolveTutorConditionalActionPlan,
  selectTutorIntent,
} from './intentDetection.ts';

test('explicit explanation instructions select explanation directly', () => {
  for (const prompt of [
    'Explain binary search',
    'Explain in detail how binary search works',
    'Describe operating systems',
    'Describe the working principle of a transformer.',
    'Write a short note on cloud computing.',
    'Define DBMS.',
    'Differentiate between RAM and ROM.',
    'Discuss the advantages of renewable energy.',
    'Elaborate on normalization',
    'How does binary search work?',
    'Explain binary search with an example',
  ]) assert.equal(detectTutorIntent(prompt), 'explanation', prompt);
});

test('interactive quiz instructions select interactive MCQ quiz mode directly', () => {
  for (const prompt of [
    'Take a quiz on DBMS',
    'Create a quiz about Java',
    'Start an MCQ quiz',
    'Test me with questions about recursion',
    'Test my knowledge of data structures',
    'Test my knowledge',
    'Give me a quiz on recursion, then explain the answers',
  ]) assert.equal(detectTutorIntent(prompt), 'quiz', prompt);
});

test('direct self-study MCQ requests are classified with exact count presence vs missing count', () => {
  const withCount = [
    { q: 'Generate 10 MCQs on DBMS.', count: 10 },
    { q: 'Give me 10 multiple-choice questions on DBMS.', count: 10 },
    { q: 'Give me 5 MCQs on OS', count: 5 },
    { q: 'Give me 5 objective questions on computer networks.', count: 5 },
    { q: 'Generate 15 MCQs on DBMS.', count: 15 },
    { q: 'Give me 10 MCQs with explanations', count: 10 },
    { q: 'Generate 6 MCQs from this PDF.', count: 6 },
  ];
  for (const item of withCount) {
    const plan = resolveTutorConditionalActionPlan(item.q);
    assert.equal(plan.action, 'generate_mcq', item.q);
    assert.equal(plan.mcqCount, item.count, item.q);
  }

  const withoutCount = [
    'Generate MCQs on DBMS.',
    'Generate MCQs on operating systems.',
    'Create objective questions on networks.',
    'Prepare multiple-choice questions from this PDF.',
    'I need practice MCQs on data structures.',
    'Give me questions with four options and correct answers.',
    'Generate MCQs with explanations on Operating Systems.',
    'Generate MCQs without answers.',
    'Generate MCQs and show answers at the end.',
    'MCQs on data structures',
  ];
  for (const prompt of withoutCount) {
    assert.equal(detectTutorIntent(prompt), 'explanation', prompt);
    const classified = classifyTutorMessageIntent(prompt);
    assert.equal(classified.kind, 'direct_mcq_request', prompt);
    assert.equal(classified.hasExplicitCount, false, prompt);
    const plan = resolveTutorConditionalActionPlan(prompt);
    assert.equal(plan.action, 'ask_mcq_count', prompt);
  }
});

test('unclear / open questions without output type ask Explanation or MCQ without auto-generating', () => {
  for (const prompt of [
    'What is DBMS?',
    'What is a thermal power plant?',
    'What is operating system?',
    'What is a linked list?',
    'Binary Search',
    'Operating System',
    'Thermal power plant in this PDF',
    'What is in chapter 2 of this PDF?',
    'I have a question about recursion',
    'What are the important questions on DBMS?',
    'What is an MCQ?',
  ]) {
    assert.equal(detectTutorIntent(prompt), 'ambiguous', prompt);
    const plan = resolveTutorConditionalActionPlan(prompt);
    assert.equal(plan.action, 'ask_output_type', prompt);
  }
});

test('false-positive guard never treats normal academic questions or meta MCQ questions as MCQ generation', () => {
  const explainMcq = resolveTutorConditionalActionPlan('Explain what an MCQ is.');
  assert.equal(explainMcq.action, 'ask_marks');

  const marksQuestions = resolveTutorConditionalActionPlan('Give me 5-mark questions on DBMS.');
  assert.equal(marksQuestions.action, 'ask_output_type');

  const explainWithMarks = resolveTutorConditionalActionPlan('Answer question 3 from the PDF for 5 marks.');
  assert.equal(explainWithMarks.action, 'ask_difficulty');
  assert.equal(explainWithMarks.marks, '5');
});

test('Section 4 & 10 conditional intent matrix routes directly vs marks selection vs difficulty vs MCQ count vs output type', () => {
  // Scenario 2 & 6 & Explain without marks -> ask marks selection ONLY
  for (const prompt of [
    'Explain DBMS',
    'Explain DBMS in detail',
    'Explain the working of a thermal power plant.',
    'Write a short note on cloud computing.',
    'Describe the OSI model.',
    'Define DBMS.',
    'Differentiate between RAM and ROM.',
  ]) {
    const plan = resolveTutorConditionalActionPlan(prompt);
    assert.equal(plan.action, 'ask_marks', prompt);
    assert.equal(plan.outputIntent, 'explanation', prompt);
  }

  // Explicit marks without difficulty -> ask difficulty (skip marks!)
  const thermal7 = resolveTutorConditionalActionPlan('Explain the working of a thermal power plant for 7 marks.');
  assert.equal(thermal7.action, 'ask_difficulty');
  assert.equal(thermal7.marks, '7');

  const ramRom5 = resolveTutorConditionalActionPlan('Differentiate between RAM and ROM for 5 marks.');
  assert.equal(ramRom5.action, 'ask_difficulty');
  assert.equal(ramRom5.marks, '5');

  const custom8 = resolveTutorConditionalActionPlan('Explain normalization for 8 marks');
  assert.equal(custom8.action, 'ask_difficulty');
  assert.equal(custom8.marks, 'custom');
  assert.equal(custom8.customMarks, 8);

  // Explicit marks AND explicit difficulty -> generate directly without asking!
  const directFull = resolveTutorConditionalActionPlan('Explain operating system scheduling for 5 marks at expert level.');
  assert.equal(directFull.action, 'generate_explanation');
  assert.equal(directFull.marks, '5');
  assert.equal(directFull.difficulty, 'expert');

  // Composer explicitly set to Auto (not required) still asks difficulty when not specified
  const autoComposer = resolveTutorConditionalActionPlan('Explain DBMS', {
    selectedComposerMarks: 'auto',
  });
  assert.equal(autoComposer.action, 'ask_difficulty');
  assert.equal(autoComposer.marks, null);
});

test('Section 5 stateful multi-turn clarification and Scenario 14 follow-up preservation', () => {
  // Turn-based text replies during choose_output_type -> choose_marks -> generate
  assert.deepEqual(
    resolvePendingClarificationReply('Explanation', { stage: 'choose_output_type', question: 'What is DBMS?' }),
    { type: 'output_type_selected', outputIntent: 'explanation' },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('MCQ', { stage: 'choose_output_type', question: 'What is DBMS?' }),
    { type: 'output_type_selected', outputIntent: 'mcq' },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('Auto', { stage: 'choose_marks', question: 'What is DBMS?' }),
    { type: 'marks_selected', marks: null },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('5 Marks', { stage: 'choose_marks', question: 'What is DBMS?' }),
    { type: 'marks_selected', marks: '5' },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('8 Marks', { stage: 'choose_marks', question: 'What is DBMS?' }),
    { type: 'marks_selected', marks: 'custom', customMarks: 8 },
  );
  assert.equal(
    resolvePendingClarificationReply('-4', { stage: 'choose_marks', question: 'What is DBMS?' }).type,
    'invalid',
  );
  assert.deepEqual(
    resolvePendingClarificationReply('10', { stage: 'choose_mcq_count', question: 'Generate MCQs on DBMS.' }),
    { type: 'mcq_count_selected', count: 10 },
  );
  assert.equal(
    resolvePendingClarificationReply('0', { stage: 'choose_mcq_count', question: 'Generate MCQs on DBMS.' }).type,
    'invalid',
  );

  // Scenario 14: Lightweight clarifications continue naturally while academic follow-up questions enforce marks -> difficulty selection
  const explanationHistory = [
    { role: 'user', content: 'Explain the working of a thermal power plant for 7 marks at intermediate level.' },
    {
      role: 'assistant',
      content:
        'A thermal power plant burns coal in a boiler to heat water into superheated steam, driving a turbine and generator, while a condenser and cooling tower condense exhaust steam.',
    },
  ];
  for (const lightweightFollowUp of [
    'Explain that again.',
    'Can you give me another example?',
    'Continue.',
    'Summarize that.',
  ]) {
    const plan = resolveTutorConditionalActionPlan(lightweightFollowUp, {
      hasConversationHistory: true,
      priorMessages: explanationHistory,
    });
    assert.equal(plan.action, 'generate_explanation', lightweightFollowUp);
    assert.equal(plan.isFollowUp, true, lightweightFollowUp);
  }

  for (const academicFollowUp of [
    'Explain the function of the condenser.',
    'Why is the condenser needed?',
    'Explain the turbine stage.',
    'What about the cooling tower?',
    'How does its boiler work?',
  ]) {
    const plan = resolveTutorConditionalActionPlan(academicFollowUp, {
      hasConversationHistory: true,
      priorMessages: explanationHistory,
    });
    assert.equal(plan.action, 'ask_marks', academicFollowUp);
    assert.equal(plan.outputIntent, 'explanation', academicFollowUp);
    assert.equal(plan.isFollowUp, true, academicFollowUp);
  }

  // Switching to an unrelated open topic inside history asks clarification instead of blindly guessing
  const unrelatedNew = resolveTutorConditionalActionPlan('What is cloud computing?', {
    hasConversationHistory: true,
    priorMessages: explanationHistory,
  });
  assert.equal(unrelatedNew.action, 'ask_output_type');
});

test('manual intent selection and quiz topic extraction remain clean', () => {
  const prompt = 'What is DBMS?';
  assert.deepEqual(selectTutorIntent(prompt, 'explanation'), { prompt, mode: 'explanation' });
  assert.deepEqual(selectTutorIntent(prompt, 'quiz'), { prompt, mode: 'quiz' });

  assert.equal(getTutorQuizTopic('Generate 5 MCQs on DBMS'), 'DBMS');
  assert.equal(getTutorQuizTopic('Create a quiz about Java'), 'Java');
  assert.equal(getTutorQuizTopic('Test my DSA knowledge'), 'DSA');
  assert.equal(getTutorQuizTopic('MCQs on data structures'), 'data structures');
  assert.equal(getTutorQuizTopic('MCQ Binary Search'), 'Binary Search');
  assert.equal(extractTutorQuizCount('Generate 10 MCQs on DBMS.'), 10);
});

test('extractStudentFirstName extracts a clean first name or returns null', () => {
  assert.equal(extractStudentFirstName('Rashmi Chimmalagi'), 'Rashmi');
  assert.equal(extractStudentFirstName('Dr. Aarav Sharma'), 'Aarav');
  assert.equal(extractStudentFirstName('  ananya_k@example.com  '), null);
  assert.equal(extractStudentFirstName('   '), null);
  assert.equal(extractStudentFirstName(null), null);
});

test('greetings & conversational messages respond immediately without selection dialogs or RAG', () => {
  const hello = classifyTutorMessageIntent('Hello', { displayName: 'Rashmi Chimmalagi' });
  assert.equal(hello.kind, 'greeting');
  assert.equal(hello.mode, undefined);
  assert.match(hello.reply ?? '', /^Hello, Rashmi!/);

  const hi = classifyTutorMessageIntent('Hi', { displayName: 'Rashmi Chimmalagi' });
  assert.equal(hi.kind, 'greeting');
  assert.match(hi.reply ?? '', /^Hi, Rashmi!/);

  const noNameGreeting = classifyTutorMessageIntent('Hello', { displayName: null });
  assert.equal(noNameGreeting.kind, 'greeting');
  assert.equal(noNameGreeting.reply, 'Hello! 👋 How can I help you today?');

  const thanks = classifyTutorMessageIntent('Thank you', {
    displayName: 'Rashmi Chimmalagi',
    greetingAlreadyUsed: true,
  });
  assert.equal(thanks.kind, 'general_conversation');
  assert.match(thanks.reply ?? '', /^You're welcome!/);

  // Greeting prefix + real question routes to academic flow, NOT greeting swallow
  const helloQuestion = resolveTutorConditionalActionPlan('Hello, explain DBMS for 5 marks');
  assert.equal(helloQuestion.action, 'ask_difficulty');
  assert.equal(helloQuestion.marks, '5');
});

test('TutorClarificationCard renders exact prompts and conditional options cleanly without mixing marks & MCQ controls', () => {
  const outputHtml = renderToStaticMarkup(
    React.createElement(TutorClarificationCard, {
      pending: { stage: 'choose_output_type', question: 'What is a thermal power plant?' },
      onSelectOutputType: () => {},
      onSelectMarks: () => {},
      onSelectDifficulty: () => {},
      onSelectMcqCount: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(outputHtml, /What would you like to generate\?/);
  assert.match(outputHtml, />Explanation</);
  assert.match(outputHtml, />MCQ</);
  assert.doesNotMatch(outputHtml, /Select the answer format:/);

  const marksHtml = renderToStaticMarkup(
    React.createElement(TutorClarificationCard, {
      pending: { stage: 'choose_marks', question: 'Explain the working of a thermal power plant.' },
      onSelectOutputType: () => {},
      onSelectMarks: () => {},
      onSelectDifficulty: () => {},
      onSelectMcqCount: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(marksHtml, /Select the answer format:/);
  assert.match(marksHtml, /Auto \(marks not required\)/);
  assert.match(marksHtml, /2 Marks/);
  assert.match(marksHtml, /5 Marks/);
  assert.match(marksHtml, /7 Marks/);
  assert.match(marksHtml, /10 Marks/);
  assert.match(marksHtml, /Custom Marks/);
  assert.doesNotMatch(marksHtml, /How many MCQs would you like to generate\?/);
  assert.doesNotMatch(marksHtml, /Select Difficulty Level:/);

  const difficultyHtml = renderToStaticMarkup(
    React.createElement(TutorClarificationCard, {
      pending: { stage: 'choose_difficulty', question: 'Explain DBMS.', marks: '5' },
      onSelectOutputType: () => {},
      onSelectMarks: () => {},
      onSelectDifficulty: () => {},
      onSelectMcqCount: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(difficultyHtml, /Select Difficulty Level:/);
  assert.match(difficultyHtml, />Beginner</);
  assert.match(difficultyHtml, />Intermediate</);
  assert.match(difficultyHtml, />Expert</);
  assert.doesNotMatch(difficultyHtml, /2 Marks|5 Marks|7 Marks|10 Marks|How many MCQs/);

  const countHtml = renderToStaticMarkup(
    React.createElement(TutorClarificationCard, {
      pending: { stage: 'choose_mcq_count', question: 'Generate MCQs on operating systems.' },
      onSelectOutputType: () => {},
      onSelectMarks: () => {},
      onSelectDifficulty: () => {},
      onSelectMcqCount: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(countHtml, /How many MCQs would you like to generate\?/);
  assert.doesNotMatch(countHtml, /2 Marks|5 Marks|7 Marks|10 Marks|Beginner|Intermediate|Expert/);
});

test('Part 3 AI Tutor Difficulty Selection Suite (Tests 1-13): ambiguity, false-positive guard, marks/difficulty ordering, MCQs exclusion', () => {
  // Test 1 & 2: Ambiguous question -> ask_output_type
  assert.equal(resolveTutorConditionalActionPlan('What is an operating system?').action, 'ask_output_type');

  // Test 3: MCQ flow never shows marks or difficulty selection
  const mcqAsk = resolveTutorConditionalActionPlan('Generate MCQs on operating systems.');
  assert.equal(mcqAsk.action, 'ask_mcq_count');
  const mcqDirect = resolveTutorConditionalActionPlan('Generate 10 MCQs on operating systems.');
  assert.equal(mcqDirect.action, 'generate_mcq');
  assert.equal(mcqDirect.mcqCount, 10);

  // Test 4, 5, 6, 9, 10: Clear explanation without marks -> ask_marks -> difficulty text replies
  const expl = resolveTutorConditionalActionPlan('Explain the working of a thermal power plant in detail.');
  assert.equal(expl.action, 'ask_marks');
  assert.deepEqual(
    resolvePendingClarificationReply('Beginner', { stage: 'choose_difficulty', question: 'Explain X', marks: '5' }),
    { type: 'difficulty_selected', difficulty: 'beginner' },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('Intermediate', { stage: 'choose_difficulty', question: 'Explain X', marks: null }),
    { type: 'difficulty_selected', difficulty: 'intermediate' },
  );
  assert.deepEqual(
    resolvePendingClarificationReply('Expert', { stage: 'choose_difficulty', question: 'Explain X', marks: 'custom', customMarks: 12 }),
    { type: 'difficulty_selected', difficulty: 'expert' },
  );

  // Test 7: Invalid custom marks rejected
  assert.equal(resolvePendingClarificationReply('0', { stage: 'choose_marks', question: 'Explain X' }).type, 'invalid');
  assert.equal(resolvePendingClarificationReply('-5', { stage: 'choose_marks', question: 'Explain X' }).type, 'invalid');
  assert.equal(resolvePendingClarificationReply('150', { stage: 'choose_marks', question: 'Explain X' }).type, 'invalid');

  // Test 12 & 13: Explicit marks + difficulty skipping & false-positive domain phrases
  assert.equal(extractExplicitDifficultyFromPrompt('Explain the intermediate value theorem.'), null);
  assert.equal(extractExplicitDifficultyFromPrompt('Explain expert systems in AI.'), null);
  assert.equal(extractExplicitDifficultyFromPrompt('Explain OS scheduling at beginner level.'), 'beginner');
  assert.equal(extractExplicitDifficultyFromPrompt('Explain OS scheduling at intermediate level.'), 'intermediate');
  assert.equal(extractExplicitDifficultyFromPrompt('Explain OS scheduling for 5 marks at expert level.'), 'expert');
});

test('Follow-up academic questions conditional marks & difficulty matrix, isolation, conversational & MCQ preservation', () => {
  const history = [
    { role: 'user', content: 'Explain the working of a thermal power plant.' },
    {
      role: 'assistant',
      content:
        'In a thermal power plant, coal heats water in the boiler to produce superheated steam that turns the turbine. Exhaust steam is condensed back to water in the condenser using a cooling tower.',
    },
  ];

  // 1. Neither marks nor difficulty specified in academic follow-up -> ask_marks first
  const missingBoth = resolveTutorConditionalActionPlan('Explain the function of the condenser.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(missingBoth.action, 'ask_marks');
  assert.equal(missingBoth.isFollowUp, true);
  assert.equal(missingBoth.difficulty, undefined);

  // 2. Explicit marks only -> skip marks, ask_difficulty
  const explicitMarksOnly = resolveTutorConditionalActionPlan('Explain the function of the condenser for 5 marks.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(explicitMarksOnly.action, 'ask_difficulty');
  assert.equal(explicitMarksOnly.marks, '5');
  assert.equal(explicitMarksOnly.isFollowUp, true);

  // 3. Explicit difficulty only -> ask_marks with preset difficulty intact
  const explicitDiffOnly = resolveTutorConditionalActionPlan('Explain the function of the condenser at beginner level.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(explicitDiffOnly.action, 'ask_marks');
  assert.equal(explicitDiffOnly.difficulty, 'beginner');
  assert.equal(explicitDiffOnly.isFollowUp, true);

  // 4. Both explicit marks and difficulty -> generate immediately
  const bothExplicit = resolveTutorConditionalActionPlan('Explain the function of the condenser for 5 marks at beginner level.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(bothExplicit.action, 'generate_explanation');
  assert.equal(bothExplicit.marks, '5');
  assert.equal(bothExplicit.difficulty, 'beginner');
  assert.equal(bothExplicit.isFollowUp, true);

  // 5. Auto marks explicitly chosen for this follow-up -> skip marks, ask difficulty
  const autoFollowUp = resolveTutorConditionalActionPlan('Explain the function of the condenser.', {
    hasConversationHistory: true,
    priorMessages: history,
    selectedComposerMarks: 'auto',
  });
  assert.equal(autoFollowUp.action, 'ask_difficulty');
  assert.equal(autoFollowUp.marks, null);
  assert.equal(autoFollowUp.isFollowUp, true);

  // 6. Custom marks validation for follow-up
  const customComposer = resolveTutorConditionalActionPlan('Explain the function of the condenser.', {
    hasConversationHistory: true,
    priorMessages: history,
    selectedComposerMarks: 'custom',
    selectedComposerCustomMarks: 12,
  });
  assert.equal(customComposer.action, 'ask_difficulty');
  assert.equal(customComposer.marks, 'custom');
  assert.equal(customComposer.customMarks, 12);
  assert.equal(
    resolvePendingClarificationReply('0', { stage: 'choose_marks', question: 'Explain the function of the condenser.' }).type,
    'invalid',
  );
  assert.equal(
    resolvePendingClarificationReply('-3', { stage: 'choose_marks', question: 'Explain the function of the condenser.' }).type,
    'invalid',
  );
  assert.deepEqual(
    resolvePendingClarificationReply('12 marks', { stage: 'choose_marks', question: 'Explain the function of the condenser.' }),
    { type: 'marks_selected', marks: 'custom', customMarks: 12 },
  );

  // 7. Conversational & greeting follow-ups reply naturally without marks or difficulty prompts
  for (const casual of ['Hello', 'Thank you!', 'Got it', 'Makes sense']) {
    const plan = resolveTutorConditionalActionPlan(casual, {
      hasConversationHistory: true,
      priorMessages: history,
    });
    assert.equal(plan.action, 'reply_locally', casual);
  }

  // 8. MCQ follow-ups preserve MCQ workflow and never ask marks or difficulty
  const mcqNoCount = resolveTutorConditionalActionPlan('Generate MCQs on condenser.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(mcqNoCount.action, 'ask_mcq_count');
  const mcqWithCount = resolveTutorConditionalActionPlan('Generate 5 MCQs on condenser.', {
    hasConversationHistory: true,
    priorMessages: history,
  });
  assert.equal(mcqWithCount.action, 'generate_mcq');
  assert.equal(mcqWithCount.mcqCount, 5);

  // 9. Second follow-up question does not inherit previous follow-up's settings
  const thirdTurnHistory = [
    ...history,
    { role: 'user', content: 'Explain the function of the condenser for 5 marks at beginner level.' },
    { role: 'assistant', content: 'The condenser condenses exhaust steam from the turbine back into condensate water.' },
  ];
  const secondFollowUp = resolveTutorConditionalActionPlan('Explain how the cooling tower rejects heat.', {
    hasConversationHistory: true,
    priorMessages: thirdTurnHistory,
  });
  assert.equal(secondFollowUp.action, 'ask_marks');
  assert.equal(secondFollowUp.marks, undefined);
  assert.equal(secondFollowUp.difficulty, undefined);
});
