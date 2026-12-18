-- AI Tutor data is separate from the PDF/RAG learning module. PDFs attached to
-- AI Tutor chats are private, owner-prefixed objects and are indexed by page.
CREATE TABLE IF NOT EXISTS public.ai_tutor_documents (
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
  CONSTRAINT ai_tutor_documents_storage_owner CHECK (
    split_part(storage_path, '/', 1) = user_id::text
  ),
  CONSTRAINT ai_tutor_documents_id_user_key UNIQUE (id, user_id)
);
CREATE TABLE IF NOT EXISTS public.ai_tutor_pdf_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number > 0),
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_pdf_pages_document_page_key UNIQUE (document_id, page_number),
  CONSTRAINT ai_tutor_pdf_pages_document_owner_fkey
    FOREIGN KEY (document_id, user_id)
    REFERENCES public.ai_tutor_documents (id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.ai_tutor_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  document_id UUID REFERENCES public.ai_tutor_documents (id) ON DELETE SET NULL,
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  expertise_level TEXT NOT NULL CHECK (expertise_level IN ('beginner', 'intermediate', 'expert')),
  active_mode TEXT NOT NULL CHECK (active_mode IN ('explanation', 'quiz')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_conversations_id_user_key UNIQUE (id, user_id)
);
CREATE TABLE IF NOT EXISTS public.ai_tutor_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  source_pages INTEGER[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_messages_conversation_owner_fkey
    FOREIGN KEY (conversation_id, user_id)
    REFERENCES public.ai_tutor_conversations (id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.ai_tutor_quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  topic TEXT NOT NULL CHECK (length(btrim(topic)) > 0),
  question_count INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 30),
  questions JSONB NOT NULL CHECK (jsonb_typeof(questions) = 'array'),
  source_pages INTEGER[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_quizzes_id_user_key UNIQUE (id, user_id),
  CONSTRAINT ai_tutor_quizzes_conversation_owner_fkey
    FOREIGN KEY (conversation_id, user_id)
    REFERENCES public.ai_tutor_conversations (id, user_id) ON DELETE CASCADE
);
-- Correct answers and explanations are inaccessible to authenticated clients.
CREATE TABLE IF NOT EXISTS public.ai_tutor_quiz_answer_keys (
  quiz_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  answer_keys JSONB NOT NULL CHECK (jsonb_typeof(answer_keys) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_quiz_answer_keys_quiz_owner_fkey
    FOREIGN KEY (quiz_id, user_id)
    REFERENCES public.ai_tutor_quizzes (id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.ai_tutor_quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  score INTEGER CHECK (score IS NULL OR score >= 0),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  CONSTRAINT ai_tutor_quiz_attempts_quiz_owner_fkey
    FOREIGN KEY (quiz_id, user_id)
    REFERENCES public.ai_tutor_quizzes (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ai_tutor_documents_user_updated_idx
  ON public.ai_tutor_documents (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS ai_tutor_pdf_pages_document_page_idx
  ON public.ai_tutor_pdf_pages (document_id, page_number);
CREATE INDEX IF NOT EXISTS ai_tutor_conversations_user_updated_idx
  ON public.ai_tutor_conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS ai_tutor_messages_conversation_created_idx
  ON public.ai_tutor_messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS ai_tutor_quizzes_conversation_created_idx
  ON public.ai_tutor_quizzes (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_tutor_quiz_attempts_user_started_idx
  ON public.ai_tutor_quiz_attempts (user_id, started_at DESC);
ALTER TABLE public.ai_tutor_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_pdf_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_quiz_answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tutor_quiz_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_tutor_documents, public.ai_tutor_pdf_pages,
  public.ai_tutor_conversations, public.ai_tutor_messages, public.ai_tutor_quizzes,
  public.ai_tutor_quiz_answer_keys, public.ai_tutor_quiz_attempts FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.ai_tutor_documents TO authenticated;
GRANT SELECT ON public.ai_tutor_pdf_pages TO authenticated;
GRANT SELECT, INSERT ON public.ai_tutor_conversations TO authenticated;
GRANT UPDATE (document_id, title, expertise_level, active_mode, updated_at)
  ON public.ai_tutor_conversations TO authenticated;
GRANT SELECT ON public.ai_tutor_messages, public.ai_tutor_quizzes TO authenticated;
REVOKE ALL ON public.ai_tutor_quiz_answer_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_tutor_quiz_attempts TO authenticated;
GRANT INSERT (quiz_id, user_id, answers) ON public.ai_tutor_quiz_attempts TO authenticated;
GRANT UPDATE (answers) ON public.ai_tutor_quiz_attempts TO authenticated;
DROP POLICY IF EXISTS "AI Tutor users read their documents" ON public.ai_tutor_documents;
CREATE POLICY "AI Tutor users read their documents"
  ON public.ai_tutor_documents FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users register their uploaded documents" ON public.ai_tutor_documents;
CREATE POLICY "AI Tutor users register their uploaded documents"
  ON public.ai_tutor_documents FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'uploading'
    AND page_count IS NULL
    AND EXISTS (
      SELECT 1 FROM storage.objects AS o
      WHERE o.bucket_id = 'ai-tutor-pdfs'
        AND o.name = storage_path
        AND (storage.foldername(o.name))[1] = auth.uid()::text
    )
  );
DROP POLICY IF EXISTS "AI Tutor users read their PDF pages" ON public.ai_tutor_pdf_pages;
CREATE POLICY "AI Tutor users read their PDF pages"
  ON public.ai_tutor_pdf_pages FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users read their conversations" ON public.ai_tutor_conversations;
CREATE POLICY "AI Tutor users read their conversations"
  ON public.ai_tutor_conversations FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users create their conversations" ON public.ai_tutor_conversations;
CREATE POLICY "AI Tutor users create their conversations"
  ON public.ai_tutor_conversations FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (document_id IS NULL OR EXISTS (
      SELECT 1 FROM public.ai_tutor_documents AS d
      WHERE d.id = document_id AND d.user_id = auth.uid() AND d.status = 'ready'
    ))
  );
DROP POLICY IF EXISTS "AI Tutor users update their conversations" ON public.ai_tutor_conversations;
CREATE POLICY "AI Tutor users update their conversations"
  ON public.ai_tutor_conversations FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (document_id IS NULL OR EXISTS (
      SELECT 1 FROM public.ai_tutor_documents AS d
      WHERE d.id = document_id AND d.user_id = auth.uid() AND d.status = 'ready'
    ))
  );
DROP POLICY IF EXISTS "AI Tutor users read their messages" ON public.ai_tutor_messages;
CREATE POLICY "AI Tutor users read their messages"
  ON public.ai_tutor_messages FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users read their quizzes" ON public.ai_tutor_quizzes;
CREATE POLICY "AI Tutor users read their quizzes"
  ON public.ai_tutor_quizzes FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users read their attempts" ON public.ai_tutor_quiz_attempts;
CREATE POLICY "AI Tutor users read their attempts"
  ON public.ai_tutor_quiz_attempts FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "AI Tutor users start their attempts" ON public.ai_tutor_quiz_attempts;
CREATE POLICY "AI Tutor users start their attempts"
  ON public.ai_tutor_quiz_attempts FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid() AND status = 'in_progress'
    AND score IS NULL AND submitted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.ai_tutor_quizzes AS q
      WHERE q.id = quiz_id AND q.user_id = auth.uid()
    )
  );
DROP POLICY IF EXISTS "AI Tutor users save their attempt answers" ON public.ai_tutor_quiz_attempts;
CREATE POLICY "AI Tutor users save their attempt answers"
  ON public.ai_tutor_quiz_attempts FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND status = 'in_progress')
  WITH CHECK (
    user_id = auth.uid() AND status = 'in_progress'
    AND score IS NULL AND submitted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.ai_tutor_quizzes AS q
      WHERE q.id = quiz_id AND q.user_id = auth.uid()
    )
  );
CREATE OR REPLACE FUNCTION public.touch_ai_tutor_conversation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.ai_tutor_conversations
  SET updated_at = now()
  WHERE id = NEW.conversation_id AND user_id = NEW.user_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.touch_ai_tutor_conversation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_tutor_messages_touch_conversation ON public.ai_tutor_messages;
CREATE TRIGGER ai_tutor_messages_touch_conversation
  AFTER INSERT ON public.ai_tutor_messages
  FOR EACH ROW EXECUTE FUNCTION public.touch_ai_tutor_conversation();
DROP TRIGGER IF EXISTS ai_tutor_quizzes_touch_conversation ON public.ai_tutor_quizzes;
CREATE TRIGGER ai_tutor_quizzes_touch_conversation
  AFTER INSERT ON public.ai_tutor_quizzes
  FOR EACH ROW EXECUTE FUNCTION public.touch_ai_tutor_conversation();
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('ai-tutor-pdfs', 'ai-tutor-pdfs', false, 26214400, ARRAY['application/pdf'])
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
    AND lower(storage.extension(name)) = 'pdf'
  );
DROP POLICY IF EXISTS "AI Tutor students read their private PDFs" ON storage.objects;
CREATE POLICY "AI Tutor students read their private PDFs"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'ai-tutor-pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
DROP POLICY IF EXISTS "AI Tutor students delete their private PDFs" ON storage.objects;
CREATE POLICY "AI Tutor students delete their private PDFs"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'ai-tutor-pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
