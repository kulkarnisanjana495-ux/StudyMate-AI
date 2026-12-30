BEGIN;

-- Store the student's per-subject department selection. Keep legacy rows NULL;
-- department names are supplied by the student and must not be inferred.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS department TEXT;

-- Existing owner-scoped table policies and grants cover this added column.
NOTIFY pgrst, 'reload schema';

COMMIT;
