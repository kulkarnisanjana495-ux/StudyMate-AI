import {examPeriod} from '../../lib/studyPlanGenerationPolicy';
import type { Exam, StudyTask, StudyTaskStatus } from '../../lib/examPreparation';
import { getDateKey, getUpcomingCommonLastStudyDateKey } from '../../lib/examPreparation';
import { getDuplicateStudyPlanTaskIdDiagnostics, getInvalidStudyPlanDateDiagnostics, reconcileScheduledStudyPlan, validateSavedStudyPlan } from '../../lib/studyScheduler';
import { supabase } from '../../lib/supabase';

type ExistingStudyTaskProgressRow = {
  id: string;
  completion_status: StudyTaskStatus;
  completed_at: string | null;
  actual_duration_minutes?: number | null;
  is_scheduled?: boolean | null;
};

const databaseTask = (task: StudyTask, timetableId: string, userId: string) => ({
  id: task.id,
  study_plan_id: '',
  user_id: userId,
  timetable_id: timetableId,
  exam_id: task.examId,
  scheduled_date: task.date,
  subject: task.subject,
  topic: task.topic,
  task_description: task.description || task.subject,
  task_type: task.type || 'Subject Study',
  completion_status: task.status,
  completed_at: task.completedAt || (task.status === 'completed' ? new Date().toISOString() : null),
  priority: task.priority,
  difficulty: task.difficulty ?? null,
  is_scheduled: task.scheduled !== false,
  scheduled_start_time: task.startTime || null,
  scheduled_end_time: task.endTime || null,
  duration_minutes: task.durationMinutes || null,
  actual_duration_minutes: task.actualDurationMinutes || null,
  unscheduled_reason: task.unscheduledReason || null,
});

const sameInstant = (left: string | null | undefined, right: string | null | undefined) => {
  if (!left || !right) return !left && !right;
  return Date.parse(left) === Date.parse(right);
};
const sameTime = (left: string | null | undefined, right: string | null | undefined) =>
  (left || '').slice(0, 5) === (right || '').slice(0, 5);

const STUDY_TASK_READ_COLUMNS = 'id, study_plan_id, user_id, timetable_id, exam_id, scheduled_date, subject, topic, task_description, task_type, completion_status, completed_at, priority, difficulty, is_scheduled, scheduled_start_time, scheduled_end_time, duration_minutes, actual_duration_minutes, unscheduled_reason';

