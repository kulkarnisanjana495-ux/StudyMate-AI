import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { runInNewContext } from 'node:vm';

const mock = { action: 'start_mock', session_id: 'invalid' };
const generate = { action:'generate', session_type:'mock', subject:'', topic:'', concept:'',
  additional_instructions:'', difficulty:'', question_count:0, question_type:'',
  duration_minutes:0, marks_per_question:0, negative_marking:false, negative_marks:0 };

for (const name of ['quiz-mock','live-quiz-arena']) {
  test(name + ' authenticated maintenance dispatch', async () => {
    const prefix = process.env.TEST_QUIZ_STAGE ? `node_modules/.cache/maintenance-${name}/` : '';
    const bundle = buildSync({ entryPoints:[prefix+'supabase/functions/'+name+'/index.ts'],
      bundle:true, write:false, platform:'browser', format:'cjs', external:['npm:*'] });
    let handler, reads = 0;
    const env = { SUPABASE_URL:'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY:'test',
      SUPABASE_ANON_KEY:'anon', QUIZ_ATTEMPT_MAINTENANCE:'true' };
    const client = {
      auth:{ getUser:async () => ({data:{user:{id:'student',email_confirmed_at:'yes',app_metadata:{account_role:'student'}}}}) },
      from() { reads++; return this; }, select(){ return this; }, eq(){ return this; },
      maybeSingle(){ return {data:null}; }, order(){ return this; }, limit(){ return {data:[]}; },
    };
    runInNewContext(bundle.outputFiles[0].text, { Request, Response, Headers, URL, crypto, TextEncoder,
      require:() => ({createClient:() => client}), Deno:{env:{get:key=>env[key]},serve:fn=>handler=fn} });
    const send = (body, signed=true) => handler(new Request('https://example.invalid/', {
      method:'POST',headers:signed?{Authorization:'Bearer student'}:{},body:JSON.stringify(body) }));
    const quiz = name === 'quiz-mock';
    const starts = quiz ? [mock,generate] : [{action:'begin_attempt'}, {action:'student_reopen_attempt'}];
    assert.equal((await send(starts[0],false)).status,401);
    for (const body of starts) {
      const res = await send(body);
      assert.equal(res.status,503);
      assert.equal((await res.json()).code,'quiz_maintenance');
    }
    assert.equal(reads,0);
    if (quiz) {
      assert.equal((await send({action:'history'})).status,200);
      assert.equal((await send({...generate,session_type:'practice'})).status,400);
    }
    for (const flag of ['false',undefined]) {
      env.QUIZ_ATTEMPT_MAINTENANCE = flag;
      for (const body of starts) {
        // Release checks the device binding before accepting an Arena reopen.
        const expected = body === mock ? 404 : body.action === 'student_reopen_attempt' && !prefix ? 409 : 400;
        assert.equal((await send(body)).status, expected, body.action);
      }
    }
  });
}
