-- Private PDF learning documents, indexed chunks, study sessions, explanations,
-- quizzes, and attempts. All student records are protected by owner-scoped RLS.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
DO $$
DECLARE
  vector_schema TEXT;
BEGIN
  SELECT n.nspname INTO vector_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';
  IF vector_schema IS DISTINCT FROM 'extensions' THEN
    ALTER EXTENSION vector SET SCHEMA extensions;
  END IF;
END;
$$;
GRANT USAGE ON SCHEMA extensions TO authenticated;

CREATE TABLE IF NOT EXISTS public.pdf_learning_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  storage_path TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'processing', 'ready', 'failed')),
  page_count INTEGER CHECK (page_count IS NULL OR page_count >= 0),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pdf_learning_documents_storage_owner CHECK (
    split_part(storage_path, '/', 1) = user_id::text
  ),
  CONSTRAINT pdf_learning_documents_id_user_key UNIQUE (id, user_id)
);

CREATE INDEX IF NOT EXISTS pdf_learning_documents_user_updated_idx
  ON public.pdf_learning_documents (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.pdf_learning_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  page_number INTEGER NOT NULL CHECK (page_number > 0),
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  embedding extensions.vector(768) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pdf_learning_chunks_document_index_key UNIQUE (document_id, chunk_index),
  CONSTRAINT pdf_learning_chunks_document_owner_fkey
    FOREIGN KEY (document_id, user_id)
    REFERENCES public.pdf_learning_documents (id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS pdf_learning_chunks_document_page_idx
  ON public.pdf_learning_chunks (document_id, page_number);
CREATE INDEX IF NOT EXISTS pdf_learning_chunks_embedding_idx
  ON public.pdf_learning_chunks USING hnsw (embedding extensions.vector_cosine_ops);

CREATE TABLE IF NOT EXISTS public.pdf_study_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  document_id UUID REFERENCES public.pdf_learning_documents (id) ON DELETE SET NULL,
  document_title TEXT NOT NULL,
  expertise_level TEXT NOT NULL CHECK (expertise_level IN ('beginner', 'intermediate', 'expert')),
  active_mode TEXT CHECK (active_mode IS NULL OR active_mode IN ('explanation', 'quiz')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pdf_study_sessions_user_updated_idx
  ON public.pdf_study_sessions (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.pdf_explanation_turns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.pdf_study_sessions (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  question TEXT NOT NULL CHECK (length(btrim(question)) > 0),
  marks_requested TEXT NOT NULL,
  answer TEXT NOT NULL,
  insufficient_evidence BOOLEAN NOT NULL DEFAULT false,
  source_pages INTEGER[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pdf_explanation_turns_session_created_idx
  ON public.pdf_explanation_turns (session_id, created_at);

CREATE TABLE IF NOT EXISTS public.pdf_generated_quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.pdf_study_sessions (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  topic TEXT NOT NULL CHECK (length(btrim(topic)) > 0),
  question_count INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 30),
  questions JSONB NOT NULL CHECK (jsonb_typeof(questions) = 'array'),
  source_pages INTEGER[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pdf_generated_quizzes_session_created_idx
  ON public.pdf_generated_quizzes (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.pdf_quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.pdf_generated_quizzes (id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.pdf_study_sessions (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  score INTEGER CHECK (score IS NULL OR score >= 0),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ
);

-- Correct answers are stored separately and are never granted to client roles.
CREATE TABLE IF NOT EXISTS public.pdf_quiz_answer_keys (
  quiz_id UUID PRIMARY KEY REFERENCES public.pdf_generated_quizzes (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  answer_keys JSONB NOT NULL CHECK (jsonb_typeof(answer_keys) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.pdf_quiz_answer_keys ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS pdf_quiz_attempts_user_started_idx
  ON public.pdf_quiz_attempts (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS pdf_quiz_attempts_quiz_idx
  ON public.pdf_quiz_attempts (quiz_id, started_at DESC);

ALTER TABLE public.pdf_learning_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_learning_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_study_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_explanation_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_generated_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_quiz_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.pdf_learning_documents, public.pdf_learning_chunks,
  public.pdf_study_sessions, public.pdf_explanation_turns,
  public.pdf_generated_quizzes, public.pdf_quiz_attempts,
  public.pdf_quiz_answer_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.pdf_learning_documents TO authenticated;
GRANT SELECT ON public.pdf_learning_chunks TO authenticated;
GRANT SELECT, INSERT ON public.pdf_study_sessions TO authenticated;
GRANT UPDATE (active_mode, updated_at) ON public.pdf_study_sessions TO authenticated;
GRANT SELECT, INSERT ON public.pdf_explanation_turns TO authenticated;
GRANT SELECT ON public.pdf_generated_quizzes TO authenticated;
GRANT SELECT ON public.pdf_quiz_attempts TO authenticated;
GRANT INSERT (quiz_id, session_id, user_id, answers) ON public.pdf_quiz_attempts TO authenticated;
GRANT UPDATE (answers) ON public.pdf_quiz_attempts TO authenticated;

DROP POLICY IF EXISTS "Users manage their PDF learning documents" ON public.pdf_learning_documents;
DROP POLICY IF EXISTS "Users read their PDF learning documents" ON public.pdf_learning_documents;
CREATE POLICY "Users read their PDF learning documents"
  ON public.pdf_learning_documents FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users add their PDF learning documents" ON public.pdf_learning_documents;
CREATE POLICY "Users add their PDF learning documents"
  ON public.pdf_learning_documents FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'uploading'
    AND page_count IS NULL
    AND EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'pdf-learning'
        AND o.name = storage_path
        AND (storage.foldername(o.name))[1] = auth.uid()::text
    )
  );

DROP POLICY IF EXISTS "Users read their PDF learning chunks" ON public.pdf_learning_chunks;
CREATE POLICY "Users read their PDF learning chunks"
  ON public.pdf_learning_chunks FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users manage their PDF study sessions" ON public.pdf_study_sessions;
DROP POLICY IF EXISTS "Users read their PDF study sessions" ON public.pdf_study_sessions;
CREATE POLICY "Users read their PDF study sessions"
  ON public.pdf_study_sessions FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users create sessions for their ready PDFs" ON public.pdf_study_sessions;
CREATE POLICY "Users create sessions for their ready PDFs"
  ON public.pdf_study_sessions FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.pdf_learning_documents d
      WHERE d.id = document_id AND d.user_id = auth.uid() AND d.status = 'ready'
    )
  );
DROP POLICY IF EXISTS "Users update their PDF study sessions" ON public.pdf_study_sessions;
CREATE POLICY "Users update their PDF study sessions"
  ON public.pdf_study_sessions FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (document_id IS NULL OR EXISTS (
      SELECT 1 FROM public.pdf_learning_documents d
      WHERE d.id = document_id AND d.user_id = auth.uid()
    ))
  );
DROP POLICY IF EXISTS "Users delete their PDF study sessions" ON public.pdf_study_sessions;

DROP POLICY IF EXISTS "Users manage their PDF explanation turns" ON public.pdf_explanation_turns;
DROP POLICY IF EXISTS "Users read their PDF explanation turns" ON public.pdf_explanation_turns;
CREATE POLICY "Users read their PDF explanation turns"
  ON public.pdf_explanation_turns FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users add turns to their PDF sessions" ON public.pdf_explanation_turns;
CREATE POLICY "Users add turns to their PDF sessions"
  ON public.pdf_explanation_turns FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND EXISTS (
    SELECT 1 FROM public.pdf_study_sessions s WHERE s.id = session_id AND s.user_id = auth.uid()
  ));

DROP POLICY IF EXISTS "Users manage their PDF generated quizzes" ON public.pdf_generated_quizzes;
DROP POLICY IF EXISTS "Users read their PDF generated quizzes" ON public.pdf_generated_quizzes;
CREATE POLICY "Users read their PDF generated quizzes"
  ON public.pdf_generated_quizzes FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users save quizzes in their PDF sessions" ON public.pdf_generated_quizzes;
-- Quiz rows are created by the authenticated Edge Function using its server-only key.

DROP POLICY IF EXISTS "Users manage their PDF quiz attempts" ON public.pdf_quiz_attempts;
DROP POLICY IF EXISTS "Users read their PDF quiz attempts" ON public.pdf_quiz_attempts;
CREATE POLICY "Users read their PDF quiz attempts"
  ON public.pdf_quiz_attempts FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users start attempts on their quizzes" ON public.pdf_quiz_attempts;
CREATE POLICY "Users start attempts on their quizzes"
  ON public.pdf_quiz_attempts FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND status = 'in_progress' AND score IS NULL AND submitted_at IS NULL AND EXISTS (
    SELECT 1 FROM public.pdf_generated_quizzes q
    WHERE q.id = quiz_id AND q.user_id = auth.uid() AND q.session_id = session_id
  ));
DROP POLICY IF EXISTS "Users update their PDF quiz attempts" ON public.pdf_quiz_attempts;
CREATE POLICY "Users update their PDF quiz attempts"
  ON public.pdf_quiz_attempts FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND status = 'in_progress')
  WITH CHECK (
    user_id = auth.uid() AND status = 'in_progress' AND score IS NULL AND submitted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.pdf_generated_quizzes q
      WHERE q.id = quiz_id AND q.user_id = auth.uid() AND q.session_id = session_id
    )
  );

CREATE OR REPLACE FUNCTION public.touch_pdf_study_session()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.pdf_study_sessions SET updated_at = now()
  WHERE id = NEW.session_id AND user_id = NEW.user_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.touch_pdf_study_session() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS pdf_explanation_turns_touch_session ON public.pdf_explanation_turns;
CREATE TRIGGER pdf_explanation_turns_touch_session
  AFTER INSERT ON public.pdf_explanation_turns
  FOR EACH ROW EXECUTE FUNCTION public.touch_pdf_study_session();
DROP TRIGGER IF EXISTS pdf_generated_quizzes_touch_session ON public.pdf_generated_quizzes;
CREATE TRIGGER pdf_generated_quizzes_touch_session
  AFTER INSERT ON public.pdf_generated_quizzes
  FOR EACH ROW EXECUTE FUNCTION public.touch_pdf_study_session();

-- Similarity search always scopes chunks to the caller and selected document.
CREATE OR REPLACE FUNCTION public.match_pdf_learning_chunks(
  p_document_id UUID,
  p_query_embedding extensions.vector(768),
  p_match_count INTEGER DEFAULT 8
)
RETURNS TABLE (chunk_id UUID, page_number INTEGER, content TEXT, similarity REAL)
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  SELECT c.id, c.page_number, c.content,
         (1 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding))::REAL
  FROM public.pdf_learning_chunks AS c
  WHERE c.user_id = auth.uid()
    AND c.document_id = p_document_id
  ORDER BY c.embedding OPERATOR(extensions.<=>) p_query_embedding
  LIMIT GREATEST(1, LEAST(COALESCE(p_match_count, 8), 12))
$$;

REVOKE ALL ON FUNCTION public.match_pdf_learning_chunks(UUID, extensions.vector, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_pdf_learning_chunks(UUID, extensions.vector, INTEGER) TO authenticated;

-- The source PDF bucket is private and every object path is owner-prefixed.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pdf-learning', 'pdf-learning', false, 52428800, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Students upload private learning PDFs" ON storage.objects;
CREATE POLICY "Students upload private learning PDFs"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'pdf-learning'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) = 'pdf'
  );
DROP POLICY IF EXISTS "Students read their private learning PDFs" ON storage.objects;
CREATE POLICY "Students read their private learning PDFs"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'pdf-learning' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Students delete their private learning PDFs" ON storage.objects;
CREATE POLICY "Students delete their private learning PDFs"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'pdf-learning' AND (storage.foldername(name))[1] = auth.uid()::text);
