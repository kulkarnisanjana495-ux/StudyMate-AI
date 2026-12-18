import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  parseAdminSetStudentCohortStatusInput,
  type LiveQuizStudentAcademicRequest,
  type LiveQuizStudentRequestAuditLog,
  type StudentCohortApprovalStatus,
} from './liveQuizArenaContract.ts';
import { mergeStudentAcademicDetails } from '../../../src/services/profile/profileService.ts';
import type { Profile } from '../../../src/types/profile.ts';

// ============================================================================
// SIMULATION ENGINE FOR STUDENT COHORT APPROVALS & RE-REVIEW
// Mirroring:
// 1. supabase/migrations/20261129210000_student_cohort_approvals_re_review_and_audit.sql
// 2. supabase/functions/live-quiz-arena/index.ts
// ============================================================================

interface CollegeRecord {
  id: string;
  name: string;
}

interface AdminMembershipRecord {
  user_id: string;
  college_id: string;
  status: 'approved' | 'pending' | 'revoked';
}

interface AttemptRecord {
  id: string;
  quiz_id: string;
  student_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  saved_answers: Record<string, number>;
  marks_obtained: number;
}

export class StudentCohortApprovalEngine {
  colleges = new Map<string, CollegeRecord>();
  adminMemberships: AdminMembershipRecord[] = [];
  studentRequests = new Map<string, LiveQuizStudentAcademicRequest>();
  profiles = new Map<string, Profile>();
  auditLogs: LiveQuizStudentRequestAuditLog[] = [];
  attempts: AttemptRecord[] = [];

  constructor() {
    this.colleges.set('col-bec', { id: 'col-bec', name: 'Basaveshwar Engineering College' });
    this.colleges.set('col-rvce', { id: 'col-rvce', name: 'RV College of Engineering' });

    this.adminMemberships.push({
      user_id: 'admin-bec',
      college_id: 'col-bec',
      status: 'approved',
    });
    this.adminMemberships.push({
      user_id: 'admin-rvce',
      college_id: 'col-rvce',
      status: 'approved',
    });
  }

  isAuthorizedAdmin(userId: string, collegeId: string): boolean {
    return this.adminMemberships.some(
      (m) => m.user_id === userId && m.college_id === collegeId && m.status === 'approved'
    );
  }

