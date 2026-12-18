import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSubmittedQuizAnswerReview, calculateQuizResult, canRevealQuizAnswers, findDuplicateQuestionIndices, generateUniqueQuestionSet, quizDifficultyGuidance, sanitizeQuizMockResponse, sanitizeQuizQuestions, validateGeneratedQuizQuestions } from './quizMockDomain.ts';

function question(question: string, correct = 1) {
  return { question, type: 'mcq', options: ['A', 'B', 'C', 'D'], correct_index: correct, explanation: 'Because the concept requires this choice.' };
}

test('validates exact count, MCQ options, answer keys, explanations, and selected difficulty', () => {
  const result = validateGeneratedQuizQuestions([question('Question one')], 1, 'mcq', 'Stacks', 'beginner', 2);
  assert.ok(result);
  assert.equal(result[0].correct_answer, 1);
  assert.equal(result[0].difficulty, 'beginner');
  assert.equal(result[0].topic, 'Stacks');
  assert.equal(validateGeneratedQuizQuestions([question('Question one', 5)], 1, 'mcq', 'Stacks', 'beginner', 1), null);
  assert.equal(validateGeneratedQuizQuestions([question('Question one'), question('Question one')], 2, 'mcq', 'Stacks', 'beginner', 1), null);
  assert.equal(validateGeneratedQuizQuestions([{ ...question('Wrong difficulty'), difficulty: 'advanced' }], 1, 'mcq', 'Stacks', 'beginner', 1), null);
});

test('validates true/false and requires mixed quizzes to include both formats', () => {
  const trueFalse = { question_text: 'A stack is LIFO.', question_type: 'true_false', options: ['True', 'False'], correct_answer: 0, explanation: 'A stack uses last-in, first-out order.' };
  assert.ok(validateGeneratedQuizQuestions([trueFalse], 1, 'true_false', 'Stacks', 'intermediate', 1));
  assert.equal(validateGeneratedQuizQuestions([trueFalse, trueFalse], 2, 'mixed', 'Stacks', 'intermediate', 1), null);
  assert.ok(validateGeneratedQuizQuestions([question('MCQ'), trueFalse], 2, 'mixed', 'Stacks', 'intermediate', 1));
});

test('server scoring includes unanswered questions, negative marks, and analytics', () => {
  const result = calculateQuizResult({
    questions: [
      { position: 0, topic: 'Trees', difficulty: 'beginner', marks: 2 },
      { position: 1, topic: 'Trees', difficulty: 'advanced', marks: 2 },
      { position: 2, topic: 'Graphs', difficulty: 'intermediate', marks: 2 },
    ],
    responses: [
      { question_position: 0, selected_answer: 1 },
      { question_position: 1, selected_answer: 0 },
    ],
    answerKeys: [1, 2, 0],
    negativeMarksPerWrong: 0.5,
    timeTakenSeconds: 83,
  });
  assert.equal(result.correct, 1);
  assert.equal(result.incorrect, 1);
  assert.equal(result.unanswered, 1);
  assert.equal(result.marks_obtained, 1.5);
  assert.equal(result.negative_marks, 0.5);
  assert.equal(result.accuracy, 50);
  assert.equal(result.time_taken_seconds, 83);
  assert.equal(result.topic_performance.length, 2);
  assert.equal(result.difficulty_performance.length, 3);
});

test('public question serialization never includes answer keys or explanations', () => {
  const [safe] = sanitizeQuizQuestions([{
    id: 'question-id', position: 0, question_type: 'mcq', question_text: 'Prompt', options: ['A', 'B', 'C', 'D'],
    topic: 'Graphs', difficulty: 'advanced', marks: 1, correct_answer: 2, explanation: 'Private until submission.',
  }]);
  assert.deepEqual(Object.keys(safe).sort(), ['difficulty', 'id', 'marks', 'options', 'position', 'question_text', 'question_type', 'topic']);
  assert.equal('correct_answer' in safe, false);
  assert.equal('explanation' in safe, false);
});

