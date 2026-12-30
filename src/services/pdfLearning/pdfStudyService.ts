import { supabase } from '../../lib/supabase';

export type ExpertiseLevel = 'beginner' | 'intermediate' | 'expert';
export type StudyMode = 'explanation' | 'quiz';
export type DocumentStatus = 'uploading' | 'processing' | 'ready' | 'failed';

export interface LearningDocument {
  id: string;
  user_id: string;
  title: string;
  storage_path: string;
  status: DocumentStatus;
  page_count: number | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudySession {
  id: string;
  user_id: string;
  document_id: string | null;
  document_title: string;
  expertise_level: ExpertiseLevel;
  active_mode: StudyMode | null;
  created_at: string;
  updated_at: string;
}

export interface ExplanationTurn {
  id: string;
  session_id: string;
  user_id: string;
  question: string;
  marks_requested: string;
  answer: string;
  insufficient_evidence: boolean;
  source_pages: number[];
  created_at: string;
}

export interface GeneratedQuestion {
  question: string;
  options: string[];
  source_pages: number[];
  answer_index?: number;
  explanation?: string;
}

export interface GeneratedQuiz {
  id: string;
  session_id: string;
  user_id: string;
  topic: string;
  question_count: number;
  questions: GeneratedQuestion[];
  source_pages: number[];
  created_at: string;
}

export interface QuizAttempt {
  id: string;
  quiz_id: string;
  session_id: string;
  user_id: string;
  answers: Record<string, number>;
  score: number | null;
  status: 'in_progress' | 'submitted';
  started_at: string;
  submitted_at: string | null;
}

async function verifyCurrentUser(expectedUserId: string): Promise<void> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Sign in to use AI Tutor.');
  if (data.user.id !== expectedUserId) throw new Error('This action is only available for your own study data.');
}

export async function listLearningDocuments(userId: string): Promise<LearningDocument[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_learning_documents')
    .select('id, user_id, title, storage_path, status, page_count, error_message, created_at, updated_at')
    .eq('user_id', userId).order('updated_at', { ascending: false });
  if (error) throw new Error('Your AI Tutor documents could not be loaded. Check that the AI Tutor database migration has been applied.');
  return (data || []) as LearningDocument[];
}

export async function uploadLearningDocument(userId: string, file: File): Promise<LearningDocument> {
  await verifyCurrentUser(userId);
  if (file.size <= 0 || file.size > 50 * 1024 * 1024) throw new Error('Choose a non-empty PDF up to 50 MB.');
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) throw new Error('Choose a PDF file.');
  const signature = new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer());
  if (!signature.includes('%PDF-')) throw new Error('The selected file does not contain a valid PDF signature.');
  const path = userId + '/' + crypto.randomUUID() + '.pdf';
  const { error: uploadError } = await supabase.storage.from('pdf-learning')
    .upload(path, file, { contentType: 'application/pdf', upsert: false });
  if (uploadError) throw new Error('PDF upload failed: ' + uploadError.message);
  const { data, error } = await supabase.from('pdf_learning_documents').insert({
    user_id: userId,
    title: file.name.replace(/\.pdf$/i, '').trim() || 'Study PDF',
    storage_path: path,
    status: 'uploading',
  }).select('id, user_id, title, storage_path, status, page_count, error_message, created_at, updated_at').single();
  if (error || !data) {
    const { error: cleanupError } = await supabase.storage.from('pdf-learning').remove([path]);
    throw new Error('The PDF record could not be saved.' + (error ? ' ' + error.message : '') +
      (cleanupError ? ' The uploaded file also could not be removed: ' + cleanupError.message : ''));
  }
  return data as LearningDocument;
}

export async function processLearningDocument(documentId: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke('process-pdf', { body: { document_id: documentId } });
  if (error) {
    let detail = error.message;
    try {
      const response = (error as { context?: Response }).context;
      if (response) detail = (await response.clone().json()).error || detail;
    } catch { /* Use the SDK error message when no JSON response is available. */ }
    throw new Error(detail);
  }
  if (data?.status !== 'ready') throw new Error(data?.error || 'The PDF is not ready yet.');
}

export async function createStudySession(
  userId: string,
  document: LearningDocument,
  expertiseLevel: ExpertiseLevel
): Promise<StudySession> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_study_sessions').insert({
    user_id: userId,
    document_id: document.id,
    document_title: document.title,
    expertise_level: expertiseLevel,
    active_mode: null,
  }).select('*').single();
  if (error || !data) throw new Error('A study session could not be created: ' + (error?.message || 'No session returned.'));
  return data as StudySession;
}

export async function listStudySessions(userId: string): Promise<StudySession[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_study_sessions').select('*')
    .eq('user_id', userId).order('updated_at', { ascending: false });
  if (error) throw new Error('Study history could not be loaded: ' + error.message);
  return (data || []) as StudySession[];
}

