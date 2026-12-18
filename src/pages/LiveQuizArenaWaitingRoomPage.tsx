import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, QrCode } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { LiveQuizQrScannerModal } from '../components/liveQuizArena/LiveQuizQrScannerModal';
import { supabase } from '../lib/supabase';
import {
  beginLiveQuizAttempt,
  getLiveQuizAttempt,
  getLiveQuizWaitingRoom,
  joinLiveQuiz,
  studentRequestReopen,
  subscribeToLiveQuizRoomState,
  type LiveQuizWaitingRoom,
} from '../services/liveQuizArena/liveQuizArenaService';

function statusMessage(
  status: string,
  _startMode?: string,
  context?: {
    isSubmitted?: boolean;
    isDeadlinePassed?: boolean;
    hasFullscreenIncident?: boolean;
    reentryStatus?: string;
  }
): { title: string; message: string; variant: 'info' | 'success' | 'warning' } {
  if (context?.isSubmitted) {
    return {
      title: 'Attempt submitted',
      message: 'Your attempt has already been submitted. Check results or return to the arena dashboard.',
      variant: 'info',
    };
  }
  if (context?.isDeadlinePassed) {
    return {
      title: 'Quiz deadline passed',
      message: 'Further attempts and extensions are not permitted.',
      variant: 'warning',
    };
  }
  if (context?.hasFullscreenIncident) {
    const statusText = (context.reentryStatus || '').toLowerCase();
    if (statusText === 'approved') {
      return {
        title: 'Re-entry approved',
        message: 'Your fullscreen exit was reviewed and approved. Return to your attempt when ready.',
        variant: 'info',
      };
    }
    if (statusText === 'rejected') {
      return {
        title: 'Re-entry rejected',
        message: 'Admin rejected re-entry for this attempt.',
        variant: 'warning',
      };
    }
    return {
      title: 'Fullscreen exit recorded',
      message: 'Submit your explanation if required and wait for admin re-entry approval before resuming.',
      variant: 'warning',
    };
  }
  if (status === 'live') {
    return {
      title: 'The quiz is Live!',
      message: 'The quiz is open for attempts. You can begin your attempt now.',
      variant: 'success',
    };
  }
  if (status === 'cancelled') {
    return { title: 'Quiz cancelled', message: 'The host cancelled this quiz.', variant: 'warning' };
  }
  if (status === 'completed') {
    return { title: 'Quiz completed', message: 'This quiz is no longer active.', variant: 'info' };
  }
  return {
    title: 'Scheduled Auto-Start',
    message: 'This quiz is scheduled to start automatically. The room will open as soon as the scheduled start time arrives, or earlier if your host opens it.',
    variant: 'info',
  };
}

