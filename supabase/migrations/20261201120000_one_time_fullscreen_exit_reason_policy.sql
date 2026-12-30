-- ============================================================================
-- Migration: 20261201120000_one_time_fullscreen_exit_reason_policy.sql
-- Description:
--   Enforces the strict One-Time Fullscreen Exit Reason & Re-Approval Policy:
--   1. Adds authoritative tracking columns on public.live_quiz_attempts:
--      - fullscreen_exit_count
--      - fullscreen_reason_submitted
--      - fullscreen_reason_submitted_at
--      - reopen_count
--      - permanently_submitted
--   2. Backfills existing attempts consistently from permissions & audit logs.
--   3. Updates submit_live_quiz_attempt:
--      - Idempotent when attempt is already non-in_progress.
--      - Tracks fullscreen_exit_count atomically.
--      - Marks attempt as permanently_submitted = TRUE on second fullscreen exit
--        (after a reopening was already consumed) or on normal/timeout submission.
--   4. Updates request_live_quiz_reopening:
--      - Strictly allows reason submission ONLY ONCE per quiz attempt.
--      - Rejects ALL subsequent reason-submission requests (duplicate submission,
--        post-approval, post-rejection, post-consumption / 2nd fullscreen exit).
--      - Sets fullscreen_reason_submitted = TRUE atomically.
--   5. Updates set_live_quiz_reopen_decision / approve / reject / reset_pending:
--      - Never resets fullscreen_reason_submitted.
--      - Strictly rejects approving or moving to pending once one-time reopen
--        has been consumed or a second fullscreen exit has occurred.
--   6. Updates reopen_live_quiz_attempt:
--      - Atomically consumes permission and increments reopen_count while keeping
--        fullscreen_reason_submitted = TRUE and fullscreen_exit_count intact.
--   7. Updates finalize_expired_live_quiz_attempts to mark permanently_submitted = TRUE.
-- ============================================================================

-- 1. Add authoritative one-time fullscreen & reopen tracking columns
ALTER TABLE public.live_quiz_attempts
  ADD COLUMN IF NOT EXISTS fullscreen_exit_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fullscreen_reason_submitted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fullscreen_reason_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopen_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS permanently_submitted BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Backfill existing attempts cleanly without breaking existing remote rows
UPDATE public.live_quiz_attempts AS a
SET
  fullscreen_exit_count = GREATEST(
    coalesce(a.fullscreen_exit_count, 0),
    coalesce((
      SELECT COUNT(*)::INTEGER
      FROM public.live_quiz_security_audit_logs AS l
      WHERE l.attempt_id = a.id
        AND l.event_type = 'fullscreen_exit'
    ), 0),
    CASE WHEN a.submission_reason = 'fullscreen_exit' THEN 1 ELSE 0 END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.live_quiz_reopen_permissions AS rp
      WHERE rp.attempt_id = a.id AND rp.status = 'consumed'
    ) THEN 1 ELSE 0 END
  ),
  reopen_count = GREATEST(
    coalesce(a.reopen_count, 0),
    coalesce((
      SELECT COUNT(*)::INTEGER
      FROM public.live_quiz_reopen_permissions AS rp
      WHERE rp.attempt_id = a.id AND rp.status = 'consumed'
    ), 0)
  ),
  fullscreen_reason_submitted = (
    coalesce(a.fullscreen_reason_submitted, FALSE)
    OR EXISTS (
      SELECT 1 FROM public.live_quiz_reopen_permissions AS rp
      WHERE rp.attempt_id = a.id
        AND (
          rp.student_reason IS NOT NULL
          OR rp.requested_at IS NOT NULL
          OR rp.status IN ('requested', 'consumed', 'rejected')
        )
    )
  ),
  fullscreen_reason_submitted_at = coalesce(
    a.fullscreen_reason_submitted_at,
    (
      SELECT MIN(coalesce(rp.requested_at, rp.created_at))
      FROM public.live_quiz_reopen_permissions AS rp
      WHERE rp.attempt_id = a.id
        AND (rp.student_reason IS NOT NULL OR rp.requested_at IS NOT NULL)
    )
  );

