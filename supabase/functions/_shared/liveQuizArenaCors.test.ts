import assert from 'node:assert/strict';
import test from 'node:test';
import { getLiveQuizArenaCorsHeaders, liveQuizArenaResponse } from './liveQuizArenaCors.ts';

test('preflight returns 204 with allowed local origin and required headers', () => {
  const request = new Request('https://example.test/functions/v1/live-quiz-arena', {
    headers: { Origin: 'http://localhost:5173' },
  });
  const result = liveQuizArenaResponse(request, {}, 204);
  assert.equal(result.status, 204);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
  assert.equal(result.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
});

test('deployed origins work by default and restrict strictly when allowlist is configured', () => {
  const request = new Request('https://example.test/functions/v1/live-quiz-arena', {
    headers: { Origin: 'https://app.example.test/' },
  });
  // Unconfigured allowlist permits valid browser origins (auth relies on Bearer JWT)
  assert.equal(getLiveQuizArenaCorsHeaders(request).get('Access-Control-Allow-Origin'), 'https://app.example.test/');
  assert.match(getLiveQuizArenaCorsHeaders(request).get('Access-Control-Allow-Headers') || '', /x-retry-count/i);

  // Explicit allowlist rejects unconfigured origins and accepts configured ones
  assert.equal(
    getLiveQuizArenaCorsHeaders(request, ['https://other.example.test']).has('Access-Control-Allow-Origin'),
    false,
  );
  assert.equal(
    getLiveQuizArenaCorsHeaders(request, ['https://app.example.test']).get('Access-Control-Allow-Origin'),
    'https://app.example.test/',
  );
});
