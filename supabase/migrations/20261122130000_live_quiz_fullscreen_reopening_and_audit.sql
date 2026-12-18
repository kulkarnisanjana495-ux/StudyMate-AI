-- Migration: Live Quiz Arena one-time quiz reopening after fullscreen exit, result versioning, and security audit logging
-- 1. Create live_quiz_reopen_permissions table to enforce strictly one-time permission per attempt
-- 2. Create live_quiz_result_history table with RESTRICT foreign keys, minimal privileges, and immutable triggers
-- 3. Alter live_quiz_results to support versioning and in_progress status without data loss
-- 4. Create live_quiz_security_audit_logs table with RESTRICT foreign keys, minimal privileges, and immutable triggers
-- 5. Safe replacement strategy (DROP FUNCTION IF EXISTS before CREATE OR REPLACE) for all modified/new routines:
--    - approve_live_quiz_reopening(attempt_id, admin_id, reason)
--    - reject_live_quiz_reopening(attempt_id, admin_id, reason)
--    - reopen_live_quiz_attempt(attempt_id, student_id)
--    - record_live_quiz_attempt_result(attempt_id)
--    - submit_live_quiz_attempt(attempt_id, student_id, reason)
--    - on_live_quiz_attempt_finalized()
-- 6. RLS policies and minimal least-privilege grants (No contradictory GRANT ALL; strict REVOKE of UPDATE, DELETE, TRUNCATE)

-- 1. Table: live_quiz_reopen_permissions
CREATE TABLE IF NOT EXISTS public.live_quiz_reopen_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id UUID NOT NULL REFERENCES public.live_quiz_attempts(id) ON DELETE RESTRICT,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE RESTRICT,
  participant_id UUID NOT NULL REFERENCES public.live_quiz_participants(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE RESTRICT,
  granted_by_admin_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  admin_reason TEXT,
  status TEXT NOT NULL DEFAULT 'granted' CHECK (status IN ('granted', 'consumed', 'rejected', 'expired')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  consumed_at TIMESTAMPTZ,
  initial_submitted_at TIMESTAMPTZ NOT NULL,
  initial_score NUMERIC,
  initial_submission_reason TEXT NOT NULL DEFAULT 'fullscreen_exit',
  preserved_remaining_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT live_quiz_reopen_permissions_attempt_key UNIQUE (attempt_id)
);
CREATE INDEX IF NOT EXISTS live_quiz_reopen_permissions_quiz_idx
  ON public.live_quiz_reopen_permissions (quiz_id, status);
CREATE INDEX IF NOT EXISTS live_quiz_reopen_permissions_student_idx
  ON public.live_quiz_reopen_permissions (student_id, status);
CREATE INDEX IF NOT EXISTS live_quiz_reopen_permissions_college_idx
  ON public.live_quiz_reopen_permissions (college_id, created_at DESC);
ALTER TABLE public.live_quiz_reopen_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_reopen_permissions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.live_quiz_reopen_permissions TO service_role;
GRANT SELECT ON public.live_quiz_reopen_permissions TO authenticated;
REVOKE DELETE, TRUNCATE ON public.live_quiz_reopen_permissions FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS live_quiz_reopen_permissions_select ON public.live_quiz_reopen_permissions;
CREATE POLICY live_quiz_reopen_permissions_select ON public.live_quiz_reopen_permissions
  FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
    OR
    EXISTS (
      SELECT 1 FROM public.live_quiz_admin_colleges AS membership
      WHERE membership.user_id = auth.uid()
        AND membership.college_id = live_quiz_reopen_permissions.college_id
        AND membership.status = 'approved'
    )
  );
-- 2. Alter live_quiz_results to support versioning and in_progress status without deleting rows
ALTER TABLE public.live_quiz_results
  DROP CONSTRAINT IF EXISTS live_quiz_results_submission_status_check;
