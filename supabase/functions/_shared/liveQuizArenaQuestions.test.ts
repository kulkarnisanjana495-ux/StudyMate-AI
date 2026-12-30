import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLiveQuizQuestionPrompt,
  normalizeGeneratedLiveQuizQuestions,
  parseLiveQuizQuestionGenerationInput,
  parseLiveQuizQuestionSet,
  resolveLiveQuizQuestionGenerationInput,
  type LiveQuizQuestionGenerationInput,
} from './liveQuizArenaQuestions.ts';

const question = (overrides: Record<string, unknown> = {}) => ({
  id: '550e8400-e29b-41d4-a716-446655440000',
  question_text: 'Which structure provides FIFO ordering?',
  options: ['Queue', 'Stack', 'Tree', 'Graph'],
  correct_option: 0,
  explanation: 'A queue removes elements in insertion order.',
  marks: 2,
  negative_marks: 0.25,
  difficulty: 'intermediate',
  question_image_path: null,
  ...overrides,
});

test('validates four distinct options, answer key and quiz mark totals', () => {
  const config = { question_count: 1, total_marks: 2, negative_marking: true };
  const result = parseLiveQuizQuestionSet([question()], config);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.complete, true);
    assert.equal(result.current_marks, 2);
  }
  assert.equal(parseLiveQuizQuestionSet([question({ options: ['A', 'A', 'C', 'D'] })], config).ok, false);
  assert.equal(parseLiveQuizQuestionSet([question({ correct_option: 4 })], config).ok, false);
  assert.equal(parseLiveQuizQuestionSet([question({ marks: 1.333 })], config).ok, false);
  assert.equal(parseLiveQuizQuestionSet([question({ marks: 1000000 })], config).ok, false);
});

test('allows equal or varying question marks, calculates total, and rejects excess questions', () => {
  const config = { question_count: 2, total_marks: 4, negative_marking: false };
  assert.equal(parseLiveQuizQuestionSet([question({ negative_marks: 0 })], config).ok, true);
  // Equal marks (2 + 2 = 4)
  const equalResult = parseLiveQuizQuestionSet([
    question({ negative_marks: 0, marks: 2 }),
    question({ ...question(), id: undefined, marks: 2, negative_marks: 0 }),
  ], config);
  assert.equal(equalResult.ok, true);
  if (equalResult.ok) {
    assert.equal(equalResult.complete, true);
    assert.equal(equalResult.current_marks, 4);
  }
  // Varying marks (3 + 2 = 5)
  const varyingResult = parseLiveQuizQuestionSet([
    question({ negative_marks: 0, marks: 3 }),
    question({ ...question(), id: undefined, marks: 2, negative_marks: 0 }),
  ], config);
  assert.equal(varyingResult.ok, true);
  if (varyingResult.ok) {
    assert.equal(varyingResult.complete, true);
    assert.equal(varyingResult.current_marks, 5);
  }
  // Excess questions (3 questions when question_count is 2)
  assert.equal(parseLiveQuizQuestionSet([
    question({ negative_marks: 0 }),
    question({ ...question(), id: undefined, negative_marks: 0 }),
    question({ ...question(), id: undefined, negative_marks: 0 }),
  ], config).ok, false);
});

test('preserves the submitted order and stable question IDs for reordering', () => {
  const firstId = '550e8400-e29b-41d4-a716-446655440000';
  const secondId = '550e8400-e29b-41d4-a716-446655440001';
  const result = parseLiveQuizQuestionSet([
    question({ id: secondId, marks: 2, negative_marks: 0 }),
    question({ id: firstId, question_text: 'Which structure is LIFO?', options: ['Stack', 'Queue', 'Tree', 'Graph'], marks: 2, negative_marks: 0 }),
  ], { question_count: 2, total_marks: 4, negative_marking: false });
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.questions.map((item) => item.id), [secondId, firstId]);
});

