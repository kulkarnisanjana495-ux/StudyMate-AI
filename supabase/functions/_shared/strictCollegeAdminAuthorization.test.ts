import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  buildActiveAudienceFilterText,
  buildDraftAudienceColleges,
  formatDivisionLabel,
  formatSemesterLabel,
  formatYearLabel,
  getDraftAudienceScope,
  isCollegeAudienceMatch,
  matchesLiveQuizAudience,
  normalizeLiveQuizValue,
  parseExtendQuizTimeInput,
  parseLiveQuizDraftInput,
  resolveAudienceCollegeLabel,
  type LiveQuizAudience,
  type LiveQuizDraftInput,
  type LiveQuizStudentProfile,
} from './liveQuizArenaContract.ts';

// ============================================================================
// SIMULATION ENGINE FOR STRICT COLLEGE-LEVEL ADMIN AUTHORIZATION
// Mirroring the server-side logic in supabase/functions/live-quiz-arena/index.ts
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

interface LiveQuizRecord {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'archived' | 'cancelled';
  join_code?: string;
  audience_colleges: string[];
  audience_departments: string[];
  audience_years: string[];
  audience_branches: string[];
  audience_divisions: string[];
  audience_semesters: string[];
  question_count: number;
  total_marks: number;
  attempt_duration_minutes: number;
  scheduled_start_at: string;
  scheduled_end_at: string;
  archived_at?: string | null;
  join_closed_at?: string | null;
}

export class StrictCollegeAdminAuthEngine {
  colleges = new Map<string, CollegeRecord>();
  adminMemberships: AdminMembershipRecord[] = [];
  quizzes = new Map<string, LiveQuizRecord>();
  studentProfiles = new Map<string, LiveQuizStudentProfile>();
  joinAuditLogs: Array<{ userId: string; quizId: string; status: 'joined' | 'rejected'; reason?: string }> = [];

  constructor() {
    this.colleges.set('col_bec_bagalkot', {
      id: 'col_bec_bagalkot',
      name: 'Basaveshwar Engineering College',
    });
    this.colleges.set('col_rvce_bengaluru', {
      id: 'col_rvce_bengaluru',
      name: 'RV College of Engineering',
    });

    // Basaveshwar Admin
    this.adminMemberships.push({
      user_id: 'admin_bec_user',
      college_id: 'col_bec_bagalkot',
      status: 'approved',
    });

    // RV College Admin
    this.adminMemberships.push({
      user_id: 'admin_rvce_user',
      college_id: 'col_rvce_bengaluru',
      status: 'approved',
    });

    // Another BEC Admin (for same-college edit permissions check)
    this.adminMemberships.push({
      user_id: 'admin_bec_user_2',
      college_id: 'col_bec_bagalkot',
      status: 'approved',
    });

    // Students
    this.studentProfiles.set('student_bec_cse_3a', {
      college_id: 'col_bec_bagalkot',
      usn: '2BA21CS001',
      department: 'Computer Science and Engineering (CSE)',
      branch: 'CSE',
      year_of_study: '3rd Year',
      division: 'A',
      semester: 'Semester 5',
      academic_verified: true,
    });

    this.studentProfiles.set('student_bec_ece_2b', {
      college_id: 'col_bec_bagalkot',
      usn: '2BA22EC015',
      department: 'Electronics and Communication Engineering (ECE)',
      branch: 'ECE',
      year_of_study: '2nd Year',
      division: 'B',
      semester: 'Semester 3',
      academic_verified: true,
    });

    this.studentProfiles.set('student_rvce_ise_3a', {
      college_id: 'col_rvce_bengaluru',
      usn: '1RV21IS042',
      department: 'Information Science and Engineering (ISE)',
      branch: 'ISE',
      year_of_study: '3rd Year',
      division: 'A',
      semester: 'Semester 5',
      academic_verified: true,
    });
  }

  // Load authoritative approved college membership for an authenticated admin
  getAuthoritativeCollegeId(userId: string): string {
    const approved = this.adminMemberships.filter(
      (m) => m.user_id === userId && m.status === 'approved'
    );
    if (!approved.length) {
      throw new Error('You do not have approved administrator access for any college.');
    }
    return approved[0].college_id;
  }

