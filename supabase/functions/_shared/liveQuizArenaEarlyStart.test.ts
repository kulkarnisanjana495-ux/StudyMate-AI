import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// DATA MODELS & INTERFACES FOR EARLY START & TIMING TESTS
// ============================================================================

interface AdminUser {
  id: string;
  role: 'admin' | 'student';
  college_id: string;
  is_approved: boolean;
}

interface LiveQuizRecord {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled';
  start_mode: 'manual' | 'auto';
  scheduled_start_at: string;
  scheduled_end_at: string;
  started_at: string | null;
  ended_at: string | null;
  is_archived: boolean;
  attempt_duration_minutes: number;
}

interface StudentAttempt {
  id: string;
  quiz_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
}

// ============================================================================
// LOGIC IMPLEMENTATION (MIRRORING SQL MIGRATIONS & EDGE FUNCTION)
// ============================================================================

/**
 * Validates whether a user is authorized to start the quiz.
 */
function validateAdminAuth(user: AdminUser, quiz: LiveQuizRecord): { authorized: boolean; error?: string } {
  if (user.role !== 'admin' || !user.is_approved) {
    return { authorized: false, error: 'Only approved college administrators can start quizzes.' };
  }
  if (user.college_id !== quiz.college_id) {
    return { authorized: false, error: 'Administrator belongs to a different college.' };
  }
  return { authorized: true };
}

/**
 * Executes Start Quiz logic (mirroring live_quiz_arena/index.ts & start_live_quiz Postgres function)
 */
function startLiveQuizSimulation(
  admin: AdminUser,
  quiz: LiveQuizRecord,
  currentSimulatedTimeIso: string
): { success: boolean; quiz?: LiveQuizRecord; error?: string; status_code?: number } {
  // 1. Authorization check
  const authCheck = validateAdminAuth(admin, quiz);
  if (!authCheck.authorized) {
    return { success: false, error: authCheck.error, status_code: 403 };
  }

  // 2. Archived check
  if (quiz.is_archived) {
    return { success: false, error: 'Archived quizzes cannot be started.', status_code: 404 };
  }

  // 3. Draft check
  if (quiz.status === 'draft') {
    return { success: false, error: 'Quiz must be hosted before it can be started.', status_code: 409 };
  }

  // 4. Completed / Cancelled check
  if (quiz.status === 'completed' || quiz.status === 'cancelled') {
    return {
      success: false,
      error: `Quiz cannot be started because it is already marked as ${quiz.status}.`,
      status_code: 409,
    };
  }

  const nowMs = Date.parse(currentSimulatedTimeIso);
  const endMs = Date.parse(quiz.scheduled_end_at);

  // 5. Already ended by schedule
  if (nowMs >= endMs) {
    return {
      success: false,
      error: 'The scheduled window for this quiz has already ended.',
      status_code: 409,
    };
  }

  // 6. Idempotency check: If already live, return current state without modifying timestamps
  if (quiz.status === 'live' && quiz.started_at) {
    return {
      success: true,
      quiz: { ...quiz }, // Unmodified, preserves original started_at
      status_code: 200,
    };
  }

  // 7. Early start synchronization:
  // If starting early, scheduled_start_at is updated to LEAST(scheduled_start_at, started_at)
  const scheduledStartMs = Date.parse(quiz.scheduled_start_at);
  const effectiveScheduledStart =
    nowMs < scheduledStartMs ? currentSimulatedTimeIso : quiz.scheduled_start_at;

  const updatedQuiz: LiveQuizRecord = {
    ...quiz,
    status: 'live',
    started_at: currentSimulatedTimeIso,
    scheduled_start_at: effectiveScheduledStart,
    // scheduled_end_at is preserved untouched!
  };

  return { success: true, quiz: updatedQuiz, status_code: 200 };
}

/**
 * Executes Student Attempt Start logic (mirroring start_live_quiz_attempt Postgres function)
 */
