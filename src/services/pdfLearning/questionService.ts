import { supabase } from '../../lib/supabase';

export interface PdfSourcePage {
  page: number;
  printedPage?: string;
  excerpt: string;
  diagram?: { asset?:string; version?:number; box: string | null; figure: string; caption?:string; method?:string; relevance?:string };
}

export type PdfQuestionStatus = 'pending' | 'answered' | 'unsupported' | 'failed';

export function onlyAnsweredQuestionHistory(items: PdfQuestionHistory[]): PdfQuestionHistory[] {
  return items.filter((item) => item.status === 'answered');
}

export interface PdfQuestionHistory {
  id: string;
  conversation_id?:string;
  parent_id?:string|null;
  revision_of?:string|null;
  marks_allocation?:Array<{point:string;marks:number}>;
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

export type PdfQuestionResult = Pick<PdfQuestionHistory, 'conversation_id'|'parent_id'|'revision_of'|'marks_allocation'|'id' | 'status' | 'answer' | 'source_pages'>;

export async function listPdfQuestionHistory(subjectId: string): Promise<PdfQuestionHistory[]> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in again to view question history.');
  const history:PdfQuestionHistory[]=[];
  const size=500;
  for(let start=0;;start+=size) {
  const { data, error } = await supabase
    .from('pdf_question_history')
    .select('*')
    .eq('user_id', auth.user.id)
    .eq('subject_id', subjectId)
    .eq('status', 'answered')
    .order('created_at', { ascending: false }).order('id',{ascending:false}).range(start,start+size-1);
  if (error) throw new Error(`Could not load question history: ${error.message}`);
  history.push(...(data || []).filter(row=>!row.collaboration_job) as PdfQuestionHistory[]);
  if(!data || data.length<size) break;
  }
  return onlyAnsweredQuestionHistory(history);
}

export function editSharedTurn(input:{submissionId:string;shareToken:string;shareVersion:number;editIndex:number|null;conversationOnly?:boolean;question:string;marks:number}){
  return postPdfRequest<{updated:true}>('/api/pdf-learning/answer',input);
}

export function createShareLink(turn:string,whole:boolean,mode:'read'|'edit',days:number|null){
  return postPdfRequest<{token:string}>('/api/pdf-learning/answer',{action:'createShare',turn,whole,mode,days},false);
}

async function postPdfRequest<T>(path: string, body: unknown,generation=true): Promise<T> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error('Your session expired. Sign in again to continue.');
  const preparing = path === '/api/pdf-learning/process';
  const response = await fetch(path, {
    signal: preparing ? AbortSignal.timeout(65_000) : undefined,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.session.access_token}`,
    },
    body: JSON.stringify(body),
  }).catch(error => {
    if (!preparing) throw error;
    throw new Error(error?.name === 'TimeoutError'
      ? 'Processing timed out. Refresh the library and retry the saved PDF once the processing lock expires.'
      : 'Connection lost. Refresh the library and retry processing the saved PDF.');
  });
  if (preparing && response.status === 504) throw new Error('Processing timed out. Refresh the library before retrying the saved PDF.');
  if(generation && path==='/api/pdf-learning/answer' && (
    (response.ok && response.headers.get('X-PDF-Generation')!=='pdf-rag-v2') ||
    (response.status>=500 && !response.headers.has('X-PDF-Request-Id'))
  )){
    throw new Error('Could not verify the PDF generation service. Please check the deployment or try again later.');
  }
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'The PDF request could not be completed.');
  return result;
}

export async function processPdfDocument(documentId: string,reindex=false): Promise<{ status: string; pages?: number; chunks?: number }> {
  const result = await postPdfRequest<{ status:string; pages?:number; chunks?:number }>('/api/pdf-learning/process', { documentId,reindex });
  if (result.status !== 'ready') throw new Error('The PDF processing service returned an invalid response. Refresh before retrying.');
  return result;
}

export async function askPdfQuestion(input: {
  documentId: string;
  subjectId: string;
  question: string;
  marks: number;
  conversationId?:string;
  parentId?:string;
  revisionOf?:string;
  followUpToQuestion?: string;
  followUpToAnswer?: string;
  followUpAction?: string;
}): Promise<PdfQuestionResult> {
  return postPdfRequest('/api/pdf-learning/answer', input);
}

export async function deletePdfQuestionHistory(historyId: string, legacy=false): Promise<void> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in again to delete question history.');
  const { error } = await supabase
    .from('pdf_question_history')
    .delete()
    .eq(legacy?'id':'conversation_id', historyId)
    .eq('user_id', auth.user.id);
  if (error) throw new Error(`Could not delete question history: ${error.message}`);
}
