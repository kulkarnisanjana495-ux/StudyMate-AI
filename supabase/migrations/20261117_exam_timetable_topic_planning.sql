-- Persist subject syllabus topics and the existing study plan on the owner's timetable rows.
-- No rows or tables are removed; existing owner-only RLS continues to protect these fields.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS syllabus_topics TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS selected_topics TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS topic_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS study_plan JSONB NOT NULL DEFAULT '[]'::jsonb;

REVOKE UPDATE ON TABLE public.exam_timetable_exams FROM anon;
GRANT UPDATE ON TABLE public.exam_timetable_exams TO authenticated;

NOTIFY pgrst, 'reload schema';
