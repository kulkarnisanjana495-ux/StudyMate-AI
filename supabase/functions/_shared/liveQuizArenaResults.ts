import type {
  LiveQuizAnswerFeedbackRelease,
  LiveQuizQuestionAnswerResult,
  LiveQuizQuestionEvaluation,
} from './liveQuizArenaContract.ts';

export interface RankableLiveQuizResult {
  participant_id: string;
  submission_status: 'absent' | 'in_progress' | 'submitted' | 'timed_out';
  submission_reason?: 'normal' | 'timed_out' | 'fullscreen_exit';
  marks_obtained: number | null;
  time_taken_ms: number | null;
  submitted_at: string | null;
  usn: string;
}

export function canRevealLiveQuizQuestionFeedback({
  policy,
  attemptStatus,
  resultsReleased,
}: {
  policy: LiveQuizAnswerFeedbackRelease;
  attemptStatus: string;
  resultsReleased: boolean;
}): boolean {
  void policy;
  return attemptStatus !== 'in_progress' && resultsReleased;
}

export function buildLiveQuizQuestionAnswerResult({
  feedbackReleased,
  questionId,
  selectedOption,
  submittedAt,
  alreadySubmitted,
  evaluation,
}: {
  feedbackReleased: boolean;
  questionId: string;
  selectedOption: number;
  submittedAt: string;
  alreadySubmitted: boolean;
  evaluation?: Omit<
    LiveQuizQuestionEvaluation,
    'question_id' | 'selected_option' | 'submitted_at' | 'already_submitted'
  >;
}): LiveQuizQuestionAnswerResult {
  if (!feedbackReleased) {
    return {
      feedback_released: false,
      question_id: questionId,
      selected_option: selectedOption,
      already_submitted: alreadySubmitted,
      submitted_at: submittedAt,
    };
  }
  if (!evaluation) throw new Error('Question feedback is required when feedback is released.');
  return {
    feedback_released: true,
    question_id: questionId,
    selected_option: selectedOption,
    already_submitted: alreadySubmitted,
    submitted_at: submittedAt,
    ...evaluation,
  };
}

export function isLiveQuizResultReleased({
  policy,
  quizStatus,
  activeAttempts,
  releasedAt,
  hasResult,
}: {
  policy: 'after_submission' | 'after_quiz' | 'manual';
  quizStatus: string;
  activeAttempts: number;
  releasedAt: string | null;
  hasResult: boolean;
}): boolean {
  if (!hasResult) return false;
  if (policy === 'after_submission') return true;
  if (policy === 'manual') return Boolean(releasedAt);
  return (quizStatus === 'completed' || quizStatus === 'cancelled') && activeAttempts === 0;
}

export function rankLiveQuizResults<T extends RankableLiveQuizResult>(
  results: readonly T[],
): Array<T & { rank: number | null }> {
  const finalized = results
    .filter((result): result is T & {
      submission_status: 'submitted' | 'timed_out';
      marks_obtained: number;
      time_taken_ms: number;
      submitted_at: string;
    } =>
      (result.submission_status === 'submitted' || result.submission_status === 'timed_out') &&
      result.marks_obtained !== null &&
      result.time_taken_ms !== null &&
      result.submitted_at !== null
    )
    .slice()
    .sort((left, right) => {
    const scoreOrder = right.marks_obtained - left.marks_obtained;
      if (scoreOrder) return scoreOrder;
    const timeOrder = left.time_taken_ms - right.time_taken_ms;
      if (timeOrder) return timeOrder;
    const submittedOrder = Date.parse(left.submitted_at) - Date.parse(right.submitted_at);
      if (submittedOrder) return submittedOrder;
      const leftUsn = left.usn.trim().toLowerCase();
      const rightUsn = right.usn.trim().toLowerCase();
      if (leftUsn < rightUsn) return -1;
      if (leftUsn > rightUsn) return 1;
      return left.participant_id < right.participant_id ? -1 : left.participant_id > right.participant_id ? 1 : 0;
    });

  const rankByParticipant = new Map(
    finalized.map((result, index) => [result.participant_id, index + 1]),
  );
  return results.map((result) => ({
    ...result,
    rank: rankByParticipant.get(result.participant_id) ?? null,
  }));
}
