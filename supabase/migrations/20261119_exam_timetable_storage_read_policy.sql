-- Allow authenticated users to list and download only their own private
-- examination timetable documents. Existing upload policy remains unchanged.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own exam timetable files" ON storage.objects;
CREATE POLICY "Users read own exam timetable files"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

GRANT SELECT ON TABLE storage.objects TO authenticated;

NOTIFY pgrst, 'reload schema';
