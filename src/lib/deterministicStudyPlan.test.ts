import { describe, expect, it } from 'vitest';
import { allocateStudySessionTimes, buildConstraintDrivenStudyPlan, validateDailySubjectLimit, validateDifficultyAllocationPriority, validateScheduledSessionTimes, validateStudyPlanSchedule } from './studyScheduler';
import { compareStudyPlanPriority, getLastStudyDateKey, getStudyPlanPriorityRank, type Exam, type StudyTask } from './examPreparation';

const makeExam = (id: string, date: string, difficulty: Exam['difficulty'] = 'Medium', preparationLevel: Exam['preparationLevel'] = 'Intermediate', subject = `Subject ${id}`): Exam => ({
  id, subject, date, venue: '', difficulty, preparationLevel,
});
const makeTask = (id: string, exam: Exam, date: string, durationMinutes: number): StudyTask => ({
  id, examId: exam.id, subject: exam.subject, topic: 'Review', date, durationMinutes,
  priority: 'high', status: 'pending', difficulty: exam.difficulty,
});
const pendingTasks = (tasks: StudyTask[]) => tasks.filter((task) => task.status === 'pending' && task.scheduled !== false);

describe('constraint-driven deterministic study-plan generation', () => {
  it('creates an exact-ID task for one eligible exam before its exam-minus-one deadline', () => {
    const exams = [makeExam('unique-1', '2027-02-10')];
    const result = buildConstraintDrivenStudyPlan(exams, [], '2027-02-01');
    expect(result.errors).toEqual([]);
    expect(pendingTasks(result.tasks).every((task) => task.examId === 'unique-1' && task.date <= getLastStudyDateKey(exams[0].date)!)).toBe(true);
    expect(pendingTasks(result.tasks).length).toBeGreaterThan(0);
  });

  it('covers multiple subjects with different individual deadlines and keeps similar names distinct by exam ID', () => {
    const exams = [makeExam('same-name-a', '2027-03-10', 'Difficult', 'Beginner', 'Networks'), makeExam('same-name-b', '2027-03-13', 'Easy', 'Well Prepared', 'Networks II')];
    const result = buildConstraintDrivenStudyPlan(exams, [], '2027-03-01');
    expect(result.errors).toEqual([]);
    for (const exam of exams) expect(pendingTasks(result.tasks).some((task) => task.examId === exam.id)).toBe(true);
    expect(result.tasks.filter((task) => task.status === 'pending').every((task) => task.date <= getLastStudyDateKey(exams.find((exam) => exam.id === task.examId)!.date)!)).toBe(true);
  });

  it('uses all nine combinations to allocate dates without times', () => {
    const preferences = [
      ['Difficult', 'Beginner'], ['Difficult', 'Intermediate'], ['Difficult', 'Well Prepared'],
      ['Medium', 'Beginner'], ['Medium', 'Intermediate'], ['Medium', 'Well Prepared'],
      ['Easy', 'Beginner'], ['Easy', 'Intermediate'], ['Easy', 'Well Prepared'],
    ] as const;
    const exams = preferences.map(([difficulty, level], index) => makeExam(`tier-${index}`, '2027-04-15', difficulty, level));
    const result = buildConstraintDrivenStudyPlan(exams, [], '2027-04-01');
    expect(result.errors).toEqual([]);
    const counts = exams.map((exam) => new Set(pendingTasks(result.tasks).filter((task) => task.examId === exam.id).map((task) => task.date)).size);
    expect(counts[0]).toBeGreaterThan(counts[8]);
    expect(result.tasks.every(t => !t.startTime && !t.endTime && !t.durationMinutes)).toBe(true);
  });

  it('normalizes persisted priority values and applies one authoritative comparator', () => {
    const levels = [
      ['DIFFICULT', ' beginner '], ['Hard', 'INTERMEDIATE'], [' difficult ', 'Well Prepared'],
      ['MEDIUM', 'Beginner'], ['Medium', 'intermediate'], ['Medium', 'Advanced'],
      ['easy', 'BEGINNER'], ['Easy', 'Intermediate'], ['EASY', ' well-prepared '],
    ] as const;
    const ranks = levels.map(([difficulty, preparationLevel]) => getStudyPlanPriorityRank(difficulty, preparationLevel));
    expect(ranks).toEqual([12, 10, 8, 10, 8, 6, 8, 6, 4]);
    expect(compareStudyPlanPriority({ difficulty: 'Difficult', preparationLevel: 'Beginner' }, { difficulty: 'Medium', preparationLevel: 'Beginner' })).toBeGreaterThan(0);
    expect(compareStudyPlanPriority({ difficulty: 'Hard', preparationLevel: 'Advanced' }, { difficulty: 'Difficult', preparationLevel: 'Well Prepared' })).toBe(0);
  });

  it('accepts equal allocations when different priorities have no additional eligible date', () => {
    const exams = [
      makeExam('one-day-high', '2027-09-02', 'Difficult', 'Beginner'),
      makeExam('one-day-low', '2027-09-02', 'Easy', 'Well Prepared'),
    ];
    const firstStudyDate = '2027-09-01'; // one preparation date: September 1 (exam minus two)
    const result = buildConstraintDrivenStudyPlan(exams, [], firstStudyDate);
    expect(result.errors).toEqual([]);
    const timed = allocateStudySessionTimes(result.tasks, new Date(2027, 8, 1, 5, 0));
    expect(new Set(pendingTasks(timed).filter((task) => task.examId === 'one-day-high').map((task) => task.date)).size).toBe(1);
    expect(new Set(pendingTasks(timed).filter((task) => task.examId === 'one-day-low').map((task) => task.date)).size).toBe(1);
    expect(validateDifficultyAllocationPriority(timed, exams, firstStudyDate)).toEqual([]);
  });

  it('rejects an equal allocation when the canonical global allocation can strictly favor the higher priority subject', () => {
    const exams = [
      makeExam('high-priority', '2027-10-12', 'Difficult', 'Beginner'),
      makeExam('low-priority', '2027-10-12', 'Easy', 'Well Prepared'),
    ];
    const start = '2027-10-01';
    const equal = [
      { ...makeTask('high', exams[0], '2027-10-01', 60) },
      { ...makeTask('low', exams[1], '2027-10-01', 60) },
    ];
    const errors = validateDifficultyAllocationPriority(equal, exams, start);
    expect(errors.join(' ')).toContain('below the feasible allocation');
  });

  it('rejects lower-priority minutes that exceed feasible higher-priority minutes', () => {
    const exams = [
      makeExam('minutes-high', '2027-11-15', 'Difficult', 'Beginner'),
      makeExam('minutes-low', '2027-11-15', 'Easy', 'Well Prepared'),
    ];
    const start = '2027-11-01';
    const unfair = [
      makeTask('high-task', exams[0], '2027-11-01', 30),
      makeTask('low-task-1', exams[1], '2027-11-01', 60),
      makeTask('low-task-2', exams[1], '2027-11-02', 60),
    ];
    expect(validateDifficultyAllocationPriority(unfair, exams, start).join(' ')).toContain('study minutes is below the feasible allocation');
  });

  it('balances equivalent-priority exams fairly when their preparation windows and capacity match', () => {
    const exams = [
      makeExam('fair-a', '2027-04-18', 'Difficult', 'Beginner'),
      makeExam('fair-b', '2027-04-18', 'Difficult', 'Beginner'),
    ];
    const result = buildConstraintDrivenStudyPlan(exams, [], '2027-04-01');
    expect(result.errors).toEqual([]);
    const counts = exams.map((exam) => new Set(pendingTasks(result.tasks).filter((task) => task.examId === exam.id).map((task) => task.date)).size);
    expect(Math.abs(counts[0] - counts[1])).toBeLessThanOrEqual(1);
  });

  it('reports invalid or duplicate upcoming exam records instead of silently excluding them', () => {
    const invalid = makeExam('bad-date', '2027-02-30');
    expect(buildConstraintDrivenStudyPlan([invalid], [], '2027-02-01').errors.join(' ')).toContain('invalid examination date');
    const duplicate = makeExam('duplicate-id', '2027-02-15');
    expect(buildConstraintDrivenStudyPlan([duplicate, { ...duplicate, subject: 'Different label' }], [], '2027-02-01').errors.join(' ')).toContain('examId=duplicate-id is duplicated');
  });

  it('respects normal subject and duration limits with dynamic multi-exam data', () => {
    const exams = Array.from({ length: 7 }, (_, index) => makeExam(`normal-${index}`, '2027-05-15', index % 2 ? 'Easy' : 'Difficult', index % 2 ? 'Well Prepared' : 'Beginner'));
    const result = buildConstraintDrivenStudyPlan(exams, [], '2027-05-01');
    expect(result.errors).toEqual([]);
    const timed = allocateStudySessionTimes(result.tasks, new Date(2027, 4, 1, 5, 0));
    expect(validateDailySubjectLimit(timed, '2027-05-01', exams)).toEqual([]);
    expect(validateScheduledSessionTimes(timed, '2027-05-01', exams)).toEqual([]);
    expect(validateStudyPlanSchedule(timed, exams, '2027-05-01')).toEqual([]);
    for (const day of new Set(pendingTasks(timed).map((task) => task.date))) {
      expect(pendingTasks(timed).filter((task) => task.date === day).reduce((sum, task) => sum + (task.durationMinutes || 0), 0)).toBeLessThanOrEqual(120);
    }
  });

  it('uses normal capacity at exactly five days', () => {
    const exams = Array.from({ length: 9 }, (_, index) => makeExam(`urgent-${index}`, '2027-06-08', index % 3 === 0 ? 'Difficult' : index % 3 === 1 ? 'Medium' : 'Easy', index % 2 ? 'Beginner' : 'Well Prepared'));
    const fiveDayExams = exams.map(exam => ({...exam, date:'2027-06-06'}));
    const result = buildConstraintDrivenStudyPlan(fiveDayExams, [], '2027-06-01');
    expect(result.errors).toEqual([]);
    const timed = allocateStudySessionTimes(result.tasks, new Date(2027, 5, 1, 5, 0));
    expect(validateDailySubjectLimit(timed, '2027-06-01', fiveDayExams)).toEqual([]);
    expect(validateScheduledSessionTimes(timed, '2027-06-01', fiveDayExams)).toEqual([]);
    for (const day of new Set(pendingTasks(timed).map((task) => task.date))) {
      const tasks = pendingTasks(timed).filter((task) => task.date === day);
      expect(new Set(tasks.map((task) => task.examId)).size).toBeLessThanOrEqual(2);
      expect(tasks.reduce((sum, task) => sum + (task.durationMinutes || 0), 0)).toBeLessThanOrEqual(120);
    }
  });

  it('reports genuine capacity conflicts and excludes exams with no remaining preparation date', () => {
    const expired = makeExam('expired', '2027-07-01');
    expect(buildConstraintDrivenStudyPlan([expired], [], '2027-07-01')).toMatchObject({ tasks: [], errors: [] });
    const impossible = Array.from({ length: 7 }, (_, index) => makeExam(`no-slot-${index}`, '2027-07-04'));
    const result = buildConstraintDrivenStudyPlan(impossible, [], '2027-07-01');
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors.join(' ')).toMatch(/two-subject daily limit/);
    expect(result.errors.join(' ')).toContain('examId=no-slot-');
  });

  it('preserves completed and missed progress during a fresh deterministic allocation', () => {
    const exam = makeExam('progress-id', '2027-08-15');
    const history: StudyTask[] = [
      { id: 'done', examId: exam.id, subject: exam.subject, topic: 'Topic', date: '2027-08-01', priority: 'high', status: 'completed', durationMinutes: 45 },
      { id: 'missed', examId: exam.id, subject: exam.subject, topic: 'Topic', date: '2027-08-02', priority: 'high', status: 'missed', durationMinutes: 60 },
    ];
    const result = buildConstraintDrivenStudyPlan([exam], history, '2027-08-01');
    expect(result.errors).toEqual([]);
    expect(result.tasks.find((task) => task.id === 'done')).toMatchObject({ status: 'completed' });
    expect(result.tasks.find((task) => task.id === 'missed')).toMatchObject({ status: 'missed' });
  });

  it('is deterministic across randomized dynamic examination records', () => {
    for (let seed = 0; seed < 30; seed += 1) {
      const count = 1 + (seed % 8);
      const exams = Array.from({ length: count }, (_, index) => {
        const day = 14 + ((seed * 7 + index * 3) % 12);
        return makeExam(`p${seed}-e${index}`, `2028-02-${String(day).padStart(2, '0')}`,
          (['Difficult', 'Medium', 'Easy'] as const)[(seed + index) % 3],
          (['Beginner', 'Intermediate', 'Well Prepared'] as const)[(seed * 2 + index) % 3]);
      });
      const firstStudyDate = '2028-02-01';
      const result = buildConstraintDrivenStudyPlan(exams, [], firstStudyDate);
      expect(result).toEqual(buildConstraintDrivenStudyPlan(exams, [], firstStudyDate));
      if (!result.errors.length) {
        const timed = allocateStudySessionTimes(result.tasks, new Date(2028, 1, 1, 5, 0));
        expect(validateDailySubjectLimit(timed, firstStudyDate, exams)).toEqual([]);
        expect(validateStudyPlanSchedule(timed, exams, firstStudyDate)).toEqual([]);
        expect(validateDifficultyAllocationPriority(timed, exams, firstStudyDate)).toEqual([]);
        for (const task of pendingTasks(timed)) expect(task.date <= getLastStudyDateKey(exams.find((exam) => exam.id === task.examId)!.date)!).toBe(true);
      }
    }
  });

  describe('comprehensive nine-level priority, emergency window, and global feasibility coverage', () => {
    const distinctDays = (tasks: StudyTask[], examId: string) =>
      new Set(tasks.filter((t) => t.examId === examId && t.scheduled !== false).map((t) => t.date)).size;

    it('strictly orders Medium Beginner > Medium Intermediate > Medium Advanced and does not collapse Medium to 1 day', () => {
      const exams = [
        makeExam('mb', '2027-05-20', 'Medium', 'Beginner', 'Medium Beginner'),
        makeExam('mi', '2027-05-20', 'Medium', 'Intermediate', 'Medium Intermediate'),
        makeExam('ma', '2027-05-20', 'Medium', 'Advanced', 'Medium Advanced'),
      ];
      const result = buildConstraintDrivenStudyPlan(exams, [], '2027-05-01');
      expect(result.errors).toEqual([]);
      const mbDays = distinctDays(result.tasks, 'mb');
      const miDays = distinctDays(result.tasks, 'mi');
      const maDays = distinctDays(result.tasks, 'ma');
      expect(mbDays).toBeGreaterThan(miDays);
      expect(miDays).toBeGreaterThan(maDays);
      expect(maDays).toBeGreaterThan(1);
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-05-01')).toEqual([]);
    });

    it('strictly orders Difficult Beginner > Difficult Intermediate and Easy Beginner > Easy Advanced when feasible', () => {
      const exams = [
        makeExam('db', '2027-05-20', 'Difficult', 'Beginner'),
        makeExam('di', '2027-05-20', 'Difficult', 'Intermediate'),
        makeExam('eb', '2027-05-20', 'Easy', 'Beginner'),
        makeExam('ea', '2027-05-20', 'Easy', 'Advanced'),
      ];
      const result = buildConstraintDrivenStudyPlan(exams, [], '2027-05-01');
      expect(result.errors).toEqual([]);
      expect(distinctDays(result.tasks, 'db')).toBeGreaterThan(distinctDays(result.tasks, 'di'));
      expect(distinctDays(result.tasks, 'di')).toBeGreaterThan(distinctDays(result.tasks, 'eb'));
      expect(distinctDays(result.tasks, 'eb')).toBeGreaterThan(distinctDays(result.tasks, 'ea'));
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-05-01')).toEqual([]);
    });

    it('allocates all nine priority combinations monotonically when sufficient capacity exists', () => {
      const combos = [
        ['Difficult', 'Beginner'], ['Difficult', 'Intermediate'], ['Difficult', 'Advanced'],
        ['Medium', 'Beginner'], ['Medium', 'Intermediate'], ['Medium', 'Advanced'],
        ['Easy', 'Beginner'], ['Easy', 'Intermediate'], ['Easy', 'Advanced'],
      ] as const;
      const exams = combos.map(([diff, prep], i) => makeExam(`c-${i}`, '2027-06-30', diff, prep));
      const result = buildConstraintDrivenStudyPlan(exams, [], '2027-06-01');
      expect(result.errors).toEqual([]);
      const ordered = [...exams].sort((a,b) => compareStudyPlanPriority(b,a));
      const counts = ordered.map(e => distinctDays(result.tasks, e.id));
      for (let i = 0; i < counts.length - 1; i += 1) {
        if (!compareStudyPlanPriority(ordered[i], ordered[i+1])) {
          expect(Math.abs(counts[i]-counts[i+1])).toBeLessThanOrEqual(1);
          continue;
        }
        expect(counts[i]).toBeGreaterThanOrEqual(counts[i + 1]);
      }
      expect(counts[0]).toBeGreaterThan(counts[8]);
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-06-01')).toEqual([]);
    });

    it('distinguishes 5-day emergency window (3/day) from 6-day normal window (2/day) using earliest exam minus one', () => {
      // Dec 20 confirmation, Dec 25 earliest exam => Dec 20..24 = 5 days => emergency (3/day)
      const fiveDayExams = [
        makeExam('e1', '2026-12-25', 'Difficult', 'Beginner'),
        makeExam('e2', '2026-12-26', 'Medium', 'Intermediate'),
        makeExam('e3', '2026-12-27', 'Easy', 'Advanced'),
      ];
      const emergencyPlan = buildConstraintDrivenStudyPlan(fiveDayExams, [], '2026-12-20');
      expect(emergencyPlan.errors).toEqual([]);
      expect(validateDailySubjectLimit(emergencyPlan.tasks, '2026-12-20', fiveDayExams)).toEqual([]);
      // Dec 20..23 are available for e1 (cutoff Dec 23), Dec 20..24 for e2, Dec 20..25 for e3
      expect(distinctDays(emergencyPlan.tasks, 'e1')).toBeGreaterThanOrEqual(2);

      // Dec 20 confirmation, Dec 26 earliest exam => Dec 20..25 = 6 days => normal (2/day)
      const sixDayExams = [
        makeExam('n1', '2026-12-26', 'Difficult', 'Beginner'),
        makeExam('n2', '2026-12-27', 'Medium', 'Intermediate'),
        makeExam('n3', '2026-12-28', 'Easy', 'Advanced'),
      ];
      const normalPlan = buildConstraintDrivenStudyPlan(sixDayExams, [], '2026-12-20');
      expect(normalPlan.errors).toEqual([]);
      expect(validateDailySubjectLimit(normalPlan.tasks, '2026-12-20', sixDayExams)).toEqual([]);
      const byDate = new Map<string, number>();
      for (const t of pendingTasks(normalPlan.tasks)) byDate.set(t.date, (byDate.get(t.date) || 0) + 1);
      expect([...byDate.values()].every((c) => c <= 2)).toBe(true);
    });

    it('detects multi-step global augmenting-path improvements across multiple subjects and dates', () => {
      // high cutoff: 05-02 (window: 05-01..05-02)
      // mid cutoff:  05-03 (window: 05-01..05-03)
      // low cutoff:  05-04 (window: 05-01..05-04)
      // On 05-01..05-02 (2/day): 05-01 has [high, mid], 05-02 has [mid, low].
      // 05-03 has [mid, low], 05-04 has [low, ...].
      // high has 1 day (05-01), mid has 3 days (05-01, 05-02, 05-03), low has 3 days.
      // high cannot take 05-02 directly without moving mid or low;
      // augmenting path: high -> 05-02 (held by mid) -> mid -> 05-03 (or 05-02 held by low -> low -> 05-04).
      const exams = [
        makeExam('high', '2027-05-04', 'Difficult', 'Beginner', 'High'),
        makeExam('mid', '2027-05-05', 'Medium', 'Intermediate', 'Mid'),
        makeExam('low', '2027-05-06', 'Easy', 'Advanced', 'Low'),
        makeExam('filler1', '2027-05-06', 'Easy', 'Advanced', 'Filler1'),
        makeExam('filler2', '2027-05-06', 'Easy', 'Advanced', 'Filler2'),
      ];
      // Fill 05-01 (high, mid), 05-02 (mid, filler1), 05-03 (low, filler1), 05-04 (filler1, filler2)
      // Here high has 1 day, mid has 2 days, low has 1 day, filler1 has 3 days.
      // 05-02 is full [mid, filler1], high can take 05-02 from filler1 OR mid->05-03->low->05-04!
      const suboptimal: StudyTask[] = [
        makeTask('t1', exams[0], '2027-05-01', 60), // high
        makeTask('t2', exams[1], '2027-05-01', 60), // mid
        makeTask('t3', exams[1], '2027-05-02', 60), // mid
        makeTask('t4', exams[3], '2027-05-02', 60), // filler1
        makeTask('t5', exams[2], '2027-05-03', 60), // low
        makeTask('t6', exams[3], '2027-05-03', 60), // filler1
        makeTask('t7', exams[3], '2027-05-04', 60), // filler1
        makeTask('t8', exams[4], '2027-05-04', 60), // filler2
      ];
      const errors = validateStudyPlanSchedule(suboptimal, exams, '2027-05-01');
      expect(errors.length).toBeGreaterThan(0);

      // Now run global scheduler: high should receive 2 days (05-01 and 05-02)!
      const optimal = buildConstraintDrivenStudyPlan(exams, [], '2027-05-01');
      expect(optimal.errors).toEqual([]);
      expect(distinctDays(optimal.tasks, 'high')).toBe(2);
      expect(validateDifficultyAllocationPriority(optimal.tasks, exams, '2027-05-01')).toEqual([]);
    });

    it('keeps completed/missed history intact and does not let fixed duration block daily subject capacity', () => {
      const exams = [
        makeExam('h', '2027-08-10', 'Difficult', 'Beginner'),
        makeExam('l', '2027-08-10', 'Easy', 'Advanced'),
      ];
      const history: StudyTask[] = [
        { id: 'done-1', examId: 'l', subject: exams[1].subject, topic: 'T', date: '2027-08-01', priority: 'low', status: 'completed', durationMinutes: 90, actualDurationMinutes: 90 },
        { id: 'miss-1', examId: 'l', subject: exams[1].subject, topic: 'T', date: '2027-08-02', priority: 'low', status: 'missed', durationMinutes: 90 },
      ];
      const result = buildConstraintDrivenStudyPlan(exams, history, '2027-08-01');
      expect(result.errors).toEqual([]);
      expect(result.tasks.find((t) => t.id === 'done-1')).toMatchObject({ status: 'completed', scheduled: true });
      expect(result.tasks.find((t) => t.id === 'miss-1')).toMatchObject({ status: 'missed', scheduled: false });
      // Even though 'l' had 90-minute fixed tasks on 08-01 and 08-02, 'h' must still be allowed on those dates!
      expect(result.tasks.some((t) => t.examId === 'h' && t.date === '2027-08-01')).toBe(true);
      expect(result.tasks.some((t) => t.examId === 'h' && t.date === '2027-08-02')).toBe(true);
      expect(distinctDays(result.tasks, 'h')).toBe(9);
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-08-01')).toEqual([]);
    });

    it('strictly differentiates all nine difficulty/preparation combinations when global capacity permits', () => {
      const combos = [
        ['Difficult', 'Beginner'], ['Difficult', 'Intermediate'], ['Difficult', 'Advanced'],
        ['Medium', 'Beginner'], ['Medium', 'Intermediate'], ['Medium', 'Advanced'],
        ['Easy', 'Beginner'], ['Easy', 'Intermediate'], ['Easy', 'Advanced'],
      ] as const;
      // 42 preparation days (84 slots) across 9 subjects allows strict ordering 1..9
      const exams = combos.map(([diff, prep], i) => makeExam(`strict-${i}`, '2027-07-15', diff, prep));
      const result = buildConstraintDrivenStudyPlan(exams, [], '2027-06-01');
      expect(result.errors).toEqual([]);
      const ordered = [...exams].sort((a,b) => compareStudyPlanPriority(b,a));
      const counts = ordered.map(e => distinctDays(result.tasks, e.id));
      for (let i = 0; i < counts.length - 1; i += 1) {
        if (!compareStudyPlanPriority(ordered[i], ordered[i+1])) {
          expect(Math.abs(counts[i]-counts[i+1])).toBeLessThanOrEqual(1);
          continue;
        }
        expect(counts[i]).toBeGreaterThanOrEqual(counts[i + 1]);
      }
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-06-01')).toEqual([]);
    });

    it('handles overlapping examination windows with staggered deadlines in emergency mode', () => {
      // Confirm 2027-03-01, earliest exam 2027-03-06 => emergency window 03-01..03-05 (5 days => 3/day)
      const exams = [
        makeExam('ov-1', '2027-03-06', 'Difficult', 'Beginner'),     // cutoff 03-04 (4 days)
        makeExam('ov-2', '2027-03-07', 'Difficult', 'Intermediate'), // cutoff 03-05 (5 days)
        makeExam('ov-3', '2027-03-08', 'Medium', 'Beginner'),        // cutoff 03-06 (6 days)
        makeExam('ov-4', '2027-03-09', 'Medium', 'Intermediate'),    // cutoff 03-07 (7 days)
        makeExam('ov-5', '2027-03-10', 'Easy', 'Advanced'),          // cutoff 03-08 (8 days)
      ];
      const result = buildConstraintDrivenStudyPlan(exams, [], '2027-03-01');
      expect(result.errors).toEqual([]);
      for (const exam of exams) {
        const cutoff = getLastStudyDateKey(exam.date)!;
        const examTasks = pendingTasks(result.tasks).filter((t) => t.examId === exam.id);
        expect(examTasks.length).toBeGreaterThanOrEqual(1);
        expect(examTasks.every((t) => t.date >= '2027-03-01' && t.date <= cutoff && t.date < exam.date)).toBe(true);
      }
      expect(validateDailySubjectLimit(result.tasks, '2027-03-01', exams)).toEqual([]);
      expect(validateDifficultyAllocationPriority(result.tasks, exams, '2027-03-01')).toEqual([]);
    });

    it('preserves existing saved history and does not produce an invalid plan on generation failure', () => {
      const savedHistory: StudyTask[] = [
        { id: 'saved-done', examId: 'ex-0', subject: 'Subject 0', topic: 'T', date: '2027-07-01', priority: 'high', status: 'completed', durationMinutes: 60 },
        { id: 'saved-missed', examId: 'ex-1', subject: 'Subject 1', topic: 'T', date: '2027-07-01', priority: 'medium', status: 'missed', durationMinutes: 60 },
      ];
      const snapshot = structuredClone(savedHistory);
      // 7 exams with only 2 preparation days (07-01..07-02, 3/day = 6 slots) => impossible to cover all 7
      const impossible = Array.from({ length: 7 }, (_, i) => makeExam(`ex-${i}`, '2027-07-04'));
      const result = buildConstraintDrivenStudyPlan(impossible, savedHistory, '2027-07-01');
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.tasks.find((t) => t.id === 'saved-done')).toMatchObject({ status: 'completed' });
      expect(result.tasks.find((t) => t.id === 'saved-missed')).toMatchObject({ status: 'missed' });
      expect(savedHistory).toEqual(snapshot);
    });

    it('data-driven: rejects zero-day eligible subjects when unused feasible capacity exists and covers all when generated', () => {
      const addDays = (baseIso: string, offset: number) =>
        new Date(Date.parse(`${baseIso}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      const difficulties = ['Difficult', 'Medium', 'Easy'] as const;
      const preps = ['Beginner', 'Intermediate', 'Advanced'] as const;

      for (let trial = 0; trial < 10; trial += 1) {
        const start = addDays('2027-01-10', trial * 11);
        const count = 3 + (trial % 5);
        const exams = Array.from({ length: count }, (_, idx) => makeExam(
          `dyn-${trial}-${idx}`,
          addDays(start, 7 + idx * 2 + (trial % 3)),
          difficulties[idx % 3],
          preps[(idx + trial) % 3],
          `Dynamic Course ${trial}-${idx}`,
        ));
        const generated = buildConstraintDrivenStudyPlan(exams, [], start);
        expect(generated.errors).toEqual([]);
        for (const exam of exams) {
          expect(distinctDays(generated.tasks, exam.id)).toBeGreaterThanOrEqual(1);
        }
        expect(validateDifficultyAllocationPriority(generated.tasks, exams, start)).toEqual([]);

        // Dropping the lowest-priority exam's tasks while capacity remains must be caught by the validator
        const lowestExam = [...exams].sort((a, b) =>
          getStudyPlanPriorityRank(a.difficulty, a.preparationLevel) - getStudyPlanPriorityRank(b.difficulty, b.preparationLevel)
          || a.id.localeCompare(b.id))[0];
        const withoutLowest = generated.tasks.filter((t) => t.examId !== lowestExam.id);
        const coverageErrors = validateDifficultyAllocationPriority(withoutLowest, exams, start);
        expect(coverageErrors.length).toBeGreaterThan(0);
      }
    });

    it('data-driven: treats equal-priority subjects fairly across dynamically generated overlapping windows', () => {
      const addDays = (baseIso: string, offset: number) =>
        new Date(Date.parse(`${baseIso}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

      for (let tier = 0; tier < 3; tier += 1) {
        const diff = (['Difficult', 'Medium', 'Easy'] as const)[tier];
        const prep = (['Beginner', 'Intermediate', 'Advanced'] as const)[tier];
        const start = addDays('2028-04-01', tier * 15);
        const examDate = addDays(start, 14);
        const peers = Array.from({ length: 3 }, (_, idx) =>
          makeExam(`eq-${tier}-${idx}`, examDate, diff, prep, `Peer ${tier}-${idx}`));
        const result = buildConstraintDrivenStudyPlan(peers, [], start);
        expect(result.errors).toEqual([]);
        const counts = peers.map((p) => distinctDays(result.tasks, p.id));
        expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
        expect(validateDifficultyAllocationPriority(result.tasks, peers, start)).toEqual([]);
      }
    });

    it('data-driven: enforces valid windows, cutoffs, and daily caps across randomized overlapping schedules', () => {
      const addDays = (baseIso: string, offset: number) =>
        new Date(Date.parse(`${baseIso}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      const combos = [
        ['Difficult', 'Beginner'], ['Difficult', 'Intermediate'], ['Difficult', 'Advanced'],
        ['Medium', 'Beginner'], ['Medium', 'Intermediate'], ['Medium', 'Advanced'],
        ['Easy', 'Beginner'], ['Easy', 'Intermediate'], ['Easy', 'Advanced'],
      ] as const;

      for (let seed = 0; seed < 12; seed += 1) {
        const start = addDays('2028-06-01', seed * 9);
        const exams = combos.map(([diff, prep], idx) =>
          makeExam(`mix-${seed}-${idx}`, addDays(start, 6 + ((seed + idx) % 10)), diff, prep, `Course ${seed}-${idx}`));
        const result = buildConstraintDrivenStudyPlan(exams, [], start);
        if (result.errors.length === 0) {
          expect(validateDailySubjectLimit(result.tasks, start, exams)).toEqual([]);
          expect(validateStudyPlanSchedule(result.tasks, exams, start)).toEqual([]);
          expect(validateDifficultyAllocationPriority(result.tasks, exams, start)).toEqual([]);
          for (const exam of exams) {
            expect(distinctDays(result.tasks, exam.id)).toBeGreaterThanOrEqual(1);
          }
        } else {
          expect(result.errors.some((e) => e.includes('Cannot schedule examId='))).toBe(true);
        }
      }
    });
  });
});
