-- Ensure the timetable storage-reference fields exist in the connected schema.
-- IF NOT EXISTS makes this safe after the retryable-deletion migration has run.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS source_file_bucket TEXT,
  ADD COLUMN IF NOT EXISTS source_file_path TEXT,
  ADD COLUMN IF NOT EXISTS storage_delete_completed_at TIMESTAMPTZ;

-- The existing Member 3 uploader stores documents in this private bucket.
-- Populate only rows that already contain a real stored path; do not invent paths.
UPDATE public.exam_timetable_exams
SET source_file_bucket = 'exam-timetables'
WHERE source_file_path IS NOT NULL
  AND source_file_bucket IS NULL;

NOTIFY pgrst, 'reload schema';
