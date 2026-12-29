-- Add timetable grouping and study rhythm preferences to the existing exam
-- table. Historical exam rows remain present and existing values stay intact.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS timetable_id UUID,
  ADD COLUMN IF NOT EXISTS difficulty TEXT,
  ADD COLUMN IF NOT EXISTS preparation_level TEXT,
  ADD COLUMN IF NOT EXISTS available_study_hours INTEGER,
  ADD COLUMN IF NOT EXISTS preferred_study_time TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_timetable_exams_difficulty_check') THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_difficulty_check
      CHECK (difficulty IS NULL OR difficulty IN ('Easy', 'Medium', 'Difficult')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_timetable_exams_preparation_level_check') THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_preparation_level_check
      CHECK (preparation_level IS NULL OR preparation_level IN ('Beginner', 'Intermediate', 'Well Prepared')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_timetable_exams_available_study_hours_check') THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_available_study_hours_check
      CHECK (available_study_hours IS NULL OR available_study_hours BETWEEN 1 AND 12) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exam_timetable_exams_preferred_study_time_check') THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_preferred_study_time_check
      CHECK (preferred_study_time IS NULL OR preferred_study_time IN ('Morning', 'Afternoon', 'Evening')) NOT VALID;
  END IF;
END $$;

ALTER TABLE public.exam_timetable_exams
  VALIDATE CONSTRAINT exam_timetable_exams_difficulty_check,
  VALIDATE CONSTRAINT exam_timetable_exams_preparation_level_check,
  VALIDATE CONSTRAINT exam_timetable_exams_available_study_hours_check,
  VALIDATE CONSTRAINT exam_timetable_exams_preferred_study_time_check;

CREATE INDEX IF NOT EXISTS idx_exam_timetable_exams_user_timetable_date
  ON public.exam_timetable_exams (user_id, timetable_id, exam_date);

DROP POLICY IF EXISTS "Users update own exam timetable preferences" ON public.exam_timetable_exams;
CREATE POLICY "Users update own exam timetable preferences"
  ON public.exam_timetable_exams
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE UPDATE ON TABLE public.exam_timetable_exams FROM anon;
GRANT UPDATE ON TABLE public.exam_timetable_exams TO authenticated;

NOTIFY pgrst, 'reload schema';
