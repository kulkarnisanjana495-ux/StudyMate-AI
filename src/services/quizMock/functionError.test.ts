import assert from 'node:assert/strict';
import test from 'node:test';
import { readFunctionErrorBody } from './functionError.ts';

test('reads the structured Edge Function response from the Supabase HTTP error context', async () => {
  const response = new Response(JSON.stringify({
    error: 'Security event could not be recorded.',
    error_code: '42883',
    error_detail: 'record_quiz_mock_violation was not found.',
    request_id: 'request-1',
  }), { status: 500 });

  assert.deepEqual(await readFunctionErrorBody({ context: response }), {
    error: 'Security event could not be recorded.',
    error_code: '42883',
    error_detail: 'record_quiz_mock_violation was not found.',
    request_id: 'request-1',
    http_status: 500,
  });
  assert.equal(response.bodyUsed, false);
});

test('preserves non-JSON backend response text and ignores errors without an HTTP context', async () => {
  assert.deepEqual(await readFunctionErrorBody({
    context: new Response('upstream unavailable', { status: 503 }),
  }), {
    error_detail: 'upstream unavailable',
    http_status: 503,
  });
  assert.equal(await readFunctionErrorBody(new Error('network failure')), null);
});
