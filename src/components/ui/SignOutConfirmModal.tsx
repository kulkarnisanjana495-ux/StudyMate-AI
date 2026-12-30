import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogOut, X } from 'lucide-react';
import { Button } from './Button';

export interface SignOutConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
  isSigningOut?: boolean;
}

const ANIMATION_DURATION_MS = 200;

export const SignOutConfirmModal: React.FC<SignOutConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  isSigningOut = false,
}) => {
  const [rendered, setRendered] = useState(isOpen);
  const [visible, setVisible] = useState(isOpen);
  const [internalSigningOut, setInternalSigningOut] = useState(false);
  const isSubmittingRef = useRef(false);

  const busy = isSigningOut || internalSigningOut;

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
    }, ANIMATION_DURATION_MS);
    return () => window.clearTimeout(timeout);
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (busy || isSubmittingRef.current) return;
    onClose();
  }, [busy, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  const handleConfirm = async () => {
    if (busy || isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setInternalSigningOut(true);
    try {
      await onConfirm();
    } finally {
      isSubmittingRef.current = false;
      setInternalSigningOut(false);
    }
  };

  if (!rendered) return null;

  const modalContent = (
    <div
      className="fixed inset-0 z-50 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sign-out-dialog-title"
      aria-describedby="sign-out-dialog-description"
    >
      <div className="min-h-full px-4 py-6 flex items-center justify-center">
        {/* Backdrop */}
        <div
          data-testid="sign-out-modal-backdrop"
          className={`fixed inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ease-out ${
            visible ? 'opacity-100' : 'opacity-0'
          }`}
          onClick={handleClose}
          aria-hidden="true"
        />

        {/* Dialog Card */}
        <div
          className={`relative z-10 w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-left shadow-2xl transition-all duration-200 ease-out ${
            visible
              ? 'opacity-100 scale-100 translate-y-0'
              : 'opacity-0 scale-95 translate-y-2'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-rose-200/80 bg-rose-50 text-rose-600 dark:border-rose-900/60 dark:bg-rose-950/60 dark:text-rose-400">
                <LogOut className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3
                id="sign-out-dialog-title"
                className="text-lg font-bold text-slate-900 dark:text-white"
              >
                Sign Out
              </h3>
            </div>

            <button
              type="button"
              onClick={handleClose}
              disabled={busy}
              aria-label="Close sign out confirmation"
              className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <p
            id="sign-out-dialog-description"
            className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-300"
          >
            Are you sure you want to sign out of your account?
          </p>

          <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={handleClose}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              isLoading={busy}
              disabled={busy}
              leftIcon={<LogOut className="h-4 w-4" />}
              onClick={() => void handleConfirm()}
              className="w-full sm:w-auto"
            >
              Yes, Sign Out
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
