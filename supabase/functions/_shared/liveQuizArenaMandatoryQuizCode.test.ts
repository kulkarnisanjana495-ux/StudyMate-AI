import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  StudentJoinRateLimiter,
  validateLiveQuizCodeInput,
  extractLiveQuizJoinCode,
  isValidLiveQuizJoinCode,
  normalizeLiveQuizJoinCode,
  matchesLiveQuizAudience,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
} from './liveQuizArenaContract.ts';

// ============================================================================
// SIMULATION ENGINE FOR MANDATORY LIVE QUIZ CODE ENFORCEMENT & PARTICIPATION
// Mirroring supabase/functions/live-quiz-arena/index.ts
// ============================================================================

interface MockQuiz {
  id: string;
  college_id: string;
  title: string;
  subject: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  join_code: string;
  join_closed_at: string | null;
  scheduled_start_at: string;
  scheduled_end_at: string;
  audience: LiveQuizAudience;
  attempt_duration_minutes: number;
  question_count: number;
}

interface MockParticipant {
  id: string;
  quiz_id: string;
  user_id: string;
  entered_usn: string;
  joined_at: string;
}

interface MockAttempt {
  id: string;
  quiz_id: string;
  participant_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  submission_reason: string | null;
}

class LiveQuizArenaSystemSimulation {
  quizzes = new Map<string, MockQuiz>();
  participants: MockParticipant[] = [];
  attempts: MockAttempt[] = [];
  rateLimiter = new StudentJoinRateLimiter(5, 15, 15);

  addQuiz(quiz: MockQuiz) {
    this.quizzes.set(quiz.id, quiz);
  }

