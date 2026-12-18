import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, ChevronDown, Copy, FileText } from 'lucide-react';

export type TutorCopyMode = 'without_references' | 'with_references';

export interface TutorCopiedState {
  messageId: string;
  mode: TutorCopyMode;
}

interface TutorCopyMenuProps {
  messageId: string;
  copiedState: TutorCopiedState | null;
  hasReferences?: boolean;
  defaultOpen?: boolean;
  onCopy: (includeReferences: boolean) => Promise<boolean>;
}

export const TutorCopyMenu: React.FC<TutorCopyMenuProps> = ({
  messageId,
  copiedState,
  hasReferences = false,
  defaultOpen = false,
  onCopy,
}) => {
  const [isOpen, setIsOpen] = useState(hasReferences && defaultOpen);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeCopyMode = copiedState?.messageId === messageId ? copiedState.mode : null;
  const isCopiedThis = Boolean(activeCopyMode);
  const copiedLabel = !hasReferences
    ? 'Copied answer'
    : activeCopyMode === 'without_references'
      ? 'Copied without references'
      : 'Copied with references';

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleOptionSelect = async (includeReferences: boolean) => {
    const ok = await onCopy(includeReferences);
    if (ok) {
      setIsOpen(false);
    }
  };

  const buttonClass = `inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
    isCopiedThis
      ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
      : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300'
  }`;

  if (!hasReferences) {
    return (
      <button
        type="button"
        onClick={() => void handleOptionSelect(false)}
        aria-label={isCopiedThis ? copiedLabel : 'Copy answer'}
        title={isCopiedThis ? copiedLabel : 'Copy answer'}
        className={buttonClass}
      >
        {isCopiedThis ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{copiedLabel}</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Copy answer</span>
          </>
        )}
      </button>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={isCopiedThis ? copiedLabel : 'Copy AI Tutor response options'}
        title={isCopiedThis ? copiedLabel : 'Copy formatted answer'}
        className={buttonClass}
      >
        {isCopiedThis ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{copiedLabel}</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Copy</span>
            <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
          </>
        )}
      </button>

      {isOpen && (
        <div
          role="menu"
          aria-label="Copy answer options"
          className="absolute right-0 z-20 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleOptionSelect(false)}
            className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
          >
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span>
              <span className="block font-semibold text-slate-800 dark:text-slate-100">
                Copy without references
              </span>
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                Clean answer without citation markers
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleOptionSelect(true)}
            className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
          >
            <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span>
              <span className="block font-semibold text-slate-800 dark:text-slate-100">
                Copy with references
              </span>
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                Keeps textbook page citations
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
};