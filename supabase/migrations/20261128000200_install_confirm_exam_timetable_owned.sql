-- Forward repair: re-install the reviewed, owner-scoped confirmation RPC. The existing function body was reviewed in 20261126000200; this migration makes the intended signature available on projects whose hosted migration history missed it.
-- Keep timetable file metadata in exam_timetable_documents. The deployed
-- exam_timetable_exams schema is not required to have source_file_bucket or
-- source_file_path columns.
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
SET search_path = public, storage, pg_temp
AS $$
DECLARE
  requesting_user UUID := auth.uid();
  saved_document public.exam_timetable_documents%ROWTYPE;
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
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to confirm an examination timetable.'
      USING ERRCODE = '42501';
  END IF;

  IF p_timetable_id IS NULL OR NULLIF(BTRIM(p_semester), '') IS NULL
    OR jsonb_typeof(p_reviewed_rows) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_reviewed_rows) = 0 THEN
    RAISE EXCEPTION 'A timetable ID, semester, and at least one reviewed examination are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_file_bucket IS DISTINCT FROM 'exam-timetables'
    OR p_source_file_path IS NULL
    OR (storage.foldername(p_source_file_path))[1] IS DISTINCT FROM requesting_user::TEXT THEN
    RAISE EXCEPTION 'A verified timetable file owned by the authenticated student is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT document.* INTO saved_document
  FROM public.exam_timetable_documents AS document
  WHERE document.id = p_timetable_id AND document.user_id = requesting_user
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The uploaded timetable record was not found for this student.'
      USING ERRCODE = 'P0002';
  END IF;
  IF saved_document.storage_bucket IS DISTINCT FROM p_source_file_bucket
    OR saved_document.storage_path IS DISTINCT FROM p_source_file_path
    OR saved_document.storage_delete_completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'The saved timetable file reference does not match this document.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects AS object
    WHERE object.bucket_id = saved_document.storage_bucket
      AND object.name = saved_document.storage_path
  ) THEN
    RAISE EXCEPTION 'The uploaded timetable file is missing from Storage.'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(requesting_user::TEXT || p_timetable_id::TEXT, 0));
  normalized_semester := LOWER(REGEXP_REPLACE(BTRIM(p_semester), '\s+', ' ', 'g'));

  FOR reviewed_row IN
    SELECT * FROM jsonb_to_recordset(p_reviewed_rows) AS row_data(
      subject TEXT,
      exam_date DATE,
      subject_code TEXT,
      exam_time TEXT,
      venue TEXT,
      branch TEXT,
      source_text TEXT
    )
  LOOP
    IF NULLIF(BTRIM(reviewed_row.subject), '') IS NULL OR reviewed_row.exam_date IS NULL
      OR NULLIF(BTRIM(reviewed_row.exam_time), '') IS NULL
      OR NULLIF(BTRIM(reviewed_row.branch), '') IS NULL THEN
      RAISE EXCEPTION 'Every examination requires a subject, date, time and department.'
        USING ERRCODE = '22023';
    END IF;

    normalized_subject := LOWER(REGEXP_REPLACE(
      REGEXP_REPLACE(BTRIM(reviewed_row.subject), '\s*\(\s*\)\s*$', ''),
      '\s+', ' ', 'g'
    ));
    normalized_branch := LOWER(REGEXP_REPLACE(BTRIM(reviewed_row.branch), '\s+', ' ', 'g'));
    row_key := normalized_subject || '|' || reviewed_row.exam_date::TEXT || '|'
      || LOWER(COALESCE(BTRIM(reviewed_row.subject_code), '')) || '|'
      || LOWER(REGEXP_REPLACE(BTRIM(reviewed_row.exam_time), '\s+', ' ', 'g')) || '|'
      || normalized_semester || '|' || normalized_branch;
    IF row_key = ANY(seen_row_keys) THEN CONTINUE; END IF;
    seen_row_keys := array_append(seen_row_keys, row_key);

    SELECT exam.id INTO existing_id
    FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND exam.timetable_id = p_timetable_id
      AND LOWER(REGEXP_REPLACE(BTRIM(exam.subject), '\s+', ' ', 'g')) = normalized_subject
      AND exam.exam_date = reviewed_row.exam_date
      AND LOWER(COALESCE(BTRIM(exam.subject_code), '')) = LOWER(COALESCE(BTRIM(reviewed_row.subject_code), ''))
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.exam_time, '')), '\s+', ' ', 'g'))
        = LOWER(REGEXP_REPLACE(BTRIM(reviewed_row.exam_time), '\s+', ' ', 'g'))
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.semester, '')), '\s+', ' ', 'g')) = normalized_semester
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.branch, '')), '\s+', ' ', 'g')) = normalized_branch
    ORDER BY exam.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF existing_id IS NOT NULL THEN
      UPDATE public.exam_timetable_exams AS exam
      SET subject = BTRIM(reviewed_row.subject),
          subject_code = NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
          exam_date = reviewed_row.exam_date,
          exam_time = NULLIF(BTRIM(reviewed_row.exam_time), ''),
          venue = NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''),
          branch = NULLIF(BTRIM(reviewed_row.branch), ''),
          source_text = NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''),
          semester = BTRIM(p_semester)
      WHERE exam.id = existing_id AND exam.user_id = requesting_user
      RETURNING exam.id INTO saved_row_id;
      updated_accumulator := updated_accumulator + 1;
    ELSE
      INSERT INTO public.exam_timetable_exams (
        user_id, subject, subject_code, exam_date, exam_time, venue, semester,
        branch, source_text, timetable_id
      ) VALUES (
        requesting_user, BTRIM(reviewed_row.subject),
        NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
        reviewed_row.exam_date, NULLIF(BTRIM(reviewed_row.exam_time), ''),
        NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''), BTRIM(p_semester),
        NULLIF(BTRIM(reviewed_row.branch), ''),
        NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''), p_timetable_id
      ) RETURNING id INTO saved_row_id;
      inserted_accumulator := inserted_accumulator + 1;
    END IF;
    saved_ids_accumulator := array_append(saved_ids_accumulator, saved_row_id);
    existing_id := NULL;
  END LOOP;

  UPDATE public.exam_timetable_documents AS document
  SET original_filename = COALESCE(NULLIF(BTRIM(p_source_file_name), ''), document.original_filename),
      semester = BTRIM(p_semester),
      extracted_rows = p_reviewed_rows,
      extracted_subject_count = cardinality(saved_ids_accumulator),
      extraction_status = 'extracted',
      extraction_error = NULL,
      confirmation_status = 'confirmed',
      updated_at = NOW()
  WHERE document.id = p_timetable_id AND document.user_id = requesting_user;

  RETURN QUERY SELECT saved_ids_accumulator, inserted_accumulator, updated_accumulator;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
