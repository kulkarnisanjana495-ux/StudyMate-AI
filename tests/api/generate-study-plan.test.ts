import { performance } from 'node:perf_hooks';
﻿import { afterEach, expect, it, vi } from 'vitest';
import handler from '../../api/generate-study-plan';
import * as providers from '../../server/aiProviderService';
import type { StudyTask } from '../../src/lib/examPreparation';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

it.each(['', 'unavailable'])('runs 100 backend regenerations with provider configuration "%s"', async key => {
  vi.stubEnv('NVIDIA_API_KEY', key).stubEnv('GROQ_API_KEY', key).stubEnv('GROQ_API_KEY_02', key);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2035,0,1,12));
  const provider = vi.spyOn(providers, 'callAiWithFailover').mockRejectedValue(Error('offline'));
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('offline'));
  const exams = ['Networks','Physics','Calculus','Chemistry','Economics','Biology'].map((subject,i) =>
    ({id:String(i), subject, date:'2035-01-22', difficulty:'Medium', preparationLevel:'Intermediate'}));
  const run = (tasks: StudyTask[], options = {}, expected = 200) => {
    let result!: { tasks: StudyTask[]; emergencyMode: boolean };
    handler({method:'POST', body:{firstStudyDate:'2035-01-01', exams, tasks, ...options}},
      {status(code) { expect(code).toBe(expected); return {json(data) { result = data as typeof result; }}; }});
    return result;
  };
  const initial = run([]);
  expect(initial.tasks).toHaveLength(42);
  expect(provider).not.toHaveBeenCalled();
  let elapsed = 0;
  let last = initial;
  for (let i=0; i<100; i++) {
    const start = performance.now();
    last = run(last.tasks);
    elapsed += performance.now() - start;
    expect(last.tasks).toEqual(initial.tasks);
  }
  console.log('Mean backend scheduler milliseconds',elapsed/100);
  expect(run([], {uploadDate:'2035-01-18'})).toMatchObject({tasks:[],emergencyMode:true});
  expect(run([], {uploadDate:'2035-01-17'}).tasks).toHaveLength(10);
  for(let remaining=0;remaining<=6;remaining++){
    const result=run(initial.tasks,{today:'2035-01-'+(22-remaining)});
    expect(result.emergencyMode).toBe(remaining>0 && remaining<5);
    expect(result.tasks.length===0).toBe(remaining<5);
  }
  for (const mode of ['evaluate','improve']) run([], {mode}, 400);
  await vi.runAllTimersAsync();
  expect(provider).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
});