UPDATE public.live_quiz_attempts AS a
SET permanently_submitted = TRUE
WHERE a.status IN ('submitted', 'timed_out')
  AND (
    a.status = 'timed_out'
    OR coalesce(a.submission_reason, 'normal') IN ('normal', 'timed_out')
    OR coalesce(a.fullscreen_exit_count, 0) >= 2
    OR coalesce(a.reopen_count, 0) >= 1
    OR EXISTS (
      SELECT 1 FROM public.live_quiz_reopen_permissions AS rp
      WHERE rp.attempt_id = a.id AND rp.status IN ('consumed', 'rejected')
    )
  );

-- 3. Update submit_live_quiz_attempt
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
  calculated_score NUMERIC;
  new_exit_count INTEGER;
  has_prior_reopen_used BOOLEAN;
  is_permanent_submit BOOLEAN;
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

  -- Idempotency guard: duplicate submit / duplicate fullscreen events do not double-count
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

  calculated_score := public.live_quiz_attempt_score(p_attempt_id);

  IF final_reason = 'fullscreen_exit' THEN
    has_prior_reopen_used := (
      coalesce(attempt_row.reopen_count, 0) >= 1
      OR coalesce(attempt_row.fullscreen_exit_count, 0) >= 1
      OR EXISTS (
        SELECT 1
        FROM public.live_quiz_reopen_permissions AS rp
        WHERE rp.attempt_id = p_attempt_id
          AND rp.status = 'consumed'
      )
    );
    new_exit_count := coalesce(attempt_row.fullscreen_exit_count, 0) + 1;
    is_permanent_submit := has_prior_reopen_used;
  ELSE
    new_exit_count := coalesce(attempt_row.fullscreen_exit_count, 0);
    is_permanent_submit := TRUE;
  END IF;

  UPDATE public.live_quiz_attempts
  SET status = final_status,
      submitted_at = submit_time,
      score = calculated_score,
      submission_reason = final_reason,
      fullscreen_exit_count = new_exit_count,
      permanently_submitted = is_permanent_submit
  WHERE id = p_attempt_id;

  IF final_reason = 'fullscreen_exit' THEN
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
      created_at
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
      submit_time
    )
    ON CONFLICT ON CONSTRAINT live_quiz_admin_notifications_attempt_event_key DO UPDATE
      SET submission_status = EXCLUDED.submission_status;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, p_user_id, 'student', 'fullscreen_exit',
      jsonb_build_object(
        'submitted_at', submit_time,
        'score', calculated_score,
        'exit_number', new_exit_count,
        'permanent_finalization', is_permanent_submit
      )
    );

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, NULL, 'system', 'auto_submitted',
      jsonb_build_object(
        'submitted_at', submit_time,
        'score', calculated_score,
        'reason', 'fullscreen_exit',
        'exit_number', new_exit_count,
        'permanent_finalization', is_permanent_submit
      )
    );
  ELSIF final_reason = 'timed_out' THEN
    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, NULL, 'system', 'session_timed_out',
      jsonb_build_object('submitted_at', submit_time, 'score', calculated_score)
    );
  ELSE
    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, p_user_id, 'student', 'session_completed',
      jsonb_build_object('submitted_at', submit_time, 'score', calculated_score)
    );
  END IF;

  RETURN QUERY SELECT p_attempt_id, final_status, submit_time, calculated_score, final_reason;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) TO service_role;

