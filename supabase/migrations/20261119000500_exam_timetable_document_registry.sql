-- Persist original timetable uploads independently from extraction/confirmation.
-- Existing exam rows are retained and linked to backfilled document metadata.

ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS source_file_bucket TEXT,
  ADD COLUMN IF NOT EXISTS source_file_path TEXT,
  ADD COLUMN IF NOT EXISTS storage_delete_completed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.exam_timetable_documents (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  original_filename TEXT,
  content_type TEXT,
  storage_bucket TEXT,
  storage_path TEXT,
  file_fingerprint TEXT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  semester TEXT,
  extracted_subject_count INTEGER,
  extracted_rows JSONB NOT NULL DEFAULT '[]'::JSONB,
  extraction_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (extraction_status IN ('pending', 'extracted', 'failed', 'legacy')),
  confirmation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (confirmation_status IN ('pending', 'confirmed', 'legacy')),
  storage_delete_completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_timetable_documents_storage_pair_check
    CHECK ((storage_bucket IS NULL) = (storage_path IS NULL)),
  CONSTRAINT exam_timetable_documents_owner_id_unique UNIQUE (id, user_id),
  CONSTRAINT exam_timetable_documents_owner_fingerprint_unique UNIQUE (user_id, file_fingerprint),
  CONSTRAINT exam_timetable_documents_storage_path_unique UNIQUE (storage_bucket, storage_path)
);

CREATE INDEX IF NOT EXISTS idx_exam_timetable_documents_owner_uploaded
  ON public.exam_timetable_documents (user_id, uploaded_at DESC);

-- Preserve the existing private bucket and create it privately if missing.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'exam-timetables',
  'exam-timetables',
  FALSE,
  12582912,
  ARRAY[
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]::TEXT[]
)
ON CONFLICT (id) DO NOTHING;

-- This bucket contains private student timetable documents only.
UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 12582912,
    allowed_mime_types = ARRAY[
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp'
    ]::TEXT[]
WHERE id = 'exam-timetables';

-- Backfill one metadata row per existing timetable ID. Rows without a source
-- file reference are tagged legacy and are not presented as uploaded files.
INSERT INTO public.exam_timetable_documents (
  id, user_id, original_filename, content_type, storage_bucket, storage_path,
  uploaded_at, semester, extraction_status, confirmation_status
)
SELECT
  exam.timetable_id,
  exam.user_id,
  MAX(exam.source_file_name),
  CASE
    WHEN LOWER(MAX(exam.source_file_name)) LIKE '%.docx' THEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    WHEN LOWER(MAX(exam.source_file_name)) LIKE '%.pdf' THEN 'application/pdf'
    WHEN LOWER(MAX(exam.source_file_name)) LIKE '%.png' THEN 'image/png'
    WHEN LOWER(MAX(exam.source_file_name)) LIKE '%.webp' THEN 'image/webp'
    WHEN LOWER(MAX(exam.source_file_name)) ~ '\.(jpe?g)$' THEN 'image/jpeg'
    ELSE NULL
  END,
  MAX(COALESCE(exam.source_file_bucket, CASE WHEN exam.source_file_path IS NOT NULL THEN 'exam-timetables' END)),
  MAX(exam.source_file_path),
  MIN(exam.created_at),
  MAX(exam.semester),
  CASE WHEN BOOL_OR(exam.source_file_path IS NOT NULL) THEN 'extracted' ELSE 'legacy' END,
  CASE WHEN COUNT(*) > 0 THEN 'confirmed' ELSE 'legacy' END
FROM public.exam_timetable_exams AS exam
WHERE exam.timetable_id IS NOT NULL
GROUP BY exam.timetable_id, exam.user_id
ON CONFLICT (id) DO NOTHING;

