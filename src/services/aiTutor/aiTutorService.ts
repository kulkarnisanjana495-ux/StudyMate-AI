import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from '../../lib/supabase';
import {
  AI_TUTOR_PREVIEW_DELETE_ALL_CONVERSATIONS_ACTION,
  createCleanupIncompleteConversationsRequest,
  createDeleteAllConversationsRequest,
  createDeleteConversationRequest,
} from '../../../supabase/functions/_shared/aiTutorDeletion';
import { createDeleteTutorDocumentRequest } from '../../../supabase/functions/_shared/aiTutorDocumentDeletion';
import {
  AI_TUTOR_CREATE_SHARE_LINK_ACTION,
  AI_TUTOR_GET_SHARE_STATUS_ACTION,
  AI_TUTOR_GET_SHARED_CONVERSATION_ACTION,
  AI_TUTOR_REVOKE_SHARE_LINK_ACTION,
  isValidShareToken,
  type SharedTutorConversationPayload,
  type SharedTutorMessagePayload,
} from '../../../supabase/functions/_shared/aiTutorSharing';
import type {
  TutorSourceCitation,
  TutorVerificationSummary,
} from '../../../supabase/functions/_shared/aiTutorEvidence';
import {
  detectPrintedPageMap,
  verifyTutorAnswerEvidence,
} from '../../../supabase/functions/_shared/aiTutorEvidence';
import type { DirectMcqAnswerStyle } from '../../../supabase/functions/_shared/aiTutorDirectMcq';
import type { TutorDifficulty, TutorOutputIntent } from '../../../supabase/functions/_shared/aiTutorIntent';
import type { TutorMessageVisual } from '../../../supabase/functions/_shared/aiTutorVisuals';
import {
  buildAskTutorRequest,
  buildEditTutorQuestionRequest,
  buildGenerateTutorQuizRequest,
  isValidTutorUuid,
} from '../../../supabase/functions/_shared/aiTutorRequestContract';
import {
  extractPdfVisualAssets,
  extractPdfVisualAssetsFromBuffer,
  type PdfVisualExtractionResult,
} from './pdfVisualExtractor';

export type {
  SharedTutorConversationPayload as SharedTutorConversation,
  SharedTutorMessagePayload as SharedTutorMessage,
  TutorMessageVisual,
  TutorSourceCitation,
  TutorVerificationSummary,
};

export type TutorExpertise = 'beginner' | 'intermediate' | 'expert';
export type TutorMode = 'explanation' | 'quiz';
export type TutorDocumentStatus = 'uploading' | 'processing' | 'ready' | 'failed';

export interface TutorDocument {
  id: string;
  user_id: string;
  title: string;
  storage_path: string;
  status: TutorDocumentStatus;
  page_count: number | null;
  visual_count?: number;
  has_scanned_pages?: boolean;
  error_message: string | null;
  created_at: string;
}

export interface TutorConversation {
  id: string;
  user_id: string;
  document_id: string | null;
  title: string;
  expertise_level: TutorExpertise;
  active_mode: TutorMode;
  created_at: string;
  updated_at: string;
}

export interface TutorMessage {
  structured_diagram?: import('../../components/aiTutor/TutorFigure').State;
  id: string;
  conversation_id: string;
  user_id: string;
  role: 'user' | 'assistant';
  content: string;
  source_pages: number[];
  source_visuals?: TutorMessageVisual[];
  source_citations?: TutorSourceCitation[];
  verification_summary?: TutorVerificationSummary;
  marks_requested: string | null;
  difficulty_level?: TutorDifficulty | null;
  output_intent?: TutorOutputIntent | null;
  mcq_count?: number | null;
  created_at: string;
}

function hydrateTutorMessage(raw: TutorMessage): TutorMessage {
  const saved = raw.structured_diagram;
  if (!saved) return raw;
  return {...raw, source_citations:raw.source_citations ?? saved.citations,
    verification_summary:raw.verification_summary ?? saved.verification};
}

export class TutorPersistencePendingError extends Error {
  constructor(message: string, readonly messages: TutorMessage[]) {
    super(message);
    this.name = 'TutorPersistencePendingError';
  }
}

export interface TutorQuestion {
  question: string;
  options: string[];
  source_pages: number[];
  correct_index?: number;
  explanation?: string;
}

export interface TutorQuiz {
  id: string;
  conversation_id: string;
  user_id: string;
  topic: string;
  question_count: number;
  questions: TutorQuestion[];
  source_pages: number[];
  created_at: string;
}

export interface TutorAttempt {
  id: string;
  quiz_id: string;
  user_id: string;
  answers: Record<string, number>;
  score: number | null;
  status: 'in_progress' | 'submitted';
  started_at: string;
  submitted_at: string | null;
}

