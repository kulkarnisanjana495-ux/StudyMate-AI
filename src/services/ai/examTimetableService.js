import { createClient } from '@supabase/supabase-js';
import { extractDocxTextFromBuffer, extractTimetableTextFromSavedDocument } from './timetableDocumentTextExtractor.js';
import { extractTimetableRowsFromText } from './timetableRowParser.js';

const MAX_EXTRACTED_TEXT_LENGTH = 700_000;
const MAX_SAVED_DOCUMENT_SIZE = 12_000_000;
const DOC_MIME_TYPE = 'application/msword';
const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const visualTypes = new Map([['pdf','application/pdf'], ['jpg','image/jpeg'], ['jpeg','image/jpeg'], ['png','image/png'], ['webp','image/webp']]);
const SUPPORTED_TIMETABLE_MIME_TYPES = new Set([
  DOC_MIME_TYPE,
  DOCX_MIME_TYPE, ...visualTypes.values(),
]);
const getTimetableMimeForFilename = (filename) => {
  const extension = String(filename || '').toLowerCase().split('.').pop();
  if (visualTypes.has(extension)) return visualTypes.get(extension);
  if (extension === 'doc') return DOC_MIME_TYPE;
  if (extension === 'docx') return DOCX_MIME_TYPE;
  return null;
};
const logTimetableError = (label, error) => {
  const details = error && typeof error === 'object' ? error : { message: String(error) };
  console.error(`[exam-timetable] ${label}`, {
    name: details.name,
    message: details.message || String(error),
    stack: details.stack,
    code: details.code,
    status: details.status ?? details.statusCode,
    operation: details.operation,
    requestId: details.requestId,
    bucket: details.bucket,
    storagePath: details.storagePath,
    details: details.details,
    hint: details.hint,
  });
};

const safePublicErrorMessage = (error, fallback) => {
  const message = error instanceof Error ? error.message : String(error || fallback);
  return message
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, 300) || fallback;
};

const decodeHtmlEntities = (value) => value
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));

