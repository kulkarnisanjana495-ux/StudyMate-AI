-- Keep the existing avatars bucket private. This migration only adds Storage
-- access policies and does not alter profiles or create/modify the bucket.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets WHERE id = 'avatars' AND public = false
  ) THEN
    RAISE EXCEPTION 'The existing avatars bucket must exist and remain private before applying avatar policies.';
  END IF;
END;
$$;

-- Authenticated users can view avatars so signed URLs can be created for any
-- available profile avatar path.
DROP POLICY IF EXISTS "Authenticated users can view avatars" ON storage.objects;
CREATE POLICY "Authenticated users can view avatars"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'avatars');

-- Owners can insert objects only under their own first-level user-id folder.
DROP POLICY IF EXISTS "Users can upload avatars to their own folder" ON storage.objects;
CREATE POLICY "Users can upload avatars to their own folder"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Owners can update or remove only objects in their own folder.
DROP POLICY IF EXISTS "Users can update avatars in their own folder" ON storage.objects;
CREATE POLICY "Users can update avatars in their own folder"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users can delete avatars in their own folder" ON storage.objects;
CREATE POLICY "Users can delete avatars in their own folder"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Restrictive guards prevent any broader permissive Storage policy from
-- granting cross-user writes to avatars. Other buckets are unaffected.
DROP POLICY IF EXISTS "Avatar inserts must use the owner folder" ON storage.objects;
CREATE POLICY "Avatar inserts must use the owner folder"
  ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id <> 'avatars'
    OR (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Avatar updates must use the owner folder" ON storage.objects;
CREATE POLICY "Avatar updates must use the owner folder"
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (
    bucket_id <> 'avatars'
    OR (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id <> 'avatars'
    OR (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Avatar deletes must use the owner folder" ON storage.objects;
CREATE POLICY "Avatar deletes must use the owner folder"
  ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (
    bucket_id <> 'avatars'
    OR (storage.foldername(name))[1] = auth.uid()::text
  );
