import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, BookOpen, Bot, CheckCircle2, Clock3, FileText, LoaderCircle, Plus, RefreshCw, Send, Sparkles, Trophy, Upload, Users, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useAuth } from '../../hooks/useAuth';
import { supabase } from '../../lib/supabase';
import { getSemestersForYear, YEAR_OPTIONS } from '../../constants/academic';
import { GeneratedQuestion, logLearningActivity, requestLearningApi, saveQuizAttempt } from '../../services/learning/learningService';

type Notice = { type: 'error' | 'success' | 'info'; text: string } | null;

function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 ${className}`}>{children}</section>;
}

function NoticeView({ notice }: { notice: Notice }) {
  if (!notice) return null;
  const color = notice.type === 'error'
    ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200'
    : notice.type === 'success'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
      : 'border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-200';
  return <p className={`rounded-xl border px-4 py-3 text-sm ${color}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.text}</p>;
}

function ModuleHeading({ icon: Icon, title, description }: { icon: React.ElementType; title: string; description: string }) {
  return <header className="mb-5 flex items-start gap-4">
    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-white"><Icon className="h-6 w-6" /></span>
    <div><p className="text-[11px] font-bold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">StudyMate AI · Learning workspace</p><h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{title}</h1><p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">{description}</p></div>
  </header>;
}

const fieldClass = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:focus:ring-indigo-950';
const userName = (profile: { name?: string | null } | null, user: { email?: string } | null) => profile?.name || user?.email?.split('@')[0] || 'Student';

type QuizSessionProps = {
  module: 'quiz' | 'mock-test' | 'aptitude';
  title: string;
  description: string;
  aptitude?: boolean;
};