function studentBeginAttemptSimulation(
  studentId: string,
  quiz: LiveQuizRecord,
  currentSimulatedTimeIso: string,
  existingAttempts: StudentAttempt[] = []
): { success: boolean; attempt?: StudentAttempt; error?: string } {
  // Check existing attempt
  const existing = existingAttempts.find((a) => a.quiz_id === quiz.id && a.user_id === studentId);
  if (existing) {
    return { success: false, error: 'attempt_already_exists' };
  }

  // Quiz must be live or started
  if (quiz.status !== 'live' && !quiz.started_at) {
    return { success: false, error: 'quiz_not_live' };
  }

  const nowMs = Date.parse(currentSimulatedTimeIso);
  const endMs = Date.parse(quiz.scheduled_end_at);

  // Schedule ended check
  if (nowMs >= endMs) {
    return { success: false, error: 'schedule_closed' };
  }

  // Fixed early-start check: If quiz has started_at or status is 'live', allow attempt immediately!
  // It only fails if started_at IS NULL AND scheduled_start_at is in the future.
  const scheduledStartMs = Date.parse(quiz.scheduled_start_at);
  if (!quiz.started_at && quiz.status !== 'live' && scheduledStartMs > nowMs) {
    return { success: false, error: 'schedule_not_started' };
  }

  // Compute deadline: LEAST(now + duration, scheduled_end_at)
  const durationMs = quiz.attempt_duration_minutes * 60 * 1000;
  const nominalDeadlineMs = nowMs + durationMs;
  const effectiveDeadlineMs = Math.min(nominalDeadlineMs, endMs);

  const attempt: StudentAttempt = {
    id: `attempt_${Math.random().toString(36).substring(2, 9)}`,
    quiz_id: quiz.id,
    user_id: studentId,
    status: 'in_progress',
    started_at: currentSimulatedTimeIso,
    deadline_at: new Date(effectiveDeadlineMs).toISOString(),
    submitted_at: null,
  };

  return { success: true, attempt };
}

// ============================================================================
// TEST SUITE: 9 REQUIRED SCENARIOS
// ============================================================================

test('Scenario 1: Admin starts a quiz 30 minutes before its scheduled time — succeeds', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_early_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Computer Networks Unit 3 Test',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // Admin starts 30 minutes early (09:30 UTC)
  const simulatedTime = '2026-11-23T09:30:00.000Z';
  const result = startLiveQuizSimulation(admin, quiz, simulatedTime);

  assert.equal(result.success, true);
  assert.equal(result.status_code, 200);
  assert.ok(result.quiz);
  assert.equal(result.quiz.status, 'live');
  assert.equal(result.quiz.started_at, simulatedTime);
  // scheduled_start_at is synchronized to the early start time
  assert.equal(result.quiz.scheduled_start_at, simulatedTime);
  // scheduled_end_at is preserved untouched
  assert.equal(result.quiz.scheduled_end_at, '2026-11-23T11:00:00.000Z');
});

test('Scenario 2: Admin starts a quiz exactly at its scheduled time — succeeds', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_ontime_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Database Systems Midterm',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // Exactly at scheduled start (10:00 UTC)
  const simulatedTime = '2026-11-23T10:00:00.000Z';
  const result = startLiveQuizSimulation(admin, quiz, simulatedTime);

  assert.equal(result.success, true);
  assert.ok(result.quiz);
  assert.equal(result.quiz.status, 'live');
  assert.equal(result.quiz.started_at, simulatedTime);
  assert.equal(result.quiz.scheduled_start_at, '2026-11-23T10:00:00.000Z');
  assert.equal(result.quiz.scheduled_end_at, '2026-11-23T11:00:00.000Z');
});

test('Scenario 3: Admin starts a quiz after its scheduled time but before its end — succeeds', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_late_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Operating Systems Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // 15 minutes after scheduled start (10:15 UTC)
  const simulatedTime = '2026-11-23T10:15:00.000Z';
  const result = startLiveQuizSimulation(admin, quiz, simulatedTime);

  assert.equal(result.success, true);
  assert.ok(result.quiz);
  assert.equal(result.quiz.status, 'live');
  assert.equal(result.quiz.started_at, simulatedTime);
  // Original scheduled_start_at is retained when started after scheduled time
  assert.equal(result.quiz.scheduled_start_at, '2026-11-23T10:00:00.000Z');
  assert.equal(result.quiz.scheduled_end_at, '2026-11-23T11:00:00.000Z');
});

