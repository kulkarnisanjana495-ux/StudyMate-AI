import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from '../../lib/supabase';

export const PDF_BUCKET = 'pdf-learning';
export const MAX_PDF_BYTES = 25 * 1024 * 1024;

export interface PdfSubject {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export type PdfProcessingStatus = 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed';

export interface PdfDocument {
  id: string;
  user_id: string;
  subject_id: string;
  filename: string;
  storage_path: string;
  file_size: number;
  content_type: string;
  processing_status: PdfProcessingStatus;
  error_message: string | null;
  processing_started_at: string | null;
  created_at: string;
  updated_at: string;
}

async function requireUserId(): Promise<string> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Your session has expired. Sign in again to continue.');
  return data.user.id;
}

export async function listPdfSubjects(): Promise<PdfSubject[]> {
  const userId = await requireUserId();
  const { data, error } = await supabase
    .from('pdf_subjects')
    .select('*')
    .eq('user_id', userId)
    .order('name');
  if (error) throw new Error(`Could not load subjects: ${error.message}`);
  return (data || []) as PdfSubject[];
}

export async function createPdfSubject(name: string): Promise<PdfSubject> {
  const userId = await requireUserId();
  const cleanName = name.trim();
  if (!cleanName || cleanName.length > 100) throw new Error('Subject names must be between 1 and 100 characters.');
  const { data, error } = await supabase
    .from('pdf_subjects')
    .insert({ user_id: userId, name: cleanName })
    .select('*')
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('You already have a subject with that name.');
    throw new Error(`Could not create subject: ${error.message}`);
  }
  return data as PdfSubject;
}

export async function listPdfDocuments(subjectId?: string): Promise<PdfDocument[]> {
  const userId = await requireUserId();
  let query = supabase.from('pdf_documents').select('*').eq('user_id', userId);
  if (subjectId) query = query.eq('subject_id', subjectId);
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw new Error(`Could not load documents: ${error.message}`);
  return (data || []) as PdfDocument[];
}

export function safePdfFilename(filename: string): string {
  const base = filename
    .normalize('NFKC')
    .replace(/[^\w.() -]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 240);
  return base.toLowerCase().endsWith('.pdf') ? base : `${base || 'document'}.pdf`;
}

export async function validatePdf(file: File): Promise<void> {
  if (!file.size) throw new Error('This PDF is empty. Choose a non-empty PDF.');
  if (file.size > MAX_PDF_BYTES) {
    throw new Error(`${file.name}: PDF files must be at most 25 MB.`);
  }
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error(`${file.name}: choose a file with a .pdf extension.`);
  }
  const signature = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (new TextDecoder().decode(signature) !== '%PDF-') {
    throw new Error(`${file.name}: the file does not have a valid PDF signature.`);
  }
}

async function uploadWithProgress(path: string, file: File, onProgress: (percent: number) => void): Promise<void> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error('Your session has expired. Sign in again to upload.');
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `${SUPABASE_URL}/storage/v1/object/${PDF_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`);
    request.setRequestHeader('apikey', SUPABASE_ANON_KEY);
    request.setRequestHeader('Authorization', `Bearer ${data.session.access_token}`);
    request.setRequestHeader('Content-Type', 'application/pdf');
    request.setRequestHeader('x-upsert', 'false');
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () => reject(new Error('Network error while uploading the PDF. Check your connection and retry.'));
    request.onabort = () => reject(new Error('PDF upload was interrupted.'));
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else {
        reject(new Error(request.status === 401 ? 'Your session expired. Sign in to upload.'
          : request.status === 403 ? 'Storage access denied. Check your account and subject.'
          : request.status === 413 ? 'This PDF exceeds the Storage upload limit.'
          : 'Storage upload failed. Please retry.'));
      }
    };
    request.timeout = 5 * 60_000;
    request.ontimeout = () => reject(new Error('The Storage upload timed out. Check your connection and retry.'));
    request.send(file);
  });
}

export async function uploadPdf(
  file: File,
  subjectId: string,
  onProgress: (percent: number) => void
): Promise<PdfDocument> {
  const userId = await requireUserId();
  if (!subjectId) throw new Error('Choose a subject before uploading PDFs.');
  await validatePdf(file);

  // The composite foreign key and RLS also validate that this subject belongs to userId.
  const documentId = crypto.randomUUID();
  const filename = safePdfFilename(file.name);
  const storagePath = `${userId}/${subjectId}/${documentId}/${filename}`;
  const { data: document, error: insertError } = await supabase
    .from('pdf_documents')
    .insert({
      id: documentId,
      user_id: userId,
      subject_id: subjectId,
      filename,
      storage_path: storagePath,
      file_size: file.size,
      content_type: 'application/pdf',
      processing_status: 'uploading',
    })
    .select('*')
    .single();
  if (insertError) throw new Error('Could not prepare the PDF upload. Check your session and retry.');

  try {
    await uploadWithProgress(storagePath, file, onProgress);
    const { data: updated, error: updateError } = await supabase
      .from('pdf_documents')
      .update({ processing_status: 'uploaded', error_message: null })
      .eq('id', documentId)
      .eq('user_id', userId)
      .select('*')
      .single();
    if (updateError) throw new Error('The upload status could not be saved. Retry the upload.');
    return updated as PdfDocument;
  } catch (uploadError) {
    const reason = uploadError instanceof Error ? uploadError.message : 'Upload failed.';
    const { error: storageCleanupError } = await supabase.storage.from(PDF_BUCKET).remove([storagePath]);
    if (storageCleanupError) {
      await supabase.from('pdf_documents').update({ processing_status: 'failed', error_message: reason }).eq('id', documentId).eq('user_id', userId);
      throw new Error(`${reason} Cleanup could not be completed; the failed document is retained so you can retry deletion.`);
    }
    const { error: recordCleanupError } = await supabase.from('pdf_documents').delete().eq('id', documentId).eq('user_id', userId);
    if (recordCleanupError) {
      await supabase.from('pdf_documents').update({ processing_status: 'failed', error_message: reason }).eq('id', documentId).eq('user_id', userId);
      throw new Error(`${reason} The uploaded file was removed, but its record could not be cleaned up. Refresh and retry deletion.`);
    }
    throw uploadError;
  }
}

export async function openPdfSourcePage(document: PdfDocument, page: number): Promise<void> {
  const userId = await requireUserId();
  if (document.user_id !== userId) throw new Error('You cannot open another user’s PDF.');
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('This source page is invalid.');
  const { data, error } = await supabase.storage
    .from(PDF_BUCKET)
    .createSignedUrl(document.storage_path, 60);
  if (error || !data?.signedUrl) throw new Error('Could not open the PDF source page.');
  window.open(`${data.signedUrl}#page=${page}`, '_blank', 'noopener,noreferrer');
}

export async function deletePdfDocument(document: PdfDocument): Promise<void> {
  const userId = await requireUserId();
  if (document.user_id !== userId) throw new Error('You cannot remove another user’s document.');

  const { error: storageError } = await supabase.storage.from(PDF_BUCKET).remove([document.storage_path]);
  if (storageError) throw new Error(`The PDF file could not be removed: ${storageError.message}`);
  const { error: recordError } = await supabase
    .from('pdf_documents')
    .delete()
    .eq('id', document.id)
    .eq('user_id', userId);
  if (recordError) throw new Error(`The file was removed, but its record remains. Retry removal: ${recordError.message}`);
}
