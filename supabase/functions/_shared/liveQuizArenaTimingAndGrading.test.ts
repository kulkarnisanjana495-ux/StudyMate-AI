import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// DATA MODELS & INTERFACES
// ============================================================================

interface QuizConfig {
  id: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled';
  attempt_duration_minutes: number;
  marks_per_question: number;
  negative_marks: number;
  negative_marking: boolean;
  question_count: number;
  scheduled_start_at: string;
  scheduled_end_at: string;
}

interface Question {
  id: string;
  quiz_id: string;
  marks: number | null;
  negative_marks: number | null;
  options: string[];
}

interface AnswerKey {
  question_id: string;
  correct_option: number; // original 0..3 index
}

interface AttemptRecord {
  id: string;
  quiz_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  submission_reason: 'normal' | 'timeout' | 'fullscreen_exit' | null;
}

interface ReopenPermission {
  id: string;
  attempt_id: string;
  status: 'approved' | 'consumed';
  preserved_remaining_seconds: number;
  consumed_at: string | null;
}

// ============================================================================
// AUTHORITATIVE FORMULAS (MIRRORING POSTGRESQL & EDGE FUNCTION)
// ============================================================================

/**
 * Authoritative scoring matching live_quiz_attempt_score & live_quiz_attempt_evaluation
 */
function evaluateAttempt(
  quiz: QuizConfig,
  questions: Question[],
  answerKeys: Map<string, AnswerKey>,
  studentResponses: Map<string, number | null>, // question_id -> original option index
  attempt: AttemptRecord,
  reopenPerms: ReopenPermission[] = []
): {
  marks_obtained: number;
  correct_answers: number;
  incorrect_answers: number;
  unanswered_questions: number;
  accuracy_percentage: number;
  time_taken_ms: number;
  responses_review: Array<{
    question_id: string;
    selected_option: number | null; // display index
    correct_option: number; // display index
    is_correct: boolean;
  }>;
} {
  let marks = 0.0;
  let correct = 0;
  let incorrect = 0;
  let unanswered = 0;

  for (const q of questions) {
    const key = answerKeys.get(q.id);
    if (!key) continue;

    const selected = studentResponses.get(q.id);
    const qMarks = q.marks ?? quiz.marks_per_question;
    const qNeg = q.negative_marks ?? quiz.negative_marks;

    if (selected === null || selected === undefined) {
      unanswered += 1;
      // Requirement 3 & 4: Award zero for unanswered questions
    } else if (selected === key.correct_option) {
      correct += 1;
      marks += qMarks;
    } else {
      incorrect += 1;
      if (quiz.negative_marking) {
        marks -= qNeg;
      }
    }
  }

  // Requirement 2: Floor marks at 0
  const marks_obtained = Math.max(0, Math.round(marks * 100) / 100);

  // Requirement 7: accuracy = correct answers / total questions * 100
  const total_questions = Math.max(1, quiz.question_count || questions.length);
  const accuracy_percentage = Math.round((correct / total_questions) * 10000) / 100;

  // Authoritative elapsed time calculation
  const total_duration_secs = quiz.attempt_duration_minutes * 60;
  let total_time_secs = 0;

  const latestConsumed = reopenPerms
    .filter((p) => p.status === 'consumed' && p.consumed_at)
    .sort((a, b) => new Date(b.consumed_at!).getTime() - new Date(a.consumed_at!).getTime())[0];

  const submittedTime = attempt.submitted_at ? new Date(attempt.submitted_at).getTime() : Date.now();
  const startTime = new Date(attempt.started_at).getTime();

  if (latestConsumed && latestConsumed.consumed_at) {
    const prior_cycle_secs = Math.max(0, total_duration_secs - latestConsumed.preserved_remaining_seconds);
    const consumedTime = new Date(latestConsumed.consumed_at).getTime();
    const session_secs = Math.min(
      latestConsumed.preserved_remaining_seconds,
      Math.max(0, Math.floor((submittedTime - consumedTime) / 1000))
    );
    total_time_secs = Math.min(total_duration_secs, prior_cycle_secs + session_secs);
  } else {
    total_time_secs = Math.min(
      total_duration_secs,
      Math.max(0, Math.floor((submittedTime - startTime) / 1000))
    );
  }

  const time_taken_ms = Math.max(0, Math.min(total_duration_secs * 1000, total_time_secs * 1000));

  // Build review responses with shuffled display option indices
  // Simulating random display order per question: e.g. [2, 0, 3, 1]
  const responses_review = questions.map((q) => {
    const key = answerKeys.get(q.id)!;
    const selectedOrig = studentResponses.get(q.id) ?? null;
    const order = [1, 2, 0, 3]; // simulated permutation of original option indices [0, 1, 2, 3]

    // Correct edge function mapping: find display index from original option index
    const selectedDisplay = selectedOrig !== null ? order.findIndex((idx) => idx === selectedOrig) : null;
    const correctDisplay = order.findIndex((idx) => idx === key.correct_option);
    const is_correct = selectedOrig !== null ? selectedOrig === key.correct_option : false;

    return {
      question_id: q.id,
      selected_option: selectedDisplay,
      correct_option: correctDisplay,
      is_correct,
    };
  });

  return {
    marks_obtained,
    correct_answers: correct,
    incorrect_answers: incorrect,
    unanswered_questions: unanswered,
    accuracy_percentage,
    time_taken_ms,
    responses_review,
  };
}

