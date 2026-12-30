import React from 'react';
import { Check, Copy, Link2, Loader2, Share2, ShieldCheck, Trash2 } from 'lucide-react';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { isLocalOriginUrl } from '../../services/aiTutor/shareUrl';

interface TutorShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  conversationTitle: string;
  shareUrl: string | null;
  loading: boolean;
  actionBusy: boolean;
  copied: boolean;
  error: string;
  onClearError: () => void;
  onCreateShare: () => void;
  onCopyLink: () => void;
  onNativeShare: () => void;
  onRevokeShare: () => void;
}

export const TutorShareModal: React.FC<TutorShareModalProps> = ({
  isOpen,
  onClose,
  conversationTitle,
  shareUrl,
  loading,
  actionBusy,
  copied,
  error,
  onClearError,
  onCreateShare,
  onCopyLink,
  onNativeShare,
  onRevokeShare,
}) => {
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !actionBusy && onClose()}
      title="Share AI Tutor conversation"
      description={`Create a secure read-only link for "${conversationTitle}".`}
      maxWidth="md"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3 text-xs text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <p className="leading-relaxed">
            Anyone with this link can view the questions, AI answers, formatting, and page citations in
            read-only mode. Your name, email, account, and original PDF files are never exposed.
          </p>
        </div>

        {error && (
          <Alert variant="error" title="Sharing notice" onDismiss={onClearError}>
            {error}
          </Alert>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
            Checking share link status...
          </div>
        ) : shareUrl ? (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="tutor-share-url-input"
                className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Active read-only link
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="tutor-share-url-input"
                  type="text"
                  readOnly
                  value={shareUrl}
                  onFocus={(event) => event.currentTarget.select()}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                />
                <Button
                  type="button"
                  size="sm"
                  variant={copied ? 'secondary' : 'primary'}
                  onClick={onCopyLink}
                  leftIcon={copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                >
                  {copied ? 'Copied!' : 'Copy link'}
                </Button>
              </div>
              {isLocalOriginUrl(shareUrl) && (
                <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                  Local development URL detected. Configure <code>VITE_PUBLIC_APP_URL</code> or share from your deployed HTTPS domain so external devices can open it.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <Button
                type="button"
                variant="danger"
                size="sm"
                isLoading={actionBusy}
                onClick={onRevokeShare}
                leftIcon={<Trash2 className="h-3.5 w-3.5" />}
              >
                Revoke link
              </Button>
              <div className="flex items-center gap-2">
                {canNativeShare && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={actionBusy}
                    onClick={onNativeShare}
                    leftIcon={<Share2 className="h-3.5 w-3.5" />}
                  >
                    Share via device
                  </Button>
                )}
                <Button type="button" variant="outline" size="sm" disabled={actionBusy} onClick={onClose}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" disabled={actionBusy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              isLoading={actionBusy}
              onClick={onCreateShare}
              leftIcon={<Link2 className="h-3.5 w-3.5" />}
            >
              Generate share link
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
};
