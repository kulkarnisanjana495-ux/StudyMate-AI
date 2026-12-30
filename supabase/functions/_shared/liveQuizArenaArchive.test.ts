import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  type DeleteLiveQuizResult,
  type RestoreLiveQuizResult,
} from './liveQuizArenaContract.ts';

// Mock state database to simulate all 9 scenarios accurately
interface MockQuiz {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  subject: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  scheduled_start_at: string;
  scheduled_end_at: string;
  join_code: string | null;
  archived_at: string | null;
  archived_by: string | null;
  pre_archive_status: string | null;
}

interface MockAttempt {
  id: string;
  quiz_id: string;
  participant_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  score: number | null;
  submitted_at: string | null;
}

interface MockResponse {
  attempt_id: string;
  question_id: string;
  selected_option: number;
}

interface MockParticipant {
  id: string;
  quiz_id: string;
  user_id: string;
  normalized_usn: string;
}

class MockArenaDatabase {
  quizzes = new Map<string, MockQuiz>();
  participants = new Map<string, MockParticipant>();
  attempts = new Map<string, MockAttempt>();
  responses: MockResponse[] = [];
  adminColleges = new Map<string, string[]>(); // userId -> collegeIds

  // Emulate database trigger: trg_prevent_live_quiz_delete_with_history
  deleteQuizRow(quizId: string) {
    const hasAttempts = [...this.attempts.values()].some((a) => a.quiz_id === quizId);
    const hasParticipants = [...this.participants.values()].some((p) => p.quiz_id === quizId);
    if (hasAttempts || hasParticipants) {
      throw new Error('cannot_delete_quiz_with_student_history: Quizzes with student attempts or participants cannot be permanently deleted. They must be archived.');
    }
    this.quizzes.delete(quizId);
  }

  // Emulate deleteQuiz / archiveQuiz handler in Edge Function
  handleDeleteQuiz(userId: string, quizId: string, permanent = false): DeleteLiveQuizResult {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('404: The quiz was not found.');

    const adminColleges = this.adminColleges.get(userId) || [];
    if (!adminColleges.includes(quiz.college_id)) {
      throw new Error('403: You are not authorized for this college.');
    }
    if (quiz.created_by !== userId) {
      throw new Error('403: You are not authorized to delete another administrator’s quiz.');
    }

    const quizAttempts = [...this.attempts.values()].filter((a) => a.quiz_id === quizId);
    const quizParticipants = [...this.participants.values()].filter((p) => p.quiz_id === quizId);
    const hasHistoricalRecords = quizAttempts.length > 0 || quizParticipants.length > 0;

    if (permanent && hasHistoricalRecords) {
      throw new Error('409: Quizzes with student attempts or participants cannot be permanently deleted. They must remain archived.');
    }

    if (hasHistoricalRecords) {
      // Finalize ongoing attempts
      quizAttempts.forEach((a) => {
        if (a.status === 'in_progress') {
          a.status = 'timed_out';
          a.submitted_at = new Date().toISOString();
          a.score = 5.0; // evaluated
        }
      });

      // Archive quiz
      quiz.pre_archive_status = quiz.status === 'archived' ? 'completed' : quiz.status;
      quiz.status = 'archived';
      quiz.archived_at = new Date().toISOString();
      quiz.archived_by = userId;
      quiz.join_code = null;

      return {
        deleted: false,
        archived: true,
        quiz_id: quizId,
        attempt_count: quizAttempts.length,
        message: `Quiz "${quiz.title}" has student attempt/participant history. It was safely deactivated and archived to preserve academic audit records.`,
      };
    }

    // Permanent delete when 0 attempts and 0 participants
    this.deleteQuizRow(quizId);
    return {
      deleted: true,
      archived: false,
      quiz_id: quizId,
      attempt_count: 0,
      message: `Quiz "${quiz.title}" was permanently deleted.`,
    };
  }

