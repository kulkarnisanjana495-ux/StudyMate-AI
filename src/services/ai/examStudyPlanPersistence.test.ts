import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCommonLastStudyDateKey, getDateKey, getLastStudyDateKey } from '../../lib/examPreparation';

const { fromMock, captured } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  captured: {
    planUpsert: null as Record<string, unknown> | null,
    taskUpsert: [] as Record<string, unknown>[],
    priorTasks: [] as Record<string, unknown>[],
    selects: [] as Array<{ table: string; columns: string }>,
  },
}));

vi.mock('../../lib/supabase', () => ({ supabase: { from: fromMock } }));

import { loadExamStudyPlanTasks, saveExamStudyPlan } from './examStudyPlanPersistence';

describe('exam study-plan Supabase persistence', () => {
  beforeEach(() => {
    captured.planUpsert = null;
    captured.taskUpsert = [];
    captured.selects = [];
    captured.priorTasks = [{
      study_plan_id: 'plan-1', user_id: 'student-1', timetable_id: 'timetable-1', exam_id: 'exam-1',
      subject: 'FAFL', topic: 'Automata', task_description: 'Review automata', task_type: 'Subject Study', priority: 'high',
      difficulty: 'Difficult',
      id: 'exam-1:daily:2026-12-20', completion_status: 'completed', completed_at: '2026-12-20T10:00:00.000Z',
      scheduled_date: '2026-12-20', is_scheduled: true, actual_duration_minutes: 45,
    }, {
      study_plan_id: 'plan-1', user_id: 'student-1', timetable_id: 'timetable-1', exam_id: 'exam-1',
      subject: 'FAFL', topic: 'Automata', task_description: 'Review automata', task_type: 'Subject Study', priority: 'high',
      difficulty: 'Difficult',
      id: 'exam-1:daily:2026-12-19', completion_status: 'missed', completed_at: null,
      scheduled_date: '2026-12-19', is_scheduled: true,
    }, {
      study_plan_id: 'plan-1', user_id: 'student-1', timetable_id: 'timetable-1', exam_id: 'exam-1',
      subject: 'FAFL', topic: 'Automata', task_description: 'Review automata', task_type: 'Subject Study', priority: 'high',
      difficulty: 'Difficult',
      id: 'exam-1:daily:2026-12-27', completion_status: 'pending', completed_at: null,
      scheduled_date: '2026-12-27', is_scheduled: true, actual_duration_minutes: null,
    }];
    const counts = new Map<string, number>();
    fromMock.mockImplementation((table: string) => {
      const call = (counts.get(table) || 0) + 1;
      counts.set(table, call);
      let result: { data: unknown; error: null } = { data: null, error: null };
      let updateValues: Record<string, unknown> | null = null;
      let updateId = '';
      if (table === 'exam_study_plans') {
        result = { data: { id: 'plan-1' }, error: null };
      } else if (table === 'exam_study_tasks') {
        if (call === 1) {
          result = { data: captured.priorTasks, error: null };
        } else if (call >= 3) {
          const currentIds = new Set(captured.taskUpsert.map((row) => row.id));
          result = { data: [
            ...captured.taskUpsert,
            ...captured.priorTasks.filter((row) => !currentIds.has(row.id)),
          ], error: null };
        }
      }

      const query: Record<string, any> = {};
      query.select = (columns: string) => { captured.selects.push({ table, columns }); return query; };
      query.eq = (column: string, value: unknown) => {
        if (column === 'id') updateId = String(value);
        return query;
      };
      query.order = () => query;
      query.update = (values: Record<string, unknown>) => {
        updateValues = values;
        return query;
      };
      query.upsert = (rows: Record<string, unknown> | Record<string, unknown>[]) => {
        if (table === 'exam_study_plans') captured.planUpsert = rows as Record<string, unknown>;
        else captured.taskUpsert = (Array.isArray(rows) ? rows : [rows]) as Record<string, unknown>[];
        return query;
      };
      query.single = async () => result;
      query.maybeSingle = async () => table === 'exam_study_plans' && call === 2
        ? {
          data: {
            id: 'plan-1',
            user_id: 'student-1',
            timetable_id: 'timetable-1',
            ...(captured.planUpsert || {}),
          },
          error: null,
        }
        : updateValues && table === 'exam_study_tasks'
          ? (() => {
            const retired = captured.priorTasks.find((row) => row.id === updateId);
            if (!retired) return { data: null, error: null };
            Object.assign(retired, updateValues);
            return { data: { id: retired.id, is_scheduled: retired.is_scheduled }, error: null };
          })()
          : result;
      query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
      return query;
    });
  });

  it('saves plans without obsolete preferences and preserves task completion history', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00Z'));
    try {
    const exam = {
      id: 'exam-1', subject: 'FAFL', date: '2026-12-28', time: '', venue: '', timetableId: 'timetable-1',
      difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const,
    };
    const partnerExam = {
      ...exam, id: 'exam-2', subject: 'Computer Networks', difficulty: 'Medium' as const,
    };
    const task = {
      id: 'exam-1:daily:2026-12-20', examId: 'exam-1', subject: 'FAFL', topic: 'Automata',
      description: 'Review automata', date: '2026-12-20', priority: 'high' as const,
      difficulty: 'Difficult' as const, status: 'pending' as const, type: 'Subject Study',
      startTime: '16:30', endTime: '17:30', durationMinutes: 60,
    };
    const missedTask = {
      ...task,
      id: 'exam-1:daily:2026-12-19',
      date: '2026-12-19',
      status: 'pending' as const,
    };
    const partnerTasks = [task, missedTask].map((entry) => ({
      ...entry,
      id: entry.id.replace('exam-1', 'exam-2'),
      examId: 'exam-2',
      subject: 'Computer Networks',
      topic: 'Computer Networks',
      difficulty: 'Medium' as const,
    }));

    await expect(saveExamStudyPlan({
      userId: 'student-1', timetableId: 'timetable-1', exams: [exam, partnerExam,
        {...exam,id:'old',subject:'Past',date:'2026-12-18'},
        {...exam,id:'now',subject:'Today',date:'2026-12-19'}], tasks: [task, missedTask, ...partnerTasks],
    })).rejects.toThrow('Cannot save a new planner');
    expect(captured.planUpsert).toBeNull();
    const saved=await saveExamStudyPlan({userId:'student-1',timetableId:'timetable-1',exams:[exam,partnerExam],tasks:[task,missedTask,...partnerTasks]});
    expect(saved).toEqual({ planId: 'plan-1', taskCount: 4 });
    expect(captured.planUpsert).not.toHaveProperty('available_study_hours');
    expect(captured.planUpsert).not.toHaveProperty('preferred_study_time');
    expect(captured.taskUpsert).toHaveLength(4);
    expect(captured.taskUpsert[0].duration_minutes).toBe(60);
    expect(captured.taskUpsert.every((row) => !('department' in row))).toBe(true);
    expect(captured.taskUpsert[0]).not.toHaveProperty('preferred_study_time');
    expect(captured.taskUpsert[0]).toMatchObject({ scheduled_start_time: '16:30', scheduled_end_time: '17:30' });
    expect(captured.taskUpsert[0].completion_status).toBe('completed');
    expect(captured.taskUpsert[0].completed_at).toBe('2026-12-20T10:00:00.000Z');
    expect(captured.taskUpsert[0].actual_duration_minutes).toBe(45);
    expect(captured.taskUpsert[1].completion_status).toBe('missed');
    expect(captured.priorTasks.find((row) => row.id === 'exam-1:daily:2026-12-27'))
      .toMatchObject({ is_scheduled: false, unscheduled_reason: 'superseded_by_regeneration' });

    const loaded = await loadExamStudyPlanTasks('student-1', 'timetable-1');
    expect(loaded).toHaveLength(5);
    expect(captured.selects.filter((query) => query.table === 'exam_study_tasks')
      .every(({ columns }) => !columns.includes('department') && columns !== '*')).toBe(true);
    expect(loaded?.[0]).toMatchObject({
      id: task.id,
      subject: 'FAFL',
      date: '2026-12-20',
      status: 'completed',
      difficulty: 'Difficult',
      scheduled: true,
      startTime: '16:30',
      durationMinutes: 60,
    });
    expect(loaded?.find((loadedTask) => loadedTask.id === missedTask.id)?.status).toBe('missed');
    expect(loaded?.find((loadedTask) => loadedTask.id === 'exam-1:daily:2026-12-27'))
      .toMatchObject({ status: 'pending', scheduled: false, unscheduledReason: 'superseded_by_regeneration' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects active pending sessions on their exam date', async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const examDate = new Date(today);
    examDate.setDate(examDate.getDate() + 10);
    const invalidExamDay = new Date(examDate);

    const exam = {
      id: 'exam-1', subject: 'FAFL', date: getDateKey(examDate), time: '', venue: '', timetableId: 'timetable-1',
      difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const,
    };
    const task = {
      id: `exam-1:daily:${getDateKey(invalidExamDay)}`, examId: 'exam-1', subject: 'FAFL', topic: 'Revision',
      date: getDateKey(invalidExamDay), priority: 'high' as const, status: 'pending' as const,
    };

    expect(task.date > getDateKey(today)).toBe(true);
    expect(task.date > getLastStudyDateKey(exam.date)!).toBe(true);
    await expect(saveExamStudyPlan({
      userId: 'student-1', timetableId: 'timetable-1', exams: [exam], tasks: [task],
    })).rejects.toThrow('Pending scheduled study sessions must fall between today and the day before the first exam.');
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects duplicate task IDs before attempting a Supabase upsert', async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const examDate = new Date(today);
    examDate.setDate(examDate.getDate() + 10);
    const taskDate = new Date(today);
    taskDate.setDate(taskDate.getDate() + 1);
    const exam = {
      id: 'exam-1', subject: 'FAFL', date: getDateKey(examDate), time: '', venue: '', timetableId: 'timetable-1',
      difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const,
    };
    const task = {
      id: 'duplicate-task-id', examId: 'exam-1', subject: 'FAFL', topic: 'Automata',
      date: getDateKey(taskDate), priority: 'high' as const, status: 'pending' as const,
    };

    await expect(saveExamStudyPlan({
      userId: 'student-1', timetableId: 'timetable-1', exams: [exam], tasks: [task, { ...task }],
    })).rejects.toThrow('duplicate task ID');
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects later subjects after the shared cutoff before writing', async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const earliestExamDate = new Date(today);
    earliestExamDate.setDate(earliestExamDate.getDate() + 10);
    const laterExamDate = new Date(today);
    laterExamDate.setDate(laterExamDate.getDate() + 20);
    const taskDate = new Date(laterExamDate);
    taskDate.setDate(taskDate.getDate() - 3);
    const exams = [
      {
        id: 'early-exam', subject: 'Early Subject', date: getDateKey(earliestExamDate),
        venue: '', timetableId: 'timetable-1', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const,
      },
      {
        id: 'late-exam', subject: 'Late Subject', date: getDateKey(laterExamDate),
        venue: '', timetableId: 'timetable-1', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const,
      },
      {
        id: 'late-easy-exam', subject: 'Late Easy Subject', date: getDateKey(laterExamDate),
        venue: '', timetableId: 'timetable-1', difficulty: 'Easy' as const, preparationLevel: 'Intermediate' as const,
      },
    ];
    const tasks = [
      {
      id: `late-exam:daily:${getDateKey(taskDate)}`, examId: 'late-exam', subject: 'Late Subject', topic: 'Topic',
      date: getDateKey(taskDate), priority: 'high' as const, status: 'pending' as const,
      },
      {
        id: `late-easy-exam:daily:${getDateKey(taskDate)}`, examId: 'late-easy-exam', subject: 'Late Easy Subject', topic: 'Topic',
        date: getDateKey(taskDate), priority: 'high' as const, status: 'pending' as const,
      },
    ];

    captured.priorTasks = [];
    expect(tasks[0].date > getCommonLastStudyDateKey(exams)!).toBe(true);
    await expect(saveExamStudyPlan({
      userId: 'student-1', timetableId: 'timetable-1', exams, tasks,
    })).rejects.toThrow('day before the first exam');
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('persists valid sessions after the former fixed date when they fit the exam window', async () => {
    const now = new Date();
    const formerDeadline = new Date(2026, 11, 26);
    const baseline = now > formerDeadline ? now : formerDeadline;
    const examDate = new Date(baseline.getFullYear(), baseline.getMonth(), baseline.getDate() + 40);
    const laterExamDate = new Date(examDate);
    laterExamDate.setDate(laterExamDate.getDate() + 10);
    const taskDate = new Date(examDate);
    taskDate.setDate(taskDate.getDate() - 2);
    const exams = [{
      id: 'exam-1', subject: 'FAFL', date: getDateKey(examDate), venue: '', timetableId: 'timetable-1',
      difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const,
    }, {
      id: 'exam-2', subject: 'Later Subject', date: getDateKey(laterExamDate), venue: '', timetableId: 'timetable-1',
      difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const,
    }];
    captured.priorTasks = [];
    const tasks = ['exam-1', 'exam-2'].map((examId) => ({
      id: `${examId}:daily:${getDateKey(taskDate)}`, examId,
      subject: examId === 'exam-1' ? 'FAFL' : 'Later Subject', topic: 'Revision',
      date: getDateKey(taskDate), priority: 'high' as const, status: 'pending' as const,
      difficulty: examId === 'exam-1' ? 'Difficult' as const : 'Easy' as const,
    }));

    await expect(saveExamStudyPlan({
      userId: 'student-1', timetableId: 'timetable-1', exams, tasks,
    })).resolves.toEqual({ planId: 'plan-1', taskCount: 2 });
    expect(captured.taskUpsert).toHaveLength(2);
    expect(captured.taskUpsert[0].scheduled_date).toBe(getDateKey(taskDate));
    expect(getDateKey(taskDate) < getCommonLastStudyDateKey(exams)!).toBe(true);
    expect(getDateKey(taskDate) <= getCommonLastStudyDateKey(exams)!).toBe(true);
  });
});
