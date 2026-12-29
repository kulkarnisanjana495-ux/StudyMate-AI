// @vitest-environment jsdom
import {File as NodeFile} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {saveExamStudyPlan} from '../services/ai/examStudyPlanPersistence';
import {ExamPreparationPage} from './ExamPreparationPage';

import {supabase} from '../lib/supabase';
import * as providers from '../../server/aiProviderService';

vi.mock('../hooks/useAuth',()=>({useAuth:()=>({user:{id:'student'},profile:{name:'Tester'},loading:false})}));
vi.mock('../lib/supabase',()=>({supabase:{from:vi.fn(),rpc:vi.fn(),storage:{from:vi.fn()}},isSupabaseConfigured:()=>true}));
vi.mock('../services/ai/examStudyPlanPersistence',()=>({loadExamStudyPlanTasks:async()=>[],saveExamStudyPlan:vi.fn()}));

const id='786fd9ce-0123-4567-88ab-123456789abc';
const doc={id,user_id:'student',uploaded_at:'2035-01-01',confirmation_status:'confirmed',storage_bucket:'exam-timetables',storage_path:'student/plan.docx',original_filename:'plan.docx'};
const today='2035-01-10';
const task={id:'task',examId:'exam',subject:'Physics',topic:'Physics',date:today,status:'pending' as const,scheduled:true,priority:'medium' as const,difficulty:'Medium' as const,preparationLevel:'Beginner' as const};
const future={...task,id:'future',date:'2035-01-11'};
const exam={id:'exam',timetable_id:id,subject:'Physics',exam_date:'2035-01-15',difficulty:'Medium',preparation_level:'Beginner',study_plan:[task,future]};
let root:Root;
let host:HTMLDivElement;
let fail=false;
const save=vi.fn();
const network=vi.fn();
const button=(name:string)=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent===name)!;
const click=async (element:HTMLElement)=>{await act(async()=>{element.click()})};
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',network);
  vi.spyOn(providers,'callAiWithFailover').mockRejectedValue(Error('offline'));
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date(2035,0,10,12));
  localStorage.clear();
  history.replaceState({studyMatePlanner:{owner:'student',id,view:'study-plan'}},'');
  HTMLDialogElement.prototype.showModal=function(){this.open=true};
  HTMLDialogElement.prototype.close=function(){this.open=false};
  host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);
  fail=false;save.mockClear();
  const row=structuredClone(exam);
  vi.mocked(supabase.from).mockImplementation((name:string)=>{
    const data=name==='exam_timetable_documents'?[doc]:[row];
    let patch:object|undefined;
    return {data,select(columns:string){if(patch && columns==='id, study_plan'){save(patch);Object.assign(row,patch);}return this},eq(){return this},in(){return this},is(){return this},range(){return this},order(){return this},
      update(values:object){patch=values;return this},maybeSingle(this:{single:()=>unknown}){return this.single()},single(){
        if(patch){save(patch); if(fail)return {error:Error('denied')};Object.assign(row,patch);}
        return {data:data[0]};
      }} as never;
  });
});
afterEach(async()=>{
  await act(async()=>root.unmount());host.remove();
  expect(network).not.toHaveBeenCalled();expect(providers.callAiWithFailover).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();
});
const mount=async()=>{await act(async()=>root.render(<ExamPreparationPage/>))};