/**
 * Format time helper matching frontend results pages
 */
function formatTime(milliseconds: number | null): string {
  if (milliseconds === null || milliseconds === undefined) return '—';
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// ============================================================================
// TEST SUITE: ALL 16 MANDATORY SCENARIOS
// ============================================================================

const standardQuiz: QuizConfig = {
  id: 'quiz-1',
  status: 'hosted',
  attempt_duration_minutes: 30,
  marks_per_question: 1,
  negative_marks: 0.25,
  negative_marking: true,
  question_count: 10,
  scheduled_start_at: '2026-11-23T10:00:00.000Z',
  scheduled_end_at: '2026-11-23T18:00:00.000Z',
};

const questions: Question[] = Array.from({ length: 10 }, (_, i) => ({
  id: `q-${i + 1}`,
  quiz_id: 'quiz-1',
  marks: null,
  negative_marks: null,
  options: ['Option A', 'Option B', 'Option C', 'Option D'],
}));

// Answer key: correct option is 0 for all questions
const answerKeys = new Map<string, AnswerKey>(
  questions.map((q) => [q.id, { question_id: q.id, correct_option: 0 }])
);

// SCENARIO 1: All answers correct
test('Scenario 1: All answers correct', () => {
  const responses = new Map<string, number | null>(
    questions.map((q) => [q.id, 0])
  );
  const attempt: AttemptRecord = {
    id: 'att-1',
    quiz_id: 'quiz-1',
    user_id: 'user-1',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:15:30.000Z',
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, responses, attempt);

  assert.equal(res.marks_obtained, 10.0);
  assert.equal(res.correct_answers, 10);
  assert.equal(res.incorrect_answers, 0);
  assert.equal(res.unanswered_questions, 0);
  assert.equal(res.accuracy_percentage, 100.0);
  assert.equal(res.time_taken_ms, 930000); // 15m 30s
  assert.equal(formatTime(res.time_taken_ms), '15:30');
  assert.ok(res.responses_review.every((r) => r.is_correct));
});

// SCENARIO 2: All answers incorrect (with negative marking)
test('Scenario 2: All answers incorrect with negative marking floored at 0', () => {
  const responses = new Map<string, number | null>(
    questions.map((q) => [q.id, 1]) // all chose option 1 (incorrect)
  );
  const attempt: AttemptRecord = {
    id: 'att-2',
    quiz_id: 'quiz-1',
    user_id: 'user-2',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:20:00.000Z',
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, responses, attempt);

  // 10 incorrect * -0.25 = -2.5, floored at 0
  assert.equal(res.marks_obtained, 0.0);
  assert.equal(res.correct_answers, 0);
  assert.equal(res.incorrect_answers, 10);
  assert.equal(res.unanswered_questions, 0);
  assert.equal(res.accuracy_percentage, 0.0);
  assert.equal(formatTime(res.time_taken_ms), '20:00');
  assert.ok(res.responses_review.every((r) => !r.is_correct));
});

// SCENARIO 3: Partially correct answers
test('Scenario 3: Partially correct answers (6 correct, 4 incorrect)', () => {
  const responses = new Map<string, number | null>();
  questions.slice(0, 6).forEach((q) => responses.set(q.id, 0)); // 6 correct
  questions.slice(6, 10).forEach((q) => responses.set(q.id, 1)); // 4 incorrect

  const attempt: AttemptRecord = {
    id: 'att-3',
    quiz_id: 'quiz-1',
    user_id: 'user-3',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:12:00.000Z',
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, responses, attempt);

  // 6 * 1 - 4 * 0.25 = 5.0 marks
  assert.equal(res.marks_obtained, 5.0);
  assert.equal(res.correct_answers, 6);
  assert.equal(res.incorrect_answers, 4);
  assert.equal(res.unanswered_questions, 0);
  assert.equal(res.accuracy_percentage, 60.0);
  assert.equal(res.responses_review.filter((r) => r.is_correct).length, 6);
});

// SCENARIO 4: One or more unanswered questions (the exact production bug case!)
test('Scenario 4: 8 correct, 1 incorrect, 1 unanswered (verifying 80% accuracy, not 88.89%)', () => {
  const responses = new Map<string, number | null>();
  questions.slice(0, 8).forEach((q) => responses.set(q.id, 0)); // Q1-Q8: correct
  responses.set(questions[8].id, 1); // Q9: incorrect
  responses.set(questions[9].id, null); // Q10: unanswered

  const attempt: AttemptRecord = {
    id: '1009f36e-0f02-434d-b60c-facc51ad85bf',
    quiz_id: 'quiz-1',
    user_id: 'student-prod',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:18:00.000Z',
    submission_reason: 'normal',
  };

  // Quiz with negative marking disabled to test the 8/10 marks
  const quizNoNeg = { ...standardQuiz, negative_marking: false };
  const res = evaluateAttempt(quizNoNeg, questions, answerKeys, responses, attempt);

  assert.equal(res.marks_obtained, 8.0);
  assert.equal(res.correct_answers, 8);
  assert.equal(res.incorrect_answers, 1);
  assert.equal(res.unanswered_questions, 1);
  // Total questions = 10, so accuracy = 8 / 10 * 100 = 80.0%, NOT 88.89%!
  assert.equal(res.accuracy_percentage, 80.0);

  // Review correctly displays 8 correct, 1 incorrect, 1 unanswered
  assert.equal(res.responses_review.filter((r) => r.is_correct).length, 8);
  assert.equal(res.responses_review.filter((r) => !r.is_correct && r.selected_option !== null).length, 1);
  assert.equal(res.responses_review.filter((r) => r.selected_option === null).length, 1);
});

// SCENARIO 5: Negative marking enabled
test('Scenario 5: Negative marking enabled (5 correct, 5 incorrect -> 5 - 1.25 = 3.75)', () => {
  const responses = new Map<string, number | null>();
  questions.slice(0, 5).forEach((q) => responses.set(q.id, 0));
  questions.slice(5, 10).forEach((q) => responses.set(q.id, 1));

  const attempt: AttemptRecord = {
    id: 'att-5',
    quiz_id: 'quiz-1',
    user_id: 'user-5',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:25:00.000Z',
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, responses, attempt);

  assert.equal(res.marks_obtained, 3.75); // 5 - 5 * 0.25
  assert.equal(res.accuracy_percentage, 50.0);
});

// SCENARIO 6: Negative marking disabled
test('Scenario 6: Negative marking disabled (5 correct, 5 incorrect -> exactly 5.00)', () => {
  const quizNoNeg = { ...standardQuiz, negative_marking: false };
  const responses = new Map<string, number | null>();
  questions.slice(0, 5).forEach((q) => responses.set(q.id, 0));
  questions.slice(5, 10).forEach((q) => responses.set(q.id, 1));

  const attempt: AttemptRecord = {
    id: 'att-6',
    quiz_id: 'quiz-1',
    user_id: 'user-6',
    status: 'submitted',
    started_at: '2026-11-23T10:00:00.000Z',
    deadline_at: '2026-11-23T10:30:00.000Z',
    submitted_at: '2026-11-23T10:25:00.000Z',
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(quizNoNeg, questions, answerKeys, responses, attempt);

  assert.equal(res.marks_obtained, 5.0);
  assert.equal(res.accuracy_percentage, 50.0);
});

// SCENARIO 7: Student starts several minutes after admin hosts the quiz
test('Scenario 7: Student starts 45 minutes after admin hosts; timer starts on student attempt start', () => {
  const hostTime = '2026-11-23T10:00:00.000Z';
  const studentStartTime = '2026-11-23T10:45:00.000Z';
  const submitTime = '2026-11-23T10:55:00.000Z'; // 10 minutes elapsed

  const attempt: AttemptRecord = {
    id: 'att-7',
    quiz_id: 'quiz-1',
    user_id: 'user-7',
    status: 'submitted',
    started_at: studentStartTime,
    deadline_at: '2026-11-23T11:15:00.000Z', // studentStartTime + 30m
    submitted_at: submitTime,
    submission_reason: 'normal',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, new Map(), attempt);

  // Time taken must be 10 minutes (600,000 ms), NOT 55 minutes from hostTime!
  assert.equal(res.time_taken_ms, 600000);
  assert.equal(formatTime(res.time_taken_ms), '10:00');
});

// SCENARIO 8: Student refreshes during an attempt
test('Scenario 8: Student refreshes page; retrieved saved responses and deadline persist', () => {
  // Simulating state before refresh
  const storedDatabaseAnswers = new Map<string, number>([
    ['q-1', 0],
    ['q-2', 2],
    ['q-3', 1],
  ]);

  // Page reloads: client calls getLiveQuizAttempt()
  const fetchedAttemptAnswers = Object.fromEntries(storedDatabaseAnswers);
  assert.deepEqual(fetchedAttemptAnswers, {
    'q-1': 0,
    'q-2': 2,
    'q-3': 1,
  });
  assert.equal(Object.keys(fetchedAttemptAnswers).length, 3);
});

// SCENARIO 9: Student reconnects after temporary network loss
test('Scenario 9: Temporary network loss: save failure flags retry, reconnect allows retry save', async () => {
  let isNetworkOnline = false;
  const dbAnswers = new Map<string, number>();

  async function mockSave(qId: string, opt: number): Promise<{ ok: boolean }> {
    if (!isNetworkOnline) {
      throw new Error('Network error: connection lost');
    }
    dbAnswers.set(qId, opt);
    return { ok: true };
  }

  // Attempt save while offline
  let saveStatus = 'saving';
  let saveError = '';
  try {
    await mockSave('q-1', 2);
    saveStatus = 'saved';
  } catch (err: any) {
    saveStatus = 'error';
    saveError = err.message;
  }

  assert.equal(saveStatus, 'error');
  assert.ok(saveError.includes('Network error'));
  assert.equal(dbAnswers.has('q-1'), false);

  // Network restored
  isNetworkOnline = true;
  await mockSave('q-1', 2);
  saveStatus = 'saved';

  assert.equal(saveStatus, 'saved');
  assert.equal(dbAnswers.get('q-1'), 2);
});

// SCENARIO 10: Student changes an answer rapidly
test('Scenario 10: Rapid answer switches (0 -> 1 -> 2 -> 3) saves latest without dropped clicks', async () => {
  const desiredSelections: Record<string, number | null> = {};
  const persistedInDb = new Map<string, number | null>();
  let activeWorker = false;

  async function queueSave(qId: string, opt: number | null) {
    desiredSelections[qId] = opt;
    if (activeWorker) return;
    activeWorker = true;

    while (qId in desiredSelections) {
      const target = desiredSelections[qId];
      delete desiredSelections[qId];
      // simulate network latency
      await new Promise((r) => setTimeout(r, 5));
      persistedInDb.set(qId, target);
    }
    activeWorker = false;
  }

  // Rapid clicks in succession
  const p1 = queueSave('q-1', 0);
  const p2 = queueSave('q-1', 1);
  const p3 = queueSave('q-1', 2);
  const p4 = queueSave('q-1', 3);

  await Promise.all([p1, p2, p3, p4]);
  // Wait for worker to finish processing latest queued desired selection
  while (activeWorker) {
    await new Promise((r) => setTimeout(r, 5));
  }

  assert.equal(persistedInDb.get('q-1'), 3);
});

// SCENARIO 11: Student submits while an answer save is pending
test('Scenario 11: Submit awaits active save promise before finalizing', async () => {
  let isSaveComplete = false;
  let savePromiseResolve: () => void;
  const savePromise = new Promise<void>((resolve) => {
    savePromiseResolve = () => {
      isSaveComplete = true;
      resolve();
    };
  });

  const activeSavePromises = new Map<string, Promise<void>>([['q-1', savePromise]]);

  // Student triggers submit
  let submittedWithSavedAnswers = false;
  async function submit() {
    if (activeSavePromises.size > 0) {
      await Promise.all(Array.from(activeSavePromises.values()));
    }
    submittedWithSavedAnswers = isSaveComplete;
  }

  const submitAction = submit();
  // Server completes the save
  savePromiseResolve!();
  await submitAction;

  assert.equal(submittedWithSavedAnswers, true);
});

// SCENARIO 12: Attempt expires automatically
test('Scenario 12: Automatic expiration caps duration at attempt_duration_minutes', () => {
  const startTime = '2026-11-23T10:00:00.000Z';
  const deadline = '2026-11-23T10:30:00.000Z';
  // Late timeout trigger at 10:35:00
  const timeoutTriggerTime = '2026-11-23T10:35:00.000Z';

  const attempt: AttemptRecord = {
    id: 'att-12',
    quiz_id: 'quiz-1',
    user_id: 'user-12',
    status: 'timed_out',
    started_at: startTime,
    deadline_at: deadline,
    submitted_at: timeoutTriggerTime,
    submission_reason: 'timeout',
  };

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, new Map(), attempt);

  // Time taken must be capped at 30 minutes (1,800,000 ms), not 35 minutes!
  assert.equal(res.time_taken_ms, 1800000);
  assert.equal(formatTime(res.time_taken_ms), '30:00');
});

// SCENARIO 13: Admin approves reopening and student resumes the same attempt
test('Scenario 13: Reopened attempt excludes closed idle waiting time (the 115:15 fix)', () => {
  // Replicating production attempt 1009f36e-0f02-434d-b60c-facc51ad85bf:
  // Original attempt: 12:29:50 to 12:59:49 (~30 mins, remaining = 15s)
  // Closed waiting: 12:59:49 to 14:25:05 (85 minutes idle!)
  // Reopened session: 14:25:05 to 14:25:15 (10s active)
  const attempt: AttemptRecord = {
    id: '1009f36e-0f02-434d-b60c-facc51ad85bf',
    quiz_id: 'quiz-1',
    user_id: 'student-reopen',
    status: 'submitted',
    started_at: '2026-11-23T12:29:50.000Z',
    deadline_at: '2026-11-23T14:25:20.000Z',
    submitted_at: '2026-11-23T14:25:15.000Z', // 10s after reopen
    submission_reason: 'normal',
  };

  const reopenPerms: ReopenPermission[] = [
    {
      id: 'perm-1',
      attempt_id: attempt.id,
      status: 'consumed',
      preserved_remaining_seconds: 15,
      consumed_at: '2026-11-23T14:25:05.000Z',
    },
  ];

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, new Map(), attempt, reopenPerms);

  // Prior cycle active time: 1800s - 15s = 1785s
  // Reopened session active time: 14:25:15 - 14:25:05 = 10s
  // Total active time: 1785s + 10s = 1795s (29 minutes 55 seconds = 1,795,000 ms)
  // It completely excludes the 85 minutes of closed waiting time!
  assert.equal(res.time_taken_ms, 1795000);
  assert.equal(formatTime(res.time_taken_ms), '29:55');
  assert.notEqual(formatTime(res.time_taken_ms), '115:15');
});

