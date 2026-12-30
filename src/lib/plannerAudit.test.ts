import {extractTimetableRowsFromText} from '../services/ai/timetableRowParser.js';
import {it,expect} from 'vitest';
import {normalizeDateValue,generateSavedPlanner} from '../pages/ExamPreparationPage';
import {getPlannerWindow} from './studyPlanGenerationPolicy';
import {summarizeAssignments} from './studyPlanPdf';
import {eventsFor,defaults,dueEvents,nextReminder} from '../../supabase/functions/_shared/studyReminders';
import type {Exam} from './examPreparation';
const today='2026-12-29';
const offset=(n:number)=>new Date(Date.parse(today)+86400000*n).toISOString().slice(0,10);
const paper=(subject:string,n:number,difficulty:Exam['difficulty']='Medium',preparationLevel:Exam['preparationLevel']='Intermediate'):Exam=>({
  id:subject,subject,date:offset(n),difficulty,preparationLevel,venue:''
});
const exams=[paper('Past',-2),paper('Today',0),paper('Web',10,'Difficult','Beginner'),paper('Math',11),paper('English',12,'Easy','Well Prepared'),paper('Networks',13,'Medium','Beginner')];
const generate=(list:Exam[])=>generateSavedPlanner({uploadDate:offset(-4),exams:list,progress:[]},today);
it('audits eligible dates through the actual generation and summary path',()=>{
  const {tasks}=generate(exams.slice(2));
  const rows=Array.from({length:10},(_,i)=>({date:offset(i),tasks:tasks.filter(t=>t.date===offset(i))}));
  const summary=summarizeAssignments(exams.slice(2),rows);
  console.log('Mixed schedule',JSON.stringify(rows.map(r=>r.tasks.map(t=>t.subject))),JSON.stringify(summary.map(s=>[s.subject,s.count])));
  expect(tasks).toHaveLength(20);
  expect(rows.every(r=>new Set(r.tasks.map(t=>t.subject)).size===2)).toBe(true);
  expect(summary.reduce((n,s)=>n+s.count,0)).toBe(tasks.length);
  expect(summary[0].subject).toBe('Web');
  expect(summary.at(-1)?.subject).toBe('English');
});

it.each([0,1,2,3,4,5,10])('uses %i remaining days after midnight',days=>{
  const list=[paper('First',days)];
  expect(getPlannerWindow(offset(-2),list,today)).toMatchObject({remaining:days,mode:days===0?'ended':days<5?'emergency':'normal'});
  expect(generate(list).tasks.length).toBe(days<5?0:days);
});
it('blocks expired and uncertain dates',()=>{
  expect(generate([exams[0]])).toMatchObject({mode:'ended',tasks:[]});
  expect(eventsFor(today,{...defaults,enabled:true},[exams[0]],[])).toEqual([]);
  for(const raw of ['31/02/2027','2027-02-29','01/02/2027','', '29 Dec'])expect(normalizeDateValue(raw)).toBe('');
  expect(getPlannerWindow(today,[{date:'2027-02-31'}],today)).toBeNull();
});
it('keeps exams today separate from scheduled work and updates reminder times across New Year',()=>{
  const settings={...defaults,enabled:true,examDay:true,morning:'08:00',timezone:'Asia/Kolkata'};
  const {tasks}=generate(exams.slice(2));
  const [first]=eventsFor(today,settings,exams,tasks);
  expect(first.categories).toEqual(['Exam today']);
  expect(first.subjects).toContain('Today');
  expect(first.subjects).not.toContain('Past');
  const changed={...settings,morning:'09:00'};
  for(const date of ['2026-12-31','2027-01-01']){
    const oldTime=new Date(date+'T02:30Z');
    expect(dueEvents(oldTime,settings,exams.slice(2),tasks)[0].key).toBe(date+':morning');
    expect(dueEvents(oldTime,changed,exams.slice(2),tasks)).toEqual([]);
    expect(nextReminder(oldTime,changed,exams.slice(2),tasks)).toEqual(dueEvents(new Date(date+'T03:30Z'),changed,exams.slice(2),tasks)[0]);
    expect(dueEvents(new Date(date+'T13:30Z'),changed,exams.slice(2),tasks)[0].key).toBe(date+':evening');
    expect(dueEvents(new Date(date+'T14:00Z'),{...changed,timezone:'America/New_York'},exams.slice(2),tasks)[0].key).toBe(date+':morning');
  }
});
it('reports uncovered subjects without violating capacity',()=>{
  const list=Array.from({length:12},(_,i)=>paper('Paper '+i,5));
  const plan=generate(list);
  expect(plan.tasks).toHaveLength(10);
  expect(plan.uncoveredExamIds).toHaveLength(2);
});

it('flags ambiguous extracted dates before confirmation',()=>{
  const rows=extractTimetableRowsFromText('Subject | Exam Date\nNetworks | 04/05/2027');
  expect(rows[0]?.confidence.date).toBeLessThan(0.65);
});

it('keeps completed work out of alerts even with a stale pending duplicate',()=>{
  const rows=['pending','completed'].map(status=>({date:today,examId:'Web',status}));
  expect(eventsFor(today,{...defaults,enabled:true},exams.slice(2),rows)).toEqual([]);
});

it('skips preference checks and planning for old and same-day papers even with direct generation',()=>{
  const past={...exams[0],difficulty:undefined,preparationLevel:undefined};
  const current={...exams[1],difficulty:undefined,preparationLevel:undefined};
  for(const list of [[past],[current],[past,current]]){
    expect(generate(list)).toMatchObject({mode:'ended',emergencyMode:false,tasks:[]});
  }
  const mixed=generate([past,current,exams[2]]);
  expect(mixed).toMatchObject({mode:'ended',tasks:[],emergencyMode:false});
});
