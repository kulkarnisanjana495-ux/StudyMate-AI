-- Separate, owner-scoped storage for topic practice and timed mock tests.
-- Correct answers are isolated from every table readable by authenticated clients.
CREATE TABLE IF NOT EXISTS public.quiz_mock_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  session_type TEXT NOT NULL CHECK (session_type IN ('practice', 'mock')),
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  subject TEXT NOT NULL CHECK (length(btrim(subject)) > 0),
  topic TEXT NOT NULL CHECK (length(btrim(topic)) > 0),
  concept TEXT NOT NULL DEFAULT '',
  additional_instructions TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
  question_count INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 50),
  question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'true_false', 'mixed')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'in_progress', 'submitted', 'timed_out')),
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quiz_mock_sessions_id_user_key UNIQUE (id, user_id),
  CONSTRAINT quiz_mock_sessions_mock_timer CHECK (
    session_type <> 'mock' OR deadline_at IS NULL OR started_at IS NOT NULL
  )
);
CREATE TABLE IF NOT EXISTS public.quiz_mock_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'true_false')),
  question_text TEXT NOT NULL CHECK (length(btrim(question_text)) > 0),
  options JSONB NOT NULL CHECK (jsonb_typeof(options) = 'array'),
  topic TEXT NOT NULL CHECK (length(btrim(topic)) > 0),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
  marks NUMERIC(6, 2) NOT NULL DEFAULT 1 CHECK (marks > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quiz_mock_questions_session_position_key UNIQUE (session_id, position),
  CONSTRAINT quiz_mock_questions_id_session_user_key UNIQUE (id, session_id, user_id),
  CONSTRAINT quiz_mock_questions_session_owner_fkey FOREIGN KEY (session_id, user_id)
    REFERENCES public.quiz_mock_sessions (id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.quiz_mock_answer_keys (
  question_id UUID PRIMARY KEY,
  session_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  correct_answer SMALLINT NOT NULL CHECK (correct_answer >= 0),
  explanation TEXT NOT NULL CHECK (length(btrim(explanation)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quiz_mock_answer_keys_question_owner_fkey FOREIGN KEY (question_id, session_id, user_id)
    REFERENCES public.quiz_mock_questions (id, session_id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.quiz_mock_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL,
  question_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  selected_answer SMALLINT CHECK (selected_answer IS NULL OR selected_answer >= 0),
  visited BOOLEAN NOT NULL DEFAULT false,
  marked_for_review BOOLEAN NOT NULL DEFAULT false,
  feedback JSONB CHECK (feedback IS NULL OR jsonb_typeof(feedback) = 'object'),
  time_spent_seconds INTEGER NOT NULL DEFAULT 0 CHECK (time_spent_seconds >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quiz_mock_responses_session_question_key UNIQUE (session_id, question_id),
  CONSTRAINT quiz_mock_responses_question_owner_fkey FOREIGN KEY (question_id, session_id, user_id)
    REFERENCES public.quiz_mock_questions (id, session_id, user_id) ON DELETE CASCADE,
  CONSTRAINT quiz_mock_responses_session_owner_fkey FOREIGN KEY (session_id, user_id)
    REFERENCES public.quiz_mock_sessions (id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.quiz_mock_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  total_questions INTEGER NOT NULL CHECK (total_questions >= 0),
  attempted INTEGER NOT NULL CHECK (attempted >= 0),
  correct INTEGER NOT NULL CHECK (correct >= 0),
  incorrect INTEGER NOT NULL CHECK (incorrect >= 0),
  unanswered INTEGER NOT NULL CHECK (unanswered >= 0),
  total_marks NUMERIC(8, 2) NOT NULL CHECK (total_marks >= 0),
  marks_obtained NUMERIC(8, 2) NOT NULL,
  negative_marks NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  percentage NUMERIC(6, 2) NOT NULL CHECK (percentage BETWEEN 0 AND 100),
  accuracy NUMERIC(6, 2) NOT NULL CHECK (accuracy BETWEEN 0 AND 100),
  time_taken_seconds INTEGER NOT NULL DEFAULT 0 CHECK (time_taken_seconds >= 0),
  topic_performance JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(topic_performance) = 'array'),
  difficulty_performance JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(difficulty_performance) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quiz_mock_results_session_owner_fkey FOREIGN KEY (session_id, user_id)
    REFERENCES public.quiz_mock_sessions (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS quiz_mock_sessions_user_created_idx
  ON public.quiz_mock_sessions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quiz_mock_sessions_user_status_idx
  ON public.quiz_mock_sessions (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS quiz_mock_questions_session_position_idx
  ON public.quiz_mock_questions (session_id, position);
CREATE INDEX IF NOT EXISTS quiz_mock_responses_user_session_idx
  ON public.quiz_mock_responses (user_id, session_id);
CREATE INDEX IF NOT EXISTS quiz_mock_results_user_created_idx
  ON public.quiz_mock_results (user_id, created_at DESC);
ALTER TABLE public.quiz_mock_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_mock_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_mock_answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_mock_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_mock_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quiz_mock_sessions, public.quiz_mock_questions, public.quiz_mock_answer_keys,
  public.quiz_mock_responses, public.quiz_mock_results FROM PUBLIC, anon;
REVOKE ALL ON public.quiz_mock_answer_keys FROM authenticated;
GRANT SELECT ON public.quiz_mock_sessions, public.quiz_mock_questions,
  public.quiz_mock_responses, public.quiz_mock_results TO authenticated;
DROP POLICY IF EXISTS "Students read their quiz mock sessions" ON public.quiz_mock_sessions;
CREATE POLICY "Students read their quiz mock sessions" ON public.quiz_mock_sessions
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Students read their quiz mock questions" ON public.quiz_mock_questions;
CREATE POLICY "Students read their quiz mock questions" ON public.quiz_mock_questions
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Students read their quiz mock answer keys" ON public.quiz_mock_answer_keys;
CREATE POLICY "Students read their quiz mock answer keys" ON public.quiz_mock_answer_keys
  FOR SELECT TO authenticated USING (false);
DROP POLICY IF EXISTS "Students read their quiz mock responses" ON public.quiz_mock_responses;
CREATE POLICY "Students read their quiz mock responses" ON public.quiz_mock_responses
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Students read their quiz mock results" ON public.quiz_mock_results;
CREATE POLICY "Students read their quiz mock results" ON public.quiz_mock_results
  FOR SELECT TO authenticated USING (user_id = auth.uid());
-- Server-side writes refresh history ordering whenever a response changes.
CREATE OR REPLACE FUNCTION public.touch_quiz_mock_session()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  UPDATE public.quiz_mock_sessions SET updated_at = now()
  WHERE id = NEW.session_id AND user_id = NEW.user_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.touch_quiz_mock_session() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS quiz_mock_responses_touch_session ON public.quiz_mock_responses;
CREATE TRIGGER quiz_mock_responses_touch_session AFTER INSERT OR UPDATE ON public.quiz_mock_responses
  FOR EACH ROW EXECUTE FUNCTION public.touch_quiz_mock_session();
