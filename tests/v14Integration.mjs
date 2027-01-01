import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createSnapshotFixture} from './pdfSnapshotIntegration.mjs';
const sql=name=>readFileSync('supabase/migrations/'+name+'.sql','utf8');

test('existing link, overlapping reservations, owner, PDF evidence and revocation',async t=>{
  const {db,login,query,open,a,b,token}=await createSnapshotFixture();
  t.after(()=>db.close());
  const c=crypto.randomUUID();
  const begin=(version,q)=>query('select begin_pdf_followup($1,$2,$3) v',[token,version,q]);
  const finish=async(actor,job)=>{
    await db.exec('reset role;set role service_role');
    await query('select finish_pdf_followup($1,$2,$3,$4,5,$5) v',[token,actor,job.id,job.question,'Answer '+job.question]);
  };
  await login(b);
  await finish(b,await begin(1,'Historical'));
  await db.exec(`reset role;
    insert into auth.users values ('${c}');
    create table profiles(id uuid,name text);
    insert into profiles values ('${a}','Alex'),('${b}','Bo'),('${c}','private@example.org');
    alter table pdf_documents add column filename text,add column subject_id uuid;
    alter table pdf_question_history add column document_name text;
    ${sql('20270102100000_shared_pdf_appends')}`);
  await login(b);
  assert.equal(await query('select count(id)::int v from pdf_answer_shares'),0);
  await assert.rejects(query('select * from pdf_documents'),/permission denied/);
  const submission=crypto.randomUUID();
  const submit=(v,id)=>query("select begin_pdf_followup($1,$2,'First',$3) v",[token,v,id]);
  const one=await submit(2,submission);
  await assert.rejects(submit(2,submission),/Conflict/);
  await assert.rejects(begin(2,'First'),/Conflict/);
  await login(c);
  const two=await begin(2,'Second');
  await assert.rejects(query("select finish_pdf_followup($1,$2,$3,$4,5,'forged') v",[token,c,two.id,two.question]),/permission denied/);
  await finish(c,two);
  await login(b);
  await assert.rejects(submit(3,submission),/Conflict/);
  await finish(b,one);
  await assert.rejects(finish(b,one),/Denied/);
  await login(a);
  assert.equal(await query('select owner_token v from pdf_answer_shares'),token);
  assert.equal((await open()).messages[3].author,'Contributor · Bo');
  await finish(a,await begin(4,'Owner reply'));
  for(const user of [a,b,c,b]){
    await login(user);
    const {messages,document}=await open();
    assert.equal(!!document,user===a);
    assert.deepEqual(messages.slice(1).map(m=>m.question),['Historical','Second','First','Owner reply']);
    assert.equal(messages[4].author,'Owner · Alex');
    assert.ok(messages.slice(1).every(m=>m.created&&m.conversationOnly&&!m.pages.length));
    assert.ok(![a,b,c,'@'].some(value=>JSON.stringify(messages).includes(value)));
  }
  await assert.rejects(query('select begin_pdf_edit($1,5,null,$2,5) v',[token,'Private']),/Document unavailable/);
  await assert.rejects(submit(5,submission),/Conflict/);
  await login(a);
  const editId=crypto.randomUUID();
  const reservePdf=v=>query("select begin_pdf_edit($1,$2,null,'PDF question',5,$3) v",[token,v,editId]);
  const edit=await reservePdf(5);
  await db.exec(`reset role;update pdf_question_history set status='answered',answer='PDF answer',source_pages='[{"page":1}]' where id='${edit.id}'`);
  await login(a);
  await query('select finish_pdf_edit($1) v',[edit.id]);
  assert.equal((await open()).messages[5].pages[0].page,1);
  await assert.rejects(reservePdf(6),/Conflict/);
  await login(b);
  const repeated=await submit(6,crypto.randomUUID());
  await finish(b,repeated);
  await login(b);
  assert.equal((await open()).messages.filter(m=>m.question==='First').length,2);
  await assert.rejects(submit(7,submission),/Conflict/);
  await login(a);
  const pending=await begin(7,'Pending');
  await db.exec("reset role;update pdf_answer_shares set access_mode='read'");
  await login(b);await assert.rejects(begin(8,'Read'),/Denied/);
  await db.exec("reset role;update pdf_answer_shares set access_mode='edit'");
  await assert.rejects(finish(a,pending),/Conflict/);
  await db.exec("reset role;update pdf_answer_shares set expires_at=now()-interval '1 day'");
  await login(b);assert.equal(await open(),null);
  await db.exec('reset role;update pdf_answer_shares set expires_at=null,revoked_at=now()');
  await assert.rejects(finish(a,pending),/Denied/);
});