-- Recover actual private Storage uploads that predate durable metadata rows.
-- Their object name and metadata are read from Supabase Storage; no file paths
-- are synthesized. The authenticated owner's folder supplies the owner ID.
INSERT INTO public.exam_timetable_documents (
  id, user_id, original_filename, content_type, storage_bucket, storage_path,
  uploaded_at, semester, extracted_subject_count, extraction_status, confirmation_status
)
SELECT
  CASE
    WHEN object.metadata->>'timetable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (object.metadata->>'timetable_id')::UUID
    ELSE gen_random_uuid()
  END,
  CASE WHEN (storage.foldername(object.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN ((storage.foldername(object.name))[1])::UUID ELSE NULL END,
  COALESCE(object.metadata->>'original_file_name', object.name),
  COALESCE(object.metadata->>'mimetype', 'application/octet-stream'),
  object.bucket_id,
  object.name,
  object.created_at,
  NULLIF(object.metadata->>'semester', ''),
  CASE WHEN object.metadata->>'extracted_subject_count' ~ '^\d+$'
    THEN (object.metadata->>'extracted_subject_count')::INTEGER ELSE NULL END,
  CASE WHEN EXISTS (
    SELECT 1 FROM public.exam_timetable_exams AS exam
    WHERE exam.timetable_id = CASE
      WHEN object.metadata->>'timetable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (object.metadata->>'timetable_id')::UUID
      ELSE NULL
    END
      AND exam.user_id = (storage.foldername(object.name))[1]::UUID
  ) THEN 'extracted' ELSE 'pending' END,
  CASE WHEN EXISTS (
    SELECT 1 FROM public.exam_timetable_exams AS exam
    WHERE exam.timetable_id = CASE
      WHEN object.metadata->>'timetable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (object.metadata->>'timetable_id')::UUID
      ELSE NULL
    END
      AND exam.user_id = (storage.foldername(object.name))[1]::UUID
  ) THEN 'confirmed' ELSE 'pending' END
FROM storage.objects AS object
JOIN auth.users AS owner ON owner.id = CASE
  WHEN (storage.foldername(object.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN ((storage.foldername(object.name))[1])::UUID ELSE NULL END
WHERE object.bucket_id = 'exam-timetables'
  AND (storage.foldername(object.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT DO NOTHING;

-- If an exam-row backfill created the document ID first but had no path, fill
-- that row from the matching real Storage object rather than dropping it as an
-- ID conflict. Never replace a non-null saved object path.
UPDATE public.exam_timetable_documents AS document
SET original_filename = COALESCE(document.original_filename, object.metadata->>'original_file_name', object.name),
    content_type = COALESCE(document.content_type, object.metadata->>'mimetype'),
    storage_bucket = object.bucket_id,
    storage_path = object.name,
    uploaded_at = LEAST(document.uploaded_at, object.created_at),
    semester = COALESCE(document.semester, NULLIF(object.metadata->>'semester', '')),
    extracted_subject_count = COALESCE(
      document.extracted_subject_count,
      CASE WHEN object.metadata->>'extracted_subject_count' ~ '^\d+$'
        THEN (object.metadata->>'extracted_subject_count')::INTEGER ELSE NULL END
    ),
    updated_at = NOW()
FROM storage.objects AS object
WHERE object.bucket_id = 'exam-timetables'
  AND object.metadata->>'timetable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND document.id = CASE
    WHEN object.metadata->>'timetable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (object.metadata->>'timetable_id')::UUID ELSE NULL END
  AND document.user_id = CASE
    WHEN (storage.foldername(object.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN ((storage.foldername(object.name))[1])::UUID ELSE NULL END
  AND document.storage_path IS NULL;

-- Keep the existing grouping ID as the relationship. The composite FK prevents
-- attaching an exam to another user's document and cascades only its exam rows.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.exam_timetable_exams'::regclass
      AND conname = 'exam_timetable_exams_timetable_owner_fkey'
  ) THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_timetable_owner_fkey
      FOREIGN KEY (timetable_id, user_id)
      REFERENCES public.exam_timetable_documents (id, user_id)
      ON DELETE CASCADE;
  END IF;
END;
$$;

ALTER TABLE public.exam_timetable_documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own timetable documents" ON public.exam_timetable_documents;
DROP POLICY IF EXISTS "Users insert own timetable documents" ON public.exam_timetable_documents;
DROP POLICY IF EXISTS "Users update own timetable documents" ON public.exam_timetable_documents;
DROP POLICY IF EXISTS "Users delete own timetable documents" ON public.exam_timetable_documents;

CREATE POLICY "Users read own timetable documents"
  ON public.exam_timetable_documents FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Users insert own timetable documents"
  ON public.exam_timetable_documents FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own timetable documents"
  ON public.exam_timetable_documents FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own timetable documents"
  ON public.exam_timetable_documents FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.exam_timetable_documents FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.exam_timetable_documents TO authenticated;
GRANT INSERT ON TABLE storage.objects TO authenticated;

-- Documents use the existing owner-folder policies. Keep the bucket private and
-- ensure authenticated users can insert only within their own folder.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users upload own exam timetable files" ON storage.objects;
CREATE POLICY "Users upload own exam timetable files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'exam-timetables' AND (storage.foldername(name))[1] = auth.uid()::TEXT);

NOTIFY pgrst, 'reload schema';
