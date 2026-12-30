import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  type LiveQuizReopenStatus,
  type LiveQuizSecurityAuditLog,
} from './liveQuizArenaContract.ts';

// ============================================================================
// SIMULATION ENGINE FOR STRICT QUIZ COMPLETION & DEADLINE ENFORCEMENT
// Mirroring:
// 1. supabase/migrations/20261129180000_reversible_reopen_decisions_and_strict_deadline.sql
// 2. supabase/functions/live-quiz-arena/index.ts
// ============================================================================

interface LiveQuizRecord {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  scheduled_start_at: string;
  scheduled_end_at: string;
  total_marks: number;
}

interface AttemptRecord {
  id: string;
  quiz_id: string;
  student_id: string;
  participant_id: string;
  attempt_number: number;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  submission_reason: 'normal' | 'timed_out' | 'fullscreen_exit' | null;
  saved_answers: Record<string, number>;
  marks_obtained: number;
}

interface ReopenPermissionRecord {
  id: string;
  attempt_id: string;
  quiz_id: string;
  participant_id: string;
  status: 'requested' | 'approved' | 'used' | 'rejected' | 'expired';
  granted_by_admin_id: string | null;
  student_reason: string | null;
  admin_reason: string | null;
  preserved_remaining_seconds: number;
  granted_at: string | null;
  created_at: string;
}

interface AuditLogRecord {
  id: string;
  quiz_id: string;
  attempt_id: string;
  action: string;
  performed_by: string;
  details: Record<string, unknown>;
  created_at: string;
}

export class DeadlineEnforcementEngine {
  quizzes = new Map<string, LiveQuizRecord>();
  attempts = new Map<string, AttemptRecord>();
  permissions = new Map<string, ReopenPermissionRecord>();
  auditLogs: AuditLogRecord[] = [];

  // Helper to record audit logs without overwriting previous history
  log(quizId: string, attemptId: string, action: string, performedBy: string, details: Record<string, unknown>, nowIso: string) {
    this.auditLogs.push({
      id: `audit-${this.auditLogs.length + 1}`,
      quiz_id: quizId,
      attempt_id: attemptId,
      action,
      performed_by: performedBy,
      details,
      created_at: nowIso,
    });
  }

