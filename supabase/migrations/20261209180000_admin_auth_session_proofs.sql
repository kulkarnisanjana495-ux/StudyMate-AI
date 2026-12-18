-- Keep Dashboard secret verification bound to the verified Supabase Auth session.
-- This migration is additive and must be applied after admin credential lifecycle
-- locking (20261209170000).
CREATE TABLE public.admin_auth_session_proofs (
  session_id UUID PRIMARY KEY,
  user_id UUID NOT NULL
    REFERENCES public.admin_accounts(user_id) ON DELETE CASCADE,
  verified_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT admin_auth_session_proof_expiry
    CHECK (expires_at > verified_at)
);

CREATE INDEX admin_auth_session_proofs_user_expiry_idx
  ON public.admin_auth_session_proofs (user_id, expires_at);

ALTER TABLE public.admin_auth_session_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_auth_session_proofs
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_auth_session_proofs TO service_role;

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

  -- Recheck the exact matched credential after the account lock. Recovery and
  -- membership revocation use the same account-before-credential lock order.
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
    v_now + INTERVAL '10 minutes', NULL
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

  SELECT proof.session_id INTO v_proof_session_id
  FROM public.admin_auth_session_proofs AS proof
  WHERE proof.session_id = p_session_id
    AND proof.user_id = p_user_id
    AND proof.revoked_at IS NULL
    AND proof.expires_at > v_now
  FOR UPDATE;

  RETURN FOUND;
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

-- Preserve this legacy RPC's signature, service-role permissions, behavior, and
-- integer return value (the number of approved college memberships updated).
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
    OR p_secret_code_salt !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Invalid secret-key recovery parameters'
      USING ERRCODE = '22023';
  END IF;

  SELECT auth_user.recovery_sent_at INTO v_latest_recovery_sent_at
  FROM auth.users AS auth_user
  WHERE auth_user.id = p_user_id
  FOR UPDATE;
  IF v_latest_recovery_sent_at IS NULL
    OR v_latest_recovery_sent_at IS DISTINCT FROM p_recovery_sent_at THEN
    RETURN 0;
  END IF;

  -- A dashboard proof operation locks account before credential/proof rows.
  -- Acquiring this lock after auth.users serializes recovery with proof issuance.
  PERFORM account.user_id
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;

  PERFORM membership.college_id
  FROM public.live_quiz_admin_colleges AS membership
  WHERE membership.user_id = p_user_id
    AND membership.status = 'approved'
  ORDER BY membership.college_id
  FOR UPDATE;
  GET DIAGNOSTICS v_locked_rows = ROW_COUNT;
  IF v_locked_rows = 0 THEN
    RETURN 0;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.status = 'approved'
      AND membership.secret_selected_at >= p_recovery_sent_at
  ) THEN
    RETURN 0;
  END IF;

  UPDATE public.live_quiz_admin_colleges AS membership
  SET secret_code_hash = p_secret_code_hash,
      secret_code_salt = p_secret_code_salt,
      secret_setup_completed = TRUE,
      secret_selected_at = v_event_at
  WHERE membership.user_id = p_user_id
    AND membership.status = 'approved';
  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

  INSERT INTO public.college_admin_login_attempts (
    user_id, college_id, attempted_at, success, failure_reason
  )
  SELECT membership.user_id,
         membership.college_id,
         v_event_at,
         TRUE,
         'Admin secret key reset through Supabase Auth recovery'
  FROM public.live_quiz_admin_colleges AS membership
  WHERE membership.user_id = p_user_id
    AND membership.status = 'approved';

  UPDATE public.admin_auth_session_proofs AS proof
  SET revoked_at = v_event_at
  WHERE proof.user_id = p_user_id
    AND proof.revoked_at IS NULL;

  RETURN v_updated_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_admin_secret_key_from_auth_recovery(
  UUID, TIMESTAMPTZ, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_admin_secret_key_from_auth_recovery(
  UUID, TIMESTAMPTZ, TEXT, TEXT
) TO service_role;

-- Preserve the Dashboard recovery RPC's signature, permissions, credential
-- replacement behavior, and integer return value (0 or 1 account row updated).
CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery(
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
  v_selected_at TIMESTAMPTZ;
  v_updated_rows INTEGER := 0;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_user_id IS NULL
    OR p_recovery_sent_at IS NULL
    OR p_secret_code_hash IS NULL
    OR p_secret_code_salt IS NULL
    OR p_secret_code_hash !~ '^[0-9a-f]{64}$'
    OR p_secret_code_salt !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Invalid admin account secret recovery parameters'
      USING ERRCODE = '22023';
  END IF;

  SELECT auth_user.recovery_sent_at INTO v_latest_recovery_sent_at
  FROM auth.users AS auth_user
  WHERE auth_user.id = p_user_id
  FOR UPDATE;
  IF v_latest_recovery_sent_at IS NULL
    OR v_latest_recovery_sent_at IS DISTINCT FROM p_recovery_sent_at THEN
    RETURN 0;
  END IF;

  SELECT account.secret_selected_at INTO v_selected_at
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND
    OR (v_selected_at IS NOT NULL AND v_selected_at >= p_recovery_sent_at) THEN
    RETURN 0;
  END IF;

  UPDATE public.admin_account_secret_credentials AS credential
  SET revoked_at = v_now
  WHERE credential.user_id = p_user_id
    AND credential.revoked_at IS NULL;

  INSERT INTO public.admin_account_secret_credentials (
    user_id, source, source_college_id,
    secret_code_hash, secret_code_salt, created_at
  )
  VALUES (
    p_user_id, 'account', NULL,
    p_secret_code_hash, p_secret_code_salt, v_now
  );

  UPDATE public.admin_accounts AS account
  SET secret_selected_at = v_now,
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = v_now
  WHERE account.user_id = p_user_id;
  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

  UPDATE public.admin_auth_session_proofs AS proof
  SET revoked_at = v_now
  WHERE proof.user_id = p_user_id
    AND proof.revoked_at IS NULL;

  RETURN v_updated_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_admin_account_secret_from_auth_recovery(
  UUID, TIMESTAMPTZ, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_admin_account_secret_from_auth_recovery(
  UUID, TIMESTAMPTZ, TEXT, TEXT
) TO service_role;
