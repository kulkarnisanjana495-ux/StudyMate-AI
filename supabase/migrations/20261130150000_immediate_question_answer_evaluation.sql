-- Migration: 20261130150000_immediate_question_answer_evaluation.sql
-- Enables immediate per-question answer evaluation and feedback for Live Quiz Arena

-- 1. Add evaluation tracking columns to public.live_quiz_attempt_responses
ALTER TABLE public.live_quiz_attempt_responses
  ADD COLUMN IF NOT EXISTS is_correct BOOLEAN DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS marks_awarded NUMERIC(8, 2) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ DEFAULT NULL;

-- 2. Create authoritative atomic question evaluation routine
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
  existing_response public.live_quiz_attempt_responses%ROWTYPE;
  v_is_correct BOOLEAN;
  v_marks_awarded NUMERIC(8, 2);
  v_evaluated_time TIMESTAMPTZ;
  v_total_score NUMERIC(10, 2);
BEGIN
  -- 1. Validate inputs
  IF p_attempt_id IS NULL OR p_user_id IS NULL OR p_question_id IS NULL OR p_selected_option IS NULL THEN
    RAISE EXCEPTION 'invalid_submission_request' USING ERRCODE = '22023';
  END IF;

  IF p_selected_option < 0 OR p_selected_option > 3 THEN
    RAISE EXCEPTION 'invalid_selected_option' USING ERRCODE = '22023';
  END IF;

  -- 2. Lock and load attempt
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 3. Verify participant ownership
  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- 4. Load quiz
  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- 5. Deadline check
  IF attempt_row.status = 'in_progress' AND attempt_row.deadline_at <= clock_timestamp() THEN
    UPDATE public.live_quiz_attempts AS a
    SET status = 'timed_out',
        submitted_at = LEAST(attempt_row.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt_row.id),
        submission_reason = 'timed_out'
    WHERE a.id = attempt_row.id;

    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  -- 6. Verify question belongs to this quiz
  SELECT * INTO question_row
  FROM public.live_quiz_questions AS q
  WHERE q.id = p_question_id AND q.quiz_id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 7. Load answer key
  SELECT * INTO answer_key_row
  FROM public.live_quiz_answer_keys AS k
  WHERE k.question_id = p_question_id AND k.quiz_id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'answer_key_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 8. Check if already evaluated (Idempotency)
  SELECT * INTO existing_response
  FROM public.live_quiz_attempt_responses AS r
  WHERE r.attempt_id = p_attempt_id AND r.question_id = p_question_id;

  IF FOUND AND existing_response.evaluated_at IS NOT NULL THEN
    -- Already evaluated! Return existing evaluation without re-evaluating or re-awarding marks
    v_total_score := public.live_quiz_attempt_score(attempt_row.id);
    RETURN QUERY SELECT
      existing_response.is_correct,
      answer_key_row.correct_option,
      answer_key_row.explanation,
      coalesce(existing_response.marks_awarded, 0.00),
      v_total_score,
      true,
      existing_response.evaluated_at;
    RETURN;
  END IF;

  -- 9. Authoritative evaluation against answer key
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

  -- 10. Persist response and evaluation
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

  -- Calculate current running score from responses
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
