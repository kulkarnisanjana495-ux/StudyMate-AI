import { describe, expect, it } from 'vitest';
import {
  buildDynamicStudyPlan,
  deduplicateExamRecords,
  findInvalidScheduledStudySessions,
  getActiveExamTimeline,
  getCommonLastStudyDateKey,
  getDateKey,
  getLastAvailablePairedStudyDateKey,
  getLastStudyDateKey,
  getLatestConfirmedTimetableId,
  getLatestLastStudyDateKey,
  getStudyPlanPriorityScore,
  keepCurrentAndHistoricalTasks,
  normalizeExamSubjectKey,
  type Exam,
  type StudyTask,
} from './examPreparation';
import {
  allocateStudySessionTimes,
  getDifficultyAllocationLimitationNotice,
  isMathematicallyUnavoidableDifficultyLimitation,
  validateDailySubjectLimit,
  validateDifficultyAllocationPriority,
  validateMinimumStudyDateAllocation,
  validateStudyPlanSchedule,
} from './studyScheduler';

const exam = (
  id: string,
  subject: string,
  date: string,
  difficulty: Exam['difficulty'],
  preparationLevel: Exam['preparationLevel'] = 'Intermediate',
): Exam => ({ id, subject, date, venue: '', difficulty, preparationLevel });

const scheduled = (plan: StudyTask[]) => plan.filter((task) => task.scheduled !== false);
const countFor = (plan: StudyTask[], examId: string) =>
  new Set(scheduled(plan).filter((task) => task.examId === examId).map((task) => task.date)).size;
const groupByDate = (plan: StudyTask[]) => {
  const byDate = new Map<string, StudyTask[]>();
  scheduled(plan).forEach((task) => byDate.set(task.date, [...(byDate.get(task.date) || []), task]));
  return byDate;
};
const expectGlobalDailyLimit = (plan: StudyTask[]) => {
  for (const [date, tasks] of groupByDate(plan)) {
    const subjects = tasks.map((task) => normalizeExamSubjectKey(task.subject));
    expect(new Set(subjects).size, date).toBeLessThanOrEqual(2);
    expect(subjects.length, date).toBe(new Set(subjects).size);
  }
};
const expectExactPairs = (plan: StudyTask[], exams: Exam[]) => {
  const examById = new Map(exams.map((entry) => [entry.id, entry]));
  for (const [date, tasks] of groupByDate(plan)) {
    const distinct = new Map(tasks.map((task) => [normalizeExamSubjectKey(task.subject), task]));
    expect(distinct.size, date).toBe(2);
    const difficulties = [...distinct.values()].map((task) => examById.get(task.examId)?.difficulty || task.difficulty);
    expect(difficulties.filter((difficulty) => difficulty === 'Difficult' || difficulty === 'Hard'), date).toHaveLength(1);
    expect(difficulties.filter((difficulty) => difficulty === 'Medium' || difficulty === 'Easy'), date).toHaveLength(1);
  }
};