  // 1. Fullscreen exit auto-submit
  onFullscreenExit(attemptId: string, nowIso: string) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt || attempt.status !== 'in_progress') return;

    const quiz = this.quizzes.get(attempt.quiz_id);
    const nowMs = Date.parse(nowIso);
    const deadlineMs = Date.parse(attempt.deadline_at);
    const quizEndMs = quiz ? Date.parse(quiz.scheduled_end_at) : deadlineMs;

    // Remaining duration preserved, capped by quiz scheduled end
    const effectiveDeadlineMs = Math.min(deadlineMs, quizEndMs);
    const preservedSeconds = Math.max(0, Math.floor((effectiveDeadlineMs - nowMs) / 1000));

    attempt.status = 'submitted';
    attempt.submission_reason = 'fullscreen_exit';
    attempt.submitted_at = nowIso;

    this.log(attempt.quiz_id, attempt.id, 'fullscreen_exit_submitted', attempt.student_id, {
      preserved_remaining_seconds: preservedSeconds,
      saved_answers_count: Object.keys(attempt.saved_answers).length,
    }, nowIso);

    return { preservedSeconds };
  }

  // 2. Student requests reopening
  studentRequestReopen(attemptId: string, studentId: string, reason: string, nowIso: string) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) throw new Error('Attempt not found');
    const quiz = this.quizzes.get(attempt.quiz_id);
    if (!quiz) throw new Error('Quiz not found');

    const nowMs = Date.parse(nowIso);
    const quizEndMs = Date.parse(quiz.scheduled_end_at);
    const isQuizOver = quiz.status === 'completed' || quiz.status === 'cancelled' || quiz.status === 'archived' || quizEndMs <= nowMs;

    if (isQuizOver) {
      throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
    }

    if (attempt.submission_reason !== 'fullscreen_exit') {
      throw new Error('Reopening can only be requested for fullscreen exit submissions.');
    }

    const permission: ReopenPermissionRecord = {
      id: `perm-${this.permissions.size + 1}`,
      attempt_id: attemptId,
      quiz_id: quiz.id,
      participant_id: attempt.participant_id,
      status: 'requested',
      granted_by_admin_id: null,
      student_reason: reason,
      admin_reason: null,
      preserved_remaining_seconds: Math.max(0, Math.floor((Date.parse(attempt.deadline_at) - Date.parse(attempt.submitted_at || nowIso)) / 1000)),
      granted_at: null,
      created_at: nowIso,
    };
    this.permissions.set(attemptId, permission);
    return permission;
  }

  // 3. Unified Reversible Decision Logic (Admin)
  adminSetReopenDecision(
    attemptId: string,
    adminId: string,
    targetStatus: 'approved' | 'rejected' | 'pending',
    adminReason: string | null,
    nowIso: string,
  ) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) throw new Error('Attempt not found');
    const quiz = this.quizzes.get(attempt.quiz_id);
    if (!quiz) throw new Error('Quiz not found');

    const nowMs = Date.parse(nowIso);
    const quizEndMs = Date.parse(quiz.scheduled_end_at);
    const isQuizOver = quiz.status === 'completed' || quiz.status === 'cancelled' || quiz.status === 'archived' || quizEndMs <= nowMs;

    let permission = this.permissions.get(attemptId);
    const prevStatus = permission?.status || 'none';

    // STRICT DEADLINE CHECK:
    // Any attempt to set status to 'approved' when quiz is over must be strictly rejected
    if (isQuizOver && targetStatus === 'approved') {
      if (permission && permission.status === 'requested') {
        permission.status = 'expired';
      }
      this.log(quiz.id, attemptId, 'admin_reopen_rejected_post_deadline', adminId, {
        error_code: 'QUIZ_DEADLINE_PASSED',
        quiz_status: quiz.status,
        scheduled_end_at: quiz.scheduled_end_at,
        current_time: nowIso,
      }, nowIso);
      throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
    }

    if (targetStatus === 'approved') {
      const remainingToScheduledEnd = Math.max(0, Math.floor((quizEndMs - nowMs) / 1000));
      const preserved = permission?.preserved_remaining_seconds || Math.max(0, Math.floor((Date.parse(attempt.deadline_at) - Date.parse(attempt.submitted_at || nowIso)) / 1000));
      const finalRemainingSeconds = Math.min(preserved, remainingToScheduledEnd);

      if (finalRemainingSeconds <= 0) {
        if (permission) permission.status = 'expired';
        throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
      }

      if (!permission) {
        permission = {
          id: `perm-${this.permissions.size + 1}`,
          attempt_id: attemptId,
          quiz_id: quiz.id,
          participant_id: attempt.participant_id,
          status: 'approved',
          granted_by_admin_id: adminId,
          student_reason: null,
          admin_reason: adminReason,
          preserved_remaining_seconds: finalRemainingSeconds,
          granted_at: nowIso,
          created_at: nowIso,
        };
        this.permissions.set(attemptId, permission);
      } else {
        permission.status = 'approved';
        permission.granted_by_admin_id = adminId;
        permission.admin_reason = adminReason;
        permission.preserved_remaining_seconds = finalRemainingSeconds;
        permission.granted_at = nowIso;
      }

      const eventType = prevStatus === 'rejected' ? 'admin_reapproved_reopening' : 'admin_approved_reopening';
      this.log(quiz.id, attemptId, eventType, adminId, {
        previous_status: prevStatus,
        new_status: 'approved',
        remaining_seconds: finalRemainingSeconds,
        admin_reason: adminReason,
      }, nowIso);

      return {
        success: true,
        status: 'approved',
        remaining_seconds: finalRemainingSeconds,
      };
    }

    if (targetStatus === 'rejected') {
      // If student was in_progress, safely auto-submit so they cannot continue
      if (attempt.status === 'in_progress') {
        attempt.status = 'submitted';
        attempt.submission_reason = 'fullscreen_exit';
        attempt.submitted_at = nowIso;
      }

      if (!permission) {
        permission = {
          id: `perm-${this.permissions.size + 1}`,
          attempt_id: attemptId,
          quiz_id: quiz.id,
          participant_id: attempt.participant_id,
          status: 'rejected',
          granted_by_admin_id: adminId,
          student_reason: null,
          admin_reason: adminReason,
          preserved_remaining_seconds: 0,
          granted_at: null,
          created_at: nowIso,
        };
        this.permissions.set(attemptId, permission);
      } else {
        permission.status = 'rejected';
        permission.granted_by_admin_id = adminId;
        permission.admin_reason = adminReason;
      }

      this.log(quiz.id, attemptId, 'admin_rejected_reopening', adminId, {
        previous_status: prevStatus,
        new_status: 'rejected',
        admin_reason: adminReason,
      }, nowIso);

      return {
        success: true,
        status: 'rejected',
      };
    }

    // targetStatus === 'pending'
    // If student was in_progress, safely auto-submit so they cannot continue
    if (attempt.status === 'in_progress') {
      attempt.status = 'submitted';
      attempt.submission_reason = 'fullscreen_exit';
      attempt.submitted_at = nowIso;
    }

    if (!permission) {
      permission = {
        id: `perm-${this.permissions.size + 1}`,
        attempt_id: attemptId,
        quiz_id: quiz.id,
        participant_id: attempt.participant_id,
        status: 'requested',
        granted_by_admin_id: adminId,
        student_reason: null,
        admin_reason: adminReason,
        preserved_remaining_seconds: Math.max(0, Math.floor((Date.parse(attempt.deadline_at) - Date.parse(attempt.submitted_at || nowIso)) / 1000)),
        granted_at: null,
        created_at: nowIso,
      };
      this.permissions.set(attemptId, permission);
    } else {
      permission.status = 'requested';
      permission.granted_by_admin_id = adminId;
      permission.admin_reason = adminReason;
    }

    this.log(quiz.id, attemptId, 'admin_moved_reopening_to_pending', adminId, {
      previous_status: prevStatus,
      new_status: 'requested',
      admin_reason: adminReason,
    }, nowIso);

    return {
      success: true,
      status: 'requested',
    };
  }

  adminApproveReopen(attemptId: string, adminId: string, adminReason: string | null, nowIso: string) {
    return this.adminSetReopenDecision(attemptId, adminId, 'approved', adminReason, nowIso);
  }

  adminRejectReopen(attemptId: string, adminId: string, adminReason: string | null, nowIso: string) {
    return this.adminSetReopenDecision(attemptId, adminId, 'rejected', adminReason, nowIso);
  }

  adminResetReopenPending(attemptId: string, adminId: string, adminReason: string | null, nowIso: string) {
    return this.adminSetReopenDecision(attemptId, adminId, 'pending', adminReason, nowIso);
  }

  // 4. Student resumes attempt
  studentReopenAttempt(attemptId: string, studentId: string, nowIso: string) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) throw new Error('Attempt not found');
    const quiz = this.quizzes.get(attempt.quiz_id);
    if (!quiz) throw new Error('Quiz not found');

    const nowMs = Date.parse(nowIso);
    const quizEndMs = Date.parse(quiz.scheduled_end_at);
    const isQuizOver = quiz.status === 'completed' || quiz.status === 'cancelled' || quiz.status === 'archived' || quizEndMs <= nowMs;

    const permission = this.permissions.get(attemptId);

    if (isQuizOver) {
      if (permission && (permission.status === 'requested' || permission.status === 'approved')) {
        permission.status = 'expired';
      }
      throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
    }

    if (!permission || permission.status !== 'approved') {
      throw new Error('No valid approved reopening permission found.');
    }

    const newDeadlineMs = Math.min(nowMs + permission.preserved_remaining_seconds * 1000, quizEndMs);
    attempt.status = 'in_progress';
    attempt.deadline_at = new Date(newDeadlineMs).toISOString();
    attempt.submission_reason = null;
    attempt.submitted_at = null;
    attempt.attempt_number += 1;

    permission.status = 'used';

    this.log(quiz.id, attemptId, 'student_reopened_attempt', studentId, {
      new_deadline_at: attempt.deadline_at,
      attempt_number: attempt.attempt_number,
    }, nowIso);

    return {
      attempt,
      answers: { ...attempt.saved_answers },
    };
  }

  // 5. Admin extends quiz time
  extendQuizTime(quizId: string, adminId: string, addedMinutes: number, nowIso: string) {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');

    const nowMs = Date.parse(nowIso);
    const prevEndMs = Date.parse(quiz.scheduled_end_at);

    // CRITICAL: Block extension if quiz is completed or deadline passed
    if (quiz.status === 'completed' || prevEndMs <= nowMs) {
      throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
    }
    if (quiz.status === 'cancelled') {
      throw new Error('This quiz has been cancelled.');
    }
    if (quiz.status === 'archived') {
      throw new Error('This quiz has been archived and cannot be extended.');
    }

    const newEndMs = prevEndMs + addedMinutes * 60 * 1000;
    quiz.scheduled_end_at = new Date(newEndMs).toISOString();

    let affectedCount = 0;
    for (const attempt of this.attempts.values()) {
      if (attempt.quiz_id === quizId && attempt.status === 'in_progress') {
        const currentDeadlineMs = Date.parse(attempt.deadline_at);
        const extendedDeadlineMs = Math.min(currentDeadlineMs + addedMinutes * 60 * 1000, newEndMs);
        attempt.deadline_at = new Date(extendedDeadlineMs).toISOString();
        affectedCount++;
      }
    }

    this.log(quizId, '', 'quiz_time_extended', adminId, {
      added_minutes: addedMinutes,
      new_scheduled_end_at: quiz.scheduled_end_at,
      affected_attempt_count: affectedCount,
    }, nowIso);

    return {
      success: true,
      new_scheduled_end_at: quiz.scheduled_end_at,
      added_minutes: addedMinutes,
      affected_attempt_count: affectedCount,
    };
  }

  // 6. Student begins attempt
  beginAttempt(quizId: string, studentId: string, nowIso: string) {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');

    const nowMs = Date.parse(nowIso);
    const quizEndMs = Date.parse(quiz.scheduled_end_at);
    if (quiz.status === 'completed' || quiz.status === 'cancelled' || quiz.status === 'archived' || quizEndMs <= nowMs) {
      throw new Error('QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
    }

    const attempt: AttemptRecord = {
      id: `attempt-${this.attempts.size + 1}`,
      quiz_id: quizId,
      student_id: studentId,
      participant_id: `part-${studentId}`,
      attempt_number: 1,
      status: 'in_progress',
      started_at: nowIso,
      deadline_at: new Date(Math.min(nowMs + 30 * 60 * 1000, quizEndMs)).toISOString(),
      submitted_at: null,
      submission_reason: null,
      saved_answers: {},
      marks_obtained: 0,
    };
    this.attempts.set(attempt.id, attempt);
    return attempt;
  }

  // 7. Save answer response
  saveAttemptResponse(attemptId: string, questionId: string, selectedOption: number) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt || attempt.status !== 'in_progress') {
      throw new Error('This quiz attempt is closed.');
    }
    attempt.saved_answers[questionId] = selectedOption;
    return { ok: true };
  }
}

