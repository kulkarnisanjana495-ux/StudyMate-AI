-- Keep a durable owner-scoped cleanup request on the document row. The row is
-- hidden from Uploaded Timetables while cleanup is pending and remains the
-- source of the Storage path and timetable ID needed by retry.
ALTER TABLE public.exam_timetable_documents
  ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMPTZ;

-- Documents whose Storage object was already removed by an earlier partial
-- delete are cleanup requests that should not reappear in Uploaded Timetables.
UPDATE public.exam_timetable_documents
SET deletion_requested_at = storage_delete_completed_at,
    updated_at = NOW()
WHERE deletion_requested_at IS NULL
  AND storage_delete_completed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exam_timetable_documents_pending_cleanup
  ON public.exam_timetable_documents (user_id, deletion_requested_at)
  WHERE deletion_requested_at IS NOT NULL;

NOTIFY pgrst, 'reload schema';
