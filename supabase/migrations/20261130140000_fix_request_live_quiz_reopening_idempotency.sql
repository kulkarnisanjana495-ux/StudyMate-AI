-- ============================================================================
-- Migration: 20261130140000_fix_request_live_quiz_reopening_idempotency.sql
-- Description:
--   Improves public.request_live_quiz_reopening() RPC:
--   1. Ensures reason submission is safe against duplicate clicks, retries, and updates
--      by updating the existing permission record instead of raising reopen_already_pending.
--   2. Ensures that if the attempt is transitioning from in_progress to submitted
--      due to fullscreen_exit, it safely finalizes submission before checking.
--   3. Keeps the existing violation/permission record and updates student_reason in-place.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_live_quiz_reopening(
  p_attempt_id UUID,
  p_student_id UUID,
  p_reason TEXT
)
RETURNS TABLE(
  permission_id UUID,
  attempt_id UUID,
  status TEXT,
  requested_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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

  -- Attempt must be in submitted state (or if in_progress due to race condition, finalize as fullscreen_exit)
  IF attempt_row.status = 'in_progress' THEN
    UPDATE public.live_quiz_attempts
    SET status = 'submitted',
        submitted_at = coalesce(submitted_at, now_time),
        submission_reason = 'fullscreen_exit'
    WHERE id = p_attempt_id;
    attempt_row.status := 'submitted';
    attempt_row.submission_reason := 'fullscreen_exit';
  ELSIF attempt_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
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

  -- Check if there is an existing permission record for this attempt
  SELECT * INTO existing_active_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
  ORDER BY perm.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF existing_active_perm.status = 'granted' THEN
      -- Already granted by admin: return granted status
      RETURN QUERY SELECT
        existing_active_perm.id,
        attempt_row.id,
        'granted'::TEXT,
        coalesce(existing_active_perm.requested_at, now_time);
      RETURN;
    ELSIF existing_active_perm.status = 'requested' THEN
      -- Already requested: update reason safely without failing (idempotent / safe against duplicate clicks)
      UPDATE public.live_quiz_reopen_permissions
      SET student_reason = clean_reason,
          updated_at = now_time
      WHERE id = existing_active_perm.id;

      INSERT INTO public.live_quiz_security_audit_logs (
        college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
      )
      VALUES (
        quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, p_student_id, p_student_id, 'student', 'student_updated_reopen_reason',
        jsonb_build_object(
          'permission_id', existing_active_perm.id,
          'student_reason', clean_reason,
          'preserved_remaining_seconds', existing_active_perm.preserved_remaining_seconds
        )
      );

      RETURN QUERY SELECT
        existing_active_perm.id,
        attempt_row.id,
        'requested'::TEXT,
        coalesce(existing_active_perm.requested_at, now_time);
      RETURN;
    ELSIF existing_active_perm.status IN ('rejected', 'expired') THEN
      -- Re-appeal: update existing record in place without creating duplicate active records
      UPDATE public.live_quiz_reopen_permissions
      SET student_reason = clean_reason,
          status = 'requested',
          admin_reason = NULL,
          granted_by_admin_id = NULL,
          requested_at = now_time,
          updated_at = now_time,
          preserved_remaining_seconds = remaining_secs
      WHERE id = existing_active_perm.id;

      INSERT INTO public.live_quiz_security_audit_logs (
        college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
      )
      VALUES (
        quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, p_student_id, p_student_id, 'student', 'student_requested_reopen',
        jsonb_build_object(
          'permission_id', existing_active_perm.id,
          'student_reason', clean_reason,
          'preserved_remaining_seconds', remaining_secs
        )
      );

      RETURN QUERY SELECT
        existing_active_perm.id,
        attempt_row.id,
        'requested'::TEXT,
        now_time;
      RETURN;
    END IF;
  END IF;

  -- Create new permission record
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

REVOKE ALL ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT) TO service_role;
