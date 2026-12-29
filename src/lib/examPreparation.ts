import {examPeriod} from '../../supabase/functions/_shared/examPeriod';
import { getStudyPlanPriorityScore } from '../../supabase/functions/_shared/triage';
export type ExamDifficulty = 'Easy' | 'Medium' | 'Hard' | 'Difficult';
export type PreparationLevel = 'Beginner' | 'Intermediate' | 'Well Prepared' | 'Advanced';
export type StudyTaskStatus = 'completed' | 'pending' | 'missed';
export type StudyUnderstanding = 'easy' | 'some_difficulty' | 'need_more_practice';

export const NORMAL_DAILY_STUDY_MINUTES = 120;
export const EMERGENCY_DAILY_STUDY_MINUTES = 180;
export const NORMAL_DAILY_SUBJECT_LIMIT = 2;
export const EMERGENCY_DAILY_SUBJECT_LIMIT = 3;

export interface Exam {
  id: string;
  name?: string;
  subject: string;
  date: string;
  examTime?: string;
  venue: string;
  duration?: number;
  syllabus?: string;
  syllabusTopics?: string[];
  selectedTopics?: string[];
  topicProgress?: Record<string, 'unfinished' | 'weak' | 'completed'>;
  savedStudyPlan?: StudyTask[];
  difficulty?: ExamDifficulty;
  completed?: boolean;
  notes?: string;
  subjectCode?: string;
  examType?: string;
  semester?: string;
  timetableId?: string;
  createdAt?: string;
  preparationLevel?: PreparationLevel;
}

export interface StudyTask {
  id: string;
  examId: string;
  subject: string;
  topic: string;
  description?: string;
  date: string;
  priority: 'high' | 'medium' | 'low';
  difficulty?: ExamDifficulty;
  preparationLevel?: PreparationLevel;
  status: StudyTaskStatus;
  completedAt?: string;
  understandingFeedback?: StudyUnderstanding;
  type?: string;
  rescheduledFrom?: string;
  scheduled?: boolean;
  startTime?: string;
  endTime?: string;
  durationMinutes?: number;
  actualDurationMinutes?: number;
  unscheduledReason?: string;
}

export interface QuestionPaper {
  id: string;
  name: string;
  size: number;
  uploadedAt: string;
  topicSignals: string[];
}

export interface ExamPreparationState {
  exams: Exam[];
  studyPlan: StudyTask[];
  questionPapers: QuestionPaper[];
}

export const EXAM_PREP_STORAGE_PREFIX = 'studymate_exam_prep';
const EXAM_PREP_UI_CACHE_VERSION = 2;

export type ExamPreparationCacheResult =
  | { ok: true; skipped: boolean }
  | { ok: false; reason: 'quota' | 'unavailable' | 'error' };

const emptyExamPreparationState = (): ExamPreparationState => ({ exams: [], studyPlan: [], questionPapers: [] });

function isStorageQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const storageError = error as { name?: string; code?: number };
  return storageError.name === 'QuotaExceededError'
    || storageError.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || storageError.code === 22
    || storageError.code === 1014;
}