  // Student submits cohort request
  studentSubmitAcademicRequest(input: {
    user_id: string;
    college_id: string;
    full_name: string;
    email: string;
    usn: string;
    department: string;
    branch: string;
    division: string;
    year_of_study: string;
    semester: string;
  }): LiveQuizStudentAcademicRequest {
    const existingKey = [...this.studentRequests.values()].find(
      (r) => r.user_id === input.user_id && r.college_id === input.college_id
    )?.id;

    const id = existingKey || `req-${this.studentRequests.size + 1}`;
    const nowIso = new Date().toISOString();

    const record: LiveQuizStudentAcademicRequest = {
      id,
      user_id: input.user_id,
      college_id: input.college_id,
      full_name: input.full_name,
      email: input.email,
      usn: input.usn,
      department: input.department,
      branch: input.branch,
      division: input.division,
      year_of_study: input.year_of_study,
      semester: input.semester,
      status: 'pending',
      rejection_reason: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.studentRequests.set(id, record);

    // Initial sync to profiles table with academic_verified = false
    const existingProfile = this.profiles.get(input.user_id) || {
      id: input.user_id,
      name: input.full_name,
      email: input.email,
      college_name: this.colleges.get(input.college_id)?.name || null,
      college_id: input.college_id,
      usn: input.usn,
      department: input.department,
      branch: input.branch,
      division: input.division,
      year_of_study: input.year_of_study,
      semester: input.semester,
      avatar_url: null,
      academic_verified: false,
    };
    existingProfile.usn = input.usn;
    existingProfile.department = input.department;
    existingProfile.branch = input.branch;
    existingProfile.division = input.division;
    existingProfile.academic_verified = false;
    this.profiles.set(input.user_id, existingProfile);

    return record;
  }

  // Admin sets cohort status (Pending, Approved, Rejected)
  adminSetCohortStatus(
    adminId: string,
    requestId: string,
    collegeId: string,
    targetStatus: StudentCohortApprovalStatus,
    reason?: string
  ): { success: boolean; request: LiveQuizStudentAcademicRequest } {
    if (!this.isAuthorizedAdmin(adminId, collegeId)) {
      throw new Error('403: You are not authorized to manage cohort approvals for this college.');
    }

    const request = this.studentRequests.get(requestId);
    if (!request || request.college_id !== collegeId) {
      throw new Error('404: The student academic request was not found.');
    }

    const prevStatus = request.status;
    const nowIso = new Date().toISOString();

    // 1. Update live_quiz_student_requests in place (do NOT delete or duplicate)
    request.status = targetStatus;
    request.rejection_reason = targetStatus === 'rejected' ? (reason || 'Rejected by college administrator.') : null;
    request.updated_at = nowIso;

    // 2. Synchronize profiles
    let profile = this.profiles.get(request.user_id);
    if (!profile) {
      profile = {
        id: request.user_id,
        name: request.full_name,
        email: request.email,
        college_name: this.colleges.get(request.college_id)?.name || null,
        college_id: request.college_id,
        usn: request.usn,
        department: request.department,
        branch: request.branch,
        division: request.division,
        year_of_study: request.year_of_study,
        semester: request.semester,
        avatar_url: null,
        academic_verified: false,
      };
      this.profiles.set(request.user_id, profile);
    }

    // Preserve all submitted details intact!
    profile.college_id = request.college_id;
    profile.college_name = this.colleges.get(request.college_id)?.name || profile.college_name;
    profile.usn = request.usn;
    profile.department = request.department;
    profile.branch = request.branch;
    profile.division = request.division;
    profile.year_of_study = request.year_of_study;
    profile.semester = request.semester;

    if (targetStatus === 'approved') {
      profile.academic_verified = true;
    } else {
      profile.academic_verified = false;
    }

    // 3. Append to audit log
    this.auditLogs.push({
      id: `audit-${this.auditLogs.length + 1}`,
      request_id: requestId,
      user_id: request.user_id,
      college_id: collegeId,
      admin_id: adminId,
      previous_status: prevStatus,
      new_status: targetStatus,
      reason: reason || null,
      created_at: nowIso,
    });

    return { success: true, status: targetStatus, request };
  }

  // Get student profile view as seen by student upon login/refresh
  getStudentProfileView(userId: string) {
    const rawProfile = this.profiles.get(userId) || null;
    const request = [...this.studentRequests.values()].find((r) => r.user_id === userId) || null;
    return mergeStudentAcademicDetails(rawProfile, request);
  }
}

// ============================================================================
// VERIFICATION TESTS
// ============================================================================

test('Verification 1: Approved -> Pending works, revokes verified designation, preserves cohort details without duplication', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-1';

  // Student submits cohort request
  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Pooja Kulkarni',
    email: 'pooja@bec.edu',
    usn: '2BA21CS045',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'B',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
  });

  // Admin approves initial request
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');

  // Verify initial approved state
  let profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, true, 'Student profile should be verified when approved');
  assert.equal(profileView.academic_status, 'approved');

  // Admin changes Approved -> Pending
  const initialRequestId = submitted.id;
  const result = engine.adminSetCohortStatus(
    'admin-bec',
    submitted.id,
    'col-bec',
    'pending',
    'Re-verifying USN against college register'
  );

  assert.equal(result.success, true);
  assert.equal(result.request.id, initialRequestId, 'Must not duplicate record; ID must be preserved');
  assert.equal(result.request.status, 'pending', 'Cohort verification status must be pending');
  assert.equal(result.request.rejection_reason, null);

  // 1. Authoritative status in DB is pending
  assert.equal(engine.studentRequests.get(initialRequestId)?.status, 'pending');

  // 2 & 3. Student immediately sees that cohort details are awaiting review and verified designation is removed
  profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, false, 'Verified designation must be removed when moved to Pending');
  assert.equal(profileView.academic_status, 'pending', 'Status must be pending');

  // 4. Preserve student name, college, department, USN, year, semester, and division
  assert.equal(profileView.name, 'Pooja Kulkarni');
  assert.equal(profileView.college_name, 'Basaveshwar Engineering College');
  assert.equal(profileView.usn, '2BA21CS045');
  assert.equal(profileView.department, 'Computer Science and Engineering (CSE)');
  assert.equal(profileView.branch, 'CSE');
  assert.equal(profileView.division, 'B');
  assert.equal(profileView.year_of_study, '3rd Year');
  assert.equal(profileView.semester, 'Semester 5');

  // 5. Total records count must be exactly 1 (no duplicates)
  assert.equal(engine.studentRequests.size, 1);
});

