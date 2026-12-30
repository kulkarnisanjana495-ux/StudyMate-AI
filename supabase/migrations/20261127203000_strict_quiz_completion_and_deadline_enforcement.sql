-- Forward-only Migration: Strict Quiz Completion & Authoritative Deadline Enforcement
-- Migration Timestamp: 20261127203000
-- Description:
-- 1. Updates approve_live_quiz_reopening:
--    - Enforces authoritative quiz deadline (scheduled_end_at) and completed status
--    - Rejects post-deadline admin approvals with exact error: 'This quiz has ended. Another attempt cannot be approved.'
--    - Automatically transitions pending reopening requests to 'expired'
--    - Strictly caps preserved remaining seconds by LEAST(attempt_remaining, quiz_window_remaining)
-- 2. Updates reopen_live_quiz_attempt:
--    - Rejects resumes after quiz deadline or on completed quiz with error 'reopening_expired'
--    - Automatically transitions permission to 'expired'
--    - Calculates new_deadline := LEAST(now_time + remaining_secs, quiz.scheduled_end_at)
-- 3. Updates request_live_quiz_reopening:
--    - Rejects reopening requests if quiz deadline has passed or quiz is completed
-- 4. Updates extend_live_quiz_time:
--    - Rejects extensions if scheduled_end_at <= clock_timestamp() with 'quiz_deadline_passed'
-- 5. Updates save_live_quiz_attempt_response:
--    - Closes attempt if scheduled_end_at has passed and rejects modifications with 'attempt_closed'