/** Stable key shared by rhythm preferences for every spelling variant of a subject. */
export function normalizeExamSubjectKey(value: string | null | undefined): string {
  return String(value || '')
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim()
    .replace(/(?:\s*\(\s*\)\s*)+$/, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();
}

export function getExamPrepStorageKey(userId?: string | null) {
  return `${EXAM_PREP_STORAGE_PREFIX}:${userId || 'anonymous'}`;
}

function getExamPrepUiCacheKey(userId?: string | null) {
  return `${EXAM_PREP_STORAGE_PREFIX}:ui-v${EXAM_PREP_UI_CACHE_VERSION}:${userId || 'anonymous'}`;
}

function readQuestionPaperCache(raw: string | null): QuestionPaper[] | null {
  if (!raw) return null;
  const parsed = JSON.parse(raw) as Partial<ExamPreparationState> & { version?: number };
  if (parsed.version === EXAM_PREP_UI_CACHE_VERSION && Array.isArray(parsed.questionPapers)) {
    return parsed.questionPapers;
  }
  // Legacy cache may contain large timetable and plan copies. Only migrate the
  // small paper metadata; the original key is deliberately left untouched.
  if (Array.isArray(parsed.questionPapers)) return parsed.questionPapers;
  return [];
}

export function readExamPreparationState(userId?: string | null): ExamPreparationState {
  if (typeof window === 'undefined') {
    return emptyExamPreparationState();
  }

  try {
    const storage = window.localStorage;
    const currentCache = readQuestionPaperCache(storage.getItem(getExamPrepUiCacheKey(userId)));
    if (currentCache) return { ...emptyExamPreparationState(), questionPapers: currentCache };
    const legacyCache = readQuestionPaperCache(storage.getItem(getExamPrepStorageKey(userId)));
    return {
      ...emptyExamPreparationState(),
      questionPapers: legacyCache || [],
    };
  } catch (error) {
    const reason = isStorageQuotaError(error) ? 'quota' : 'read';
    console.warn('[exam-prep-cache] Browser cache read skipped; Supabase remains the source of exam and plan data.', {
      reason,
      message: error instanceof Error ? error.message : String(error),
    });
    return emptyExamPreparationState();
  }
}

export function saveExamPreparationState(
  userId: string | null | undefined,
  state: Partial<ExamPreparationState>
): ExamPreparationCacheResult {
  if (typeof window === 'undefined') return { ok: false, reason: 'unavailable' };

  // Timetable rows, preferences, and generated sessions are persisted in
  // Supabase. This browser cache intentionally holds only small paper metadata.
  if (!Array.isArray(state.questionPapers) || state.questionPapers.length === 0) {
    return { ok: true, skipped: true };
  }

  const nextState = {
    version: EXAM_PREP_UI_CACHE_VERSION,
    questionPapers: state.questionPapers,
  };

  let approximateBytes = 0;
  try {
    const storage = window.localStorage;
    const serialized = JSON.stringify(nextState);
    approximateBytes = serialized.length * 2;
    const key = getExamPrepUiCacheKey(userId);
    if (storage.getItem(key) === serialized) return { ok: true, skipped: true };
    storage.setItem(key, serialized);
    return { ok: true, skipped: false };
  } catch (error) {
    const quota = isStorageQuotaError(error);
    console.warn('[exam-prep-cache] Lightweight browser cache was not saved; confirmed timetable and study plan remain in Supabase.', {
      reason: quota ? 'quota' : 'storage_unavailable',
      approximateBytes,
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: quota ? 'quota' : 'unavailable' };
  }
}

export function getDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The final study day is one calendar day before the examination. */
export function getLastStudyDateKey(examDate: string, _today?: Date): string | null {
  const examOrdinal = dateKeyOrdinal(examDate);
  return examOrdinal === null ? null : ordinalDateKey(examOrdinal - 1);
}

/** Final preparation date shared by all subjects, including later papers. */
export function getCommonLastStudyDateKey(exams: readonly Pick<Exam, 'date'>[]): string | null {
  const earliestExamOrdinal = exams.reduce<number | null>((earliest, exam) => {
    const examOrdinal = dateKeyOrdinal(exam.date);
    return examOrdinal === null ? earliest : earliest === null ? examOrdinal : Math.min(earliest, examOrdinal);
  }, null);
  return earliestExamOrdinal === null ? null : ordinalDateKey(earliestExamOrdinal - 1);
}

/** One common final preparation date: one calendar day before the first confirmed exam, including past papers. */
export function getUpcomingCommonLastStudyDateKey(
  exams: readonly Pick<Exam, 'date' | 'completed'>[],
  referenceDateKey: string = getDateKey(),
): string | null {
  const period=examPeriod(exams,referenceDateKey);
  return period?.status==='open'?period.end:null;
}

/** Latest individual subject cutoff in the supplied timetable. */
export function getLatestLastStudyDateKey(exams: readonly Pick<Exam, 'date'>[]): string | null {
  const latestCutoff = exams.reduce<number | null>((latest, exam) => {
    const examOrdinal = dateKeyOrdinal(exam.date);
    return examOrdinal === null ? latest : latest === null ? examOrdinal - 1 : Math.max(latest, examOrdinal - 1);
  }, null);
  return latestCutoff === null ? null : ordinalDateKey(latestCutoff);
}

/** Last calendar date on which a strict Difficult + Medium/Easy pair is possible. */
export function getLastAvailablePairedStudyDateKey(
  exams: readonly Pick<Exam, 'date' | 'difficulty' | 'completed'>[],
): string | null {
  let difficultCutoff: number | null = null;
  let otherCutoff: number | null = null;
  for (const exam of exams) {
    if (exam.completed) continue;
    const examOrdinal = dateKeyOrdinal(exam.date);
    if (examOrdinal === null) continue;
    if (exam.difficulty === 'Difficult' || exam.difficulty === 'Hard') {
      difficultCutoff = difficultCutoff === null ? examOrdinal - 1 : Math.max(difficultCutoff, examOrdinal - 1);
    } else if (exam.difficulty === 'Medium' || exam.difficulty === 'Easy') {
      otherCutoff = otherCutoff === null ? examOrdinal - 1 : Math.max(otherCutoff, examOrdinal - 1);
    }
  }
  if (difficultCutoff === null || otherCutoff === null) return null;
  return ordinalDateKey(Math.min(difficultCutoff, otherCutoff));
}

export { getStudyPlanPriorityScore };

/** Positive means left has higher scheduling priority; zero means equal tier. */
export function compareStudyPlanPriority(
  left: Pick<Exam, 'difficulty' | 'preparationLevel'>,
  right: Pick<Exam, 'difficulty' | 'preparationLevel'>,
): number {
  return getStudyPlanPriorityRank(left.difficulty, left.preparationLevel)
    - getStudyPlanPriorityRank(right.difficulty, right.preparationLevel);
}

/** Scores range from 4 to 12. */
export const getStudyPlanPriorityRank = getStudyPlanPriorityScore;

/** Replace only the named exams' rows with a locally recalculated plan. */
export function mergeTargetedStudyPlanCorrection(
  current: StudyTask[],
  recalculated: StudyTask[],
  affectedExamIds: readonly string[],
): StudyTask[] {
  const affected = new Set(affectedExamIds);
  if (!affected.size) return current;
  return [
    ...current.filter((task) => !affected.has(task.examId) || task.status !== 'pending'),
    ...recalculated.filter((task) => affected.has(task.examId) && task.status === 'pending'),
  ];
}

export type StudyPlanDateValidationIssue = {
  taskId: string;
  reason: 'missing_exam' | 'invalid_date' | 'before_start' | 'after_exam_cutoff' | 'on_or_after_exam' | 'missing_topic';
};

export function findInvalidScheduledStudySessions(
  tasks: readonly StudyTask[],
  exams: readonly Exam[],
  firstStudyDate: string,
): StudyPlanDateValidationIssue[] {
  const examById = new Map(exams.map((exam) => [exam.id, exam]));
  const firstStudyOrdinal = dateKeyOrdinal(firstStudyDate);

  return tasks.flatMap((task) => {
    if (task.scheduled === false) return [];
    let reason: StudyPlanDateValidationIssue['reason'] | null = null;
    const taskOrdinal = dateKeyOrdinal(task.date);
    const exam = examById.get(task.examId);
    const examOrdinal = exam ? dateKeyOrdinal(exam.date) : null;
    const subjectCutoff = getUpcomingCommonLastStudyDateKey(exams,firstStudyDate);
    const subjectCutoffOrdinal = subjectCutoff ? dateKeyOrdinal(subjectCutoff) : null;
    if (!exam) reason = 'missing_exam';
    else if (taskOrdinal === null || firstStudyOrdinal === null || examOrdinal === null) reason = 'invalid_date';
    else if (taskOrdinal < firstStudyOrdinal) reason = 'before_start';
    else if (taskOrdinal >= examOrdinal) reason = 'on_or_after_exam';
    else if (subjectCutoffOrdinal === null || taskOrdinal > subjectCutoffOrdinal) reason = 'after_exam_cutoff';
    else if (typeof task.topic !== 'string' || !task.topic.trim()) reason = 'missing_topic';
    return reason ? [{ taskId: task.id, reason }] : [];
  });
}

export function keepCurrentAndHistoricalTasks(
  tasks: StudyTask[],
  activeExams: Exam[],
  firstStudyDate = getDateKey(),
): StudyTask[] {
  const activeExamById = new Map(activeExams.map((exam) => [exam.id, exam]));
  return tasks.flatMap((task) => {
    const exam = activeExamById.get(task.examId);
    if (!exam) return [];
    const subjectCutoff = getUpcomingCommonLastStudyDateKey(activeExams,firstStudyDate);
    const outOfWindow = task.date < firstStudyDate || !subjectCutoff
      || task.date > subjectCutoff || task.date >= exam.date;
    return [outOfWindow
      ? { ...task, scheduled: false, difficulty: exam.difficulty }
      : { ...task, difficulty: exam.difficulty }];
  });
}

/** Return the day immediately before the final permitted study date. */
export function getLastRegularStudyDateKey(examDate: string, today: Date = new Date()): string | null {
  const lastStudyDate = getLastStudyDateKey(examDate, today);
  const lastStudyOrdinal = lastStudyDate ? dateKeyOrdinal(lastStudyDate) : null;
  return lastStudyOrdinal === null ? null : ordinalDateKey(lastStudyOrdinal - 1);
}

function dateKeyOrdinal(value: string): number | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return Math.floor(parsed.getTime() / 86_400_000);
}

function ordinalDateKey(ordinal: number): string {
  return new Date(ordinal * 86_400_000).toISOString().slice(0, 10);
}

export function getDaysRemaining(targetDate: string, today: Date = new Date()): number {
  const target = dateKeyOrdinal(targetDate);
  const current = dateKeyOrdinal(getDateKey(today));
  if (target === null || current === null) return 0;
  return target - current;
}

export function getExamStatus(targetDate: string, completed?: boolean, today: Date = new Date()): 'Upcoming' | 'Urgent' | 'Critical' | 'Completed' | 'Past' | 'No date' {
  if (dateKeyOrdinal(targetDate) === null) return 'No date';
  const remaining = getDaysRemaining(targetDate, today);
  if (remaining < 0) return 'Past';
  if (completed) return 'Completed';
  if (remaining <= 3) return 'Critical';
  if (remaining <= 7) return 'Urgent';
  return 'Upcoming';
}

function normalizeExamIdentityPart(value: unknown): string {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function examsRepresentSameEntry(left: Exam, right: Exam): boolean {
  if (left.id && right.id && left.id === right.id) return true;
  if (normalizeExamIdentityPart(left.subject) !== normalizeExamIdentityPart(right.subject) || left.date !== right.date) return false;
  return left.timetableId === right.timetableId || (!left.timetableId && !right.timetableId);
}

export function deduplicateExamRecords(exams: Exam[]): Exam[] {
  return exams.reduce<Exam[]>((unique, exam) => {
    if (!unique.some((candidate) => examsRepresentSameEntry(candidate, exam))) unique.push(exam);
    return unique;
  }, []);
}

export function getActiveExamTimeline(exams: Exam[], today: Date = new Date()): Exam[] {
  return deduplicateExamRecords(exams)
    .filter((exam) => dateKeyOrdinal(exam.date) !== null && getDaysRemaining(exam.date, today) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function getLatestConfirmedTimetableId(
  documents: Array<{ id: string; uploadedAt: string; confirmationStatus: string }>,
): string | null {
  return documents
    .filter((document) => document.confirmationStatus === 'confirmed'
      && Number.isFinite(Date.parse(document.uploadedAt)))
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt)
      || b.id.localeCompare(a.id))[0]?.id || null;
}

export interface ExamSubjectGroup {
  key: string;
  exam: Exam;
  records: Exam[];
}

/** One rhythm entry per subject while retaining all of its confirmed exam records. */
export function groupExamsBySubject(exams: Exam[], today: Date = new Date()): ExamSubjectGroup[] {
  const grouped = new Map<string, Exam[]>();
  deduplicateExamRecords(exams).forEach((exam) => {
    const key = normalizeExamSubjectKey(exam.subject);
    if (key) grouped.set(key, [...(grouped.get(key) || []), exam]);
  });
  return [...grouped.entries()].map(([key, records]) => {
    const upcoming = records.filter((exam) => !exam.completed && dateKeyOrdinal(exam.date) !== null && getDaysRemaining(exam.date, today) >= 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    const relevant = records.filter((exam) => !exam.completed && dateKeyOrdinal(exam.date) !== null)
      .sort((a, b) => a.date.localeCompare(b.date));
    const nearest = upcoming[0] || relevant[0] || [...records].sort((a, b) => a.date.localeCompare(b.date))[0];
    return { key, exam: nearest, records };
  }).filter((group): group is ExamSubjectGroup => !!group.exam)
    .sort((a, b) => a.exam.date.localeCompare(b.exam.date) || a.key.localeCompare(b.key));
}

/** Generate and reconcile the current user's local plan against confirmed exams.
 * Existing rows and completed/missed history are retained; repeat refreshes do
 * not duplicate tasks. A missed task gets a pending child task when a slot fits.
 */
export function buildDynamicStudyPlan(
  exams: Exam[],
  existingTasks: StudyTask[],
  today: Date = new Date(),
  timetableUploadedAt: Date = today,
  preservePendingTaskId?: string,
): StudyTask[] {
  const todayOrdinal = dateKeyOrdinal(getDateKey(today));
  if (todayOrdinal === null) return existingTasks;
  const uploadedOrdinal = Number.isNaN(timetableUploadedAt.getTime())
    ? null
    : dateKeyOrdinal(getDateKey(timetableUploadedAt));
  if(examPeriod(exams,getDateKey(today))?.status!=='open')return existingTasks.map(t=>({...t,scheduled:false}));
  const firstStudyDay = Math.max(todayOrdinal, uploadedOrdinal ?? todayOrdinal);
  const allExamById = new Map(exams.map((exam) => [exam.id, exam]));
  const confirmedExams = deduplicateExamRecords(exams).filter((exam) => !exam.completed);
  const activeExams = confirmedExams
    .map((exam) => ({ exam, ordinal: dateKeyOrdinal(exam.date) }))
    .filter((entry): entry is { exam: Exam; ordinal: number } =>
      entry.ordinal !== null && entry.ordinal > todayOrdinal)
    .sort((a, b) => a.ordinal - b.ordinal || a.exam.subject.localeCompare(b.exam.subject));

  const difficultyTierOf = (difficulty?: Exam['difficulty']): number =>
    difficulty === 'Difficult' || difficulty === 'Hard' ? 3
      : difficulty === 'Medium' ? 2
        : difficulty === 'Easy' ? 1 : 0;

  const preparationTierOf = (preparationLevel?: Exam['preparationLevel'] | 'Advanced'): number =>
    preparationLevel === 'Beginner' ? 3
      : preparationLevel === 'Intermediate' ? 2
        : preparationLevel === 'Well Prepared' || preparationLevel === 'Advanced' ? 1 : 0;

  type ScheduleInfo = {
    exam: Exam;
    examOrdinal: number;
    missedTasks: Array<{ task: StudyTask; ordinal: number }>;
    scheduledRecordCount: number;
  };
  type SubjectGroup = {
    key: string;
    subject: string;
    difficultyTier: number;
    preparationTier: number;
    infos: ScheduleInfo[];
    priority: number;
    allocationRank: number;
  };

  const groupsByKey = new Map<string, SubjectGroup>();
  for (const { exam, ordinal } of activeExams) {
    if (!exam.difficulty || !exam.preparationLevel) {
      throw new Error('Select difficulty and preparation level for ' + exam.subject + ' before generating the study plan.');
    }
    const key = normalizeExamSubjectKey(exam.subject);
    if (!key) continue;
    const diffTier = difficultyTierOf(exam.difficulty);
    const prepTier = preparationTierOf(exam.preparationLevel);
    const rank = diffTier * 100 + prepTier;
    const priority = getStudyPlanPriorityScore(exam.difficulty, exam.preparationLevel);
    const current = groupsByKey.get(key);
    const info: ScheduleInfo = {
      exam,
      examOrdinal: ordinal,
      missedTasks: [],
      scheduledRecordCount: 0,
    };
    if (current) {
      if (current.difficultyTier !== diffTier) {
        throw new Error('The confirmed records for ' + exam.subject + ' have conflicting difficulty categories. Update the subject preference and regenerate the plan.');
      }
      current.infos.push(info);
      current.priority = Math.max(current.priority, priority);
      current.allocationRank = Math.max(current.allocationRank, rank);
      current.preparationTier = Math.max(current.preparationTier, prepTier);
    } else {
      groupsByKey.set(key, {
        key,
        subject: exam.subject,
        difficultyTier: diffTier,
        preparationTier: prepTier,
        infos: [info],
        priority,
        allocationRank: rank,
      });
    }
  }

  const groups = [...groupsByKey.values()].sort((a, b) =>
    b.allocationRank - a.allocationRank || a.subject.localeCompare(b.subject));
  for (const group of groups) {
    group.infos.sort((a, b) => a.examOrdinal - b.examOrdinal || a.exam.id.localeCompare(b.exam.id));
    const groupExamIds = new Set(group.infos.map((info) => info.exam.id));
    const groupTasks = existingTasks.filter((task) => groupExamIds.has(task.examId));
    group.infos.forEach((info) => {
      const examTasks = groupTasks.filter((task) => task.examId === info.exam.id);
      info.missedTasks = examTasks
        .filter((task) => task.status === 'missed')
        .filter((task) => !examTasks.some((candidate) => candidate.rescheduledFrom === task.id
          && (candidate.status === 'completed' || candidate.status === 'missed')))
        .map((task) => ({ task, ordinal: dateKeyOrdinal(task.date) }))
        .filter((entry): entry is { task: StudyTask; ordinal: number } =>
          entry.ordinal !== null && entry.ordinal < info.examOrdinal)
        .sort((a, b) => a.ordinal - b.ordinal);
    });
  }

  // One common final preparation date across all confirmed subjects:
  // one calendar day before the earliest upcoming examination date.
  const earliestExamOrdinal = activeExams.length ? activeExams[0].ordinal : Number.NEGATIVE_INFINITY;
  const commonCutoffOrdinal = Number.isFinite(earliestExamOrdinal) ? earliestExamOrdinal - 1 : Number.NEGATIVE_INFINITY;
  const commonCutoff = Number.isFinite(commonCutoffOrdinal) ? ordinalDateKey(commonCutoffOrdinal) : null;
  const studyDates = !commonCutoff || commonCutoffOrdinal < firstStudyDay
    ? []
    : Array.from(
      { length: commonCutoffOrdinal - firstStudyDay + 1 },
      (_, index) => ordinalDateKey(firstStudyDay + index),
    );

  const previousPendingDatesByGroup = new Map<string, Set<string>>();
  for (const task of existingTasks) {
    const key = normalizeExamSubjectKey(task.subject);
    if (task.status !== 'pending' || task.scheduled === false || !studyDates.includes(task.date) || !groupsByKey.has(key)) continue;
    previousPendingDatesByGroup.set(key, new Set([...(previousPendingDatesByGroup.get(key) || []), task.date]));
  }
  const compareFairTie = (left: SubjectGroup, right: SubjectGroup) => {
    const previousAllocationDifference = (previousPendingDatesByGroup.get(left.key)?.size || 0)
      - (previousPendingDatesByGroup.get(right.key)?.size || 0);
    if (previousAllocationDifference) return previousAllocationDifference;
    return left.key.localeCompare(right.key);
  };

  // Old generated pending rows are replaced. Completed and missed rows remain
  // as progress history, while only sessions inside the common window stay scheduled.
  const result = new Map<string, StudyTask>();
  for (const task of existingTasks) {
    if (task.status === 'pending' && task.id !== preservePendingTaskId) continue;
    const exam = allExamById.get(task.examId);
    if (!exam) {
      result.set(task.id, { ...task, scheduled: false });
      continue;
    }
    if (task.status === 'pending') {
      result.set(task.id, { ...task, scheduled: false, difficulty: exam.difficulty });
      continue;
    }
    const subjectKey = normalizeExamSubjectKey(task.subject);
    const group = groupsByKey.get(subjectKey);
    const taskOrdinal = dateKeyOrdinal(task.date);
    const info = group?.infos.find((candidate) => candidate.exam.id === task.examId);
    const inWindow = !!group && !!info && taskOrdinal !== null
      && taskOrdinal >= firstStudyDay
      && Number.isFinite(commonCutoffOrdinal) && taskOrdinal <= commonCutoffOrdinal
      && taskOrdinal < (dateKeyOrdinal(exam.date) ?? Number.NEGATIVE_INFINITY);
    result.set(task.id, {
      ...task,
      difficulty: exam.difficulty,
      scheduled: task.scheduled !== false && inWindow,
    });
  }

  const MAX_DAILY_SUBJECTS = studyDates.length > 0 && studyDates.length < 5
    ? EMERGENCY_DAILY_SUBJECT_LIMIT : NORMAL_DAILY_SUBJECT_LIMIT;
  const STUDY_DAY_START = 6 * 60;
  const STUDY_DAY_END = 22 * 60;
  const todayKey = getDateKey(today);
  const todayNextSlot = Math.max(STUDY_DAY_START, Math.floor((today.getHours() * 60 + today.getMinutes()) / 30) * 30 + 30);
  const todayRemainingMinutes = Math.max(0, STUDY_DAY_END - todayNextSlot);

  const fixedByDate = new Map<string, StudyTask[]>(studyDates.map((date) => [date, []]));
  const fixedDateByGroup = new Map<string, Set<string>>(groups.map((group) => [group.key, new Set<string>()]));
  const groupForTask = (task: StudyTask) => groupsByKey.get(normalizeExamSubjectKey(task.subject));
  const progressRank = (status: StudyTaskStatus) => status === 'completed' ? 2 : status === 'missed' ? 1 : 0;
  const fixedHistory = [...result.values()]
    .filter((task) => task.status !== 'pending' && task.scheduled !== false)
    .sort((a, b) => progressRank(b.status) - progressRank(a.status)
      || (getStudyPlanPriorityScore(allExamById.get(b.examId)?.difficulty, allExamById.get(b.examId)?.preparationLevel)
        - getStudyPlanPriorityScore(allExamById.get(a.examId)?.difficulty, allExamById.get(a.examId)?.preparationLevel))
      || a.id.localeCompare(b.id));

  for (const task of fixedHistory) {
    const group = groupForTask(task);
    if (!studyDates.length || !group || !studyDates.includes(task.date)) {
      result.set(task.id, { ...task, scheduled: false, unscheduledReason: task.unscheduledReason || 'outside_subject_study_window' });
      continue;
    }
    const dayFixed = fixedByDate.get(task.date) || [];
    if (dayFixed.some((existing) => normalizeExamSubjectKey(existing.subject) === group.key)) {
      result.set(task.id, { ...task, scheduled: false, unscheduledReason: task.unscheduledReason || 'duplicate_subject_on_calendar_date' });
      continue;
    }
    if (dayFixed.length >= MAX_DAILY_SUBJECTS) {
      result.set(task.id, { ...task, scheduled: false, unscheduledReason: task.unscheduledReason || 'daily_subject_limit_reconciled' });
      continue;
    }
    dayFixed.push(task);
    fixedByDate.set(task.date, dayFixed);
    fixedDateByGroup.get(group.key)?.add(task.date);
    const info = group.infos.find((candidate) => candidate.exam.id === task.examId);
    if (info) info.scheduledRecordCount += 1;
  }

  if (!studyDates.length || !groups.length) {
    for (const task of result.values()) {
      if (task.scheduled !== false) {
        result.set(task.id, {
          ...task,
          scheduled: false,
          unscheduledReason: task.unscheduledReason || 'outside_subject_study_window',
        });
      }
    }
    return [...result.values()];
  }

  const maxNewPendingOnDate = (date: string, dailyCap: number): number => {
    const fixedCount = fixedByDate.get(date)?.length || 0;
    const capForDate = date === todayKey
      ? (todayRemainingMinutes < 30 ? 0 : todayRemainingMinutes < 120 ? 1 : dailyCap)
      : dailyCap;
    return Math.max(0, Math.min(MAX_DAILY_SUBJECTS, capForDate) - fixedCount);
  };

  const maxTotalSlotsOnDate = (date: string, dailyCap: number): number => {
    const fixedCount = fixedByDate.get(date)?.length || 0;
    return Math.min(MAX_DAILY_SUBJECTS, fixedCount + maxNewPendingOnDate(date, dailyCap));
  };

  const maxDaysForGroup = (group: SubjectGroup, dailyCap: number): number => {
    const fixedDates = fixedDateByGroup.get(group.key) || new Set<string>();
    const openNewDates = studyDates.filter((date) =>
      !fixedDates.has(date) && maxNewPendingOnDate(date, dailyCap) > 0).length;
    return fixedDates.size + openNewDates;
  };

  type PriorityTier = {
    rank: number;
    difficultyTier: number;
    preparationTier: number;
    weight: number;
    groups: SubjectGroup[];
    count: number;
    minBaseline: number;
    maxCap: number;
  };

  const buildTiers = (dailyCap: number): PriorityTier[] => {
    const tierMap = new Map<number, SubjectGroup[]>();
    for (const group of groups) {
      tierMap.set(group.allocationRank, [...(tierMap.get(group.allocationRank) || []), group]);
    }
    return [...tierMap.entries()]
      .sort(([left], [right]) => right - left)
      .map(([rank, tierGroups]) => ({
        rank,
        difficultyTier: Math.floor(rank / 100),
        preparationTier: rank % 100,
        weight: tierGroups[0].priority,
        groups: tierGroups,
        count: tierGroups.length,
        minBaseline: Math.max(1, ...tierGroups.map((group) => fixedDateByGroup.get(group.key)?.size || 0)),
        maxCap: Math.max(
          ...tierGroups.map((group) => fixedDateByGroup.get(group.key)?.size || 0),
          Math.min(...tierGroups.map((group) => maxDaysForGroup(group, dailyCap))),
        ),
      }));
  };

  type TierSolveResult = {
    days: number[];
    total: number;
    coveredCount: number;
    diffBoundariesSeparated: number;
    prepBoundariesSeparated: number;
  };

  const evaluateTierSolution = (tiers: PriorityTier[], days: number[]): TierSolveResult => {
    const total = tiers.reduce((sum, tier, index) => sum + tier.count * days[index], 0);
    const coveredCount = tiers.reduce((sum, tier, index) => sum + (days[index] > 0 ? tier.count : 0), 0);
    let diffBoundariesSeparated = 0;
    const diffBounds = new Map<number, { min: number; max: number }>();
    tiers.forEach((tier, index) => {
      const current = diffBounds.get(tier.difficultyTier) || { min: days[index], max: days[index] };
      current.min = Math.min(current.min, days[index]);
      current.max = Math.max(current.max, days[index]);
      diffBounds.set(tier.difficultyTier, current);
    });
    const sortedDiffs = [...diffBounds.keys()].sort((a, b) => b - a);
    for (let i = 0; i < sortedDiffs.length - 1; i += 1) {
      if (diffBounds.get(sortedDiffs[i])!.min > diffBounds.get(sortedDiffs[i + 1])!.max) {
        diffBoundariesSeparated += 1;
      }
    }
    let prepBoundariesSeparated = 0;
    for (let i = 0; i < tiers.length - 1; i += 1) {
      if (tiers[i].difficultyTier === tiers[i + 1].difficultyTier && days[i] > days[i + 1]) {
        prepBoundariesSeparated += 1;
      }
    }
    return { days, total, coveredCount, diffBoundariesSeparated, prepBoundariesSeparated };
  };

  const solveTierTargets = (tiers: PriorityTier[], budget: number): TierSolveResult => {
    const m = tiers.length;
    const days = tiers.map((tier) => Math.min(tier.maxCap, tier.minBaseline));
    for (let i = m - 2; i >= 0; i -= 1) {
      days[i] = Math.min(tiers[i].maxCap, Math.max(days[i], days[i + 1]));
    }
    let total = tiers.reduce((sum, tier, index) => sum + tier.count * days[index], 0);

    // If even 1 day per subject exceeds budget, preserve highest-priority subjects first.
    if (total > budget) {
      const fixedFloor = tiers.map((tier) => Math.max(...tier.groups.map((group) => fixedDateByGroup.get(group.key)?.size || 0)));
      for (let i = m - 1; i >= 0 && total > budget; i -= 1) {
        const reducible = Math.max(0, days[i] - fixedFloor[i]);
        if (!reducible) continue;
        const drop = Math.min(reducible, Math.ceil((total - budget) / tiers[i].count));
        days[i] -= drop;
        total -= drop * tiers[i].count;
      }
      return evaluateTierSolution(tiers, days);
    }

    const tryApply = (candidate: number[]): boolean => {
      for (let i = 0; i < m; i += 1) {
        if (candidate[i] > tiers[i].maxCap) return false;
        if (i > 0 && candidate[i] > candidate[i - 1]) return false;
      }
      const nextTotal = tiers.reduce((sum, tier, index) => sum + tier.count * candidate[index], 0);
      if (nextTotal > budget) return false;
      for (let i = 0; i < m; i += 1) days[i] = candidate[i];
      total = nextTotal;
      return true;
    };

    // Step 1: Separate difficulty tiers (Difficult > Medium > Easy) bottom-up.
    const uniqueDiffs = [...new Set(tiers.map((tier) => tier.difficultyTier))].sort((a, b) => a - b);
    for (let dIdx = 0; dIdx < uniqueDiffs.length - 1; dIdx += 1) {
      const lowerDiff = uniqueDiffs[dIdx];
      const lowerMax = Math.max(...tiers
        .map((tier, index) => (tier.difficultyTier <= lowerDiff ? days[index] : 0)));
      const candidate = [...days];
      for (let i = 0; i < m; i += 1) {
        if (tiers[i].difficultyTier > lowerDiff) {
          candidate[i] = Math.max(candidate[i], lowerMax + 1);
        }
      }
      tryApply(candidate);
    }

    // Step 2: Separate preparation levels within each difficulty (Beginner > Intermediate > Advanced).
    for (let i = 0; i < m - 1; i += 1) {
      if (tiers[i].difficultyTier !== tiers[i + 1].difficultyTier || days[i] > days[i + 1]) continue;
      const candidate = [...days];
      candidate[i] = candidate[i + 1] + 1;
      for (let j = i - 1; j >= 0; j -= 1) {
        const minRequired = tiers[j].difficultyTier > tiers[j + 1].difficultyTier
          ? candidate[j + 1] + (days[j] > days[j + 1] ? 1 : 0)
          : candidate[j + 1];
        candidate[j] = Math.max(candidate[j], minRequired);
      }
      tryApply(candidate);
    }

    // Step 3: Weighted expansion across remaining budget while preserving all achieved separations.
    const totalWeight = tiers.reduce((sum, tier) => sum + tier.count * tier.weight, 0) || 1;
    const activeDayCount = studyDates.filter((date) => maxTotalSlotsOnDate(date, 3) > 0).length;
    const weightedCeiling = tiers.map((tier, index) => {
      const proportional = Math.round((budget * tier.weight) / totalWeight);
      return Math.min(tier.maxCap, Math.max(days[index], proportional));
    });
    if (groups.length >= 3) {
      let remainingWeightedBudget = budget;
      let remainingWeight = totalWeight;
      const unclamped = new Set(tiers.map((_, index) => index));
      let changed = true;
      while (changed) {
        changed = false;
        for (const index of [...unclamped]) {
          const share = Math.round((remainingWeightedBudget * tiers[index].weight) / Math.max(0.01, remainingWeight));
          if (share >= tiers[index].maxCap) {
            weightedCeiling[index] = tiers[index].maxCap;
            remainingWeightedBudget -= tiers[index].count * tiers[index].maxCap;
            remainingWeight -= tiers[index].count * tiers[index].weight;
            unclamped.delete(index);
            changed = true;
          } else {
            weightedCeiling[index] = Math.min(tiers[index].maxCap, Math.max(days[index], share));
          }
        }
      }
    }

    while (total < budget) {
      const needMoreDaysForCalendar = total < activeDayCount;
      const candidates = tiers
        .map((tier, index) => ({ tier, index }))
        .filter(({ tier, index }) => {
          if (days[index] >= tier.maxCap) return false;
          if (!needMoreDaysForCalendar && budget <= totalCapacityForCap(2) && days[index] >= weightedCeiling[index]) return false;
          if (total + tier.count > budget) return false;
          if (index > 0 && days[index] + 1 > days[index - 1]) return false;
          return true;
        })
        .sort((a, b) =>
          ((days[a.index] + 1) / a.tier.weight) - ((days[b.index] + 1) / b.tier.weight)
          || a.index - b.index);
      if (!candidates.length) break;
      const picked = candidates[0].index;
      days[picked] += 1;
      total += tiers[picked].count;
    }

    return evaluateTierSolution(tiers, days);
  };

  const totalCapacityForCap = (dailyCap: number) =>
    studyDates.reduce((sum, date) => sum + maxTotalSlotsOnDate(date, dailyCap), 0);

  const budget2 = totalCapacityForCap(2);
  const tiers2 = buildTiers(2);
  const sol2 = solveTierTargets(tiers2, budget2);

  let chosenDailyCap = 2;
  let chosenTiers = tiers2;
  let chosenSolution = sol2;

  const isShortStudyWindow = studyDates.length > 0 && studyDates.length < 5;
  if (isShortStudyWindow && groups.length >= 2) {
    const budget3 = totalCapacityForCap(3);
    const tiers3 = buildTiers(3);
    const sol3 = solveTierTargets(tiers3, budget3);

    const isBetterOrEqual = (candidate: TierSolveResult, reference: TierSolveResult) =>
      candidate.coveredCount >= reference.coveredCount
      && candidate.diffBoundariesSeparated >= reference.diffBoundariesSeparated
      && candidate.prepBoundariesSeparated >= reference.prepBoundariesSeparated;

    if (!isBetterOrEqual(sol2, sol3)) {
      chosenDailyCap = 2;
      chosenTiers = tiers2;
      chosenSolution = sol2;
    }
  }

  // Enforce >= 2 subjects/day when study window > 7 days and >= 2 subject groups exist
  const minTargetPerGroup = (!isShortStudyWindow && studyDates.length > 7 && groups.length >= 2)
    ? Math.min(studyDates.length, 2)
    : 0;
  const targetByGroup = new Map<string, number>();
  chosenTiers.forEach((tier, tierIndex) => {
    const tierTarget = chosenSolution.days[tierIndex] || 0;
    for (const group of tier.groups) {
      const fixedCount = fixedDateByGroup.get(group.key)?.size || 0;
      const baseAtLeastOne = studyDates.length > 0 ? 1 : 0;
      const expertiseShare = (group.preparationTier - 1) / 2;
      const expertiseBoost = Math.round(expertiseShare * Math.max(0, studyDates.length - 1) / 12);
      const rawTarget = Math.max(fixedCount, baseAtLeastOne, tierTarget, minTargetPerGroup) + expertiseBoost;
      const maxAvailable = Math.min(studyDates.length, maxDaysForGroup(group, chosenDailyCap));
      const cappedTarget = studyDates.length > 0 ? Math.min(maxAvailable, rawTarget) : 0;
      targetByGroup.set(group.key, Math.max(fixedCount, cappedTarget));
    }
  });

  // Ensure higher-priority groups always have at least as many target days as lower-priority groups
  const sortedByRank = [...groups].sort((a, b) => b.allocationRank - a.allocationRank);
  for (let i = 1; i < sortedByRank.length; i += 1) {
    const higherGroup = sortedByRank[i - 1];
    const higherKey = higherGroup.key;
    const lowerKey = sortedByRank[i].key;
    const higherTarget = targetByGroup.get(higherKey) || 0;
    const lowerTarget = targetByGroup.get(lowerKey) || 0;
    const higherMax = studyDates.length > 0
      ? Math.min(studyDates.length, maxDaysForGroup(higherGroup, chosenDailyCap))
      : 0;
    if (lowerTarget > higherTarget && higherMax > higherTarget) {
      targetByGroup.set(higherKey, Math.min(higherMax, lowerTarget));
    }
  }

  // Distribute each subject's remaining sessions across studyDates, picking the
  // least-loaded eligible dates first (and spacing evenly across the calendar).
  const dayAssignments = new Map<string, StudyTask[]>(
    studyDates.map((date) => [date, [...(fixedByDate.get(date) || [])]]),
  );
  const assignedDatesByGroup = new Map<string, Set<string>>(
    groups.map((group) => [group.key, new Set<string>(fixedDateByGroup.get(group.key) || [])]),
  );

  const createPendingTask = (group: SubjectGroup, date: string): StudyTask | null => {
    const dateOrdinal = dateKeyOrdinal(date);
    if (dateOrdinal === null) return null;
    const info = [...group.infos].sort((a, b) =>
      a.scheduledRecordCount - b.scheduledRecordCount
      || a.examOrdinal - b.examOrdinal
      || a.exam.id.localeCompare(b.exam.id))[0];
    if (!info) return null;
    const taskId = info.exam.id + ':daily:' + date;
    const priorSession = result.get(taskId);
    const missedIndex = info.missedTasks.findIndex((missed) => missed.ordinal < dateOrdinal);
    const missedTask = missedIndex >= 0 ? info.missedTasks.splice(missedIndex, 1)[0].task : null;
    const daysRemaining = info.examOrdinal - dateOrdinal;
    const durationBudget = chosenDailyCap === 3 ? EMERGENCY_DAILY_STUDY_MINUTES : NORMAL_DAILY_STUDY_MINUTES;
    const computedDurationMinutes = Math.max(30, Math.floor((durationBudget / chosenDailyCap) / 15) * 15);
    const task: StudyTask = {
      id: taskId,
      examId: info.exam.id,
      subject: info.exam.subject,
      topic: info.exam.subject,
      description: info.exam.subject,
      date,
      durationMinutes: priorSession?.durationMinutes ?? computedDurationMinutes,
      priority: missedTask || daysRemaining <= 5 ? 'high' : group.priority >= 3 ? 'medium' : 'low',
      difficulty: info.exam.difficulty,
      status: priorSession?.status === 'completed' || priorSession?.status === 'missed'
        ? priorSession.status : 'pending',
      type: 'Subject Study',
      scheduled: true,
      ...(priorSession?.startTime ? { startTime: priorSession.startTime } : {}),
      ...(priorSession?.endTime ? { endTime: priorSession.endTime } : {}),
      ...(priorSession?.durationMinutes ? { durationMinutes: priorSession.durationMinutes } : {}),
      ...(priorSession?.actualDurationMinutes ? { actualDurationMinutes: priorSession.actualDurationMinutes } : {}),
      ...(priorSession?.completedAt ? { completedAt: priorSession.completedAt } : {}),
      ...(priorSession?.understandingFeedback ? { understandingFeedback: priorSession.understandingFeedback } : {}),
      ...(missedTask ? { rescheduledFrom: missedTask.id } : priorSession?.rescheduledFrom
        ? { rescheduledFrom: priorSession.rescheduledFrom } : {}),
    };
    result.set(taskId, task);
    info.scheduledRecordCount += 1;
    return task;
  };

    const isDifficultTask = (diff?: string): boolean => {
    const d = (diff || "").toLowerCase();
    return d === "difficult" || d === "hard";
  };

  const orderedForPlacement = [...groups].sort((a, b) =>
    b.allocationRank - a.allocationRank
    || (targetByGroup.get(b.key) || 0) - (targetByGroup.get(a.key) || 0)
    || compareFairTie(a, b));

  for (const group of orderedForPlacement) {
    const assigned = assignedDatesByGroup.get(group.key)!;
    const target = targetByGroup.get(group.key) || 0;
    const needed = Math.max(0, target - assigned.size);
    if (!needed) continue;

    const candidateIndices = studyDates
      .map((date, index) => ({ date, index }))
      .filter(({ date }) => {
        if (assigned.has(date)) return false;
        const current = dayAssignments.get(date) || [];
        const fixedCount = fixedByDate.get(date)?.length || 0;
        const allowedTotal = maxTotalSlotsOnDate(date, chosenDailyCap);
        const pendingPlaced = current.length - fixedCount;
        return current.length < allowedTotal && pendingPlaced < maxNewPendingOnDate(date, chosenDailyCap);
      });

    // Place sessions one-by-one onto the least-loaded date nearest the ideal spacing slot.
    for (let step = 0; step < needed; step += 1) {
      const idealIndex = needed === 1
        ? Math.floor((studyDates.length - 1) / 2)
        : Math.round((step * (studyDates.length - 1)) / Math.max(1, needed - 1));
      const groupIsDifficult = isDifficultTask(group.infos[0]?.exam.difficulty);
      const rawAvailable = candidateIndices.filter(({ date }) => {
        if (assigned.has(date)) return false;
        const current = dayAssignments.get(date) || [];
        const fixedCount = fixedByDate.get(date)?.length || 0;
        return current.length < maxTotalSlotsOnDate(date, chosenDailyCap)
          && (current.length - fixedCount) < maxNewPendingOnDate(date, chosenDailyCap);
      });
      const nonConflictAvailable = groupIsDifficult
        ? rawAvailable.filter(({ date }) => !(dayAssignments.get(date) || []).some((task) => {
          if (!isDifficultTask(task.difficulty)) return false;
          const existingGroup = groups.find((candidate) => candidate.infos.some((item) => item.exam.id === task.examId));
          return existingGroup?.allocationRank !== group.allocationRank;
        }))
        : rawAvailable;
      const pairPenalty = (date: string): number => {
        const tasks = dayAssignments.get(date) || [];
        const diffCount = tasks.filter((t) => isDifficultTask(t.difficulty)).length;
        if (groupIsDifficult) {
          const sameTierDifficult = tasks.some((task) => isDifficultTask(task.difficulty)
            && groups.find((candidate) => candidate.infos.some((item) => item.exam.id === task.examId))?.allocationRank === group.allocationRank);
          return diffCount === 0 || sameTierDifficult ? 0 : 10 + diffCount;
        }
        if (tasks.length === 1 && diffCount === 1) return 0;
        if (tasks.length === 0) return 1;
        return 5 + tasks.length;
      };
      const available = (nonConflictAvailable.length > 0 ? nonConflictAvailable : rawAvailable)
        .sort((a, b) => {
          const pairDiff = pairPenalty(a.date) - pairPenalty(b.date);
          if (pairDiff) return pairDiff;
          const loadDiff = (dayAssignments.get(a.date)?.length || 0) - (dayAssignments.get(b.date)?.length || 0);
          if (loadDiff) return loadDiff;
          const aSameDiff = (dayAssignments.get(a.date) || []).filter((t) =>
            (t.difficulty || "").toLowerCase() === (group.infos[0]?.exam.difficulty || "").toLowerCase()
          ).length;
          const bSameDiff = (dayAssignments.get(b.date) || []).filter((t) =>
            (t.difficulty || "").toLowerCase() === (group.infos[0]?.exam.difficulty || "").toLowerCase()
          ).length;
          if (aSameDiff !== bSameDiff) return aSameDiff - bSameDiff;
          return Math.abs(a.index - idealIndex) - Math.abs(b.index - idealIndex) || a.index - b.index;
        });
      const picked = available[0];
      if (!picked) break;
      const task = createPendingTask(group, picked.date);
      if (!task) break;
      dayAssignments.get(picked.date)!.push(task);
      assigned.add(picked.date);
    }
  }

  // Rebalance generated pending dates between equivalent-priority groups when
  // both exams can use the same date. Exchange a slot; never add capacity.
  const equivalentGroups = new Map<number, SubjectGroup[]>();
  groups.forEach((group) => equivalentGroups.set(group.allocationRank, [...(equivalentGroups.get(group.allocationRank) || []), group]));
  for (const peers of equivalentGroups.values()) {
    if (peers.length < 2) continue;
    const groupExamIds = (group: SubjectGroup) => new Set(group.infos.map((info) => info.exam.id));
    const countDates = (group: SubjectGroup) => {
      const ids = groupExamIds(group);
      return new Set([...dayAssignments.values()].flatMap((day) => day.filter((task) => task.scheduled !== false && ids.has(task.examId)).map((task) => task.date))).size;
    };
    const orderedPeers = [...peers].sort((a, b) => countDates(a) - countDates(b) || a.key.localeCompare(b.key));
    for (const receiver of orderedPeers) {
      while (orderedPeers.some((donor) => donor !== receiver && countDates(donor) > countDates(receiver) + 1)) {
        const donor = [...orderedPeers].filter((candidate) => candidate !== receiver && countDates(candidate) > countDates(receiver) + 1)
          .sort((a, b) => countDates(b) - countDates(a) || a.key.localeCompare(b.key))[0];
        const receiverCutoff = Math.min(...receiver.infos.map((info) => info.examOrdinal - 1));
        const donorIds = groupExamIds(donor);
        const receiverIds = groupExamIds(receiver);
        const donorDates = [...new Set([...dayAssignments.values()].flatMap((day) => day.filter((task) => donorIds.has(task.examId)).map((task) => task.date)))];
        const receiverDates = new Set([...dayAssignments.values()].flatMap((day) => day.filter((task) => receiverIds.has(task.examId)).map((task) => task.date)));
        const donorDate = donorDates.sort().reverse().find((date) => {
          const ordinal = dateKeyOrdinal(date);
          const day = dayAssignments.get(date) || [];
          return ordinal !== null && ordinal <= receiverCutoff && !receiverDates.has(date)
            && day.some((task) => task.status === 'pending' && donorIds.has(task.examId));
        });
        if (!donorDate) break;
        const day = dayAssignments.get(donorDate)!;
        const donorIndex = day.findIndex((task) => task.status === 'pending' && donorIds.has(task.examId));
        if (donorIndex < 0) break;
        const oldTask = day[donorIndex];
        const replacement = createPendingTask(receiver, donorDate);
        if (!replacement) break;
        day[donorIndex] = replacement;
        result.delete(oldTask.id);
        result.set(replacement.id, replacement);
        assignedDatesByGroup.get(donor.key)?.delete(donorDate);
        assignedDatesByGroup.get(receiver.key)?.add(donorDate);
      }
    }
  }

  // Pair singleton pending dates with another compatible available subject
  // whenever a legal slot exists; do not invent sessions or exceed capacity.
  for (const [sourceDate, sourceTasks] of dayAssignments) {
    if (sourceTasks.length !== 1 || sourceTasks[0].status !== 'pending') continue;
    const source = sourceTasks[0];
    const sourceGroup = groups.find((group) => group.infos.some((info) => info.exam.id === source.examId));
    if (!sourceGroup) continue;
    const sourceIsDifficult = sourceGroup.difficultyTier === 3;
    const alternatives = studyDates.filter((date) => {
      if (date === sourceDate) return false;
      const tasks = dayAssignments.get(date) || [];
      if (tasks.length !== 1 || tasks[0].status !== 'pending') return false;
      const peerGroup = groups.find((group) => group.infos.some((info) => info.exam.id === tasks[0].examId));
      const peerIsDifficult = peerGroup?.difficultyTier === 3;
      if (sourceIsDifficult === peerIsDifficult) return false;
      const info = sourceGroup.infos.find((entry) => entry.exam.id === source.examId);
      if (!info || info.examOrdinal - (dateKeyOrdinal(date) || Number.MAX_SAFE_INTEGER) < 2) return false;
      return !tasks.some((task) => task.examId === source.examId)
        && tasks.length < maxTotalSlotsOnDate(date, chosenDailyCap);
    }).sort((left, right) => {
      const leftLoad = (dayAssignments.get(left) || []).length;
      const rightLoad = (dayAssignments.get(right) || []).length;
      return leftLoad - rightLoad || left.localeCompare(right);
    });
    const targetDate = alternatives[0];
    if (!targetDate) continue;
    const from = dayAssignments.get(sourceDate)!;
    from.splice(0, 1);
    const moved = { ...source, id: `${source.examId}:daily:${targetDate}`, date: targetDate };
    dayAssignments.get(targetDate)!.push(moved);
    result.delete(source.id);
    result.set(moved.id, moved);
    assignedDatesByGroup.get(sourceGroup.key)?.delete(sourceDate);
    assignedDatesByGroup.get(sourceGroup.key)?.add(targetDate);
  }

  // Re-sync assignedDatesByGroup from active tasks in result before minimum-coverage checks.
  for (const set of assignedDatesByGroup.values()) set.clear();
  for (const task of result.values()) {
    if (task.scheduled === false) continue;
    const key = normalizeExamSubjectKey(task.subject);
    assignedDatesByGroup.get(key)?.add(task.date);
  }
  // Ensure every confirmed group gets at least 1 date whenever study dates exist
  for (const group of orderedForPlacement) {
    const assigned = assignedDatesByGroup.get(group.key)!;
    if (assigned.size > 0 || studyDates.length === 0) continue;
    const minIsDifficult = isDifficultTask(group.infos[0]?.exam.difficulty);
    const minCandidates = studyDates.filter((date) => {
      if (assigned.has(date)) return false;
      const current = dayAssignments.get(date) || [];
      const fixedCount = fixedByDate.get(date)?.length || 0;
      return current.length < maxTotalSlotsOnDate(date, chosenDailyCap)
        && (current.length - fixedCount) < maxNewPendingOnDate(date, chosenDailyCap);
    });
    const minNonConflict = minIsDifficult
      ? minCandidates.filter((date) => !(dayAssignments.get(date) || []).some((t) => isDifficultTask(t.difficulty)))
      : minCandidates;
    const candidateDate = (minNonConflict.length > 0 ? minNonConflict : minCandidates)
      .sort((a, b) => {
        const aTasks = dayAssignments.get(a) || [];
        const bTasks = dayAssignments.get(b) || [];
        const aScore = minIsDifficult ? 0 : (aTasks.length === 1 && aTasks.some((t) => isDifficultTask(t.difficulty)) ? -1 : 0);
        const bScore = minIsDifficult ? 0 : (bTasks.length === 1 && bTasks.some((t) => isDifficultTask(t.difficulty)) ? -1 : 0);
        return aScore - bScore || (aTasks.length - bTasks.length);
      })[0];
    if (candidateDate) {
      const task = createPendingTask(group, candidateDate);
      if (task) {
        dayAssignments.get(candidateDate)!.push(task);
        result.set(task.id, task);
        assigned.add(candidateDate);
      }
      continue;
    }

    // If all dates hit capacity, reclaim a slot from a lower-priority group that has > 1 scheduled day
    const reversedGroups = [...orderedForPlacement].reverse();
    let placedViaReclaim = false;
    for (const donorGroup of reversedGroups) {
      if (donorGroup.key === group.key) continue;
      const donorDates = assignedDatesByGroup.get(donorGroup.key)!;
      if (donorDates.size <= 1) continue;
      const donorDateList = [...donorDates].reverse();
      for (const donorDate of donorDateList) {
        if (assigned.has(donorDate)) continue;
        const dayList = dayAssignments.get(donorDate) || [];
        const donorIdx = dayList.findIndex((t) => normalizeExamSubjectKey(t.subject) === donorGroup.key);
        if (donorIdx < 0) continue;
        if (!group.infos.some((info) => info.exam.date > donorDate)) continue;
        if (dayList.some((t) => normalizeExamSubjectKey(t.subject) === group.key)) continue;
        const removedTask = dayList[donorIdx];
        if (removedTask.status === 'completed' || removedTask.status === 'missed') continue;
        const groupIsDiff = isDifficultTask(group.infos[0]?.exam.difficulty);
        const remainingTasks = dayList.filter((_, idx) => idx !== donorIdx);
        const otherDiffCount = remainingTasks.filter((t) => isDifficultTask(t.difficulty)).length;
        const canSwapSharedDiff = assigned.size === 0 && donorDates.size > 2 && remainingTasks.some((t) => !isDifficultTask(t.difficulty));
        if (groupIsDiff && otherDiffCount > 0 && !canSwapSharedDiff) continue;
        dayList.splice(donorIdx, 1);
        result.delete(removedTask.id);
        donorDates.delete(donorDate);
        const newTask = createPendingTask(group, donorDate);
        if (newTask) {
          dayList.push(newTask);
          result.set(newTask.id, newTask);
          assigned.add(donorDate);
          placedViaReclaim = true;
          break;
        } else {
          dayList.splice(donorIdx, 0, removedTask);
          result.set(removedTask.id, removedTask);
          donorDates.add(donorDate);
        }
      }
      if (placedViaReclaim) break;
    }
  }

  // Pair-completion pass: fill unpaired dates up to 2 distinct subjects when a compatible group fits.
  for (const date of studyDates) {
    const current = dayAssignments.get(date) || [];
    const fixedCount = fixedByDate.get(date)?.length || 0;
    const allowedTotal = Math.min(2, maxTotalSlotsOnDate(date, chosenDailyCap));
    if (current.length >= allowedTotal) continue;
    const currentHasDiff = current.some((t) => isDifficultTask(t.difficulty));
    const currentKeys = new Set(current.map((t) => normalizeExamSubjectKey(t.subject)));
    const compatible = orderedForPlacement.filter((g) => {
      if (currentKeys.has(g.key)) return false;
      if (assignedDatesByGroup.get(g.key)?.has(date)) return false;
      if (!g.infos.some((info) => info.exam.date > date)) return false;
      if ((current.length - fixedCount) >= maxNewPendingOnDate(date, chosenDailyCap)) return false;
      return true;
    });
    const oppositeDifficulty = compatible.filter((g) => isDifficultTask(g.infos[0]?.exam.difficulty) !== currentHasDiff);
    const filler = (oppositeDifficulty.length ? oppositeDifficulty : compatible)[0];
    if (filler) {
      const task = createPendingTask(filler, date);
      if (task) {
        current.push(task);
        dayAssignments.set(date, current);
        assignedDatesByGroup.get(filler.key)?.add(date);
        result.set(task.id, task);
      }
    }
  }

  // POST_PASS_RESCUE_AND_BALANCE: 1-slot rescue for 0-day Difficult groups & same-preference balance.
  for (const group of orderedForPlacement) {
    if (!isDifficultTask(group.infos[0]?.exam.difficulty)) continue;
    const gDates = assignedDatesByGroup.get(group.key);
    if (!gDates || gDates.size > 0) continue;
    let rescued = false;
    for (const donor of [...orderedForPlacement].reverse()) {
      if (donor.key === group.key || !isDifficultTask(donor.infos[0]?.exam.difficulty)) continue;
      const dDates = assignedDatesByGroup.get(donor.key);
      if (!dDates || dDates.size <= 2) continue;
      for (const date of [...dDates].reverse()) {
        if (!group.infos.some((info) => info.exam.date > date)) continue;
        const dayList = dayAssignments.get(date) || [];
        if (dayList.some((t) => normalizeExamSubjectKey(t.subject) === group.key)) continue;
        const dIdx = dayList.findIndex((t) => normalizeExamSubjectKey(t.subject) === donor.key);
        if (dIdx < 0) continue;
        const removed = dayList[dIdx];
        if (removed.status === 'completed' || removed.status === 'missed') continue;
        const replacement = createPendingTask(group, date);
        if (!replacement) continue;
        dayList.splice(dIdx, 1, replacement);
        result.delete(removed.id);
        result.set(replacement.id, replacement);
        dDates.delete(date);
        gDates.add(date);
        rescued = true;
        break;
      }
      if (rescued) break;
    }
  }

  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      const a = groups[i];
      const b = groups[j];
      const aDiff = isDifficultTask(a.infos[0]?.exam.difficulty);
      const bDiff = isDifficultTask(b.infos[0]?.exam.difficulty);
      if (aDiff !== bDiff) continue;
      if (a.allocationRank !== b.allocationRank || a.preparationTier !== b.preparationTier) continue;
      const aDates = assignedDatesByGroup.get(a.key)!;
      const bDates = assignedDatesByGroup.get(b.key)!;
      let attempts = 0;
      while (Math.abs(aDates.size - bDates.size) > 1 && attempts++ < studyDates.length) {
        const [high, highDates, low, lowDates] = aDates.size >= bDates.size
          ? [a, aDates, b, bDates]
          : [b, bDates, a, aDates];
        const date = [...highDates].reverse().find((candidate) => {
          const dayList = dayAssignments.get(candidate) || [];
          return low.infos.some((info) => info.exam.date > candidate)
            && !lowDates.has(candidate)
            && dayList.some((task) => task.status === 'pending' && normalizeExamSubjectKey(task.subject) === high.key);
        });
        if (!date) break;
        const dayList = dayAssignments.get(date)!;
        const hIdx = dayList.findIndex((task) => task.status === 'pending' && normalizeExamSubjectKey(task.subject) === high.key);
        if (hIdx < 0) break;
        const removed = dayList[hIdx];
        const replacement = createPendingTask(low, date);
        if (!replacement) break;
        dayList.splice(hIdx, 1, replacement);
        result.delete(removed.id);
        result.set(replacement.id, replacement);
        highDates.delete(date);
        lowDates.add(date);
      }
    }
  }

  // Resolve duplicate-Difficult days by replacing a pending Difficult task with an eligible non-Difficult group.
  for (const date of studyDates) {
    const dayTasks = [...result.values()].filter((t) => t.scheduled !== false && t.date === date);
    const diffTasks = dayTasks.filter((t) => isDifficultTask(t.difficulty));
    if (diffTasks.length <= 1) continue;
    const pendingExtraDiff = diffTasks.filter((t) => t.status === 'pending').slice(1);
    for (const extra of pendingExtraDiff) {
      const existingKeys = new Set(dayTasks.filter((t) => t.id !== extra.id).map((t) => normalizeExamSubjectKey(t.subject)));
      const replacementGroup = [...orderedForPlacement]
        .filter((g) => {
          if (isDifficultTask(g.infos[0]?.exam.difficulty)) return false;
          if (existingKeys.has(g.key)) return false;
          if (assignedDatesByGroup.get(g.key)?.has(date)) return false;
          return g.infos.some((info) => info.exam.date > date);
        })
        .sort((a, b) => {
          const aZero = (assignedDatesByGroup.get(a.key)?.size || 0) === 0 ? -1 : 0;
          const bZero = (assignedDatesByGroup.get(b.key)?.size || 0) === 0 ? -1 : 0;
          if (aZero !== bZero) return aZero - bZero;
          const aDef = (targetByGroup.get(a.key) || 0) - (assignedDatesByGroup.get(a.key)?.size || 0);
          const bDef = (targetByGroup.get(b.key) || 0) - (assignedDatesByGroup.get(b.key)?.size || 0);
          return bDef - aDef || compareFairTie(a, b);
        })[0];
      if (replacementGroup) {
        const replacementTask = createPendingTask(replacementGroup, date);
        if (replacementTask) {
          result.delete(extra.id);
          assignedDatesByGroup.get(normalizeExamSubjectKey(extra.subject))?.delete(date);
          result.set(replacementTask.id, replacementTask);
          assignedDatesByGroup.get(replacementGroup.key)?.add(date);
          dayTasks.splice(dayTasks.findIndex((t) => t.id === extra.id), 1, replacementTask);
        }
      }
    }
  }

  // Pair-completion pass: only pair 1-subject days with an opposite-difficulty group that still has deficit or 0 days.
  for (const date of studyDates) {
    const current = [...result.values()].filter((t) => t.scheduled !== false && t.date === date);
    if (current.length !== 1) continue;
    const fixedCount = fixedByDate.get(date)?.length || 0;
    const allowedTotal = Math.min(2, maxTotalSlotsOnDate(date, chosenDailyCap));
    if (current.length >= allowedTotal) continue;
    if ((current.length - fixedCount) >= maxNewPendingOnDate(date, chosenDailyCap)) continue;
    const currentHasDiff = isDifficultTask(current[0].difficulty);
    const currentKeys = new Set(current.map((t) => normalizeExamSubjectKey(t.subject)));
    const candidates = orderedForPlacement.filter((g) => {
      if (currentKeys.has(g.key)) return false;
      if (assignedDatesByGroup.get(g.key)?.has(date)) return false;
      const gIsDiff = isDifficultTask(g.infos[0]?.exam.difficulty);
      if (currentHasDiff === gIsDiff) return false;
      const size = assignedDatesByGroup.get(g.key)?.size || 0;
      const target = targetByGroup.get(g.key) || 0;
      if (size > 0 && size >= target) return false;
      return g.infos.some((info) => info.exam.date > date);
    });
    candidates.sort((a, b) => {
      const aZero = (assignedDatesByGroup.get(a.key)?.size || 0) === 0 ? -1 : 0;
      const bZero = (assignedDatesByGroup.get(b.key)?.size || 0) === 0 ? -1 : 0;
      if (aZero !== bZero) return aZero - bZero;
      const aDeficit = (targetByGroup.get(a.key) || 0) - (assignedDatesByGroup.get(a.key)?.size || 0);
      const bDeficit = (targetByGroup.get(b.key) || 0) - (assignedDatesByGroup.get(b.key)?.size || 0);
      return bDeficit - aDeficit || compareFairTie(a, b);
    });
    const filler = candidates[0];
    if (filler) {
      const task = createPendingTask(filler, date);
      if (task) {
        result.set(task.id, task);
        assignedDatesByGroup.get(filler.key)?.add(date);
        dayAssignments.set(date, [...(dayAssignments.get(date) || []), task]);
      }
    }
  }

  // Final reconciliation pass: ensure every active scheduled date has 1-3 distinct subjects
  // inside the common preparation window with no duplicate normalized subjects.
  const scheduledByDate = new Map<string, StudyTask[]>();
  // TAIL_ZERO_DIFF_RESCUE: last-chance 1-slot swap after pruning/filling if a Difficult group is still at 0.
  for (let rescueRound = 0; rescueRound < 2; rescueRound += 1) {
  for (const group of orderedForPlacement) {
    if (!isDifficultTask(group.infos[0]?.exam.difficulty)) continue;
    const gDates = assignedDatesByGroup.get(group.key);
    if (!gDates || gDates.size >= 2) continue;
    let swapped = false;
    for (const donor of [...orderedForPlacement].reverse()) {
      if (donor.key === group.key || !isDifficultTask(donor.infos[0]?.exam.difficulty)) continue;
      const dDates = assignedDatesByGroup.get(donor.key);
      if (!dDates || dDates.size <= (gDates.size === 0 ? 1 : 2)) continue;
      for (const date of [...dDates].reverse()) {
        if (!group.infos.some((info) => info.exam.date > date)) continue;
        const currentTasks = [...result.values()].filter((t) => t.scheduled !== false && t.date === date);
        if (currentTasks.some((t) => normalizeExamSubjectKey(t.subject) === group.key)) continue;
        const dTask = currentTasks.find((t) => normalizeExamSubjectKey(t.subject) === donor.key && t.status === 'pending');
        if (!dTask) continue;
        const replacement = createPendingTask(group, date);
        if (!replacement) continue;
        result.delete(dTask.id);
        result.set(replacement.id, replacement);
        dDates.delete(date);
        gDates.add(date);
        swapped = true;
        break;
      }
      if (swapped) break;
    }
  }

  }
    // TAIL_NON_DIFF_RESCUE: lift Medium/Easy groups below 2 days from same-category donors.
  for (let round = 0; round < 2; round += 1) {
    for (const group of orderedForPlacement) {
      if (isDifficultTask(group.infos[0]?.exam.difficulty)) continue;
      const gDates = assignedDatesByGroup.get(group.key);
      if (!gDates || gDates.size >= 2) continue;
      let swapped = false;
      for (const donor of [...orderedForPlacement].reverse()) {
        if (donor.key === group.key || isDifficultTask(donor.infos[0]?.exam.difficulty)) continue;
        const dDates = assignedDatesByGroup.get(donor.key);
        if (!dDates || dDates.size <= (gDates.size === 0 ? 1 : 2)) continue;
        for (const date of [...dDates].reverse()) {
          if (!group.infos.some((info) => info.exam.date > date)) continue;
          const currentTasks = [...result.values()].filter((t) => t.scheduled !== false && t.date === date);
          if (currentTasks.some((t) => normalizeExamSubjectKey(t.subject) === group.key)) continue;
          const dTask = currentTasks.find((t) => normalizeExamSubjectKey(t.subject) === donor.key && t.status === 'pending');
          if (!dTask) continue;
          const replacement = createPendingTask(group, date);
          if (!replacement) continue;
          result.delete(dTask.id);
          result.set(replacement.id, replacement);
          dDates.delete(date);
          gDates.add(date);
          swapped = true;
          break;
        }
        if (swapped) break;
      }
    }
  }

  // POST_TAIL_BALANCE: keep same-difficulty pairs balanced after tail rescue.
  for (let pass = 0; pass < 3; pass += 1) {
    let moved = false;
    const allowCrossRankFloor = pass === 2;
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        const a = groups[i];
        const b = groups[j];
        const aDiff = isDifficultTask(a.infos[0]?.exam.difficulty);
        const bDiff = isDifficultTask(b.infos[0]?.exam.difficulty);
        if (aDiff !== bDiff) continue;
        const samePref = a.allocationRank === b.allocationRank && a.preparationTier === b.preparationTier;
        const aDates = assignedDatesByGroup.get(a.key)!;
        const bDates = assignedDatesByGroup.get(b.key)!;
        if (!samePref && !(allowCrossRankFloor && Math.min(aDates.size, bDates.size) < 2)) continue;
        const [high, highDates, low, lowDates] = aDates.size >= bDates.size
          ? [a, aDates, b, bDates]
          : [b, bDates, a, aDates];
        if (highDates.size - lowDates.size <= 1) continue;
        for (const date of [...highDates].reverse()) {
          if (!low.infos.some((info) => info.exam.date > date)) continue;
          const currentTasks = [...result.values()].filter((t) => t.scheduled !== false && t.date === date);
          if (currentTasks.some((t) => normalizeExamSubjectKey(t.subject) === low.key)) continue;
          const hTask = currentTasks.find((t) => normalizeExamSubjectKey(t.subject) === high.key && t.status === 'pending');
          if (!hTask) continue;
          const replacement = createPendingTask(low, date);
          if (!replacement) continue;
          result.delete(hTask.id);
          result.set(replacement.id, replacement);
          highDates.delete(date);
          lowDates.add(date);
          moved = true;
          break;
        }
      }
    }
    if (!moved) break;
  }
