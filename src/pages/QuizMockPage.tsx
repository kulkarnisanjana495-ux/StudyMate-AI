import { useSearchParams } from 'react-router-dom';
import { APTITUDE_TOPIC_BY_ID } from '../data/aptitudeSyllabus';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { advanceAfterSuccessfulSave } from '../services/quizMock/navigation';
import { deleteQuizHistoryItem } from '../services/quizMock/historyDeletion';
import { getOrCreateSecurityIncident, isRestrictedExamShortcut, type SecurityIncident, type SecurityViolationType } from '../services/quizMock/secureExam';
import {
  createQuizMock, deleteQuizMockSession, getQuizMockHistory, getQuizMockSession,
  recordQuizMockViolation, saveMockResponse, savePracticeResponse, startQuizMock, submitQuizMock,
} from '../services/quizMock/quizMockService';
import type {
  QuizDifficulty, QuizMockPayload, QuizMockResponse, QuizMockResult,
  QuizMockSession, QuizQuestionType, QuizSessionType,
} from '../services/quizMock/quizMockService';
import { AlertCircle, ArrowLeft, BarChart3, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Flag, Loader2, Play, RotateCcw, ShieldCheck, Timer, Trash2, Trophy, XCircle } from 'lucide-react';

type Screen = 'home' | 'configure' | 'mock-ready' | 'attempt' | 'result' | 'history';
type ViolationDialog = { type: SecurityViolationType; count: number; max: number; remainingAttempts?: number; recordError?: boolean };

const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white';