// ============================================================================
// THE 14 MANDATORY VERIFICATION SCENARIOS
// ============================================================================

test('Scenario 1: Active quiz: Pending -> Approved works', () => {
  const engine = new DeadlineEnforcementEngine();
  const startTime = '2026-11-29T10:00:00.000Z';
  const scheduledEndTime = '2026-11-29T11:00:00.000Z';

  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Operating Systems',
    status: 'live',
    scheduled_start_at: startTime,
    scheduled_end_at: scheduledEndTime,
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.saveAttemptResponse(attempt.id, 'q1', 2);
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');

  // Student appeal -> status: requested (Pending)
  const perm = engine.studentRequestReopen(attempt.id, 'student-1', 'Accidental swipe', '2026-11-29T10:16:00.000Z');
  assert.equal(perm.status, 'requested');

  // Admin approves: Pending -> Approved
  const res = engine.adminApproveReopen(attempt.id, 'admin-1', 'Approved swipe', '2026-11-29T10:20:00.000Z');
  assert.equal(res.status, 'approved');
  assert.equal(perm.status, 'approved');
  assert.equal(perm.granted_by_admin_id, 'admin-1');

  // Attempt status itself is NOT automatically in_progress until student resumes
  assert.equal(attempt.status, 'submitted');

  // Student can now resume attempt
  const resume = engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:22:00.000Z');
  assert.equal(resume.attempt.status, 'in_progress');
  assert.deepEqual(resume.answers, { q1: 2 });
});

