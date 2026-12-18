import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Ban,
  Check,
  Clock,
  Copy,
  Lock,
  Play,
  QrCode,
  RefreshCw,
  Square,
  Users,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import { LiveQuizExtendTimeModal } from '../components/liveQuizArena/LiveQuizExtendTimeModal';
import {
  cancelLiveQuiz,
  closeLiveQuizJoins,
  endLiveQuiz,
  getLiveQuizHostState,
  hostLiveQuiz,
  startLiveQuiz,
  type ExtendQuizTimeResult,
  type LiveQuizHostState,
} from '../services/liveQuizArena/liveQuizArenaService';

function formatIstDateTime(iso?: string | null): string {
  if (!iso) return 'Not set';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Not set';
  return `${new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  })} IST`;
}

function formatRemainingDuration(targetIso?: string | null): string | null {
  if (!targetIso) return null;
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return null;
  const totalSec = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${hrs}h ${mins}m ${secs}s`;
}

export const LiveQuizArenaHostingPage: React.FC = () => {
  const { quizId = '' } = useParams();
  const navigate = useNavigate();

  const [hostState, setHostState] = useState<LiveQuizHostState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [extendOpen, setExtendOpen] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [tick, setTick] = useState<number>(0);

  const autoStartTriggeredRef = useRef<string>('');

  const loadSession = useCallback(async () => {
    if (!quizId) return;
    setLoading(true);
    setError('');
    try {
      const data = await getLiveQuizHostState(quizId);
      setHostState(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load live quiz session.');
    } finally {
      setLoading(false);
    }
  }, [quizId]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const joinCode = hostState?.quiz?.join_code ?? '';
  const joinUrl = joinCode
    ? `${window.location.origin}/live-quiz-arena?joinCode=${encodeURIComponent(joinCode)}`
    : `${window.location.origin}/live-quiz-arena`;

  useEffect(() => {
    let active = true;
    if (!joinCode) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(joinUrl, { width: 220, margin: 2 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [joinCode, joinUrl]);

  const handleCopyCode = async () => {
    if (!joinCode) return;
    try {
      await navigator.clipboard.writeText(joinCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setError('Could not copy join code to clipboard.');
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setError('Could not copy join link to clipboard.');
    }
  };

  const runHostAction = useCallback(async (
    action: () => Promise<unknown>,
    successMessage: string,
  ): Promise<boolean> => {
    if (!quizId || actionBusy) return false;
    setActionBusy(true);
    setError('');
    try {
      await action();
      setNotice(successMessage);
      await loadSession();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
      return false;
    } finally {
      setActionBusy(false);
    }
  }, [actionBusy, loadSession, quizId]);

  const handleExtended = (result: ExtendQuizTimeResult) => {
    const added = result?.added_minutes;
    setNotice(
      typeof added === 'number' && added > 0
        ? `Extended quiz time by ${added} minute${added === 1 ? '' : 's'}.`
        : 'Quiz time extended.',
    );
    void loadSession();
  };

  useEffect(() => {
    const q = hostState?.quiz;
    if (!q || q.status !== 'hosted' || (q.start_mode ?? 'manual') !== 'auto' || actionBusy) {
      return;
    }
    const startMs = Date.parse(q.scheduled_start_at || '');
    if (!Number.isFinite(startMs) || Date.now() < startMs) {
      return;
    }
    const triggerKey = `${q.id}:${q.scheduled_start_at || ''}`;
    if (autoStartTriggeredRef.current === triggerKey) return;

    autoStartTriggeredRef.current = triggerKey;
    void runHostAction(
      () => startLiveQuiz(q.id),
      'Scheduled start reached - quiz is now live automatically.',
    ).then((succeeded) => {
      if (!succeeded && autoStartTriggeredRef.current === triggerKey) {
        autoStartTriggeredRef.current = '';
      }
    });
  }, [hostState?.quiz, actionBusy, tick, runHostAction]);

  const quiz = hostState?.quiz;
  const scheduledStartMs = quiz?.scheduled_start_at ? Date.parse(quiz.scheduled_start_at) : NaN;
  const hasReachedScheduledStart = Number.isFinite(scheduledStartMs) && scheduledStartMs <= Date.now();
  const isEffectiveLive = quiz?.status === 'live' || (quiz?.status === 'hosted' && hasReachedScheduledStart);
  const participants = hostState?.participants ?? [];
  const startMode = quiz?.start_mode ?? 'manual';
  const liveTimeLeft =
    tick >= 0 && quiz?.status === 'live'
      ? formatRemainingDuration(quiz.scheduled_end_at)
      : null;
  const autoStartCountdown =
    tick >= 0 && quiz?.status === 'hosted' && startMode === 'auto'
      ? formatRemainingDuration(quiz.scheduled_start_at)
      : null;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-4 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        <header className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/live-quiz-arena/admin/quizzes')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
              aria-label="Back to Quizzes"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <span className="inline-flex items-center rounded-md bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                Host Console
              </span>
              <h1 className="text-xl font-extrabold truncate">{quiz?.title || 'Live Quiz Hosting'}</h1>
              {quiz?.subject && (
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{quiz.subject}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || actionBusy}
              onClick={() => void loadSession()}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              Refresh
            </Button>

            {quiz && quiz.status === 'draft' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={actionBusy}
                onClick={() =>
                  void runHostAction(
                    () => hostLiveQuiz(quiz.id),
                    'Quiz hosted and join code generated.',
                  )
                }
              >
                Host &amp; Generate Code
              </Button>
            )}

            {quiz && quiz.status === 'hosted' && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={actionBusy}
                onClick={() =>
                  void runHostAction(
                    () => startLiveQuiz(quiz.id),
                    'Quiz started and is now live.',
                  )
                }
                leftIcon={<Play className="h-4 w-4" />}
              >
                Start Quiz
              </Button>
            )}

            {quiz && (quiz.status === 'hosted' || quiz.status === 'live') && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => setExtendOpen(true)}
                  leftIcon={<Clock className="h-4 w-4" />}
                >
                  Extend Time
                </Button>
                {!quiz.join_closed_at && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() =>
                      void runHostAction(() => closeLiveQuizJoins(quiz.id), 'Student joins closed.')
                    }
                    leftIcon={<Lock className="h-4 w-4" />}
                  >
                    Close Joins
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() =>
                    void runHostAction(() => endLiveQuiz(quiz.id), 'Quiz ended.')
                  }
                  leftIcon={<Square className="h-4 w-4" />}
                >
                  End Quiz
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() =>
                    void runHostAction(() => cancelLiveQuiz(quiz.id), 'Quiz cancelled.')
                  }
                  leftIcon={<Ban className="h-4 w-4" />}
                >
                  Cancel Quiz
                </Button>
              </>
            )}
          </div>
        </header>

        {notice && (
          <Alert variant="success" title="Updated" onDismiss={() => setNotice('')}>
            {notice}
          </Alert>
        )}

        {error && (
          <Alert variant="error" title="Hosting Error" onDismiss={() => setError('')}>
            {error}
          </Alert>
        )}

        {loading ? (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-sm text-slate-500">
            Loading live session...
          </div>
        ) : quiz && hostState ? (
          <>
            <section className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Quiz Status: {isEffectiveLive ? 'live' : quiz.status}
                  {quiz.join_closed_at ? ' • Joins Closed' : ''}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Scheduled start: <span className="font-semibold">{formatIstDateTime(quiz.scheduled_start_at)}</span>
                  {' · '}Scheduled end: <span className="font-semibold">{formatIstDateTime(quiz.scheduled_end_at)}</span>
                  {' · '}Attempt duration: <span className="font-semibold">{quiz.attempt_duration_minutes} mins</span>
                </p>
                {(quiz.status === 'hosted' && !isEffectiveLive) ? (
                  <p className="text-sm text-slate-700 dark:text-slate-300">
                    {startMode === 'auto'
                      ? `Scheduled to start at ${formatIstDateTime(quiz.scheduled_start_at)}${
                          autoStartCountdown ? ` (${autoStartCountdown} remaining)` : ''
                        }. You can also click Start Quiz (manual start) to begin early.`
                      : `Manual start mode — scheduled for ${formatIstDateTime(
                          quiz.scheduled_start_at,
                        )}. Click Start Quiz when ready to begin.`}
                  </p>
                ) : (quiz.status === 'live' || isEffectiveLive) ? (
                  <p className="text-sm text-slate-700 dark:text-slate-300">
                    Quiz is live • Ends:{' '}
                    <span className="font-semibold">{formatIstDateTime(quiz.scheduled_end_at)}</span>
                    {liveTimeLeft ? (
                      <>
                        {' '}
                        • Time left: <span className="font-semibold">{liveTimeLeft}</span>
                      </>
                    ) : null}
                  </p>
                ) : (
                  <p className="text-sm text-slate-700 dark:text-slate-300">
                    Attempt duration: <span className="font-semibold">{quiz.attempt_duration_minutes} mins</span> • Join window ends:{' '}
                    <span className="font-semibold">{formatIstDateTime(quiz.scheduled_end_at)}</span>
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-300">
                <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>{participants.length} Participant(s)</span>
              </div>
            </section>

            <section className="grid gap-5 md:grid-cols-[260px_minmax(0,1fr)] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
              <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 text-center">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR code for join code ${joinCode}`}
                    className="h-44 w-44 rounded-lg bg-white p-2"
                  />
                ) : (
                  <div className="flex h-44 w-44 items-center justify-center rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500">
                    <QrCode className="h-6 w-6 mr-1.5" />
                    No QR available
                  </div>
                )}
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  Students can scan this QR code or enter the join code on Live Quiz Arena.
                </p>
              </div>

              <div className="flex flex-col justify-between space-y-4">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Student Join Credentials
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Share the join code or link below with students in your selected cohort so they can join the waiting room.
                  </p>

                  <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Join Code
                      </span>
                      <span className="font-mono text-2xl font-extrabold tracking-widest text-indigo-600 dark:text-indigo-400">
                        {joinCode || 'Not generated'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!joinCode}
                        onClick={() => void handleCopyCode()}
                        leftIcon={copiedCode ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                      >
                        {copiedCode ? 'Copied Code' : 'Copy Code'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopyLink()}
                        leftIcon={copiedLink ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                      >
                        {copiedLink ? 'Copied Link' : 'Copy Join Link'}
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 break-all">
                  Join URL: <span className="font-mono text-slate-700 dark:text-slate-300">{joinUrl}</span>
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
                Participants
              </h2>
              {participants.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">No participants connected yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {participants.map((p) => (
                    <div key={p.id} className="py-2.5 flex items-center justify-between gap-3">
                      <span className="font-medium">
                        {p.name} ({p.usn})
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">{p.attempt_status}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}

        {quiz && hostState && (
          <LiveQuizExtendTimeModal
            isOpen={extendOpen}
            onClose={() => setExtendOpen(false)}
            quizId={quiz.id}
            quizTitle={quiz.title}
            attemptDurationMinutes={quiz.attempt_duration_minutes}
            scheduledEndAt={quiz.scheduled_end_at}
            earliestActiveDeadlineAt={hostState.earliest_active_deadline_at}
            activeAttemptCount={hostState.active_attempt_count}
            onSuccess={handleExtended}
          />
        )}
      </div>
    </div>
  );
};