  // Backend saveDraft handler mirroring live-quiz-arena/index.ts
  saveDraft(userId: string, input: LiveQuizDraftInput): LiveQuizRecord {
    const verifiedCollegeId = this.getAuthoritativeCollegeId(userId);

    // 1. Reject if caller attempts to target another college
    if (input.college_id && normalizeLiveQuizValue(input.college_id) !== normalizeLiveQuizValue(verifiedCollegeId)) {
      const err = new Error('Administrators can only create and manage quizzes for their own verified college.');
      (err as any).statusCode = 403;
      throw err;
    }

    // 2. Reject if audience attempts to target 'all', '*', or foreign colleges
    const audienceColleges = input.audience?.colleges || [];
    const attemptsAllColleges = audienceColleges.some((c) => ['all', 'ALL', '*'].includes(c.trim()));
    const attemptsForeignColleges = audienceColleges.some(
      (c) => c.trim() && normalizeLiveQuizValue(c) !== normalizeLiveQuizValue(verifiedCollegeId)
    );

    if (attemptsAllColleges || attemptsForeignColleges) {
      const err = new Error(
        'Quizzes cannot be created for All Colleges or other institutions. Audience must be restricted to your verified college.'
      );
      (err as any).statusCode = 400;
      throw err;
    }

    // 3. Server derives and enforces the authoritative college ID
    const effectiveCollegeId = verifiedCollegeId;

    if (input.id) {
      const existing = this.quizzes.get(input.id);
      if (!existing) {
        const err = new Error('The quiz draft was not found.');
        (err as any).statusCode = 404;
        throw err;
      }
      if (normalizeLiveQuizValue(existing.college_id) !== normalizeLiveQuizValue(effectiveCollegeId)) {
        const err = new Error('You are not authorized to edit quizzes belonging to another college.');
        (err as any).statusCode = 403;
        throw err;
      }
      if (existing.created_by !== userId) {
        const err = new Error('You are not authorized to edit another administrator’s quiz draft.');
        (err as any).statusCode = 403;
        throw err;
      }
      if (existing.status !== 'draft') {
        const err = new Error('Only draft quizzes can be edited.');
        (err as any).statusCode = 409;
        throw err;
      }
      if (existing.college_id !== effectiveCollegeId) {
        const err = new Error('A draft cannot be moved to a different college.');
        (err as any).statusCode = 400;
        throw err;
      }

      existing.title = input.title;
      existing.audience_colleges = [effectiveCollegeId];
      existing.audience_departments = input.audience.departments || [];
      existing.audience_years = input.audience.years || [];
      existing.audience_branches = input.audience.branches || [];
      existing.audience_divisions = input.audience.divisions || [];
      existing.audience_semesters = input.audience.semesters || [];
      existing.question_count = input.question_count;
      existing.total_marks = input.total_marks;
      return existing;
    }

    const newQuiz: LiveQuizRecord = {
      id: `quiz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      college_id: effectiveCollegeId,
      created_by: userId,
      title: input.title,
      status: 'draft',
      audience_colleges: [effectiveCollegeId],
      audience_departments: input.audience.departments || [],
      audience_years: input.audience.years || [],
      audience_divisions: input.audience.divisions || [],
      audience_branches: input.audience.branches || [],
      audience_semesters: input.audience.semesters || [],
      question_count: input.question_count,
      total_marks: input.total_marks,
      attempt_duration_minutes: input.attempt_duration_minutes,
      scheduled_start_at: input.scheduled_start_at,
      scheduled_end_at: input.scheduled_end_at,
    };
    this.quizzes.set(newQuiz.id, newQuiz);
    return newQuiz;
  }

  // Host quiz
  hostQuiz(userId: string, quizId: string, joinCode: string): LiveQuizRecord {
    const verifiedCollegeId = this.getAuthoritativeCollegeId(userId);
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');
    if (normalizeLiveQuizValue(quiz.college_id) !== normalizeLiveQuizValue(verifiedCollegeId)) {
      const err = new Error('You are not authorized to manage quizzes for this college.');
      (err as any).statusCode = 403;
      throw err;
    }
    if (quiz.created_by !== userId) {
      const err = new Error('You are not authorized to manage another administrator’s quiz.');
      (err as any).statusCode = 403;
      throw err;
    }
    quiz.status = 'hosted';
    quiz.join_code = joinCode;
    return quiz;
  }

  // Extend quiz time
  extendQuizTime(userId: string, quizId: string, extensionMinutes: number): void {
    const verifiedCollegeId = this.getAuthoritativeCollegeId(userId);
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');
    if (normalizeLiveQuizValue(quiz.college_id) !== normalizeLiveQuizValue(verifiedCollegeId)) {
      const err = new Error('You are not authorized to manage quizzes for this college.');
      (err as any).statusCode = 403;
      throw err;
    }
    quiz.attempt_duration_minutes += extensionMinutes;
  }

  // Student join quiz mirroring joinQuiz in live-quiz-arena/index.ts
  joinQuiz(userId: string, joinCode: string): { success: boolean; quiz: LiveQuizRecord } {
    const profile = this.studentProfiles.get(userId);
    if (!profile) {
      throw new Error('Your academic profile is incomplete.');
    }
    if (profile.academic_verified !== true) {
      throw new Error('Your academic profile verification is pending approval.');
    }

    const quiz = [...this.quizzes.values()].find((q) => q.join_code === joinCode);
    if (!quiz || quiz.status === 'archived') {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }

    // Strict college-level isolation
    if (normalizeLiveQuizValue(profile.college_id) !== normalizeLiveQuizValue(quiz.college_id)) {
      this.joinAuditLogs.push({ userId, quizId: quiz.id, status: 'rejected', reason: 'outside_college' });
      const err = new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
      (err as any).statusCode = 403;
      throw err;
    }

    const audience: LiveQuizAudience = {
      colleges: quiz.audience_colleges,
      departments: quiz.audience_departments,
      years: quiz.audience_years,
      branches: quiz.audience_branches,
      divisions: quiz.audience_divisions,
      semesters: quiz.audience_semesters,
    };

    if (!matchesLiveQuizAudience(profile, quiz.college_id, audience)) {
      this.joinAuditLogs.push({ userId, quizId: quiz.id, status: 'rejected', reason: 'outside_audience' });
      const err = new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
      (err as any).statusCode = 403;
      throw err;
    }

    this.joinAuditLogs.push({ userId, quizId: quiz.id, status: 'joined' });
    return { success: true, quiz };
  }
}

// ============================================================================
// TEST SUITE: STRICT COLLEGE-LEVEL ADMIN AUTHORIZATION (ALL 11 SCENARIOS)
// ============================================================================

test('Scenario 1: Basaveshwar administrator creates a quiz for all Basaveshwar students', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const input: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'BEC General Aptitude Quiz',
    description: 'All Basaveshwar students are welcome.',
    subject: 'General Aptitude',
    instructions: 'Answer all questions.',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  };

  const quiz = engine.saveDraft(becAdminId, input);

  assert.equal(quiz.college_id, 'col_bec_bagalkot');
  assert.deepEqual(quiz.audience_colleges, ['col_bec_bagalkot']);
  assert.deepEqual(quiz.audience_departments, []);
  assert.deepEqual(quiz.audience_years, []);
  assert.deepEqual(quiz.audience_divisions, []);

  // Active Audience Filter check:
  const filterText = buildActiveAudienceFilterText(
    quiz.college_id,
    [...engine.colleges.values()],
    [{ id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' }],
    quiz.audience_departments,
    quiz.audience_years,
    quiz.audience_divisions,
    quiz.audience_semesters
  );
  assert.equal(
    filterText,
    'Basaveshwar Engineering College · All Departments · All Years · All Divisions · All Semesters'
  );

  // Both BEC students match
  const becStudent1 = engine.studentProfiles.get('student_bec_cse_3a')!;
  const becStudent2 = engine.studentProfiles.get('student_bec_ece_2b')!;
  const audience = {
    colleges: quiz.audience_colleges,
    departments: quiz.audience_departments,
    years: quiz.audience_years,
    branches: quiz.audience_branches,
    divisions: quiz.audience_divisions,
    semesters: quiz.audience_semesters,
  };
  assert.equal(matchesLiveQuizAudience(becStudent1, quiz.college_id, audience), true);
  assert.equal(matchesLiveQuizAudience(becStudent2, quiz.college_id, audience), true);
});

test('Scenario 2: Basaveshwar administrator creates a quiz for CSE only', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const input: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'BEC CSE Departmental Challenge',
    subject: 'Computer Networks',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: ['Computer Science and Engineering (CSE)'],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 45,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 20,
    question_count: 10,
    marks_per_question: 2,
    negative_marking: true,
    negative_marks: 0.5,
    result_release: 'after_submission',
    shuffle_options: true,
    start_mode: 'manual',
  };

  const quiz = engine.saveDraft(becAdminId, input);

  assert.equal(quiz.college_id, 'col_bec_bagalkot');
  assert.deepEqual(quiz.audience_departments, ['Computer Science and Engineering (CSE)']);

  const filterText = buildActiveAudienceFilterText(
    quiz.college_id,
    [...engine.colleges.values()],
    [{ id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' }],
    quiz.audience_departments,
    quiz.audience_years,
    quiz.audience_divisions,
    quiz.audience_semesters
  );
  assert.equal(
    filterText,
    'Basaveshwar Engineering College · Computer Science and Engineering (CSE) · All Years · All Divisions · All Semesters'
  );

  const becStudentCse = engine.studentProfiles.get('student_bec_cse_3a')!;
  const becStudentEce = engine.studentProfiles.get('student_bec_ece_2b')!;
  const audience = {
    colleges: quiz.audience_colleges,
    departments: quiz.audience_departments,
    years: quiz.audience_years,
    branches: quiz.audience_branches,
    divisions: quiz.audience_divisions,
    semesters: quiz.audience_semesters,
  };
  assert.equal(matchesLiveQuizAudience(becStudentCse, quiz.college_id, audience), true);
  assert.equal(matchesLiveQuizAudience(becStudentEce, quiz.college_id, audience), false);
});

test('Scenario 3: Basaveshwar administrator creates a quiz for 3rd Year, Division A', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const input: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'BEC 3rd Year Div A Internal Assessment',
    subject: 'Operating Systems',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: ['3rd Year'],
      branches: [],
      divisions: ['A'],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 5,
    marks_per_question: 2,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  };

  const quiz = engine.saveDraft(becAdminId, input);

  assert.equal(quiz.college_id, 'col_bec_bagalkot');
  assert.deepEqual(quiz.audience_years, ['3rd Year']);
  assert.deepEqual(quiz.audience_divisions, ['A']);

  const filterText = buildActiveAudienceFilterText(
    quiz.college_id,
    [...engine.colleges.values()],
    [{ id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' }],
    quiz.audience_departments,
    quiz.audience_years,
    quiz.audience_divisions,
    quiz.audience_semesters
  );
  assert.equal(
    filterText,
    'Basaveshwar Engineering College · All Departments · 3rd Year · Division A · All Semesters'
  );

  const becStudent3A = engine.studentProfiles.get('student_bec_cse_3a')!; // 3rd Year, Div A
  const becStudent2B = engine.studentProfiles.get('student_bec_ece_2b')!; // 2nd Year, Div B
  const audience = {
    colleges: quiz.audience_colleges,
    departments: quiz.audience_departments,
    years: quiz.audience_years,
    branches: quiz.audience_branches,
    divisions: quiz.audience_divisions,
    semesters: quiz.audience_semesters,
  };
  assert.equal(matchesLiveQuizAudience(becStudent3A, quiz.college_id, audience), true);
  assert.equal(matchesLiveQuizAudience(becStudent2B, quiz.college_id, audience), false);
});

test('Scenario 4: Basaveshwar administrator creates a quiz for a specific semester', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const input: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'BEC Semester 5 Mid-Term Quiz',
    subject: 'Database Management Systems',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: ['Semester 5'],
    },
    attempt_duration_minutes: 40,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 15,
    question_count: 15,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: true,
    start_mode: 'manual',
  };

  const quiz = engine.saveDraft(becAdminId, input);

  assert.equal(quiz.college_id, 'col_bec_bagalkot');
  assert.deepEqual(quiz.audience_semesters, ['Semester 5']);

  const filterText = buildActiveAudienceFilterText(
    quiz.college_id,
    [...engine.colleges.values()],
    [{ id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' }],
    quiz.audience_departments,
    quiz.audience_years,
    quiz.audience_divisions,
    quiz.audience_semesters
  );
  assert.equal(
    filterText,
    'Basaveshwar Engineering College · All Departments · All Years · All Divisions · Semester 5'
  );

  const becStudentSem5 = engine.studentProfiles.get('student_bec_cse_3a')!; // Sem 5
  const becStudentSem3 = engine.studentProfiles.get('student_bec_ece_2b')!; // Sem 3
  const audience = {
    colleges: quiz.audience_colleges,
    departments: quiz.audience_departments,
    years: quiz.audience_years,
    branches: quiz.audience_branches,
    divisions: quiz.audience_divisions,
    semesters: quiz.audience_semesters,
  };
  assert.equal(matchesLiveQuizAudience(becStudentSem5, quiz.college_id, audience), true);
  assert.equal(matchesLiveQuizAudience(becStudentSem3, quiz.college_id, audience), false);
});

test('Scenario 5: RV administrator creates a quiz for RV students', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const rvAdminId = 'admin_rvce_user';

  const input: LiveQuizDraftInput = {
    college_id: 'col_rvce_bengaluru',
    title: 'RVCE Algorithm Sprint',
    subject: 'Data Structures and Algorithms',
    audience: {
      colleges: ['col_rvce_bengaluru'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 60,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 50,
    question_count: 25,
    marks_per_question: 2,
    negative_marking: true,
    negative_marks: 0.5,
    result_release: 'after_submission',
    shuffle_options: true,
    start_mode: 'manual',
  };

  const quiz = engine.saveDraft(rvAdminId, input);

  assert.equal(quiz.college_id, 'col_rvce_bengaluru');
  assert.deepEqual(quiz.audience_colleges, ['col_rvce_bengaluru']);

  const filterText = buildActiveAudienceFilterText(
    quiz.college_id,
    [...engine.colleges.values()],
    [{ id: 'col_rvce_bengaluru', name: 'RV College of Engineering' }],
    quiz.audience_departments,
    quiz.audience_years,
    quiz.audience_divisions,
    quiz.audience_semesters
  );
  assert.equal(
    filterText,
    'RV College of Engineering · All Departments · All Years · All Divisions · All Semesters'
  );

  const rvStudent = engine.studentProfiles.get('student_rvce_ise_3a')!;
  const becStudent = engine.studentProfiles.get('student_bec_cse_3a')!;
  const audience = {
    colleges: quiz.audience_colleges,
    departments: quiz.audience_departments,
    years: quiz.audience_years,
    branches: quiz.audience_branches,
    divisions: quiz.audience_divisions,
    semesters: quiz.audience_semesters,
  };
  assert.equal(matchesLiveQuizAudience(rvStudent, quiz.college_id, audience), true);
  assert.equal(matchesLiveQuizAudience(becStudent, quiz.college_id, audience), false);
});

test('Scenario 6: Basaveshwar administrator attempts to submit an RV college ID directly to the backend -> reject', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const maliciousInput: LiveQuizDraftInput = {
    college_id: 'col_rvce_bengaluru', // Trying to forge RV college ID
    title: 'Forged RV Quiz by BEC Admin',
    subject: 'Security',
    audience: {
      colleges: ['col_rvce_bengaluru'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  };

  assert.throws(
    () => {
      engine.saveDraft(becAdminId, maliciousInput);
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /Administrators can only create and manage quizzes for their own verified college/i);
      return true;
    }
  );
});

test('Scenario 7: Basaveshwar administrator attempts to submit All Colleges scope -> reject', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  const allCollegesInput: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'BEC Admin attempting Global Quiz',
    subject: 'Aptitude',
    audience: {
      colleges: ['all'], // Trying to target All Colleges
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  };

  assert.throws(
    () => {
      engine.saveDraft(becAdminId, allCollegesInput);
    },
    (err: any) => {
      assert.equal(err.statusCode, 400);
      assert.match(err.message, /Quizzes cannot be created for All Colleges or other institutions/i);
      return true;
    }
  );

  // Also test with asterisk wildcard:
  const wildcardInput = { ...allCollegesInput, audience: { ...allCollegesInput.audience, colleges: ['*'] } };
  assert.throws(
    () => {
      engine.saveDraft(becAdminId, wildcardInput);
    },
    (err: any) => {
      assert.equal(err.statusCode, 400);
      return true;
    }
  );
});

test('Scenario 8: RV student attempts to join a Basaveshwar-only quiz -> reject', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  // BEC Admin creates and hosts a quiz
  const becQuiz = engine.saveDraft(becAdminId, {
    college_id: 'col_bec_bagalkot',
    title: 'BEC Exclusive Quiz',
    subject: 'Basics',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  });

  const hosted = engine.hostQuiz(becAdminId, becQuiz.id, 'BEC-1234');

  // RV student has the valid Live Quiz Code but belongs to col_rvce_bengaluru
  assert.throws(
    () => {
      engine.joinQuiz('student_rvce_ise_3a', hosted.join_code!);
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.equal(err.message, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
      return true;
    }
  );

  // Check audit log recorded rejection
  const log = engine.joinAuditLogs.find((l) => l.userId === 'student_rvce_ise_3a');
  assert.ok(log);
  assert.equal(log?.status, 'rejected');
  assert.equal(log?.reason, 'outside_college');
});

test('Scenario 9: Basaveshwar student satisfying all filters can join using the valid Live Quiz Code', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';

  // BEC Admin creates a targeted quiz for CSE, 3rd Year, Div A, Sem 5
  const becQuiz = engine.saveDraft(becAdminId, {
    college_id: 'col_bec_bagalkot',
    title: 'BEC CSE 3rd Year Division A Semester 5 Quiz',
    subject: 'Cloud Computing',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: ['Computer Science and Engineering (CSE)'],
      years: ['3rd Year'],
      branches: [],
      divisions: ['A'],
      semesters: ['Semester 5'],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  });

  const hosted = engine.hostQuiz(becAdminId, becQuiz.id, 'BEC-9999');

  // Matching BEC student joins with valid code
  const result = engine.joinQuiz('student_bec_cse_3a', hosted.join_code!);
  assert.equal(result.success, true);
  assert.equal(result.quiz.id, hosted.id);

  // Audit log recorded success
  const log = engine.joinAuditLogs.find((l) => l.userId === 'student_bec_cse_3a');
  assert.ok(log);
  assert.equal(log?.status, 'joined');
});

test('Scenario 10: Verify that editing and saving a draft cannot change its college ownership', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';
  const rvAdminId = 'admin_rvce_user';
  const becAdmin2Id = 'admin_bec_user_2';

  // BEC Admin 1 creates draft
  const draft = engine.saveDraft(becAdminId, {
    college_id: 'col_bec_bagalkot',
    title: 'Original BEC Draft',
    subject: 'Math',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  });

  // Attempt A: BEC Admin 1 attempts to change draft college to RV College
  assert.throws(
    () => {
      engine.saveDraft(becAdminId, {
        id: draft.id,
        college_id: 'col_rvce_bengaluru', // changing college
        title: 'Draft with changed college',
        subject: 'Math',
        audience: {
          colleges: ['col_rvce_bengaluru'],
          departments: [],
          years: [],
          branches: [],
          divisions: [],
          semesters: [],
        },
        attempt_duration_minutes: 30,
        scheduled_start_at: draft.scheduled_start_at,
        scheduled_end_at: draft.scheduled_end_at,
        total_marks: 10,
        question_count: 10,
        marks_per_question: 1,
        negative_marking: false,
        negative_marks: 0,
        result_release: 'after_submission',
        shuffle_options: false,
        start_mode: 'manual',
      });
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /Administrators can only create and manage quizzes for their own verified college/i);
      return true;
    }
  );

  // Attempt B: RV Admin attempts to edit BEC draft
  assert.throws(
    () => {
      engine.saveDraft(rvAdminId, {
        id: draft.id,
        college_id: 'col_rvce_bengaluru',
        title: 'Draft hijacked by RV Admin',
        subject: 'Math',
        audience: {
          colleges: ['col_rvce_bengaluru'],
          departments: [],
          years: [],
          branches: [],
          divisions: [],
          semesters: [],
        },
        attempt_duration_minutes: 30,
        scheduled_start_at: draft.scheduled_start_at,
        scheduled_end_at: draft.scheduled_end_at,
        total_marks: 10,
        question_count: 10,
        marks_per_question: 1,
        negative_marking: false,
        negative_marks: 0,
        result_release: 'after_submission',
        shuffle_options: false,
        start_mode: 'manual',
      });
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /You are not authorized to edit quizzes belonging to another college/i);
      return true;
    }
  );

  // Attempt C: Another BEC Admin (Admin 2) attempts to edit Admin 1's draft
  assert.throws(
    () => {
      engine.saveDraft(becAdmin2Id, {
        id: draft.id,
        college_id: 'col_bec_bagalkot',
        title: 'Draft edited by Admin 2',
        subject: 'Math',
        audience: {
          colleges: ['col_bec_bagalkot'],
          departments: [],
          years: [],
          branches: [],
          divisions: [],
          semesters: [],
        },
        attempt_duration_minutes: 30,
        scheduled_start_at: draft.scheduled_start_at,
        scheduled_end_at: draft.scheduled_end_at,
        total_marks: 10,
        question_count: 10,
        marks_per_question: 1,
        negative_marking: false,
        negative_marks: 0,
        result_release: 'after_submission',
        shuffle_options: false,
        start_mode: 'manual',
      });
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /You are not authorized to edit another administrator’s quiz draft/i);
      return true;
    }
  );

  // Verified: Quiz college remains untouched
  const persistedDraft = engine.quizzes.get(draft.id)!;
  assert.equal(persistedDraft.college_id, 'col_bec_bagalkot');
  assert.deepEqual(persistedDraft.audience_colleges, ['col_bec_bagalkot']);
});

test('Save Draft create/update: creates only once, updates by returned ID, and rejects missing IDs', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const adminId = 'admin_bec_user';
  const baseInput = {
    college_id: 'col_bec_bagalkot',
    title: 'Created Draft',
    subject: 'Math',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission' as const,
    shuffle_options: false,
    start_mode: 'manual' as const,
  };

  const created = engine.saveDraft(adminId, baseInput);
  assert.equal(engine.quizzes.get(created.id)?.title, 'Created Draft');

  const updated = engine.saveDraft(adminId, {
    ...baseInput,
    id: created.id,
    title: 'Updated Draft',
  });
  assert.equal(updated.id, created.id);
  assert.equal(engine.quizzes.get(created.id)?.title, 'Updated Draft');
  assert.equal(engine.quizzes.size, 1);

  assert.throws(
    () => engine.saveDraft(adminId, {
      ...baseInput,
      id: 'missing-draft-id',
    }),
    (err: any) => {
      assert.equal(err.statusCode, 404);
      assert.equal(err.message, 'The quiz draft was not found.');
      return true;
    },
  );
});

test('Scenario 11: Verify that quiz extensions and other management operations cannot cross college boundaries', () => {
  const engine = new StrictCollegeAdminAuthEngine();
  const becAdminId = 'admin_bec_user';
  const rvAdminId = 'admin_rvce_user';

  // BEC Admin creates and hosts a quiz
  const becQuiz = engine.saveDraft(becAdminId, {
    college_id: 'col_bec_bagalkot',
    title: 'BEC Live Quiz For Extension Test',
    subject: 'Algorithms',
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(Date.now() + 60000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 10,
    question_count: 10,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    start_mode: 'manual',
  });

  const hosted = engine.hostQuiz(becAdminId, becQuiz.id, 'BEC-EXT-1');

  // Attempt 1: RV Admin attempts to extend time on BEC quiz
  assert.throws(
    () => {
      engine.extendQuizTime(rvAdminId, hosted.id, 15);
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /You are not authorized to manage quizzes for this college/i);
      return true;
    }
  );

  // Attempt 2: RV Admin attempts to host BEC quiz
  assert.throws(
    () => {
      engine.hostQuiz(rvAdminId, hosted.id, 'RV-FORGE-1');
    },
    (err: any) => {
      assert.equal(err.statusCode, 403);
      assert.match(err.message, /You are not authorized to manage quizzes for this college/i);
      return true;
    }
  );

  // Attempt 3: BEC Admin extends time on their own quiz -> success
  engine.extendQuizTime(becAdminId, hosted.id, 15);
  assert.equal(hosted.attempt_duration_minutes, 45);
});
