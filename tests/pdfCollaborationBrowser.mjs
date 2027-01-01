import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const b=await chromium.launch({channel:process.argv.includes('--edge')?'msedge':'chrome',headless:true});
const c=await b.newContext({serviceWorkers:'block'});
const base='http://localhost:35176',key='sb-zsbtxwiumftuknheynrh-auth-token';
const profile={id:'aaaa1111-1111-4111-b111-111111111111',name:'Student Demo',year_of_study:'2',semester:'4',college_name:'Demo College'};
const session=role=>({access_token:'test.jwt.demo',refresh_token:'demo',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:{id:profile.id,app_metadata:{account_role:role},user_metadata:{},email:'demo@example.org',email_confirmed_at:new Date().toISOString()}});

import {createSnapshotFixture} from './pdfSnapshotIntegration.mjs';
const legacy=process.argv.includes('--legacy');
const prefix=legacy?'node_modules/.cache/v14-legacy/':'';
const {POST}=await import('../'+prefix+'api/pdf-learning/answer.ts');
const {generate}=await import('../'+prefix+'supabase/functions/pdf-rag-v2/handler.ts');
const {db,login,query,open,a,b:recipient,token}=await createSnapshotFixture();
await db.exec("reset role;create table profiles(id uuid,name text);"+
  fs.readFileSync('supabase/migrations/20270102100000_shared_pdf_appends.sql','utf8'));
profile.id=recipient;
const url=base+'/#/pdf-share/'+token;
const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'commit-only-fixture',GEMINI_API_KEY:'test-gemini'};
process.env.VITE_SUPABASE_URL=env.SUPABASE_URL;
process.env.VITE_SUPABASE_ANON_KEY=env.SUPABASE_ANON_KEY;
const t=await c.newPage();
t.setDefaultTimeout(12000);
let calls=0;
const response=Response.json.bind(Response);
globalThis.fetch=async(i,init)=>{
  const u=new URL(i.url||i),p=u.pathname;
  const auth=new Headers(init.headers).get('authorization');
  if(p==='/auth/v1/user'){
    assert.equal(auth,'Bearer test.jwt.demo');
    return response({id:recipient});
  }
  const body=JSON.parse(init.body);
  if(p.endsWith('/functions/v1/pdf-rag-v2')){
    assert.equal(body.action,'followup');
    return generate(new Request(u,init),env);
  }
  if(p.endsWith('/begin_pdf_followup')){
    assert.equal(auth,'Bearer test.jwt.demo');
    await login(recipient);
    const args=[body.p_token,body.p_version,body.p_question];
    if(legacy){
      assert.equal(body.p_submission,undefined);
      return response(await query('select begin_pdf_followup($1,$2,$3) v',args));
    }
    assert.match(body.p_submission,/^[a-f0-9-]{36}$/);
    return response(await query('select begin_pdf_followup($1,$2,$3,$4) v',[...args,body.p_submission]));
  }
  if(p.endsWith('/finish_pdf_followup')){
    assert.equal(auth,'Bearer commit-only-fixture');
    assert.equal(body.p_actor,recipient);
    await db.exec('reset role;set role service_role');
    await query('select finish_pdf_followup($1,$2,$3,$4,$5,$6) v',[body.p_token,body.p_actor,body.p_job,body.p_question,body.p_marks,body.p_answer]);
    return new Response(null,{status:204});
  }
  assert.equal(u.hostname,'generativelanguage.googleapis.com');
  assert.match(init.body,/Shared answer/);
  assert.doesNotMatch(init.body,/private source|owner original|private\.pdf/);
  const answer='## Definition\nA queue stores items.\n\n## Working principle\nEach item joins at the back and leaves at the front.\n\n## Example\nA printer queue orders jobs.';
  const text=JSON.stringify({answer,supported:true,diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''});
  return response({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
};
try{
  await c.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(p==='/api/pdf-learning/answer'){
      calls++;
      const result=await POST(new Request(u,{method:'POST',headers:req.headers(),body:req.postData()}));
      console.log('follow-up',calls,result.status,result.headers.get('X-PDF-Generation'));
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),json:await result.json()});
    }
    if(u.origin===base){
      const file=prefix+'dist'+p;
      return route.fulfill({path:fs.existsSync(file)&&fs.statSync(file).isFile()?file:prefix+'dist/index.html'});
    }
    if(p.endsWith('/open_pdf_link')){
      const data=req.postDataJSON();
      if(req.headers().authorization==='Bearer test.jwt.demo')await login(recipient);
      else await db.exec("reset role;set role anon;set test.uid=''");
      const v=await query('select open_pdf_link($1,$2) v',[data.p_token,data.p_version]);
      return route.fulfill({json:v});
    }
    assert.ok(!p.includes('pdf_documents')&&!p.includes('storage/'));
    return route.fulfill({json:p.endsWith('/profiles')?[profile]:p.endsWith('/user')?session('student').user:[]});
  });
  await t.addInitScript(()=>{
    window.webkitSpeechRecognition=class{
      start(){window.mockRecognition=this}
      stop(){this.onend()}
      abort(){}
    };
    window.SpeechRecognition=undefined;
  });
  await t.goto(url);
  await t.waitForURL(base+'/login');
  await t.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,session('student')]);
  await t.reload();
  await t.waitForURL(url);
  for(const [i,width] of [375,768,1366].entries()){
    await t.setViewportSize({width,height:850});
    const field=t.getByLabel('Shared question');
    await field.fill('Question '+(i+1));
    await t.getByText('Dictate question',{exact:true}).click();
    await t.evaluate(()=>{
      const row=(transcript,isFinal=false)=>({0:{transcript},isFinal});
      const emit=(...results)=>window.mockRecognition.onresult({resultIndex:0,results});
      emit(row('Explain'));
      emit(row('Explain'),row('Explain the OSI model'));
      emit(row('Explain',true),row('Explain the OSI model',true));
      emit(row('Explain',true),row('Explain the OSI model',true));
    });
    await t.getByText('Stop recording',{exact:true}).click();
    const question='Question '+(i+1)+' Explain the OSI model';
    assert.equal(await field.inputValue(),question);
    if(i)await t.waitForTimeout(3100); // Respect the handler's real cooldown.
    await t.getByRole('button',{name:'Ask follow-up'}).evaluate(el=>{el.click();el.click()});
    await t.getByText('Shared conversation updated.').waitFor();
    await t.getByRole('heading',{name:question,exact:true}).waitFor();
    assert.equal(await field.inputValue(),'');
    await t.reload();
    await t.getByRole('heading',{name:question,exact:true}).waitFor();
  }
  await t.goto('about:blank');
  await t.goto(url);
  await t.locator('article').nth(3).waitFor();
  assert.equal(calls,3);
  await login(a);
  const snapshot=await open();
  assert.equal(snapshot.document!==null,true);
  assert.equal(snapshot.messages.length,4);
  assert.ok(snapshot.messages.slice(1).every(m=>m.pages.length===0&&m.answer.includes('printer queue')));
  console.log('PASS login return, three dictated follow-ups, one POST per turn, refresh, reopen, owner snapshot');
} catch(e) {console.error((await t.locator('body').innerText()).slice(-320));throw e}
finally{await b.close();await db.close()}
