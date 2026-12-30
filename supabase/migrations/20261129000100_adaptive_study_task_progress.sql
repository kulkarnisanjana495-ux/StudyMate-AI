-- Completion timestamp on the existing normalized study-task table.
DO $$
BEGIN
  IF to_regclass('public.exam_study_tasks') IS NULL THEN
    RAISE EXCEPTION 'Required existing table public.exam_study_tasks is missing; apply the exam study-plan migrations first.';
  END IF;
END
$$;

ALTER TABLE public.exam_study_tasks
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL;

NOTIFY pgrst, 'reload schema';