export async function updateStudyMode(sessionId: string, userId: string, mode: StudyMode): Promise<void> {
  await verifyCurrentUser(userId);
  const { error } = await supabase.from('pdf_study_sessions')
    .update({ active_mode: mode, updated_at: new Date().toISOString() })
    .eq('id', sessionId).eq('user_id', userId);
  if (error) throw new Error('The selected study mode could not be saved: ' + error.message);
}

export async function listExplanationTurns(sessionId: string, userId: string): Promise<ExplanationTurn[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_explanation_turns').select('*')
    .eq('session_id', sessionId).eq('user_id', userId).order('created_at', { ascending: true });
  if (error) throw new Error('Conversation history could not be loaded: ' + error.message);
  return (data || []) as ExplanationTurn[];
}

export async function generateExplanation(input: {
  sessionId: string;
  question: string;
  marks: string;
  customMarks?: number;
}): Promise<{ answer: string; insufficient_evidence: boolean; source_document: string; source_pages: number[] }> {
  const { data, error } = await supabase.functions.invoke('pdf-study', {
    body: { session_id: input.sessionId, mode: 'explanation', question: input.question, marks: input.marks, custom_marks: input.customMarks },
  });
  if (error || data?.error) throw new Error(data?.error || error?.message || 'Answer generation failed.');
  return data;
}

export async function saveExplanationTurn(
  userId: string,
  sessionId: string,
  values: Omit<ExplanationTurn, 'id' | 'session_id' | 'user_id' | 'created_at'>
): Promise<ExplanationTurn> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_explanation_turns')
    .insert({ ...values, user_id: userId, session_id: sessionId })
    .select('*').single();
  if (error || !data) throw new Error('The answer could not be saved to history: ' + (error?.message || 'No answer returned.'));
  await supabase.from('pdf_study_sessions').update({ updated_at: new Date().toISOString() })
    .eq('id', sessionId).eq('user_id', userId);
  return data as ExplanationTurn;
}

export async function generateQuiz(input: {
  sessionId: string;
  topic: string;
  questionCount: number;
}): Promise<GeneratedQuiz> {
  const { data, error } = await supabase.functions.invoke('pdf-study', {
    body: { session_id: input.sessionId, mode: 'quiz', topic: input.topic, question_count: input.questionCount },
  });
  if (error || data?.error) throw new Error(data?.error || error?.message || 'Quiz generation failed.');
  return data;
}

export async function listGeneratedQuizzes(sessionId: string, userId: string): Promise<GeneratedQuiz[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_generated_quizzes')
    .select('id, session_id, user_id, topic, question_count, questions, source_pages, created_at')
    .eq('session_id', sessionId).eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw new Error('Quiz history could not be loaded: ' + error.message);
  return (data || []) as GeneratedQuiz[];
}

export async function listQuizAttempts(quizId: string, userId: string): Promise<QuizAttempt[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_quiz_attempts').select('*')
    .eq('quiz_id', quizId).eq('user_id', userId).order('started_at', { ascending: false });
  if (error) throw new Error('Quiz attempts could not be loaded: ' + error.message);
  return (data || []) as QuizAttempt[];
}

export async function createQuizAttempt(userId: string, quiz: GeneratedQuiz): Promise<QuizAttempt> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('pdf_quiz_attempts').insert({
    quiz_id: quiz.id, session_id: quiz.session_id, user_id: userId, answers: {},
  }).select('*').single();
  if (error || !data) throw new Error('The quiz attempt could not be started: ' + (error?.message || 'No attempt returned.'));
  return data as QuizAttempt;
}

export async function updateQuizAttempt(
  userId: string,
  attemptId: string,
  values: { answers: Record<string, number> }
): Promise<void> {
  await verifyCurrentUser(userId);
  const { error } = await supabase.from('pdf_quiz_attempts').update(values)
    .eq('id', attemptId).eq('user_id', userId).eq('status', 'in_progress');
  if (error) throw new Error('Quiz progress could not be saved: ' + error.message);
}

export interface QuizReviewAnswer {
  answer_index: number;
  explanation: string;
}

async function requestQuizReview(input: {
  action: 'submit' | 'review';
  attemptId: string;
  answers?: Record<string, number>;
}): Promise<{ attempt: QuizAttempt; answer_keys: QuizReviewAnswer[] }> {
  const { data, error } = await supabase.functions.invoke('submit-pdf-quiz', { body: input });
  if (error || data?.error) throw new Error(data?.error || error?.message || 'The quiz could not be submitted.');
  return data;
}

export async function submitQuizAttempt(
  userId: string,
  attemptId: string,
  answers: Record<string, number>
): Promise<{ attempt: QuizAttempt; answer_keys: QuizReviewAnswer[] }> {
  await verifyCurrentUser(userId);
  return requestQuizReview({ action: 'submit', attemptId, answers });
}

export async function loadQuizReview(userId: string, attemptId: string): Promise<{
  attempt: QuizAttempt; answer_keys: QuizReviewAnswer[];
}> {
  await verifyCurrentUser(userId);
  return requestQuizReview({ action: 'review', attemptId });
}