export interface TutorReviewKey {
  correct_index: number;
  explanation: string;
}

// The document and conversation lists mount together. Only share an in-flight
// identity check, never a cached authorization result across sessions.
const checks = new Map<string, Promise<void>>();
function verifyCurrentUser(expectedUserId: string) {
  const pending = checks.get(expectedUserId);
  if (pending) return pending;
  const next = checkCurrentUser(expectedUserId).finally(() => checks.delete(expectedUserId));
  checks.set(expectedUserId, next);
  return next;
}
async function checkCurrentUser(expectedUserId: string): Promise<void> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Sign in to use AI Tutor.');
  if (data.user.id !== expectedUserId) throw new Error('This action is only available for your own AI Tutor data.');
}

function throwFunctionError(error: unknown, data: { error?: string } | null, fallback: string): void {
  if (!error && !data?.error) return;
  throw new Error(data?.error || (error instanceof Error ? error.message : fallback));
}

async function throwTutorDeletionError(
  error: unknown,
  data: { error?: string } | null,
  fallback: string,
): Promise<void> {
  if (!error && !data?.error) return;
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;
  let responseMessage: string | null = null;
  if (context instanceof Response) {
    try {
      const payload: unknown = await context.clone().json();
      if (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string') {
        responseMessage = payload.error;
      }
    } catch {
      // Retain the safe SDK error/fallback if the response body is not JSON.
    }
  }
  throw new Error(responseMessage || data?.error || (error instanceof Error ? error.message : fallback));
}

async function throwTutorAskError(
  error: unknown,
  data: { error?: string; persistence_pending?: boolean; messages?: unknown } | null,
  fallback: string
): Promise<void> {
  if (!error && !data?.error) return;

  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;
  const status = context instanceof Response ? context.status : null;
  let responseMessage: string | null = null;
  let backendErrorCategory: string | null = null;
  let requestId: string | null = null;
  let persistencePending = data?.persistence_pending === true;
  let pendingMessages: unknown = data?.messages;
  if (context instanceof Response) {
    try {
      const payload: unknown = await context.clone().json();
      if (payload && typeof payload === 'object') {
        const body = payload as Record<string, unknown>;
        if (typeof body.error === 'string') responseMessage = body.error;
        if (typeof body.error_category === 'string' && body.error_category.trim()) {
          backendErrorCategory = body.error_category.trim();
        }
        if (typeof body.request_id === 'string' && body.request_id.trim()) {
          requestId = body.request_id.trim();
        }
        persistencePending = body.persistence_pending === true;
        pendingMessages = body.messages;
      }
    } catch {
      // The response body may not be JSON; retain the safe fallback message.
    }
  }

  console.error(JSON.stringify({
    event: 'ai_tutor_frontend_request',
    stage: 'edge_function_error_response',
    http_status: status,
    error_category: backendErrorCategory || (status ? 'edge_function_non_2xx' : 'edge_function_invoke_failed'),
    ...(backendErrorCategory ? { backend_error_category: backendErrorCategory } : {}),
    ...(requestId ? { request_id: requestId } : {}),
    response_body_parsed: responseMessage !== null,
  }));
  if (persistencePending && isTutorMessagePair(pendingMessages)) {
    throw new TutorPersistencePendingError(responseMessage || data?.error || 'The response was generated but could not be saved.', pendingMessages);
  }
  const err = new Error(responseMessage || data?.error || fallback) as Error & {
    errorCategory?: string;
    requestId?: string;
  };
  if (backendErrorCategory) err.errorCategory = backendErrorCategory;
  if (requestId) err.requestId = requestId;
  throw err;
}

function isTutorMessagePair(value: unknown): value is TutorMessage[] {
  return Array.isArray(value) && value.length === 2 && value.every((message, index) => {
    if (!message || typeof message !== 'object') return false;
    const row = message as Record<string, unknown>;
    return row.role === (index === 0 ? 'user' : 'assistant') &&
      typeof row.id === 'string' && typeof row.conversation_id === 'string' &&
      typeof row.user_id === 'string' && typeof row.content === 'string' &&
      Array.isArray(row.source_pages) &&
      (row.marks_requested === null || typeof row.marks_requested === 'string') &&
      typeof row.created_at === 'string';
  });
}

export async function listTutorDocuments(userId: string): Promise<TutorDocument[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_documents')
    .select('id, user_id, title, storage_path, status, page_count, visual_count, has_scanned_pages, error_message, created_at')
    .eq('user_id', userId).order('created_at', { ascending: false });
  if (!error) return (data || []) as TutorDocument[];
  // Backward-compatible fallback if older DB schema omits visual columns
  const fallback = await supabase.from('ai_tutor_documents')
    .select('id, user_id, title, storage_path, status, page_count, error_message, created_at')
    .eq('user_id', userId).order('created_at', { ascending: false });
  if (fallback.error) {
    throw new Error('AI Tutor attachments could not be loaded. Apply the AI Tutor migration and try again.');
  }
  return (fallback.data || []) as TutorDocument[];
}

