import { createClient } from 'npm:@supabase/supabase-js@2';
import * as pdfjs from 'npm:pdfjs-dist@4.10.38/legacy/build/pdf.mjs';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  extractEmbeddedJpegImagesFromPdfBytes,
  normalizeTutorVisualType,
  type TutorVisualBoundingBox,
  type TutorVisualType,
} from '../_shared/aiTutorVisuals.ts';
import {
  analyzeVisualWithGemini,
  runWithConcurrency,
  type VisualEnrichmentOutput,
} from './visionEnrichment.ts';
import {
  buildStructuredDocumentChunks,
  cleanPdfPageText,
  extractStructuredPageTextFromPdfItems,
  type PdfTextItemLike,
} from '../_shared/aiTutorChunking.ts';
import { embedTexts } from '../_shared/gemini.ts';

const BUCKET = 'ai-tutor-pdfs';
const MAX_PAGES = 250;
const MAX_PAGE_TEXT = 24000;
const MAX_VISUALS_PER_DOCUMENT = 90;
const SCANNED_TEXT_THRESHOLD = 25;
const EMBEDDING_BATCH_SIZE = 60;

function logPdfProcessingStage(stage: string, details: Record<string, string | number | boolean | null> = {}): void {
  console.info(JSON.stringify({ event: 'ai_tutor_pdf_processing', stage, ...details }));
}

function isMissingRagChunkSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST205';
}

async function generateChunkEmbeddingsWithRetry(
  chunks: Array<{ heading: string; content: string }>,
  hasGeminiKey: boolean,
): Promise<{
  vectors: Array<number[] | null>;
  embeddingStatus: 'ready' | 'partial' | 'none' | 'failed';
  embeddedCount: number;
}> {
  if (!hasGeminiKey || chunks.length === 0) {
    return {
      vectors: chunks.map(() => null),
      embeddingStatus: 'none',
      embeddedCount: 0,
    };
  }

  const vectors: Array<number[] | null> = new Array(chunks.length).fill(null);
  let embeddedCount = 0;

  for (let offset = 0; offset < chunks.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(offset, offset + EMBEDDING_BATCH_SIZE);
    const inputs = batch.map((chunk) =>
      chunk.heading ? `${chunk.heading}\n\n${chunk.content}` : chunk.content,
    );

    let batchVectors: number[][] | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        batchVectors = await embedTexts(inputs, 'RETRIEVAL_DOCUMENT');
        break;
      } catch {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
    }

    if (batchVectors && batchVectors.length === batch.length) {
      for (let idx = 0; idx < batch.length; idx += 1) {
        vectors[offset + idx] = batchVectors[idx];
        embeddedCount += 1;
      }
    }
  }

  const embeddingStatus = embeddedCount === chunks.length
    ? 'ready'
    : embeddedCount > 0
      ? 'partial'
      : 'failed';

  return { vectors, embeddingStatus, embeddedCount };
}

interface ClientVisualInput {
  page_number: number;
  visual_index: number;
  storage_path: string;
  mime_type?: string;
  width?: number | null;
  height?: number | null;
  visual_type?: string;
  caption?: string;
  bbox?: TutorVisualBoundingBox | null;
}

interface ValidatedVisualAsset {
  page_number: number;
  visual_index: number;
  storage_path: string;
  mime_type: 'image/png' | 'image/webp' | 'image/jpeg';
  width: number | null;
  height: number | null;
  suggested_type: TutorVisualType;
  caption: string;
  bbox: TutorVisualBoundingBox | null;
  bytes: Uint8Array;
}

function normalizeMimeType(value: unknown, path: string): 'image/png' | 'image/webp' | 'image/jpeg' | null {
  if (value === 'image/png' || value === 'image/webp' || value === 'image/jpeg') return value;
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return null;
}