export const LiveQuizArenaWaitingRoomPage: React.FC = () => {
  const navigate = useNavigate();
  const { quizId = '' } = useParams();
  const [room, setRoom] = useState<LiveQuizWaitingRoom['quiz'] | null>(null);
  const [latestAttempt, setLatestAttempt] = useState<LiveQuizWaitingRoom['attempt']>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [realtimeStatus, setRealtimeStatus] = useState('CONNECTING');
  const [beginning, setBeginning] = useState(false);
  const [clientNow, setClientNow] = useState(Date.now());
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  const [showFullscreenModal, setShowFullscreenModal] = useState(false);
  const [showRequestReopenModal, setShowRequestReopenModal] = useState(false);
  const [studentReason, setStudentReason] = useState('');
  const [requestingReopen, setRequestingReopen] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [requestSuccess, setRequestSuccess] = useState('');

  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinError, setJoinError] = useState('');
  const [isJoiningWithCode, setIsJoiningWithCode] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  const handleJoinWithCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError('');
    const cleanCode = joinCodeInput.trim().toUpperCase();
    if (!cleanCode) {
      setJoinError('Please enter a valid Live Quiz Code.');
      return;
    }
    setIsJoiningWithCode(true);
    try {
      await joinLiveQuiz(cleanCode);
      setError('');
      setJoinCodeInput('');
      await refresh();
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'The quiz could not be joined.');
    } finally {
      setIsJoiningWithCode(false);
    }
  };

  const refresh = useCallback(async () => {
    if (!quizId) {
      setError('A quiz ID is required.');
      setLoading(false);
      return;
    }
    setError('');
    try {
      const result = await getLiveQuizWaitingRoom(quizId);
      setRoom(result.quiz);
      setLatestAttempt(result.attempt);
      setServerOffsetMs(Date.parse(result.quiz.server_now) - Date.now());
      setClientNow(Date.now());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'The waiting room could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [quizId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setClientNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!quizId) return;
    let active = true;
    const channel = subscribeToLiveQuizRoomState(quizId, () => {
      if (active) void refresh();
    }, (status) => {
      if (active) setRealtimeStatus(status);
    });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [quizId, refresh]);

  // Reliable polling fallback to ensure status transitions are never missed if realtime drops
  useEffect(() => {
    if (!quizId) return;
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [quizId, refresh]);

  // Precise scheduled auto-start timer: automatically refreshes when scheduled start arrives
  useEffect(() => {
    if (!room || room.status !== 'hosted' || !room.scheduled_start_at) return;
    const serverTime = Date.now() + serverOffsetMs;
    const startMs = Date.parse(room.scheduled_start_at);
    const delayMs = Math.max(0, startMs - serverTime);
    const timeout = window.setTimeout(() => {
      void refresh();
    }, delayMs + 150);
    return () => window.clearTimeout(timeout);
  }, [room?.status, room?.scheduled_start_at, serverOffsetMs, refresh]);

  const __roomRecord = (room ?? null) as Record<string, unknown> | null;
    const __roomEndMs = room?.scheduled_end_at ? Date.parse(room.scheduled_end_at) : NaN;
    const __serverNowMs = room?.server_now ? Date.parse(room.server_now) : Date.now();
    const __deadlinePassed = (Number.isFinite(__roomEndMs) && __serverNowMs > __roomEndMs) || Boolean(__roomRecord?.is_deadline_passed ?? __roomRecord?.deadline_passed);
    const __attemptRecord = (latestAttempt) as Record<string, unknown> | null;
    const __attemptStatus = String(__attemptRecord?.status ?? '').toLowerCase();
    const __reopenStatus = String(__attemptRecord?.reopen_status ?? '').toLowerCase();
    const state = statusMessage(room?.status || 'hosted', room?.start_mode, {
      isSubmitted: __attemptStatus === 'submitted' || __attemptStatus === 'completed',
      isDeadlinePassed: __deadlinePassed,
      hasFullscreenIncident: Boolean(__attemptRecord?.fullscreen_exit_count) || Boolean(__reopenStatus && __reopenStatus !== 'none'),
      reentryStatus: __reopenStatus || undefined,
    });
  const serverTime = clientNow + serverOffsetMs;
  const scheduleStarted = Boolean(room && (room.status === 'live' || Boolean(room.started_at) || serverTime >= Date.parse(room.scheduled_start_at)));
  const scheduleOpen = Boolean(room && serverTime < Date.parse(room.scheduled_end_at));
  const msUntilStart = room ? Math.max(0, Date.parse(room.scheduled_start_at) - serverTime) : 0;
  const countdownMinutes = Math.floor(msUntilStart / 60000);
  const countdownSeconds = Math.floor((msUntilStart % 60000) / 1000);
  const countdownFormatted = `${countdownMinutes}m ${countdownSeconds < 10 ? '0' : ''}${countdownSeconds}s`;
  const isQuizEnded = Boolean(
    room && (
      room.status === 'completed' ||
      room.status === 'cancelled' ||
      room.status === 'archived' ||
      !scheduleOpen ||
      latestAttempt?.reopen_status === 'expired'
    )
  );
  const hasActiveAttempt = latestAttempt?.status === 'in_progress';
  const isReopenOpportunityExhausted = Boolean(
    latestAttempt && (
      latestAttempt.reopen_opportunity_used ||
      latestAttempt.reopen_status === 'consumed' ||
      (latestAttempt.reopen_count ?? 0) >= 1 ||
      (latestAttempt.fullscreen_exit_count ?? 0) >= 2 ||
      (latestAttempt.permanently_submitted && latestAttempt.reopen_status !== 'rejected')
    )
  );
  const canSubmitReason = Boolean(
    !isQuizEnded &&
    !latestAttempt?.reopen_requested &&
    !isReopenOpportunityExhausted &&
    latestAttempt?.reopen_status !== 'rejected' &&
    !latestAttempt?.fullscreen_reason_submitted &&
    latestAttempt?.can_submit_reopen_reason !== false &&
    latestAttempt?.status === 'submitted' &&
    latestAttempt.submission_reason === 'fullscreen_exit'
  );
  const canStartAttempt = Boolean(
    !isQuizEnded &&
    room &&
    room.status === 'live' &&
    scheduleOpen &&
    !latestAttempt,
  );
  const canEnterAttempt = hasActiveAttempt || canStartAttempt;

  const handleConfirmStartWithFullscreen = async () => {
    if (!room || beginning) return;
    setBeginning(true);
    setError('');

    // Request fullscreen immediately from the user gesture
    let fsPromise: Promise<void> | null = null;
    try {
      if (document.documentElement.requestFullscreen) {
        fsPromise = document.documentElement.requestFullscreen();
      } else if ((document.documentElement as any).webkitRequestFullscreen) {
        fsPromise = (document.documentElement as any).webkitRequestFullscreen();
      }
    } catch (fsError) {
      console.warn('Fullscreen request could not be started:', fsError);
    }

    try {
      const attemptState = await beginLiveQuizAttempt(quizId);
      if (fsPromise) {
        await fsPromise.catch((e) => console.warn('Fullscreen promise settled with note:', e));
      }
      navigate(`/live-quiz-arena/quizzes/${quizId}/attempt`, {
        state: { initialAttempt: attemptState },
      });
    } catch (beginError) {
      if (typeof document !== 'undefined' && (document.fullscreenElement || (document as any).webkitFullscreenElement)) {
        try {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if ((document as any).webkitExitFullscreen) await (document as any).webkitExitFullscreen();
        } catch {
          // ignore cleanup error
        }
      }
      setError(beginError instanceof Error ? beginError.message : 'The quiz attempt could not be opened.');
      await refresh();
    } finally {
      setBeginning(false);
      setShowFullscreenModal(false);
    }
  };

  const handleContinueAttempt = async () => {
    let fsPromise: Promise<void> | null = null;
    try {
      if (document.documentElement.requestFullscreen) {
        fsPromise = document.documentElement.requestFullscreen();
      } else if ((document.documentElement as any).webkitRequestFullscreen) {
        fsPromise = (document.documentElement as any).webkitRequestFullscreen();
      }
    } catch {
      // ignore
    }

    try {
      const attemptState = await getLiveQuizAttempt(quizId);
      if (fsPromise) {
        await fsPromise.catch((e) => console.warn('Fullscreen promise note:', e));
      }
      navigate(`/live-quiz-arena/quizzes/${quizId}/attempt`, {
        state: { initialAttempt: attemptState },
      });
    } catch {
      navigate(`/live-quiz-arena/quizzes/${quizId}/attempt`);
    }
  };

  const handleSendReopenRequest = async () => {
    if (!latestAttempt?.id || requestingReopen) return;
    if (isQuizEnded) {
      setRequestError('Quiz deadline has passed. Further attempts and extensions are not permitted.');
      return;
    }
    if (!studentReason.trim() || studentReason.trim().length < 5) {
      setRequestError('Please provide a genuine reason (at least 5 characters).');
      return;
    }
    setRequestingReopen(true);
    setRequestError('');
    try {
      await studentRequestReopen(latestAttempt.id, studentReason.trim());
      setRequestSuccess('Your fullscreen incident explanation was submitted for administrator review.');
      setShowRequestReopenModal(false);
      setStudentReason('');
      await refresh();
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Failed to submit the fullscreen incident explanation.');
    } finally {
      setRequestingReopen(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => navigate('/live-quiz-arena')}
          className="mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-sm transition hover:bg-slate-50 hover:text-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
          aria-label="Back to available quizzes"
          title="Back to available quizzes"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-400">Live Quiz Arena</p>
          <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">Quiz waiting room</h1>
        </div>
      </header>

      {error && !error.toLowerCase().includes('not joined') && (
        <Alert variant="error" title="Waiting room unavailable">{error}</Alert>
      )}
      {realtimeStatus !== 'SUBSCRIBED' && room && (
        <Alert variant="warning" title="Live updates unavailable">
          Realtime connection status: {realtimeStatus}. You can refresh to check the quiz status.
        </Alert>
      )}

      {loading ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading waiting room…</p>
      ) : room ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">{room.title}</h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{room.subject}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-200">{room.status}</span>
              <span className="rounded-full bg-purple-100 px-3 py-1 text-xs font-bold text-purple-800 dark:bg-purple-950/60 dark:text-purple-300">
                ! Scheduled Auto-Start
              </span>
            </div>
          </div>
          {room.instructions && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{room.instructions}</p>}
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-950/50">
              <span className="text-slate-500 dark:text-slate-400">Attempt duration</span>
              <p className="mt-1 font-semibold text-slate-900 dark:text-white">{room.attempt_duration_minutes} minutes</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-950/50">
              <span className="text-slate-500 dark:text-slate-400">Questions</span>
              <p className="mt-1 font-semibold text-slate-900 dark:text-white">{room.question_count}</p>
            </div>
          </div>
          <div className="mt-5">
            <Alert variant={state.variant} title={state.title}>
              {hasActiveAttempt
                ? 'Your attempt is in progress. Continue it to the saved server deadline.'
                : room.status === 'live' && !scheduleOpen
                  ? 'The scheduled window for starting attempts has ended.'
                  : room.status === 'live' && canStartAttempt
                    ? 'The quiz is now LIVE! Your full attempt duration begins when you start.'
                    : room.status === 'completed'
                      ? 'The quiz is closed to new attempts. Any started attempt follows its server-recorded status and deadline.'
                      : room.status === 'hosted' && room.start_mode === 'auto'
                        ? msUntilStart > 0
                          ? `This quiz will start automatically in ${countdownFormatted} (at ${new Date(room.scheduled_start_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} IST). Please stay on this page.`
                          : 'Scheduled start time reached. Starting quiz now… Click "Refresh status" if the quiz does not open immediately.'
                        : state.message}
            </Alert>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-950/50">
              <span className="text-slate-500 dark:text-slate-400">Scheduled start</span>
              <p className="mt-1 font-semibold text-slate-900 dark:text-white">{new Date(room.scheduled_start_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-950/50">
              <span className="text-slate-500 dark:text-slate-400">Last time to start</span>
              <p className="mt-1 font-semibold text-slate-900 dark:text-white">{new Date(room.scheduled_end_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST</p>
            </div>
          </div>
          {latestAttempt && (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              One attempt per student · Attempt status: {latestAttempt.status.replace('_', ' ')}
            </p>
          )}

          {(latestAttempt?.incident_status === 'approved' || latestAttempt?.reopen_status === 'granted') && (
            <div className="mt-4 rounded-xl border border-emerald-300 bg-emerald-50/90 p-4 dark:border-emerald-800 dark:bg-emerald-950/40">
              <div className="flex items-center gap-2">
                <span className="flex h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                <h4 className="font-bold text-sm text-emerald-950 dark:text-emerald-100">
                  Fullscreen Explanation Accepted
                </h4>
              </div>
              <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-200">
                Your attempt remains submitted and cannot be resumed.
                {latestAttempt?.reopen_admin_reason ? ` Note: "${latestAttempt.reopen_admin_reason}"` : ''}
              </p>
            </div>
          )}

          {latestAttempt?.status === 'submitted' && latestAttempt.submission_reason === 'fullscreen_exit' && isReopenOpportunityExhausted && (
            <div className="mt-4 rounded-xl border border-rose-300 bg-rose-50/90 p-4 dark:border-rose-900 dark:bg-rose-950/40">
              <h4 className="font-bold text-sm text-rose-950 dark:text-rose-100">
                Quiz Permanently Submitted
              </h4>
              <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
                Your quiz has been automatically submitted. The submitted attempt is final and cannot be reopened.
              </p>
            </div>
          )}

          {!isReopenOpportunityExhausted && latestAttempt?.status === 'submitted' && latestAttempt.reopen_status === 'rejected' && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50/90 p-4 dark:border-rose-900 dark:bg-rose-950/40">
              <h4 className="font-bold text-sm text-rose-950 dark:text-rose-100">
                Explanation Rejected
              </h4>
              <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
                Your administrator did not accept your explanation. Your attempt remains submitted and cannot be resumed.
                {latestAttempt.reopen_admin_reason ? ` Reason: "${latestAttempt.reopen_admin_reason}"` : ''}
              </p>
            </div>
          )}

          {!isReopenOpportunityExhausted && latestAttempt?.status === 'submitted' && latestAttempt.reopen_requested && (
            <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50/90 p-4 dark:border-amber-800 dark:bg-amber-950/40">
              <h4 className="font-bold text-sm text-amber-950 dark:text-amber-100">
                Explanation Submitted
              </h4>
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                Your explanation is awaiting administrator review. The attempt remains submitted and cannot be resumed.
              </p>
            </div>
          )}
          {(() => {
            const __src = (state ?? null) as Record<string, unknown> | null;
            const __status = String(__src?.status ?? '').toLowerCase();
            const __reopen = String(__src?.reopen_status ?? '').toLowerCase();
            const __incident = String(__src?.incident_status ?? __src?.fullscreen_status ?? '').toLowerCase();
            const __hasIncident =
              __status !== 'submitted' &&
              __status !== 'completed' &&
              (Boolean(__src?.fullscreen_exit_count) ||
                Boolean(__src?.fullscreen_reason_submitted) ||
                Boolean(__incident && __incident !== 'none' && __incident !== 'resolved') ||
                Boolean(__reopen && __reopen !== 'none'));
            if (!__hasIncident) return null;
            const __msg =
              __reopen === 'approved'
                ? 'Admin approved re-entry. Check your attempt status before resuming.'
                : __reopen === 'rejected'
                  ? 'Admin rejected re-entry for this attempt.'
                  : 'Submit your explanation if required and wait for admin re-entry approval.';
            return (
              <div className="rounded-2xl border border-amber-300/80 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 text-amber-950 dark:text-amber-100">
                <p className="text-sm font-semibold">Fullscreen exit recorded</p>
                <p className="text-xs mt-0.5 opacity-90">{__msg}</p>
              </div>
            );
          })()}

          {isQuizEnded && !isReopenOpportunityExhausted && latestAttempt?.reopen_status !== 'rejected' && latestAttempt?.status === 'submitted' && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/90 p-4 dark:border-slate-800 dark:bg-slate-900/40">
              <h4 className="font-bold text-sm text-slate-900 dark:text-slate-100">
                Quiz Deadline Passed
              </h4>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                Quiz deadline has passed. Further attempts and extensions are not permitted.
              </p>
            </div>
          )}

          {canSubmitReason && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50/90 p-4 dark:border-rose-900 dark:bg-rose-950/40">
              <h4 className="font-bold text-sm text-rose-950 dark:text-rose-100">
                Quiz Auto-Submitted (Fullscreen Exit)
              </h4>
              <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
                This attempt was automatically submitted because fullscreen mode was exited. If you experienced an accidental exit, you can submit a one-time explanation to your administrator for review.
              </p>
            </div>
          )}

          {requestSuccess && (
            <div className="mt-3">
              <Alert variant="success" title="Request Submitted">{requestSuccess}</Alert>
            </div>
          )}

          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => void refresh()}>Refresh status</Button>
            {canEnterAttempt && (
              <Button
                type="button"
                isLoading={beginning}
                onClick={() => {
                  if (hasActiveAttempt) {
                    void handleContinueAttempt();
                  } else {
                    void handleConfirmStartWithFullscreen();
                  }
                }}
              >
                {hasActiveAttempt ? 'Continue attempt' : 'Begin Quiz'}
              </Button>
            )}
            {canSubmitReason && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setRequestError('');
                  setStudentReason('');
                  setShowRequestReopenModal(true);
                }}
              >
                Submit Explanation
              </Button>
            )}
            <Button type="button" onClick={() => navigate('/live-quiz-arena')}>Arena dashboard</Button>
          </div>
        </section>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm dark:border-slate-800 dark:bg-slate-900 text-center max-w-lg mx-auto">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
            <KeyRound className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-white">Live Quiz Code Required</h2>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            A valid Live Quiz Code is required to join this quiz before accessing the waiting room. Enter the code provided by your instructor or quiz host.
          </p>
          <form onSubmit={handleJoinWithCode} className="mt-6 space-y-4 text-left">
            {joinError && <Alert variant="error" title="Could Not Join Quiz">{joinError}</Alert>}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Live Quiz Code <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                placeholder="ENTER 12-CHAR CODE"
                maxLength={14}
                className="w-full text-center rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-mono font-bold tracking-wider uppercase text-slate-900 focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                autoFocus
                required
              />
            </div>
            <div className="flex gap-2.5">
              <Button
                type="submit"
                variant="primary"
                className="flex-1 font-bold"
                isLoading={isJoiningWithCode}
                disabled={!joinCodeInput.trim()}
              >
                Join Quiz & Enter Room
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsScannerOpen(true)}
                title="Scan Host QR Code"
              >
                <QrCode className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              </Button>
            </div>
            <Button
              type="button"
              variant="outline"
              className="w-full text-xs font-medium"
              onClick={() => navigate('/live-quiz-arena')}
            >
              Back to Available Quizzes
            </Button>
          </form>
        </div>
      )}

      <Modal
        isOpen={showFullscreenModal}
        onClose={() => !beginning && setShowFullscreenModal(false)}
        title="Fullscreen Exam Security Mode"
        description="Please review these mandatory exam security rules before starting."
        maxWidth="md"
      >
        <div className="space-y-4 text-sm text-slate-600 dark:text-slate-300">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
            <p className="font-bold text-amber-900 dark:text-amber-200">Warning: Important Exam Integrity Notice</p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs text-amber-800 dark:text-amber-300">
              <li>This live quiz runs in <strong>fullscreen mode</strong>.</li>
              <li>
                <strong>Exiting fullscreen mode</strong> (pressing <kbd className="rounded border bg-white px-1 font-mono text-slate-800 dark:bg-slate-800 dark:text-white">Esc</kbd>, switching windows, minimizing, or using browser controls) during the test will <strong>automatically submit your exam immediately</strong>.
              </li>
              <li>Your attempt timer begins only after you enter fullscreen and start.</li>
              <li>An automatic notification will be sent immediately to your college administrator upon any fullscreen exit.</li>
            </ul>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Ensure all background notifications, screen recorders, and other windows are closed. Do not attempt to leave fullscreen until you click Submit Quiz.
          </p>
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <Button type="button" variant="outline" disabled={beginning} onClick={() => setShowFullscreenModal(false)}>
              Cancel
            </Button>
            <Button type="button" isLoading={beginning} onClick={() => void handleConfirmStartWithFullscreen()}>
              Enter Fullscreen & Start Test
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showRequestReopenModal}
        onClose={() => !requestingReopen && setShowRequestReopenModal(false)}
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
              disabled={requestingReopen}
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Your college administrator will review your explanation. The submitted attempt cannot be resumed.
            </p>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <Button type="button" variant="outline" disabled={requestingReopen} onClick={() => setShowRequestReopenModal(false)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" isLoading={requestingReopen} onClick={() => void handleSendReopenRequest()}>
              Submit Explanation
            </Button>
          </div>
        </div>
      </Modal>

      <LiveQuizQrScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScanSuccess={async (code) => {
          setIsScannerOpen(false);
          setJoinCodeInput(code);
          setJoinError('');
          setIsJoiningWithCode(true);
          try {
            await joinLiveQuiz(code.trim().toUpperCase());
            setError('');
            await refresh();
          } catch (err) {
            setJoinError(err instanceof Error ? err.message : 'The quiz could not be joined.');
          } finally {
            setIsJoiningWithCode(false);
          }
        }}
        onSwitchToManual={() => {}}
      />
    </div>
  );
};
