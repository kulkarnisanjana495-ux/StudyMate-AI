-- Subject difficulty is no longer required by study-plan generation.
-- Existing task values are preserved; newly generated tasks may leave it NULL.
ALTER TABLE public.exam_study_tasks
  ALTER COLUMN difficulty DROP NOT NULL;

NOTIFY pgrst, 'reload schema';
