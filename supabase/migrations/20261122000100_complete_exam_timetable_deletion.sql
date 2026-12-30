-- Timetable preferences, syllabus/topic progress, and study plans are columns
-- on exam_timetable_exams. Deleting its owner document must cascade its exams.
DO $$
DECLARE
  existing_constraint RECORD;
BEGIN
  FOR existing_constraint IN
    SELECT constraint_row.conname
    FROM pg_constraint AS constraint_row
    WHERE constraint_row.contype = 'f'
      AND constraint_row.conrelid = 'public.exam_timetable_exams'::regclass
      AND constraint_row.confrelid = 'public.exam_timetable_documents'::regclass
  LOOP
    EXECUTE format(
      'ALTER TABLE public.exam_timetable_exams DROP CONSTRAINT %I',
      existing_constraint.conname
    );
  END LOOP;

  ALTER TABLE public.exam_timetable_exams
    ADD CONSTRAINT exam_timetable_exams_timetable_owner_fkey
    FOREIGN KEY (timetable_id, user_id)
    REFERENCES public.exam_timetable_documents (id, user_id)
    ON DELETE CASCADE
    NOT VALID;
END;
$$;

-- Storage is removed separately through the authenticated Storage API. This
-- owner-scoped transaction then removes the document and all associated rows.
CREATE OR REPLACE FUNCTION public.delete_exam_timetable_owned(
  p_timetable_id UUID,
  p_exam_ids UUID[],
  p_storage_bucket TEXT,
  p_storage_path TEXT
)
RETURNS TABLE(deleted_ids UUID[], deleted_count INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  requesting_user UUID := auth.uid();
  saved_document public.exam_timetable_documents%ROWTYPE;
  document_found BOOLEAN := FALSE;
  ids_to_delete UUID[] := '{}'::UUID[];
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to delete an examination timetable.'
      USING ERRCODE = '42501';
  END IF;
  IF (p_timetable_id IS NULL) = (COALESCE(cardinality(p_exam_ids), 0) = 0) THEN
    RAISE EXCEPTION 'Provide exactly one timetable ID or a non-empty examination ID list.'
      USING ERRCODE = '22023';
  END IF;
  IF (p_storage_bucket IS NULL) <> (p_storage_path IS NULL) THEN
    RAISE EXCEPTION 'The Storage bucket and path must be provided together.'
      USING ERRCODE = '22023';
  END IF;

  IF p_timetable_id IS NOT NULL THEN
    SELECT * INTO saved_document
    FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id
      AND document.user_id = requesting_user
    FOR UPDATE;
    document_found := FOUND;

    IF NOT document_found AND EXISTS (
      SELECT 1
      FROM public.exam_timetable_documents AS document
      WHERE document.id = p_timetable_id
    ) THEN
      RAISE EXCEPTION 'The selected timetable belongs to another user.'
        USING ERRCODE = '42501';
    END IF;

    IF document_found AND (
      saved_document.storage_bucket IS DISTINCT FROM p_storage_bucket
      OR saved_document.storage_path IS DISTINCT FROM p_storage_path
    ) THEN
      RAISE EXCEPTION 'The selected Storage object does not match the saved timetable document.'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.exam_timetable_exams AS exam
      WHERE exam.id = ANY(p_exam_ids)
        AND exam.user_id <> requesting_user
    ) THEN
      RAISE EXCEPTION 'One or more selected examinations belong to another user.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_storage_path IS NOT NULL THEN
    IF p_storage_bucket <> 'exam-timetables'
      OR (storage.foldername(p_storage_path))[1] <> requesting_user::TEXT THEN
      RAISE EXCEPTION 'The selected Storage object is not owned by the authenticated user.'
        USING ERRCODE = '42501';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM storage.objects AS object
      WHERE object.bucket_id = p_storage_bucket
        AND object.name = p_storage_path
    ) THEN
      RAISE EXCEPTION 'The selected timetable file still exists in Storage.'
        USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.exam_timetable_exams AS exam
      WHERE exam.user_id = requesting_user
        AND (
          (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
          OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
        )
        AND exam.source_file_path IS NOT NULL
        AND (
          exam.source_file_bucket IS DISTINCT FROM p_storage_bucket
          OR exam.source_file_path IS DISTINCT FROM p_storage_path
        )
    ) THEN
      RAISE EXCEPTION 'The Storage object does not match the selected examination records.'
        USING ERRCODE = '22023';
    END IF;
  ELSIF (document_found AND saved_document.storage_path IS NOT NULL)
    OR EXISTS (
      SELECT 1
      FROM public.exam_timetable_exams AS exam
      WHERE exam.user_id = requesting_user
        AND (
          (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
          OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
        )
        AND exam.source_file_path IS NOT NULL
    ) THEN
    RAISE EXCEPTION 'The saved timetable file must be removed before database cleanup.'
      USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(array_agg(exam.id), '{}'::UUID[])
  INTO ids_to_delete
  FROM public.exam_timetable_exams AS exam
  WHERE exam.user_id = requesting_user
    AND (
      (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
      OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
    );

  IF p_timetable_id IS NOT NULL THEN
    DELETE FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id
      AND document.user_id = requesting_user;
  END IF;

  -- Also remove legacy/orphaned rows that predate the composite FK.
  DELETE FROM public.exam_timetable_exams AS exam
  WHERE exam.user_id = requesting_user
    AND (
      (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
      OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
    );

  IF p_timetable_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id
      AND document.user_id = requesting_user
  ) THEN
    RAISE EXCEPTION 'Timetable document deletion did not complete.'
      USING ERRCODE = '55000';
  END IF;
  IF cardinality(ids_to_delete) > 0 AND EXISTS (
    SELECT 1
    FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND exam.id = ANY(ids_to_delete)
  ) THEN
    RAISE EXCEPTION 'Associated examination cleanup did not complete.'
      USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
  SELECT ids_to_delete, cardinality(ids_to_delete)::INTEGER;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