export async function uploadTutorPdf(userId: string, file: File): Promise<TutorDocument> {
  await verifyCurrentUser(userId);
  if (!file.size || file.size > 25 * 1024 * 1024) throw new Error('Choose a non-empty PDF up to 25 MB.');
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) throw new Error('Choose a PDF file.');
  const signature = new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer());
  if (!signature.includes('%PDF-')) throw new Error('The selected file does not contain a valid PDF signature.');

  const path = userId + '/' + crypto.randomUUID() + '.pdf';
  const { error: uploadError } = await supabase.storage.from('ai-tutor-pdfs')
    .upload(path, file, { contentType: 'application/pdf', upsert: false });
  if (uploadError) throw new Error('PDF upload failed: ' + uploadError.message);

  const { data, error } = await supabase.from('ai_tutor_documents').insert({
    user_id: userId,
    title: file.name.replace(/\.pdf$/i, '').trim() || 'AI Tutor attachment',
    storage_path: path,
    status: 'uploading',
  }).select('id, user_id, title, storage_path, status, page_count, error_message, created_at').single();
  if (error || !data) {
    const { error: cleanupError } = await supabase.storage.from('ai-tutor-pdfs').remove([path]);
    throw new Error('The PDF record could not be saved.' + (error ? ' ' + error.message : '') +
      (cleanupError ? ' The uploaded file could not be removed: ' + cleanupError.message : ''));
  }
  return data as TutorDocument;
}

export async function processTutorPdf(
  documentId: string,
  options?: {
    file?: File;
    storagePath?: string;
    userId?: string;
    visualsOnly?: boolean;
    onProgress?: (status: string) => void;
  },
): Promise<{ pageCount: number | null; visualCount: number; hasScannedPages: boolean }> {
  const uploadedVisuals: Array<{
    page_number: number;
    visual_index: number;
    storage_path: string;
    mime_type: string;
    width: number;
    height: number;
    visual_type: string;
    caption: string;
    bbox: { x: number; y: number; width: number; height: number };
  }> = [];

  if (options?.userId && (options.file || options.storagePath)) {
    let allowVision=true;
    const uploadBatch = async (items: PdfVisualExtractionResult['visuals'])=>{
      const offset=uploadedVisuals.length;
      options.onProgress?.(`Uploading ${items.length} extracted PDF diagram(s)...`);
      for (const visual of items) {
        const storagePath = `${options.userId}/visuals/${documentId}/page-${visual.page_number}-fig-${visual.visual_index}.png`;
        const { error: uploadVisualError } = await supabase.storage
          .from('ai-tutor-pdfs')
          .upload(storagePath, visual.blob, { contentType: 'image/png', upsert: true });

        if(uploadVisualError) options.onProgress?.('Unable to upload figure on page '+visual.page_number);
        if (!uploadVisualError) {
          uploadedVisuals.push({
            page_number: visual.page_number,
            visual_index: visual.visual_index,
            storage_path: storagePath,
            mime_type: visual.mime_type,
            width: visual.width,
            height: visual.height,
            visual_type: visual.visual_type,
            caption: visual.caption,
            bbox: visual.bbox,
          });
        }
      }
      const stored=uploadedVisuals.slice(offset).filter(item=>item.visual_type==='scanned_page' || !item.caption || item.caption.length<24);
      for(let i=0;allowVision && i<stored.length;i+=6) {
        const {data,error}=await supabase.functions.invoke('ai-tutor-process-pdf',{
          body:{document_id:documentId,visual_batch:true,visuals:stored.slice(i,i+6)}
        });
        allowVision=!error && data?.vision_available===true;
        if(!allowVision) options.onProgress?.('Continuing with PDF captions and text. Vision analysis is unavailable.');
      }
    };

    if (options.file) {
      await extractPdfVisualAssets(options.file, options.onProgress, uploadBatch);
    } else if (options.storagePath) {
      options.onProgress?.('Scanning uploaded PDF for diagrams...');
      const { data: downloadedPdf } = await supabase.storage
        .from('ai-tutor-pdfs')
        .download(options.storagePath);
      if (downloadedPdf) {
        const buffer = await downloadedPdf.arrayBuffer();
        await extractPdfVisualAssetsFromBuffer(buffer, options.onProgress, uploadBatch);
      }
    }
  }

  options?.onProgress?.('Analyzing PDF pages and diagrams...');
  const { data, error } = await supabase.functions.invoke('ai-tutor-process-pdf', {
    body: {
      document_id: documentId,
      visuals: uploadedVisuals,
      ...(options?.visualsOnly ? { visuals_only: true } : {}),
    },
  });
  throwFunctionError(error, data, 'The PDF could not be processed.');
  if (data?.status !== 'ready') throw new Error(data?.error || 'The PDF is not ready yet.');

  return {
    pageCount: typeof data?.page_count === 'number' ? data.page_count : null,
    visualCount: typeof data?.visual_count === 'number' ? data.visual_count : 0,
    hasScannedPages: data?.has_scanned_pages === true,
  };
}

