-- Migration: Fix save_live_quiz_attempt_response deadline check and timeout persistence for reopened attempts
-- Problem 1: save_live_quiz_attempt_response checked `quiz_row.scheduled_end_at <= clock_timestamp()`.
-- When an admin approves reopening with preserved duration after scheduled_end_at, attempt_row.deadline_at
-- is the authoritative deadline. Checking scheduled_end_at caused HTTP 409 "attempt_closed"
-- even though the attempt had valid remaining time.
-- Problem 2: When an attempt expired, the function updated status to 'timed_out' and immediately raised
-- 'attempt_closed'. In PostgreSQL, an unhandled exception aborts and rolls back the current statement transaction,
-- reverting the status back to 'in_progress'.
-- Solution:
-- 1. Rely strictly on attempt_row.deadline_at for authoritative deadline evaluation.
-- 2. When an in_progress attempt has reached or exceeded its deadline_at, update it to 'timed_out'
--    and return cleanly with status = 'timed_out' so PostgreSQL COMMITS and persists the transition.
-- 3. If an attempt is already closed (submitted or timed_out), reject with 'attempt_closed'.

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

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- 1. Authoritative deadline check:
  -- If the attempt has reached or exceeded its authoritative deadline while in_progress,
  -- transition it to timed_out and return cleanly so the transaction COMMITS and persists.
  IF attempt_row.status = 'in_progress' AND attempt_row.deadline_at <= clock_timestamp() THEN
    UPDATE public.live_quiz_attempts AS a
    SET status = 'timed_out',
        submitted_at = LEAST(attempt_row.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt_row.id),
        submission_reason = 'timed_out'
    WHERE a.id = attempt_row.id;

    RETURN QUERY SELECT 'timed_out'::TEXT, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  -- 2. Non-active attempt protection:
  -- If the attempt is already closed (submitted or timed_out), reject the request.
  IF attempt_row.status <> 'in_progress' THEN
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_questions AS q
    WHERE q.id = p_question_id AND q.quiz_id = attempt_row.quiz_id
  ) THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  saved_time := clock_timestamp();

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses AS r
    WHERE r.attempt_id = p_attempt_id AND r.question_id = p_question_id;
  ELSE
    INSERT INTO public.live_quiz_attempt_responses (
      attempt_id, quiz_id, question_id, selected_option, saved_at
    )
    VALUES (
      p_attempt_id, attempt_row.quiz_id, p_question_id, p_selected_option, saved_time
    )
    ON CONFLICT (attempt_id, question_id) DO UPDATE
      SET selected_option = EXCLUDED.selected_option,
          saved_at = EXCLUDED.saved_at;
  END IF;

  RETURN QUERY SELECT attempt_row.status, saved_time;
END;
$$;
REVOKE ALL ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) TO service_role;