ALTER TABLE public.live_quiz_results
  ADD CONSTRAINT live_quiz_results_submission_status_check
  CHECK (submission_status IN ('submitted', 'timed_out', 'in_progress'));
ALTER TABLE public.live_quiz_results
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS initial_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS initial_score NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS initial_submission_reason TEXT,
  ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ;
-- 3. Table: live_quiz_result_history (Immutable audit history of all result states)
CREATE TABLE IF NOT EXISTS public.live_quiz_result_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id UUID NOT NULL REFERENCES public.live_quiz_results(id) ON DELETE RESTRICT,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE RESTRICT,
  participant_id UUID NOT NULL REFERENCES public.live_quiz_participants(id) ON DELETE RESTRICT,
  attempt_id UUID NOT NULL REFERENCES public.live_quiz_attempts(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1,
  submission_status TEXT NOT NULL,
  submission_reason TEXT NOT NULL,
  correct_answers INTEGER NOT NULL,
  incorrect_answers INTEGER NOT NULL,
  unanswered_questions INTEGER NOT NULL,
  marks_obtained NUMERIC(10, 2) NOT NULL,
  total_marks NUMERIC(10, 2) NOT NULL,
  accuracy_percentage NUMERIC(5, 2) NOT NULL,
  time_taken_ms INTEGER NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  change_reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS live_quiz_result_history_attempt_idx
  ON public.live_quiz_result_history (attempt_id, version);
CREATE INDEX IF NOT EXISTS live_quiz_result_history_participant_idx
  ON public.live_quiz_result_history (participant_id, version);
ALTER TABLE public.live_quiz_result_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_result_history FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.live_quiz_result_history TO service_role;
GRANT SELECT ON public.live_quiz_result_history TO authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.live_quiz_result_history FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS live_quiz_result_history_select ON public.live_quiz_result_history;
CREATE POLICY live_quiz_result_history_select ON public.live_quiz_result_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_participants AS p
      WHERE p.id = live_quiz_result_history.participant_id
        AND p.user_id = auth.uid()
    )
    OR
    EXISTS (
      SELECT 1 FROM public.live_quizzes AS q
      JOIN public.live_quiz_admin_colleges AS m ON m.college_id = q.college_id
      WHERE q.id = live_quiz_result_history.quiz_id
        AND m.user_id = auth.uid()
        AND m.status = 'approved'
    )
  );
-- Immutability Protection Triggers for live_quiz_result_history
CREATE OR REPLACE FUNCTION public.prevent_live_quiz_result_history_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Result history records are append-only. Modification, deletion, and truncation are strictly prohibited.'
    USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS trg_protect_live_quiz_result_history ON public.live_quiz_result_history;
CREATE TRIGGER trg_protect_live_quiz_result_history
  BEFORE UPDATE OR DELETE ON public.live_quiz_result_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_live_quiz_result_history_modification();
DROP TRIGGER IF EXISTS trg_protect_live_quiz_result_history_truncate ON public.live_quiz_result_history;
CREATE TRIGGER trg_protect_live_quiz_result_history_truncate
  BEFORE TRUNCATE ON public.live_quiz_result_history
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_live_quiz_result_history_modification();
-- 4. Table: live_quiz_security_audit_logs (Protected append-only log with RESTRICT constraints)
CREATE TABLE IF NOT EXISTS public.live_quiz_security_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE RESTRICT,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE RESTRICT,
  attempt_id UUID NOT NULL REFERENCES public.live_quiz_attempts(id) ON DELETE RESTRICT,
  participant_id UUID NOT NULL REFERENCES public.live_quiz_participants(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin', 'student', 'system')),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'fullscreen_exit',
    'auto_submitted',
    'admin_approved_reopening',
    'admin_rejected_reopening',
    'student_reopened',
    'session_completed',
    'session_timed_out'
  )),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS live_quiz_security_audit_logs_attempt_idx
  ON public.live_quiz_security_audit_logs (attempt_id, created_at ASC);
