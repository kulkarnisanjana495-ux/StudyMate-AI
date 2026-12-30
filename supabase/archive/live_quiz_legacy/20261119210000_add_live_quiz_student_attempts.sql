CREATE EXTENSION IF NOT EXISTS pg_cron;

ALTER TABLE public.live_quizzes
  RENAME COLUMN duration_minutes TO attempt_duration_minutes;
ALTER TABLE public.live_quizzes
  ADD COLUMN scheduled_start_at TIMESTAMPTZ,
  ADD COLUMN scheduled_end_at TIMESTAMPTZ;

UPDATE public.live_quizzes
SET scheduled_start_at = coalesce(hosted_at, created_at, now()),
    scheduled_end_at = coalesce(hosted_at, created_at, now()) + INTERVAL '1 hour',
    shuffle_questions = true;

ALTER TABLE public.live_quizzes
  ALTER COLUMN scheduled_start_at SET NOT NULL,
  ALTER COLUMN scheduled_end_at SET NOT NULL,
  ADD CONSTRAINT live_quizzes_schedule_check CHECK (scheduled_end_at > scheduled_start_at);

ALTER TABLE public.live_quiz_room_state
  ADD COLUMN scheduled_start_at TIMESTAMPTZ,
  ADD COLUMN scheduled_end_at TIMESTAMPTZ;

ALTER TABLE public.live_quiz_participants
  ADD COLUMN normalized_usn TEXT;

UPDATE public.live_quiz_participants AS participant
SET normalized_usn = lower(btrim(profile.usn))
FROM public.profiles AS profile
WHERE participant.user_id = profile.id
  AND participant.normalized_usn IS NULL
  AND NULLIF(btrim(profile.usn), '') IS NOT NULL;

ALTER TABLE public.live_quiz_participants
  ADD CONSTRAINT live_quiz_participants_id_quiz_key UNIQUE (id, quiz_id);

CREATE INDEX live_quizzes_status_schedule_end_idx
  ON public.live_quizzes (status, scheduled_end_at);

CREATE UNIQUE INDEX live_quiz_participants_quiz_usn_key
  ON public.live_quiz_participants (quiz_id, normalized_usn)
  WHERE normalized_usn IS NOT NULL;

CREATE TABLE public.live_quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  participant_id UUID NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'timed_out')),
  question_order UUID[] NOT NULL,
  option_order JSONB NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  deadline_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  score NUMERIC(10, 2),
  CONSTRAINT live_quiz_attempts_participant_quiz_fkey
    FOREIGN KEY (participant_id, quiz_id)
    REFERENCES public.live_quiz_participants (id, quiz_id) ON DELETE CASCADE,
  CONSTRAINT live_quiz_attempts_quiz_attempt_key
    UNIQUE (id, quiz_id),
  CONSTRAINT live_quiz_attempts_participant_number_key
    UNIQUE (participant_id, attempt_number),
  CONSTRAINT live_quiz_attempts_submission_state_check
    CHECK (
      (status = 'in_progress' AND submitted_at IS NULL AND score IS NULL)
      OR (status IN ('submitted', 'timed_out') AND submitted_at IS NOT NULL AND score IS NOT NULL)
    ),
  CONSTRAINT live_quiz_attempts_deadline_check CHECK (deadline_at > started_at)
);

CREATE UNIQUE INDEX live_quiz_attempts_one_active_per_participant_key
  ON public.live_quiz_attempts (participant_id)
  WHERE status = 'in_progress';

CREATE INDEX live_quiz_attempts_deadline_idx
  ON public.live_quiz_attempts (deadline_at)
  WHERE status = 'in_progress';

CREATE INDEX live_quiz_attempts_quiz_status_idx
  ON public.live_quiz_attempts (quiz_id, status);

