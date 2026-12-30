-- Keep exam_time and branch columns for schema compatibility, but no longer
-- require or retain values for the Exam Preparation timetable workflow.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.exam_timetable_exams') IS NULL
    OR to_regclass('public.exam_timetable_documents') IS NULL THEN
    RAISE EXCEPTION 'Expected Exam Preparation timetable tables were not found.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'exam_timetable_exams'
      AND column_name = 'exam_time' AND is_nullable = 'YES'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'exam_timetable_exams'
      AND column_name = 'branch' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Expected nullable exam_time and branch columns were not found; no changes were applied.';
  END IF;
END;
$$;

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
  sanitized_reviewed_rows JSONB;
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to confirm an examination timetable.'
      USING ERRCODE = '42501';
  END IF;

  IF p_timetable_id IS NULL OR NULLIF(BTRIM(p_semester), '') IS NULL
    OR jsonb_typeof(p_reviewed_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A timetable ID, semester, and at least one reviewed examination are required.'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_reviewed_rows) = 0 THEN
    RAISE EXCEPTION 'A timetable ID, semester, and at least one reviewed examination are required.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_reviewed_rows) AS input_row(value)
    WHERE jsonb_typeof(input_row.value) IS DISTINCT FROM 'object'
      OR jsonb_typeof(input_row.value -> 'subject') IS DISTINCT FROM 'string'
      OR jsonb_typeof(input_row.value -> 'exam_date') IS DISTINCT FROM 'string'
      OR NULLIF(BTRIM(input_row.value ->> 'subject'), '') IS NULL
      OR NULLIF(BTRIM(input_row.value ->> 'exam_date'), '') IS NULL
      OR (input_row.value ->> 'exam_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ) THEN
    RAISE EXCEPTION 'Every examination requires a subject and valid exam date.'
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

  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN jsonb_typeof(input_row.value) = 'object' THEN input_row.value - ARRAY[
          'exam_time', 'time', 'start_time', 'end_time', 'startTime', 'endTime', 'examTime',
          'branch', 'department', 'department_name', 'departmentName'
        ]::TEXT[]
        ELSE input_row.value
      END
      ORDER BY input_row.ordinality
    ),
    '[]'::JSONB
  )
  INTO sanitized_reviewed_rows
  FROM jsonb_array_elements(p_reviewed_rows) WITH ORDINALITY AS input_row(value, ordinality);

  FOR reviewed_row IN
    SELECT * FROM jsonb_to_recordset(sanitized_reviewed_rows) AS row_data(
      subject TEXT,
      exam_date DATE,
      subject_code TEXT,
      venue TEXT,
      source_text TEXT
    )
  LOOP
    normalized_subject := LOWER(REGEXP_REPLACE(
      REGEXP_REPLACE(BTRIM(reviewed_row.subject), '\s*\(\s*\)\s*$', ''),
      '\s+', ' ', 'g'
    ));
    row_key := normalized_subject || '|' || reviewed_row.exam_date::TEXT || '|'
      || LOWER(COALESCE(BTRIM(reviewed_row.subject_code), '')) || '|'
      || normalized_semester;
    IF row_key = ANY(seen_row_keys) THEN CONTINUE; END IF;
    seen_row_keys := array_append(seen_row_keys, row_key);

    SELECT exam.id INTO existing_id
    FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND exam.timetable_id = p_timetable_id
      AND LOWER(REGEXP_REPLACE(
        REGEXP_REPLACE(BTRIM(exam.subject), '\s*\(\s*\)\s*$', ''),
        '\s+', ' ', 'g'
      )) = normalized_subject
      AND exam.exam_date = reviewed_row.exam_date
      AND LOWER(COALESCE(BTRIM(exam.subject_code), ''))
        = LOWER(COALESCE(BTRIM(reviewed_row.subject_code), ''))
      AND LOWER(REGEXP_REPLACE(BTRIM(COALESCE(exam.semester, '')), '\s+', ' ', 'g'))
        = normalized_semester
    ORDER BY exam.created_at DESC, exam.id DESC
    LIMIT 1
    FOR UPDATE;

    IF existing_id IS NOT NULL THEN
      UPDATE public.exam_timetable_exams AS exam
      SET subject = BTRIM(reviewed_row.subject),
          subject_code = NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
          exam_date = reviewed_row.exam_date,
          exam_time = NULL,
          venue = NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''),
          branch = NULL,
          source_text = COALESCE(
            NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''),
            exam.source_text
          ),
          semester = BTRIM(p_semester)
      WHERE exam.id = existing_id AND exam.user_id = requesting_user
      RETURNING exam.id INTO saved_row_id;
      updated_accumulator := updated_accumulator + 1;
    ELSE
      INSERT INTO public.exam_timetable_exams (
        user_id, subject, subject_code, exam_date, exam_time, venue, semester,
        branch, source_text, timetable_id
      ) VALUES (
        requesting_user,
        BTRIM(reviewed_row.subject),
        NULLIF(BTRIM(COALESCE(reviewed_row.subject_code, '')), ''),
        reviewed_row.exam_date,
        NULL,
        NULLIF(BTRIM(COALESCE(reviewed_row.venue, '')), ''),
        BTRIM(p_semester),
        NULL,
        NULLIF(BTRIM(COALESCE(reviewed_row.source_text, '')), ''),
        p_timetable_id
      ) RETURNING id INTO saved_row_id;
      inserted_accumulator := inserted_accumulator + 1;
    END IF;
    saved_ids_accumulator := array_append(saved_ids_accumulator, saved_row_id);
    existing_id := NULL;
  END LOOP;

  UPDATE public.exam_timetable_documents AS document
  SET original_filename = COALESCE(NULLIF(BTRIM(p_source_file_name), ''), document.original_filename),
      semester = BTRIM(p_semester),
      extracted_rows = sanitized_reviewed_rows,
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

