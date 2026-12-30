import type { Exam, StudyTask } from './examPreparation';
import { getPlannerWindow } from './studyPlanGenerationPolicy';
import { buildConstraintDrivenStudyPlan, validateStudyPlanSchedule } from './studyScheduler';

export function generateLocalFirstStudyPlan(exams: Exam[], progress: StudyTask[], uploadDate: string, today?: string) {
  const period = getPlannerWindow(uploadDate, exams, today);
  if (!period) throw new Error('Invalid preparation period.');
  if (period.emergency || !period.remaining) {
    return { mode: period.mode, emergencyMode: period.emergency, tasks: [], uncoveredExamIds: [], errors: [] };
  }
  const plan = buildConstraintDrivenStudyPlan(exams, progress, period.firstOpenDate, undefined, true);
  const errors = [...plan.errors, ...validateStudyPlanSchedule(plan.tasks, exams, period.firstOpenDate)];
  if (errors.length) throw new Error([...new Set(errors)].join(' '));
  return { ...plan, mode: period.mode, emergencyMode: false };
}
