-- Reconcile status columns consumed by upload diagnostics and the retryable
-- timetable deletion queue. Both are nullable markers; existing document and
-- examination rows remain untouched.
ALTER TABLE public.exam_timetable_documents
  ADD COLUMN IF NOT EXISTS extraction_error TEXT,
  ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMPTZ;

-- If Storage removal completed before a deletion request could be recorded,
-- retain the existing retry signal without overwriting an earlier request time.
UPDATE public.exam_timetable_documents
SET deletion_requested_at = storage_delete_completed_at,
    updated_at = NOW()
WHERE deletion_requested_at IS NULL
  AND storage_delete_completed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exam_timetable_documents_pending_cleanup
  ON public.exam_timetable_documents (user_id, deletion_requested_at)
  WHERE deletion_requested_at IS NOT NULL;

NOTIFY pgrst, 'reload schema';