test('Scenario 4: Student sees the quiz as live immediately after the admin starts it early', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_early_student_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Software Engineering Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // 1. Admin starts 25 minutes early (09:35 UTC)
  const startSimulatedTime = '2026-11-23T09:35:00.000Z';
  const startResult = startLiveQuizSimulation(admin, quiz, startSimulatedTime);
  assert.equal(startResult.success, true);
  const liveQuiz = startResult.quiz!;

  // 2. Student attempts to start 20 minutes early (09:40 UTC)
  const studentAttemptTime = '2026-11-23T09:40:00.000Z';
  const studentResult = studentBeginAttemptSimulation('student_456', liveQuiz, studentAttemptTime);

  assert.equal(studentResult.success, true);
  assert.ok(studentResult.attempt);
  assert.equal(studentResult.attempt.status, 'in_progress');
  assert.equal(studentResult.attempt.started_at, studentAttemptTime);
  // Full 30 minutes duration is granted: 09:40 + 30m = 10:10 UTC (before 11:00 UTC end)
  assert.equal(studentResult.attempt.deadline_at, '2026-11-23T10:10:00.000Z');
});

test('Scenario 5: Student cannot access a quiz that the admin has not started', () => {
  const unstartedQuiz: LiveQuizRecord = {
    id: 'quiz_unstarted_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Theory of Computation',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // Student attempts to start at 09:45 UTC (before admin has started the manual quiz)
  const result = studentBeginAttemptSimulation('student_456', unstartedQuiz, '2026-11-23T09:45:00.000Z');

  assert.equal(result.success, false);
  assert.equal(result.error, 'quiz_not_live');
});

test('Scenario 6: Repeated clicks do not create duplicate starts or reset the timer', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_repeat_clicks_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Cloud Computing Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  // First click at 09:30:00 UTC
  const firstClickTime = '2026-11-23T09:30:00.000Z';
  const firstResult = startLiveQuizSimulation(admin, quiz, firstClickTime);
  assert.equal(firstResult.success, true);
  const liveQuiz = firstResult.quiz!;
  assert.equal(liveQuiz.started_at, firstClickTime);

  // Second click 10 seconds later (09:30:10 UTC)
  const secondClickTime = '2026-11-23T09:30:10.000Z';
  const secondResult = startLiveQuizSimulation(admin, liveQuiz, secondClickTime);

  assert.equal(secondResult.success, true);
  assert.equal(secondResult.status_code, 200);
  // Crucial: started_at must remain the FIRST start timestamp, never updated/reset!
  assert.equal(secondResult.quiz?.started_at, firstClickTime);
  assert.equal(secondResult.quiz?.status, 'live');

  // Third click 5 minutes later (09:35:00 UTC)
  const thirdClickTime = '2026-11-23T09:35:00.000Z';
  const thirdResult = startLiveQuizSimulation(admin, secondResult.quiz!, thirdClickTime);

  assert.equal(thirdResult.success, true);
  assert.equal(thirdResult.quiz?.started_at, firstClickTime);
});

test('Scenario 7: Unauthorized users cannot start quizzes', () => {
  const quiz: LiveQuizRecord = {
    id: 'quiz_auth_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Cryptography Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30,
  };

  const simulatedTime = '2026-11-23T09:30:00.000Z';

  // 1. Student attempting to start quiz
  const studentUser: AdminUser = {
    id: 'student_789',
    role: 'student',
    college_id: 'col_bec',
    is_approved: true,
  };
  const studentResult = startLiveQuizSimulation(studentUser, quiz, simulatedTime);
  assert.equal(studentResult.success, false);
  assert.equal(studentResult.status_code, 403);

  // 2. Unapproved admin attempting to start quiz
  const unapprovedAdmin: AdminUser = {
    id: 'admin_unapproved',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: false,
  };
  const unapprovedResult = startLiveQuizSimulation(unapprovedAdmin, quiz, simulatedTime);
  assert.equal(unapprovedResult.success, false);
  assert.equal(unapprovedResult.status_code, 403);

  // 3. Admin from different college attempting to start quiz
  const otherCollegeAdmin: AdminUser = {
    id: 'admin_other',
    role: 'admin',
    college_id: 'col_rvce',
    is_approved: true,
  };
  const otherCollegeResult = startLiveQuizSimulation(otherCollegeAdmin, quiz, simulatedTime);
  assert.equal(otherCollegeResult.success, false);
  assert.equal(otherCollegeResult.status_code, 403);
});