test('Scenario 2: Active quiz: Pending -> Rejected works', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Computer Networks',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');
  const perm = engine.studentRequestReopen(attempt.id, 'student-1', 'Phone notification', '2026-11-29T10:16:00.000Z');
  assert.equal(perm.status, 'requested');

  // Admin rejects: Pending -> Rejected
  const res = engine.adminRejectReopen(attempt.id, 'admin-1', 'Integrity breach', '2026-11-29T10:20:00.000Z');
  assert.equal(res.status, 'rejected');
  assert.equal(perm.status, 'rejected');

  // Student cannot resume
  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:22:00.000Z'),
    { message: 'No valid approved reopening permission found.' }
  );
});

test('Scenario 3: Active quiz: Approved -> Rejected works and safely submits active attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Database Systems',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.saveAttemptResponse(attempt.id, 'q1', 1);
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Accidental exit', '2026-11-29T10:16:00.000Z');
  engine.adminApproveReopen(attempt.id, 'admin-1', 'Approved', '2026-11-29T10:20:00.000Z');

  // Student resumes attempt (now in_progress)
  engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:21:00.000Z');
  assert.equal(attempt.status, 'in_progress');

  // Admin revokes approval: Approved -> Rejected
  const revokeRes = engine.adminRejectReopen(attempt.id, 'admin-1', 'Revoking due to audit log review', '2026-11-29T10:25:00.000Z');
  assert.equal(revokeRes.status, 'rejected');

  // Attempt must be safely auto-submitted so student cannot continue answering
  assert.equal(attempt.status, 'submitted');
  assert.equal(attempt.submission_reason, 'fullscreen_exit');
  assert.equal(attempt.saved_answers['q1'], 1, 'Saved answers preserved');

  // Further answers cannot be submitted
  assert.throws(
    () => engine.saveAttemptResponse(attempt.id, 'q2', 3),
    { message: 'This quiz attempt is closed.' }
  );
});

