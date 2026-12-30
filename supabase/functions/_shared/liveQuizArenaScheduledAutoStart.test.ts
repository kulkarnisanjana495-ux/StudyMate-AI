import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// SIMULATION ENGINE: LIVE QUIZ ARENA SCHEDULED AUTO-START & ATTEMPT DURATION
// Mirrors exact SQL migrations & Edge Function handlers
// ============================================================================

interface LiveQuiz {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled';
  start_mode: 'manual' | 'auto';
  scheduled_start_at: string;
  scheduled_end_at: string; // "Last time to start"
  started_at: string | null;
  attempt_duration_minutes: number;
  archived_at: string | null;
  updated_at: string;
}

interface Attempt {
  id: string;
  quiz_id: string;
  user_id: string;
  attempt_number: number;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  saved_answers: Record<string, number>;
}

class LiveQuizArenaSchedulerEngine {
  private quizzes = new Map<string, LiveQuiz>();
  private attempts = new Map<string, Attempt>();

  addQuiz(quiz: LiveQuiz) {
    this.quizzes.set(quiz.id, { ...quiz });
  }

  getQuiz(id: string): LiveQuiz | undefined {
    return this.quizzes.get(id);
  }

  getAttempt(id: string): Attempt | undefined {
    return this.attempts.get(id);
  }

  /**
   * Mirrors public.auto_start_scheduled_live_quizzes()
   * Runs via pg_cron or on API entry points (listQuizzes, getHostQuiz, listAvailableQuizzes, getWaitingRoom)
   * Starts ALL hosted quizzes whose scheduled_start_at has arrived, regardless of start_mode!
   */
  autoStartScheduledQuizzes(currentSimulatedTimeIso: string): number {
    const nowMs = Date.parse(currentSimulatedTimeIso);
    let startedCount = 0;

    for (const [id, quiz] of this.quizzes.entries()) {
      if (
        quiz.status === 'hosted' &&
        quiz.archived_at === null &&
        Date.parse(quiz.scheduled_start_at) <= nowMs &&
        Date.parse(quiz.scheduled_end_at) > nowMs
      ) {
        quiz.status = 'live';
        quiz.started_at = quiz.started_at || currentSimulatedTimeIso;
        quiz.updated_at = currentSimulatedTimeIso;
        this.quizzes.set(id, quiz);
        startedCount++;
      }
    }

    return startedCount;
  }

  /**
   * Mirrors admin early start: start_live_quiz(quiz_id, user_id)
   */
  adminStartQuizEarly(
    quizId: string,
    adminId: string,
    currentSimulatedTimeIso: string
  ): { ok: boolean; error?: string; quiz?: LiveQuiz } {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) return { ok: false, error: 'quiz_not_found' };
    if (quiz.archived_at) return { ok: false, error: 'quiz_archived' };
    if (quiz.created_by !== adminId) return { ok: false, error: 'admin_not_authorized' };

    // Idempotency: if already live, return existing state
    if (quiz.status === 'live') {
      return { ok: true, quiz: { ...quiz } };
    }

    if (quiz.status !== 'hosted') {
      return { ok: false, error: 'quiz_not_hosted' };
    }

    const nowMs = Date.parse(currentSimulatedTimeIso);
    if (Date.parse(quiz.scheduled_end_at) <= nowMs) {
      return { ok: false, error: 'schedule_ended' };
    }

    quiz.status = 'live';
    quiz.started_at = quiz.started_at || currentSimulatedTimeIso;
    // Early start moves effective start to now
    if (nowMs < Date.parse(quiz.scheduled_start_at)) {
      quiz.scheduled_start_at = currentSimulatedTimeIso;
    }
    quiz.updated_at = currentSimulatedTimeIso;
    this.quizzes.set(quizId, quiz);