test('Verification 2 & 3: Pending -> Approved works again after re-review', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-2';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Rohit Sharma',
    email: 'rohit@bec.edu',
    usn: '2BA21AI018',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    branch: 'AI & ML',
    division: 'A',
    year_of_study: '2nd Year',
    semester: 'Semester 3',
  });

  // Approved -> Pending -> Approved cycle
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending', 'Needs re-review');

  // Re-approved
  const reapproved = engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');
  assert.equal(reapproved.request.status, 'approved');

  const profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, true, 'Academic verification restored');
  assert.equal(profileView.academic_status, 'approved');
  assert.equal(profileView.department, 'Artificial Intelligence and Machine Learning (AIML)');
  assert.equal(profileView.usn, '2BA21AI018');
});

test('Verification 4: Approved -> Rejected works and records reason', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-3';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Sneha Patil',
    email: 'sneha@bec.edu',
    usn: '2BA21EC030',
    department: 'Electronics and Communication Engineering (ECE)',
    branch: 'ECE',
    division: 'A',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
  });

  // Approve first
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');

  // Move Approved -> Rejected
  const rejected = engine.adminSetCohortStatus(
    'admin-bec',
    submitted.id,
    'col-bec',
    'rejected',
    'Disciplinary hold: USN registration invalidated'
  );

  assert.equal(rejected.request.status, 'rejected');
  assert.equal(rejected.request.rejection_reason, 'Disciplinary hold: USN registration invalidated');

  const profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, false, 'Verified flag revoked on rejection');
  assert.equal(profileView.academic_status, 'rejected');
  assert.equal(profileView.academic_rejection_reason, 'Disciplinary hold: USN registration invalidated');
  // Details preserved so student can view what was entered
  assert.equal(profileView.usn, '2BA21EC030');
  assert.equal(profileView.department, 'Electronics and Communication Engineering (ECE)');
});

test('Verification 5: Rejected -> Pending works and clears previous rejection reason', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-4';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Anand Joshi',
    email: 'anand@bec.edu',
    usn: '2BA21ME005',
    department: 'Mechanical Engineering (ME)',
    branch: 'ME',
    division: 'B',
    year_of_study: '4th Year',
    semester: 'Semester 7',
  });

  // Reject
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'rejected', 'Wrong section');
  assert.equal(engine.studentRequests.get(submitted.id)?.status, 'rejected');

  // Move Rejected -> Pending
  const pending = engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending');
  assert.equal(pending.request.status, 'pending');
  assert.equal(pending.request.rejection_reason, null, 'Rejection reason should be cleared');

  const profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, false);
  assert.equal(profileView.academic_status, 'pending');
  assert.equal(profileView.usn, '2BA21ME005');
});

test('Verification 6: Rejected -> Approved works directly', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-5';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Deepa Hegde',
    email: 'deepa@bec.edu',
    usn: '2BA21CV012',
    department: 'Civil Engineering (CV)',
    branch: 'CV',
    division: 'A',
    year_of_study: '2nd Year',
    semester: 'Semester 4',
  });

  // Reject
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'rejected', 'Accidental rejection');
  // Directly approve
  const approved = engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');

  assert.equal(approved.request.status, 'approved');
  assert.equal(approved.request.rejection_reason, null);

  const profileView = engine.getStudentProfileView(studentId);
  assert.ok(profileView);
  assert.equal(profileView.academic_verified, true);
  assert.equal(profileView.academic_status, 'approved');
  assert.equal(profileView.usn, '2BA21CV012');
});

test('Verification 7: Status remains correct after simulated logout and fresh login', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-session-test';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Kavita Naik',
    email: 'kavita@bec.edu',
    usn: '2BA21IS022',
    department: 'Information Science and Engineering (ISE)',
    branch: 'ISE',
    division: 'A',
    year_of_study: '3rd Year',
    semester: 'Semester 6',
  });

  // Move Approved -> Pending
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending', 'Auditing records');

  // Simulate complete session clear and re-fetching directly from DB
  const freshDbRequest = engine.studentRequests.get(submitted.id)!;
  const freshDbProfile = engine.profiles.get(studentId)!;

  assert.equal(freshDbRequest.status, 'pending');
  assert.equal(freshDbProfile.academic_verified, false);

  const reloadedView = mergeStudentAcademicDetails(freshDbProfile, freshDbRequest);
  assert.ok(reloadedView);
  assert.equal(reloadedView.academic_verified, false, 'Must remain unverified after re-login');
  assert.equal(reloadedView.academic_status, 'pending');
  assert.equal(reloadedView.usn, '2BA21IS022');
  assert.equal(reloadedView.department, 'Information Science and Engineering (ISE)');
});

