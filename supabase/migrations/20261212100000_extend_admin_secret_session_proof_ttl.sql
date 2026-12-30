-- Extend Admin secret session proof lifetime from a hard 10-minute cutoff to a
-- sliding 2-hour window bound to the active Supabase Auth session so Admins do
-- not lose verification while authoring or hosting quizzes.

CREATE OR REPLACE FUNCTION public.record_admin_secret_session_proof(
  p_user_id UUID,
  p_session_id UUID,
  p_credential_id UUID,
  p_candidate_hash TEXT
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.admin_accounts%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_stored_hash TEXT;
  v_expires_at TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL
    OR p_session_id IS NULL
    OR p_credential_id IS NULL
    OR p_candidate_hash IS NULL
    OR p_candidate_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid administrator session-proof parameters'
      USING ERRCODE = '22023';
  END IF;

  SELECT account.* INTO v_account
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator account was not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_account.locked_until IS NOT NULL
    AND v_account.locked_until > v_now THEN
    RAISE EXCEPTION 'Administrator account is locked'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.sessions AS session
    WHERE session.id = p_session_id
      AND session.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Authenticated session is no longer active'
      USING ERRCODE = '42501';
  END IF;

  SELECT credential.secret_code_hash INTO v_stored_hash
  FROM public.admin_account_secret_credentials AS credential
  WHERE credential.id = p_credential_id
    AND credential.user_id = p_user_id
    AND credential.revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_stored_hash IS DISTINCT FROM p_candidate_hash THEN
    RAISE EXCEPTION 'Matched administrator credential is no longer active'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.admin_auth_session_proofs AS existing (
    session_id, user_id, verified_at, expires_at, revoked_at
  )
  VALUES (
    p_session_id, p_user_id, v_now,
    v_now + INTERVAL '2 hours', NULL
  )
  ON CONFLICT (session_id) DO UPDATE
  SET verified_at = EXCLUDED.verified_at,
      expires_at = EXCLUDED.expires_at,
      revoked_at = NULL
  WHERE existing.user_id = EXCLUDED.user_id
  RETURNING expires_at INTO v_expires_at;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator session proof could not be issued'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_valid_admin_secret_session_proof(
  p_user_id UUID,
  p_session_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.admin_accounts%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_proof_session_id UUID;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT account.* INTO v_account
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_account.locked_until IS NOT NULL
    AND v_account.locked_until > v_now THEN
    RETURN FALSE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.sessions AS session
    WHERE session.id = p_session_id
      AND session.user_id = p_user_id
  ) THEN
    RETURN FALSE;
  END IF;

  UPDATE public.admin_auth_session_proofs AS proof
  SET expires_at = v_now + INTERVAL '2 hours'
  WHERE proof.session_id = p_session_id
    AND proof.user_id = p_user_id
    AND proof.revoked_at IS NULL
    AND proof.expires_at > v_now
  RETURNING proof.session_id INTO v_proof_session_id;

  RETURN v_proof_session_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_admin_secret_session_proof(
  UUID, UUID, UUID, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_admin_secret_session_proof(
  UUID, UUID, UUID, TEXT
) TO service_role;

REVOKE ALL ON FUNCTION public.has_valid_admin_secret_session_proof(
  UUID, UUID
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_valid_admin_secret_session_proof(
  UUID, UUID
) TO service_role;