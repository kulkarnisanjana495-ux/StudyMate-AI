import assert from 'node:assert/strict';
import test from 'node:test';
import { readFunctionErrorBody, quizMockFailure } from './functionError.ts';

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

test('transport, relay and HTTP diagnostics do not expose private error details',async()=>{
  for(const [status,category] of [[401,'unauthorized'],[403,'forbidden'],[404,'function_not_found'],[429,'rate_limited'],
    [500,'database'],[502,'bad_gateway'],[504,'timeout']] as const){
    const id=crypto.randomUUID();
    const context=new Response(JSON.stringify({error:'secret answer',error_detail:'private',code:'NOT_FOUND',
      error_category:status===500?'database':undefined}),{status,headers:{'x-request-id':id}});
    const result=await quizMockFailure('history',{name:'FunctionsHttpError',context});
    assert.deepEqual(result.diagnostic,{action:'history',status,category,requestId:id});
    assert.doesNotMatch(JSON.stringify(result),/secret|private/);
  }
  assert.equal((await quizMockFailure('history',{name:'FunctionsFetchError'})).diagnostic.category,'network_or_cors');
  assert.equal((await quizMockFailure('history',{name:'FunctionsRelayError'})).diagnostic.category,'relay');
});