test('answer review is gated until submission and response projection excludes legacy feedback', () => {
  assert.equal(canRevealQuizAnswers('in_progress'), false);
  assert.equal(canRevealQuizAnswers('ready'), false);
  assert.equal(canRevealQuizAnswers('submitted'), true);
  assert.equal(canRevealQuizAnswers('timed_out'), true);
  const safeResponse = sanitizeQuizMockResponse({ id: 'r1', session_id: 's1', question_id: 'q1', user_id: 'u1', selected_answer: 2, visited: true, marked_for_review: false, time_spent_seconds: 9, updated_at: 'now', feedback: { correct_answer: 2, explanation: 'private' } });
  assert.equal('feedback' in safeResponse, false);
});

test('submitted review evaluates correctness and marks on the server', () => {
  const review = buildSubmittedQuizAnswerReview({
    questions: [{ id: 'q1', marks: 2 }, { id: 'q2', marks: 1 }, { id: 'q3', marks: 1 }],
    responses: [{ question_id: 'q1', selected_answer: 1 }, { question_id: 'q2', selected_answer: 0 }],
    answerKeys: [{ question_id: 'q1', correct_answer: 1, explanation: 'Correct.' }, { question_id: 'q2', correct_answer: 2, explanation: 'Try again.' }, { question_id: 'q3', correct_answer: 0, explanation: 'No answer.' }],
    negativeMarksPerWrong: 0.25,
  });
  assert.deepEqual(review.map((row) => [row.is_correct, row.marks_awarded]), [[true, 2], [false, -0.25], [false, 0]]);
});

test('detects exact and near-duplicate question text without collapsing different scenarios', () => {
  const exact = findDuplicateQuestionIndices(['What is the stack pop operation?', 'WHAT is the stack pop operation!']);
  assert.equal(exact.length, 1);
  const paraphrase = findDuplicateQuestionIndices([
    'How many comparisons are needed to locate target 23 with binary search in a sorted array?',
    'For target 23 in a sorted array, determine the number of comparisons needed by binary search.',
  ]);
  assert.equal(paraphrase.length, 1);
  const distinctScenario = findDuplicateQuestionIndices([
    'Given sorted values 3, 8, 12, locate target 8 using binary search.',
    'What is the worst-case time complexity of binary search in a sorted array?',
  ]);
  assert.equal(distinctScenario.length, 0);
});

test('retries with rejected and prior questions and preserves the requested question count', async () => {
  const attemptedExclusions: string[][] = [];
  let calls = 0;
  const generated = await generateUniqueQuestionSet({
    questionCount: 2, previousQuestionTexts: ['What is a stack?'], maxAttempts: 3,
    generate: async (excluded, attempt) => {
      attemptedExclusions.push(excluded); calls += 1;
      return attempt === 0
        ? [{ question_text: 'Define a stack.' }, { question_text: 'How does a queue work?' }]
        : [{ question_text: 'Trace push and pop for the values 4 then 9.' }, { question_text: 'What happens after enqueueing 2 to a circular queue?' }];
    },
  });
  assert.equal(calls, 2);
  assert.equal(generated.length, 2);
  assert.ok(attemptedExclusions[1].some((text) => text.includes('Define a stack')));
  await assert.rejects(() => generateUniqueQuestionSet({
    questionCount: 1, previousQuestionTexts: ['What is a stack?'], maxAttempts: 2,
    generate: async () => [{ question_text: 'Define a stack.' }],
  }), /insufficient_unique_questions/);
  await assert.rejects(() => generateUniqueQuestionSet({
    questionCount: 2, previousQuestionTexts: [], maxAttempts: 1,
    generate: async () => [{ question_text: 'One question only' }],
  }), /provider_invalid_response/);
});

test('difficulty guidance differs and prior questions are compared regardless of prior difficulty', () => {
  assert.notEqual(quizDifficultyGuidance('beginner'), quizDifficultyGuidance('advanced'));
  assert.equal(findDuplicateQuestionIndices(['What is a stack?'], ['What is a stack?']).length, 1);
});
