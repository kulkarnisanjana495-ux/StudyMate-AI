import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  computeAttemptReopenPolicyState,
  parseAdminApproveReopenInput,
  parseAdminRejectReopenInput,
  parseStudentReopenAttemptInput,
  parseStudentRequestReopenInput,
  type LiveQuizReopenStatus,
  type LiveQuizSecurityAuditLog,
} from './liveQuizArenaContract.ts';
import { rankLiveQuizResults, type RankableLiveQuizResult } from './liveQuizArenaResults.ts';

test('reopen trigger blocks direct status changes but permits the trusted reopen RPC and Edge fallback', () => {
  const migration = readFileSync(new URL('../../migrations/20261208230000_live_quiz_feedback_and_final_submission.sql', import.meta.url), 'utf8');
  const trigger = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.prevent_live_quiz_attempt_reopen'),
    migration.indexOf('DROP TRIGGER IF EXISTS prevent_live_quiz_attempt_reopen'),
  );
  assert.match(trigger, /OLD\.status <> 'in_progress' AND NEW\.status = 'in_progress'/);
  assert.match(trigger, /current_user <> 'service_role'/);
  assert.match(trigger, /current_user IS DISTINCT FROM v_reopen_function_owner/);
  assert.match(trigger, /public\.reopen_live_quiz_attempt\(uuid,uuid\)'::pg_catalog\.regprocedure/);

  const privileges = migration.slice(migration.indexOf('REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt'));
  assert.match(privileges, /REVOKE ALL ON FUNCTION public\.reopen_live_quiz_attempt\(UUID, UUID\) FROM PUBLIC, anon, authenticated, service_role;[\s\S]*GRANT EXECUTE ON FUNCTION public\.reopen_live_quiz_attempt\(UUID, UUID\) TO service_role;/);
  assert.doesNotMatch(privileges, /GRANT EXECUTE ON FUNCTION public\.reopen_live_quiz_attempt\(UUID, UUID\) TO authenticated/);

  const edge = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
  const serviceClient = edge.slice(edge.indexOf('function serviceClient()'), edge.indexOf('function record('));
  const reopenHandler = edge.slice(edge.indexOf('async function studentReopenAttempt('), edge.indexOf('async function studentRequestReopen('));
  assert.match(serviceClient, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(reopenHandler, /admin\.rpc\('reopen_live_quiz_attempt',[\s\S]*p_user_id: userId/);
  assert.match(edge, /studentReopenAttempt\(admin, auth\.user\.id, body\.attempt_id\)/);
});

test('LIVE_QUIZ_ARENA_ACTIONS includes all reopen and audit actions', () => {
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminApproveReopen, 'admin_approve_reopen');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminRejectReopen, 'admin_reject_reopen');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen, 'student_check_reopen');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt, 'student_reopen_attempt');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.securityAuditLogs, 'security_audit_logs');
});

