-- Keep document metadata separate from exam rows and confirm both under one
-- authenticated transaction. Storage upload and metadata INSERT happen before
-- extraction; this RPC only confirms already-saved document metadata.
CREATE OR REPLACE FUNCTION public.confirm_exam_timetable_owned(
  p_timetable_id UUID,
  p_semester TEXT,
  p_reviewed_rows JSONB,
  p_source_file_name TEXT,
  p_source_file_bucket TEXT,
  p_source_file_path TEXT
)
RETURNS TABLE(saved_ids UUID[], inserted_count INTEGER, updated_count INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  requesting_user UUID := auth.uid();
  reviewed_row RECORD;
  existing_id UUID;
  saved_row_id UUID;
  saved_ids_accumulator UUID[] := '{}'::UUID[];
  inserted_accumulator INTEGER := 0;
  updated_accumulator INTEGER := 0;
  seen_row_keys TEXT[] := '{}'::TEXT[];
  row_key TEXT;
  normalized_subject TEXT;
  normalized_semester TEXT;
  normalized_branch TEXT;
  saved_document public.exam_timetable_documents%ROWTYPE;
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to confirm an examination timetable.' USING ERRCODE = '42501';
  END IF;
  IF p_timetable_id IS NULL OR NULLIF(BTRIM(p_semester), '') IS NULL
    OR jsonb_typeof(p_reviewed_rows) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_reviewed_rows) = 0 THEN
    RAISE EXCEPTION 'A timetable ID, semester, and at least one reviewed examination are required.' USING ERRCODE = '22023';
  END IF;
  IF (p_source_file_bucket IS NULL) <> (p_source_file_path IS NULL) THEN
    RAISE EXCEPTION 'The uploaded document bucket and path must be provided together.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO saved_document
  FROM public.exam_timetable_documents AS document
  WHERE document.id = p_timetable_id AND document.user_id = requesting_user
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The uploaded timetable document metadata was not found for this account.' USING ERRCODE = 'P0002';
  END IF;
  IF saved_document.storage_bucket IS NULL OR saved_document.storage_path IS NULL
    OR (p_source_file_bucket IS NOT NULL AND (
      saved_document.storage_bucket IS DISTINCT FROM p_source_file_bucket
      OR saved_document.storage_path IS DISTINCT FROM p_source_file_path
    )) THEN
    RAISE EXCEPTION 'The uploaded document metadata does not match the confirmed file reference.' USING ERRCODE = '22023';
  END IF;
  IF saved_document.storage_bucket <> 'exam-timetables'
    OR (storage.foldername(saved_document.storage_path))[1] <> requesting_user::TEXT THEN
    RAISE EXCEPTION 'The uploaded document is not owned by the authenticated user.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects AS object
    WHERE object.bucket_id = saved_document.storage_bucket
      AND object.name = saved_document.storage_path
  ) THEN
    RAISE EXCEPTION 'The uploaded timetable document was not found in private Storage.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(requesting_user::TEXT, 0));
  FOR reviewed_row IN
    SELECT * FROM jsonb_to_recordset(p_reviewed_rows) AS row_data(
      subject TEXT, exam_date DATE, subject_code TEXT, exam_time TEXT,
      venue TEXT, branch TEXT, source_text TEXT
    )
  LOOP
    IF NULLIF(BTRIM(reviewed_row.subject), '') IS NULL OR reviewed_row.exam_date IS NULL THEN
      RAISE EXCEPTION 'Every reviewed examination requires a subject and exam date.' USING ERRCODE = '22023';
    END IF;
    normalized_subject := LOWER(REGEXP_REPLACE(
      REGEXP_REPLACE(BTRIM(reviewed_row.subject), '\s*\(\s*\)\s*$', ''), '\s+', ' ', 'g'
    ));
    normalized_semester := LOWER(REGEXP_REPLACE(BTRIM(p_semester), '\s+', ' ', 'g'));
    normalized_branch := LOWER(REGEXP_REPLACE(BTRIM(COALESCE(reviewed_row.branch, '')), '\s+', ' ', 'g'));
    row_key := normalized_subject || '|' || reviewed_row.exam_date::TEXT || '|'
      || normalized_semester || '|' || normalized_branch;
    IF row_key = ANY(seen_row_keys) THEN CONTINUE; END IF;
    seen_row_keys := array_append(seen_row_keys, row_key);

    SELECT exam.id INTO existing_id
    FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND LOWER(REGEXP_REPLACE(REGEXP_REPLACE(BTRIM(exam.subject), '\s*\(\s*\)\s*$', ''), '\s+', ' ', 'g')) = normalized_subject
      AND exam.exam_date = reviewed_row.exam_date
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.semester, '')), '\s+', ' ', 'g')) = normalized_semester
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.branch, '')), '\s+', ' ', 'g')) = normalized_branch
    ORDER BY (exam.timetable_id = p_timetable_id) DESC NULLS LAST, exam.created_at DESC
    LIMIT 1 FOR UPDATE;

    IF existing_id IS NOT NULL THEN
      UPDATE public.exam_timetable_exams AS exam
      SET subject = BTRIM(reviewed_row.subject),
          subject_code = NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
          exam_date = reviewed_row.exam_date,
          exam_time = NULLIF(BTRIM(COALESCE(reviewed_row.exam_time, '')), ''),
          venue = NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''),
          branch = NULLIF(BTRIM(COALESCE(reviewed_row.branch, '')), ''),
          source_text = NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''),
          semester = BTRIM(p_semester),
          timetable_id = p_timetable_id
      WHERE exam.id = existing_id AND exam.user_id = requesting_user
      RETURNING exam.id INTO saved_row_id;
      updated_accumulator := updated_accumulator + 1;
    ELSE
      INSERT INTO public.exam_timetable_exams (
        user_id, subject, subject_code, exam_date, exam_time, venue,
        semester, branch, source_text, timetable_id
      ) VALUES (
        requesting_user, BTRIM(reviewed_row.subject),
        NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
        reviewed_row.exam_date,
        NULLIF(BTRIM(COALESCE(reviewed_row.exam_time, '')), ''),
        NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''),
        BTRIM(p_semester), NULLIF(BTRIM(COALESCE(reviewed_row.branch, '')), ''),
        NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''), p_timetable_id
      ) RETURNING id INTO saved_row_id;
      inserted_accumulator := inserted_accumulator + 1;
    END IF;
    saved_ids_accumulator := array_append(saved_ids_accumulator, saved_row_id);
    existing_id := NULL;
  END LOOP;

  UPDATE public.exam_timetable_documents AS document
  SET semester = BTRIM(p_semester),
      extraction_status = 'extracted',
      extracted_subject_count = cardinality(saved_ids_accumulator),
      extracted_rows = p_reviewed_rows,
      confirmation_status = 'confirmed',
      updated_at = NOW()
  WHERE document.id = p_timetable_id AND document.user_id = requesting_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Confirmed document metadata could not be updated.' USING ERRCODE = 'P0002'; END IF;

  RETURN QUERY SELECT saved_ids_accumulator, inserted_accumulator, updated_accumulator;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) TO authenticated;