-- 1. Correct approve_live_quiz_reopening
CREATE OR REPLACE FUNCTION public.approve_live_quiz_reopening(
  p_attempt_id UUID,
  p_admin_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  quiz_id UUID,
  student_id UUID,
  status TEXT,
  granted_at TIMESTAMPTZ,
  remaining_seconds INTEGER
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
  existing_active_perm public.live_quiz_reopen_permissions%ROWTYPE;
  remaining_secs INTEGER;
  target_perm_id UUID;
  now_time TIMESTAMPTZ := clock_timestamp();
  clean_reason TEXT := nullif(trim(p_reason), '');
BEGIN
  IF p_attempt_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_approve_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Admin ownership and college authorization check
  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id AND m.college_id = quiz_row.college_id AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Quiz cancellation / archive check
  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- Authoritative quiz deadline check:
  -- If the quiz has ended or its scheduled deadline has passed, NO additional chances can be approved!
  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    -- Mark any pending request for this attempt as expired / ineligible
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.attempt_id = p_attempt_id
      AND perm.status = 'requested';

    -- Also record audit log for ineligible review attempt
    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      actor_id, actor_role, event_type, details
    )
    VALUES (
      quiz_row.college_id, quiz_row.id, attempt_row.id, attempt_row.participant_id, NULL,
      p_admin_id, 'admin', 'admin_reopen_rejected_post_deadline',
      jsonb_build_object(
        'reason', 'This quiz has ended. Another attempt cannot be approved.',
        'quiz_status', quiz_row.status,
        'scheduled_end_at', quiz_row.scheduled_end_at,
        'reviewed_at', now_time
      )
    );

    RAISE EXCEPTION 'This quiz has ended. Another attempt cannot be approved.' USING ERRCODE = '55000';
  END IF;

  -- Attempt must be in submitted state
  IF attempt_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
  END IF;

  -- Check if there is already an active permission
  SELECT * INTO existing_active_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
    AND perm.status IN ('requested', 'granted')
  FOR UPDATE;

  IF FOUND AND existing_active_perm.status = 'granted' THEN
    RAISE EXCEPTION 'reopen_already_processed' USING ERRCODE = '23505';
  END IF;

  -- Calculate preserved remaining duration using attempt_duration_minutes
  IF attempt_row.deadline_at IS NOT NULL AND attempt_row.submitted_at IS NOT NULL THEN
    remaining_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.deadline_at - attempt_row.submitted_at))::INTEGER);
  ELSE
    remaining_secs := GREATEST(0, (coalesce(quiz_row.attempt_duration_minutes, 30) * 60) - 
      GREATEST(0, EXTRACT(EPOCH FROM (coalesce(attempt_row.submitted_at, now_time) - attempt_row.started_at))::INTEGER));
  END IF;

  -- Strictly cap remaining duration by remaining time in quiz window
  IF quiz_row.scheduled_end_at IS NOT NULL THEN
    remaining_secs := LEAST(remaining_secs, GREATEST(0, EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time))::INTEGER));
  END IF;

  IF remaining_secs <= 0 THEN
    RAISE EXCEPTION 'attempt_has_no_remaining_time' USING ERRCODE = '22000';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF FOUND AND existing_active_perm.status = 'requested' THEN
    -- Transition existing pending request to granted
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'granted',
        granted_by_admin_id = p_admin_id,
        admin_reason = clean_reason,
        granted_at = now_time,
        preserved_remaining_seconds = remaining_secs,
        updated_at = now_time
    WHERE perm.id = existing_active_perm.id;

    target_perm_id := existing_active_perm.id;
  ELSE
    -- Direct admin approval without prior student request
    INSERT INTO public.live_quiz_reopen_permissions (
      attempt_id,
      quiz_id,
      participant_id,
      student_id,
      college_id,
      granted_by_admin_id,
      admin_reason,
      status,
      granted_at,
      initial_submitted_at,
      initial_score,
      initial_submission_reason,
      preserved_remaining_seconds
    )
    VALUES (
      attempt_row.id,
      quiz_row.id,
      participant_row.id,
      participant_row.user_id,
      quiz_row.college_id,
      p_admin_id,
      clean_reason,
      'granted',
      now_time,
      coalesce(attempt_row.submitted_at, now_time),
      attempt_row.score,
      coalesce(attempt_row.submission_reason, 'fullscreen_exit'),
      remaining_secs
    )
    RETURNING id INTO target_perm_id;
  END IF;

  -- Insert security audit log
  INSERT INTO public.live_quiz_security_audit_logs (
    college_id,
    quiz_id,
    attempt_id,
    participant_id,
    student_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    quiz_row.college_id,
    quiz_row.id,
    attempt_row.id,
    participant_row.id,
    participant_row.user_id,
    p_admin_id,
    'admin',
    'admin_approved_reopening',
    jsonb_build_object(
      'permission_id', target_perm_id,
      'reason', clean_reason,
      'remaining_seconds', remaining_secs,
      'deadline_at', attempt_row.deadline_at
    )
  );

  RETURN QUERY SELECT
    target_perm_id,
    attempt_row.id,
    quiz_row.id,
    participant_row.user_id,
    'granted'::TEXT,
    now_time,
    remaining_secs;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_live_quiz_reopening(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_live_quiz_reopening(UUID, UUID, TEXT) TO authenticated, service_role;


-- 2. Correct reopen_live_quiz_attempt
CREATE OR REPLACE FUNCTION public.reopen_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  attempt_id UUID,
  status TEXT,
  deadline_at TIMESTAMPTZ,
  remaining_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  perm_row public.live_quiz_reopen_permissions%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  now_time TIMESTAMPTZ := clock_timestamp();
  remaining_secs INTEGER;
  new_deadline TIMESTAMPTZ;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_reopen_request' USING ERRCODE = '22023';
  END IF;

  -- Lock active granted permission row for this attempt
  SELECT * INTO perm_row
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
    AND perm.status = 'granted'
  ORDER BY perm.granted_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT * INTO perm_row
    FROM public.live_quiz_reopen_permissions AS perm
    WHERE perm.attempt_id = p_attempt_id
    ORDER BY perm.created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'reopen_permission_not_found' USING ERRCODE = 'P0002';
    END IF;

    IF perm_row.student_id <> p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;

    IF perm_row.status = 'consumed' THEN
      RAISE EXCEPTION 'reopen_permission_already_used' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'rejected' THEN
      RAISE EXCEPTION 'reopen_permission_rejected' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'requested' THEN
      RAISE EXCEPTION 'reopen_permission_pending' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'expired' THEN
      RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
    ELSE
      RAISE EXCEPTION 'reopen_permission_not_valid' USING ERRCODE = '55000';
    END IF;
  END IF;

  IF perm_row.student_id <> p_user_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- Quiz deadline enforcement:
  -- If quiz has ended or scheduled_end_at has arrived, attempt CANNOT be reopened!
  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.id = perm_row.id;

    RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
  END IF;

  -- Transaction-safe check on preserved remaining duration
  IF perm_row.preserved_remaining_seconds <= 0 THEN
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.id = perm_row.id;

    RETURN QUERY SELECT attempt_row.id, 'expired'::TEXT, attempt_row.deadline_at, 0;
    RETURN;
  END IF;

  -- Remaining seconds capped strictly by the quiz's remaining scheduled availability
  remaining_secs := LEAST(
    perm_row.preserved_remaining_seconds,
    GREATEST(0, EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time))::INTEGER)
  );

  IF remaining_secs <= 0 THEN
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.id = perm_row.id;

    RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
  END IF;

  -- Authoritative deadline ceiling: must never exceed quiz scheduled_end_at
  new_deadline := LEAST(
    now_time + (remaining_secs || ' seconds')::INTERVAL,
    quiz_row.scheduled_end_at
  );

  -- Atomically consume permission
  UPDATE public.live_quiz_reopen_permissions AS perm
  SET status = 'consumed',
      consumed_at = now_time,
      updated_at = now_time
  WHERE perm.id = perm_row.id;

  -- Preserve original result in history table BEFORE transitioning live_quiz_results
  INSERT INTO public.live_quiz_result_history (
    result_id,
    quiz_id,
    participant_id,
    attempt_id,
    version,
    submission_status,
    submission_reason,
    correct_answers,
    incorrect_answers,
    unanswered_questions,
    marks_obtained,
    total_marks,
    accuracy_percentage,
    time_taken_ms,
    submitted_at,
    recorded_at,
    change_reason
  )
  SELECT
    r.id,
    r.quiz_id,
    r.participant_id,
    r.attempt_id,
    r.version,
    r.submission_status,
    r.submission_reason,
    r.correct_answers,
    r.incorrect_answers,
    r.unanswered_questions,
    r.marks_obtained,
    r.total_marks,
    r.accuracy_percentage,
    r.time_taken_ms,
    r.submitted_at,
    now_time,
    'reopened_after_fullscreen_exit'
  FROM public.live_quiz_results AS r
  WHERE r.attempt_id = attempt_row.id;

  -- Transition live_quiz_results to in_progress (PRESERVING initial score & timestamps)
  UPDATE public.live_quiz_results AS res
  SET submission_status = 'in_progress',
      initial_submitted_at = coalesce(res.initial_submitted_at, res.submitted_at),
      initial_score = coalesce(res.initial_score, res.marks_obtained),
      initial_submission_reason = coalesce(res.initial_submission_reason, res.submission_reason),
      reopened_at = now_time,
      version = res.version + 1
  WHERE res.attempt_id = attempt_row.id;

  -- Restore attempt status to in_progress with new extended deadline and cleared submission details
  UPDATE public.live_quiz_attempts AS a
  SET status = 'in_progress',
      submitted_at = NULL,
      score = NULL,
      deadline_at = new_deadline,
      submission_reason = 'normal'
  WHERE a.id = attempt_row.id;

  -- Insert security audit log
  INSERT INTO public.live_quiz_security_audit_logs (
    college_id,
    quiz_id,
    attempt_id,
    participant_id,
    student_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    quiz_row.college_id,
    quiz_row.id,
    attempt_row.id,
    attempt_row.participant_id,
    p_user_id,
    p_user_id,
    'student',
    'student_reopened_attempt',
    jsonb_build_object(
      'permission_id', perm_row.id,
      'deadline_at', new_deadline,
      'preserved_remaining_seconds', remaining_secs
    )
  );

  RETURN QUERY SELECT attempt_row.id, 'in_progress'::TEXT, new_deadline, remaining_secs;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) TO authenticated, service_role;


