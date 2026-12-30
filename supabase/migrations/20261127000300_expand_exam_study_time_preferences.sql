-- Expand the persisted study-time choices while retaining the existing column.
-- Existing Morning/Afternoon/Evening values remain valid and need no rewrite.
ALTER TABLE public.exam_timetable_exams
  DROP CONSTRAINT IF EXISTS exam_timetable_exams_preferred_study_time_check;

ALTER TABLE public.exam_timetable_exams
  ADD CONSTRAINT exam_timetable_exams_preferred_study_time_check
  CHECK (
    preferred_study_time IS NULL
    OR preferred_study_time IN (
      'Early Morning', 'Morning', 'Afternoon', 'Evening', 'Night', 'Flexible'
    )
  ) NOT VALID;

ALTER TABLE public.exam_timetable_exams
  VALIDATE CONSTRAINT exam_timetable_exams_preferred_study_time_check;

NOTIFY pgrst, 'reload schema';
