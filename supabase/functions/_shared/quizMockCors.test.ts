import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getQuizMockCorsHeaders, quizMockJsonResponse, quizMockPreflightResponse } from './quizMockCors.ts';

test('preflight returns 2xx and required headers for local origin', () => {
  const request = new Request('https://example.test/functions/v1/quiz-mock', {
    method: 'OPTIONS', headers: { Origin: 'http://localhost:3000' },
  });
  const response = quizMockPreflightResponse(request);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3000');
  assert.equal(response.headers.get('Access-Control-Allow-Headers'), 'authorization, x-client-info, apikey, content-type');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
});

test('production origin is accepted only when explicitly configured', () => {
  const request = new Request('https://example.test/functions/v1/quiz-mock', {
    method: 'OPTIONS', headers: { Origin: 'https://app.example.edu' },
  });
  assert.equal(getQuizMockCorsHeaders(request, ['https://app.example.edu']).get('Access-Control-Allow-Origin'), 'https://app.example.edu');
  assert.equal(getQuizMockCorsHeaders(request).has('Access-Control-Allow-Origin'), false);
});

test('JSON response retains CORS headers for errors', async () => {
  const request = new Request('https://example.test/functions/v1/quiz-mock', {
    method: 'POST', headers: { Origin: 'http://localhost:3000' },
  });
  const response = quizMockJsonResponse(request, { error: 'Unauthorized' }, 401);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3000');
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
});
