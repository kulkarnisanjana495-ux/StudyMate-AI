CREATE OR REPLACE FUNCTION public.submit_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID,
  p_submission_reason TEXT DEFAULT 'normal'
)
RETURNS TABLE (
  attempt_id UUID,
  status TEXT,
  submitted_at TIMESTAMPTZ,
  score NUMERIC,
  submission_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  profile_row public.profiles%ROWTYPE;
  final_status TEXT;
  final_reason TEXT;
  submit_time TIMESTAMPTZ;
  raw_score NUMERIC(10, 2);
  penalty NUMERIC(10, 2);
  calculated_score NUMERIC(10, 2);
  new_exit_count INTEGER;
  next_incident_num INTEGER;
  preserved_secs INTEGER := 0;
  deadline_secs INTEGER := 300;
  reason_deadline TIMESTAMPTZ;
  v_incident_id UUID;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_submit_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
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
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RETURN QUERY SELECT
      attempt_row.id,
      attempt_row.status,
      attempt_row.submitted_at,
      attempt_row.score,
      coalesce(attempt_row.submission_reason, 'normal');
    RETURN;
  END IF;

  submit_time := clock_timestamp();
  IF submit_time > attempt_row.deadline_at THEN
    final_status := 'timed_out';
    final_reason := 'timed_out';
    submit_time := attempt_row.deadline_at;
  ELSIF p_submission_reason = 'fullscreen_exit' THEN
    final_status := 'submitted';
    final_reason := 'fullscreen_exit';
  ELSE
    final_status := 'submitted';
    final_reason := 'normal';
  END IF;

  raw_score := coalesce(public.live_quiz_attempt_raw_score(p_attempt_id), 0);
  penalty := coalesce(public.live_quiz_attempt_penalty_marks(p_attempt_id), 0);
  calculated_score := round(GREATEST(0, raw_score - penalty), 2);

  IF final_reason = 'fullscreen_exit' THEN
    new_exit_count := coalesce(attempt_row.fullscreen_exit_count, 0) + 1;

    UPDATE public.live_quiz_fullscreen_incidents AS incident
    SET status = 'expired',
        updated_at = submit_time
    WHERE incident.attempt_id = p_attempt_id
      AND incident.status IN ('pending_reason', 'pending_review');

    SELECT coalesce(MAX(incident.incident_number), 0) + 1
    INTO next_incident_num
    FROM public.live_quiz_fullscreen_incidents AS incident
    WHERE incident.attempt_id = p_attempt_id;

    preserved_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (attempt_row.deadline_at - submit_time)))::INTEGER);
    IF quiz_row.scheduled_end_at IS NOT NULL THEN
      preserved_secs := LEAST(
        preserved_secs,
        GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - submit_time)))::INTEGER)
      );
    END IF;

    deadline_secs := GREATEST(30, LEAST(3600, coalesce(quiz_row.fullscreen_reason_deadline_seconds, 300)));
    reason_deadline := submit_time + (deadline_secs || ' seconds')::INTERVAL;

    INSERT INTO public.live_quiz_fullscreen_incidents (
      college_id,
      quiz_id,
      attempt_id,
      participant_id,
      student_id,
      incident_number,
      fullscreen_exited_at,
      reason_deadline_at,
      status,
      preserved_remaining_seconds,
      score_at_exit,
      created_at,
      updated_at
    )
    VALUES (
      quiz_row.college_id,
      quiz_row.id,
      p_attempt_id,
      participant_row.id,
      p_user_id,
      next_incident_num,
      submit_time,
      reason_deadline,
      'pending_reason',
      preserved_secs,
      calculated_score,
      submit_time,
      submit_time
    )
    RETURNING id INTO v_incident_id;

    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        fullscreen_exit_count = new_exit_count,
        fullscreen_reason_submitted = FALSE,
        fullscreen_reason_submitted_at = NULL,
        permanently_submitted = FALSE
    WHERE id = p_attempt_id;

    DELETE FROM public.live_quiz_reopen_permissions AS permission
    WHERE permission.attempt_id = p_attempt_id;

    SELECT * INTO profile_row FROM public.profiles WHERE id = p_user_id;

    INSERT INTO public.live_quiz_admin_notifications (
      college_id,
      quiz_id,
      attempt_id,
      participant_id,
      student_id,
      student_name,
      student_usn,
      quiz_title,
      event_type,
      submission_status,
      latest_incident_id,
      created_at,
      read_at
    )
    VALUES (
      quiz_row.college_id,
      quiz_row.id,
      p_attempt_id,
      participant_row.id,
      p_user_id,
      coalesce(nullif(trim(profile_row.name), ''), 'Student'),
      coalesce(nullif(trim(profile_row.usn), ''), participant_row.normalized_usn, 'N/A'),
      quiz_row.title,
      'fullscreen_exit',
      final_status,
      v_incident_id,
      submit_time,
      NULL
    )
    ON CONFLICT ON CONSTRAINT live_quiz_admin_notifications_attempt_event_key DO UPDATE
      SET submission_status = EXCLUDED.submission_status,
          latest_incident_id = EXCLUDED.latest_incident_id,
          created_at = EXCLUDED.created_at,
          read_at = NULL;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      incident_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id,
      v_incident_id, p_user_id, 'student', 'fullscreen_exit',
      jsonb_build_object(
        'incident_id', v_incident_id,
        'incident_number', next_incident_num,
        'submitted_at', submit_time,
        'reason_deadline_at', reason_deadline,
        'preserved_remaining_seconds', preserved_secs,
        'score', calculated_score,
        'exit_number', new_exit_count
      )
    );

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      incident_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id,
      v_incident_id, NULL, 'system', 'auto_submitted',
      jsonb_build_object(
        'incident_id', v_incident_id,
        'incident_number', next_incident_num,
        'submitted_at', submit_time,
        'score', calculated_score,
        'reason', 'fullscreen_exit',
        'exit_number', new_exit_count
      )
    );
  ELSIF final_reason = 'timed_out' THEN
    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        permanently_submitted = TRUE
    WHERE id = p_attempt_id;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, NULL, 'system', 'session_timed_out',
      jsonb_build_object('submitted_at', submit_time, 'original_score', raw_score, 'penalty_marks', penalty, 'score', calculated_score)
    );
  ELSE
    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        permanently_submitted = TRUE
    WHERE id = p_attempt_id;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, p_user_id, 'student', 'session_completed',
      jsonb_build_object('submitted_at', submit_time, 'original_score', raw_score, 'penalty_marks', penalty, 'score', calculated_score)
    );
  END IF;

  RETURN QUERY SELECT p_attempt_id, final_status, submit_time, calculated_score, final_reason;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) TO service_role;
