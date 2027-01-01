import { PGlite } from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const db=new PGlite();
const [student,other,phone,laptop,foreign,quiz,attempt,participant]=Array.from({length:8},()=>crypto.randomUUID());
const sql=readFileSync('supabase/migrations/20270101090000_restricted_attempt_sessions.sql','utf8');
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
    create function auth.uid() returns uuid language sql as $$select '${student}'::uuid$$;
    create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('test.sid'))$$;
    create table quiz_mock_sessions(id uuid primary key,user_id uuid,session_type text,status text);
    create table quiz_mock_questions(session_id uuid);create table quiz_mock_responses(session_id uuid);
    alter table quiz_mock_questions enable row level security;
    create policy owned on quiz_mock_questions for select to authenticated using(true);
    grant select on quiz_mock_questions to authenticated;
    create table live_quiz_participants(id uuid primary key,user_id uuid);
    create table live_quiz_attempts(id uuid primary key,participant_id uuid,status text);
    insert into auth.sessions values('${phone}','${student}',null),('${laptop}','${student}',null),('${foreign}','${other}',null);
    insert into quiz_mock_sessions values('${quiz}','${student}','mock','in_progress');
    insert into quiz_mock_questions values('${quiz}');
    insert into live_quiz_participants values('${participant}','${student}');
    insert into live_quiz_attempts values('${attempt}','${participant}','in_progress');
  `);
  await db.exec(`begin; ${sql} rollback;`);
  await db.exec(` ${sql}
  `);
  const bind=async(kind,id,sid,user=student)=>(await db.query('select bind_restricted_attempt($1,$2,$3,$4) ok',[kind,id,user,sid])).rows[0].ok;
  await db.exec('set role authenticated');
  await assert.rejects(bind('mock',quiz,phone),/permission denied/);
  await db.exec('reset role;set role service_role');
  for (const [kind,id] of [['mock',quiz],['arena',attempt]]) {
    assert.equal(await bind(kind,id,foreign),false);
    assert.equal(await bind(kind,id,foreign,other),false);
    assert.deepEqual(await Promise.all([bind(kind,id,phone),bind(kind,id,laptop)]),[true,false]);
    assert.equal(await bind(kind,id,phone),true);
  }
  for(const sid of [phone,laptop]) {
    await db.exec(`reset role;set role authenticated;set test.sid='${sid}'`);
    assert.equal((await db.query('select * from quiz_mock_questions')).rows.length,sid===phone?1:0);
  }
  await db.exec(`reset role;update live_quiz_attempts set status='submitted';update live_quiz_attempts set status='in_progress';`);
  assert.equal(await bind('arena',attempt,laptop),true);
  await db.exec(`delete from auth.sessions where id='${phone}'`);
  assert.equal(await bind('mock',quiz,phone),false);
  assert.equal(await bind('mock',quiz,laptop),true);
  assert.equal(await bind('arena',attempt,laptop),true);
  console.log('PASS mock and arena session binding, access control, owner isolation, re-entry and logout recovery');
} finally {await db.close()}