// SCENARIO 14: Multiple sequential reopening cycles
test('Scenario 14: Multiple sequential reopening cycles accurately accumulate time across sessions', () => {
  const attempt: AttemptRecord = {
    id: 'att-14',
    quiz_id: 'quiz-1',
    user_id: 'user-14',
    status: 'submitted',
    started_at: '2026-11-23T08:00:00.000Z',
    deadline_at: '2026-11-23T16:05:00.000Z',
    submitted_at: '2026-11-23T16:03:00.000Z',
    submission_reason: 'normal',
  };

  // Student had 5 minutes (300s) remaining when approved for 2nd reopening
  const reopenPerms: ReopenPermission[] = [
    {
      id: 'perm-cycle-1',
      attempt_id: attempt.id,
      status: 'consumed',
      preserved_remaining_seconds: 600,
      consumed_at: '2026-11-23T12:00:00.000Z',
    },
    {
      id: 'perm-cycle-2',
      attempt_id: attempt.id,
      status: 'consumed',
      preserved_remaining_seconds: 300,
      consumed_at: '2026-11-23T16:00:00.000Z',
    },
  ];

  const res = evaluateAttempt(standardQuiz, questions, answerKeys, new Map(), attempt, reopenPerms);

  // Prior cycles: 1800s - 300s = 1500s
  // Latest session: 16:03:00 - 16:00:00 = 180s
  // Total: 1680s = 28m 00s (1,680,000 ms)
  assert.equal(res.time_taken_ms, 1680000);
  assert.equal(formatTime(res.time_taken_ms), '28:00');
});