    return { ok: true, quiz: { ...quiz } };
  }

  /**
   * Mirrors public.start_live_quiz_attempt(quiz_id, user_id) with on-the-fly auto-start fallback
   * and independent attempt_duration_minutes
   */
  startLiveQuizAttempt(
    quizId: string,
    userId: string,
    currentSimulatedTimeIso: string
  ): { ok: boolean; error?: string; attempt?: Attempt } {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) return { ok: false, error: 'quiz_not_found' };
    if (quiz.archived_at) return { ok: false, error: 'quiz_archived' };

    const nowMs = Date.parse(currentSimulatedTimeIso);
    const startMs = Date.parse(quiz.scheduled_start_at);
    const endMs = Date.parse(quiz.scheduled_end_at);

    // On-the-fly time-based fallback: if quiz is hosted and scheduled start has arrived
    if (quiz.status === 'hosted' && startMs <= nowMs && endMs > nowMs) {
      quiz.status = 'live';
      quiz.started_at = quiz.started_at || currentSimulatedTimeIso;
      quiz.updated_at = currentSimulatedTimeIso;
      this.quizzes.set(quizId, quiz);
    }

    // Check if live
    if (quiz.status !== 'live') {
      if (startMs > nowMs) {
        return { ok: false, error: 'schedule_not_started' };
      }
      return { ok: false, error: 'quiz_not_live' };
    }

    // Last time to start check
    if (nowMs >= endMs) {
      return { ok: false, error: 'schedule_ended' };
    }

    // Check existing attempt
    for (const att of this.attempts.values()) {
      if (att.quiz_id === quizId && att.user_id === userId) {
        return { ok: false, error: 'attempt_already_submitted' };
      }
    }

    // Correct independent attempt duration:
    // Student gets attempt_duration_minutes from THEIR start time!
    const deadlineMs = nowMs + quiz.attempt_duration_minutes * 60 * 1000;
    const attempt: Attempt = {
      id: `att_${userId}_${Math.random().toString(36).substring(2, 7)}`,
      quiz_id: quizId,
      user_id: userId,
      attempt_number: 1,
      status: 'in_progress',
      started_at: currentSimulatedTimeIso,
      deadline_at: new Date(deadlineMs).toISOString(),
      submitted_at: null,
      saved_answers: {},
    };

    this.attempts.set(attempt.id, attempt);
    return { ok: true, attempt: { ...attempt } };
  }

  /**
   * Mirrors save_live_quiz_attempt_response(attempt_id, user_id, question_id, option)
   * Strictly evaluates attempt.deadline_at, NOT quiz.scheduled_end_at!
   */
  saveAttemptResponse(
    attemptId: string,
    userId: string,
    questionId: string,
    option: number,
    currentSimulatedTimeIso: string
  ): { ok: boolean; error?: string; status?: string } {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) return { ok: false, error: 'attempt_not_found' };
    if (attempt.user_id !== userId) return { ok: false, error: 'unauthorized' };

    const nowMs = Date.parse(currentSimulatedTimeIso);
    const deadlineMs = Date.parse(attempt.deadline_at);

    if (attempt.status !== 'in_progress') {
      return { ok: false, error: 'attempt_closed' };
    }

    if (nowMs >= deadlineMs) {
      attempt.status = 'timed_out';
      attempt.submitted_at = attempt.deadline_at;
      this.attempts.set(attemptId, attempt);
      return { ok: true, status: 'timed_out' };
    }

    attempt.saved_answers[questionId] = option;
    this.attempts.set(attemptId, attempt);
    return { ok: true, status: 'saved' };
  }

  /**
   * Mirrors finalize_expired_live_quiz_attempts(quiz_id)
   * Only times out attempts whose deadline_at <= now, and only marks quiz completed
   * when scheduled_end_at has passed AND all in-progress attempts have finished!
   */
  finalizeExpiredAttempts(quizId: string, currentSimulatedTimeIso: string): number {
    const nowMs = Date.parse(currentSimulatedTimeIso);
    let finalizedCount = 0;

    for (const [id, att] of this.attempts.entries()) {
      if (att.quiz_id === quizId && att.status === 'in_progress' && Date.parse(att.deadline_at) <= nowMs) {
        att.status = 'timed_out';
        att.submitted_at = att.deadline_at;
        this.attempts.set(id, att);
        finalizedCount++;
      }
    }

    const quiz = this.quizzes.get(quizId);
    if (quiz && (quiz.status === 'live' || quiz.status === 'hosted')) {
      const scheduledEndPassed = Date.parse(quiz.scheduled_end_at) <= nowMs;
      const hasActiveAttempts = Array.from(this.attempts.values()).some(
        (a) => a.quiz_id === quizId && a.status === 'in_progress' && Date.parse(a.deadline_at) > nowMs
      );

      if (scheduledEndPassed && !hasActiveAttempts) {
        quiz.status = 'completed';
        quiz.updated_at = currentSimulatedTimeIso;
        this.quizzes.set(quizId, quiz);
      }
    }

    return finalizedCount;
  }
}

// ============================================================================
// 10 REQUIRED TEST SCENARIOS
// ============================================================================