-- 4. Update request_live_quiz_reopening (strict one-time reason submission policy)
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
  existing_perm public.live_quiz_reopen_permissions%ROWTYPE;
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

  -- Lock attempt row to serialize concurrent submissions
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

  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
  END IF;

  IF coalesce(attempt_row.submission_reason, 'normal') <> 'fullscreen_exit' THEN
    RAISE EXCEPTION 'attempt_not_fullscreen_exit' USING ERRCODE = '55000';
  END IF;

  -- Strict One-Time Policy Enforcement:
  -- Reject if post-approval second exit occurred or attempt is permanently finalized
  IF coalesce(attempt_row.permanently_submitted, FALSE)
     OR coalesce(attempt_row.reopen_count, 0) >= 1
     OR coalesce(attempt_row.fullscreen_exit_count, 0) >= 2 THEN
    RAISE EXCEPTION 'one_time_reopen_already_used' USING ERRCODE = '55000';
  END IF;

  -- Reject if the student has already submitted a reason for this attempt
  IF coalesce(attempt_row.fullscreen_reason_submitted, FALSE) THEN
    RAISE EXCEPTION 'reason_already_submitted' USING ERRCODE = '23505';
  END IF;

  -- Check if ANY permission record already exists for this attempt
  SELECT * INTO existing_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
  ORDER BY perm.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF existing_perm.status = 'consumed' THEN
      RAISE EXCEPTION 'one_time_reopen_already_used' USING ERRCODE = '55000';
    ELSIF existing_perm.status = 'granted' THEN
      RAISE EXCEPTION 'reopen_already_granted' USING ERRCODE = '23505';
    ELSIF existing_perm.status = 'rejected' THEN
      RAISE EXCEPTION 'reopen_already_rejected' USING ERRCODE = '55000';
    ELSIF existing_perm.status = 'expired' THEN
      RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
    ELSE
      RAISE EXCEPTION 'reason_already_submitted' USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Calculate preserved remaining duration
  IF attempt_row.deadline_at IS NOT NULL AND attempt_row.submitted_at IS NOT NULL THEN
    remaining_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.deadline_at - attempt_row.submitted_at))::INTEGER);
  ELSE
    remaining_secs := GREATEST(0, (coalesce(quiz_row.attempt_duration_minutes, 30) * 60) -
      GREATEST(0, EXTRACT(EPOCH FROM (coalesce(attempt_row.submitted_at, now_time) - attempt_row.started_at))::INTEGER));
  END IF;

  IF quiz_row.scheduled_end_at IS NOT NULL THEN
    remaining_secs := LEAST(remaining_secs, GREATEST(0, EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time))::INTEGER));
  END IF;

  IF remaining_secs <= 0 THEN
    RAISE EXCEPTION 'attempt_has_no_remaining_time' USING ERRCODE = '22000';
  END IF;

  -- Permanently mark the one-time reason submission opportunity as consumed on this attempt
  UPDATE public.live_quiz_attempts
  SET fullscreen_reason_submitted = TRUE,
      fullscreen_reason_submitted_at = now_time,
      fullscreen_exit_count = GREATEST(coalesce(fullscreen_exit_count, 0), 1)
  WHERE id = p_attempt_id;

  -- Create the single pending admin review request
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
    college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, p_student_id, p_student_id, 'student', 'student_requested_reopen',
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

