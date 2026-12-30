const {createRequire}=require('node:module');
const load=createRequire(require('node:path').join(process.env.TEMP || '/tmp','studymate-push-validation','test.cjs'));
const {PGlite}=load('@electric-sql/pglite');
const assert=require('node:assert/strict');
(async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create table exam_timetable_documents(id int,user_id int,uploaded_at timestamptz);
    create table exam_timetable_exams(timetable_id int,user_id int,exam_date date,study_plan jsonb);
    create table exam_study_plans(timetable_id int,user_id int,generated_at timestamptz);
    create table exam_study_tasks(timetable_id int,user_id int,is_scheduled boolean,completion_status text,scheduled_date date);
    create table study_reminder_preferences(timetable_id int,user_id int,settings jsonb);
    set timezone='Asia/Kolkata';
    set "request.headers"='{"prefer":"resolution=merge-duplicates, timezone=Asia/Kolkata"}';
    insert into exam_timetable_documents values(1,1,now()-interval '2 days');
    insert into exam_timetable_exams values(1,1,current_date+5,'[]'),(1,1,current_date+10,'[]');`);
  await db.exec(require('node:fs').readFileSync('supabase/migrations/20261229000100_guard_study_period.sql','utf8').replace(/^\uFEFF/,''));
  const writes=[
    "insert into exam_study_plans values(1,1,clock_timestamp())",
    "insert into exam_study_tasks values(1,1,true,'pending',current_date)",
    "update exam_timetable_exams set study_plan=jsonb_build_array(jsonb_build_object('date',current_date,'status','pending','id',random())) where exam_date=current_date+10",
    "insert into study_reminder_preferences values(1,1,'{\"timezone\":\"Asia/Kolkata\",\"enabled\":true}')"
  ];
  for(const sql of writes)await db.exec(sql);
  await assert.rejects(db.exec("insert into exam_study_tasks values(1,1,true,'pending',current_date+5)"),/outside/);
  for(const date of ['current_date','current_date-1']){
    await db.exec('update exam_timetable_exams set exam_date='+date+' where exam_date<current_date+10');
    for(const sql of writes)await assert.rejects(db.exec(sql),/planning is closed/);
  }
  await db.exec("update study_reminder_preferences set settings=settings||'{\"morning\":\"09:00\"}'");
  assert.equal((await db.query('select * from exam_study_plans')).rows.length,1);
  console.log('PASS: permitted before first exam; blocked JSON, tasks, plans and new alerts on and after first exam; retained settings and history');
 }finally{await db.close()}
})().catch(error=>{console.error(error.message);process.exitCode=1});
