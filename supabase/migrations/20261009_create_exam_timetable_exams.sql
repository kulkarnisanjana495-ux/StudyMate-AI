CREATE TABLE IF NOT EXISTS public.exam_timetable_exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  subject_code TEXT,
  exam_date DATE NOT NULL,
  exam_time TEXT,
  venue TEXT,
  semester TEXT,
  exam_type TEXT,
  branch TEXT,
  source_text TEXT,
  source_file_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exam_timetable_exams_user_date
  ON public.exam_timetable_exams (user_id, exam_date);

ALTER TABLE public.exam_timetable_exams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students manage their own exam timetable" ON public.exam_timetable_exams;
CREATE POLICY "Students manage their own exam timetable"
  ON public.exam_timetable_exams
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.exam_timetable_exams TO authenticated;