CREATE INDEX IF NOT EXISTS live_quiz_security_audit_logs_quiz_idx
  ON public.live_quiz_security_audit_logs (quiz_id, created_at DESC);
CREATE INDEX IF NOT EXISTS live_quiz_security_audit_logs_college_idx
  ON public.live_quiz_security_audit_logs (college_id, created_at DESC);
ALTER TABLE public.live_quiz_security_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_security_audit_logs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.live_quiz_security_audit_logs TO service_role;
GRANT SELECT ON public.live_quiz_security_audit_logs TO authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.live_quiz_security_audit_logs FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS live_quiz_security_audit_logs_select ON public.live_quiz_security_audit_logs;
CREATE POLICY live_quiz_security_audit_logs_select ON public.live_quiz_security_audit_logs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_admin_colleges AS membership
      WHERE membership.user_id = auth.uid()
        AND membership.college_id = live_quiz_security_audit_logs.college_id
        AND membership.status = 'approved'
    )
  );
-- Immutability Protection Triggers for live_quiz_security_audit_logs
CREATE OR REPLACE FUNCTION public.prevent_live_quiz_security_audit_log_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Security audit logs are append-only. Modification, deletion, and truncation are strictly prohibited.'
    USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS trg_protect_live_quiz_security_audit_logs ON public.live_quiz_security_audit_logs;
CREATE TRIGGER trg_protect_live_quiz_security_audit_logs
  BEFORE UPDATE OR DELETE ON public.live_quiz_security_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_live_quiz_security_audit_log_modification();
DROP TRIGGER IF EXISTS trg_protect_live_quiz_security_audit_logs_truncate ON public.live_quiz_security_audit_logs;
CREATE TRIGGER trg_protect_live_quiz_security_audit_logs_truncate
  BEFORE TRUNCATE ON public.live_quiz_security_audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_live_quiz_security_audit_log_modification();
-- 5. Safe function replacement: drop prior signatures before creation to prevent 42P13 return type conflicts
DROP FUNCTION IF EXISTS public.approve_live_quiz_reopening(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.reject_live_quiz_reopening(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.reopen_live_quiz_attempt(UUID, UUID);
DROP FUNCTION IF EXISTS public.record_live_quiz_attempt_result(UUID);
DROP FUNCTION IF EXISTS public.submit_live_quiz_attempt(UUID, UUID);
DROP FUNCTION IF EXISTS public.submit_live_quiz_attempt(UUID, UUID, TEXT);
-- 6. Security definer routine: approve_live_quiz_reopening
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
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  existing_perm public.live_quiz_reopen_permissions%ROWTYPE;
  remaining_secs INTEGER;
  new_perm_id UUID;
  now_time TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_attempt_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_approve_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- NULL-safe admin ownership and college authorization check
  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id AND m.college_id = quiz_row.college_id AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Attempt must have been submitted due to fullscreen exit
  IF attempt_row.status <> 'submitted' OR coalesce(attempt_row.submission_reason, '') <> 'fullscreen_exit' THEN
    RAISE EXCEPTION 'attempt_not_fullscreen_exit' USING ERRCODE = '55000';
  END IF;

  -- Calculate preserved remaining duration at the moment of fullscreen exit
  -- Pauses the timer: wall-clock review time does not reduce the student's remaining seconds
  IF attempt_row.deadline_at IS NOT NULL AND attempt_row.submitted_at IS NOT NULL THEN
    remaining_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.deadline_at - attempt_row.submitted_at))::INTEGER);
  ELSE
    remaining_secs := GREATEST(0, (coalesce(attempt_row.duration_minutes, quiz_row.duration_minutes, 30) * 60) - 
      GREATEST(0, EXTRACT(EPOCH FROM (coalesce(attempt_row.submitted_at, now_time) - attempt_row.started_at))::INTEGER));
  END IF;

  IF remaining_secs <= 0 THEN
    RAISE EXCEPTION 'attempt_has_no_remaining_time' USING ERRCODE = '22000';
  END IF;

  -- Only ONE reopening allowed per attempt
  SELECT * INTO existing_perm
  FROM public.live_quiz_reopen_permissions
  WHERE attempt_id = p_attempt_id;

  IF FOUND THEN
    RAISE EXCEPTION 'reopen_already_processed' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_found' USING ERRCODE = 'P0002';
  END IF;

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
    nullif(trim(p_reason), ''),
    'granted',
    now_time,
    coalesce(attempt_row.submitted_at, now_time),
    attempt_row.score,
    'fullscreen_exit',
    remaining_secs
  )
  RETURNING id INTO new_perm_id;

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
      'reason', nullif(trim(p_reason), ''),
      'remaining_seconds', remaining_secs,
      'deadline_at', attempt_row.deadline_at
    )
  );

  RETURN QUERY SELECT
    new_perm_id,
    attempt_row.id,
    quiz_row.id,
    participant_row.user_id,
    'granted'::TEXT,
    now_time,
    remaining_secs;