function PracticeWorkspace({ module, title, description, aptitude = false }: QuizSessionProps) {
  const { user } = useAuth();
  const [subject, setSubject] = useState(aptitude ? 'Quantitative aptitude' : '');
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('Intermediate');
  const [questions, setQuestions] = useState<GeneratedQuestion[]>([]);
  const [answers, setAnswers] = useState<number[]>([]);
  const [startedAt, setStartedAt] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(600);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [recentAttempts, setRecentAttempts] = useState<Array<{ id: string; subject: string; topic: string | null; score: number; total_questions: number; created_at: string }>>([]);
  const [lastScore, setLastScore] = useState<number | null>(null);
  const isComplete = lastScore !== null;

  const loadAttempts = useCallback(async () => {
    if (!user?.id) return;
    const { data, error } = await supabase.from('student_quiz_attempts')
      .select('id, subject, topic, score, total_questions, created_at')
      .eq('user_id', user.id).eq('module', module).order('created_at', { ascending: false }).limit(8);
    if (error) { setNotice({ type: 'error', text: `Practice history could not be loaded: ${error.message}` }); return; }
    setRecentAttempts(data || []);
  }, [module, user?.id]);

  useEffect(() => { void loadAttempts(); }, [loadAttempts]);
  useEffect(() => {
    if (module !== 'mock-test' || !questions.length || isComplete || !startedAt) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, 600 - Math.floor((Date.now() - startedAt) / 1000));
      setSecondsLeft(remaining);
      if (!remaining) void submitAttempt(true);
    }, 500);
    return () => window.clearInterval(timer);
  });

  const generateQuiz = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!subject.trim()) { setNotice({ type: 'error', text: 'Enter a subject or aptitude area first.' }); return; }
    setIsGenerating(true); setNotice(null); setQuestions([]); setAnswers([]); setLastScore(null);
    try {
      const result = await requestLearningApi<{ questions: GeneratedQuestion[] }>({
        action: aptitude ? 'aptitude-generate' : 'quiz-generate', subject, topic, difficulty, count: 8,
      });
      if (!Array.isArray(result.questions) || result.questions.length !== 8) throw new Error('The server returned an incomplete question set. Please retry.');
      setQuestions(result.questions); setAnswers(Array(result.questions.length).fill(-1));
      setStartedAt(Date.now()); setSecondsLeft(600);
      if (user?.id) await logLearningActivity(user.id, 'practice_started', `${title} started`, { subject, topic, difficulty });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Questions could not be generated.' });
    } finally { setIsGenerating(false); }
  };

  const submitAttempt = async (timedOut = false) => {
    if (!user?.id || !questions.length || isSaving || isComplete) return;
    setIsSaving(true); setNotice(null);
    const finalAnswers = answers.map((answer) => answer < 0 ? -2 : answer);
    try {
      await saveQuizAttempt({ userId: user.id, module, subject, topic, difficulty, questions, answers: finalAnswers, startedAt });
      const score = questions.reduce((sum, question, index) => sum + (question.answerIndex === finalAnswers[index] ? 1 : 0), 0);
      setLastScore(score);
      setNotice({ type: 'success', text: timedOut ? 'Time is up. Your answers were submitted and saved.' : 'Your attempt was submitted and saved.' });
      await loadAttempts();
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? `The attempt could not be saved: ${error.message}` : 'The attempt could not be saved. Retry submission.' });
    } finally { setIsSaving(false); }
  };

  const correctCount = useMemo(() => lastScore ?? 0, [lastScore]);
  return <div className="space-y-5">
    <ModuleHeading icon={aptitude ? Trophy : title === 'Quiz & Mock Test' ? CheckCircle2 : Bot} title={title} description={description} />
    <NoticeView notice={notice} />
    {!questions.length && <Panel>
      <form onSubmit={(event) => void generateQuiz(event)} className="grid gap-4 md:grid-cols-2">
        <label className="text-sm font-semibold text-slate-700 dark:text-slate-200">{aptitude ? 'Practice area' : 'Subject'}<input className={`${fieldClass} mt-1.5`} value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={100} placeholder={aptitude ? 'Quantitative, verbal, or logical reasoning' : 'For example, Data Structures'} required /></label>
        <label className="text-sm font-semibold text-slate-700 dark:text-slate-200">Topic<input className={`${fieldClass} mt-1.5`} value={topic} onChange={(event) => setTopic(event.target.value)} maxLength={160} placeholder="Optional topic" /></label>
        <label className="text-sm font-semibold text-slate-700 dark:text-slate-200">Difficulty<select className={`${fieldClass} mt-1.5`} value={difficulty} onChange={(event) => setDifficulty(event.target.value)}><option>Easy</option><option>Intermediate</option><option>Difficult</option></select></label>
        <div className="flex items-end"><Button type="submit" variant="primary" disabled={isGenerating} isLoading={isGenerating} leftIcon={<Sparkles className="h-4 w-4" />}>Generate 8 questions</Button></div>
      </form>
      <p className="mt-4 text-xs text-slate-500">Questions are generated for this attempt. Results are shown only after they are saved to your account.</p>
    </Panel>}

    {questions.length > 0 && <Panel className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-slate-900 dark:text-white">{subject}{topic ? ` · ${topic}` : ''}</h2><p className="text-xs text-slate-500">{questions.length} generated questions</p></div>{module === 'mock-test' && <div className="flex items-center gap-2 rounded-xl bg-indigo-50 px-3 py-2 font-mono text-sm font-bold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"><Clock3 className="h-4 w-4" />{String(Math.floor(secondsLeft / 60)).padStart(2, '0')}:{String(secondsLeft % 60).padStart(2, '0')}</div>}</div>
      {questions.map((question, qIndex) => <fieldset key={`${qIndex}-${question.question}`} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800" disabled={isComplete}>
        <legend className="px-1 text-sm font-semibold text-slate-900 dark:text-white">{qIndex + 1}. {question.question}</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">{question.choices.map((choice, choiceIndex) => {
          const selected = answers[qIndex] === choiceIndex;
          const correct = isComplete && question.answerIndex === choiceIndex;
          return <label key={choiceIndex} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm ${correct ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30' : selected ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
            <input type="radio" name={`quiz-${qIndex}`} checked={selected} onChange={() => setAnswers((current) => current.map((answer, index) => index === qIndex ? choiceIndex : answer))} disabled={isComplete} />{choice}
          </label>;
        })}</div>
        {isComplete && <p className="mt-3 text-xs text-slate-600 dark:text-slate-300"><strong>Explanation:</strong> {question.explanation}</p>}
      </fieldset>)}
      {!isComplete ? <Button variant="primary" disabled={isSaving || answers.some((answer) => answer < 0)} isLoading={isSaving} onClick={() => void submitAttempt()}>Submit and save attempt</Button>
        : <div className="flex flex-wrap items-center justify-between gap-3"><p className="font-bold text-slate-900 dark:text-white">Score: {correctCount} / {questions.length}</p><Button variant="outline" onClick={() => { setQuestions([]); setLastScore(null); setNotice(null); }}>Start another</Button></div>}
    </Panel>}

    <Panel><div className="mb-3 flex items-center justify-between"><h2 className="font-bold text-slate-900 dark:text-white">Your recent results</h2><button type="button" aria-label="Refresh results" onClick={() => void loadAttempts()} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><RefreshCw className="h-4 w-4" /></button></div>
      {recentAttempts.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{recentAttempts.map((attempt) => <div key={attempt.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"><div><p className="font-semibold text-slate-900 dark:text-white">{attempt.subject}{attempt.topic ? ` · ${attempt.topic}` : ''}</p><p className="text-xs text-slate-500">{new Date(attempt.created_at).toLocaleString()}</p></div><span className="rounded-full bg-indigo-50 px-3 py-1 font-bold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">{attempt.score}/{attempt.total_questions}</span></div>)}</div>
        : <p className="text-sm text-slate-500">No saved attempts yet. Your results will appear here.</p>}
    </Panel>
  </div>;
}

export function AiTutorWorkspace() {
  const { user, profile } = useAuth();
  const [subject, setSubject] = useState('');
  const [prompt, setPrompt] = useState('');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string; created_at?: string }>>([]);
  const [sessions, setSessions] = useState<Array<{ session_id: string; created_at: string; subject: string | null }>>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const loadSessions = useCallback(async () => {
    if (!user?.id) return;
    const { data, error } = await supabase.from('student_tutor_messages').select('session_id, created_at, subject')
      .eq('user_id', user.id).order('created_at', { ascending: false }).limit(100);
    if (error) { setNotice({ type: 'error', text: `Conversation history could not be loaded: ${error.message}` }); return; }
    const unique = new Map<string, { session_id: string; created_at: string; subject: string | null }>();
    for (const message of data || []) if (!unique.has(message.session_id)) unique.set(message.session_id, message);
    const available = [...unique.values()]; setSessions(available);
    if (!sessionId && available.length) setSessionId(available[0].session_id);
  }, [sessionId, user?.id]);

  const loadSession = useCallback(async (id: string) => {
    if (!user?.id) return;
    const { data, error } = await supabase.from('student_tutor_messages').select('role, content, created_at, subject')
      .eq('user_id', user.id).eq('session_id', id).order('created_at', { ascending: true });
    if (error) setNotice({ type: 'error', text: `Conversation could not be loaded: ${error.message}` });
    else { setMessages((data || []).map((row) => ({ role: row.role, content: row.content, created_at: row.created_at }))); setSubject(data?.[0]?.subject || ''); }
  }, [user?.id]);

  useEffect(() => { void loadSessions(); }, [loadSessions]);
  useEffect(() => { if (sessionId) void loadSession(sessionId); }, [sessionId, loadSession]);

  const sendQuestion = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user?.id || !prompt.trim() || loading) return;
    const question = prompt.trim(); const currentSessionId = sessionId || crypto.randomUUID();
    setSessionId(currentSessionId); setPrompt(''); setLoading(true); setNotice(null);
    const draft = [...messages, { role: 'user' as const, content: question }]; setMessages(draft);
    try {
      const result = await requestLearningApi<{ answer: string }>({ action: 'tutor', subject, prompt: question, history: messages });
      const reply = { role: 'assistant' as const, content: result.answer };
      setMessages([...draft, reply]);
      const { error } = await supabase.from('student_tutor_messages').insert([
        { user_id: user.id, session_id: currentSessionId, role: 'user', subject: subject.trim() || null, content: question },
        { user_id: user.id, session_id: currentSessionId, role: 'assistant', subject: subject.trim() || null, content: result.answer },
      ]);
      if (error) setNotice({ type: 'error', text: `The tutor replied, but conversation history could not be saved: ${error.message}` });
      else { await logLearningActivity(user.id, 'tutor_question', 'Asked the AI Tutor a question', { subject: subject || null }); await loadSessions(); }
    } catch (error) {
      setMessages(draft);
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'The tutor could not answer right now.' });
    } finally { setLoading(false); }
  };

  const beginNewSession = () => { setSessionId(null); setMessages([]); setSubject(''); setNotice(null); };
  const selectSession = (id: string) => { setSessionId(id); setNotice(null); };
  return <div className="space-y-5">
    <ModuleHeading icon={Bot} title="AI Tutor" description={`Ask academic questions and get step-by-step explanations${profile?.semester ? ` tailored to ${profile.semester}` : ''}. AI answers require the server-side GEMINI_API_KEY.`} />
    <NoticeView notice={notice} />
    <div className="grid gap-5 lg:grid-cols-[240px_1fr]">
      <Panel className="h-fit"><div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-bold text-slate-900 dark:text-white">Conversations</h2><button type="button" aria-label="New conversation" onClick={beginNewSession} className="rounded-lg p-2 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/40"><Plus className="h-4 w-4" /></button></div>
        {sessions.length ? <div className="space-y-1">{sessions.map((item) => <button key={item.session_id} type="button" onClick={() => selectSession(item.session_id)} className={`w-full rounded-xl px-3 py-2 text-left text-xs ${sessionId === item.session_id ? 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}><span className="block truncate font-semibold">{item.subject || 'General question'}</span><span className="mt-0.5 block text-[10px] opacity-70">{new Date(item.created_at).toLocaleDateString()}</span></button>)}</div> : <p className="text-xs text-slate-500">Saved conversations will appear here.</p>}
      </Panel>
      <Panel className="flex min-h-[520px] flex-col">
        <div className="flex-1 space-y-3 overflow-y-auto pb-4">{messages.length ? messages.map((message, index) => <div key={`${message.created_at || 'new'}-${index}`} className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${message.role === 'user' ? 'ml-auto bg-indigo-600 text-white' : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'}`}><p className="mb-1 text-[10px] font-bold uppercase opacity-65">{message.role === 'user' ? userName(profile, user) : 'StudyMate Tutor'}</p><p className="whitespace-pre-wrap">{message.content}</p></div>) : <div className="grid h-full min-h-[250px] place-items-center text-center"><div><Bot className="mx-auto h-10 w-10 text-indigo-500" /><p className="mt-3 font-semibold text-slate-800 dark:text-slate-200">What are you studying today?</p><p className="mt-1 text-xs text-slate-500">Ask for a clear explanation, a worked example, or step-by-step help.</p></div></div>}{loading && <p className="flex items-center gap-2 text-xs text-slate-500"><LoaderCircle className="h-4 w-4 animate-spin" />Tutor is preparing an answer…</p>}</div>
        <form onSubmit={(event) => void sendQuestion(event)} className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800"><div className="grid gap-3 sm:grid-cols-[180px_1fr]"><input className={fieldClass} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Subject (optional)" maxLength={100} /><input className={fieldClass} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Ask an academic question…" maxLength={4000} required /></div><div className="flex justify-end"><Button type="submit" disabled={loading || !prompt.trim()} isLoading={loading} leftIcon={<Send className="h-4 w-4" />}>Ask tutor</Button></div></form>
      </Panel>
    </div>
  </div>;
}

