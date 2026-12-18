-- Allow answer changes for every in-progress attempt, including answers already evaluated.
-- Question confirmation updates the authoritative evaluation; final attempt submission remains the lock.

CREATE OR REPLACE FUNCTION public.save_live_quiz_attempt_response(
  p_attempt_id UUID,
  p_user_id UUID,
  p_question_id UUID,
  p_selected_option SMALLINT
)
RETURNS TABLE (status TEXT, saved_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  saved_time TIMESTAMPTZ;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL OR p_question_id IS NULL THEN
    RAISE EXCEPTION 'invalid_response_request' USING ERRCODE = '22023';
  END IF;
  IF p_selected_option IS NOT NULL AND (p_selected_option < 0 OR p_selected_option > 3) THEN
    RAISE EXCEPTION 'invalid_selected_option' USING ERRCODE = '22023';
  END IF;

  SELECT attempt.* INTO attempt_row
  FROM public.live_quiz_attempts AS attempt
  WHERE attempt.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT participant.* INTO participant_row
  FROM public.live_quiz_participants AS participant
  WHERE participant.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT quiz.* INTO quiz_row
  FROM public.live_quizzes AS quiz
  WHERE quiz.id = attempt_row.quiz_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002'; END IF;
  IF quiz_row.status = 'cancelled' THEN RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000'; END IF;

  IF attempt_row.status = 'in_progress' AND attempt_row.deadline_at <= clock_timestamp() THEN
    UPDATE public.live_quiz_attempts AS attempt
    SET status = 'timed_out',
        submitted_at = LEAST(attempt_row.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt_row.id),
        submission_reason = 'timed_out'
    WHERE attempt.id = attempt_row.id;
    RETURN QUERY SELECT 'timed_out'::TEXT, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_questions AS question
    WHERE question.id = p_question_id AND question.quiz_id = attempt_row.quiz_id
  ) THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  saved_time := clock_timestamp();

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses AS response
    WHERE response.attempt_id = p_attempt_id AND response.question_id = p_question_id;
  ELSE
    INSERT INTO public.live_quiz_attempt_responses (
      attempt_id, quiz_id, question_id, selected_option, saved_at
    )
    VALUES (
      p_attempt_id, attempt_row.quiz_id, p_question_id, p_selected_option, saved_time
    )
    ON CONFLICT (attempt_id, question_id) DO UPDATE
      SET selected_option = EXCLUDED.selected_option,
          saved_at = EXCLUDED.saved_at,
          is_correct = NULL,
          marks_awarded = NULL,
          evaluated_at = NULL;
  END IF;

  RETURN QUERY SELECT attempt_row.status, saved_time;
END;
$$;

REVOKE ALL ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_live_quiz_question_response(
  p_attempt_id UUID,
  p_user_id UUID,
  p_question_id UUID,
  p_selected_option SMALLINT
)
RETURNS TABLE (
  is_correct BOOLEAN,
  correct_option SMALLINT,
  explanation TEXT,
  marks_awarded NUMERIC(8, 2),
  total_score NUMERIC(10, 2),
  already_submitted BOOLEAN,
  evaluated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  question_row public.live_quiz_questions%ROWTYPE;
  answer_key_row public.live_quiz_answer_keys%ROWTYPE;
  v_is_correct BOOLEAN;
  v_marks_awarded NUMERIC(8, 2);
  v_evaluated_time TIMESTAMPTZ;
  v_total_score NUMERIC(10, 2);
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL OR p_question_id IS NULL OR p_selected_option IS NULL THEN
    RAISE EXCEPTION 'invalid_submission_request' USING ERRCODE = '22023';
  END IF;
  IF p_selected_option < 0 OR p_selected_option > 3 THEN
    RAISE EXCEPTION 'invalid_selected_option' USING ERRCODE = '22023';
  END IF;

  SELECT attempt.* INTO attempt_row
  FROM public.live_quiz_attempts AS attempt
  WHERE attempt.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT participant.* INTO participant_row
  FROM public.live_quiz_participants AS participant
  WHERE participant.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT quiz.* INTO quiz_row
  FROM public.live_quizzes AS quiz
  WHERE quiz.id = attempt_row.quiz_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002'; END IF;
  IF quiz_row.status = 'cancelled' THEN RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000'; END IF;

  IF attempt_row.status = 'in_progress' AND attempt_row.deadline_at <= clock_timestamp() THEN
    UPDATE public.live_quiz_attempts AS attempt
    SET status = 'timed_out',
        submitted_at = LEAST(attempt_row.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt_row.id),
        submission_reason = 'timed_out'
    WHERE attempt.id = attempt_row.id;
    -- Return normally so PostgreSQL commits the timeout transition. A NULL
    -- evaluated_at distinguishes this result from a real answer evaluation.
    RETURN QUERY SELECT
      NULL::BOOLEAN,
      NULL::SMALLINT,
      NULL::TEXT,
      NULL::NUMERIC(8, 2),
      public.live_quiz_attempt_score(attempt_row.id),
      false,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  SELECT question.* INTO question_row
  FROM public.live_quiz_questions AS question
  WHERE question.id = p_question_id AND question.quiz_id = attempt_row.quiz_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT answer_key.* INTO answer_key_row
  FROM public.live_quiz_answer_keys AS answer_key
  WHERE answer_key.question_id = p_question_id AND answer_key.quiz_id = attempt_row.quiz_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'answer_key_not_found' USING ERRCODE = 'P0002'; END IF;

  v_is_correct := (p_selected_option = answer_key_row.correct_option);
  IF v_is_correct THEN
    v_marks_awarded := coalesce(question_row.marks, quiz_row.marks_per_question, 1.00);
  ELSE
    IF quiz_row.negative_marking THEN
      v_marks_awarded := -coalesce(question_row.negative_marks, quiz_row.negative_marks, 0.00);
    ELSE
      v_marks_awarded := 0.00;
    END IF;
  END IF;

  v_evaluated_time := clock_timestamp();

  INSERT INTO public.live_quiz_attempt_responses (
    attempt_id, quiz_id, question_id, selected_option, saved_at,
    is_correct, marks_awarded, evaluated_at
  )
  VALUES (
    p_attempt_id, attempt_row.quiz_id, p_question_id, p_selected_option, v_evaluated_time,
    v_is_correct, v_marks_awarded, v_evaluated_time
  )
  ON CONFLICT (attempt_id, question_id) DO UPDATE
    SET selected_option = EXCLUDED.selected_option,
        saved_at = EXCLUDED.saved_at,
        is_correct = EXCLUDED.is_correct,
        marks_awarded = EXCLUDED.marks_awarded,
        evaluated_at = EXCLUDED.evaluated_at;

  v_total_score := public.live_quiz_attempt_score(attempt_row.id);

  RETURN QUERY SELECT
    v_is_correct,
    answer_key_row.correct_option,
    answer_key_row.explanation,
    v_marks_awarded,
    v_total_score,
    false,
    v_evaluated_time;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_live_quiz_question_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_question_response(UUID, UUID, UUID, SMALLINT) TO service_role;
