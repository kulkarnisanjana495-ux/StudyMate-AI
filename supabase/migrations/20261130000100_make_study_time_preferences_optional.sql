-- Daily hours and preferred time are no longer inputs to study-plan generation.
-- Keep the existing columns for compatibility while allowing new plans and tasks
-- to omit those values. Existing saved preference values are preserved.
DO $$
BEGIN
  IF to_regclass('public.exam_study_plans') IS NULL
    OR to_regclass('public.exam_study_tasks') IS NULL THEN
    RAISE EXCEPTION 'Apply the existing exam study-plan table migrations first.';
  END IF;
END
$$;

ALTER TABLE public.exam_study_plans
  ALTER COLUMN available_study_hours DROP NOT NULL,
  ALTER COLUMN preferred_study_time DROP NOT NULL;
ALTER TABLE public.exam_study_plans
  DROP CONSTRAINT IF EXISTS exam_study_plans_available_study_hours_check,
  DROP CONSTRAINT IF EXISTS exam_study_plans_preferred_study_time_check;
ALTER TABLE public.exam_study_plans
  ADD CONSTRAINT exam_study_plans_available_study_hours_check
    CHECK (available_study_hours IS NULL OR (available_study_hours > 0 AND available_study_hours <= 12)),
  ADD CONSTRAINT exam_study_plans_preferred_study_time_check
    CHECK (preferred_study_time IS NULL OR preferred_study_time IN ('Early Morning', 'Morning', 'Afternoon', 'Evening', 'Night', 'Flexible'));

ALTER TABLE public.exam_study_tasks
  ALTER COLUMN duration_minutes DROP NOT NULL,
  ALTER COLUMN preferred_study_time DROP NOT NULL;
ALTER TABLE public.exam_study_tasks
  DROP CONSTRAINT IF EXISTS exam_study_tasks_duration_minutes_check,
  DROP CONSTRAINT IF EXISTS exam_study_tasks_preferred_study_time_check;
ALTER TABLE public.exam_study_tasks
  ADD CONSTRAINT exam_study_tasks_duration_minutes_check
    CHECK (duration_minutes IS NULL OR duration_minutes > 0),
  ADD CONSTRAINT exam_study_tasks_preferred_study_time_check
    CHECK (preferred_study_time IS NULL OR preferred_study_time IN ('Early Morning', 'Morning', 'Afternoon', 'Evening', 'Night', 'Flexible'));

NOTIFY pgrst, 'reload schema';
