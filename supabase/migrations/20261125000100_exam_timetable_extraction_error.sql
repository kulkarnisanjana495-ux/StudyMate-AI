ALTER TABLE public.exam_timetable_documents
  ADD COLUMN IF NOT EXISTS extraction_error TEXT;