export const QuizMockPage: React.FC<{ initialSection?: QuizSessionType }> = ({ initialSection }) => {
  const { user } = useAuth();
  const [params]=useSearchParams();
  const aptitude=APTITUDE_TOPIC_BY_ID.get(params.get('aptitude')||'');
  const [screen, setScreen] = useState<Screen>(aptitude?'configure':'home');
  const [section, setSection] = useState<QuizSessionType>(initialSection || 'practice');
  const [subject, setSubject] = useState(aptitude?.categoryName||'');
  const [testTitle, setTestTitle] = useState('');
  const [topic, setTopic] = useState(aptitude?.name||'');
  const [concept, setConcept] = useState('');
  const [instructions, setInstructions] = useState(aptitude
    ? 'Create placement aptitude questions exclusively on the selected topic in the selected category. Use relevant problem-solving scenarios and verified solutions. Exclude unrelated academic questions.'
    : '');
  const [difficulty, setDifficulty] = useState<QuizDifficulty>('intermediate');
  const [countChoice, setCountChoice] = useState('10');
  const [customCount, setCustomCount] = useState('');
  const [questionType, setQuestionType] = useState<QuizQuestionType>('mcq');
  const [duration, setDuration] = useState('60');
  const [marks, setMarks] = useState('1');
  const [negativeEnabled, setNegativeEnabled] = useState(false);
  const [negativeMarks, setNegativeMarks] = useState('0.25');
  const [payload, setPayload] = useState<QuizMockPayload | null>(null);
  const [history, setHistory] = useState<QuizMockSession[]>([]);
  const [result, setResult] = useState<QuizMockResult | null>(null);
  const [index, setIndex] = useState(0);
  const [draftAnswer, setDraftAnswer] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<QuizMockSession | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [mockSubmitting, setMockSubmitting] = useState(false);
  const [violationDialog, setViolationDialog] = useState<ViolationDialog | null>(null);
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false);
  const [securityEventSaving, setSecurityEventSaving] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const [fullscreenPrompt, setFullscreenPrompt] = useState(false);
  const [fullscreenExitRecorded, setFullscreenExitRecorded] = useState(false);
  const examContainerRef = useRef<HTMLDivElement>(null);
  const securityIncidentRef = useRef<SecurityIncident | null>(null);
  const failedSecurityIncidentRef = useRef<SecurityIncident | null>(null);
  const securityEventRequestRef = useRef(false);
  const enteredQuestionAt = useRef(Date.now());
  const submittedRef = useRef(false);
  const activeQuestion = payload?.questions[index];
  const responses = payload?.responses || [];
  const currentResponse = responses.find((response) => response.question_id === activeQuestion?.id);
  const isActiveMock = screen === 'attempt' && payload?.session.session_type === 'mock' && payload.session.status === 'in_progress';
  const securityEventFailed = violationDialog?.recordError === true;
  const securityEventPending = securityEventFailed || securityEventSaving;
  const examControlsLocked = isActiveMock && (fullscreenPrompt || securityEventPending);

  const refreshHistory = useCallback(async () => {
    if (!user) return;
    setLoadingHistory(true);
    try { setHistory(await getQuizMockHistory()); }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Quiz history could not be loaded.'); }
    finally { setLoadingHistory(false); }
  }, [user]);

  const loadHistory = !aptitude || screen==='home' || screen==='history';
  useEffect(() => { if (loadHistory) void refreshHistory(); }, [refreshHistory, loadHistory]);

  const updateResponse = (updated: QuizMockResponse) => {
    setPayload((current) => current ? {
      ...current,
      responses: [...(current.responses || []).filter((item) => item.question_id !== updated.question_id), updated],
    } : current);
  };

  const enterSession = async (sessionId: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await getQuizMockSession(sessionId);
      securityIncidentRef.current = null;
      failedSecurityIncidentRef.current = null;
      setViolationDialog(null);
      setSecurityDialogOpen(false);
      setFullscreenPrompt(false);
      setPayload(next);
      setResult(next.result || null);
      setIndex(0);
      setDraftAnswer(next.responses?.find((response) => response.question_id === next.questions[0]?.id)?.selected_answer ?? null);
      submittedRef.current = next.session.status === 'submitted' || next.session.status === 'timed_out';
      enteredQuestionAt.current = Date.now();
      if (next.session.status === 'submitted' || next.session.status === 'timed_out') setScreen('result');
      else if (next.session.session_type === 'mock' && next.session.status === 'ready') setScreen('mock-ready');
      else {
        setScreen('attempt');
        if (next.session.session_type === 'mock' && document.fullscreenElement !== examContainerRef.current) {
          setFullscreenExitRecorded(false);
          setFullscreenPrompt(true);
          setSecurityDialogOpen(true);
        }
      }
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : 'This quiz could not be opened.');
    } finally { setBusy(false); }
  };

  const generating = useRef(false);
  const generate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || generating.current) return;
    const questionCount = countChoice === 'custom' ? Number(customCount) : Number(countChoice);
    if (!Number.isInteger(questionCount) || questionCount < 5 || questionCount > 50) {
      setError('Choose between 5 and 50 questions.');
      return;
    }
    const marksValue = Number(marks);
    const negativeValue = Number(negativeMarks);
    const durationValue = Number(duration);
    if (!Number.isFinite(marksValue) || marksValue <= 0 || marksValue > 100 ||
        !Number.isFinite(negativeValue) || negativeValue < 0 || negativeValue > marksValue ||
        (section === 'mock' && (!Number.isInteger(durationValue) || durationValue < 1 || durationValue > 300))) {
      setError('Check the marks, negative marking, and test duration values.');
      return;
    }
    generating.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const generated = await createQuizMock({
        sessionType: section, title: testTitle, subject, topic, concept, additionalInstructions: instructions,
        difficulty, questionCount, questionType, durationMinutes: section === 'mock' ? durationValue : 0,
        marksPerQuestion: marksValue, negativeMarking: section === 'mock' && negativeEnabled,
        negativeMarks: section === 'mock' && negativeEnabled ? negativeValue : 0,
      });
      setPayload({ ...generated, responses: [] });
      setResult(null);
      setIndex(0);
      setDraftAnswer(null);
      enteredQuestionAt.current = Date.now();
      submittedRef.current = false;
      setScreen(section === 'mock' ? 'mock-ready' : 'attempt');
      await refreshHistory();
    } catch (generateError) {
      setError(generateError instanceof Error ? generateError.message : 'Questions could not be generated. Please retry.');
    } finally { generating.current = false; setBusy(false); }
  };

  const requestExamFullscreen = async (duringExam = false) => {
    const container = examContainerRef.current;
    if (document.fullscreenElement === container) return true;
    if (!container || !document.fullscreenEnabled || typeof container.requestFullscreen !== 'function') {
      setFullscreenError(duringExam
        ? 'Fullscreen is unavailable in this browser or browsing mode. Your test remains active; retry fullscreen or submit the test.'
        : 'Fullscreen is unavailable in this browser or browsing mode. Allow fullscreen for this site, then retry. Your timer has not started.');
      return false;
    }
    try {
      await container.requestFullscreen();
      if (document.fullscreenElement !== container) {
        setFullscreenError(duringExam
          ? 'Fullscreen was not granted. Your test remains active; allow the browser request and retry or submit the test.'
          : 'Fullscreen was not granted. Allow the browser request and retry. Your timer has not started.');
        return false;
      }
      setFullscreenError('');
      return true;
    } catch {
      setFullscreenError(duringExam
        ? 'The browser blocked fullscreen. Your test remains active; allow fullscreen for this site and retry or submit the test.'
        : 'The browser blocked fullscreen. Allow fullscreen for this site and retry. Your timer has not started.');
      return false;
    }
  };

  const startMock = async () => {
    if (!payload || payload.session.status !== 'ready') return;
    if (!await requestExamFullscreen()) return;
    setBusy(true);
    setError('');
    try {
      const started = await startQuizMock(payload.session.id);
      securityIncidentRef.current = null;
      failedSecurityIncidentRef.current = null;
      setViolationDialog(null);
      setSecurityDialogOpen(false);
      setFullscreenPrompt(false);
      setPayload({ ...started, responses: started.responses || [] });
      setIndex(0);
      enteredQuestionAt.current = Date.now();
      setScreen('attempt');
      const first = started.questions[0];
      if (first) {
        const state = await saveMockResponse({ sessionId: started.session.id, questionId: first.id, selectedAnswer: null, markedForReview: false, timeSpentDeltaSeconds: 0 });
        updateResponse(state.response);
      }
      await refreshHistory();
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'The mock test could not be started.');
    } finally { setBusy(false); }
  };

  const submit = useCallback(async (autoSubmitReason?: 'timeout' | 'violations') => {
    if ((failedSecurityIncidentRef.current || securityEventRequestRef.current) && !autoSubmitReason) {
      setError('Retry recording the pending security event before submitting this test.');
      return;
    }
    if (!payload || submittedRef.current || mockSubmitting) return;
    submittedRef.current = true;
    setMockSubmitting(true);
    setBusy(true);
    setError('');
    try {
      if (!autoSubmitReason && payload.session.session_type === 'mock' && activeQuestion) {
        await persistMockState(activeQuestion.id, currentResponse?.selected_answer ?? null, currentResponse?.marked_for_review ?? false);
      }
      const submission = await submitQuizMock(payload.session.id);
      const review = await getQuizMockSession(payload.session.id);
      setPayload(review);
      setResult(submission.result || review.result || null);
      setScreen('result');
      setConfirmSubmit(false);
      setViolationDialog(null);
      setSecurityDialogOpen(false);
      setFullscreenPrompt(false);
      setFullscreenExitRecorded(false);
      if (autoSubmitReason === 'violations') setNotice('The violation limit was reached. Your mock test was submitted and scored automatically.');
      else if (autoSubmitReason === 'timeout' || review.session.status === 'timed_out') setNotice('Time expired. Your test was submitted automatically.');
      else setNotice('Your answers were submitted and scored securely.');
      await refreshHistory();
    } catch (submitError) {
      submittedRef.current = false;
      setError(submitError instanceof Error ? submitError.message : 'The quiz could not be submitted.');
    } finally { setBusy(false); setMockSubmitting(false); }
  }, [payload, mockSubmitting, refreshHistory, activeQuestion, currentResponse]);

  const restoreServerFinalizedSession = useCallback(async (sessionId: string, message: string) => {
    const latest = await getQuizMockSession(sessionId);
    if (latest.session.status !== 'submitted' && latest.session.status !== 'timed_out') return false;
    submittedRef.current = true;
    setPayload(latest);
    setResult(latest.result || null);
    setScreen('result');
    setViolationDialog(null);
    setSecurityDialogOpen(false);
    setFullscreenPrompt(false);
    setFullscreenExitRecorded(false);
    failedSecurityIncidentRef.current = null;
    securityIncidentRef.current = null;
    setNotice(message);
    await refreshHistory();
    return true;
  }, [refreshHistory]);

  const recordSecurityViolation = useCallback(async (incident: SecurityIncident) => {
    if (!payload || securityEventRequestRef.current) return;
    const retrying = failedSecurityIncidentRef.current?.eventId === incident.eventId;
    securityEventRequestRef.current = true;
    setSecurityEventSaving(true);
    incident.recorded = true;
    try {
      const saved = await recordQuizMockViolation({
        sessionId: payload.session.id,
        eventId: incident.eventId,
        violationType: incident.type,
        questionNumber: incident.questionNumber,
      });
      setError('');
      failedSecurityIncidentRef.current = null;
      setPayload((current) => current ? {
        ...current,
        session: {
          ...current.session,
          violation_count: saved.violation_count,
          max_violations: saved.max_violations,
        },
      } : current);
      if (saved.auto_submitted || saved.violation_count >= saved.max_violations) {
        setViolationDialog(null);
        setSecurityDialogOpen(false);
        await submit('violations');
        return;
      }
      if (retrying) {
        setViolationDialog(null);
        setSecurityDialogOpen(false);
        setNotice(`Violation ${saved.violation_count} of ${saved.max_violations} recorded. You can continue after returning to fullscreen if required.`);
      } else {
        setViolationDialog({
          type: incident.type,
          count: saved.violation_count,
          max: saved.max_violations,
          remainingAttempts: saved.remaining_attempts,
        });
        setSecurityDialogOpen(true);
      }
    } catch (violationError) {
      try {
        if (await restoreServerFinalizedSession(payload.session.id, 'This mock test was submitted in another open exam tab.')) return;
      } catch (refreshError) {
        incident.recorded = false;
        failedSecurityIncidentRef.current = incident;
        setError(`${violationError instanceof Error ? violationError.message : 'The security event could not be recorded.'} The current exam status could not be refreshed: ${refreshError instanceof Error ? refreshError.message : 'Unknown error.'}`);
        setViolationDialog({
          type: incident.type,
          count: payload.session.violation_count || 0,
          max: payload.session.max_violations || 3,
          recordError: true,
        });
        setSecurityDialogOpen(true);
        return;
      }
      incident.recorded = false;
      failedSecurityIncidentRef.current = incident;
      setError(violationError instanceof Error ? violationError.message : 'The security event could not be recorded.');
      setViolationDialog({
        type: incident.type,
        count: payload.session.violation_count || 0,
        max: payload.session.max_violations || 3,
        recordError: true,
      });
      setSecurityDialogOpen(true);
    } finally {
      securityEventRequestRef.current = false;
      setSecurityEventSaving(false);
    }
  }, [payload, submit, restoreServerFinalizedSession, violationDialog]);

  useEffect(() => {
    if (!isActiveMock) return;
    const beginIncident = (type: SecurityViolationType, immediate = false) => {
      const incident = getOrCreateSecurityIncident(
        securityIncidentRef.current,
        type,
        index + 1,
        () => crypto.randomUUID(),
      );
      securityIncidentRef.current = incident;
      if (type === 'fullscreen_exit') {
        setFullscreenPrompt(true);
        setFullscreenExitRecorded(true);
        setSecurityDialogOpen(true);
      }
      if (incident.recorded) return;
      if (incident.timer !== undefined) window.clearTimeout(incident.timer);
      const selectedIncident = incident;
      const record = () => {
        selectedIncident.timer = undefined;
        if (selectedIncident.type === 'tab_switch' && !document.hidden && document.hasFocus()) {
          if (!selectedIncident.recorded) securityIncidentRef.current = null;
          return;
        }
        if (selectedIncident.type === 'fullscreen_exit' && document.fullscreenElement === examContainerRef.current) {
          if (!selectedIncident.recorded) securityIncidentRef.current = null;
          return;
        }
        void recordSecurityViolation(selectedIncident);
      };
      if (immediate) record();
      else incident.timer = window.setTimeout(record, 150);
    };
    const restoreFocus = () => {
      if (document.hidden || !document.hasFocus()) return;
      const incident = securityIncidentRef.current;
      if (incident?.type === 'tab_switch' && incident.recorded && document.fullscreenElement === examContainerRef.current) {
        securityIncidentRef.current = null;
      } else if (incident?.type === 'tab_switch' && !incident.recorded) {
        if (incident.timer !== undefined) window.clearTimeout(incident.timer);
        securityIncidentRef.current = null;
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) beginIncident('tab_switch', true);
      else restoreFocus();
    };
    const onBlur = () => beginIncident('tab_switch');
    const onFocus = () => restoreFocus();
    const onFullscreenChange = () => {
      if (submittedRef.current) return;
      if (document.fullscreenElement === examContainerRef.current) {
        setFullscreenPrompt(false);
        setFullscreenExitRecorded(false);
        setSecurityDialogOpen(false);
        securityIncidentRef.current = null;
        return;
      }
      beginIncident('fullscreen_exit');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isRestrictedExamShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('keydown', onKeyDown, true);
      const incident = securityIncidentRef.current;
      if (incident?.timer !== undefined) window.clearTimeout(incident.timer);
    };
  }, [isActiveMock, index, recordSecurityViolation]);

  useEffect(() => {
    const session = payload?.session;
    if (!session || session.session_type !== 'mock' || session.status !== 'in_progress' || !session.deadline_at) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((new Date(session.deadline_at!).getTime() - Date.now()) / 1000));
      setRemainingSeconds(left);
      if (left === 0 && !submittedRef.current) void submit('timeout');
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [payload?.session, submit]);

  useEffect(() => {
    if (screen !== 'attempt' || !payload || payload.session.session_type !== 'mock' || payload.session.status !== 'in_progress') return;
    const timer = window.setInterval(() => {
      if (!activeQuestion) return;
      void persistMockState(activeQuestion.id, currentResponse?.selected_answer ?? null, currentResponse?.marked_for_review ?? false, true);
    }, 15000);
    return () => window.clearInterval(timer);
  });

  const persistMockState = async (questionId: string, answer: number | null, marked: boolean, resetClock = true) => {
    if (!payload || examControlsLocked) return false;
    const previous = responses.find((item) => item.question_id === questionId);
    updateResponse({
      id: previous?.id || `pending-${questionId}`,
      session_id: payload.session.id,
      question_id: questionId,
      user_id: user?.id || '',
      selected_answer: answer,
      visited: true,
      marked_for_review: marked,
      time_spent_seconds: previous?.time_spent_seconds || 0,
      updated_at: previous?.updated_at || new Date().toISOString(),
    });
    const delta = Math.min(3600, Math.max(0, Math.floor((Date.now() - enteredQuestionAt.current) / 1000)));
    try {
      const saved = await saveMockResponse({ sessionId: payload.session.id, questionId, selectedAnswer: answer, markedForReview: marked, timeSpentDeltaSeconds: delta });
      updateResponse(saved.response);
      if (resetClock) enteredQuestionAt.current = Date.now();
      return true;
    } catch (saveError) {
      try {
        if (await restoreServerFinalizedSession(payload.session.id, 'This mock test was submitted in another open exam tab.')) return false;
      } catch (refreshError) {
        setError(`${saveError instanceof Error ? saveError.message : 'The mock test response could not be saved.'} The current exam status could not be refreshed: ${refreshError instanceof Error ? refreshError.message : 'Unknown error.'}`);
        return false;
      }
      setError(saveError instanceof Error ? saveError.message : 'The mock test response could not be saved.');
      return false;
    }
  };

  const visitQuestion = async (nextIndex: number) => {
    if (!payload || examControlsLocked || nextIndex < 0 || nextIndex >= payload.questions.length) return false;
    if (payload.session.session_type === 'mock') {
      if (activeQuestion && !await persistMockState(activeQuestion.id, currentResponse?.selected_answer ?? null, currentResponse?.marked_for_review ?? false)) return false;
      const next = payload.questions[nextIndex];
      const current = payload.responses?.find((item) => item.question_id === next.id);
      if (!current?.visited && !await persistMockState(next.id, current?.selected_answer ?? null, current?.marked_for_review ?? false, false)) return false;
    }
    setIndex(nextIndex);
    if (payload.session.session_type === 'practice') {
      setDraftAnswer(payload.responses?.find((item) => item.question_id === payload.questions[nextIndex].id)?.selected_answer ?? null);
    }
    enteredQuestionAt.current = Date.now();
    return true;
  };

  const savePracticeSelection = async (answer: number | null) => {
    if (!payload || !activeQuestion || busy) return false;
    setDraftAnswer(answer);
    setBusy(true);
    setError('');
    try {
      const delta = Math.min(3600, Math.max(0, Math.floor((Date.now() - enteredQuestionAt.current) / 1000)));
      const saved = await savePracticeResponse(payload.session.id, activeQuestion.id, answer, delta);
      updateResponse(saved.response);
      setDraftAnswer(answer);
      enteredQuestionAt.current = Date.now();
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Your response could not be saved.');
      return false;
    } finally { setBusy(false); }
  };

  const saveAndNext = async () => {
    if (!payload || index >= payload.questions.length - 1 || busy) return;
    const nextIndex = index + 1;
    if (payload.session.session_type === 'practice') {
      await advanceAfterSuccessfulSave(
        () => savePracticeSelection(draftAnswer),
        () => visitQuestion(nextIndex),
      );
      return;
    }
    await visitQuestion(nextIndex);
  };

  const openHistorySession = async (item: QuizMockSession) => {
    await enterSession(item.id);
  };

  const requestDeleteSession = (session: QuizMockSession) => {
    setError('');
    setNotice('');
    setDeleteTarget(session);
  };

  const confirmDeleteSession = async () => {
    if (!deleteTarget || deletingSessionId) return;
    const session = deleteTarget;
    setDeletingSessionId(session.id);
    setError('');
    try {
      await deleteQuizHistoryItem(
        session.id,
        true,
        deleteQuizMockSession,
        (deletedId) => setHistory((current) => current.filter((item) => item.id !== deletedId)),
        refreshHistory,
      );
      setDeleteTarget(null);
      setNotice('Quiz deleted successfully.');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'This quiz could not be deleted. Please retry.');
    } finally {
      setDeletingSessionId(null);
    }
  };

  const cancelDeleteSession = () => {
    if (deletingSessionId) return;
    if (deleteTarget) void deleteQuizHistoryItem(deleteTarget.id, false, deleteQuizMockSession, () => {}, refreshHistory);
    setDeleteTarget(null);
  };

  const practiceAnswered = responses.filter((response) => response.selected_answer !== null).length;
  const formattedTime = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const answerKeys = payload?.answer_keys || [];
  const keyByQuestion = useMemo(() => new Map(answerKeys.map((key) => [key.question_id, key])), [answerKeys]);
  const resultRows = useMemo(() => payload?.questions.map((question) => ({
    question,
    response: responses.find((response) => response.question_id === question.id),
    key: keyByQuestion.get(question.id),
  })) || [], [payload?.questions, responses, keyByQuestion]);

  const resetFlow = () => {
    setPayload(null); setResult(null); setError(''); setNotice(''); setIndex(0); setScreen('home');
    setSubject(''); setTopic(''); setConcept(''); setInstructions(''); setCountChoice('10'); setCustomCount('');
    setTestTitle('');
    setDuration('60'); setQuestionType('mcq'); setNegativeEnabled(false); setNegativeMarks('0.25'); setMarks('1');
  };

  return (
    <div
      ref={examContainerRef}
      className="mx-auto max-w-7xl space-y-5"
      onCopy={(event) => { if (isActiveMock) event.preventDefault(); }}
      onCut={(event) => { if (isActiveMock) event.preventDefault(); }}
      onPaste={(event) => { if (isActiveMock) event.preventDefault(); }}
      onContextMenu={(event) => { if (isActiveMock) event.preventDefault(); }}
    >
      <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div><div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400"><BarChart3 className="h-4 w-4" /> Practice and exam simulation</div><h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Quiz &amp; Mock Test</h1><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Create focused quizzes or sit timed exams with secure scoring and review.</p></div>
        <div className="flex flex-wrap gap-2">{!isActiveMock && <Button type="button" size="sm" variant="outline" onClick={() => { void refreshHistory(); setScreen('history'); }}>Quiz history</Button>}{screen !== 'home' && !isActiveMock && <Button type="button" size="sm" variant="outline" onClick={resetFlow}>Dashboard</Button>}</div>
      </header>
      {error && <Alert variant="error" title="Quiz & Mock Test issue" onDismiss={() => setError('')}>{error}</Alert>}
      {notice && <Alert variant="success" title="Updated" onDismiss={() => setNotice('')}>{notice}</Alert>}
      {isActiveMock && (securityEventPending || fullscreenPrompt) && <Alert variant={securityEventFailed ? 'error' : 'warning'} title={securityEventSaving ? 'Recording security event' : securityEventFailed ? 'Security event is pending' : 'Return to fullscreen'}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>{securityEventSaving ? 'The event is being recorded. Answer changes and navigation are paused until the server confirms it.' : securityEventFailed ? 'The event is not confirmed. Retry recording before continuing; it will remain pending if this message is closed.' : 'The exam window is not in fullscreen. Return to fullscreen to resume the test.'}</p>
          <div className="flex flex-wrap gap-2">
            {securityEventPending && <Button type="button" size="sm" isLoading={securityEventSaving} disabled={securityEventSaving} onClick={() => {
              const incident = failedSecurityIncidentRef.current || securityIncidentRef.current;
              if (incident) void recordSecurityViolation(incident);
            }}>Retry recording</Button>}
            {fullscreenPrompt && !securityEventPending && <Button type="button" size="sm" onClick={() => {
              void requestExamFullscreen(true).then((entered) => {
                if (entered) {
                  setFullscreenPrompt(false);
                  setFullscreenExitRecorded(false);
                  setViolationDialog(null);
                  setSecurityDialogOpen(false);
                  securityIncidentRef.current = null;
                }
              });
            }}>Return to fullscreen</Button>}
            {fullscreenPrompt && !securityEventPending && <Button type="button" size="sm" variant="outline" onClick={() => void submit()}>Submit test</Button>}
          </div>
        </div>
      </Alert>}

      {screen === 'home' && <>
        <section className="grid gap-4 md:grid-cols-2">
          <button type="button" onClick={() => { setSection('practice'); setScreen('configure'); }} className="group rounded-2xl border border-slate-200 bg-white p-6 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-700"><div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"><CheckCircle2 className="h-6 w-6" /></div><h2 className="text-lg font-bold text-slate-900 group-hover:text-indigo-600 dark:text-white">Topic-wise AI Quiz</h2><p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">Practice a subject, topic, or specific concept. Review explanations and results after you finish the quiz.</p><span className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-indigo-600 dark:text-indigo-400">Create a practice quiz <ChevronRight className="h-4 w-4" /></span></button>
          <button type="button" onClick={() => { setSection('mock'); setScreen('configure'); }} className="group rounded-2xl border border-slate-200 bg-white p-6 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-violet-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-violet-700"><div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-400"><Timer className="h-6 w-6" /></div><h2 className="text-lg font-bold text-slate-900 group-hover:text-violet-600 dark:text-white">Mock Test / Exam Simulation</h2><p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">Take a timed exam with a question palette, review flags, optional negative marking, and a detailed result.</p><span className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-violet-600 dark:text-violet-400">Configure a mock test <ChevronRight className="h-4 w-4" /></span></button>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><div className="mb-4 flex items-center justify-between"><div><h2 className="font-bold text-slate-900 dark:text-white">Recent quiz history</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Your saved sessions and results.</p></div><button type="button" onClick={() => setScreen('history')} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">View all</button></div>{history.length ? <HistoryList sessions={history.slice(0, 5)} onOpen={openHistorySession} onDelete={requestDeleteSession} deletingSessionId={deletingSessionId} /> : <EmptyHistory loading={loadingHistory} />}</section>
      </>}

      {screen === 'configure' && <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-5 flex items-center gap-3"><button type="button" aria-label="Back to Quiz & Mock Test" onClick={() => setScreen('home')} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><ArrowLeft className="h-4 w-4" /></button><div><h2 className="text-lg font-bold text-slate-900 dark:text-white">{section === 'practice' ? 'Configure topic quiz' : 'Configure mock test'}</h2><p className="text-xs text-slate-500 dark:text-slate-400">Questions are generated for this attempt and saved to your account.</p></div></div>
        <form onSubmit={(event) => void generate(event)} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2"><Input label="Subject" required maxLength={120} placeholder="e.g. Data Structures" value={subject} onChange={(event) => setSubject(event.target.value)} /><Input label="Topic or topics" required maxLength={200} placeholder="e.g. Binary Search Trees, AVL Trees" value={topic} onChange={(event) => setTopic(event.target.value)} /><Input label="Specific concept" maxLength={250} placeholder="e.g. Insertion and deletion" value={concept} onChange={(event) => setConcept(event.target.value)} /><label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Difficulty<select value={difficulty} onChange={(event) => setDifficulty(event.target.value as QuizDifficulty)} className={inputClass + ' mt-1.5 capitalize'}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label></div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Additional instructions <span className="font-normal text-slate-400">(optional)</span><textarea maxLength={1200} rows={2} value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="Emphasize common exam mistakes, formulas, or a subtopic" className={inputClass + ' mt-1.5 resize-y'} /></label>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"><label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Number of questions<select value={countChoice} onChange={(event) => setCountChoice(event.target.value)} className={inputClass + ' mt-1.5'}>{[5, 10, 15, 20].map((value) => <option key={value} value={value}>{value} questions</option>)}<option value="custom">Custom (5–50)</option></select></label>{countChoice === 'custom' && <Input label="Custom question count" type="number" min="5" max="50" step="1" required value={customCount} onChange={(event) => setCustomCount(event.target.value)} />}<label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Question types<select value={questionType} onChange={(event) => setQuestionType(event.target.value as QuizQuestionType)} className={inputClass + ' mt-1.5'}><option value="mcq">Multiple Choice</option><option value="true_false">True / False</option><option value="mixed">Mixed</option></select></label><Input label="Marks per question" type="number" required min="0.25" max="100" step="0.25" value={marks} onChange={(event) => setMarks(event.target.value)} />
            {section === 'mock' && <><Input label="Test title" maxLength={160} placeholder="Optional title" value={testTitle} onChange={(event) => setTestTitle(event.target.value)} helperText="Defaults to subject and topic." /><Input label="Duration (minutes)" type="number" required min="1" max="300" step="1" value={duration} onChange={(event) => setDuration(event.target.value)} /><label className="flex items-center gap-2 self-end rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"><input type="checkbox" checked={negativeEnabled} onChange={(event) => setNegativeEnabled(event.target.checked)} className="h-4 w-4 accent-indigo-600" /> Enable negative marking</label>{negativeEnabled && <Input label="Penalty per wrong answer" type="number" min="0" max={marks} step="0.25" value={negativeMarks} onChange={(event) => setNegativeMarks(event.target.value)} />}</>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800"><p className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400"><ShieldCheck className="h-4 w-4 text-emerald-500" />Answer keys stay server-side until final submission.</p><Button type="submit" isLoading={busy} leftIcon={<CheckCircle2 className="h-4 w-4" />}>{section === 'practice' ? 'Generate practice quiz' : 'Generate and review test'}</Button></div>
        </form>
      </section>}

      {screen === 'mock-ready' && payload && <section className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 sm:p-8 dark:border-slate-800 dark:bg-slate-900"><div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400"><Timer className="h-6 w-6" /></div><p className="text-xs font-bold uppercase tracking-wide text-violet-600 dark:text-violet-400">Ready to start</p><h2 className="mt-1 text-xl font-bold text-slate-900 dark:text-white">{payload.session.title}</h2><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{payload.session.subject} · {payload.session.topic}</p><div className="my-6 grid grid-cols-2 gap-3 sm:grid-cols-4">{[[payload.questions.length, 'Questions'], [payload.session.config.duration_minutes + ' min', 'Duration'], [payload.session.difficulty, 'Difficulty'], [payload.session.config.marks_per_question + ' marks', 'Per question']].map(([value, label]) => <div key={label} className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60"><p className="text-sm font-bold capitalize text-slate-900 dark:text-white">{value}</p><p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{label}</p></div>)}</div><Alert variant="warning" title="Before you begin">The countdown starts when you start the test. Your answers save as you work, and refreshing will not reset the timer or violation count. Starting requests fullscreen; leaving the exam window or exiting fullscreen is recorded. Reaching the configured violation limit submits and scores the test automatically. Browser checks are deterrents, not a complete lockdown: another device, other applications, photographs, some OS shortcuts and previously opened developer tools cannot be prevented.</Alert><p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Select Start exam to enter fullscreen. If the browser blocks it, the timer will not start and you can retry.</p><div className="mt-5 flex justify-between"><Button type="button" variant="outline" onClick={resetFlow}>Cancel</Button><Button type="button" isLoading={busy} onClick={() => void startMock()} leftIcon={<Play className="h-4 w-4" />}>Start exam</Button></div></section>}

      {screen === 'attempt' && payload && activeQuestion && <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><div><p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">{payload.session.session_type === 'mock' ? 'Mock exam' : 'Topic practice'} · {payload.session.subject}</p><h2 className="mt-1 text-base font-bold text-slate-900 dark:text-white">{payload.session.title}</h2><p className="mt-1 text-xs capitalize text-slate-500 dark:text-slate-400">{payload.session.topic} · {payload.session.difficulty}</p></div><div className="flex items-center gap-3">{payload.session.session_type === 'mock' && <span className={'flex items-center gap-2 rounded-xl px-3 py-2 font-mono text-sm font-bold ' + (remainingSeconds < 300 ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100')}><Clock3 className="h-4 w-4" />{formattedTime(remainingSeconds)}</span>}<span className="rounded-xl bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">{payload.session.session_type === 'practice' ? `${practiceAnswered} / ${payload.questions.length} answered` : `${responses.filter((item) => item.selected_answer !== null).length} answered`}</span></div></div>
        {payload.session.session_type === 'mock' && remainingSeconds <= 300 && remainingSeconds > 0 && <Alert variant="warning" title="Time is running short">Your test will submit automatically when the countdown reaches zero.</Alert>}
        {payload.session.session_type === 'mock' && <p className="text-xs text-slate-500 dark:text-slate-400" role="status">Security warnings: {payload.session.violation_count || 0} / {payload.session.max_violations || 3}. At the limit, the test is submitted automatically.</p>}
        <div className={payload.session.session_type === 'mock' ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]' : 'mx-auto max-w-3xl'}>
          <article className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900"><div className="mb-4 flex items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Question {index + 1} of {payload.questions.length}</span><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{activeQuestion.marks} mark{activeQuestion.marks === 1 ? '' : 's'} · {activeQuestion.question_type === 'mcq' ? 'MCQ' : 'True / False'}</span></div><div className="mb-5 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${((index + 1) / payload.questions.length) * 100}%` }} /></div><h3 className="text-base font-semibold leading-relaxed text-slate-900 dark:text-white">{activeQuestion.question_text}</h3><div className="mt-5 space-y-2">{activeQuestion.options.map((option, optionIndex) => {
            const selected = payload.session.session_type === 'practice' ? draftAnswer === optionIndex : currentResponse?.selected_answer === optionIndex;
            const style = selected
              ? 'border-indigo-400 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-200'
              : 'border-slate-200 hover:border-indigo-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60';
            return <button key={`${activeQuestion.id}-${optionIndex}`} type="button" disabled={busy || examControlsLocked || payload.session.session_type === 'mock' && (payload.session.status !== 'in_progress' || remainingSeconds <= 0)} onClick={() => payload.session.session_type === 'practice' ? void savePracticeSelection(optionIndex) : void persistMockState(activeQuestion.id, optionIndex, currentResponse?.marked_for_review || false)} className={'flex w-full items-center gap-3 rounded-xl border p-3.5 text-left text-sm transition ' + style}><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xs font-bold dark:bg-slate-800">{activeQuestion.question_type === 'true_false' ? option : String.fromCharCode(65 + optionIndex)}</span><span className="flex-1">{activeQuestion.question_type === 'true_false' ? '' : option}</span></button>;
          })}</div>

          {payload.session.status === 'submitted' || payload.session.status === 'timed_out' ? <p className="mt-4 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Submitted answer: {currentResponse?.selected_answer === null || currentResponse?.selected_answer === undefined ? 'Unanswered' : activeQuestion.options[currentResponse.selected_answer]}</p> : null}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-2"><Button type="button" size="sm" variant="outline" disabled={index === 0 || busy || examControlsLocked} onClick={() => void visitQuestion(index - 1)} leftIcon={<ChevronLeft className="h-4 w-4" />}>Previous</Button><div className="flex flex-wrap gap-2">{payload.session.session_type === 'practice' && currentResponse?.selected_answer !== null && currentResponse?.selected_answer !== undefined && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void savePracticeSelection(null)} leftIcon={<RotateCcw className="h-4 w-4" />}>Clear response</Button>}{payload.session.session_type === 'mock' && <><Button type="button" size="sm" variant={currentResponse?.marked_for_review ? 'secondary' : 'outline'} disabled={busy || examControlsLocked} onClick={() => void persistMockState(activeQuestion.id, currentResponse?.selected_answer ?? null, !currentResponse?.marked_for_review)} leftIcon={<Flag className="h-4 w-4" />}>{currentResponse?.marked_for_review ? 'Marked for review' : 'Mark for review'}</Button><Button type="button" size="sm" variant="outline" disabled={busy || examControlsLocked || currentResponse?.selected_answer === null || currentResponse?.selected_answer === undefined} onClick={() => void persistMockState(activeQuestion.id, null, currentResponse?.marked_for_review || false)} leftIcon={<RotateCcw className="h-4 w-4" />}>Clear response</Button></>}{index < payload.questions.length - 1 ? <Button type="button" size="sm" disabled={busy || examControlsLocked} onClick={() => void saveAndNext()}>Save &amp; Next <ChevronRight className="ml-1 h-4 w-4" /></Button> : payload.session.session_type === 'practice' ? <Button type="button" size="sm" disabled={busy} onClick={() => setConfirmSubmit(true)}>Finish quiz</Button> : <Button type="button" size="sm" disabled={busy || examControlsLocked} onClick={() => setConfirmSubmit(true)}>Submit test</Button>}</div></div>
          </article>
          {payload.session.session_type === 'mock' && <aside className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">Question palette</h3><div className="grid grid-cols-5 gap-2">{payload.questions.map((question, questionIndex) => {
            const response = responses.find((item) => item.question_id === question.id);
            const answered = response?.selected_answer !== null && response?.selected_answer !== undefined;
            const marked = response?.marked_for_review;
            const paletteClass = questionIndex === index ? 'ring-2 ring-indigo-500 ring-offset-2 dark:ring-offset-slate-900' : '';
            const statusClass = answered && marked ? 'bg-violet-600 text-white' : marked ? 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200' : answered ? 'bg-emerald-600 text-white' : response?.visited ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
            return <button key={question.id} type="button" disabled={examControlsLocked} onClick={() => void visitQuestion(questionIndex)} aria-label={`Question ${questionIndex + 1}${answered ? ', answered' : response?.visited ? ', not answered' : ', not visited'}${marked ? ', marked for review' : ''}`} className={`relative h-9 rounded-lg text-xs font-bold ${statusClass} ${paletteClass}`}>{questionIndex + 1}{marked && <Flag className="absolute -right-1 -top-1 h-3 w-3 text-violet-700 dark:text-violet-300" />}</button>;
          })}</div><div className="mt-4 grid grid-cols-2 gap-2 text-[10px] text-slate-500 dark:text-slate-400"><span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded bg-emerald-600" />Answered</span><span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded bg-rose-200" />Not answered</span><span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded bg-slate-200" />Not visited</span><span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded bg-violet-600" />Review</span></div><Button type="button" className="mt-5 w-full" variant="danger" disabled={busy || examControlsLocked || payload.session.status !== 'in_progress'} onClick={() => setConfirmSubmit(true)}>Submit test</Button></aside>}
        </div>
      </section>}

      {screen === 'result' && payload && result && <section className="space-y-4"><div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">{payload.session.session_type === 'mock' ? 'Mock test result' : 'Practice quiz result'}</p><h2 className="mt-1 text-xl font-bold text-slate-900 dark:text-white">{payload.session.title}</h2><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{payload.session.subject} · {payload.session.topic} · {payload.session.difficulty}</p></div><div className="flex items-center gap-2 rounded-xl bg-indigo-50 px-4 py-3 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"><Trophy className="h-5 w-5" /><div><p className="text-lg font-extrabold">{result.marks_obtained} / {result.total_marks}</p><p className="text-[11px]">{result.percentage}%</p></div></div></div><div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">{[[result.total_questions, 'Total'], [result.attempted, 'Attempted'], [result.correct, 'Correct'], [result.incorrect, 'Incorrect'], [result.unanswered, 'Unanswered'], [result.accuracy + '%', 'Accuracy'], [result.negative_marks, 'Negative marks'], [formattedTime(result.time_taken_seconds), 'Time taken']].map(([value, label]) => <div key={label} className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60"><p className="text-base font-bold text-slate-900 dark:text-white">{value}</p><p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{label}</p></div>)}</div></div>
        <div className="grid gap-4 lg:grid-cols-3"><section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><h3 className="mb-4 font-bold text-slate-900 dark:text-white">Correct vs incorrect</h3><div className="flex h-4 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="bg-emerald-500" style={{ width: `${result.total_questions ? result.correct / result.total_questions * 100 : 0}%` }} /><div className="bg-rose-500" style={{ width: `${result.total_questions ? result.incorrect / result.total_questions * 100 : 0}%` }} /></div><div className="mt-3 flex justify-between text-xs"><span className="text-emerald-700 dark:text-emerald-400">{result.correct} correct</span><span className="text-rose-700 dark:text-rose-400">{result.incorrect} incorrect</span><span className="text-slate-500 dark:text-slate-400">{result.unanswered} blank</span></div></section><section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><h3 className="mb-4 font-bold text-slate-900 dark:text-white">Topic performance</h3>{result.topic_performance.map((item) => <PerformanceBar key={item.topic} label={item.topic} value={item.correct} total={item.total} />)}</section><section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><h3 className="mb-4 font-bold text-slate-900 dark:text-white">Difficulty performance</h3>{result.difficulty_performance.map((item) => <PerformanceBar key={item.difficulty} label={item.difficulty} value={item.correct} total={item.total} />)}</section></div>
        <section className="space-y-3"><h3 className="font-bold text-slate-900 dark:text-white">Answer review</h3>{resultRows.map(({ question, response, key }) => <article key={question.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><div className="flex items-start justify-between gap-2"><p className="text-sm font-semibold text-slate-900 dark:text-white">{question.position + 1}. {question.question_text}</p>{response?.selected_answer === null || response?.selected_answer === undefined ? <AlertCircle className="h-5 w-5 shrink-0 text-amber-500" /> : key?.is_correct ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" /> : <XCircle className="h-5 w-5 shrink-0 text-rose-600" />}</div><p className="mt-2 text-xs text-slate-600 dark:text-slate-300">Your answer: {response?.selected_answer === null || response?.selected_answer === undefined ? 'Unanswered' : question.options[response.selected_answer]}</p><p className="mt-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">Correct answer: {key ? question.options[key.correct_answer] : 'Unavailable'}</p>{key?.explanation && <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{key.explanation}</p>}<p className="mt-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300">Marks awarded/deducted: {key?.marks_awarded ?? 0}</p><p className="mt-2 text-[10px] text-slate-400">{question.topic} · {question.difficulty} · {response?.time_spent_seconds || 0}s</p></article>)}</section>
        <div className="flex flex-wrap justify-between gap-2"><Button type="button" variant="outline" onClick={() => setScreen('home')}>Quiz dashboard</Button><Button type="button" onClick={() => { setSubject(payload.session.subject); setTopic(payload.session.topic); setConcept(payload.session.concept); setDifficulty(payload.session.difficulty); setSection(payload.session.session_type); setScreen('configure'); setPayload(null); setResult(null); }}>Retry topic</Button></div>
      </section>}

      {screen === 'history' && <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-lg font-bold text-slate-900 dark:text-white">Quiz history</h2><p className="text-xs text-slate-500 dark:text-slate-400">Resume in-progress exams or review completed results.</p></div><Button type="button" variant="outline" size="sm" onClick={() => setScreen('home')}>Back</Button></div>{loadingHistory ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-indigo-500" /></div> : history.length ? <HistoryList sessions={history} onOpen={openHistorySession} onDelete={requestDeleteSession} deletingSessionId={deletingSessionId} /> : <EmptyHistory />}</section>}

      <Modal isOpen={confirmSubmit} onClose={() => !busy && setConfirmSubmit(false)} title={payload?.session.session_type === 'mock' ? 'Submit mock test?' : 'Finish this quiz?'} description={payload?.session.session_type === 'mock' ? 'Your saved answers will be scored. Correct answers and explanations will become available after submission.' : 'This will calculate your final score and open the answer review.'} maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmSubmit(false)}>Continue working</Button><Button type="button" variant="danger" isLoading={busy} onClick={() => void submit()}>Submit and view result</Button></div></Modal>
      <Modal isOpen={Boolean(fullscreenError) && !fullscreenPrompt} onClose={() => setFullscreenError('')} title={isActiveMock ? 'Return to fullscreen' : 'Fullscreen is required to start'} description={fullscreenError} maxWidth="sm">
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => setFullscreenError('')}>Cancel</Button><Button type="button" onClick={() => {
          if (isActiveMock) {
            void requestExamFullscreen(true).then((entered) => {
              if (entered) {
                setViolationDialog(null);
                setFullscreenPrompt(false);
                setFullscreenExitRecorded(false);
                securityIncidentRef.current = null;
              }
            });
          } else {
            setFullscreenError('');
            void startMock();
          }
        }}>Retry fullscreen</Button></div>
      </Modal>
      <Modal
        isOpen={securityDialogOpen}
        onClose={() => setSecurityDialogOpen(false)}
        title={violationDialog?.recordError
          ? 'Security event could not be saved'
          : fullscreenPrompt
            ? 'Return to fullscreen'
            : violationDialog && violationDialog.count === violationDialog.max - 1
              ? 'Final warning'
              : 'Exam warning'}
        description={violationDialog?.recordError
          ? 'The event is not confirmed as recorded. Retry before continuing.'
          : violationDialog?.type === 'tab_switch'
            ? 'Warning: You left the exam window. This activity has been recorded.'
            : violationDialog?.type === 'fullscreen_exit'
              ? fullscreenExitRecorded
                ? 'Leaving fullscreen has been recorded. Return to fullscreen or submit the test now.'
                : 'A fullscreen exit was recorded. Review the violation count and continue when ready.'
              : 'Your active test was restored after loading. Return to fullscreen to continue, or submit the test.'}
        maxWidth="sm"
      >
        <div className="space-y-4">
          {violationDialog?.recordError && error && <Alert variant="error" title="Backend error details">{error}</Alert>}
          {fullscreenPrompt && fullscreenError && <Alert variant="error" title="Fullscreen request was blocked">{fullscreenError}</Alert>}
          {payload?.session.session_type === 'mock' && <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800">
            <p className="font-semibold text-slate-900 dark:text-white">Violations: {violationDialog?.count ?? payload.session.violation_count ?? 0} / {violationDialog?.max ?? payload.session.max_violations ?? 3}</p>
            <p className="mt-1 text-slate-600 dark:text-slate-300">Remaining attempts: {violationDialog?.remainingAttempts ?? Math.max(0, (violationDialog?.max ?? payload.session.max_violations ?? 3) - (violationDialog?.count ?? payload.session.violation_count ?? 0))}. Reaching the limit automatically submits and scores this test.</p>
          </div>}
          {violationDialog?.recordError
            ? <div className="flex justify-end"><Button type="button" isLoading={securityEventSaving} disabled={securityEventSaving} onClick={() => {
              const incident = failedSecurityIncidentRef.current || securityIncidentRef.current;
              if (incident) void recordSecurityViolation(incident);
            }}>Retry recording</Button></div>
            : fullscreenPrompt
              ? <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={() => void submit()}>Submit test now</Button><Button type="button" onClick={() => {
                void requestExamFullscreen(true).then((entered) => {
                  if (entered) {
                    setViolationDialog(null);
                    setFullscreenPrompt(false);
                    setFullscreenExitRecorded(false);
                    securityIncidentRef.current = null;
                  }
                });
              }}>Return to fullscreen</Button></div>
              : <div className="flex justify-end"><Button type="button" onClick={() => setViolationDialog(null)}>I understand</Button></div>}
        </div>
      </Modal>
      <Modal isOpen={deleteTarget !== null} onClose={cancelDeleteSession} title="Delete quiz?" description={`This quiz and its questions, responses, answer keys, and result will be permanently deleted.`} maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={deletingSessionId !== null} onClick={cancelDeleteSession}>Cancel</Button><Button type="button" variant="danger" isLoading={deletingSessionId === deleteTarget?.id} disabled={deletingSessionId !== null} leftIcon={<Trash2 className="h-4 w-4" />} onClick={() => void confirmDeleteSession()}>Delete quiz</Button></div></Modal>
    </div>
  );
};

function PerformanceBar({ label, value, total }: { label: string; value: number; total: number }) {
  const percent = total ? Math.round(value / total * 100) : 0;
  return <div className="mb-4 last:mb-0"><div className="mb-1 flex justify-between text-xs"><span className="capitalize text-slate-700 dark:text-slate-300">{label}</span><span className="font-semibold text-slate-600 dark:text-slate-400">{value}/{total}</span></div><div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${percent}%` }} /></div></div>;
}

function HistoryList({ sessions, onOpen, onDelete, deletingSessionId }: {
  sessions: QuizMockSession[];
  onOpen: (session: QuizMockSession) => void;
  onDelete: (session: QuizMockSession) => void;
  deletingSessionId: string | null;
}) {
  return <div className="divide-y divide-slate-100 dark:divide-slate-800">{sessions.map((session) => {
    const savedResult = session.quiz_mock_results?.[0];
    return <div key={session.id} className="flex items-center gap-2 py-1">
      <button type="button" onClick={() => void onOpen(session)} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 rounded-lg py-3 pr-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40">
        <div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-900 dark:text-white">{session.title}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{session.session_type === 'mock' ? 'Mock test' : 'Topic quiz'} · {session.subject} · {session.topic} · {session.difficulty}</p><p className="mt-1 text-[10px] text-slate-400">{new Date(session.created_at).toLocaleString()}</p></div>
        <div className="flex items-center gap-2"><span className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-semibold capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">{session.status.replace('_', ' ')}</span>{savedResult && <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400">{savedResult.marks_obtained}/{savedResult.total_marks} · {savedResult.percentage}%</span>}<ChevronRight className="h-4 w-4 text-slate-400" /></div>
      </button>
      <button type="button" aria-label={`Delete ${session.title}`} title="Delete quiz" disabled={deletingSessionId !== null} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onDelete(session); }} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
    </div>;
  })}</div>;
}
function EmptyHistory({ loading = false }: { loading?: boolean }) {
  return <div className="py-8 text-center"><BarChart3 className="mx-auto h-7 w-7 text-slate-300 dark:text-slate-600" /><p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-300">{loading ? 'Loading quiz history…' : 'No quiz attempts yet'}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Generated quizzes and completed mock tests will be saved here.</p></div>;
}
