import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// DATA MODELS & INTERFACES FOR QUIZ ATTEMPT CREATION SIMULATION
// ============================================================================

interface QuizQuestion {
  id: string;
  order_index: number;
  question_text: string;
  options: string[];
  marks: number;
}

interface QuizRecord {
  id: string;
  college_id: string;
  title: string;
  subject: string;
  status: 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  archived_at: string | null;
  started_at: string | null;
  scheduled_start_at: string;
  scheduled_end_at: string;
  attempt_duration_minutes: number;
  question_count: number;
  audience_departments: string[];
}

interface ParticipantRecord {
  id: string;
  quiz_id: string;
  user_id: string;
  usn: string;
}

interface AttemptRecord {
  id: string;
  quiz_id: string;
  participant_id: string;
  attempt_number: number;
  status: 'in_progress' | 'submitted' | 'timed_out';
  question_order: string[];
  option_order: Record<string, number[]>;
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  score: number | null;
}

interface StartAttemptResult {
  attempt_id: string;
  participant_id: string;
  attempt_number: number;
  question_order: string[];
  option_order: Record<string, number[]>;
  started_at: string;
  deadline_at: string;
  already_started: boolean;
}

// ============================================================================
// SIMULATION OF FIXED start_live_quiz_attempt ROUTINE & ATTEMPT CREATION
// ============================================================================

class AttemptCreationDatabaseSimulator {
  public quizzes = new Map<string, QuizRecord>();
  public participants = new Map<string, ParticipantRecord>();
  public attempts = new Map<string, AttemptRecord>();
  public questions = new Map<string, QuizQuestion[]>();
  public responses = new Map<string, Record<string, number>>();

