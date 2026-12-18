ALTER TABLE public.live_quizzes
  ADD COLUMN join_closed_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.enforce_live_quiz_join_window()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = NEW.quiz_id
  FOR UPDATE;

  IF NOT FOUND
     OR quiz_row.status <> 'hosted'
     OR quiz_row.join_closed_at IS NOT NULL
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER live_quiz_participant_join_window
  BEFORE INSERT ON public.live_quiz_participants
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_live_quiz_join_window();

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
BEGIN
  IF p_quiz_id IS NULL
     OR p_user_id IS NULL
     OR p_join_code IS NULL
     OR p_join_code !~ '^[A-HJ-NP-Z2-9]{12}$' THEN
    RAISE EXCEPTION 'invalid_host_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status <> 'draft' THEN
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
      hosted_at = host_time,
      join_closed_at = NULL,
      updated_at = host_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'hosted'::TEXT, upper(btrim(p_join_code)), host_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT, started_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  start_time TIMESTAMPTZ;
  question_count_value INTEGER;
  answer_key_count INTEGER;
  question_marks NUMERIC(10, 2);
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;

  IF quiz_row.status = 'live' THEN
    RETURN QUERY SELECT p_quiz_id, quiz_row.status, quiz_row.started_at;
    RETURN;
  END IF;
  IF quiz_row.status <> 'hosted' THEN
    RAISE EXCEPTION 'quiz_not_hosted' USING ERRCODE = '55000';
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

  start_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'live',
      started_at = start_time,
      join_closed_at = coalesce(join_closed_at, start_time),
      updated_at = start_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'live'::TEXT, start_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_live_quiz_joins(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, join_closed_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  close_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('hosted', 'live') THEN
    RAISE EXCEPTION 'quiz_not_join_closable' USING ERRCODE = '55000';
  END IF;

  close_time := coalesce(quiz_row.join_closed_at, clock_timestamp());
  UPDATE public.live_quizzes
  SET join_closed_at = close_time, updated_at = clock_timestamp()
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, close_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.end_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT, ended_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  end_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('live', 'completed') THEN
    RAISE EXCEPTION 'quiz_not_endable' USING ERRCODE = '55000';
  END IF;

  end_time := clock_timestamp();
  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'submitted',
      submitted_at = end_time,
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id
    AND attempt.status = 'in_progress';

  IF quiz_row.status = 'live' THEN
    UPDATE public.live_quizzes
    SET status = 'completed', updated_at = end_time
    WHERE id = p_quiz_id;
  END IF;

  RETURN QUERY SELECT p_quiz_id, 'completed'::TEXT, end_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  cancel_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status = 'cancelled' THEN
    RETURN QUERY SELECT p_quiz_id, 'cancelled'::TEXT;
    RETURN;
  END IF;
  IF quiz_row.status NOT IN ('hosted', 'live', 'completed')
     OR (
       quiz_row.status = 'completed'
       AND NOT EXISTS (
         SELECT 1 FROM public.live_quiz_attempts AS attempt
         WHERE attempt.quiz_id = p_quiz_id AND attempt.status = 'in_progress'
       )
     ) THEN
    RAISE EXCEPTION 'quiz_not_cancellable' USING ERRCODE = '55000';
  END IF;

  cancel_time := clock_timestamp();
  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'timed_out',
      submitted_at = cancel_time,
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id
    AND attempt.status = 'in_progress';

  UPDATE public.live_quizzes
  SET status = 'cancelled', cancelled_at = cancel_time, updated_at = cancel_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'cancelled'::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_live_quiz_join_window() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.close_live_quiz_joins(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.end_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_live_quiz(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.close_live_quiz_joins(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.end_live_quiz(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_live_quiz(UUID, UUID) TO service_role;