const visualBackfillAttemptedDocs = new Set<string>();

/**
 * Ensures an already-ready PDF has its embedded/vector/scanned diagrams indexed
 * at least once without re-extracting on every question.
 */
export async function ensureTutorDocumentVisualsIndexed(
  document: TutorDocument,
  userId: string,
  onProgress?: (status: string) => void,
): Promise<TutorDocument> {
  if (
    document.status !== 'ready' ||
    !document.storage_path ||
    (document.visual_count ?? 0) > 0 ||
    visualBackfillAttemptedDocs.has(document.id)
  ) {
    return document;
  }

  visualBackfillAttemptedDocs.add(document.id);
  try {
    const { count, error } = await supabase
      .from('ai_tutor_pdf_visuals')
      .select('id', { count: 'exact', head: true })
      .eq('document_id', document.id)
      .eq('user_id', userId);
    if (!error && typeof count === 'number' && count > 0) {
      return { ...document, visual_count: count };
    }
    const result = await processTutorPdf(document.id, {
      storagePath: document.storage_path,
      userId,
      visualsOnly: true,
      onProgress,
    });
    return {
      ...document,
      visual_count: result.visualCount,
      has_scanned_pages: result.hasScannedPages,
    };
  } catch {
    return document;
  }
}

const signedVisualUrlCache = new Map<string, { url: string; expiresAt: number }>();

export async function resolveTutorVisualUrls(storagePaths: string[], refresh=false): Promise<Record<string, string>> {
  const uniquePaths = [...new Set(storagePaths.filter(Boolean))];
  if (!uniquePaths.length) return {};

  const {data:{session}}=await supabase.auth.getSession();
  if(!session)return {};
  const scoped=(path:string)=>session.user.id+'|'+path;
  const resolved: Record<string, string> = {};
  const missing: string[] = [];
  const now = Date.now();

  for (const path of uniquePaths) {
    if(refresh)signedVisualUrlCache.delete(scoped(path));
    const cached = signedVisualUrlCache.get(scoped(path));
    if (cached && cached.expiresAt > now + 60_000) {
      resolved[path] = cached.url;
    } else {
      missing.push(path);
    }
  }

  if (missing.length > 0) {
    const { data, error } = await supabase.storage.from('ai-tutor-pdfs').createSignedUrls(missing, 3600);
    if (!error && Array.isArray(data)) {
      for (const entry of data) {
        if (entry?.path && entry?.signedUrl) {
          resolved[entry.path] = entry.signedUrl;
          signedVisualUrlCache.set(scoped(entry.path), {
            url: entry.signedUrl,
            expiresAt: now + 3500_000,
          });
        }
      }
    } else {
      await Promise.all(
        missing.map(async (path) => {
          const { data: singleData } = await supabase.storage.from('ai-tutor-pdfs').createSignedUrl(path, 3600);
          if (singleData?.signedUrl) {
            resolved[path] = singleData.signedUrl;
            signedVisualUrlCache.set(scoped(path), {
              url: singleData.signedUrl,
              expiresAt: now + 3500_000,
            });
          }
        }),
      );
    }
  }

  return resolved;
}

export async function getTutorPdfSignedUrl(storagePath: string): Promise<string | null> {
  if (!storagePath) return null;
  const resolved = await resolveTutorVisualUrls([storagePath]);
  return resolved[storagePath] || null;
}