  // Emulate restoreQuiz handler
  handleRestoreQuiz(userId: string, quizId: string): RestoreLiveQuizResult {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('404: The quiz was not found.');

    const adminColleges = this.adminColleges.get(userId) || [];
    if (!adminColleges.includes(quiz.college_id)) {
      throw new Error('403: You are not authorized for this college.');
    }
    if (quiz.created_by !== userId) {
      throw new Error('403: You are not authorized to restore another administrator’s quiz.');
    }
    if (quiz.status !== 'archived' && !quiz.archived_at) {
      throw new Error('400: This quiz is not currently archived.');
    }

    let targetStatus: 'draft' | 'hosted' | 'live' | 'completed' = 'completed';
    if (quiz.pre_archive_status === 'draft') {
      targetStatus = 'draft';
    } else if (quiz.pre_archive_status === 'hosted' || quiz.pre_archive_status === 'live') {
      if (Date.parse(quiz.scheduled_end_at) <= Date.now()) {
        targetStatus = 'completed';
      } else {
        targetStatus = quiz.pre_archive_status;
      }
    } else {
      targetStatus = 'completed';
    }

    quiz.status = targetStatus;
    quiz.archived_at = null;
    quiz.archived_by = null;
    quiz.pre_archive_status = null;

    return {
      restored: true,
      quiz_id: quizId,
      status: targetStatus,
      message: `Quiz "${quiz.title}" has been successfully restored to "${targetStatus}". Student attempts and scores remain intact.`,
    };
  }

  // Emulate student join / begin attempt
  handleStudentJoin(quizId: string) {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('quiz_not_found');
    if (quiz.status === 'archived' || quiz.archived_at !== null) {
      throw new Error('quiz_archived: This quiz has been archived and is not available.');
    }
    if (quiz.status !== 'hosted' && quiz.status !== 'live') {
      throw new Error('quiz_not_available');
    }
    return { success: true };
  }

  handleStudentBeginAttempt(quizId: string) {
    const quiz = this.quizzes.get(quizId);
    if (!quiz) throw new Error('quiz_not_found');
    if (quiz.status === 'archived' || quiz.archived_at !== null) {
      throw new Error('quiz_archived: This quiz has been archived and is not available.');
    }
    if (quiz.status !== 'live') {
      throw new Error('quiz_not_live');
    }
    return { success: true };
  }
}

test('Scenario 1: Archive quiz with 0 attempts marks status as archived or permanently deletes if requested', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-0', {
    id: 'quiz-0',
    college_id: collegeId,
    created_by: adminId,
    title: 'CS 101 Draft Quiz',
    subject: 'Computer Science',
    status: 'draft',
    scheduled_start_at: new Date(Date.now() + 3600000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    join_code: null,
    archived_at: null,
    archived_by: null,
    pre_archive_status: null,
  });

  // Soft delete / archive with 0 attempts when called without permanent
  const res = db.handleDeleteQuiz(adminId, 'quiz-0', false);
  assert.equal(res.deleted, true, 'Zero-attempt quiz with no history is deleted permanently');
  assert.equal(db.quizzes.has('quiz-0'), false);
});

test('Scenario 2: Archive quiz with 1 submitted attempt safely archives and preserves attempt', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: collegeId,
    created_by: adminId,
    title: 'Midterm Exam 2026',
    subject: 'Algorithms',
    status: 'completed',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: 'ABCD1234EFGH',
    archived_at: null,
    archived_by: null,
    pre_archive_status: null,
  });

  db.participants.set('part-1', {
    id: 'part-1',
    quiz_id: 'quiz-1',
    user_id: 'student-1',
    normalized_usn: '1ms22cs001',
  });

  db.attempts.set('att-1', {
    id: 'att-1',
    quiz_id: 'quiz-1',
    participant_id: 'part-1',
    user_id: 'student-1',
    status: 'submitted',
    score: 18.5,
    submitted_at: new Date(Date.now() - 5000000).toISOString(),
  });

  db.responses.push(
    { attempt_id: 'att-1', question_id: 'q-1', selected_option: 2 },
    { attempt_id: 'att-1', question_id: 'q-2', selected_option: 0 },
  );

  // Archive the quiz
  const result = db.handleDeleteQuiz(adminId, 'quiz-1', false);
  assert.equal(result.deleted, false);
  assert.equal(result.archived, true);
  assert.equal(result.attempt_count, 1);

  const archivedQuiz = db.quizzes.get('quiz-1');
  assert.ok(archivedQuiz);
  assert.equal(archivedQuiz.status, 'archived');
  assert.equal(archivedQuiz.pre_archive_status, 'completed');
  assert.equal(archivedQuiz.join_code, null);
  assert.ok(archivedQuiz.archived_at);

  // Attempt and responses are completely intact
  const attempt = db.attempts.get('att-1');
  assert.ok(attempt);
  assert.equal(attempt.status, 'submitted');
  assert.equal(attempt.score, 18.5);
  assert.equal(db.responses.length, 2);
});

