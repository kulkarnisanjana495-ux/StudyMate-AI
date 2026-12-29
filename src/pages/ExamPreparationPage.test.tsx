import { describe, expect, it } from 'vitest';
import { getRenderableSubjectTasks } from './ExamPreparationPage';
import type { Exam, StudyTask } from '../lib/examPreparation';

const task = (id: string, examId: string, subject: string, date: string): StudyTask => ({
  id,
  examId,
  subject,
  topic: subject,
  date,
  priority: 'medium',
  status: 'pending',
  scheduled: true,
});

describe('getRenderableSubjectTasks', () => {
  it('returns only tasks belonging to the given subject records', () => {
    const difficult: Exam = {
      id: 'difficult',
      subject: 'Operating Systems',
      date: '2026-12-22',
      venue: '',
      difficulty: 'Difficult',
      preparationLevel: 'Beginner',
    };
    const medium: Exam = {
      id: 'medium',
      subject: 'Computer Networks',
      date: '2026-12-24',
      venue: '',
      difficulty: 'Medium',
      preparationLevel: 'Beginner',
    };
    const tasks = [
      task('difficult:2026-12-15', 'difficult', 'Operating Systems', '2026-12-15'),
      task('medium:2026-12-15', 'medium', 'Computer Networks', '2026-12-15'),
      task('medium:2026-12-16', 'medium', 'Computer Networks', '2026-12-16'),
    ];

    expect(getRenderableSubjectTasks(tasks, [difficult], '2026-12-15', [difficult, medium]).map((entry) => entry.id))
      .toEqual(['difficult:2026-12-15']);
    expect(getRenderableSubjectTasks(tasks, [medium], '2026-12-15', [difficult, medium]).map((entry) => entry.id))
      .toEqual(['medium:2026-12-15', 'medium:2026-12-16']);
  });
});

import { hasStaleAllocation, mapPersistedExam } from './ExamPreparationPage';
import { buildConstraintDrivenStudyPlan } from '../lib/studyScheduler';

it('renders personalized saved rows through the shared cutoff and invalidates changed preferences', () => {
  const row = { id: 'a', user_id: 'student', subject: 'Algebra', subject_code: null,
    venue: null, semester: null, exam_type: null, timetable_id: 't', created_at: '2035-01-01',
    exam_date: '2035-01-10', difficulty: ' HARD ', preparation_level: 'beginner', study_plan: null };
  const rows = [row, {...row, id: 'b', subject: 'Biology', difficulty: 'Medium', preparation_level: 'Intermediate'}];
  const exams = rows.map(mapPersistedExam);
  const start = '2035-01-01';
  const generate = (inputs: Exam[]) => buildConstraintDrivenStudyPlan(inputs, [], start).tasks;
  const initial = generate(exams);
  const reload = mapPersistedExam(JSON.parse(JSON.stringify({...row, study_plan: initial.filter(t => t.examId === row.id)})));
  expect(reload.difficulty).toBe('Difficult');
  expect(reload.preparationLevel).toBe('Beginner');
  const changed = mapPersistedExam({...row, difficulty:'easy', preparation_level:'Advanced'});
  expect(hasStaleAllocation([changed], reload.savedStudyPlan!)).toBe(true);
  const frequency = (tasks: StudyTask[], exam: Exam) => getRenderableSubjectTasks(tasks, [exam], start).length;
  const after = generate([changed, exams[1]]);
  expect(frequency(reload.savedStudyPlan!, reload)).toBeGreaterThan(frequency(initial, exams[1]));
  expect(frequency(after, changed)).toBeLessThan(frequency(after, exams[1]));
  const staggered = [changed, {...exams[1], date:'2035-01-14'}];
  expect(getRenderableSubjectTasks(generate(staggered), [staggered[1]], start, staggered).at(-1)?.date).toBe('2035-01-09');
});

import { renderToStaticMarkup } from 'react-dom/server';
import { StudySubjectSummary } from './ExamPreparationPage';

it('shows only identity, date and preference badges in the subject summary', () => {
  const markup = renderToStaticMarkup(<StudySubjectSummary exam={{
    id:'a', subject:'Algebra', date:'2026-12-28', venue:'', difficulty:'Medium', preparationLevel:'Intermediate'
  }} />);
  expect(markup.replace(/<[^>]+>/g,'').replace(/\s/g,'')).toBe('AlgebraExamdate:28Dec2026Difficulty:MediumPreparation:Intermediate');
});

it('covers the upload date through the day before the first exam and retains history', () => {
  const exams = [28,29,30].map(day => ({id:String(day), subject:String(day), venue:'', date:'2026-12-'+day,
    difficulty:'Medium' as const, preparationLevel:'Intermediate' as const}));
  const initial = buildConstraintDrivenStudyPlan(exams, [], '2026-12-20');
  expect(initial.errors).toEqual([]);
  expect(new Set(initial.tasks.map(t => t.date)).size).toBe(8);
  expect(initial.tasks.at(-1)?.date).toBe('2026-12-27');
  for (const e of exams) expect(initial.tasks.some(t=>t.examId===e.id)).toBe(true);
  const history = initial.tasks.map((t,i) => i ? t : {...t, status:'completed' as const});
  const regenerated = buildConstraintDrivenStudyPlan(exams, history, '2026-12-26');
  expect(regenerated.tasks.filter(t => t.date < '2026-12-26').map(t=>t.id)).toEqual(history.filter(t=>t.date < '2026-12-26').map(t=>t.id));
  expect(regenerated.tasks.find(t=>t.id===history[0].id)?.status).toBe('completed');
});

import { AllocationSummary, DayAssignments, canChangeAssignment } from './ExamPreparationPage';
import { summarizeAssignments } from '../lib/studyPlanPdf';

it('renders actual counts including zero and never displays legacy time fields', () => {
  const exams: Exam[] = ['Algebra','Biology'].map(subject=>({id:subject,subject,venue:'',date:'2035-05-20',difficulty:'Medium',preparationLevel:'Intermediate'}));
  const rows = ['2035-05-13','2035-05-14'].map(date=>({date,tasks:[{...task(date,'Algebra','Algebra',date),startTime:'17:00',endTime:'18:00',durationMinutes:60}]}));
  const summary = summarizeAssignments(exams, rows);
  expect(summary.map(s=>s.count)).toEqual([2,0]);
  const html=renderToStaticMarkup(<><DayAssignments rows={rows}/><AllocationSummary rows={summary}/></>);
  expect(html).toContain('2 times');
  expect(html).toContain('0 times');
  expect(html).toContain('No available date');
  expect(html).not.toMatch(/17:00|18:00|minutes|priority|\/12/i);
});

it('allows missed status starting on the assignment date',()=>{
  expect(canChangeAssignment('2030-05-01','missed','2030-05-01')).toBe(true);
  expect(canChangeAssignment('2030-05-01','completed','2030-05-01')).toBe(true);
  expect(canChangeAssignment('2030-05-01','missed','2030-05-02')).toBe(true);
});