it('opens the same assessment from the checklist and schedule, cancels, retries and commits once',async()=>{
  await mount();
  expect(host.textContent).toContain("Today's Study");
  expect(host.textContent).toContain('0 of 1');
  expect(host.querySelectorAll('table button').length).toBe(2);
  await click(button('Complete'));
  expect(host.textContent).toContain('Study Completion Assessment');
  expect(button('Confirm Completion').disabled).toBe(true);
  await click(host.querySelectorAll<HTMLInputElement>('input[type=radio]')[0]);
  await click(button('Cancel'));
  expect(save).not.toHaveBeenCalled();
  await click(host.querySelector<HTMLButtonElement>('table button')!);
  await click(host.querySelectorAll<HTMLInputElement>('input[type=radio]')[2]);
  fail=true;
  await click(button('Confirm Completion'));
  expect(host.querySelector('dialog [role=alert]')).toBeTruthy();
  expect(host.textContent).toContain('0 of 1');
  fail=false;
  await act(async()=>{button('Confirm Completion').click();button('Confirm Completion').click()});
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toMatchObject({preparation_level:'Well Prepared',study_plan:[{status:'completed',understandingFeedback:'easy',completedAt:expect.any(String)},future]});
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).toContain('1 of 1');
  expect(host.textContent).toContain('50%');
  expect(host.textContent).toContain('All done for today!');
});

it('switches a saved normal schedule at local midnight and on reload, then ends',async()=>{
  await mount();
  expect(host.textContent).toContain('Preparation Progress');
  await act(async()=>{vi.setSystemTime(new Date(2035,0,11));window.dispatchEvent(new Event('focus'))});
  expect(host.textContent).toContain('Emergency Triage Mode');
  expect(host.textContent).not.toMatch(/Preparation Progress|Today's Study|Subjects to Study/);
  await act(async()=>root.render(null));await mount();
  expect(host.textContent).toContain('4 preparation days');
  await act(async()=>{vi.setSystemTime(new Date(2035,0,15));window.dispatchEvent(new Event('focus'))});
  expect(host.textContent).toContain('Your Examinations Start Today');
  expect(host.textContent).not.toContain('Emergency Triage Mode');
  expect(save).not.toHaveBeenCalled();
});

it.each(['future','today','mixed'])('confirms %s manual rows while saving preferences only for future subjects',async scenario=>{
  history.replaceState({},'');
  vi.stubGlobal('File',NodeFile);
  vi.stubGlobal('crypto',webcrypto);
  let file:File;
  const documentRow:Record<string,unknown>={uploaded_at:today};
  const subjects:Record<string,unknown>[]=[];
  const preferenceWrites:string[]=[];
  const upload=vi.fn(async(path:string,f:File)=>{file=f;return {data:{path}}});
  vi.mocked(supabase.storage.from).mockReturnValue({
    upload,info:async()=>({data:{bucketId:'exam-timetables'}}),download:async()=>({data:file})
  } as never);
  vi.mocked(supabase.from).mockImplementation((name:string)=>{
    const isDoc=name==='exam_timetable_documents';
    let fingerprint=false;
    let subjectId='';
    let changes:object|undefined;
    return {get data(){return isDoc?(documentRow.id?[documentRow]:[]):subjects},
      select(){return this},eq(key:string,value:string){if(key==='id')subjectId=value;if(key==='file_fingerprint')fingerprint=true;return this},
      is(){return this},not(){return this},limit(){return {data:[]}},order(){return this},in(){return this},range(){return this},
      insert(values:object){Object.assign(documentRow,values);return this},
      update(values:object){changes=values;return this},
      single(){return {data:documentRow}},maybeSingle(){
        const result=fingerprint?null:isDoc?documentRow:subjects.find(s=>s.id===subjectId);
        if(changes && result){
          if(!isDoc && 'difficulty' in changes)preferenceWrites.push(subjectId);
          Object.assign(result,changes);
        }
        return {data:result};
      }
    } as never;
  });
  const rpc=vi.fn(async(name:string,args:any)=>{
    documentRow.confirmation_status='confirmed';
    for(const row of args.p_reviewed_rows)subjects.push({...row,user_id:'student',id:'s'+subjects.length,timetable_id:args.p_timetable_id,semester:args.p_semester,study_plan:[]});
    return {data:{saved_ids:subjects.map(s=>s.id)}};
  });
  vi.mocked(supabase.rpc).mockImplementation(rpc as never);
  await mount();
  await click(button('Enter Timetable Manually'));
  await click(button('Add Subject'));
  expect(host.querySelectorAll('article')).toHaveLength(2);
  await click(host.querySelectorAll<HTMLButtonElement>('article button')[1]);
  await click(button('Confirm timetable'));
  expect(host.textContent).toContain('Enter a subject name');
  const change=async(el:HTMLInputElement|HTMLSelectElement,value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
  });
  const fields=host.querySelectorAll<HTMLInputElement>('article input');
  await change(fields[0],'Physics');
  await change(fields[1],'PHY101');
  const firstDate=scenario==='today'?today:scenario==='mixed'?'2035-01-09':'2035-01-14';
  if(scenario==='mixed'){
    await click(button('Add Subject'));
    const more=host.querySelectorAll<HTMLInputElement>('article input');
    await change(more[3],'Math');
    await change(more[5],'2035-01-14');
  }
  await change(fields[2],firstDate);
  if(scenario!=='future'){
    expect(host.textContent).toContain(scenario==='mixed'?'Examination Period Has Already Started':'Your Examinations Start Today');
    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).not.toMatch(/Generate Study Plan|Regenerate|Emergency Triage Mode|Study Reminders/);
    expect(upload).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    return;
  }
  const selects=host.querySelectorAll<HTMLSelectElement>('[role=dialog] select');
  await change(selects[0],selects[0].options[1].value);
  await change(selects[1],'Medium');
  await change(selects[2],'Beginner');
  await click(button('Confirm timetable'));
  await act(async()=>{await vi.waitFor(()=>expect(rpc).toHaveBeenCalled(),{timeout:3000})});
  expect(upload,host.textContent || '').toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('confirm_exam_timetable_owned',expect.objectContaining({
    p_reviewed_rows:expect.arrayContaining([expect.objectContaining({subject:'Physics',subject_code:'PHY101',exam_date:firstDate})])
  }));
  expect(preferenceWrites).toEqual(['s0']);
  expect(host.textContent).toContain('Emergency Triage Mode');
});

