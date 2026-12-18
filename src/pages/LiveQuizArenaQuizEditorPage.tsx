import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import {
  deleteLiveQuizDraft,
  getLiveQuizAudienceOptions,
  getLiveQuizDraft,
  getRegisteredAudienceColleges,
  saveLiveQuizDraft,
  uniqueDepartments,
  isDepartmentMatch,
  isYearMatch,
  isSemesterMatch,
  formatYearLabel,
  resolveAudienceCollegeLabel,
  buildActiveAudienceFilterText,
  type LiveQuizAudienceOptions,
  type LiveQuizDraft,
  type LiveQuizDraftInput,
  type RegisteredAudienceCollege,
} from '../services/liveQuizArena/liveQuizArenaService';
import { getSemestersForYear } from '../constants/academic';
import {
  parseLiveQuizDraftInput,
  type LiveQuizDraftDiagnosticEvent,
} from '../../supabase/functions/_shared/liveQuizArenaContract';
import { useLiveQuizArenaAdmin } from './LiveQuizArenaAdminLayout';

export interface QuizFormState {
  college_id: string;
  audience_scope: string;
  title: string;
  description: string;
  subject: string;
  instructions: string;
  departments: string[];
  years: string[];
  branches: string[];
  divisions: string[];
  semesters: string[];
  attempt_duration_minutes: string;
  scheduled_start_at: string;
  scheduled_end_at: string;
  total_marks: string;
  question_count: string;
  marks_per_question: string;
  negative_marking: boolean;
  negative_marks: string;
  result_release: LiveQuizDraftInput['result_release'];
  answer_feedback_release: NonNullable<LiveQuizDraftInput['answer_feedback_release']>;
  shuffle_options: boolean;
  start_mode: 'manual' | 'auto';
  fullscreen_reason_deadline_seconds: string;
}

const emptyAudienceOptions: LiveQuizAudienceOptions = {
  departments: [],
  years: [],
  branches: [],
  divisions: [],
  semesters: [],
};

function createEmptyForm(collegeId: string): QuizFormState {
  const scheduledStart = new Date(Date.now() + 15 * 60 * 1000);
  const scheduledEnd = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return {
    college_id: collegeId,
    audience_scope: collegeId,
    title: '',
    description: '',
    subject: '',
    instructions: '',
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
    attempt_duration_minutes: '30',
    scheduled_start_at: toDateTimeLocal(scheduledStart.toISOString()),
    scheduled_end_at: toDateTimeLocal(scheduledEnd.toISOString()),
    total_marks: '10',
    question_count: '10',
    marks_per_question: '1',
    negative_marking: false,
    negative_marks: '0',
    result_release: 'after_submission',
    answer_feedback_release: 'after_attempt',
    shuffle_options: false,
    start_mode: 'manual',
    fullscreen_reason_deadline_seconds: '300',
  };
}

