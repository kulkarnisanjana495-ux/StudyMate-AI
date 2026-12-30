import {expect,it,vi} from 'vitest';
import {allowedEndpoint,defaults,dueEvents,eventsFor,expiredPush,localClock,nextReminder,previewLabels} from '../../supabase/functions/_shared/studyReminders';
const prefs={...defaults,enabled:true,timezone:'Asia/Kolkata'};
const exams=[{id:'a',subject:'Physics',date:'2035-01-06',difficulty:'Hard'},{id:'b',subject:'Math',date:'2035-01-09'}];
const tasks=[{examId:'a',date:'2035-01-01',status:'pending'},{examId:'b',date:'2035-01-01',status:'completed'}];

const morning=new Date('2035-01-01T01:30:00Z');
const evening=new Date('2035-01-01T13:30:00Z');
it('reads only pending scheduled work and assigns the right exam date to each subject',()=>{
  const pending=tasks.map(t=>({...t,status:'pending'}));
  const [daily]=dueEvents(morning,prefs,exams,pending);
  expect(daily.subjects).toEqual(['Physics','Math']);
  expect(daily.body).toContain('Physics (exam on 6 January)');
  expect(daily.body).toContain('Math (exam on 9 January)');
  expect(dueEvents(evening,prefs,exams,tasks)[0].subjects).toEqual(['Physics']);
  for(const change of [{scheduled:false},{status:'completed'},{status:'missed'},{unscheduledReason:'superseded_by_regeneration'}]){
    expect(eventsFor(tasks[0].date,prefs,exams,[{...tasks[0],...change}])).toEqual([]);
  }
  expect(dueEvents(morning,defaults,exams,tasks)).toEqual([]);
  expect(localClock(morning,'America/New_York').date).toBe('2034-12-31');
});
it('recurs with stable local day and slot keys across retries and regeneration',()=>{
  const work=[...tasks,{...tasks[0],date:'2034-12-31'}];
  const key=(ms:number)=>dueEvents(new Date(+morning+ms),prefs,exams,work)[0]?.key;
  expect(key(-86400000)).toBe('2034-12-31:morning');
  expect(key(0)).toBe('2035-01-01:morning');
  expect(key(60000)).toBe(key(0));
  expect(key(900000)).toBeUndefined();
  expect(nextReminder(morning,prefs,exams,work)).toEqual(dueEvents(evening,prefs,exams,work)[0]);
  expect(dueEvents(evening,prefs,exams,work)[0].key).toBe('2035-01-01:evening');
});
it('combines triage and exam information, drops stale normal work and stops at the deadline',()=>{
  const date='2035-01-03';
  const [focus]=eventsFor(date,prefs,exams,[{...tasks[1],date,status:'pending'}]);
  expect(focus.subjects).toEqual(['Physics']);
  expect(focus.body).toContain('3 preparation days');
  expect(focus.body).toContain('6 January');
  const final=eventsFor('2035-01-05',prefs,exams,[]);
  expect(final[0].body).toContain('final preparation day');
  expect(final[0].subjects).toEqual(['Physics','Math']);
  expect(final[1].subjects).toEqual(['Physics']);
  expect(final[1].body).not.toContain('pending');
  expect(eventsFor('2035-01-06',prefs,exams,[{...tasks[0],date:'2035-01-06'}])[0].subjects).toEqual(['Physics','Math']);
  expect(eventsFor('2035-01-10',prefs,exams,[])).toEqual([]);
});
it('uses the scheduled date for the preview, morning and evening, with no inference requests',()=>{
  const network=vi.spyOn(globalThis,'fetch');
  try{
    const subjects=['Quantitative Aptitude and Professional Skills','Web Technologies'];
    const papers=subjects.map((subject,i)=>({id:String(i),subject,date:'2026-12-24'}));
    const p={...prefs,timezone:'Asia/Calcutta'};
    const next=nextReminder(new Date('2026-12-22T15:00Z'),p,papers,[])!;
    expect(previewLabels(next,p.timezone)).toEqual({date:'Wednesday, 23 December 2026',time:'7:00 AM IST'});
    expect(next.subjects).toEqual(subjects);
    expect(next.body).toContain('tomorrow');
    expect(next.body).toContain('24 December');
    expect(dueEvents(new Date('2026-12-23T01:30Z'),p,papers,[])).toEqual([next]);
    expect(dueEvents(new Date('2026-12-23T13:30Z'),p,papers,[])[0].subjects).toEqual(subjects);
    expect(network).not.toHaveBeenCalled();
  }finally{network.mockRestore()}
});
it('lists all exams today with only known times, even with legacy categories disabled',()=>{
  const today=[{...exams[0],examTime:'09:30'},{...exams[1],date:exams[0].date}];
  const legacy={...prefs,examDay:false,upcoming:false};
  const [event]=eventsFor(exams[0].date,legacy,today,[]);
  expect(event.body).toContain('Physics at 09:30');
  expect(event.body).toContain('Math');
  expect(event.body).not.toContain('Math at');
  expect(event.body).toContain('today');
});
it('restricts push destinations and retires expired subscriptions only',()=>{
  expect(allowedEndpoint('https://fcm.googleapis.com/endpoint')).toBe(true);
  expect(allowedEndpoint('https://fcm.googleapis.com.attacker.test/')).toBe(false);
  expect(allowedEndpoint('http://127.0.0.1')).toBe(false);
  expect([404,410,429,500].map(expiredPush)).toEqual([true,true,false,false]);
});

it('prioritizes beginner work in the assigned difficult group and summarizes long guidance',()=>{
  const papers=['Advanced','Beginner','Intermediate'].map((preparationLevel,i)=>({
    ...exams[0],id:String(i),subject:'Engineering Course '+i,preparationLevel
  }));
  const [event]=eventsFor('2035-01-02',prefs,[...papers,exams[1]],[]);
  expect(event.subjects).toEqual(['Engineering Course 1','Engineering Course 2','Engineering Course 0']);
  expect(event.shortBody).toContain('Engineering Course 1');
  expect(event.shortBody.length).toBeLessThan(event.body.length);
});

it('keeps only automatic exam alerts during a started period and stops after the final paper',()=>{
  const papers=[...exams,{id:'c',date:'2035-01-07',subject:'History'}];
  const legacy={...prefs,daily:false,upcoming:false,examDay:false,triage:false};
  const stale=[{...tasks[0],date:'2035-01-06',examId:'b'}];
  const [morning,evening]=eventsFor('2035-01-06',legacy,papers,stale);
  expect(morning.categories).toEqual(['Exam tomorrow','Exam today','Exam in three days']);
  expect(evening.categories).toEqual(['Exam tomorrow']);
  expect(eventsFor('2035-01-09',legacy,papers,[])[0].subjects).toEqual(['Math']);
  expect(eventsFor('2035-01-10',legacy,papers,[])).toEqual([]);
  expect(nextReminder(new Date('2035-01-10T03:00Z'),legacy,papers,[])).toBeNull();
});

it('skips an already displayed slot if the time is changed later that day',()=>{
  const changed={...prefs,morning:'09:00'};
  expect(nextReminder(morning,changed,exams,tasks,['2035-01-01:morning'])?.slot).toBe('evening');
});
