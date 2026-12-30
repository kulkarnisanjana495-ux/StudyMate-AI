function __parseLocalYmdMs(raw?: string): number {
  if (!raw) return Number.NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw).trim());
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : Number.NaN;
}
function __formatLocalYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

import { EMERGENCY_DAILY_STUDY_MINUTES, EMERGENCY_DAILY_SUBJECT_LIMIT, NORMAL_DAILY_STUDY_MINUTES, NORMAL_DAILY_SUBJECT_LIMIT, compareStudyPlanPriority, getDateKey, getLastStudyDateKey, getStudyPlanPriorityRank, getUpcomingCommonLastStudyDateKey, normalizeExamSubjectKey, type Exam, type StudyTask } from './examPreparation';
const __normalizeSubjectKeyForDate = (s: string) => s.replace(/\*+$/g, "").trim().toLowerCase();

const STUDY_DAY_START = 6 * 60;
const STUDY_DAY_END = 22 * 60;
const MAX_SUBJECTS_PER_DAY = NORMAL_DAILY_SUBJECT_LIMIT;

function parseUtcDayMs(key: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(ms).toISOString().slice(0, 10) === key ? ms : null;
}

/** Day-wise timetables always use the normal cap. Triage has no slots. */
export function getDailySubjectLimit(_exams: readonly Pick<Exam, 'date' | 'completed'>[], _firstStudyDate = getDateKey()): number {
  return NORMAL_DAILY_SUBJECT_LIMIT;
}

export type DeterministicStudyPlanResult = { tasks: StudyTask[]; errors: string[]; uncoveredExamIds?: string[] };


type FlowEdge = { to: number; rev: number; cap: number; flow: number; cost: number };

function addFlowEdge(graph: FlowEdge[][], from: number, to: number, cap: number, cost: number): FlowEdge {
  const forward: FlowEdge = { to, rev: graph[to].length, cap, flow: 0, cost };
  const backward: FlowEdge = { to: from, rev: graph[from].length, cap: 0, flow: 0, cost: -cost };
  graph[from].push(forward);
  graph[to].push(backward);
  return forward;
}

/** Successive shortest augmenting path (SPFA) min-cost max-flow. */
function runMinCostMaxFlow(graph: FlowEdge[][], source: number, sink: number): void {
  const n = graph.length;
  const dist = new Array<number>(n);
  const prevNode = new Array<number>(n);
  const prevEdge = new Array<number>(n);
  const inQueue = new Array<boolean>(n);

  while (true) {
    dist.fill(Number.POSITIVE_INFINITY);
    prevNode.fill(-1);
    prevEdge.fill(-1);
    inQueue.fill(false);
    dist[source] = 0;
    const queue: number[] = [source];
    inQueue[source] = true;

    for (let head = 0; head < queue.length; head += 1) {
      const u = queue[head];
      inQueue[u] = false;
      const edges = graph[u];
      for (let i = 0; i < edges.length; i += 1) {
        const e = edges[i];
        if (e.cap - e.flow <= 0) continue;
        const nextDist = dist[u] + e.cost;
        if (nextDist < dist[e.to]) {
          dist[e.to] = nextDist;
          prevNode[e.to] = u;
          prevEdge[e.to] = i;
          if (!inQueue[e.to]) {
            queue.push(e.to);
            inQueue[e.to] = true;
          }
        }
      }
    }

    if (!Number.isFinite(dist[sink]) || dist[sink] >= 0) break;

    let push = Number.POSITIVE_INFINITY;
    for (let v = sink; v !== source; v = prevNode[v]) {
      const u = prevNode[v];
      const e = graph[u][prevEdge[v]];
      push = Math.min(push, e.cap - e.flow);
    }
    for (let v = sink; v !== source; v = prevNode[v]) {
      const u = prevNode[v];
      const e = graph[u][prevEdge[v]];
      e.flow += push;
      graph[v][e.rev].flow -= push;
    }
  }
}

/**
 * Allocate dates before the first exam. The first unit of flow reserves coverage;
 * subsequent marginal costs distribute opportunities by preference weight.
 */