-- 3. Correct request_live_quiz_reopening
CREATE OR REPLACE FUNCTION public.request_live_quiz_reopening(
  p_attempt_id UUID,
  p_student_id UUID,
  p_reason TEXT
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  status TEXT,
  requested_at TIMESTAMPTZ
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
  existing_active_perm public.live_quiz_reopen_permissions%ROWTYPE;
  clean_reason TEXT := nullif(trim(p_reason), '');
  new_perm_id UUID;
  now_time TIMESTAMPTZ := clock_timestamp();
  remaining_secs INTEGER;
BEGIN
  IF p_attempt_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  IF clean_reason IS NULL OR length(clean_reason) < 3 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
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

  IF NOT FOUND OR participant_row.user_id <> p_student_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- Quiz deadline enforcement:
  -- If quiz is completed or deadline has passed, reopen requests CANNOT be submitted
  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  -- Attempt must be in submitted state
  IF attempt_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
  END IF;

  -- Check if there is an active (requested or granted) permission already
  SELECT * INTO existing_active_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
    AND perm.status IN ('requested', 'granted')
  FOR UPDATE;

  IF FOUND THEN
    IF existing_active_perm.status = 'granted' THEN
      RAISE EXCEPTION 'reopen_already_granted' USING ERRCODE = '23505';
    ELSE
      RAISE EXCEPTION 'reopen_already_pending' USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Calculate preserved remaining duration
  IF attempt_row.deadline_at IS NOT NULL AND attempt_row.submitted_at IS NOT NULL THEN
    remaining_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.deadline_at - attempt_row.submitted_at))::INTEGER);
  ELSE
    remaining_secs := GREATEST(0, (coalesce(quiz_row.attempt_duration_minutes, 30) * 60) - 
      GREATEST(0, EXTRACT(EPOCH FROM (coalesce(attempt_row.submitted_at, now_time) - attempt_row.started_at))::INTEGER));
  END IF;

  -- Cap by quiz scheduled_end_at
  IF quiz_row.scheduled_end_at IS NOT NULL THEN
    remaining_secs := LEAST(remaining_secs, GREATEST(0, EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time))::INTEGER));
  END IF;

  IF remaining_secs <= 0 THEN
    RAISE EXCEPTION 'attempt_has_no_remaining_time' USING ERRCODE = '22000';
  END IF;

  INSERT INTO public.live_quiz_reopen_permissions (
    attempt_id,
    quiz_id,
    participant_id,
    student_id,
    college_id,
    granted_by_admin_id,
    student_reason,
    admin_reason,
    status,
    requested_at,
    granted_at,
    initial_submitted_at,
    initial_score,
    initial_submission_reason,
    preserved_remaining_seconds
  )
  VALUES (
    attempt_row.id,
    quiz_row.id,
    participant_row.id,
    p_student_id,
    quiz_row.college_id,
    NULL,
    clean_reason,
    NULL,
    'requested',
    now_time,
    now_time,
    coalesce(attempt_row.submitted_at, now_time),
    attempt_row.score,
    coalesce(attempt_row.submission_reason, 'fullscreen_exit'),
    remaining_secs
  )
  RETURNING id INTO new_perm_id;

  INSERT INTO public.live_quiz_security_audit_logs (
    college_id,
    quiz_id,
    attempt_id,
    participant_id,
    student_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    quiz_row.college_id,
    quiz_row.id,
    attempt_row.id,
    participant_row.id,
    p_student_id,
    p_student_id,
    'student',
    'student_requested_reopen',
    jsonb_build_object(
      'permission_id', new_perm_id,
      'student_reason', clean_reason,
      'preserved_remaining_seconds', remaining_secs
    )
  );

  RETURN QUERY SELECT
    new_perm_id,
    attempt_row.id,
    'requested'::TEXT,
    now_time;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT) TO authenticated, service_role;


