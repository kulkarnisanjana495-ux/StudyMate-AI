CREATE OR REPLACE FUNCTION public.register_live_quiz_admin_membership(
  p_user_id UUID,
  p_college_id TEXT,
  p_admin_id TEXT,
  p_invited_by UUID DEFAULT NULL,
  p_invitation_id UUID DEFAULT NULL,
  p_force_approved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT;
  v_email_confirmed_at TIMESTAMPTZ;
  v_account_role TEXT;
  v_account public.admin_accounts%ROWTYPE;
  v_college public.colleges%ROWTYPE;
  v_invitation public.college_admin_invitations%ROWTYPE;
  v_membership public.live_quiz_admin_colleges%ROWTYPE;
  v_invited_by UUID;
  v_initial_status TEXT;
BEGIN
  IF p_user_id IS NULL OR NULLIF(pg_catalog.btrim(p_college_id), '') IS NULL
    OR NULLIF(pg_catalog.btrim(p_admin_id), '') IS NULL THEN
    RAISE EXCEPTION 'A verified administrator, registered college, and Admin ID are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT u.email, u.email_confirmed_at, u.raw_app_meta_data ->> 'account_role'
  INTO v_email, v_email_confirmed_at, v_account_role
  FROM auth.users AS u
  WHERE u.id = p_user_id
  FOR SHARE;
  IF v_email IS NULL OR v_email_confirmed_at IS NULL OR v_account_role <> 'admin' THEN
    RAISE EXCEPTION 'A verified Admin account is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_college
  FROM public.colleges AS college
  WHERE college.id = p_college_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The registered college could not be found' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_account
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR SHARE;
  IF FOUND AND v_account.registration_source = 'admin_signup' THEN
    IF v_account.secret_selected_at IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM public.admin_account_secret_credentials AS credential
        WHERE credential.user_id = p_user_id
          AND credential.source = 'account'
          AND credential.source_college_id IS NULL
          AND credential.revoked_at IS NULL
      )
      OR v_account.college_id IS NULL
      OR v_account.college_id <> p_college_id
      OR (NULLIF(pg_catalog.btrim(v_account.college_name), '') IS NOT NULL
        AND pg_catalog.lower(pg_catalog.btrim(v_account.college_name)) <> pg_catalog.lower(pg_catalog.btrim(v_college.name))) THEN
      RAISE EXCEPTION 'Verified Admin Signup, selected secret, and registered college are required before membership provisioning'
        USING ERRCODE = '42501';
    END IF;
  ELSIF FOUND AND v_account.college_id IS NOT NULL AND v_account.college_id <> p_college_id THEN
    RAISE EXCEPTION 'The college does not match the registered Admin account' USING ERRCODE = '42501';
  END IF;

  -- Take locks in the same order for every registration: normalized Admin ID,
  -- then college. The college lock is shared with approval to serialize state changes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('live-quiz-admin-id:' || pg_catalog.lower(pg_catalog.btrim(p_admin_id)), 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('live-quiz-first-admin:' || p_college_id, 0)
  );

  SELECT * INTO v_membership
  FROM public.live_quiz_admin_colleges AS membership
  WHERE membership.user_id = p_user_id AND membership.college_id = p_college_id
  FOR UPDATE;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'user_id', v_membership.user_id,
      'college_id', v_membership.college_id,
      'status', v_membership.status,
      'created', FALSE
    );
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id <> p_user_id
      AND pg_catalog.lower(pg_catalog.btrim(membership.admin_id)) = pg_catalog.lower(pg_catalog.btrim(p_admin_id))
  ) OR EXISTS (
    SELECT 1
    FROM public.admin_accounts AS account
    WHERE account.user_id <> p_user_id
      AND pg_catalog.lower(pg_catalog.btrim(account.admin_id)) = pg_catalog.lower(pg_catalog.btrim(p_admin_id))
  ) THEN
    RAISE EXCEPTION 'Admin ID is already registered' USING ERRCODE = '23505';
  END IF;

  IF p_invitation_id IS NOT NULL THEN
    SELECT * INTO v_invitation
    FROM public.college_admin_invitations AS invitation
    WHERE invitation.id = p_invitation_id
    FOR UPDATE;
    IF NOT FOUND OR v_invitation.college_id <> p_college_id
      OR pg_catalog.lower(pg_catalog.btrim(v_invitation.email)) <> pg_catalog.lower(pg_catalog.btrim(v_email))
      OR v_invitation.status <> 'pending'
      OR v_invitation.used_at IS NOT NULL
      OR v_invitation.expires_at <= pg_catalog.clock_timestamp() THEN
      RAISE EXCEPTION 'The administrator invitation is no longer valid' USING ERRCODE = '42501';
    END IF;
    v_invited_by := v_invitation.invited_by;
    UPDATE public.college_admin_invitations AS invitation
    SET status = 'used', used_at = pg_catalog.clock_timestamp(), used_by = p_user_id
    WHERE invitation.id = p_invitation_id;
  ELSIF p_invited_by IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation metadata must come from a registered invitation' USING ERRCODE = '22023';
  END IF;

  -- p_force_approved stays in the signature for existing RPC callers, but
  -- registration only creates pending requests. Approval must use the separately
  -- authorized, college-locked approval RPC.
  v_initial_status := 'pending';

  INSERT INTO public.live_quiz_admin_colleges (
    user_id, college_id, admin_id, status, invited_by, invited_at
  ) VALUES (
    p_user_id, p_college_id, pg_catalog.upper(pg_catalog.btrim(p_admin_id)),
    v_initial_status, v_invited_by, pg_catalog.clock_timestamp()
  )
  RETURNING * INTO v_membership;

  RETURN pg_catalog.jsonb_build_object(
    'user_id', v_membership.user_id,
    'college_id', v_membership.college_id,
    'status', v_membership.status,
    'created', TRUE
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_live_quiz_admin_membership_atomic(
  p_user_id UUID,
  p_college_id TEXT,
  p_approved_by UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_email_confirmed_at TIMESTAMPTZ;
  v_target_email_confirmed_at TIMESTAMPTZ;
  v_target_role TEXT;
  v_account public.admin_accounts%ROWTYPE;
  v_membership public.live_quiz_admin_colleges%ROWTYPE;
  v_college public.colleges%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_approved_by IS NULL OR NULLIF(pg_catalog.btrim(p_college_id), '') IS NULL THEN
    RAISE EXCEPTION 'A target Admin, college, and approving Admin are required' USING ERRCODE = '22023';
  END IF;

  -- The Edge Function uses the service role, so the approving identity must be
  -- independently validated here before it is recorded in approval metadata.
  SELECT u.email_confirmed_at, u.raw_app_meta_data ->> 'account_role'
  INTO v_caller_email_confirmed_at, v_caller_role
  FROM auth.users AS u
  WHERE u.id = p_approved_by
  FOR SHARE;
  IF v_caller_email_confirmed_at IS NULL OR v_caller_role IS DISTINCT FROM 'admin'
    OR NOT EXISTS (
      SELECT 1 FROM public.live_quiz_admin_colleges AS caller_membership
      WHERE caller_membership.user_id = p_approved_by
        AND caller_membership.college_id = p_college_id
        AND caller_membership.status = 'approved'
    ) THEN
    RAISE EXCEPTION 'An approved college administrator is required' USING ERRCODE = '42501';
  END IF;

  -- Share the registration RPC's college lock so approval and first-Admin
  -- selection cannot race each other.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('live-quiz-first-admin:' || p_college_id, 0)
  );

  SELECT * INTO v_college
  FROM public.colleges AS college
  WHERE college.id = p_college_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The registered college could not be found' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_membership
  FROM public.live_quiz_admin_colleges AS membership
  WHERE membership.user_id = p_user_id AND membership.college_id = p_college_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('status', 'missing', 'updated', FALSE);
  END IF;
  IF v_membership.status = 'revoked' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'revoked', 'updated', FALSE);
  END IF;
  IF v_membership.status = 'approved' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'already_approved', 'updated', FALSE);
  END IF;
  IF v_membership.status <> 'pending' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'changed', 'updated', FALSE);
  END IF;

  SELECT u.email_confirmed_at, u.raw_app_meta_data ->> 'account_role'
  INTO v_target_email_confirmed_at, v_target_role
  FROM auth.users AS u
  WHERE u.id = p_user_id
  FOR SHARE;
  IF NOT FOUND OR v_target_email_confirmed_at IS NULL
    OR v_target_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'A verified Admin Auth account is required for membership approval' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_account
  FROM public.admin_accounts AS account
  WHERE account.user_id = p_user_id
  FOR SHARE;
  IF FOUND AND v_account.registration_source = 'admin_signup' THEN
    IF v_target_email_confirmed_at IS NULL OR v_target_role <> 'admin'
      OR v_account.secret_selected_at IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM public.admin_account_secret_credentials AS credential
        WHERE credential.user_id = p_user_id
          AND credential.source = 'account'
          AND credential.source_college_id IS NULL
          AND credential.revoked_at IS NULL
      )
      OR v_account.college_id IS DISTINCT FROM p_college_id
      OR (NULLIF(pg_catalog.btrim(v_account.college_name), '') IS NOT NULL
        AND pg_catalog.lower(pg_catalog.btrim(v_account.college_name)) <> pg_catalog.lower(pg_catalog.btrim(v_college.name))) THEN
      RAISE EXCEPTION 'Verified Admin Signup, selected secret, and registered college are required' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.live_quiz_admin_colleges AS membership
  SET status = 'approved', approved_by = p_approved_by, approved_at = pg_catalog.clock_timestamp()
  WHERE membership.user_id = p_user_id
    AND membership.college_id = p_college_id
    AND membership.status = 'pending'
  RETURNING * INTO v_membership;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('status', 'changed', 'updated', FALSE);
  END IF;
  RETURN pg_catalog.jsonb_build_object('status', 'approved', 'updated', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.register_live_quiz_admin_membership(UUID, TEXT, TEXT, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_live_quiz_admin_membership(UUID, TEXT, TEXT, UUID, UUID, BOOLEAN)
  TO service_role;

REVOKE ALL ON FUNCTION public.approve_live_quiz_admin_membership_atomic(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_live_quiz_admin_membership_atomic(UUID, TEXT, UUID)
  TO service_role;
