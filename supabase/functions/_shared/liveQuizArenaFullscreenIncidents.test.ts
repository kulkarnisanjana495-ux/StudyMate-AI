import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStudentIncidentNotificationMessage,
  calculateDeductedFinalScore,
  computeMultiIncidentReopenPolicyState,
  formatElapsedDuration,
  parseAdminReviewFullscreenIncidentInput,
  parseLiveQuizDraftInput,
  type LiveQuizFullscreenIncident,
} from './liveQuizArenaContract.ts';

const VALID_INC_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VALID_ATTEMPT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VALID_QUIZ_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VALID_PARTICIPANT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VALID_STUDENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function makeIncident(overrides: Partial<LiveQuizFullscreenIncident> = {}): LiveQuizFullscreenIncident {
  return {
    id: VALID_INC_ID,
    college_id: 'col_rvce_bengaluru',
    quiz_id: VALID_QUIZ_ID,
    attempt_id: VALID_ATTEMPT_ID,
    participant_id: VALID_PARTICIPANT_ID,
    student_id: VALID_STUDENT_ID,
    incident_number: 1,
    fullscreen_exited_at: '2026-12-08T10:00:00.000Z',
    reason_deadline_at: '2026-12-08T10:05:00.000Z',
    reason_submitted_at: null,
    elapsed_seconds: null,
    submitted_within_deadline: null,
    student_reason: null,
    status: 'pending_reason',
    admin_decision: null,
    admin_id: null,
    admin_decision_reason: null,
    admin_decision_at: null,
    deduction_marks: 0,
    reentry_approved_at: null,
    reentry_resumed_at: null,
    preserved_remaining_seconds: 900,
    score_at_exit: 40,
    ...overrides,
  };
}

