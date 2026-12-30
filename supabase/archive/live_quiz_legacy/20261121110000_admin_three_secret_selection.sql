-- 20261121110000_admin_three_secret_selection.sql
-- Dedicated schema support for three secret combinations selection and persistence.
-- NOTE: Do NOT apply directly to production without operator approval.

-- 1. Extend live_quiz_admin_colleges with columns for persisting pending secret selections,
-- expiration window, admin ID mapping, and recording the timestamp of selection completion.
ALTER TABLE public.live_quiz_admin_colleges
  ADD COLUMN IF NOT EXISTS admin_id TEXT,
  ADD COLUMN IF NOT EXISTS pending_secret_options JSONB,
  ADD COLUMN IF NOT EXISTS pending_secret_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS secret_selected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS secret_setup_completed BOOLEAN NOT NULL DEFAULT false;

-- Backfill secret_setup_completed for existing configured records
UPDATE public.live_quiz_admin_colleges
SET secret_setup_completed = true
WHERE secret_code_hash IS NOT NULL;

-- Unique index to enforce uniqueness of Admin IDs across institutions
CREATE UNIQUE INDEX IF NOT EXISTS live_quiz_admin_colleges_admin_id_idx
  ON public.live_quiz_admin_colleges (admin_id)
  WHERE admin_id IS NOT NULL;

COMMENT ON COLUMN public.live_quiz_admin_colleges.admin_id IS
  'Unique administrator identifier chosen during registration for login and identification.';

COMMENT ON COLUMN public.live_quiz_admin_colleges.pending_secret_options IS
  'Persists the exact 3 distinct secret-code combinations generated for an admin after email confirmation so that page refreshes do not re-roll choices.';

COMMENT ON COLUMN public.live_quiz_admin_colleges.pending_secret_expires_at IS
  'Expiration timestamp for completing secret code selection (e.g. 7 days from generation).';

COMMENT ON COLUMN public.live_quiz_admin_colleges.secret_selected_at IS
  'Timestamp when the administrator finalized selection of their chosen secret code.';

-- 2. Audit log entry comment
COMMENT ON COLUMN public.live_quiz_admin_colleges.secret_code_hash IS
  'Salted SHA-256 hash of the selected secret code. Plaintext secrets are never stored or logged.';
