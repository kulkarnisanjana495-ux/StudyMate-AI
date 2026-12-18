-- Forward-only Migration: Support Admin Extend Quiz Time Feature & Audit Trail
-- Migration Timestamp: 20261124160000
-- Description:
-- 1. Creates public.live_quiz_time_extensions table to track extensions and ensure idempotency
-- 2. Adds extend_live_quiz_time security definer routine for atomic deadline updates
-- 3. Atomically updates live_quizzes.scheduled_end_at, live_quizzes.attempt_duration_minutes, and active live_quiz_attempts.deadline_at

-- 1. Create table for time extensions audit trail
CREATE TABLE IF NOT EXISTS public.live_quiz_time_extensions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE RESTRICT,
  admin_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  previous_scheduled_end_at TIMESTAMPTZ NOT NULL,
  new_scheduled_end_at TIMESTAMPTZ NOT NULL,
  added_minutes INTEGER NOT NULL CHECK (added_minutes > 0 AND added_minutes <= 120),
  affected_attempt_count INTEGER NOT NULL DEFAULT 0,
  request_token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS live_quiz_time_extensions_quiz_id_idx
  ON public.live_quiz_time_extensions (quiz_id);

CREATE INDEX IF NOT EXISTS live_quiz_time_extensions_token_idx
  ON public.live_quiz_time_extensions (quiz_id, request_token)
  WHERE request_token IS NOT NULL;

ALTER TABLE public.live_quiz_time_extensions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_time_extensions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_time_extensions TO authenticated;
GRANT ALL ON public.live_quiz_time_extensions TO service_role;

DROP POLICY IF EXISTS "Authorized admins view quiz time extensions" ON public.live_quiz_time_extensions;
CREATE POLICY "Authorized admins view quiz time extensions"
  ON public.live_quiz_time_extensions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_admin_colleges AS m
      WHERE m.user_id = auth.uid()
        AND m.college_id = live_quiz_time_extensions.college_id
        AND m.status = 'approved'
    )
  );

-- 2. Security definer routine: extend_live_quiz_time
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
  v_new_duration := quiz_row.attempt_duration_minutes + p_added_minutes;

  -- Update live_quizzes
  UPDATE public.live_quizzes
  SET scheduled_end_at = v_new_deadline,
      attempt_duration_minutes = v_new_duration,
      updated_at = now_time
  WHERE public.live_quizzes.id = p_quiz_id;

  -- Update active in-progress attempts
  UPDATE public.live_quiz_attempts
  SET deadline_at = deadline_at + make_interval(mins => p_added_minutes),
      updated_at = now_time
  WHERE public.live_quiz_attempts.quiz_id = p_quiz_id
    AND public.live_quiz_attempts.status = 'in_progress';

  GET DIAGNOSTICS v_affected_count = ROW_COUNT;

  -- Record audit log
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
