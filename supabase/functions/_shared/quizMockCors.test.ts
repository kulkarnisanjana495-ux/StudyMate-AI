import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getQuizMockCorsHeaders, quizMockJsonResponse, quizMockPreflightResponse } from './quizMockCors.ts';

test('preflight returns 2xx and required headers for local origin', () => {
  const request = new Request('https://example.test/functions/v1/quiz-mock', {
    method: 'OPTIONS', headers: { Origin: 'http://localhost:3000' },
  });
  const response = quizMockPreflightResponse(request, [], true);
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
  const response = quizMockJsonResponse(request, { error: 'Unauthorized' }, 401, [], true);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3000');
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
});

test('local development requires explicit opt-in and follows Vite to available ports', () => {
  for (const port of [3000, 3001, 3002, 5173, 5174, 4173, 49152]) {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const origin = 'http://' + host + ':' + port;
      const request = new Request('https://example.test', { headers: { Origin: origin } });
      assert.equal(quizMockPreflightResponse(request).headers.get('Access-Control-Allow-Origin'), null);
      assert.equal(quizMockJsonResponse(request, {}, 401).headers.get('Access-Control-Allow-Origin'), null);
      for (const response of [quizMockPreflightResponse(request, [], true),
        ...[200,401,403,429,500,502].map(status => quizMockJsonResponse(request, {}, status, [], true))]) {
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
        assert.match(response.headers.get('Access-Control-Expose-Headers') || '', /x-request-id/);
      }
    }
  }
});

test('local mode does not expand production or accept misleading loopback names', () => {
  const configured = ['https://quiz.example.edu/', 'https://students.example.edu', '*'];
  for (const enabled of [false, true]) {
    for (const origin of ['https://quiz.example.edu','https://students.example.edu',
      'https://quiz.example.edu.evil.test','http://quiz.example.edu','https://unknown.vercel.app',
      'http://localhost.evil.test:3001','http://127.0.0.1.evil.test:3000','http://127.1:3000',
      'http://localhost@evil.test:3001','http://evil.test@localhost:3001','http://localhost:3001/path',
      'http://localhost:65536','http://0.0.0.0:3001','http://192.168.1.1:3000','null']) {
      const request = new Request('https://example.test', {headers: {Origin: origin}});
      const expected = ['https://quiz.example.edu','https://students.example.edu'].includes(origin) ? origin : null;
      assert.equal(quizMockPreflightResponse(request, configured, enabled).headers.get('Access-Control-Allow-Origin'), expected);
      assert.equal(quizMockJsonResponse(request, {}, 200, configured, enabled).headers.get('Access-Control-Allow-Origin'), expected);
    }
  }
});

test('the deployed client preflight requires an allowed origin even on HTTP 204', () => {
  for (const origin of ['http://localhost:3001', 'https://localhost:3001']) {
    const request = new Request('https://example.test/functions/v1/quiz-mock', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'apikey,authorization,content-type,x-client-info',
      },
    });
    const denied = quizMockPreflightResponse(request);
    assert.equal(denied.status, 204);
    assert.equal(denied.headers.has('Access-Control-Allow-Origin'), false);
    const enabled = quizMockPreflightResponse(request, [], true);
    assert.equal(enabled.headers.get('Access-Control-Allow-Origin'), origin);
    const headers = enabled.headers.get('Access-Control-Allow-Headers')!.split(/,\s*/);
    for (const header of request.headers.get('Access-Control-Request-Headers')!.split(',')) {
      assert.ok(headers.includes(header));
    }
    assert.equal(quizMockJsonResponse(request, {}, 401, [], true).headers.get('Access-Control-Allow-Origin'), origin);
  }
});
