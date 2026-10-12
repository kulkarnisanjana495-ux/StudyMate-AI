-- Forward-only hardening for databases where create_pdf_learning.sql was applied.
-- Quiz answer keys move out of client-readable question JSON. Attempts can only
-- save answers from the client; a trusted Edge Function sets final scores/status.

-- Repair any legacy chunk owner mismatches without deleting indexed content,
-- then enforce that chunk and parent document ownership always agree.
UPDATE public.pdf_learning_chunks AS c
SET user_id = d.user_id
FROM public.pdf_learning_documents AS d
WHERE c.document_id = d.id AND c.user_id IS DISTINCT FROM d.user_id;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pdf_learning_documents'::regclass
      AND conname = 'pdf_learning_documents_id_user_key'
  ) THEN
    ALTER TABLE public.pdf_learning_documents
      ADD CONSTRAINT pdf_learning_documents_id_user_key UNIQUE (id, user_id);
  END IF;
END;
$$;
ALTER TABLE public.pdf_learning_chunks
  DROP CONSTRAINT IF EXISTS pdf_learning_chunks_document_owner_fkey;
ALTER TABLE public.pdf_learning_chunks
  ADD CONSTRAINT pdf_learning_chunks_document_owner_fkey
  FOREIGN KEY (document_id, user_id)
  REFERENCES public.pdf_learning_documents (id, user_id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS public.pdf_quiz_answer_keys (
  quiz_id UUID PRIMARY KEY REFERENCES public.pdf_generated_quizzes (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  answer_keys JSONB NOT NULL CHECK (jsonb_typeof(answer_keys) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.pdf_quiz_answer_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdf_quiz_answer_keys FROM PUBLIC, anon, authenticated;

-- Preserve existing quiz content and migrate its answer keys before stripping
-- answer_index/explanation from rows readable by the quiz owner.
INSERT INTO public.pdf_quiz_answer_keys (quiz_id, user_id, answer_keys)
SELECT q.id, q.user_id, keys.answer_keys
FROM public.pdf_generated_quizzes AS q
CROSS JOIN LATERAL (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'answer_index', item.value -> 'answer_index',
    'explanation', item.value -> 'explanation'
  ) ORDER BY item.ordinality), '[]'::jsonb) AS answer_keys
  FROM jsonb_array_elements(q.questions) WITH ORDINALITY AS item(value, ordinality)
) AS keys
WHERE NOT EXISTS (
    SELECT 1 FROM public.pdf_quiz_answer_keys existing WHERE existing.quiz_id = q.id
  );

UPDATE public.pdf_generated_quizzes AS q
SET questions = (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'question', item.value -> 'question',
    'options', item.value -> 'options',
    'source_pages', item.value -> 'source_pages'
  ) ORDER BY item.ordinality), '[]'::jsonb) AS questions
  FROM jsonb_array_elements(q.questions) WITH ORDINALITY AS item(value, ordinality)
)
WHERE EXISTS (
  SELECT 1 FROM public.pdf_quiz_answer_keys k WHERE k.quiz_id = q.id AND k.user_id = q.user_id
);

-- Historical scores were writable by clients. Recompute submitted scores from
-- the migrated keys and saved choices instead of trusting their old score.
UPDATE public.pdf_quiz_attempts AS a
SET score = (
  SELECT count(*)::INTEGER
  FROM jsonb_array_elements(k.answer_keys) WITH ORDINALITY AS answer(value, ordinality)
  WHERE a.answers ->> (answer.ordinality - 1)::TEXT = answer.value ->> 'answer_index'
)
FROM public.pdf_quiz_answer_keys AS k
WHERE a.quiz_id = k.quiz_id AND a.user_id = k.user_id AND a.status = 'submitted';

REVOKE ALL ON public.pdf_quiz_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pdf_quiz_attempts TO authenticated;
GRANT INSERT (quiz_id, session_id, user_id, answers) ON public.pdf_quiz_attempts TO authenticated;
GRANT UPDATE (answers) ON public.pdf_quiz_attempts TO authenticated;
DROP POLICY IF EXISTS "Users start attempts on their quizzes" ON public.pdf_quiz_attempts;
CREATE POLICY "Users start attempts on their quizzes"
  ON public.pdf_quiz_attempts FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid() AND status = 'in_progress' AND score IS NULL AND submitted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.pdf_generated_quizzes q
      WHERE q.id = quiz_id AND q.user_id = auth.uid() AND q.session_id = session_id
    )
  );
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

-- Generated quizzes are inserted by the authenticated Edge Function only.
REVOKE ALL ON public.pdf_generated_quizzes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pdf_generated_quizzes TO authenticated;
DROP POLICY IF EXISTS "Users save quizzes in their PDF sessions" ON public.pdf_generated_quizzes;
DROP POLICY IF EXISTS "Users delete their PDF study sessions" ON public.pdf_study_sessions;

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
