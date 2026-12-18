import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Archive, CalendarClock, Play, RotateCcw, Trash2 } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { YEAR_OPTIONS, getSemestersForYear } from '../constants/academic';
import { parseLiveQuizDraftInput } from '../../supabase/functions/_shared/liveQuizArenaContract';
import type { LiveQuizQuestionInput } from '../../supabase/functions/_shared/liveQuizArenaQuestions';
import { DEPARTMENT_CATALOG, filterDepartments } from '../constants/departments';
import {
  getLiveQuizAudienceOptions,
  getLiveQuizDraft,
  getLiveQuizQuestions,
  hostLiveQuiz,
  rehostLiveQuiz,
  saveLiveQuizDraft,
  saveLiveQuizQuestions,
  uniqueDepartments,
  type LiveQuizAudienceOptions,
  type LiveQuizDraftInput,
} from '../services/liveQuizArena/liveQuizArenaService';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { LiveQuizDeleteModal } from '../components/liveQuizArena/LiveQuizDeleteModal';
import {
  deleteLiveQuiz,
  listLiveQuizzes,
  listArchivedLiveQuizzes,
  restoreLiveQuiz,
  startLiveQuiz,
  subscribeToLiveQuizzes,
  type LiveQuizListItem,
} from '../services/liveQuizArena/liveQuizArenaService';
import { supabase } from '../lib/supabase';

type QuizListView = 'all' | 'host' | 'participants' | 'results' | 'reports' | 'archived';