  // 1. Join Quiz (Mandatory Code Enforcement)
  joinQuiz(
    userId: string,
    profile: LiveQuizStudentProfile,
    rawCode: unknown,
    rawUsn?: string,
    now = Date.now(),
  ): { quiz_id: string; already_joined: boolean } {
    // 1. Rate limiter check
    const rateLimit = this.rateLimiter.check(userId, now);
    if (!rateLimit.allowed) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.rateLimited);
    }

    // 2. Validate live quiz code input
    const parsedCode = validateLiveQuizCodeInput(rawCode);
    if (!parsedCode.ok) {
      this.rateLimiter.recordFailure(userId, now);
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }
    const joinCode = parsedCode.value;

    // 3. Profile checks
    if (!profile.usn?.trim()) {
      throw new Error('Your academic profile is incomplete. An assigned USN is required to join quizzes.');
    }
    if (profile.academic_verified !== true) {
      throw new Error('Your academic profile verification is pending approval from your college administrator. Once approved, you will be able to join live quizzes.');
    }

    // 4. Query quiz by join_code
    let matchedQuiz: MockQuiz | null = null;
    for (const q of this.quizzes.values()) {
      if (q.join_code === joinCode) {
        matchedQuiz = q;
        break;
      }
    }

    if (!matchedQuiz || matchedQuiz.status === 'archived') {
      this.rateLimiter.recordFailure(userId, now);
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }

    // Check availability
    const endMs = Date.parse(matchedQuiz.scheduled_end_at);
    if (
      !['hosted', 'live'].includes(matchedQuiz.status) ||
      matchedQuiz.join_closed_at !== null ||
      (Number.isFinite(endMs) && endMs <= now)
    ) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.quizUnavailable);
    }

    // 5. Audience matching
    if (!matchesLiveQuizAudience(profile, matchedQuiz.college_id, matchedQuiz.audience)) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
    }

    // 6. Existing participant check
    const existing = this.participants.find(
      (p) => p.quiz_id === matchedQuiz!.id && p.user_id === userId,
    );

    if (existing) {
      const attempt = this.attempts.find((a) => a.participant_id === existing.id);
      if (attempt && (attempt.status === 'submitted' || attempt.status === 'timed_out')) {
        throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.alreadySubmitted);
      }
      this.rateLimiter.reset(userId);
      return { quiz_id: matchedQuiz.id, already_joined: true };
    }

    // Register participant
    const participantId = `part-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.participants.push({
      id: participantId,
      quiz_id: matchedQuiz.id,
      user_id: userId,
      entered_usn: rawUsn || profile.usn,
      joined_at: new Date(now).toISOString(),
    });

    this.rateLimiter.reset(userId);
    return { quiz_id: matchedQuiz.id, already_joined: false };
  }

  // 2. Direct API call to join_available_quiz (must reject missing code)
  joinAvailableQuiz(
    userId: string,
    profile: LiveQuizStudentProfile,
    quizId: string,
    rawCode?: unknown,
    rawUsn?: string,
    now = Date.now(),
  ) {
    if (!rawCode || typeof rawCode !== 'string' || !rawCode.trim()) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.codeRequiredToJoin);
    }
    return this.joinQuiz(userId, profile, rawCode, rawUsn, now);
  }

  // 3. Waiting Room Access Check (requires prior code registration)
  getWaitingRoom(userId: string, quizId: string) {
    const participant = this.participants.find(
      (p) => p.quiz_id === quizId && p.user_id === userId,
    );
    if (!participant) {
      throw new Error('You have not joined this quiz.');
    }
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');
    return { quiz, participant };
  }

  // 4. Begin Attempt (requires prior code registration, no auto-join fallback)
  beginAttempt(userId: string, quizId: string, now = Date.now()) {
    const participant = this.participants.find(
      (p) => p.quiz_id === quizId && p.user_id === userId,
    );
    if (!participant) {
      throw new Error(LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.codeRequiredToBegin);
    }
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('Quiz not found');

    const existing = this.attempts.find((a) => a.participant_id === participant.id);
    if (existing) {
      return existing;
    }

    const startIso = new Date(now).toISOString();
    const deadlineIso = new Date(now + quiz.attempt_duration_minutes * 60 * 1000).toISOString();
    const attempt: MockAttempt = {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      quiz_id: quizId,
      participant_id: participant.id,
      user_id: userId,
      status: 'in_progress',
      started_at: startIso,
      deadline_at: deadlineIso,
      submitted_at: null,
      submission_reason: null,
    };
    this.attempts.push(attempt);
    return attempt;
  }

  // 5. Resume Attempt (resuming authorized attempt does NOT re-prompt for code)
  getAttempt(userId: string, attemptId: string) {
    const attempt = this.attempts.find((a) => a.id === attemptId);
    if (!attempt) throw new Error('Attempt not found');
    // Ensure attempt belongs to user
    if (attempt.user_id !== userId) {
      throw new Error('Access denied: attempt does not belong to this user.');
    }
    return attempt;
  }
}

// ============================================================================
// TEST SUITE: MANDATORY LIVE QUIZ CODE ENFORCEMENT (12 SCENARIOS)
// ============================================================================

test('Mandatory Live Quiz Code Suite', async (t) => {
  const collegeA = 'college-bec-111';
  const collegeB = 'college-rvce-222';

  const validProfileBEC: LiveQuizStudentProfile = {
    college_id: collegeA,
    academic_verified: true,
    usn: '2BA20CS001',
    department: 'Computer Science and Engineering',
    branch: 'CSE',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    division: 'A',
  };

  const validProfileRVCE: LiveQuizStudentProfile = {
    college_id: collegeB,
    academic_verified: true,
    usn: '1RV20CS099',
    department: 'Computer Science and Engineering',
    branch: 'CSE',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    division: 'B',
  };

  const quizRestrictedBEC: MockQuiz = {
    id: 'quiz-bec-only-001',
    college_id: collegeA,
    title: 'BEC Data Structures Examination',
    subject: 'Data Structures',
    status: 'live',
    join_code: 'BECD99DATA26',
    join_closed_at: null,
    scheduled_start_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    audience: {
      colleges: [collegeA],
      departments: ['Computer Science and Engineering'],
      years: ['3rd Year'],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 45,
    question_count: 30,
  };

  const quizAllColleges: MockQuiz = {
    id: 'quiz-all-colleges-002',
    college_id: collegeA,
    title: 'Inter-College Coding Olympiad',
    subject: 'Algorithms',
    status: 'live',
    join_code: 'ALLC99MATH26',
    join_closed_at: null,
    scheduled_start_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    audience: {
      colleges: ['all'], // All Colleges
      departments: ['Computer Science and Engineering'],
      years: ['3rd Year'],
      branches: [],
      divisions: [],
      semesters: [],
    },
    attempt_duration_minutes: 60,
    question_count: 40,
  };

  await t.test('Scenario 1: Attempt to join without entering code is blocked', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // Empty string
    assert.throws(
      () => sys.joinQuiz('user-1', validProfileBEC, ''),
      (err: Error) => err.message === LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode,
    );

    // Null or undefined
    assert.throws(
      () => sys.joinQuiz('user-1', validProfileBEC, null),
      (err: Error) => err.message === LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode,
    );

    // Whitespace only
    assert.throws(
      () => sys.joinQuiz('user-1', validProfileBEC, '   '),
      (err: Error) => err.message === LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode,
    );
  });

  await t.test('Scenario 2: Invalid code is rejected with exact canonical message', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // 12-char code that does not match any quiz
    assert.throws(
      () => sys.joinQuiz('user-1', validProfileBEC, 'WRONG99COD99'),
      (err: Error) => err.message === 'The Live Quiz Code you entered is incorrect. Please check and try again.',
    );
  });

  await t.test('Scenario 3: Valid code allows eligible student to join successfully', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    const res = sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26');
    assert.equal(res.quiz_id, quizRestrictedBEC.id);
    assert.equal(res.already_joined, false);

    // Now verified as participant in database
    const room = sys.getWaitingRoom('user-bec-1', quizRestrictedBEC.id);
    assert.equal(room.quiz.id, quizRestrictedBEC.id);
    assert.equal(room.participant.user_id, 'user-bec-1');
  });

  await t.test('Scenario 4: Foreign college student enters code for college-restricted quiz is rejected', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // RVCE student has the code 'BECD99DATA26' but quiz is restricted to BEC
    assert.throws(
      () => sys.joinQuiz('user-rvce-1', validProfileRVCE, 'BECD99DATA26'),
      (err: Error) => err.message === 'You are not eligible to join this quiz based on its audience restrictions.',
    );
  });

  await t.test('Scenario 5: Eligible student from any college enters code for All Colleges quiz is allowed', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizAllColleges);

    // BEC student joins All Colleges quiz
    const resA = sys.joinQuiz('user-bec-1', validProfileBEC, 'ALLC99MATH26');
    assert.equal(resA.quiz_id, quizAllColleges.id);

    // RVCE student also joins All Colleges quiz with code
    const resB = sys.joinQuiz('user-rvce-1', validProfileRVCE, 'ALLC99MATH26');
    assert.equal(resB.quiz_id, quizAllColleges.id);
  });

  await t.test('Scenario 6: Student outside department/year restrictions is rejected', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    const mechanicalProfileBEC: LiveQuizStudentProfile = {
      ...validProfileBEC,
      department: 'Mechanical Engineering',
      branch: 'MECH',
    };

    assert.throws(
      () => sys.joinQuiz('user-mech-1', mechanicalProfileBEC, 'BECD99DATA26'),
      (err: Error) => err.message === 'You are not eligible to join this quiz based on its audience restrictions.',
    );
  });

  await t.test('Scenario 7: Direct URL to waiting room without entering code is blocked', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // Student has NOT joined with code
    assert.throws(
      () => sys.getWaitingRoom('unjoined-student', quizRestrictedBEC.id),
      (err: Error) => err.message === 'You have not joined this quiz.',
    );
  });

  await t.test('Scenario 8: Direct API call to begin_attempt or join_available_quiz without code is blocked', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // 1. Direct call to beginAttempt without having joined
    assert.throws(
      () => sys.beginAttempt('unjoined-student', quizRestrictedBEC.id),
      (err: Error) => err.message === 'A valid Live Quiz Code is required to join this quiz before starting an attempt.',
    );

    // 2. Direct call to joinAvailableQuiz without providing code
    assert.throws(
      () => sys.joinAvailableQuiz('student-1', validProfileBEC, quizRestrictedBEC.id, undefined),
      (err: Error) => err.message === 'A valid Live Quiz Code is required to join any quiz. Bypassing code verification is not permitted.',
    );

    // 3. Direct call to joinAvailableQuiz with empty string code
    assert.throws(
      () => sys.joinAvailableQuiz('student-1', validProfileBEC, quizRestrictedBEC.id, '   '),
      (err: Error) => err.message === 'A valid Live Quiz Code is required to join any quiz. Bypassing code verification is not permitted.',
    );
  });

  await t.test('Scenario 9: Student with existing authorized attempt resumes correctly without re-entering code', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // 1. Initial join with code
    sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26');

    // 2. Start attempt
    const attempt = sys.beginAttempt('user-bec-1', quizRestrictedBEC.id);
    assert.ok(attempt.id);
    assert.equal(attempt.status, 'in_progress');

    // 3. Re-joining or getting waiting room recognizes existing join
    const recheck = sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26');
    assert.equal(recheck.already_joined, true);

    // 4. Resuming attempt directly loads using attempt ID without asking for code
    const resumed = sys.getAttempt('user-bec-1', attempt.id);
    assert.equal(resumed.id, attempt.id);
    assert.equal(resumed.status, 'in_progress');
  });

  await t.test('Scenario 10: Student cannot reuse another student’s attempt ID', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26');
    const attempt = sys.beginAttempt('user-bec-1', quizRestrictedBEC.id);

    // Impostor student tries to load user-bec-1's attempt
    assert.throws(
      () => sys.getAttempt('user-impostor-9', attempt.id),
      (err: Error) => err.message.includes('Access denied'),
    );
  });

  await t.test('Scenario 11: Rate limiting triggers after 5 failed code attempts', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    const now = Date.now();
    const attacker = 'attacker-user-007';

    // 1st to 4th incorrect attempts
    for (let i = 1; i <= 4; i++) {
      assert.throws(
        () => sys.joinQuiz(attacker, validProfileBEC, `BAD99COD99${i}`, undefined, now),
        (err: Error) => err.message === LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode,
      );
    }

    // 5th incorrect attempt causes lockout
    assert.throws(
      () => sys.joinQuiz(attacker, validProfileBEC, 'BAD99COD9955', undefined, now),
      (err: Error) => err.message === LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode,
    );

    // 6th attempt (even with valid code!) is blocked by rate limiter
    assert.throws(
      () => sys.joinQuiz(attacker, validProfileBEC, 'BECD99DATA26', undefined, now + 1000),
      (err: Error) => err.message === 'Too many incorrect attempts. Please try again later.',
    );

    // After 15 minutes lockout window expires, allowed again
    const afterLockout = now + 16 * 60 * 1000;
    const res = sys.joinQuiz(attacker, validProfileBEC, 'BECD99DATA26', undefined, afterLockout);
    assert.equal(res.quiz_id, quizRestrictedBEC.id);
  });

  await t.test('Scenario 12: Admin quiz creation & code normalization preserves 12-char code format', () => {
    // Test code normalization (spaces trimmed and uppercase)
    const messyCode = ' becd99data26 ';
    const clean = normalizeLiveQuizJoinCode(messyCode);
    assert.equal(clean, 'BECD99DATA26');
    assert.ok(isValidLiveQuizJoinCode(clean));

    // Test input with hyphens stripped during student input validation
    const parsed = validateLiveQuizCodeInput(' becd-99da-ta26 ');
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.equal(parsed.value, 'BECD99DATA26');
    }

    // Extracting code from URL
    const url = 'https://example.com/live-quiz-arena?code=ABCD2345EFGH';
    const extracted = extractLiveQuizJoinCode(url);
    assert.equal(extracted, 'ABCD2345EFGH');
  });

  await t.test('Scenario 13: Already submitted student cannot re-join without admin reopening approval', () => {
    const sys = new LiveQuizArenaSystemSimulation();
    sys.addQuiz(quizRestrictedBEC);

    // Join and submit
    sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26');
    const attempt = sys.beginAttempt('user-bec-1', quizRestrictedBEC.id);
    attempt.status = 'submitted';
    attempt.submitted_at = new Date().toISOString();

    // Entering code again returns already submitted
    assert.throws(
      () => sys.joinQuiz('user-bec-1', validProfileBEC, 'BECD99DATA26'),
      (err: Error) => err.message === 'You have already submitted this quiz.',
    );
  });
});