test('Tests 1-7: Quiz reason deadline setting, elapsed duration calculation, within/after deadline checks & notification text', () => {
  const validDraft = parseLiveQuizDraftInput({
    college_id: 'col_rvce_bengaluru',
    title: 'Operating Systems Mid-Term',
    description: 'Unit 1 & 2 assessment',
    subject: 'Operating Systems',
    instructions: 'Remain in fullscreen mode throughout.',
    audience: { colleges: ['col_rvce_bengaluru'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 30,
    scheduled_start_at: '2026-12-10T09:00:00.000Z',
    scheduled_end_at: '2026-12-10T11:00:00.000Z',
    total_marks: 50,
    question_count: 10,
    marks_per_question: 5,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: true,
    start_mode: 'manual',
    fullscreen_reason_deadline_seconds: 180,
  });
  assert.equal(validDraft.ok, true);
  if (validDraft.ok) {
    assert.equal(validDraft.value.fullscreen_reason_deadline_seconds, 180);
  }

  const invalidDeadline = parseLiveQuizDraftInput({
    college_id: 'col_rvce_bengaluru',
    title: 'Invalid Deadline Test',
    description: 'Desc',
    subject: 'CS',
    instructions: 'None',
    audience: { colleges: ['col_rvce_bengaluru'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 30,
    scheduled_start_at: '2026-12-10T09:00:00.000Z',
    scheduled_end_at: '2026-12-10T11:00:00.000Z',
    total_marks: 50,
    question_count: 10,
    marks_per_question: 5,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: true,
    fullscreen_reason_deadline_seconds: 10,
  });
  assert.equal(invalidDeadline.ok, false);

  assert.equal(formatElapsedDuration(35), '35 seconds');
  assert.equal(formatElapsedDuration(60), '1 minute');
  assert.equal(formatElapsedDuration(105), '1 minute 45 seconds');
  assert.equal(formatElapsedDuration(3665), '1 hour 1 minute 5 seconds');

  // Within deadline allows submission, expired deadline locks out submission
  const incOpen = makeIncident();
  const openState = computeMultiIncidentReopenPolicyState({
    attemptStatus: 'submitted',
    submissionReason: 'fullscreen_exit',
    latestIncident: incOpen,
    totalIncidentCount: 1,
    isQuizOver: false,
    nowMs: Date.parse('2026-12-08T10:02:00.000Z'),
  });
  assert.equal(openState.can_submit_reopen_reason, true);
  assert.equal(openState.reason_deadline_expired, false);

  const expiredState = computeMultiIncidentReopenPolicyState({
    attemptStatus: 'submitted',
    submissionReason: 'fullscreen_exit',
    latestIncident: incOpen,
    totalIncidentCount: 1,
    isQuizOver: false,
    nowMs: Date.parse('2026-12-08T10:06:00.000Z'),
  });
  assert.equal(expiredState.can_submit_reopen_reason, false);
  assert.equal(expiredState.incident_status, 'expired');
  assert.equal(
    expiredState.notification_message,
    'Your reason submission deadline has expired. Your incident is marked for administrator review.',
  );

  // Pending review notification
  assert.equal(
    buildStudentIncidentNotificationMessage({ incidentStatus: 'pending_review' }),
    'Your reason has been submitted and is waiting for admin review.',
  );
  // Approved without deduction
  assert.match(
    buildStudentIncidentNotificationMessage({ incidentStatus: 'approved', deductionMarks: 0 }) || '',
    /^Re-entry approved\./,
  );
  // Approved with deduction
  assert.equal(
    buildStudentIncidentNotificationMessage({ incidentStatus: 'approved', deductionMarks: 5 }),
    'Re-entry approved. 5 marks have been deducted as a fullscreen violation penalty.',
  );
  // Rejected
  assert.equal(
    buildStudentIncidentNotificationMessage({ incidentStatus: 'rejected' }),
    'Your re-entry request has been rejected by the administrator.',
  );
});

test('Tests 11-18: Incident review contract validation, marks deduction bounds, non-negative score floor, and re-review logic', () => {
  const valid0 = parseAdminReviewFullscreenIncidentInput({
    incident_id: VALID_INC_ID,
    decision: 'approved',
    deduction_marks: 0,
    reason: 'Accidental exit verified',
  });
  assert.equal(valid0.ok, true);

  const validCustom = parseAdminReviewFullscreenIncidentInput({
    incident_id: VALID_INC_ID,
    decision: 'approved',
    deduction_marks: 7.5,
    reason: 'Custom penalty',
    confirm_change: true,
  });
  assert.equal(validCustom.ok, true);
  if (validCustom.ok) {
    assert.equal(validCustom.value.deduction_marks, 7.5);
    assert.equal(validCustom.value.confirm_change, true);
  }

  const invalidNegative = parseAdminReviewFullscreenIncidentInput({
    incident_id: VALID_INC_ID,
    decision: 'approved',
    deduction_marks: -5,
  });
  assert.equal(invalidNegative.ok, false);

  const invalidNaN = parseAdminReviewFullscreenIncidentInput({
    incident_id: VALID_INC_ID,
    decision: 'approved',
    deduction_marks: 'abc',
  });
  assert.equal(invalidNaN.ok, false);

  // Rejecting always zeroes out deduction marks
  const rejected = parseAdminReviewFullscreenIncidentInput({
    incident_id: VALID_INC_ID,
    decision: 'rejected',
    deduction_marks: 10,
    reason: 'Policy breach',
  });
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.value.deduction_marks, 0);
  }

  // Test 18: Final score never becomes negative
  assert.equal(calculateDeductedFinalScore(42, 5), 37);
  assert.equal(calculateDeductedFinalScore(8, 10), 0);
  assert.equal(calculateDeductedFinalScore(0, 5), 0);
  assert.equal(calculateDeductedFinalScore(39.75, 2.25), 37.5);
});

test('Tests 19-22: Multiple fullscreen exits per attempt create independent incident lifecycles and accumulate deductions once', () => {
  // Incident #1: Approved with 3 marks deducted & resumed
  const inc1 = makeIncident({
    incident_number: 1,
    status: 'approved',
    admin_decision: 'approved',
    deduction_marks: 3,
    reason_submitted_at: '2026-12-08T10:01:00.000Z',
    elapsed_seconds: 60,
    reentry_approved_at: '2026-12-08T10:02:00.000Z',
    reentry_resumed_at: '2026-12-08T10:02:15.000Z',
  });

  // Incident #2: Second exit during resumed attempt -> creates new pending_reason incident!
  const inc2PendingReason = makeIncident({
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    incident_number: 2,
    fullscreen_exited_at: '2026-12-08T10:08:00.000Z',
    reason_deadline_at: '2026-12-08T10:13:00.000Z',
    preserved_remaining_seconds: 555,
    status: 'pending_reason',
  });

  const secondExitState = computeMultiIncidentReopenPolicyState({
    attemptStatus: 'submitted',
    submissionReason: 'fullscreen_exit',
    latestIncident: inc2PendingReason,
    totalIncidentCount: 2,
    reopenCountColumn: 1,
    isQuizOver: false,
    nowMs: Date.parse('2026-12-08T10:08:30.000Z'),
  });
  assert.equal(secondExitState.can_submit_reopen_reason, true, '2nd exit creates its own reason workflow');
  assert.equal(secondExitState.incident_number, 2);
  assert.equal(secondExitState.fullscreen_exit_count, 2);

  // Incident #2 approved with 5 marks deduction -> cumulative deduction = 3 + 5 = 8
  const inc2Approved = {
    ...inc2PendingReason,
    status: 'approved' as const,
    admin_decision: 'approved' as const,
    deduction_marks: 5,
    reentry_approved_at: '2026-12-08T10:10:00.000Z',
  };
  const secondApprovedState = computeMultiIncidentReopenPolicyState({
    attemptStatus: 'submitted',
    submissionReason: 'fullscreen_exit',
    latestIncident: inc2Approved,
    totalIncidentCount: 2,
    reopenCountColumn: 1,
    isQuizOver: false,
    nowMs: Date.parse('2026-12-08T10:10:05.000Z'),
  });
  assert.equal(secondApprovedState.reopen_available, true);
  assert.equal(secondApprovedState.deduction_marks, 5);

  // Cumulative deduction calculation across [inc1, inc2Approved]
  const totalPenalty = [inc1, inc2Approved]
    .filter((i) => i.status === 'approved')
    .reduce((sum, i) => sum + i.deduction_marks, 0);
  assert.equal(totalPenalty, 8);
  assert.equal(calculateDeductedFinalScore(45, totalPenalty), 37);

  // Incident #3 rejected -> locked permanently without blocking earlier saved responses
  const inc3Rejected = makeIncident({
    id: '99999999-9999-4999-8999-999999999999',
    incident_number: 3,
    status: 'rejected',
    admin_decision: 'rejected',
    deduction_marks: 0,
  });
  const thirdRejectedState = computeMultiIncidentReopenPolicyState({
    attemptStatus: 'submitted',
    submissionReason: 'fullscreen_exit',
    latestIncident: inc3Rejected,
    totalIncidentCount: 3,
    reopenCountColumn: 2,
    isQuizOver: false,
    nowMs: Date.parse('2026-12-08T10:15:00.000Z'),
  });
  assert.equal(thirdRejectedState.permanently_submitted, true);
  assert.equal(thirdRejectedState.reopen_available, false);
  assert.equal(thirdRejectedState.can_submit_reopen_reason, false);
});