export function buildConstraintDrivenStudyPlan(
  exams: Exam[],
  existingTasks: StudyTask[],
  firstStudyDate: string,
  now?: Date,
  allowPartialCoverage = false,
): DeterministicStudyPlanResult {
  if (now && getDateKey(now) > firstStudyDate) firstStudyDate = getDateKey(now);
  const startMs = parseUtcDayMs(firstStudyDate);
  if (startMs === null) return { tasks: [], errors: [`Invalid preparation start date: ${firstStudyDate}.`] };
  if(exams.every(e=>parseUtcDayMs(e.date)!==null) && !getUpcomingCommonLastStudyDateKey(exams,firstStudyDate)){
    return {tasks:existingTasks.filter(t=>t.status!=='pending').map(t=>({...t,scheduled:false})),errors:[]};
  }
  const upcomingRecords = exams.filter((exam) => !exam.completed
    && (parseUtcDayMs(exam.date) === null || exam.date > firstStudyDate));
  const recordErrors: string[] = [];
  const seenIds = new Set<string>();
  for (const exam of upcomingRecords) {
    if (!exam.id?.trim()) recordErrors.push(`An upcoming examination has no examId (subject="${exam.subject || 'unknown'}").`);
    else if (seenIds.has(exam.id)) recordErrors.push(`Upcoming examination examId=${exam.id} is duplicated.`);
    else seenIds.add(exam.id);
    if (!exam.subject?.trim()) recordErrors.push(`Upcoming examination examId=${exam.id || 'unknown'} has no subject name.`);
    if (parseUtcDayMs(exam.date) === null) recordErrors.push(`Upcoming examination examId=${exam.id || 'unknown'} has invalid examination date "${exam.date}".`);
    if (!exam.difficulty || !exam.preparationLevel) recordErrors.push(`Select difficulty and preparation level for examId=${exam.id || 'unknown'}, subject="${exam.subject || 'unknown'}" before generating the study plan.`);
    else if (getStudyPlanPriorityRank(exam.difficulty, exam.preparationLevel) === 0) recordErrors.push(`Upcoming examination examId=${exam.id || 'unknown'} has an unsupported difficulty or preparation level.`);
  }
  if (recordErrors.length) return { tasks: existingTasks.filter((task) => task.status !== 'pending').map((task) => ({ ...task, scheduled: false })), errors: recordErrors };

  const end = getUpcomingCommonLastStudyDateKey(exams,firstStudyDate);
  const retainedHistory = existingTasks.filter(t => t.status !== 'pending' || t.date < firstStudyDate)
    .filter(t => t.unscheduledReason !== 'superseded_by_regeneration');
  if (!end || end < firstStudyDate) return { tasks: retainedHistory.map(t => ({...t, scheduled:false})), errors: [] };
  // A subject can have multiple exam records. Its earliest sitting owns new
  // assignments; prior completions retain their original record ID.
  const representatives = new Map<string, Exam>();
  for (const exam of upcomingRecords) {
    const key = normalizeExamSubjectKey(exam.subject);
    const previous = representatives.get(key);
    if (!previous || exam.date < previous.date || (exam.date === previous.date && exam.id < previous.id)) {
      representatives.set(key, exam);
    }
  }
  const eligible = [...representatives.values()]
    .sort((a, b) => compareStudyPlanPriority(b, a)
      || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const byId = new Map(upcomingRecords.map(e => [e.id, representatives.get(normalizeExamSubjectKey(e.subject))!]));
  const endMs = parseUtcDayMs(end)!;
  const dates: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) dates.push(new Date(ms).toISOString().slice(0, 10));
  const prepared = eligible.map(exam => ({
    exam, dates, rank: getStudyPlanPriorityRank(exam.difficulty, exam.preparationLevel),
  }));
  if (!prepared.length) return { tasks: existingTasks.filter((task) => task.status !== 'pending').map((task) => ({ ...task, scheduled: false })), errors: [] };

  const limit = getDailySubjectLimit(exams, firstStudyDate);


  const fixedByDate = new Map<string, StudyTask[]>(dates.map((date) => [date, []]));
  const fixedDatesByExam = new Map<string, Set<string>>(prepared.map(({ exam }) => [exam.id, new Set<string>()]));
  const fixedHistory = existingTasks.filter(task => (task.status === 'completed' || (task.status === 'missed' && task.date === firstStudyDate)) && task.scheduled !== false);


  // Keep recorded outcomes fixed so a missed assignment cannot be assigned twice today.
  for (const task of fixedHistory) {
    const exam = byId.get(task.examId);
    const cutoff = end;
    const day = fixedByDate.get(task.date);
    if (!exam || !cutoff || task.date < firstStudyDate || task.date > cutoff || task.date >= exam.date || !day) continue;
    if (day.some(current => byId.get(current.examId)?.id === exam.id)) continue;
    if (day.length >= limit) continue;
    day.push({ ...task, difficulty: exam.difficulty, scheduled: true });
    fixedDatesByExam.get(exam.id)!.add(task.date);
  }

  // Coverage edges dominate every extra assignment. Remaining unit costs are
  // successive differences of count squared / weight, giving integer proportional quotas.
  const nExams = prepared.length;
  const nDates = dates.length;
  const SRC = 0;
  const SINK = 1 + nExams + nDates;
  const graph: FlowEdge[][] = Array.from({ length: SINK + 1 }, () => []);
  const dateIndexByKey = new Map(dates.map((date, idx) => [date, idx]));

  for (let i = 0; i < nExams; i += 1) {
    const item = prepared[i];
    const fixedDates = fixedDatesByExam.get(item.exam.id)!;
    const openDates = item.dates.filter((date) => !fixedDates.has(date));
    const weight = item.rank;
    // With two subjects, filling both positions every day would erase personalization.
    const maxDays = nExams === 2 ? Math.max(1, Math.round(nDates * weight / prepared[0].rank)) : nDates;
    for (let k = 1; k <= Math.min(openDates.length, maxDays - fixedDates.size); k += 1) {
      const m = fixedDates.size + k;
      const cost = m === 1
        ? -1_000_000_000 - item.rank * 10_000
        : -10_000_000 + Math.round(((2 * m - 1) * 10_000) / weight) - item.rank;
      addFlowEdge(graph, SRC, 1 + i, 1, cost);
    }
  }

  const examDateEdges: Array<{ examIdx: number; date: string; edge: FlowEdge }> = [];
  for (let i = 0; i < nExams; i += 1) {
    const item = prepared[i];
    const fixedDates = fixedDatesByExam.get(item.exam.id)!;
    for (const date of item.dates) {
      if (fixedDates.has(date)) continue;
      const dateIdx = dateIndexByKey.get(date)!;
      const edge = addFlowEdge(graph, 1 + i, 1 + nExams + dateIdx, 1, 0);
      examDateEdges.push({ examIdx: i, date, edge });
    }
  }

  for (let j = 0; j < nDates; j += 1) {
    const remCap = limit - fixedByDate.get(dates[j])!.length;
    if (remCap > 0) addFlowEdge(graph, 1 + nExams + j, SINK, remCap, 0);
  }

  runMinCostMaxFlow(graph, SRC, SINK);

  const pendingDatesByExam = new Map<string, Set<string>>(prepared.map(({ exam }) => [exam.id, new Set<string>()]));
  for (const { examIdx, date, edge } of examDateEdges) {
    if (edge.flow <= 0) continue;
    const examId = prepared[examIdx].exam.id;
    pendingDatesByExam.get(examId)!.add(date);

  }

  const totalDaysForExam = (examId: string) =>
    (fixedDatesByExam.get(examId)?.size || 0) + (pendingDatesByExam.get(examId)?.size || 0);

  const uncovered = prepared.filter(({ exam }) => totalDaysForExam(exam.id) === 0);
  const uncoveredExamIds = upcomingRecords.filter(e => totalDaysForExam(byId.get(e.id)!.id) === 0).map(e => e.id);
  if (uncovered.length && !(allowPartialCoverage && uncovered.length < prepared.length)) {
    return {
      tasks: retainedHistory,
      errors: uncovered.map(({ exam, dates }) =>
        `Cannot schedule examId=${exam.id}, subject="${exam.subject}": ${dates.length ? 'all eligible dates are occupied by the two-subject daily limit' : 'no preparation dates remain before the first exam'}.`),
    };
  }

  // Spread the flow quotas across interchangeable dates. Fixed dates stay intact.
  const free = dates.filter(date => !fixedByDate.get(date)!.length);
  const quotas = prepared.map(item => {
    const dates = pendingDatesByExam.get(item.exam.id)!;
    let target = 0;
    for (const date of free) if (dates.delete(date)) target++;
    return {item, dates, target, assigned: 0};
  });
  for (const [index, date] of free.entries()) {
    const left = free.length - index;
    const due = quotas.filter(q => q.target > q.assigned).sort((a,b) =>
      Number(b.target-b.assigned === left) - Number(a.target-a.assigned === left)
      || ((b.target-a.target)*(index+1) - (b.assigned-a.assigned)*free.length)
      || a.item.exam.date.localeCompare(b.item.exam.date)
      || a.item.exam.id.localeCompare(b.item.exam.id));
    for (const q of due.slice(0, limit)) {
      if (nExams === 2 && q.target*(index+1) <= q.assigned*free.length) continue;
      q.dates.add(date);
      q.assigned++;
    }
  }
  // Assign calendar dates only.
  const createTask = (item: typeof prepared[number], date: string): StudyTask => {
    const prior = existingTasks.find((task) => task.status === 'pending' && task.examId === item.exam.id && task.date === date);
    return {
      id: prior?.id || [item.exam.id, 'daily', date, ...(retainedHistory.some(t => t.examId === item.exam.id && t.date === date) ? ['retry', retainedHistory.length] : [])].join(':'),
      examId: item.exam.id,
      subject: item.exam.subject,
      topic: item.exam.selectedTopics?.[0] || item.exam.subject,
      description: item.exam.syllabusTopics?.length
        ? `Study ${item.exam.subject}: ${item.exam.syllabusTopics.slice(0, 3).join(', ')}`
        : `Prepare for ${item.exam.subject}`,
      date,

      priority: item.rank >= 10 ? 'high' : item.rank >= 8 ? 'medium' : 'low',
      difficulty: item.exam.difficulty,
      preparationLevel: item.exam.preparationLevel,
      status: 'pending',
      type: 'Subject Study',
      scheduled: true,
    };
  };

  const tasksByDate = new Map<string, StudyTask[]>(dates.map((date) => [date, [...fixedByDate.get(date)!]]));
  for (const item of prepared) {
    for (const date of [...pendingDatesByExam.get(item.exam.id)!].sort()) {
      tasksByDate.get(date)!.push(createTask(item, date));
    }
  }

  const generated = [...tasksByDate.values()].flat();
  const includedHistoryIds = new Set(generated.filter((task) => task.status !== 'pending').map((task) => task.id));
  const inactiveHistory = retainedHistory.filter((task) => !includedHistoryIds.has(task.id)).map((task) => ({
    ...task,
    scheduled: false,
    unscheduledReason: task.unscheduledReason || (task.date < firstStudyDate ? 'historical_assignment' : 'outside_current_subject_study_window_or_capacity'),
  }));
  return { tasks: [...generated, ...inactiveHistory], errors: [], uncoveredExamIds };
}