test('Scenario 4: Active quiz: Approved -> Pending works and safely submits active attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Software Engineering',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Exit appeal', '2026-11-29T10:16:00.000Z');
  engine.adminApproveReopen(attempt.id, 'admin-1', 'Approved', '2026-11-29T10:20:00.000Z');

  // Student resumes attempt
  engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:21:00.000Z');
  assert.equal(attempt.status, 'in_progress');

  // Admin moves Approved -> Pending
  const pendingRes = engine.adminResetReopenPending(attempt.id, 'admin-1', 'Need further review', '2026-11-29T10:25:00.000Z');
  assert.equal(pendingRes.status, 'requested');

  // Student attempt safely submitted
  assert.equal(attempt.status, 'submitted');
  // Student cannot resume while pending
  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:26:00.000Z'),
    { message: 'No valid approved reopening permission found.' }
  );
});

test('Scenario 5: Active quiz: Rejected -> Pending works', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Compiler Design',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Accidental exit', '2026-11-29T10:16:00.000Z');
  engine.adminRejectReopen(attempt.id, 'admin-1', 'Initially declined', '2026-11-29T10:20:00.000Z');

  // Rejected -> Pending
  const pendingRes = engine.adminResetReopenPending(attempt.id, 'admin-1', 'Reconsidering appeal', '2026-11-29T10:25:00.000Z');
  assert.equal(pendingRes.status, 'requested');

  const perm = engine.permissions.get(attempt.id)!;
  assert.equal(perm.status, 'requested');

  // Student remains unable to resume until an explicit approval is made
  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:26:00.000Z'),
    { message: 'No valid approved reopening permission found.' }
  );
});