function toDateTimeLocal(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function toIsoDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function formFromDraft(draft: LiveQuizDraft): QuizFormState {
  const scope = draft.college_id;
  return {
    college_id: draft.college_id,
    audience_scope: scope,
    title: draft.title,
    description: draft.description,
    subject: draft.subject,
    instructions: draft.instructions,
    departments: uniqueDepartments(draft.audience.departments),
    years: draft.audience.years,
    branches: [],
    divisions: draft.audience.divisions,
    semesters: draft.audience.semesters,
    attempt_duration_minutes: String(draft.attempt_duration_minutes),
    scheduled_start_at: toDateTimeLocal(draft.scheduled_start_at),
    scheduled_end_at: toDateTimeLocal(draft.scheduled_end_at),
    total_marks: String(draft.total_marks),
    question_count: String(draft.question_count),
    marks_per_question: String(draft.marks_per_question),
    negative_marking: draft.negative_marking,
    negative_marks: String(draft.negative_marks),
    result_release: draft.result_release,
    answer_feedback_release: draft.answer_feedback_release || 'after_attempt',
    shuffle_options: draft.shuffle_options,
    start_mode: draft.start_mode || 'manual',
    fullscreen_reason_deadline_seconds: String(draft.fullscreen_reason_deadline_seconds ?? 300),
  };
}

export function toDraftInput(form: QuizFormState, id?: string): LiveQuizDraftInput {
  const calculatedTotal = Number(form.total_marks) > 0 ? Number(form.total_marks) : Number(form.question_count) * Number(form.marks_per_question);
  const targetColleges = form.college_id ? [form.college_id] : [];
  return {
    ...(id ? { id } : {}),
    college_id: form.college_id,
    title: form.title,
    description: form.description,
    subject: form.subject,
    instructions: form.instructions,
    audience: {
      colleges: targetColleges,
      departments: form.departments,
      years: form.years,
      branches: [],
      divisions: form.divisions,
      semesters: form.semesters,
    },
    attempt_duration_minutes: Number(form.attempt_duration_minutes),
    scheduled_start_at: toIsoDateTime(form.scheduled_start_at),
    scheduled_end_at: toIsoDateTime(form.scheduled_end_at),
    total_marks: calculatedTotal,
    question_count: Number(form.question_count),
    marks_per_question: Number(form.marks_per_question),
    negative_marking: form.negative_marking,
    negative_marks: form.negative_marking ? Number(form.negative_marks) : 0,
    result_release: form.result_release,
    answer_feedback_release: form.answer_feedback_release,
    shuffle_options: form.shuffle_options,
    start_mode: form.start_mode,
    fullscreen_reason_deadline_seconds: Number(form.fullscreen_reason_deadline_seconds || 300),
  };
}

const ALL_8_SEMESTERS = [
  'Semester 1',
  'Semester 2',
  'Semester 3',
  'Semester 4',
  'Semester 5',
  'Semester 6',
  'Semester 7',
  'Semester 8',
];

export const LiveQuizArenaQuizEditorPage: React.FC = () => {
  const { quizId } = useParams<{ quizId: string }>();
  const isEditing = Boolean(quizId);
  const navigate = useNavigate();
  const { colleges } = useLiveQuizArenaAdmin();
  const adminCollege = colleges[0];
  const adminCollegeId = adminCollege?.id || '';
  const adminCollegeName = adminCollege?.name || 'Verified College';

  const [form, setForm] = useState<QuizFormState>(() => createEmptyForm(adminCollegeId));
  const [options, setOptions] = useState<LiveQuizAudienceOptions>(emptyAudienceOptions);
  const [loading, setLoading] = useState(isEditing);
  const [loadFailed, setLoadFailed] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [optionsError, setOptionsError] = useState('');
  const [savedDraft, setSavedDraft] = useState<LiveQuizDraft | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [registeredColleges, setRegisteredColleges] = useState<RegisteredAudienceCollege[]>([]);

  const fetchRegisteredColleges = useCallback(async () => {
    try {
      const list = await getRegisteredAudienceColleges();
      setRegisteredColleges(list);
    } catch {
      // Fallback to verified admin college context
    }
  }, []);

  useEffect(() => {
    fetchRegisteredColleges();
  }, [fetchRegisteredColleges]);

  useEffect(() => {
    if (!quizId) {
      if (adminCollegeId) {
        setForm((current) => (current.college_id ? current : createEmptyForm(adminCollegeId)));
      }
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    getLiveQuizDraft(quizId)
      .then((draft) => {
        if (!active) return;
        setSavedDraft(draft);
        setForm(formFromDraft(draft));
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'The draft could not be loaded.');
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [quizId, adminCollegeId]);

  useEffect(() => {
    const effectiveScope = form.college_id || adminCollegeId;
    if (!effectiveScope) {
      setOptions(emptyAudienceOptions);
      return;
    }
    let active = true;
    setOptionsLoading(true);
    setOptionsError('');
    getLiveQuizAudienceOptions(effectiveScope)
      .then((loaded) => {
        if (!active) return;
        setOptions(loaded);
        setForm((prev) => {
          const validDepts = prev.departments.filter((dept) =>
            loaded.departments.some((loadedDept) => isDepartmentMatch(dept, loadedDept))
          );

          const loadedYearList = loaded.years.filter(Boolean);
          const validYearList = loadedYearList.length ? loadedYearList : ['1st Year', '2nd Year', '3rd Year', '4th Year'];
          const validYears = prev.years.filter((yr) =>
            validYearList.some((vy) => isYearMatch(yr, vy))
          );

          const standardDivs = ['A', 'B', 'C', 'D'];
          const extraDivs = (loaded.divisions || []).filter(Boolean);
          const allDivs = [...new Set([...standardDivs, ...extraDivs])];
          const validDivs = prev.divisions.filter((div) => allDivs.includes(div));

          const selectedYear = validYears[0];
          const yearSems = selectedYear ? getSemestersForYear(selectedYear) : ALL_8_SEMESTERS;
          const extraSems = (loaded.semesters || []).filter(Boolean);
          const allSems = [...new Set([...(yearSems.length ? yearSems : ALL_8_SEMESTERS), ...extraSems])];
          const validSems = prev.semesters.filter((sem) =>
            allSems.some((vs) => isSemesterMatch(sem, vs))
          );

          return {
            ...prev,
            departments: validDepts,
            years: validYears,
            divisions: validDivs,
            semesters: validSems,
          };
        });
      })
      .catch((loadError: unknown) => {
        if (active) {
          setOptionsError(loadError instanceof Error ? loadError.message : 'Audience values could not be loaded.');
          setOptions(emptyAudienceOptions);
        }
      })
      .finally(() => {
        if (active) setOptionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [form.audience_scope, form.college_id, adminCollegeId]);

  const availableYears = useMemo(() => {
    const list = options.years.filter(Boolean);
    return list.length ? list : ['1st Year', '2nd Year', '3rd Year', '4th Year'];
  }, [options.years]);

  const availableDivisions = useMemo(() => {
    const standard = ['A', 'B', 'C', 'D'];
    const extra = (options.divisions || []).filter(Boolean);
    return [...new Set([...standard, ...extra])].sort();
  }, [options.divisions]);

  const availableSemesters = useMemo(() => {
    const selectedYear = form.years[0];
    if (!selectedYear) return [];
    return getSemestersForYear(selectedYear);
  }, [form.years]);

  const getAudienceCollegeLabel = useCallback((): string => {
    return resolveAudienceCollegeLabel(form.college_id || adminCollegeId, registeredColleges, colleges);
  }, [form.college_id, adminCollegeId, registeredColleges, colleges]);

  const activeAudienceFilterText = useMemo(() => {
    return buildActiveAudienceFilterText(
      form.college_id || adminCollegeId,
      registeredColleges,
      colleges,
      form.departments,
      form.years,
      form.divisions,
      form.semesters
    );
  }, [form.college_id, adminCollegeId, registeredColleges, colleges, form.departments, form.years, form.divisions, form.semesters]);

  const handleDepartmentChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const newDept = event.target.value;
    setForm((current) => ({
      ...current,
      departments: newDept ? [newDept] : [],
    }));
  };

  const handleYearChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const newYear = event.target.value;
    setForm((current) => {
      const currentSem = current.semesters[0] || '';
      let updatedSemesters = current.semesters;
      if (!newYear) {
        updatedSemesters = [];
      } else if (currentSem) {
        const allowedSems = getSemestersForYear(newYear);
        const stillValid = allowedSems.some((s) => isSemesterMatch(s, currentSem));
        if (!stillValid) {
          updatedSemesters = [];
        }
      }
      return {
        ...current,
        years: newYear ? [newYear] : [],
        semesters: updatedSemesters,
      };
    });
  };

  const handleDivisionChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const newDiv = event.target.value;
    setForm((current) => ({
      ...current,
      divisions: newDiv ? [newDiv] : [],
    }));
  };

  const handleSemesterChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const newSem = event.target.value;
    setForm((current) => ({
      ...current,
      semesters: newSem ? [newSem] : [],
    }));
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (busy) return;

    const input = toDraftInput(form, quizId);
    const parsed = parseLiveQuizDraftInput(input);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }

    setBusy(true);
    try {
      const { quiz: saved } = await saveLiveQuizDraft(parsed.value);
      setSavedDraft(saved);
      setNotice('Draft saved.');
      if (!quizId) navigate(`/live-quiz-arena/admin/quizzes/${saved.id}/edit`, { replace: true });
    } catch (saveError) {
      const typedError = saveError instanceof Error
        ? saveError as Error & {
          diagnostics?: { request_id?: string; events?: LiveQuizDraftDiagnosticEvent[] };
        }
        : null;
      const failureEvent = typedError?.diagnostics?.events?.find((entry) => entry.status === 'failed');
      const message = failureEvent?.error_message ||
        (saveError instanceof Error ? saveError.message : 'The draft could not be saved.');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const removeDraft = async () => {
    if (!quizId) return;
    setBusy(true);
    setError('');
    try {
      const cleanupWarning = await deleteLiveQuizDraft(quizId);
      navigate('/live-quiz-arena/admin/quizzes', {
        replace: true,
        state: cleanupWarning ? { notice: cleanupWarning } : undefined,
      });
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The draft could not be deleted.');
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  if (loading) {
    return <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">Loading quiz draft…</p>;
  }
  if (loadFailed) {
    return (
      <div className="space-y-4">
        <Alert variant="error" title="Draft unavailable">{error}</Alert>
        <Link to="/live-quiz-arena/admin/quizzes" className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Return to all quizzes</Link>
      </div>
    );
  }
  if (savedDraft && savedDraft.status !== 'draft') {
    return <Alert variant="warning" title="Draft is read-only">Only draft quizzes can be edited in this phase.</Alert>;
  }

  const fieldClass = 'mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder:text-slate-500';

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">{isEditing ? 'Edit draft quiz' : 'Create quiz'}</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Save quiz settings here, then manage its questions in the separate authoring workspace.</p>
        </div>
        <div className="flex items-center gap-3">
          {savedDraft && <Link to={`/live-quiz-arena/admin/quizzes/${savedDraft.id}/questions`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Manage questions</Link>}
          <Link to="/live-quiz-arena/admin/quizzes" className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">All quizzes</Link>
        </div>
      </div>
      {error && <Alert variant="error" title="Could not save quiz">{error}</Alert>}
      {notice && <Alert variant="success" title="Saved">{notice}</Alert>}
      {optionsError && <Alert variant="warning" title="Audience options unavailable">{optionsError}</Alert>}

      <form onSubmit={(event) => void save(event)} className="space-y-6">
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white">Basic information</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">The quiz will remain private as a draft.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Quiz title" required maxLength={160} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />
            <Input
              label="Topic / Subject"
              required
              maxLength={120}
              value={form.subject}
              onChange={(event) => setForm({ ...form, subject: event.target.value })}
              helperText="Use the specific topic for this quiz. AI-generated questions will use this saved value."
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="quiz-editor-description" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Description
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const topicText = form.subject.trim() || form.title.trim() || 'the selected topic';
                  const titleText = form.title.trim() || `${topicText} Assessment`;
                  const qCount = form.question_count.trim() || '10';
                  const tMarks = form.total_marks.trim() || '10';
                  const mins = form.attempt_duration_minutes.trim() || '30';
                  const generatedDesc = `${titleText} covers ${topicText} with ${qCount} questions for a total of ${tMarks} marks to be completed within ${mins} minutes.`.slice(0, 1200);
                  setForm((current) => ({ ...current, description: generatedDesc }));
                }}
                title="Auto-generate description from title, topic/subject, and quiz settings"
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-950 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Auto-generate
              </button>
            </div>
            <textarea
              id="quiz-editor-description"
              maxLength={1200}
              rows={3}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="Click Auto-generate or write a brief quiz overview..."
              className={fieldClass}
            />
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="quiz-editor-instructions" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Instructions
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'standard', label: 'Standard' },
                    { key: 'strict', label: 'Strict Proctored' },
                    { key: 'practice', label: 'Practice' },
                    { key: 'negative', label: 'Negative Marking' },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const mins = form.attempt_duration_minutes.trim() || '30';
                      const qCount = form.question_count.trim() || '10';
                      const tMarks = form.total_marks.trim() || '10';
                      const negVal = form.negative_marking && Number(form.negative_marks) > 0 ? form.negative_marks.trim() : '0.25';
                      const lines: string[] = [
                        `1. Read each question carefully before selecting an answer (${qCount} questions, ${tMarks} total marks).`,
                        `2. Complete the attempt within ${mins} minutes; unanswered questions receive 0 marks.`,
                      ];
                      if (preset.key === 'strict') {
                        lines.push('3. Stay in fullscreen mode throughout the quiz; exiting fullscreen or switching tabs may be logged.');
                        lines.push('4. Do not refresh, close, or navigate away from the quiz window during an active attempt.');
                      } else if (preset.key === 'practice') {
                        lines.push('3. Use this attempt to review concepts and pacing; review your responses once submitted.');
                      } else if (preset.key === 'negative') {
                        lines.push(`3. Negative marking applies: ${negVal} mark(s) will be deducted for each incorrect answer.`);
                      } else {
                        lines.push('3. Only one attempt is permitted per student; submit your answers before the timer ends.');
                      }
                      if (form.shuffle_options) {
                        lines.push('4. Answer options may be shuffled per attempt.');
                      }
                      const generatedInstructions = lines.join('\n').slice(0, 1200);
                      setForm((current) => ({
                        ...current,
                        instructions: generatedInstructions,
                        ...(preset.key === 'negative' && !current.negative_marking
                          ? { negative_marking: true, negative_marks: current.negative_marks && Number(current.negative_marks) > 0 ? current.negative_marks : '0.25' }
                          : {}),
                      }));
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const topicText = form.subject.trim() || form.title.trim() || 'this topic';
                    const mins = form.attempt_duration_minutes.trim() || '30';
                    const qCount = form.question_count.trim() || '10';
                    const tMarks = form.total_marks.trim() || '10';
                    const negRule = form.negative_marking
                      ? `Each wrong answer deducts ${form.negative_marks || '0'} marks.`
                      : 'There is no negative marking for wrong answers.';
                    const startRule = form.start_mode === 'auto'
                      ? 'The quiz starts automatically at the scheduled start time.'
                      : 'Wait until the quiz starts in the waiting room before beginning.';
                    const generatedInstructions = [
                      `1. This quiz tests ${topicText} (${qCount} questions, ${tMarks} marks, ${mins} minutes).`,
                      `2. ${startRule}`,
                      `3. ${negRule}`,
                      '4. Submit your attempt before the timer expires; avoid leaving fullscreen or switching tabs.',
                    ].join('\n').slice(0, 1200);
                    setForm((current) => ({ ...current, instructions: generatedInstructions }));
                  }}
                  title="Auto-generate instructions based on topic, marks, duration, and quiz settings"
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-950 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-generate
                </button>
              </div>
            </div>
            <textarea
              id="quiz-editor-instructions"
              maxLength={1200}
              rows={4}
              value={form.instructions}
              onChange={(event) => setForm({ ...form, instructions: event.target.value })}
              placeholder="Pick a preset above, click Auto-generate, or enter custom exam instructions..."
              className={fieldClass}
            />
          </div>
        </section>

        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white">Audience</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Empty selections and Any / All mean all available values within the selected college.
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                1. College Audience Scope
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                Verified Institution
              </span>
            </div>
            <div className="text-base font-bold text-slate-900 dark:text-white">
              College: {adminCollegeName}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Your administrator account is registered with this college. You can create quizzes only for students belonging to your verified college.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              2. Department
              <select
                value={form.departments[0] || ''}
                disabled={(!form.college_id && !adminCollegeId) || optionsLoading}
                onChange={handleDepartmentChange}
                className={fieldClass}
              >
                <option value="">Any / All Departments</option>
                {uniqueDepartments(options.departments).map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              3. Year of Study
              <select
                value={form.years[0] || ''}
                disabled={(!form.college_id && !adminCollegeId) || optionsLoading}
                onChange={handleYearChange}
                className={fieldClass}
              >
                <option value="">Any / All Years</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {formatYearLabel(yr)}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              4. Division
              <select
                value={form.divisions[0] || ''}
                disabled={(!form.college_id && !adminCollegeId) || optionsLoading}
                onChange={handleDivisionChange}
                className={fieldClass}
              >
                <option value="">Any / All Divisions</option>
                {availableDivisions.map((div) => (
                  <option key={div} value={div}>
                    Division {div}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              5. Semester
              <select
                value={form.semesters[0] || ''}
                disabled={(!form.college_id && !adminCollegeId) || optionsLoading || !form.years[0]}
                onChange={handleSemesterChange}
                className={fieldClass}
              >
                <option value="">
                  {form.years[0] ? 'Any / All Semesters' : 'Select Year first'}
                </option>
                {availableSemesters.map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Active Audience Filter: </span>
            <span>{activeAudienceFilterText}</span>
          </div>

          {!optionsLoading && !options.departments.length && !options.divisions.length && (
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              No department or division catalog records are loaded for this college. These filters will remain optional until an authorized roster source populates the catalog.
            </p>
          )}
        </section>

        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white">Quiz configuration</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Configure the target question count and total marks. The final question set must add up to this total.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Input label="Attempt duration (minutes)" type="number" min="1" max="300" step="1" required value={form.attempt_duration_minutes} onChange={(event) => setForm({ ...form, attempt_duration_minutes: event.target.value })} />
            <Input label="Scheduled start (IST)" type="datetime-local" required value={form.scheduled_start_at} onChange={(event) => setForm({ ...form, scheduled_start_at: event.target.value })} helperText="Indian Standard Time (IST). Students may begin attempts from this time." />
            <Input label="Scheduled end (IST)" type="datetime-local" required value={form.scheduled_end_at} onChange={(event) => setForm({ ...form, scheduled_end_at: event.target.value })} helperText="Indian Standard Time (IST). New attempts close at this time; active attempts retain full duration." />
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Start mode
              <select value={form.start_mode} onChange={(event) => setForm({ ...form, start_mode: event.target.value as 'manual' | 'auto' })} className={fieldClass}>
                <option value="manual">Admin-controlled (Manual start)</option>
                <option value="auto">Automatic scheduled start (IST)</option>
              </select>
              <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">
                {form.start_mode === 'manual'
                  ? 'Quiz remains in waiting room until you click "Start Quiz". Reaching scheduled time will not start it.'
                  : 'Quiz starts automatically at scheduled start time (IST), even if your browser is closed.'}
              </span>
            </label>
            <Input
              label="Question count"
              type="number"
              min="1"
              max="200"
              step="1"
              required
              value={form.question_count}
              onChange={(event) => {
                const count = event.target.value;
                const marks = Number(form.marks_per_question);
                const total = Number(count) > 0 && marks > 0 ? String(Math.round(Number(count) * marks * 100) / 100) : form.total_marks;
                setForm({ ...form, question_count: count, total_marks: total });
              }}
            />
            <Input
              label="Marks per question"
              type="number"
              min="0.01"
              step="0.01"
              required
              value={form.marks_per_question}
              onChange={(event) => {
                const marks = event.target.value;
                const count = Number(form.question_count);
                const total = Number(marks) > 0 && count > 0 ? String(Math.round(count * Number(marks) * 100) / 100) : form.total_marks;
                setForm({ ...form, marks_per_question: marks, total_marks: total });
              }}
            />
            <Input
              label="Total marks"
              type="number"
              min="0.01"
              step="0.01"
              readOnly
              value={form.total_marks}
              className="bg-slate-50 dark:bg-slate-800"
              helperText="Automatically calculated from questions."
            />
            <label className="flex items-center gap-2 self-end rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={form.negative_marking} onChange={(event) => setForm({ ...form, negative_marking: event.target.checked, negative_marks: event.target.checked ? form.negative_marks : '0' })} className="h-4 w-4 accent-indigo-600" />
              Enable negative marking
            </label>
            <Input label="Negative marks per wrong answer" type="number" min="0" max={form.marks_per_question} step="0.01" disabled={!form.negative_marking} value={form.negative_marking ? form.negative_marks : '0'} onChange={(event) => setForm({ ...form, negative_marks: event.target.value })} />
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Result release
              <select value={form.result_release} onChange={(event) => setForm({ ...form, result_release: event.target.value as QuizFormState['result_release'] })} className={fieldClass}>
                <option value="after_submission">After each submission</option>
                <option value="after_quiz">After quiz completion</option>
                <option value="manual">Manual release</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Question feedback
              <select value={form.answer_feedback_release} onChange={(event) => setForm({ ...form, answer_feedback_release: event.target.value as QuizFormState['answer_feedback_release'] })} className={fieldClass}>
                <option value="after_attempt">After attempt results are released</option>
                <option value="immediate">Immediately after each answer</option>
              </select>
              <span className="mt-1 block font-normal text-slate-500 dark:text-slate-400">
                Correct answers and explanations are hidden until the attempt is submitted and its results are released, unless immediate feedback is selected.
              </span>
            </label>
            <label className="flex items-center gap-2 self-end rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={form.shuffle_options} onChange={(event) => setForm({ ...form, shuffle_options: event.target.checked })} className="h-4 w-4 accent-indigo-600" />
              Shuffle options
            </label>
            <Input
              label="Fullscreen reason deadline (seconds)"
              type="number"
              min="30"
              max="3600"
              step="1"
              required
              value={form.fullscreen_reason_deadline_seconds}
              onChange={(event) => setForm({ ...form, fullscreen_reason_deadline_seconds: event.target.value })}
              helperText="Time allowed (30–3600s, default 300s = 5 min) for a student to explain a fullscreen exit."
            />
          </div>
        </section>

        <div className="flex flex-wrap justify-between gap-3">
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setShowPreview(true)}>Preview quiz</Button>
            {savedDraft && <Button type="button" variant="secondary" disabled={busy} onClick={() => navigate(`/live-quiz-arena/admin/quizzes/${savedDraft.id}/questions`)}>Manage questions</Button>}
            {isEditing && <Button type="button" variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete draft</Button>}
          </div>
          <Button type="submit" isLoading={busy}>Save draft</Button>
        </div>
      </form>

      <Modal isOpen={showPreview} onClose={() => setShowPreview(false)} title="Quiz draft preview" description="Review the quiz details and configuration before continuing." maxWidth="lg">
        <div className="space-y-4 text-sm">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white">{form.title || 'Untitled quiz'}</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{form.subject || 'No subject selected'} · {getAudienceCollegeLabel()}</p>
            {form.description && <p className="mt-3 text-slate-600 dark:text-slate-300">{form.description}</p>}
            {form.instructions && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Instructions: {form.instructions}</p>}
          </div>
          <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-700 dark:bg-slate-800/60 dark:text-slate-200 sm:grid-cols-2">
            <p>Audience: {activeAudienceFilterText}</p>
            <p>{form.question_count || 0} questions · {form.total_marks || 0} total marks · {form.attempt_duration_minutes || 0} minutes per attempt</p>
            <p>Available {form.scheduled_start_at || 'not scheduled'} through {form.scheduled_end_at || 'not scheduled'} (local time)</p>
            <p>{form.negative_marking ? `Negative marking: ${form.negative_marks} per wrong answer` : 'No negative marking'}</p>
            <p>Result release: {form.result_release.replaceAll('_', ' ')} · One attempt per student</p>
            <p>Question order is randomized per attempt · Option shuffle: {form.shuffle_options ? 'On' : 'Off'}</p>
          </div>
          <p className="rounded-xl border border-dashed border-slate-300 p-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            Add and review question content in the separate question management workspace. An incomplete question set can remain a draft.
          </p>
          <div className="flex justify-end"><Button type="button" variant="outline" onClick={() => setShowPreview(false)}>Close preview</Button></div>
        </div>
      </Modal>

      <Modal isOpen={confirmDelete} onClose={() => !busy && setConfirmDelete(false)} title="Delete draft quiz?" description="This draft will be permanently deleted." maxWidth="sm">
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button type="button" variant="danger" isLoading={busy} onClick={() => void removeDraft()}>Delete draft</Button>
        </div>
      </Modal>
    </div>
  );
};