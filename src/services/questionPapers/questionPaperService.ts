import { supabase } from '../../lib/supabase';
import type { NewQuestionPaper, QuestionPaper, QuestionPaperFilters } from '../../types/questionPaper';
import { MAX_QUESTION_PAPER_SIZE, QUESTION_PAPER_BUCKET } from '../../types/questionPaper';

const PAPER_COLUMNS = 'id, title, university, college_name, department, semester, subject, exam_year, exam_type, storage_path, uploader_id, created_at, updated_at';

export function validateQuestionPaperFile(file: File): string | null {
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    return 'Choose a PDF file.';
  }
  if (file.size > MAX_QUESTION_PAPER_SIZE) {
    return 'PDF files must be 15 MB or smaller.';
  }
  if (file.size === 0) return 'The selected PDF is empty.';
  return null;
}

export async function validateQuestionPaperPdfContent(file: File): Promise<string | null> {
  const header = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const signature = new TextDecoder().decode(header);
  return signature.includes('%PDF-') ? null : 'This file does not contain a valid PDF signature.';
}

export async function listQuestionPapers(
  filters: QuestionPaperFilters,
  uploaderId?: string,
  offset = 0
): Promise<QuestionPaper[]> {
  let query = supabase
    .from('question_papers')
    .select(PAPER_COLUMNS)
    .order('created_at', { ascending: false });

  if (uploaderId) query = query.eq('uploader_id', uploaderId);
  if (filters.college) query = query.ilike('college_name', filters.college);
  if (filters.university) query = query.ilike('university', `%${filters.university}%`);
  if (filters.department) query = query.ilike('department', `%${filters.department}%`);
  if (filters.semester) query = query.eq('semester', filters.semester);
  if (filters.subject) query = query.ilike('subject', `%${filters.subject}%`);
  if (filters.examYear) query = query.eq('exam_year', Number(filters.examYear));
  if (filters.examType) query = query.eq('exam_type', filters.examType);

  // Fetch metadata only. Stable ordering prevents ties between adjacent pages.
  const pageSize = 500;
  const { data, error } = await query.order('id').range(offset, offset + pageSize - 1);
  if (error) throw new Error(error.message);
  const more = data?.length === pageSize ? await listQuestionPapers(filters, uploaderId, offset + pageSize) : [];

  const search = ((filters.search ?? '').trim()).toLocaleLowerCase();
  return ((data || []) as QuestionPaper[]).filter((paper) => {
    if (!search) return true;
    return [paper.title, paper.college_name, paper.university, paper.department,
      paper.semester, paper.subject, String(paper.exam_year), paper.exam_type]
      .some((value) => value.toLocaleLowerCase().includes(search));
  }).concat(more);
}

async function requireBookmarkOwner(expectedUserId: string): Promise<void> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Sign in to manage saved papers.');
  if (data.user.id !== expectedUserId) throw new Error('You can only manage your own saved papers.');
}

export async function listBookmarkedPaperIds(userId: string): Promise<string[]> {
  await requireBookmarkOwner(userId);
  const { data, error } = await supabase
    .from('paper_bookmarks')
    .select('paper_id')
    .eq('user_id', userId);
  if (error) throw new Error(`Saved papers could not be loaded: ${error.message}`);
  return (data || []).map((bookmark) => bookmark.paper_id as string);
}

export async function addPaperBookmark(userId: string, paperId: string): Promise<void> {
  await requireBookmarkOwner(userId);
  const { error } = await supabase
    .from('paper_bookmarks')
    .insert({ user_id: userId, paper_id: paperId });
  // The database unique constraint makes concurrent/repeated saves safe.
  if (error && error.code !== '23505') throw new Error(`Paper could not be saved: ${error.message}`);
}

export async function removePaperBookmark(userId: string, paperId: string): Promise<void> {
  await requireBookmarkOwner(userId);
  const { error } = await supabase
    .from('paper_bookmarks')
    .delete()
    .eq('user_id', userId)
    .eq('paper_id', paperId);
  if (error) throw new Error(`Paper could not be removed from Saved Papers: ${error.message}`);
}

