CREATE TABLE IF NOT EXISTS public.live_quiz_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  question_text TEXT NOT NULL CHECK (length(btrim(question_text)) BETWEEN 1 AND 2000),
  options JSONB NOT NULL CHECK (
    CASE
      WHEN jsonb_typeof(options) = 'array' THEN jsonb_array_length(options) = 4
      ELSE false
    END
  ),
  marks NUMERIC(8, 2) NOT NULL CHECK (marks > 0),
  negative_marks NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
  question_image_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_questions_quiz_position_key UNIQUE (quiz_id, position),
  CONSTRAINT live_quiz_questions_id_quiz_key UNIQUE (id, quiz_id)
);

CREATE TABLE IF NOT EXISTS public.live_quiz_answer_keys (
  question_id UUID PRIMARY KEY,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  correct_option SMALLINT NOT NULL CHECK (correct_option BETWEEN 0 AND 3),
  explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_answer_keys_question_quiz_fkey
    FOREIGN KEY (question_id, quiz_id)
    REFERENCES public.live_quiz_questions (id, quiz_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS live_quiz_questions_quiz_position_idx
  ON public.live_quiz_questions (quiz_id, position);

ALTER TABLE public.live_quiz_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_quiz_answer_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.live_quiz_questions, public.live_quiz_answer_keys
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_questions, public.live_quiz_answer_keys TO authenticated;
GRANT ALL ON public.live_quiz_questions, public.live_quiz_answer_keys TO service_role;

DROP POLICY IF EXISTS "College admins read their live quiz questions" ON public.live_quiz_questions;
CREATE POLICY "College admins read their live quiz questions"
  ON public.live_quiz_questions FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.live_quizzes AS quiz
    WHERE quiz.id = live_quiz_questions.quiz_id
      AND public.is_live_quiz_admin_for_college(quiz.college_id)
  ));

DROP POLICY IF EXISTS "College admins read their live quiz answer keys" ON public.live_quiz_answer_keys;
CREATE POLICY "College admins read their live quiz answer keys"
  ON public.live_quiz_answer_keys FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.live_quizzes AS quiz
    WHERE quiz.id = live_quiz_answer_keys.quiz_id
      AND public.is_live_quiz_admin_for_college(quiz.college_id)
  ));