-- 5. Update set_live_quiz_reopen_decision to permanently enforce one-time reopen consumption
CREATE OR REPLACE FUNCTION public.set_live_quiz_reopen_decision(
  p_attempt_id UUID,
  p_admin_id UUID,
  p_target_status TEXT,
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

  IF lower(trim(p_target_status)) IN ('approved', 'granted') THEN
    target_db_status := 'granted';
  ELSIF lower(trim(p_target_status)) = 'rejected' THEN
    target_db_status := 'rejected';
  ELSIF lower(trim(p_target_status)) IN ('pending', 'requested') THEN
    target_db_status := 'requested';
  ELSE
    RAISE EXCEPTION 'invalid_target_status: must be approved, rejected, or pending' USING ERRCODE = '22023';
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

  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id AND m.college_id = quiz_row.college_id AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  is_quiz_ended := (quiz_row.status = 'completed') OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time);

  SELECT * INTO existing_perm
  FROM public.live_quiz_reopen_permissions AS perm
  WHERE perm.attempt_id = p_attempt_id
  ORDER BY perm.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    prev_status := existing_perm.status;
  END IF;

  -- Strictly block any further reopening, approval, or pending reset once the
  -- one-time reopening has been consumed or a second fullscreen exit occurred
  IF coalesce(attempt_row.reopen_count, 0) >= 1
     OR coalesce(attempt_row.fullscreen_exit_count, 0) >= 2
     OR (existing_perm.id IS NOT NULL AND existing_perm.status = 'consumed') THEN
    RAISE EXCEPTION 'one_time_reopen_already_used: The one-time fullscreen violation and reopening opportunity for this attempt has already been used.' USING ERRCODE = '55000';
  END IF;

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

  IF target_db_status = 'granted' THEN
    IF attempt_row.status <> 'submitted' THEN
      RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
    END IF;

    IF coalesce(attempt_row.submission_reason, '') <> 'fullscreen_exit' THEN
      RAISE EXCEPTION 'attempt_not_fullscreen_exit' USING ERRCODE = '55000';
    END IF;

    IF attempt_row.deadline_at IS NOT NULL AND attempt_row.submitted_at IS NOT NULL THEN
      remaining_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.deadline_at - attempt_row.submitted_at))::INTEGER);
    ELSE
      remaining_secs := GREATEST(0, (coalesce(quiz_row.attempt_duration_minutes, 30) * 60) -
        GREATEST(0, EXTRACT(EPOCH FROM (coalesce(attempt_row.submitted_at, now_time) - attempt_row.started_at))::INTEGER));
    END IF;

    IF quiz_row.scheduled_end_at IS NOT NULL THEN
      remaining_secs := LEAST(remaining_secs, GREATEST(0, EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time))::INTEGER));
    END IF;

    IF remaining_secs <= 0 THEN
      RAISE EXCEPTION 'QUIZ_DEADLINE_PASSED: The quiz has ended. No further attempts, reapprovals or extensions are permitted.' USING ERRCODE = '55000';
    END IF;

    -- Keep permanently_submitted FALSE until the student resumes or finishes,
    -- while NEVER resetting fullscreen_reason_submitted!
    UPDATE public.live_quiz_attempts
    SET permanently_submitted = FALSE
    WHERE id = attempt_row.id;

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
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'submitted',
          submitted_at = now_time,
          score = public.live_quiz_attempt_score(attempt_row.id),
          submission_reason = 'fullscreen_exit',
          permanently_submitted = TRUE
      WHERE id = attempt_row.id;
    ELSE
      UPDATE public.live_quiz_attempts
      SET permanently_submitted = TRUE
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
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'submitted',
          submitted_at = now_time,
          score = public.live_quiz_attempt_score(attempt_row.id),
          submission_reason = 'fullscreen_exit'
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