export async function fetchTutorPageCitationDetail(input: {
  userId: string;
  documentId: string;
  pageNumber: number;
  answerText?: string;
}): Promise<TutorSourceCitation | null> {
  await verifyCurrentUser(input.userId);
  if (!input.documentId || !Number.isInteger(input.pageNumber) || input.pageNumber <= 0) {
    return null;
  }

  const [{ data: pageRows }, { data: chunkRows }] = await Promise.all([
    supabase
      .from('ai_tutor_pdf_pages')
      .select('page_number, content')
      .eq('document_id', input.documentId)
      .eq('user_id', input.userId)
      .gte('page_number', Math.max(1, input.pageNumber - 1))
      .lte('page_number', input.pageNumber + 1)
      .order('page_number', { ascending: true }),
    supabase
      .from('ai_tutor_pdf_chunks')
      .select('chunk_index, page_number, page_end, heading, content')
      .eq('document_id', input.documentId)
      .eq('user_id', input.userId)
      .lte('page_number', input.pageNumber)
      .gte('page_end', input.pageNumber)
      .order('chunk_index', { ascending: true }),
  ]);

  const typedPages = (pageRows || []) as Array<{ page_number: number; content: string }>;
  const targetPageRow = typedPages.find((p) => p.page_number === input.pageNumber);
  const printedMap = detectPrintedPageMap(typedPages);
  const printedPage = printedMap.get(input.pageNumber)?.printed_page ?? null;

  const typedChunks = (chunkRows || []) as Array<{
    chunk_index: number;
    page_number: number;
    page_end: number;
    heading: string;
    content: string;
  }>;

  if (input.answerText && (typedChunks.length > 0 || targetPageRow)) {
    const candidateChunks = typedChunks.length > 0
      ? typedChunks
      : targetPageRow
        ? [{
            chunk_index: input.pageNumber - 1,
            page_number: targetPageRow.page_number,
            page_end: targetPageRow.page_number,
            heading: '',
            content: targetPageRow.content,
          }]
        : [];

    const verification = verifyTutorAnswerEvidence({
      answer: input.answerText,
      deliveredChunks: candidateChunks,
      pages: typedPages,
      selectedVisuals: [],
      printedPageMap: printedMap,
    });
    const matched = verification.citations.find((c) => c.page_number === input.pageNumber);
    if (matched) return matched;
  }

  const fallbackChunk = typedChunks[0];
  const rawContent = targetPageRow?.content || fallbackChunk?.content || '';
  if (!rawContent.trim()) return null;

  return {
    page_number: input.pageNumber,
    printed_page: printedPage,
    chunk_index: fallbackChunk?.chunk_index ?? Math.max(0, input.pageNumber - 1),
    ...(fallbackChunk?.heading ? { heading: fallbackChunk.heading } : {}),
    excerpt: rawContent.length <= 650 ? rawContent : rawContent.slice(0, 650).trimEnd() + '…',
    supported_claims: [],
    verification_status: 'verified',
    confidence: 0.5,
  };
}

export async function deleteTutorDocument(
  userId: string,
  conversationId: string | null,
  documentId: string,
): Promise<{ deleted: boolean; detached: boolean; remainingReferences: number }> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: createDeleteTutorDocumentRequest(conversationId, documentId),
  });
  await throwTutorDeletionError(error, data, 'The AI Tutor PDF could not be deleted.');
  if (data?.document_id !== documentId || typeof data?.deleted !== 'boolean' ||
      typeof data?.detached !== 'boolean' || !Number.isInteger(data?.remaining_references) ||
      data.remaining_references < 0) {
    throw new Error('The AI Tutor PDF deletion could not be confirmed. Refresh attachments and try again.');
  }
  return {
    deleted: data.deleted as boolean,
    detached: data.detached as boolean,
    remainingReferences: data.remaining_references as number,
  };
}

export async function listTutorConversations(userId: string): Promise<TutorConversation[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_conversations').select('*')
    .eq('user_id', userId).order('updated_at', { ascending: false });
  if (error) throw new Error('AI Tutor conversation history could not be loaded.');
  return (data || []) as TutorConversation[];
}

export async function createTutorConversation(input: {
  userId: string;
  title: string;
  expertise: TutorExpertise;
  mode: TutorMode;
  documentId: string | null;
}): Promise<TutorConversation> {
  await verifyCurrentUser(input.userId);
  const { data, error } = await supabase.from('ai_tutor_conversations').insert({
    user_id: input.userId,
    title: input.title.trim().slice(0, 120) || 'AI Tutor conversation',
    expertise_level: input.expertise,
    active_mode: input.mode,
    document_id: input.documentId,
  }).select('*').single();
  if (error || !data) throw new Error('The AI Tutor conversation could not be started: ' + (error?.message || 'No conversation returned.'));
  return data as TutorConversation;
}

export async function deleteTutorConversation(userId: string, conversationId: string): Promise<void> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: createDeleteConversationRequest(conversationId),
  });
  await throwTutorDeletionError(error, data, 'The conversation could not be deleted.');
  if (data?.deleted !== true) throw new Error('The conversation could not be deleted. Please retry.');
}

export async function countIncompleteTutorConversations(userId: string): Promise<number> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: 'preview_incomplete_conversations' },
  });
  await throwTutorDeletionError(error, data, 'Incomplete conversations could not be checked.');
  if (!Number.isInteger(data?.count) || data.count < 0) {
    throw new Error('Incomplete conversations could not be checked. Please retry.');
  }
  return data.count as number;
}