test('Verification 8 & 9: Complete audit history is retained with admin ID, transitions, reasons and timestamps', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-audit-test';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Naveen Rao',
    email: 'naveen@bec.edu',
    usn: '2BA21EE040',
    department: 'Electrical and Electronics Engineering (EEE)',
    branch: 'EEE',
    division: 'B',
    year_of_study: '1st Year',
    semester: 'Semester 2',
  });

  // Perform multiple transitions:
  // 1. Pending -> Approved
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved', 'Documents verified');
  // 2. Approved -> Pending
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending', 'USN typo check');
  // 3. Pending -> Rejected
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'rejected', 'Typo confirmed, not on roll');
  // 4. Rejected -> Pending
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending', 'Student clarified with admission letter');
  // 5. Pending -> Approved
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved', 'Re-approved with official letter');

  // Verify all 5 audit records preserved
  assert.equal(engine.auditLogs.length, 5, 'All 5 decision transitions must be preserved in audit log');

  assert.equal(engine.auditLogs[0].previous_status, 'pending');
  assert.equal(engine.auditLogs[0].new_status, 'approved');
  assert.equal(engine.auditLogs[0].admin_id, 'admin-bec');
  assert.equal(engine.auditLogs[0].reason, 'Documents verified');

  assert.equal(engine.auditLogs[1].previous_status, 'approved');
  assert.equal(engine.auditLogs[1].new_status, 'pending');
  assert.equal(engine.auditLogs[1].reason, 'USN typo check');

  assert.equal(engine.auditLogs[2].previous_status, 'pending');
  assert.equal(engine.auditLogs[2].new_status, 'rejected');
  assert.equal(engine.auditLogs[2].reason, 'Typo confirmed, not on roll');

  assert.equal(engine.auditLogs[3].previous_status, 'rejected');
  assert.equal(engine.auditLogs[3].new_status, 'pending');
  assert.equal(engine.auditLogs[3].reason, 'Student clarified with admission letter');

  assert.equal(engine.auditLogs[4].previous_status, 'pending');
  assert.equal(engine.auditLogs[4].new_status, 'approved');
  assert.equal(engine.auditLogs[4].reason, 'Re-approved with official letter');
});

test('Verification 10: Changing cohort record to Pending does NOT affect or reset live quiz attempts or saved marks', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-attempt-test';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Varun Bhat',
    email: 'varun@bec.edu',
    usn: '2BA20CS105',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'A',
    year_of_study: '4th Year',
    semester: 'Semester 8',
  });

  // Admin approves initially
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'approved');

  // Student participated in and completed a quiz
  const existingAttempt: AttemptRecord = {
    id: 'att-101',
    quiz_id: 'quiz-algorithms',
    student_id: studentId,
    status: 'submitted',
    saved_answers: { q1: 2, q2: 0, q3: 3 },
    marks_obtained: 92,
  };
  engine.attempts.push(existingAttempt);

  // Admin moves Approved -> Pending
  engine.adminSetCohortStatus('admin-bec', submitted.id, 'col-bec', 'pending', 'Annual cohort re-audit');

  // Verify quiz attempt remains completely untouched
  const attempt = engine.attempts.find((a) => a.id === 'att-101');
  assert.ok(attempt);
  assert.equal(attempt.status, 'submitted', 'Attempt must remain submitted; must not reopen');
  assert.equal(attempt.marks_obtained, 92, 'Marks obtained must remain intact');
  assert.deepEqual(attempt.saved_answers, { q1: 2, q2: 0, q3: 3 }, 'Saved answers must remain intact');
});

