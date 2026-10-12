import { createClient } from 'npm:@supabase/supabase-js@2';
import * as pdfjs from 'npm:pdfjs-dist@4.10.38/legacy/build/pdf.mjs';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { embedTexts } from '../_shared/gemini.ts';

const BUCKET = 'pdf-learning';
const MAX_PAGES = 1000;
const CHUNK_SIZE = 2400;
const CHUNK_OVERLAP = 250;
const EMBEDDING_BATCH_SIZE = 80;

function splitPage(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + CHUNK_SIZE, normalized.length);
    if (end < normalized.length) {
      const boundary = normalized.lastIndexOf(' ', end);
      if (boundary > start + CHUNK_SIZE * 0.65) end = boundary;
    }
    const chunk = normalized.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP);
  }
  return chunks;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  let supabase: any = null;
  let admin: any = null;
  let authenticatedUserId: string | null = null;
  let documentId = '';
  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return jsonResponse({ error: 'Sign in to process this PDF.' }, 401);
    supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);
    authenticatedUserId = auth.user.id;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceRoleKey) throw new Error('Secure PDF processing is not configured on the server.');
    admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await request.json();
    documentId = typeof body.document_id === 'string' ? body.document_id : '';
    if (!documentId) return jsonResponse({ error: 'A document ID is required.' }, 400);

    const { data: document, error: readError } = await supabase
      .from('pdf_learning_documents')
      .select('id, title, storage_path, status, user_id')
      .eq('id', documentId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (readError || !document) return jsonResponse({ error: 'The selected document was not found.' }, 404);
    if (document.status === 'ready') return jsonResponse({ document_id: document.id, status: 'ready' });

    const { error: startError } = await admin.from('pdf_learning_documents')
      .update({ status: 'processing', error_message: null, updated_at: new Date().toISOString() })
      .eq('id', document.id).eq('user_id', auth.user.id);
    if (startError) return jsonResponse({ error: 'Could not start PDF processing.' }, 500);

    const { data: file, error: downloadError } = await supabase.storage.from(BUCKET).download(document.storage_path);
    if (downloadError || !file) throw new Error('The PDF could not be read from private storage.');
    const fileBytes = new Uint8Array(await file.arrayBuffer());
    const loadingTask = pdfjs.getDocument({ data: fileBytes, useSystemFonts: true, isEvalSupported: false, stopAtErrors: true });
    const pdf = await loadingTask.promise;
    if (pdf.numPages > MAX_PAGES) throw new Error('This PDF exceeds the current processing limit of ' + MAX_PAGES + ' pages.');

    const pageChunks: Array<{ chunk_index: number; page_number: number; content: string }> = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items.map((item: { str?: string }) => item.str || '').join(' ');
      for (const chunk of splitPage(pageText)) {
        pageChunks.push({ chunk_index: pageChunks.length, page_number: pageNumber, content: chunk });
      }
    }
    if (!pageChunks.length) throw new Error('No selectable text was found. This PDF may be scanned; OCR is not available for it yet.');

    const { error: clearError } = await admin.from('pdf_learning_chunks')
      .delete().eq('document_id', document.id).eq('user_id', auth.user.id);
    if (clearError) throw new Error('Could not prepare the document index.');

    for (let offset = 0; offset < pageChunks.length; offset += EMBEDDING_BATCH_SIZE) {
      const batch = pageChunks.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      const vectors = await embedTexts(batch.map((chunk) => chunk.content), 'RETRIEVAL_DOCUMENT');
      const rows = batch.map((chunk, index) => ({
        ...chunk,
        document_id: document.id,
        user_id: auth.user.id,
        embedding: '[' + vectors[index].join(',') + ']',
      }));
      const { error: insertError } = await admin.from('pdf_learning_chunks').insert(rows);
      if (insertError) throw new Error('Could not save the document index. Check that the AI Tutor database migration is applied.');
    }

    const { error: readyError } = await admin.from('pdf_learning_documents')
      .update({ status: 'ready', page_count: pdf.numPages, error_message: null, updated_at: new Date().toISOString() })
      .eq('id', document.id).eq('user_id', auth.user.id);
    if (readyError) throw new Error('The document index was saved, but the document could not be marked ready.');
    return jsonResponse({ document_id: document.id, status: 'ready', page_count: pdf.numPages, chunk_count: pageChunks.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PDF processing failed.';
    if (admin && authenticatedUserId && documentId) {
      await admin.from('pdf_learning_chunks').delete()
        .eq('document_id', documentId).eq('user_id', authenticatedUserId);
      await admin.from('pdf_learning_documents').update({ status: 'failed', error_message: message.slice(0, 400), updated_at: new Date().toISOString() })
        .eq('id', documentId).eq('user_id', authenticatedUserId);
    }
    return jsonResponse({ error: message }, 422);
  }
});