-- Remove the original document first in the client using the Storage API. This
-- owner-checked transaction then removes document metadata and its FK-cascaded
-- examination/study-plan rows together. Missing objects are safe on retry.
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
    RAISE EXCEPTION 'Authentication is required to delete an examination timetable.' USING ERRCODE = '42501';
  END IF;
  IF (p_timetable_id IS NULL) = (COALESCE(cardinality(p_exam_ids), 0) = 0) THEN
    RAISE EXCEPTION 'Provide exactly one timetable ID or a non-empty selected examination ID list.' USING ERRCODE = '22023';
  END IF;
  IF (p_storage_bucket IS NULL) <> (p_storage_path IS NULL) THEN
    RAISE EXCEPTION 'The Storage bucket and path must be supplied together.' USING ERRCODE = '22023';
  END IF;

  IF p_timetable_id IS NOT NULL THEN
    SELECT * INTO saved_document FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id AND document.user_id = requesting_user FOR UPDATE;
    document_found := FOUND;
    IF document_found THEN
      IF saved_document.storage_bucket IS DISTINCT FROM p_storage_bucket
        OR saved_document.storage_path IS DISTINCT FROM p_storage_path THEN
        RAISE EXCEPTION 'The selected Storage object does not match the saved document reference.' USING ERRCODE = '22023';
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM public.exam_timetable_documents AS document WHERE document.id = p_timetable_id
    ) THEN
      RAISE EXCEPTION 'The selected timetable belongs to another user.' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.exam_timetable_exams AS exam
      WHERE exam.id = ANY(p_exam_ids) AND exam.user_id <> requesting_user
    ) THEN
      RAISE EXCEPTION 'One or more selected examinations belong to another user.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_storage_path IS NOT NULL THEN
    IF p_storage_bucket <> 'exam-timetables'
      OR (storage.foldername(p_storage_path))[1] <> requesting_user::TEXT THEN
      RAISE EXCEPTION 'The selected Storage object is not owned by the authenticated user.' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM storage.objects AS object
      WHERE object.bucket_id = p_storage_bucket AND object.name = p_storage_path) THEN
      RAISE EXCEPTION 'The selected timetable file still exists in Storage.' USING ERRCODE = '55000';
    END IF;
  ELSIF p_timetable_id IS NOT NULL AND document_found AND saved_document.storage_path IS NOT NULL THEN
    RAISE EXCEPTION 'The saved timetable file must be removed before database cleanup.' USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(array_agg(exam.id), '{}'::UUID[]) INTO ids_to_delete
  FROM public.exam_timetable_exams AS exam
  WHERE exam.user_id = requesting_user AND (
    (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
    OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
  );

  IF p_timetable_id IS NOT NULL THEN
    DELETE FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id AND document.user_id = requesting_user;
  END IF;
  DELETE FROM public.exam_timetable_exams AS exam
  WHERE exam.user_id = requesting_user AND (
    (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
    OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
  );

  IF p_timetable_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.exam_timetable_documents AS document
    WHERE document.id = p_timetable_id AND document.user_id = requesting_user
  ) THEN
    RAISE EXCEPTION 'Timetable document deletion did not complete.' USING ERRCODE = '55000';
  END IF;
  IF cardinality(ids_to_delete) > 0 AND EXISTS (
    SELECT 1 FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user AND exam.id = ANY(ids_to_delete)
  ) THEN
    RAISE EXCEPTION 'Associated examination cleanup did not complete.' USING ERRCODE = '55000';
  END IF;

  RETURN QUERY SELECT ids_to_delete, cardinality(ids_to_delete)::INTEGER;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
