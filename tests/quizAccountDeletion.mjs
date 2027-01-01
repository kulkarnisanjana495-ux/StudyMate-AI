// Isolated PostgreSQL WASM fixture. No network or production account required.
import {PGlite} from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync('supabase/migrations/'+name+'.sql','utf8');
const db=new PGlite();
const ids=Array.from({length:7},()=>crypto.randomUUID());
const [student,actor,other,quiz,second,attempt,entry]=ids;
const exec=sql=>db.exec(sql);
try {
await exec(`
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users(id uuid primary key);
create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
create table colleges(id uuid primary key);
create table live_quizzes(id uuid primary key, created_by uuid references auth.users on delete restrict, archived_by uuid references auth.users);
create table live_quiz_admin_colleges(invited_by uuid references auth.users, approved_by uuid references auth.users);
create table live_quiz_participants(id uuid primary key,quiz_id uuid references live_quizzes on delete cascade,user_id uuid references auth.users on delete cascade);
create table live_quiz_attempts(id uuid primary key,participant_id uuid references live_quiz_participants on delete cascade);
create table live_quiz_results(id uuid primary key,attempt_id uuid references live_quiz_attempts on delete cascade);
create table live_quiz_fullscreen_incidents(id uuid primary key,student_id uuid not null references auth.users,admin_id uuid references auth.users,attempt_id uuid references live_quiz_attempts on delete cascade);
create table live_quiz_reopen_permissions(granted_by_admin_id uuid references auth.users on delete cascade);
create table live_quiz_security_audit_logs(
 actor_id uuid references auth.users on delete set null,student_id uuid not null references auth.users on delete cascade,
 participant_id uuid not null references live_quiz_participants on delete cascade,attempt_id uuid not null references live_quiz_attempts on delete cascade,
 incident_id uuid references live_quiz_fullscreen_incidents on delete set null,college_id uuid not null references colleges on delete cascade,
 quiz_id uuid not null references live_quizzes on delete cascade);
create table live_quiz_result_history(quiz_id uuid references live_quizzes on delete cascade,attempt_id uuid references live_quiz_attempts on delete cascade,
 participant_id uuid references live_quiz_participants on delete cascade,result_id uuid references live_quiz_results on delete cascade);
insert into auth.users values ('${actor}'),('${student}'),('${other}');
insert into colleges values ('${entry}');
insert into live_quizzes values ('${quiz}','${other}','${actor}'),('${second}','${other}',null);
insert into live_quiz_participants values ('${entry}','${quiz}','${student}'),('${second}','${second}','${other}');
insert into live_quiz_attempts values ('${attempt}','${entry}');
insert into live_quiz_results values ('${entry}','${attempt}');
insert into live_quiz_fullscreen_incidents values ('${entry}','${student}','${actor}','${attempt}');
insert into live_quiz_reopen_permissions values ('${actor}');
insert into auth.sessions(user_id) values ('${student}'),('${actor}'),('${other}');
insert into live_quiz_security_audit_logs values ('${actor}','${student}','${entry}','${attempt}','${entry}','${entry}','${quiz}');
insert into live_quiz_result_history values ('${quiz}','${attempt}','${entry}','${entry}');
${read('20261216190000_dynamic_columns_permanent_quiz_delete')}
${read('20261231120000_preserve_quiz_history_on_account_delete')}
`);
for(const [table,fn] of [['security_audit_logs','security_audit_log'],['result_history','result_history']]){
  await exec(`create trigger protect before update or delete on live_quiz_${table} for each row execute function prevent_live_quiz_${fn}_modification();
  create trigger protect_truncate before truncate on live_quiz_${table} for each statement execute function prevent_live_quiz_${fn}_modification();`);
  await exec("set app.permanently_deleting_quiz='true'");
  for(const sql of ['delete from live_quiz_'+table,'update live_quiz_'+table+' set quiz_id=quiz_id','truncate live_quiz_'+table])
    await assert.rejects(exec(sql),{code:'42501'});
}
await exec(`delete from auth.users where id='${actor}'; delete from auth.users where id='${student}'`);
const count=async table=>(await db.query('select count(*)::int n from '+table)).rows[0].n;
assert.equal((await db.query('select user_id from auth.sessions')).rows[0].user_id,other);
for(const table of ['auth.sessions','live_quiz_reopen_permissions','live_quiz_participants','auth.users','live_quiz_security_audit_logs','live_quiz_result_history'])assert.equal(await count(table),1,table);
await assert.rejects(exec(`delete from auth.users where id='${other}'`),error=>['23001','23503'].includes(error.code));
await exec('set role authenticated');
await assert.rejects(exec(`select permanently_delete_live_quiz('${quiz}')`),{code:'42501'});
await exec(`reset role;set role service_role; select permanently_delete_live_quiz('${quiz}');reset role`);
assert.equal(await count('live_quiz_security_audit_logs'),0);
assert.equal(await count('live_quiz_result_history'),0);
assert.equal(await count('live_quizzes'),1);
assert.equal(await count('live_quiz_participants'),1);
console.log('PASS isolated actor, student, unrelated owner, immutable history and authorized quiz deletion');
} finally {await db.close()}