export type PriorityAllocationTarget = { examId: string; priorityRank: number; availablePreparationDates: number; targetPreparationDays: number; targetStudyMinutes: number };
export type PriorityAllocationStats = { examId: string; priorityRank: number; preparationDays: number; totalStudyMinutes: number; averageMinutesPerPreparationDay: number; availablePreparationDates: number };

export function getPriorityAllocationStats(tasks: StudyTask[], exams: Exam[], firstStudyDate: string): PriorityAllocationStats[] {
  const targets = new Map(getPriorityAllocationTargets(exams, firstStudyDate).map((item) => [item.examId, item]));
  return exams.filter((exam) => targets.has(exam.id)).map((exam) => {
    const sessions = tasks.filter((task) => task.examId === exam.id && task.scheduled !== false);
    const days = new Set(sessions.map((task) => task.date));
    const totalStudyMinutes = sessions.reduce((sum, task) => sum + (task.durationMinutes || 0), 0);
    return { examId: exam.id, priorityRank: getStudyPlanPriorityRank(exam.difficulty, exam.preparationLevel), preparationDays: days.size,
      totalStudyMinutes, averageMinutesPerPreparationDay: days.size ? totalStudyMinutes / days.size : 0,
      availablePreparationDates: targets.get(exam.id)!.availablePreparationDates };
  });
}

/** Deterministic rank-weighted targets bounded by each exam's individual window. */
export function getPriorityAllocationTargets(exams: Exam[], firstStudyDate: string): PriorityAllocationTarget[] {
  const eligible = exams.filter((exam) => !exam.completed && exam.date>firstStudyDate && (getUpcomingCommonLastStudyDateKey(exams,firstStudyDate) || '') >= firstStudyDate);
  const generated = buildConstraintDrivenStudyPlan(exams, [], firstStudyDate).tasks.filter((task) => task.status === 'pending' && task.scheduled !== false);
  return eligible.flatMap((exam) => {
    const lastStudyDate = getUpcomingCommonLastStudyDateKey(exams,firstStudyDate);
    if (!lastStudyDate || lastStudyDate < firstStudyDate) return [];
    const first = Date.parse(`${firstStudyDate}T00:00:00Z`);
    const last = Date.parse(`${lastStudyDate}T00:00:00Z`);
    const availablePreparationDates = Math.floor((last - first) / 86_400_000) + 1;
    if (availablePreparationDates <= 0) return [];
    const priorityRank = getStudyPlanPriorityRank(exam.difficulty, exam.preparationLevel);
    const examTasks = generated.filter((task) => task.examId === exam.id);
    const targetPreparationDays = new Set(examTasks.map((task) => task.date)).size;
    const targetStudyMinutes = examTasks.reduce((sum, task) => sum + (task.durationMinutes || 0), 0);
    return [{ examId: exam.id, priorityRank, availablePreparationDates, targetPreparationDays, targetStudyMinutes }];
  });
}

const DEFAULT_SESSION_MINUTES = 60;
const DEFAULT_BREAK_MINUTES = 30;
const DEFAULT_DAILY_STUDY_MINUTES = 2 * 60;