test('Scenario 6: Active quiz: Rejected -> Approved works and resumes same eligible attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Theory of Computation',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:05:00.000Z');
  engine.saveAttemptResponse(attempt.id, 'q1', 3);
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:15:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Accidental exit', '2026-11-29T10:16:00.000Z');
  engine.adminRejectReopen(attempt.id, 'admin-1', 'Initially rejected', '2026-11-29T10:20:00.000Z');

  // Rejected -> Approved
  const approveRes = engine.adminApproveReopen(attempt.id, 'admin-1', 'Second review: appeal accepted', '2026-11-29T10:25:00.000Z');
  assert.equal(approveRes.status, 'approved');

  // Audit log confirms admin_reapproved_reopening
  const audit = engine.auditLogs.find((l) => l.action === 'admin_reapproved_reopening');
  assert.ok(audit, 'Audit log recorded admin_reapproved_reopening');

  // Student resumes the same eligible attempt with saved answers
  const resume = engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:26:00.000Z');
  assert.equal(resume.attempt.status, 'in_progress');
  assert.equal(resume.attempt.id, attempt.id, 'Same attempt resumed');
  assert.equal(resume.answers['q1'], 3, 'Saved answers preserved');
});

test('Scenario 7: Ended quiz: Pending -> Approved is rejected with QUIZ_DEADLINE_PASSED', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Computer Architecture',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:40:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:50:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Swipe gesture', '2026-11-29T10:51:00.000Z');

  // Clock is now 11:01 (1 min AFTER deadline)
  assert.throws(
    () => engine.adminApproveReopen(attempt.id, 'admin-1', 'Approving late', '2026-11-29T11:01:00.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );

  // Attempt remains submitted and permission marked expired
  assert.equal(attempt.status, 'submitted');
  assert.equal(engine.permissions.get(attempt.id)?.status, 'expired');
});

test('Scenario 8: Ended quiz: Rejected -> Approved is rejected with QUIZ_DEADLINE_PASSED', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Web Technologies',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:40:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:50:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Exit', '2026-11-29T10:51:00.000Z');
  engine.adminRejectReopen(attempt.id, 'admin-1', 'Declined', '2026-11-29T10:55:00.000Z');

  // Quiz ends at 11:00. Admin tries to reapprove at 11:05
  assert.throws(
    () => engine.adminApproveReopen(attempt.id, 'admin-1', 'Reapprove after deadline', '2026-11-29T11:05:00.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );
});

test('Scenario 9: Ended quiz: Approved -> Pending must not reopen the attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Information Security',
    status: 'completed',
    scheduled_start_at: '2026-11-29T09:00:00.000Z',
    scheduled_end_at: '2026-11-29T10:00:00.000Z',
    total_marks: 100,
  });

  const attempt: AttemptRecord = {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    student_id: 'student-1',
    participant_id: 'part-student-1',
    attempt_number: 1,
    status: 'submitted',
    started_at: '2026-11-29T09:10:00.000Z',
    deadline_at: '2026-11-29T09:40:00.000Z',
    submitted_at: '2026-11-29T09:35:00.000Z',
    submission_reason: 'fullscreen_exit',
    saved_answers: { q1: 1 },
    marks_obtained: 10,
  };
  engine.attempts.set(attempt.id, attempt);
  engine.permissions.set(attempt.id, {
    id: 'perm-1',
    attempt_id: attempt.id,
    quiz_id: 'quiz-1',
    participant_id: 'part-student-1',
    status: 'approved',
    granted_by_admin_id: 'admin-1',
    student_reason: 'Exit',
    admin_reason: 'Granted',
    preserved_remaining_seconds: 300,
    granted_at: '2026-11-29T09:38:00.000Z',
    created_at: '2026-11-29T09:36:00.000Z',
  });

  // Admin moves Approved -> Pending on completed quiz
  const res = engine.adminResetReopenPending(attempt.id, 'admin-1', 'Resetting', '2026-11-29T10:15:00.000Z');
  assert.equal(res.status, 'requested');

  // Attempt MUST NOT be reopened
  assert.equal(attempt.status, 'submitted');
  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:16:00.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );
});

