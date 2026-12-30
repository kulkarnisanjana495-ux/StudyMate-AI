import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const timeoutMigration = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261209130000_allow_editing_confirmed_answers.sql'),
  'utf8',
);
const timeoutEdgeFunction = readFileSync(
  resolve(process.cwd(), 'supabase/functions/live-quiz-arena/index.ts'),
  'utf8',
);
const timeoutPage = readFileSync(
  resolve(process.cwd(), 'src/pages/LiveQuizArenaAttemptPage.tsx'),
  'utf8',
);

interface AttemptResponse {
  attempt_id: string;
  quiz_id: string;
  question_id: string;
  selected_option: number | null;
  saved_at: string;
}

interface AttemptState {
  id: string;
  quiz_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  preserved_remaining_seconds: number;
  score: number | null;
  submission_reason: 'normal' | 'fullscreen_exit' | 'timed_out';
}

interface QuizState {
  id: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled';
  scheduled_start_at: string;
  scheduled_end_at: string;
  attempt_duration_minutes: number;
}

// Simulates the authoritative save_live_quiz_attempt_response RPC
function simulateSaveResponse(
  attempt: AttemptState,
  quiz: QuizState,
  responses: Map<string, AttemptResponse>,
  questionId: string,
  selectedOption: number | null,
  now: Date,
  useLegacyScheduledEndCheck = false
): { status: string; saved_at: string } {
  if (quiz.status === 'cancelled') {
    throw new Error('quiz_cancelled');
  }

  if (useLegacyScheduledEndCheck) {
    const isLegacyExpired = attempt.status !== 'in_progress' ||
      new Date(attempt.deadline_at).getTime() <= now.getTime() ||
      new Date(quiz.scheduled_end_at).getTime() <= now.getTime();
    if (isLegacyExpired) {
      throw new Error('attempt_closed');
    }
  }

  // 1. If in_progress and expired, transition to timed_out and return cleanly (transaction commits)
  if (attempt.status === 'in_progress' && new Date(attempt.deadline_at).getTime() <= now.getTime()) {
    attempt.status = 'timed_out';
    attempt.submission_reason = 'timed_out';
    return { status: 'timed_out', saved_at: '' };
  }

  // 2. If already closed, reject with attempt_closed
  if (attempt.status !== 'in_progress') {
    throw new Error('attempt_closed');
  }

  const savedAtIso = now.toISOString();
  if (selectedOption === null) {
    responses.delete(questionId);
  } else {
    responses.set(questionId, {
      attempt_id: attempt.id,
      quiz_id: quiz.id,
      question_id: questionId,
      selected_option: selectedOption,
      saved_at: savedAtIso,
    });
  }

  return { status: attempt.status, saved_at: savedAtIso };
}

// Simulates submit_live_quiz_attempt
function simulateSubmitAttempt(
  attempt: AttemptState,
  responses: Map<string, AttemptResponse>,
  answerKeys: Record<string, number>,
  reason: 'normal' | 'fullscreen_exit' | 'timed_out',
  now: Date
): { status: string; score: number; reason: string } {
  if (attempt.status !== 'in_progress') {
    return { status: attempt.status, score: attempt.score ?? 0, reason: attempt.submission_reason };
  }

  if (now.getTime() > new Date(attempt.deadline_at).getTime()) {
    attempt.status = 'timed_out';
    attempt.submission_reason = 'timed_out';
  } else if (reason === 'fullscreen_exit') {
    attempt.status = 'submitted';
    attempt.submission_reason = 'fullscreen_exit';
  } else {
    attempt.status = 'submitted';
    attempt.submission_reason = 'normal';
  }

  let calculatedScore = 0;
  for (const [qId, resp] of responses.entries()) {
    if (resp.selected_option !== null && resp.selected_option === answerKeys[qId]) {
      calculatedScore += 1;
    }
  }
  attempt.score = calculatedScore;
  return { status: attempt.status, score: calculatedScore, reason: attempt.submission_reason };
}

// Simulates admin reopen execution
function simulateReopenAttempt(
  attempt: AttemptState,
  quiz: QuizState,
  preservedRemainingSeconds: number,
  now: Date
): { status: string; deadline_at: string; remaining_seconds: number } {
  if (quiz.status === 'cancelled') {
    throw new Error('quiz_cancelled');
  }
  if (attempt.status !== 'in_progress') {
    throw new Error('finalized_attempt_cannot_be_reopened');
  }
  if (preservedRemainingSeconds <= 0) {
    throw new Error('reopening_attempted_with_no_remaining_time');
  }

  const newDeadline = new Date(now.getTime() + preservedRemainingSeconds * 1000).toISOString();
  attempt.status = 'in_progress';
  attempt.deadline_at = newDeadline;
  attempt.score = null;
  attempt.submission_reason = 'normal';
  return { status: 'in_progress', deadline_at: newDeadline, remaining_seconds: preservedRemainingSeconds };
}

