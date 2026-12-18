-- Hardens the avatars storage bucket with restrictive owner-folder isolation policies.
-- Preserves all existing permissive policies and retains the owner-folder restriction on SELECT.

DO $$
BEGIN
  -- 1. Restrictive Insert Guard
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'Avatar inserts must use the owner folder'
  ) THEN
    CREATE POLICY "Avatar inserts must use the owner folder"
      ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id <> 'avatars'
        OR (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  -- 2. Restrictive Update Guard
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'Avatar updates must use the owner folder'
  ) THEN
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
  END IF;

  -- 3. Restrictive Delete Guard
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'Avatar deletes must use the owner folder'
  ) THEN
    CREATE POLICY "Avatar deletes must use the owner folder"
      ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
      USING (
        bucket_id <> 'avatars'
        OR (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END;
$$;