-- This idempotently clears legacy values without deleting exam records or plans.
UPDATE public.exam_timetable_exams
SET exam_time = NULL,
    branch = NULL
WHERE exam_time IS NOT NULL OR branch IS NOT NULL;

UPDATE public.exam_timetable_documents AS document
SET extracted_rows = (
  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN extracted_row.value ? 'exam_time' OR extracted_row.value ? 'time'
          OR extracted_row.value ? 'start_time' OR extracted_row.value ? 'end_time'
          OR extracted_row.value ? 'startTime' OR extracted_row.value ? 'endTime'
          OR extracted_row.value ? 'examTime' OR extracted_row.value ? 'branch'
          OR extracted_row.value ? 'department' OR extracted_row.value ? 'department_name'
          OR extracted_row.value ? 'departmentName'
        THEN extracted_row.value - ARRAY[
          'exam_time', 'time', 'start_time', 'end_time', 'startTime', 'endTime', 'examTime',
          'branch', 'department', 'department_name', 'departmentName'
        ]::TEXT[]
        ELSE extracted_row.value
      END
      ORDER BY extracted_row.ordinality
    ),
    '[]'::JSONB
  )
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(document.extracted_rows) = 'array' THEN document.extracted_rows
      ELSE '[]'::JSONB
    END
  ) WITH ORDINALITY AS extracted_row(value, ordinality)
)
WHERE jsonb_typeof(document.extracted_rows) = 'array';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.exam_timetable_exams
    WHERE exam_time IS NOT NULL OR branch IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Legacy exam_time or branch values remain after timetable migration.';
  END IF;

  IF pg_get_functiondef(
    'public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT)'::regprocedure
  ) ILIKE '%Every examination requires a subject, date, time and department.%' THEN
    RAISE EXCEPTION 'The active timetable confirmation function still contains the obsolete validation.';
  END IF;

  IF pg_get_functiondef(
    'public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT)'::regprocedure
  ) ILIKE '%normalized_exam_time%' OR pg_get_functiondef(
    'public.confirm_exam_timetable_owned(UUID, TEXT, JSONB, TEXT, TEXT, TEXT)'::regprocedure
  ) ILIKE '%normalized_branch%' THEN
    RAISE EXCEPTION 'Duplicate detection in the active confirmation function still uses time or branch.';
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
