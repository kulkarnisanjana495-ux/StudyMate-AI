-- Add structure-aware PDF chunks, full-text search vectors, pgvector semantic
-- embeddings, and indexing telemetry to AI Tutor while preserving strict owner RLS
-- and backward compatibility with existing ai_tutor_pdf_pages documents.

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

ALTER TABLE public.ai_tutor_documents
  ADD COLUMN IF NOT EXISTS chunk_count INTEGER NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  ADD COLUMN IF NOT EXISTS indexed_pages_count INTEGER NOT NULL DEFAULT 0 CHECK (indexed_pages_count >= 0),
  ADD COLUMN IF NOT EXISTS embedding_status TEXT NOT NULL DEFAULT 'none'
    CHECK (embedding_status IN ('none', 'pending', 'ready', 'partial', 'failed')),
  ADD COLUMN IF NOT EXISTS indexing_version INTEGER NOT NULL DEFAULT 1 CHECK (indexing_version >= 1);

CREATE TABLE IF NOT EXISTS public.ai_tutor_pdf_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  page_number INTEGER NOT NULL CHECK (page_number > 0),
  page_end INTEGER NOT NULL CHECK (page_end >= page_number),
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  embedding extensions.vector(768),
  search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(heading, '') || ' ' || content)
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_pdf_chunks_doc_idx_key UNIQUE (document_id, chunk_index),
  CONSTRAINT ai_tutor_pdf_chunks_document_owner_fkey
    FOREIGN KEY (document_id, user_id)
    REFERENCES public.ai_tutor_documents (id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_chunks_doc_page_idx
  ON public.ai_tutor_pdf_chunks (document_id, page_number, chunk_index);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_chunks_user_doc_idx
  ON public.ai_tutor_pdf_chunks (user_id, document_id);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_chunks_fts_idx
  ON public.ai_tutor_pdf_chunks USING gin (search_vector);

CREATE INDEX IF NOT EXISTS ai_tutor_pdf_chunks_embedding_idx
  ON public.ai_tutor_pdf_chunks USING hnsw (embedding extensions.vector_cosine_ops)
  WHERE embedding IS NOT NULL;

ALTER TABLE public.ai_tutor_pdf_chunks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_tutor_pdf_chunks FROM PUBLIC, anon;
GRANT SELECT ON public.ai_tutor_pdf_chunks TO authenticated;

DROP POLICY IF EXISTS "AI Tutor users read their PDF chunks" ON public.ai_tutor_pdf_chunks;
CREATE POLICY "AI Tutor users read their PDF chunks"
  ON public.ai_tutor_pdf_chunks FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.match_ai_tutor_chunks(
  p_document_id UUID,
  p_query_embedding extensions.vector(768),
  p_match_count INTEGER DEFAULT 16
)
RETURNS TABLE (
  chunk_id UUID,
  chunk_index INTEGER,
  page_number INTEGER,
  page_end INTEGER,
  heading TEXT,
  content TEXT,
  similarity REAL
)
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  SELECT
    c.id,
    c.chunk_index,
    c.page_number,
    c.page_end,
    c.heading,
    c.content,
    (1 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding))::REAL
  FROM public.ai_tutor_pdf_chunks AS c
  WHERE c.user_id = auth.uid()
    AND c.document_id = p_document_id
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding OPERATOR(extensions.<=>) p_query_embedding
  LIMIT GREATEST(1, LEAST(COALESCE(p_match_count, 16), 30))
$$;

REVOKE ALL ON FUNCTION public.match_ai_tutor_chunks(UUID, extensions.vector, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_ai_tutor_chunks(UUID, extensions.vector, INTEGER) TO authenticated;
