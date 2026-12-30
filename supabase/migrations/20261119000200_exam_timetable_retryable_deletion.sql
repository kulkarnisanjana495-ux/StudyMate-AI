-- Persist each uploaded file's real private Storage reference and retry state.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS source_file_bucket TEXT,
  ADD COLUMN IF NOT EXISTS source_file_path TEXT,
  ADD COLUMN IF NOT EXISTS storage_delete_completed_at TIMESTAMPTZ;

ALTER TABLE public.exam_timetable_exams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable" ON public.exam_timetable_exams;
CREATE POLICY "Users read own exam timetable"
  ON public.exam_timetable_exams FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own exam timetable preferences" ON public.exam_timetable_exams;
CREATE POLICY "Users update own exam timetable preferences"
  ON public.exam_timetable_exams FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE UPDATE ON TABLE public.exam_timetable_exams FROM anon;
GRANT SELECT, UPDATE ON TABLE public.exam_timetable_exams TO authenticated;

-- Replace the earlier RPC so a stale two-argument function cannot delete exam
-- rows before the exact selected Storage object has been verified absent.
DROP FUNCTION IF EXISTS public.delete_exam_timetable_owned(UUID, UUID[]);

CREATE FUNCTION public.delete_exam_timetable_owned(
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
BEGIN
  IF requesting_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to delete an examination timetable.'
      USING ERRCODE = '42501';
  END IF;

  IF (p_timetable_id IS NULL) = (COALESCE(cardinality(p_exam_ids), 0) = 0) THEN
    RAISE EXCEPTION 'Provide exactly one timetable ID or a non-empty selected examination ID list.'
      USING ERRCODE = '22023';
  END IF;

  IF (p_storage_bucket IS NULL) <> (p_storage_path IS NULL) THEN
    RAISE EXCEPTION 'The Storage bucket and path must be supplied together.'
      USING ERRCODE = '22023';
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
        AND ((p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
          OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids)))
        AND (exam.source_file_path IS DISTINCT FROM p_storage_path
          OR exam.source_file_bucket IS DISTINCT FROM p_storage_bucket)
    ) THEN
      RAISE EXCEPTION 'The selected Storage object does not match the saved timetable reference.'
        USING ERRCODE = '22023';
    END IF;
  ELSIF EXISTS (
    SELECT 1
    FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND ((p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
        OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids)))
      AND exam.source_file_path IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The saved timetable has a Storage reference that must be removed first.'
      USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
  WITH deleted_rows AS (
    DELETE FROM public.exam_timetable_exams AS exam
    WHERE exam.user_id = requesting_user
      AND (
        (p_timetable_id IS NOT NULL AND exam.timetable_id = p_timetable_id)
        OR (p_timetable_id IS NULL AND exam.id = ANY(p_exam_ids))
      )
    RETURNING exam.id
  )
  SELECT COALESCE(array_agg(deleted_rows.id), '{}'::UUID[]), count(*)::INTEGER
  FROM deleted_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[], TEXT, TEXT) TO authenticated;

-- Keep files private and allow only owner-scoped listing/removal through Storage API.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable files" ON storage.objects;
CREATE POLICY "Users read own exam timetable files"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'exam-timetables' AND (storage.foldername(name))[1] = auth.uid()::TEXT);

DROP POLICY IF EXISTS "Users delete own exam timetable files" ON storage.objects;
CREATE POLICY "Users delete own exam timetable files"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'exam-timetables' AND (storage.foldername(name))[1] = auth.uid()::TEXT);

GRANT SELECT, DELETE ON TABLE storage.objects TO authenticated;

NOTIFY pgrst, 'reload schema';
