import React, { useState } from 'react';
import { BookOpen, CheckCircle2, Gauge, HelpCircle, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import type { TutorDifficulty, TutorOutputIntent, TutorPendingClarification } from '../../services/aiTutor/intentDetection';

interface TutorClarificationCardProps {
  pending: TutorPendingClarification;
  busy?: boolean;
  onSelectOutputType: (outputIntent: TutorOutputIntent) => void;
  onSelectMarks: (marks: string | null, customMarks?: number) => void;
  onSelectDifficulty: (difficulty: TutorDifficulty) => void;
  onSelectMcqCount: (count: number) => void;
  onCancel: () => void;
}

const PRESET_MARK_OPTIONS: Array<{ value: string | null; label: string; hint: string }> = [
  { value: null, label: 'Auto (marks not required)', hint: 'Complete explanation without marks limit' },
  { value: '2', label: '2 Marks', hint: 'Short concise points' },
  { value: '5', label: '5 Marks', hint: 'Structured key explanation' },
  { value: '7', label: '7 Marks', hint: 'Detailed technical answer' },
  { value: '10', label: '10 Marks', hint: 'Comprehensive in-depth answer' },
  { value: '15', label: '15 Marks', hint: 'Full examination answer' },
];

const DIFFICULTY_OPTIONS: Array<{ value: TutorDifficulty; label: string; hint: string }> = [
  { value: 'beginner', label: 'Beginner', hint: 'Simple explanation with basic concepts and minimal jargon' },
  { value: 'intermediate', label: 'Intermediate', hint: 'Standard academic explanation with clear technical depth' },
  { value: 'expert', label: 'Expert', hint: 'Deep technical detail, advanced theory, and analytical rigor' },
];

const QUICK_MCQ_COUNTS = [5, 10, 15, 20];

export const TutorClarificationCard: React.FC<TutorClarificationCardProps> = ({
  pending,
  busy = false,
  onSelectOutputType,
  onSelectMarks,
  onSelectDifficulty,
  onSelectMcqCount,
  onCancel,
}) => {
  const [showCustomMarksInput, setShowCustomMarksInput] = useState(false);
  const [customMarksDraft, setCustomMarksDraft] = useState('');
  const [customMarksError, setCustomMarksError] = useState('');

  const [mcqCountDraft, setMcqCountDraft] = useState('');
  const [mcqCountError, setMcqCountError] = useState('');

  const handleCustomMarksSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const raw = customMarksDraft.trim();
    const numeric = Number(raw);
    if (!raw || !/^\d+$/.test(raw) || !Number.isInteger(numeric) || numeric < 1 || numeric > 100) {
      setCustomMarksError('Enter a positive whole number of marks from 1 to 100.');
      return;
    }
    setCustomMarksError('');
    onSelectMarks('custom', numeric);
  };

  const handleCustomMcqCountSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const raw = mcqCountDraft.trim();
    const count = Number(raw);
    if (!raw || !/^\d+$/.test(raw) || !Number.isInteger(count) || count < 1 || count > 30) {
      setMcqCountError('Enter a positive whole number of MCQs from 1 to 30.');
      return;
    }
    setMcqCountError('');
    onSelectMcqCount(count);
  };

  return (
    <div
      data-testid="tutor-clarification-card"
      className="space-y-4 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 sm:p-5 dark:border-indigo-900/60 dark:bg-indigo-950/20"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
              {pending.stage === 'choose_output_type' ? (
                <>
                  <HelpCircle className="h-3 w-3" aria-hidden="true" />
                  Clarify Request
                </>
              ) : pending.stage === 'choose_marks' ? (
                <>
                  <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                  Explanation
                </>
              ) : pending.stage === 'choose_difficulty' ? (
                <>
                  <Gauge className="h-3 w-3" aria-hidden="true" />
                  Difficulty
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  MCQ
                </>
              )}
            </span>
          </div>
          <p className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            {pending.question}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          aria-label="Cancel selection"
          title="Edit or cancel question"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {pending.stage === 'choose_output_type' && (
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            What would you like to generate?
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectOutputType('explanation')}
              className="rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-indigo-400 hover:bg-indigo-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 cursor-pointer"
            >
              <BookOpen className="mb-2 h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
              <span className="block text-sm font-bold text-slate-900 dark:text-white">Explanation</span>
              <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
                Learn the concept with a structured academic explanation.
              </span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectOutputType('mcq')}
              className="rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-indigo-400 hover:bg-indigo-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 cursor-pointer"
            >
              <CheckCircle2 className="mb-2 h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
              <span className="block text-sm font-bold text-slate-900 dark:text-white">MCQ</span>
              <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
                Practice multiple-choice questions with answers and explanations.
              </span>
            </button>
          </div>
        </div>
      )}

      {pending.stage === 'choose_marks' && (
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Select the answer format:
          </h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {PRESET_MARK_OPTIONS.map((opt) => (
              <button
                key={opt.label}
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowCustomMarksInput(false);
                  setCustomMarksError('');
                  onSelectMarks(opt.value);
                }}
                className="rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-indigo-400 hover:bg-indigo-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 cursor-pointer"
              >
                <span className="block text-sm font-bold text-slate-900 dark:text-white">{opt.label}</span>
                <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">{opt.hint}</span>
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setShowCustomMarksInput(true);
                setCustomMarksError('');
              }}
              className={
                'rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 cursor-pointer ' +
                (showCustomMarksInput
                  ? 'border-indigo-500 bg-indigo-50 dark:border-indigo-600 dark:bg-indigo-950/60'
                  : 'border-slate-200 bg-white hover:border-indigo-400 hover:bg-indigo-50/70 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40')
              }
            >
              <span className="block text-sm font-bold text-slate-900 dark:text-white">Custom Marks</span>
              <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                Specify any positive marks (1–100)
              </span>
            </button>
          </div>

          {showCustomMarksInput && (
            <form onSubmit={handleCustomMarksSubmit} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-end dark:border-slate-700 dark:bg-slate-900">
              <div className="min-w-0 flex-1">
                <Input
                  label="Enter custom marks (1–100)"
                  type="number"
                  required
                  min="1"
                  max="100"
                  step="1"
                  disabled={busy}
                  value={customMarksDraft}
                  onChange={(event) => {
                    setCustomMarksDraft(event.target.value);
                    if (customMarksError) setCustomMarksError('');
                  }}
                  placeholder="e.g. 8, 12, 15"
                />
              </div>
              <Button type="submit" isLoading={busy} disabled={busy || !customMarksDraft.trim()}>
                Continue
              </Button>
            </form>
          )}
          {customMarksError && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {customMarksError}
            </p>
          )}
        </div>
      )}

      {pending.stage === 'choose_difficulty' && (
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Select Difficulty Level:
          </h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {DIFFICULTY_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={busy}
                onClick={() => onSelectDifficulty(option.value)}
                className="rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-indigo-400 hover:bg-indigo-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 cursor-pointer"
              >
                <span className="block text-sm font-bold text-slate-900 dark:text-white">{option.label}</span>
                <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                  {option.hint}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {pending.stage === 'choose_mcq_count' && (
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            How many MCQs would you like to generate?
          </h3>
          <div className="flex flex-wrap gap-2">
            {QUICK_MCQ_COUNTS.map((presetCount) => (
              <button
                key={presetCount}
                type="button"
                disabled={busy}
                onClick={() => {
                  setMcqCountError('');
                  onSelectMcqCount(presetCount);
                }}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 transition hover:border-indigo-400 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/50 cursor-pointer"
              >
                {presetCount} MCQs
              </button>
            ))}
          </div>
          <form onSubmit={handleCustomMcqCountSubmit} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-end dark:border-slate-700 dark:bg-slate-900">
            <div className="min-w-0 flex-1">
              <Input
                label="Or enter exact MCQ count (1–30)"
                type="number"
                required
                min="1"
                max="30"
                step="1"
                disabled={busy}
                value={mcqCountDraft}
                onChange={(event) => {
                  setMcqCountDraft(event.target.value);
                  if (mcqCountError) setMcqCountError('');
                }}
                placeholder="Enter number of MCQs (e.g. 5, 10, 15)"
              />
            </div>
            <Button type="submit" isLoading={busy} disabled={busy || !mcqCountDraft.trim()}>
              Generate MCQs
            </Button>
          </form>
          {mcqCountError && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {mcqCountError}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
