import {examPeriod} from './examPeriod.ts';
import {allocateTriageDays} from './triage.ts';
﻿export const defaults = {
  enabled:false,morning:'07:00',evening:'19:00',timezone:'UTC'
};
export type Settings=typeof defaults;
export type Subject={id:string;subject:string;examTime?:string;date:string;difficulty?:string;preparationLevel?:string;completed?:boolean};
export type Assignment={examId:string;date:string;status:string;scheduled?:boolean;unscheduledReason?:string};
export function localClock(now:Date,timezone:string){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
  return {date:parts.year+'-'+parts.month+'-'+parts.day,time:parts.hour+':'+parts.minute};
}
const minutes=(time:string)=>Number(time.slice(0,2))*60+Number(time.slice(3,5));
const distance=(date:string,today:string)=>(Date.parse(date)-Date.parse(today))/86400000;

export type Reminder = {
  date:string; slot:'morning'|'evening'; time:string; key:string;
  categories:string[]; exams:{subject:string;date:string}[]; subjects:string[]; body:string; shortBody:string;
};
const displayDate=(date:string,full=false)=>new Intl.DateTimeFormat('en-GB',{
  timeZone:'UTC',day:'numeric',month:'long',...(full?{weekday:'long',year:'numeric'}:{})
}).format(new Date(date));
export function previewLabels(event:Reminder,timezone:string){
  const wall=Date.parse(event.date+'T'+event.time+':00Z');
  let instant=wall;
  for(let i=0;i<3;i++){
    const local=localClock(new Date(instant),timezone);
    instant+=wall-Date.parse(local.date+'T'+local.time+':00Z');
  }
  const zone=new Intl.DateTimeFormat('en-IN',{timeZone:timezone,timeZoneName:'short'})
    .formatToParts(instant).find(p=>p.type==='timeZoneName')?.value;
  const hour=Number(event.time.slice(0,2));
  return {date:displayDate(event.date,true),time:(hour%12||12)+event.time.slice(2)+(hour<12?' AM ':' PM ')+zone};
}
export function eventsFor(date:string,p:Settings,exams:Subject[],tasks:Assignment[]):Reminder[]{
  if(!p.enabled || !exams.length)return [];
  const period=examPeriod(exams,date);
  if(!period || period.status==='expired')return [];
  const sorted=[...exams].sort((a,b)=>a.date.localeCompare(b.date)||a.subject.localeCompare(b.subject)||a.id.localeCompare(b.id));

  const active=sorted.filter(e=>!e.completed && e.date>=date);
  const future=active.filter(e=>e.date>date);
  const {remaining}=period;
  const on=(days:number)=>active.filter(e=>distance(e.date,date)===days);
  const tomorrow=on(1);
  const current=tasks.filter(t=>t.date===date && t.scheduled!==false && t.unscheduledReason!=='superseded_by_regeneration');
  const assigned=remaining>=5 ? future.filter(e=>current.some(t=>t.examId===e.id && t.status==='pending') &&
    !current.some(t=>t.examId===e.id && t.status==='completed')) : [];
  const events:Reminder[]=[];
  for(const slot of ['morning','evening'] as const){
    const morning=slot==='morning';
    const lines:string[]=[];
    const categories:string[]=[];
    const subjects=new Set<string>();
    const mentioned=new Set<string>();
    const list=(items:Subject[],mode:'time'|'date'|'name')=>items.map(e=>{
      subjects.add(e.subject);
      mentioned.add(e.id);
      return e.subject+(mode==='date'?' (exam on '+displayDate(e.date)+')':mode==='time' && e.examTime?' at '+e.examTime:'');
    }).join(', ');
    if(tomorrow.length)categories.push('Exam tomorrow');
    if(tomorrow.length)lines.push('Focus on '+list(tomorrow,'name')+' for tomorrow\'s '+(tomorrow.length===1?'exam':'exams')+' on '+displayDate(tomorrow[0].date)+'. Revise key concepts today.');
    const today=on(0);
    if(morning && today.length)categories.push('Exam today');
    if(morning && today.length)lines.push('All the best today, '+displayDate(date)+'! '+list(today,'time')+'. Review your key points and go in confidently.');
    if(assigned.length){
      categories.push(morning?'Daily study':'Pending assignments');
      lines.push((morning?'Good morning! Study these subjects today to stay on track: ':'Still pending today: ')+list(assigned,'date')+(morning?'.':'. Complete your remaining preparation this evening.'));
    }
    if(morning && remaining>0 && remaining<5 && active.length){
      categories.push('Emergency Triage');
      const tiers=allocateTriageDays(future.map(e=>({...e,examDate:e.date})),remaining,date);
      lines.push('Only '+remaining+' preparation '+(remaining===1?'day':'days')+' remaining! Start with the least familiar topics in each group.');
      for(const tier of tiers.filter((_,i)=>i===0 || remaining===1)){
        const other=tier.subjects.map(item=>active.find(e=>e.id===item.id)!).filter(e=>!tomorrow.includes(e));
        if(other.length)lines.push(tier.key+' subjects to study today: '+list(other,'date')+'.');
      }
      if(remaining===1)categories.push('Preparation deadline');
      if(remaining===1)lines.push('Today is the final preparation day.');
    }
    const soon=on(3).filter(e=>!mentioned.has(e.id));
    if(morning && soon.length)categories.push('Exam in three days');
    if(morning && soon.length)lines.push('In three days, on '+displayDate(soon[0].date)+', you have '+list(soon,'name')+'. Plan your revision.');
    if(!lines.length)continue;
    const body=lines.join('\n');
    const lead=lines[0].startsWith('Only ') && lines[1]
      ?remaining+(remaining===1?' preparation day left. ':' preparation days left. ')+lines[1]
      :lines[0];
    const shortBody=body.length<=220?body:(lead.length<=170?lead:Array.from(lead).slice(0,165).join('')+'...')+' Open StudyMate for full details.';
    events.push({date,slot,categories,exams:active.filter(e=>mentioned.has(e.id)).map(e=>({subject:e.subject,date:displayDate(e.date,true)})),key:date+':'+slot,time:p[slot],subjects:[...subjects],body,shortBody});
  }
  return events;
}
export function dueEvents(now:Date,p:Settings,exams:Subject[],tasks:Assignment[]){
  const {date,time}=localClock(now,p.timezone);
  return eventsFor(date,p,exams,tasks).filter(e=>{
    const age=minutes(time)-minutes(e.time);
    return age>=0 && age<15 && (e.slot==='evening' || time<p.evening);
  });
}
export function nextReminder(now:Date,p:Settings,exams:Subject[],tasks:Assignment[],delivered:readonly string[]=[]){
  if(!p.enabled || !exams.length)return null;
  const {date,time}=localClock(now,p.timezone);
  const candidates=new Set(tasks.filter(t=>t.status==='pending').map(t=>t.date));
  for(const exam of exams)for(let d=0;d<=4;d++){
    const ms=Date.parse(exam.date);
    if(Number.isFinite(ms))candidates.add(new Date(ms-d*86400000).toISOString().slice(0,10));
  }
  for(const day of [...candidates].filter(d=>d>=date).sort()){
    const event=eventsFor(day,p,exams,tasks).filter(e=>!delivered.includes(e.key) && (day>date || e.time>time)).sort((a,b)=>a.time.localeCompare(b.time))[0];
    if(event)return event;
  }
  return null;
}
export const expiredPush=(status:number)=>status===404 || status===410;
export function allowedEndpoint(endpoint:string){
  try {
    const u=new URL(endpoint);
    return u.protocol==='https:' && !u.port && !u.username && !u.password &&
      /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/.test(u.hostname);
  } catch { return false; }
}
