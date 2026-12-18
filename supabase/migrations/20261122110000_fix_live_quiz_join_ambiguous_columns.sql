-- Migration: Fix ambiguous column references and allow live quiz join window
-- Prevents Postgres error 42702 (column reference "quiz_id" is ambiguous)
-- in join_live_quiz_session, start_live_quiz_attempt, and record_live_quiz_response,
-- and allows participants to join quizzes that are in 'live' or 'hosted' state before scheduled_end_at.

-- 1. Enforce participant join window trigger: allow 'hosted' and 'live'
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
     OR quiz_row.status NOT IN ('hosted', 'live')
     OR quiz_row.join_closed_at IS NOT NULL
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;
-- 2. Join live quiz session: table-qualify live_quiz_participants columns to avoid ambiguity with RETURNS TABLE parameters
CREATE OR REPLACE FUNCTION public.join_live_quiz_session(
  p_user_id UUID,
  p_join_code TEXT,
  p_entered_usn TEXT
)
RETURNS TABLE (quiz_id UUID, participant_id UUID, already_joined BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  profile_row public.profiles%ROWTYPE;
  participant_value UUID;
  normalized_usn_value TEXT;
  already_joined_value BOOLEAN := false;
BEGIN
  IF p_user_id IS NULL
     OR NULLIF(btrim(p_join_code), '') IS NULL
     OR NULLIF(btrim(p_entered_usn), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_join_request' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO quiz_row
  FROM public.live_quizzes
  WHERE join_code = upper(btrim(p_join_code))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status NOT IN ('hosted', 'live')
     OR quiz_row.join_closed_at IS NOT NULL
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = '55000';
  END IF;

  SELECT *
  INTO profile_row
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND
     OR NULLIF(btrim(profile_row.usn), '') IS NULL
     OR lower(btrim(profile_row.usn)) <> lower(btrim(p_entered_usn)) THEN
    RAISE EXCEPTION 'usn_not_verified' USING ERRCODE = '42501';
  END IF;

  IF profile_row.college_id IS DISTINCT FROM quiz_row.college_id
     OR NULLIF(btrim(profile_row.department), '') IS NULL
     OR NULLIF(btrim(profile_row.year_of_study), '') IS NULL
     OR NULLIF(btrim(profile_row.branch), '') IS NULL
     OR NULLIF(btrim(profile_row.division), '') IS NULL
     OR NULLIF(btrim(profile_row.semester), '') IS NULL THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_departments) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_departments) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.department))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_years) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_years) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.year_of_study))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_branches) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_branches) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.branch))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_divisions) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_divisions) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.division))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_semesters) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_semesters) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.semester))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  normalized_usn_value := lower(btrim(profile_row.usn));

  SELECT p.id
  INTO participant_value
  FROM public.live_quiz_participants AS p
  WHERE p.quiz_id = quiz_row.id
    AND p.user_id = p_user_id;

  IF FOUND THEN
    already_joined_value := true;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.live_quiz_participants AS p
      WHERE p.quiz_id = quiz_row.id
        AND p.normalized_usn = normalized_usn_value
        AND p.user_id <> p_user_id
    ) THEN
      RAISE EXCEPTION 'usn_already_registered' USING ERRCODE = '23505';
    END IF;

    INSERT INTO public.live_quiz_participants (quiz_id, user_id, normalized_usn)
    VALUES (quiz_row.id, p_user_id, normalized_usn_value)
    RETURNING id INTO participant_value;
  END IF;

  RETURN QUERY SELECT quiz_row.id, participant_value, already_joined_value;
