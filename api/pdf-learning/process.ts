import { ApiError, errorResponse, json, userClient } from '../../server/pdfLearning/auth.ts';
import { chunkPages, extractPdfPages } from '../../server/pdfLearning/pdfProcessing.ts';

export const maxDuration = 60;
const STALE_JOB_MS = 15 * 60 * 1000;

export async function POST(request: Request): Promise<Response> {
  let client: Awaited<ReturnType<typeof userClient>>['client'] | undefined;
  let userId = '';
  let documentId = '';
  let claimed = false;
  let stage = 'authentication';
  const started = performance.now();
  let previous = started;
  const timings: Record<string, number> = {};
  const advance = (next: string) => {
    const now = performance.now();
    timings[stage] = Math.round(now - previous);
    previous = now;
    stage = next;
  };

  try {
    ({ client, userId } = await userClient(request));
    const body = await request.json().catch(() => null) as { documentId?: unknown; reindex?: boolean } | null;
    if (typeof body?.documentId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.documentId)) {
      throw new ApiError(400, 'Choose a valid PDF to process.');
    }
    documentId = body.documentId;

    advance("lookup");
    const { data: before, error: readError } = await client
      .from('pdf_documents')
      .select('id,processing_status,storage_path,file_size,content_type')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle();
    if (readError) throw new ApiError(500, 'Could not read the document status. Retry shortly.');
    if (!before) throw new ApiError(404, 'This PDF is unavailable in your library.');
    const refreshing = before.processing_status === 'ready' && body.reindex === true;
    if (!refreshing && before.processing_status === 'ready') return json({ status: 'ready', documentId });

    advance("claim");
    if (!refreshing) {
      const staleBefore = new Date(Date.now() - STALE_JOB_MS).toISOString();
      const { data: claimRows, error: claimError } = await client.rpc('claim_pdf_document_processing', {
        p_document_id: documentId,
        p_stale_before: staleBefore,
      });
      if (claimError) throw new ApiError(503, 'Could not start processing. Refresh the library and retry the saved PDF.');
      const claimedDocument = Array.isArray(claimRows) ? claimRows[0] : null;
      if (!claimedDocument) throw new ApiError(409, 'This PDF is already being processed. Refresh its status and retry if it remains stuck.');
      claimed = true;
    }

    const document = before;
    if (Number(document.file_size) > 25 * 1024 * 1024) throw new ApiError(413, 'This PDF exceeds the 25 MB processing limit.');
    if (document.content_type !== 'application/pdf') throw new ApiError(415, 'This document is not stored as a PDF.');

    advance("download");
    const { data: file, error: downloadError } = await client.storage.from('pdf-learning').download(document.storage_path);
    if (downloadError || !file) throw new ApiError(502, 'Could not read the private PDF file. Retry processing.');
    if (file.size > 25 * 1024 * 1024) throw new ApiError(413, 'This PDF exceeds the 25 MB processing limit.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 5 || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') {
      throw new ApiError(422, 'The stored file does not have a valid PDF signature.');
    }
    if (bytes.length !== Number(document.file_size)) throw new ApiError(422, 'The stored PDF size does not match its document record.');
    advance("extraction");
    const extracted = await extractPdfPages(bytes);
    advance("chunking");
    const searchablePages = extracted.pages.filter((page) => page.text.length > 0);
    if (!searchablePages.length) {
      if(refreshing)throw new ApiError(422,'No selectable text was found. The previous index was preserved.');
      // No placeholder chunks: visual questions use the private page rendering path.
      const warning='No selectable text. Diagram questions can inspect original pages. Text search requires an OCR copy.';
      const {error}=await client.from('pdf_documents')
        .update({processing_status:'ready',processing_started_at:null,error_message:warning})
        .eq('id',documentId).eq('user_id',userId).eq('processing_status','processing');
      if(error)throw new ApiError(500,'Could not prepare the PDF for visual questions.');
      return json({status:'ready',documentId,pages:0,totalPages:extracted.totalPages,chunks:0,warning});
    }

    const chunks = chunkPages(searchablePages, documentId, userId);
    advance("index");
    if (refreshing) {
      const {error} = await client.rpc('refresh_pdf_index',{p_document_id:documentId,p_chunks:chunks});
      if(error) throw new ApiError(503,'Could not refresh the index. The previous index is preserved. Retry later.');
      return json({status:'ready',documentId,pages:searchablePages.length,chunks:chunks.length});
    }
    const { error: oldChunkError } = await client.from('pdf_document_chunks').delete().eq('document_id', documentId).eq('user_id', userId);
    if (oldChunkError) throw new ApiError(500, 'Could not prepare extracted text for a safe retry.');
    for (let offset = 0; offset < chunks.length; offset += 100) {
      const { error: insertError } = await client.from('pdf_document_chunks').insert(chunks.slice(offset, offset + 100));
      if (insertError) throw new ApiError(500, 'Could not save all extracted pages. Retry processing.');
    }

    advance("ready");
    const extractionWarning = searchablePages.length < extracted.totalPages
      ? `Extracted text from ${searchablePages.length} of ${extracted.totalPages} pages. Empty or scanned pages could not be searched; OCR is not available.`
      : null;
    const { error: readyError } = await client
      .from('pdf_documents')
      .update({ processing_status: 'ready', processing_started_at: null, error_message: extractionWarning })
      .eq('id', documentId)
      .eq('user_id', userId);
    if (readyError) throw new ApiError(500, 'Text was extracted but the ready status could not be saved. Retry processing.');
    advance("done");
    console.info("[pdf-learning] prepared", { timings, pages: extracted.totalPages, chunks: chunks.length });
    claimed = false;
    return json({ status: 'ready', documentId, pages: searchablePages.length, totalPages: extracted.totalPages, chunks: chunks.length, warning: extractionWarning });
  } catch (error) {
    const kind = error instanceof Error ? error.name : '';
    const cause = error instanceof Error ? error.message : '';
    const failure = error instanceof ApiError ? error
      : kind === 'PasswordException' ? new ApiError(422, 'Password-protected PDF. Upload an unlocked copy.')
      : kind === 'InvalidPDFException' ? new ApiError(422, 'Invalid or damaged PDF. Export a fresh copy and upload it.')
      : /worker|module not found/i.test(cause) ? new ApiError(503, 'The PDF reader is unavailable on the server. Retry processing later without uploading again.')
      : /timeout|abort/i.test(kind) ? new ApiError(504, 'PDF processing timed out. Refresh the library before retrying.')
      : /fetch failed|network/i.test(cause) ? new ApiError(503, 'Network failure during PDF processing. Refresh and retry.')
      : stage === 'extraction' ? new ApiError(422, 'Could not read the PDF pages. Retry extraction or export a new PDF.')
      : stage === 'index' ? new ApiError(503, 'Indexing failed. Retry processing the saved PDF.')
      : new ApiError(503, 'PDF processing is temporarily unavailable. Refresh and retry.');
    console.error('[pdf-learning] processing failed', {
      stage, status: failure.status, elapsedMs: Math.round(performance.now()-started),
      category: error instanceof ApiError ? 'handled' : /worker/i.test(cause) ? 'worker' :
        ['PasswordException','InvalidPDFException','AbortError','TimeoutError','ApiError'].includes(kind) ? kind : 'unexpected',
    });
    if (claimed && client && userId && documentId) {
      // A lost ready response may already have committed. Never delete its
      // chunks here. A fresh claim clears partial batches before rebuilding.
      const { error: cleanup } = await client.from('pdf_documents')
        .update({ processing_status: 'failed', processing_started_at: null, error_message: failure.message })
        .eq('id', documentId).eq('user_id', userId).eq('processing_status','processing');
      if (cleanup) console.error('[pdf-learning] processing status recovery required');
    }
    return errorResponse(failure);
  }
}
