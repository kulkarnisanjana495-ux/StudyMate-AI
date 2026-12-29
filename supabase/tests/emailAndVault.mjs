// Run from the project root with Node, using an isolated in-memory PostgreSQL database.
// npm install --prefix node_modules/.cache/diagram-pg --no-save @electric-sql/pglite@0.6.4
// node supabase/tests/emailAndVault.mjs
// Supabase Auth, Vault metadata, incident and enrollment tables are test fixtures.
// Registration, secret verification, session proof and both new migrations are real SQL.
import {PGlite} from '../../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const migration=id=>{const root='supabase/migrations/';return fs.readFileSync(root+fs.readdirSync(root).find(n=>n.startsWith(id)),'utf8').replaceAll('\r','').trimStart()};
const a=migration('20261209160000');
const q=async sql=>(await db.query(sql)).rows[0];
const uid="'10000000-0000-4000-8000-000000000001'", sid="'20000000-0000-4000-8000-000000000001'",cred="'30000000-0000-4000-8000-000000000001'";
try{
await db.exec(`create role anon;create role authenticated;create role service_role; create schema auth;create schema vault;
create table vault.secrets(id uuid default gen_random_uuid(),name text);
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
create table auth.sessions(id uuid,user_id uuid);
create function auth.uid() returns uuid language sql as $$select ${uid}::uuid$$;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create table live_quizzes(id uuid,created_by uuid,college_id text);
create function is_live_quiz_admin_for_college(text) returns boolean language sql as $$select true$$;
alter table live_quizzes enable row level security;
create policy broad on live_quizzes for select to authenticated using(is_live_quiz_admin_for_college(college_id));
create table live_quiz_admin_colleges(college_id text,status text);
create function review_live_quiz_fullscreen_incident(p_admin_id uuid) returns void language plpgsql as $$
declare quiz_row live_quizzes%rowtype;
begin
  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS m
    WHERE m.college_id = quiz_row.college_id
      AND m.status = 'approved'
  ) THEN raise exception 'forbidden'; end if;
end $$;
create table live_quiz_student_requests(id uuid,college_id text,reviewed_by uuid);
create function public.set_student_cohort_approval_status(p_request_id uuid,p_college_id text,v_effective_admin_id uuid) returns boolean language plpgsql as $$
begin IF NOT public.live_quiz_admin_authorized_for_college(v_effective_admin_id, p_college_id) THEN return false; end if; return true; end; $$;
`+migration('20261209150000')+a.slice(0,a.indexOf('DO $$'))+a.slice(a.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_admin_id'),a.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'))+
migration('20261209170000').split('CREATE OR REPLACE FUNCTION public.revoke_live')[0]+migration('20261209180000').split('CREATE OR REPLACE FUNCTION public.reset_admin_secret')[0]+migration('20261211100000').split('CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_college')[0]);
await db.exec(migration('20261229120000'));await db.exec(migration('20261229121000'));
await db.exec(`select begin_admin_account_registration('test@example.org',repeat('a',64),'TEST-A','Test User','Math','sample','Sample',now()+interval '10 minutes');
insert into auth.users values(${uid},'test@example.org',null,null,'{"role":"admin"}');`);
assert.equal((await q("select raw_app_meta_data->>'account_role' as role from auth.users")).role,'student');
const complete=`select complete_admin_account_registration(${uid},'test@example.org',repeat('a',64))`;
await assert.rejects(q(complete),/verified/);
await db.exec('update auth.users set email_confirmed_at=now()');
await q(complete);await assert.rejects(q(complete),/intent/);
const first = `select store_admin_account_secret(${uid},repeat('b',64),repeat('c',32),true,null)`;
await q(first);
await assert.rejects(q(first),/changed|configured/);
await db.exec(`update admin_account_secret_credentials set id=${cred};
insert into auth.sessions values(${sid},${uid});`);
for(const key of ['f','b'])assert.equal((await q(`select * from verify_admin_account_secret_attempt(${uid},${cred},repeat('${key}',64),5,10)`)).credential_valid,key==='b');
const proof=`select has_valid_admin_secret_session_proof(${uid},${sid}) as ok`;
assert.equal((await q(proof)).ok,false);
await q(`select record_admin_secret_session_proof(${uid},${sid},${cred},repeat('b',64))`);
assert.equal((await q(proof)).ok,true);
await db.exec(`insert into live_quizzes values(${uid},${uid},'sample'),(${sid},${sid},'sample');
insert into live_quiz_student_requests values(${sid},'sample',null,${uid});`);
for(const id of [uid,sid]){
assert.equal((await q(`select is_live_quiz_admin_for_quiz(${id}) as ok`)).ok,id===uid);
assert.equal((await q(`select set_student_cohort_approval_status(${sid},'sample',${id}) as ok`)).ok,id===uid);
}
await db.exec(`delete from auth.sessions;insert into vault.secrets(name) values('SERPAPI_API_KEY_57'),('GEMINI_API_KEY');`);
assert.equal((await q(proof)).ok,false);
assert.equal((await q('select count(*)::int as n from tutor_private.serpapi_status')).n,1);
const nextSession="'40000000-0000-4000-8000-000000000001'";
await db.exec(`insert into auth.sessions values(${nextSession},${uid});`);
const nextProof=proof.replace(sid,nextSession);
assert.equal((await q(nextProof)).ok,false);
await q(`select record_admin_secret_session_proof(${uid},${nextSession},${cred},repeat('b',64))`);
assert.equal((await q(nextProof)).ok,true);
await q(`select store_admin_account_secret(${uid},repeat('f',64),repeat('d',32),false,(select secret_selected_at from admin_accounts where user_id=${uid}))`);
assert.equal((await q(nextProof)).ok,false);
assert.equal((await q(`select * from verify_admin_account_secret_attempt(${uid},${cred},repeat('b',64),5,10)`)).credential_valid,false);
await db.exec('grant select on live_quizzes to authenticated; grant execute on function is_live_quiz_admin_for_quiz(uuid) to authenticated; set role authenticated');
assert.equal((await q('select count(*)::int as n from live_quizzes')).n,1);
await assert.rejects(q(first),/permission denied/);
await assert.rejects(q('select * from tutor_private.serpapi_status'),/permission denied/);
console.log('PASS registration, confirmation, replay, secret, session, ownership, enrollment and Vault metadata isolation');
}catch(e){console.error(e.message,e.position,e.where);process.exitCode=1}finally{await db.close()}