export async function saveExamStudyPlan(input: {
  userId: string;
  timetableId: string;
  exams: Exam[];
  tasks: StudyTask[];
  touchGeneratedAt?: boolean;
  allowStatusChanges?: boolean;
}): Promise<{ planId: string; taskCount: number }> {
  const {
    userId, timetableId, exams, tasks, touchGeneratedAt = true, allowStatusChanges = false,
  } = input;
  if (!userId || !timetableId || !exams.length) throw new Error('A signed-in student and confirmed timetable are required to save a study plan.');
  if (exams.some((exam) => exam.timetableId !== timetableId)) throw new Error('The selected examinations do not all belong to the confirmed timetable.');
  const todayKey = getDateKey();
  if(examPeriod(exams,todayKey)?.status!=='open')throw new Error('Cannot save a new planner once examinations begin or dates are invalid.');
  const examIds = new Set(exams.map((exam) => exam.id));
  const sourceTasks = tasks.filter((task) => examIds.has(task.examId));
  const duplicateTaskIds = getDuplicateStudyPlanTaskIdDiagnostics(sourceTasks);
  if (duplicateTaskIds.length) {
    console.error('[exam-planner-persistence] Duplicate task IDs in the save payload.', duplicateTaskIds);
    throw Object.assign(new Error(`Study-plan payload contains ${duplicateTaskIds.length} duplicate task ID(s).`), {
      plannerOperation: 'study_plan_payload_validation',
    });
  }
  const inputDiagnostics = getInvalidStudyPlanDateDiagnostics(sourceTasks);
  if (inputDiagnostics.length) {
    console.error('[exam-planner-persistence] Invalid input date groups; reconciling before Supabase write.', inputDiagnostics);
  }
  if (inputDiagnostics.some((diagnostic) => diagnostic.sessions.some((session) => session.status === 'pending'))) {
    throw Object.assign(new Error(`Study-plan payload contains active pending sessions in an invalid daily allocation (${inputDiagnostics[0].date}).`), {
      plannerOperation: 'study_plan_payload_validation',
    });
  }
  const examById = new Map(exams.map((exam) => [exam.id, exam]));
  if (sourceTasks.some((task) => {
    if (task.status !== 'pending' || task.scheduled === false) return false;
    const exam = examById.get(task.examId);
    const subjectCutoff = exam && !exam.completed && exam.date>todayKey ? getUpcomingCommonLastStudyDateKey(exams,todayKey) : null;
    return !subjectCutoff || !/^\d{4}-\d{2}-\d{2}$/.test(task.date)
      || task.date < todayKey || task.date > subjectCutoff;
  })) {
    throw Object.assign(new Error('Pending scheduled study sessions must fall between today and the day before the first exam.'), {
      plannerOperation: 'study_plan_payload_validation',
    });
  }
  const sourceValidationErrors = validateSavedStudyPlan(sourceTasks, exams);
  if (sourceValidationErrors.length) {
    throw Object.assign(new Error(`Study-plan payload failed subject-cutoff or daily-pair validation: ${sourceValidationErrors[0]}`), {
      plannerOperation: 'study_plan_payload_validation',
    });
  }
  const currentTasks = reconcileScheduledStudyPlan(sourceTasks, exams, todayKey).tasks;
  const inputValidationErrors = validateSavedStudyPlan(currentTasks, exams);
  if (inputValidationErrors.length) {
    throw Object.assign(new Error(`Study-plan payload failed daily-limit or subject-window validation: ${inputValidationErrors[0]}`), {
      plannerOperation: 'study_plan_payload_validation',
    });
  }
  const planRow = {
    user_id: userId,
    timetable_id: timetableId,
    status: currentTasks.length > 0 && currentTasks.every((task) => task.status === 'completed') ? 'completed' : 'active',
    updated_at: new Date().toISOString(),
    ...(touchGeneratedAt ? { generated_at: new Date().toISOString() } : {}),
  };
  const { data: plan, error: planError } = await supabase.from('exam_study_plans')
    .upsert(planRow, { onConflict: 'user_id,timetable_id' }).select('id').single();
  if (planError) throw Object.assign(new Error(planError.message), { cause: planError, plannerOperation: 'study_plan_parent_insert' });
  if (!plan?.id) throw new Error('Supabase did not return the saved study-plan ID.');

  const { data: savedPlan, error: parentReadError } = await supabase.from('exam_study_plans')
    .select('id, user_id, timetable_id')
    .eq('id', plan.id).eq('user_id', userId).eq('timetable_id', timetableId).maybeSingle();
  if (parentReadError) throw Object.assign(new Error(parentReadError.message), { cause: parentReadError, plannerOperation: 'study_plan_parent_readback' });
  if (!savedPlan || savedPlan.user_id !== userId || savedPlan.timetable_id !== timetableId) {
    throw Object.assign(new Error('Saved study-plan parent did not match the requested owner or timetable.'), { plannerOperation: 'study_plan_parent_verification' });
  }

  // A stable task ID makes retries idempotent. Read first so a regeneration or
  // retry cannot turn a completed/missed session back into pending.
  const rows = currentTasks.map((task) => ({ ...databaseTask(task, timetableId, userId), study_plan_id: plan.id }));
  const { data: priorRows, error: priorError } = await supabase.from('exam_study_tasks')
    .select('id, completion_status, completed_at, actual_duration_minutes, is_scheduled')
    .eq('study_plan_id', plan.id).eq('user_id', userId);
  if (priorError) throw Object.assign(new Error(priorError.message), { cause: priorError, plannerOperation: 'study_plan_existing_task_lookup' });
  const priorById = new Map(((priorRows || []) as ExistingStudyTaskProgressRow[]).map((row) => [row.id, row]));
  for (const row of rows) {
    const prior = priorById.get(row.id);
    if (!prior) continue;
    if (!allowStatusChanges && (prior.completion_status === 'completed' || (prior.completion_status === 'missed' && row.completion_status !== 'completed'))) {
      row.completion_status = prior.completion_status;
    }
    if (!allowStatusChanges && !row.completed_at && prior.completed_at) row.completed_at = prior.completed_at;
    if (!allowStatusChanges && !row.actual_duration_minutes && prior.actual_duration_minutes) row.actual_duration_minutes = prior.actual_duration_minutes;
  }
  if (rows.length) {
    const { error } = await supabase.from('exam_study_tasks').upsert(rows, { onConflict: 'id' });
    if (error) throw Object.assign(new Error(error.message), { cause: error, plannerOperation: 'study_plan_task_insert' });
  }

  // Stable-ID upserts do not remove rows omitted by regeneration. Retire those
  // rows explicitly so a later load cannot merge an obsolete scheduled session
  // back into the active calendar. Completion state remains untouched.
  const incomingIds = new Set(rows.map((row) => row.id));
  const obsoleteScheduledRows = ((priorRows || []) as ExistingStudyTaskProgressRow[])
    .filter((row) => !incomingIds.has(row.id) && row.is_scheduled !== false);
  for (const obsolete of obsoleteScheduledRows) {
    const { data: retired, error: retireError } = await supabase.from('exam_study_tasks')
      .update({ is_scheduled: false, unscheduled_reason: 'superseded_by_regeneration' })
      .eq('id', obsolete.id).eq('study_plan_id', plan.id).eq('user_id', userId)
      .select('id, is_scheduled').maybeSingle();
    if (retireError) throw Object.assign(new Error(retireError.message), { cause: retireError, plannerOperation: 'study_plan_stale_task_retirement' });
    if (!retired || retired.id !== obsolete.id || retired.is_scheduled !== false) {
      throw Object.assign(new Error(`Obsolete task ${obsolete.id} could not be verified as unscheduled.`), { plannerOperation: 'study_plan_stale_task_verification' });
    }
  }

  const { data: savedRows, error: readError } = await supabase.from('exam_study_tasks')
    .select(STUDY_TASK_READ_COLUMNS)
    .eq('study_plan_id', plan.id).eq('user_id', userId);
  if (readError) throw Object.assign(new Error(readError.message), { cause: readError, plannerOperation: 'study_plan_task_readback' });
  if ((savedRows || []).length < rows.length) throw Object.assign(new Error(`Study-plan task verification returned ${(savedRows || []).length} rows; at least ${rows.length} expected.`), { plannerOperation: 'study_plan_task_verification' });
  const verifiedTasks = (savedRows || []).map((row): StudyTask => ({
    id: row.id,
    examId: row.exam_id,
    subject: row.subject,
    topic: row.topic,
    description: row.task_description,
    date: row.scheduled_date,
    priority: row.priority,
    difficulty: row.difficulty || undefined,
    status: row.completion_status as StudyTaskStatus,
    scheduled: row.is_scheduled,
  }));
  const savedDateDiagnostics = getInvalidStudyPlanDateDiagnostics(verifiedTasks);
  const savedValidationErrors = validateSavedStudyPlan(verifiedTasks, exams);
  if (savedDateDiagnostics.length || savedValidationErrors.length) {
    console.error('[exam-planner-persistence] Supabase read-back contains invalid scheduled date groups.', {
      invalidDates: savedDateDiagnostics,
      validationErrors: savedValidationErrors,
    });
    throw Object.assign(new Error(savedValidationErrors[0] || `Supabase read-back has ${savedDateDiagnostics.length} invalid date group(s).`), {
      plannerOperation: 'study_plan_saved_schedule_validation',
    });
  }
  const incomingScheduledIds = new Set(rows.filter((row) => row.is_scheduled).map((row) => row.id));
  const readBackScheduledIds = new Set((savedRows || [])
    .filter((row) => row.is_scheduled !== false)
    .map((row) => row.id));
  const unexpectedScheduledIds = [...readBackScheduledIds].filter((id) => !incomingScheduledIds.has(id));
  const missingScheduledIds = [...incomingScheduledIds].filter((id) => !readBackScheduledIds.has(id));
  if (unexpectedScheduledIds.length || missingScheduledIds.length) {
    throw Object.assign(new Error(`Supabase study-plan read-back has ${unexpectedScheduledIds.length} obsolete scheduled task(s) and ${missingScheduledIds.length} missing scheduled task(s).`), {
      plannerOperation: 'study_plan_task_schedule_verification',
    });
  }
  const savedById = new Map((savedRows || []).map((row) => [row.id, row]));
  const mismatches = rows.filter((row) => {
    const saved = savedById.get(row.id);
    return !saved || saved.study_plan_id !== plan.id || saved.user_id !== userId
      || saved.exam_id !== row.exam_id || saved.scheduled_date !== row.scheduled_date
      || saved.subject !== row.subject || saved.topic !== row.topic
      || saved.task_description !== row.task_description || saved.task_type !== row.task_type
      || saved.completion_status !== row.completion_status || saved.priority !== row.priority
      || !sameInstant(saved.completed_at, row.completed_at)
      || saved.difficulty !== row.difficulty || saved.is_scheduled !== row.is_scheduled
      || !sameTime(saved.scheduled_start_time, row.scheduled_start_time)
      || !sameTime(saved.scheduled_end_time, row.scheduled_end_time)
      || saved.duration_minutes !== row.duration_minutes
      || saved.actual_duration_minutes !== row.actual_duration_minutes
      || saved.unscheduled_reason !== row.unscheduled_reason;
  });
  if (mismatches.length) throw Object.assign(new Error(`Supabase study-plan read-back did not match ${mismatches.length} task(s).`), { plannerOperation: 'study_plan_task_verification' });
  return { planId: plan.id, taskCount: rows.length };
}

