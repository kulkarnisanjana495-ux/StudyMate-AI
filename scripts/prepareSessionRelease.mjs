// Offline generator. It never invokes a database client or contacts Supabase.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=new URL('../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8').replace(/^\uFEFF/,'');
const ref='zsbtxwiumftuknheynrh';
if(read('supabase/.temp/project-ref').trim()!==ref) throw Error('Unexpected project link');
const optional=process.argv[2]==='--optional-refresh';
if(process.argv.length>(optional?3:2)) throw Error('Unexpected arguments');
const names=optional?['20261228090000_refresh_pdf_index.sql']:[
  '20261230120000_pdf_snapshot_followups.sql',
  '20261231120000_preserve_quiz_history_on_account_delete.sql',
  '20261231121000_admin_secret_storage.sql',
  '20270101090000_restricted_attempt_sessions.sql'
];
const check=optional?
  "if to_regprocedure('public.refresh_pdf_index(uuid,jsonb)') is not null then raise exception 'Refresh routine already present'; end if;":
  `  if to_regprocedure('public.begin_pdf_followup(text,integer,text)') is not null
    or to_regprocedure('public.finish_pdf_followup(text,uuid,uuid,text,integer,text)') is not null
    or to_regprocedure('public.store_admin_account_secret(uuid,text,text,boolean,timestamptz)') is not null
    or to_regclass('public.restricted_attempt_sessions') is not null
    or not exists(select from pg_attribute where attrelid='public.pdf_collaboration_jobs'::regclass
      and attname='document_id' and attnotnull)
    or (select count(*) from pg_constraint where conrelid='public.live_quiz_security_audit_logs'::regclass and contype='f')<>7
    then raise exception 'Release baseline changed. Stop and review.'; end if;`;
const versions=names.map(name=>"'"+name.split('_')[0]+"'").join(',');
const parts=[
  '-- Target project '+ref+'. Verify the SQL Editor project before running.',
  'begin;', "set local lock_timeout='5s';", 'do $gate$ begin',
  "if exists(select from supabase_migrations.schema_migrations where version in ("+versions+")) then raise exception 'Already recorded. Stop and review.'; end if;",
  check,'end $gate$;'
];
for(const name of names){
  const sql=read('supabase/migrations/'+name);
  if(/^\s*(begin|commit|rollback)\s*;/im.test(sql)) throw Error('Review transaction control in '+name);
  parts.push('-- '+name,sql);
}
parts.push('commit;');
const text=parts.join('\n');
mkdirSync(new URL('node_modules/.cache/',root),{recursive:true});
const target=new URL('node_modules/.cache/studymate-'+(optional?'optional-refresh':'required')+'.sql',root);
writeFileSync(target,text);
console.log(fileURLToPath(target),createHash('sha256').update(text).digest('hex'));
