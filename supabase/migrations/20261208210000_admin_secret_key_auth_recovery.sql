CREATE OR REPLACE FUNCTION public.reset_admin_secret_key_from_auth_recovery(
  p_user_id UUID,
  p_recovery_sent_at TIMESTAMPTZ,
  p_secret_code_hash TEXT,
  p_secret_code_salt TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_latest_recovery_sent_at TIMESTAMPTZ;
  v_locked_rows INTEGER := 0;
  v_updated_rows INTEGER := 0;
  v_event_at TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_user_id IS NULL
    OR p_recovery_sent_at IS NULL
    OR p_secret_code_hash IS NULL
    OR p_secret_code_salt IS NULL
    OR p_secret_code_hash !~ '^[0-9a-f]{64}$'
    OR p_secret_code_salt !~ '^[0-9a-f]{32}$'
  THEN
    RAISE EXCEPTION 'Invalid secret-key recovery parameters'
      USING ERRCODE = '22023';
  END IF;

  SELECT recovery_sent_at
  INTO v_latest_recovery_sent_at
  FROM auth.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF v_latest_recovery_sent_at IS NULL
    OR v_latest_recovery_sent_at IS DISTINCT FROM p_recovery_sent_at
  THEN
    RETURN 0;
  END IF;

  PERFORM 1
  FROM public.live_quiz_admin_colleges
  WHERE user_id = p_user_id AND status = 'approved'
  ORDER BY college_id
  FOR UPDATE;
  GET DIAGNOSTICS v_locked_rows = ROW_COUNT;

  IF v_locked_rows = 0 THEN
    RETURN 0;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges
    WHERE user_id = p_user_id
      AND status = 'approved'
      AND secret_selected_at >= p_recovery_sent_at
  ) THEN
    RETURN 0;
  END IF;

  UPDATE public.live_quiz_admin_colleges
  SET secret_code_hash = p_secret_code_hash,
      secret_code_salt = p_secret_code_salt,
      secret_setup_completed = TRUE,
      secret_selected_at = v_event_at
  WHERE user_id = p_user_id AND status = 'approved';
  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

  INSERT INTO public.college_admin_login_attempts (
    user_id,
    college_id,
    attempted_at,
    success,
    failure_reason
  )
  SELECT
    user_id,
    college_id,
    v_event_at,
    TRUE,
    'Admin secret key reset through Supabase Auth recovery'
  FROM public.live_quiz_admin_colleges
  WHERE user_id = p_user_id AND status = 'approved';

  RETURN v_updated_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_admin_secret_key_from_auth_recovery(UUID, TIMESTAMPTZ, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_admin_secret_key_from_auth_recovery(UUID, TIMESTAMPTZ, TEXT, TEXT)
  TO service_role;
