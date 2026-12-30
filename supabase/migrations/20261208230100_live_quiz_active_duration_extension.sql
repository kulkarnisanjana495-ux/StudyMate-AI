ALTER TABLE public.live_quiz_time_extensions
  ADD COLUMN IF NOT EXISTS previous_attempt_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS new_attempt_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS attempt_deadline_changes JSONB NOT NULL DEFAULT '[]'::JSONB;

DROP FUNCTION IF EXISTS public.extend_live_quiz_time(UUID, UUID, INTEGER, TEXT);

CREATE FUNCTION public.extend_live_quiz_time(
  p_quiz_id UUID,
  p_admin_id UUID,
  p_added_minutes INTEGER,
  p_request_token TEXT DEFAULT NULL
)
RETURNS TABLE (
  extension_id UUID,
  quiz_id UUID,
  previous_attempt_duration_minutes INTEGER,
  new_attempt_duration_minutes INTEGER,
  added_minutes INTEGER,
  affected_attempt_count INTEGER,
  created_at TIMESTAMPTZ,
  is_idempotent_duplicate BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  existing_ext public.live_quiz_time_extensions%ROWTYPE;
  v_previous_duration INTEGER;
  v_new_duration INTEGER;
  v_affected_count INTEGER := 0;
  v_deadline_changes JSONB := '[]'::JSONB;
  now_time TIMESTAMPTZ := clock_timestamp();
  v_created_at TIMESTAMPTZ;
  v_extension_id UUID;
BEGIN
  IF p_quiz_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_extension_request' USING ERRCODE = '22023';
  END IF;

  IF p_added_minutes IS NULL OR p_added_minutes < 1 OR p_added_minutes > 120 THEN
    RAISE EXCEPTION 'invalid_extension_minutes' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id
      AND m.college_id = quiz_row.college_id
      AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_request_token IS NOT NULL AND btrim(p_request_token) <> '' THEN
    SELECT * INTO existing_ext
    FROM public.live_quiz_time_extensions AS ext
    WHERE ext.quiz_id = p_quiz_id
      AND ext.request_token = btrim(p_request_token)
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        existing_ext.id,
        existing_ext.quiz_id,
        existing_ext.previous_attempt_duration_minutes,
        coalesce(existing_ext.new_attempt_duration_minutes, quiz_row.attempt_duration_minutes),
        existing_ext.added_minutes,
        existing_ext.affected_attempt_count,
        existing_ext.created_at,
        TRUE;
      RETURN;
    END IF;
  END IF;

  IF quiz_row.archived_at IS NOT NULL OR quiz_row.status = 'archived' THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_already_ended' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status NOT IN ('live', 'completed') THEN
    RAISE EXCEPTION 'quiz_not_active' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_attempts AS active_attempt
    WHERE active_attempt.quiz_id = p_quiz_id
      AND active_attempt.status = 'in_progress'
      AND active_attempt.deadline_at > now_time
  ) AND (
    quiz_row.status = 'completed'
    OR quiz_row.scheduled_end_at <= now_time
  ) THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  v_previous_duration := coalesce(quiz_row.attempt_duration_minutes, 30);
  IF v_previous_duration + p_added_minutes > 300 THEN
    RAISE EXCEPTION 'invalid_extension_duration' USING ERRCODE = '22023';
  END IF;
  v_new_duration := v_previous_duration + p_added_minutes;
  v_created_at := now_time;

  WITH locked_attempts AS MATERIALIZED (
    SELECT attempt.id, attempt.deadline_at
    FROM public.live_quiz_attempts AS attempt
    WHERE attempt.quiz_id = p_quiz_id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at > now_time
    ORDER BY attempt.id
    FOR UPDATE
  ),
  updated_attempts AS (
    UPDATE public.live_quiz_attempts AS attempt
    SET deadline_at = attempt.deadline_at + make_interval(mins => p_added_minutes),
        updated_at = now_time
    FROM locked_attempts AS locked
    WHERE attempt.id = locked.id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at > now_time
    RETURNING
      attempt.id,
      attempt.deadline_at - make_interval(mins => p_added_minutes) AS previous_deadline_at,
      attempt.deadline_at AS new_deadline_at
  )
  SELECT
    count(*)::INTEGER,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'attempt_id', updated.id,
          'previous_deadline_at', updated.previous_deadline_at,
          'new_deadline_at', updated.new_deadline_at
        )
        ORDER BY updated.id
      ),
      '[]'::JSONB
    )
  INTO v_affected_count, v_deadline_changes
  FROM updated_attempts AS updated;

  IF v_affected_count = 0
     AND (
       quiz_row.status = 'completed'
       OR quiz_row.scheduled_end_at <= now_time
     ) THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  UPDATE public.live_quizzes AS quiz
  SET attempt_duration_minutes = v_new_duration,
      updated_at = now_time
  WHERE quiz.id = p_quiz_id;

  INSERT INTO public.live_quiz_time_extensions (
    quiz_id,
    college_id,
    admin_id,
    previous_scheduled_end_at,
    new_scheduled_end_at,
    previous_attempt_duration_minutes,
    new_attempt_duration_minutes,
    attempt_deadline_changes,
    added_minutes,
    affected_attempt_count,
    request_token,
    created_at
  )
  VALUES (
    p_quiz_id,
    quiz_row.college_id,
    p_admin_id,
    quiz_row.scheduled_end_at,
    quiz_row.scheduled_end_at,
    v_previous_duration,
    v_new_duration,
    v_deadline_changes,
    p_added_minutes,
    v_affected_count,
    nullif(btrim(p_request_token), ''),
    v_created_at
  )
  RETURNING id INTO v_extension_id;

  RETURN QUERY SELECT
    v_extension_id,
    p_quiz_id,
    v_previous_duration,
    v_new_duration,
    p_added_minutes,
    v_affected_count,
    v_created_at,
    FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.extend_live_quiz_time(UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_live_quiz_time(UUID, UUID, INTEGER, TEXT) TO service_role;
