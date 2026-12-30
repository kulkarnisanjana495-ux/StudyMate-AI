CREATE TABLE IF NOT EXISTS public.admin_accounts (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  department TEXT NOT NULL,
  college_id TEXT,
  college_name TEXT,
  secret_selected_at TIMESTAMPTZ,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  registration_source TEXT NOT NULL CHECK (registration_source IN ('legacy_membership', 'admin_signup')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT admin_accounts_failed_attempts_nonnegative CHECK (failed_attempts >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_email_lower_key
  ON public.admin_accounts (lower(email));
-- IDs are stored in trimmed uppercase form for new rows. Existing rows are not rewritten;
-- comparisons and uniqueness use lower(trim(id)) so legacy whitespace/case is normalized
-- for comparison only. Check both existing rows and precisely the candidates below that
-- the backfill will insert, using the same DISTINCT ON selection and ordering.
DO $$
DECLARE
  v_duplicates TEXT;
BEGIN
  WITH candidates AS (
    SELECT DISTINCT ON (u.id)
      u.id AS user_id,
      pg_catalog.upper(pg_catalog.btrim(m.admin_id)) AS admin_id
    FROM auth.users u
    JOIN public.live_quiz_admin_colleges m ON m.user_id = u.id
    WHERE u.email_confirmed_at IS NOT NULL
      AND m.status IN ('approved', 'pending')
      AND NULLIF(pg_catalog.btrim(m.admin_id), '') IS NOT NULL
      AND m.secret_code_hash ~ '^[0-9a-f]{64}$'
      AND m.secret_code_salt ~ '^[0-9a-f]{32}$'
      AND COALESCE(u.raw_app_meta_data ->> 'account_role', '') <> 'student'
      AND NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = u.id AND NULLIF(pg_catalog.btrim(p.usn), '') IS NOT NULL
      )
    ORDER BY u.id,
      (m.secret_code_hash IS NOT NULL AND m.secret_code_salt IS NOT NULL) DESC,
      m.created_at ASC, m.college_id ASC
  ), accounts_to_index AS (
    SELECT a.user_id, a.admin_id FROM public.admin_accounts a
    UNION ALL
    SELECT c.user_id, c.admin_id
    FROM candidates c
    WHERE NOT EXISTS (
      SELECT 1 FROM public.admin_accounts a WHERE a.user_id = c.user_id
    )
  )
  SELECT string_agg(format('%s (accounts=%s)', duplicate_id, account_count), '; ')
  INTO v_duplicates
  FROM (
    SELECT lower(btrim(admin_id)) AS duplicate_id, count(DISTINCT user_id) AS account_count
    FROM accounts_to_index
    GROUP BY lower(btrim(admin_id))
    HAVING count(DISTINCT user_id) > 1
  ) AS duplicate_admin_ids;

  IF v_duplicates IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot create unique admin ID index; resolve duplicate Admin IDs first: %', v_duplicates
      USING ERRCODE = '23505';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_admin_id_normalized_key
  ON public.admin_accounts (lower(btrim(admin_id)));

CREATE TABLE IF NOT EXISTS public.admin_account_secret_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.admin_accounts(user_id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('legacy_college', 'account')),
  source_college_id TEXT,
  secret_code_hash TEXT NOT NULL CHECK (secret_code_hash ~ '^[0-9a-f]{64}$'),
  secret_code_salt TEXT NOT NULL CHECK (secret_code_salt ~ '^[0-9a-f]{32}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  CONSTRAINT admin_account_credential_source CHECK (
    (source = 'legacy_college' AND source_college_id IS NOT NULL) OR
    (source = 'account' AND source_college_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_account_legacy_credential_key
  ON public.admin_account_secret_credentials (user_id, source_college_id)
  WHERE source = 'legacy_college';
CREATE UNIQUE INDEX IF NOT EXISTS admin_account_active_secret_key
  ON public.admin_account_secret_credentials (user_id)
  WHERE source = 'account' AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_account_secret_lookup_idx
  ON public.admin_account_secret_credentials (user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.admin_registration_intents (
  email TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  admin_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  department TEXT NOT NULL,
  college_id TEXT,
  college_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  CHECK (email = lower(email))
);

ALTER TABLE public.admin_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_account_secret_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_registration_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_accounts, public.admin_account_secret_credentials,
  public.admin_registration_intents FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_accounts, public.admin_account_secret_credentials,
  public.admin_registration_intents TO service_role;

-- Server-only registration intent creation. Existing Auth users cannot turn a student
-- account into an admin through editable user metadata or by requesting a second intent.
CREATE OR REPLACE FUNCTION public.begin_admin_account_registration(
  p_email TEXT,
  p_token_hash TEXT,
  p_admin_id TEXT,
  p_full_name TEXT,
  p_department TEXT,
  p_college_id TEXT,
  p_college_name TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT := pg_catalog.lower(pg_catalog.btrim(p_email));
  v_admin_id TEXT := pg_catalog.upper(pg_catalog.btrim(p_admin_id));
BEGIN
  IF p_token_hash IS NULL OR p_email IS NULL OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR p_token_hash !~ '^[0-9a-f]{64}$'
    OR p_admin_id IS NULL OR v_admin_id = ''
    OR p_full_name IS NULL OR pg_catalog.btrim(p_full_name) = ''
    OR p_department IS NULL OR pg_catalog.btrim(p_department) = ''
    OR p_expires_at <= pg_catalog.clock_timestamp()
    OR p_expires_at > pg_catalog.clock_timestamp() + INTERVAL '30 minutes' THEN
    RAISE EXCEPTION 'Invalid administrator registration intent' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users WHERE pg_catalog.lower(email) = v_email)
    OR EXISTS (SELECT 1 FROM public.admin_accounts WHERE pg_catalog.lower(email) = v_email)
    OR EXISTS (SELECT 1 FROM public.admin_accounts WHERE pg_catalog.lower(pg_catalog.btrim(admin_id)) = pg_catalog.lower(v_admin_id)) THEN
    RAISE EXCEPTION 'Email or Admin ID is already registered' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.admin_registration_intents (
    email, token_hash, admin_id, full_name, department,
    college_id, college_name, expires_at
  ) VALUES (
    v_email, p_token_hash, v_admin_id, pg_catalog.btrim(p_full_name), pg_catalog.btrim(p_department),
    NULLIF(pg_catalog.btrim(p_college_id), ''), NULLIF(pg_catalog.btrim(p_college_name), ''),
    p_expires_at
  )
  ON CONFLICT (email) DO UPDATE SET
    token_hash = EXCLUDED.token_hash,
    admin_id = EXCLUDED.admin_id,
    full_name = EXCLUDED.full_name,
    department = EXCLUDED.department,
    college_id = EXCLUDED.college_id,
    college_name = EXCLUDED.college_name,
    created_at = pg_catalog.clock_timestamp(),
    expires_at = EXCLUDED.expires_at,
    consumed_at = NULL
  WHERE admin_registration_intents.consumed_at IS NOT NULL
     OR admin_registration_intents.expires_at <= pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An administrator registration is already in progress for this email' USING ERRCODE = '23505';
  END IF;
END;
$$;

-- Consume a matching intent only after email confirmation. Account metadata comes from
-- this server-created row, never from raw_user_meta_data. Auth role promotion is atomic
-- with account creation and intent consumption.
CREATE OR REPLACE FUNCTION public.complete_admin_account_registration(
  p_user_id UUID,
  p_email TEXT,
  p_token_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT := pg_catalog.lower(pg_catalog.btrim(p_email));
  v_auth_email TEXT;
  v_confirmed_at TIMESTAMPTZ;
  v_intent public.admin_registration_intents%ROWTYPE;
  v_account public.admin_accounts%ROWTYPE;
BEGIN
  SELECT email, email_confirmed_at INTO v_auth_email, v_confirmed_at
  FROM auth.users WHERE id = p_user_id FOR UPDATE;
  IF v_auth_email IS NULL OR pg_catalog.lower(v_auth_email) <> v_email OR v_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'A verified matching Auth account is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_intent
  FROM public.admin_registration_intents
  WHERE email = v_email AND token_hash = p_token_hash
    AND consumed_at IS NULL AND expires_at > pg_catalog.clock_timestamp()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator registration intent is invalid or expired' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.admin_accounts (
    user_id, email, admin_id, full_name, department, college_id, college_name,
    registration_source
  ) VALUES (
    p_user_id, v_email, v_intent.admin_id, v_intent.full_name, v_intent.department,
    v_intent.college_id, v_intent.college_name, 'admin_signup'
  ) RETURNING * INTO v_account;

  UPDATE auth.users
  SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || pg_catalog.jsonb_build_object('account_role', 'admin', 'admin_portal_access', TRUE)
  WHERE id = p_user_id;

  UPDATE public.admin_registration_intents
  SET consumed_at = pg_catalog.clock_timestamp()
  WHERE email = v_email;

  RETURN pg_catalog.to_jsonb(v_account);
END;
$$;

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
  IF p_user_id IS NULL OR p_recovery_sent_at IS NULL
    OR p_secret_code_hash IS NULL OR p_secret_code_salt IS NULL
    OR p_secret_code_hash !~ '^[0-9a-f]{64}$'
    OR p_secret_code_salt !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Invalid admin account secret recovery parameters' USING ERRCODE = '22023';
  END IF;

  SELECT recovery_sent_at INTO v_latest_recovery_sent_at
  FROM auth.users WHERE id = p_user_id FOR UPDATE;
  IF v_latest_recovery_sent_at IS NULL OR v_latest_recovery_sent_at IS DISTINCT FROM p_recovery_sent_at THEN
    RETURN 0;
  END IF;

  SELECT secret_selected_at INTO v_selected_at
  FROM public.admin_accounts WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR (v_selected_at IS NOT NULL AND v_selected_at >= p_recovery_sent_at) THEN
    RETURN 0;
  END IF;

  UPDATE public.admin_account_secret_credentials
  SET revoked_at = v_now
  WHERE user_id = p_user_id AND revoked_at IS NULL;

  INSERT INTO public.admin_account_secret_credentials (
    user_id, source, source_college_id, secret_code_hash, secret_code_salt, created_at
  ) VALUES (p_user_id, 'account', NULL, p_secret_code_hash, p_secret_code_salt, v_now);

  UPDATE public.admin_accounts
  SET secret_selected_at = v_now, failed_attempts = 0,
      locked_until = NULL, updated_at = v_now
  WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  RETURN v_updated_rows;
END;
$$;

-- Account-wide dashboard secret-attempt transition. Lock the account row first, then
-- sample time and make the transition while retaining that lock. This serializes
-- failures, prevents lost increments, and starts a full lockout interval after the
-- threshold transition is actually ready to be written.
CREATE OR REPLACE FUNCTION public.record_admin_account_secret_attempt(
  p_user_id UUID,
  p_secret_valid BOOLEAN,
  p_max_attempts INTEGER,
  p_lockout_minutes INTEGER
)
RETURNS TABLE (
  processed BOOLEAN,
  is_locked BOOLEAN,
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
  v_failure_count INTEGER;
  v_lock_until TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_secret_valid IS NULL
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

  -- This timestamp is deliberately sampled only after SELECT FOR UPDATE has acquired
  -- the row lock (including any time spent waiting behind another attempt).
  v_now := pg_catalog.clock_timestamp();

  IF v_account.locked_until IS NOT NULL AND v_account.locked_until > v_now THEN
    RETURN QUERY SELECT FALSE, TRUE, v_account.failed_attempts, v_account.locked_until;
    RETURN;
  END IF;

  -- An expired lock starts a fresh failure window. This reset happens while the
  -- account row remains locked, before the current secret result is applied.
  IF v_account.locked_until IS NOT NULL AND v_account.locked_until <= v_now THEN
    v_account.failed_attempts := 0;
    v_account.locked_until := NULL;
  END IF;

  IF p_secret_valid THEN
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
    v_failure_count,
    v_lock_until;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_admin_account_registration(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_admin_account_registration(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_admin_account_secret_from_auth_recovery(UUID, TIMESTAMPTZ, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_admin_account_secret_attempt(UUID, BOOLEAN, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_admin_account_registration(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_admin_account_registration(UUID, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_admin_account_secret_from_auth_recovery(UUID, TIMESTAMPTZ, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.record_admin_account_secret_attempt(UUID, BOOLEAN, INTEGER, INTEGER)
  TO service_role;

-- Existing admins are identified by verified Auth identity plus a server-created
-- college-admin membership with a nonempty Admin ID. Editable user metadata is not
-- used as positive evidence. Known student accounts (server role or student USN)
-- are excluded. Membership rows and statuses are read only.
WITH candidates AS (
  SELECT DISTINCT ON (u.id)
    u.id,
    u.email,
    pg_catalog.upper(pg_catalog.btrim(m.admin_id)) AS admin_id,
    COALESCE(NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'full_name'), ''), 'Administrator') AS full_name,
    COALESCE(NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'department'), ''), 'SEC') AS department,
    m.college_id,
    NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'college_name'), '') AS college_name,
    COALESCE((SELECT pg_catalog.max(m2.secret_selected_at)
      FROM public.live_quiz_admin_colleges m2 WHERE m2.user_id = u.id), NULL) AS secret_selected_at,
    COALESCE((SELECT pg_catalog.max(m2.failed_attempts)
      FROM public.live_quiz_admin_colleges m2 WHERE m2.user_id = u.id), 0) AS failed_attempts,
    (SELECT pg_catalog.max(m2.locked_until)
      FROM public.live_quiz_admin_colleges m2 WHERE m2.user_id = u.id) AS locked_until
  FROM auth.users u
  JOIN public.live_quiz_admin_colleges m ON m.user_id = u.id
  WHERE u.email_confirmed_at IS NOT NULL
    AND m.status IN ('approved', 'pending')
    AND NULLIF(pg_catalog.btrim(m.admin_id), '') IS NOT NULL
    AND m.secret_code_hash ~ '^[0-9a-f]{64}$'
    AND m.secret_code_salt ~ '^[0-9a-f]{32}$'
    AND COALESCE(u.raw_app_meta_data ->> 'account_role', '') <> 'student'
    AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = u.id AND NULLIF(pg_catalog.btrim(p.usn), '') IS NOT NULL
    )
  ORDER BY u.id, (m.secret_code_hash IS NOT NULL AND m.secret_code_salt IS NOT NULL) DESC,
    m.created_at ASC, m.college_id ASC
)
INSERT INTO public.admin_accounts (
  user_id, email, admin_id, full_name, department, college_id, college_name,
  secret_selected_at, failed_attempts, locked_until, registration_source
)
SELECT id, email, admin_id, full_name, department, college_id, college_name,
  secret_selected_at, failed_attempts, locked_until, 'legacy_membership'
FROM candidates
ON CONFLICT (user_id) DO NOTHING;

-- Preserve every valid approved or pending college-specific secret credential.
-- Revoked membership credentials are deliberately excluded. This grants Dashboard
-- authentication only; it neither changes membership status nor grants quiz permissions.
INSERT INTO public.admin_account_secret_credentials (
  user_id, source, source_college_id, secret_code_hash, secret_code_salt,
  created_at, revoked_at
)
SELECT m.user_id, 'legacy_college', m.college_id, m.secret_code_hash,
  m.secret_code_salt, COALESCE(m.secret_selected_at, m.created_at), NULL
FROM public.live_quiz_admin_colleges m
JOIN public.admin_accounts a ON a.user_id = m.user_id
JOIN auth.users u ON u.id = m.user_id
WHERE a.registration_source = 'legacy_membership'
  AND u.email_confirmed_at IS NOT NULL
  AND m.admin_id IS NOT NULL AND pg_catalog.btrim(m.admin_id) <> ''
  AND m.status IN ('approved', 'pending')
  AND m.secret_code_hash ~ '^[0-9a-f]{64}$'
  AND m.secret_code_salt ~ '^[0-9a-f]{32}$'
  AND COALESCE(u.raw_app_meta_data ->> 'account_role', '') <> 'student'
  AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = u.id AND NULLIF(pg_catalog.btrim(p.usn), '') IS NOT NULL
  )
ON CONFLICT DO NOTHING;

-- Promote only accounts created by this vetted backfill. Existing student rows are untouched.
WITH eligible_legacy_candidates AS (
  SELECT DISTINCT ON (u.id)
    u.id,
    pg_catalog.upper(pg_catalog.btrim(m.admin_id)) AS admin_id
  FROM auth.users u
  JOIN public.live_quiz_admin_colleges m ON m.user_id = u.id
  WHERE u.email_confirmed_at IS NOT NULL
    AND m.status IN ('approved', 'pending')
    AND NULLIF(pg_catalog.btrim(m.admin_id), '') IS NOT NULL
    AND m.secret_code_hash ~ '^[0-9a-f]{64}$'
    AND m.secret_code_salt ~ '^[0-9a-f]{32}$'
    AND COALESCE(u.raw_app_meta_data ->> 'account_role', '') <> 'student'
    AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = u.id AND NULLIF(pg_catalog.btrim(p.usn), '') IS NOT NULL
    )
  ORDER BY u.id, (m.secret_code_hash IS NOT NULL AND m.secret_code_salt IS NOT NULL) DESC,
    m.created_at ASC, m.college_id ASC
)
UPDATE auth.users u
SET raw_app_meta_data = COALESCE(u.raw_app_meta_data, '{}'::jsonb)
  || jsonb_build_object('account_role', 'admin', 'admin_portal_access', TRUE)
FROM eligible_legacy_candidates c
JOIN public.admin_accounts a ON a.user_id = c.id
WHERE u.id = c.id
  AND a.registration_source = 'legacy_membership'
  AND lower(btrim(a.admin_id)) = lower(btrim(c.admin_id));
