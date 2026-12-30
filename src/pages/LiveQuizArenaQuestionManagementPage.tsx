import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ImagePlus, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import {
  generateLiveQuizQuestions,
  getLiveQuizDraft,
  getLiveQuizQuestionImageUrl,
  getLiveQuizQuestions,
  removeLiveQuizQuestionImages,
  saveLiveQuizQuestions,
  uploadLiveQuizQuestionImage,
  type LiveQuizDraft,
  type LiveQuizQuestion,
} from '../services/liveQuizArena/liveQuizArenaService';
import {
  parseLiveQuizQuestionSet,
  resolveLiveQuizQuestionGenerationInput,
  type LiveQuizDifficulty,
  type LiveQuizQuestionGenerationRequest,
  type LiveQuizQuestionInput,
} from '../../supabase/functions/_shared/liveQuizArenaQuestions';
import { useLiveQuizArenaAdmin } from './LiveQuizArenaAdminLayout';

interface QuestionFormState {
  question_text: string;
  options: [string, string, string, string];
  correct_option: string;
  explanation: string;
  marks: string;
  negative_marks: string;
  difficulty: LiveQuizDifficulty;
  question_image_path: string | null;
}

interface GenerationFormState {
  difficulty: LiveQuizDifficulty;
  question_count: string;
}

interface GeneratedCandidate extends LiveQuizQuestionInput {
  id: string;
  accepted: boolean;
  generation: LiveQuizQuestionGenerationRequest;
}

const difficultyOptions: LiveQuizDifficulty[] = ['beginner', 'intermediate', 'advanced'];

function emptyQuestionForm(quiz: LiveQuizDraft): QuestionFormState {
  return {
    question_text: '',
    options: ['', '', '', ''],
    correct_option: '0',
    explanation: '',
    marks: String(quiz.marks_per_question),
    negative_marks: String(quiz.negative_marking ? quiz.negative_marks : 0),
    difficulty: 'beginner',
    question_image_path: null,
  };
}

function formFromQuestion(question: LiveQuizQuestion): QuestionFormState {
  return {
    question_text: question.question_text,
    options: [...question.options] as QuestionFormState['options'],
    correct_option: String(question.correct_option),
    explanation: question.explanation,
    marks: String(question.marks),
    negative_marks: String(question.negative_marks),
    difficulty: question.difficulty,
    question_image_path: question.question_image_path,
  };
}

function questionFromForm(form: QuestionFormState, id?: string): LiveQuizQuestionInput {
  return {
    ...(id ? { id } : {}),
    question_text: form.question_text.trim(),
    options: form.options.map((option) => option.trim()) as QuestionFormState['options'],
    correct_option: Number(form.correct_option),
    explanation: form.explanation.trim(),
    marks: Number(form.marks),
    negative_marks: Number(form.negative_marks),
    difficulty: form.difficulty,
    question_image_path: form.question_image_path,
  };
}

function questionFormError(question: LiveQuizQuestionInput, quiz: LiveQuizDraft): string {
  const parsed = parseLiveQuizQuestionSet([question], {
    question_count: quiz.question_count + 1,
    total_marks: quiz.total_marks,
    negative_marking: quiz.negative_marking,
  });
  return parsed.ok ? '' : parsed.error;
}

