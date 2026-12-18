-- Add visual diagram/image indexing and per-message visual metadata to AI Tutor.
-- Preserves all existing text extraction, message history, and strict per-owner RLS.

ALTER TABLE public.ai_tutor_documents
  ADD COLUMN IF NOT EXISTS visual_count INTEGER NOT NULL DEFAULT 0 CHECK (visual_count >= 0),
  ADD COLUMN IF NOT EXISTS has_scanned_pages BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.ai_tutor_pdf_visuals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number > 0),
  visual_index INTEGER NOT NULL CHECK (visual_index > 0),
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL DEFAULT 'image/png'
    CHECK (mime_type IN ('image/png', 'image/webp', 'image/jpeg')),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  visual_type TEXT NOT NULL DEFAULT 'diagram'
    CHECK (visual_type IN (
      'diagram', 'flowchart', 'circuit', 'architecture',
      'chart', 'table', 'illustration', 'equation', 'scanned_page'
    )),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  ocr_text TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  bbox JSONB CHECK (bbox IS NULL OR jsonb_typeof(bbox) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_pdf_visuals_storage_owner CHECK (
    split_part(storage_path, '/', 1) = user_id::text
  ),
  CONSTRAINT ai_tutor_pdf_visuals_doc_page_idx_key UNIQUE (document_id, page_number, visual_index),
  CONSTRAINT ai_tutor_pdf_visuals_document_owner_fkey
    FOREIGN KEY (document_id, user_id)
    REFERENCES public.ai_tutor_documents (id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_visuals_document_page_idx
  ON public.ai_tutor_pdf_visuals (document_id, page_number, visual_index);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_visuals_user_document_idx
  ON public.ai_tutor_pdf_visuals (user_id, document_id);

ALTER TABLE public.ai_tutor_pdf_visuals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_tutor_pdf_visuals FROM PUBLIC, anon;
GRANT SELECT ON public.ai_tutor_pdf_visuals TO authenticated;

DROP POLICY IF EXISTS "AI Tutor users read their PDF visuals" ON public.ai_tutor_pdf_visuals;
CREATE POLICY "AI Tutor users read their PDF visuals"
  ON public.ai_tutor_pdf_visuals FOR SELECT TO authenticated
  USING (user_id = auth.uid());

ALTER TABLE public.ai_tutor_messages
  ADD COLUMN IF NOT EXISTS source_visuals JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ai_tutor_messages_source_visuals_array'
      AND conrelid = 'public.ai_tutor_messages'::regclass
  ) THEN
    ALTER TABLE public.ai_tutor_messages
      ADD CONSTRAINT ai_tutor_messages_source_visuals_array
      CHECK (jsonb_typeof(source_visuals) = 'array');
  END IF;
END $$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'ai-tutor-pdfs',
  'ai-tutor-pdfs',
  false,
  26214400,
  ARRAY['application/pdf', 'image/png', 'image/webp', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "AI Tutor students upload private PDFs" ON storage.objects;
CREATE POLICY "AI Tutor students upload private PDFs"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'ai-tutor-pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND (
      lower(storage.extension(name)) = 'pdf'
      OR (
        (storage.foldername(name))[2] = 'visuals'
        AND lower(storage.extension(name)) IN ('png', 'webp', 'jpg', 'jpeg')
      )
    )
  );