-- 6. Update reopen_live_quiz_attempt (consumes one-time reopening, preserves fullscreen_reason_submitted)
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

  -- Lock attempt row first to serialize concurrent reopen calls
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF coalesce(attempt_row.permanently_submitted, FALSE)
     OR coalesce(attempt_row.reopen_count, 0) >= 1
     OR coalesce(attempt_row.fullscreen_exit_count, 0) >= 2 THEN
    RAISE EXCEPTION 'reopen_permission_already_used' USING ERRCODE = '55000';
  END IF;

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

  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.id = perm_row.id;

    RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
  END IF;

  IF perm_row.preserved_remaining_seconds <= 0 THEN
    UPDATE public.live_quiz_reopen_permissions AS perm
    SET status = 'expired',
        updated_at = now_time
    WHERE perm.id = perm_row.id;

    RETURN QUERY SELECT attempt_row.id, 'expired'::TEXT, attempt_row.deadline_at, 0;
    RETURN;
  END IF;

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

  new_deadline := LEAST(
    now_time + (remaining_secs || ' seconds')::INTERVAL,
    quiz_row.scheduled_end_at
  );

  -- Atomically consume the one-time reopening permission
  UPDATE public.live_quiz_reopen_permissions AS perm
  SET status = 'consumed',
      consumed_at = now_time,
      updated_at = now_time
  WHERE perm.id = perm_row.id;

  INSERT INTO public.live_quiz_result_history (
    result_id, quiz_id, participant_id, attempt_id, version,
    submission_status, submission_reason, correct_answers, incorrect_answers,
    unanswered_questions, marks_obtained, total_marks, accuracy_percentage,
    time_taken_ms, submitted_at, recorded_at, change_reason
  )
  SELECT
    r.id, r.quiz_id, r.participant_id, r.attempt_id, r.version,
    r.submission_status, r.submission_reason, r.correct_answers, r.incorrect_answers,
    r.unanswered_questions, r.marks_obtained, r.total_marks, r.accuracy_percentage,
    r.time_taken_ms, r.submitted_at, now_time, 'reopened_after_fullscreen_exit'
  FROM public.live_quiz_results AS r
  WHERE r.attempt_id = attempt_row.id;

  UPDATE public.live_quiz_results AS res
  SET submission_status = 'in_progress',
      initial_submitted_at = coalesce(res.initial_submitted_at, res.submitted_at),
      initial_score = coalesce(res.initial_score, res.marks_obtained),
      initial_submission_reason = coalesce(res.initial_submission_reason, res.submission_reason),
      reopened_at = now_time,
      version = res.version + 1
  WHERE res.attempt_id = attempt_row.id;

  -- Reopen the SAME attempt while preserving fullscreen_exit_count & fullscreen_reason_submitted
  UPDATE public.live_quiz_attempts AS a
  SET status = 'in_progress',
      submitted_at = NULL,
      score = NULL,
      deadline_at = new_deadline,
      submission_reason = 'normal',
      reopen_count = coalesce(a.reopen_count, 0) + 1,
      permanently_submitted = FALSE
  WHERE a.id = attempt_row.id;

  INSERT INTO public.live_quiz_security_audit_logs (
    college_id, quiz_id, attempt_id, participant_id, student_id,
    actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, attempt_row.participant_id, p_user_id,
    p_user_id, 'student', 'student_reopened_attempt',
    jsonb_build_object(
      'permission_id', perm_row.id,
      'deadline_at', new_deadline,
      'preserved_remaining_seconds', remaining_secs,
      'reopen_count', coalesce(attempt_row.reopen_count, 0) + 1
    )
  );

  RETURN QUERY SELECT attempt_row.id, 'in_progress'::TEXT, new_deadline, remaining_secs;
END;
$$;

REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) TO authenticated, service_role;

-- 7. Update finalize_expired_live_quiz_attempts to also set permanently_submitted = TRUE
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
        submitted_at = LEAST(attempt.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt.id),
        permanently_submitted = TRUE
    WHERE attempt.quiz_id = quiz_row.id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at <= clock_timestamp();
    GET DIAGNOSTICS current_count = ROW_COUNT;
    finalized_count := finalized_count + current_count;

    IF quiz_row.status IN ('hosted', 'live')
       AND quiz_row.scheduled_end_at <= clock_timestamp()
       AND NOT EXISTS (
         SELECT 1 FROM public.live_quiz_attempts AS active_att
         WHERE active_att.quiz_id = quiz_row.id
           AND active_att.status = 'in_progress'
           AND active_att.deadline_at > clock_timestamp()
       ) THEN
      UPDATE public.live_quizzes
      SET status = 'completed', updated_at = clock_timestamp()
      WHERE id = quiz_row.id AND status IN ('hosted', 'live');
    END IF;
  END LOOP;

  RETURN finalized_count;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) TO service_role;