END;
$$;
REVOKE ALL ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) TO service_role;
-- 3. Start live quiz attempt: table-qualify live_quiz_attempts to avoid ambiguity with participant_id
CREATE OR REPLACE FUNCTION public.start_live_quiz_attempt(
  p_quiz_id UUID,
  p_user_id UUID,
  p_client_started_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  attempt_id UUID,
  participant_id UUID,
  attempt_number INTEGER,
  question_order UUID[],
  option_order JSONB,
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  already_started BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  existing_attempt public.live_quiz_attempts%ROWTYPE;
  start_time TIMESTAMPTZ;
  deadline_time TIMESTAMPTZ;
  question_order_value UUID[] := '{}';
  option_order_value JSONB := '{}'::JSONB;
  question_item RECORD;
  indexes_array INTEGER[];
  idx INTEGER;
  rand_idx INTEGER;
  swap_val INTEGER;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_attempt_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF quiz_row.status <> 'live' THEN
    RAISE EXCEPTION 'quiz_not_live' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.quiz_id = p_quiz_id AND p.user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_registered' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO existing_attempt
  FROM public.live_quiz_attempts AS a
  WHERE a.participant_id = participant_row.id;

  IF FOUND THEN
    IF existing_attempt.status = 'in_progress'
       AND existing_attempt.deadline_at <= clock_timestamp() THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = existing_attempt.deadline_at,
          score = public.live_quiz_attempt_score(existing_attempt.id)
      WHERE id = existing_attempt.id;
      RAISE EXCEPTION 'attempt_already_submitted' USING ERRCODE = '55000';
    END IF;

    IF existing_attempt.status IN ('submitted', 'timed_out') THEN
      RAISE EXCEPTION 'attempt_already_submitted' USING ERRCODE = '55000';
    END IF;

    RETURN QUERY SELECT
      existing_attempt.id,
      existing_attempt.participant_id,
      existing_attempt.attempt_number,
      existing_attempt.question_order,
      existing_attempt.option_order,
      existing_attempt.started_at,
      existing_attempt.deadline_at,
      true;
    RETURN;
  END IF;

  start_time := clock_timestamp();
  deadline_time := LEAST(
    start_time + (quiz_row.attempt_duration_minutes || ' minutes')::INTERVAL,
    quiz_row.scheduled_end_at
  );

  IF deadline_time <= start_time THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.shuffle_questions THEN
    SELECT array_agg(q.id ORDER BY random())
    INTO question_order_value
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id;
  ELSE
    SELECT array_agg(q.id ORDER BY q.position ASC)
    INTO question_order_value
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id;
  END IF;

  FOR question_item IN
    SELECT q.id
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id
  LOOP
    indexes_array := ARRAY[0, 1, 2, 3];
    IF quiz_row.shuffle_options THEN
      FOR idx IN REVERSE 4..2 LOOP
        rand_idx := 1 + floor(random() * idx)::INTEGER;
        swap_val := indexes_array[idx];
        indexes_array[idx] := indexes_array[rand_idx];
        indexes_array[rand_idx] := swap_val;
      END LOOP;
    END IF;
    option_order_value := option_order_value || jsonb_build_object(
      question_item.id::TEXT,
      to_jsonb(ARRAY[indexes_array[1], indexes_array[2], indexes_array[3], indexes_array[4]])
    );
  END LOOP;

  INSERT INTO public.live_quiz_attempts (
    quiz_id,
    participant_id,
    attempt_number,
    status,
    question_order,
    option_order,
    started_at,
    deadline_at
  )
  VALUES (
    p_quiz_id,
    participant_row.id,
    1,
    'in_progress',
    question_order_value,
    option_order_value,
    start_time,
    deadline_time
  )
  RETURNING * INTO existing_attempt;

  RETURN QUERY SELECT
    existing_attempt.id,
    existing_attempt.participant_id,
    existing_attempt.attempt_number,
    existing_attempt.question_order,
    existing_attempt.option_order,
    existing_attempt.started_at,
    existing_attempt.deadline_at,
    false;
END;
$$;
REVOKE ALL ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) TO service_role;
-- 4. Record live quiz response: table-qualify live_quiz_attempt_responses in delete
CREATE OR REPLACE FUNCTION public.record_live_quiz_response(
  p_attempt_id UUID,
  p_user_id UUID,
  p_question_id UUID,
  p_selected_option SMALLINT
)
RETURNS TABLE (attempt_id UUID, question_id UUID, saved_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF attempt_row.status <> 'in_progress'
     OR attempt_row.deadline_at <= clock_timestamp()
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = LEAST(attempt_row.deadline_at, quiz_row.scheduled_end_at, clock_timestamp()),
          score = public.live_quiz_attempt_score(attempt_row.id)
      WHERE id = attempt_row.id;
    END IF;
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_questions
    WHERE id = p_question_id AND quiz_id = attempt_row.quiz_id
  ) THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  saved_time := clock_timestamp();

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses AS r
    WHERE r.attempt_id = p_attempt_id AND r.question_id = p_question_id;
  ELSE
    INSERT INTO public.live_quiz_attempt_responses (
      attempt_id,
      quiz_id,
      question_id,
      selected_option,
      answered_at
    )
    VALUES (
      p_attempt_id,
      attempt_row.quiz_id,
      p_question_id,
      p_selected_option,
      saved_time
    )
    ON CONFLICT (attempt_id, question_id)
    DO UPDATE
    SET selected_option = EXCLUDED.selected_option,
        answered_at = EXCLUDED.answered_at;
  END IF;

  RETURN QUERY SELECT p_attempt_id, p_question_id, saved_time;
END;
$$;
REVOKE ALL ON FUNCTION public.record_live_quiz_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_live_quiz_response(UUID, UUID, UUID, SMALLINT) TO service_role;
