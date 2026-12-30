import { PdfMic, PdfListen, usePdfVoice } from '../components/rag/PdfVoice';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, CheckCircle2, ChevronLeft, ChevronRight, Clock3, FileText, History, Loader2, Plus, Send, Sparkles, UploadCloud } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../hooks/useAuth';
import {
  createQuizAttempt, createStudySession, generateExplanation, generateQuiz,
  listExplanationTurns, listGeneratedQuizzes, listLearningDocuments, listQuizAttempts,
  listStudySessions, loadQuizReview, processLearningDocument, saveExplanationTurn,
  submitQuizAttempt, updateQuizAttempt, updateStudyMode, uploadLearningDocument,
} from '../services/pdfLearning/pdfStudyService';
import type {
  ExplanationTurn, ExpertiseLevel, GeneratedQuestion, GeneratedQuiz,
  LearningDocument, QuizAttempt, StudyMode, StudySession,
} from '../services/pdfLearning/pdfStudyService';

const expertiseOptions: Array<{ value: ExpertiseLevel; title: string; description: string }> = [
  { value: 'beginner', title: 'Beginner', description: 'Plain language and foundational concepts.' },
  { value: 'intermediate', title: 'Intermediate', description: 'Core concepts with useful technical detail.' },
  { value: 'expert', title: 'Expert', description: 'Precise terminology and deeper reasoning.' },
];