type LearningDocument = { id: string; title: string; original_filename: string; content_type: string; status: string; created_at: string };

export function PdfRagWorkspace() {
  const { user } = useAuth();
  const [documents, setDocuments] = useState<LearningDocument[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<{ text: string; sources: Array<{ index: number; title: string; page: number | null; section: number }> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const loadDocuments = useCallback(async () => {
    if (!user?.id) return;
    const { data, error } = await supabase.from('student_learning_documents').select('id, title, original_filename, content_type, status, created_at')
      .eq('user_id', user.id).order('created_at', { ascending: false });
    if (error) setNotice({ type: 'error', text: `Documents could not be loaded: ${error.message}. Apply the academic learning migration if these tables are missing.` });
    else { setDocuments(data || []); if (!selectedId && data?.length) setSelectedId(data[0].id); }
  }, [selectedId, user?.id]);
  useEffect(() => { void loadDocuments(); }, [loadDocuments]);

  const uploadDocument = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file || !user?.id) return;
    const extension = file.name.toLowerCase().split('.').pop();
    const mimeByExtension: Record<string, string> = {
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      txt: 'text/plain',
    };
    if (!extension || !mimeByExtension[extension] || (file.type && file.type !== mimeByExtension[extension])) {
      setNotice({ type: 'error', text: 'Upload a PDF, DOCX, or plain-text academic document with a matching file type.' }); return;
    }
    if (!file.size || file.size > 12_000_000) { setNotice({ type: 'error', text: 'Choose a document up to 12 MB.' }); return; }
    setLoading(true); setNotice(null);
    const id = crypto.randomUUID(); const path = `${user.id}/documents/${id}/${encodeURIComponent(file.name)}`;
    const contentType = mimeByExtension[extension];
    try {
      const { error: storageError } = await supabase.storage.from('academic-files').upload(path, file, { upsert: false, contentType });
      if (storageError) throw storageError;
      const { data, error } = await supabase.from('student_learning_documents').insert({
        id, user_id: user.id, title: file.name.replace(/\.[^.]+$/, ''), original_filename: file.name,
        content_type: contentType, storage_bucket: 'academic-files', storage_path: path, status: 'uploaded',
      }).select('id').single();
      if (error || !data) {
        await supabase.storage.from('academic-files').remove([path]);
        throw error || new Error('Document metadata was not returned.');
      }
      setSelectedId(data.id);
      const result = await requestLearningApi<{ chunkCount: number }>({ action: 'rag-index', documentId: data.id });
      setNotice({ type: 'success', text: `Document indexed into ${result.chunkCount} searchable sections.` });
      await loadDocuments();
      if (user?.id) await logLearningActivity(user.id, 'document_indexed', 'Academic document indexed', { documentId: data.id });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? `The document could not be uploaded or indexed: ${error.message}` : 'The document could not be uploaded or indexed.' });
      await loadDocuments();
    } finally { setLoading(false); setFile(null); }
  };

  const askDocument = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedId || !question.trim()) return;
    setLoading(true); setNotice(null); setAnswer(null);
    try {
      const result = await requestLearningApi<{ answer: string; sources: Array<{ index: number; title: string; page: number | null; section: number }> }>({ action: 'rag-ask', documentId: selectedId, question });
      setAnswer({ text: result.answer, sources: result.sources }); setQuestion('');
      if (user?.id) await logLearningActivity(user.id, 'document_question', 'Asked about an academic document', { documentId: selectedId });
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'The document question could not be answered.' }); }
    finally { setLoading(false); }
  };

  const deleteDocument = async (document: LearningDocument) => {
    if (!user?.id || !window.confirm(`Delete “${document.title}” and its indexed sections?`)) return;
    const selected = documents.find((item) => item.id === document.id);
    const { data: metadata, error: metadataError } = await supabase.from('student_learning_documents').select('storage_path').eq('id', document.id).eq('user_id', user.id).maybeSingle();
    if (metadataError || !metadata) { setNotice({ type: 'error', text: `The document could not be verified before deletion: ${metadataError?.message || 'record not found'}` }); return; }
    const { error: removeError } = await supabase.storage.from('academic-files').remove([metadata.storage_path]);
    if (removeError) { setNotice({ type: 'error', text: `The stored file could not be removed: ${removeError.message}` }); return; }
    const { error } = await supabase.from('student_learning_documents').delete().eq('id', document.id).eq('user_id', user.id);
    if (error) { setNotice({ type: 'error', text: `The document record could not be removed: ${error.message}` }); return; }
    setNotice({ type: 'success', text: 'Document and indexed sections deleted.' });
    if (selectedId === document.id) setSelectedId('');
    void loadDocuments();
  };

  const selectedDocument = documents.find((document) => document.id === selectedId);
  return <div className="space-y-5">
    <ModuleHeading icon={FileText} title="AI PDF / RAG" description="Upload a private academic document, index its text, then ask questions answered from retrieved passages with source references." />
    <NoticeView notice={notice} />
    <div className="grid gap-5 lg:grid-cols-[minmax(260px,0.85fr)_minmax(0,1.15fr)]">
      <div className="space-y-5"><Panel><h2 className="mb-3 font-bold text-slate-900 dark:text-white">Add a study document</h2><form onSubmit={(event) => void uploadDocument(event)} className="space-y-3"><input className={fieldClass} type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={(event) => setFile(event.target.files?.[0] || null)} /><p className="text-xs text-slate-500">PDF, DOCX, or TXT · 12 MB max · stored privately in your account.</p><Button type="submit" disabled={!file || loading} isLoading={loading} leftIcon={<Upload className="h-4 w-4" />}>Upload and index</Button></form></Panel>
        <Panel><h2 className="mb-3 font-bold text-slate-900 dark:text-white">Your documents</h2>{documents.length ? <div className="space-y-2">{documents.map((document) => <div key={document.id} className={`rounded-xl border p-3 ${selectedId === document.id ? 'border-indigo-400 bg-indigo-50/60 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-800'}`}><div className="flex items-start justify-between gap-2"><button type="button" onClick={() => { setSelectedId(document.id); setAnswer(null); }} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold text-slate-900 dark:text-white">{document.title}</span><span className="text-[11px] text-slate-500">{document.status} · {new Date(document.created_at).toLocaleDateString()}</span></button><button type="button" onClick={() => void deleteDocument(document)} className="text-xs font-semibold text-rose-600 hover:underline">Delete</button></div></div>)}</div> : <p className="text-sm text-slate-500">No documents uploaded yet.</p>}</Panel></div>
      <Panel className="min-h-[420px]"><h2 className="font-bold text-slate-900 dark:text-white">Ask from your material</h2><p className="mt-1 text-xs text-slate-500">Answers use retrieved text from your selected document. If no passage supports the answer, the tutor will say so.</p>
        <form onSubmit={(event) => void askDocument(event)} className="mt-4 flex flex-col gap-2 sm:flex-row"><select className={fieldClass} value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setAnswer(null); }}><option value="">Select an indexed document</option>{documents.filter((document) => document.status === 'indexed').map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}</select><input className={fieldClass} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask a question from this document" maxLength={4000} disabled={!selectedDocument || loading} required /><Button type="submit" disabled={!selectedDocument || !question.trim() || loading} isLoading={loading}>Ask</Button></form>
        {answer && <div className="mt-5 rounded-2xl bg-slate-50 p-4 dark:bg-slate-800/60"><p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-100">{answer.text}</p><div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-700"><p className="text-xs font-bold uppercase tracking-wider text-slate-500">Retrieved sources</p>{answer.sources.length ? <ul className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-300">{answer.sources.map((source) => <li key={source.index}>[{source.index}] {source.title}{source.page ? ` · page ${source.page}` : ` · section ${source.section}`}</li>)}</ul> : <p className="mt-1 text-xs text-slate-500">No relevant passage was found in the indexed material.</p>}</div></div>}
      </Panel>
    </div>
  </div>;
}

export function QuizWorkspace({ title = 'Quiz & Mock Test' }: { title?: string }) {
  const module = title === 'Mock Test' ? 'mock-test' : 'quiz';
  return <PracticeWorkspace module={module} title={title} description={module === 'mock-test' ? 'Take a timed mock assessment, submit your answers, and review your explanations and saved result.' : 'Generate a subject or topic quiz, answer multiple-choice questions, and review saved scores and explanations.'} />;
}

export function AptitudeWorkspace() {
  return <PracticeWorkspace module="aptitude" aptitude title="Aptitude Practice" description="Generate real practice questions for quantitative aptitude, logical reasoning, or verbal ability, then save and review your results." />;
}

type PaperRow = { id: string; title: string; subject: string; semester: string | null; academic_year: string | null; original_filename: string; content_type: string; storage_path: string; created_at: string };

export function QuestionPaperHubWorkspace() {
  const { user, profile } = useAuth();
  const [papers, setPapers] = useState<PaperRow[]>([]);
  const [subject, setSubject] = useState(''); const [title, setTitle] = useState('');
  const [semester, setSemester] = useState(profile?.semester || ''); const [year, setYear] = useState('');
  const [file, setFile] = useState<File | null>(null); const [search, setSearch] = useState(''); const [filterSemester, setFilterSemester] = useState(''); const [filterYear, setFilterYear] = useState('');
  const [loading, setLoading] = useState(false); const [notice, setNotice] = useState<Notice>(null);
  const semesters = useMemo(() => YEAR_OPTIONS.flatMap((option) => getSemestersForYear(option)), []);
  const loadPapers = useCallback(async () => {
    if (!user?.id) return;
    const { data, error } = await supabase.from('student_question_papers').select('id, title, subject, semester, academic_year, original_filename, content_type, storage_path, created_at').eq('user_id', user.id).order('created_at', { ascending: false });
    if (error) setNotice({ type: 'error', text: `Question papers could not be loaded: ${error.message}. Apply the academic learning migration if these tables are missing.` });
    else setPapers(data || []);
  }, [user?.id]);
  useEffect(() => { void loadPapers(); }, [loadPapers]);
  const uploadPaper = async (event: React.FormEvent) => {
    event.preventDefault(); if (!file || !user?.id) return;
    const extension = file.name.toLowerCase().split('.').pop();
    const types: Record<string, string> = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword' };
    if (!extension || !types[extension] || (file.type && file.type !== types[extension])) { setNotice({ type: 'error', text: 'Choose a PDF, DOC, or DOCX question paper with its matching file type.' }); return; }
    if (!file.size || file.size > 20 * 1024 * 1024) { setNotice({ type: 'error', text: 'Question papers must be no larger than 20 MB.' }); return; }
    if (!subject.trim()) { setNotice({ type: 'error', text: 'Enter a subject before uploading a question paper.' }); return; }
    setLoading(true); setNotice(null); const id = crypto.randomUUID(); const path = `${user.id}/papers/${id}/${encodeURIComponent(file.name)}`;
    try {
      const { error: uploadError } = await supabase.storage.from('academic-files').upload(path, file, { upsert: false, contentType: types[extension] });
      if (uploadError) throw uploadError;
      const { error } = await supabase.from('student_question_papers').insert({ id, user_id: user.id, title: title.trim() || file.name.replace(/\.[^.]+$/, ''), subject: subject.trim(), semester: semester || null, academic_year: year || null, original_filename: file.name, content_type: types[extension], storage_bucket: 'academic-files', storage_path: path });
      if (error) { await supabase.storage.from('academic-files').remove([path]); throw error; }
      setNotice({ type: 'success', text: 'Question paper uploaded to your private repository.' }); setTitle(''); setSubject(''); setFile(null); await loadPapers();
      await logLearningActivity(user.id, 'paper_uploaded', 'Uploaded a question paper', { subject: subject.trim(), semester, academicYear: year || null });
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? `Question paper upload failed: ${error.message}` : 'Question paper upload failed.' }); }
    finally { setLoading(false); }
  };
  const visiblePapers = papers.filter((paper) => (!search || `${paper.subject} ${paper.title} ${paper.original_filename}`.toLowerCase().includes(search.toLowerCase()))
    && (!filterSemester || paper.semester === filterSemester) && (!filterYear || paper.academic_year === filterYear));
  const downloadPaper = async (paper: PaperRow) => {
    if (!user?.id) return;
    const { data, error } = await supabase.storage.from('academic-files').createSignedUrl(paper.storage_path, 60);
    if (error || !data?.signedUrl) { setNotice({ type: 'error', text: `Question paper download failed: ${error?.message || 'Storage did not return a download link.'}` }); return; }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  };
  const deletePaper = async (paper: PaperRow) => {
    if (!user?.id || !window.confirm(`Delete “${paper.title}” from your question paper hub?`)) return;
    const { error: storageError } = await supabase.storage.from('academic-files').remove([paper.storage_path]);
    if (storageError) { setNotice({ type: 'error', text: `The paper file could not be deleted: ${storageError.message}` }); return; }
    const { error } = await supabase.from('student_question_papers').delete().eq('id', paper.id).eq('user_id', user.id);
    if (error) { setNotice({ type: 'error', text: `The paper record could not be deleted: ${error.message}` }); return; }
    setNotice({ type: 'success', text: 'Question paper removed.' }); void loadPapers();
  };
  return <div className="space-y-5">
    <ModuleHeading icon={BookOpen} title="Question Paper Hub" description="Upload, organize, search, preview, and download question papers in your private student repository." />
    <NoticeView notice={notice} />
    <Panel><h2 className="mb-4 font-bold text-slate-900 dark:text-white">Add a question paper</h2><form onSubmit={(event) => void uploadPaper(event)} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"><input className={fieldClass} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Paper title (optional)" maxLength={160} /><input className={fieldClass} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Subject" maxLength={120} required /><select className={fieldClass} value={semester} onChange={(event) => setSemester(event.target.value)}><option value="">Semester (optional)</option>{semesters.map((value) => <option key={value}>{value}</option>)}</select><select className={fieldClass} value={year} onChange={(event) => setYear(event.target.value)}><option value="">Academic year (optional)</option>{Array.from({ length: 12 }, (_, index) => `${new Date().getFullYear() - index}-${String(new Date().getFullYear() - index + 1).slice(-2)}`).map((value) => <option key={value}>{value}</option>)}</select><input className={fieldClass} type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => setFile(event.target.files?.[0] || null)} required /><div className="flex items-center"><Button type="submit" disabled={!file || loading} isLoading={loading} leftIcon={<Upload className="h-4 w-4" />}>Upload paper</Button></div></form></Panel>
    <Panel><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><input className={fieldClass} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search subject or title" /><select className={fieldClass} value={filterSemester} onChange={(event) => setFilterSemester(event.target.value)}><option value="">All semesters</option>{semesters.map((value) => <option key={value}>{value}</option>)}</select><select className={fieldClass} value={filterYear} onChange={(event) => setFilterYear(event.target.value)}><option value="">All academic years</option>{[...new Set(papers.map((paper) => paper.academic_year).filter((value): value is string => !!value))].sort().map((value) => <option key={value}>{value}</option>)}</select><p className="flex items-center text-sm text-slate-500">{visiblePapers.length} paper{visiblePapers.length === 1 ? '' : 's'} in your library</p></div>
      <div className="mt-4 grid gap-3 md:grid-cols-2">{visiblePapers.map((paper) => <article key={paper.id} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="truncate font-semibold text-slate-900 dark:text-white">{paper.title}</h3><p className="mt-1 text-xs text-slate-500">{paper.subject} · {paper.semester || 'Semester not set'} · {paper.academic_year || 'Year not set'}</p><p className="mt-1 truncate text-[11px] text-slate-500">{paper.original_filename}</p></div><FileText className="h-5 w-5 shrink-0 text-indigo-500" /></div><div className="mt-4 flex gap-2"><Button size="sm" variant="outline" leftIcon={<ArrowDownToLine className="h-4 w-4" />} onClick={() => void downloadPaper(paper)}>Preview / Download</Button><button type="button" onClick={() => void deletePaper(paper)} className="rounded-xl px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30">Delete</button></div></article>)}{!visiblePapers.length && <p className="py-6 text-sm text-slate-500">No matching papers in your private repository.</p>}</div>
    </Panel>
  </div>;
}

