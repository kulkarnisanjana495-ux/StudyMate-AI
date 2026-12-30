-- Serialize Dashboard credential verification, recovery, and college revocation on
-- the admin_accounts row. The verifier receives a credential ID and candidate hash,
-- then confirms that exact credential is still active after obtaining the row lock.
CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt(
  p_user_id UUID,
  p_credential_id UUID,
  p_candidate_hash TEXT,
  p_max_attempts INTEGER,
  p_lockout_minutes INTEGER
)
RETURNS TABLE (
  processed BOOLEAN,
  is_locked BOOLEAN,
  credential_valid BOOLEAN,
  failure_count INTEGER,
  lock_until TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.admin_accounts%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_stored_hash TEXT;
  v_credential_valid BOOLEAN := FALSE;
  v_failure_count INTEGER;
  v_lock_until TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL
    OR ((p_credential_id IS NULL) <> (p_candidate_hash IS NULL))
    OR (p_candidate_hash IS NOT NULL AND p_candidate_hash !~ '^[0-9a-f]{64}$')
    OR p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 100
    OR p_lockout_minutes IS NULL OR p_lockout_minutes < 1 OR p_lockout_minutes > 1440 THEN
    RAISE EXCEPTION 'Invalid administrator secret-attempt parameters' USING ERRCODE = '22023';
  END IF;

  SELECT account.* INTO v_account
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator account was not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_account.locked_until IS NOT NULL AND v_account.locked_until > v_now THEN
    RETURN QUERY SELECT FALSE, TRUE, FALSE, v_account.failed_attempts, v_account.locked_until;
    RETURN;
  END IF;

  IF v_account.locked_until IS NOT NULL AND v_account.locked_until <= v_now THEN
    v_account.failed_attempts := 0;
    v_account.locked_until := NULL;
  END IF;

  -- The credential row is read and locked only after the account row. Recovery and
  -- LQA revocation use this same account-then-credential lock order.
  IF p_credential_id IS NOT NULL THEN
    SELECT credential.secret_code_hash INTO v_stored_hash
    FROM public.admin_account_secret_credentials AS credential
    WHERE credential.id = p_credential_id
      AND credential.user_id = p_user_id
      AND credential.revoked_at IS NULL
    FOR UPDATE;
    v_credential_valid := FOUND AND v_stored_hash = p_candidate_hash;
  END IF;

  IF v_credential_valid THEN
    v_failure_count := 0;
    v_lock_until := NULL;
  ELSE
    v_failure_count := v_account.failed_attempts + 1;
    IF v_failure_count >= p_max_attempts THEN
      v_lock_until := v_now + pg_catalog.make_interval(mins => p_lockout_minutes);
    ELSE
      v_lock_until := NULL;
    END IF;
  END IF;

  UPDATE public.admin_accounts AS account
  SET failed_attempts = v_failure_count,
      locked_until = v_lock_until,
      updated_at = v_now
  WHERE account.user_id = p_user_id
  RETURNING account.failed_attempts, account.locked_until
  INTO v_failure_count, v_lock_until;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator account was not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY SELECT TRUE,
    (v_lock_until IS NOT NULL AND v_lock_until > v_now),
    v_credential_valid,
    v_failure_count,
    v_lock_until;
END;
$$;

-- Revoke the LQA membership and only its copied Dashboard credential in one
-- transaction. Lock order is account -> membership -> copied credential.
CREATE OR REPLACE FUNCTION public.revoke_live_quiz_admin_membership(
  p_user_id UUID,
  p_college_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_locked_user_id UUID;
  v_status TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_college_id IS NULL OR pg_catalog.btrim(p_college_id) = '' THEN
    RAISE EXCEPTION 'Invalid administrator membership revocation parameters' USING ERRCODE = '22023';
  END IF;

  SELECT account.user_id INTO v_locked_user_id
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR UPDATE;

  SELECT membership.status INTO v_status
  FROM public.live_quiz_admin_colleges AS membership
  WHERE membership.user_id = p_user_id AND membership.college_id = p_college_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator college membership was not found' USING ERRCODE = 'P0002';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_status <> 'revoked' THEN
    UPDATE public.live_quiz_admin_colleges AS membership
    SET status = 'revoked', secret_code_hash = NULL, secret_code_salt = NULL,
        failed_attempts = 0, locked_until = NULL
    WHERE membership.user_id = p_user_id AND membership.college_id = p_college_id;
  END IF;

  -- Always repair a potentially stale copied credential, including when this
  -- membership was revoked before this lifecycle migration was introduced.
  UPDATE public.admin_account_secret_credentials AS credential
  SET revoked_at = v_now
  WHERE credential.user_id = p_user_id
    AND credential.source = 'legacy_college'
    AND credential.source_college_id = p_college_id
    AND credential.revoked_at IS NULL;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_admin_account_secret_attempt(UUID, UUID, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_account_secret_attempt(UUID, UUID, TEXT, INTEGER, INTEGER)
  TO service_role;
REVOKE ALL ON FUNCTION public.revoke_live_quiz_admin_membership(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_live_quiz_admin_membership(UUID, TEXT)
  TO service_role;
