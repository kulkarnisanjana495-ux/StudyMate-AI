import {expect,it,vi,afterEach} from 'vitest';
import {applicableTasks,countdown,manualError,progressOf,recordOutcome} from './plannerActivity';
import {generateLocalFirstStudyPlan} from './studyPlanGenerationFlow';
import {getPlannerWindow} from './studyPlanGenerationPolicy';
import type {Exam,StudyTask} from './examPreparation';

const start='2035-01-01';
const subjects:Exam[]=['Physics','Math','French','History'].map((subject,i)=>({
  subject,id:String(i),venue:'',date:i?'2035-01-18':'2035-01-11',difficulty:'Medium',preparationLevel:'Intermediate'
}));
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers()});

it('calculates progress across history without counting replacements twice',()=>{
  const base:StudyTask={id:'old',date:start,examId:'0',subject:'Physics',topic:'Physics',priority:'low',status:'pending'};
  const rows=applicableTasks([base,{...base,id:'replacement',status:'completed'},
    {...base,id:'retired',date:'2035-01-02',unscheduledReason:'superseded_by_regeneration'},
    {...base,id:'past',date:'2035-01-03'},{...base,id:'today',date:'2035-01-04'}],'2035-01-04');
  expect(progressOf(rows)).toEqual({total:3,completed:1,pending:1,missed:1,percent:33});
  expect(progressOf([]).percent).toBe(0);
});

it('validates required fields, normalized duplicate names and real future exam dates',()=>{
  const row=subjects[0];
  const sameDay={subject:'Today',date:start};
  const past={subject:'Past',date:'2034-12-31'};
  expect(manualError([sameDay],start)).toBe('Your Examinations Start Today');
  expect(manualError([sameDay,past,row],start)).toBe('Examination Period Has Already Started');
  expect(manualError([past],start)).toBe('Examination Dates Have Passed');
  expect(manualError([row],start)).toBe('');
  for(const changes of [{date:'2035-02-30'},{date:'2034-12-31'},{subject:' '},{difficulty:''},{preparationLevel:''}]){
    expect(manualError([{...row,...changes}],start)).toBeTruthy();
  }
  expect(manualError([row,{...row,subject:' PHYSICS '}],start)).toContain('only once');
});

it('uses calendar days across a month boundary',()=>{
  const today='2035-02-28';
  expect(['2035-02-27',today,'2035-03-01','2035-03-02'].map(date=>countdown(date,today)))
    .toEqual(['Exam date passed','Exam today','Exam tomorrow','2 days remaining']);

});

it('reserves coverage and changes integer frequency with preferences, preserving assessments',()=>{
  const counts=(tasks:StudyTask[])=>subjects.map(e=>tasks.filter(t=>t.examId===e.id).length);
  const before=generateLocalFirstStudyPlan(subjects,[],start,start);
  const harder=subjects.map((e,i)=>i?e:{...e,difficulty:'Difficult' as const,preparationLevel:'Beginner' as const});
  const after=generateLocalFirstStudyPlan(harder,[],start,start);
  expect(counts(before.tasks)).toEqual([5,5,5,5]);
  expect(counts(after.tasks)[0]).toBeGreaterThan(5);
  console.log('Measured allocation counts',counts(before.tasks),counts(after.tasks));
  const done={...after.tasks[0],status:'completed' as const,understandingFeedback:'easy' as const};
  const regenerated=generateLocalFirstStudyPlan(harder,[done],start,'2035-01-02');
  expect(regenerated.tasks.find(t=>t.id===done.id)).toMatchObject({understandingFeedback:'easy',status:'completed'});
  expect(regenerated.tasks.some(t=>t.status==='pending' && t.date<'2035-01-02')).toBe(false);
  expect(getPlannerWindow(start,subjects,'2035-01-06')?.mode).toBe('normal');
  expect(generateLocalFirstStudyPlan(subjects,before.tasks,start,'2035-01-07')).toMatchObject({mode:'emergency',tasks:[]});
  const next=generateLocalFirstStudyPlan(subjects,before.tasks,start,'2035-01-11');
  expect(next).toMatchObject({mode:'ended',tasks:[],emergencyMode:false});
  expect(generateLocalFirstStudyPlan(subjects,before.tasks,start,'2035-01-18')).toMatchObject({mode:'ended',tasks:[]});
});

it('rejects future completion before any network activity',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(2034,11,31));
  const network=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('offline'));
  const task=generateLocalFirstStudyPlan(subjects,[],start,start).tasks[0];
  await expect(recordOutcome('student','doc',task,'easy')).rejects.toThrow('unavailable');
  expect(network).not.toHaveBeenCalled();
});