interface LiveQuizArenaQuizListPageProps {
  view?: QuizListView;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function toLocalDateTimeInput(isoValue?: string): string {
  const baseDate = isoValue ? new Date(isoValue) : new Date(Date.now() + 15 * 60 * 1000);
  if (Number.isNaN(baseDate.getTime())) return '';
  const offsetMs = baseDate.getTimezoneOffset() * 60_000;
  return new Date(baseDate.getTime() - offsetMs).toISOString().slice(0, 16);
}

function fromLocalDateTimeInput(localValue: string): string {
  if (!localValue) return new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const parsed = new Date(localValue);
  return Number.isNaN(parsed.getTime()) ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : parsed.toISOString();
}

export const LiveQuizArenaQuizListPage: React.FC<LiveQuizArenaQuizListPageProps> = ({ view = 'all' }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [quizzes, setQuizzes] = useState<LiveQuizListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [startError, setStartError] = useState('');
  const [notice, setNotice] = useState('');

  // Delete / Archive Modal state
  const [quizToDelete, setQuizToDelete] = useState<LiveQuizListItem | null>(null);
  const [isPermanentOnlyModal, setIsPermanentOnlyModal] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Restore state
  const [restoringQuizId, setRestoringQuizId] = useState<string | null>(null);

  // Start state
  const [startingQuizId, setStartingQuizId] = useState<string | null>(null);

  // Rehost modal state
  const [rehostSourceQuiz, setRehostSourceQuiz] = useState<LiveQuizListItem | null>(null);
  const [rehostLoadingDraft, setRehostLoadingDraft] = useState(false);
  const [rehostSubmitting, setRehostSubmitting] = useState(false);
  const [rehostMode, setRehostMode] = useState<'merge' | 'new'>('new');
  const [rehostError, setRehostError] = useState('');
  const [rehostBaseDraft, setRehostBaseDraft] = useState<LiveQuizDraftInput | null>(null);
  const [rehostClonedQuestions, setRehostClonedQuestions] = useState<LiveQuizQuestionInput[]>([]);
  const [rehostStartAt, setRehostStartAt] = useState('');
  const [rehostEndAt, setRehostEndAt] = useState('');
  const [rehostDurationMinutes, setRehostDurationMinutes] = useState('30');
  const [rehostStartMode, setRehostStartMode] = useState<'manual' | 'auto'>('manual');
  const [rehostDepartment, setRehostDepartment] = useState('');
  const [rehostDeptQuery, setRehostDeptQuery] = useState('');
  const [rehostDeptDropdownOpen, setRehostDeptDropdownOpen] = useState(false);
  const [rehostYear, setRehostYear] = useState('');
  const [rehostDivision, setRehostDivision] = useState('');
  const [rehostSemester, setRehostSemester] = useState('');
  const [rehostOptions, setRehostOptions] = useState<LiveQuizAudienceOptions>({
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  });

  const visibleQuizzes = quizzes.filter((quiz) => {
    if (view === 'archived') return true;
    if (view === 'host') return quiz.status === 'hosted' || quiz.status === 'live';
    if (view === 'participants') return quiz.status !== 'draft';
    if (view === 'results' || view === 'reports') return quiz.status === 'completed';
    return true;
  });

  const viewTitle = {
    all: 'My Quizzes',
    host: 'Host Quiz',
    participants: 'Participants',
    results: 'Results & Rankings',
    reports: 'Reports',
    archived: 'Archived Quizzes',
  }[view];

  const viewDescription = {
    all: 'Manage your drafts and open a quiz hosting or results workspace.',
    host: 'Select a hosted or live quiz to manage its host controls and join code.',
    participants: 'Select a quiz to review participant identities, progress, and submission status.',
    results: 'Open completed quizzes to review rankings, answers, and result release.',
    reports: 'Open a completed quiz to export rank-sorted or USN-sorted reports.',
    archived: 'Historical quizzes preserved with complete student attempts, submitted answers, scores, and academic audit records.',
  }[view];

  useEffect(() => {
    const state = location.state as { notice?: unknown } | null;
    if (typeof state?.notice === 'string') setNotice(state.notice);
  }, [location.state]);

  const refresh = useCallback(async (options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      setLoading(true);
    }
    if (!silent) {
      setError('');
    }
    try {
      if (view === 'archived') {
        setQuizzes(await listArchivedLiveQuizzes());
      } else {
        setQuizzes(await listLiveQuizzes());
      }
    } catch (loadError) {
      if (!silent) {
        setError(loadError instanceof Error ? loadError.message : 'Quizzes could not be loaded.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [view]);

  useEffect(() => { void refresh(); }, [refresh]);

  // Realtime subscription to live_quizzes updates so status transitions are reflected immediately without flashing the list
  useEffect(() => {
    let active = true;
    const channel = subscribeToLiveQuizzes(() => {
      if (active) void refresh({ silent: true });
    });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [refresh]);

  // Reliable polling fallback to ensure status transitions are never missed if realtime disconnects
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh({ silent: true });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // Precise scheduled auto-start timer for upcoming hosted quizzes
  useEffect(() => {
    if (!quizzes.length) return;
    const timeouts: number[] = [];
    const now = Date.now();
    for (const quiz of quizzes) {
      if (quiz.status === 'hosted' && quiz.scheduled_start_at) {
        const startMs = Date.parse(quiz.scheduled_start_at);
        if (startMs > now) {
          const timeout = window.setTimeout(() => {
            void refresh();
          }, (startMs - now) + 150);
          timeouts.push(timeout);
        }
      }
    }
    return () => {
      timeouts.forEach((t) => window.clearTimeout(t));
    };
  }, [quizzes, refresh]);

  const handleRestoreQuiz = async (quiz: LiveQuizListItem) => {
    setRestoringQuizId(quiz.id);
    setError('');
    try {
      const result = await restoreLiveQuiz(quiz.id);
      setNotice(result.message || `Quiz "${quiz.title}" has been restored to "${result.status}".`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The quiz could not be restored.');
    } finally {
      setRestoringQuizId(null);
    }
  };

  const handleStartQuiz = async (quiz: LiveQuizListItem) => {
    setStartingQuizId(quiz.id);
    setStartError('');
    setError('');
    try {
      await startLiveQuiz(quiz.id);
      setNotice(`Quiz "${quiz.title}" has been started and is now LIVE for students.`);
      await refresh();
    } catch (startErr) {
      setStartError(startErr instanceof Error ? startErr.message : 'The quiz could not be started.');
    } finally {
      setStartingQuizId(null);
    }
  };

  const openRehostModal = async (quiz: LiveQuizListItem) => {
    setRehostSourceQuiz(quiz);
    setRehostError('');
    setRehostLoadingDraft(true);
    setRehostClonedQuestions([]);

    const nowMs = Date.now();
    const origStartMs = Date.parse(quiz.scheduled_start_at || '');
    const origEndMs = Date.parse(quiz.scheduled_end_at || '');
    const spanMs = (!Number.isNaN(origStartMs) && !Number.isNaN(origEndMs) && origEndMs > origStartMs)
      ? (origEndMs - origStartMs)
      : (2 * 60 * 60 * 1000);
    const fallbackStart = new Date(nowMs + 10 * 60 * 1000);
    const fallbackEnd = new Date(fallbackStart.getTime() + spanMs);
    const durationVal = Number(quiz.attempt_duration_minutes) > 0 ? Number(quiz.attempt_duration_minutes) : 30;
    const qCountVal = Number(quiz.question_count) > 0 ? Number(quiz.question_count) : 10;
    const totalMarksVal = Number(quiz.total_marks) > 0 ? Number(quiz.total_marks) : qCountVal;
    const marksPerQVal = qCountVal > 0 ? Math.max(0.25, Math.round((totalMarksVal / qCountVal) * 100) / 100) : 1;

    const basePayload: LiveQuizDraftInput = {
      college_id: quiz.college_id,
      title: quiz.title,
      description: '',
      subject: quiz.subject,
      instructions: '',
      audience: {
        colleges: quiz.college_id ? [quiz.college_id] : [],
        departments: [],
        years: [],
        branches: [],
        divisions: [],
        semesters: [],
      },
      attempt_duration_minutes: durationVal,
      scheduled_start_at: fallbackStart.toISOString(),
      scheduled_end_at: fallbackEnd.toISOString(),
      total_marks: Math.round(marksPerQVal * qCountVal * 100) / 100,
      question_count: qCountVal,
      marks_per_question: marksPerQVal,
      negative_marking: false,
      negative_marks: 0,
      result_release: 'after_quiz',
      answer_feedback_release: 'after_attempt',
      shuffle_options: false,
      start_mode: 'manual',
      fullscreen_reason_deadline_seconds: 300,
    };

    setRehostBaseDraft(basePayload);
    setRehostStartAt(toLocalDateTimeInput(fallbackStart.toISOString()));
    setRehostEndAt(toLocalDateTimeInput(fallbackEnd.toISOString()));
    setRehostDurationMinutes(String(durationVal));
    setRehostStartMode('manual');
    setRehostDepartment('');
    setRehostDeptQuery('');
    setRehostDeptDropdownOpen(false);
    setRehostYear('');
    setRehostDivision('');
    setRehostSemester('');

    try {
      const [audOptions, draftResult, sourceQuestions] = await Promise.all([
        getLiveQuizAudienceOptions(quiz.college_id).catch(() => ({
          departments: [],
          years: [],
          branches: [],
          divisions: [],
          semesters: [],
        })),
        quiz.status === 'draft'
          ? getLiveQuizDraft(quiz.id).catch(() => null)
          : Promise.resolve(null),
        getLiveQuizQuestions(quiz.id).catch(() => []),
      ]);

      setRehostOptions(audOptions);

      const mappedQuestions: LiveQuizQuestionInput[] = [];
      for (const q of sourceQuestions || []) {
        const qText = String(q.question_text || '').trim().slice(0, 2000);
        if (!qText) continue;

        let rawOpts: unknown = q.options;
        if (typeof rawOpts === 'string') {
          try { rawOpts = JSON.parse(rawOpts); } catch { rawOpts = []; }
        }
        const optArray = Array.isArray(rawOpts)
          ? rawOpts.map((opt) => String(opt ?? '').trim().slice(0, 500))
          : [];
        const uniqueLower = new Set(optArray.map((o) => o.toLowerCase()));
        if (
          optArray.length !== 4 ||
          optArray.some((o) => !o) ||
          uniqueLower.size !== 4
        ) {
          continue;
        }

        const rawCorrect = Number(q.correct_option);
        const safeCorrect = Number.isInteger(rawCorrect) && rawCorrect >= 0 && rawCorrect <= 3 ? rawCorrect : 0;
        const safeExplanation = String(q.explanation || '').trim().slice(0, 2000) || 'Answer key copied from completed quiz.';
        const rawMarks = Number(q.marks);
        const safeMarks = Number.isFinite(rawMarks) && rawMarks > 0
          ? Math.min(999999.99, Math.round(rawMarks * 100) / 100)
          : marksPerQVal;

        const rawDiff = String(q.difficulty || '').toLowerCase();
        const safeDifficulty: 'beginner' | 'intermediate' | 'advanced' =
          rawDiff === 'beginner' || rawDiff === 'easy'
            ? 'beginner'
            : rawDiff === 'advanced' || rawDiff === 'hard'
            ? 'advanced'
            : 'intermediate';

        mappedQuestions.push({
          question_text: qText,
          options: [optArray[0], optArray[1], optArray[2], optArray[3]],
          correct_option: safeCorrect,
          explanation: safeExplanation,
          marks: safeMarks,
          negative_marks: 0,
          difficulty: safeDifficulty,
          question_image_path: null,
        });
      }
      setRehostClonedQuestions(mappedQuestions);

      const effectiveQCount = mappedQuestions.length > 0 ? mappedQuestions.length : qCountVal;
      const effectiveTotalMarks = mappedQuestions.length > 0
        ? Math.round(mappedQuestions.reduce((sum, item) => sum + Number(item.marks || 0), 0) * 100) / 100
        : Math.round(marksPerQVal * effectiveQCount * 100) / 100;
      const effectiveMarksPerQ = mappedQuestions.length > 0
        ? (Number(mappedQuestions[0]?.marks) > 0 ? Number(mappedQuestions[0].marks) : Math.max(0.01, Math.round((effectiveTotalMarks / effectiveQCount) * 100) / 100))
        : marksPerQVal;

      let nextDraft: LiveQuizDraftInput = {
        ...basePayload,
        question_count: effectiveQCount,
        total_marks: effectiveTotalMarks > 0 ? effectiveTotalMarks : effectiveQCount,
        marks_per_question: effectiveMarksPerQ > 0 ? effectiveMarksPerQ : 1,
      };

      if (draftResult) {
        const { id: _ignoredId, ...restDraft } = draftResult;
        nextDraft = {
          ...nextDraft,
          ...restDraft,
          college_id: quiz.college_id,
          question_count: effectiveQCount,
          total_marks: effectiveTotalMarks > 0 ? effectiveTotalMarks : effectiveQCount,
          marks_per_question: effectiveMarksPerQ > 0 ? effectiveMarksPerQ : 1,
          audience: {
            ...nextDraft.audience,
            ...(restDraft.audience || {}),
            colleges: quiz.college_id ? [quiz.college_id] : [],
          },
        };
      }

      setRehostBaseDraft(nextDraft);
      setRehostDurationMinutes(String(nextDraft.attempt_duration_minutes || durationVal));
      setRehostStartMode(nextDraft.start_mode === 'auto' ? 'auto' : 'manual');
      const dStartMs = Date.parse(nextDraft.scheduled_start_at || '');
      const dEndMs = Date.parse(nextDraft.scheduled_end_at || '');
      if (!Number.isNaN(dStartMs) && !Number.isNaN(dEndMs) && dEndMs > dStartMs && dStartMs > nowMs) {
        setRehostStartAt(toLocalDateTimeInput(nextDraft.scheduled_start_at));
        setRehostEndAt(toLocalDateTimeInput(nextDraft.scheduled_end_at));
      }
      const initialDept = nextDraft.audience?.departments?.[0] || '';
      setRehostDepartment(initialDept);
      setRehostDeptQuery(initialDept);
      const initialYear = nextDraft.audience?.years?.[0] || '';
      setRehostYear(initialYear);
      setRehostDivision(nextDraft.audience?.divisions?.[0] || '');
      setRehostSemester(initialYear ? (nextDraft.audience?.semesters?.[0] || '') : '');
    } catch (loadErr) {
      setRehostError(loadErr instanceof Error ? loadErr.message : 'Could not load quiz details for rehosting.');
    } finally {
      setRehostLoadingDraft(false);
    }
  };
  const buildRehostDraftPayload = (): LiveQuizDraftInput | null => {
    if (!rehostBaseDraft || !rehostSourceQuiz) {
      setRehostError('Quiz configuration is not ready yet. Please close and reopen the Rehost modal.');
      return null;
    }

    const collegeId = String(rehostSourceQuiz.college_id || rehostBaseDraft.college_id || '').trim();
    if (!collegeId) {
      setRehostError('Missing college ID for this quiz. Cannot rehost.');
      return null;
    }

    const duration = Math.round(Number(rehostDurationMinutes));
    if (!Number.isFinite(duration) || duration < 1 || duration > 300) {
      setRehostError('Attempt duration must be a whole number between 1 and 300 minutes.');
      return null;
    }

    const startIso = fromLocalDateTimeInput(rehostStartAt);
    const endIso = fromLocalDateTimeInput(rehostEndAt);
    if (Number.isNaN(Date.parse(startIso)) || Number.isNaN(Date.parse(endIso))) {
      setRehostError('Please enter valid scheduled start and end dates/times.');
      return null;
    }
    if (Date.parse(endIso) <= Date.parse(startIso)) {
      setRehostError('Scheduled end time must be later than scheduled start time.');
      return null;
    }

    const qCount = Math.min(200, Math.max(1, Math.round(Number(rehostBaseDraft.question_count) || 10)));
    const rawTotal = Number(rehostBaseDraft.total_marks);
    const cleanTotal = Number.isFinite(rawTotal) && rawTotal > 0
      ? Math.round(rawTotal * 100) / 100
      : qCount;
    const rawMarksPerQ = Number(rehostBaseDraft.marks_per_question);
    const marksPerQ = Number.isFinite(rawMarksPerQ) && rawMarksPerQ > 0
      ? Math.round(rawMarksPerQ * 100) / 100
      : Math.max(0.01, Math.round((cleanTotal / qCount) * 100) / 100);

    const dedupNonEmpty = (vals: Array<string | undefined | null>) =>
      Array.from(
        new Map(
          vals
            .map((v) => String(v || '').trim())
            .filter(Boolean)
            .map((v) => [v.toLowerCase(), v])
        ).values()
      ).slice(0, 100);

    const candidate: LiveQuizDraftInput = {
      college_id: collegeId,
      title: String(rehostBaseDraft.title || rehostSourceQuiz.title || 'Rehosted Quiz').trim().slice(0, 160),
      description: String(rehostBaseDraft.description || '').trim().slice(0, 1200),
      subject: String(rehostBaseDraft.subject || rehostSourceQuiz.subject || 'General').trim().slice(0, 120),
      instructions: String(rehostBaseDraft.instructions || '').trim().slice(0, 1200),
      audience: {
        colleges: dedupNonEmpty([collegeId]),
        departments: dedupNonEmpty([rehostDepartment]),
        years: dedupNonEmpty([rehostYear]),
        branches: [],
        divisions: dedupNonEmpty([rehostDivision]),
        semesters: dedupNonEmpty([rehostYear && rehostSemester ? rehostSemester : '']),
      },
      attempt_duration_minutes: duration,
      scheduled_start_at: startIso,
      scheduled_end_at: endIso,
      total_marks: cleanTotal,
      question_count: qCount,
      marks_per_question: marksPerQ,
      negative_marking: false,
      negative_marks: 0,
      result_release: rehostBaseDraft.result_release || 'after_quiz',
      answer_feedback_release: rehostBaseDraft.answer_feedback_release || 'after_attempt',
      shuffle_options: Boolean(rehostBaseDraft.shuffle_options),
      start_mode: rehostStartMode,
      fullscreen_reason_deadline_seconds: Math.min(3600, Math.max(30, Math.round(Number(rehostBaseDraft.fullscreen_reason_deadline_seconds) || 300))),
    };

    const validated = parseLiveQuizDraftInput(candidate);
    if (!validated.ok) {
      const detail = validated.issue
        ? `${validated.error} (${validated.issue.field}: got "${String(validated.issue.actual_value)}")`
        : validated.error;
      setRehostError(detail);
      return null;
    }

    return validated.value;
  };
  const handleConfirmRehost = async (_andHostNow: boolean) => {
    setRehostError('');
    if (!rehostSourceQuiz) return;

    const duration = Math.round(Number(rehostDurationMinutes));
    if (!Number.isFinite(duration) || duration < 1 || duration > 300) {
      setRehostError('Attempt duration must be a whole number between 1 and 300 minutes.');
      return;
    }

    const startIso = fromLocalDateTimeInput(rehostStartAt);
    const endIso = fromLocalDateTimeInput(rehostEndAt);
    if (Number.isNaN(Date.parse(startIso)) || Number.isNaN(Date.parse(endIso))) {
      setRehostError('Please provide valid scheduled start and end dates/times.');
      return;
    }
    if (Date.parse(endIso) <= Date.parse(startIso)) {
      setRehostError('Scheduled end time must be later than scheduled start time.');
      return;
    }
    if (Date.parse(endIso) <= Date.now()) {
      setRehostError('Scheduled end time must be in the future before rehosting.');
      return;
    }

    setRehostSubmitting(true);
    try {
      const rehosted = await rehostLiveQuiz({
        quiz_id: rehostSourceQuiz.id,
        mode: rehostMode,
        attempt_duration_minutes: duration,
        scheduled_start_at: startIso,
        scheduled_end_at: endIso,
        start_mode: rehostStartMode,
        audience: {
          colleges: rehostSourceQuiz.college_id ? [rehostSourceQuiz.college_id] : [],
          departments: rehostDepartment ? [rehostDepartment] : [],
          years: rehostYear ? [rehostYear] : [],
          branches: [],
          divisions: rehostDivision ? [rehostDivision] : [],
          semesters: rehostYear && rehostSemester ? [rehostSemester] : [],
        },
      });
      setNotice(
        `Rehosted "${rehosted.quiz?.title || rehostSourceQuiz.title}" with the same questions for the updated schedule and cohort. Join Code: ${rehosted.join_code}`
      );
      setRehostSourceQuiz(null);
      await refresh();
    } catch (rehostErr) {
      setRehostError(rehostErr instanceof Error ? rehostErr.message : 'Failed to rehost quiz.');
    } finally {
      setRehostSubmitting(false);
    }
  };
  const confirmDelete = async (permanent: boolean) => {
    if (!quizToDelete) return;
    setDeleting(true);
    setError('');
    try {
      const result = await deleteLiveQuiz(quizToDelete.id, permanent);
      if (result.archived) {
        setNotice(result.message || `Quiz "${quizToDelete.title}" has student attempts and was safely archived to preserve academic records.`);
      } else if (result.cleanup_warning) {
        setNotice(result.cleanup_warning);
      } else {
        setNotice(result.message || `Quiz "${quizToDelete.title}" was permanently deleted.`);
      }
      setQuizToDelete(null);
      await refresh();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The quiz could not be deleted.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      {error && <Alert variant="error" title="Quiz management issue" onDismiss={() => setError('')}>{error}</Alert>}
      {startError && <Alert variant="error" title="Start Quiz issue" onDismiss={() => setStartError('')}>{startError}</Alert>}
      {notice && <Alert variant="info" title="Quiz update" onDismiss={() => setNotice('')}>{notice}</Alert>}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-100 p-5 dark:border-slate-800">
          <div>
            <h2 className="font-bold text-slate-900 dark:text-white">{viewTitle}</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{viewDescription}</p>
          </div>
          {view === 'archived' ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate('/live-quiz-arena/admin/quizzes')}
            >
              Back to active quizzes
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate('/live-quiz-arena/admin/archived')}
              leftIcon={<Archive className="h-4 w-4" />}
            >
              Archived quizzes
            </Button>
          )}
        </div>

        {loading ? (
          <p className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">Loading quizzes…</p>
        ) : visibleQuizzes.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-950/50 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-semibold">Quiz</th>
                  <th className="px-5 py-3 font-semibold">
                    {view === 'archived' ? 'Original Status' : 'Status'}
                  </th>
                  {view === 'archived' && (
                    <th className="px-5 py-3 font-semibold">Student Attempts</th>
                  )}
                  <th className="px-5 py-3 font-semibold">
                    {view === 'archived' ? 'Archived Date' : 'Updated'}
                  </th>
                  <th className="px-5 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visibleQuizzes.map((quiz) => (
                  <tr key={quiz.id}>
                    <td className="px-5 py-3">
                      <p className="font-semibold text-slate-900 dark:text-white">{quiz.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{quiz.subject}</p>
                    </td>
                    <td className="px-5 py-3 capitalize text-slate-600 dark:text-slate-300">
                      {view === 'archived' ? (quiz.pre_archive_status || 'completed') : quiz.status}
                    </td>
                    {view === 'archived' && (
                      <td className="px-5 py-3 text-slate-700 dark:text-slate-300">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {quiz.attempt_count ?? 0}
                        </span>{' '}
                        {(quiz.attempt_count ?? 0) === 1 ? 'attempt' : 'attempts'}
                      </td>
                    )}
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {formatDate(view === 'archived' ? (quiz.archived_at || quiz.updated_at) : quiz.updated_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {view === 'archived' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            isLoading={restoringQuizId === quiz.id}
                            onClick={() => void handleRestoreQuiz(quiz)}
                            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                          >
                            Restore
                          </Button>
                          {(quiz.attempt_count ?? 0) > 0 ? (
                            <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/results`}>
                              <Button type="button" size="sm" variant="outline">
                                View results
                              </Button>
                            </Link>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              onClick={() => {
                                setIsPermanentOnlyModal(true);
                                setQuizToDelete(quiz);
                              }}
                              leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      ) : view === 'results' || view === 'reports' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/results`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">
                            {view === 'reports' ? 'Open reports' : 'View results'}
                          </Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : view === 'participants' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/host`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">View participants</Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : view === 'host' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          {quiz.status === 'hosted' && (
                            <Button
                              type="button"
                              size="sm"
                              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-7 px-2.5"
                              isLoading={startingQuizId === quiz.id}
                              disabled={Boolean(startingQuizId)}
                              onClick={() => void handleStartQuiz(quiz)}
                              leftIcon={<Play className="h-3 w-3 fill-current" />}
                            >
                              Start Quiz
                            </Button>
                          )}
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/host`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Open host dashboard</Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : quiz.status === 'draft' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/edit`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Edit / preview</Link>
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/questions`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Manage questions</Link>
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/host`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Host quiz</Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : quiz.status === 'hosted' || quiz.status === 'live' ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          {quiz.status === 'hosted' ? (
                            <Button
                              type="button"
                              size="sm"
                              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-7 px-2.5"
                              isLoading={startingQuizId === quiz.id}
                              disabled={Boolean(startingQuizId)}
                              onClick={() => void handleStartQuiz(quiz)}
                              leftIcon={<Play className="h-3 w-3 fill-current" />}
                            >
                              Start Quiz
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                              Live Now
                            </span>
                          )}
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/host`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Hosting dashboard</Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/results`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">View results</Link>
                          <button
                            type="button"
                            title="Rehost Quiz (Timing & Audience)"
                            aria-label={`Rehost ${quiz.title} with updated timing and audience`}
                            onClick={() => void openRehostModal(quiz)}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                          >
                            <CalendarClock className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Delete / Archive Quiz"
                            aria-label={`Delete or archive ${quiz.title}`}
                            onClick={() => {
                              setIsPermanentOnlyModal(false);
                              setQuizToDelete(quiz);
                            }}
                            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {view === 'all'
              ? 'No quizzes created yet. Create your first quiz to get started.'
              : view === 'archived'
              ? 'No archived quizzes found. When quizzes with student attempts are deleted, they are safely archived here.'
              : `No ${view === 'host' ? 'hosted or live' : view === 'participants' ? 'participant' : 'completed'} quizzes are available.`}
          </p>
        )}
      </section>

      <LiveQuizDeleteModal
        isOpen={Boolean(quizToDelete)}
        quiz={quizToDelete}
        onClose={() => setQuizToDelete(null)}
        onConfirm={confirmDelete}
        isDeleting={deleting}
        isPermanentOnly={isPermanentOnlyModal}
      />

                  <Modal
        isOpen={Boolean(rehostSourceQuiz)}
        onClose={() => {
          if (!rehostSubmitting) setRehostSourceQuiz(null);
        }}
        title={`Rehost Quiz: ${rehostSourceQuiz?.title || ''}`}
        description="Update timings, start mode, and target student cohort (Department, Year, Division, Semester) without altering prior attempts."
      >
        {rehostLoadingDraft ? (
          <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">Loading quiz configuration...</p>
        ) : (
          <div className="space-y-4">
            {rehostError && (
              <Alert variant="error" title="Rehost error" onDismiss={() => setRehostError('')}>
                {rehostError}
              </Alert>
            )}

            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-3.5 space-y-2.5 dark:border-indigo-900/60 dark:bg-indigo-950/25">
              <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                How should results be handled?
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setRehostMode('new')}
                  className={`rounded-xl border p-3 text-left transition-all ${
                    rehostMode === 'new'
                      ? 'border-indigo-600 bg-white ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-slate-900'
                      : 'border-slate-200 bg-white/70 hover:bg-white dark:border-slate-800 dark:bg-slate-900/60'
                  }`}
                >
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    New Session (Separate Results)
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Keep the exact same questions, but create a fresh leaderboard and separate result report for this department/division.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setRehostMode('merge')}
                  className={`rounded-xl border p-3 text-left transition-all ${
                    rehostMode === 'merge'
                      ? 'border-indigo-600 bg-white ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-slate-900'
                      : 'border-slate-200 bg-white/70 hover:bg-white dark:border-slate-800 dark:bg-slate-900/60'
                  }`}
                >
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    Continue Same Quiz (Merge Results)
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Reopen this same quiz record for the new department/division and combine all scores into one unified leaderboard.
                  </p>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-950/40">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Schedule & Start Mode
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Scheduled Start
                  <input
                    type="datetime-local"
                    value={rehostStartAt}
                    onChange={(e) => setRehostStartAt(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Scheduled End
                  <input
                    type="datetime-local"
                    value={rehostEndAt}
                    onChange={(e) => setRehostEndAt(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Attempt Duration (mins)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={600}
                    value={rehostDurationMinutes}
                    onChange={(e) => setRehostDurationMinutes(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Start Mode
                  </label>
                  <select
                    value={rehostStartMode}
                    onChange={(e) => setRehostStartMode(e.target.value === 'auto' ? 'auto' : 'manual')}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="manual">Manual Start (Host clicks Start Quiz)</option>
                    <option value="auto">Automatic Start (Starts at Scheduled Start)</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-950/40">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Target Student Cohort
              </p>

              <div className="relative block text-xs font-semibold text-slate-700 dark:text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="rehost-dept-search">Department</label>
                  {(rehostDepartment || rehostDeptQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setRehostDepartment('');
                        setRehostDeptQuery('');
                        setRehostDeptDropdownOpen(true);
                      }}
                      className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      Clear (Any / All)
                    </button>
                  )}
                </div>
                <input
                  id="rehost-dept-search"
                  type="text"
                  value={rehostDeptQuery}
                  placeholder="Any / All Departments - click or type to search (e.g. COM, CSE)..."
                  onFocus={() => setRehostDeptDropdownOpen(true)}
                  onChange={(e) => {
                    const nextQuery = e.target.value;
                    setRehostDeptQuery(nextQuery);
                    setRehostDeptDropdownOpen(true);
                    if (!nextQuery.trim()) {
                      setRehostDepartment('');
                    }
                  }}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-normal text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                {rehostDeptDropdownOpen && (() => {
                  const trimmedQ = rehostDeptQuery.trim();
                  const collegeDepts = uniqueDepartments(rehostOptions.departments || []);
                  const catalogNames = DEPARTMENT_CATALOG.map((item) => item.name);
                  const allDepts = uniqueDepartments([
                    ...(rehostDepartment ? [rehostDepartment] : []),
                    ...collegeDepts,
                    ...catalogNames,
                  ]);

                  const isShowingSelectedExact = Boolean(rehostDepartment && trimmedQ === rehostDepartment);
                  let listToShow: string[] = [];
                  if (!trimmedQ || isShowingSelectedExact) {
                    listToShow = allDepts.slice(0, 5);
                  } else {
                    const lowerQ = trimmedQ.toLowerCase();
                    const catalogKeywordMatches = filterDepartments(trimmedQ).map((item) => item.name);
                    const startsWithMatches = allDepts.filter((dept) =>
                      dept.toLowerCase().startsWith(lowerQ)
                    );
                    const includesMatches = allDepts.filter(
                      (dept) => !dept.toLowerCase().startsWith(lowerQ) && dept.toLowerCase().includes(lowerQ)
                    );
                    listToShow = uniqueDepartments([
                      ...startsWithMatches,
                      ...includesMatches,
                      ...catalogKeywordMatches,
                    ]);
                  }

                  if (!listToShow.length) {
                    return (
                      <p className="mt-1.5 text-[11px] font-normal text-amber-600 dark:text-amber-400">
                        No departments match "{trimmedQ}". Clear search for Any / All Departments.
                      </p>
                    );
                  }

                  return (
                    <div className="mt-1.5 max-h-36 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:divide-slate-800">
                      {listToShow.map((dept) => {
                        const isSelected = rehostDepartment === dept;
                        return (
                          <button
                            key={dept}
                            type="button"
                            onClick={() => {
                              setRehostDepartment(dept);
                              setRehostDeptQuery(dept);
                              setRehostDeptDropdownOpen(false);
                            }}
                            className={`block w-full px-3 py-2 text-left text-xs transition-colors ${
                              isSelected
                                ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                                : 'font-normal text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800'
                            }`}
                          >
                            {dept}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Year of Study
                  <select
                    value={rehostYear}
                    onChange={(e) => {
                      const nextYr = e.target.value;
                      setRehostYear(nextYr);
                      if (!nextYr) {
                        setRehostSemester('');
                      } else {
                        const allowed = getSemestersForYear(nextYr);
                        if (!allowed.includes(rehostSemester)) {
                          setRehostSemester('');
                        }
                      }
                    }}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="">Any / All Years</option>
                    {(() => {
                      const yrList = Array.from(new Set([...YEAR_OPTIONS, ...(rehostOptions.years || [])]));
                      return yrList.map((yr) => (
                        <option key={yr} value={yr}>{yr}</option>
                      ));
                    })()}
                  </select>
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Division
                  <select
                    value={rehostDivision}
                    onChange={(e) => setRehostDivision(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="">Any / All Divisions</option>
                    {(() => {
                      const divList = Array.from(new Set(['A', 'B', 'C', 'D', ...(rehostOptions.divisions || []).filter(Boolean)])).sort();
                      return divList.map((div) => (
                        <option key={div} value={div}>{div}</option>
                      ));
                    })()}
                  </select>
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Semester
                  <select
                    value={rehostSemester}
                    disabled={!rehostYear}
                    onChange={(e) => setRehostSemester(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="">{rehostYear ? 'Any / All Semesters' : 'Select Year first'}</option>
                    {(() => {
                      const semList = rehostYear ? getSemestersForYear(rehostYear) : [];
                      return semList.map((sem) => (
                        <option key={sem} value={sem}>{sem}</option>
                      ));
                    })()}
                  </select>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={rehostSubmitting}
                onClick={() => setRehostSourceQuiz(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={rehostSubmitting || !rehostBaseDraft}
                isLoading={rehostSubmitting}
                onClick={() => void handleConfirmRehost(true)}
              >
                Rehost Quiz Now
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
