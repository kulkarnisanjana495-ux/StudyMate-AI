import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, ShieldAlert } from 'lucide-react';
import { Button } from './Button';
import {
  formatCountdownSeconds,
  INACTIVITY_WARNING_MESSAGE,
} from '../../services/auth/inactivityManager';

export interface SessionTimeoutWarningModalProps {
  isOpen: boolean;
  remainingMs: number;
  onStayLoggedIn: () => void;
  onLogOutNow?: () => void;
  isBusy?: boolean;
}

export const SessionTimeoutWarningModal: React.FC<SessionTimeoutWarningModalProps> = ({
  isOpen,
  remainingMs,
  onStayLoggedIn,
  onLogOutNow,
  isBusy = false,
}) => {
  const [rendered, setRendered] = useState(isOpen);
  const [visible, setVisible] = useState(isOpen);

  useEffect(() => {
    if (isOpen) {
      setRendered(true);
      const frame = window.requestAnimationFrame(() => {
        setVisible(true);
      });
      return () => window.cancelAnimationFrame(frame);
    }

    setVisible(false);
    const timeout = window.setTimeout(() => {
      setRendered(false);
    }, 180);
    return () => window.clearTimeout(timeout);
  }, [isOpen]);

  if (!rendered) return null;

  const formattedCountdown = formatCountdownSeconds(remainingMs);

  const modalContent = (
    <div
      className="fixed inset-0 z-50 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-timeout-dialog-title"
      aria-describedby="session-timeout-dialog-description"
      data-testid="session-timeout-warning-modal"
    >
      <div className="min-h-full px-4 py-6 flex items-center justify-center">
        <div
          className={`fixed inset-0 bg-slate-950/65 backdrop-blur-xs transition-opacity duration-200 ease-out ${
            visible ? 'opacity-100' : 'opacity-0'
          }`}
          aria-hidden="true"
        />

        <div
          className={`relative z-10 w-full max-w-md rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-slate-900 p-6 text-left shadow-2xl transition-all duration-200 ease-out ${
            visible ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-95 translate-y-2'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-200/80 bg-amber-50 text-amber-600 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-400">
              <ShieldAlert className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h3
                id="session-timeout-dialog-title"
                className="text-lg font-bold text-slate-900 dark:text-white"
              >
                Session Expiring Soon
              </h3>
              <p
                id="session-timeout-dialog-description"
                className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300"
              >
                {INACTIVITY_WARNING_MESSAGE}
              </p>
            </div>
          </div>

          <div
            className="mt-4 flex items-center justify-between rounded-xl border border-amber-200/80 bg-amber-50/80 px-4 py-3 dark:border-amber-900/50 dark:bg-amber-950/30"
            role="status"
            aria-live="polite"
            data-testid="session-timeout-countdown"
          >
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
              <Clock className="h-4 w-4" aria-hidden="true" />
              Time remaining
            </span>
            <span className="font-mono text-lg font-bold tabular-nums text-amber-900 dark:text-amber-200">
              {formattedCountdown}
            </span>
          </div>

          <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
            {onLogOutNow && (
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                onClick={onLogOutNow}
                className="w-full sm:w-auto"
              >
                Log Out Now
              </Button>
            )}
            <Button
              type="button"
              variant="primary"
              disabled={isBusy}
              onClick={onStayLoggedIn}
              className="w-full sm:w-auto"
              autoFocus
            >
              Stay Logged In
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }

  return modalContent;
};