export async function cleanupIncompleteTutorConversations(userId: string): Promise<string[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: createCleanupIncompleteConversationsRequest(),
  });
  await throwTutorDeletionError(error, data, 'Incomplete conversations could not be deleted.');
  if (!Array.isArray(data?.deleted_conversation_ids) ||
      !data.deleted_conversation_ids.every((id: unknown) => typeof id === 'string')) {
    throw new Error('Incomplete conversations could not be deleted. Please retry.');
  }
  return data.deleted_conversation_ids as string[];
}

export type TutorHistoryCounts = { conversations: number; messages: number };

export async function previewDeleteAllTutorHistory(userId: string): Promise<TutorHistoryCounts> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: AI_TUTOR_PREVIEW_DELETE_ALL_CONVERSATIONS_ACTION },
  });
  await throwTutorDeletionError(error, data, 'AI Tutor history could not be checked.');
  if (!Number.isInteger(data?.conversation_count) || data.conversation_count < 0 ||
      !Number.isInteger(data?.message_count) || data.message_count < 0) {
    throw new Error('AI Tutor history could not be checked. Please retry.');
  }
  return { conversations: data.conversation_count, messages: data.message_count };
}

export async function deleteAllTutorHistory(userId: string): Promise<TutorHistoryCounts> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: createDeleteAllConversationsRequest(),
  });
  await throwTutorDeletionError(error, data, 'AI Tutor history could not be deleted.');
  if (!Number.isInteger(data?.deleted_conversations) || data.deleted_conversations < 0 ||
      !Number.isInteger(data?.deleted_messages) || data.deleted_messages < 0 || data?.history_empty !== true) {
    throw new Error('AI Tutor history could not be verified as empty. Refresh history and try again.');
  }
  return { conversations: data.deleted_conversations, messages: data.deleted_messages };
}

export async function updateTutorConversation(
  userId: string,
  conversationId: string,
  values: Partial<Pick<TutorConversation, 'document_id' | 'expertise_level' | 'active_mode'>>
): Promise<void> {
  await verifyCurrentUser(userId);
  const { error } = await supabase.from('ai_tutor_conversations')
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq('id', conversationId).eq('user_id', userId);
  if (error) throw new Error('The AI Tutor conversation could not be updated: ' + error.message);
}

export async function listTutorMessages(userId: string, conversationId: string): Promise<TutorMessage[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_messages').select('*')
    .eq('conversation_id', conversationId).eq('user_id', userId).order('created_at', { ascending: true });
  if (error) throw new Error('The AI Tutor conversation could not be loaded.');
  return ((data || []) as TutorMessage[]).map(hydrateTutorMessage);
}

export function buildTutorQuestionMarksBody(
  marks: string | null | undefined,
  customMarks?: number,
): { marks: string | null; custom_marks?: number } {
  const normalized = typeof marks === 'string' ? marks.trim().toLowerCase() : '';
  if (!normalized) {
    return { marks: null };
  }
  if (normalized === 'custom' && typeof customMarks === 'number' && Number.isInteger(customMarks)) {
    return { marks: 'custom', custom_marks: customMarks };
  }
  return { marks: normalized };
}

export async function askTutor(input: {
  conversationId: string;
  question: string;
  marks: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
}): Promise<TutorMessage[]> {
  const payload = buildAskTutorRequest(input);
  console.info(JSON.stringify({
    event: 'ai_tutor_frontend_request',
    stage: 'request_dispatched',
    action: payload.action,
    has_conversation_id: true,
    conversation_id: payload.conversation_id,
  }));
  const { data, error, response } = await supabase.functions.invoke('ai-tutor', {
    body: payload,
  });
  await throwTutorAskError(error, data, 'AI Tutor could not answer. Please retry.');
  if (!Array.isArray(data?.messages)) {
    console.error(JSON.stringify({
      event: 'ai_tutor_frontend_request',
      stage: 'success_response_invalid',
      http_status: response?.status ?? 200,
      error_category: 'invalid_response_shape',
    }));
    throw new Error('AI Tutor returned an unexpected response. Please retry.');
  }
  console.info(JSON.stringify({
    event: 'ai_tutor_frontend_request',
    stage: 'success_response_parsed',
    http_status: response?.status ?? 200,
    message_count: data.messages.length,
  }));
  return (data.messages as TutorMessage[]).map(hydrateTutorMessage);
}

export function resolveTutorEditMarks(
  messageMarksRequested: string | null | undefined,
  fallbackMarks: string | null,
  fallbackCustomMarks?: number,
): { marks: string | null; customMarks?: number } {
  const match = typeof messageMarksRequested === 'string'
    ? messageMarksRequested.trim().match(/^(\d+)\s+marks?$/i)
    : null;
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if ([2, 5, 7, 10, 15].includes(parsed)) {
      return { marks: String(parsed) };
    }
    if (parsed >= 1 && parsed <= 100) {
      return { marks: 'custom', customMarks: parsed };
    }
  }
  const normalizedFallback = typeof fallbackMarks === 'string' && fallbackMarks.trim()
    ? fallbackMarks.trim().toLowerCase()
    : null;
  return {
    marks: normalizedFallback,
    ...(normalizedFallback === 'custom' && fallbackCustomMarks ? { customMarks: fallbackCustomMarks } : {}),
  };
}