test('Scenario 10: Ended quiz: Approved -> Rejected must not reopen the attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Cloud Computing',
    status: 'completed',
    scheduled_start_at: '2026-11-29T09:00:00.000Z',
    scheduled_end_at: '2026-11-29T10:00:00.000Z',
    total_marks: 100,
  });

  const attempt: AttemptRecord = {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    student_id: 'student-1',
    participant_id: 'part-student-1',
    attempt_number: 1,
    status: 'submitted',
    started_at: '2026-11-29T09:10:00.000Z',
    deadline_at: '2026-11-29T09:40:00.000Z',
    submitted_at: '2026-11-29T09:35:00.000Z',
    submission_reason: 'fullscreen_exit',
    saved_answers: { q1: 1 },
    marks_obtained: 10,
  };
  engine.attempts.set(attempt.id, attempt);

  const res = engine.adminRejectReopen(attempt.id, 'admin-1', 'Late revocation', '2026-11-29T10:15:00.000Z');
  assert.equal(res.status, 'rejected');
  assert.equal(attempt.status, 'submitted');
});

test('Scenario 11: Ended quiz: Admin cannot extend or reopen an attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Machine Learning',
    status: 'completed',
    scheduled_start_at: '2026-11-29T09:00:00.000Z',
    scheduled_end_at: '2026-11-29T10:00:00.000Z',
    total_marks: 100,
  });

  // Admin cannot extend time
  assert.throws(
    () => engine.extendQuizTime('quiz-1', 'admin-1', 10, '2026-11-29T10:05:00.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );
});

test('Scenario 12: Ended quiz: Student cannot resume an attempt', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Cybersecurity',
    status: 'completed',
    scheduled_start_at: '2026-11-29T09:00:00.000Z',
    scheduled_end_at: '2026-11-29T10:00:00.000Z',
    total_marks: 100,
  });

  const attempt: AttemptRecord = {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    student_id: 'student-1',
    participant_id: 'part-student-1',
    attempt_number: 1,
    status: 'submitted',
    started_at: '2026-11-29T09:10:00.000Z',
    deadline_at: '2026-11-29T09:40:00.000Z',
    submitted_at: '2026-11-29T09:35:00.000Z',
    submission_reason: 'fullscreen_exit',
    saved_answers: { q1: 1 },
    marks_obtained: 10,
  };
  engine.attempts.set(attempt.id, attempt);

  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T10:05:00.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );
});

