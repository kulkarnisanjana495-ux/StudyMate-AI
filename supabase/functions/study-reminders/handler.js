import {examPeriod} from '../_shared/examPeriod.ts';
import {reminderSnapshot,savedAssignments} from '../_shared/reminderSnapshot.js';
﻿import {createClient} from 'npm:@supabase/supabase-js@2.117.2';
import webpush from 'npm:web-push@3.6.7';
import {allowedEndpoint, localClock, dueEvents, expiredPush} from '../_shared/studyReminders.ts';

const secret = name => {
  const value=Deno.env.get(name);
  if(!value)throw Error('Missing server configuration: '+name);
  return value;
};
function checked(result){
  if(result.error)throw Error('Database operation failed: '+result.error.code);
  return result.data;
}
async function deliver(db,row,vapidDetails,attempt=0) {
  const {user_id:u,timetable_id:t,device_id:d,endpoint,keys,settings}=row;
  if(!allowedEndpoint(endpoint))return 0;
  const now=new Date();
  const {date,time}=localClock(now,settings.timezone);
  // The SQL candidate window includes older slots. Start and retry only in the configured minute.
  if(time!==settings.morning && time!==settings.evening)return 0;
  const current=checked(await db.from('study_reminder_preferences').select('settings')
    .eq('user_id',u).eq('timetable_id',t).maybeSingle())?.settings;
  if(!current?.enabled || current.timezone!==settings.timezone ||
    current.morning!==settings.morning || current.evening!==settings.evening)return 0;
  // The due-device RPC already carries the saved plan but omits exam times.
  const exams=row.exams || [];
  const snapshot=attempt || exams.some(e=>e.date===date)
    ? await reminderSnapshot(db,u,t)
    : {exams,tasks:savedAssignments(exams)};
  const due=dueEvents(now,settings,snapshot.exams,snapshot.tasks);
  if(!due.length)return 0;
  // Timetables first uploaded during the exam period cannot start alerts.
  const document=checked(await db.from('exam_timetable_documents').select('uploaded_at,deletion_requested_at,storage_delete_completed_at')
    .eq('user_id',u).eq('id',t).maybeSingle());
  if(!document?.uploaded_at || document.deletion_requested_at || document.storage_delete_completed_at || examPeriod(snapshot.exams,localClock(new Date(document.uploaded_at),settings.timezone).date)?.status!=='open')return 0;
  const batch=[];
  for(const event of due){
    if(checked(await db.rpc('claim_study_event',{u,t,d,k:event.key,device_endpoint:endpoint})))batch.push(event);
  }
  if(!batch.length)return 0;
  const expires=now.getTime()-now.getTime()%60000+60000;
  let state='failed';
  try {
    const tag='study-'+t+'-'+batch.map(e=>e.key).join('-');
    const payload=JSON.stringify({device:d,timetable:t,tag,expires,
      body:batch[0].shortBody,reminderKey:batch[0].key});
    const req=webpush.generateRequestDetails({endpoint,keys},payload,{TTL:Math.max(0,Math.floor((expires-Date.now())/1000)),vapidDetails});
    const response=await fetch(req.endpoint,{method:'POST',headers:req.headers,body:req.body,
      redirect:'error',signal:AbortSignal.timeout(10000)});
    await response.body?.cancel();
    if(response.ok)state='accepted';
    else if(expiredPush(response.status)){
      state='expired';
      checked(await db.from('study_push_devices').update({active:false}).eq('user_id',u).eq('id',d).eq('endpoint',endpoint));
    }else if(response.status===429 || response.status>=500)state='retry';
  }catch{state='retry'}
  checked(await db.from('study_reminder_history').update({state})
    .eq('user_id',u).eq('device_id',d).eq('timetable_id',t).in('event_key',batch.map(e=>e.key)));
  const delay=attempt===0 ? 2000 : 5000;
  if(state==='retry' && attempt<2 && Date.now()+delay<expires){
    await new Promise(resolve=>setTimeout(resolve,delay));
    if(Date.now()<expires)return deliver(db,row,vapidDetails,attempt+1);
  }
  return Number(state==='accepted');
}

Deno.serve(async request=>{
  if(request.method!=='POST' || !Deno.env.get('STUDY_CRON_SECRET') ||
    request.headers.get('x-study-cron')!==Deno.env.get('STUDY_CRON_SECRET'))return new Response(null,{status:403});
  try {
    const db=createClient(secret('SUPABASE_URL'),secret('SUPABASE_SERVICE_ROLE_KEY'),{
      auth:{persistSession:false,autoRefreshToken:false}
    });
    const vapidDetails={subject:secret('STUDY_VAPID_SUBJECT'),publicKey:secret('STUDY_VAPID_PUBLIC_KEY'),privateKey:secret('STUDY_VAPID_PRIVATE_KEY')};
    let accepted=0,errors=0;
    for(let offset=0;;offset+=100){
      const rows=checked(await db.rpc('due_study_devices').range(offset,offset+99));
      for(let i=0;i<rows.length;i+=10){
        const results=await Promise.allSettled(rows.slice(i,i+10).map(row=>deliver(db,row,vapidDetails)));
        for(const result of results)if(result.status==='fulfilled')accepted+=result.value;else errors++;
      }
      if(rows.length<100)break;
    }
    return Response.json({accepted,errors},{status:errors?500:200});
  }catch{return Response.json({error:'Check database and Edge Function secrets.'},{status:500})}
});
