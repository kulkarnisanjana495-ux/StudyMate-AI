DO $$
BEGIN
  IF to_regclass('public.exam_study_tasks') IS NULL THEN
    RAISE EXCEPTION 'Required table public.exam_study_tasks is missing; apply the exam study-plan migrations first.';
  END IF;
END
$$;

ALTER TABLE public.exam_study_tasks
  ADD COLUMN IF NOT EXISTS actual_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS unscheduled_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.exam_study_tasks'::regclass
      AND conname = 'exam_study_tasks_actual_duration_minutes_check'
  ) THEN
    ALTER TABLE public.exam_study_tasks
      ADD CONSTRAINT exam_study_tasks_actual_duration_minutes_check
      CHECK (actual_duration_minutes IS NULL OR actual_duration_minutes BETWEEN 1 AND 1440)
      NOT VALID;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
