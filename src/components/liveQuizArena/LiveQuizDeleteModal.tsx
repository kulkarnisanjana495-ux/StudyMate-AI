import React, { useState } from 'react';
import { AlertTriangle, Archive, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import type { LiveQuizListItem } from '../../services/liveQuizArena/liveQuizArenaService';

interface LiveQuizDeleteModalProps {
  quiz: LiveQuizListItem | null;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (permanent: boolean) => Promise<void>;
  isDeleting: boolean;
  isPermanentOnly?: boolean;
}

export const LiveQuizDeleteModal: React.FC<LiveQuizDeleteModalProps> = ({
  quiz,
  isOpen,
  onClose,
  onConfirm,
  isDeleting,
}) => {
  const [confirmPermanentStep, setConfirmPermanentStep] = useState(false);

  if (!quiz) return null;

  const attemptCount = quiz.attempt_count ?? 0;
  const participantCount = quiz.participant_count ?? 0;
  const hasHistory = attemptCount > 0 || participantCount > 0;

  const handleClose = () => {
    if (isDeleting) return;
    setConfirmPermanentStep(false);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={`Remove "${quiz.title}"?`}
      maxWidth="md"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-900 dark:text-white">{quiz.title}</span>
            <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
              {attemptCount} attempt{attemptCount === 1 ? '' : 's'}
            </span>
          </div>
          <p className="mt-1 text-slate-500 dark:text-slate-400">
            Subject: {quiz.subject} · Status: <span className="font-medium capitalize">{quiz.status}</span>
          </p>
        </div>

        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          Would you like to <strong>archive this quiz</strong> so you can still view it later in the{' '}
          <strong>Archived Quizzes</strong> dashboard with student records preserved, or{' '}
          <strong>delete it permanently from the database</strong>?
        </p>

        {confirmPermanentStep && (
          <div className="flex items-start gap-3 rounded-xl border border-rose-300 bg-rose-50 p-4 dark:border-rose-900/60 dark:bg-rose-950/40">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
            <div className="space-y-1.5 text-xs text-rose-950 dark:text-rose-200">
              <p className="font-bold">Permanent database deletion warning</p>
              <p className="leading-relaxed">
                This cannot be undone. All quiz data, questions, answer keys, participant entries, and{' '}
                <strong>all attempt records and marks of students who attempted this quiz</strong> (
                {attemptCount} attempt{attemptCount === 1 ? '' : 's'}) will be permanently deleted from the
                database.
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDeleting}
            onClick={handleClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            isLoading={isDeleting}
            disabled={isDeleting}
            onClick={() => void onConfirm(false)}
            leftIcon={<Archive className="h-4 w-4" />}
          >
            Archive Quiz
          </Button>
          {!confirmPermanentStep ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={isDeleting}
              onClick={() => setConfirmPermanentStep(true)}
              leftIcon={<Trash2 className="h-4 w-4" />}
            >
              Delete Permanently
            </Button>
          ) : (
            <Button
              type="button"
              variant="danger"
              size="sm"
              isLoading={isDeleting}
              disabled={isDeleting}
              onClick={async () => {
                await onConfirm(true);
                setConfirmPermanentStep(false);
              }}
              leftIcon={<Trash2 className="h-4 w-4" />}
            >
              {hasHistory ? 'Confirm Permanent Delete (Erase Marks)' : 'Confirm Permanent Delete'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
};