import { supabase } from '../../lib/supabase';

export interface PdfSourcePage {
  page: number;
  excerpt: string;
}

export type PdfQuestionStatus = 'pending' | 'answered' | 'unsupported' | 'failed';

export function onlyAnsweredQuestionHistory(items: PdfQuestionHistory[]): PdfQuestionHistory[] {
  return items.filter((item) => item.status === 'answered');
}

export interface PdfQuestionHistory {
  id: string;
  user_id: string;
  subject_id: string;
  document_id: string | null;
  document_name: string;
  question: string;
  marks: number;
  answer: string | null;
  source_pages: PdfSourcePage[];
  status: PdfQuestionStatus;
  error_message: string | null;
  created_at: string;
}

export type PdfQuestionResult = Pick<PdfQuestionHistory, 'id' | 'status' | 'answer' | 'source_pages'>;

export async function listPdfQuestionHistory(subjectId: string): Promise<PdfQuestionHistory[]> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in again to view question history.');
  const { data, error } = await supabase
    .from('pdf_question_history')
    .select('*')
    .eq('user_id', auth.user.id)
    .eq('subject_id', subjectId)
    .eq('status', 'answered')
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Could not load question history: ${error.message}`);
  return onlyAnsweredQuestionHistory((data || []) as PdfQuestionHistory[]);
}

async function postPdfRequest<T>(path: string, body: unknown): Promise<T> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error('Your session expired. Sign in again to continue.');
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.session.access_token}`,
    },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'The PDF request could not be completed.');
  return result;
}

export async function processPdfDocument(documentId: string): Promise<{ status: string; pages?: number; chunks?: number }> {
  return postPdfRequest('/api/pdf-learning/process', { documentId });
}

export async function askPdfQuestion(input: {
  documentId: string;
  subjectId: string;
  question: string;
  marks: number;
  followUpToQuestion?: string;
  followUpToAnswer?: string;
  followUpAction?: string;
}): Promise<PdfQuestionResult> {
  return postPdfRequest('/api/pdf-learning/answer', input);
}

export async function deletePdfQuestionHistory(historyId: string): Promise<void> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in again to delete question history.');
  const { error } = await supabase
    .from('pdf_question_history')
    .delete()
    .eq('id', historyId)
    .eq('user_id', auth.user.id);
  if (error) throw new Error(`Could not delete question history: ${error.message}`);
}
