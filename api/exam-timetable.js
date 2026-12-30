import { handleExamTimetableRequest } from '../src/services/ai/examTimetableService.js';

// Send extracted text as a raw UTF-8 body. A JSON wrapper needlessly expands
// tables with escaping and can fail in the platform JSON parser before the
// handler gets a chance to return a useful error.
const MAX_REQUEST_BYTES = 3_000_000;

export const config = {
  api: { bodyParser: false },
};

const readRawBody = (request) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  request.on('data', (chunk) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_REQUEST_BYTES) {
      tooLarge = true;
      return;
    }
    if (!tooLarge) chunks.push(bytes);
  });
  request.on('end', () => resolve({
    text: tooLarge ? '' : Buffer.concat(chunks).toString('utf8'),
    size,
    tooLarge,
  }));
  request.on('error', reject);
});

export default async function handler(request, response) {
  const requestId = String(request.headers['x-request-id'] || 'untracked').slice(0, 100);
  response.setHeader('X-Exam-Timetable-Handler', 'exam-timetable-v2');
  response.setHeader('X-Request-ID', requestId);
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (request.method !== 'POST') {
    return response.status(405).json({ error: 'METHOD_NOT_ALLOWED', requestId });
  }

  const contentType = String(request.headers['content-type'] || '');
  const mimeType = String(request.headers['x-timetable-mime-type'] || '');
  const action = String(request.headers['x-exam-timetable-action'] || 'analyze');
  const documentId = String(request.headers['x-timetable-document-id'] || '');
  const storageReference = {
    bucket: String(request.headers['x-timetable-storage-bucket'] || ''),
    path: String(request.headers['x-timetable-storage-path'] || ''),
  };
  const isLegacyWordDocument = mimeType === 'application/msword';
  let raw;
  try {
    raw = await readRawBody(request);
  } catch (error) {
    console.error('[exam-timetable] Request body read failed', {
      requestId, operation: 'read_request_body', contentType, mimeType,
      message: error?.message || String(error), code: error?.code,
      status: error?.status ?? error?.statusCode,
      error,
    });
    return response.status(400).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
  }

  const safeRequestInfo = {
    requestId,
    action,
    documentId,
    bucket: storageReference.bucket,
    storagePath: storageReference.path,
    method: request.method,
    contentType,
    mimeType,
    payloadFields: isLegacyWordDocument ? ['storageReference'] : ['extractedText'],
    payloadBytes: raw.size,
    bodyIsEmpty: !raw.text.trim(),
  };
  if (raw.tooLarge) {
    console.warn('[exam-timetable] Analysis request exceeded body limit', safeRequestInfo);
    return response.status(413).json({ error: 'FILE_TOO_LARGE', requestId });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
    || storageReference.bucket !== 'exam-timetables'
    || !storageReference.path) {
    return response.status(400).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
  }
  if (!['analyze', 'correct', 'extract-text'].includes(action) || (action === 'extract-text' && !isLegacyWordDocument)) {
    return response.status(400).json({ error: 'INVALID_ANALYSIS_ACTION', requestId });
  }
  if (isLegacyWordDocument
    ? !contentType.toLowerCase().startsWith('application/json')
    : !contentType.toLowerCase().startsWith('text/plain')) {
    console.warn('[exam-timetable] Unexpected request content type', safeRequestInfo);
    return response.status(415).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
  }

  try {
    let body;
    if (isLegacyWordDocument) {
      try {
        body = JSON.parse(raw.text);
      } catch {
        return response.status(400).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return response.status(400).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
      }
      if (body.storageReference?.bucket !== storageReference.bucket
        || body.storageReference?.path !== storageReference.path) {
        return response.status(400).json({ error: 'INVALID_ANALYSIS_REQUEST', requestId });
      }
    } else {
      body = { extractedText: raw.text };
    }
    const result = await handleExamTimetableRequest({
      body: { ...body, action, mimeType, documentId, storageReference },
      authorization: request.headers.authorization,
      env: process.env,
      isLocalDevelopment: process.env.NODE_ENV !== 'production',
      requestId,
    });
    if (process.env.NODE_ENV !== 'production') console.info('[exam-timetable] Analysis request completed', {
      ...safeRequestInfo,
      status: result.status,
      error: result.body?.error,
      returnedExamCount: Array.isArray(result.body?.exams) ? result.body.exams.length : 0,
    });
    return response.status(result.status).json({ ...result.body, requestId });
  } catch (error) {
    console.error('[exam-timetable] Analysis handler failed', {
      ...safeRequestInfo,
      operation: 'handle_analysis',
      name: error?.name,
      message: error?.message || String(error),
      code: error?.code,
      status: error?.status ?? error?.statusCode,
      details: error?.details,
      hint: error?.hint,
      error,
    });
    return response.status(500).json({ error: 'ANALYSIS_FAILED', requestId });
  }
}