test('uses the saved quiz topic and marks instead of client-supplied generation metadata', () => {
  const parsed = parseLiveQuizQuestionGenerationInput({
    quiz_id: '550e8400-e29b-41d4-a716-446655440000',
    difficulty: 'advanced',
    question_count: 2,
    subject: 'Untrusted subject',
    topic: 'Untrusted topic',
    marks_per_question: 99,
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const resolved = resolveLiveQuizQuestionGenerationInput(parsed.input, {
    college_id: 'college-a',
    subject: 'Binary Search Trees',
    marks_per_question: 2.5,
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.input.college_id, 'college-a');
  assert.equal(resolved.input.subject, 'Binary Search Trees');
  assert.equal(resolved.input.topic, 'Binary Search Trees');
  assert.equal(resolved.input.question_type, 'single_mcq');
  assert.equal(resolved.input.marks_per_question, 2.5);
  const edited = resolveLiveQuizQuestionGenerationInput(parsed.input, {
    college_id: 'college-a',
    subject: 'AVL Trees',
    marks_per_question: 2,
  });
  assert.equal(edited.ok, true);
  if (edited.ok) assert.equal(edited.input.topic, 'AVL Trees');
  const prompt = buildLiveQuizQuestionPrompt(resolved.input, ['What is a root node?']);
  assert.match(prompt, /exactly 2/);
  assert.match(prompt, /Binary Search Trees/);
  assert.match(prompt, /balanced way/);
  assert.match(prompt, /What is a root node/);
  assert.match(prompt, /correct_index/);
  assert.doesNotMatch(prompt, /Untrusted topic/);
});

test('requires a saved topic and valid quiz marks before resolving generation', () => {
  const parsed = parseLiveQuizQuestionGenerationInput({
    quiz_id: '550e8400-e29b-41d4-a716-446655440000',
    difficulty: 'beginner',
    question_count: 1,
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const missingTopic = resolveLiveQuizQuestionGenerationInput(parsed.input, {
    college_id: 'college-a',
    subject: '  ',
    marks_per_question: 1,
  });
  assert.equal(missingTopic.ok, false);
  if (!missingTopic.ok) assert.match(missingTopic.error, /topic or subject/i);
  const invalidMarks = resolveLiveQuizQuestionGenerationInput(parsed.input, {
    college_id: 'college-a',
    subject: 'AVL Trees',
    marks_per_question: 0,
  });
  assert.equal(invalidMarks.ok, false);
});

test('rejects malformed or incomplete AI-generated questions before review', () => {
  const input: LiveQuizQuestionGenerationInput = {
    quiz_id: '550e8400-e29b-41d4-a716-446655440000',
    college_id: 'college-a',
    subject: 'Data Structures',
    topic: 'Queues',
    difficulty: 'beginner',
    question_count: 1,
    question_type: 'single_mcq',
    marks_per_question: 1,
  };
  assert.equal(normalizeGeneratedLiveQuizQuestions({ questions: [{ question: 'Q', options: ['A', 'B', 'C', 'D'], correct_index: 0 }] }, input, 0)?.length, 1);
  assert.equal(normalizeGeneratedLiveQuizQuestions({ questions: [{ question: 'Q', options: ['A', 'A', 'C', 'D'], correct_index: 0 }] }, input, 0), null);
  assert.equal(normalizeGeneratedLiveQuizQuestions({ questions: [{ question_text: 'Q2', options: ['Opt1', 'Opt2', 'Opt3', 'Opt4'], correct_answer: 'B' }] }, input, 0)?.[0].correct_option, 1);
  assert.equal(normalizeGeneratedLiveQuizQuestions([{ question: 'Q3', options: ['W', 'X', 'Y', 'Z'], correct_index: 2 }, { question: 'Q4', options: ['W', 'X', 'Y', 'Z'], correct_index: 3 }], input, 0)?.length, 1);
  assert.equal(normalizeGeneratedLiveQuizQuestions({ questions: [] }, input, 0), null);
  assert.equal(
    normalizeGeneratedLiveQuizQuestions(
      { questions: [{ question: 'What is a queue?', options: ['A', 'B', 'C', 'D'], correct_index: 0 }] },
      input,
      0,
      ['What is a queue'],
    ),
    null,
  );
});
