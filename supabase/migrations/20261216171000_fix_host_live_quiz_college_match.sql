CREATE OR REPLACE FUNCTION public.host_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID,
  p_join_code TEXT
)
RETURNS TABLE (quiz_id UUID, status TEXT, join_code TEXT, hosted_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  host_time TIMESTAMPTZ;
  question_count_value INTEGER;
  answer_key_count INTEGER;
  question_marks NUMERIC(10, 2);
  is_authorized BOOLEAN := FALSE;
BEGIN
  IF p_quiz_id IS NULL
     OR p_user_id IS NULL
     OR p_join_code IS NULL
     OR btrim(p_join_code) = '' THEN
    RAISE EXCEPTION 'invalid_host_request' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT (
    quiz_row.created_by = p_user_id
    OR EXISTS (
      SELECT 1
      FROM public.admin_accounts AS aa
      WHERE aa.user_id = p_user_id
        AND lower(btrim(coalesce(aa.college_id::text, ''))) = lower(btrim(coalesce(quiz_row.college_id::text, '')))
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles AS pr
      WHERE pr.id = p_user_id
        AND lower(btrim(coalesce(pr.college_id::text, ''))) = lower(btrim(coalesce(quiz_row.college_id::text, '')))
    )
  )
  INTO is_authorized;

  IF NOT COALESCE(is_authorized, FALSE) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;

  IF quiz_row.status NOT IN ('draft', 'completed', 'cancelled', 'archived', 'hosted') THEN
    RAISE EXCEPTION 'quiz_not_draft' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::INTEGER, coalesce(sum(question.marks), 0)
  INTO question_count_value, question_marks
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = p_quiz_id;

  SELECT count(*)::INTEGER INTO answer_key_count
  FROM public.live_quiz_answer_keys AS answer_key
  WHERE answer_key.quiz_id = p_quiz_id;

  IF question_count_value <> quiz_row.question_count
     OR answer_key_count <> quiz_row.question_count
     OR question_marks <> quiz_row.total_marks THEN
    RAISE EXCEPTION 'quiz_questions_incomplete' USING ERRCODE = '22023';
  END IF;

  host_time := clock_timestamp();

  UPDATE public.live_quizzes
  SET status = 'hosted',
      join_code = upper(btrim(p_join_code)),
      updated_at = host_time
  WHERE id = p_quiz_id;

  RETURN QUERY
  SELECT p_quiz_id, 'hosted'::TEXT, upper(btrim(p_join_code)), host_time;
END;
$$;

REVOKE ALL ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) TO service_role;