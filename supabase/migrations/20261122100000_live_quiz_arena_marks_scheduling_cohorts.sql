-- ============================================================================
-- Migration: 20261122100000_live_quiz_arena_marks_scheduling_cohorts.sql
-- Description:
--   1. Module 1: Relax live_quizzes marks check constraints to allow varying
--      question marks and auto-calculate total marks from questions.
--   2. Module 2: Add start_mode ('manual' | 'auto') to live_quizzes, implement
--      auto_start_scheduled_live_quizzes() with concurrency safety, and schedule via pg_cron.
--   3. Module 3: Create live_quiz_student_requests table and policies for student
--      cohort verification and approval workflow.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. MODULE 1 & 2: LIVE_QUIZZES TABLE SCHEMA ENHANCEMENTS
-- ----------------------------------------------------------------------------

-- Add start_mode column to live_quizzes (defaults to 'manual')
ALTER TABLE public.live_quizzes
  ADD COLUMN IF NOT EXISTS start_mode TEXT NOT NULL DEFAULT 'manual';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'live_quizzes_start_mode_check'
      AND conrelid = 'public.live_quizzes'::regclass
  ) THEN
    ALTER TABLE public.live_quizzes
      ADD CONSTRAINT live_quizzes_start_mode_check
      CHECK (start_mode IN ('manual', 'auto'));
  END IF;
END $$;
-- Drop restrictive constraint that required total_marks = question_count * marks_per_question
ALTER TABLE public.live_quizzes
  DROP CONSTRAINT IF EXISTS live_quizzes_total_marks_match_question_marks;
-- Recreate negative marking constraint to permit flexible marks
ALTER TABLE public.live_quizzes
  DROP CONSTRAINT IF EXISTS live_quizzes_negative_marking_config;
ALTER TABLE public.live_quizzes
  ADD CONSTRAINT live_quizzes_negative_marking_config
  CHECK (
    (negative_marking AND negative_marks >= 0)
    OR (NOT negative_marking AND negative_marks = 0)
  );