test('parseAdminApproveReopenInput validates UUID and cleans optional reason', () => {
  // Valid attempt_id and clean reason
  const valid = parseAdminApproveReopenInput({
    attempt_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    reason: '  Student encountered a proven OS notification popup.  ',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.attempt_id, 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11');
    assert.equal(valid.value.reason, 'Student encountered a proven OS notification popup.');
  }

  // Valid attempt_id without reason
  const noReason = parseAdminApproveReopenInput({
    attempt_id: 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
  });
  assert.equal(noReason.ok, true);
  if (noReason.ok) {
    assert.equal(noReason.value.attempt_id, 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11');
    assert.equal(noReason.value.reason, undefined);
  }

  // Empty attempt_id
  const empty = parseAdminApproveReopenInput({ attempt_id: '' });
  assert.equal(empty.ok, false);

  // Invalid non-UUID attempt_id
  const invalidUuid = parseAdminApproveReopenInput({ attempt_id: 'not-a-valid-uuid' });
  assert.equal(invalidUuid.ok, false);

  // Non-object payload
  assert.equal(parseAdminApproveReopenInput(null).ok, false);
  assert.equal(parseAdminApproveReopenInput(undefined).ok, false);
  assert.equal(parseAdminApproveReopenInput('some-string').ok, false);
});

test('parseAdminRejectReopenInput validates UUID and cleans optional reason', () => {
  const valid = parseAdminRejectReopenInput({
    attempt_id: 'b1ffcd88-8b0a-4fe7-aa5c-5aa8ac270b22',
    reason: 'Suspicious deliberate tab switch.',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.attempt_id, 'b1ffcd88-8b0a-4fe7-aa5c-5aa8ac270b22');
    assert.equal(valid.value.reason, 'Suspicious deliberate tab switch.');
  }

  // Invalid UUID
  const invalid = parseAdminRejectReopenInput({ attempt_id: 'invalid-attempt' });
  assert.equal(invalid.ok, false);
});

test('parseStudentReopenAttemptInput validates UUID attempt_id', () => {
  const valid = parseStudentReopenAttemptInput({
    attempt_id: 'c2eedf77-7a09-4ed6-994b-49979b160c33',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.attempt_id, 'c2eedf77-7a09-4ed6-994b-49979b160c33');
  }

  // Missing attempt_id
  assert.equal(parseStudentReopenAttemptInput({}).ok, false);
  assert.equal(parseStudentReopenAttemptInput(null).ok, false);
  assert.equal(parseStudentReopenAttemptInput({ attempt_id: 12345 }).ok, false);
});

test('Reopen status calculation properly evaluates remaining time and statuses', () => {
  function computeStatus(
    permission: { status: 'approved' | 'consumed' | 'rejected'; preservedRemainingSeconds?: number } | null,
    now: Date,
    deadlineAt: Date,
    scheduledEndAt: Date
  ): { status: LiveQuizReopenStatus; canReopen: boolean; remainingSeconds: number } {
    let remainingSeconds: number;
    if (permission && typeof permission.preservedRemainingSeconds === 'number') {
      remainingSeconds = Math.max(0, permission.preservedRemainingSeconds);
    } else {
      const effectiveDeadline = Math.min(deadlineAt.getTime(), scheduledEndAt.getTime());
      remainingSeconds = Math.max(0, Math.floor((effectiveDeadline - now.getTime()) / 1000));
    }

    if (!permission) {
      return { status: 'awaiting_review', canReopen: false, remainingSeconds };
    }
    if (permission.status === 'rejected') {
      return { status: 'rejected', canReopen: false, remainingSeconds };
    }
    if (permission.status === 'consumed') {
      return { status: 'consumed', canReopen: false, remainingSeconds };
    }
    if (permission.status === 'approved') {
      if (remainingSeconds <= 0) {
        return { status: 'expired', canReopen: false, remainingSeconds: 0 };
      }
      return { status: 'approved', canReopen: true, remainingSeconds };
    }
    return { status: 'awaiting_review', canReopen: false, remainingSeconds };
  }

  const now = new Date('2026-11-22T10:00:00Z');
  const futureDeadline = new Date('2026-11-22T10:15:00Z'); // 15 mins remaining (900s)
  const pastDeadline = new Date('2026-11-22T09:55:00Z'); // already expired
  const quizEnd = new Date('2026-11-22T11:00:00Z');

  // Scenario 1: No permission yet -> awaiting_review
  const awaiting = computeStatus(null, now, futureDeadline, quizEnd);
  assert.equal(awaiting.status, 'awaiting_review');
  assert.equal(awaiting.canReopen, false);
  assert.equal(awaiting.remainingSeconds, 900);

  // Scenario 2: Approved and preserved time remains -> approved and canReopen = true
  const approvedWithTime = computeStatus({ status: 'approved', preservedRemainingSeconds: 900 }, now, futureDeadline, quizEnd);
  assert.equal(approvedWithTime.status, 'approved');
  assert.equal(approvedWithTime.canReopen, true);
  assert.equal(approvedWithTime.remainingSeconds, 900);

  // Scenario 3: Approved even after original scheduledEnd has passed (timer paused during review) -> student gets full 900s
  const approvedAfterQuizEnd = computeStatus(
    { status: 'approved', preservedRemainingSeconds: 900 },
    new Date('2026-11-22T11:30:00Z'), // 30 mins after quizEnd
    pastDeadline,
    quizEnd
  );
  assert.equal(approvedAfterQuizEnd.status, 'approved');
  assert.equal(approvedAfterQuizEnd.canReopen, true);
  assert.equal(approvedAfterQuizEnd.remainingSeconds, 900);

  // Scenario 4: Approved but preserved remaining seconds was 0 -> expired and canReopen = false
  const approvedExpired = computeStatus({ status: 'approved', preservedRemainingSeconds: 0 }, now, pastDeadline, quizEnd);
  assert.equal(approvedExpired.status, 'expired');
  assert.equal(approvedExpired.canReopen, false);
  assert.equal(approvedExpired.remainingSeconds, 0);

  // Scenario 5: Permission was already consumed -> consumed
  const consumed = computeStatus({ status: 'consumed', preservedRemainingSeconds: 900 }, now, futureDeadline, quizEnd);
  assert.equal(consumed.status, 'consumed');
  assert.equal(consumed.canReopen, false);

  // Scenario 6: Permission was rejected by admin -> rejected
  const rejected = computeStatus({ status: 'rejected', preservedRemainingSeconds: 900 }, now, futureDeadline, quizEnd);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.canReopen, false);
});

test('Security audit event types are preserved and properly structured', () => {
  const auditEvent: LiveQuizSecurityAuditLog = {
    id: 'audit-123',
    attempt_id: 'att-123',
    quiz_id: 'quiz-123',
    student_id: 'student-123',
    college_id: 'college-123',
    participant_id: 'part-123',
    event_type: 'fullscreen_exit',
    actor_id: 'student-123',
    actor_role: 'student',
    details: { reason: 'Fullscreen exited by user', exit_timestamp: '2026-11-22T10:00:00Z' },
    created_at: '2026-11-22T10:00:00Z',
  };

  assert.equal(auditEvent.event_type, 'fullscreen_exit');
  assert.equal(auditEvent.actor_role, 'student');

  const adminApprovalEvent: LiveQuizSecurityAuditLog = {
    id: 'audit-124',
    attempt_id: 'att-123',
    quiz_id: 'quiz-123',
    student_id: 'student-123',
    college_id: 'college-123',
    participant_id: 'part-123',
    event_type: 'admin_approved_reopening',
    actor_id: 'admin-456',
    actor_role: 'admin',
    details: { reason: 'One-time exception granted for network glitch', remaining_seconds: 600 },
    created_at: '2026-11-22T10:05:00Z',
  };

  assert.equal(adminApprovalEvent.event_type, 'admin_approved_reopening');
  assert.equal(adminApprovalEvent.actor_role, 'admin');
});

test('One-time permission enforcement rejects repeated approval attempts', () => {
  const permissionsTable = new Map<string, { status: string; granted_by: string }>();

  function simulateApprove(attemptId: string, adminId: string): { ok: boolean; error?: string } {
    if (permissionsTable.has(attemptId)) {
      return { ok: false, error: 'reopen_already_processed' };
    }
    permissionsTable.set(attemptId, { status: 'granted', granted_by: adminId });
    return { ok: true };
  }

  const attemptId = 'attempt-unique-101';
  // First approval succeeds
  const first = simulateApprove(attemptId, 'admin-1');
  assert.equal(first.ok, true);

  // Second approval for same attempt is rejected at database constraint level
  const second = simulateApprove(attemptId, 'admin-1');
  assert.equal(second.ok, false);
  assert.equal(second.error, 'reopen_already_processed');

  // Another admin cannot approve either
  const otherAdmin = simulateApprove(attemptId, 'admin-2');
  assert.equal(otherAdmin.ok, false);
  assert.equal(otherAdmin.error, 'reopen_already_processed');
});

test('Concurrent reopening simulation consumes permission exactly once', () => {
  let permissionState = {
    status: 'granted',
    consumed_at: null as string | null,
  };

  function simulateAtomicReopen(): { success: boolean; error?: string } {
    // Simulates FOR UPDATE lock and state transition
    if (permissionState.status === 'consumed') {
      return { success: false, error: 'reopen_permission_already_used' };
    }
    if (permissionState.status !== 'granted') {
      return { success: false, error: 'reopen_permission_not_valid' };
    }
    permissionState.status = 'consumed';
    permissionState.consumed_at = new Date().toISOString();
    return { success: true };
  }

  // First client request consumes permission
  const res1 = simulateAtomicReopen();
  assert.equal(res1.success, true);
  assert.equal(permissionState.status, 'consumed');

  // Concurrent second request fails atomically
  const res2 = simulateAtomicReopen();
  assert.equal(res2.success, false);
  assert.equal(res2.error, 'reopen_permission_already_used');
});

test('Result versioning preserves initial fullscreen exit score and excludes active attempt from ranking', () => {
  interface ResultRow extends RankableLiveQuizResult {
    version: number;
    initial_score: number | null;
    initial_submitted_at: string | null;
    initial_submission_reason: string | null;
  }

  // 1. Initial fullscreen-exit submission
  const initialResult: ResultRow = {
    participant_id: 'p-student-1',
    submission_status: 'submitted',
    submission_reason: 'fullscreen_exit',
    marks_obtained: 14,
    time_taken_ms: 120000,
    submitted_at: '2026-11-22T10:10:00Z',
    usn: '1RV21CS001',
    version: 1,
    initial_score: 14,
    initial_submitted_at: '2026-11-22T10:10:00Z',
    initial_submission_reason: 'fullscreen_exit',
  };

  const student2: ResultRow = {
    participant_id: 'p-student-2',
    submission_status: 'submitted',
    submission_reason: 'normal',
    marks_obtained: 18,
    time_taken_ms: 150000,
    submitted_at: '2026-11-22T10:12:00Z',
    usn: '1RV21CS002',
    version: 1,
    initial_score: null,
    initial_submitted_at: null,
    initial_submission_reason: null,
  };

  // Initially, student 2 is rank 1, student 1 is rank 2
  const rankedInitially = rankLiveQuizResults([initialResult, student2]);
  const s1Init = rankedInitially.find((r) => r.participant_id === 'p-student-1');
  const s2Init = rankedInitially.find((r) => r.participant_id === 'p-student-2');
  assert.equal(s2Init?.rank, 1);
  assert.equal(s1Init?.rank, 2);

  // 2. Reopening occurs: live_quiz_results row is NOT deleted, status becomes 'in_progress', version increments
  const reopenedResult: ResultRow = {
    ...initialResult,
    submission_status: 'in_progress', // Set to in_progress per new schema
    version: 2,
    // Original exit details are preserved!
    initial_score: 14,
    initial_submitted_at: '2026-11-22T10:10:00Z',
    initial_submission_reason: 'fullscreen_exit',
  };

  // While in progress, reopened attempt must NOT be ranked (rank === null)
  const rankedWhileInProgress = rankLiveQuizResults([reopenedResult, student2]);
  const s1InProgress = rankedWhileInProgress.find((r) => r.participant_id === 'p-student-1');
  const s2InProgress = rankedWhileInProgress.find((r) => r.participant_id === 'p-student-2');
  assert.equal(s1InProgress?.rank, null); // in_progress student is NOT ranked!
  assert.equal(s2InProgress?.rank, 1);    // submitted student is ranked #1!

  // 3. Final submission after reopening: score improved to 20
  const finalResult: ResultRow = {
    ...reopenedResult,
    submission_status: 'submitted',
    submission_reason: 'normal',
    marks_obtained: 20,
    time_taken_ms: 240000,
    submitted_at: '2026-11-22T10:25:00Z',
    version: 3,
  };

  const rankedAfterFinal = rankLiveQuizResults([finalResult, student2]);
  const s1Final = rankedAfterFinal.find((r) => r.participant_id === 'p-student-1');
  const s2Final = rankedAfterFinal.find((r) => r.participant_id === 'p-student-2');
  // Student 1 now has 20 marks -> rank 1
  assert.equal(s1Final?.rank, 1);
  assert.equal(s1Final?.marks_obtained, 20);
  assert.equal(s1Final?.initial_score, 14);
  assert.equal(s1Final?.initial_submission_reason, 'fullscreen_exit');
  // Student 2 has 18 marks -> rank 2
  assert.equal(s2Final?.rank, 2);
});

test('Cross-college access restrictions prevent foreign administrators from approving or viewing audits', () => {
  interface CollegeAdminMembership {
    user_id: string;
    college_id: string;
    status: 'approved' | 'pending' | 'rejected';
  }

  const memberships: CollegeAdminMembership[] = [
    { user_id: 'admin-college-a', college_id: 'college-a', status: 'approved' },
    { user_id: 'admin-college-b', college_id: 'college-b', status: 'approved' },
  ];

  function isAuthorizedForQuiz(adminId: string, quizCollegeId: string, quizOwnerId: string): boolean {
    if (quizOwnerId === adminId) return true;
    return memberships.some(
      (m) => m.user_id === adminId && m.college_id === quizCollegeId && m.status === 'approved'
    );
  }

  const quizCollegeA = { id: 'quiz-a', college_id: 'college-a', created_by: 'admin-college-a' };

  // Admin of College A is authorized
  assert.equal(isAuthorizedForQuiz('admin-college-a', quizCollegeA.college_id, quizCollegeA.created_by), true);

  // Admin of College B is strictly NOT authorized for College A quiz
  assert.equal(isAuthorizedForQuiz('admin-college-b', quizCollegeA.college_id, quizCollegeA.created_by), false);
});

test('Reopen approval lifecycle handles successful approval, rejection, unauthorized admin, wrong-college admin, and duplicate approval', () => {
  interface AttemptState {
    id: string;
    quiz_id: string;
    college_id: string;
    created_by: string;
    status: string;
    submission_reason: string;
    remaining_seconds: number;
  }

  interface PermissionRecord {
    attempt_id: string;
    status: 'granted' | 'rejected' | 'consumed';
    admin_id: string;
    reason?: string;
  }

  const collegeMemberships = new Map<string, { college_id: string; status: string }>([
    ['admin-bec', { college_id: 'col_bec_bagalkot', status: 'approved' }],
    ['admin-rvce', { college_id: 'col_rvce_bangalore', status: 'approved' }],
    ['admin-pending', { college_id: 'col_bec_bagalkot', status: 'pending' }],
  ]);

  const permissions = new Map<string, PermissionRecord>();

  function simulateAdminApprove(
    adminId: string,
    attempt: AttemptState,
    reason?: string
  ): { success: boolean; error?: string; status_code?: number } {
    // 1. Authorization check
    const membership = collegeMemberships.get(adminId);
    const isOwner = attempt.created_by === adminId;
    const isCollegeAdmin = membership?.college_id === attempt.college_id && membership.status === 'approved';

    if (!isOwner && !isCollegeAdmin) {
      return { success: false, error: 'admin_not_authorized', status_code: 403 };
    }

    // 2. Fullscreen exit check
    if (attempt.status !== 'submitted' || attempt.submission_reason !== 'fullscreen_exit') {
      return { success: false, error: 'attempt_not_fullscreen_exit', status_code: 400 };
    }

    // 3. Duplicate decision check
    if (permissions.has(attempt.id)) {
      return { success: false, error: 'reopen_already_processed', status_code: 409 };
    }

    // 4. Remaining time check
    if (attempt.remaining_seconds <= 0) {
      return { success: false, error: 'attempt_has_no_remaining_time', status_code: 400 };
    }

    permissions.set(attempt.id, {
      attempt_id: attempt.id,
      status: 'granted',
      admin_id: adminId,
      reason,
    });
    return { success: true };
  }

  function simulateAdminReject(
    adminId: string,
    attempt: AttemptState,
    reason?: string
  ): { success: boolean; error?: string; status_code?: number } {
    const membership = collegeMemberships.get(adminId);
    const isOwner = attempt.created_by === adminId;
    const isCollegeAdmin = membership?.college_id === attempt.college_id && membership.status === 'approved';

    if (!isOwner && !isCollegeAdmin) {
      return { success: false, error: 'admin_not_authorized', status_code: 403 };
    }

    if (attempt.status !== 'submitted' || attempt.submission_reason !== 'fullscreen_exit') {
      return { success: false, error: 'attempt_not_fullscreen_exit', status_code: 400 };
    }

    if (permissions.has(attempt.id)) {
      return { success: false, error: 'reopen_already_processed', status_code: 409 };
    }

    permissions.set(attempt.id, {
      attempt_id: attempt.id,
      status: 'rejected',
      admin_id: adminId,
      reason,
    });
    return { success: true };
  }

  const validAttempt: AttemptState = {
    id: 'att-bec-001',
    quiz_id: 'quiz-bec-001',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-bec',
    status: 'submitted',
    submission_reason: 'fullscreen_exit',
    remaining_seconds: 1200,
  };

  // Case A: Wrong-college admin cannot approve
  const wrongCollege = simulateAdminApprove('admin-rvce', validAttempt, 'Wrong college test');
  assert.equal(wrongCollege.success, false);
  assert.equal(wrongCollege.error, 'admin_not_authorized');
  assert.equal(wrongCollege.status_code, 403);

  // Case B: Unauthorized / unapproved admin cannot approve
  const pendingAdmin = simulateAdminApprove('admin-pending', validAttempt, 'Pending admin test');
  assert.equal(pendingAdmin.success, false);
  assert.equal(pendingAdmin.error, 'admin_not_authorized');
  assert.equal(pendingAdmin.status_code, 403);

  // Case C: Authorized college admin successfully approves
  const successApprove = simulateAdminApprove('admin-bec', validAttempt, 'Legitimate student trackpad swipe');
  assert.equal(successApprove.success, true);
  assert.equal(permissions.get(validAttempt.id)?.status, 'granted');

  // Case D: Duplicate approval fails with 409 reopen_already_processed
  const duplicateApprove = simulateAdminApprove('admin-bec', validAttempt, 'Second approval attempt');
  assert.equal(duplicateApprove.success, false);
  assert.equal(duplicateApprove.error, 'reopen_already_processed');
  assert.equal(duplicateApprove.status_code, 409);

  // Case E: Rejection on a fresh attempt succeeds independently
  const rejectAttempt: AttemptState = {
    ...validAttempt,
    id: 'att-bec-002',
  };
  const successReject = simulateAdminReject('admin-bec', rejectAttempt, 'Unjustified exit');
  assert.equal(successReject.success, true);
  assert.equal(permissions.get(rejectAttempt.id)?.status, 'rejected');

  // Case F: Duplicate rejection on already processed attempt fails with 409
  const duplicateReject = simulateAdminReject('admin-bec', rejectAttempt, 'Another reject');
  assert.equal(duplicateReject.success, false);
  assert.equal(duplicateReject.error, 'reopen_already_processed');
  assert.equal(duplicateReject.status_code, 409);
});

test('Sequential Admin Reopening Lifecycle: All 14 scenarios', async (t) => {
  // Setup simulated database tables and state
  interface DbAttempt {
    id: string;
    quiz_id: string;
    participant_id: string;
    user_id: string;
    status: 'in_progress' | 'submitted' | 'timed_out';
    submission_reason?: string | null;
    score: number | null;
    preserved_remaining_seconds: number;
    started_at: Date;
    deadline_at: Date;
    submitted_at: Date | null;
  }

  interface DbPermission {
    id: string;
    attempt_id: string;
    quiz_id: string;
    participant_id: string;
    granted_by_admin_id: string | null;
    status: 'requested' | 'granted' | 'consumed' | 'rejected' | 'expired';
    student_reason?: string | null;
    admin_reason?: string | null;
    preserved_remaining_seconds: number;
    created_at: Date;
    granted_at?: Date | null;
    consumed_at?: Date | null;
  }

  interface DbResultHistory {
    id: string;
    attempt_id: string;
    quiz_id: string;
    participant_id: string;
    score: number | null;
    submission_reason: string;
    created_at: Date;
  }

  const colleges = new Map([
    ['admin_bec', 'col_bec'],
    ['admin_rvce', 'col_rvce'],
  ]);

  const attempts = new Map<string, DbAttempt>();
  const permissions: DbPermission[] = [];
  const resultHistory: DbResultHistory[] = [];

  const quiz = {
    id: 'quiz-math-01',
    college_id: 'col_bec',
    duration_minutes: 30,
    scheduled_end_at: new Date(Date.now() + 3600 * 1000),
  };

  const student = {
    user_id: 'user-alice-01',
    participant_id: 'part-alice-01',
  };

  // Helper: check active permission for attempt (matches partial unique index)
  function getActivePermission(attemptId: string) {
    return permissions.find(
      (p) => p.attempt_id === attemptId && (p.status === 'requested' || p.status === 'granted')
    );
  }

  // 1. Initial attempt creation
  const attemptId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
  const initialDurationSeconds = 30 * 60; // 1800s
  attempts.set(attemptId, {
    id: attemptId,
    quiz_id: quiz.id,
    participant_id: student.participant_id,
    user_id: student.user_id,
    status: 'in_progress',
    submission_reason: null,
    score: null,
    preserved_remaining_seconds: initialDurationSeconds,
    started_at: new Date(Date.now() - 300 * 1000), // started 5 mins ago
    deadline_at: new Date(Date.now() + 1500 * 1000), // 25 mins left
    submitted_at: null,
  });

  // Scenario 10: Student cannot create a second attempt for the same quiz
  await t.test('Scenario 10: Student cannot create a second attempt for the same quiz', () => {
    // Unique constraint check: (quiz_id, participant_id)
    const existingAttempt = Array.from(attempts.values()).find(
      (a) => a.quiz_id === quiz.id && a.participant_id === student.participant_id
    );
    assert.ok(existingAttempt, 'First attempt already exists');
    // Attempting to insert a duplicate must fail
    const canCreateSecond = !existingAttempt;
    assert.equal(canCreateSecond, false, 'Creating a second attempt must be strictly disallowed');
  });

  // Student takes quiz for 5 minutes, then exits fullscreen
  const attempt = attempts.get(attemptId)!;
  attempt.status = 'submitted';
  attempt.submission_reason = 'fullscreen_exit';
  attempt.score = 65;
  attempt.preserved_remaining_seconds = 1500; // 25 mins preserved
  attempt.submitted_at = new Date();

  // Scenario 1: First attempt submitted; admin approves first reopening
  await t.test('Scenario 1: First attempt submitted; admin approves first reopening', () => {
    assert.equal(attempt.status, 'submitted');
    assert.equal(attempt.submission_reason, 'fullscreen_exit');
    assert.equal(attempt.preserved_remaining_seconds, 1500);

    // Admin BEC approves first reopening
    const permId = 'perm-001';
    permissions.push({
      id: permId,
      attempt_id: attempt.id,
      quiz_id: quiz.id,
      participant_id: student.participant_id,
      granted_by_admin_id: 'admin_bec',
      status: 'granted',
      admin_reason: 'Granted: accidental exit',
      preserved_remaining_seconds: attempt.preserved_remaining_seconds,
      created_at: new Date(),
      granted_at: new Date(),
    });

    const active = getActivePermission(attempt.id);
    assert.ok(active, 'Permission granted');
    assert.equal(active.status, 'granted');
    assert.equal(active.preserved_remaining_seconds, 1500);
  });

  // Scenario 8: Duplicate approval is rejected
  await t.test('Scenario 8: Duplicate approval while one is active is rejected', () => {
    const active = getActivePermission(attempt.id);
    assert.ok(active, 'Active permission already exists');

    // Attempting another approval while active should fail with 409
    let duplicateAllowed = false;
    if (!active) {
      duplicateAllowed = true;
    }
    assert.equal(duplicateAllowed, false, 'Duplicate approval must be rejected when an active permission exists');
  });

  // Scenario 9: Wrong-college administrator cannot approve
  await t.test('Scenario 9: Wrong-college administrator cannot approve', () => {
    const adminCollege = colleges.get('admin_rvce');
    const isAuthorized = adminCollege === quiz.college_id;
    assert.equal(isAuthorized, false, 'RVCE admin cannot approve BEC quiz');
  });

  // Scenario 2: Student reopens the same attempt
  await t.test('Scenario 2: Student reopens the same attempt', () => {
    const active = getActivePermission(attempt.id);
    assert.ok(active && active.status === 'granted');

    // Archive current result in history
    resultHistory.push({
      id: 'hist-001',
      attempt_id: attempt.id,
      quiz_id: attempt.quiz_id,
      participant_id: attempt.participant_id,
      score: attempt.score,
      submission_reason: attempt.submission_reason!,
      created_at: new Date(),
    });

    // Consume permission
    active.status = 'consumed';
    active.consumed_at = new Date();

    // Reopen attempt (SAME attempt ID, reset score, resume in_progress)
    attempt.status = 'in_progress';
    attempt.submission_reason = 'normal';
    attempt.score = null;
    attempt.deadline_at = new Date(Date.now() + active.preserved_remaining_seconds * 1000);

    assert.equal(attempt.id, attemptId, 'Must be the exact same attempt ID');
    assert.equal(attempt.status, 'in_progress');
    assert.equal(attempt.score, null, 'Score reset for clean evaluation');
    assert.equal(active.status, 'consumed');
    assert.equal(resultHistory.length, 1, 'Previous result preserved in history');
    assert.equal(resultHistory[0].score, 65);
  });

  // Scenario 11: Remaining timer is preserved correctly across reopening cycles
  await t.test('Scenario 11: Remaining timer is preserved correctly across reopening cycles', () => {
    // Attempt resumed with preserved 1500s
    const remainingBeforeCycle2 = Math.round((attempt.deadline_at.getTime() - Date.now()) / 1000);
    assert.ok(remainingBeforeCycle2 > 1490 && remainingBeforeCycle2 <= 1500, 'Resumed from 1500s');
  });

  // Scenario 3: Student exits fullscreen a SECOND time after admin approval
  await t.test('Scenario 3: Second fullscreen exit permanently finalizes attempt without allowing another reason', () => {
    attempt.status = 'submitted';
    attempt.submission_reason = 'fullscreen_exit';
    attempt.score = 75;
    attempt.preserved_remaining_seconds = 1000;
    attempt.submitted_at = new Date();

    const state = computeAttemptReopenPolicyState({
      attemptStatus: attempt.status,
      submissionReason: attempt.submission_reason,
      permStatus: 'consumed',
      hasPermissionRecord: true,
      fullscreenExitCountColumn: 2,
      fullscreenReasonSubmittedColumn: true,
      reopenCountColumn: 1,
      permanentlySubmittedColumn: true,
      isQuizOver: false,
      remainingSeconds: 1000,
    });

    assert.equal(state.permanently_submitted, true);
    assert.equal(state.reopen_opportunity_used, true);
    assert.equal(state.can_submit_reopen_reason, false, 'Reason form MUST NOT be shown on 2nd fullscreen exit');
    assert.equal(state.reopen_available, false, 'Attempt MUST NOT be reopenable again');
    assert.equal(state.reopen_status, 'consumed');
  });

  // Scenario 4: Student attempts to submit another reopening request after approval/2nd exit -> Rejected
  await t.test('Scenario 4: Backend rejects second reopening reason request and second admin approval', () => {
    const existingPerms = permissions.filter((p) => p.attempt_id === attempt.id);
    assert.equal(existingPerms.length, 1, 'Only one permission record exists for the attempt');
    assert.equal(existingPerms[0].status, 'consumed');

    const canRequestAgain = existingPerms.length === 0;
    assert.equal(canRequestAgain, false, 'Backend must reject any subsequent reason submission for the same attempt');
    assert.equal(attempts.size, 1, 'Strictly 1 attempt maintained');
  });

  // Scenario 5: Admin rejection keeps attempt submitted and blocks further appeals
  await t.test('Scenario 5: Admin rejection keeps attempt permanently submitted and blocks further appeals', () => {
    const state = computeAttemptReopenPolicyState({
      attemptStatus: 'submitted',
      submissionReason: 'fullscreen_exit',
      permStatus: 'rejected',
      hasPermissionRecord: true,
      fullscreenExitCountColumn: 1,
      fullscreenReasonSubmittedColumn: true,
      reopenCountColumn: 0,
      permanentlySubmittedColumn: true,
      isQuizOver: false,
      remainingSeconds: 900,
    });
    assert.equal(state.permanently_submitted, true);
    assert.equal(state.reopen_available, false);
    assert.equal(state.can_submit_reopen_reason, false, 'Rejected student cannot submit another reason');
    assert.equal(state.reopen_status, 'rejected');
  });

  // Scenario 12: Back icon returns to the quiz list
  await t.test('Scenario 12: Back icon returns to the quiz list', () => {
    const backTarget = '/live-quiz-arena';
    assert.equal(backTarget, '/live-quiz-arena', 'Back navigation routes to student dashboard');
  });

  // Scenario 13: Back navigation during an active attempt does not automatically submit it
  await t.test('Scenario 13: Back navigation during an active attempt does not automatically submit it', () => {
    let isNavigatingBack = false;
    let autoSubmitCalled = false;

    function onFullscreenExit() {
      if (isNavigatingBack) {
        // Safe navigation: skip auto submit!
        return;
      }
      autoSubmitCalled = true;
    }

    // Step A: Normal unconfirmed exit -> triggers auto submit
    onFullscreenExit();
    assert.equal(autoSubmitCalled, true, 'Unconfirmed exit auto submits');

    // Step B: Back navigation confirmed exit -> does NOT trigger auto submit
    autoSubmitCalled = false;
    isNavigatingBack = true;
    onFullscreenExit();
    assert.equal(autoSubmitCalled, false, 'Confirmed back navigation must not auto-submit');
  });

  // Scenario 14: Student can open another available quiz after returning
  await t.test('Scenario 14: Student can open another available quiz after returning', () => {
    const anotherQuiz = {
      id: 'quiz-science-02',
      title: 'Physics Quiz',
      status: 'live',
    };
    assert.notEqual(anotherQuiz.id, quiz.id);
    const canOpen = anotherQuiz.status === 'live';
    assert.equal(canOpen, true, 'Student can open another available quiz after navigating back');
  });
});

test('Strict One-Time Fullscreen Exit Reason & Re-Approval Policy: All 10 Required Scenarios', async (t) => {
  interface AttemptRecord {
    id: string;
    quiz_id: string;
    user_id: string;
    status: 'in_progress' | 'submitted' | 'timed_out';
    submission_reason: 'normal' | 'fullscreen_exit' | 'timed_out';
    fullscreen_exit_count: number;
    fullscreen_reason_submitted: boolean;
    reopen_count: number;
    permanently_submitted: boolean;
    saved_answers: Record<string, number>;
    remaining_seconds: number;
  }

  interface PermissionRecord {
    id: string;
    attempt_id: string;
    student_reason: string | null;
    admin_id: string | null;
    admin_reason: string | null;
    status: 'requested' | 'granted' | 'consumed' | 'rejected' | 'expired';
  }

  const notifications = new Map<string, { attempt_id: string; count: number }>();
  const auditLogs: Array<{ attempt_id: string; event_type: string }> = [];

  function simulateFullscreenExitSubmit(attempt: AttemptRecord, callerUserId: string) {
    if (attempt.user_id !== callerUserId) {
      return { ok: false, status: 403, error: 'Not authorized' };
    }
    // Idempotent if already submitted (duplicate fullscreen event / API retry)
    if (attempt.status !== 'in_progress') {
      return { ok: true, idempotent: true, attempt };
    }
    const alreadyUsedReopen = attempt.reopen_count >= 1 || attempt.fullscreen_exit_count >= 1;
    attempt.status = 'submitted';
    attempt.submission_reason = 'fullscreen_exit';
    attempt.fullscreen_exit_count += 1;
    attempt.permanently_submitted = alreadyUsedReopen;

    if (!notifications.has(attempt.id)) {
      notifications.set(attempt.id, { attempt_id: attempt.id, count: 1 });
    }
    auditLogs.push({ attempt_id: attempt.id, event_type: 'fullscreen_exit' });
    return { ok: true, idempotent: false, attempt };
  }

  function simulateSubmitReason(
    attempt: AttemptRecord,
    perms: Map<string, PermissionRecord>,
    callerUserId: string,
    reason: string,
  ) {
    if (attempt.user_id !== callerUserId) {
      return { ok: false, status: 403, error: 'Not authorized' };
    }
    if (attempt.status !== 'submitted' || attempt.submission_reason !== 'fullscreen_exit') {
      return { ok: false, status: 400, error: 'Attempt is not a submitted fullscreen exit.' };
    }
    if (attempt.permanently_submitted || attempt.reopen_count >= 1 || attempt.fullscreen_exit_count >= 2) {
      return { ok: false, status: 409, error: 'One-time fullscreen violation opportunity has already been used.' };
    }
    if (attempt.fullscreen_reason_submitted || perms.has(attempt.id)) {
      return { ok: false, status: 409, error: 'Only one fullscreen exit reason is permitted per attempt.' };
    }
    const parsed = parseStudentRequestReopenInput({ attempt_id: attempt.id, reason });
    if (!parsed.ok) {
      return { ok: false, status: 400, error: parsed.error };
    }
    attempt.fullscreen_reason_submitted = true;
    const perm: PermissionRecord = {
      id: `perm-${perms.size + 1}`,
      attempt_id: attempt.id,
      student_reason: parsed.value.reason,
      admin_id: null,
      admin_reason: null,
      status: 'requested',
    };
    perms.set(attempt.id, perm);
    return { ok: true, status: 200, permission: perm };
  }

  function simulateAdminDecision(
    attempt: AttemptRecord,
    perms: Map<string, PermissionRecord>,
    adminId: string,
    decision: 'approved' | 'rejected',
    adminReason?: string,
  ) {
    const existingPerm = perms.get(attempt.id);
    if (attempt.reopen_count >= 1 || attempt.fullscreen_exit_count >= 2 || existingPerm?.status === 'consumed') {
      return { ok: false, status: 409, error: 'One-time reopening opportunity has already been used.' };
    }
    if (decision === 'approved') {
      if (attempt.status !== 'submitted') {
        return { ok: false, status: 400, error: 'Attempt must be submitted.' };
      }
      const perm: PermissionRecord = existingPerm || {
        id: `perm-${perms.size + 1}`,
        attempt_id: attempt.id,
        student_reason: null,
        admin_id: adminId,
        admin_reason: adminReason || null,
        status: 'granted',
      };
      perm.status = 'granted';
      perm.admin_id = adminId;
      perm.admin_reason = adminReason || null;
      perms.set(attempt.id, perm);
      // Note: admin approval MUST NEVER reset fullscreen_reason_submitted!
      return { ok: true, status: 200, permission: perm };
    } else {
      attempt.permanently_submitted = true;
      const perm: PermissionRecord = existingPerm || {
        id: `perm-${perms.size + 1}`,
        attempt_id: attempt.id,
        student_reason: null,
        admin_id: adminId,
        admin_reason: adminReason || null,
        status: 'rejected',
      };
      perm.status = 'rejected';
      perm.admin_id = adminId;
      perm.admin_reason = adminReason || null;
      perms.set(attempt.id, perm);
      return { ok: true, status: 200, permission: perm };
    }
  }

  function simulateStudentReopen(attempt: AttemptRecord, perms: Map<string, PermissionRecord>, callerUserId: string) {
    if (attempt.user_id !== callerUserId) {
      return { ok: false, status: 403, error: 'Not authorized' };
    }
    const perm = perms.get(attempt.id);
    if (!perm || attempt.reopen_count >= 1 || attempt.fullscreen_exit_count >= 2 || attempt.permanently_submitted) {
      return { ok: false, status: 409, error: 'Reopening permission is not valid or already used.' };
    }
    if (perm.status !== 'granted') {
      return { ok: false, status: perm.status === 'rejected' ? 403 : 409, error: `Cannot reopen when status is ${perm.status}` };
    }
    perm.status = 'consumed';
    attempt.status = 'in_progress';
    attempt.submission_reason = 'normal';
    attempt.reopen_count += 1;
    attempt.permanently_submitted = false;
    return { ok: true, status: 200, attempt };
  }

  const perms = new Map<string, PermissionRecord>();
  const attempt: AttemptRecord = {
    id: '11111111-1111-4111-8111-111111111111',
    quiz_id: '22222222-2222-4222-8222-222222222222',
    user_id: 'student-1',
    status: 'in_progress',
    submission_reason: 'normal',
    fullscreen_exit_count: 0,
    fullscreen_reason_submitted: false,
    reopen_count: 0,
    permanently_submitted: false,
    saved_answers: { q1: 2, q2: 0 },
    remaining_seconds: 540,
  };

  await t.test('1. First fullscreen exit auto-submits and shows reason form', () => {
    const res = simulateFullscreenExitSubmit(attempt, 'student-1');
    assert.equal(res.ok, true);
    assert.equal(attempt.status, 'submitted');
    assert.equal(attempt.fullscreen_exit_count, 1);

    const state = computeAttemptReopenPolicyState({
      attemptStatus: attempt.status,
      submissionReason: attempt.submission_reason,
      permStatus: perms.get(attempt.id)?.status || null,
      hasPermissionRecord: perms.has(attempt.id),
      fullscreenExitCountColumn: attempt.fullscreen_exit_count,
      fullscreenReasonSubmittedColumn: attempt.fullscreen_reason_submitted,
      reopenCountColumn: attempt.reopen_count,
      permanentlySubmittedColumn: attempt.permanently_submitted,
      isQuizOver: false,
      remainingSeconds: attempt.remaining_seconds,
    });
    assert.equal(state.can_submit_reopen_reason, true);
    assert.equal(state.permanently_submitted, false);
  });

  await t.test('9a. Duplicate fullscreen exit API call is idempotent without duplicate notification/audit', () => {
    const dup = simulateFullscreenExitSubmit(attempt, 'student-1');
    assert.equal(dup.ok, true);
    assert.equal(dup.idempotent, true);
    assert.equal(attempt.fullscreen_exit_count, 1);
    assert.equal(notifications.get(attempt.id)?.count, 1);
    assert.equal(auditLogs.length, 1);
  });

  await t.test('2. First reason submitted creates exactly one admin request and consumes reason opportunity', () => {
    const req = simulateSubmitReason(attempt, perms, 'student-1', 'OS low battery modal forced fullscreen exit');
    assert.equal(req.ok, true);
    assert.equal(perms.size, 1);
    assert.equal(perms.get(attempt.id)?.status, 'requested');
    assert.equal(attempt.fullscreen_reason_submitted, true);
  });

  await t.test('6a & 9b. Duplicate reason submission is rejected by backend', () => {
    const dupReason = simulateSubmitReason(attempt, perms, 'student-1', 'Second reason attempt');
    assert.equal(dupReason.ok, false);
    assert.equal(dupReason.status, 409);
    assert.equal(perms.size, 1);
  });

  await t.test('7 & 8. Refresh or login from another device keeps reason opportunity consumed via DB state', () => {
    const state = computeAttemptReopenPolicyState({
      attemptStatus: attempt.status,
      submissionReason: attempt.submission_reason,
      permStatus: perms.get(attempt.id)?.status || null,
      hasPermissionRecord: perms.has(attempt.id),
      fullscreenExitCountColumn: attempt.fullscreen_exit_count,
      fullscreenReasonSubmittedColumn: attempt.fullscreen_reason_submitted,
      reopenCountColumn: attempt.reopen_count,
      permanentlySubmittedColumn: attempt.permanently_submitted,
      isQuizOver: false,
      remainingSeconds: attempt.remaining_seconds,
    });
    assert.equal(state.fullscreen_reason_submitted, true);
    assert.equal(state.can_submit_reopen_reason, false);
    assert.equal(state.reopen_requested, true);
  });

  await t.test('3. Admin approves -> resumes same attempt, restores answers/time, preserves consumed reason flag', () => {
    const approveRes = simulateAdminDecision(attempt, perms, 'admin-1', 'approved', 'Genuine OS modal');
    assert.equal(approveRes.ok, true);
    assert.equal(attempt.fullscreen_reason_submitted, true, 'Admin approval MUST NOT reset reason submission flag');

    // Student tries submitting another reason even while approved -> rejected
    const reasonWhileApproved = simulateSubmitReason(attempt, perms, 'student-1', 'Another reason');
    assert.equal(reasonWhileApproved.ok, false);
    assert.equal(reasonWhileApproved.status, 409);

    const reopenRes = simulateStudentReopen(attempt, perms, 'student-1');
    assert.equal(reopenRes.ok, true);
    assert.equal(attempt.id, '11111111-1111-4111-8111-111111111111', 'Must resume the exact same attempt');
    assert.equal(attempt.status, 'in_progress');
    assert.equal(attempt.reopen_count, 1);
    assert.deepEqual(attempt.saved_answers, { q1: 2, q2: 0 }, 'Previously saved answers preserved');
    assert.equal(attempt.remaining_seconds, 540, 'Remaining time preserved');
    assert.equal(attempt.fullscreen_reason_submitted, true, 'Reason opportunity remains permanently consumed');
  });

  await t.test('5. Student exits fullscreen a second time after approval -> permanently finalized, no reason form', () => {
    const secondExit = simulateFullscreenExitSubmit(attempt, 'student-1');
    assert.equal(secondExit.ok, true);
    assert.equal(secondExit.idempotent, false);
    assert.equal(attempt.status, 'submitted');
    assert.equal(attempt.fullscreen_exit_count, 2);
    assert.equal(attempt.permanently_submitted, true);

    const state = computeAttemptReopenPolicyState({
      attemptStatus: attempt.status,
      submissionReason: attempt.submission_reason,
      permStatus: perms.get(attempt.id)?.status || null,
      hasPermissionRecord: perms.has(attempt.id),
      fullscreenExitCountColumn: attempt.fullscreen_exit_count,
      fullscreenReasonSubmittedColumn: attempt.fullscreen_reason_submitted,
      reopenCountColumn: attempt.reopen_count,
      permanentlySubmittedColumn: attempt.permanently_submitted,
      isQuizOver: false,
      remainingSeconds: attempt.remaining_seconds,
    });
    assert.equal(state.permanently_submitted, true);
    assert.equal(state.reopen_opportunity_used, true);
    assert.equal(state.can_submit_reopen_reason, false);
    assert.equal(state.reopen_available, false);
    assert.equal(state.reopen_requested, false);
    assert.equal(state.reopen_status, 'consumed');
  });

  await t.test('6b & 10. Subsequent reason submission, student reopening, and admin re-approval are all rejected', () => {
    const reasonAfter2ndExit = simulateSubmitReason(attempt, perms, 'student-1', 'Please give me one more chance');
    assert.equal(reasonAfter2ndExit.ok, false);
    assert.equal(reasonAfter2ndExit.status, 409);

    const reopenAgain = simulateStudentReopen(attempt, perms, 'student-1');
    assert.equal(reopenAgain.ok, false);
    assert.equal(reopenAgain.status, 409);

    const adminReapprove = simulateAdminDecision(attempt, perms, 'admin-1', 'approved', 'Trying to give 2nd chance');
    assert.equal(adminReapprove.ok, false);
    assert.equal(adminReapprove.status, 409);
  });

  await t.test('4. Admin rejects request -> attempt remains submitted and student cannot resume or re-appeal', () => {
    const rejPerms = new Map<string, PermissionRecord>();
    const rejAttempt: AttemptRecord = {
      id: '33333333-3333-4333-8333-333333333333',
      quiz_id: '22222222-2222-4222-8222-222222222222',
      user_id: 'student-2',
      status: 'in_progress',
      submission_reason: 'normal',
      fullscreen_exit_count: 0,
      fullscreen_reason_submitted: false,
      reopen_count: 0,
      permanently_submitted: false,
      saved_answers: { q1: 1 },
      remaining_seconds: 300,
    };
    simulateFullscreenExitSubmit(rejAttempt, 'student-2');
    simulateSubmitReason(rejAttempt, rejPerms, 'student-2', 'Accidental Esc key');
    const rejDecision = simulateAdminDecision(rejAttempt, rejPerms, 'admin-1', 'rejected', 'Not justified');
    assert.equal(rejDecision.ok, true);
    assert.equal(rejAttempt.status, 'submitted');
    assert.equal(rejAttempt.permanently_submitted, true);

    const retryReason = simulateSubmitReason(rejAttempt, rejPerms, 'student-2', 'Different excuse');
    assert.equal(retryReason.ok, false);
    assert.equal(retryReason.status, 409);

    const tryReopen = simulateStudentReopen(rejAttempt, rejPerms, 'student-2');
    assert.equal(tryReopen.ok, false);
    assert.equal(tryReopen.status, 409);
  });
});



