-- Keep timetable files private and scoped to the authenticated owner's folder.
-- Create the private `exam-timetables` bucket in the Supabase Dashboard first.
DROP POLICY IF EXISTS "Users upload own exam timetable files" ON storage.objects;
CREATE POLICY "Users upload own exam timetable files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'exam-timetables' AND (storage.foldername(name))[1] = auth.uid()::text);