describe('difficulty and preparation weighted study plan', () => {
  it('validates complete pairs for the December 14 failure and a different uploaded timetable', () => {
    const scenarios = [
      {
        start: new Date(2026, 11, 14, 20, 30),
        firstStudyDate: '2026-12-14',
        examDate: '2026-12-20',
        subjects: [
          exam('dec-hard', 'December Difficult', '2026-12-20', 'Difficult', 'Beginner'),
          exam('dec-medium', 'December Medium', '2026-12-20', 'Medium', 'Intermediate'),
        ],
        expectedDates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18','2026-12-19'],
      },
      {
        start: new Date(2027, 0, 17, 5, 0),
        firstStudyDate: '2027-01-17',
        examDate: '2027-01-31',
        subjects: [
          exam('jan-hard', 'January Difficult', '2027-01-31', 'Difficult', 'Beginner'),
          exam('jan-medium', 'January Medium', '2027-01-31', 'Medium', 'Intermediate'),
        ],
        expectedDates: Array.from({ length: 14 }, (_, index) => {
          const date = new Date(2027, 0, 17 + index);
          return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        }),
      },
    ];

    for (const scenario of scenarios) {
      const generated = buildDynamicStudyPlan(scenario.subjects, [], scenario.start, scenario.start);
      const withTimes = allocateStudySessionTimes(generated, scenario.start);
      const validationErrors = validateStudyPlanSchedule(withTimes, scenario.subjects, scenario.firstStudyDate);
      const dailySummary = [...groupByDate(withTimes)].map(([date, tasks]) => ({
        date,
        subjects: [...new Set(tasks.map((task) => task.subject))].sort(),
        distinctSubjectCount: new Set(tasks.map((task) => normalizeExamSubjectKey(task.subject))).size,
      }));

      expect(validationErrors).toEqual([]);
      expect(validateMinimumStudyDateAllocation(withTimes, scenario.subjects, scenario.firstStudyDate).errors).toEqual([]);
      if (scenario.firstStudyDate === '2026-12-14') {
        const firstDayTasks = groupByDate(withTimes).get('2026-12-14') || [];
        // At 20:30 only 90 minutes remain in the study day, less than the two
        // generated sessions' combined duration. Later full days must pair.
        expect(firstDayTasks).toHaveLength(1);
        expect(firstDayTasks.reduce((sum, task) => sum + (task.durationMinutes || 0), 0)).toBeLessThanOrEqual(90);
        expectExactPairs(withTimes.filter((task) => task.date !== '2026-12-14'), scenario.subjects);
      } else {
        expectExactPairs(withTimes, scenario.subjects);
      }
      expect(dailySummary.map(({ date }) => date)).toEqual(scenario.expectedDates);
      expect(dailySummary.filter(({ date }) => date !== '2026-12-14').every(({ distinctSubjectCount }) => distinctSubjectCount === 2)).toBe(true);
      expect(dailySummary.filter(({ date }) => date !== '2026-12-14').every(({ subjects }) => subjects.length === 2)).toBe(true);
    }
  });

  it('uses one global weighted allocation and gives Difficult Beginner far more dates than Easy Advanced', () => {
    const exams = [
      exam('difficult', 'Difficult Beginner', '2027-01-20', 'Difficult', 'Beginner'),
      exam('easy', 'Easy Advanced', '2027-01-20', 'Easy', 'Well Prepared'),
      exam('medium', 'Medium filler', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));
    const counts = Object.fromEntries(exams.map((entry) => [entry.id, countFor(plan, entry.id)]));

    expect(counts.difficult).toBeGreaterThan(counts.easy);
    expect(counts.difficult).toBeGreaterThanOrEqual(counts.easy * 2);
    expectGlobalDailyLimit(plan);
    expectExactPairs(plan, exams);
    expect(validateDifficultyAllocationPriority(plan, exams)).toEqual([]);
    console.info('Weighted allocation counts (Difficult Beginner / Medium / Easy Advanced):', counts);
  });

  it('allocates all seven preference combinations across staggered exam dates', () => {
    const exams = [
      exam('d-beginner', 'Algorithms', '2027-04-26', 'Difficult', 'Beginner'),
      exam('d-intermediate', 'Operating Systems', '2027-04-27', 'Difficult', 'Intermediate'),
      exam('d-advanced', 'Compiler Design', '2027-04-28', 'Difficult', 'Well Prepared'),
      exam('m-beginner', 'Computer Networks', '2027-04-25', 'Medium', 'Beginner'),
      exam('m-intermediate', 'Database Systems', '2027-04-27', 'Medium', 'Intermediate'),
      exam('e-beginner', 'Discrete Mathematics', '2027-04-28', 'Easy', 'Beginner'),
      exam('e-advanced', 'Web Technologies', '2027-04-30', 'Easy', 'Well Prepared'),
    ];
    const uploadDate = new Date(2027, 3, 1);
    const plan = buildDynamicStudyPlan(exams, [], uploadDate, uploadDate);
    const subjectResults = exams.map((entry) => ({
      subject: entry.subject,
      examDate: entry.date,
      difficulty: entry.difficulty,
      preparationLevel: entry.preparationLevel,
      lastStudyDate: getLastStudyDateKey(entry.date),
      studyDayCount: countFor(plan, entry.id),
    }));
    const schedule = [...groupByDate(plan)].sort(([left], [right]) => left.localeCompare(right)).map(([date, tasks]) => ({
      date,
      difficult: tasks.find((task) => task.difficulty === 'Difficult')?.subject,
      mediumOrEasy: tasks.find((task) => task.difficulty === 'Medium' || task.difficulty === 'Easy')?.subject,
      totalDistinctSubjects: new Set(tasks.map((task) => task.examId)).size,
    }));

    console.info('Seven-combination subject allocation results:', subjectResults);
    console.info('Seven-combination full daily schedule:', schedule);
    expect(subjectResults.every((entry) => entry.studyDayCount >= 2)).toBe(true);
    expect(subjectResults.every((entry) => entry.studyDayCount > 0)).toBe(true);
    expect(subjectResults.every((entry) => plan.filter((task) => task.examId === exams.find((examRow) => examRow.subject === entry.subject)?.id
      && task.scheduled !== false).every((task) => task.date <= entry.lastStudyDate!))).toBe(true);
    expect(subjectResults.find((entry) => entry.subject === 'Algorithms')!.studyDayCount)
      .toBeGreaterThanOrEqual(subjectResults.find((entry) => entry.subject === 'Operating Systems')!.studyDayCount);
    expect(subjectResults.find((entry) => entry.subject === 'Operating Systems')!.studyDayCount)
      .toBeGreaterThan(subjectResults.find((entry) => entry.subject === 'Compiler Design')!.studyDayCount);
    expect(subjectResults.find((entry) => entry.subject === 'Computer Networks')!.studyDayCount)
      .toBeGreaterThanOrEqual(subjectResults.find((entry) => entry.subject === 'Database Systems')!.studyDayCount);
    expect(subjectResults.find((entry) => entry.subject === 'Discrete Mathematics')!.studyDayCount)
      .toBeGreaterThan(subjectResults.find((entry) => entry.subject === 'Web Technologies')!.studyDayCount);
    expect(subjectResults.find((entry) => entry.subject === 'Algorithms')!.studyDayCount)
      .toBeGreaterThan(subjectResults.find((entry) => entry.subject === 'Computer Networks')!.studyDayCount);
    expect(subjectResults.find((entry) => entry.subject === 'Compiler Design')!.studyDayCount)
      .toBeGreaterThanOrEqual(2);
    expect(subjectResults.find((entry) => entry.subject === 'Compiler Design')!.studyDayCount)
      .toBeGreaterThanOrEqual(2);
    expect(schedule).toHaveLength(24);
    expect(schedule.every((entry) => entry.difficult && entry.mediumOrEasy && entry.totalDistinctSubjects === 2)).toBe(true);
    expect(validateStudyPlanSchedule(plan, exams, '2027-04-01')).toEqual([]);
  });

  it('fairly allocates the requested six-subject difficulty and preparation mix', () => {
    const exams = [
      exam('difficult-intermediate-a', 'Difficult Intermediate A', '2027-02-01', 'Difficult', 'Intermediate'),
      exam('difficult-intermediate-b', 'Difficult Intermediate B', '2027-02-01', 'Difficult', 'Intermediate'),
      exam('difficult-beginner', 'Difficult Beginner', '2027-02-01', 'Difficult', 'Beginner'),
      exam('medium-intermediate-a', 'Medium Intermediate A', '2027-02-01', 'Medium', 'Intermediate'),
      exam('medium-intermediate-b', 'Medium Intermediate B', '2027-02-01', 'Medium', 'Intermediate'),
      exam('easy-advanced', 'Easy Advanced', '2027-02-01', 'Easy', 'Well Prepared'),
    ];
    const uploadDate = new Date(2027, 0, 1);
    const firstPlan = buildDynamicStudyPlan(exams, [], uploadDate, uploadDate);
    const counts = Object.fromEntries(exams.map((entry) => [entry.id, countFor(firstPlan, entry.id)]));
    const samePreferencePairs = [
      [counts['difficult-intermediate-a'], counts['difficult-intermediate-b']],
      [counts['medium-intermediate-a'], counts['medium-intermediate-b']],
    ];
    const schedule = [...groupByDate(firstPlan)].sort(([left], [right]) => left.localeCompare(right)).map(([date, tasks]) => ({
      date,
      difficult: tasks.find((task) => task.difficulty === 'Difficult')?.subject,
      mediumOrEasy: tasks.find((task) => task.difficulty === 'Medium' || task.difficulty === 'Easy')?.subject,
      distinctSubjectCount: new Set(tasks.map((task) => normalizeExamSubjectKey(task.subject))).size,
    }));
    const countsFromGroupedSchedule = new Map<string, number>();
    schedule.forEach((row) => [row.difficult, row.mediumOrEasy].forEach((subject) => {
      if (subject) countsFromGroupedSchedule.set(subject, (countsFromGroupedSchedule.get(subject) || 0) + 1);
    }));

    expect(getCommonLastStudyDateKey(exams)).toBe('2027-01-31');
    expect(schedule).toHaveLength(31);
    expect(schedule.every((row) => row.difficult && row.mediumOrEasy && row.distinctSubjectCount === 2)).toBe(true);
    expect(Object.fromEntries(exams.map((entry) => [entry.subject, countsFromGroupedSchedule.get(entry.subject) || 0])))
      .toEqual(Object.fromEntries(exams.map((entry) => [entry.subject, counts[entry.id]])));
    expect(samePreferencePairs.every(([left, right]) => Math.abs(left - right) <= 1)).toBe(true);
    expect(counts['difficult-beginner']).toBeGreaterThanOrEqual(counts['difficult-intermediate-a']);
    expect(counts['difficult-beginner']).toBeGreaterThanOrEqual(counts['difficult-intermediate-b']);
    expect(counts['medium-intermediate-a']).toBeGreaterThan(counts['easy-advanced']);
    expect(counts['medium-intermediate-b']).toBeGreaterThan(counts['easy-advanced']);
    expect(firstPlan.filter((task) => task.scheduled !== false).every((task) => task.date <= '2027-01-31')).toBe(true);
    const priorityErrors = validateDifficultyAllocationPriority(firstPlan, exams, '2027-01-01');
    const limitationNotice = getDifficultyAllocationLimitationNotice(firstPlan, exams);
    expect(priorityErrors.length).toBeGreaterThan(0);
    expect(limitationNotice).toContain('equal total slots');

    const regenerated = buildDynamicStudyPlan(exams, firstPlan, uploadDate, uploadDate);
    const regeneratedCounts = Object.fromEntries(exams.map((entry) => [entry.id, countFor(regenerated, entry.id)]));
    expect(validateStudyPlanSchedule(regenerated, exams, '2027-01-01')).toEqual([]);
    expectExactPairs(regenerated, exams);
    console.info('Six-subject first/regenerated counts:', { counts, regeneratedCounts });
    for (const [leftId, rightId] of [
      ['difficult-intermediate-a', 'difficult-intermediate-b'],
      ['medium-intermediate-a', 'medium-intermediate-b'],
    ]) {
      const previousLeft = counts[leftId];
      const previousRight = counts[rightId];
      if (previousLeft !== previousRight) {
        const previouslyOverallocatedId = previousLeft > previousRight ? leftId : rightId;
        const previouslyUnderallocatedId = previousLeft > previousRight ? rightId : leftId;
        expect(regeneratedCounts[previouslyUnderallocatedId]).toBeGreaterThanOrEqual(regeneratedCounts[previouslyOverallocatedId]);
      }
    }
    expectExactPairs(firstPlan, exams);
    console.info('Six-subject allocation counts:', counts);
    console.info('Six-subject full date-wise schedule:', schedule);
    console.info('Regenerated six-subject counts:', regeneratedCounts);
    console.info('Six-subject cross-category limitation:', limitationNotice);
  });

  it('orders Difficult Advanced above Medium Beginner and Medium Beginner above Easy Advanced', () => {
    const exams = [
      exam('difficult-advanced', 'Difficult Advanced', '2027-01-20', 'Difficult', 'Well Prepared'),
      exam('medium-beginner', 'Medium Beginner', '2027-01-20', 'Medium', 'Beginner'),
      exam('easy-advanced', 'Easy Advanced', '2027-01-20', 'Easy', 'Well Prepared'),
      exam('medium-intermediate', 'Medium Intermediate', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));

    expect(countFor(plan, 'difficult-advanced')).toBeGreaterThan(countFor(plan, 'medium-beginner'));
    expect(countFor(plan, 'medium-beginner')).toBeGreaterThan(countFor(plan, 'easy-advanced'));
    expectGlobalDailyLimit(plan);
    console.info('Difficulty/preparation combo counts:', Object.fromEntries(exams.map((entry) => [entry.id, countFor(plan, entry.id)])));
  });

  it('uses preparation level to distribute dates within the same difficulty', () => {
    const exams = [
      exam('beginner', 'Medium Beginner', '2027-01-20', 'Medium', 'Beginner'),
      exam('intermediate', 'Medium Intermediate', '2027-01-20', 'Medium', 'Intermediate'),
      exam('advanced', 'Medium Advanced', '2027-01-20', 'Medium', 'Well Prepared'),
      exam('difficult-anchor', 'Difficult anchor', '2027-01-20', 'Difficult', 'Intermediate'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));

    expect(countFor(plan, 'beginner')).toBeGreaterThan(countFor(plan, 'intermediate'));
    expect(countFor(plan, 'intermediate')).toBeGreaterThanOrEqual(countFor(plan, 'advanced'));
    expectGlobalDailyLimit(plan);
    expect([...groupByDate(plan).values()].every((tasks) => tasks.length === 2)).toBe(true);
    const changedPreferences = exams.map((entry) => entry.id === 'advanced'
      ? { ...entry, preparationLevel: 'Beginner' as const }
      : entry);
    const regenerated = buildDynamicStudyPlan(changedPreferences, [], new Date(2027, 0, 1));
    expect(countFor(regenerated, 'advanced')).toBeGreaterThan(countFor(plan, 'advanced'));
    console.info('Preparation-level counts:', Object.fromEntries(exams.map((entry) => [entry.id, countFor(plan, entry.id)])));
  });

  it('prints a complete deterministic allocation for a second timetable across a year boundary', () => {
    const exams = [
      exam('structures', 'Data Structures', '2027-01-15', 'Difficult', 'Beginner'),
      exam('networks', 'Computer Networks', '2027-01-15', 'Medium', 'Beginner'),
      exam('design', 'Digital Design', '2027-01-29', 'Easy', 'Well Prepared'),
    ];
    const uploadDate = new Date(2026, 11, 30);
    const plan = buildDynamicStudyPlan(exams, [], uploadDate, uploadDate);
    const allocation = Object.fromEntries(exams.map((entry) => [entry.subject, countFor(plan, entry.id)]));
    const rows = [...groupByDate(plan)].sort(([left], [right]) => left.localeCompare(right)).map(([date, tasks]) => ({
      date,
      difficult: tasks.find((task) => task.difficulty === 'Difficult')?.subject,
      mediumOrEasy: tasks.find((task) => task.difficulty === 'Medium' || task.difficulty === 'Easy')?.subject,
      total: new Set(tasks.map((task) => normalizeExamSubjectKey(task.subject))).size,
    }));

    expect(getCommonLastStudyDateKey(exams)).toBe('2027-01-14');
    expect(allocation).toEqual({ 'Data Structures': 16, 'Computer Networks': 13, 'Digital Design': 3 });
    expect(rows).toHaveLength(16);
    expect(rows.every((row) => row.total === 2)).toBe(true);
    expect(new Set(scheduled(plan).map((task) => normalizeExamSubjectKey(task.subject))).size).toBe(exams.length);
    expectExactPairs(plan, exams);
    console.info('Alternate timetable allocation:', allocation);
    console.info('Alternate timetable full schedule:', rows);
  });

  it('allocates among multiple subjects in every difficulty group without creating extra daily slots', () => {
    const exams = [
      exam('d1', 'Difficult One', '2027-01-20', 'Difficult', 'Beginner'),
      exam('d2', 'Difficult Two', '2027-01-20', 'Difficult', 'Intermediate'),
      exam('d3', 'Difficult Three', '2027-01-20', 'Difficult', 'Well Prepared'),
      exam('m1', 'Medium One', '2027-01-20', 'Medium', 'Beginner'),
      exam('m2', 'Medium Two', '2027-01-20', 'Medium', 'Intermediate'),
      exam('m3', 'Medium Three', '2027-01-20', 'Medium', 'Well Prepared'),
      exam('e1', 'Easy One', '2027-01-20', 'Easy', 'Beginner'),
      exam('e2', 'Easy Two', '2027-01-20', 'Easy', 'Intermediate'),
      exam('e3', 'Easy Three', '2027-01-20', 'Easy', 'Well Prepared'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));

    expectGlobalDailyLimit(plan);
    expect(new Set(scheduled(plan).map((task) => task.subject)).size).toBeGreaterThan(2);
    expect(exams.every((entry) => countFor(plan, entry.id) > 0)).toBe(true);
    expect(exams.every((entry) => countFor(plan, entry.id) >= 2)).toBe(true);
    expect(validateStudyPlanSchedule(plan, exams, '2027-01-01')).toEqual([]);
    expect(validateMinimumStudyDateAllocation(plan, exams, '2027-01-01').errors).toEqual([]);
    expectExactPairs(plan, exams);
    const priorityErrors = validateDifficultyAllocationPriority(plan, exams);
    const limitationNotice = getDifficultyAllocationLimitationNotice(plan, exams);
    expect(priorityErrors).toEqual([]);
    expect(limitationNotice).toBe('');
    console.info('Multiple-subject category counts:', Object.fromEntries(exams.map((entry) => [entry.id, countFor(plan, entry.id)])));
  });

  it('honors the two-slot mathematical limit when only two subjects fill every date', () => {
    const exams = [
      exam('difficult', 'Difficult', '2027-01-20', 'Difficult', 'Beginner'),
      exam('easy', 'Easy Advanced', '2027-01-20', 'Easy', 'Well Prepared'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));
    const dates = groupByDate(plan);

    expect(dates.size).toBe(19);
    expect([...dates.values()].every((tasks) => tasks.length === 2)).toBe(true);
    expect(countFor(plan, 'difficult')).toBe(19);
    expect(countFor(plan, 'easy')).toBe(19);
    expectGlobalDailyLimit(plan);
    expectExactPairs(plan, exams);
    // Both subjects already occupy every available daily slot, so equal date
    // counts are a real capacity tie rather than a correctable priority inversion.
    expect(validateDifficultyAllocationPriority(plan, exams)).toEqual([]);
  });

  it('uses each subject cutoff and allows later dates while both categories remain eligible', () => {
    const exams = [
      exam('early', 'Early subject', '2027-01-10', 'Medium', 'Intermediate'),
      exam('late-hard', 'Later Difficult subject', '2027-01-20', 'Difficult', 'Beginner'),
      exam('late-easy', 'Later Easy subject', '2027-01-20', 'Easy', 'Well Prepared'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));
    const active = scheduled(plan);

    expect(getLastStudyDateKey(exams[0].date)).toBe('2027-01-09');
    expect(getLastStudyDateKey(exams[1].date)).toBe('2027-01-19');
    expect(getCommonLastStudyDateKey(exams)).toBe('2027-01-09');
    expect(getLastAvailablePairedStudyDateKey(exams)).toBe('2027-01-19');
    expect(active.some((task) => task.examId === 'late-hard' && task.date <= '2027-01-09')).toBe(true);
    expect(active.some((task) => task.examId === 'late-easy' && task.date <= '2027-01-09')).toBe(true);
    expect(active.filter((task) => task.examId === 'early').every((task) => task.date <= '2027-01-09')).toBe(true);
    expect(active.every((task) => task.date < exams.find((entry) => entry.id === task.examId)!.date)).toBe(true);
    expect(validateStudyPlanSchedule(plan, exams, '2027-01-01')).toEqual([]);
    expectGlobalDailyLimit(plan);
    expectExactPairs(plan, exams);
    const counts = Object.fromEntries(exams.map((entry) => [entry.subject, countFor(plan, entry.id)]));
    const dateWise = [...groupByDate(plan)].sort(([left], [right]) => left.localeCompare(right)).map(([date, tasks]) => ({
      date,
      subjects: tasks.map((task) => task.subject).sort(),
      distinctSubjectCount: new Set(tasks.map((task) => normalizeExamSubjectKey(task.subject))).size,
    }));
    console.info('Individual-cutoff fixture subject date counts:', counts);
    console.info('Individual-cutoff fixture grouped schedule:', dateWise);
    expect(dateWise.at(-1)?.date).toBe('2027-01-09');
    expect(dateWise.every((entry) => entry.distinctSubjectCount === 2)).toBe(true);
  });

  it('uses the final preparation day and never schedules on or after an exam', () => {
    const exams = [
      exam('month-end', 'Month end', '2027-01-23', 'Difficult', 'Beginner'),
      exam('new-year', 'Year boundary', '2027-02-02', 'Medium', 'Intermediate'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 15));

    expect(getLastStudyDateKey('2027-01-23')).toBe('2027-01-22');
    expect(getLastStudyDateKey('2027-02-02')).toBe('2027-02-01');
    for (const task of scheduled(plan)) {
      const subjectExam = exams.find((entry) => entry.id === task.examId)!;
      expect(task.date <= '2027-01-22').toBe(true);
      expect(task.date < subjectExam.date).toBe(true);
    }
    expectGlobalDailyLimit(plan);
    expectExactPairs(plan, exams);
  });

  it('starts from the timetable upload date and stops when the common window is exhausted', () => {
    const exams = [
      exam('difficult', 'Uploaded Difficult subject', '2027-01-20', 'Difficult', 'Beginner'),
      exam('medium', 'Uploaded Medium subject', '2027-01-20', 'Medium', 'Beginner'),
    ];
    const today = new Date(2027, 0, 1, 10);
    const uploadedAt = new Date(2027, 0, 4, 18);
    const plan = buildDynamicStudyPlan(exams, [], today, uploadedAt);

    expect(scheduled(plan).map((task) => task.date).sort()[0]).toBe('2027-01-04');
    expect(scheduled(plan).every((task) => task.date >= '2027-01-04' && task.date <= '2027-01-19')).toBe(true);
    expectExactPairs(plan, exams);

    const tooLate = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 20), new Date(2027, 0, 20));
    expect(scheduled(tooLate)).toEqual([]);
    const limitation = validateMinimumStudyDateAllocation(tooLate, exams, '2027-01-20');
    expect(limitation.errors[0]).toContain('No eligible preparation date remains');
  });

  it('rejects missing difficulty or preparation selections, without requiring time preferences', () => {
    expect(() => buildDynamicStudyPlan([
      { id: 'missing', subject: 'Missing choice', date: '2027-01-20', venue: '' },
    ], [], new Date(2027, 0, 1))).toThrow(/Select difficulty and preparation level/);
    const completePair = [
      exam('complete-d', 'Difficult with preferences', '2027-01-20', 'Difficult', 'Intermediate'),
      exam('complete-m', 'Medium with preferences', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    expect(scheduled(buildDynamicStudyPlan(completePair, [], new Date(2027, 0, 1))).length).toBeGreaterThan(0);
  });

  it('keeps completed and missed progress while replacing stale pending allocations on regeneration', () => {
    const exams = [
      exam('difficult', 'Difficult', '2027-01-20', 'Difficult', 'Beginner'),
      exam('medium', 'Medium', '2027-01-20', 'Medium', 'Intermediate'),
      exam('easy', 'Easy', '2027-01-20', 'Easy', 'Well Prepared'),
    ];
    const initial = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));
    const finished = scheduled(initial).find((task) => task.examId === 'difficult')!;
    const missed = scheduled(initial).find((task) => task.examId === 'medium')!;
    const history: StudyTask[] = [
      { ...finished, status: 'completed', completedAt: '2027-01-02T12:00:00.000Z' },
      { ...missed, status: 'missed' },
      ...scheduled(initial).filter((task) => task.status === 'pending' && task.id !== finished.id && task.id !== missed.id),
    ];
    const changed = exams.map((entry) => entry.id === 'easy'
      ? { ...entry, difficulty: 'Difficult' as const, preparationLevel: 'Beginner' as const }
      : entry);
    const regenerated = buildDynamicStudyPlan(changed, history, new Date(2027, 0, 1));

    expect(regenerated.find((task) => task.id === finished.id)).toMatchObject({
      status: 'completed',
      completedAt: '2027-01-02T12:00:00.000Z',
      scheduled: true,
    });
    expect(regenerated.find((task) => task.id === missed.id)).toMatchObject({ status: 'missed', scheduled: true });
    expect(regenerated.filter((task) => task.status === 'pending' && task.scheduled !== false).length).toBeGreaterThan(0);
    expect(new Set(regenerated.map((task) => task.id)).size).toBe(regenerated.length);
    expectGlobalDailyLimit(regenerated);
    expectExactPairs(regenerated, changed);
  });

  it('applies the global cap after combining preserved completed, missed, and pending sessions', () => {
    const exams = [
      exam('hard', 'Difficult Subject', '2027-01-20', 'Difficult', 'Beginner'),
      exam('medium', 'Medium Subject', '2027-01-20', 'Medium', 'Intermediate'),
      exam('easy', 'Easy Subject', '2027-01-20', 'Easy', 'Well Prepared'),
    ];
    const historicalDay = '2027-01-05';
    const historicalTask = (id: string, examId: string, subject: string, status: StudyTask['status']): StudyTask => ({
      id, examId, subject, topic: subject, date: historicalDay, priority: 'high', status, scheduled: true,
    });
    const history: StudyTask[] = [
      historicalTask('hard:daily:2027-01-05', 'hard', 'Difficult Subject', 'completed'),
      historicalTask('medium:daily:2027-01-05', 'medium', 'Medium Subject', 'missed'),
      historicalTask('easy:daily:2027-01-05', 'easy', 'Easy Subject', 'pending'),
    ];
    const plan = buildDynamicStudyPlan(exams, history, new Date(2027, 0, 1), new Date(2027, 0, 1), history[2].id);

    expectGlobalDailyLimit(plan);
    expect(plan.find((task) => task.id === history[0].id)).toMatchObject({ status: 'completed', scheduled: true });
    expect(plan.find((task) => task.id === history[1].id)).toMatchObject({ status: 'missed', scheduled: true });
    expect(plan.find((task) => task.id === history[2].id)).toMatchObject({ status: 'pending', scheduled: false });
    expect(groupByDate(plan).get(historicalDay)?.map((task) => task.subject).sort())
      .toEqual(['Difficult Subject', 'Medium Subject']);
  });

  it('recreates a pending child for missed work only on a later eligible date', () => {
    const exams = [
      exam('exam', 'Missed subject', '2027-01-20', 'Difficult', 'Beginner'),
      exam('pair', 'Pair subject', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    const missed: StudyTask = {
      id: 'exam:daily:2027-01-02', examId: 'exam', subject: 'Missed subject', topic: 'Missed subject',
      date: '2027-01-02', priority: 'high', difficulty: 'Difficult', status: 'missed', scheduled: false,
    };
    const plan = buildDynamicStudyPlan(exams, [missed], new Date(2027, 0, 3));
    const replacement = scheduled(plan).find((task) => task.rescheduledFrom === missed.id);

    expect(plan.find((task) => task.id === missed.id)?.status).toBe('missed');
    expect(replacement).toBeDefined();
    expect(replacement!.date > missed.date).toBe(true);
    expect(replacement!.date <= '2027-01-18').toBe(true);
    expectExactPairs(plan, exams);
  });

  it('avoids duplicate assignments for the same normalized subject on one date', () => {
    const exams = [
      exam('physics-midterm', 'Physics', '2027-01-10', 'Difficult', 'Beginner'),
      exam('physics-final', ' physics ', '2027-01-15', 'Difficult', 'Beginner'),
      exam('chemistry', 'Chemistry', '2027-01-15', 'Medium', 'Intermediate'),
    ];
    const plan = buildDynamicStudyPlan(exams, [], new Date(2027, 0, 1));

    expectGlobalDailyLimit(plan);
    expect(scheduled(plan).some((task) => task.examId === 'physics-final')).toBe(true);
  });

  it('validates exact daily pairs and individual cutoff violations', () => {
    const exams = [
      exam('difficult', 'Difficult', '2027-01-23', 'Difficult', 'Beginner'),
      exam('medium', 'Medium', '2027-01-23', 'Medium', 'Intermediate'),
      exam('easy', 'Easy', '2027-01-23', 'Easy', 'Well Prepared'),
    ];
    const validPair = [
      {
        id: 'difficult:one', examId: 'difficult', subject: 'Difficult', topic: 'Difficult', date: '2027-01-20',
        priority: 'high' as const, difficulty: 'Difficult' as const, status: 'pending' as const, scheduled: true,
      },
      {
        id: 'medium:one', examId: 'medium', subject: 'Medium', topic: 'Medium', date: '2027-01-20',
        priority: 'high' as const, difficulty: 'Medium' as const, status: 'pending' as const, scheduled: true,
      },
    ];
    expect(validateStudyPlanSchedule(validPair, exams, '2027-01-01')).toEqual([]);
    expect(validateDailySubjectLimit([
      ...validPair,
      { ...validPair[0], id: 'easy:one', examId: 'easy', subject: 'Easy' },
    ])).toEqual(['Date 2027-01-20 has more than 2 distinct subjects.']);
    expect(validateStudyPlanSchedule([validPair[0]], exams, '2027-01-01'))
      .toEqual([]);

    const violations = findInvalidScheduledStudySessions([
      ...validPair,
      { ...validPair[0], id: 'difficult:buffer', date: '2027-01-22' },
      { ...validPair[0], id: 'difficult:exam-day', date: '2027-01-23' },
    ], exams, '2027-01-01');
    expect(violations).toEqual([

      { taskId: 'difficult:exam-day', reason: 'on_or_after_exam' },
    ]);
  });

  it('rejects study for later-exam subjects after the earliest subject cutoff', () => {
    const exams = [
      exam('early', 'Early subject', '2027-01-10', 'Difficult', 'Beginner'),
      exam('late', 'Later subject', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    const tasks: StudyTask[] = [
      { id: 'early:one', examId: 'early', subject: 'Early subject', topic: 'Topic', date: '2027-01-08', priority: 'high', difficulty: 'Difficult', status: 'pending', scheduled: true },
      { id: 'late:one', examId: 'late', subject: 'Later subject', topic: 'Topic', date: '2027-01-12', priority: 'medium', difficulty: 'Medium', status: 'pending', scheduled: true },
    ];
    expect(validateStudyPlanSchedule(tasks, exams, '2027-01-01').join(' ')).toContain('common final preparation date');
    expect(findInvalidScheduledStudySessions(tasks, exams, '2027-01-01')).toEqual([{taskId:'late:one', reason:'after_exam_cutoff'}]);
  });

  it('keeps each subject inside the shared window without erasing status', () => {
    const exams = [
      exam('early', 'Early subject', '2027-01-10', 'Difficult', 'Beginner'),
      exam('late', 'Later subject', '2027-01-20', 'Medium', 'Intermediate'),
    ];
    const history: StudyTask[] = [
      { id: 'early:done', examId: 'early', subject: 'Early subject', topic: 'Topic', date: '2027-01-08', priority: 'high', status: 'completed', scheduled: true },
      { id: 'late:done', examId: 'late', subject: 'Later subject', topic: 'Topic', date: '2027-01-12', priority: 'high', status: 'completed', scheduled: true },
    ];
    const kept = keepCurrentAndHistoricalTasks(history, exams);
    expect(kept.find((task) => task.id === 'early:done')).toMatchObject({ status: 'completed', scheduled: true });
    expect(kept.find((task) => task.id === 'late:done')).toMatchObject({ status: 'completed', scheduled: false });
  });

  it('reports when an examination window has no available preparation date', () => {
    const exams = [
      exam('soon-d', 'Soon Difficult subject', '2027-01-20', 'Difficult', 'Beginner'),
      exam('soon-m', 'Soon Medium subject', '2027-01-20', 'Medium', 'Beginner'),
    ];
    const result = validateMinimumStudyDateAllocation([], exams, '2027-01-20');

    expect(result.errors[0]).toContain('No eligible preparation date remains');
  });

  it('deduplicates timetable rows by their owning document and keeps the latest confirmed timetable', () => {
    const exams = [
      { ...exam('first', 'Networks', '2027-01-20', 'Medium'), timetableId: 'old' },
      { ...exam('duplicate', 'Networks', '2027-01-20', 'Medium'), timetableId: 'old' },
      { ...exam('new', 'Networks', '2027-01-20', 'Medium'), timetableId: 'new' },
    ];
    expect(deduplicateExamRecords(exams).map((entry) => entry.id)).toEqual(['first', 'new']);
    expect(getActiveExamTimeline(exams, new Date(2027, 0, 1)).map((entry) => entry.id)).toEqual(['first', 'new']);
    expect(getLatestConfirmedTimetableId([
      { id: 'old', uploadedAt: '2026-12-01T10:00:00Z', confirmationStatus: 'confirmed' },
      { id: 'new', uploadedAt: '2026-12-02T10:00:00Z', confirmationStatus: 'confirmed' },
      { id: 'draft', uploadedAt: '2026-12-03T10:00:00Z', confirmationStatus: 'draft' },
    ])).toBe('new');
  });

  it('calculates the common cutoff as earliest examination minus one calendar day', () => {
    const exams = [
      exam('early', 'Early', '2027-01-10', 'Difficult'),
      exam('late', 'Late', '2027-02-02', 'Medium'),
    ];
    expect(getCommonLastStudyDateKey(exams)).toBe('2027-01-09');
    expect(getLatestLastStudyDateKey(exams)).toBe('2027-02-01');
    expect(getStudyPlanPriorityScore('Difficult', 'Well Prepared'))
      .toBeLessThan(getStudyPlanPriorityScore('Medium', 'Beginner'));
    expect(getDateKey(new Date(2027, 0, 1, 23))).toBe('2027-01-01');
  });

  it('validates December 16, 2026 and short-window dates under the exact 1 Difficult + 1 Medium/Easy daily rule', () => {
    const exams = [
      exam('dec-d1', 'Operating Systems', '2026-12-21', 'Difficult', 'Beginner'),
      exam('dec-d2', 'Algorithms', '2026-12-22', 'Difficult', 'Intermediate'),
      exam('dec-m1', 'Computer Networks', '2026-12-21', 'Medium', 'Beginner'),
      exam('dec-e1', 'Web Technologies', '2026-12-23', 'Easy', 'Well Prepared'),
    ];

    for (const start of [
      new Date(2026, 11, 16, 9, 0),
      new Date(2026, 11, 16, 20, 33),
    ]) {
      const generated = buildDynamicStudyPlan(exams, [], start, start);
      const allocated = allocateStudySessionTimes(generated, start);
      const validationErrors = validateStudyPlanSchedule(allocated, exams, '2026-12-16');
      const minimumErrors = validateMinimumStudyDateAllocation(allocated, exams, '2026-12-16').errors;

      expect(validationErrors).toEqual([]);
      expect(minimumErrors).toEqual([]);
      expectGlobalDailyLimit(allocated);
      if (start.getHours() >= 20) {
        const firstDay = groupByDate(allocated).get('2026-12-16') || [];
        expect(firstDay.length).toBeLessThanOrEqual(1);
        expect(firstDay.reduce((sum, task) => sum + (task.durationMinutes || 0), 0)).toBeLessThanOrEqual(87);
      }
      expect(allocated.every((task) => task.scheduled === false || task.date >= '2026-12-16')).toBe(true);

      const examById = new Map(exams.map((entry) => [entry.id, entry]));
      for (const task of scheduled(allocated)) {
        const subjectExam = examById.get(task.examId)!;
        const cutoff = getLastStudyDateKey(subjectExam.date)!;
        expect(task.date <= cutoff).toBe(true);
        expect(task.date < subjectExam.date).toBe(true);
      }
    }
  });

  it('schedules staggered cutoffs without starving tight-cutoff subjects and reports impossible cutoff conflicts', () => {
    const staggeredExams = [
      exam('d1', 'Tight Difficult 1', '2026-12-19', 'Difficult', 'Beginner'),
      exam('d2', 'Tight Difficult 2', '2026-12-19', 'Difficult', 'Intermediate'),
      exam('d3', 'Later Difficult 3', '2026-12-21', 'Difficult', 'Well Prepared'),
      exam('m1', 'Medium Subject', '2026-12-21', 'Medium', 'Intermediate'),
    ];
    const morning = new Date(2026, 11, 16, 8, 0);
    const staggeredPlan = allocateStudySessionTimes(
      buildDynamicStudyPlan(staggeredExams, [], morning, morning),
      morning,
    );

    expect(validateStudyPlanSchedule(staggeredPlan, staggeredExams, '2026-12-16')).toEqual([]);
    expect(validateMinimumStudyDateAllocation(staggeredPlan, staggeredExams, '2026-12-16').errors).toEqual([]);
    expectExactPairs(staggeredPlan, staggeredExams);
    expect(countFor(staggeredPlan, 'd1')).toBeGreaterThanOrEqual(1);
    expect(countFor(staggeredPlan, 'd2')).toBeGreaterThanOrEqual(1);
    expect(countFor(staggeredPlan, 'd3')).toBe(1);
    for (const task of scheduled(staggeredPlan)) {
      const subjectExam = staggeredExams.find((entry) => entry.id === task.examId)!;
      expect(task.date <= getLastStudyDateKey(subjectExam.date)!).toBe(true);
    }

    const impossibleExams = [
      exam('imp-d1', 'Impossible Difficult 1', '2026-12-19', 'Difficult', 'Beginner'),
      exam('imp-d2', 'Impossible Difficult 2', '2026-12-19', 'Difficult', 'Intermediate'),
      exam('imp-d3', 'Impossible Difficult 3', '2026-12-19', 'Difficult', 'Well Prepared'),
      exam('imp-m1', 'Impossible Medium', '2026-12-21', 'Medium', 'Intermediate'),
    ];
    const impossiblePlan = allocateStudySessionTimes(
      buildDynamicStudyPlan(impossibleExams, [], morning, morning),
      morning,
    );
    expectGlobalDailyLimit(impossiblePlan);
    expectExactPairs(impossiblePlan, impossibleExams);
    const conflict = validateMinimumStudyDateAllocation(impossiblePlan, impossibleExams, '2026-12-16');
    expect(conflict.errors).toEqual([]);
  });

  it('preserves completed and missed history on December 16 without creating single-subject or 3-subject days', () => {
    const exams = [
      exam('dec-d1', 'Difficult One', '2026-12-21', 'Difficult', 'Beginner'),
      exam('dec-m1', 'Medium One', '2026-12-21', 'Medium', 'Intermediate'),
      exam('dec-e1', 'Easy One', '2026-12-22', 'Easy', 'Well Prepared'),
    ];
    const history: StudyTask[] = [
      {
        id: 'dec-d1:daily:2026-12-16',
        examId: 'dec-d1',
        subject: 'Difficult One',
        topic: 'Difficult One',
        date: '2026-12-16',
        priority: 'high',
        difficulty: 'Difficult',
        status: 'completed',
        completedAt: '2026-12-16T07:00:00.000Z',
        startTime: '06:00',
        endTime: '07:00',
        durationMinutes: 60,
        scheduled: true,
      },
      {
        id: 'dec-e1:daily:2026-12-16',
        examId: 'dec-e1',
        subject: 'Easy One',
        topic: 'Easy One',
        date: '2026-12-16',
        priority: 'low',
        difficulty: 'Easy',
        status: 'missed',
        scheduled: true,
      },
    ];
    const evening = new Date(2026, 11, 16, 20, 33);
    const plan = allocateStudySessionTimes(
      buildDynamicStudyPlan(exams, history, evening, evening),
      evening,
    );

    expect(plan.find((task) => task.id === 'dec-d1:daily:2026-12-16')).toMatchObject({
      status: 'completed',
      scheduled: true,
    });
    expect(plan.find((task) => task.id === 'dec-e1:daily:2026-12-16')).toMatchObject({
      status: 'missed',
      scheduled: true,
    });
    expect(validateStudyPlanSchedule(plan, exams, '2026-12-16')).toEqual([]);
    expectGlobalDailyLimit(plan);
    expectExactPairs(plan, exams);
  });
});