export async function uploadQuestionPaper(
  userId: string,
  paper: NewQuestionPaper
): Promise<QuestionPaper> {
  const validationError = validateQuestionPaperFile(paper.file);
  if (validationError) throw new Error(validationError);
  const pdfContentError = await validateQuestionPaperPdfContent(paper.file);
  if (pdfContentError) throw new Error(pdfContentError);

  const storagePath = `${userId}/${crypto.randomUUID()}.pdf`;
  const { error: uploadError } = await supabase.storage
    .from(QUESTION_PAPER_BUCKET)
    .upload(storagePath, paper.file, { contentType: 'application/pdf', upsert: false });
  if (uploadError) throw new Error(`PDF upload failed: ${uploadError.message}`);

  const { data, error: insertError } = await supabase
    .from('question_papers')
    .insert({
      title: (String(paper.title ?? '').trim()),
      university: (String(paper.university ?? '').trim()),
      college_name: (String(paper.collegeName ?? '').trim()),
      department: (String(paper.department ?? '').trim()),
      semester: (String(paper.semester ?? '').trim()),
      subject: (String(paper.subject ?? '').trim()),
      exam_year: paper.examYear,
      exam_type: paper.examType,
      storage_path: storagePath,
      uploader_id: userId,
    })
    .select(PAPER_COLUMNS)
    .single();

  if (insertError || !data) {
    const { error: cleanupError } = await supabase.storage
      .from(QUESTION_PAPER_BUCKET)
      .remove([storagePath]);
    const cleanupMessage = cleanupError ? ` The uploaded file could not be cleaned up: ${cleanupError.message}` : '';
    throw new Error(`Paper details could not be saved: ${insertError?.message || 'No paper record was returned.'}${cleanupMessage}`);
  }
  return data as QuestionPaper;
}

export async function createQuestionPaperUrl(storagePath: string, download = false): Promise<string> {
  const { data, error } = await supabase.storage
    .from(QUESTION_PAPER_BUCKET)
    .createSignedUrl(storagePath, 60, { download });
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'A viewing link could not be created. Please try again.');
  }
  return data.signedUrl;
}

export async function deleteQuestionPaper(userId: string, paper: QuestionPaper): Promise<void> {
  if (paper.uploader_id !== userId) {
    throw new Error('Only the student who uploaded this paper can delete it.');
  }

  const { data: removedObjects, error: storageError } = await supabase.storage
    .from(QUESTION_PAPER_BUCKET)
    .remove([paper.storage_path]);

  const fileName = paper.storage_path.split('/').pop() || '';
  const wasRemoved = (removedObjects || []).some((object) => object.name === paper.storage_path);
  if (storageError || !wasRemoved) {
    const { data: remainingFiles, error: storageCheckError } = await supabase.storage
      .from(QUESTION_PAPER_BUCKET)
      .list(userId, { search: fileName, limit: 100 });
    if (storageCheckError) {
      throw new Error(`Storage did not confirm PDF deletion, so the paper record was kept. ${storageError?.message || storageCheckError.message}`);
    }
    if ((remainingFiles || []).some((object) => object.name === fileName)) {
      throw new Error(`The PDF could not be deleted from Storage, so the paper record was kept. ${storageError?.message || 'Retry deletion.'}`);
    }
  }

  const { data, error: databaseError } = await supabase
    .from('question_papers')
    .delete()
    .eq('id', paper.id)
    .eq('uploader_id', userId)
    .select('id')
    .maybeSingle();

  if (databaseError) {
    throw new Error(
      `The PDF was deleted, but its database record could not be confirmed as deleted. ` +
      `${databaseError.message} ` +
      `The paper may remain listed without its PDF; retry deletion or refresh the Hub.`
    );
  }

  if (!data) {
    const { data: remainingRecord, error: verificationError } = await supabase
      .from('question_papers')
      .select('id')
      .eq('id', paper.id)
      .eq('uploader_id', userId)
      .maybeSingle();
    if (verificationError || remainingRecord) {
      throw new Error(
        `The PDF was deleted, but its database record could not be confirmed as deleted. ` +
        `${verificationError?.message || 'Deletion was denied by RLS or the record still exists.'} ` +
        `Retry deletion or refresh the Hub.`
      );
    }
  }
}