function parseClientVisuals(
  rawVisuals: unknown,
  userId: string,
  documentId: string,
  numPages: number,
): ClientVisualInput[] {
  if (!Array.isArray(rawVisuals)) return [];
  const prefix = `${userId}/visuals/${documentId}/`;
  const seenKeys = new Set<string>();
  const parsed: ClientVisualInput[] = [];

  for (const item of rawVisuals) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    const pageNumber = Number(candidate.page_number);
    const visualIndex = Number(candidate.visual_index);
    const storagePath = typeof candidate.storage_path === 'string' ? candidate.storage_path.trim() : '';

    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > numPages ||
      !Number.isInteger(visualIndex) ||
      visualIndex < 1 ||
      visualIndex > 20 ||
      !storagePath.startsWith(prefix) ||
      storagePath.includes('..') ||
      !normalizeMimeType(candidate.mime_type, storagePath)
    ) {
      continue;
    }

    const uniqueKey = `${pageNumber}:${visualIndex}`;
    if (seenKeys.has(uniqueKey)) continue;
    seenKeys.add(uniqueKey);

    let bbox: TutorVisualBoundingBox | null = null;
    if (candidate.bbox && typeof candidate.bbox === 'object' && !Array.isArray(candidate.bbox)) {
      const box = candidate.bbox as Record<string, unknown>;
      const x = Number(box.x);
      const y = Number(box.y);
      const width = Number(box.width);
      const height = Number(box.height);
      if ([x, y, width, height].every((value) => Number.isFinite(value) && value >= 0 && value <= 1.05)) {
        bbox = { x, y, width, height };
      }
    }

    parsed.push({
      page_number: pageNumber,
      visual_index: visualIndex,
      storage_path: storagePath,
      mime_type: normalizeMimeType(candidate.mime_type, storagePath) || 'image/png',
      width: Number.isInteger(candidate.width) && Number(candidate.width) > 0 ? Number(candidate.width) : null,
      height: Number.isInteger(candidate.height) && Number(candidate.height) > 0 ? Number(candidate.height) : null,
      visual_type: typeof candidate.visual_type === 'string' ? candidate.visual_type : 'diagram',
      caption: typeof candidate.caption === 'string' ? candidate.caption.slice(0, 260) : '',
      bbox,
    });

    if (parsed.length >= MAX_VISUALS_PER_DOCUMENT) break;
  }

  return parsed;
}

function isMissingVisualSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST205';
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  let serviceClient: any = null;
  let documentId = '';
  let authenticatedUserId = '';

  try {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader) return jsonResponse({ error: 'Sign in to process this PDF.' }, 401);

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);
    authenticatedUserId = auth.user.id;

    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceKey) throw new Error('PDF processing is not configured on the server.');
    serviceClient = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await request.json();
    documentId = typeof body.document_id === 'string' ? body.document_id : '';
    if (!documentId) return jsonResponse({ error: 'A PDF document ID is required.' }, 400);

    const { data: document, error: docError } = await supabase
      .from('ai_tutor_documents')
      .select('id, user_id, title, storage_path, status, page_count')
      .eq('id', documentId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (docError || !document) return jsonResponse({ error: 'The uploaded AI Tutor PDF was not found.' }, 404);
    const hasClientVisualPayload = Array.isArray(body.visuals) && body.visuals.length > 0;
    const forceVisualReindex = body.visuals_only === true || hasClientVisualPayload;

    if (document.status === 'ready' && !forceVisualReindex) {
      const [{ count: existingPagesCount }, existingChunksResult, existingVisualsResult] = await Promise.all([
        serviceClient
          .from('ai_tutor_pdf_pages')
          .select('id', { count: 'exact', head: true })
          .eq('document_id', document.id)
          .eq('user_id', auth.user.id),
        serviceClient
          .from('ai_tutor_pdf_chunks')
          .select('id', { count: 'exact', head: true })
          .eq('document_id', document.id)
          .eq('user_id', auth.user.id),
        serviceClient
          .from('ai_tutor_pdf_visuals')
          .select('id', { count: 'exact', head: true })
          .eq('document_id', document.id)
          .eq('user_id', auth.user.id),
      ]);
      const chunksSchemaMissing = isMissingRagChunkSchemaError(existingChunksResult.error);
      const visualsSchemaMissing = isMissingVisualSchemaError(existingVisualsResult.error);
      const hasIndexedPages = (existingPagesCount || 0) > 0;
      const hasIndexedChunks = chunksSchemaMissing || (existingChunksResult.count || 0) > 0;
      const hasIndexedVisuals = visualsSchemaMissing || (existingVisualsResult.count || 0) > 0;
      if (hasIndexedPages && hasIndexedChunks && hasIndexedVisuals) {
        return jsonResponse({
          document_id: document.id,
          status: 'ready',
          page_count: document.page_count,
          chunk_count: existingChunksResult.count ?? 0,
          visual_count: existingVisualsResult.count ?? 0,
        });
      }
      logPdfProcessingStage('repairing_incomplete_ready_document', {
        has_indexed_pages: hasIndexedPages,
        has_indexed_chunks: hasIndexedChunks,
        has_indexed_visuals: hasIndexedVisuals,
        chunks_schema_missing: chunksSchemaMissing,
      });
    }

    await serviceClient
      .from('ai_tutor_documents')
      .update({ status: 'processing', error_message: null, updated_at: new Date().toISOString() })
      .eq('id', document.id)
      .eq('user_id', auth.user.id);

    const { data: file, error: downloadError } = await supabase.storage.from(BUCKET).download(document.storage_path);
    if (downloadError || !file) throw new Error('The PDF could not be loaded from private storage.');

    const pdfBytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data: pdfBytes, useSystemFonts: true, isEvalSupported: false }).promise;
    if (pdf.numPages > MAX_PAGES) throw new Error('This PDF has more than ' + MAX_PAGES + ' pages.');

    const rawPageTexts = new Map<number, string>();
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const text = await page.getTextContent();
      const pageText = extractStructuredPageTextFromPdfItems(text.items as PdfTextItemLike[]);
      if (pageText) {
        rawPageTexts.set(pageNumber, pageText.slice(0, MAX_PAGE_TEXT));
      }
    }

    const clientVisuals = parseClientVisuals(body.visuals, auth.user.id, document.id, pdf.numPages);
    const validatedAssets: ValidatedVisualAsset[] = [];

    if (clientVisuals.length > 0) {
      const downloaded = await runWithConcurrency(clientVisuals, 4, async (item) => {
        const { data: visualBlob, error: visualDownloadError } = await serviceClient.storage
          .from(BUCKET)
          .download(item.storage_path);
        if (visualDownloadError || !visualBlob) return null;
        const visualBytes = new Uint8Array(await visualBlob.arrayBuffer());
        if (visualBytes.byteLength < 64) return null;
        return {
          page_number: item.page_number,
          visual_index: item.visual_index,
          storage_path: item.storage_path,
          mime_type: normalizeMimeType(item.mime_type, item.storage_path) || 'image/png',
          width: item.width ?? null,
          height: item.height ?? null,
          suggested_type: normalizeTutorVisualType(item.visual_type, 'diagram'),
          caption: item.caption || '',
          bbox: item.bbox ?? null,
          bytes: visualBytes,
        } satisfies ValidatedVisualAsset;
      });

      for (const asset of downloaded) {
        if (asset) validatedAssets.push(asset);
      }
    } else {
      // Server-side fallback when PDF is processed without browser visual uploads
      // (for example, direct backend calls or JPEG-embedded scanned PDFs).
      const embeddedJpegs = extractEmbeddedJpegImagesFromPdfBytes(pdfBytes, Math.min(24, MAX_VISUALS_PER_DOCUMENT));
      if (embeddedJpegs.length > 0) {
        const uploadedFallback = await runWithConcurrency(embeddedJpegs, 3, async (img, idx) => {
          const guessedPage = Math.min(pdf.numPages, Math.max(1, idx + 1));
          const storagePath = `${auth.user.id}/visuals/${document.id}/embedded-${guessedPage}-${idx + 1}.jpg`;
          const { error: uploadErr } = await serviceClient.storage
            .from(BUCKET)
            .upload(storagePath, img.bytes, { contentType: 'image/jpeg', upsert: true });
          if (uploadErr) return null;
          const isLowText = (rawPageTexts.get(guessedPage) || '').length < SCANNED_TEXT_THRESHOLD;
          return {
            page_number: guessedPage,
            visual_index: idx + 1,
            storage_path: storagePath,
            mime_type: 'image/jpeg' as const,
            width: img.width,
            height: img.height,
            suggested_type: (isLowText ? 'scanned_page' : 'diagram') as TutorVisualType,
            caption: '',
            bbox: null,
            bytes: img.bytes,
          } satisfies ValidatedVisualAsset;
        });

        for (const asset of uploadedFallback) {
          if (asset) validatedAssets.push(asset);
        }
      }
    }

    const geminiApiKey = Deno.env.get('GEMINI_API_KEY') || null;
    const visionModel = Deno.env.get('GEMINI_TUTOR_FALLBACK_MODEL') || 'gemini-2.5-flash';

    const enrichedAssets = await runWithConcurrency(validatedAssets, 3, async (asset) => {
      const surroundingText = rawPageTexts.get(asset.page_number) || '';
      const enrichment: VisualEnrichmentOutput = await analyzeVisualWithGemini(
        {
          page_number: asset.page_number,
          visual_index: asset.visual_index,
          mime_type: asset.mime_type,
          caption: asset.caption,
          surrounding_text: surroundingText,
          suggested_type: asset.suggested_type,
          bytes: asset.bytes,
        },
        { geminiApiKey, model: visionModel },
      );

      // Keep scanned pages even if flagged; skip pure decorative logos only when page already has rich text
      if (enrichment.is_decorative && asset.suggested_type !== 'scanned_page' && surroundingText.length > 80) {
        await serviceClient.storage.from(BUCKET).remove([asset.storage_path]).catch(() => undefined);
        return null;
      }

      return {
        asset,
        enrichment,
      };
    });

    const usableVisuals = enrichedAssets.filter(
      (entry): entry is { asset: ValidatedVisualAsset; enrichment: VisualEnrichmentOutput } => Boolean(entry),
    );

    const hasScannedPages = usableVisuals.some(
      (entry) =>
        entry.enrichment.visual_type === 'scanned_page' ||
        (rawPageTexts.get(entry.asset.page_number) || '').length < SCANNED_TEXT_THRESHOLD,
    );

    // Combine selectable page text with OCR & diagram descriptions so every scanned or visual page
    // participates cleanly in both Q&A and Quiz retrieval.
    const visualsByPage = new Map<number, Array<{ asset: ValidatedVisualAsset; enrichment: VisualEnrichmentOutput }>>();
    for (const entry of usableVisuals) {
      const list = visualsByPage.get(entry.asset.page_number) || [];
      list.push(entry);
      visualsByPage.set(entry.asset.page_number, list);
    }

    const pages: Array<{ document_id: string; user_id: string; page_number: number; content: string }> = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const textPart = rawPageTexts.get(pageNumber) || '';
      const pageVisuals = visualsByPage.get(pageNumber) || [];

      let combined = textPart;
      if (pageVisuals.length > 0) {
        const visualNotes = pageVisuals
          .map((item) => {
            const pieces = [
              `[${item.enrichment.visual_type.toUpperCase()} on page ${pageNumber}: ${item.enrichment.title}]`,
              item.enrichment.description,
              item.enrichment.ocr_text ? `Labels/OCR: ${item.enrichment.ocr_text}` : '',
            ].filter(Boolean);
            return pieces.join(' ');
          })
          .join('\n');

        combined = combined ? `${combined}\n\n${visualNotes}` : `[Scanned/Visual Page ${pageNumber}]\n${visualNotes}`;
      }

      const trimmed = cleanPdfPageText(combined).slice(0, MAX_PAGE_TEXT);
      if (trimmed) {
        pages.push({
          document_id: document.id,
          user_id: auth.user.id,
          page_number: pageNumber,
          content: trimmed,
        });
      }
    }

    if (!pages.length && !usableVisuals.length) {
      throw new Error('No readable text or visual diagrams were found in this PDF.');
    }

    const structuredChunks = buildStructuredDocumentChunks(
      pages.map(({ page_number, content }) => ({ page_number, content })),
    );

    const { error: deletePagesError } = await serviceClient
      .from('ai_tutor_pdf_pages')
      .delete()
      .eq('document_id', document.id)
      .eq('user_id', auth.user.id);
    if (deletePagesError) throw new Error('Extracted PDF page index could not be cleared for re-indexing.');

    for (let offset = 0; offset < pages.length; offset += 50) {
      const batch = pages.slice(offset, offset + 50);
      const { error: insertPagesError } = await serviceClient.from('ai_tutor_pdf_pages').insert(batch);
      if (insertPagesError) throw new Error('Extracted PDF page text could not be saved.');
    }

    // Generate & store structure-aware chunks + semantic embeddings when migration schema is present.
    let persistedChunkCount = 0;
    let embeddingStatus: 'ready' | 'partial' | 'none' | 'failed' = 'none';
    let embeddedChunkCount = 0;

    const deleteChunksResult = await serviceClient
      .from('ai_tutor_pdf_chunks')
      .delete()
      .eq('document_id', document.id)
      .eq('user_id', auth.user.id);

    if (!isMissingRagChunkSchemaError(deleteChunksResult.error)) {
      if (deleteChunksResult.error) {
        throw new Error('Previous PDF chunks could not be cleared before re-indexing.');
      }
      if (structuredChunks.length > 0) {
        const embedded = await generateChunkEmbeddingsWithRetry(
          structuredChunks,
          Boolean(geminiApiKey),
        );
        embeddingStatus = embedded.embeddingStatus;
        embeddedChunkCount = embedded.embeddedCount;

        for (let offset = 0; offset < structuredChunks.length; offset += 50) {
          const batch = structuredChunks.slice(offset, offset + 50);
          const rows = batch.map((chunk, idx) => {
            const vector = embedded.vectors[offset + idx];
            return {
              document_id: document.id,
              user_id: auth.user.id,
              chunk_index: chunk.chunk_index,
              page_number: chunk.page_number,
              page_end: chunk.page_end,
              heading: chunk.heading,
              content: chunk.content,
              embedding: vector ? '[' + vector.join(',') + ']' : null,
            };
          });
          const { error: insertChunksError } = await serviceClient.from('ai_tutor_pdf_chunks').insert(rows);
          if (insertChunksError && !isMissingRagChunkSchemaError(insertChunksError)) {
            throw new Error('Structured PDF chunks could not be saved.');
          }
          if (!insertChunksError) {
            persistedChunkCount += rows.length;
          }
        }
      }
    }

    // Store extracted visual metadata rows if the visuals table migration is present
    let persistedVisualCount = 0;
    const deleteVisuals = await serviceClient
      .from('ai_tutor_pdf_visuals')
      .delete()
      .eq('document_id', document.id)
      .eq('user_id', auth.user.id);

    if (!isMissingVisualSchemaError(deleteVisuals.error)) {
      if (usableVisuals.length > 0) {
        const visualRows = usableVisuals.map(({ asset, enrichment }) => ({
          document_id: document.id,
          user_id: auth.user.id,
          page_number: asset.page_number,
          visual_index: asset.visual_index,
          storage_path: asset.storage_path,
          mime_type: asset.mime_type,
          width: asset.width,
          height: asset.height,
          visual_type: enrichment.visual_type,
          title: enrichment.title,
          description: enrichment.description,
          ocr_text: enrichment.ocr_text,
          caption: asset.caption,
          bbox: asset.bbox,
        }));
        const { error: insertVisualsError } = await serviceClient.from('ai_tutor_pdf_visuals').insert(visualRows);
        if (insertVisualsError && !isMissingVisualSchemaError(insertVisualsError)) {
          throw new Error('Extracted PDF diagrams could not be saved.');
        }
        if (!insertVisualsError) persistedVisualCount = visualRows.length;
      }
    }

    const nowIso = new Date().toISOString();
    let readyUpdate = await serviceClient
      .from('ai_tutor_documents')
      .update({
        status: 'ready',
        page_count: pdf.numPages,
        visual_count: persistedVisualCount,
        has_scanned_pages: hasScannedPages,
        chunk_count: persistedChunkCount,
        indexed_pages_count: pages.length,
        embedding_status: embeddingStatus,
        indexing_version: 2,
        error_message: null,
        updated_at: nowIso,
      })
      .eq('id', document.id)
      .eq('user_id', auth.user.id);

    if (readyUpdate.error && isMissingRagChunkSchemaError(readyUpdate.error)) {
      readyUpdate = await serviceClient
        .from('ai_tutor_documents')
        .update({
          status: 'ready',
          page_count: pdf.numPages,
          visual_count: persistedVisualCount,
          has_scanned_pages: hasScannedPages,
          error_message: null,
          updated_at: nowIso,
        })
        .eq('id', document.id)
        .eq('user_id', auth.user.id);
    }

    if (readyUpdate.error && isMissingVisualSchemaError(readyUpdate.error)) {
      const fallbackReadyUpdate = await serviceClient
        .from('ai_tutor_documents')
        .update({
          status: 'ready',
          page_count: pdf.numPages,
          error_message: null,
          updated_at: nowIso,
        })
        .eq('id', document.id)
        .eq('user_id', auth.user.id);
      if (fallbackReadyUpdate.error) throw new Error('The AI Tutor PDF could not be marked ready.');
    } else if (readyUpdate.error) {
      throw new Error('The AI Tutor PDF could not be marked ready.');
    }

    logPdfProcessingStage('indexing_completed', {
      processing_status: 'ready',
      total_pdf_pages: pdf.numPages,
      extracted_page_count: pages.length,
      generated_chunk_count: structuredChunks.length,
      persisted_chunk_count: persistedChunkCount,
      embedding_status: embeddingStatus,
      embedded_chunk_count: embeddedChunkCount,
      visual_count: persistedVisualCount,
      has_scanned_pages: hasScannedPages,
    });

    return jsonResponse({
      document_id: document.id,
      status: 'ready',
      page_count: pdf.numPages,
      indexed_pages_count: pages.length,
      chunk_count: persistedChunkCount,
      embedding_status: embeddingStatus,
      visual_count: persistedVisualCount,
      has_scanned_pages: hasScannedPages,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PDF processing failed.';
    logPdfProcessingStage('indexing_failed', {
      processing_status: 'failed',
    });
    if (serviceClient && documentId && authenticatedUserId) {
      await serviceClient
        .from('ai_tutor_documents')
        .update({ status: 'failed', error_message: message, updated_at: new Date().toISOString() })
        .eq('id', documentId)
        .eq('user_id', authenticatedUserId);
    }
    return jsonResponse({ error: message }, 400);
  }
});