END;
$$;
REVOKE ALL ON FUNCTION public.approve_live_quiz_reopening(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_live_quiz_reopening(UUID, UUID, TEXT) TO service_role;
-- 7. Security definer routine: reject_live_quiz_reopening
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
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  existing_perm public.live_quiz_reopen_permissions%ROWTYPE;
  new_perm_id UUID;
  now_time TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_attempt_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_reject_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- NULL-safe admin ownership and college authorization check
  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id AND m.college_id = quiz_row.college_id AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Validate attempt was auto-submitted due to fullscreen exit
  IF attempt_row.status <> 'submitted' OR coalesce(attempt_row.submission_reason, '') <> 'fullscreen_exit' THEN
    RAISE EXCEPTION 'attempt_not_fullscreen_exit' USING ERRCODE = '55000';
  END IF;

  -- Check if already processed
  SELECT * INTO existing_perm
  FROM public.live_quiz_reopen_permissions
  WHERE attempt_id = p_attempt_id;

  IF FOUND THEN
    RAISE EXCEPTION 'reopen_already_processed' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_found' USING ERRCODE = 'P0002';
  END IF;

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
    initial_submission_reason
  )
  VALUES (
    attempt_row.id,
    quiz_row.id,
    participant_row.id,
    participant_row.user_id,
    quiz_row.college_id,
    p_admin_id,
    nullif(trim(p_reason), ''),
    'rejected',
    now_time,
    coalesce(attempt_row.submitted_at, now_time),
    attempt_row.score,
    'fullscreen_exit'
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
    participant_row.user_id,
    p_admin_id,
    'admin',
    'admin_rejected_reopening',
    jsonb_build_object('reason', nullif(trim(p_reason), ''))
  );

  RETURN QUERY SELECT new_perm_id, attempt_row.id, 'rejected'::TEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.reject_live_quiz_reopening(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_live_quiz_reopening(UUID, UUID, TEXT) TO service_role;
-- 8. Security definer routine: reopen_live_quiz_attempt (Transaction-Safe Expiry & Non-Destructive Results)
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

  -- Lock permission row
  SELECT * INTO perm_row
  FROM public.live_quiz_reopen_permissions
  WHERE attempt_id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reopen_permission_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF perm_row.student_id <> p_user_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  IF perm_row.status = 'consumed' THEN
    RAISE EXCEPTION 'reopen_permission_already_used' USING ERRCODE = '55000';
  END IF;

  IF perm_row.status = 'rejected' THEN
    RAISE EXCEPTION 'reopen_permission_rejected' USING ERRCODE = '55000';
  END IF;

  IF perm_row.status = 'expired' THEN
    RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
  END IF;

  IF perm_row.status <> 'granted' THEN
    RAISE EXCEPTION 'reopen_permission_not_valid' USING ERRCODE = '55000';
  END IF;

  -- Lock attempt row
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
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

  -- Transaction-safe check on preserved remaining duration
  IF perm_row.preserved_remaining_seconds <= 0 THEN
    UPDATE public.live_quiz_reopen_permissions
    SET status = 'expired',
        updated_at = now_time
    WHERE id = perm_row.id;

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
      NULL,
      'system',
      'session_timed_out',
      jsonb_build_object(
        'reason', 'reopening_attempted_with_no_remaining_time',
        'deadline_at', attempt_row.deadline_at,
        'attempted_at', now_time
      )
    );

    RETURN QUERY SELECT attempt_row.id, 'expired'::TEXT, attempt_row.deadline_at, 0;
    RETURN;
  END IF;

  -- Resume with EXACTLY the preserved remaining duration (paused during admin review)
  -- The original scheduled-end restriction does not silently reduce or truncate the preserved time
  remaining_secs := perm_row.preserved_remaining_seconds;
  new_deadline := now_time + (remaining_secs || ' seconds')::INTERVAL;

  -- Atomically consume permission
  UPDATE public.live_quiz_reopen_permissions
  SET status = 'consumed',
      consumed_at = now_time,
      updated_at = now_time
  WHERE id = perm_row.id;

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

  -- Transition live_quiz_results to in_progress (PRESERVING initial score & timestamps, NO DELETION)
  UPDATE public.live_quiz_results
  SET submission_status = 'in_progress',
      initial_submitted_at = coalesce(initial_submitted_at, submitted_at),
      initial_score = coalesce(initial_score, marks_obtained),
      initial_submission_reason = coalesce(initial_submission_reason, submission_reason),
      reopened_at = now_time,
      version = version + 1
  WHERE attempt_id = attempt_row.id;

  -- Restore attempt status to in_progress with new extended deadline and cleared submission details
  -- Crucial: on_live_quiz_attempt_finalized trigger condition explicitly evaluates to FALSE,
  -- so reopening does NOT trigger result finalization!
  UPDATE public.live_quiz_attempts
  SET status = 'in_progress',
      submitted_at = NULL,
      deadline_at = new_deadline,
      submission_reason = NULL
  WHERE id = attempt_row.id;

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
    'student_reopened',
    jsonb_build_object(
      'reopened_at', now_time,
      'remaining_seconds', remaining_secs,
      'deadline_at', new_deadline
    )
  );

  RETURN QUERY SELECT attempt_row.id, 'in_progress'::TEXT, new_deadline, remaining_secs;