-- ----------------------------------------------------------------------------
-- 2. MODULE 1: ATOMIC QUESTION PERSISTENCE WITH AUTO-CALCULATED TOTAL MARKS
-- ----------------------------------------------------------------------------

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
      AND membership.status = 'approved'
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
       OR (question_value ? 'negative_marks' AND jsonb_typeof(question_value -> 'negative_marks') IS DISTINCT FROM 'number')
       OR difficulty_value IS NULL OR difficulty_value NOT IN ('beginner', 'intermediate', 'advanced')
       OR length(explanation_value) > 2000 THEN
      RAISE EXCEPTION 'invalid_question' USING ERRCODE = '22023';
    END IF;

    IF image_path_value IS NOT NULL AND (
      length(image_path_value) > 512
      OR image_path_value LIKE 'http%'
      OR image_path_value !~ '^[0-9a-fA-F-]+/[0-9a-fA-F-]+\.[A-Za-z0-9]+$'
      OR split_part(image_path_value, '/', 1) <> p_quiz_id::TEXT
    ) THEN
      RAISE EXCEPTION 'invalid_question_image' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(options_value) IS DISTINCT FROM 'array'
       OR jsonb_array_length(options_value) <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    SELECT count(DISTINCT lower(btrim(item.value #>> '{}'))) INTO option_count
    FROM jsonb_array_elements(options_value) AS item(value)
    WHERE jsonb_typeof(item.value) = 'string'
      AND length(btrim(item.value #>> '{}')) BETWEEN 1 AND 500;

    IF option_count <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    correct_option_numeric := (question_value ->> 'correct_option')::NUMERIC;
    IF correct_option_numeric <> trunc(correct_option_numeric)
       OR correct_option_numeric < 0
       OR correct_option_numeric > 3 THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;
    correct_option_value := correct_option_numeric::INTEGER;

    marks_value := (question_value ->> 'marks')::NUMERIC;
    negative_marks_value := coalesce((question_value ->> 'negative_marks')::NUMERIC, 0);

    IF marks_value <= 0 OR marks_value > 999999.99
       OR round(marks_value, 2) <> marks_value
       OR negative_marks_value < 0 OR negative_marks_value > 999999.99
       OR round(negative_marks_value, 2) <> negative_marks_value
       OR (quiz_row.negative_marking AND negative_marks_value > marks_value)
       OR (NOT quiz_row.negative_marking AND negative_marks_value <> 0) THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;

    IF question_value ? 'id' AND question_value ->> 'id' IS NOT NULL THEN
      IF (question_value ->> 'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_question_id' USING ERRCODE = '22023';
      END IF;
      question_id := (question_value ->> 'id')::UUID;
      IF question_id = ANY(seen_question_ids) THEN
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

  -- Auto-synchronize live_quizzes total_marks to exactly reflect the sum of question marks
  IF question_count_value > 0 THEN
    UPDATE public.live_quizzes
    SET total_marks = total_marks_value,
        updated_at = now()
    WHERE id = p_quiz_id;
  ELSE
    UPDATE public.live_quizzes
    SET updated_at = now()
    WHERE id = p_quiz_id;
  END IF;

  RETURN QUERY SELECT question_count_value, total_marks_value;
END;
$$;
REVOKE ALL ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB) TO service_role;
-- ----------------------------------------------------------------------------
-- 3. MODULE 2: SERVER-AUTHORITATIVE AUTO START FUNCTION & CRON SCHEDULE
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.auto_start_scheduled_live_quizzes()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  started_count INTEGER := 0;
  quiz_record RECORD;
  start_time TIMESTAMPTZ;
BEGIN
  FOR quiz_record IN
    SELECT id
    FROM public.live_quizzes
    WHERE status = 'hosted'
      AND start_mode = 'auto'
      AND scheduled_start_at <= clock_timestamp()
      AND scheduled_end_at > clock_timestamp()
    FOR UPDATE SKIP LOCKED
  LOOP
    start_time := clock_timestamp();
    UPDATE public.live_quizzes
    SET status = 'live',
        started_at = coalesce(started_at, start_time),
        updated_at = start_time
    WHERE id = quiz_record.id
      AND status = 'hosted';

    started_count := started_count + 1;
  END LOOP;

  RETURN started_count;
END;
$$;
REVOKE ALL ON FUNCTION public.auto_start_scheduled_live_quizzes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_start_scheduled_live_quizzes() TO authenticated, service_role;
-- Register pg_cron job for automated minute-by-minute execution
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule(jobid)
      FROM cron.job
      WHERE jobname = 'live_quiz_arena_auto_start_quizzes';
    EXCEPTION WHEN OTHERS THEN
      -- Ignore if not present or unschedule error
    END;

    PERFORM cron.schedule(
      'live_quiz_arena_auto_start_quizzes',
      '* * * * *',
      'SELECT public.auto_start_scheduled_live_quizzes();'
    );
  END IF;
END $$;
-- ----------------------------------------------------------------------------
-- 4. MODULE 3: STUDENT ACADEMIC IDENTITY VERIFICATION & APPROVAL SYSTEM
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.live_quiz_student_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (length(btrim(full_name)) > 0),
  email TEXT NOT NULL CHECK (length(btrim(email)) > 0),
  usn TEXT NOT NULL CHECK (length(btrim(usn)) BETWEEN 3 AND 32),
  department TEXT NOT NULL CHECK (length(btrim(department)) > 0),
  year_of_study TEXT NOT NULL CHECK (length(btrim(year_of_study)) > 0),
  branch TEXT NOT NULL CHECK (length(btrim(branch)) > 0),
  division TEXT NOT NULL CHECK (length(btrim(division)) > 0),
  semester TEXT NOT NULL CHECK (length(btrim(semester)) > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason TEXT,
  reviewed_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_student_requests_user_college_key UNIQUE (user_id, college_id)
);
CREATE INDEX IF NOT EXISTS live_quiz_student_requests_college_status_idx
  ON public.live_quiz_student_requests (college_id, status);
CREATE INDEX IF NOT EXISTS live_quiz_student_requests_user_idx
  ON public.live_quiz_student_requests (user_id);
ALTER TABLE public.live_quiz_student_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_student_requests FROM PUBLIC, anon;
GRANT SELECT ON public.live_quiz_student_requests TO authenticated;
GRANT ALL ON public.live_quiz_student_requests TO service_role;
DROP POLICY IF EXISTS "Students read own academic requests" ON public.live_quiz_student_requests;
CREATE POLICY "Students read own academic requests"
  ON public.live_quiz_student_requests FOR SELECT TO authenticated
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "College admins read college academic requests" ON public.live_quiz_student_requests;
CREATE POLICY "College admins read college academic requests"
  ON public.live_quiz_student_requests FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(college_id));
