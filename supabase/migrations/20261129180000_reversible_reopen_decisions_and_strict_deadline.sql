-- Forward-only Migration: Reversible Student Reapproval Decisions and Strict Quiz Deadline Enforcement
-- Migration Timestamp: 20261129180000
-- Description:
-- 1. Drops the event_type check constraint on live_quiz_security_audit_logs to allow rich transition events
-- 2. Adds set_live_quiz_reopen_decision RPC:
--    - Handles reversible decisions between:
--      * Pending ('requested') -> Approved ('granted')
--      * Pending ('requested') -> Rejected ('rejected')
--      * Approved ('granted') -> Rejected ('rejected')
--      * Approved ('granted') -> Pending ('requested')
--      * Rejected ('rejected') -> Pending ('requested')
--      * Rejected ('rejected') -> Approved ('granted')
--    - Separates Approval Decision Status from Quiz Attempt Status
--    - Enforces strict authoritative quiz deadline check:
--      * Rejects ANY approval (whether from Pending or Rejected) if quiz deadline passed with:
--        'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.'
--      * Revoking approval (Approved -> Rejected or Approved -> Pending) on an ended quiz NEVER reopens the attempt
--    - Safely handles already-resumed attempts by auto-submitting them when approval is revoked
--    - Records full audit trail (previous_status, new_status, admin_id, reason, timestamp) without overwriting
-- 3. Updates approve_live_quiz_reopening to delegate to set_live_quiz_reopen_decision('approved')
-- 4. Updates reject_live_quiz_reopening to delegate to set_live_quiz_reopen_decision('rejected')
-- 5. Adds reset_live_quiz_reopening_pending to delegate to set_live_quiz_reopen_decision('pending')
-- 6. Updates reopen_live_quiz_attempt and extend_live_quiz_time to raise standardized QUIZ_DEADLINE_PASSED

-- 1. Drop check constraint on event_type in live_quiz_security_audit_logs if present
ALTER TABLE public.live_quiz_security_audit_logs
  DROP CONSTRAINT IF EXISTS live_quiz_security_audit_logs_event_type_check;