END;
$$;
REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) TO service_role;
-- 9. Security definer routine: record_live_quiz_attempt_result (Result versioning & snapshot)
CREATE OR REPLACE FUNCTION public.record_live_quiz_attempt_result(p_attempt_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  eval_row RECORD;
  result_id UUID;
BEGIN
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF attempt_row.status = 'in_progress' OR attempt_row.submitted_at IS NULL THEN
    RAISE EXCEPTION 'attempt_in_progress' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO eval_row
  FROM public.live_quiz_attempt_evaluation(p_attempt_id);

  INSERT INTO public.live_quiz_results (
    quiz_id,
    participant_id,
    attempt_id,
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
    created_at,
    version,
    initial_submitted_at,
    initial_score,
    initial_submission_reason
  )
  VALUES (
    attempt_row.quiz_id,
    attempt_row.participant_id,
    attempt_row.id,
    attempt_row.status,
    coalesce(attempt_row.submission_reason, 'normal'),
    eval_row.correct_answers,
    eval_row.incorrect_answers,
    eval_row.unanswered_questions,
    eval_row.marks_obtained,
    eval_row.total_marks,
    eval_row.accuracy_percentage,
    eval_row.time_taken_ms,
    attempt_row.submitted_at,
    clock_timestamp(),
    1,
    attempt_row.submitted_at,
    eval_row.marks_obtained,
    coalesce(attempt_row.submission_reason, 'normal')
  )
  ON CONFLICT (participant_id) DO UPDATE
    SET submission_status = EXCLUDED.submission_status,
        submission_reason = EXCLUDED.submission_reason,
        correct_answers = EXCLUDED.correct_answers,
        incorrect_answers = EXCLUDED.incorrect_answers,
        unanswered_questions = EXCLUDED.unanswered_questions,
        marks_obtained = EXCLUDED.marks_obtained,
        total_marks = EXCLUDED.total_marks,
        accuracy_percentage = EXCLUDED.accuracy_percentage,
        time_taken_ms = EXCLUDED.time_taken_ms,
        submitted_at = EXCLUDED.submitted_at,
        version = public.live_quiz_results.version + 1
  RETURNING id INTO result_id;

  -- Record snapshot in live_quiz_result_history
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
    clock_timestamp(),
    CASE
      WHEN r.version > 1 THEN 'resumed_final_submission'
      ELSE 'initial_submission'
    END
  FROM public.live_quiz_results AS r
  WHERE r.id = result_id;

  RETURN result_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_live_quiz_attempt_result(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_live_quiz_attempt_result(UUID) TO service_role;
-- 10. Security definer routine: submit_live_quiz_attempt (Preserving all existing behavior + Audit logs)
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

  calculated_score := public.live_quiz_attempt_score(p_attempt_id);

  UPDATE public.live_quiz_attempts
  SET status = final_status,
      submitted_at = submit_time,
      score = calculated_score,
      submission_reason = final_reason
  WHERE id = p_attempt_id;

  -- Insert security notification and audit logs if fullscreen exit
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
    ON CONFLICT ON CONSTRAINT live_quiz_admin_notifications_attempt_event_key DO NOTHING;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, p_user_id, 'student', 'fullscreen_exit',
      jsonb_build_object('submitted_at', submit_time, 'score', calculated_score)
    );

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, NULL, 'system', 'auto_submitted',
      jsonb_build_object('submitted_at', submit_time, 'score', calculated_score, 'reason', 'fullscreen_exit')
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
-- 11. Security definer routine: on_live_quiz_attempt_finalized trigger routine
CREATE OR REPLACE FUNCTION public.on_live_quiz_attempt_finalized()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Strict guard: Only execute when transitioning from 'in_progress' (or NULL) into 'submitted' or 'timed_out'.
  -- Reopening sets status from 'submitted' to 'in_progress', which explicitly evaluates to FALSE and does NOT finalize!
  IF NEW.status IN ('submitted', 'timed_out')
     AND (OLD.status = 'in_progress' OR OLD.status IS NULL)
     AND NEW.submitted_at IS NOT NULL THEN
    PERFORM public.record_live_quiz_attempt_result(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_live_quiz_attempt_finalized ON public.live_quiz_attempts;
CREATE TRIGGER on_live_quiz_attempt_finalized
  AFTER UPDATE OF status, score ON public.live_quiz_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.on_live_quiz_attempt_finalized();
-- 12. Security definer routine: finalize_expired_live_quiz_attempts
-- Quiz lifecycle consistency: An in-progress attempt is only timed out when attempt.deadline_at has passed.
-- The quiz itself is only marked 'completed' when all in-progress attempts have finished.
DROP FUNCTION IF EXISTS public.finalize_expired_live_quiz_attempts(UUID);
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
    -- Only time out attempts that actually passed their authoritative attempt.deadline_at!
    UPDATE public.live_quiz_attempts AS attempt
    SET status = 'timed_out',
        submitted_at = LEAST(attempt.deadline_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt.id)
    WHERE attempt.quiz_id = quiz_row.id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at <= clock_timestamp();
    GET DIAGNOSTICS current_count = ROW_COUNT;
    finalized_count := finalized_count + current_count;

    -- Only mark quiz 'completed' if all in_progress attempts have finished!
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