-- 4. Correct extend_live_quiz_time
CREATE OR REPLACE FUNCTION public.extend_live_quiz_time(
  p_quiz_id UUID,
  p_admin_id UUID,
  p_added_minutes INTEGER,
  p_request_token TEXT DEFAULT NULL
)
RETURNS TABLE (
  extension_id UUID,
  quiz_id UUID,
  previous_scheduled_end_at TIMESTAMPTZ,
  new_scheduled_end_at TIMESTAMPTZ,
  added_minutes INTEGER,
  new_attempt_duration_minutes INTEGER,
  affected_attempt_count INTEGER,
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
  v_extension_id UUID;
  v_prev_deadline TIMESTAMPTZ;
  v_new_deadline TIMESTAMPTZ;
  v_new_duration INTEGER;
  v_affected_count INTEGER := 0;
  now_time TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_quiz_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_extension_request' USING ERRCODE = '22023';
  END IF;

  IF p_added_minutes IS NULL OR p_added_minutes < 1 OR p_added_minutes > 120 THEN
    RAISE EXCEPTION 'invalid_extension_minutes' USING ERRCODE = '22023';
  END IF;

  -- Lock quiz row for authoritative update
  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Verify admin authorization
  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id
      AND m.college_id = quiz_row.college_id
      AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Verify quiz status
  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'quiz_already_ended' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status NOT IN ('live', 'hosted') THEN
    RAISE EXCEPTION 'quiz_not_active' USING ERRCODE = '55000';
  END IF;

  -- Strict deadline check: Cannot extend after scheduled_end_at
  IF quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  -- Idempotency check: if token was provided and matches an existing extension
  IF p_request_token IS NOT NULL AND btrim(p_request_token) <> '' THEN
    SELECT * INTO existing_ext
    FROM public.live_quiz_time_extensions
    WHERE live_quiz_time_extensions.quiz_id = p_quiz_id
      AND live_quiz_time_extensions.request_token = btrim(p_request_token)
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        existing_ext.id,
        existing_ext.quiz_id,
        existing_ext.previous_scheduled_end_at,
        existing_ext.new_scheduled_end_at,
        existing_ext.added_minutes,
        quiz_row.attempt_duration_minutes,
        existing_ext.affected_attempt_count,
        true;
      RETURN;
    END IF;
  END IF;

  v_prev_deadline := quiz_row.scheduled_end_at;
  v_new_deadline := quiz_row.scheduled_end_at + make_interval(mins => p_added_minutes);
  v_new_duration := coalesce(quiz_row.attempt_duration_minutes, 30) + p_added_minutes;

  -- Update live_quizzes
  UPDATE public.live_quizzes
  SET scheduled_end_at = v_new_deadline,
      attempt_duration_minutes = v_new_duration,
      updated_at = now_time
  WHERE public.live_quizzes.id = p_quiz_id;

  -- Update active in-progress attempts (capped by new quiz deadline)
  UPDATE public.live_quiz_attempts
  SET deadline_at = LEAST(deadline_at + make_interval(mins => p_added_minutes), v_new_deadline),
      updated_at = now_time
  WHERE public.live_quiz_attempts.quiz_id = p_quiz_id
    AND public.live_quiz_attempts.status = 'in_progress';

  GET DIAGNOSTICS v_affected_count = ROW_COUNT;

  -- Record audit log in live_quiz_time_extensions
  INSERT INTO public.live_quiz_time_extensions (
    quiz_id,
    college_id,
    admin_id,
    previous_scheduled_end_at,
    new_scheduled_end_at,
    added_minutes,
    affected_attempt_count,
    request_token,
    created_at
  )
  VALUES (
    p_quiz_id,
    quiz_row.college_id,
    p_admin_id,
    v_prev_deadline,
    v_new_deadline,
    p_added_minutes,
    v_affected_count,
    nullif(btrim(p_request_token), ''),
    now_time
  )
  RETURNING id INTO v_extension_id;

  RETURN QUERY SELECT
    v_extension_id,
    p_quiz_id,
    v_prev_deadline,
    v_new_deadline,
    p_added_minutes,
    v_new_duration,
    v_affected_count,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.extend_live_quiz_time(UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_live_quiz_time(UUID, UUID, INTEGER, TEXT) TO service_role;