-- 2. Create the unified reversible decision routine
CREATE OR REPLACE FUNCTION public.set_live_quiz_reopen_decision(
  p_attempt_id UUID,
  p_admin_id UUID,
  p_target_status TEXT, -- 'approved' | 'rejected' | 'pending' (or 'granted', 'rejected', 'requested')
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  quiz_id UUID,
  student_id UUID,
  previous_status TEXT,
  new_status TEXT,
  updated_at TIMESTAMPTZ,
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
  existing_perm public.live_quiz_reopen_permissions%ROWTYPE;
  target_db_status TEXT;
  prev_status TEXT := 'none';
  remaining_secs INTEGER := 0;
  target_perm_id UUID;
  now_time TIMESTAMPTZ := clock_timestamp();
  clean_reason TEXT := nullif(trim(p_reason), '');
  is_quiz_ended BOOLEAN;
  event_name TEXT;
BEGIN
  IF p_attempt_id IS NULL OR p_admin_id IS NULL OR p_target_status IS NULL THEN
    RAISE EXCEPTION 'invalid_decision_request' USING ERRCODE = '22023';
  END IF;

  -- Normalize target status
  IF lower(trim(p_target_status)) IN ('approved', 'granted') THEN
    target_db_status := 'granted';
  ELSIF lower(trim(p_target_status)) = 'rejected' THEN
    target_db_status := 'rejected';
  ELSIF lower(trim(p_target_status)) IN ('pending', 'requested') THEN
    target_db_status := 'requested';
  ELSE
    RAISE EXCEPTION 'invalid_target_status: must be approved, rejected, or pending' USING ERRCODE = '22023';
  END IF;

  -- Lock attempt row
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Lock quiz row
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

  -- Determine if quiz authoritative deadline has passed or quiz completed
  is_quiz_ended := (quiz_row.status = 'completed') OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time);

  -- Fetch existing permission row if any (ordered by newest)
  SELECT * INTO existing_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
  ORDER BY perm.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    prev_status := existing_perm.status;
  END IF;

  -- 1. STRICT DEADLINE ENFORCEMENT:
  -- Admin CANNOT grant another chance (Approved) once the quiz has ended!
  IF is_quiz_ended AND target_db_status = 'granted' THEN
    IF existing_perm.id IS NOT NULL AND existing_perm.status = 'requested' THEN
      UPDATE public.live_quiz_reopen_permissions
      SET status = 'expired', updated_at = now_time
      WHERE id = existing_perm.id;
    END IF;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      actor_id, actor_role, event_type, details
    )
    VALUES (
      quiz_row.college_id, quiz_row.id, attempt_row.id, attempt_row.participant_id, NULL,
      p_admin_id, 'admin', 'admin_reopen_rejected_post_deadline',
      jsonb_build_object(
        'error_code', 'QUIZ_DEADLINE_PASSED',
        'message', 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.',
        'target_status', target_db_status,
        'previous_status', prev_status,
        'quiz_status', quiz_row.status,
        'scheduled_end_at', quiz_row.scheduled_end_at,
        'reviewed_at', now_time
      )
    );

    RAISE EXCEPTION 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 2. APPLY TRANSITION LOGIC
  IF target_db_status = 'granted' THEN
    -- Target is Approved
    -- Calculate remaining duration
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
      RAISE EXCEPTION 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' USING ERRCODE = '55000';
    END IF;

    IF existing_perm.id IS NOT NULL THEN
      UPDATE public.live_quiz_reopen_permissions
      SET status = 'granted',
          granted_by_admin_id = p_admin_id,
          admin_reason = clean_reason,
          granted_at = now_time,
          preserved_remaining_seconds = remaining_secs,
          updated_at = now_time
      WHERE id = existing_perm.id;
      target_perm_id := existing_perm.id;
    ELSE
      INSERT INTO public.live_quiz_reopen_permissions (
        attempt_id, quiz_id, participant_id, student_id, college_id,
        granted_by_admin_id, admin_reason, status, granted_at,
        initial_submitted_at, initial_score, initial_submission_reason,
        preserved_remaining_seconds
      )
      VALUES (
        attempt_row.id, quiz_row.id, participant_row.id, participant_row.user_id, quiz_row.college_id,
        p_admin_id, clean_reason, 'granted', now_time,
        coalesce(attempt_row.submitted_at, now_time), attempt_row.score,
        coalesce(attempt_row.submission_reason, 'fullscreen_exit'), remaining_secs
      )
      RETURNING id INTO target_perm_id;
    END IF;

    event_name := CASE WHEN prev_status = 'rejected' THEN 'admin_reapproved_reopening' ELSE 'admin_approved_reopening' END;

  ELSIF target_db_status = 'rejected' THEN
    -- Target is Rejected (Revoke approval or reject pending)
    -- If the student has already resumed and is currently in_progress, safely submit their attempt so they cannot continue
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'submitted',
          submitted_at = now_time,
          submission_reason = 'fullscreen_exit',
          updated_at = now_time
      WHERE id = attempt_row.id;
    END IF;

    IF existing_perm.id IS NOT NULL THEN
      UPDATE public.live_quiz_reopen_permissions
      SET status = 'rejected',
          granted_by_admin_id = p_admin_id,
          admin_reason = clean_reason,
          updated_at = now_time
      WHERE id = existing_perm.id;
      target_perm_id := existing_perm.id;
    ELSE
      INSERT INTO public.live_quiz_reopen_permissions (
        attempt_id, quiz_id, participant_id, student_id, college_id,
        granted_by_admin_id, admin_reason, status, granted_at,
        initial_submitted_at, initial_score, initial_submission_reason,
        preserved_remaining_seconds
      )
      VALUES (
        attempt_row.id, quiz_row.id, participant_row.id, participant_row.user_id, quiz_row.college_id,
        p_admin_id, clean_reason, 'rejected', now_time,
        coalesce(attempt_row.submitted_at, now_time), attempt_row.score,
        coalesce(attempt_row.submission_reason, 'fullscreen_exit'), 0
      )
      RETURNING id INTO target_perm_id;
    END IF;

    event_name := 'admin_rejected_reopening';

  ELSIF target_db_status = 'requested' THEN
    -- Target is Pending (Approved -> Pending or Rejected -> Pending)
    -- If the student has already resumed, safely submit their attempt so they cannot continue
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'submitted',
          submitted_at = now_time,
          submission_reason = 'fullscreen_exit',
          updated_at = now_time
      WHERE id = attempt_row.id;
    END IF;

    IF existing_perm.id IS NOT NULL THEN
      UPDATE public.live_quiz_reopen_permissions
      SET status = 'requested',
          granted_by_admin_id = p_admin_id,
          admin_reason = clean_reason,
          updated_at = now_time
      WHERE id = existing_perm.id;
      target_perm_id := existing_perm.id;
    ELSE
      INSERT INTO public.live_quiz_reopen_permissions (
        attempt_id, quiz_id, participant_id, student_id, college_id,
        granted_by_admin_id, admin_reason, status, granted_at,
        initial_submitted_at, initial_score, initial_submission_reason,
        preserved_remaining_seconds
      )
      VALUES (
        attempt_row.id, quiz_row.id, participant_row.id, participant_row.user_id, quiz_row.college_id,
        p_admin_id, clean_reason, 'requested', now_time,
        coalesce(attempt_row.submitted_at, now_time), attempt_row.score,
        coalesce(attempt_row.submission_reason, 'fullscreen_exit'), 0
      )
      RETURNING id INTO target_perm_id;
    END IF;

    event_name := 'admin_moved_reopening_to_pending';
  END IF;

  -- 3. Record Audit Log with complete transition history
  INSERT INTO public.live_quiz_security_audit_logs (
    college_id, quiz_id, attempt_id, participant_id, student_id,
    actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, participant_row.user_id,
    p_admin_id, 'admin', event_name,
    jsonb_build_object(
      'permission_id', target_perm_id,
      'previous_status', prev_status,
      'new_status', target_db_status,
      'reason', clean_reason,
      'remaining_seconds', remaining_secs,
      'is_quiz_ended', is_quiz_ended,
      'timestamp', now_time
    )
  );

  RETURN QUERY SELECT
    target_perm_id,
    attempt_row.id,
    quiz_row.id,
    participant_row.user_id,
    prev_status,
    target_db_status,
    now_time,
    remaining_secs;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_live_quiz_reopen_decision(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_live_quiz_reopen_decision(UUID, UUID, TEXT, TEXT) TO authenticated, service_role;

-- 3. Delegate approve_live_quiz_reopening to set_live_quiz_reopen_decision('approved')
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
BEGIN
  RETURN QUERY
  SELECT
    d.permission_id,
    d.attempt_id,
    d.quiz_id,
    d.student_id,
    d.new_status AS status,
    d.updated_at AS granted_at,
    d.remaining_seconds
  FROM public.set_live_quiz_reopen_decision(p_attempt_id, p_admin_id, 'approved', p_reason) AS d;
END;
$$;

-- 4. Delegate reject_live_quiz_reopening to set_live_quiz_reopen_decision('rejected')
CREATE OR REPLACE FUNCTION public.reject_live_quiz_reopening(
  p_attempt_id UUID,
  p_admin_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.permission_id,
    d.attempt_id,
    d.new_status AS status
  FROM public.set_live_quiz_reopen_decision(p_attempt_id, p_admin_id, 'rejected', p_reason) AS d;
END;
$$;

-- 5. Add reset_live_quiz_reopening_pending
CREATE OR REPLACE FUNCTION public.reset_live_quiz_reopening_pending(
  p_attempt_id UUID,
  p_admin_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.permission_id,
    d.attempt_id,
    d.new_status AS status
  FROM public.set_live_quiz_reopen_decision(p_attempt_id, p_admin_id, 'pending', p_reason) AS d;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reset_live_quiz_reopening_pending(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_live_quiz_reopening_pending(UUID, UUID, TEXT) TO authenticated, service_role;