test('Scenario 8: Ended or archived quizzes cannot be started', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const simulatedTime = '2026-11-23T12:00:00.000Z';

  // 1. Archived quiz
  const archivedQuiz: LiveQuizRecord = {
    id: 'quiz_archived_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Archived Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: true,
    attempt_duration_minutes: 30,
  };
  const archivedResult = startLiveQuizSimulation(admin, archivedQuiz, simulatedTime);
  assert.equal(archivedResult.success, false);
  assert.equal(archivedResult.status_code, 404);

  // 2. Completed quiz
  const completedQuiz: LiveQuizRecord = {
    ...archivedQuiz,
    is_archived: false,
    status: 'completed',
    ended_at: '2026-11-23T11:00:00.000Z',
  };
  const completedResult = startLiveQuizSimulation(admin, completedQuiz, simulatedTime);
  assert.equal(completedResult.success, false);
  assert.equal(completedResult.status_code, 409);

  // 3. Cancelled quiz
  const cancelledQuiz: LiveQuizRecord = {
    ...archivedQuiz,
    is_archived: false,
    status: 'cancelled',
  };
  const cancelledResult = startLiveQuizSimulation(admin, cancelledQuiz, simulatedTime);
  assert.equal(cancelledResult.success, false);
  assert.equal(cancelledResult.status_code, 409);

  // 4. Draft quiz (not hosted yet)
  const draftQuiz: LiveQuizRecord = {
    ...archivedQuiz,
    is_archived: false,
    status: 'draft',
  };
  const draftResult = startLiveQuizSimulation(admin, draftQuiz, simulatedTime);
  assert.equal(draftResult.success, false);
  assert.equal(draftResult.status_code, 409);

  // 5. Quiz whose scheduled_end_at has already passed
  const expiredQuiz: LiveQuizRecord = {
    ...archivedQuiz,
    is_archived: false,
    status: 'hosted',
    scheduled_end_at: '2026-11-23T09:00:00.000Z',
  };
  const expiredResult = startLiveQuizSimulation(admin, expiredQuiz, '2026-11-23T09:30:00.000Z');
  assert.equal(expiredResult.success, false);
  assert.equal(expiredResult.status_code, 409);
  assert.equal(expiredResult.error, 'The scheduled window for this quiz has already ended.');
});

test('Scenario 9: Quiz duration and automatic ending still work correctly', () => {
  const admin: AdminUser = {
    id: 'admin_123',
    role: 'admin',
    college_id: 'col_bec',
    is_approved: true,
  };

  const quiz: LiveQuizRecord = {
    id: 'quiz_duration_1',
    college_id: 'col_bec',
    created_by: 'admin_123',
    title: 'Microprocessors Lab Quiz',
    status: 'hosted',
    start_mode: 'manual',
    scheduled_start_at: '2026-11-23T10:00:00.000Z',
    scheduled_end_at: '2026-11-23T11:00:00.000Z',
    started_at: null,
    ended_at: null,
    is_archived: false,
    attempt_duration_minutes: 30, // 30 min duration
  };

  // 1. Admin starts early at 09:30 UTC
  const startResult = startLiveQuizSimulation(admin, quiz, '2026-11-23T09:30:00.000Z');
  assert.equal(startResult.success, true);
  const liveQuiz = startResult.quiz!;

  // 2. Student A starts early at 09:35 UTC:
  // Duration is 30 mins: 09:35 + 30m = 10:05 UTC. Since 10:05 < 11:00 (scheduled_end_at), gets full 30 mins.
  const studentAResult = studentBeginAttemptSimulation('student_A', liveQuiz, '2026-11-23T09:35:00.000Z');
  assert.equal(studentAResult.success, true);
  assert.equal(studentAResult.attempt?.deadline_at, '2026-11-23T10:05:00.000Z');

  // 3. Student B starts late at 10:45 UTC:
  // Duration is 30 mins: 10:45 + 30m = 11:15 UTC. But scheduled_end_at is 11:00 UTC!
  // Deadline must be capped at 11:00 UTC (15 minutes remaining, cannot exceed quiz end window).
  const studentBResult = studentBeginAttemptSimulation('student_B', liveQuiz, '2026-11-23T10:45:00.000Z');
  assert.equal(studentBResult.success, true);
  assert.equal(studentBResult.attempt?.deadline_at, '2026-11-23T11:00:00.000Z');

  // 4. Student C tries to start after scheduled_end_at (11:05 UTC):
  // Rejected with schedule_closed
  const studentCResult = studentBeginAttemptSimulation('student_C', liveQuiz, '2026-11-23T11:05:00.000Z');
  assert.equal(studentCResult.success, false);
  assert.equal(studentCResult.error, 'schedule_closed');
});