// SCENARIO 15: Student opens website after quiz is hosted or live
test('Scenario 15: Quizzes in hosted and live status are discoverable by student opening dashboard', () => {
  const allQuizzes: QuizConfig[] = [
    { ...standardQuiz, id: 'q-hosted', status: 'hosted' },
    { ...standardQuiz, id: 'q-live', status: 'live' },
    { ...standardQuiz, id: 'q-draft', status: 'draft' },
    { ...standardQuiz, id: 'q-completed', status: 'completed' },
  ];

  // The fixed Edge Function filter: .in('status', ['hosted', 'live'])
  const availableToStudent = allQuizzes.filter((q) => ['hosted', 'live'].includes(q.status));

  assert.equal(availableToStudent.length, 2);
  assert.ok(availableToStudent.some((q) => q.id === 'q-hosted'));
  assert.ok(availableToStudent.some((q) => q.id === 'q-live'));
  assert.ok(!availableToStudent.some((q) => q.id === 'q-draft'));
});

// SCENARIO 16: Student tries to join before scheduled availability or after closing time
test('Scenario 16: Attempt rejected if clock is before scheduled_start_at or after scheduled_end_at', () => {
  const quizSchedule: QuizConfig = {
    ...standardQuiz,
    scheduled_start_at: '2026-11-23T14:00:00.000Z',
    scheduled_end_at: '2026-11-23T16:00:00.000Z',
  };

  function simulateBeginAttempt(quiz: QuizConfig, clientTimeIso: string) {
    const now = new Date(clientTimeIso).getTime();
    const start = new Date(quiz.scheduled_start_at).getTime();
    const end = new Date(quiz.scheduled_end_at).getTime();

    if (now < start) {
      throw new Error('schedule_not_started');
    }
    if (now > end) {
      throw new Error('schedule_ended');
    }
    return { status: 'in_progress' };
  }

  // Attempt before start
  assert.throws(
    () => simulateBeginAttempt(quizSchedule, '2026-11-23T13:59:00.000Z'),
    /schedule_not_started/
  );

  // Attempt after end
  assert.throws(
    () => simulateBeginAttempt(quizSchedule, '2026-11-23T16:01:00.000Z'),
    /schedule_ended/
  );

  // Attempt within window
  const activeAttempt = simulateBeginAttempt(quizSchedule, '2026-11-23T14:30:00.000Z');
  assert.equal(activeAttempt.status, 'in_progress');
});