CREATE TABLE public.live_quiz_attempt_responses (
  attempt_id UUID NOT NULL,
  quiz_id UUID NOT NULL,
  question_id UUID NOT NULL,
  selected_option SMALLINT CHECK (selected_option BETWEEN 0 AND 3),
  saved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (attempt_id, question_id),
  FOREIGN KEY (attempt_id, quiz_id)
    REFERENCES public.live_quiz_attempts (id, quiz_id) ON DELETE CASCADE,
  FOREIGN KEY (question_id, quiz_id)
    REFERENCES public.live_quiz_questions (id, quiz_id) ON DELETE CASCADE
);

CREATE INDEX live_quiz_attempt_responses_quiz_idx
  ON public.live_quiz_attempt_responses (quiz_id, question_id);

ALTER TABLE public.live_quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_quiz_attempt_responses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_attempts, public.live_quiz_attempt_responses
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.live_quiz_attempts, public.live_quiz_attempt_responses TO service_role;

CREATE OR REPLACE FUNCTION public.sync_live_quiz_room_state()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('hosted', 'live', 'completed', 'cancelled') THEN
    INSERT INTO public.live_quiz_room_state (
      quiz_id, status, started_at, scheduled_start_at, scheduled_end_at, updated_at
    )
    VALUES (
      NEW.id, NEW.status, NEW.started_at, NEW.scheduled_start_at, NEW.scheduled_end_at, now()
    )
    ON CONFLICT (quiz_id) DO UPDATE
      SET status = EXCLUDED.status,
          started_at = EXCLUDED.started_at,
          scheduled_start_at = EXCLUDED.scheduled_start_at,
          scheduled_end_at = EXCLUDED.scheduled_end_at,
          updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.live_quiz_room_state WHERE quiz_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_live_quiz_room_state ON public.live_quizzes;
CREATE TRIGGER sync_live_quiz_room_state
  AFTER INSERT OR UPDATE OF status, started_at, scheduled_start_at, scheduled_end_at
  ON public.live_quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_live_quiz_room_state();

UPDATE public.live_quiz_room_state AS room
SET scheduled_start_at = quiz.scheduled_start_at,
    scheduled_end_at = quiz.scheduled_end_at,
    updated_at = now()
FROM public.live_quizzes AS quiz
WHERE room.quiz_id = quiz.id;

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
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;
  IF cardinality(quiz_row.audience_years) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_years) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.year_of_study))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;
  IF cardinality(quiz_row.audience_branches) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_branches) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.branch))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;
  IF cardinality(quiz_row.audience_divisions) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_divisions) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.division))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;
  IF cardinality(quiz_row.audience_semesters) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_semesters) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.semester))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  normalized_usn_value := lower(btrim(profile_row.usn));
  SELECT id INTO participant_value
  FROM public.live_quiz_participants AS participant
  WHERE participant.quiz_id = quiz_row.id
    AND participant.user_id = p_user_id;

  IF participant_value IS NOT NULL THEN
    RETURN QUERY SELECT quiz_row.id, participant_value, true;
    RETURN;
  END IF;

  IF quiz_row.status NOT IN ('hosted', 'live')
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.live_quiz_participants AS existing
    WHERE existing.quiz_id = quiz_row.id
      AND existing.normalized_usn = normalized_usn_value
      AND existing.user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'usn_already_registered' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.live_quiz_participants (quiz_id, user_id, normalized_usn)
  VALUES (quiz_row.id, p_user_id, normalized_usn_value)
  ON CONFLICT (quiz_id, user_id) DO NOTHING
  RETURNING id INTO participant_value;

  IF participant_value IS NULL THEN
    already_joined_value := true;
    SELECT id INTO participant_value
    FROM public.live_quiz_participants AS participant
    WHERE participant.quiz_id = quiz_row.id
      AND participant.user_id = p_user_id;
  END IF;

  RETURN QUERY SELECT quiz_row.id, participant_value, already_joined_value;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'usn_already_registered' USING ERRCODE = '23505';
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
  IF quiz_row.status <> 'hosted' THEN
    RAISE EXCEPTION 'quiz_not_hosted' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;
  IF (
    SELECT count(*) FROM public.live_quiz_questions AS question
    WHERE question.quiz_id = p_quiz_id
  ) <> quiz_row.question_count
  OR (
    SELECT count(*) FROM public.live_quiz_answer_keys AS answer_key
    WHERE answer_key.quiz_id = p_quiz_id
  ) <> quiz_row.question_count THEN
    RAISE EXCEPTION 'quiz_questions_incomplete' USING ERRCODE = '22023';
  END IF;

  start_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'live', started_at = start_time, updated_at = start_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'live'::TEXT, start_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.live_quiz_attempt_score(p_attempt_id UUID)
