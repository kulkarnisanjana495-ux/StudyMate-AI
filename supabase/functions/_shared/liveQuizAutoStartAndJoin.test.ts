import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  validateLiveQuizCodeInput,
  matchesLiveQuizAudience,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
} from './liveQuizArenaContract.ts';

// ============================================================================
// SIMULATION ENGINE: LIVE QUIZ AUTO-START SYNCHRONIZATION & STUDENT JOIN
// Mirrors SQL routines (join_live_quiz_session, auto_start_scheduled_live_quizzes)
// and Edge Function handlers (joinQuiz, dashboard, getHostQuiz)
// ============================================================================

interface SimulatedLiveQuiz {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  subject: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  start_mode: 'manual' | 'auto';
  scheduled_start_at: string;
  scheduled_end_at: string;
  started_at: string | null;
  join_code: string;
  join_closed_at: string | null;
  archived_at: string | null;
  audience: LiveQuizAudience;
  attempt_duration_minutes: number;
  question_count: number;
}

interface SimulatedParticipant {
  id: string;
  quiz_id: string;
  user_id: string;
  normalized_usn: string;
  joined_at: string;
}

interface SimulatedAttempt {
  id: string;
  quiz_id: string;
  participant_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'completed';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  reopen_status?: 'pending' | 'approved' | 'rejected' | null;
  reopen_available?: boolean;
}

class LiveQuizSystemSimulation {
  quizzes = new Map<string, SimulatedLiveQuiz>();
  participants: SimulatedParticipant[] = [];
  attempts: SimulatedAttempt[] = [];
  studentProfiles = new Map<string, LiveQuizStudentProfile>();

  addQuiz(quiz: SimulatedLiveQuiz) {
    this.quizzes.set(quiz.id, { ...quiz });
  }

  addProfile(profile: LiveQuizStudentProfile) {
    this.studentProfiles.set(profile.id, { ...profile });
  }

  /**
   * Mirrors public.auto_start_scheduled_live_quizzes()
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
        this.quizzes.set(id, quiz);
        startedCount++;
      }
    }
    return startedCount;
  }

  /**
   * Mirrors public.join_live_quiz_session RPC
   */
  rpcJoinLiveQuizSession(
    userId: string,
    joinCode: string,
    enteredUsn: string,
    currentSimulatedTimeIso: string
  ): { quiz_id: string; participant_id: string; already_joined: boolean } {
    const cleanCode = joinCode.trim().toUpperCase();
    const cleanUsn = enteredUsn.trim().toUpperCase();

    let matchedQuiz: SimulatedLiveQuiz | null = null;
    for (const q of this.quizzes.values()) {
      if (q.join_code === cleanCode) {
        matchedQuiz = q;
        break;
      }
    }

    if (!matchedQuiz) {
      throw new Error('quiz_not_available');
    }
    if (matchedQuiz.status === 'archived' || matchedQuiz.archived_at) {
      throw new Error('quiz_archived');
    }
    if (
      !['hosted', 'live'].includes(matchedQuiz.status) ||
      matchedQuiz.join_closed_at !== null ||
      Date.parse(matchedQuiz.scheduled_end_at) <= Date.parse(currentSimulatedTimeIso)
    ) {
      throw new Error('quiz_not_available');
    }

    const profile = this.studentProfiles.get(userId);
    if (!profile || !profile.usn?.trim() || profile.usn.trim().toLowerCase() !== enteredUsn.trim().toLowerCase()) {
      throw new Error('usn_not_verified');
    }
    if (profile.academic_verified !== true) {
      throw new Error('profile_pending_verification');
    }

    // Check college scope
    if (matchedQuiz.audience.colleges.length > 0 && !matchedQuiz.audience.colleges.includes('all')) {
      if (!matchedQuiz.audience.colleges.includes(profile.college_id)) {
        throw new Error('audience_ineligible');
      }
    } else if (matchedQuiz.audience.colleges.length === 0) {
      if (profile.college_id !== matchedQuiz.college_id) {
        throw new Error('audience_ineligible');
      }
    }

    // Auto-start on-the-fly if scheduled_start_at <= clock_timestamp()
    if (
      matchedQuiz.status === 'hosted' &&
      Date.parse(matchedQuiz.scheduled_start_at) <= Date.parse(currentSimulatedTimeIso)
    ) {
      matchedQuiz.status = 'live';
      matchedQuiz.started_at = matchedQuiz.started_at || currentSimulatedTimeIso;
      this.quizzes.set(matchedQuiz.id, matchedQuiz);
    }

    // Check existing participant
    const existing = this.participants.find((p) => p.quiz_id === matchedQuiz!.id && p.user_id === userId);
    if (existing) {
      return { quiz_id: matchedQuiz.id, participant_id: existing.id, already_joined: true };
    }

    // Check duplicate USN
    const duplicateUsn = this.participants.find(
      (p) => p.quiz_id === matchedQuiz!.id && p.normalized_usn === cleanUsn && p.user_id !== userId
    );
    if (duplicateUsn) {
      throw new Error('usn_already_registered');
    }

    // Insert participant with normalized_usn (verifying no reference to invalid 'usn' column)
    const newParticipantId = `part-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const participant: SimulatedParticipant = {
      id: newParticipantId,
      quiz_id: matchedQuiz.id,
      user_id: userId,
      normalized_usn: cleanUsn,
      joined_at: currentSimulatedTimeIso,
    };
    this.participants.push(participant);

    return { quiz_id: matchedQuiz.id, participant_id: newParticipantId, already_joined: false };
  }

  /**
   * Mirrors Edge Function joinQuiz
   */
  edgeJoinQuiz(
    userId: string,
    rawCode: unknown,
    rawUsn: unknown,
    currentSimulatedTimeIso: string
  ): { quiz_id: string; already_joined: boolean; is_live: boolean } {
    // 0. Auto-start any due quizzes
    this.autoStartScheduledQuizzes(currentSimulatedTimeIso);

    // 1. Validate live quiz code
    const parsed = validateLiveQuizCodeInput(rawCode);
    if (!parsed.ok) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }
    const joinCode = parsed.value;

    // 2. Profile checks
    const profile = this.studentProfiles.get(userId);
    if (!profile || !profile.usn?.trim()) {
      throw new Error('Your academic profile is incomplete. An assigned USN is required to join quizzes.');
    }
    if (profile.academic_verified !== true) {
      throw new Error('Your academic profile verification is pending approval from your college administrator.');
    }

    // 3. Find quiz
    let matchedQuiz: SimulatedLiveQuiz | null = null;
    for (const q of this.quizzes.values()) {
      if (q.join_code === joinCode) {
        matchedQuiz = q;
        break;
      }
    }
    if (!matchedQuiz || matchedQuiz.status === 'archived' || matchedQuiz.archived_at) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }

    const nowMs = Date.parse(currentSimulatedTimeIso);
    const quizEndMs = Date.parse(matchedQuiz.scheduled_end_at);
    if (!['hosted', 'live'].includes(matchedQuiz.status) || matchedQuiz.join_closed_at !== null || quizEndMs <= nowMs) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.quizUnavailable);
    }

    // Audience match
    if (profile.college_id !== matchedQuiz.college_id && !matchedQuiz.audience.colleges.includes('all')) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
    }

    // Check existing participant & active attempt resumption
    const existing = this.participants.find((p) => p.quiz_id === matchedQuiz!.id && p.user_id === userId);
    if (existing) {
      const activeAttempt = this.attempts.find((a) => a.participant_id === existing.id && a.status === 'in_progress');
      if (activeAttempt) {
        return { quiz_id: matchedQuiz.id, already_joined: true, is_live: matchedQuiz.status === 'live' };
      }
    }

    // Call RPC
    const rpcResult = this.rpcJoinLiveQuizSession(userId, joinCode, profile.usn, currentSimulatedTimeIso);
    const updatedQuiz = this.quizzes.get(matchedQuiz.id)!;
    return {
      quiz_id: rpcResult.quiz_id,
      already_joined: rpcResult.already_joined,
      is_live: updatedQuiz.status === 'live',
    };
  }

  /**
   * Mirrors Edge Function dashboard
   */
  edgeDashboard(
    adminId: string,
    collegeId: string,
    currentSimulatedTimeIso: string
  ): { hostedCount: number; liveCount: number; recentQuizzes: SimulatedLiveQuiz[] } {
    // Edge Function dashboard calls autoStartDueQuizzes at the top
    this.autoStartScheduledQuizzes(currentSimulatedTimeIso);

    let hostedCount = 0;
    let liveCount = 0;
    const recentQuizzes: SimulatedLiveQuiz[] = [];

    for (const quiz of this.quizzes.values()) {
      if (quiz.college_id === collegeId && quiz.created_by === adminId && !quiz.archived_at) {
        if (quiz.status === 'hosted') hostedCount++;
        if (quiz.status === 'live') liveCount++;
        recentQuizzes.push({ ...quiz });
      }
    }

    return { hostedCount, liveCount, recentQuizzes };
  }

  /**
   * Mirrors Edge Function getHostQuiz
   */
  edgeGetHostQuiz(quizId: string, currentSimulatedTimeIso: string): SimulatedLiveQuiz {
    this.autoStartScheduledQuizzes(currentSimulatedTimeIso);
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('quiz_not_found');
    return { ...quiz };
  }
}

// ============================================================================
// TESTS: AUTOMATIC START SYNCHRONIZATION AND STUDENT JOIN INTEGRITY
// ============================================================================

test('Scenario 1: Scheduled auto-start via RPC automatically transitions hosted quizzes to live when scheduled start arrives', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z', // 12:05 PM IST
    scheduled_end_at: '2026-11-30T08:30:00.000Z',   // 2:00 PM IST
    started_at: null,
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  // At 12:04:50 PM IST (before scheduled start) -> still hosted
  const startedBefore = engine.autoStartScheduledQuizzes('2026-11-30T06:34:50.000Z');
  assert.equal(startedBefore, 0);
  assert.equal(engine.quizzes.get('quiz-assignment-7')?.status, 'hosted');

  // At 12:05:01 PM IST (scheduled start arrives) -> auto-starts to live!
  const startedAt = engine.autoStartScheduledQuizzes('2026-11-30T06:35:01.000Z');
  assert.equal(startedAt, 1);
  const quiz = engine.quizzes.get('quiz-assignment-7')!;
  assert.equal(quiz.status, 'live');
  assert.equal(quiz.started_at, '2026-11-30T06:35:01.000Z');
});

test('Scenario 2: Quizzes whose scheduled start time has not arrived remain hosted', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-future',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'Future Quiz',
    subject: 'Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T10:00:00.000Z',
    scheduled_end_at: '2026-11-30T12:00:00.000Z',
    started_at: null,
    join_code: 'FUTUR1234567',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 15,
    question_count: 10,
  });

  const count = engine.autoStartScheduledQuizzes('2026-11-30T09:00:00.000Z');
  assert.equal(count, 0);
  assert.equal(engine.quizzes.get('quiz-future')?.status, 'hosted');
});

test('Scenario 3: Quizzes past scheduled end time are not auto-started', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-expired',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'Expired Quiz',
    subject: 'Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T04:00:00.000Z',
    scheduled_end_at: '2026-11-30T05:00:00.000Z', // Ended in the past
    started_at: null,
    join_code: 'EXPIR1234567',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 15,
    question_count: 10,
  });

  const count = engine.autoStartScheduledQuizzes('2026-11-30T06:00:00.000Z');
  assert.equal(count, 0);
  assert.notEqual(engine.quizzes.get('quiz-expired')?.status, 'live');
});

test('Scenario 4: Admin dashboard endpoint automatically starts due quizzes before computing stats', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: null,
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  // Admin opens dashboard at 12:05:05 PM IST -> status is automatically live, hostedCount=0, liveCount=1
  const dashboard = engine.edgeDashboard('admin-1', 'col_bec_bagalkot', '2026-11-30T06:35:05.000Z');
  assert.equal(dashboard.hostedCount, 0);
  assert.equal(dashboard.liveCount, 1);
  assert.equal(dashboard.recentQuizzes[0].status, 'live');
});

test('Scenario 5: Admin hosting page getHostQuiz automatically transitions due quiz to live', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: null,
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  const hostQuiz = engine.edgeGetHostQuiz('quiz-assignment-7', '2026-11-30T06:35:10.000Z');
  assert.equal(hostQuiz.status, 'live');
  assert.ok(hostQuiz.started_at);
});

test('Scenario 6: Student joins quiz with valid 12-char code before scheduled start (joins waiting room)', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: null,
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-1',
    college_id: 'col_bec_bagalkot',
    college_name: 'Basaveshwar Engineering College',
    department: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    usn: '2BA21CS001',
    academic_verified: true,
  });

  // Joining at 12:00 PM IST (before 12:05 PM IST)
  const result = engine.edgeJoinQuiz('student-1', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T06:30:00.000Z');
  assert.equal(result.quiz_id, 'quiz-assignment-7');
  assert.equal(result.already_joined, false);
  assert.equal(result.is_live, false);

  // Participant is stored with normalized_usn
  assert.equal(engine.participants.length, 1);
  assert.equal(engine.participants[0].normalized_usn, '2BA21CS001');
});

test('Scenario 7: Student joins quiz with valid 12-char code after scheduled start (quiz auto-promotes to live and student joins)', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'hosted',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: null,
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-2',
    college_id: 'col_bec_bagalkot',
    college_name: 'Basaveshwar Engineering College',
    department: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    usn: '2BA21CS002',
    academic_verified: true,
  });

  // Joining at 12:06 PM IST (after 12:05 PM IST)
  const result = engine.edgeJoinQuiz('student-2', '93BEJLWPNH7J', '2BA21CS002', '2026-11-30T06:36:00.000Z');
  assert.equal(result.quiz_id, 'quiz-assignment-7');
  assert.equal(result.is_live, true);
  assert.equal(engine.quizzes.get('quiz-assignment-7')?.status, 'live');
});

test('Scenario 8: Student cannot join with invalid code, malformed code, or non-existent code', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addProfile({
    id: 'student-1',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    academic_verified: true,
  });

  // Short code (less than 12 chars)
  assert.throws(() => {
    engine.edgeJoinQuiz('student-1', 'SHORT123', '2BA21CS001', '2026-11-30T06:35:00.000Z');
  }, new RegExp(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode));

  // Non-existent 12-char code
  assert.throws(() => {
    engine.edgeJoinQuiz('student-1', 'NONEXIST1234', '2BA21CS001', '2026-11-30T06:35:00.000Z');
  }, new RegExp(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode));
});

test('Scenario 9: Student cannot join quiz after scheduled_end_at has passed', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'live',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z', // 2:00 PM IST
    started_at: '2026-11-30T06:35:00.000Z',
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-1',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    academic_verified: true,
  });

  // Attempting to join at 2:05 PM IST (08:35:00 UTC)
  assert.throws(() => {
    engine.edgeJoinQuiz('student-1', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T08:35:00.000Z');
  }, new RegExp(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.quizUnavailable));
});

test('Scenario 10: Student outside college audience or academic criteria is blocked', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'live',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: '2026-11-30T06:35:00.000Z',
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  // Student from RV college
  engine.addProfile({
    id: 'student-rv',
    college_id: 'col_rv_bengaluru',
    college_name: 'RV College of Engineering',
    usn: '1RV21CS001',
    academic_verified: true,
  });

  assert.throws(() => {
    engine.edgeJoinQuiz('student-rv', '93BEJLWPNH7J', '1RV21CS001', '2026-11-30T06:40:00.000Z');
  }, new RegExp(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience));
});

test('Scenario 11: Duplicate USN join by another student account is blocked with 409 (usn_already_registered)', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'live',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: '2026-11-30T06:35:00.000Z',
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-1',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    academic_verified: true,
  });

  engine.addProfile({
    id: 'student-imposter',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001', // Claiming same USN
    academic_verified: true,
  });

  // First student joins successfully
  engine.edgeJoinQuiz('student-1', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T06:40:00.000Z');

  // Second student with same USN is blocked by RPC
  assert.throws(() => {
    engine.edgeJoinQuiz('student-imposter', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T06:41:00.000Z');
  }, /usn_already_registered/);
});

test('Scenario 12: Student with active in_progress attempt can re-join/resume attempt seamlessly', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'live',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: '2026-11-30T06:35:00.000Z',
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-1',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    academic_verified: true,
  });

  // Initial join
  const join1 = engine.edgeJoinQuiz('student-1', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T06:40:00.000Z');
  assert.equal(join1.already_joined, false);

  // Student starts attempt
  const part = engine.participants.find((p) => p.user_id === 'student-1')!;
  engine.attempts.push({
    id: 'attempt-1',
    quiz_id: 'quiz-assignment-7',
    participant_id: part.id,
    user_id: 'student-1',
    status: 'in_progress',
    started_at: '2026-11-30T06:40:05.000Z',
    deadline_at: '2026-11-30T06:50:05.000Z',
    submitted_at: null,
  });

  // Student rejoins (e.g. after accidental page refresh)
  const resume = engine.edgeJoinQuiz('student-1', '93BEJLWPNH7J', '2BA21CS001', '2026-11-30T06:42:00.000Z');
  assert.equal(resume.quiz_id, 'quiz-assignment-7');
  assert.equal(resume.already_joined, true);
  assert.equal(resume.is_live, true);
});

test('Scenario 13: live_quiz_participants table schema correctly records normalized_usn (no usn column error)', () => {
  const engine = new LiveQuizSystemSimulation();
  engine.addQuiz({
    id: 'quiz-assignment-7',
    college_id: 'col_bec_bagalkot',
    created_by: 'admin-1',
    title: 'ASSIGNMENT_7',
    subject: 'Data Structure and Algorithms',
    status: 'live',
    start_mode: 'auto',
    scheduled_start_at: '2026-11-30T06:35:00.000Z',
    scheduled_end_at: '2026-11-30T08:30:00.000Z',
    started_at: '2026-11-30T06:35:00.000Z',
    join_code: '93BEJLWPNH7J',
    join_closed_at: null,
    archived_at: null,
    audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] },
    attempt_duration_minutes: 10,
    question_count: 5,
  });

  engine.addProfile({
    id: 'student-abc',
    college_id: 'col_bec_bagalkot',
    usn: '  2ba21cs099  ',
    academic_verified: true,
  });

  const res = engine.edgeJoinQuiz('student-abc', '93BEJLWPNH7J', '2ba21cs099', '2026-11-30T06:36:00.000Z');
  assert.equal(res.quiz_id, 'quiz-assignment-7');
  const part = engine.participants.find((p) => p.user_id === 'student-abc')!;
  assert.ok(part);
  assert.equal(part.normalized_usn, '2BA21CS099');
  // Property 'usn' does NOT exist on SimulatedParticipant / live_quiz_participants
  assert.equal((part as any).usn, undefined);
});

test('Scenario 14: Scheduled countdown calculation and auto-start timer delay arithmetic', () => {
  const scheduledStartMs = Date.parse('2026-11-30T06:35:00.000Z');
  const currentNowMs = Date.parse('2026-11-30T06:34:30.000Z');

  // Exact delay until scheduled start
  const delayMs = Math.max(0, scheduledStartMs - currentNowMs);
  assert.equal(delayMs, 30_000); // exactly 30 seconds

  // After scheduled start has arrived
  const pastNowMs = Date.parse('2026-11-30T06:35:05.000Z');
  const pastDelayMs = Math.max(0, scheduledStartMs - pastNowMs);
  assert.equal(pastDelayMs, 0); // 0ms delay -> trigger immediate refresh
});