export async function loadExamStudyPlanTasks(userId: string, timetableId: string): Promise<StudyTask[] | null> {
  const { data: plan, error: planError } = await supabase.from('exam_study_plans').select('id')
    .eq('user_id', userId).eq('timetable_id', timetableId).maybeSingle();
  if (planError) throw planError;
  if (!plan?.id) return null;
  const { data, error } = await supabase.from('exam_study_tasks').select(STUDY_TASK_READ_COLUMNS)
    .eq('user_id', userId).eq('study_plan_id', plan.id).order('scheduled_date');
  if (error) throw error;
  return (data || []).map((row) => ({
    id: row.id,
    examId: row.exam_id,
    subject: row.subject,
    topic: row.topic,
    description: row.task_description,
    date: row.scheduled_date,
    priority: row.priority,
    difficulty: row.difficulty || undefined,
    status: row.completion_status as StudyTaskStatus,
    completedAt: row.completed_at || undefined,
    type: row.task_type,
    scheduled: row.is_scheduled,
    startTime: row.scheduled_start_time ? String(row.scheduled_start_time).slice(0, 5) : undefined,
    endTime: row.scheduled_end_time ? String(row.scheduled_end_time).slice(0, 5) : undefined,
    durationMinutes: row.duration_minutes || undefined,
    actualDurationMinutes: row.actual_duration_minutes || undefined,
    unscheduledReason: row.unscheduled_reason || undefined,
  }));
}