it('persists missed work and updates all progress indicators',async()=>{
  await mount();
  await click(button('Missed'));
  expect(save).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('1 missed');
  expect(host.querySelector('table')?.textContent).toContain('Missed');
  expect(host.textContent).toContain('1 pending');
});

it('regenerates once with a newly saved difficulty and preserves completed feedback',async()=>{
  await mount();
  await click(button('Complete'));
  await click(host.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]);
  await click(button('Confirm Completion'));
  await click(button('Change Difficulty'));
  const selection=host.querySelector<HTMLSelectElement>('dialog select')!;
  await act(async()=>{selection.value='Difficult';selection.dispatchEvent(new Event('change',{bubbles:true}))});
  await click(button('Save Changes'));
  expect(host.textContent).toContain('Preferences saved successfully');
  await act(async()=>{button('Regenerate Timetable').click();button('Regenerate Timetable').click()});
  expect(saveExamStudyPlan).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('5 times');
  expect(host.textContent).toContain('20%');
  expect(vi.mocked(saveExamStudyPlan).mock.calls[0][0].tasks).toContainEqual(expect.objectContaining({
    id:'task',status:'completed',understandingFeedback:'some_difficulty'
  }));
});

it('reopens an expired timetable with only the expiry message and no planner or reminder switch',async()=>{
  vi.setSystemTime(new Date(2035,0,16,9));
  await mount();
  expect(host.textContent).toContain('Examination Dates Have Passed');
  expect(host.textContent).not.toContain('Emergency Triage Mode');
  expect(host.querySelector('[role=switch]')).toBeNull();
  expect(host.textContent).toBe('Examination Dates Have Passed.Please upload an upcoming examination timetable.');
  expect(host.querySelector('select')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
it('rolls from normal to triage then revision on refocus',async()=>{
  await mount();
  for(const day of [11,15]){
    vi.setSystemTime(new Date(2035,0,day,0,1));
    await act(async()=>{window.dispatchEvent(new Event('focus'))});
    expect(host.textContent).toContain(day===11?'Emergency Triage Mode':'Your Examinations Start Today');
    expect(host.textContent).not.toContain('Daily Study Checklist');
  }
});

it('updates preference eligibility immediately for manual and edited examination dates',async()=>{
  history.replaceState({},'');
  await mount();
  await click(button('Enter Timetable Manually'));
  const dialog=()=>host.querySelector('[role=dialog]')!;
  const preferences=()=>dialog().querySelectorAll('article select');
  const setDate=async(index:number,date:string)=>act(async()=>{
    const input=dialog().querySelectorAll('input[type=date]')[index];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,date);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(preferences()).toHaveLength(0);
  await setDate(0,'2035-01-16');
  expect(preferences()).toHaveLength(2);
  await click(button('Add Subject'));
  expect(preferences()).toHaveLength(0);
  await setDate(1,'2035-01-17');
  expect(preferences()).toHaveLength(4);
  for(const [first,second,title] of [
    [today,'2035-01-17','Your Examinations Start Today'],
    ['2035-01-09','2035-01-17','Examination Period Has Already Started'],
    ['2035-01-09',today,'Examination Period Has Already Started'],
    ['2035-01-09','2035-01-08','Examination Dates Have Passed']
  ]){
    if(dialog().querySelector('input[type=date]')?.getAttribute('value')!==first)await setDate(0,first);
    else await setDate(1,second);
    expect(dialog().textContent).toContain(title);
    expect(dialog().querySelector('select')).toBeNull();
    expect(dialog().textContent).not.toMatch(/Generate|Difficulty|Preparation Level|Emergency Triage/);
    await click(dialog().querySelector('button')!);
    expect(preferences()).toHaveLength(0);
    expect(button('Confirm timetable')).toBeUndefined();
  }
  expect(save).not.toHaveBeenCalled();
});

it.each([['2035-01-10','Your Examinations Start Today'],['2035-01-09','Examination Period Has Already Started']])(
  'blocks a saved full timetable starting %s even when a later paper would allow five days',
  async (first,title)=>{
    const rows=[exam,{...exam,id:'earlier',subject:'Math',exam_date:first,study_plan:[]}];
    vi.mocked(supabase.from).mockImplementation((name:string)=>{
      const data=name==='exam_timetable_documents'?[doc]:name==='exam_timetable_exams'?rows:[];
      return {data,select(){return this},eq(){return this},is(){return this},in(){return this},range(){return this},order(){return this},
        maybeSingle(){return {data:null}},update:save,upsert:save} as never;
    });
    await mount();
    expect(host.textContent).toContain(title);
    expect(host.textContent).not.toMatch(/Emergency Triage|Generate Study Plan|Regenerate Timetable|Difficulty|Preparation Level|Study Reminders/);
    expect(host.querySelector('select')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

it('reopens an extracted review after refresh, blocks expired dates and never requests analysis',async()=>{
  history.replaceState({},'');
  const pending={...doc,storage_path:'student/'+id+'/exam.pdf',original_filename:'Final TT.pdf',
    confirmation_status:'pending',extraction_status:'extracted',extracted_rows:[{subject:'Math',exam_date:'2035-01-09'}]};
  vi.mocked(supabase.from).mockImplementation((table:string)=>({
    data:table==='exam_timetable_documents'?[pending]:[],
    select(){return this},eq(){return this},is(){return this},in(){return this},range(){return this},order(){return this},
    maybeSingle(){return {data:pending}}
  }) as never);
  await mount();
  await click(host.querySelector('[aria-label="Open Uploaded Timetables"]')!);
  await click(button('Resume review'));
  expect(host.textContent).toContain('Examination Dates Have Passed.');
  expect(host.textContent).not.toMatch(/Difficulty|Emergency Triage|Generate Timetable|Confirm timetable/);
});
