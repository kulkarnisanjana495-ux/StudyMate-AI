-- Student-owned weekly college constraints and actual study-session duration.
CREATE TABLE IF NOT EXISTS public.student_college_schedules (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  weekly_schedule JSONB NOT NULL,
  max_daily_study_hours NUMERIC(4,1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_college_schedules_daily_limit_check
    CHECK (max_daily_study_hours IS NULL OR max_daily_study_hours BETWEEN 0.5 AND 12)
);

ALTER TABLE public.student_college_schedules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS student_college_schedules_owner ON public.student_college_schedules;
CREATE POLICY student_college_schedules_owner ON public.student_college_schedules
  FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.student_college_schedules TO authenticated;
REVOKE ALL ON public.student_college_schedules FROM anon;

ALTER TABLE public.exam_study_tasks
  ADD COLUMN IF NOT EXISTS actual_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS unscheduled_reason TEXT;

ALTER TABLE public.exam_study_tasks
  DROP CONSTRAINT IF EXISTS exam_study_tasks_actual_duration_minutes_check,
  ADD CONSTRAINT exam_study_tasks_actual_duration_minutes_check
    CHECK (actual_duration_minutes IS NULL OR actual_duration_minutes BETWEEN 1 AND 1440),
  DROP CONSTRAINT IF EXISTS exam_study_tasks_scheduled_time_range_check,
  ADD CONSTRAINT exam_study_tasks_scheduled_time_range_check
    CHECK ((scheduled_start_time IS NULL AND scheduled_end_time IS NULL)
      OR (scheduled_start_time IS NOT NULL AND scheduled_end_time IS NOT NULL AND scheduled_end_time > scheduled_start_time));

NOTIFY pgrst, 'reload schema';
