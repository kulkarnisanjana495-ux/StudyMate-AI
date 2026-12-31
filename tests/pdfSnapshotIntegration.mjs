import { PGlite } from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const read=name=>readFileSync('supabase/migrations/'+name+'.sql','utf8');
const base=read('20261228120000_pdf_conversations'),links=read('20261229090000_pdf_link_permissions');
const a=crypto.randomUUID(),b=crypto.randomUUID(),doc=crypto.randomUUID(),turn=crypto.randomUUID(),token='a'.repeat(64);
await db.exec(`
create role authenticated;create role anon;create role service_role;
create schema auth;create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create table public.pdf_documents(id uuid primary key,user_id uuid,storage_path text,processing_status text,file_size int);
create table public.pdf_document_chunks(document_id uuid,page_number int,chunk_index int,content text);
create table public.pdf_question_history(id uuid primary key,user_id uuid,document_id uuid,subject_id uuid,conversation_id uuid,parent_id uuid,revision_of uuid,answer text);
insert into auth.users values ('${a}'),('${b}');
insert into pdf_documents values ('${doc}','${a}','private.pdf','ready',105);
insert into pdf_document_chunks values ('${doc}',1,0,'private source');
insert into pdf_question_history (id,user_id,document_id,answer) values ('${turn}','${a}','${doc}','owner original');
${base.slice(base.indexOf('create table public.pdf_answer_shares'),base.indexOf('alter table public.pdf_answer_shares enable'))}
${base.match(/create function public.pdf_share_text[\s\S]*?end \$\$;/)[0]}
${links.slice(0,links.indexOf('create table public.pdf_collaboration_jobs'))}
${links.match(/create table public.pdf_collaboration_jobs[\s\S]*?\n\);/)[0]}
${links.slice(links.indexOf('create function public.pdf_link_document'),links.indexOf('create function public.begin_pdf_edit'))}
grant execute on function public.open_pdf_link(text,int) to authenticated;
insert into pdf_answer_shares(owner_id,conversation_id,turn_id,whole_chat,token_hash,snapshot,access_mode)
values('${a}',gen_random_uuid(),'${turn}',true,sha256(convert_to('${token}','UTF8')),'[{"question":"What is a queue?","answer":"Shared answer","pages":[]}]','edit');
${read('20261230120000_pdf_snapshot_followups')}
`);
const login=async id=>db.exec("reset role;set role authenticated;set test.uid='"+id+"'");
const query=async(sql,p=[])=> (await db.query(sql,p)).rows[0]?.v;
const open=()=>query('select open_pdf_link($1) v',[token]);
const begin=(v=1)=>query('select begin_pdf_followup($1,$2,$3) v',[token,v,'Explain it']);
const finish=job=>query('select finish_pdf_followup($1,$2,$3,$4,$5,$6) v',[token,b,job.id,job.question,5,'Generated response']);
await login(a);assert.equal((await open()).document,doc);
await login(b);assert.equal((await open()).document,null);
const job=await begin();assert.ok(!JSON.stringify(job).includes(doc));
await assert.rejects(finish(job),/permission denied/);
await db.exec('reset role;set role service_role');await finish(job);
await assert.rejects(finish(job),/Denied/);
await login(b);assert.equal((await open()).messages[1].answer,'Generated response');
await assert.rejects(begin(),/Conflict/);
const second=await begin(2);
await db.exec('reset role;set role service_role');await finish(second);
await login(b);assert.equal((await open()).messages.length,3);
const pending=await begin(3);
await login(a);assert.equal((await open()).messages.length,3);
await db.exec("reset role;update pdf_answer_shares set access_mode='read'");
await login(b);await assert.rejects(begin(3),/Denied/);
await db.exec("reset role;update pdf_answer_shares set access_mode='edit',expires_at=now()-interval '1 day'");
await login(b);await assert.rejects(begin(3),/Denied/);
await db.exec("reset role;update pdf_answer_shares set expires_at=null,revoked_at=now();set role service_role");
await assert.rejects(finish(pending),/Denied/);
await login(b);await assert.rejects(begin(3),/Denied/);
await db.exec('reset role');
assert.equal(await query('select answer v from pdf_question_history'),'owner original');
await db.close();console.log('PASS: two users, snapshot refresh, private ownership, permissions, stale version, replay, expiry and mid-flight revocation');
