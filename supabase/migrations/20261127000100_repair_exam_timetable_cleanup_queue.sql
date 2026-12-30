-- Restore the durable deletion retry marker if the original cleanup-queue
-- migration was skipped or the hosted schema drifted after it was applied.
-- The marker is nullable: NULL means no document deletion has been requested.
ALTER TABLE public.exam_timetable_documents
  ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMPTZ;

-- Preserve retryability for objects already removed during an interrupted
-- deletion. Do not overwrite a request timestamp that is already recorded.
UPDATE public.exam_timetable_documents
SET deletion_requested_at = storage_delete_completed_at,
    updated_at = NOW()
WHERE deletion_requested_at IS NULL
  AND storage_delete_completed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exam_timetable_documents_pending_cleanup
  ON public.exam_timetable_documents (user_id, deletion_requested_at)
  WHERE deletion_requested_at IS NOT NULL;

NOTIFY pgrst, 'reload schema';
