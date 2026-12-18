import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import {
  getLiveQuizStudentResultDetail,
  getLiveQuizStudentResults,
  studentRequestReopen,
  type LiveQuizStudentResultDetail,
  type LiveQuizStudentResultListItem,
} from '../services/liveQuizArena/liveQuizArenaService';

function formatTime(milliseconds: number | null): string {
  if (milliseconds === null || milliseconds === undefined) return ' - ';
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export const LiveQuizArenaStudentResultsPage: React.FC = () => {
  const { quizId } = useParams();
  const navigate = useNavigate();
  const [results, setResults] = useState<LiveQuizStudentResultListItem[]>([]);
  const [detail, setDetail] = useState<LiveQuizStudentResultDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Fullscreen incident explanation state
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [studentReason, setStudentReason] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [requestSuccess, setRequestSuccess] = useState('');
  const isOverallQuizEnded = (() => {
    const q = detail?.quiz as Record<string, unknown> | undefined;
    const d = detail as unknown as Record<string, unknown> | undefined;
    const status = String(q?.status || d?.quiz_status || '').toLowerCase();
    if (['completed', 'closed', 'ended', 'archived', 'cancelled'].includes(status)) return true;
    if (q?.archived_at || d?.quiz_archived_at) return true;
    const endVal = q?.scheduled_end_at ?? q?.ends_at ?? q?.end_time ?? d?.scheduled_end_at ?? d?.quiz_end_at;
    if (typeof endVal === 'string' || typeof endVal === 'number') {
      const ms = new Date(endVal).getTime();
      if (Number.isFinite(ms) && Date.now() >= ms) return true;
    }
    return false;
  })();

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (quizId) {
        setDetail(await getLiveQuizStudentResultDetail(quizId));
      } else {
        const result = await getLiveQuizStudentResults();
        setResults(result.results);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Your results could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [quizId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSendRequest = async () => {
    const attemptId = detail?.attempt_id;
    if (!attemptId || requesting) return;
    if (!studentReason.trim() || studentReason.trim().length < 5) {
      setRequestError('Please provide a genuine reason (at least 5 characters).');
      return;
    }
    setRequesting(true);
    setRequestError('');
    try {
      await studentRequestReopen(attemptId, studentReason.trim());
      setRequestSuccess('Your fullscreen incident explanation was submitted for administrator review.');
      setShowRequestModal(false);
      setStudentReason('');
      await refresh();
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Failed to submit reopening request.');
    } finally {
      setRequesting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-start gap-3">
          <Link
            to="/live-quiz-arena"
            className="mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-sm transition hover:bg-slate-50 hover:text-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
            aria-label="Back to available quizzes"
            title="Back to available quizzes"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-400">Live Quiz Arena</p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{detail ? 'Quiz result' : 'My results'}</h1>
            {detail && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{detail.quiz.title} · {detail.quiz.subject}</p>}
          </div>
        </div>
        <div className="flex gap-2">
          {quizId && <Link to="/live-quiz-arena/results"><Button type="button" variant="outline">All results</Button></Link>}
          <Button type="button" variant="outline" disabled={loading} onClick={() => void refresh()}>Refresh</Button>
          <Link to="/live-quiz-arena"><Button type="button" variant="outline">Arena dashboard</Button></Link>
        </div>
      </header>

      {error && <Alert variant="error" title="Results unavailable">{error}</Alert>}

      {!isOverallQuizEnded && (detail?.incident_status === 'approved' || detail?.reopen_status === 'granted') && detail.attempt_id && (
        <section className="overflow-hidden rounded-2xl border border-emerald-300 bg-emerald-50/80 p-5 shadow-xs dark:border-emerald-800 dark:bg-emerald-950/40">
          <h3 className="font-bold text-emerald-950 dark:text-emerald-100">Fullscreen Explanation Accepted</h3>
          <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-200">
            Your submitted attempt is final and cannot be resumed.
            {detail.reopen_admin_reason ? ` Note: "${detail.reopen_admin_reason}"` : ''}
          </p>
        </section>
      )}

      {!detail?.reopen_available && detail?.attempt_id && (detail.incident_status === 'rejected' || detail.reopen_status === 'rejected') && (
        <section className="overflow-hidden rounded-2xl border border-rose-200 bg-rose-50/80 p-5 shadow-xs dark:border-rose-900 dark:bg-rose-950/40">
          <h3 className="font-bold text-rose-950 dark:text-rose-100">
            Your fullscreen explanation has been rejected by the administrator.
          </h3>
          <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
            Your administrator reviewed your explanation. The submitted attempt remains final and cannot be resumed.
            {detail.reopen_admin_reason ? ` Reason: "${detail.reopen_admin_reason}"` : ''}
          </p>
        </section>
      )}

      {!detail?.reopen_available && detail?.attempt_id && (detail.incident_status === 'pending_review' || detail.reopen_requested) && (
        <section className="overflow-hidden rounded-2xl border border-amber-300 bg-amber-50/80 p-5 shadow-xs dark:border-amber-800 dark:bg-amber-950/40">
          <h3 className="font-bold text-amber-950 dark:text-amber-100">
            Your reason has been submitted and is waiting for admin review.
          </h3>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
            {detail.elapsed_duration_label
              ? `Submitted ${detail.elapsed_duration_label} after fullscreen exit. `
              : ''}
            Please refresh periodically for administrator decision updates.
          </p>
        </section>
      )}

      {!detail?.reopen_available && detail?.attempt_id && detail.incident_status === 'expired' && (
        <section className="overflow-hidden rounded-2xl border border-slate-300 bg-slate-50/90 p-5 shadow-xs dark:border-slate-700 dark:bg-slate-900/60">
          <h3 className="font-bold text-slate-900 dark:text-white">
            Your reason submission deadline has expired. Your incident is marked for administrator review.
          </h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            Your responses prior to the fullscreen exit were safely saved.
          </p>
        </section>
      )}

      {!detail?.reopen_available &&
        detail?.attempt_id &&
        !detail.reopen_requested &&
        detail.submission_reason === 'fullscreen_exit' &&
        false && detail?.can_submit_reopen_reason !== false &&
        !detail?.fullscreen_reason_submitted &&
        detail?.incident_status !== 'rejected' &&
        detail?.incident_status !== 'expired' &&
        detail?.reopen_status !== 'rejected' &&
        detail?.reopen_status !== 'expired' && (
        <section className="overflow-hidden rounded-2xl border border-rose-200 bg-rose-50/80 p-5 shadow-xs dark:border-rose-900 dark:bg-rose-950/40">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-bold text-rose-950 dark:text-rose-100">
                Quiz Paused  -  Fullscreen Exit Detected
              </h3>
              <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
                This attempt was automatically submitted because fullscreen mode was exited. Submit your explanation below for administrator review.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRequestError('');
                setStudentReason('');
                setShowRequestModal(true);
              }}
            >
              Submit Fullscreen Exit Reason
            </Button>
          </div>
        </section>
      )}

      {requestSuccess && (
        <Alert variant="success" title="Request Submitted">{requestSuccess}</Alert>
      )}

      {loading ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading your results…</p>
      ) : detail ? (
        <section className="space-y-5">
          {!detail.released ? (
            <Alert variant="info" title="Results are not released">
              Your submission status is <strong className="capitalize">{detail.submission_status.replace('_', ' ')}</strong>. Marks, correct answers, and explanations will appear after the configured release condition is met.
            </Alert>
          ) : detail.result ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ['Original Score', `${detail.result.original_score ?? detail.result.marks_obtained} / ${detail.result.total_marks}`],
                  ['Fullscreen Violation Deduction', (detail.result.penalty_marks ?? 0) > 0 ? `-${detail.result.penalty_marks}` : '0'],
                  ['Final Score', `${detail.result.marks_obtained} / ${detail.result.total_marks}`],
                  ['Rank', detail.result.rank ? `${detail.result.rank}` : ' - '],
                ].map(([label, value]) => (
                  <article key={label} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{label}</p>
                    <p className={`mt-2 text-xl font-extrabold ${label === 'Fullscreen Violation Deduction' && (detail.result?.penalty_marks ?? 0) > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>{value}</p>
                  </article>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  ['Accuracy', `${detail.result.accuracy_percentage}%`],
                  ['Time taken', formatTime(detail.result.time_taken_ms)],
                ].map(([label, value]) => (
                  <article key={label} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
                    <span className="text-slate-500 dark:text-slate-400">{label}</span>
                    <strong className="float-right text-slate-900 dark:text-white">{value}</strong>
                  </article>
                ))}
              </div>
              {detail.result.deduction_reasons && detail.result.deduction_reasons.length > 0 && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4 text-xs dark:border-rose-900/60 dark:bg-rose-950/30">
                  <p className="font-bold text-rose-950 dark:text-rose-100">Fullscreen Violation Penalty Breakdown</p>
                  <ul className="mt-2 space-y-1 text-rose-800 dark:text-rose-200">
                    {detail.result.deduction_reasons.map((item) => (
                      <li key={item.incident_id || item.incident_number}>
                        Incident {item.incident_number}: <strong>-{item.deduction_marks} marks</strong>
                        {item.admin_decision_reason ? `  -  Reason: "${item.admin_decision_reason}"` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  ['Correct', detail.result.correct_answers],
                  ['Incorrect', detail.result.incorrect_answers],
                  ['Unanswered', detail.result.unanswered_questions],
                ].map(([label, value]) => (
                  <article key={String(label)} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
                    <span className="text-slate-500 dark:text-slate-400">{label}</span>
                    <strong className="float-right text-slate-900 dark:text-white">{value}</strong>
                  </article>
                ))}
              </div>
              <section className="space-y-3">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">Answer review</h2>
                {detail.responses.map((response, index) => (
                  <article key={response.question_id} className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                    <h3 className="font-bold text-slate-900 dark:text-white">Question {index + 1}. {response.question_text}</h3>
                    <ol className="mt-3 space-y-1 text-sm text-slate-600 dark:text-slate-300">
                      {response.options.map((option, optionIndex) => (
                        <li key={`${response.question_id}-${optionIndex}`} className={`${optionIndex === response.correct_option ? 'font-bold text-emerald-700 dark:text-emerald-300' : ''} ${optionIndex === response.selected_option && optionIndex !== response.correct_option ? 'font-bold text-rose-700 dark:text-rose-300' : ''}`}>
                          {String.fromCharCode(65 + optionIndex)}. {option}
                          {optionIndex === response.selected_option ? ' · Your answer' : ''}
                          {optionIndex === response.correct_option ? ' · Correct answer' : ''}
                        </li>
                      ))}
                      {response.selected_option === null && <li className="italic text-slate-400">Unanswered</li>}
                    </ol>
                    {response.explanation && <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">Explanation: {response.explanation}</p>}
                  </article>
                ))}
              </section>
            </>
          ) : (
            <Alert variant="info" title="No finalized result">
              This quiz attempt has not been finalized yet. Check back after submission or timeout.
            </Alert>
          )}
        </section>
      ) : results.length ? (
        <section className="space-y-3">
          {results.map((item) => (
            <article key={item.quiz.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-bold text-slate-900 dark:text-white">{item.quiz.title}</h2>
                  {(item.incident_status === 'approved' || item.reopen_status === 'granted') && (
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                      Explanation Accepted
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{item.quiz.subject}</p>
                <p className="mt-2 text-xs capitalize text-slate-500 dark:text-slate-400">Status: {item.submission_status.replace('_', ' ')}</p>
                {item.released && item.result && (
                  <p className="mt-1 text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {item.result.marks_obtained} / {item.result.total_marks} · Rank {item.result.rank ?? ' - '} · {item.result.accuracy_percentage}% accuracy
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Link to={`/live-quiz-arena/results/${item.quiz.id}`}>
                  <Button type="button" variant="outline">{item.released ? 'View result' : 'Release status'}</Button>
                </Link>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          You have not joined any Live Quiz Arena quizzes yet.
        </p>
      )}

      {showRequestModal && (
        <Modal
          isOpen={showRequestModal}
          onClose={() => !requesting && setShowRequestModal(false)}
          title="Submit Fullscreen Exit Explanation"
          description="Explain why fullscreen mode was exited. Your attempt remains submitted while the administrator reviews the incident."
          maxWidth="md"
        >
          <div className="space-y-4">
            {requestError && <Alert variant="error" title="Submission failed">{requestError}</Alert>}
            <div>
              <label htmlFor="student-reason" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Explanation for Fullscreen Exit <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="student-reason"
                rows={3}
                className="mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 shadow-xs focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                placeholder="e.g. Accidental trackpad swipe switched desktops; network interruption."
                value={studentReason}
                onChange={(e) => setStudentReason(e.target.value)}
                disabled={requesting}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Your college administrator will review your explanation. The submitted attempt cannot be resumed.
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <Button type="button" variant="outline" disabled={requesting} onClick={() => setShowRequestModal(false)}>
                Cancel
              </Button>
              <Button type="button" variant="primary" isLoading={requesting} onClick={() => void handleSendRequest()}>
                Submit Explanation
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