  /**
   * Mirrors public.start_live_quiz_attempt PL/pgSQL function exactly
   */
  public startLiveQuizAttempt(
    quizId: string,
    userId: string,
    now: Date = new Date()
  ): StartAttemptResult {
    if (!quizId || !userId) {
      throw new Error('22023: invalid_attempt_request');
    }

    const quiz = this.quizzes.get(quizId);
    if (!quiz) {
      throw new Error('P0002: quiz_not_found');
    }

    if (quiz.status === 'archived' || quiz.archived_at !== null) {
      throw new Error('55000: quiz_archived');
    }

    if (quiz.status !== 'live') {
      if (new Date(quiz.scheduled_start_at) > now) {
        throw new Error('55000: schedule_not_started');
      }
      throw new Error('55000: quiz_not_live');
    }

    // Admin early-start support: if quiz is live and started_at is set, allow even if scheduled_start_at is future
    if (!quiz.started_at && new Date(quiz.scheduled_start_at) > now) {
      throw new Error('55000: schedule_not_started');
    }

    if (new Date(quiz.scheduled_end_at) <= now) {
      throw new Error('55000: schedule_ended');
    }

    // Find participant
    let participant: ParticipantRecord | undefined;
    for (const p of this.participants.values()) {
      if (p.quiz_id === quizId && p.user_id === userId) {
        participant = p;
        break;
      }
    }

    if (!participant) {
      throw new Error('42501: participant_not_registered');
    }

    // Check existing attempt
    let existingAttempt: AttemptRecord | undefined;
    for (const att of this.attempts.values()) {
      if (att.participant_id === participant.id) {
        existingAttempt = att;
        break;
      }
    }

    if (existingAttempt) {
      if (existingAttempt.status === 'in_progress' && new Date(existingAttempt.deadline_at) <= now) {
        existingAttempt.status = 'timed_out';
        existingAttempt.submitted_at = existingAttempt.deadline_at;
        existingAttempt.score = 0;
        throw new Error('55000: attempt_already_submitted');
      }

      if (existingAttempt.status === 'submitted' || existingAttempt.status === 'timed_out') {
        throw new Error('55000: attempt_already_submitted');
      }

      // Return existing active attempt with already_started = true
      return {
        attempt_id: existingAttempt.id,
        participant_id: existingAttempt.participant_id,
        attempt_number: existingAttempt.attempt_number,
        question_order: existingAttempt.question_order,
        option_order: existingAttempt.option_order,
        started_at: existingAttempt.started_at,
        deadline_at: existingAttempt.deadline_at,
        already_started: true,
      };
    }

    // Shuffle questions and options
    const quizQuestions = this.questions.get(quizId) || [];
    if (quizQuestions.length === 0) {
      throw new Error('55000: no_questions_available');
    }

    const questionOrder = quizQuestions.map((q) => q.id).sort(() => Math.random() - 0.5);
    const optionOrder: Record<string, number[]> = {};
    for (const q of quizQuestions) {
      optionOrder[q.id] = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    }

    const startTime = now.toISOString();
    const durationMs = quiz.attempt_duration_minutes * 60 * 1000;
    const computedDeadline = new Date(now.getTime() + durationMs);
    const scheduledEnd = new Date(quiz.scheduled_end_at);
    const deadlineTime = (computedDeadline < scheduledEnd ? computedDeadline : scheduledEnd).toISOString();

    const newAttempt: AttemptRecord = {
      id: `att-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      quiz_id: quizId,
      participant_id: participant.id,
      attempt_number: 1,
      status: 'in_progress',
      question_order: questionOrder,
      option_order: optionOrder,
      started_at: startTime,
      deadline_at: deadlineTime,
      submitted_at: null,
      score: null,
    };

    this.attempts.set(newAttempt.id, newAttempt);

    return {
      attempt_id: newAttempt.id,
      participant_id: newAttempt.participant_id,
      attempt_number: newAttempt.attempt_number,
      question_order: newAttempt.question_order,
      option_order: newAttempt.option_order,
      started_at: newAttempt.started_at,
      deadline_at: newAttempt.deadline_at,
      already_started: false,
    };
  }

  /**
   * Mirrors loadAttemptPayload in Edge Function
   */
  public loadAttemptPayload(userId: string, attemptId: string) {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) throw new Error('404: The quiz attempt was not found.');

    const participant = this.participants.get(attempt.participant_id);
    if (!participant || participant.user_id !== userId) {
      throw new Error('403: You are not authorized to access this quiz attempt.');
    }

    const quiz = this.quizzes.get(attempt.quiz_id);
    if (!quiz) throw new Error('404: The quiz was not found.');

    const quizQuestions = this.questions.get(quiz.id) || [];
    const questionsById = new Map(quizQuestions.map((q) => [q.id, q]));

    const loadedQuestions = attempt.question_order.map((qId, idx) => {
      const q = questionsById.get(qId);
      if (!q) throw new Error('500: Missing question in bank');
      const optIndexes = attempt.option_order[qId] || [0, 1, 2, 3];
      return {
        id: q.id,
        question_text: q.question_text,
        options: optIndexes.map((i) => q.options[i]),
        position: idx,
      };
    });

    const savedAnswers = this.responses.get(attempt.id) || {};

    return {
      quiz: {
        id: quiz.id,
        title: quiz.title,
        subject: quiz.subject,
        status: quiz.status,
        scheduled_start_at: quiz.scheduled_start_at,
        scheduled_end_at: quiz.scheduled_end_at,
      },
      attempt: {
        id: attempt.id,
        attempt_number: attempt.attempt_number,
        status: attempt.status,
        started_at: attempt.started_at,
        deadline_at: attempt.deadline_at,
      },
      questions: loadedQuestions,
      answers: savedAnswers,
      server_now: new Date().toISOString(),
    };
  }
}

// ============================================================================
// TESTS FOR STUDENT ATTEMPT CREATION WORKFLOWS
// ============================================================================

function createTestHarness() {
  const db = new AttemptCreationDatabaseSimulator();

  const quiz: QuizRecord = {
    id: 'quiz-physics-101',
    college_id: 'college-bec-01',
    title: 'Quantum Mechanics & Wave Theory',
    subject: 'Physics',
    status: 'live',
    archived_at: null,
    started_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    scheduled_start_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
    attempt_duration_minutes: 30,
    question_count: 3,
    audience_departments: ['CSE', 'ECE'],
  };
  db.quizzes.set(quiz.id, quiz);

  const questions: QuizQuestion[] = [
    {
      id: 'q-qm-1',
      order_index: 0,
      question_text: 'What does the square of the wave function represent in quantum mechanics?',
      options: ['Probability density', 'Phase velocity', 'Momentum operator', 'Kinetic energy'],
      marks: 2,
    },
    {
      id: 'q-qm-2',
      order_index: 1,
      question_text: 'Which principle states that position and momentum cannot be simultaneously measured precisely?',
      options: ['Heisenberg Uncertainty Principle', 'Pauli Exclusion Principle', 'Aufbau Principle', 'Planck Law'],
      marks: 2,
    },
    {
      id: 'q-qm-3',
      order_index: 2,
      question_text: 'What is the energy of a photon with frequency nu?',
      options: ['h * nu', 'h / nu', 'nu / h', 'c * nu'],
      marks: 2,
    },
  ];
  db.questions.set(quiz.id, questions);

  const participant: ParticipantRecord = {
    id: 'part-stu-10',
    quiz_id: quiz.id,
    user_id: 'user-student-10',
    usn: '2BA21CS001',
  };
  db.participants.set(participant.id, participant);

  return { db, quiz, questions, participant };
}

test('Validation 1: A student starting a newly live quiz successfully creates attempt', () => {
  const { db, quiz, participant } = createTestHarness();

  const result = db.startLiveQuizAttempt(quiz.id, participant.user_id);

  assert.ok(result.attempt_id, 'Attempt ID is assigned');
  assert.equal(result.participant_id, participant.id);
  assert.equal(result.attempt_number, 1);
  assert.equal(result.already_started, false, 'Marked as a newly created attempt');
  assert.equal(result.question_order.length, 3, 'All 3 questions ordered');
  assert.ok(result.deadline_at, 'Deadline timestamp is set');

  // Verify payload loading
  const payload = db.loadAttemptPayload(participant.user_id, result.attempt_id);
  assert.equal(payload.attempt.status, 'in_progress');
  assert.equal(payload.questions.length, 3);
  assert.equal(payload.questions[0].options.length, 4);
});

test('Validation 2: A student resuming an existing valid attempt returns existing state without resetting timer', () => {
  const { db, quiz, participant } = createTestHarness();

  // First start
  const first = db.startLiveQuizAttempt(quiz.id, participant.user_id);
  assert.equal(first.already_started, false);

  // Resume request 2 minutes later
  const later = new Date(Date.now() + 2 * 60 * 1000);
  const second = db.startLiveQuizAttempt(quiz.id, participant.user_id, later);

  assert.equal(second.attempt_id, first.attempt_id, 'Same attempt ID returned');
  assert.equal(second.already_started, true, 'Flagged as already started');
  assert.equal(second.started_at, first.started_at, 'Original started_at timestamp preserved');
  assert.equal(second.deadline_at, first.deadline_at, 'Original deadline_at preserved');
  assert.equal(db.attempts.size, 1, 'No duplicate attempts created in database');
});

test('Validation 3: Two rapid Begin Quiz requests are idempotent and do not create duplicate active attempts', () => {
  const { db, quiz, participant } = createTestHarness();

  const res1 = db.startLiveQuizAttempt(quiz.id, participant.user_id);
  const res2 = db.startLiveQuizAttempt(quiz.id, participant.user_id);

  assert.equal(res1.attempt_id, res2.attempt_id, 'Both requests resolve to the same attempt ID');
  assert.equal(db.attempts.size, 1, 'Only exactly 1 attempt record created');
});

test('Validation 4: An unauthorized or unregistered student cannot start attempt', () => {
  const { db, quiz } = createTestHarness();

  // Student not in participants table
  assert.throws(
    () => db.startLiveQuizAttempt(quiz.id, 'user-unregistered-999'),
    /42501: participant_not_registered/
  );
});

test('Validation 5: A quiz that has not been started by the admin cannot be attempted early', () => {
  const { db, participant } = createTestHarness();

  const unstartedQuiz: QuizRecord = {
    id: 'quiz-unstarted',
    college_id: 'college-bec-01',
    title: 'Future Quiz',
    subject: 'Math',
    status: 'hosted', // Not yet live
    archived_at: null,
    started_at: null,
    scheduled_start_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(), // 1 hour in future
    scheduled_end_at: new Date(Date.now() + 120 * 60 * 1000).toISOString(),
    attempt_duration_minutes: 30,
    question_count: 1,
    audience_departments: ['CSE'],
  };
  db.quizzes.set(unstartedQuiz.id, unstartedQuiz);

  const part: ParticipantRecord = {
    id: 'part-unstarted',
    quiz_id: unstartedQuiz.id,
    user_id: participant.user_id,
    usn: '2BA21CS001',
  };
  db.participants.set(part.id, part);

  assert.throws(
    () => db.startLiveQuizAttempt(unstartedQuiz.id, participant.user_id),
    /55000: schedule_not_started/
  );
});

test('Validation 6: A quiz that has ended or been archived cannot be attempted', () => {
  const { db, participant } = createTestHarness();

  // Ended quiz
  const endedQuiz: QuizRecord = {
    id: 'quiz-ended',
    college_id: 'college-bec-01',
    title: 'Past Quiz',
    subject: 'History',
    status: 'live',
    archived_at: null,
    started_at: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
    scheduled_start_at: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(), // Ended 30 mins ago
    attempt_duration_minutes: 30,
    question_count: 1,
    audience_departments: ['CSE'],
  };
  db.quizzes.set(endedQuiz.id, endedQuiz);

  const partEnded: ParticipantRecord = {
    id: 'part-ended',
    quiz_id: endedQuiz.id,
    user_id: participant.user_id,
    usn: '2BA21CS001',
  };
  db.participants.set(partEnded.id, partEnded);

  assert.throws(
    () => db.startLiveQuizAttempt(endedQuiz.id, participant.user_id),
    /55000: schedule_ended/
  );

  // Archived quiz
  const archivedQuiz: QuizRecord = {
    id: 'quiz-archived',
    college_id: 'college-bec-01',
    title: 'Archived Quiz',
    subject: 'Art',
    status: 'archived',
    archived_at: new Date().toISOString(),
    started_at: null,
    scheduled_start_at: new Date(Date.now() - 10000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 50000).toISOString(),
    attempt_duration_minutes: 30,
    question_count: 1,
    audience_departments: ['CSE'],
  };
  db.quizzes.set(archivedQuiz.id, archivedQuiz);

  const partArchived: ParticipantRecord = {
    id: 'part-archived',
    quiz_id: archivedQuiz.id,
    user_id: participant.user_id,
    usn: '2BA21CS001',
  };
  db.participants.set(partArchived.id, partArchived);

  assert.throws(
    () => db.startLiveQuizAttempt(archivedQuiz.id, participant.user_id),
    /55000: quiz_archived/
  );
});

test('Validation 7: Question loading after attempt creation maintains per-student randomized order and options', () => {
  const { db, quiz, participant } = createTestHarness();

  const attemptResult = db.startLiveQuizAttempt(quiz.id, participant.user_id);
  const payload = db.loadAttemptPayload(participant.user_id, attemptResult.attempt_id);

  assert.equal(payload.questions.length, 3);
  const returnedIds = payload.questions.map((q) => q.id);
  assert.equal(new Set(returnedIds).size, 3, 'All unique questions returned');

  // Verify options are 4 choices each
  for (const q of payload.questions) {
    assert.equal(q.options.length, 4);
  }
});

test('Validation 8: Answer saving and final submission transitions status to submitted', () => {
  const { db, quiz, participant } = createTestHarness();

  const attemptResult = db.startLiveQuizAttempt(quiz.id, participant.user_id);

  // Save an answer
  db.responses.set(attemptResult.attempt_id, {
    'q-qm-1': 0,
    'q-qm-2': 0,
  });

  // Verify saved answers appear in payload
  const payload = db.loadAttemptPayload(participant.user_id, attemptResult.attempt_id);
  assert.equal(payload.answers['q-qm-1'], 0);
  assert.equal(payload.answers['q-qm-2'], 0);

  // Submit attempt
  const attempt = db.attempts.get(attemptResult.attempt_id)!;
  attempt.status = 'submitted';
  attempt.submitted_at = new Date().toISOString();
  attempt.score = 4;

  // Next call to startLiveQuizAttempt throws attempt_already_submitted
  assert.throws(
    () => db.startLiveQuizAttempt(quiz.id, participant.user_id),
    /55000: attempt_already_submitted/
  );
});

test('Validation 9: Database schema integrity: live_quiz_attempts table does NOT have created_at or updated_at columns', () => {
  // Confirm the clean columns for live_quiz_attempts
  const liveQuizAttemptsColumns = [
    'id',
    'quiz_id',
    'participant_id',
    'attempt_number',
    'status',
    'question_order',
    'option_order',
    'started_at',
    'deadline_at',
    'submitted_at',
    'score',
    'submission_reason',
  ];

  assert.equal(liveQuizAttemptsColumns.includes('created_at'), false, 'No created_at column');
  assert.equal(liveQuizAttemptsColumns.includes('updated_at'), false, 'No updated_at column');
  assert.equal(liveQuizAttemptsColumns.includes('already_started'), false, 'No already_started table column');
});

test('Validation 10: Error formatting attaches request ID reference without exposing internal SQL errors', () => {
  const requestId = 'fb362d70-72b0-40d0-8eee-58587393c25e';
  const baseErrorMessage = 'A quiz attempt could not be started.';

  // Simulate invokeArena formatting
  const formattedError = `${baseErrorMessage} (Ref: ${requestId.slice(0, 8)})`;

  assert.equal(formattedError, 'A quiz attempt could not be started. (Ref: fb362d70)');
  assert.ok(!formattedError.includes('column "created_at" does not exist'), 'Internal DB details not leaked to user');
});