test('Scenario 13: Admin approval and deadline expiry happening simultaneously cannot bypass deadline', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Parallel Programming',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-1', '2026-11-29T10:40:00.000Z');
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:50:00.000Z');
  engine.studentRequestReopen(attempt.id, 'student-1', 'Accidental window switch', '2026-11-29T10:51:00.000Z');

  // Approval at 10:59:59 succeeds
  const resValid = engine.adminApproveReopen(attempt.id, 'admin-1', 'Valid', '2026-11-29T10:59:59.000Z');
  assert.equal(resValid.success, true);

  // At exactly 11:00:00 or 11:00:01, any simultaneous or subsequent approval is blocked
  assert.throws(
    () => engine.adminApproveReopen(attempt.id, 'admin-2', 'Blocked', '2026-11-29T11:00:01.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );

  // Even for the already-approved permission, student cannot resume once 11:00:00 has passed
  assert.throws(
    () => engine.studentReopenAttempt(attempt.id, 'student-1', '2026-11-29T11:00:05.000Z'),
    { message: 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' }
  );
});

test('Scenario 14: Previously saved answers, results, and audit history remain intact', () => {
  const engine = new DeadlineEnforcementEngine();
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'col-bec',
    created_by: 'admin-1',
    title: 'Microprocessors',
    status: 'live',
    scheduled_start_at: '2026-11-29T10:00:00.000Z',
    scheduled_end_at: '2026-11-29T11:00:00.000Z',
    total_marks: 100,
  });

  const attempt = engine.beginAttempt('quiz-1', 'student-completed', '2026-11-29T10:05:00.000Z');
  engine.saveAttemptResponse(attempt.id, 'q1', 3);
  engine.saveAttemptResponse(attempt.id, 'q2', 1);
  engine.saveAttemptResponse(attempt.id, 'q3', 0);

  // Fullscreen exit occurs at 10:20:
  engine.onFullscreenExit(attempt.id, '2026-11-29T10:20:00.000Z');
  // Student requests reopening:
  engine.studentRequestReopen(attempt.id, 'student-completed', 'Accidental swipe', '2026-11-29T10:22:00.000Z');
  // Admin approves:
  engine.adminApproveReopen(attempt.id, 'admin-1', 'Approved 1 more chance', '2026-11-29T10:25:00.000Z');
  // Student resumes:
  engine.studentReopenAttempt(attempt.id, 'student-completed', '2026-11-29T10:26:00.000Z');
  // Student answers another question:
  engine.saveAttemptResponse(attempt.id, 'q4', 2);

  // Student normal submits at 10:45:
  attempt.marks_obtained = 85;
  attempt.status = 'submitted';
  attempt.submission_reason = 'normal';
  attempt.submitted_at = '2026-11-29T10:45:00.000Z';
  engine.log('quiz-1', attempt.id, 'attempt_submitted', 'student-completed', { marks: 85 }, '2026-11-29T10:45:00.000Z');

  // Snapshot before deadline
  const savedAnswersSnapshot = { ...attempt.saved_answers };
  const scoreSnapshot = attempt.marks_obtained;
  const submittedAtSnapshot = attempt.submitted_at;
  const reasonSnapshot = attempt.submission_reason;
  const auditLogsSnapshot = [...engine.auditLogs];

  // Deadline passes and quiz completes
  const postDeadline = '2026-11-29T11:15:00.000Z';
  const quiz = engine.quizzes.get('quiz-1')!;
  quiz.status = 'completed';

  // Any attempt to modify or save answers fails
  assert.throws(
    () => engine.saveAttemptResponse(attempt.id, 'q5', 1),
    { message: 'This quiz attempt is closed.' }
  );

  // Any attempt to reapprove after deadline fails with QUIZ_DEADLINE_PASSED
  assert.throws(
    () => engine.adminApproveReopen(attempt.id, 'admin-1', 'Post-deadline grant', postDeadline),
    { message: /QUIZ_DEADLINE_PASSED/ }
  );

  // Verifying immutability:
  assert.deepEqual(attempt.saved_answers, savedAnswersSnapshot, 'Saved answers must remain identical');
  assert.equal(attempt.marks_obtained, scoreSnapshot, 'Marks obtained must remain intact');
  assert.equal(attempt.submitted_at, submittedAtSnapshot, 'Submitted timestamp must not be overwritten');
  assert.equal(attempt.submission_reason, reasonSnapshot, 'Submission reason must not change');
  assert.equal(attempt.status, 'submitted', 'Status must remain submitted');

  // Verify all audit logs recorded in order and preserved
  assert.ok(engine.auditLogs.length > 0, 'Audit logs recorded');
  assert.equal(engine.auditLogs.length, auditLogsSnapshot.length + 1, 'New rejection log appended without losing prior logs');
  assert.equal(engine.auditLogs[engine.auditLogs.length - 1].action, 'admin_reopen_rejected_post_deadline');
});
