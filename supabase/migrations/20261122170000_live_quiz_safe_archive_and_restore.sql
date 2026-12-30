-- Migration: 20261122170000_live_quiz_safe_archive_and_restore.sql
-- Safe Delete, Archive, and Restore with Student Academic Record Protection

-- 1. Extend status check constraint on live_quizzes to include 'archived'
ALTER TABLE public.live_quizzes DROP CONSTRAINT IF EXISTS live_quizzes_status_check;
ALTER TABLE public.live_quizzes ADD CONSTRAINT live_quizzes_status_check
  CHECK (status = ANY (ARRAY['draft'::text, 'hosted'::text, 'live'::text, 'completed'::text, 'cancelled'::text, 'archived'::text]));

-- 2. Add archive metadata columns to live_quizzes
ALTER TABLE public.live_quizzes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.live_quizzes ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES auth.users(id) DEFAULT NULL;
ALTER TABLE public.live_quizzes ADD COLUMN IF NOT EXISTS pre_archive_status TEXT DEFAULT NULL;

-- 3. Add constraint on pre_archive_status
ALTER TABLE public.live_quizzes DROP CONSTRAINT IF EXISTS live_quizzes_pre_archive_status_check;
ALTER TABLE public.live_quizzes ADD CONSTRAINT live_quizzes_pre_archive_status_check
  CHECK (pre_archive_status IS NULL OR pre_archive_status = ANY (ARRAY['draft'::text, 'hosted'::text, 'live'::text, 'completed'::text, 'cancelled'::text]));

-- 4. Fast index for college archived quizzes
CREATE INDEX IF NOT EXISTS live_quizzes_college_archived_idx
  ON public.live_quizzes (college_id, archived_at DESC)
  WHERE status = 'archived' OR archived_at IS NOT NULL;

-- 5. Database-level trigger to strictly prevent permanent deletion of quizzes that have student attempts or participants
CREATE OR REPLACE FUNCTION public.prevent_live_quiz_delete_with_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.live_quiz_attempts WHERE quiz_id = OLD.id) OR
     EXISTS (SELECT 1 FROM public.live_quiz_participants WHERE quiz_id = OLD.id) THEN
    RAISE EXCEPTION 'cannot_delete_quiz_with_student_history'
      USING ERRCODE = '55000',
            DETAIL = 'Quizzes with student attempts or participants cannot be permanently deleted. They must be archived.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_live_quiz_delete_with_history ON public.live_quizzes;
CREATE TRIGGER trg_prevent_live_quiz_delete_with_history
  BEFORE DELETE ON public.live_quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_live_quiz_delete_with_history();

-- 6. RPC: Atomic archive quiz
CREATE OR REPLACE FUNCTION public.archive_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, archived BOOLEAN, pre_archive_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_archive_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.created_by <> p_user_id THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF quiz_row.status = 'archived' THEN
    RAISE EXCEPTION 'quiz_already_archived' USING ERRCODE = '55000';
  END IF;

  -- Finalize any in-progress attempts
  UPDATE public.live_quiz_attempts AS a
  SET status = 'timed_out',
      submitted_at = LEAST(a.deadline_at, clock_timestamp()),
      score = public.live_quiz_attempt_score(a.id),
      submission_reason = 'timed_out'
  WHERE a.quiz_id = p_quiz_id AND a.status = 'in_progress';

  UPDATE public.live_quizzes AS q
  SET status = 'archived',
      archived_at = clock_timestamp(),
      archived_by = p_user_id,
      pre_archive_status = quiz_row.status,
      join_code = NULL,
      updated_at = clock_timestamp()
  WHERE q.id = p_quiz_id;

  RETURN QUERY SELECT quiz_row.id, true, quiz_row.status;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_live_quiz(UUID, UUID) TO service_role;

-- 7. RPC: Atomic restore quiz
CREATE OR REPLACE FUNCTION public.restore_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, restored BOOLEAN, new_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  target_status TEXT;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_restore_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.created_by <> p_user_id THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF quiz_row.status <> 'archived' AND quiz_row.archived_at IS NULL THEN
    RAISE EXCEPTION 'quiz_not_archived' USING ERRCODE = '55000';
  END IF;

  -- Determine safe target status
  IF quiz_row.pre_archive_status = 'draft' THEN
    target_status := 'draft';
  ELSIF quiz_row.pre_archive_status IN ('hosted', 'live') THEN
    IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
      target_status := 'completed';
    ELSE
      target_status := quiz_row.pre_archive_status;
    END IF;
  ELSE
    target_status := COALESCE(quiz_row.pre_archive_status, 'completed');
  END IF;

  UPDATE public.live_quizzes AS q
  SET status = target_status,
      archived_at = NULL,
      archived_by = NULL,
      pre_archive_status = NULL,
      updated_at = clock_timestamp()
  WHERE q.id = p_quiz_id;

  -- Student attempts, submitted answers, scores, and result history are completely preserved and untouched.

  RETURN QUERY SELECT quiz_row.id, true, target_status;
END;
$$;

REVOKE ALL ON FUNCTION public.restore_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_live_quiz(UUID, UUID) TO service_role;

-- 8. Update join_live_quiz_session with explicit archived check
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

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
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

-- 9. Update start_live_quiz_attempt with explicit archived check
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

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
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
    start_time + make_interval(mins => quiz_row.attempt_duration_minutes),
    quiz_row.scheduled_end_at
  );

  FOR question_item IN
    SELECT q.id
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id
    ORDER BY random()
  LOOP
    question_order_value := array_append(question_order_value, question_item.id);
    indexes_array := ARRAY[0, 1, 2, 3];
    FOR idx IN REVERSE 4..2 LOOP
      rand_idx := floor(random() * idx + 1)::INTEGER;
      swap_val := indexes_array[idx];
      indexes_array[idx] := indexes_array[rand_idx];
      indexes_array[rand_idx] := swap_val;
    END LOOP;
    option_order_value := jsonb_set(
      option_order_value,
      ARRAY[question_item.id::TEXT],
      to_jsonb(indexes_array)
    );
  END LOOP;

  IF cardinality(question_order_value) = 0 THEN
    RAISE EXCEPTION 'no_questions_available' USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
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
  RETURNING
    id AS attempt_id,
    live_quiz_attempts.participant_id,
    live_quiz_attempts.attempt_number,
    live_quiz_attempts.question_order,
    live_quiz_attempts.option_order,
    live_quiz_attempts.started_at,
    live_quiz_attempts.deadline_at,
    false AS already_started;
END;
$$;

REVOKE ALL ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) TO service_role;
