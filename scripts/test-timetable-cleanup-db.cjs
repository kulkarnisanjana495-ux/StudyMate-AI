const assert = require('node:assert/strict');
const load = require('node:module').createRequire(require('node:path').join(process.env.TEMP || '/tmp','studymate-push-validation','test.cjs'));
const {PGlite} = load('@electric-sql/pglite');
const sql = file => require('node:fs').readFileSync('supabase/migrations/'+file+'.sql','utf8').replace(/^\uFEFF/,'');
(async()=>{
  const db = new PGlite();
  const owner=crypto.randomUUID(), id=crypto.randomUUID();
  const path=owner+'/'+id+'/Study TT.pdf';
  const encoded=path.replace(' ','%20');
  try {
    await db.exec(`create schema auth; create schema storage; create role anon; create role authenticated;
      create function auth.uid() returns uuid language sql as $$select '${owner}'::uuid$$;
      create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
      create table storage.objects(bucket_id text,name text);
      create table exam_timetable_documents(id uuid,user_id uuid,storage_bucket text,storage_path text,
        storage_delete_completed_at timestamptz,deletion_requested_at timestamptz,original_filename text,
        semester text,extracted_rows jsonb,extracted_subject_count int,extraction_status text,extraction_error text,
        confirmation_status text,updated_at timestamptz);
      create table exam_timetable_exams(id uuid default gen_random_uuid(),user_id uuid,timetable_id uuid,
        subject text,subject_code text,exam_date date,exam_time text,venue text,semester text,branch text,source_text text,created_at timestamptz);
      create table exam_study_tasks(user_id uuid,timetable_id uuid);
      create table exam_study_plans(user_id uuid,timetable_id uuid);
      create table study_reminder_preferences(user_id uuid,timetable_id uuid,settings jsonb);
      insert into storage.objects values('exam-timetables','${path}');
      insert into exam_timetable_documents(id,user_id,storage_bucket,storage_path)
        values('${id}',auth.uid(),'exam-timetables','${encoded}');`);
    await db.exec(sql('20261209000100_confirm_exam_timetable_subject_date_only'));
    const deletion=sql('20261128000300_reconcile_hosted_exam_timetable_schema');
    const start=deletion.indexOf('CREATE OR REPLACE FUNCTION public.delete_exam_timetable_owned');
    await db.exec(deletion.slice(start,deletion.indexOf('$$;',start)+3));
    await db.exec(sql('20261229000200_guard_pending_timetable_cleanup'));
    const confirm=key=>db.query(`select * from confirm_exam_timetable_owned('${id}','5',
      '[{"subject":"Math","exam_date":"2035-04-01"}]',null,'exam-timetables','${key}')`);
    await assert.rejects(confirm(encoded),/missing from Storage/);
    await db.exec(`update exam_timetable_documents set storage_path='${path}'`);
    assert.equal((await confirm(path)).rows[0].inserted_count,1);
    assert.equal((await confirm(path)).rows[0].updated_count,1);
    await db.exec('update exam_timetable_documents set deletion_requested_at=now()');
    await assert.rejects(confirm(path),/pending deletion/);
    for (const table of ['exam_study_tasks','exam_study_plans','study_reminder_preferences'])
      await assert.rejects(db.exec(`insert into ${table} values(auth.uid(),'${id}'${table==='study_reminder_preferences' ? ',\'{"enabled":true}\'' : ''})`),/pending deletion/);
    const cleanup=()=>db.query(`select * from delete_exam_timetable_owned('${id}','{}','exam-timetables','${path}')`);
    await assert.rejects(cleanup(),/still exists/);
    await db.exec('delete from storage.objects; update exam_timetable_documents set storage_delete_completed_at=now()');
    assert.equal((await cleanup()).rows[0].deleted_count,1);
    assert.equal((await db.query('select * from exam_timetable_documents')).rows.length,0);
    console.log('PASS: reproduced SQL mismatch, confirmed twice without duplicates, rejected pending writes and premature cleanup, completed deletion');
  } finally { await db.close(); }
})().catch(e=>{ console.error(e.message);process.exitCode=1; });
