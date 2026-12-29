-- Allow fractional daily study hours without discarding saved preferences.
DO $$
BEGIN
  IF to_regclass('public.exam_timetable_exams') IS NULL THEN
    RAISE EXCEPTION 'Required table public.exam_timetable_exams is missing; apply the timetable migrations first.';
  END IF;
  IF to_regclass('public.exam_study_plans') IS NULL THEN
    RAISE EXCEPTION 'Required table public.exam_study_plans is missing; apply the exam study-plan migrations first.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.exam_timetable_exams'::regclass
      AND attname = 'available_study_hours' AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.exam_study_plans'::regclass
      AND attname = 'available_study_hours' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Expected available_study_hours columns are missing; inspect the hosted study schema before applying this migration.';
  END IF;
END
$$;

ALTER TABLE public.exam_timetable_exams
  DROP CONSTRAINT IF EXISTS exam_timetable_exams_available_study_hours_check;
ALTER TABLE public.exam_timetable_exams
  ALTER COLUMN available_study_hours TYPE NUMERIC(4, 2)
  USING available_study_hours::NUMERIC(4, 2);
ALTER TABLE public.exam_timetable_exams
  ADD CONSTRAINT exam_timetable_exams_available_study_hours_check
  CHECK (available_study_hours IS NULL OR (available_study_hours > 0 AND available_study_hours <= 12)) NOT VALID;
ALTER TABLE public.exam_timetable_exams
  VALIDATE CONSTRAINT exam_timetable_exams_available_study_hours_check;

ALTER TABLE public.exam_study_plans
  DROP CONSTRAINT IF EXISTS exam_study_plans_available_study_hours_check;
ALTER TABLE public.exam_study_plans
  ALTER COLUMN available_study_hours TYPE NUMERIC(4, 2)
  USING available_study_hours::NUMERIC(4, 2);
ALTER TABLE public.exam_study_plans
  ADD CONSTRAINT exam_study_plans_available_study_hours_check
  CHECK (available_study_hours > 0 AND available_study_hours <= 12) NOT VALID;
ALTER TABLE public.exam_study_plans
  VALIDATE CONSTRAINT exam_study_plans_available_study_hours_check;

NOTIFY pgrst, 'reload schema';