test('shared paper repository and storage enforce identity, session proof and ownership',async t=>{
  const {db,login,query,a,b}=await createSnapshotFixture();
  t.after(()=>db.close());
  const session=crypto.randomUUID();
  await db.exec(`reset role;
    alter table auth.users add column raw_app_meta_data jsonb, add column email_confirmed_at timestamptz default now();
    update auth.users set raw_app_meta_data='{"account_role":"admin"}' where id='${a}';
    create table profiles(id uuid, name text,college_name text);
    insert into profiles values ('${b}','Bo','South');
    create table admin_accounts(user_id uuid,full_name text,college_id text,college_name text,locked_until timestamptz);
    insert into admin_accounts values ('${a}','Alex','1','North',null);
    create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);
    insert into auth.sessions values ('${session}','${a}');
    create table admin_auth_session_proofs(session_id uuid,user_id uuid,revoked_at timestamptz,expires_at timestamptz);
    create function auth.role() returns text language sql as $$select 'authenticated'::text$$;
    create function auth.jwt() returns jsonb language sql as $$select '{"session_id":"${session}"}'::jsonb$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
    create function storage.extension(text) returns text language sql as $$select split_part($1,'.',2)$$;
    alter table storage.objects enable row level security;
    grant usage on schema auth,storage to authenticated;
    grant all on storage.objects to authenticated;
    grant select on profiles to authenticated;
    ${sql('20261008100000_create_question_papers')}
    ${sql('20261211100000_admin_account_college_authorization').split('TO service_role;')[0]+'TO service_role;'}
    ${sql('20270102101000_paper_hub_access')}`);
  const upload=(id,college)=>db.exec(`insert into storage.objects values ('question-papers','${id}/paper.pdf');
    insert into question_papers(title,university,college_name,department,semester,subject,exam_year,exam_type,storage_path,uploader_id)
    values ('Queues','University','${college}','CS','1','DS',2026,'Mid','${id}/paper.pdf','${id}')`);
  const count=table=>query('select count(*)::int v from '+table);
  const labels=(ids)=>query('select count(*)::int v from paper_uploaders($1)',[ids]);
  await login(b);await upload(b,'South');
  assert.equal(await labels([a,b,b]),1);
  assert.equal(await labels(Array(501).fill(b)),0);
  await assert.rejects(query('select * from paper_private.labels'),/permission denied/);
  await login(a);assert.equal(await count('question_papers'),0);
  assert.equal(await labels([b]),0);
  await assert.rejects(upload(a,'North'),/row-level security/);
  await db.exec(`reset role;insert into admin_auth_session_proofs values ('${session}','${a}',null,now()+interval '1 hour')`);
  await login(a);
  await db.exec("reset role;update auth.sessions set not_after=now()-interval '1 second'");
  await login(a);assert.equal(await labels([b]),0);
  await db.exec("reset role;update auth.sessions set not_after=null");
  await login(a);
  await assert.rejects(upload(a,'South'),/row-level security/);
  assert.equal(await count('storage.objects'),1);
  assert.equal(await count('question_papers'),1);
  await upload(a,'North');
  for(const [viewer,other] of [[b,a],[a,b]]){
    await login(viewer);
    await db.exec(`delete from question_papers where uploader_id='${other}';
      update question_papers set title='changed' where uploader_id='${other}';
      update storage.objects set name='${viewer}/stolen.pdf' where name='${other}/paper.pdf';
      delete from storage.objects where name='${other}/paper.pdf'`);
    assert.equal(await count("question_papers where title='Queues'"),2);
    assert.equal(await count('storage.objects'),2);
    assert.equal(await count("storage.objects where name like '%/paper.pdf'"),2);
    await assert.rejects(db.exec(`update storage.objects set name='${other}/overwrite.pdf' where name='${viewer}/paper.pdf'`),/row-level security/);
    await assert.rejects(db.exec(`insert into storage.objects values ('question-papers','${other}/forged.pdf')`),/row-level security/);
    await assert.rejects(db.exec(`update question_papers set uploader_id='${other}',storage_path='${other}/forged.pdf' where uploader_id='${viewer}'`),/row-level security/);
    assert.deepEqual(await query('select array_agg(account_role order by account_role) v from paper_uploaders($1)',[[a,b]]),['admin','student']);
  }
  await db.exec(`reset role;create policy hide_one on question_papers as restrictive for select to authenticated using(uploader_id<>'${b}')`);
  await login(a);
  assert.equal(await labels([b]),0);
  assert.equal(await labels([a]),1);
  assert.equal(await count('storage.objects'),1);
  await db.exec("reset role;drop policy hide_one on question_papers;update auth.users set email_confirmed_at=null");
  await login(a);assert.equal(await labels([a,b]),0);
  await db.exec('reset role;update auth.users set email_confirmed_at=now();update admin_auth_session_proofs set revoked_at=now()');
  await login(a);assert.equal(await count('storage.objects'),0);
  assert.equal(await labels([a,b]),0);
  await assert.rejects(upload(a,'North'),/row-level security/);
  await login(b);await db.exec("delete from question_papers where uploader_id=auth.uid()");
  assert.equal(await count('question_papers'),1);
});

