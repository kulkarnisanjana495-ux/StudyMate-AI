import { randomUUID } from 'node:crypto';
import { handleExamTimetableDeletionRequest } from '../src/services/ai/examTimetableDeletionService.js';

const MAX_DELETE_REQUEST_BYTES = 64_000;

export const config = { api: { bodyParser: false } };

const readJsonBody = (request) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  request.on('data', (chunk) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_DELETE_REQUEST_BYTES) {
      reject(Object.assign(new Error('Delete request is too large.'), { code: 'DELETE_REQUEST_TOO_LARGE' }));
      request.resume();
      return;
    }
    chunks.push(bytes);
  });
  request.on('end', () => {
    try {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text ? JSON.parse(text) : {});
    } catch (error) {
      reject(error);
    }
  });
  request.on('error', reject);
});

export default async function handler(request, response) {
  const suppliedRequestId = String(request.headers['x-request-id'] || '');
  const requestId = /^[a-zA-Z0-9-]{1,100}$/.test(suppliedRequestId)
    ? suppliedRequestId
    : randomUUID();
  response.setHeader('X-Request-ID', requestId);
  if (request.method !== 'DELETE') {
    return response.status(405).json({ error: 'METHOD_NOT_ALLOWED', requestId });
  }

  try {
    let body;
    try {
      body = request.body && typeof request.body === 'object'
        ? request.body
        : await readJsonBody(request);
    } catch (error) {
      return response.status(400).json({
        error: error?.code || 'INVALID_DELETE_REQUEST',
        requestId,
      });
    }
    const result = await handleExamTimetableDeletionRequest({
      body,
      authorization: request.headers.authorization,
      env: process.env,
      requestId,
    });
    return response.status(result.status).json({ ...result.body, requestId });
  } catch (error) {
    console.error('[exam-timetable] Deletion API failed', {
      requestId,
      name: error instanceof Error ? error.name : undefined,
      code: error && typeof error === 'object' ? error.code : undefined,
      message: error instanceof Error ? error.message : String(error),
      status: error && typeof error === 'object' ? error.status : undefined,
      details: error && typeof error === 'object' ? error.details : undefined,
      hint: error && typeof error === 'object' ? error.hint : undefined,
    });
    return response.status(500).json({ error: 'TIMETABLE_DELETE_FAILED', requestId });
  }
}
