-- Migration: 20261124000100_complete_exam_timetable_management_and_deletion.sql
-- Description: Complete Examination Timetable Upload, Extraction, Department Selection, Saving and Deletion.
-- Ensures DELETE permissions, storage object removal policies, atomic single-subject deletion,
-- complete cascade deletion of timetable documents and associated records.

-- 1. Ensure Storage bucket and Storage RLS policies for private exam-timetables bucket
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'exam-timetables',
  'exam-timetables',
  FALSE,
  12582912,
  ARRAY[
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]::TEXT[]
)
ON CONFLICT (id) DO UPDATE
SET public = FALSE,
    file_size_limit = 12582912,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to upload only into their own folder
DROP POLICY IF EXISTS "Users upload own exam timetable files" ON storage.objects;
CREATE POLICY "Users upload own exam timetable files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

-- Allow authenticated users to read only their own timetable files
DROP POLICY IF EXISTS "Users read own exam timetable files" ON storage.objects;
CREATE POLICY "Users read own exam timetable files"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

-- Allow authenticated users to delete only their own timetable files
DROP POLICY IF EXISTS "Users delete own exam timetable files" ON storage.objects;
CREATE POLICY "Users delete own exam timetable files"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

GRANT INSERT, SELECT, DELETE ON TABLE storage.objects TO authenticated;

-- 2. Ensure examination timetable records have full CRUD permissions for authenticated owners
ALTER TABLE public.exam_timetable_exams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable" ON public.exam_timetable_exams;
CREATE POLICY "Users read own exam timetable"
  ON public.exam_timetable_exams FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own exam timetable" ON public.exam_timetable_exams;
CREATE POLICY "Users insert own exam timetable"
  ON public.exam_timetable_exams FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own exam timetable preferences" ON public.exam_timetable_exams;
CREATE POLICY "Users update own exam timetable preferences"
  ON public.exam_timetable_exams FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own exam timetable records" ON public.exam_timetable_exams;
CREATE POLICY "Users delete own exam timetable records"
  ON public.exam_timetable_exams FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.exam_timetable_exams TO authenticated;

-- 3. Ensure exam_timetable_documents has full CRUD permissions for authenticated owners
ALTER TABLE public.exam_timetable_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own timetable documents" ON public.exam_timetable_documents;
CREATE POLICY "Users read own timetable documents"
  ON public.exam_timetable_documents FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own timetable documents" ON public.exam_timetable_documents;
CREATE POLICY "Users insert own timetable documents"
  ON public.exam_timetable_documents FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own timetable documents" ON public.exam_timetable_documents;
CREATE POLICY "Users update own timetable documents"
  ON public.exam_timetable_documents FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own timetable documents" ON public.exam_timetable_documents;
CREATE POLICY "Users delete own timetable documents"
  ON public.exam_timetable_documents FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.exam_timetable_documents TO authenticated;

-- 4. Ensure composite cascade foreign key exists between exam_timetable_exams and exam_timetable_documents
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

-- 5. Atomic single examination row deletion RPC
CREATE OR REPLACE FUNCTION public.delete_single_exam_entry_owned(p_exam_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  requesting_user UUID := auth.uid();
  target_exam public.exam_timetable_exams%ROWTYPE;
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO target_exam
  FROM public.exam_timetable_exams
  WHERE id = p_exam_id AND user_id = requesting_user
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  DELETE FROM public.exam_timetable_exams
  WHERE id = p_exam_id AND user_id = requesting_user;

  IF target_exam.timetable_id IS NOT NULL THEN
    UPDATE public.exam_timetable_documents
    SET extracted_subject_count = (
      SELECT COUNT(DISTINCT LOWER(TRIM(subject)))
      FROM public.exam_timetable_exams
      WHERE timetable_id = target_exam.timetable_id AND user_id = requesting_user
    ),
    updated_at = NOW()
    WHERE id = target_exam.timetable_id AND user_id = requesting_user;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_single_exam_entry_owned(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_single_exam_entry_owned(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_single_exam_entry_owned(UUID) TO authenticated;

-- 6. Complete timetable deletion RPC (safely supports document deletion & batch exam deletion)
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

    -- If a storage path was passed, verify it matches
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
    ELSIF document_found AND saved_document.storage_path IS NOT NULL THEN
      -- If document had a storage path, verify it is gone from Storage
      IF EXISTS (
        SELECT 1
        FROM storage.objects AS object
        WHERE object.bucket_id = saved_document.storage_bucket
          AND object.name = saved_document.storage_path
      ) THEN
        RAISE EXCEPTION 'The saved timetable file must be removed before database cleanup.'
          USING ERRCODE = '55000';
      END IF;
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

  -- Cascade will have removed exams associated with document, but also clean any orphaned records
  DELETE FROM public.exam_timetable_exams AS exam
  WHERE exam.user_id = requesting_user
    AND (
      (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
      OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
    );

  RETURN QUERY
  SELECT ids_to_delete, cardinality(ids_to_delete)::INTEGER;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
