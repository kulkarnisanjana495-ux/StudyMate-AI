import { afterEach, expect, it, vi } from 'vitest';
import { fetchUploadedTimetableCards, generateSavedPlanner, readPlannerInputs } from '../pages/ExamPreparationPage';
import { saveConfirmedExamSubjectPreferences } from '../services/ai/examTimetableSubjectService';
import { preferenceDraft } from '../components/PreferenceDialog';
import { allocateTriageDays, allocateEmergencyStudySessions } from '../components/EmergencyModePanel';
import * as providers from '../../server/aiProviderService';
import { supabase } from './supabase';
import * as persistence from '../services/ai/examStudyPlanPersistence';
import type { StudyTask } from './examPreparation';
import { performance } from 'node:perf_hooks';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

it('refreshes saved data and regenerates 100 times offline without inference, extraction or timers', async () => {
  vi.stubEnv('NVIDIA_API_KEY','').stubEnv('GROQ_API_KEY','').stubEnv('GROQ_API_KEY_02','');
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2035,0,1,12));
  const provider = vi.spyOn(providers,'callAiWithFailover').mockRejectedValue(Error('offline'));
  const fetchSpy = vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('offline'));
  const today = '2035-01-01';
  const id = '786fd9ce-0123-4567-88ab-123456789abc';
  const doc = {id, uploaded_at:today, user_id:'student', storage_bucket:'exam-timetables',
    storage_path:'student/file.docx', confirmation_status:'confirmed', original_filename:'file.docx'};
  const subjects = ['Networks','Physics','Calculus','Chemistry','Economics','Biology'].map((subject,i) =>
    ({id:String(i), subject, timetable_id:id, exam_date:'2035-01-22', difficulty:'Medium',
      preparation_level:'Intermediate', study_plan:[] as StudyTask[]}));
  vi.spyOn(supabase,'from').mockImplementation((table:string) => {
    const data = table === 'exam_timetable_documents' ? [doc] : subjects;
    let target = '';
    let patch = {};
    return {select(){return this}, eq(field:string,value:string){if(field==='id')target=value;return this},
      update(values:object){patch=values;return this},
      maybeSingle(){
        const row = subjects.find(s => s.id===target)!;
        Object.assign(row,patch);
        return {data:row};
      }, is(){return this}, in(){return this},
      order(){return this}, single(){return {data:doc}}, range(){return {data}}, data} as never;
  });
  const progress = vi.spyOn(persistence,'loadExamStudyPlanTasks').mockResolvedValue([]);
  expect(await fetchUploadedTimetableCards('student')).toHaveLength(1);
  const refresh = () => readPlannerInputs('student',id);
  const run = async () => generateSavedPlanner(await refresh(),today).tasks;
  const initial = await run();
  expect(initial).toHaveLength(42);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
  let elapsed = 0;
  for(let i=0;i<100;i++) {
    subjects.forEach(row => row.study_plan = initial.filter(t=>t.examId===row.id));
    const inputs = await refresh();
    const start = performance.now();
    const result = generateSavedPlanner(inputs,today);
    elapsed += performance.now()-start;
    expect(result.tasks).toEqual(initial);
  }
  const count = (tasks:StudyTask[]) => tasks.filter(t=>t.examId==='0').length;
  subjects[0].difficulty='Difficult';
  const harder = await run();
  expect(count(harder)).toBeGreaterThan(count(initial));
  subjects[0].preparation_level='Beginner';
  expect(count(await run())).toBeGreaterThan(count(harder));
  progress.mockResolvedValue([{...initial[0],status:'completed'}]);
  expect(await run()).toContainEqual(expect.objectContaining({id:initial[0].id,status:'completed'}));
  doc.uploaded_at='2035-01-18';
  const original = await refresh();
  const draft = preferenceDraft(original.exams);
  draft[0].difficulty='Easy';
  expect(preferenceDraft(original.exams)[0].difficulty).toBe('Difficult');
  expect((await refresh()).exams[0].difficulty).toBe('Difficult');
  for(let i=0; i<100; i++){
    const difficulty = i%2 ? 'Difficult' : 'Easy';
    const preparationLevel = i%2 ? 'Beginner' : 'Well Prepared';
    await saveConfirmedExamSubjectPreferences('student',id,[{id:'0',difficulty,preparationLevel}]);
    const updated = await refresh();
    expect(updated.uploadDate).toBe('2035-01-18');
    expect(updated.progress.some(t => t.status==='completed')).toBe(true);
    expect(generateSavedPlanner(updated,today).emergencyMode).toBe(true);
    const groups = allocateTriageDays(updated.exams.map(e=>({...e,examDate:e.date})),4);
    expect(groups.find(t=>t.key===difficulty)?.subjects[0]).toMatchObject({id:'0',preparationLevel});
  }
  const inputs=await refresh();
  const start=performance.now();
  const plan=generateSavedPlanner(inputs,today);
  allocateEmergencyStudySessions(inputs.exams.map(e=>({...e,examDate:e.date})),4);
  console.log('Measured milliseconds, mean frontend scheduling and validation',elapsed/100,'triage',performance.now()-start);
  expect(plan).toMatchObject({emergencyMode:true,tasks:[]});
  await vi.runAllTimersAsync();
  expect(provider).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});
