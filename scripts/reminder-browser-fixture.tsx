import React from 'react';
import {createRoot} from 'react-dom/client';
import {Reminders} from '../src/components/StudyReminders';
import {startReminders} from '../src/lib/reminderScheduler';
import {localClock} from '../supabase/functions/_shared/studyReminders';

const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const clock=(offset:number)=>localClock(new Date(Date.now()+offset*60000),zone);
const timetable=location.search.slice(1);
const exams=[{subject:'Networks',id:'e',date:clock(14400).date}];
const tasks=[{examId:'e',date:clock(0).date,status:'pending'}];
let settings={enabled:true,timezone:zone,morning:clock(1).time,evening:clock(3).time};
const db={
  auth:{getSession:async()=>({data:{session:{user:{id:'user'}}}})},
  from:(name:string)=>({
    select(){return this},eq(){return this},
    upsert(values:any){settings=values.settings;return this},
    get data(){return name==='study_reminder_preferences'?[{timetable_id:timetable,settings}]:
      [{...exams[0],exam_date:exams[0].date,study_plan:tasks}]},
    single(){return {data:{settings}}},
    maybeSingle(){return {data:{settings,uploaded_at:new Date().toISOString(),confirmation_status:'confirmed'}}}
  })
};
Object.assign(window,{db});
const root=createRoot(document.getElementById('root')!);
root.render(<Reminders user="user" timetable={timetable} exams={exams} tasks={tasks}/>);
startReminders('user',db as any);
Object.assign(window,{setup:async()=>{
  const wait=()=>new Promise(resolve=>setTimeout(resolve,150));
  const button=(name:string)=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===name)!;
  if(timetable==='planner'){
    button('Send Test Notification').click();await wait();
    const reg=await navigator.serviceWorker.ready;
    const [test]=await reg.getNotifications({tag:'study-test'});
    if(!test?.title.includes('Test Reminder'))throw Error('No test notification');
    test.close();
  }
  const field=document.querySelector('input[type=time]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,clock(2).time);
  field.dispatchEvent(new Event('input',{bubbles:true}));
  await wait();
  button('Save Reminder Settings').click();await wait();
  if(settings.morning!==clock(2).time)throw Error('Schedule not updated');
  if(timetable!=='planner'){
    history.pushState({},'','/modules/'+timetable);
    root.render(<main>{timetable}</main>);
  }
  return settings;
}});