test('Previously selected answers can be replaced until final submission', () => {
  const attempt: AttemptState = {
    id: 'attempt-edit',
    quiz_id: 'quiz-edit',
    user_id: 'student-edit',
    status: 'in_progress',
    started_at: new Date(Date.now() - 60_000).toISOString(),
    deadline_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    preserved_remaining_seconds: 600,
    score: null,
    submission_reason: 'normal',
  };
  const quiz: QuizState = {
    id: 'quiz-edit',
    status: 'live',
    scheduled_start_at: new Date(Date.now() - 120_000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    attempt_duration_minutes: 30,
  };
  const responses = new Map<string, AttemptResponse>();

  simulateSaveResponse(attempt, quiz, responses, 'question-1', 0, new Date());
  assert.equal(responses.get('question-1')?.selected_option, 0);

  simulateSaveResponse(attempt, quiz, responses, 'question-1', 2, new Date());
  assert.equal(responses.get('question-1')?.selected_option, 2);
  assert.equal(responses.size, 1);

  const submitted = simulateSubmitAttempt(attempt, responses, { 'question-1': 2 }, 'normal', new Date());
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.score, 1);
  assert.throws(() =>
    simulateSaveResponse(attempt, quiz, responses, 'question-1', 0, new Date()),
  /attempt_closed/);
});

test('Answer saving while in_progress succeeds before deadline', () => {
  const quiz: QuizState = {
    id: 'quiz-1',
    status: 'live',
    scheduled_start_at: '2026-11-22T12:00:00Z',
    scheduled_end_at: '2026-11-22T14:00:00Z',
    attempt_duration_minutes: 30,
  };
  const attempt: AttemptState = {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    user_id: 'user-1',
    status: 'in_progress',
    started_at: '2026-11-22T12:10:00Z',
    deadline_at: '2026-11-22T12:40:00Z',
    preserved_remaining_seconds: 1800,
    score: null,
    submission_reason: 'normal',
  };
  const responses = new Map<string, AttemptResponse>();

  const res = simulateSaveResponse(
    attempt,
    quiz,
    responses,
    'q-1',
    2,
    new Date('2026-11-22T12:15:00Z')
  );

  assert.equal(res.status, 'in_progress');
  assert.equal(responses.get('q-1')?.selected_option, 2);
  assert.equal(responses.size, 1);
});

test('Answer saving follows the active attempt deadline even after the quiz window closes', () => {
  const quiz: QuizState = {
    id: 'quiz-assignment-2',
    status: 'completed', // Quiz window closed at 14:00 UTC
    scheduled_start_at: '2026-11-22T12:00:00Z',
    scheduled_end_at: '2026-11-22T14:00:00Z',
    attempt_duration_minutes: 30,
  };
  const attempt: AttemptState = {
    id: 'attempt-affected',
    quiz_id: 'quiz-assignment-2',
    user_id: 'student-affected',
    status: 'in_progress',
    started_at: '2026-11-22T12:58:34Z',
    deadline_at: '2026-11-22T14:53:49Z', // Reopened at 14:25:05 UTC with 1724s preserved
    preserved_remaining_seconds: 1724,
    score: null,
    submission_reason: 'normal',
  };
  const responses = new Map<string, AttemptResponse>();
  // 9 questions already saved previously
  for (let i = 1; i <= 9; i++) {
    responses.set(`q-${i}`, {
      attempt_id: attempt.id,
      quiz_id: quiz.id,
      question_id: `q-${i}`,
      selected_option: (i % 4),
      saved_at: '2026-11-22T12:59:00Z',
    });
  }

  const nowAtReopenedSave = new Date('2026-11-22T14:26:00Z');

  // Under legacy check (using scheduled_end_at), it throws attempt_closed!
  assert.throws(() => {
    simulateSaveResponse(
      attempt,
      quiz,
      responses,
      'q-10',
      1,
      nowAtReopenedSave,
      true // use legacy check
    );
  }, /attempt_closed/);

  // Under corrected authoritative check (using deadline_at), save succeeds!
  attempt.status = 'in_progress'; // restore after legacy simulation
  const result = simulateSaveResponse(
    attempt,
    quiz,
    responses,
    'q-10',
    1,
    nowAtReopenedSave,
    false // use corrected check
  );

  assert.equal(result.status, 'in_progress');
  assert.equal(responses.get('q-10')?.selected_option, 1);
  assert.equal(responses.size, 10);
});