CREATE OR REPLACE FUNCTION public.save_live_quiz_question_set(
  p_quiz_id UUID,
  p_user_id UUID,
  p_questions JSONB
)
RETURNS TABLE (saved_count INTEGER, saved_marks NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  question_value JSONB;
  normalized_questions JSONB := '[]'::JSONB;
  question_id UUID;
  question_text_value TEXT;
  options_value JSONB;
  option_count INTEGER;
  correct_option_value INTEGER;
  marks_value NUMERIC;
  negative_marks_value NUMERIC;
  difficulty_value TEXT;
  explanation_value TEXT;
  image_path_value TEXT;
  correct_option_numeric NUMERIC;
  total_marks_value NUMERIC(10, 2) := 0;
  question_count_value INTEGER := 0;
  seen_question_ids UUID[] := '{}';
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF quiz_row.status <> 'draft' THEN
    RAISE EXCEPTION 'quiz_not_editable' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_questions) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_question_set' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_questions) > quiz_row.question_count THEN
    RAISE EXCEPTION 'question_count_exceeded' USING ERRCODE = '22023';
  END IF;

  FOR question_value IN
    SELECT item.value FROM jsonb_array_elements(p_questions) AS item(value)
  LOOP
    question_text_value := nullif(btrim(question_value ->> 'question_text'), '');
    options_value := question_value -> 'options';
    difficulty_value := question_value ->> 'difficulty';
    explanation_value := coalesce(question_value ->> 'explanation', '');
    image_path_value := nullif(question_value ->> 'question_image_path', '');
    IF question_value ? 'question_image_path'
       AND jsonb_typeof(question_value -> 'question_image_path') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_question_image' USING ERRCODE = '22023';
    END IF;

    IF question_text_value IS NULL OR length(question_text_value) > 2000
       OR jsonb_typeof(question_value -> 'question_text') IS DISTINCT FROM 'string'
       OR jsonb_typeof(question_value -> 'correct_option') IS DISTINCT FROM 'number'
       OR jsonb_typeof(question_value -> 'marks') IS DISTINCT FROM 'number'
       OR (question_value ? 'negative_marks' AND jsonb_typeof(question_value -> 'negative_marks') NOT IN ('number', 'null'))
       OR (question_value ? 'explanation' AND jsonb_typeof(question_value -> 'explanation') NOT IN ('string', 'null'))
       OR difficulty_value IS NULL
       OR difficulty_value NOT IN ('beginner', 'intermediate', 'advanced')
       OR length(explanation_value) > 2000 THEN
      RAISE EXCEPTION 'invalid_question' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(options_value) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(options_value) <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    SELECT count(DISTINCT lower(btrim(item.option_value #>> '{}'))) INTO option_count
    FROM jsonb_array_elements(options_value) AS item(option_value)
    WHERE jsonb_typeof(item.option_value) = 'string'
      AND length(btrim(item.option_value #>> '{}')) BETWEEN 1 AND 500;
    IF option_count <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    correct_option_numeric := (question_value ->> 'correct_option')::NUMERIC;
    IF correct_option_numeric <> trunc(correct_option_numeric)
       OR correct_option_numeric NOT BETWEEN 0 AND 3 THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;
    correct_option_value := correct_option_numeric::INTEGER;
    marks_value := (question_value ->> 'marks')::NUMERIC;
    negative_marks_value := coalesce((question_value ->> 'negative_marks')::NUMERIC, 0);
    IF marks_value IS NULL
       OR marks_value <= 0
       OR marks_value <> round(marks_value, 2)
       OR negative_marks_value < 0
       OR negative_marks_value <> round(negative_marks_value, 2)
       OR (quiz_row.negative_marking AND negative_marks_value > marks_value)
       OR (NOT quiz_row.negative_marking AND negative_marks_value <> 0) THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;

    IF image_path_value IS NOT NULL AND (
      length(image_path_value) > 512
      OR split_part(image_path_value, '/', 1) <> p_quiz_id::TEXT
      OR split_part(image_path_value, '/', 2) = ''
      OR split_part(image_path_value, '/', 3) = ''
      OR split_part(image_path_value, '/', 4) <> ''
      OR NOT EXISTS (
        SELECT 1 FROM storage.objects AS object
        WHERE object.bucket_id = 'live-quiz-images'
          AND object.name = image_path_value
      )
    ) THEN
      RAISE EXCEPTION 'invalid_question_image' USING ERRCODE = '22023';
    END IF;

    IF question_value ? 'id' AND jsonb_typeof(question_value -> 'id') <> 'null' THEN
      IF jsonb_typeof(question_value -> 'id') IS DISTINCT FROM 'string'
         OR question_value ->> 'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_question_id' USING ERRCODE = '22023';
      END IF;
      question_id := (question_value ->> 'id')::UUID;
      IF question_id = ANY(seen_question_ids) OR EXISTS (
        SELECT 1 FROM public.live_quiz_questions AS existing
        WHERE existing.id = question_id AND existing.quiz_id <> p_quiz_id
      ) THEN
        RAISE EXCEPTION 'duplicate_question_id' USING ERRCODE = '22023';
      END IF;
    ELSE
      question_id := gen_random_uuid();
    END IF;
    seen_question_ids := array_append(seen_question_ids, question_id);

    question_count_value := question_count_value + 1;
    total_marks_value := total_marks_value + marks_value;
    normalized_questions := normalized_questions || jsonb_build_array(
      jsonb_set(question_value, '{id}', to_jsonb(question_id::TEXT), true)
    );
  END LOOP;

  IF total_marks_value > quiz_row.total_marks
     OR (question_count_value = quiz_row.question_count AND total_marks_value <> quiz_row.total_marks) THEN
    RAISE EXCEPTION 'question_marks_inconsistent' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.live_quiz_answer_keys WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_questions WHERE quiz_id = p_quiz_id;

  question_count_value := 0;
  FOR question_value IN
    SELECT item.value FROM jsonb_array_elements(normalized_questions) AS item(value)
  LOOP
    question_id := (question_value ->> 'id')::UUID;
    question_count_value := question_count_value + 1;
    INSERT INTO public.live_quiz_questions (
      id, quiz_id, position, question_text, options, marks, negative_marks,
      difficulty, question_image_path, updated_at
    ) VALUES (
      question_id,
      p_quiz_id,
      question_count_value - 1,
      btrim(question_value ->> 'question_text'),
      question_value -> 'options',
      (question_value ->> 'marks')::NUMERIC,
      coalesce((question_value ->> 'negative_marks')::NUMERIC, 0),
      question_value ->> 'difficulty',
      nullif(question_value ->> 'question_image_path', ''),
      now()
    );
    INSERT INTO public.live_quiz_answer_keys (
      question_id, quiz_id, correct_option, explanation
    ) VALUES (
      question_id,
      p_quiz_id,
      (question_value ->> 'correct_option')::SMALLINT,
      coalesce(question_value ->> 'explanation', '')
    );
  END LOOP;

  UPDATE public.live_quizzes
  SET updated_at = now()
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT question_count_value, total_marks_value;
END;
$$;

REVOKE ALL ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB)
  TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_live_quiz_question_config()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  saved_count INTEGER;
  saved_marks NUMERIC(10, 2);
BEGIN
  SELECT count(*)::INTEGER, coalesce(sum(question.marks), 0)
  INTO saved_count, saved_marks
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = NEW.id;

  IF saved_count > NEW.question_count
     OR saved_marks > NEW.total_marks
     OR (saved_count = NEW.question_count AND saved_marks <> NEW.total_marks) THEN
    RAISE EXCEPTION 'quiz_settings_conflict_with_saved_questions'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS live_quiz_question_config_guard ON public.live_quizzes;
CREATE TRIGGER live_quiz_question_config_guard
  BEFORE UPDATE OF question_count, total_marks ON public.live_quizzes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_live_quiz_question_config();

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'live-quiz-images',
  'live-quiz-images',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Live quiz admins read draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins read draft question images"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'live-quiz-images'
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );

DROP POLICY IF EXISTS "Live quiz admins upload draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins upload draft question images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'live-quiz-images'
    AND split_part(storage.objects.name, '/', 2) = auth.uid()::TEXT
    AND split_part(storage.objects.name, '/', 3) <> ''
    AND split_part(storage.objects.name, '/', 4) = ''
    AND lower(storage.extension(storage.objects.name)) IN ('jpg', 'jpeg', 'png', 'webp')
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );

DROP POLICY IF EXISTS "Live quiz admins delete draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins delete draft question images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'live-quiz-images'
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );
