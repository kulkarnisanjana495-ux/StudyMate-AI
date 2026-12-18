-- Live Quiz Arena reopen RPCs are invoked through the authenticated Edge Function,
-- which verifies student ownership and both reason and individual-attempt deadlines.
-- Do not allow clients to bypass those checks by calling the SECURITY DEFINER RPC.
ALTER TABLE public.live_quiz_reopen_permissions
  ADD COLUMN IF NOT EXISTS student_requested_at TIMESTAMPTZ;

UPDATE public.live_quiz_reopen_permissions
SET student_requested_at = requested_at
WHERE student_requested_at IS NULL
  AND requested_at IS NOT NULL;

REVOKE ALL ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT, UUID)
  TO service_role;

REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID)
  TO service_role;