test('Fullscreen auto-submission preserves saved answers and finalized attempts cannot be reopened', () => {
  const quiz: QuizState = {
    id: 'quiz-persisted',
    status: 'live',
    scheduled_start_at: '2026-11-22T12:00:00Z',
    scheduled_end_at: '2026-11-22T14:00:00Z',
    attempt_duration_minutes: 30,
  };
  const attempt: AttemptState = {
    id: 'attempt-persisted',
    quiz_id: 'quiz-persisted',
    user_id: 'student-persisted',
    status: 'in_progress',
    started_at: '2026-11-22T12:58:34Z',
    deadline_at: '2026-11-22T13:28:34Z',
    preserved_remaining_seconds: 1800,
    score: null,
    submission_reason: 'normal',
  };
  const responses = new Map<string, AttemptResponse>();
  const answerKeys: Record<string, number> = {};
  for (let i = 1; i <= 10; i++) {
    answerKeys[`q-${i}`] = 1;
  }

  // 1. Student saves 9 answers
  for (let i = 1; i <= 9; i++) {
    simulateSaveResponse(attempt, quiz, responses, `q-${i}`, 1, new Date(`2026-11-22T12:59:0${i}Z`));
  }
  assert.equal(responses.size, 9);

  // 2. Fullscreen exit occurs at 12:59:49 -> auto submitted
  const submitResult = simulateSubmitAttempt(
    attempt,
    responses,
    answerKeys,
    'fullscreen_exit',
    new Date('2026-11-22T12:59:49Z')
  );
  assert.equal(submitResult.status, 'submitted');
  assert.equal(submitResult.reason, 'fullscreen_exit');
  assert.equal(submitResult.score, 9); // 9 correct answers
  assert.equal(responses.size, 9); // All 9 responses intact

  // 3. Admin review does not reopen a finalized attempt.
  quiz.status = 'completed';
  assert.throws(
    () => simulateReopenAttempt(attempt, quiz, 1724, new Date('2026-11-22T14:25:05Z')),
    /finalized_attempt_cannot_be_reopened/,
  );
  assert.equal(attempt.status, 'submitted');
  assert.equal(responses.size, 9);
  for (let i = 1; i <= 9; i++) {
    assert.equal(responses.get(`q-${i}`)?.selected_option, 1);
  }

  assert.throws(
    () => simulateSaveResponse(attempt, quiz, responses, 'q-10', 1, new Date('2026-11-22T14:26:00Z')),
    /attempt_closed/,
  );
  const duplicateSubmit = simulateSubmitAttempt(
    attempt,
    responses,
    answerKeys,
    'normal',
    new Date('2026-11-22T14:30:00Z'),
  );
  assert.equal(duplicateSubmit.status, 'submitted');
  assert.equal(duplicateSubmit.score, 9);
});

test('Answer saving at or beyond attempt deadline is rejected', () => {
  const quiz: QuizState = {
    id: 'quiz-timed',
    status: 'live',
    scheduled_start_at: '2026-11-22T12:00:00Z',
    scheduled_end_at: '2026-11-22T14:00:00Z',
    attempt_duration_minutes: 30,
  };
  const attempt: AttemptState = {
    id: 'attempt-timed',
    quiz_id: 'quiz-timed',
    user_id: 'student-timed',
    status: 'in_progress',
    started_at: '2026-11-22T12:00:00Z',
    deadline_at: '2026-11-22T12:30:00Z',
    preserved_remaining_seconds: 1800,
    score: null,
    submission_reason: 'normal',
  };
  const responses = new Map<string, AttemptResponse>();

  // 1. First save while expired transitions to timed_out and returns timed_out (transaction commits)
  const res = simulateSaveResponse(
    attempt,
    quiz,
    responses,
    'q-1',
    0,
    new Date('2026-11-22T12:30:01Z'),
    false
  );
  assert.equal(res.status, 'timed_out');
  assert.equal(attempt.status, 'timed_out');

  // 2. Subsequent save on now timed_out attempt throws attempt_closed
  assert.throws(() => {
    simulateSaveResponse(
      attempt,
      quiz,
      responses,
      'q-1',
      0,
      new Date('2026-11-22T12:30:02Z'),
      false
    );
  }, /attempt_closed/);
});

test('Question evaluation timeout returns normally so the timeout update can commit', () => {
  const functionSql = timeoutMigration.match(
    /CREATE OR REPLACE FUNCTION public\.submit_live_quiz_question_response\([\s\S]*?\n\$\$;/,
  )?.[0];
  assert.ok(functionSql, 'question response RPC exists in migration');
  const timeoutBranch = functionSql.match(
    /IF attempt_row\.status = 'in_progress' AND attempt_row\.deadline_at <= clock_timestamp\(\) THEN([\s\S]*?)\n  END IF;/,
  )?.[1];
  assert.ok(timeoutBranch, 'expired-attempt branch exists');
  assert.match(timeoutBranch, /SET status = 'timed_out'/);
  assert.match(timeoutBranch, /RETURN QUERY SELECT[\s\S]*NULL::TIMESTAMPTZ/);
  assert.match(timeoutBranch, /\bRETURN;/);
  assert.doesNotMatch(timeoutBranch, /RAISE EXCEPTION/);
  assert.match(timeoutEdgeFunction, /if \(row\.evaluated_at === null\) return \{ status: 'timed_out' as const \}/);
  assert.match(timeoutPage, /The time limit ended\. Your saved answers were submitted automatically\./);
});