export type EditTutorQuestionResult =
  | {
      mode: 'incremental';
      editedMessage: TutorMessage;
      regeneratedReply: TutorMessage;
      timingsMs?: Record<string, number>;
    }
  | {
      mode: 'full';
      messages: TutorMessage[];
      timingsMs?: Record<string, number>;
    };

export async function editTutorQuestion(input: {
  conversationId: string;
  messageId: string;
  question: string;
  marks: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
}): Promise<EditTutorQuestionResult> {
  const payload = buildEditTutorQuestionRequest(input);
  const startedAt = Date.now();
  console.info(JSON.stringify({
    event: 'ai_tutor_frontend_request',
    stage: 'request_dispatched',
    action: payload.action,
    has_conversation_id: true,
    conversation_id: payload.conversation_id,
    has_message_id: true,
  }));
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: payload,
  });
  await throwTutorAskError(error, data, 'Could not update the question and regenerate the response.');
  const clientDurationMs = Date.now() - startedAt;
  const timingsMs =
    data?.timings_ms && typeof data.timings_ms === 'object'
      ? (data.timings_ms as Record<string, number>)
      : undefined;

  console.info(JSON.stringify({
    event: 'ai_tutor_edit_question_completed',
    client_duration_ms: clientDurationMs,
    incremental_update: Boolean(data?.edited_message && data?.regenerated_reply),
    ...(timingsMs ? { timings_ms: timingsMs } : {}),
  }));

  if (data?.edited_message && data?.regenerated_reply) {
    return {
      mode: 'incremental',
      editedMessage: data.edited_message as TutorMessage,
      regeneratedReply: hydrateTutorMessage(data.regenerated_reply as TutorMessage),
      timingsMs,
    };
  }
  if (!Array.isArray(data?.messages)) {
    throw new Error('AI Tutor returned an unexpected response while updating this question.');
  }
  return {
    mode: 'full',
    messages: (data.messages as TutorMessage[]).map(hydrateTutorMessage),
    timingsMs,
  };
}

export async function saveTutorMessages(
  userId: string,
  conversationId: string,
  messages: TutorMessage[],
): Promise<TutorMessage[]> {
  await verifyCurrentUser(userId);
  if (!isTutorMessagePair(messages)) throw new Error('The generated message pair is invalid.');
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: 'save_messages', conversation_id: conversationId, messages },
  });
  throwFunctionError(error, data, 'The generated answer could not be saved. Please retry.');
  if (!Array.isArray(data?.messages) || data.messages.length !== 2) {
    throw new Error('The saved messages could not be confirmed. Please retry.');
  }
  return (data.messages as TutorMessage[]).map(hydrateTutorMessage);
}

export async function generateTutorQuiz(input: {
  conversationId: string;
  topic: string;
  questionCount: number;
}): Promise<TutorQuiz> {
  const payload = buildGenerateTutorQuizRequest(input);
  if (!isValidTutorUuid(payload.conversation_id)) {
    throw new Error('A valid saved conversation is required before generating a quiz.');
  }
  console.info(JSON.stringify({
    event: 'ai_tutor_frontend_request',
    stage: 'request_dispatched',
    action: payload.action,
    has_conversation_id: true,
    conversation_id: payload.conversation_id,
  }));
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: payload,
  });
  throwFunctionError(error, data, 'AI Tutor could not generate that quiz. Please retry.');
  return data.quiz as TutorQuiz;
}

export async function listTutorQuizzes(userId: string, conversationId: string): Promise<TutorQuiz[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_quizzes').select('*')
    .eq('conversation_id', conversationId).eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw new Error('Saved AI Tutor quizzes could not be loaded.');
  return (data || []) as TutorQuiz[];
}

export async function listTutorAttempts(userId: string, quizId: string): Promise<TutorAttempt[]> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_quiz_attempts').select('*')
    .eq('quiz_id', quizId).eq('user_id', userId).order('started_at', { ascending: false });
  if (error) throw new Error('Quiz attempts could not be loaded.');
  return (data || []) as TutorAttempt[];
}

export async function startTutorAttempt(userId: string, quizId: string): Promise<TutorAttempt> {
  await verifyCurrentUser(userId);
  const { data, error } = await supabase.from('ai_tutor_quiz_attempts')
    .insert({ user_id: userId, quiz_id: quizId, answers: {} }).select('*').single();
  if (error || !data) throw new Error('The quiz attempt could not be started: ' + (error?.message || 'No attempt returned.'));
  return data as TutorAttempt;
}