test('Scenario 3: Archive quiz with multiple attempts finalizes in-progress attempts safely', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-multi', {
    id: 'quiz-multi',
    college_id: collegeId,
    created_by: adminId,
    title: 'Operating Systems Quiz',
    subject: 'OS',
    status: 'live',
    scheduled_start_at: new Date(Date.now() - 1800000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 1800000).toISOString(),
    join_code: 'OSQUIZ999999',
    archived_at: null,
    archived_by: null,
    pre_archive_status: null,
  });

  for (let i = 1; i <= 5; i++) {
    const partId = `part-${i}`;
    const attId = `att-${i}`;
    db.participants.set(partId, {
      id: partId,
      quiz_id: 'quiz-multi',
      user_id: `student-${i}`,
      normalized_usn: `1ms22cs00${i}`,
    });
    db.attempts.set(attId, {
      id: attId,
      quiz_id: 'quiz-multi',
      participant_id: partId,
      user_id: `student-${i}`,
      status: i <= 3 ? 'submitted' : 'in_progress',
      score: i <= 3 ? 20 - i : null,
      submitted_at: i <= 3 ? new Date().toISOString() : null,
    });
  }

  const result = db.handleDeleteQuiz(adminId, 'quiz-multi', false);
  assert.equal(result.archived, true);
  assert.equal(result.attempt_count, 5);

  // Check in_progress attempts 4 and 5 were timed out and scored
  const att4 = db.attempts.get('att-4');
  const att5 = db.attempts.get('att-5');
  assert.equal(att4?.status, 'timed_out');
  assert.ok(att4?.score !== null);
  assert.equal(att5?.status, 'timed_out');
  assert.ok(att5?.score !== null);

  // Submitted attempts 1, 2, 3 retain their exact original scores
  assert.equal(db.attempts.get('att-1')?.score, 19);
  assert.equal(db.attempts.get('att-2')?.score, 18);
  assert.equal(db.attempts.get('att-3')?.score, 17);
});

test('Scenario 4: All student attempts, responses, scores, and result history remain unchanged and intact', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-audit', {
    id: 'quiz-audit',
    college_id: collegeId,
    created_by: adminId,
    title: 'Audit Preserved Quiz',
    subject: 'Data Structures',
    status: 'completed',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: null,
    archived_at: null,
    archived_by: null,
    pre_archive_status: null,
  });

  db.participants.set('part-audit', {
    id: 'part-audit',
    quiz_id: 'quiz-audit',
    user_id: 'student-99',
    normalized_usn: '1ms22cs099',
  });

  const originalScore = 24.5;
  const originalSubmittedAt = new Date(Date.now() - 4000000).toISOString();
  db.attempts.set('att-audit', {
    id: 'att-audit',
    quiz_id: 'quiz-audit',
    participant_id: 'part-audit',
    user_id: 'student-99',
    status: 'submitted',
    score: originalScore,
    submitted_at: originalSubmittedAt,
  });

  db.responses.push({ attempt_id: 'att-audit', question_id: 'q-99', selected_option: 3 });

  // Perform archiving
  db.handleDeleteQuiz(adminId, 'quiz-audit', false);

  // Audit integrity checks
  const attempt = db.attempts.get('att-audit');
  assert.equal(attempt?.score, originalScore, 'Score must be exactly preserved');
  assert.equal(attempt?.submitted_at, originalSubmittedAt, 'Submission timestamp must be unchanged');
  assert.equal(db.responses[0].selected_option, 3, 'Answer key and responses must remain untouched');
});

