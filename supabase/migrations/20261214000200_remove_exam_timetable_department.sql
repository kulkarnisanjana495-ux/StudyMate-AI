BEGIN;

-- Remove the obsolete subject metadata column without rebuilding either table.
-- IF EXISTS keeps this safe on hosted databases where it was never added.
-- No CASCADE is used, so PostgreSQL will reject the migration rather than
-- silently removing an unreviewed dependent object.
ALTER TABLE IF EXISTS public.exam_timetable_exams
  DROP COLUMN IF EXISTS department;

-- Normalized study tasks also carried the unused field. Dropping it leaves
-- task identities, schedule dates, completion state, and history untouched.
ALTER TABLE IF EXISTS public.exam_study_tasks
  DROP COLUMN IF EXISTS department;

NOTIFY pgrst, 'reload schema';

COMMIT;