const extractHtmlDocText = (html) => {
  const withoutScripts = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<xml[\s\S]*?<\/xml>/gi, ' ');
  const lines = [];
  const tableMatches = [...withoutScripts.matchAll(/<table\b[\s\S]*?<\/table>/gi)];
  for (const tableMatch of tableMatches) {
    lines.push('=== TABLE ===');
    const rowMatches = [...tableMatch[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)];
    for (const rowMatch of rowMatches) {
      const cells = [...rowMatch[0].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)]
        .map((cell) => decodeHtmlEntities(cell[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim());
      if (cells.some(Boolean)) lines.push(cells.join(' | '));
    }
  }
  const withoutTables = withoutScripts.replace(/<table\b[\s\S]*?<\/table>/gi, '\n');
  const paragraphLines = decodeHtmlEntities(
    withoutTables
      .replace(/<\/?(?:p|div|h[1-6]|li|br)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (paragraphLines.length) lines.push('=== PARAGRAPH ===', ...paragraphLines);
  return lines.join('\n').trim();
};

const extractRtfDocText = (rtf) => {
  const skipDestinations = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'fldinst', 'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'listtable', 'listoverridetable', 'revtbl']);
  let out = '';
  const stack = [];
  let skipDepth = 0;
  for (let i = 0; i < rtf.length; i += 1) {
    const ch = rtf[i];
    if (ch === '{') {
      stack.push({ skip: skipDepth > 0 });
      if (rtf.slice(i + 1, i + 3) === '\\*') {
        skipDepth += 1;
      } else {
        const destMatch = rtf.slice(i + 1, i + 32).match(/^\\([a-z]+)/i);
        if (destMatch && skipDestinations.has(destMatch[1].toLowerCase())) {
          skipDepth += 1;
          stack[stack.length - 1].startedSkip = true;
        }
      }
      continue;
    }
    if (ch === '}') {
      const top = stack.pop();
      if (top?.startedSkip || (skipDepth > 0 && !top?.skip)) {
        skipDepth = Math.max(0, skipDepth - 1);
      }
      continue;
    }
    if (skipDepth > 0) continue;
    if (ch === '\\') {
      const next = rtf[i + 1];
      if (!next) break;
      if (next === "'" && /^[0-9a-f]{2}/i.test(rtf.slice(i + 2, i + 4))) {
        out += String.fromCharCode(Number.parseInt(rtf.slice(i + 2, i + 4), 16));
        i += 3;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        out += next;
        i += 1;
        continue;
      }
      if (next === '~') {
        out += ' ';
        i += 1;
        continue;
      }
      const ctrl = rtf.slice(i + 1).match(/^([a-z]+)(-?\d+)?\s?/i);
      if (ctrl) {
        const word = ctrl[1].toLowerCase();
        const param = ctrl[2] ? Number(ctrl[2]) : null;
        if (word === 'par' || word === 'line' || word === 'row') out += '\n';
        else if (word === 'cell') out += ' | ';
        else if (word === 'tab') out += '\t';
        else if (word === 'u' && Number.isFinite(param)) {
          out += String.fromCodePoint(param < 0 ? param + 65536 : param);
        }
        i += ctrl[0].length;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch !== '\r' && ch !== '\n') out += ch;
  }
  return out
    .split('\n')
    .map((line) => line.replace(/^[|\s]+|[|\s]+$/g, '').replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
};

const extractLegacyWordDocumentText = async (fileData) => {
  const buffer = Buffer.from(await fileData.arrayBuffer());
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (isZip) return extractDocxTextFromBuffer(buffer);
  const head = buffer.subarray(0, 1024).toString('utf8');
  if (head.trimStart().startsWith('{\\rtf')) {
    return extractRtfDocText(buffer.toString('latin1'));
  }
  if (/^\s*(?:<!doctype\s+html|<html|<table|<body)/i.test(head) || /<table\b/i.test(head)) {
    return extractHtmlDocText(buffer.toString('utf8'));
  }
  const { default: WordExtractor } = await import('word-extractor');
  const document = await new WordExtractor().extract(buffer);
  return [
    document.getBody(),
    document.getHeaders(),
    document.getFooters(),
    document.getFootnotes(),
    document.getEndnotes(),
    document.getTextboxes(),
  ].filter((part) => typeof part === 'string' && part.trim()).join('\n');
};

const verifyVisionDocumentSignature = async (fileData, mimeType) => {
  const bytes = new Uint8Array(await fileData.slice(0, 12).arrayBuffer());
  if (!fileData.size) return false;
  if (mimeType === 'application/pdf') {
    return new TextDecoder().decode(bytes).includes('%PDF-');
  }
  if (mimeType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte);
  }
  if (mimeType === 'image/webp') {
    return new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF'
      && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP';
  }
  return false;
};

const verifyDocxSignature = async (fileData) => {
  const bytes = new Uint8Array(await fileData.slice(0, 4).arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
    || (bytes[2] === 0x07 && bytes[3] === 0x08);
};

// Scope in-flight recovery to an authenticated owner and a verified private document.
// Durable results live in Supabase. Never cache settled responses across sessions.
const activeRecoveries = new Map();

export async function handleExamTimetableRequest({
  body,
  authorization,
  env,
  isLocalDevelopment = false,
  requestId,
  clientFactory = createClient,
  extractWordText = extractLegacyWordDocumentText,
  extractSavedDocumentText = extractTimetableTextFromSavedDocument,
}) {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { status: 401, body: { error: 'AUTH_REQUIRED' } };

  const supabaseUrl = env.VITE_SUPABASE_URL;
  const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('[exam-timetable] Supabase server auth environment is incomplete.', {
      requestId,
      operation: 'validate_supabase_server_configuration',
      hasSupabaseUrl: Boolean(supabaseUrl),
      hasAnonKey: Boolean(supabaseAnonKey),
      mimeType: body?.mimeType,
    });
    return { status: 503, body: { error: 'AUTH_UNAVAILABLE' } };
  }

  const authClient = clientFactory(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  let authResult;
  try {
    authResult = await authClient.auth.getUser(token);
  } catch (error) {
    logTimetableError('Supabase auth lookup failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
      requestId,
      operation: 'verify_timetable_analysis_session',
    }));
    return { status: 502, body: { error: 'SUPABASE_AUTH_FAILED' } };
  }
  if (authResult.error) {
    const authStatus = authResult.error.status;
    const status = authStatus === 401 || authStatus === 403 ? 401 : 502;
    if (status === 502) {
      logTimetableError('Supabase auth lookup failed', Object.assign(authResult.error, {
        requestId,
        operation: 'verify_timetable_analysis_session',
      }));
    }
    return { status, body: { error: status === 401 ? 'AUTH_REQUIRED' : 'SUPABASE_AUTH_FAILED' } };
  }
  const user = authResult.data?.user;
  if (!user) return { status: 401, body: { error: 'AUTH_REQUIRED' } };

  const { mimeType } = body || {};
  if (!SUPPORTED_TIMETABLE_MIME_TYPES.has(mimeType)) {
    console.error('[exam-timetable] Unsupported timetable MIME type.', {
      requestId,
      operation: 'validate_timetable_mime_type',
      mimeType,
    });
    return { status: 415, body: { error: 'UNSUPPORTED_FILE' } };
  }
  const documentId = body?.documentId;
  const storageReference = body?.storageReference || null;
  if (!documentId) {
    const pathFilename = String(storageReference?.path || '').split('/').pop() || '';
    let decodedPathFilename = pathFilename;
    try { decodedPathFilename = decodeURIComponent(pathFilename); } catch { /* The suffix check below rejects malformed names. */ }
    if (getTimetableMimeForFilename(decodedPathFilename) !== mimeType) {
      return { status: 415, body: { error: 'UNSUPPORTED_FILE' } };
    }
  }
  if (documentId != null) {
    if (typeof documentId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
      || storageReference?.bucket !== 'exam-timetables'
      || typeof storageReference?.path !== 'string'
      || !storageReference.path.startsWith(`${user.id}/`)) {
      return { status: 400, body: { error: 'INVALID_ANALYSIS_REQUEST' } };
    }
    let documentQuery;
    try {
      documentQuery = await authClient.from('exam_timetable_documents')
        .select('id, user_id, original_filename, content_type, storage_bucket, storage_path, deletion_requested_at, storage_delete_completed_at, extraction_status, confirmation_status, extracted_rows')
        .eq('id', documentId).eq('user_id', user.id).maybeSingle();
    } catch (error) {
      logTimetableError('Saved timetable metadata lookup failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        requestId,
        documentId,
        operation: 'load_saved_timetable_metadata_for_analysis',
      }));
      return { status: 502, body: { error: 'DOCUMENT_METADATA_LOOKUP_FAILED' } };
    }
    if (documentQuery.error) {
      logTimetableError('Saved timetable metadata lookup failed', Object.assign(documentQuery.error, {
        requestId,
        documentId,
        operation: 'load_saved_timetable_metadata_for_analysis',
      }));
      return { status: 502, body: { error: 'DOCUMENT_METADATA_LOOKUP_FAILED' } };
    }
    const savedDocument = documentQuery.data;
    if (!savedDocument || savedDocument.id !== documentId || savedDocument.user_id !== user.id) {
      return { status: 404, body: { error: 'TIMETABLE_DOCUMENT_NOT_FOUND' } };
    }
    if (getTimetableMimeForFilename(savedDocument.original_filename) !== mimeType || savedDocument.content_type !== mimeType) {
      return { status: 415, body: { error: 'UNSUPPORTED_FILE' } };
    }
    if (savedDocument.deletion_requested_at || savedDocument.storage_delete_completed_at
      || savedDocument.storage_bucket !== storageReference.bucket
      || savedDocument.storage_path !== storageReference.path) {
      return { status: 409, body: { error: 'TIMETABLE_DOCUMENT_REFERENCE_MISMATCH' } };
    }
    if (body.action !== 'extract-text' && (savedDocument.confirmation_status === 'confirmed'
      || (savedDocument.extraction_status === 'extracted' && body.action !== 'correct'))) {
      const rows = savedDocument.extracted_rows;
      if (Array.isArray(rows)) {
        return { status: 200, body: { success: true, exams: rows.map(row => ({
          ...row, date: row.exam_date, subjectCode: row.subject_code, examTime: row.exam_time,
        })) } };
      }
      if (savedDocument.confirmation_status === 'confirmed') {
        return { status: 409, body: { error: 'TIMETABLE_ALREADY_CONFIRMED' } };
      }
    }
    try {
      const { data: storageInfo, error: storageInfoError } = await authClient.storage
        .from(storageReference.bucket).info(storageReference.path);
      const reportedBucket = storageInfo?.bucket_id || storageInfo?.bucketId;
      if (storageInfoError || !storageInfo || (reportedBucket && reportedBucket !== storageReference.bucket)) {
        const error = storageInfoError || new Error('Storage returned mismatched document metadata.');
        logTimetableError('Saved timetable Storage verification failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
          requestId,
          documentId,
          operation: 'verify_saved_timetable_storage_object',
          bucket: storageReference.bucket,
          storagePath: storageReference.path,
        }));
        return { status: 502, body: { error: 'DOCUMENT_STORAGE_VERIFICATION_FAILED' } };
      }
    } catch (error) {
      logTimetableError('Saved timetable Storage verification failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        requestId,
        documentId,
        operation: 'verify_saved_timetable_storage_object',
        bucket: storageReference.bucket,
        storagePath: storageReference.path,
      }));
      return { status: 502, body: { error: 'DOCUMENT_STORAGE_VERIFICATION_FAILED' } };
    }
  }
  let extractedText = documentId ? '' : body?.extractedText;
  if (mimeType === DOC_MIME_TYPE) {
    const bucket = storageReference?.bucket;
    const path = storageReference?.path;
    if (bucket !== 'exam-timetables' || typeof path !== 'string' || !path.startsWith(`${user.id}/`)) {
      return { status: 403, body: { error: 'DOCUMENT_OWNER_MISMATCH' } };
    }

    let downloadResult;
    try {
      downloadResult = await authClient.storage.from(bucket).download(path);
    } catch (error) {
      logTimetableError('Legacy Word document download request failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        operation: 'download_legacy_word_document',
        requestId,
        bucket,
        storagePath: path,
      }));
      return {
        status: 502,
        body: {
          error: 'DOCUMENT_DOWNLOAD_FAILED',
          message: safePublicErrorMessage(error, 'Storage download failed.'),
          operation: 'download_legacy_word_document',
          requestId,
        },
      };
    }
    const { data: fileData, error: storageError } = downloadResult;
    if (storageError || !fileData) {
      const error = storageError || new Error('Storage returned no Word document data.');
      logTimetableError('Legacy Word document download failed', Object.assign(error, {
        operation: 'download_legacy_word_document',
        requestId,
        bucket,
        storagePath: path,
      }));
      return {
        status: 502,
        body: {
          error: 'DOCUMENT_DOWNLOAD_FAILED',
          message: safePublicErrorMessage(error, 'Storage returned no Word document data.'),
          operation: 'download_legacy_word_document',
          requestId,
        },
      };
    }
    if (fileData.size > MAX_SAVED_DOCUMENT_SIZE) {
      return { status: 413, body: { error: 'FILE_TOO_LARGE' } };
    }
    if (!fileData.size) return { status: 422, body: { error: 'DOCUMENT_EMPTY' } };
    try {
      const bytes = new Uint8Array(await fileData.slice(0, 1024).arrayBuffer());
      const isOle = bytes.length >= 8
        && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => bytes[index] === byte);
      if (!isOle) {
        return { status: 415, body: { error: 'DOCUMENT_SIGNATURE_MISMATCH' } };
      }
    } catch (error) {
      logTimetableError('Legacy Word document signature check failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        operation: 'verify_legacy_word_signature',
        requestId,
        documentId,
        bucket,
        storagePath: path,
      }));
      return {
        status: 422,
        body: {
          error: 'DOCUMENT_SIGNATURE_MISMATCH',
          message: safePublicErrorMessage(error, 'The downloaded file signature is invalid.'),
          operation: 'verify_legacy_word_signature',
          requestId,
        },
      };
    }
    try {
      extractedText = await extractWordText(fileData);
    } catch (error) {
      logTimetableError('Legacy Word document extraction failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        operation: 'extract_legacy_word_document',
        requestId,
        bucket,
        storagePath: path,
      }));
      return {
        status: 422,
        body: {
          error: 'DOC_EXTRACTION_FAILED',
          message: safePublicErrorMessage(error, 'The legacy Word document could not be extracted.'),
          operation: 'extract_legacy_word_document',
          requestId,
        },
      };
    }
  }

  if (body?.action === 'extract-text') {
    if (mimeType !== DOC_MIME_TYPE) return { status: 400, body: { error: 'INVALID_ANALYSIS_ACTION' } };
    if (typeof extractedText !== 'string' || !extractedText.trim()) {
      return { status: 422, body: { error: 'DOC_EXTRACTION_FAILED', message: 'The saved Word document contained no readable text.' } };
    }
    if (extractedText.length > MAX_EXTRACTED_TEXT_LENGTH) {
      return { status: 413, body: { error: 'FILE_TOO_LARGE' } };
    }
    return { status: 200, body: { extractedText, mimeType, documentId, requestId } };
  }

  if (mimeType !== DOC_MIME_TYPE) {
    const bucket = storageReference?.bucket;
    const path = storageReference?.path;
    if (!documentId || bucket !== 'exam-timetables' || typeof path !== 'string' || !path.startsWith(`${user.id}/`)) {
      return { status: 403, body: { error: 'DOCUMENT_OWNER_MISMATCH' } };
    }

    let downloadResult;
    try {
      downloadResult = await authClient.storage.from(bucket).download(path);
    } catch (error) {
      logTimetableError('Saved timetable document download request failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        requestId,
        documentId,
        operation: 'download_saved_timetable_document',
        bucket,
        storagePath: path,
        mimeType,
      }));
      return {
        status: 502,
        body: {
          error: 'DOCUMENT_DOWNLOAD_FAILED',
          message: safePublicErrorMessage(error, 'Storage download failed.'),
          operation: 'download_saved_timetable_document',
          requestId,
        },
      };
    }
    const { data: fileData, error: storageError } = downloadResult;
    if (storageError || !fileData) {
      const error = storageError || new Error('Storage returned no document data.');
      logTimetableError('Saved timetable document download failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
        requestId,
        documentId,
        operation: 'download_saved_timetable_document',
        bucket,
        storagePath: path,
        mimeType,
      }));
      return {
        status: 502,
        body: {
          error: 'DOCUMENT_DOWNLOAD_FAILED',
          message: safePublicErrorMessage(error, 'Storage returned no document data.'),
          operation: 'download_saved_timetable_document',
          requestId,
        },
      };
    }
    const fileSize = Number(fileData.size ?? fileData.byteLength ?? 0);
    if (fileSize > MAX_SAVED_DOCUMENT_SIZE) {
      return { status: 413, body: { error: 'FILE_TOO_LARGE' } };
    }
    if (!fileSize) return { status: 422, body: { error: 'DOCUMENT_EMPTY' } };

    if (mimeType === DOCX_MIME_TYPE) {
      let validSignature = false;
      try {
        validSignature = await verifyDocxSignature(fileData);
      } catch (error) {
        logTimetableError('Saved DOCX signature check failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
          requestId, documentId, operation: 'verify_saved_docx_signature', bucket, storagePath: path, mimeType, fileSize,
        }));
      }
      if (!validSignature) {
        return {
          status: 415,
          body: {
            error: 'DOCUMENT_SIGNATURE_MISMATCH',
            message: 'The downloaded DOCX does not have a valid ZIP document signature.',
            operation: 'verify_saved_docx_signature',
            requestId,
          },
        };
      }

      try {
        const backendText = await extractSavedDocumentText(fileData, mimeType);
        if (typeof backendText === 'string' && backendText.trim()) extractedText = backendText;
      } catch (error) {
        logTimetableError('Saved DOCX backend extraction failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
          requestId, documentId, operation: 'extract_saved_docx', bucket, storagePath: path, mimeType, fileSize,
        }));
        if (typeof extractedText !== 'string' || !extractedText.trim()) {
          return {
            status: 422,
            body: {
              error: 'DOCX_EXTRACTION_FAILED',
              message: safePublicErrorMessage(error, 'The saved DOCX could not be extracted.'),
              operation: 'extract_saved_docx',
            },
          };
        }
      }
    } else {
      let validSignature = false;
      try {
        validSignature = await verifyVisionDocumentSignature(fileData, mimeType);
      } catch (error) {
        logTimetableError('Saved PDF or image signature check failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
          requestId, documentId, operation: 'verify_vision_timetable_document_signature',
          bucket, storagePath: path, mimeType, fileSize,
        }));
      }
      if (!validSignature) {
        return {
          status: 415,
          body: {
            error: 'DOCUMENT_SIGNATURE_MISMATCH',
            message: 'The downloaded PDF or image signature does not match its saved MIME type.',
            operation: 'verify_vision_timetable_document_signature',
            requestId,
          },
        };
      }

      const clientExtractedText = typeof body?.extractedText === 'string' ? body.extractedText.trim() : '';
      let backendText = '';
      if (mimeType === 'application/pdf') {
        try {
          backendText = await extractSavedDocumentText(fileData, mimeType);
        } catch (error) {
          logTimetableError('Saved PDF text extraction failed; vision/OCR fallback will be used.', Object.assign(error instanceof Error ? error : new Error(String(error)), {
            requestId, documentId, operation: 'extract_saved_pdf_text', bucket, storagePath: path, mimeType, fileSize,
          }));
        }
      }
      if (backendText && clientExtractedText && !backendText.includes(clientExtractedText)) {
        extractedText = `${backendText}\n=== OCR TEXT ===\n${clientExtractedText}`;
      } else {
        extractedText = backendText || clientExtractedText;
      }
    }
  }

  extractedText = typeof extractedText === 'string' ? extractedText : '';
  if (!extractedText.trim()) {
    const error = mimeType === DOC_MIME_TYPE
      ? 'DOC_EXTRACTION_FAILED'
      : mimeType === DOCX_MIME_TYPE ? 'DOCX_EXTRACTION_FAILED' : 'DOCUMENT_EXTRACTION_FAILED';
    console.error(`[exam-timetable] ${error}: no text was supplied by local extraction.`, {
      requestId,
      operation: 'validate_extracted_timetable_text',
      mimeType,
    });
    return { status: 422, body: { error, message: 'No extracted text or readable document content was available.', operation: 'validate_extracted_timetable_text' } };
  }
  if (extractedText.length > MAX_EXTRACTED_TEXT_LENGTH) {
    console.error('[exam-timetable] Extracted text exceeds the request limit.', {
      requestId,
      operation: 'validate_extracted_timetable_size',
      mimeType,
      textLength: extractedText.length,
      maxLength: MAX_EXTRACTED_TEXT_LENGTH,
    });
    return { status: 413, body: { error: 'FILE_TOO_LARGE' } };
  }

  let deterministicRows = extractTimetableRowsFromText(extractedText);
  if (documentId && !deterministicRows.some(row => row.subject && row.date && !row.validationIssues?.length)) {
    try {
      const { recoverExamRows } = await import('../../../server/recoverExamRows.ts');
      const key = JSON.stringify([user.id, documentId, storageReference.path]);
      if (!activeRecoveries.has(key)) {
        activeRecoveries.set(key, recoverExamRows(extractedText, env, requestId)
          .finally(() => activeRecoveries.delete(key)));
      }
      const recovered = await activeRecoveries.get(key);
      if (recovered.length) deterministicRows = recovered;
    } catch {
      // Keep locally parsed candidates available for manual correction.
    }
  }
  const sourceDateTokens = [...new Set(
    [...extractedText.matchAll(/\b(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})\b/g)]
      .map((match) => {
        const raw = match[0];
        const iso = raw.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
        if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
        const dmy = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
        return dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` : '';
      })
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
  )];
  const parsedDates = new Set(deterministicRows.map((exam) => exam.date).filter(Boolean));
  const unmatchedSourceDates = sourceDateTokens.filter((date) => !parsedDates.has(date));
  if (!deterministicRows.length) {
    console.warn('[exam-timetable] No examination candidates were identified from extracted document text.', {
      requestId,
      documentId,
      operation: 'validate_extracted_timetable_rows',
      mimeType,
      textLength: extractedText.length,
      detectedRowCount: 0,
      detectedDateCount: sourceDateTokens.length,
      unmatchedSourceDates,
    });
    return {
      status: 422,
      body: {
        error: 'NO_TIMETABLE_ENTRIES',
        message: 'No examination subject rows could be identified. Check that the uploaded document contains a readable timetable table.',
        operation: 'validate_extracted_timetable_rows',
        requestId,
      },
    };
  }

  try {
    const exams = deterministicRows.map((exam) => ({
      ...exam,
      validationIssues: Array.isArray(exam.validationIssues) ? exam.validationIssues : [],
    }));
    const invalidRows = exams.flatMap((exam, index) => exam.validationIssues.length
      ? [{ row: index + 1, issues: exam.validationIssues }]
      : []);
    if (invalidRows.length || unmatchedSourceDates.length) {
      console.warn('[exam-timetable] Extracted timetable contains rows that need student review.', {
        requestId,
        documentId,
        operation: 'validate_extracted_timetable_rows',
        mimeType,
        textLength: extractedText.length,
        detectedRowCount: exams.length,
        invalidRows,
        unmatchedSourceDates,
      });
    }
    console.info('[exam-timetable] Structured timetable extraction completed.', {
      requestId,
      documentId,
      operation: 'validate_extracted_timetable_rows',
      model: 'deterministic-table-parser',
      mimeType,
      textLength: extractedText.length,
      returnedExamCount: exams.length,
      invalidRowCount: invalidRows.length,
    });
    return {
      status: 200,
      body: {
        success: true,
        exams,
        validation: { needsReview: invalidRows.length > 0 || unmatchedSourceDates.length > 0, invalidRows, unmatchedSourceDates },
      },
    };
  } catch (error) {
    logTimetableError('Structured timetable validation failed', Object.assign(error instanceof Error ? error : new Error(String(error)), {
      requestId,
      documentId,
      operation: 'validate_extracted_timetable_rows',
      mimeType,
      textLength: extractedText.length,
    }));
    return { status: 422, body: { error: 'AI_INVALID_RESPONSE' } };
  }
}
