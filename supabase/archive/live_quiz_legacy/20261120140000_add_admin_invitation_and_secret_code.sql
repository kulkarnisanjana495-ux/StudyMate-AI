-- Admin secret codes, invitation codes, and pending approval workflow.
-- Secret codes and invitation codes are stored as salted hashes only; never plaintext.

-- Extend existing admin memberships with approval status and secret-code fields
-- Phase 1: Add columns without NOT NULL constraints or defaults
ALTER TABLE public.live_quiz_admin_colleges
  ADD COLUMN IF NOT EXISTS status TEXT
    CHECK (status IN ('pending', 'approved', 'revoked')),
  ADD COLUMN IF NOT EXISTS secret_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS secret_code_salt TEXT,
  ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXclearISTS locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

-- Phase 2: Backfill existing legitimate administrator memberships as 'approved'
-- Only approve memberships that existed before this migration and have no explicit status
-- This preserves all existing legitimate administrator access
UPDATE public.live_quiz_admin_colleges
SET status = 'approved'
WHERE status IS NULL;

-- Phase 3: Set default to 'pending' for future registrations
ALTER TABLE public.live_quiz_admin_colleges
  ALTER COLUMN status SET DEFAULT 'pending';

-- Phase 4: Apply NOT NULL constraint after existing records have valid statuses
ALTER TABLE public.live_quiz_admin_colleges
  ALTER COLUMN status SET NOT NULL;

CREATE INDEX IF NOT EXISTS live_quiz_admin_colleges_status_idx
  ON public.live_quiz_admin_colleges (status);
CREATE INDEX IF NOT EXISTS live_quiz_admin_colleges_user_id_idx
  ON public.live_quiz_admin_colleges (user_id);

-- College admin invitations: one-time codes issued by an authorized operator
CREATE TABLE IF NOT EXISTS public.college_admin_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (length(btrim(email)) > 0),
  invitation_code_hash TEXT NOT NULL,
  invitation_code_salt TEXT NOT NULL,
  invited_by UUID NOT NULL REFERENCES auth.users(id),
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by UUID REFERENCES auth.users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'used', 'expired', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.college_admin_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.college_admin_invitations FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS college_admin_invitations_college_idx
  ON public.college_admin_invitations (college_id);
CREATE INDEX IF NOT EXISTS college_admin_invitations_email_idx
  ON public.college_admin_invitations (email);
CREATE INDEX IF NOT EXISTS college_admin_invitations_status_idx
  ON public.college_admin_invitations (status);

-- Admin login attempt tracking for rate limiting and lockout
CREATE TABLE IF NOT EXISTS public.college_admin_login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE CASCADE,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  success BOOLEAN NOT NULL DEFAULT false,
  failure_reason TEXT,
  ip_address TEXT,
  user_agent TEXT
);

ALTER TABLE public.college_admin_login_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.college_admin_login_attempts FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS college_admin_login_attempts_user_idx
  ON public.college_admin_login_attempts (user_id, attempted_at DESC);
CREATE INDEX IF NOT EXISTS college_admin_login_attempts_college_idx
  ON public.college_admin_login_attempts (college_id, attempted_at DESC);

-- Atomic rate-limit helper: records a failed attempt and enforces lockout in a single transaction
CREATE OR REPLACE FUNCTION public.record_admin_failed_attempt(
  p_user_id UUID,
  p_college_id TEXT,
  p_attempted_at TIMESTAMPTZ,
  p_failure_reason TEXT,
  p_max_attempts INT,
  p_lockout_minutes INT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_failures INT;
  v_lockout_until TIMESTAMPTZ;
BEGIN
  INSERT INTO public.college_admin_login_attempts (user_id, college_id, attempted_at, success, failure_reason)
  VALUES (p_user_id, p_college_id, p_attempted_at, FALSE, p_failure_reason);

  UPDATE public.live_quiz_admin_colleges
  SET failed_attempts = failed_attempts + 1
  WHERE user_id = p_user_id AND college_id = p_college_id
  RETURNING failed_attempts INTO v_new_failures;

  IF v_new_failures >= p_max_attempts THEN
    v_lockout_until := p_attempted_at + (p_lockout_minutes || ' minutes')::INTERVAL;
    UPDATE public.live_quiz_admin_colleges
    SET locked_until = v_lockout_until
    WHERE user_id = p_user_id AND college_id = p_college_id;
  END IF;
END;
$$;

-- Reset failed attempts on successful authentication (college-scoped)
CREATE OR REPLACE FUNCTION public.reset_admin_failed_attempts(
  p_user_id UUID,
  p_college_id TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.live_quiz_admin_colleges
  SET failed_attempts = 0, locked_until = NULL
  WHERE user_id = p_user_id AND college_id = p_college_id;
END;
$$;

-- Explicit RPC permissions: only service_role may execute
REVOKE ALL ON FUNCTION public.record_admin_failed_attempt(
    UUID, TEXT, TIMESTAMPTZ, TEXT, INT, INT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_admin_failed_attempt(
    UUID, TEXT, TIMESTAMPTZ, TEXT, INT, INT
) TO service_role;

REVOKE ALL ON FUNCTION public.reset_admin_failed_attempts(
    UUID, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reset_admin_failed_attempts(
    UUID, TEXT
) TO service_role;