RETURNS NUMERIC
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT greatest(0, coalesce(sum(
    CASE
      WHEN response.selected_option IS NULL THEN 0
      WHEN answer_key.correct_option = (
        attempt.option_order -> question.id::TEXT ->> response.selected_option::TEXT
      )::SMALLINT THEN question.marks
      ELSE -question.negative_marks
    END
  ), 0))
  FROM public.live_quiz_attempts AS attempt
  JOIN public.live_quiz_questions AS question
    ON question.quiz_id = attempt.quiz_id
  JOIN public.live_quiz_answer_keys AS answer_key
    ON answer_key.quiz_id = question.quiz_id
   AND answer_key.question_id = question.id
  LEFT JOIN public.live_quiz_attempt_responses AS response
    ON response.attempt_id = attempt.id
   AND response.quiz_id = attempt.quiz_id
   AND response.question_id = question.id
  WHERE attempt.id = p_attempt_id
$$;

CREATE OR REPLACE FUNCTION public.finalize_expired_live_quiz_attempts(p_quiz_id UUID DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  finalized_count INTEGER := 0;
  current_count INTEGER;
BEGIN
  FOR quiz_row IN
    SELECT quiz.*
    FROM public.live_quizzes AS quiz
    WHERE (p_quiz_id IS NULL OR quiz.id = p_quiz_id)
      AND (
      EXISTS (
      SELECT 1
      FROM public.live_quiz_attempts AS attempt
      WHERE attempt.quiz_id = quiz.id
        AND attempt.status = 'in_progress'
        AND attempt.deadline_at <= clock_timestamp()
      )
      OR (
        quiz.status IN ('hosted', 'live')
        AND quiz.scheduled_end_at <= clock_timestamp()
      )
    )
    ORDER BY quiz.id
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.live_quiz_attempts AS attempt
    SET status = 'timed_out',
        submitted_at = attempt.deadline_at,
        score = public.live_quiz_attempt_score(attempt.id)
    WHERE attempt.quiz_id = quiz_row.id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at <= clock_timestamp();
    GET DIAGNOSTICS current_count = ROW_COUNT;
    finalized_count := finalized_count + current_count;

    IF quiz_row.status IN ('hosted', 'live')
       AND quiz_row.scheduled_end_at <= clock_timestamp() THEN
      UPDATE public.live_quizzes
      SET status = 'completed', updated_at = clock_timestamp()
      WHERE id = quiz_row.id AND status IN ('hosted', 'live');
    END IF;
  END LOOP;

  RETURN finalized_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_live_quiz_attempt(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  attempt_id UUID,
  quiz_id UUID,
  attempt_number INTEGER,
  status TEXT,
  question_order UUID[],
  option_order JSONB,
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  attempt_limit INTEGER,
  attempts_used INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  question_order_value UUID[];
  option_order_value JSONB := '{}'::JSONB;
  one_question UUID;
  option_order_array INTEGER[];
  next_attempt_number INTEGER;
  attempt_start_time TIMESTAMPTZ;
  attempt_deadline_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS participant
  WHERE participant.quiz_id = p_quiz_id AND participant.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_registered' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS attempt
  WHERE attempt.participant_id = participant_row.id
    AND attempt.status = 'in_progress'
  FOR UPDATE;
  IF FOUND THEN
    IF attempt_row.deadline_at <= clock_timestamp() THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = attempt_row.deadline_at,
          score = public.live_quiz_attempt_score(attempt_row.id)
      WHERE id = attempt_row.id;
      attempt_row.status := 'timed_out';
      attempt_row.submitted_at := attempt_row.deadline_at;
      attempt_row.score := public.live_quiz_attempt_score(attempt_row.id);
    ELSE
      RETURN QUERY SELECT attempt_row.id, attempt_row.quiz_id, attempt_row.attempt_number,
        attempt_row.status, attempt_row.question_order, attempt_row.option_order,
        attempt_row.started_at, attempt_row.deadline_at, quiz_row.attempt_limit,
        (SELECT count(*)::INTEGER FROM public.live_quiz_attempts WHERE participant_id = participant_row.id);
      RETURN;
    END IF;
  END IF;

  IF attempt_row.id IS NOT NULL AND attempt_row.status = 'timed_out' THEN
    RETURN QUERY SELECT attempt_row.id, attempt_row.quiz_id, attempt_row.attempt_number,
      attempt_row.status, attempt_row.question_order, attempt_row.option_order,
      attempt_row.started_at, attempt_row.deadline_at, quiz_row.attempt_limit,
      (SELECT count(*)::INTEGER FROM public.live_quiz_attempts WHERE participant_id = participant_row.id);
    RETURN;
  END IF;

  IF quiz_row.status <> 'live'
     OR clock_timestamp() < quiz_row.scheduled_start_at
     OR clock_timestamp() >= quiz_row.scheduled_end_at THEN
    RAISE EXCEPTION 'attempt_unavailable' USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::INTEGER + 1 INTO next_attempt_number
  FROM public.live_quiz_attempts
  WHERE participant_id = participant_row.id;
  IF next_attempt_number > quiz_row.attempt_limit THEN
    RAISE EXCEPTION 'attempt_limit_reached' USING ERRCODE = '55000';
  END IF;

  SELECT coalesce(array_agg(question.id ORDER BY random()), '{}'::UUID[])
  INTO question_order_value
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = p_quiz_id;

  FOREACH one_question IN ARRAY question_order_value LOOP
    SELECT array_agg(option_index ORDER BY
      CASE WHEN quiz_row.shuffle_options THEN random() ELSE option_index::DOUBLE PRECISION END,
      option_index
    )
    INTO option_order_array
    FROM generate_series(0, 3) AS options(option_index);
    option_order_value := option_order_value ||
      jsonb_build_object(one_question::TEXT, to_jsonb(option_order_array));
  END LOOP;

  attempt_start_time := clock_timestamp();
  attempt_deadline_time := attempt_start_time + make_interval(mins => quiz_row.attempt_duration_minutes);

  INSERT INTO public.live_quiz_attempts (
    quiz_id, participant_id, attempt_number, question_order, option_order,
    started_at, deadline_at
  )
  VALUES (
    p_quiz_id, participant_row.id, next_attempt_number, question_order_value,
    option_order_value,
    attempt_start_time, attempt_deadline_time
  )
  RETURNING * INTO attempt_row;

  RETURN QUERY SELECT attempt_row.id, attempt_row.quiz_id, attempt_row.attempt_number,
    attempt_row.status, attempt_row.question_order, attempt_row.option_order,
    attempt_row.started_at, attempt_row.deadline_at, quiz_row.attempt_limit,
    next_attempt_number;
END;
$$;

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
DECLARE
  quiz_id_value UUID;
  quiz_row public.live_quizzes%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  saved_time TIMESTAMPTZ;
BEGIN
  SELECT quiz_id INTO quiz_id_value
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = quiz_id_value
  FOR UPDATE;
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_participants AS participant
    WHERE participant.id = attempt_row.participant_id
      AND participant.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'attempt_not_owned' USING ERRCODE = '42501';
  END IF;
  IF attempt_row.status <> 'in_progress' THEN
    RETURN QUERY SELECT attempt_row.status, attempt_row.submitted_at;
    RETURN;
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;
  IF attempt_row.deadline_at <= clock_timestamp() THEN
    UPDATE public.live_quiz_attempts
    SET status = 'timed_out',
        submitted_at = attempt_row.deadline_at,
        score = public.live_quiz_attempt_score(p_attempt_id)
    WHERE id = p_attempt_id;
    RETURN QUERY SELECT 'timed_out'::TEXT, attempt_row.deadline_at;
    RETURN;
  END IF;

  IF NOT p_question_id = ANY(attempt_row.question_order) THEN
    RAISE EXCEPTION 'question_not_in_attempt' USING ERRCODE = '22023';
  END IF;
  IF p_selected_option IS NOT NULL AND p_selected_option NOT BETWEEN 0 AND 3 THEN
    RAISE EXCEPTION 'invalid_selected_option' USING ERRCODE = '22023';
  END IF;

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses AS response
    WHERE response.attempt_id = p_attempt_id
      AND response.question_id = p_question_id;
    saved_time := clock_timestamp();
  ELSE
    INSERT INTO public.live_quiz_attempt_responses (
      attempt_id, quiz_id, question_id, selected_option, saved_at
    )
    VALUES (p_attempt_id, quiz_id_value, p_question_id, p_selected_option, clock_timestamp())
    ON CONFLICT (attempt_id, question_id) DO UPDATE
      SET selected_option = EXCLUDED.selected_option,
          saved_at = EXCLUDED.saved_at
    RETURNING live_quiz_attempt_responses.saved_at INTO saved_time;
  END IF;

  RETURN QUERY SELECT 'in_progress'::TEXT, saved_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID
)
RETURNS TABLE (status TEXT, submitted_at TIMESTAMPTZ, score NUMERIC, deadline_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_id_value UUID;
  quiz_row public.live_quizzes%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  submission_status TEXT;
  submission_time TIMESTAMPTZ;
  submission_score NUMERIC(10, 2);
BEGIN
  SELECT quiz_id INTO quiz_id_value
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = quiz_id_value
  FOR UPDATE;
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_participants AS participant
    WHERE participant.id = attempt_row.participant_id
      AND participant.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'attempt_not_owned' USING ERRCODE = '42501';
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RETURN QUERY SELECT attempt_row.status, attempt_row.submitted_at,
      attempt_row.score, attempt_row.deadline_at;
    RETURN;
  END IF;
  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.deadline_at <= clock_timestamp() THEN
    submission_status := 'timed_out';
    submission_time := attempt_row.deadline_at;
  ELSE
    submission_status := 'submitted';
    submission_time := clock_timestamp();
  END IF;

  submission_score := public.live_quiz_attempt_score(p_attempt_id);
  UPDATE public.live_quiz_attempts
  SET status = submission_status,
      submitted_at = submission_time,
      score = submission_score
  WHERE id = p_attempt_id;

  RETURN QUERY SELECT submission_status, submission_time, submission_score, attempt_row.deadline_at;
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

  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'timed_out',
      submitted_at = clock_timestamp(),
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id AND attempt.status = 'in_progress';

  cancel_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'cancelled', cancelled_at = cancel_time, updated_at = cancel_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'cancelled'::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_live_quiz(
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
    RAISE EXCEPTION 'quiz_not_closable' USING ERRCODE = '55000';
  END IF;

  UPDATE public.live_quizzes
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'completed'::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.start_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.live_quiz_attempt_score(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.close_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_score(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_live_quiz_attempt(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_live_quiz(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.close_live_quiz(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) TO service_role;

DO $$
DECLARE
  existing_job BIGINT;
BEGIN
  FOR existing_job IN SELECT jobid FROM cron.job WHERE jobname = 'live-quiz-auto-submit'
  LOOP
    PERFORM cron.unschedule(existing_job);
  END LOOP;
  PERFORM cron.schedule(
    'live-quiz-auto-submit',
    '* * * * *',
    'SELECT public.finalize_expired_live_quiz_attempts(NULL);'
  );
END
$$;
