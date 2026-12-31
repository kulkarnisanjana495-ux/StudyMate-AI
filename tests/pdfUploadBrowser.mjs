import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome',headless:true});
const c=await b.newContext({serviceWorkers:'block'});
const base='http://localhost:35176',key='sb-zsbtxwiumftuknheynrh-auth-token';
const profile={id:'aaaa1111-1111-4111-b111-111111111111',name:'Student Demo',year_of_study:'2',semester:'4',college_name:'Demo College'};
const session=role=>({access_token:'test.jwt.demo',refresh_token:'demo',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:{id:profile.id,app_metadata:{account_role:role},user_metadata:{},email:'demo@example.org',email_confirmed_at:new Date().toISOString()}});

// Only synthetic documents. Intercept every external request including providers.
import {jsPDF} from 'jspdf';
import {PGlite} from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import {POST as prepare} from '../api/pdf-learning/process.ts';
import {POST as answer} from '../api/pdf-learning/answer.ts';
process.env.VITE_SUPABASE_URL='https://fixture.invalid';
process.env.VITE_SUPABASE_ANON_KEY='fixture';
delete process.env.PDF_RAG_TEST_ADAPTER;
const db=new PGlite();
const schema=fs.readFileSync('supabase/migrations/20261009120000_create_pdf_rag_history.sql','utf8');
const uid=profile.id, subject={id:crypto.randomUUID(),name:'Algorithms',user_id:uid};
const pdf=new jsPDF();
pdf.text('Assignment 1. Compare sorting algorithms.',15,20);
pdf.addPage();
pdf.text(['Selection sort algorithm','Find the minimum in the unsorted suffix. Swap it with the first unsorted element.','Repeat until the suffix is empty. Time complexity is O(n^2). Extra space is O(1).'],15,20);
pdf.rect(10,55,55,20);
const file=Buffer.from(pdf.output('arraybuffer'));
const retry=process.argv.includes('--retry');
let interrupt=retry;
let doc,object,started,uploads=0,requests=0;
const history=[];
const tab=await c.newPage();
tab.setDefaultTimeout(10000);
tab.on('pageerror',e=>console.error(e.message));
try{
await db.exec(`create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key); insert into auth.users values ('${uid}');
create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
grant usage on schema auth to authenticated;
create table pdf_documents(id uuid,user_id uuid,processing_status text,processing_started_at timestamptz,error_message text,unique(id,user_id));
alter table pdf_documents enable row level security;
create policy own on pdf_documents using(user_id=auth.uid()) with check(user_id=auth.uid());
grant select,insert,update on pdf_documents to authenticated;`+
schema.slice(schema.indexOf('create table if not exists public.pdf_document_chunks'),schema.indexOf('create table if not exists public.pdf_question_history'))+
`set role authenticated; set test.uid='${uid}';`);
globalThis.fetch=async(input,init)=>{
 const u=new URL(input.url||input),p=u.pathname,m=init?.method||'GET';
 const body=init?.body?JSON.parse(init.body):{};
 if(p.endsWith('/functions/v1/pdf-rag-v2')){
   const evidence = (await db.query('select * from pdf_document_chunks')).rows.filter(row=>
     body.coordinates.some(point=>point.page_number===row.page_number && point.chunk_index===row.chunk_index));
   assert.match(evidence.map(row=>row.content).join(' '),/minimum in the unsorted suffix/);
   requests++;
   const answer='Selection sort finds the minimum in the unsorted suffix and swaps it with the first unsorted element. Repeat until the suffix is empty. Time complexity is O(n^2). Extra space is O(1).';
   const text=JSON.stringify({supported:true,answer,diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''});
   return Response.json({provider:'GEMINI',text});
 }
 assert.equal(u.hostname,'fixture.invalid');
 if(p.endsWith('/user'))return Response.json({id:uid});
 if(p.includes('/storage/'))return new Response(object);
 if(p.endsWith('/claim_pdf_document_processing'))return Response.json((await db.query('select * from claim_pdf_document_processing($1,$2)',[doc.id,body.p_stale_before])).rows);
 if(p.endsWith('/pdf_documents')){
   assert.equal(u.searchParams.get('user_id'),'eq.'+uid);
   if(m==='PATCH'){
     Object.assign(doc,body);
     await db.query('update pdf_documents set processing_status=$1',[doc.processing_status]);
   }
   return Response.json(doc);
 }
 if(p.endsWith('/pdf_document_chunks')){
   if(m==='DELETE')await db.exec('delete from pdf_document_chunks');
   if(m==='POST'){
     if(interrupt){
       interrupt=false;
       return Response.json({message:'simulated database interruption'},{status:503});
     }
     const start=performance.now();
     for(const row of body)await db.query('insert into pdf_document_chunks(document_id,user_id,page_number,chunk_index,content) values($1,$2,$3,$4,$5)',[doc.id,uid,row.page_number,row.chunk_index,row.content]);
     console.log('insert + GIN ms',performance.now()-start);
   }
   return Response.json((await db.query('select * from pdf_document_chunks')).rows);
 }
 if(p.endsWith('/search_pdf_document_chunks'))return Response.json((await db.query('select * from search_pdf_document_chunks($1,$2,$3)',[doc.id,body.p_query,body.p_limit])).rows);
 if(p.endsWith('/pdf_question_history')){
   if(m==='POST')history.push({...body,id:crypto.randomUUID(),conversation_id:history[0]?.conversation_id||crypto.randomUUID(),created_at:new Date().toISOString()});
   if(m==='PATCH')Object.assign(history.at(-1),body);
   return Response.json(history.at(-1));
 }
 throw Error('Unrecognized adapter route');
};
await c.route('**/*',async r=>{
 const req=r.request(),u=new URL(req.url()),p=u.pathname,m=req.method();
 if(p.startsWith('/api/pdf-learning/')){
   const processRoute=p.endsWith('/process'),start=performance.now();
   const response=await (processRoute?prepare:answer)(new Request(u,{method:m,headers:req.headers(),body:req.postData()}));
   const data=await response.json();
   console.log(p,response.status,'ms',performance.now()-start,data.error||data.source_pages?.map(s=>s.page)||data.chunks);
   if(processRoute)console.log('upload to ready ms',performance.now()-started);
   return r.fulfill({status:response.status,headers:Object.fromEntries(response.headers),json:data});
 }
 if(u.origin===base){
   const f='dist'+p;
   return r.fulfill({path:fs.existsSync(f)&&fs.statSync(f).isFile()?f:'dist/index.html'});
 }
 if(p.includes('/object/sign/'))return r.fulfill({json:{signedURL:'/object/sign/pdf-learning/fixture.pdf?token=fixture'}});
 if(p.endsWith('/fixture.pdf'))return r.fulfill({contentType:'application/pdf',body:file});
 if(p.includes('/storage/')&&m==='POST'){
   object=req.postDataBuffer();uploads++;console.log('upload ms',performance.now()-started);
   return r.fulfill({json:{}});
 }
 if(p.endsWith('/pdf_documents')&&m==='POST'){
   doc={...req.postDataJSON(),created_at:new Date().toISOString(),updated_at:new Date().toISOString()};
   await db.query('insert into pdf_documents(id,user_id,processing_status) values($1,$2,$3)',[doc.id,uid,doc.processing_status]);
   return r.fulfill({json:doc});
 }
 if(p.endsWith('/pdf_documents')&&m==='PATCH'){
   Object.assign(doc,req.postDataJSON());
   await db.query('update pdf_documents set processing_status=$1',[doc.processing_status]);
   return r.fulfill({json:doc});
 }
 return r.fulfill({json:p.endsWith('/profiles')?[profile]:p.endsWith('/user')?session('student').user:p.endsWith('/pdf_subjects')?[subject]:p.endsWith('/pdf_documents')&&doc?[doc]:p.endsWith('/pdf_question_history')?history:[]});
});
await tab.addInitScript(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,session('student')]);
await tab.setViewportSize({width:retry?1366:375,height:812});
await tab.goto(base+'/modules/pdf-learning');
await tab.getByText('Algorithms',{exact:true}).first().waitFor({state:'attached'});
const picker=tab.locator('input[type=file]').first();
await picker.setInputFiles({name:'empty.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(0)});
await tab.getByText(/This PDF is empty/).first().waitFor();
assert.equal(uploads,0);
started=performance.now();
await tab.locator('input[type=file]').first().setInputFiles({name:'paper.pdf',mimeType:'application/pdf',buffer:file});
if(retry){
 await tab.getByRole('button',{name:'Retry text extraction'}).click();
}
const field=tab.locator('textarea').first();
await field.fill('Selection sort algorithm');
assert.deepEqual(object,file);
assert.equal(uploads,1);
assert.equal(doc.processing_status,'ready');
assert.equal((await db.query("select * from search_pdf_document_chunks($1,'selection sort',8)",[doc.id])).rows[0].page_number,2);
await field.evaluate(el=>el.form.requestSubmit());
await tab.getByPlaceholder(/Explain this in simpler/).fill('Explain selection sort');
await tab.getByRole('button',{name:'Send follow-up'}).click();
await tab.waitForFunction(()=>document.body.innerText.includes('Explain selection sort') && document.body.innerText.includes('minimum in the unsorted suffix'));
await tab.getByText('Page 2',{exact:true}).first().waitFor();
const sourceOpened=c.waitForEvent('page',{timeout:7000});
await tab.getByRole('button',{name:'Open',exact:true}).first().click();
const source=await sourceOpened;
await source.waitForURL(/fixture\.pdf.*#page=2/,{timeout:5500});
await source.close();
assert.equal(history.length,2);
assert.equal(requests,2);
for(const turn of history){
 assert.equal(turn.status,'answered');assert.ok(turn.source_pages.some(s=>s.page===2));
}
await db.exec(`set test.uid='${crypto.randomUUID()}'`);
assert.equal((await db.query('select * from pdf_document_chunks')).rows.length,0);
assert.equal((await db.query('select * from pdf_documents')).rows.length,0);
assert.equal(await tab.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
console.log('PASS upload, index, two answers, citations, RLS',retry?'desktop retry':'mobile');
}catch(e){console.log((await tab.locator('body').innerText()).slice(-420));throw e}
finally{await b.close();await db.close()}