function formatMarks(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export const LiveQuizArenaQuestionManagementPage: React.FC = () => {
  const { quizId = '' } = useParams<{ quizId: string }>();
  const { colleges } = useLiveQuizArenaAdmin();
  const [quiz, setQuiz] = useState<LiveQuizDraft | null>(null);
  const [questions, setQuestions] = useState<LiveQuizQuestion[]>([]);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [imageWarning, setImageWarning] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<QuestionFormState | null>(null);
  const [editorError, setEditorError] = useState('');
  const [formImageUrl, setFormImageUrl] = useState('');
  const [formImageBusy, setFormImageBusy] = useState(false);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [questionToDelete, setQuestionToDelete] = useState<LiveQuizQuestion | null>(null);
  const [candidates, setCandidates] = useState<GeneratedCandidate[]>([]);
  const [generationForm, setGenerationForm] = useState<GenerationFormState>({
    difficulty: 'beginner',
    question_count: '1',
  });
  const [generating, setGenerating] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const pendingImagePaths = useRef<string[]>([]);

  const collegeName = useMemo(
    () => colleges.find((college) => college.id === quiz?.college_id)?.name || 'College',
    [colleges, quiz?.college_id],
  );
  const questionMarks = useMemo(
    () => Math.round(questions.reduce((sum, question) => sum + question.marks, 0) * 100) / 100,
    [questions],
  );
  const acceptedCandidates = useMemo(
    () => candidates.filter((candidate) => candidate.accepted),
    [candidates],
  );
  const availableSlots = Math.max(0, (quiz?.question_count || 0) - questions.length);
  const generationSlots = Math.max(0, availableSlots - candidates.length);

  const loadPage = async (active: () => boolean) => {
    const [loadedQuiz, loadedQuestions] = await Promise.all([
      getLiveQuizDraft(quizId),
      getLiveQuizQuestions(quizId),
    ]);
    if (!active()) return;
    setQuiz(loadedQuiz);
    setQuestions(loadedQuestions);
    const signed = await Promise.all(loadedQuestions.map(async (question) => {
      if (!question.question_image_path) return null;
      try {
        return [question.id, await getLiveQuizQuestionImageUrl(question.question_image_path)] as const;
      } catch {
        return [question.id, ''] as const;
      }
    }));
    if (active()) {
      setImageUrls(Object.fromEntries(signed.filter((entry): entry is readonly [string, string] => entry !== null)));
      if (signed.some((entry) => entry && !entry[1])) {
        setImageWarning('One or more saved question images could not be previewed. Verify private storage access before hosting.');
      } else {
        setImageWarning('');
      }
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    loadPage(() => active)
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Question management could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [quizId]);

  const openNewQuestion = () => {
    if (!quiz) return;
    setEditingQuestionId(null);
    setEditingCandidateId(null);
    setForm(emptyQuestionForm(quiz));
    setFormImageUrl('');
    setFormOpen(true);
    setEditorError('');
    setError('');
  };

  const openQuestionEditor = (question: LiveQuizQuestion) => {
    setEditingQuestionId(question.id);
    setEditingCandidateId(null);
    setForm(formFromQuestion(question));
    setFormImageUrl(imageUrls[question.id] || '');
    setFormOpen(true);
    setEditorError('');
    setError('');
  };

  const openCandidateEditor = (candidate: GeneratedCandidate) => {
    setEditingQuestionId(null);
    setEditingCandidateId(candidate.id);
    setForm(formFromQuestion({ ...candidate, position: 0 }));
    setFormImageUrl('');
    setFormOpen(true);
    setEditorError('');
    setError('');
  };

  const closeQuestionEditor = async () => {
    const path = form?.question_image_path;
    if (path && pendingImagePaths.current.includes(path) &&
      !questions.some((question) => question.question_image_path === path) &&
      !candidates.some((candidate) => candidate.question_image_path === path)) {
      try {
        await removeLiveQuizQuestionImages([path]);
        pendingImagePaths.current = pendingImagePaths.current.filter((item) => item !== path);
      } catch (cleanupError) {
        setImageWarning(cleanupError instanceof Error ? cleanupError.message : 'An unused uploaded image could not be removed.');
      }
    }
    setFormOpen(false);
    setForm(null);
    setEditingQuestionId(null);
    setEditingCandidateId(null);
    setEditorError('');
  };

  const submitQuestionForm = (event: React.FormEvent) => {
    event.preventDefault();
    if (!quiz || !form) return;
    setEditorError('');
    setError('');
    const candidate = questionFromForm(form, editingQuestionId || editingCandidateId || crypto.randomUUID());
    const validationError = questionFormError(candidate, quiz);
    if (validationError) {
      setEditorError(validationError);
      return;
    }
    if (editingCandidateId) {
      setCandidates((current) => current.map((item) =>
        item.id === editingCandidateId ? { ...candidate, id: item.id, accepted: item.accepted, generation: item.generation } : item,
      ));
    } else {
      const index = questions.findIndex((question) => question.id === editingQuestionId);
      if (index < 0 && questions.length >= quiz.question_count) {
        setEditorError('The configured question count has been reached.');
        return;
      }
      if (index < 0) {
        setQuestions([...questions, { ...candidate, id: candidate.id || crypto.randomUUID(), position: questions.length }]);
      } else {
        setQuestions(questions.map((question, currentIndex) =>
          currentIndex === index ? { ...candidate, id: question.id, position: question.position } : question,
        ));
      }
      if (candidate.id && form.question_image_path) {
        setImageUrls((current) => ({ ...current, [candidate.id as string]: formImageUrl }));
      }
    }
    setFormOpen(false);
    setForm(null);
    setEditingQuestionId(null);
    setEditingCandidateId(null);
  };

  const saveQuestionSet = async () => {
    if (!quiz) return;
    setError('');
    setNotice('');
    const parsed = parseLiveQuizQuestionSet(questions, {
      question_count: quiz.question_count,
      total_marks: quiz.total_marks,
      negative_marking: quiz.negative_marking,
    });
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    try {
      const saved = await saveLiveQuizQuestions(quiz.id, parsed.questions);
      const retained = new Set(parsed.questions
        .map((question) => question.question_image_path)
        .filter((path): path is string => Boolean(path)));
      const unusedUploads = pendingImagePaths.current.filter((path) => !retained.has(path));
      let cleanupNotice = saved.cleanup_warning || '';
      if (unusedUploads.length) {
        try {
          await removeLiveQuizQuestionImages(unusedUploads);
          pendingImagePaths.current = pendingImagePaths.current.filter((path) => retained.has(path));
        } catch (cleanupError) {
          cleanupNotice = cleanupError instanceof Error
            ? cleanupError.message
            : 'Questions were saved, but an unused uploaded image could not be removed.';
        }
      } else {
        pendingImagePaths.current = pendingImagePaths.current.filter((path) => retained.has(path));
      }
      await loadPage(() => true);
      setNotice(cleanupNotice || `Saved ${saved.question_count} questions (${formatMarks(saved.total_marks)} marks).`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Questions could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const addGeneratedQuestions = () => {
    if (!quiz) return;
    const selected = candidates.filter((candidate) => candidate.accepted);
    if (!selected.length) {
      setError('Accept at least one reviewed question before adding it to the quiz.');
      return;
    }
    const next = [...questions, ...selected.map(({ accepted: _accepted, generation: _generation, ...question }) => ({
      ...question,
      position: questions.length,
    }))];
    const parsed = parseLiveQuizQuestionSet(next, {
      question_count: quiz.question_count,
      total_marks: quiz.total_marks,
      negative_marking: quiz.negative_marking,
    });
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setQuestions(next);
    setCandidates((current) => current.filter((candidate) => !candidate.accepted));
    setError('');
    setNotice(`${selected.length} reviewed question${selected.length === 1 ? '' : 's'} added. Save question changes to persist them.`);
  };

  const requestGeneratedQuestions = async (generation: LiveQuizQuestionGenerationRequest) => {
    if (!quiz) return;
    const savedQuiz = await getLiveQuizDraft(generation.quiz_id);
    const resolved = resolveLiveQuizQuestionGenerationInput(generation, savedQuiz);
    if (!resolved.ok) throw new Error(resolved.error);
    const generated = await generateLiveQuizQuestions(resolved.input);
    return generated.map((question) => ({
      ...question,
      id: crypto.randomUUID(),
      accepted: false,
      generation,
    }));
  };

  const generateQuestions = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!quiz) return;
    setError('');
    setNotice('');
    const count = Number(generationForm.question_count);
    if (!Number.isInteger(count) || count < 1 || count > generationSlots) {
      setError('Enter a question count within the remaining quiz slots.');
      return;
    }
    setGenerating(true);
    try {
      const generation: LiveQuizQuestionGenerationRequest = {
        quiz_id: quiz.id,
        difficulty: generationForm.difficulty,
        question_count: count,
      };
      const generated = await requestGeneratedQuestions(generation);
      setCandidates((current) => [...current, ...(generated || [])]);
      setNotice(`${generated?.length || 0} question${generated?.length === 1 ? '' : 's'} generated for review. They have not been added to the quiz.`);
    } catch (generationError) {
      setError(generationError instanceof Error ? generationError.message : 'AI Tutor could not generate questions.');
    } finally {
      setGenerating(false);
    }
  };

  const regenerateCandidate = async (candidate: GeneratedCandidate) => {
    setRegeneratingId(candidate.id);
    setError('');
    try {
      const generation = { ...candidate.generation, question_count: 1 };
      const replacements = await requestGeneratedQuestions(generation);
      if (!replacements?.length) throw new Error('AI Tutor did not return a replacement question.');
      setCandidates((current) => current.map((item) => item.id === candidate.id
        ? { ...replacements[0], id: item.id, generation, accepted: false }
        : item));
    } catch (generationError) {
      setError(generationError instanceof Error ? generationError.message : 'The question could not be regenerated.');
    } finally {
      setRegeneratingId(null);
    }
  };

  const moveQuestion = (index: number, direction: -1 | 1) => {
    setQuestions((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((question, position) => ({ ...question, position }));
    });
  };

  const confirmDeleteQuestion = () => {
    if (!questionToDelete) return;
    setQuestions((current) => current
      .filter((question) => question.id !== questionToDelete.id)
      .map((question, position) => ({ ...question, position })));
    setQuestionToDelete(null);
  };

  const uploadQuestionImage = async (file: File | undefined) => {
    if (!file || !quiz || !form) return;
    setFormImageBusy(true);
    setError('');
    try {
      const path = await uploadLiveQuizQuestionImage(quiz.id, file);
      pendingImagePaths.current = [...pendingImagePaths.current, path];
      setForm((current) => current ? { ...current, question_image_path: path } : current);
      try {
        setFormImageUrl(await getLiveQuizQuestionImageUrl(path));
      } catch {
        setFormImageUrl('');
        setImageWarning('The image was uploaded, but preview access could not be confirmed.');
      }
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Question image upload failed.');
    } finally {
      setFormImageBusy(false);
    }
  };

  const removeFormImage = () => {
    setForm((current) => current ? { ...current, question_image_path: null } : current);
    setFormImageUrl('');
  };

  if (loading) {
    return <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">Loading question workspace…</p>;
  }
  if (error && !quiz) {
    return (
      <div className="space-y-4">
        <Alert variant="error" title="Question workspace unavailable">{error}</Alert>
        <Link to="/live-quiz-arena/admin/quizzes" className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Return to all quizzes</Link>
      </div>
    );
  }
  if (!quiz) return null;
  if (quiz.status !== 'draft') {
    return <Alert variant="warning" title="Quiz is read-only">Question management is available only while the quiz is a draft.</Alert>;
  }

  const config = {
    question_count: quiz.question_count,
    total_marks: quiz.total_marks,
    negative_marking: quiz.negative_marking,
  };
  const savedSetValidation = parseLiveQuizQuestionSet(questions, config);
  const savedSetProblem = savedSetValidation.ok ? '' : savedSetValidation.error;
  const fieldClass = 'mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder:text-slate-500';
  const editingCandidate = candidates.find((candidate) => candidate.id === editingCandidateId);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to={`/live-quiz-arena/admin/quizzes/${quiz.id}/edit`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Back to quiz settings</Link>
          <h2 className="mt-2 text-lg font-bold text-slate-900 dark:text-white">Manage questions</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{quiz.title} · {quiz.subject} · {collegeName}</p>
        </div>
        <Button type="button" onClick={openNewQuestion} disabled={questions.length >= quiz.question_count} leftIcon={<Plus className="h-4 w-4" />}>Add manual question</Button>
      </div>

      {error && <Alert variant="error" title="Question management issue">{error}</Alert>}
      {notice && <Alert variant="success" title="Question workspace">{notice}</Alert>}
      {imageWarning && <Alert variant="warning" title="Question image notice">{imageWarning}</Alert>}

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs text-slate-500 dark:text-slate-400">Questions</p>
          <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">{questions.length} / {quiz.question_count}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs text-slate-500 dark:text-slate-400">Total quiz marks</p>
          <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">{formatMarks(questionMarks)} marks</p>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Auto-summed from questions</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs text-slate-500 dark:text-slate-400">Question order</p>
          <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">Drag-free reorder</p>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Use the up and down controls on each question.</p>
        </div>
      </section>

      {savedSetProblem && (
        <Alert variant="warning" title="Question set needs attention">
          {savedSetProblem} You can continue editing; the server will accept the set only after it matches the quiz configuration.
        </Alert>
      )}

      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white">Quiz questions</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Correct answers are stored separately and shown only in this authorized admin workspace.</p>
          </div>
          <Button type="button" variant="outline" isLoading={saving} disabled={Boolean(savedSetProblem)} onClick={() => void saveQuestionSet()}>Save question changes</Button>
        </div>
        {questions.length ? (
          <div className="space-y-3">
            {questions.map((question, index) => (
              <article key={question.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">Question {index + 1} · {formatMarks(question.marks)} marks · {question.difficulty}</p>
                    <p className="mt-2 whitespace-pre-wrap text-sm font-medium text-slate-900 dark:text-white">{question.question_text}</p>
                    {question.question_image_path && imageUrls[question.id] && <img src={imageUrls[question.id]} alt={`Question ${index + 1}`} className="mt-3 max-h-56 rounded-lg border border-slate-200 object-contain dark:border-slate-700" />}
                    <ol className="mt-3 grid gap-2 sm:grid-cols-2">
                      {question.options.map((option, optionIndex) => (
                        <li key={`${question.id}-${optionIndex}`} className={`rounded-lg px-3 py-2 text-xs ${optionIndex === question.correct_option ? 'bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200' : 'bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>
                          {String.fromCharCode(65 + optionIndex)}. {option}{optionIndex === question.correct_option ? ' · Correct answer' : ''}
                        </li>
                      ))}
                    </ol>
                    {question.explanation && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Explanation: {question.explanation}</p>}
                    <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">Negative marks: {formatMarks(question.negative_marks)}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button type="button" size="sm" variant="ghost" aria-label={`Move question ${index + 1} up`} disabled={index === 0} onClick={() => moveQuestion(index, -1)}><ArrowUp className="h-4 w-4" /></Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Move question ${index + 1} down`} disabled={index === questions.length - 1} onClick={() => moveQuestion(index, 1)}><ArrowDown className="h-4 w-4" /></Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => openQuestionEditor(question)}>Edit</Button>
                    <Button type="button" size="sm" variant="danger" aria-label={`Delete question ${index + 1}`} onClick={() => setQuestionToDelete(question)}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">No questions have been added to this draft.</p>
        )}
      </section>

      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h3 className="flex items-center gap-2 font-bold text-slate-900 dark:text-white"><Sparkles className="h-4 w-4 text-indigo-500" />Generate with AI Tutor</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Uses the saved quiz topic and configured marks. Generated questions remain private candidates until you review and add them.</p>
        </div>
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-3 text-sm dark:border-indigo-900/60 dark:bg-indigo-950/20">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Saved quiz topic</span>
          <span className="mt-1 block font-medium text-slate-900 dark:text-white">{quiz.subject || 'No topic saved'}</span>
        </div>
        <form onSubmit={(event) => void generateQuestions(event)} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Difficulty
            <select value={generationForm.difficulty} onChange={(event) => setGenerationForm({ ...generationForm, difficulty: event.target.value as LiveQuizDifficulty })} className={fieldClass}>
              {difficultyOptions.map((difficulty) => <option key={difficulty} value={difficulty}>{difficulty}</option>)}
            </select>
          </label>
          <Input label="Questions to generate" type="number" min="1" max={Math.min(30, generationSlots)} step="1" required disabled={generationSlots < 1} value={generationForm.question_count} onChange={(event) => setGenerationForm({ ...generationForm, question_count: event.target.value })} helperText={`${generationSlots} question slot${generationSlots === 1 ? '' : 's'} available, including accepted candidates.`} />
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Question type
            <select value="single_mcq" disabled className={fieldClass}><option value="single_mcq">Single-answer MCQ</option></select>
          </label>
          <p className="self-center text-xs text-slate-500 dark:text-slate-400">
            Marks per question: {quiz.marks_per_question}
          </p>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" isLoading={generating} disabled={generating || generationSlots < 1} leftIcon={<Sparkles className="h-4 w-4" />}>Generate questions for review</Button>
          </div>
        </form>

        {candidates.length > 0 && (
          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="font-semibold text-slate-900 dark:text-white">Review generated questions</h4>
              <Button type="button" size="sm" disabled={!acceptedCandidates.length} onClick={addGeneratedQuestions}>Add {acceptedCandidates.length} accepted</Button>
            </div>
            {candidates.map((candidate, candidateIndex) => (
              <article key={candidate.id} className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/20">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">Candidate {candidateIndex + 1} · {formatMarks(candidate.marks)} marks · {candidate.difficulty}</p>
                    <p className="mt-2 whitespace-pre-wrap text-sm font-medium text-slate-900 dark:text-white">{candidate.question_text}</p>
                    <ol className="mt-3 grid gap-2 sm:grid-cols-2">
                      {candidate.options.map((option, optionIndex) => (
                        <li key={`${candidate.id}-${optionIndex}`} className={`rounded-lg px-3 py-2 text-xs ${optionIndex === candidate.correct_option ? 'bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200' : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                          {String.fromCharCode(65 + optionIndex)}. {option}{optionIndex === candidate.correct_option ? ' · Correct answer' : ''}
                        </li>
                      ))}
                    </ol>
                    {candidate.explanation && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Explanation: {candidate.explanation}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => openCandidateEditor(candidate)}>Edit</Button>
                    <Button type="button" size="sm" variant={candidate.accepted ? 'secondary' : 'primary'} onClick={() => setCandidates((current) => current.map((item) => item.id === candidate.id ? { ...item, accepted: !item.accepted } : item))}>{candidate.accepted ? 'Accepted' : 'Accept'}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={regeneratingId !== null} isLoading={regeneratingId === candidate.id} aria-label={`Regenerate candidate ${candidateIndex + 1}`} onClick={() => void regenerateCandidate(candidate)}><RefreshCw className="h-4 w-4" /></Button>
                    <Button type="button" size="sm" variant="danger" aria-label={`Remove candidate ${candidateIndex + 1}`} onClick={() => setCandidates((current) => current.filter((item) => item.id !== candidate.id))}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <Modal
        isOpen={formOpen && Boolean(form)}
        onClose={() => !formImageBusy && void closeQuestionEditor()}
        title={editingCandidate ? 'Edit generated question' : editingQuestionId ? 'Edit question' : 'Add question'}
        description={editingCandidate ? 'Changes remain in the review list until accepted and added to the draft.' : 'Enter a single-answer multiple-choice question and its private answer key.'}
        maxWidth="xl"
      >
        {form && (
          <form onSubmit={submitQuestionForm} className="max-h-[75vh] space-y-4 overflow-y-auto pr-1">
            {editorError && <Alert variant="error" title="Question is invalid">{editorError}</Alert>}
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Question text
              <textarea required maxLength={2000} rows={3} value={form.question_text} onChange={(event) => setForm({ ...form, question_text: event.target.value })} className={fieldClass} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              {form.options.map((option, index) => (
                <Input
                  key={index}
                  label={`Option ${String.fromCharCode(65 + index)}`}
                  required
                  maxLength={500}
                  value={option}
                  onChange={(event) => setForm((current) => {
                    if (!current) return current;
                    const options = [...current.options] as QuestionFormState['options'];
                    options[index] = event.target.value;
                    return { ...current, options };
                  })}
                />
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Correct answer
                <select value={form.correct_option} onChange={(event) => setForm({ ...form, correct_option: event.target.value })} className={fieldClass}>
                  {form.options.map((option, index) => <option key={index} value={index}>{String.fromCharCode(65 + index)}{option.trim() ? ` · ${option.trim().slice(0, 60)}` : ''}</option>)}
                </select>
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Difficulty
                <select value={form.difficulty} onChange={(event) => setForm({ ...form, difficulty: event.target.value as LiveQuizDifficulty })} className={fieldClass}>
                  {difficultyOptions.map((difficulty) => <option key={difficulty} value={difficulty}>{difficulty}</option>)}
                </select>
              </label>
              <Input label="Marks" type="number" min="0.01" max="999999.99" step="0.01" required value={form.marks} onChange={(event) => setForm({ ...form, marks: event.target.value })} />
              <Input label="Negative marks" type="number" min="0" max={form.marks} step="0.01" disabled={!quiz.negative_marking} value={quiz.negative_marking ? form.negative_marks : '0'} onChange={(event) => setForm({ ...form, negative_marks: event.target.value })} helperText={quiz.negative_marking ? 'Cannot exceed this question’s marks.' : 'Negative marking is disabled for this quiz.'} />
            </div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Explanation (optional)
              <textarea maxLength={2000} rows={2} value={form.explanation} onChange={(event) => setForm({ ...form, explanation: event.target.value })} className={fieldClass} />
            </label>
            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Question image (optional)</p>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                  <ImagePlus className="h-4 w-4" />
                  {formImageBusy ? 'Uploading…' : 'Choose image'}
                  <input type="file" accept="image/jpeg,image/png,image/webp" disabled={formImageBusy} className="sr-only" onChange={(event) => {
                    void uploadQuestionImage(event.target.files?.[0]);
                    event.target.value = '';
                  }} />
                </label>
                {form.question_image_path && <Button type="button" size="sm" variant="ghost" disabled={formImageBusy} onClick={removeFormImage}>Remove image</Button>}
                <span className="text-[11px] text-slate-500 dark:text-slate-400">JPG, PNG, or WebP up to 5 MB; stored privately.</span>
              </div>
              {formImageUrl && <img src={formImageUrl} alt="Question preview" className="max-h-48 rounded-lg border border-slate-200 object-contain dark:border-slate-700" />}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <Button type="button" variant="outline" disabled={formImageBusy} onClick={() => void closeQuestionEditor()}>Cancel</Button>
              <Button type="submit" disabled={formImageBusy}>{editingCandidate ? 'Update candidate' : editingQuestionId ? 'Update question' : 'Add question'}</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(questionToDelete)}
        onClose={() => setQuestionToDelete(null)}
        title="Delete question?"
        description="This removes the question from the current draft. Save question changes to persist the deletion."
        maxWidth="sm"
      >
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => setQuestionToDelete(null)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={confirmDeleteQuestion}>Delete question</Button>
        </div>
      </Modal>
    </div>
  );
};