const BASE_QUIZ: LiveQuiz = {
  id: 'quiz_assignment_6',
  college_id: 'col_bec',
  created_by: 'admin_rakshi',
  title: 'ASSIGNMENT_6',
  status: 'hosted',
  start_mode: 'manual', // Created as Manual Start
  scheduled_start_at: '2026-11-24T12:50:00.000Z', // 6:20 PM IST (UTC 12:50)
  scheduled_end_at: '2026-11-24T14:50:00.000Z',   // 8:20 PM IST (UTC 14:50) - Last time to start
  started_at: null,
  attempt_duration_minutes: 20,                   // 20 minutes attempt timer
  archived_at: null,
  updated_at: '2026-11-24T12:00:00.000Z',
};

test('Scenario 1: Hosted quiz before scheduled time remains unavailable to students', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);

  // Student attempts to start at 6:10 PM IST (10 mins before scheduled start)
  const result = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_1', '2026-11-24T12:40:00.000Z');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'schedule_not_started');

  const quiz = engine.getQuiz('quiz_assignment_6')!;
  assert.equal(quiz.status, 'hosted');
  assert.equal(quiz.started_at, null);
});

test('Scenario 2: Admin can start the quiz early before scheduled time', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);

  // Admin starts early at 6:05 PM IST (15 mins before scheduled start)
  const adminRes = engine.adminStartQuizEarly('quiz_assignment_6', 'admin_rakshi', '2026-11-24T12:35:00.000Z');
  assert.equal(adminRes.ok, true);
  assert.equal(adminRes.quiz?.status, 'live');
  assert.equal(adminRes.quiz?.started_at, '2026-11-24T12:35:00.000Z');

  // Now student can immediately start their attempt
  const studentRes = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_1', '2026-11-24T12:36:00.000Z');
  assert.equal(studentRes.ok, true);
  assert.equal(studentRes.attempt?.status, 'in_progress');
});

test('Scenario 3: Hosted quiz automatically becomes live at its scheduled time without admin interaction', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);

  // Cron / Scheduler runs at 6:20 PM IST (UTC 12:50:00)
  const started = engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');
  assert.equal(started, 1);

  const quiz = engine.getQuiz('quiz_assignment_6')!;
  assert.equal(quiz.status, 'live');
  assert.equal(quiz.started_at, '2026-11-24T12:50:00.000Z');

  // Student can now start attempt immediately
  const studentRes = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_1', '2026-11-24T12:50:05.000Z');
  assert.equal(studentRes.ok, true);
  assert.equal(studentRes.attempt?.status, 'in_progress');
});

test('Scenario 4: Delayed scheduler is recovered by backend time-based fallback', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  // Quiz is still in hosted state at 6:21 PM IST because pg_cron had not run yet
  engine.addQuiz(BASE_QUIZ);

  assert.equal(engine.getQuiz('quiz_assignment_6')!.status, 'hosted');

  // Student clicks "Begin Quiz" at 6:21 PM IST (UTC 12:51:00)
  const studentRes = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_1', '2026-11-24T12:51:00.000Z');
  assert.equal(studentRes.ok, true);

  // Verify the quiz was auto-transitioned on-the-fly to live
  const quiz = engine.getQuiz('quiz_assignment_6')!;
  assert.equal(quiz.status, 'live');
  assert.equal(quiz.started_at, '2026-11-24T12:51:00.000Z');
});

test('Scenario 5: Manual start and automatic start racing do not create duplicate transitions', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);

  // Admin clicked start at 6:19:59 PM IST (UTC 12:49:59)
  const adminRes = engine.adminStartQuizEarly('quiz_assignment_6', 'admin_rakshi', '2026-11-24T12:49:59.000Z');
  assert.equal(adminRes.ok, true);
  const originalStartedAt = adminRes.quiz!.started_at;

  // Auto-start cron runs 1 second later at 6:20:00 PM IST (UTC 12:50:00)
  const count = engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');
  assert.equal(count, 0); // Already live, skipped safely!

  // Original started_at is preserved
  const quiz = engine.getQuiz('quiz_assignment_6')!;
  assert.equal(quiz.status, 'live');
  assert.equal(quiz.started_at, originalStartedAt);
});

test('Scenario 6: Students can begin during the allowed start window', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);
  engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');

  // Student A starts at 6:30 PM IST (UTC 13:00)
  const studentA = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_a', '2026-11-24T13:00:00.000Z');
  assert.equal(studentA.ok, true);
  assert.equal(studentA.attempt?.deadline_at, '2026-11-24T13:20:00.000Z'); // 20 mins

  // Student B starts at 7:45 PM IST (UTC 14:15)
  const studentB = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_b', '2026-11-24T14:15:00.000Z');
  assert.equal(studentB.ok, true);
  assert.equal(studentB.attempt?.deadline_at, '2026-11-24T14:35:00.000Z'); // 20 mins
});