test('pending legacy jobs stop migration and every incompatible share update fences appends',async t=>{
  const {db,login,query,open,a,b,token}=await createSnapshotFixture();
  t.after(()=>db.close());
  const sql14=sql('20270102100000_shared_pdf_appends');
  const reserve=async()=>{
    await login(b);
    return query("select begin_pdf_followup($1,$2,'Retry') v",[token,(await open()).version]);
  };
  const publish=async job=>{
    await db.exec('reset role;set role service_role');
    await query("select finish_pdf_followup($1,$2,$3,'Retry',5,'Answer') v",[token,b,job.id]);
  };
  const legacy=await reserve();
  await db.exec('reset role;create table profiles(id uuid,name text)');
  await assert.rejects(db.exec(sql14),/drain/);
  await publish(legacy);
  await db.exec('reset role;'+sql14);
  for(const change of [
    "snapshot=jsonb_set(snapshot,'{0,answer}','\"Changed\"')||'[{}]'",
    "expires_at=now()+interval '4 days'",
    "snapshot=jsonb_set(snapshot,'{0,answer}','\"Edited\"')",
    "access_mode='read'",
    "token_hash=sha256(convert_to('rotated','UTF8'))"
  ]){
    const job=await reserve();
    await db.exec('reset role;update pdf_answer_shares set '+change);
    await assert.rejects(publish(job),/Denied|Conflict/);
    await db.exec(`reset role;update pdf_answer_shares set access_mode='edit',token_hash=sha256(convert_to('${token}','UTF8'))`);
    await assert.rejects(publish(job),/Conflict/);
    await db.exec("reset role;update pdf_collaboration_jobs set created_at=now()-interval '5 minutes'");
  }
  await login(a);
  const link=await query("select create_pdf_link((select turn_id from pdf_answer_shares limit 1),true,'edit',7) v");
  const version=await query('select (open_pdf_link($1)->>\'version\')::int v',[link]);
  const oldClient=await query("select begin_pdf_followup($1,$2,'Old client') v",[link,version]);
  assert.ok(oldClient.id);
});
