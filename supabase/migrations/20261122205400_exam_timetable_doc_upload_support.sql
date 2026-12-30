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

DROP POLICY IF EXISTS "Users upload own exam timetable files" ON storage.objects;
CREATE POLICY "Users upload own exam timetable files"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS "Users read own exam timetable files" ON storage.objects;
CREATE POLICY "Users read own exam timetable files"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'exam-timetables'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

GRANT INSERT, SELECT ON TABLE storage.objects TO authenticated;

NOTIFY pgrst, 'reload schema';
