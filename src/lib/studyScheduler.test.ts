import { describe, expect, it } from 'vitest';
import { allocateStudySessionTimes, getDailySubjectLimit, getPriorityAllocationStats, getPriorityAllocationTargets, getDuplicateStudyPlanTaskIdDiagnostics, getInvalidStudyPlanDateDiagnostics, reconcileScheduledStudyPlan, timeIntervalsOverlap, validateDailyDifficultyPairing, validateDailySubjectLimit, validateDifficultyAllocationPriority, validateSavedStudyPlan, validateScheduledSessionTimes, validateStudyPlanSchedule } from './studyScheduler';
import { getStudyPlanPriorityRank } from './examPreparation';
import type { StudyTask } from './examPreparation';

const sampleTask = (id: string, date = '2026-12-07'): StudyTask => ({
  id,
  examId: id,
  subject: id,
  topic: 'Core topic',
  date,
  priority: 'high',
  status: 'pending',
});

describe('study-session time allocation', () => {
  it('uses the balanced nine-combination difficulty and expertise priority order', () => {
    const ordered = [
      ['Difficult', 'Beginner'], ['Difficult', 'Intermediate'], ['Difficult', 'Well Prepared'],
      ['Medium', 'Beginner'], ['Medium', 'Intermediate'], ['Medium', 'Well Prepared'],
      ['Easy', 'Beginner'], ['Easy', 'Intermediate'], ['Easy', 'Well Prepared'],
    ] as const;
    const ranks = ordered.map(([difficulty, preparation]) => getStudyPlanPriorityRank(difficulty, preparation));
    expect(ranks).toEqual([12, 10, 8, 10, 8, 6, 8, 6, 4]);
  });

  it('allocates higher target frequencies to comparable higher-ranked exams', () => {
    const exams = [
      { id: 'db', subject: 'Difficult beginner', date: '2027-01-15', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'mi', subject: 'Medium intermediate', date: '2027-01-15', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
      { id: 'ea', subject: 'Easy advanced', date: '2027-01-15', venue: '', difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const },
    ];
    const targets = new Map(getPriorityAllocationTargets(exams, '2027-01-01').map((target) => [target.examId, target]));
    expect(targets.get('db')!.targetPreparationDays).toBeGreaterThan(targets.get('mi')!.targetPreparationDays);
    expect(targets.get('mi')!.targetPreparationDays).toBeGreaterThan(targets.get('ea')!.targetPreparationDays);
    const tasks = [
      { ...sampleTask('db-a', '2027-01-02'), examId: 'db', durationMinutes: 60 },
      { ...sampleTask('db-b', '2027-01-03'), examId: 'db', durationMinutes: 75 },
      { ...sampleTask('mi-a', '2027-01-02'), examId: 'mi', durationMinutes: 45 },
      { ...sampleTask('ea-a', '2027-01-02'), examId: 'ea', durationMinutes: 30 },
    ];
    expect(getPriorityAllocationStats(tasks, exams, '2027-01-01').find((stat) => stat.examId === 'db')).toMatchObject({ preparationDays: 2, totalStudyMinutes: 135, averageMinutesPerPreparationDay: 67.5 });
  });

  it('preserves AI-provided task durations during time allocation', () => {
    const input = [{ ...sampleTask('duration'), durationMinutes: 75, difficulty: 'Difficult' as const }];
    expect(allocateStudySessionTimes(input, new Date(2026, 11, 7, 5, 0))[0].durationMinutes).toBe(75);
  });
  it('allocates distinct sessions with a break during the normal study window', () => {
    const tasks = [sampleTask('Networks'), sampleTask('Physics')];
    const allocated = allocateStudySessionTimes(tasks, new Date(2026, 11, 7, 5, 0));

    expect(allocated.map((task) => [task.startTime, task.endTime])).toEqual([
      ['06:00', '07:00'],
      ['07:30', '08:30'],
    ]);
    expect(validateScheduledSessionTimes(allocated)).toEqual([]);
    expect(timeIntervalsOverlap(360, 420, 450, 510)).toBe(false);
  });

  it('respects the current time when allocating sessions for today', () => {
    const allocated = allocateStudySessionTimes([sampleTask('FAFL')], new Date(2026, 11, 7, 17, 30));
    expect(allocated[0]).toMatchObject({ startTime: '18:00', endTime: '19:00', scheduled: true });
  });

  it('keeps the December 14 two-subject pair atomic when only one session fits', () => {
    const pair = [
      { ...sampleTask('difficult', '2026-12-14'), examId: 'difficult', subject: 'Difficult subject', difficulty: 'Difficult' as const },
      { ...sampleTask('medium', '2026-12-14'), examId: 'medium', subject: 'Medium subject', difficulty: 'Medium' as const },
    ];
    const allocated = allocateStudySessionTimes(pair, new Date(2026, 11, 14, 20, 30));

    expect(allocated.every((task) => task.scheduled === false)).toBe(true);
    expect(allocated.every((task) => task.unscheduledReason?.includes('complete two-subject pair'))).toBe(true);
    expect(validateDailySubjectLimit(allocated)).toEqual([]);
    expect(validateScheduledSessionTimes(allocated)).toEqual([]);
  });

  it('leaves sessions unscheduled when no normal study time remains', () => {
    const allocated = allocateStudySessionTimes([sampleTask('Late')], new Date(2026, 11, 7, 22, 0));
    expect(allocated[0]).toMatchObject({
      scheduled: false,
      unscheduledReason: 'No available study time window fits this session.',
    });
  });

  it('does not overlap a completed session and keeps its time and status', () => {
    const completed = {
      ...sampleTask('Completed'),
      status: 'completed' as const,
      startTime: '06:00',
      endTime: '07:00',
      durationMinutes: 60,
    };
    const pending = sampleTask('Pending');
    const allocated = allocateStudySessionTimes([completed, pending], new Date(2026, 11, 7, 5, 0));

    expect(allocated[0]).toMatchObject({ status: 'completed', startTime: '06:00', endTime: '07:00' });
    expect(allocated[1]).toMatchObject({ startTime: '07:30', endTime: '08:30' });
  });

  it('uses the internal two-hour daily default without preference inputs', () => {
    const tasks = ['Networks', 'Physics', 'Chemistry'].map((subject) => sampleTask(subject));
    const allocated = allocateStudySessionTimes(tasks, new Date(2026, 11, 7, 5, 0));
    const scheduled = allocated.filter((task) => task.scheduled !== false);

    expect(scheduled.reduce((total, task) => total + (task.durationMinutes || 0), 0)).toBe(120);
    expect(allocated.filter((task) => task.scheduled === false)).toHaveLength(1);
    expect(validateDailySubjectLimit(allocated)).toEqual([]);
  });

  it('reports overlapping or malformed persisted session times', () => {
    const invalid = [
      { ...sampleTask('first'), startTime: '06:00', endTime: '07:00', durationMinutes: 60 },
      { ...sampleTask('second'), startTime: '06:30', endTime: '07:30', durationMinutes: 60 },
    ];
    expect(validateScheduledSessionTimes(invalid)).toContain('Sessions first and second overlap or lack a 30-minute break.');
    expect(validateScheduledSessionTimes([{ ...sampleTask('bad'), startTime: '25:00', endTime: '26:00', durationMinutes: 60 }]))
      .toContain('Session bad has an invalid start, end, or duration.');
  });

  it('rejects schedules with more than two distinct subjects on a date', () => {
    const tasks = ['One', 'Two', 'Three'].map((subject, index) => ({
      ...sampleTask(`subject-${index}`),
      subject,
      startTime: `${String(6 + index * 2).padStart(2, '0')}:00`,
      endTime: `${String(7 + index * 2).padStart(2, '0')}:00`,
      durationMinutes: 60,
    }));
    expect(validateScheduledSessionTimes(tasks)).toContain('Date 2026-12-07 has more than 2 distinct subjects.');
  });

  it('counts distinct examination IDs globally and rejects duplicate subject names under different IDs', () => {
    const exams = [
      { id: 'd1', subject: 'Networks', date: '2026-12-15', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'd2', subject: ' networks ', date: '2026-12-15', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Intermediate' as const },
      { id: 'm1', subject: 'Mathematics', date: '2026-12-15', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
    ];
    const tasks = [
      { ...sampleTask('d1-task', '2026-12-08'), examId: 'd1', subject: 'Networks', difficulty: 'Difficult' as const },
      { ...sampleTask('d2-task', '2026-12-08'), examId: 'd2', subject: ' networks ', difficulty: 'Difficult' as const },
      { ...sampleTask('m1-task', '2026-12-08'), examId: 'm1', subject: 'Mathematics', difficulty: 'Medium' as const },
    ];

    expect(validateDailySubjectLimit(tasks, '2026-12-08', exams)).toEqual([]);
    expect(validateDailyDifficultyPairing(tasks, exams, '2026-12-08')).toContain(
      'Date 2026-12-08 contains the same subject under multiple examination IDs: networks.',
    );
    expect(getInvalidStudyPlanDateDiagnostics(tasks)[0]).toMatchObject({ distinctSubjectCount: 3, duplicateSubjectKeys: ['networks'] });
  });

  it('counts completed and missed subjects toward the daily limit but ignores unscheduled history', () => {
    const tasks = [
      { ...sampleTask('one'), status: 'completed' as const },
      { ...sampleTask('two'), status: 'missed' as const },
      { ...sampleTask('three'), scheduled: false },
    ];
    expect(validateDailySubjectLimit(tasks)).toEqual([]);
    expect(validateDailySubjectLimit([
      ...tasks.slice(0, 2),
      { ...sampleTask('three'), status: 'completed' as const },
    ])).toContain('Date 2026-12-07 has more than 2 distinct subjects.');
  });

  it('enforces daily caps and duplicate checks without requiring exact difficulty pairs', () => {
    const exams = [
      { id: 'd1', subject: 'Difficult 1', date: '2026-12-15', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Intermediate' as const },
      { id: 'd2', subject: 'Difficult 2', date: '2026-12-15', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Intermediate' as const },
      { id: 'm1', subject: 'Medium 1', date: '2026-12-15', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
      { id: 'm2', subject: 'Medium 2', date: '2026-12-15', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
    ];
    const tasks = [
      { ...sampleTask('d1', '2026-12-08'), examId: 'd1', difficulty: 'Difficult' as const },
      { ...sampleTask('m1', '2026-12-08'), examId: 'm1', difficulty: 'Medium' as const },
      { ...sampleTask('d2', '2026-12-09'), examId: 'd2', difficulty: 'Difficult' as const },
      { ...sampleTask('m2', '2026-12-09'), examId: 'm2', difficulty: 'Medium' as const },
    ];
    expect(validateDailySubjectLimit(tasks)).toEqual([]);
    expect(validateStudyPlanSchedule(tasks, exams, '2026-12-08')).toEqual([]);
    expect(validateDailySubjectLimit([
      ...tasks,
      { ...sampleTask('third', '2026-12-08'), examId: 'd2' },
    ])).toContain('Date 2026-12-08 has more than 2 distinct subjects.');
    expect(validateStudyPlanSchedule([
      { ...sampleTask('single-hard', '2026-12-08'), examId: 'd1', difficulty: 'Difficult' as const },
      { ...sampleTask('second-hard', '2026-12-08'), examId: 'd2', difficulty: 'Difficult' as const },
    ], exams, '2026-12-08')).toEqual([]);
    expect(validateDailyDifficultyPairing([
      tasks[0],
      tasks[1],
      { ...tasks[0], id: 'd1-duplicate-session' },
    ], exams, '2026-12-08')).toContain(
      'Date 2026-12-08 contains duplicate scheduled entries for d1.',
    );
  });

  it('rejects an invalid saved date group before it can be displayed as a study plan', () => {
    const exams = [
      { id: 'difficult', subject: 'Difficult Subject', date: '2026-12-12', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'medium', subject: 'Medium Subject', date: '2026-12-12', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Beginner' as const },
      { id: 'easy', subject: 'Easy Subject', date: '2026-12-12', venue: '', difficulty: 'Easy' as const, preparationLevel: 'Intermediate' as const },
    ];
    const validPair = [
      { ...sampleTask('difficult-task', '2026-12-08'), examId: 'difficult', difficulty: 'Difficult' as const },
      { ...sampleTask('medium-task', '2026-12-08'), examId: 'medium', difficulty: 'Medium' as const },
    ];
    const examsWithFourth = [
      ...exams,
      { id: 'easy-2', subject: 'Easy Subject Two', date: '2026-12-12', venue: '', difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const },
    ];
    const invalidTriple = [
      ...validPair,
      { ...sampleTask('easy-task', '2026-12-08'), examId: 'easy', difficulty: 'Easy' as const },
    ];
    const invalidQuad = [
      ...invalidTriple,
      { ...sampleTask('easy-2-task', '2026-12-08'), examId: 'easy-2', difficulty: 'Easy' as const },
    ];

    expect(validateSavedStudyPlan(validPair, examsWithFourth)).toEqual([]);
    expect(validateSavedStudyPlan(invalidTriple, examsWithFourth)).toContain('Date 2026-12-08 has more than 2 distinct subjects.');
    expect(validateSavedStudyPlan(invalidQuad, examsWithFourth)).toContain(
      'Date 2026-12-08 has more than 2 distinct subjects.',
    );
  });

  it.each([
    [4, 2], [5, 2], [6, 2],
  ])('uses the correct subject limit for an inclusive %i-day emergency window', (days, expectedLimit) => {
    const start = '2026-12-01';
    const examDate = new Date(Date.parse(`${start}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
    const exams = Array.from({ length: 4 }, (_, index) => ({
      id: `exam-${index}`, subject: `Subject ${index}`, date: examDate, venue: '',
      difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const,
    }));
    expect(getDailySubjectLimit(exams, start)).toBe(expectedLimit);
    const tasks = exams.slice(0, 3).map((exam) => ({
      ...sampleTask(exam.id, start), examId: exam.id, subject: exam.subject,
    }));
    expect(validateDailySubjectLimit(tasks, start, exams).length > 0).toBe(expectedLimit === 2);
    expect(validateDailySubjectLimit(tasks.slice(0, 2), start, exams)).toEqual([]);
  });

  it('enforces the daily duration cap in emergency and normal modes', () => {
    for (const days of [4, 6]) {
      const start = '2026-12-01';
      const examDate = new Date(Date.parse(`${start}T00:00:00Z`) + (days + 1) * 86400000).toISOString().slice(0, 10);
      const exams = [0, 1, 2].map((index) => ({ id: `e${index}`, subject: `S${index}`, date: examDate, venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const }));
      const tasks = exams.slice(0, days <= 5 ? 3 : 2).map((exam) => ({ ...sampleTask(exam.id, start), examId: exam.id, subject: exam.subject, durationMinutes: 90 }));
      expect(validateScheduledSessionTimes(tasks, start, exams).some((error) => error.includes('daily study-duration limit'))).toBe(true);
    }
  });

  it('diagnoses and reconciles the Dec 10 triple while retaining progress and the two-subject cap', () => {
    const exams = [
      { id: 'exam-d', subject: 'Difficult Subject', date: '2026-12-23', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'exam-m', subject: 'Medium Subject', date: '2026-12-23', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
      { id: 'exam-e', subject: 'Easy Subject', date: '2026-12-23', venue: '', difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const },
    ];
    const invalidDay = [
      { ...sampleTask('difficult-dec10', '2026-12-10'), examId: 'exam-d', subject: 'Difficult Subject', status: 'completed' as const, difficulty: 'Difficult' as const },
      { ...sampleTask('medium-dec10', '2026-12-10'), examId: 'exam-m', subject: 'Medium Subject', status: 'pending' as const, difficulty: 'Medium' as const },
      { ...sampleTask('easy-dec10', '2026-12-10'), examId: 'exam-e', subject: 'Easy Subject', status: 'missed' as const, difficulty: 'Easy' as const },
    ];

    expect(getInvalidStudyPlanDateDiagnostics(invalidDay)).toEqual([{
      date: '2026-12-10',
      distinctSubjectCount: 3,
      duplicateSubjectKeys: [],
      sessions: invalidDay.map((task) => ({
        subject: task.subject,
        examId: task.examId,
        taskId: task.id,
        date: task.date,
        status: task.status,
        scheduled: true,
      })),
    }]);

    const result = reconcileScheduledStudyPlan(invalidDay, exams, '2026-12-10');
    expect(result.tasks.filter((task) => task.scheduled !== false).map((task) => task.subject).sort())
      .toEqual(['Difficult Subject', 'Medium Subject']);
    expect(result.tasks.find((task) => task.id === 'easy-dec10')).toMatchObject({
      status: 'missed', scheduled: false, unscheduledReason: 'daily_subject_limit_reconciled',
    });
    expect(validateDailySubjectLimit(result.tasks)).toEqual([]);
    expect(validateSavedStudyPlan(result.tasks, exams)).toEqual([]);
  });

  it('reconciles two Difficult records to the higher-priority Difficult plus the Medium/Easy pair', () => {
    const exams = [
      { id: 'difficult-beginner', subject: 'Difficult Beginner', date: '2026-12-23', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'difficult-advanced', subject: 'Difficult Advanced', date: '2026-12-23', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Well Prepared' as const },
      { id: 'medium', subject: 'Medium Subject', date: '2026-12-23', venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
    ];
    const triple = [
      { ...sampleTask('difficult-beginner-task', '2026-12-10'), examId: 'difficult-beginner', subject: 'Difficult Beginner', status: 'completed' as const, difficulty: 'Difficult' as const },
      { ...sampleTask('difficult-advanced-task', '2026-12-10'), examId: 'difficult-advanced', subject: 'Difficult Advanced', status: 'pending' as const, difficulty: 'Difficult' as const },
      { ...sampleTask('medium-task', '2026-12-10'), examId: 'medium', subject: 'Medium Subject', status: 'pending' as const, difficulty: 'Medium' as const },
    ];

    const reconciled = reconcileScheduledStudyPlan(triple, exams, '2026-12-10');
    expect(reconciled.tasks.filter((task) => task.scheduled !== false).map((task) => task.subject).sort())
      .toEqual(['Difficult Advanced', 'Difficult Beginner']);
    expect(reconciled.tasks.find((task) => task.id === 'difficult-beginner-task')?.status).toBe('completed');
    expect(reconciled.tasks.find((task) => task.id === 'difficult-advanced-task'))
      .toMatchObject({ status: 'pending' });
    expect(validateSavedStudyPlan(reconciled.tasks, exams)).toEqual([]);
  });

  it('marks stale historical rows unscheduled and deduplicates the same subject saved under multiple exam IDs', () => {
    const exams = [
      { id: 'exam-a', subject: 'Same Subject', date: '2026-12-23', venue: '', difficulty: 'Difficult' as const },
      { id: 'exam-b', subject: ' same subject ', date: '2026-12-24', venue: '', difficulty: 'Medium' as const },
      { id: 'exam-c', subject: 'Other Subject', date: '2026-12-23', venue: '', difficulty: 'Medium' as const },
    ];
    const stale = { ...sampleTask('old-pending', '2026-12-10'), examId: 'exam-a', subject: 'Same Subject' };
    const duplicateSubjectRows = [
      { ...sampleTask('same-a', '2026-12-15'), examId: 'exam-a', subject: 'Same Subject', status: 'completed' as const },
      { ...sampleTask('same-b', '2026-12-15'), examId: 'exam-b', subject: ' same subject ', status: 'pending' as const },
      { ...sampleTask('other', '2026-12-15'), examId: 'exam-c', subject: 'Other Subject', status: 'missed' as const },
    ];

    const historical = reconcileScheduledStudyPlan([stale], exams, '2026-12-14');
    expect(historical.tasks[0]).toMatchObject({ status: 'pending', scheduled: false });
    const current = reconcileScheduledStudyPlan(duplicateSubjectRows, exams, '2026-12-14');
    expect(current.tasks.filter((task) => task.scheduled !== false)).toHaveLength(2);
    expect(current.tasks.find((task) => task.id === 'same-a')?.status).toBe('completed');
    expect(current.tasks.find((task) => task.id === 'same-b')?.status).toBe('pending');
    expect(validateDailySubjectLimit(current.tasks)).toEqual([]);
    expect(validateSavedStudyPlan(current.tasks, exams)).toEqual([]);

    expect(getDuplicateStudyPlanTaskIdDiagnostics([
      { ...sampleTask('collision', '2026-12-16'), examId: 'exam-a', subject: 'Same Subject' },
      { ...sampleTask('collision', '2026-12-17'), examId: 'exam-b', subject: 'Same Subject' },
    ])).toEqual([{
      taskId: 'collision',
      sessions: [
        { subject: 'Same Subject', examId: 'exam-a', taskId: 'collision', date: '2026-12-16', status: 'pending', scheduled: true },
        { subject: 'Same Subject', examId: 'exam-b', taskId: 'collision', date: '2026-12-17', status: 'pending', scheduled: true },
      ],
    }]);
  });

  it('rejects a Medium or Easy subject allocated more dates than a comparable higher difficulty', () => {
    const exams = [
      { id: 'd1', subject: 'Difficult A', date: '2027-01-20', venue: '', difficulty: 'Difficult' as const },
      { id: 'd2', subject: 'Difficult B', date: '2027-01-20', venue: '', difficulty: 'Difficult' as const },
      { id: 'm1', subject: 'DDCO', date: '2027-01-20', venue: '', difficulty: 'Medium' as const },
      { id: 'm2', subject: 'Medium B', date: '2027-01-20', venue: '', difficulty: 'Medium' as const },
      { id: 'e1', subject: 'Easy A', date: '2027-01-20', venue: '', difficulty: 'Easy' as const },
    ];
    const tasks = [
      ...Array.from({ length: 4 }, (_, index) => ({ ...sampleTask(`d1-${index}`, `2027-01-${String(index + 1).padStart(2, '0')}`), examId: 'd1', subject: 'Difficult A' })),
      ...Array.from({ length: 4 }, (_, index) => ({ ...sampleTask(`d2-${index}`, `2027-01-${String(index + 1).padStart(2, '0')}`), examId: 'd2', subject: 'Difficult B' })),
      ...Array.from({ length: 5 }, (_, index) => ({ ...sampleTask(`m1-${index}`, `2027-01-${String(index + 1).padStart(2, '0')}`), examId: 'm1', subject: 'DDCO' })),
      ...Array.from({ length: 4 }, (_, index) => ({ ...sampleTask(`m2-${index}`, `2027-01-${String(index + 1).padStart(2, '0')}`), examId: 'm2', subject: 'Medium B' })),
      ...Array.from({ length: 6 }, (_, index) => ({ ...sampleTask(`e1-${index}`, `2027-01-${String(index + 1).padStart(2, '0')}`), examId: 'e1', subject: 'Easy A' })),
    ];
    const errors = validateDifficultyAllocationPriority(tasks, exams);
    expect(errors.some((error) => error.includes('DDCO received 5 dates'))).toBe(true);
    expect(errors.some((error) => error.includes('Easy A received 6 dates'))).toBe(true);
  });

  it('reports when exact daily pairing forces equal Difficult and Easy date counts', () => {
    const exams = [
      { id: 'difficult', subject: 'Difficult', date: '2027-01-20', venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'easy', subject: 'Easy', date: '2027-01-20', venue: '', difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const },
    ];
    const tasks = [
      ...Array.from({ length: 3 }, (_, index) => ({ ...sampleTask(`d-${index}`, `2027-01-0${index + 1}`), examId: 'difficult', subject: 'Difficult' })),
      ...Array.from({ length: 3 }, (_, index) => ({ ...sampleTask(`e-${index}`, `2027-01-0${index + 1}`), examId: 'easy', subject: 'Easy' })),
    ];
    expect(validateDifficultyAllocationPriority(tasks, exams)).toContain(
      'Easy received 3 dates, not more than higher-priority Difficult (3).',
    );
  });

  it.each([
    ['Open Elective Course-I', 'Software Engineering', '2027-01-08'],
    ['Applied Mathematics', 'Database Systems', '2028-03-14'],
  ])('checks equal allocations for %s and %s using actual date capacity', (higherName, lowerName, examDate) => {
    const base = new Date(`${examDate}T00:00:00Z`);
    const studyStart = new Date(base); studyStart.setUTCDate(base.getUTCDate() - 7);
    const key = (date: Date) => date.toISOString().slice(0, 10);
    const start = key(studyStart);
    const exams = [
      { id: 'high', subject: higherName, date: examDate, venue: '', difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const },
      { id: 'low', subject: lowerName, date: examDate, venue: '', difficulty: 'Medium' as const, preparationLevel: 'Intermediate' as const },
    ];
    const task = (id: string, examId: string, subject: string, date: string, durationMinutes = 60) => ({
      ...sampleTask(id, date), examId, subject, durationMinutes,
      difficulty: examId === 'high' ? 'Difficult' as const : 'Medium' as const,
    });
    const tied = [task('h1', 'high', higherName, start), task('l1', 'low', lowerName, start)];
    expect(validateDifficultyAllocationPriority(tied, exams, start)[0]).toContain(`${lowerName} received 1 dates`);

    const filledDays = [...tied];
    const cutoff = new Date(base); cutoff.setUTCDate(base.getUTCDate() - 1);
    for (let date = new Date(studyStart); date <= cutoff; date.setUTCDate(date.getUTCDate() + 1)) {
      const dateKey = key(date);
      const existing = new Set(filledDays.filter((t) => t.date === dateKey).map((t) => t.subject));
      while (existing.size < 2) {
        const subject = `Capacity subject ${dateKey} ${existing.size}`;
        existing.add(subject);
        filledDays.push(task(`capacity-${dateKey}-${existing.size}`, `capacity-${dateKey}-${existing.size}`, subject, dateKey));
      }
    }
    const capacityExams = filledDays.slice(2).map((t) => ({
      id: t.examId, subject: t.subject, date: examDate, venue: '',
      difficulty: 'Easy' as const, preparationLevel: 'Well Prepared' as const,
    }));
    expect(validateDifficultyAllocationPriority(filledDays, [...exams, ...capacityExams], start)).toEqual([]);
  });
});

it('shortens a late-day pair while retaining both minimum sessions', () => {
  const pair = [
    { ...sampleTask('high', '2027-01-01'), examId: 'high', subject: 'High', difficulty: 'Difficult' as const, durationMinutes: 90 },
    { ...sampleTask('low', '2027-01-01'), examId: 'low', subject: 'Low', difficulty: 'Easy' as const, durationMinutes: 30 },
  ];
  const result = allocateStudySessionTimes(pair, new Date(2027, 0, 1, 19, 30));
  expect(result.map(t => [t.startTime, t.endTime, t.scheduled])).toEqual([['20:00', '21:00', true], ['21:30', '22:00', true]]);
});
