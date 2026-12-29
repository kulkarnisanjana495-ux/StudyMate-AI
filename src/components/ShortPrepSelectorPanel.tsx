import React from 'react';
import {
  SHORT_PREP_WARNING_MESSAGE,
  type DifficultyLevel,
  type ExamTimetableItem,
  type PreparationLevel,
  normalizeSubjectKey,
  parseDaysRemaining,
} from '../lib/shortPrepPriority';

export interface DraftSubjectLevels {
  difficulty?: DifficultyLevel;
  preparation?: PreparationLevel;
}

interface ShortPrepSelectorPanelProps {
  items: ExamTimetableItem[];
  drafts: Record<string, DraftSubjectLevels>;
  onSelectDifficulty: (subjectKey: string, value: DifficultyLevel) => void;
  onSelectPreparation: (subjectKey: string, value: PreparationLevel) => void;
  onConfirm: () => void;
  isSaving?: boolean;
}

const DIFFICULTIES: DifficultyLevel[] = ['Easy', 'Medium', 'Difficult'];
const PREPARATIONS: PreparationLevel[] = ['Beginner', 'Intermediate', 'Advanced'];

export const ShortPrepSelectorPanel: React.FC<ShortPrepSelectorPanelProps> = ({
  items,
  drafts,
  onSelectDifficulty,
  onSelectPreparation,
  onConfirm,
  isSaving = false,
}) => {
  const allComplete =
    items.length > 0 &&
    items.every((item) => {
      const key = normalizeSubjectKey(item.subject, item.examDate);
      const d = drafts[key];
      return Boolean(d?.difficulty && d?.preparation);
    });

  return (
    <section
      aria-label="Short exam preparation level selection"
      className="my-4 rounded-2xl border border-amber-300 bg-amber-50/90 p-5 text-slate-900 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-slate-100"
    >
      

      <div className="mt-4 space-y-3">
        {items.map((item) => {
          const key = normalizeSubjectKey(item.subject, item.examDate);
          const daysLeft = parseDaysRemaining(item.examDate) ?? 0;
          const current = drafts[key] ?? {};

          return (
            <div
              key={key}
              className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-white p-3.5 dark:border-amber-800/60 dark:bg-slate-900 md:flex-row md:items-center md:justify-between"
            >
              <div>
                <div className="text-sm font-semibold">{item.subject}</div>
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Exam Date: {item.examDate} ({daysLeft === 0 ? 'Today' : `${daysLeft} day(s) remaining`})
                </div>
              </div>

              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1 text-xs font-medium">
                  <span>Difficulty Level</span>
                  <select
                    value={current.difficulty ?? ''}
                    onChange={(e) => onSelectDifficulty(key, e.target.value as DifficultyLevel)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    <option value="" disabled>
                      Select difficulty
                    </option>
                    {DIFFICULTIES.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-xs font-medium">
                  <span>Preparation Level</span>
                  <select
                    value={current.preparation ?? ''}
                    onChange={(e) => onSelectPreparation(key, e.target.value as PreparationLevel)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    <option value="" disabled>
                      Select preparation
                    </option>
                    {PREPARATIONS.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-xs text-slate-600 dark:text-slate-400">
          {allComplete
            ? 'All subjects have both levels selected.'
            : 'Choose both Difficulty Level and Preparation Level for every subject to continue.'}
        </span>
        <button
          type="button"
          disabled={!allComplete || isSaving}
          onClick={onConfirm}
          className="rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? 'Saving...' : 'Confirm Levels & Generate Plan'}
        </button>
      </div>
    </section>
  );
};