for (const task of result.values()) {
    if (task.scheduled !== false) {
      scheduledByDate.set(task.date, [...(scheduledByDate.get(task.date) || []), task]);
    }
  }
  for (const [date, dayTasks] of scheduledByDate) {
    const idsByName = new Map<string, Set<string>>();
    for (const task of dayTasks) {
      const subjectKey = normalizeExamSubjectKey(task.subject);
      idsByName.set(subjectKey, new Set([...(idsByName.get(subjectKey) || []), task.examId]));
    }
    const hasDuplicateSubjectNames = [...idsByName.values()].some((ids) => ids.size > 1);
    const isValidDay = studyDates.includes(date)
      && dayTasks.length >= 1
      && dayTasks.length <= MAX_DAILY_SUBJECTS
      && idsByName.size === dayTasks.length
      && !hasDuplicateSubjectNames;
    if (isValidDay) continue;
    for (const task of dayTasks) {
      result.set(task.id, {
        ...task,
        scheduled: false,
        unscheduledReason: task.unscheduledReason || 'daily_limit_reconciled',
      });
    }
  }

  // Final fairness pass after all capacity reconciliation: equivalent groups
  // with the same cutoff can exchange a pending same-day slot without changing
  // daily load, dates, or the priority ordering.
  const equivalentPeers = new Map<number, SubjectGroup[]>();
  groups.forEach((group) => equivalentPeers.set(group.allocationRank, [...(equivalentPeers.get(group.allocationRank) || []), group]));
  for (const peers of equivalentPeers.values()) {
    for (let i = 0; i < peers.length; i += 1) {
      for (let j = i + 1; j < peers.length; j += 1) {
        const a = peers[i];
        const b = peers[j];
        const cutoffA = Math.min(...a.infos.map((info) => info.examOrdinal - 1));
        const cutoffB = Math.min(...b.infos.map((info) => info.examOrdinal - 1));
        if (cutoffA !== cutoffB) continue;
        const idsA = new Set(a.infos.map((info) => info.exam.id));
        const idsB = new Set(b.infos.map((info) => info.exam.id));
        const getDates = (ids: Set<string>) => new Set([...result.values()].filter((task) => task.scheduled !== false && ids.has(task.examId)).map((task) => task.date));
        let tries = 0;
        while (Math.abs(getDates(idsA).size - getDates(idsB).size) > 1 && tries++ < studyDates.length) {
          const datesA = getDates(idsA);
          const datesB = getDates(idsB);
          const [donorIds, receiver, receiverIds, donorDates, receiverDates] = datesA.size > datesB.size
            ? [idsA, b, idsB, datesA, datesB] as const
            : [idsB, a, idsA, datesB, datesA] as const;
          const date = [...donorDates].reverse().find((candidate) => !receiverDates.has(candidate)
            && [...result.values()].some((task) => task.status === 'pending' && task.scheduled !== false && donorIds.has(task.examId) && task.date === candidate));
          if (!date) break;
          const task = [...result.values()].find((item) => item.status === 'pending' && item.scheduled !== false && donorIds.has(item.examId) && item.date === date);
          const targetInfo = receiver.infos.find((info) => info.exam.date > date);
          if (!task || !targetInfo) break;
          result.delete(task.id);
          const replacement: StudyTask = { ...task, id: `${targetInfo.exam.id}:daily:${date}`, examId: targetInfo.exam.id,
            subject: targetInfo.exam.subject, topic: targetInfo.exam.subject, description: targetInfo.exam.subject,
            difficulty: targetInfo.exam.difficulty };
          result.set(replacement.id, replacement);
        }
      }
    }
  }

  return [...result.values()];
}

export function getExamBadgeColor(status: ReturnType<typeof getExamStatus>) {
  switch (status) {
    case 'Completed':
      return 'bg-emerald-100 text-emerald-700 border border-emerald-200';
    case 'Critical':
      return 'bg-rose-100 text-rose-700 border border-rose-200';
    case 'Urgent':
      return 'bg-amber-100 text-amber-700 border border-amber-200';
    case 'Past':
      return 'bg-slate-200 text-slate-700 border border-slate-300';
    default:
      return 'bg-emerald-100 text-emerald-700 border border-emerald-200';
  }
}

export function getPriorityLabel(priority: 'high' | 'medium' | 'low') {
  return priority === 'high' ? 'High' : priority === 'medium' ? 'Medium' : 'Low';
}
