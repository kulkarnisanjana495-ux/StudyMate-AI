// Disposable PostgreSQL WASM instance with the existing Aptitude seed only.
import { PGlite } from '../node_modules/.cache/diagram-pg/node_modules/@electric-sql/pglite/dist/index.js';
import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const user=crypto.randomUUID(),stats={};
try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create schema auth;create table auth.users(id uuid primary key);
    insert into auth.users values ('${user}');
    create function auth.uid() returns uuid language sql stable as $$select '${user}'::uuid$$;
    grant usage on schema auth to authenticated;`);
  for(const name of readdirSync('supabase/migrations').filter(n=>/^202611.*aptitude.*\.sql$/.test(n)).sort()){
    await db.exec(readFileSync('supabase/migrations/'+name,'utf8'));
  }
  console.log('seed rows',(await db.query('select count(*) n from aptitude_questions')).rows[0].n);
  const topics=(await db.query('select distinct topic_id from aptitude_questions where active order by topic_id limit 5')).rows.map(row=>row.topic_id);
  await db.exec('set role authenticated');
  const measure=async(name,sql,args=[])=>{
    const start=performance.now();
    const {rows}=await db.query(sql,args);
    (stats[name]??=[]).push(performance.now()-start);
    return rows;
  };
  const history="select questions from aptitude_attempts where user_id=auth.uid() and status='submitted' and created_at>=now()-interval '30 days' order by created_at desc limit 100";
  for(let i=0;i<21;i++){
    const request=crypto.randomUUID();
    const [bank]=await measure('candidates',"select get_aptitude_question_candidates($1,$2,'mixed',5,null) as value",[request,topics]);
    const ids=bank.value.questions.slice(0,5).map(q=>q.id);
    assert.equal(ids.length,5);
    const [attempt]=await measure('start',"select start_aptitude_attempt_with_questions($1,'practice','learning','custom',$3,'mixed',5,0,$2,'[]'::jsonb,null) as value",[request,ids,topics]);
    const args=[attempt.value.id,ids[0]];
    await measure('answer','select save_aptitude_response($1,$2,0::smallint,false,3)',args);
    await measure('reveal','select reveal_aptitude_answer($1,$2)',args);
    await measure('submit','select submit_aptitude_attempt($1)',args.slice(0,1));
    await measure('history',history);
    if(!i)for(const name of Object.keys(stats))stats[name]=[];
  }
  for(const [name,row] of Object.entries(stats)){
    row.sort((a,b)=>a-b);
    console.log(name,row.length,...[0.5,0.95].map(q=>row[Math.ceil(row.length*q)-1].toFixed(2)));
  }
  console.log((await db.query('explain '+history)).rows.map(r=>r['QUERY PLAN']).join('\n'));
}catch(e){console.error(e.message,e.detail);process.exitCode=1}
finally{await db.close()}