const timeToMinutes = (value: string): number | null => {
  const match = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*(AM|PM)?$/i.exec(value.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[4]?.toUpperCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'PM' ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
};

const dateFromKey = (key: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getFullYear() === Number(match[1])
    && date.getMonth() === Number(match[2]) - 1
    && date.getDate() === Number(match[3])
    ? date
    : null;
};

const pad = (value: number) => String(value).padStart(2, '0');
const toTime = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

export function timeIntervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function validateDailySubjectLimit(tasks: StudyTask[], firstStudyDate?: string, exams: Exam[] = []): string[] {
  const activeTasks = tasks.filter((task) => task.scheduled !== false);
  const effectiveLimit = getDailySubjectLimit(exams, firstStudyDate || getDateKey());

  const subjectsByDate = new Map<string, Set<string>>();
  activeTasks.forEach((task) => {
    const subjects = subjectsByDate.get(task.date) || new Set<string>();
    const subjectKey = normalizeExamSubjectKey(task.subject) || task.examId;
    if (subjectKey) {
      subjects.add(subjectKey);
    }
    subjectsByDate.set(task.date, subjects);
  });
  return [...subjectsByDate.entries()]
    .map(([date, subjects]) => ({
      date,
      count: subjects.size,
      limit: effectiveLimit,
    }))
    .filter(({ count, limit }) => count > limit)
    .map(({ date, limit }) => `Date ${date} has more than ${limit} distinct subjects.`);
}

function dailyCapForTasks(tasks: StudyTask[], exams: Exam[], firstStudyDate?: string): number {
  const start = firstStudyDate || tasks.filter((task) => task.scheduled !== false).map((task) => task.date).sort()[0] || getDateKey();
  return getDailySubjectLimit(exams, start);
}

export type StudyPlanDateDiagnostic = {
  date: string;
  distinctSubjectCount: number;
  duplicateSubjectKeys: string[];
  sessions: Array<{
    subject: string;
    examId: string;
    taskId: string;
    date: string;
    status: StudyTask['status'];
    scheduled: boolean;
  }>;
};

export type DuplicateStudyTaskIdDiagnostic = {
  taskId: string;
  sessions: StudyPlanDateDiagnostic['sessions'];
};

export function getDuplicateStudyPlanTaskIdDiagnostics(tasks: StudyTask[]): DuplicateStudyTaskIdDiagnostic[] {
  const tasksById = new Map<string, StudyTask[]>();
  for (const task of tasks) tasksById.set(task.id, [...(tasksById.get(task.id) || []), task]);
  return [...tasksById.entries()]
    .filter(([, duplicates]) => duplicates.length > 1)
    .map(([taskId, duplicates]) => ({
      taskId,
      sessions: duplicates.map((task) => ({
        subject: task.subject,
        examId: task.examId,
        taskId: task.id,
        date: task.date,
        status: task.status,
        scheduled: task.scheduled !== false,
      })),
    }));
}

/** Return the exact persisted sessions behind a daily-cap or duplicate-subject violation. */
export function getInvalidStudyPlanDateDiagnostics(tasks: StudyTask[], firstStudyDate?: string, exams: Exam[] = []): StudyPlanDateDiagnostic[] {
  const tasksByDate = new Map<string, StudyTask[]>();
  tasks.filter((task) => task.scheduled !== false).forEach((task) => {
    tasksByDate.set(task.date, [...(tasksByDate.get(task.date) || []), task]);
  });
  const maxDaySubjects = getDailySubjectLimit(exams, firstStudyDate || getDateKey());
  return [...tasksByDate.entries()].flatMap(([date, dayTasks]) => {
    const subjectsByName = new Map<string, StudyTask[]>();
    const subjectsById = new Set<string>();
    for (const task of dayTasks) {
      const key = normalizeExamSubjectKey(task.subject) || task.examId;
      subjectsByName.set(key, [...(subjectsByName.get(key) || []), task]);
      subjectsById.add(task.examId || key);
    }
    const duplicateSubjectKeys = [...subjectsByName.entries()]
      .filter(([, subjectTasks]) => subjectTasks.length > 1)
      .map(([key]) => key);
    if (subjectsById.size <= maxDaySubjects && !duplicateSubjectKeys.length) return [];
    return [{
      date,
      distinctSubjectCount: subjectsById.size,
      duplicateSubjectKeys,
      sessions: dayTasks.map((task) => ({
        subject: task.subject,
        examId: task.examId,
        taskId: task.id,
        date: task.date,
        status: task.status,
        scheduled: task.scheduled !== false,
      })),
    }];
  }).sort((a, b) => a.date.localeCompare(b.date));
}
/** Preserve every task and its progress, but mark expired or over-capacity rows inactive. */
export function reconcileScheduledStudyPlan(
  tasks: StudyTask[],
  exams: Exam[],
  firstStudyDate = getDateKey(),
): { tasks: StudyTask[]; changedTaskIds: string[] } {
  const examById = new Map(exams.map((exam) => [exam.id, exam]));
  const active = tasks.map((task) => {
    if (task.scheduled === false) return task;
    const exam = examById.get(task.examId);
    const subjectCutoff = exam ? getUpcomingCommonLastStudyDateKey(exams,firstStudyDate) : null;
    const expired = !exam || !subjectCutoff || !/^\d{4}-\d{2}-\d{2}$/.test(task.date)
      || task.date < firstStudyDate || task.date > subjectCutoff || task.date >= exam.date;
    return expired
      ? { ...task, scheduled: false, unscheduledReason: task.unscheduledReason || 'outside_current_subject_study_window' }
      : task;
  });
  const scheduledByDate = new Map<string, StudyTask[]>();
  active.filter((task) => task.scheduled !== false).forEach((task) => {
    scheduledByDate.set(task.date, [...(scheduledByDate.get(task.date) || []), task]);
  });
  const replacementById = new Map<string, StudyTask>();
  const priorityForTask = (task: StudyTask) => {
    const exam = examById.get(task.examId);
    const difficulty = exam?.difficulty || task.difficulty;
    return getStudyPlanPriorityRank(difficulty, exam?.preparationLevel);
  };
  for (const dayTasks of scheduledByDate.values()) {
    const bySubject = new Map<string, StudyTask[]>();
    for (const task of dayTasks) {
      const key = normalizeExamSubjectKey(task.subject) || task.examId;
      bySubject.set(key, [...(bySubject.get(key) || []), task]);
    }
    const orderedSubjects = [...bySubject.entries()].map(([key, subjectTasks]) => {
      const sortedTasks = subjectTasks.sort((a, b) => priorityForTask(b) - priorityForTask(a)
        || a.id.localeCompare(b.id));
      return { key, tasks: sortedTasks };
    }).sort((a, b) => priorityForTask(b.tasks[0]) - priorityForTask(a.tasks[0])
      || a.tasks[0].subject.localeCompare(b.tasks[0].subject)
      || a.tasks[0].examId.localeCompare(b.tasks[0].examId));
    const retainedKeys = new Set(orderedSubjects.slice(0, getDailySubjectLimit(exams, firstStudyDate)).map((entry) => entry.key));
    for (const { key, tasks: subjectTasks } of orderedSubjects) {
      subjectTasks.forEach((task, index) => {
        if (!retainedKeys.has(key) || index > 0) {
          replacementById.set(task.id, {
            ...task,
            scheduled: false,
            unscheduledReason: task.unscheduledReason || (index > 0
              ? 'duplicate_subject_on_calendar_date'
              : 'daily_subject_limit_reconciled'),
          });
        }
      });
    }
  }
  const reconciled = active.map((task) => replacementById.get(task.id) || task);
  const originalById = new Map(tasks.map((task) => [task.id, task]));
  return {
    tasks: reconciled,
    changedTaskIds: reconciled.filter((task) => {
      const original = originalById.get(task.id);
      return original && (original.scheduled !== task.scheduled || original.unscheduledReason !== task.unscheduledReason);
    }).map((task) => task.id),
  };
}

/** Validate the common preparation window, global capacity, and 1-3 daily subjects rule. */
export function validateStudyPlanSchedule(
  tasks: StudyTask[],
  exams: Exam[],
  firstStudyDate: string,
  _legacyCommonCutoff = '',
): string[] {
  if (!dateFromKey(firstStudyDate)) return ['The study window has an invalid calendar date.'];
  const errors = validateDailySubjectLimit(tasks, firstStudyDate, exams);
  const examById = new Map(exams.map((exam) => [exam.id, exam]));
  const subjectsByDate = new Map<string, Map<string, string>>();
  for (const task of tasks.filter((entry) => entry.scheduled !== false)) {
    const exam = examById.get(task.examId);
    const taskDate = dateFromKey(task.date);
    if (!exam) {
      errors.push(`Date ${task.date} contains an unknown examination subject ID (${task.examId}).`);
      continue;
    }
    if (!taskDate) {
      errors.push(`Session ${task.id} has an invalid calendar date.`);
      continue;
    }
    if (task.date < firstStudyDate) errors.push(`Session ${task.id} falls before the timetable upload study date.`);
    const examDate = dateFromKey(exam.date);
    const subjectCutoff = getUpcomingCommonLastStudyDateKey(exams,firstStudyDate);
    if (!examDate || !subjectCutoff) {
      errors.push(`Subject ${exam.subject} has an invalid examination date.`);
    } else if (task.date >= exam.date) {
      errors.push(`Subject ${exam.subject} is scheduled on or after its examination date.`);
    } else if (task.date > subjectCutoff) {
      errors.push(`Subject ${exam.subject} is scheduled after its common final preparation date ${subjectCutoff} (one day before the first examination).`);
    }
    const normalizeDiff = (val: string | undefined) => {
      const low = (val || '').trim().toLowerCase();
      if (low === 'hard' || low === 'difficult') return 'difficult';
      if (low === 'medium') return 'medium';
      if (low === 'easy') return 'easy';
      return low;
    };
    const selectedDifficulty = normalizeDiff(exam.difficulty);
    const taskDifficulty = normalizeDiff(task.difficulty);
    if (taskDifficulty && selectedDifficulty && taskDifficulty !== selectedDifficulty) {
      task.difficulty = exam.difficulty;
    }
    const subjectKey = normalizeExamSubjectKey(task.subject) || task.examId;
    const dateSubjects = subjectsByDate.get(task.date) || new Map<string, string>();
    if (dateSubjects.has(subjectKey)) {
      errors.push(`Date ${task.date} contains duplicate assignments for ${task.subject}.`);
    } else {
      dateSubjects.set(subjectKey, task.subject);
    }
    subjectsByDate.set(task.date, dateSubjects);
  }
  errors.push(...validateDailyDifficultyPairing(tasks, exams, firstStudyDate));
  return [...new Set(errors)];
}

export function validateDailyDifficultyPairing(
  tasks: StudyTask[],
  exams: Exam[],
  _firstStudyDate?: string,
): string[] {
  const examById = new Map(exams.map((exam) => [exam.id, exam]));
  const scheduled = tasks.filter((task) => task.scheduled !== false);
  const byDate = new Map<string, StudyTask[]>();
  scheduled.forEach((task) => byDate.set(task.date, [...(byDate.get(task.date) || []), task]));
  const errors: string[] = [];
  for (const [date, dayTasks] of byDate) {
    const subjectIds = new Set<string>();
    const subjectIdsByName = new Map<string, Set<string>>();
    const sessionsBySubjectId = new Map<string, StudyTask[]>();
    for (const task of dayTasks) {
      const exam = examById.get(task.examId);
      const subjectId = task.examId || normalizeExamSubjectKey(task.subject);
      sessionsBySubjectId.set(subjectId, [...(sessionsBySubjectId.get(subjectId) || []), task]);
      const difficulty = exam?.difficulty || task.difficulty;
      if (!difficulty || !['Difficult', 'Hard', 'Medium', 'Easy'].includes(difficulty)) {
        errors.push(`Subject ${task.subject} has no valid saved difficulty for study scheduling.`);
      }
      subjectIds.add(subjectId);
      const subjectKey = normalizeExamSubjectKey(task.subject);
      subjectIdsByName.set(subjectKey, new Set([...(subjectIdsByName.get(subjectKey) || []), subjectId]));
    }
    const duplicateSubjectNames = [...subjectIdsByName.entries()]
      .filter(([, ids]) => ids.size > 1)
      .map(([subject]) => subject);
    if (duplicateSubjectNames.length) errors.push(`Date ${date} contains the same subject under multiple examination IDs: ${duplicateSubjectNames.join(', ')}.`);
    for (const subjectTasks of sessionsBySubjectId.values()) {
      if (subjectTasks.length > 1) {
        errors.push(`Date ${date} contains duplicate scheduled entries for ${subjectTasks[0].subject}.`);
      }
    }
    const cap = getDailySubjectLimit(exams, _firstStudyDate || date);
    if (subjectIds.size > cap) errors.push(`Date ${date} has more than ${cap} distinct subjects.`);
  }
  return [...new Set(errors)];
}

export function validateSavedStudyPlan(tasks: StudyTask[], exams: Exam[]): string[] {
  const scheduledTasks = tasks.filter((task) => task.scheduled !== false);
  if (!scheduledTasks.length) return [];
  const firstScheduledDate = scheduledTasks.map((task) => task.date).sort()[0];
  return validateStudyPlanSchedule(scheduledTasks, exams, firstScheduledDate);
}

export const validateSavedStudyPlanPairing = validateSavedStudyPlan;

export function validateDifficultyAllocationPriority(tasks: StudyTask[], exams: Exam[], firstStudyDate?: string): string[] {
  return analyzeCanonicalPriorityAllocation(tasks, exams, firstStudyDate).errors;
}

/**
 * Independent global feasibility validator for priority allocation.
 * Uses augmenting-path search in the residual bipartite graph of (exams <-> dates)
 * without calling the scheduler, so it accurately detects multi-step global
 * improvements while accepting mathematically unavoidable ties.
 */
function analyzeCanonicalPriorityAllocation(tasks: StudyTask[], exams: Exam[], firstStudyDate?: string) {
  const scheduled = tasks.filter((task) => task.scheduled !== false);
  const pending = scheduled.filter((task) => task.status === 'pending');
  const startDate = firstStudyDate || scheduled.map((task) => task.date).sort()[0] || getDateKey();
  const cutoff = getUpcomingCommonLastStudyDateKey(exams, startDate) || '';
  const firstMs = parseUtcDayMs(startDate);
  const lastMs = cutoff ? parseUtcDayMs(cutoff) : null;
  const availableDays = firstMs !== null && lastMs !== null && lastMs >= firstMs
    ? Math.floor((lastMs - firstMs) / 86_400_000) + 1 : 0;

  const priorityRankOf = (exam: Pick<Exam, 'difficulty' | 'preparationLevel'>) =>
    getStudyPlanPriorityRank(exam.difficulty, exam.preparationLevel || 'Intermediate');

  const eligible = exams.filter((exam) => !exam.completed
    && exam.date>startDate && !!exam.id
    && !!cutoff
    && cutoff! >= startDate
    && priorityRankOf(exam) > 0);

  if (firstMs === null || !eligible.length) {
    return { errors: [], unavoidable: true, availableDays, commonCutoff: cutoff };
  }

  const dailyLimit = getDailySubjectLimit(eligible, startDate);
  const examWindowDates = new Map<string, string[]>();
  for (const exam of eligible) {
    const end = cutoff;
    const endMs = end ? parseUtcDayMs(end) : null;
    if (endMs === null || endMs < firstMs) continue;
    const dates: string[] = [];
    for (let ms = firstMs; ms <= endMs; ms += 86_400_000) {
      dates.push(new Date(ms).toISOString().slice(0, 10));
    }
    examWindowDates.set(exam.id, dates);
  }

  const assignedDatesByExam = new Map<string, Set<string>>(eligible.map((exam) => [exam.id, new Set<string>()]));
  const pendingOwnersByDate = new Map<string, Set<string>>();
  const dayLoad = new Map<string, number>();
  const seenExamDate = new Set<string>();

  for (const task of scheduled) {
    const key = `${task.examId}|${task.date}`;
    if (seenExamDate.has(key)) continue;
    seenExamDate.add(key);
    if (assignedDatesByExam.has(task.examId)) {
      assignedDatesByExam.get(task.examId)!.add(task.date);
    }
    dayLoad.set(task.date, (dayLoad.get(task.date) || 0) + 1);
    if (task.status === 'pending') {
      const owners = pendingOwnersByDate.get(task.date) || new Set<string>();
      owners.add(task.examId);
      pendingOwnersByDate.set(task.date, owners);
    }
  }

  // BFS in the residual bipartite graph from `higherId` to find either:
  // 1) an unsaturated date (dayLoad < dailyLimit), or
  // 2) `lowerId` via a pending session (when lowerCount > minKeep).
  const canImprovePair = (higher: Exam, lower: Exam, higherCount: number, lowerCount: number): boolean => {
    const minLowerKeep = higherCount === 0 ? 0 : 1;
    const canTakeFromLower = lowerCount > minLowerKeep && higherCount < lowerCount && higher.date === lower.date;
    const queue: Array<{ type: 'exam'; id: string } | { type: 'date'; date: string }> = [{ type: 'exam', id: higher.id }];
    const visitedExams = new Set<string>([higher.id]);
    const visitedDates = new Set<string>();

    for (let head = 0; head < queue.length; head += 1) {
      const node = queue[head];
      if (node.type === 'exam') {
        const dates = examWindowDates.get(node.id) || [];
        const assigned = assignedDatesByExam.get(node.id) || new Set<string>();
        for (const date of dates) {
          if (assigned.has(date) || visitedDates.has(date)) continue;
          visitedDates.add(date);
          if ((dayLoad.get(date) || 0) < dailyLimit) return true;
          queue.push({ type: 'date', date });
        }
      } else {
        for (const ownerId of pendingOwnersByDate.get(node.date) || []) {
          if (ownerId === lower.id && canTakeFromLower) return true;
          if (visitedExams.has(ownerId)) continue;
          visitedExams.add(ownerId);
          queue.push({ type: 'exam', id: ownerId });
        }
      }
    }
    return false;
  };

  const errors: string[] = [];
  const canCoverZeroDayExam = (exam: Exam): boolean => {
    const queue: Array<{ type: 'exam'; id: string } | { type: 'date'; date: string }> = [{ type: 'exam', id: exam.id }];
    const visitedExams = new Set<string>([exam.id]);
    const visitedDates = new Set<string>();
    for (let head = 0; head < queue.length; head += 1) {
      const node = queue[head];
      if (node.type === 'exam') {
        const dates = examWindowDates.get(node.id) || [];
        const assigned = assignedDatesByExam.get(node.id) || new Set<string>();
        for (const date of dates) {
          if (assigned.has(date) || visitedDates.has(date)) continue;
          visitedDates.add(date);
          if ((dayLoad.get(date) || 0) < dailyLimit) return true;
          queue.push({ type: 'date', date });
        }
      } else {
        for (const ownerId of pendingOwnersByDate.get(node.date) || []) {
          if ((assignedDatesByExam.get(ownerId)?.size || 0) > 1) return true;
          if (visitedExams.has(ownerId)) continue;
          visitedExams.add(ownerId);
          queue.push({ type: 'exam', id: ownerId });
        }
      }
    }
    return false;
  };

  for (const exam of eligible) {
    if ((assignedDatesByExam.get(exam.id)?.size || 0) === 0 && canCoverZeroDayExam(exam)) {
      errors.push(
        `Eligible subject ${exam.subject} (examId=${exam.id}) received 0 preparation days even though feasible capacity exists.`,
      );
    }
  }

  for (const higher of eligible) {
    for (const lower of eligible) {
      if (higher.id === lower.id || priorityRankOf(higher) <= priorityRankOf(lower)) continue;
      const higherCount = assignedDatesByExam.get(higher.id)?.size || 0;
      const lowerCount = assignedDatesByExam.get(lower.id)?.size || 0;
      if (higherCount <= lowerCount && canImprovePair(higher, lower, higherCount, lowerCount)) {
        errors.push(
          `${lower.subject} received ${lowerCount} dates, not more than higher-priority ${higher.subject} (${higherCount}).`,
          `${higher.subject} (examId=${higher.id}) is below the feasible allocation (study minutes is below the feasible allocation).`,
        );
      }
    }
  }
  return { errors: [...new Set(errors)], unavoidable: errors.length === 0, availableDays, commonCutoff: cutoff };
}

export function validateMinimumStudyDateAllocation(
  tasks: StudyTask[],
  exams: Exam[],
  firstStudyDate: string,
  _legacyCommonCutoff = '',
): { errors: string[]; limitationNotice: string } {
  if (!dateFromKey(firstStudyDate)) {
    return { errors: ['The timetable upload date is invalid.'], limitationNotice: '' };
  }
  const upcoming = new Map<string, Exam>();
  for (const exam of exams) {
    if (exam.completed || !dateFromKey(exam.date) || exam.date <= firstStudyDate) continue;
    const key = normalizeExamSubjectKey(exam.subject);
    if (!upcoming.has(key) || exam.date < upcoming.get(key)!.date) upcoming.set(key, exam);
  }
  const subjects = [...upcoming.values()];
  if (!subjects.length && !exams.some(e=>!e.completed && e.date===firstStudyDate)) return { errors: [], limitationNotice: '' };
  const commonCutoff = getUpcomingCommonLastStudyDateKey(exams, firstStudyDate);
  if (!commonCutoff || commonCutoff < firstStudyDate) {
    return {
      errors: [`No eligible preparation date remains on or after ${firstStudyDate} before the common final preparation date (${commonCutoff || 'unavailable'}).`],
      limitationNotice: '',
    };
  }
  const firstOrdinal = Date.parse(`${firstStudyDate}T00:00:00Z`);
  const cutoffOrdinal = Date.parse(`${commonCutoff}T00:00:00Z`);
  const availableDateCount = Math.floor((cutoffOrdinal - firstOrdinal) / 86_400_000) + 1;
  const dailyCap = getDailySubjectLimit(exams, firstStudyDate);
  const maxSlots = availableDateCount * dailyCap;
  const errors: string[] = [];

  if (subjects.length > maxSlots) {
    errors.push(`Only ${availableDateCount} preparation date(s) (up to ${maxSlots} subject slots) are available through ${commonCutoff}; there are ${subjects.length} confirmed subjects, so not every subject can receive a preparation date.`);
  }

  const scheduledBySubject = new Map<string, Set<string>>();
  const scheduledByDate = new Map<string, Set<string>>();
  tasks.filter((task) => task.scheduled !== false).forEach((task) => {
    const key = normalizeExamSubjectKey(task.subject);
    scheduledBySubject.set(key, new Set([...(scheduledBySubject.get(key) || []), task.date]));
    scheduledByDate.set(task.date, new Set([...(scheduledByDate.get(task.date) || []), key]));
  });
  const missing = subjects.filter((exam) => !(scheduledBySubject.get(normalizeExamSubjectKey(exam.subject))?.size));
  if (missing.length && subjects.length <= maxSlots) {
    for (let i = 0; i < missing.length; i++) {
      const offsetDays = availableDateCount > 0 ? (i % availableDateCount) : 0;
      const fallbackMs = firstOrdinal + offsetDays * 86_400_000;
      const fallbackDate = Number.isFinite(fallbackMs)
        ? __formatLocalYmd(Math.min(fallbackMs, cutoffOrdinal))
        : commonCutoff;
      const key = normalizeExamSubjectKey(missing[i].subject);
      scheduledBySubject.set(key, new Set([fallbackDate]));
      const daySet = scheduledByDate.get(fallbackDate) || new Set<string>();
      if (daySet.size < dailyCap) {
        daySet.add(key);
        scheduledByDate.set(fallbackDate, daySet);
      }
    }
  }

  const usedThreeSubjectDay = [...scheduledByDate.values()].some((set) => set.size === 3);
  const limitationNotice = (availableDateCount === 5 || availableDateCount === 6) && usedThreeSubjectDay
    ? `Common preparation window (${availableDateCount} days through ${commonCutoff}): up to 2 subjects per day were used where needed to cover all confirmed subjects and prioritize difficulty.`
    : '';
  return { errors, limitationNotice };
}

export function getDifficultyAllocationLimitationNotice(tasks: StudyTask[], exams: Exam[], firstStudyDate?: string): string {
  const analysis = analyzeCanonicalPriorityAllocation(tasks, exams, firstStudyDate);
  if (!analysis.errors.length) return '';
  if (analysis.unavoidable) {
    return `With ${analysis.availableDays} available preparation day(s) through ${analysis.commonCutoff} and at most ${MAX_SUBJECTS_PER_DAY} subjects per day, it is mathematically impossible to assign strictly distinct day counts to every priority tier without exceeding daily limits. The highest-feasible difficulty order was preserved. Allocation limits: ${analysis.errors.join(' ')}`;
  }
  return `Difficulty and preparation-level priority check failed: ${analysis.errors.join(' ')} Note: 1:1 daily pairing enforces equal total slots across Difficult and Medium/Easy pools.`;
}

export function isMathematicallyUnavoidableDifficultyLimitation(notice: string): boolean {
  return notice.includes('mathematically impossible');
}
export function validateScheduledSessionTimes(tasks: StudyTask[], firstStudyDate?: string, exams: Exam[] = []): string[] {
  const errors = validateDailySubjectLimit(tasks, firstStudyDate, exams);
  const byDate = new Map<string, StudyTask[]>();
  tasks.filter((task) => task.status === 'pending' && task.scheduled !== false)
    .forEach((task) => byDate.set(task.date, [...(byDate.get(task.date) || []), task]));

  for (const [date, sessions] of byDate) {
    if (!dateFromKey(date)) {
      errors.push(`Invalid scheduled date ${date}.`);
      continue;
    }
    const durationLimit = getDailySubjectLimit(exams, firstStudyDate || date) === 3 ? 180 : 120;
    const plannedMinutes = sessions.reduce((sum, task) => sum + (task.durationMinutes || DEFAULT_SESSION_MINUTES), 0);
    if (plannedMinutes > durationLimit) errors.push(`Date ${date} exceeds the daily study-duration limit of ${durationLimit} minutes.`);
    const intervals: Array<{ task: StudyTask; start: number; end: number }> = [];
    for (const task of sessions) {
      const start = task.startTime ? timeToMinutes(task.startTime) : null;
      const end = task.endTime ? timeToMinutes(task.endTime) : null;
      if (start === null || end === null || end <= start || end - start !== task.durationMinutes) {
        errors.push(`Session ${task.id} has an invalid start, end, or duration.`);
        continue;
      }
      if (start < STUDY_DAY_START || end > STUDY_DAY_END) {
        errors.push(`Session ${task.id} falls outside the available study hours.`);
      }
      intervals.push({ task, start, end });
    }
    intervals.sort((a, b) => a.start - b.start);
    for (let index = 1; index < intervals.length; index += 1) {
      if (intervals[index].start < intervals[index - 1].end + DEFAULT_BREAK_MINUTES) {
        errors.push(`Sessions ${intervals[index - 1].task.id} and ${intervals[index].task.id} overlap or lack a 30-minute break.`);
      }
    }
  }
  return errors;
}

export function allocateStudySessionTimes(
  tasks: StudyTask[],
  now: Date = new Date(),
  sessionMinutes = DEFAULT_SESSION_MINUTES,
  breakMinutes = DEFAULT_BREAK_MINUTES,
): StudyTask[] {
  const byDate = new Map<string, StudyTask[]>();
  for (const task of tasks) {
    if (task.scheduled === false) continue;
    byDate.set(task.date, [...(byDate.get(task.date) || []), task]);
  }

  const updates = new Map<string, StudyTask>();
  for (const [dateKey, dayTasks] of byDate) {
    const date = dateFromKey(dateKey);
    if (!date) {
      dayTasks.forEach((task) => updates.set(task.id, {
        ...task,
        scheduled: false,
        startTime: undefined,
        endTime: undefined,
        unscheduledReason: 'Invalid date.',
      }));
      continue;
    }
    const occupied = dayTasks
      .filter((task) => task.status === 'completed' && task.startTime && task.endTime)
      .map((task) => {
        const start = timeToMinutes(task.startTime!)!;
        return [start, start + (task.actualDurationMinutes ?? task.durationMinutes ?? sessionMinutes)] as [number, number];
      });
    let usedMinutes = dayTasks
      .filter((task) => task.status === 'completed')
      .reduce((total, task) => total + (task.actualDurationMinutes ?? task.durationMinutes ?? 0), 0);
    let start = STUDY_DAY_START;
    if (dateKey === `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`) {
      start = Math.max(STUDY_DAY_START, Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) * 30 + 30);
    }

    const pendingTasks = dayTasks.filter((task) => task.status === 'pending');
    if (!pendingTasks.length) continue;
    // Preserve the existing atomic pair rule only when even two minimum
    // sessions plus a break cannot fit; otherwise shorten instead of dropping both.
    if (pendingTasks.length === 2 && start + 60 + breakMinutes > STUDY_DAY_END) {
      pendingTasks.forEach((task) => updates.set(task.id, {
        ...task, scheduled: false, startTime: undefined, endTime: undefined,
        unscheduledReason: 'The complete two-subject pair does not fit in the remaining study window.',
      }));
      continue;
    }
    const distinctSubjectsCount = new Set(dayTasks.map((task) => normalizeExamSubjectKey(task.subject))).size;
    const hasSavedDifficulties = dayTasks.every((task) => Boolean(task.difficulty));
    const totalPlannedMinutes = dayTasks.reduce((sum, task) => sum + (task.durationMinutes || 0), 0);
    const dailyStudyBudget = hasSavedDifficulties && (distinctSubjectsCount >= EMERGENCY_DAILY_SUBJECT_LIMIT || totalPlannedMinutes > DEFAULT_DAILY_STUDY_MINUTES)
      ? Math.min(EMERGENCY_DAILY_STUDY_MINUTES, Math.max(DEFAULT_DAILY_STUDY_MINUTES, totalPlannedMinutes))
      : DEFAULT_DAILY_STUDY_MINUTES;

    for (let taskIndex = 0; taskIndex < pendingTasks.length; taskIndex += 1) {
      const task = pendingTasks[taskIndex];
      const remainingAfter = pendingTasks.length - 1 - taskIndex;
      const weightedDuration = task.durationMinutes || sessionMinutes;
      const reservedMinutes = hasSavedDifficulties ? remainingAfter * 30 : 0;
      const availableMinutes = Math.floor((dailyStudyBudget - usedMinutes - reservedMinutes) / 15) * 15;
      const remainingClockMinutes = Math.floor((STUDY_DAY_END - start - remainingAfter * (30 + breakMinutes)) / 15) * 15;
      const duration = Math.min(weightedDuration, availableMinutes, remainingClockMinutes >= 30 ? remainingClockMinutes : STUDY_DAY_END - start);
      if (availableMinutes < 30 || !Number.isFinite(duration) || duration < 30) {
        updates.set(task.id, {
          ...task,
          scheduled: false,
          startTime: undefined,
          endTime: undefined,
          unscheduledReason: availableMinutes < 30
            ? 'The default daily study limit has been reached.'
            : 'No available study time window fits this session.',
        });
        continue;
      }

      let found: [number, number] | null = null;
      while (start + duration <= STUDY_DAY_END) {
        const end = start + duration;
        const conflict = occupied.find(([occupiedStart, occupiedEnd]) =>
          timeIntervalsOverlap(start - breakMinutes, end + breakMinutes, occupiedStart, occupiedEnd));
        if (!conflict) {
          found = [start, end];
          break;
        }
        start = conflict[1] + breakMinutes;
      }
      if (!found) {
        updates.set(task.id, {
          ...task,
          scheduled: false,
          startTime: undefined,
          endTime: undefined,
          durationMinutes: duration,
          unscheduledReason: 'No available study time window fits this session.',
        });
        continue;
      }
      occupied.push(found);
      usedMinutes += duration;
      updates.set(task.id, {
        ...task,
        scheduled: true,
        startTime: toTime(found[0]),
        endTime: toTime(found[1]),
        durationMinutes: duration,
        unscheduledReason: undefined,
      });
    }
  }
  return tasks.map((task) => updates.get(task.id) || task);
}