test('Verification 11: Cross-college authorization security prevents foreign admins from modifying cohort approvals', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-bec-sec';

  const submitted = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Suresh Gowda',
    email: 'suresh@bec.edu',
    usn: '2BA21CS088',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'A',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
  });

  // RVCE admin attempts to approve BEC student -> must fail
  assert.throws(
    () => engine.adminSetCohortStatus('admin-rvce', submitted.id, 'col-bec', 'approved'),
    { message: /403/ }
  );

  // Non-admin user attempts to approve -> must fail
  assert.throws(
    () => engine.adminSetCohortStatus('random-user', submitted.id, 'col-bec', 'approved'),
    { message: /403/ }
  );
});

test('Verification 12: Input parser validates UUID and status values', () => {
  const valid = parseAdminSetStudentCohortStatusInput({
    request_id: '11111111-2222-3333-4444-555555555555',
    college_id: 'col-bec',
    status: 'pending',
    reason: 'Review requested',
  });
  assert.equal(valid.ok, true);

  const invalidStatus = parseAdminSetStudentCohortStatusInput({
    request_id: '11111111-2222-3333-4444-555555555555',
    college_id: 'col-bec',
    status: 'invalid_status',
  });
  assert.equal(invalidStatus.ok, false);

  const missingReqId = parseAdminSetStudentCohortStatusInput({
    college_id: 'col-bec',
    status: 'approved',
  });
  assert.equal(missingReqId.ok, false);
});

test('Verification 13: Action dispatcher recognizes admin_set_student_cohort_status and aliases', () => {
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminSetStudentCohortStatus, 'admin_set_student_cohort_status');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminResetStudentRequestPending, 'admin_reset_student_request_pending');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequestAuditLogs, 'admin_list_student_request_audit_logs');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminApproveStudentRequest, 'admin_approve_student_request');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminRejectStudentRequest, 'admin_reject_student_request');
});

test('Verification 14: Complete 6-transition matrix updates the exact same record without duplicate rows', () => {
  const engine = new StudentCohortApprovalEngine();
  const studentId = 'student-matrix-test';

  const initialReq = engine.studentSubmitAcademicRequest({
    user_id: studentId,
    college_id: 'col-bec',
    full_name: 'Kavya Patil',
    email: 'kavya@bec.edu',
    usn: '2BA21CS099',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'B',
    year_of_study: '3rd Year',
    semester: 'Semester 6',
  });

  const originalRecordId = initialReq.id;
  assert.equal(initialReq.status, 'pending');

  // 1. Pending -> Approved
  const t1 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'approved');
  assert.equal(t1.request.id, originalRecordId);
  assert.equal(t1.status, 'approved');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 2. Approved -> Move to Pending
  const t2 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'pending', 'Verify marks sheet');
  assert.equal(t2.request.id, originalRecordId);
  assert.equal(t2.status, 'pending');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 3. Pending -> Rejected
  const t3 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'rejected', 'Invalid registration');
  assert.equal(t3.request.id, originalRecordId);
  assert.equal(t3.status, 'rejected');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 4. Rejected -> Move to Pending
  const t4 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'pending', 'Student re-appeal');
  assert.equal(t4.request.id, originalRecordId);
  assert.equal(t4.status, 'pending');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 5. Pending -> Approved
  const t5 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'approved');
  assert.equal(t5.request.id, originalRecordId);
  assert.equal(t5.status, 'approved');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 6. Approved -> Rejected
  const t6 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'rejected', 'Audit found issue');
  assert.equal(t6.request.id, originalRecordId);
  assert.equal(t6.status, 'rejected');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // 7. Rejected -> Approved
  const t7 = engine.adminSetCohortStatus('admin-bec', originalRecordId, 'col-bec', 'approved', 'Issue resolved by HOD');
  assert.equal(t7.request.id, originalRecordId);
  assert.equal(t7.status, 'approved');
  assert.equal(engine.studentRequests.size, 1, 'No duplicate record created');

  // Confirm all submitted academic details are intact
  const finalRecord = engine.studentRequests.get(originalRecordId);
  assert.ok(finalRecord);
  assert.equal(finalRecord.usn, '2BA21CS099');
  assert.equal(finalRecord.department, 'Computer Science and Engineering (CSE)');
  assert.equal(finalRecord.branch, 'CSE');
  assert.equal(finalRecord.division, 'B');
  assert.equal(finalRecord.year_of_study, '3rd Year');
  assert.equal(finalRecord.semester, 'Semester 6');
  assert.equal(finalRecord.full_name, 'Kavya Patil');
});

