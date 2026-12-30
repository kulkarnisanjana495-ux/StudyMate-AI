-- Restore authenticated owner-only updates after the timetable repair migration
-- removed prior policies. Planner preferences and the JSON study_plan are stored
-- on each student's existing exam rows; this does not create or replace tables.
ALTER TABLE public.exam_timetable_exams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable"
  ON public.exam_timetable_exams;
CREATE POLICY "Users read own exam timetable"
  ON public.exam_timetable_exams
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own exam timetable preferences"
  ON public.exam_timetable_exams;

CREATE POLICY "Users update own exam timetable preferences"
  ON public.exam_timetable_exams
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE UPDATE ON TABLE public.exam_timetable_exams FROM anon;
REVOKE SELECT ON TABLE public.exam_timetable_exams FROM anon;
GRANT SELECT, UPDATE ON TABLE public.exam_timetable_exams TO authenticated;

NOTIFY pgrst, 'reload schema';