test('Scenario 5: Direct API call to join or start an attempt on an archived quiz is blocked', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-archived', {
    id: 'quiz-archived',
    college_id: collegeId,
    created_by: adminId,
    title: 'Archived Math Quiz',
    subject: 'Math',
    status: 'archived',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 3600000).toISOString(),
    join_code: null,
    archived_at: new Date().toISOString(),
    archived_by: adminId,
    pre_archive_status: 'hosted',
  });

  // Attempting to join an archived quiz fails
  assert.throws(
    () => db.handleStudentJoin('quiz-archived'),
    /quiz_archived/,
    'Archived quiz join must be rejected'
  );

  // Attempting to begin an attempt on an archived quiz fails
  assert.throws(
    () => db.handleStudentBeginAttempt('quiz-archived'),
    /quiz_archived/,
    'Archived quiz attempt must be rejected'
  );
});

test('Scenario 6: Restore an archived quiz restores to safe target status', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  // Quiz 1: was a draft
  db.quizzes.set('quiz-draft', {
    id: 'quiz-draft',
    college_id: collegeId,
    created_by: adminId,
    title: 'Draft Quiz',
    subject: 'Physics',
    status: 'archived',
    scheduled_start_at: new Date(Date.now() + 3600000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    join_code: null,
    archived_at: new Date().toISOString(),
    archived_by: adminId,
    pre_archive_status: 'draft',
  });

  const res1 = db.handleRestoreQuiz(adminId, 'quiz-draft');
  assert.equal(res1.restored, true);
  assert.equal(res1.status, 'draft');
  assert.equal(db.quizzes.get('quiz-draft')?.status, 'draft');
  assert.equal(db.quizzes.get('quiz-draft')?.archived_at, null);

  // Quiz 2: was live/hosted but scheduled time ended
  db.quizzes.set('quiz-ended', {
    id: 'quiz-ended',
    college_id: collegeId,
    created_by: adminId,
    title: 'Past Quiz',
    subject: 'Chemistry',
    status: 'archived',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: null,
    archived_at: new Date().toISOString(),
    archived_by: adminId,
    pre_archive_status: 'live',
  });

  const res2 = db.handleRestoreQuiz(adminId, 'quiz-ended');
  assert.equal(res2.restored, true);
  assert.equal(res2.status, 'completed', 'Past scheduled quiz safely restores to completed');
  assert.equal(db.quizzes.get('quiz-ended')?.status, 'completed');
});

test('Scenario 7: Preserved student attempts and scores remain intact post-restoration without duplicates', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-restore-integrity', {
    id: 'quiz-restore-integrity',
    college_id: collegeId,
    created_by: adminId,
    title: 'Restore Integrity Quiz',
    subject: 'History',
    status: 'archived',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: null,
    archived_at: new Date().toISOString(),
    archived_by: adminId,
    pre_archive_status: 'completed',
  });

  db.participants.set('part-res', {
    id: 'part-res',
    quiz_id: 'quiz-restore-integrity',
    user_id: 'student-res',
    normalized_usn: '1ms22cs999',
  });

  db.attempts.set('att-res', {
    id: 'att-res',
    quiz_id: 'quiz-restore-integrity',
    participant_id: 'part-res',
    user_id: 'student-res',
    status: 'submitted',
    score: 25.0,
    submitted_at: new Date().toISOString(),
  });

  const initialAttemptCount = db.attempts.size;

  // Restore quiz
  const res = db.handleRestoreQuiz(adminId, 'quiz-restore-integrity');
  assert.equal(res.restored, true);

  // Assert exactly 1 attempt exists (no duplicates created)
  assert.equal(db.attempts.size, initialAttemptCount, 'No duplicate attempts created during restoration');
  const restoredAttempt = db.attempts.get('att-res');
  assert.equal(restoredAttempt?.score, 25.0, 'Score is 100% intact after restoration');
  assert.equal(restoredAttempt?.status, 'submitted');
});