export function AnalyticsWorkspace() {
  const { user } = useAuth();
  const [attempts, setAttempts] = useState<Array<{ id: string; module: string; subject: string; score: number; total_questions: number; created_at: string }>>([]);
  const [tasks, setTasks] = useState<Array<{ subject: string; completion_status: string }>>([]);
  const [activity, setActivity] = useState<Array<{ id: string; title: string; created_at: string }>>([]);
  const [notice, setNotice] = useState<Notice>(null); const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true); setNotice(null);
    const [attemptRows, taskRows, activityRows] = await Promise.all([
      supabase.from('student_quiz_attempts').select('id, module, subject, score, total_questions, created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
      supabase.from('exam_study_tasks').select('subject, completion_status').eq('user_id', user.id),
      supabase.from('student_learning_activity').select('id, title, created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(10),
    ]);
    const errors = [attemptRows.error, taskRows.error, activityRows.error].filter(Boolean);
    if (errors.length) setNotice({ type: 'error', text: `Some analytics could not be loaded: ${errors[0]?.message}. Apply the academic learning migration for learning history tables.` });
    setAttempts(attemptRows.data || []); setTasks(taskRows.data || []); setActivity(activityRows.data || []); setLoading(false);
  }, [user?.id]);
  useEffect(() => { void load(); }, [load]);
  const average = attempts.length ? Math.round(attempts.reduce((sum, attempt) => sum + attempt.score / attempt.total_questions, 0) / attempts.length * 100) : null;
  const bySubject = [...new Set(attempts.map((attempt) => attempt.subject))].map((subject) => {
    const rows = attempts.filter((attempt) => attempt.subject === subject);
    const score = Math.round(rows.reduce((sum, row) => sum + row.score / row.total_questions, 0) / rows.length * 100);
    return { subject, score, count: rows.length };
  }).sort((a, b) => b.count - a.count);
  const completed = tasks.filter((task) => task.completion_status === 'completed').length;
  return <div className="space-y-5"><ModuleHeading icon={Trophy} title="Progress & Analytics" description="Your quiz, aptitude, study-task, and learning activity history from your account. No sample statistics are shown." /><NoticeView notice={notice} />
    <div className="grid gap-3 sm:grid-cols-3"><Panel><p className="text-xs text-slate-500">Saved quiz attempts</p><p className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">{loading ? '…' : attempts.length}</p></Panel><Panel><p className="text-xs text-slate-500">Average score</p><p className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">{loading ? '…' : average === null ? '—' : `${average}%`}</p></Panel><Panel><p className="text-xs text-slate-500">Completed study tasks</p><p className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">{loading ? '…' : tasks.length ? `${completed}/${tasks.length}` : '—'}</p></Panel></div>
    <Panel><h2 className="mb-4 font-bold text-slate-900 dark:text-white">Subject practice scores</h2>{bySubject.length ? <div className="space-y-4">{bySubject.map(({ subject, score, count }) => <div key={subject}><div className="mb-1 flex justify-between text-xs"><span className="font-semibold text-slate-800 dark:text-slate-200">{subject} · {count} attempts</span><span className="text-slate-500">{score}% average</span></div><div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-indigo-600" style={{ width: `${score}%` }} /></div></div>)}</div> : <p className="text-sm text-slate-500">Complete a saved quiz or aptitude attempt to see subject progress.</p>}</Panel>
    <Panel><h2 className="mb-3 font-bold text-slate-900 dark:text-white">Recent learning activity</h2>{activity.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{activity.map((item) => <div key={item.id} className="py-3"><p className="text-sm font-medium text-slate-800 dark:text-slate-200">{item.title}</p><p className="mt-0.5 text-xs text-slate-500">{new Date(item.created_at).toLocaleString()}</p></div>)}</div> : <p className="text-sm text-slate-500">No learning activity has been recorded yet.</p>}</Panel>
  </div>;
}

type ArenaState = { id: string; roomCode: string; hostId: string; status: 'waiting' | 'active' | 'finished'; questions: Array<{ question: string; options: string[] }>; currentQuestion: number; questionSeconds: number; questionStartedAt: string | null; answered: boolean; participants: Array<{ userId: string; name: string; score: number }> };

export function LiveQuizArenaWorkspace() {
  const { user, profile } = useAuth();
  const [subject, setSubject] = useState(''); const [roomCode, setRoomCode] = useState(''); const [displayName, setDisplayName] = useState(userName(profile, user));
  const [room, setRoom] = useState<ArenaState | null>(null); const [loading, setLoading] = useState(false); const [secondsLeft, setSecondsLeft] = useState(0); const [notice, setNotice] = useState<Notice>(null);
  const advancedRef = useRef(false);
  const isHost = room?.hostId === user?.id;
  const refreshRoom = useCallback(async (roomId: string) => {
    const { data, error } = await supabase.rpc('get_quiz_arena_state', { p_room_id: roomId });
    if (error) { setNotice({ type: 'error', text: `Room state could not be refreshed: ${error.message}` }); return; }
    setRoom(data as ArenaState);
  }, []);
  useEffect(() => {
    if (!room?.id || room.status === 'finished') return;
    const poll = window.setInterval(() => { void refreshRoom(room.id); }, 1500);
    return () => window.clearInterval(poll);
  }, [room?.id, room?.status, refreshRoom]);
  useEffect(() => {
    if (!room || room.status !== 'active' || !room.questionStartedAt) return;
    const update = () => {
      const elapsed = Math.floor((Date.now() - new Date(room.questionStartedAt!).getTime()) / 1000);
      const remaining = Math.max(0, room.questionSeconds - elapsed); setSecondsLeft(remaining);
      if (!remaining && isHost && !advancedRef.current) {
        advancedRef.current = true;
        void supabase.rpc('advance_quiz_arena', { p_room_id: room.id }).then(({ error }) => {
          if (error) setNotice({ type: 'error', text: `Question could not be advanced: ${error.message}` });
          void refreshRoom(room.id); advancedRef.current = false;
        });
      }
    };
    update(); const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [room?.id, room?.status, room?.questionStartedAt, room?.questionSeconds, isHost, refreshRoom]);

  const createRoom = async (event: React.FormEvent) => {
    event.preventDefault(); if (!user?.id || !subject.trim()) return;
    setLoading(true); setNotice(null);
    try {
      const generated = await requestLearningApi<{ questions: GeneratedQuestion[] }>({ action: 'quiz-generate', subject, topic: 'mixed review', difficulty: 'Intermediate', count: 8 });
      let createdRoom: string | null = null;
      for (let attempt = 0; attempt < 3 && !createdRoom; attempt += 1) {
        const code = Math.random().toString(36).slice(2, 8).toUpperCase();
        const { data, error } = await supabase.rpc('create_quiz_arena_room', {
          p_room_code: code, p_display_name: displayName,
          p_questions: generated.questions.map((question) => ({ question: question.question, options: question.choices, answerIndex: question.answerIndex, explanation: question.explanation })),
          p_question_seconds: 20,
        });
        if (!error) { createdRoom = data as string; setRoomCode(code); }
        else if (!String(error.message).toLowerCase().includes('duplicate')) throw error;
      }
      if (!createdRoom) throw new Error('A unique room code could not be reserved. Try again.');
      await logLearningActivity(user.id, 'arena_created', 'Created a live quiz room', { subject, roomCode });
      await refreshRoom(createdRoom);
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'The room could not be created.' }); }
    finally { setLoading(false); }
  };

  const joinRoom = async (event: React.FormEvent) => {
    event.preventDefault(); if (!user?.id || roomCode.trim().length !== 6) return;
    setLoading(true); setNotice(null);
    try {
      const { data, error } = await supabase.rpc('join_quiz_arena', { p_room_code: roomCode.toUpperCase(), p_display_name: displayName });
      if (error) throw error;
      await refreshRoom(data as string);
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? `Could not join room: ${error.message}` : 'Could not join the room.' }); }
    finally { setLoading(false); }
  };
  const startRoom = async () => {
    if (!room) return; setLoading(true); setNotice(null);
    const { error } = await supabase.rpc('start_quiz_arena', { p_room_id: room.id });
    if (error) setNotice({ type: 'error', text: `Room could not start: ${error.message}` }); else await refreshRoom(room.id);
    setLoading(false);
  };
  const answerQuestion = async (answerIndex: number) => {
    if (!room) return; setLoading(true); setNotice(null);
    const { data, error } = await supabase.rpc('submit_quiz_arena_answer', { p_room_id: room.id, p_answer_index: answerIndex });
    if (error) setNotice({ type: 'error', text: `Answer was not recorded: ${error.message}` });
    else setNotice({ type: 'success', text: data?.accepted ? 'Answer recorded.' : 'Your answer was already recorded for this question.' });
    await refreshRoom(room.id); setLoading(false);
  };
  const advanceQuestion = async () => {
    if (!room) return; setLoading(true); const { error } = await supabase.rpc('advance_quiz_arena', { p_room_id: room.id });
    if (error) setNotice({ type: 'error', text: `Question could not be advanced: ${error.message}` }); else await refreshRoom(room.id); setLoading(false);
  };
  const leaveRoom = () => { setRoom(null); setRoomCode(''); setSubject(''); setNotice(null); };
  const currentQuestion = room?.questions[room.currentQuestion];
  return <div className="space-y-5"><ModuleHeading icon={Users} title="Live Quiz Arena" description="Create or join a room, compete in timed questions, and follow a server-scored leaderboard. Room state is synchronized by authenticated Supabase RPC polling." /><NoticeView notice={notice} />
    {!room ? <div className="grid gap-5 lg:grid-cols-2"><Panel><h2 className="mb-3 font-bold text-slate-900 dark:text-white">Create a room</h2><form onSubmit={(event) => void createRoom(event)} className="space-y-3"><input className={fieldClass} value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Display name" maxLength={60} required /><input className={fieldClass} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Subject" maxLength={100} required /><Button type="submit" disabled={loading || !subject.trim()} isLoading={loading} leftIcon={<Sparkles className="h-4 w-4" />}>Generate quiz and create room</Button></form><p className="mt-3 text-xs text-slate-500">A server-generated room quiz and one-time room code are created for authenticated students.</p></Panel><Panel><h2 className="mb-3 font-bold text-slate-900 dark:text-white">Join a room</h2><form onSubmit={(event) => void joinRoom(event)} className="space-y-3"><input className={fieldClass} value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Display name" maxLength={60} required /><input className={`${fieldClass} uppercase tracking-[0.3em]`} value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} placeholder="6-character code" maxLength={6} required /><Button type="submit" variant="outline" disabled={loading || roomCode.length !== 6} isLoading={loading}>Join room</Button></form></Panel></div>
      : <div className="grid gap-5 lg:grid-cols-[1fr_300px]"><Panel className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wider text-indigo-600">Room code</p><p className="font-mono text-2xl font-extrabold tracking-[0.2em] text-slate-900 dark:text-white">{room.roomCode}</p></div><div className="flex items-center gap-2"><span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold capitalize dark:bg-slate-800">{room.status}</span><Button size="sm" variant="outline" onClick={leaveRoom}>Leave</Button></div></div>
        {room.status === 'waiting' && <div className="rounded-2xl bg-indigo-50 p-5 dark:bg-indigo-950/30"><p className="font-bold text-slate-900 dark:text-white">Waiting for players</p><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Share the six-character code. The host can start when everyone has joined.</p>{isHost && <Button className="mt-4" disabled={loading} isLoading={loading} onClick={() => void startRoom()}>Start quiz</Button>}</div>}
        {room.status === 'active' && currentQuestion && <div className="space-y-4"><div className="flex items-center justify-between text-xs text-slate-500"><span>Question {room.currentQuestion + 1} of {room.questions.length}</span><span className="flex items-center gap-1 font-mono"><Clock3 className="h-3.5 w-3.5" />{secondsLeft}s</span></div><h2 className="text-lg font-bold text-slate-900 dark:text-white">{currentQuestion.question}</h2><div className="grid gap-2 sm:grid-cols-2">{currentQuestion.options.map((option, index) => <button key={index} type="button" disabled={room.answered || loading || secondsLeft <= 0} onClick={() => void answerQuestion(index)} className="rounded-xl border border-slate-200 p-4 text-left text-sm hover:border-indigo-400 hover:bg-indigo-50 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-indigo-950/30">{option}</button>)}</div>{room.answered && <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">Your answer is locked in.</p>}{isHost && <Button variant="outline" disabled={loading || secondsLeft > 0} onClick={() => void advanceQuestion()}>{room.currentQuestion + 1 === room.questions.length ? 'Finish quiz' : 'Next question'}</Button>}</div>}
        {room.status === 'finished' && <div className="rounded-2xl bg-emerald-50 p-5 dark:bg-emerald-950/30"><p className="font-bold text-slate-900 dark:text-white">Final leaderboard</p><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Scores were calculated and stored by the database.</p></div>}
      </Panel><Panel><h2 className="mb-3 flex items-center gap-2 font-bold text-slate-900 dark:text-white"><Trophy className="h-4 w-4 text-amber-500" />Leaderboard</h2>{room.participants.length ? <ol className="space-y-2">{room.participants.map((player, index) => <li key={player.userId} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/60"><span className="truncate text-sm"><span className="mr-2 text-xs text-slate-400">{index + 1}</span>{player.name}{player.userId === user?.id ? ' (you)' : ''}</span><strong className="ml-2 text-sm text-indigo-700 dark:text-indigo-300">{player.score}</strong></li>)}</ol> : <p className="text-sm text-slate-500">Participants appear here after joining.</p>}<p className="mt-4 text-[11px] text-slate-500">Updates refresh automatically. The answer key is never returned to participants.</p></Panel></div>}
  </div>;
}

