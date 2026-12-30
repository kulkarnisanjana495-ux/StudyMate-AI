import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLiveQuizQuestionAnswerResult,
  canRevealLiveQuizQuestionFeedback,
  isLiveQuizResultReleased,
  rankLiveQuizResults,
} from './liveQuizArenaResults.ts';

const rows = [
  {
    participant_id: 'p-usn-tie',
    usn: '2AB23CS002',
    submission_status: 'submitted' as const,
    marks_obtained: 8,
    time_taken_ms: 60_000,
    submitted_at: '2026-11-20T08:00:00.000Z',
  },
  {
    participant_id: 'p-high-score',
    usn: '2AB23CS004',
    submission_status: 'timed_out' as const,
    marks_obtained: 9,
    time_taken_ms: 120_000,
    submitted_at: '2026-11-20T08:02:00.000Z',
  },
  {
    participant_id: 'p-time-tie',
    usn: '2AB23CS001',
    submission_status: 'submitted' as const,
    marks_obtained: 8,
    time_taken_ms: 60_000,
    submitted_at: '2026-11-20T08:00:00.000Z',
  },
  {
    participant_id: 'p-slower',
    usn: '2AB23CS003',
    submission_status: 'submitted' as const,
    marks_obtained: 8,
    time_taken_ms: 90_000,
    submitted_at: '2026-11-20T07:59:00.000Z',
  },
  {
    participant_id: 'p-absent',
    usn: '2AB23CS005',
    submission_status: 'absent' as const,
    marks_obtained: null,
    time_taken_ms: null,
    submitted_at: null,
  },
];

test('ranks finalized attempts by marks, elapsed time, submission time, and USN', () => {
  const ranked = rankLiveQuizResults(rows);
  assert.deepEqual(
    ranked.filter((row) => row.rank !== null).sort((a, b) => a.rank! - b.rank!).map((row) => row.participant_id),
    ['p-high-score', 'p-time-tie', 'p-usn-tie', 'p-slower'],
  );
  assert.equal(ranked.find((row) => row.participant_id === 'p-absent')?.rank, null);
});

test('does not rank active or absent students', () => {
  const unfinalized = [{
    participant_id: 'p-active',
    usn: '2AB23CS006',
    submission_status: 'in_progress' as const,
    marks_obtained: null,
    time_taken_ms: null,
    submitted_at: null,
  }];
  assert.equal(rankLiveQuizResults(unfinalized)[0].rank, null);
});

test('gates results and answer details according to the configured release policy', () => {
  assert.equal(isLiveQuizResultReleased({
    policy: 'after_submission',
    quizStatus: 'live',
    activeAttempts: 2,
    releasedAt: null,
    hasResult: true,
  }), true);
  assert.equal(isLiveQuizResultReleased({
    policy: 'after_quiz',
    quizStatus: 'completed',
    activeAttempts: 1,
    releasedAt: null,
    hasResult: true,
  }), false);
  assert.equal(isLiveQuizResultReleased({
    policy: 'after_quiz',
    quizStatus: 'completed',
    activeAttempts: 0,
    releasedAt: null,
    hasResult: true,
  }), true);
  assert.equal(isLiveQuizResultReleased({
    policy: 'after_quiz',
    quizStatus: 'cancelled',
    activeAttempts: 0,
    releasedAt: null,
    hasResult: true,
  }), true);
  assert.equal(isLiveQuizResultReleased({
    policy: 'manual',
    quizStatus: 'completed',
    activeAttempts: 0,
    releasedAt: null,
    hasResult: true,
  }), false);
});

test('question feedback stays hidden during an attempt under every feedback policy', () => {
  assert.equal(canRevealLiveQuizQuestionFeedback({
    policy: 'after_attempt',
    attemptStatus: 'in_progress',
    resultsReleased: true,
  }), false);
  assert.equal(canRevealLiveQuizQuestionFeedback({
    policy: 'immediate',
    attemptStatus: 'in_progress',
    resultsReleased: false,
  }), false);
});

test('after-attempt feedback follows the separate result release policy', () => {
  assert.equal(canRevealLiveQuizQuestionFeedback({
    policy: 'after_attempt',
    attemptStatus: 'submitted',
    resultsReleased: false,
  }), false);
  assert.equal(canRevealLiveQuizQuestionFeedback({
    policy: 'after_attempt',
    attemptStatus: 'timed_out',
    resultsReleased: true,
  }), true);
});

test('question-answer responses omit answer keys until feedback is released', () => {
  const hidden = buildLiveQuizQuestionAnswerResult({
    feedbackReleased: false,
    questionId: 'question-1',
    selectedOption: 2,
    submittedAt: '2026-12-08T10:00:00.000Z',
    alreadySubmitted: false,
    evaluation: {
      is_correct: true,
      correct_option: 2,
      correct_answer: 'Option C',
      explanation: 'Hidden explanation',
      marks_awarded: 1,
      total_score: 4,
    },
  });
  assert.deepEqual(hidden, {
    feedback_released: false,
    question_id: 'question-1',
    selected_option: 2,
    already_submitted: false,
    submitted_at: '2026-12-08T10:00:00.000Z',
  });

  const released = buildLiveQuizQuestionAnswerResult({
    feedbackReleased: true,
    questionId: 'question-1',
    selectedOption: 2,
    submittedAt: '2026-12-08T10:00:00.000Z',
    alreadySubmitted: false,
    evaluation: {
      is_correct: true,
      correct_option: 2,
      correct_answer: 'Option C',
      explanation: 'Visible explanation',
      marks_awarded: 1,
      total_score: 4,
    },
  });
  assert.equal(released.feedback_released, true);
  if (released.feedback_released) {
    assert.equal(released.correct_answer, 'Option C');
    assert.equal(released.explanation, 'Visible explanation');
  }
});