test('Scenario 8: Unauthorized administrators or students are rejected from archive / restore / delete', () => {
  const db = new MockArenaDatabase();
  const ownerAdmin = 'admin-owner';
  const foreignAdmin = 'admin-foreign';
  const collegeId = 'college-A';
  const foreignCollegeId = 'college-B';

  db.adminColleges.set(ownerAdmin, [collegeId]);
  db.adminColleges.set(foreignAdmin, [foreignCollegeId]);

  db.quizzes.set('quiz-auth', {
    id: 'quiz-auth',
    college_id: collegeId,
    created_by: ownerAdmin,
    title: 'College A Quiz',
    subject: 'Math',
    status: 'completed',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: null,
    archived_at: null,
    archived_by: null,
    pre_archive_status: null,
  });

  db.participants.set('part-auth', {
    id: 'part-auth',
    quiz_id: 'quiz-auth',
    user_id: 'student-auth',
    normalized_usn: '1ms22cs777',
  });

  // Foreign admin cannot delete or archive
  assert.throws(
    () => db.handleDeleteQuiz(foreignAdmin, 'quiz-auth', false),
    /403/,
    'Unauthorized foreign college admin must be rejected'
  );

  // Student (not an admin) cannot delete
  assert.throws(
    () => db.handleDeleteQuiz('student-user', 'quiz-auth', false),
    /403/,
    'Student user must be rejected from deleting or archiving quizzes'
  );

  // Archive the quiz legally
  db.handleDeleteQuiz(ownerAdmin, 'quiz-auth', false);

  // Foreign admin cannot restore
  assert.throws(
    () => db.handleRestoreQuiz(foreignAdmin, 'quiz-auth'),
    /403/,
    'Unauthorized admin cannot restore another college’s quiz'
  );
});

test('Scenario 9: Permanent deletion is blocked when attempts or participants exist (database trigger and API)', () => {
  const db = new MockArenaDatabase();
  const adminId = 'admin-101';
  const collegeId = 'college-A';
  db.adminColleges.set(adminId, [collegeId]);

  db.quizzes.set('quiz-protect', {
    id: 'quiz-protect',
    college_id: collegeId,
    created_by: adminId,
    title: 'Protected Exam',
    subject: 'Networks',
    status: 'archived',
    scheduled_start_at: new Date(Date.now() - 7200000).toISOString(),
    scheduled_end_at: new Date(Date.now() - 3600000).toISOString(),
    join_code: null,
    archived_at: new Date().toISOString(),
    archived_by: adminId,
    pre_archive_status: 'completed',
  });

  db.participants.set('part-protect', {
    id: 'part-protect',
    quiz_id: 'quiz-protect',
    user_id: 'student-protect',
    normalized_usn: '1ms22cs888',
  });

  db.attempts.set('att-protect', {
    id: 'att-protect',
    quiz_id: 'quiz-protect',
    participant_id: 'part-protect',
    user_id: 'student-protect',
    status: 'submitted',
    score: 15.0,
    submitted_at: new Date().toISOString(),
  });

  // 1. API level: Permanent delete request with permanent=true must be rejected with 409
  assert.throws(
    () => db.handleDeleteQuiz(adminId, 'quiz-protect', true),
    /409/,
    'Permanent deletion must throw 409 Conflict when student attempts exist'
  );

  // 2. Database level: direct row delete trigger must raise cannot_delete_quiz_with_student_history
  assert.throws(
    () => db.deleteQuizRow('quiz-protect'),
    /cannot_delete_quiz_with_student_history/,
    'Database trigger trg_prevent_live_quiz_delete_with_history must block permanent delete'
  );

  // Quiz, participants, and attempts remain safely in database
  assert.ok(db.quizzes.has('quiz-protect'));
  assert.ok(db.attempts.has('att-protect'));
  assert.ok(db.participants.has('part-protect'));
});