test('Scenario 7: New attempts are rejected after the last-start time', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);
  engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');

  // Student attempts to begin at 8:21 PM IST (UTC 14:51:00) — 1 minute after 8:20 PM cutoff
  const lateStudent = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_late', '2026-11-24T14:51:00.000Z');
  assert.equal(lateStudent.ok, false);
  assert.equal(lateStudent.error, 'schedule_ended');
});

test('Scenario 8: A student starting near the last-start cutoff receives the correct independent attempt duration', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);
  engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');

  // Student starts at 8:15 PM IST (UTC 14:45:00), 5 minutes before scheduled_end_at (8:20 PM)
  const result = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_cutoff', '2026-11-24T14:45:00.000Z');
  assert.equal(result.ok, true);

  // Student must receive FULL 20-minute duration until 8:35 PM IST (UTC 15:05:00), NOT truncated to 8:20 PM!
  assert.equal(result.attempt?.deadline_at, '2026-11-24T15:05:00.000Z');
});

test('Scenario 9: Existing attempts are not incorrectly terminated when the start window closes', () => {
  const engine = new LiveQuizArenaSchedulerEngine();
  engine.addQuiz(BASE_QUIZ);
  engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');

  // Student starts at 8:15 PM IST (UTC 14:45:00) with deadline 8:35 PM (UTC 15:05:00)
  const startRes = engine.startLiveQuizAttempt('quiz_assignment_6', 'student_cutoff', '2026-11-24T14:45:00.000Z');
  assert.equal(startRes.ok, true);
  const attemptId = startRes.attempt!.id;

  // Clock reaches 8:21 PM IST (UTC 14:51:00) — scheduled_end_at (8:20 PM) has closed!
  // Finalizer runs at 8:21 PM:
  engine.finalizeExpiredAttempts('quiz_assignment_6', '2026-11-24T14:51:00.000Z');

  // Attempt is STILL in progress!
  const attCheck = engine.getAttempt(attemptId)!;
  assert.equal(attCheck.status, 'in_progress');

  // Quiz is STILL live (waiting for student attempt to finish)
  const quizCheck = engine.getQuiz('quiz_assignment_6')!;
  assert.equal(quizCheck.status, 'live');

  // Student saves answer at 8:25 PM IST (UTC 14:55:00) — succeeds!
  const saveRes = engine.saveAttemptResponse(attemptId, 'student_cutoff', 'q_1', 2, '2026-11-24T14:55:00.000Z');
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.status, 'saved');

  // At 8:36 PM IST (UTC 15:06:00) — student deadline (8:35 PM) has now expired
  engine.finalizeExpiredAttempts('quiz_assignment_6', '2026-11-24T15:06:00.000Z');

  // Now attempt is timed out and quiz is completed!
  assert.equal(engine.getAttempt(attemptId)!.status, 'timed_out');
  assert.equal(engine.getQuiz('quiz_assignment_6')!.status, 'completed');
});

test('Scenario 10: Other scheduled quizzes continue to work independently', () => {
  const engine = new LiveQuizArenaSchedulerEngine();

  const quizTomorrow: LiveQuiz = {
    ...BASE_QUIZ,
    id: 'quiz_tomorrow',
    title: 'ASSIGNMENT_7',
    scheduled_start_at: '2026-11-25T12:50:00.000Z',
    scheduled_end_at: '2026-11-25T14:50:00.000Z',
  };

  engine.addQuiz(BASE_QUIZ);
  engine.addQuiz(quizTomorrow);

  // Run scheduler for today at 6:20 PM IST (UTC 12:50:00)
  const count = engine.autoStartScheduledQuizzes('2026-11-24T12:50:00.000Z');
  assert.equal(count, 1);

  // Today's quiz is live, tomorrow's quiz remains hosted
  assert.equal(engine.getQuiz('quiz_assignment_6')!.status, 'live');
  assert.equal(engine.getQuiz('quiz_tomorrow')!.status, 'hosted');

  // Tomorrow's quiz rejects student attempts today
  const attRes = engine.startLiveQuizAttempt('quiz_tomorrow', 'student_1', '2026-11-24T12:50:00.000Z');
  assert.equal(attRes.ok, false);
  assert.equal(attRes.error, 'schedule_not_started');
});