export const PdfStudyPage: React.FC = () => {
  const { user } = useAuth();
  const [documents, setDocuments] = useState<LearningDocument[]>([]);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [selectedDocument, setSelectedDocument] = useState<LearningDocument | null>(null);
  const [session, setSession] = useState<StudySession | null>(null);
  const voice = usePdfVoice([session?.id,session?.active_mode].join(':'));
  const [turns, setTurns] = useState<ExplanationTurn[]>([]);
  const [quizzes, setQuizzes] = useState<GeneratedQuiz[]>([]);
  const [selectedQuiz, setSelectedQuiz] = useState<GeneratedQuiz | null>(null);
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);
  const [attempt, setAttempt] = useState<QuizAttempt | null>(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [expertise, setExpertise] = useState<ExpertiseLevel | null>(null);
  const [question, setQuestion] = useState('');
  const [marks, setMarks] = useState('');
  const [customMarks, setCustomMarks] = useState('');
  const [topic, setTopic] = useState('');
  const [countChoice, setCountChoice] = useState('');
  const [customCount, setCustomCount] = useState('');
  const [pageLoading, setPageLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [uploadPhase, setUploadPhase] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const refresh = useCallback(async () => {
    if (!user?.id) {
      setDocuments([]);
      setSessions([]);
      setPageLoading(false);
      return;
    }
    setPageLoading(true);
    setError('');
    try {
      const results = await Promise.all([listLearningDocuments(user.id), listStudySessions(user.id)]);
      setDocuments(results[0]);
      setSessions(results[1]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your study library could not be loaded.');
    } finally {
      setPageLoading(false);
    }
  }, [user?.id]);

  useEffect(() => { void refresh(); }, [refresh]);

  const reset = () => {
    setSelectedDocument(null);
    setSession(null);
    setTurns([]);
    setQuizzes([]);
    setSelectedQuiz(null);
    setAttempts([]);
    setAttempt(null);
    setExpertise(null);
    setQuestion('');
    setMarks('');
    setCustomMarks('');
    setTopic('');
    setCountChoice('');
    setCustomCount('');
    setError('');
    setNotice('');
  };

  const handleUpload = async (file?: File) => {
    if (!user || !file) return;
    setError('');
    setNotice('');
    setUploadPhase('Uploading private PDF: ' + file.name);
    try {
      const uploaded = await uploadLearningDocument(user.id, file);
      setDocuments((current) => [uploaded, ...current]);
      setProcessingId(uploaded.id);
      setUploadPhase('Extracting pages and building the searchable index…');
      await processLearningDocument(uploaded.id);
      const ready = { ...uploaded, status: 'ready' as const };
      setDocuments((current) => current.map((doc) => doc.id === ready.id ? ready : doc));
      setSelectedDocument(ready);
      setSession(null);
      setExpertise(null);
      setNotice('PDF processed. Choose your expertise level to start a new session.');
      setUploadPhase('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The PDF could not be uploaded or processed.');
      setUploadPhase('');
      await refresh();
    } finally {
      setProcessingId(null);
    }
  };

  const processDocument = async (doc: LearningDocument) => {
    setError('');
    setProcessingId(doc.id);
    setDocuments((current) => current.map((item) => item.id === doc.id ? { ...item, status: 'processing', error_message: null } : item));
    try {
      await processLearningDocument(doc.id);
      await refresh();
      setNotice('PDF processing completed. It is ready to study.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF processing failed.');
      await refresh();
    } finally {
      setProcessingId(null);
    }
  };

  const selectDocument = (doc: LearningDocument) => {
    if (doc.status !== 'ready') return;
    reset();
    setSelectedDocument(doc);
  };

  const startSession = async (level: ExpertiseLevel) => {
    if (!user || !selectedDocument) return;
    setError('');
    setBusy(true);
    setExpertise(level);
    try {
      const created = await createStudySession(user.id, selectedDocument, level);
      setSession(created);
      setTurns([]);
      setQuizzes([]);
      setSessions((current) => [created, ...current]);
      setNotice('Session created. Choose Explanation or MCQ Quiz.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The study session could not be created.');
    } finally {
      setBusy(false);
    }
  };

  const openSession = async (item: StudySession) => {
    if (!user) return;
    setError('');
    setNotice('');
    setPageLoading(true);
    setSession(item);
    setExpertise(item.expertise_level);
    setSelectedDocument(documents.find((doc) => doc.id === item.document_id) || null);
    setSelectedQuiz(null);
    setAttempts([]);
    setAttempt(null);
    try {
      const results = await Promise.all([listExplanationTurns(item.id, user.id), listGeneratedQuizzes(item.id, user.id)]);
      setTurns(results[0]);
      setQuizzes(results[1]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This study history could not be restored.');
    } finally {
      setPageLoading(false);
      setShowHistory(false);
    }
  };

  const switchMode = async (mode: StudyMode) => {
    if (!user || !session) return;
    setError('');
    try {
      await updateStudyMode(session.id, user.id, mode);
      const updatedAt = new Date().toISOString();
      setSession((current) => current ? { ...current, active_mode: mode, updated_at: updatedAt } : current);
      setSessions((current) => current.map((item) => item.id === session.id ? { ...item, active_mode: mode, updated_at: updatedAt } : item));
      setSelectedQuiz(null);
      setAttempt(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The study mode could not be saved.');
    }
  };

  const askQuestion = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (voice.recording || busy || !user || !session || !question.trim() || !marks) return;
    if (marks === 'custom' && (!Number.isInteger(Number(customMarks)) || Number(customMarks) < 1 || Number(customMarks) > 100)) {
      setError('Custom marks must be a positive whole number up to 100.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const answer = await generateExplanation({
        sessionId: session.id, question: question.trim(), marks,
        customMarks: marks === 'custom' ? Number(customMarks) : undefined,
      });
      const values = {
        question: question.trim(),
        marks_requested: marks === 'custom' ? customMarks + ' marks (custom)' : marks + ' marks',
        answer: answer.answer,
        insufficient_evidence: answer.insufficient_evidence,
        source_pages: answer.source_pages,
      };
      let savedHistory = false;
      try {
        const saved = await saveExplanationTurn(user.id, session.id, values);
        setTurns((current) => [...current, saved]);
        savedHistory = true;
      } catch (saveError) {
        const unsaved: ExplanationTurn = { ...values, id: 'unsaved-' + Date.now(), session_id: session.id, user_id: user.id, created_at: new Date().toISOString() };
        setTurns((current) => [...current, unsaved]);
        setError('The answer was generated but could not be saved. ' + (saveError instanceof Error ? saveError.message : 'Check the database migration.'));
      }
      setQuestion('');
      if (savedHistory) await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An answer could not be generated from this PDF.');
    } finally {
      setBusy(false);
    }
  };

  const makeQuiz = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !session || !topic.trim() || !countChoice) return;
    const count = countChoice === 'custom' ? Number(customCount) : Number(countChoice);
    if (!Number.isInteger(count) || count < 1 || count > 30) {
      setError('Choose a whole number of questions from 1 to 30.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const generated = await generateQuiz({ sessionId: session.id, topic: topic.trim(), questionCount: count });
      const firstAttempt = await createQuizAttempt(user.id, generated);
      setQuizzes((current) => [generated, ...current]);
      setSelectedQuiz(generated);
      setAttempts([firstAttempt]);
      setAttempt(firstAttempt);
      setQuestionIndex(0);
      setNotice('Quiz generated from your PDF. Answers stay hidden until submission.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'A quiz could not be generated from this PDF.');
    } finally {
      setBusy(false);
    }
  };

  const openQuiz = async (quiz: GeneratedQuiz) => {
    if (!user) return;
    setError('');
    setSelectedQuiz(quiz);
    setQuestionIndex(0);
    try {
      const found = await listQuizAttempts(quiz.id, user.id);
      setAttempts(found);
      if (found.length) {
        setAttempt(found[0]);
        if (found[0].status === 'submitted') {
          const review = await loadQuizReview(user.id, found[0].id);
          setAttempt(review.attempt);
          setAttempts((current) => current.map((item) => item.id === review.attempt.id ? review.attempt : item));
          setSelectedQuiz({ ...quiz, questions: quiz.questions.map((item, index) => ({ ...item, ...review.answer_keys[index] })) });
        }
      }
      else {
        const created = await createQuizAttempt(user.id, quiz);
        setAttempts([created]);
        setAttempt(created);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This quiz could not be reopened.');
    }
  };

  const retryQuiz = async () => {
    if (!user || !selectedQuiz) return;
    try {
      const created = await createQuizAttempt(user.id, selectedQuiz);
      setAttempts((current) => [created, ...current]);
      setAttempt(created);
      setQuestionIndex(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'A new quiz attempt could not be started.');
    }
  };

  const chooseAnswer = async (index: number, choice: number) => {
    if (!user || !attempt || attempt.status !== 'in_progress') return;
    const answers = { ...attempt.answers, [String(index)]: choice };
    setAttempt((current) => current ? { ...current, answers } : current);
    setAttempts((current) => current.map((item) => item.id === attempt.id ? { ...item, answers } : item));
    try {
      await updateQuizAttempt(user.id, attempt.id, { answers });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your answer could not be saved.');
    }
  };

  const submitAttempt = async () => {
    if (!user || !selectedQuiz || !attempt || attempt.status !== 'in_progress') return;
    setBusy(true);
    setError('');
    try {
      const result = await submitQuizAttempt(user.id, attempt.id, attempt.answers);
      const completed = result.attempt;
      setAttempt(completed);
      setAttempts((current) => current.map((item) => item.id === completed.id ? completed : item));
      setSelectedQuiz({ ...selectedQuiz, questions: selectedQuiz.questions.map((item, index) => ({ ...item, ...result.answer_keys[index] })) });
      setConfirmSubmit(false);
      setNotice('Quiz submitted. Review your answers and source pages below.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The quiz attempt could not be submitted.');
    } finally {
      setBusy(false);
    }
  };

  const currentQuestion: GeneratedQuestion | undefined = selectedQuiz?.questions[questionIndex];
  const mode = session?.active_mode;
  const documentUnavailable = Boolean(session && !session.document_id);
  const historyItems = useMemo(() => sessions, [sessions]);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div><div className="mb-2 flex items-center gap-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400"><Sparkles className="h-4 w-4" /> STUDY FROM YOUR OWN MATERIAL</div><h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">PDF study sessions and quizzes</h1><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Upload a PDF, choose how you learn, and keep every session in your private history.</p></div>
        <Button type="button" variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={reset}>New Study Session</Button>
      </header>
      {error && <Alert variant="error" title="Study session issue" onDismiss={() => setError('')}>{error}</Alert>}
      {notice && <Alert variant="success" title="Updated" onDismiss={() => setNotice('')}>{notice}</Alert>}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><History className="h-4 w-4 text-indigo-500" /> Study History</h2><button type="button" className="rounded-lg px-2 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40 xl:hidden" onClick={() => setShowHistory((value) => !value)} aria-expanded={showHistory}>{showHistory ? 'Hide' : 'Show'}</button></div>
          <div className={(showHistory ? 'block ' : 'hidden ') + 'max-h-[65vh] space-y-2 overflow-y-auto xl:block'}>
            <Button type="button" variant="outline" size="sm" className="w-full" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={() => { reset(); setShowHistory(false); }}>New Chat / Study Session</Button>
            {pageLoading && <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-indigo-500" /></div>}
            {!pageLoading && historyItems.length === 0 && <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">Previous conversations and quizzes will appear here.</p>}
            {historyItems.map((item) => <button key={item.id} type="button" onClick={() => void openSession(item)} className={'w-full rounded-xl border p-3 text-left transition-colors ' + (session?.id === item.id ? 'border-indigo-300 bg-indigo-50 dark:border-indigo-800 dark:bg-indigo-950/40' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60')}>
              <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{item.document_title}</span><span className="mt-1 block text-[11px] capitalize text-slate-500 dark:text-slate-400">{item.active_mode || 'Choose a mode'} · {item.expertise_level}</span><span className="mt-1 flex items-center gap-1 text-[10px] text-slate-400"><Clock3 className="h-3 w-3" />{new Date(item.updated_at).toLocaleString()}</span>
            </button>)}
          </div>
        </aside>

        <main className="min-w-0 space-y-5">
          {!session && !selectedDocument && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div><h2 className="text-base font-bold text-slate-900 dark:text-white">Your study PDFs</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Upload lecture notes or a textbook PDF, or continue with a processed document.</p></div>
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-indigo-300 bg-indigo-50/60 px-5 py-7 text-center hover:bg-indigo-50 dark:border-indigo-900 dark:bg-indigo-950/20 dark:hover:bg-indigo-950/40"><UploadCloud className="mb-2 h-6 w-6 text-indigo-600 dark:text-indigo-400" /><span className="text-sm font-semibold text-slate-800 dark:text-slate-100">Upload lecture notes, textbook, or study PDF</span><span className="mt-1 text-xs text-slate-500 dark:text-slate-400">Private to your account · PDF up to 50 MB</span><input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={Boolean(uploadPhase)} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void handleUpload(file); }} /></label>
            {uploadPhase && <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60" role="status" aria-live="polite"><Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-500" /><p className="min-w-0 truncate text-xs font-medium text-slate-700 dark:text-slate-200">{uploadPhase}</p></div>}
            <div className="space-y-2">
              {pageLoading && <div className="flex justify-center py-5"><Loader2 className="h-5 w-5 animate-spin text-indigo-500" /></div>}
              {!pageLoading && documents.length === 0 && <p className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">You have not uploaded a study PDF yet.</p>}
              {documents.map((doc) => <div key={doc.id} className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 sm:flex-row sm:items-center dark:border-slate-800">
                <div className="flex min-w-0 flex-1 items-center gap-3"><div className="rounded-lg bg-slate-100 p-2 text-indigo-600 dark:bg-slate-800 dark:text-indigo-400"><FileText className="h-4 w-4" /></div><div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{doc.title}</p><p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{doc.page_count ? doc.page_count + ' pages · ' : ''}{new Date(doc.created_at).toLocaleDateString()}</p></div></div>
                <div className="flex items-center justify-between gap-3 sm:justify-end"><span className={'inline-flex items-center gap-1 text-[11px] font-medium ' + (doc.status === 'ready' ? 'text-emerald-600 dark:text-emerald-400' : doc.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400')}>{doc.status === 'ready' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Loader2 className={'h-3.5 w-3.5 ' + (doc.status === 'failed' ? '' : 'animate-spin')} />}{doc.status}</span>
                  {doc.status === 'ready' ? <Button type="button" size="sm" onClick={() => selectDocument(doc)}>Select PDF</Button> : <Button type="button" size="sm" variant="outline" isLoading={processingId === doc.id} onClick={() => void processDocument(doc)}>{doc.status === 'failed' ? 'Retry processing' : 'Process PDF'}</Button>}</div>
                {doc.error_message && <p className="basis-full text-xs text-rose-600 dark:text-rose-400">{doc.error_message}</p>}
              </div>)}
            </div>
          </section>}

          {!session && selectedDocument && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">Selected PDF</p><h2 className="mt-1 flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white"><FileText className="h-4 w-4 shrink-0" />{selectedDocument.title}</h2></div><Button type="button" size="sm" variant="outline" onClick={() => setSelectedDocument(null)}>Choose another PDF</Button></div>
            <div><h3 className="text-sm font-bold text-slate-900 dark:text-white">Choose your expertise level</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Saved once for this study session; switching modes will not ask again.</p></div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">{expertiseOptions.map((option) => <button key={option.value} type="button" disabled={busy} onClick={() => void startSession(option.value)} className="rounded-xl border border-slate-200 p-4 text-left transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 disabled:opacity-60 dark:border-slate-800 dark:hover:border-indigo-800 dark:hover:bg-indigo-950/30"><span className="block text-sm font-bold text-slate-900 dark:text-white">{option.title}</span><span className="mt-1 block text-xs leading-relaxed text-slate-500 dark:text-slate-400">{option.description}</span></button>)}</div>
            {busy && <p className="flex items-center gap-2 text-xs text-indigo-600 dark:text-indigo-400"><Loader2 className="h-4 w-4 animate-spin" />Creating session…</p>}
          </section>}

          {session && <section className="space-y-5">
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900"><div className="min-w-0"><p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">Current study session</p><h2 className="mt-1 truncate text-sm font-bold text-slate-900 dark:text-white">{session.document_title}</h2><p className="mt-1 text-xs capitalize text-slate-500 dark:text-slate-400">{expertise || session.expertise_level} expertise · {session.document_id ? (selectedDocument?.page_count ? selectedDocument.page_count + ' pages' : 'Processed PDF') : 'Source PDF unavailable'}</p></div><Button type="button" variant="outline" size="sm" onClick={reset}>Start another session</Button></div>
            {documentUnavailable && <Alert variant="warning" title="Source PDF unavailable">Saved answers and attempts remain available, but generation requires the original processed PDF.</Alert>}
            <div className="flex flex-wrap gap-2" role="group" aria-label="Study mode"><Button type="button" variant={mode === 'explanation' ? 'primary' : 'outline'} onClick={() => void switchMode('explanation')} leftIcon={<BookOpen className="h-4 w-4" />}>Explanation</Button><Button type="button" variant={mode === 'quiz' ? 'primary' : 'outline'} onClick={() => void switchMode('quiz')} leftIcon={<CheckCircle2 className="h-4 w-4" />}>MCQ Quiz</Button></div>
            {!mode && <div className="rounded-2xl border border-dashed border-slate-300 p-7 text-center dark:border-slate-700"><p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Choose a study mode</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Your expertise level is already saved.</p></div>}

            {mode === 'explanation' && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              <div><h3 className="text-base font-bold text-slate-900 dark:text-white">Ask about this PDF</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Answers are grounded in retrieved passages and cite the source pages.</p></div>
              {turns.map((turn) => <article key={turn.id} className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800"><div><p className="text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">Your question · {turn.marks_requested}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-slate-800 dark:text-slate-100">{turn.question}</p></div><PdfListen voice={voice} id={turn.id} answer={turn.answer}/><div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">{turn.answer}</div><p className="text-xs text-slate-500 dark:text-slate-400">Source: {session.document_title}{turn.source_pages.length > 0 ? ' · Pages ' + turn.source_pages.join(', ') : ' · No supporting pages found'}</p>{turn.insufficient_evidence && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">The PDF did not provide enough evidence.</p>}</article>)}
              <form onSubmit={(event) => void askQuestion(event)} className="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Question <span className="text-rose-500">*</span><textarea readOnly={voice.recording} required maxLength={1500} rows={3} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="What would you like explained from this document?" className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white" /></label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Answer length <span className="text-rose-500">*</span><select required value={marks} onChange={(event) => setMarks(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"><option value="">Select marks</option>{['2', '5', '10', '15', 'custom'].map((value) => <option key={value} value={value}>{value === 'custom' ? 'Custom' : value + ' marks'}</option>)}</select></label>{marks === 'custom' && <Input label="Custom marks" type="number" required min="1" max="100" step="1" value={customMarks} onChange={(event) => setCustomMarks(event.target.value)} />}</div>
                <PdfMic key={session.id} maxLength={1500} voice={voice} value={question} onChange={setQuestion} disabled={busy || !session.document_id}/>
                <div className="flex justify-end"><Button type="submit" isLoading={busy} disabled={voice.recording || !session.document_id} leftIcon={<Send className="h-3.5 w-3.5" />}>Generate answer</Button></div>
              </form>
            </section>}

            {mode === 'quiz' && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              {!selectedQuiz && <><div><h3 className="text-base font-bold text-slate-900 dark:text-white">Create a PDF-grounded quiz</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Questions, options, and explanations use retrieved document content.</p></div>
                <form onSubmit={(event) => void makeQuiz(event)} className="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50"><Input label="Topic" required maxLength={200} value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="Enter a topic from the PDF" /><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Number of questions <span className="text-rose-500">*</span><select required value={countChoice} onChange={(event) => setCountChoice(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"><option value="">Select count</option>{['5', '10', '15', '20', 'custom'].map((value) => <option key={value} value={value}>{value === 'custom' ? 'Custom' : value}</option>)}</select></label>{countChoice === 'custom' && <Input label="Custom count (1–30)" type="number" required min="1" max="30" step="1" value={customCount} onChange={(event) => setCustomCount(event.target.value)} />}</div><div className="flex justify-end"><Button type="submit" isLoading={busy} disabled={!session.document_id} leftIcon={<Sparkles className="h-4 w-4" />}>Generate quiz</Button></div></form></>}
              {quizzes.length > 0 && <div className="space-y-2"><h4 className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Previous quizzes and attempts</h4><div className="flex flex-wrap gap-2">{quizzes.map((quiz) => <Button key={quiz.id} type="button" size="sm" variant={selectedQuiz?.id === quiz.id ? 'secondary' : 'outline'} onClick={() => void openQuiz(quiz)}>{quiz.topic} · {quiz.question_count}</Button>)}</div></div>}
              {selectedQuiz && attempt && <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-slate-900 dark:text-white">{selectedQuiz.topic}</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{selectedQuiz.question_count} questions · {expertise || session.expertise_level} expertise</p></div>{attempt.status === 'submitted' && <span className="rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">Score: {attempt.score}/{selectedQuiz.question_count}</span>}</div>
                {attempts.length > 1 && <label className="block max-w-sm text-xs font-semibold text-slate-600 dark:text-slate-300">Attempts<select value={attempt.id} onChange={(event) => { const chosen = attempts.find((item) => item.id === event.target.value); if (chosen) { setAttempt(chosen); setQuestionIndex(0); } }} className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white">{attempts.map((item) => <option key={item.id} value={item.id}>{item.status === 'submitted' ? 'Score ' + item.score + '/' + selectedQuiz.question_count : 'In progress'} · {new Date(item.started_at).toLocaleString()}</option>)}</select></label>}
                {currentQuestion && <><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Question {questionIndex + 1} of {selectedQuiz.questions.length}</p><div className="flex gap-1">{selectedQuiz.questions.map((_, index) => <button key={index} type="button" onClick={() => setQuestionIndex(index)} aria-label={'Go to question ' + (index + 1)} className={'h-8 min-w-8 rounded-lg px-2 text-xs font-semibold ' + (index === questionIndex ? 'bg-indigo-600 text-white' : attempt.answers[String(index)] !== undefined ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>{index + 1}</button>)}</div></div>
                  <article className="rounded-xl border border-slate-200 p-4 dark:border-slate-800"><h4 className="text-sm font-semibold leading-relaxed text-slate-900 dark:text-white">{currentQuestion.question}</h4><div className="mt-3 space-y-2">{currentQuestion.options.map((option, optionIndex) => { const chosen = attempt.answers[String(questionIndex)] === optionIndex; const submitted = attempt.status === 'submitted'; const correct = submitted && currentQuestion.answer_index === optionIndex; return <button key={optionIndex} type="button" disabled={submitted} onClick={() => void chooseAnswer(questionIndex, optionIndex)} className={'flex w-full items-start gap-2 rounded-lg border p-3 text-left text-xs transition-colors ' + (correct ? 'border-emerald-400 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : chosen ? 'border-indigo-400 bg-indigo-50 text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200' : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/60')}><span className="font-bold">{String.fromCharCode(65 + optionIndex)}.</span><span>{option}</span>{correct && <CheckCircle2 className="ml-auto h-4 w-4 shrink-0 text-emerald-600" />}</button>; })}</div>
                    {attempt.status === 'submitted' && currentQuestion.answer_index !== undefined && <div className="mt-4 space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50"><p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Correct answer: {String.fromCharCode(65 + currentQuestion.answer_index)}. {currentQuestion.options[currentQuestion.answer_index]}</p><p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{currentQuestion.explanation}</p><p className="text-xs text-slate-500 dark:text-slate-400">Source: {session.document_title} · Page{currentQuestion.source_pages.length === 1 ? '' : 's'} {currentQuestion.source_pages.join(', ')}</p></div>}</article>
                  <div className="flex flex-wrap items-center justify-between gap-2"><Button type="button" variant="outline" size="sm" disabled={questionIndex === 0} onClick={() => setQuestionIndex((index) => Math.max(0, index - 1))} leftIcon={<ChevronLeft className="h-4 w-4" />}>Previous</Button><div className="flex gap-2">{questionIndex < selectedQuiz.questions.length - 1 ? <Button type="button" size="sm" onClick={() => setQuestionIndex((index) => Math.min(selectedQuiz.questions.length - 1, index + 1))} rightIcon={<ChevronRight className="h-4 w-4" />}>Next</Button> : attempt.status === 'in_progress' ? <Button type="button" size="sm" onClick={() => setConfirmSubmit(true)}>Submit quiz</Button> : <Button type="button" size="sm" variant="outline" onClick={() => void retryQuiz()} leftIcon={<Plus className="h-4 w-4" />}>Try again</Button>}</div></div></>}
              </div>}
            </section>}

            {mode === 'explanation' && quizzes.length > 0 && <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Saved quizzes in this session</h3><div className="mt-2 flex flex-wrap gap-2">{quizzes.map((quiz) => <Button key={quiz.id} type="button" size="sm" variant="outline" onClick={async () => { await switchMode('quiz'); await openQuiz(quiz); }}>{quiz.topic} · {quiz.question_count}</Button>)}</div></section>}
          </section>}
        </main>
      </div>
      <Modal isOpen={confirmSubmit} onClose={() => !busy && setConfirmSubmit(false)} title="Submit this quiz?" description="You will not be able to change answers after submission. Your score, explanations, and PDF page references will then be shown." maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmSubmit(false)}>Keep working</Button><Button type="button" isLoading={busy} onClick={() => void submitAttempt()}>Submit quiz</Button></div></Modal>
    </div>
  );
};
