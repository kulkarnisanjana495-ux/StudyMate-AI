-- Delete one authenticated user's selected timetable rows atomically.
-- Study plans and preferences are stored on exam_timetable_exams rows, so they
-- are removed with the owning examination records. This does not touch Storage.
CREATE OR REPLACE FUNCTION public.delete_exam_timetable_owned(
  p_timetable_id UUID DEFAULT NULL,
  p_exam_ids UUID[] DEFAULT '{}'::UUID[]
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

  IF p_timetable_id IS NULL AND COALESCE(cardinality(p_exam_ids), 0) = 0 THEN
    RAISE EXCEPTION 'A timetable ID or selected examination IDs are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_timetable_id IS NOT NULL AND COALESCE(cardinality(p_exam_ids), 0) > 0 THEN
    RAISE EXCEPTION 'Select a timetable ID or examination IDs, not both.'
      USING ERRCODE = '22023';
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

REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_exam_timetable_owned(UUID, UUID[]) TO authenticated;

-- Storage files remain private; authenticated users can remove only objects
-- inside their own exam-timetables folder.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable files" ON storage.objects;
CREATE POLICY "Users read own exam timetable files"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS "Users delete own exam timetable files" ON storage.objects;
CREATE POLICY "Users delete own exam timetable files"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

GRANT DELETE ON TABLE storage.objects TO authenticated;
GRANT SELECT ON TABLE storage.objects TO authenticated;

NOTIFY pgrst, 'reload schema';
