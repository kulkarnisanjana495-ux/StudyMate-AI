import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Clock3, Plus } from 'lucide-react';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import {
  extendLiveQuizTime,
  type ExtendQuizTimeResult,
} from '../../services/liveQuizArena/liveQuizArenaService';

export interface LiveQuizExtendTimeModalProps {
  isOpen: boolean;
  onClose: () => void;
  quizId: string;
  quizTitle: string;
  attemptDurationMinutes: number;
  scheduledEndAt: string;
  earliestActiveDeadlineAt: string | null;
  activeAttemptCount: number;
  onSuccess: (result: ExtendQuizTimeResult) => void;
}

const QUICK_MINUTES = [1, 2, 5, 10, 15] as const;

function formatRemainingDuration(targetIso: string | null, now: number): string {
  if (!targetIso) return 'No active attempt timer';
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return '—';
  const diffSec = Math.max(0, Math.floor((targetMs - now) / 1000));
  if (diffSec === 0) return 'Deadline reached';
  const hours = Math.floor(diffSec / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function formatTargetTime(targetMs: number): string {
  if (!Number.isFinite(targetMs)) return '—';
  return new Date(targetMs).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }) + ' IST';
}

export const LiveQuizExtendTimeModal: React.FC<LiveQuizExtendTimeModalProps> = ({
  isOpen,
  onClose,
  quizId,
  quizTitle,
  attemptDurationMinutes,
  scheduledEndAt,
  earliestActiveDeadlineAt,
  activeAttemptCount,
  onSuccess,
}) => {
  const [minutes, setMinutes] = useState<number>(5);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const submissionLock = useRef(false);
  const inputId = useId();
  const activeDeadlineMs = earliestActiveDeadlineAt ? Date.parse(earliestActiveDeadlineAt) : NaN;
  const hasUnexpiredActiveAttempt = Number.isFinite(activeDeadlineMs) && activeDeadlineMs > now;
  const startWindowMs = Date.parse(scheduledEndAt);
  const maxAdditionalMinutes = Math.min(120, 300 - attemptDurationMinutes);
  const isDeadlinePassed = !hasUnexpiredActiveAttempt
    && (!Number.isFinite(startWindowMs) || startWindowMs <= now);
  const isDurationLimitReached = maxAdditionalMinutes < 1;
  const extensionBlocked = isDeadlinePassed || isDurationLimitReached;
  const remainingLabel = formatRemainingDuration(
    hasUnexpiredActiveAttempt ? earliestActiveDeadlineAt : null,
    now,
  );
  const newDurationMinutes = attemptDurationMinutes + minutes;
  const newEarliestDeadlineMs = hasUnexpiredActiveAttempt && minutes > 0
    ? activeDeadlineMs + minutes * 60 * 1000
    : NaN;
  const scheduledEndMs = Date.parse(scheduledEndAt);
  const scheduledWindowLabel = useMemo(() => formatTargetTime(scheduledEndMs), [scheduledEndMs]);

  useEffect(() => {
    if (!isOpen) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setMinutes(Math.min(5, maxAdditionalMinutes));
      setError('');
      setSubmitting(false);
      submissionLock.current = false;
    }
  }, [isOpen]);

  const handleConfirm = async () => {
    if (!quizId || submissionLock.current) return;
    if (isDeadlinePassed) {
      setError('No active student attempts can receive additional time, and the last time to start has passed.');
      return;
    }
    if (isDurationLimitReached) {
      setError('The quiz is already at the 300-minute maximum duration.');
      return;
    }
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxAdditionalMinutes) {
      setError(`Please enter a valid extension between 1 and ${maxAdditionalMinutes} minutes.`);
      return;
    }
    submissionLock.current = true;
    setSubmitting(true);
    setError('');

    try {
      const requestToken = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : undefined;
      const result = await extendLiveQuizTime(quizId, minutes, requestToken);
      onSuccess(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extend quiz time. Please retry.');
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !submitting && onClose()}
      title="Extend Quiz Time"
      description={`Add time to the active quiz for all participating students in "${quizTitle}".`}
      maxWidth="md"
    >
      <div className="space-y-4 pt-1">
        {error && (
          <Alert variant="error" title="Extension failed">
            {error}
          </Alert>
        )}

        {isDeadlinePassed && (
          <Alert variant="warning" title="Quiz is no longer eligible">
            No active student attempts can receive additional time, and the last time to start has passed.
          </Alert>
        )}
        {isDurationLimitReached && (
          <Alert variant="warning" title="Maximum duration reached">
            The quiz is already at the 300-minute maximum duration.
          </Alert>
        )}

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium text-slate-600 dark:text-slate-400">Current active attempt time remaining:</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">{remainingLabel}</span>
          </div>
          <div className="mt-2 flex items-center justify-between border-t border-slate-200/60 pt-2 dark:border-slate-800">
            <span className="font-medium text-slate-600 dark:text-slate-400">Current quiz duration:</span>
            <span className="font-semibold text-slate-800 dark:text-slate-200">{attemptDurationMinutes} minutes</span>
          </div>
          {!hasUnexpiredActiveAttempt && (
            <div className="mt-2 flex items-center justify-between border-t border-slate-200/60 pt-2 dark:border-slate-800">
              <span className="font-medium text-slate-600 dark:text-slate-400">Last time to start:</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200">{scheduledWindowLabel}</span>
            </div>
          )}
          {activeAttemptCount > 0 && (
            <p className="mt-2 text-slate-500 dark:text-slate-400">
              {activeAttemptCount} active {activeAttemptCount === 1 ? 'attempt' : 'attempts'} will be checked against their current deadlines.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Quick Extension Options
          </label>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {QUICK_MINUTES.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setMinutes(value)}
                disabled={submitting || extensionBlocked || value > maxAdditionalMinutes}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  minutes === value
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                +{value} {value === 1 ? 'min' : 'mins'}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Additional Time (Minutes)
          </label>
          <div className="relative mt-1.5 flex items-center">
            <input
              id={inputId}
              type="number"
              min={1}
              max={Math.max(1, maxAdditionalMinutes)}
              step={1}
              value={Number.isNaN(minutes) ? '' : minutes}
              onChange={(event) => {
                const value = parseInt(event.target.value, 10);
                setMinutes(Number.isNaN(value) ? 0 : value);
              }}
              disabled={submitting || extensionBlocked}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-16 text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-hidden dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              placeholder="e.g. 10"
            />
            <span className="pointer-events-none absolute right-3 text-xs font-medium text-slate-400">Minutes</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {isDurationLimitReached
              ? 'The quiz has reached the 300-minute maximum duration.'
              : `Add up to ${maxAdditionalMinutes} minutes. Every eligible in-progress attempt receives the same additional time; future attempts use the updated duration.`}
          </p>
        </div>

        {!extensionBlocked && Number.isInteger(minutes) && minutes > 0 && minutes <= maxAdditionalMinutes && (
          <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 p-3 text-xs text-indigo-900 dark:border-indigo-900/50 dark:bg-indigo-950/40 dark:text-indigo-200">
            <div className="flex items-center gap-1.5 font-bold">
              <span className="relative inline-flex">
                <Clock3 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <Plus className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" />
              </span>
              <span>Extension preview</span>
            </div>
            <p className="mt-1 pl-5 font-semibold">
              Quiz duration: {attemptDurationMinutes} → {newDurationMinutes} minutes
            </p>
            {Number.isFinite(newEarliestDeadlineMs) && (
              <p className="mt-1 pl-5">
                Earliest active deadline: {formatTargetTime(newEarliestDeadlineMs)} (+{minutes} {minutes === 1 ? 'minute' : 'minutes'})
              </p>
            )}
          </div>
        )}

        <p className="rounded-lg bg-amber-50 p-3 text-xs font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          Add {minutes || 0} minutes to the active quiz for all participating students?
        </p>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            isLoading={submitting}
            disabled={extensionBlocked || minutes > maxAdditionalMinutes}
            onClick={() => void handleConfirm()}
            className="bg-indigo-600 text-white hover:bg-indigo-700"
            leftIcon={(
              <span className="relative inline-flex">
                <Clock3 className="h-4 w-4" />
                <Plus className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-indigo-600 text-white" />
              </span>
            )}
          >
            Confirm Extension
          </Button>
        </div>
      </div>
    </Modal>
  );
};