export async function saveTutorAnswers(
  userId: string,
  attemptId: string,
  answers: Record<string, number>
): Promise<void> {
  await verifyCurrentUser(userId);
  const { error } = await supabase.from('ai_tutor_quiz_attempts').update({ answers })
    .eq('id', attemptId).eq('user_id', userId).eq('status', 'in_progress');
  if (error) throw new Error('Your quiz answers could not be saved.');
}

export async function submitTutorAttempt(userId: string, attemptId: string): Promise<{
  attempt: TutorAttempt;
  answer_keys: TutorReviewKey[];
}> {
  await verifyCurrentUser(userId);
  return reviewTutorAttempt('submit', attemptId);
}

export async function loadTutorReview(userId: string, attemptId: string): Promise<{
  attempt: TutorAttempt;
  answer_keys: TutorReviewKey[];
}> {
  await verifyCurrentUser(userId);
  return reviewTutorAttempt('review', attemptId);
}

async function reviewTutorAttempt(action: 'submit' | 'review', attemptId: string): Promise<{
  attempt: TutorAttempt;
  answer_keys: TutorReviewKey[];
}> {
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action, attempt_id: attemptId },
  });
  throwFunctionError(error, data, 'The quiz could not be submitted.');
  return data as { attempt: TutorAttempt; answer_keys: TutorReviewKey[] };
}

const SHARE_CONVERSATION_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function getTutorConversationShareStatus(
  userId: string,
  conversationId: string,
): Promise<{ isShared: boolean; shareToken: string | null; createdAt: string | null }> {
  await verifyCurrentUser(userId);
  if (!SHARE_CONVERSATION_UUID_REGEX.test(conversationId)) {
    throw new Error('Save the AI Tutor conversation before sharing.');
  }
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: AI_TUTOR_GET_SHARE_STATUS_ACTION, conversation_id: conversationId },
  });
  await throwTutorDeletionError(error, data, 'Share status could not be loaded.');
  return {
    isShared: data?.is_shared === true && typeof data?.share_token === 'string',
    shareToken: typeof data?.share_token === 'string' ? data.share_token : null,
    createdAt: typeof data?.created_at === 'string' ? data.created_at : null,
  };
}

export async function createTutorConversationShareLink(
  userId: string,
  conversationId: string,
): Promise<{ shareToken: string; createdAt: string; reused: boolean }> {
  await verifyCurrentUser(userId);
  if (!SHARE_CONVERSATION_UUID_REGEX.test(conversationId)) {
    throw new Error('Save the AI Tutor conversation before generating a share link.');
  }
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: AI_TUTOR_CREATE_SHARE_LINK_ACTION, conversation_id: conversationId },
  });
  await throwTutorDeletionError(error, data, 'Share link could not be generated. Please retry.');
  if (typeof data?.share_token !== 'string' || !isValidShareToken(data.share_token)) {
    throw new Error('The server returned an invalid share link token.');
  }
  return {
    shareToken: data.share_token,
    createdAt: typeof data.created_at === 'string' ? data.created_at : new Date().toISOString(),
    reused: data.reused === true,
  };
}

export async function revokeTutorConversationShareLink(
  userId: string,
  conversationId: string,
): Promise<void> {
  await verifyCurrentUser(userId);
  if (!SHARE_CONVERSATION_UUID_REGEX.test(conversationId)) {
    throw new Error('A valid saved conversation is required.');
  }
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: AI_TUTOR_REVOKE_SHARE_LINK_ACTION, conversation_id: conversationId },
  });
  await throwTutorDeletionError(error, data, 'The share link could not be revoked. Please retry.');
  if (data?.revoked !== true) {
    throw new Error('The share link revocation could not be confirmed.');
  }
}

export async function getSharedTutorConversation(
  shareToken: string,
): Promise<SharedTutorConversationPayload> {
  if (!isValidShareToken(shareToken)) {
    throw new Error('This shared conversation link is invalid or malformed.');
  }
  const response = await fetch(`${SUPABASE_URL}/functions/v1/ai-tutor`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({
      action: AI_TUTOR_GET_SHARED_CONVERSATION_ACTION,
      share_token: shareToken.trim(),
    }),
  });
  let data: { conversation?: SharedTutorConversationPayload; error?: string } | null = null;
  try {
    data = (await response.json()) as { conversation?: SharedTutorConversationPayload; error?: string };
  } catch {
    data = null;
  }
  if (!response.ok || data?.error || !data?.conversation || !Array.isArray(data.conversation.messages)) {
    throw new Error(data?.error || 'This shared conversation link is invalid or has been revoked.');
  }
  return data.conversation;
}
