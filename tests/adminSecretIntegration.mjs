import fs from 'node:fs';
export async function setupAuth(db,uid) {
const migration=id=>{const root='supabase/migrations/';return fs.readFileSync(root+fs.readdirSync(root).find(n=>n.startsWith(id)),'utf8').replaceAll('\r','').trimStart()};
const a=migration('20261209160000');

await db.exec(`create role anon;create role authenticated;create role service_role; create schema auth;create schema vault;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
create table auth.sessions(id uuid,user_id uuid);
create function auth.uid() returns uuid language sql as $$select ${uid}::uuid$$;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create table live_quiz_admin_colleges(college_id text,status text);
`+migration('20261209150000')+a.slice(0,a.indexOf('DO $$'))+a.slice(a.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_admin_id'),a.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'))+
migration('20261209170000').split('CREATE OR REPLACE FUNCTION public.revoke_live')[0]+migration('20261209180000').split('CREATE OR REPLACE FUNCTION public.reset_admin_secret')[0]+migration('20261211100000').split('CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_college')[0]);

}
import {PGlite} from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';

import assert from 'node:assert/strict';
const db=new PGlite();
const q=async sql=>(await db.query(sql)).rows[0];
const uid="'10000000-0000-4000-8000-000000000001'", sid="'20000000-0000-4000-8000-000000000001'",cred="'30000000-0000-4000-8000-000000000001'";
try{
await setupAuth(db,uid);
await db.exec(fs.readFileSync('supabase/migrations/20261231121000_admin_secret_storage.sql','utf8'));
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

const nextSession="'40000000-0000-4000-8000-000000000001'";
await db.exec(`insert into auth.sessions values(${nextSession},${uid});`);
const nextProof=proof.replace(sid,nextSession);
assert.equal((await q(nextProof)).ok,false);
await q(`select record_admin_secret_session_proof(${uid},${nextSession},${cred},repeat('b',64))`);
assert.equal((await q(nextProof)).ok,true);
assert.equal((await q(proof)).ok,true);
await db.exec(`delete from auth.sessions where id=${sid}`);
assert.equal((await q(proof)).ok,false);
assert.equal((await q(nextProof)).ok,true);
await q(`select store_admin_account_secret(${uid},repeat('f',64),repeat('d',32),false,(select secret_selected_at from admin_accounts where user_id=${uid}))`);
assert.equal((await q(nextProof)).ok,false);
assert.equal((await q(`select * from verify_admin_account_secret_attempt(${uid},${cred},repeat('b',64),5,10)`)).credential_valid,false);
await db.exec('set role authenticated');
await assert.rejects(q(first),/permission denied/);
console.log('PASS registration, email, replay, secret, session proof, rotation and service-only grants');
}catch(e){console.error(e.message,e.position,e.where);process.exitCode=1}finally{await db.close()}
