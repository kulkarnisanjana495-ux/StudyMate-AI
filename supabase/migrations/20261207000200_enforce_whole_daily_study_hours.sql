ALTER TABLE public.student_college_schedules
  ADD CONSTRAINT student_college_schedules_whole_daily_limit_check
  CHECK (
    max_daily_study_hours IS NULL
    OR (
      max_daily_study_hours BETWEEN 1 AND 10
      AND max_daily_study_hours = trunc(max_daily_study_hours)
    )
  ) NOT VALID;

NOTIFY pgrst, 'reload schema';
