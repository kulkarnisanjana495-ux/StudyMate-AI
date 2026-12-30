import { it, expect } from 'vitest';
import { buildConstraintDrivenStudyPlan } from './studyScheduler';
import type { Exam } from './examPreparation';

const exams = ['Difficult', 'Difficult', 'Medium', 'Easy'].map((difficulty, i) => ({
  id: String(i), subject: 'Subject ' + i, date: '2035-01-07', venue: '', difficulty,
  preparationLevel: ['Beginner', 'Intermediate', 'Intermediate', 'Well Prepared'][i],
} as Exam));
const first = '2035-01-01';
const now = new Date(2035, 0, 1, 5);

it('weights assignment frequencies within the shared preparation window', () => {
  const {tasks,errors} = buildConstraintDrivenStudyPlan(exams, [], first, now);
  expect(errors).toEqual([]);
  const counts = exams.map(e => tasks.filter(t => t.examId === e.id).length);
  expect(counts.reduce((a,b)=>a+b)).toBe(12);
  expect(counts[0]).toBeGreaterThan(counts[3]);
  expect(Math.min(...counts)).toBeGreaterThan(0);
  [12,10,8,4].forEach((score,i) => expect(Math.abs(counts[i]-12*score/34)).toBeLessThan(1));
});

it('produces the same assignments at midnight and late evening', () => {
  const early = buildConstraintDrivenStudyPlan(exams, [], first, new Date(2035,0,1,0));
  const late = buildConstraintDrivenStudyPlan(exams, [], first, new Date(2035,0,1,23,59));
  expect(late).toEqual(early);
  expect(late.tasks.filter(t=>t.date===first)).toHaveLength(2);
});

it('covers 60 equivalent subjects evenly', () => {
  const input = Array.from({length:60}, (_,i) => ({...exams[0], id:String(i), subject:'Course '+i, date:'2035-03-02'}));
  const start = performance.now();
  const result = buildConstraintDrivenStudyPlan(input, [], first, now);
  console.log('Large planner', performance.now()-start, 'ms');
  expect(result.errors).toEqual([]);
  for (const exam of input) expect(result.tasks.filter(t => t.examId === exam.id)).toHaveLength(2);
});

it('maximizes normal coverage and reports the omitted exam when five days cannot fit eleven subjects', () => {
  const input = Array.from({length:11}, (_,i) => ({...exams[0], id:String(i), subject:'Course '+i, date:'2035-01-06'}));
  const result = buildConstraintDrivenStudyPlan(input, [], first, now, true);
  const covered = new Set(result.tasks.map(t=>t.examId));
  expect(covered.size).toBe(10);
  expect(result.uncoveredExamIds).toEqual(input.filter(e=>!covered.has(e.id)).map(e=>e.id));
});

it('groups multiple sittings without duplicating a subject or losing its completion', () => {
  const input = [exams[0],{...exams[0],id:'later',date:'2035-01-12'},exams[2]];
  const history = [{id:'saved',examId:'later',subject:exams[0].subject,date:first,topic:'Review',status:'completed' as const,priority:'high' as const}];
  const result = buildConstraintDrivenStudyPlan(input,history,first);
  expect(result.errors).toEqual([]);
  expect(result.tasks.find(t=>t.id==='saved')?.status).toBe('completed');
  for(const date of new Set(result.tasks.map(t=>t.date))){
    const day=result.tasks.filter(t=>t.date===date);
    expect(new Set(day.map(t=>t.subject)).size).toBe(day.length);
  }
});
