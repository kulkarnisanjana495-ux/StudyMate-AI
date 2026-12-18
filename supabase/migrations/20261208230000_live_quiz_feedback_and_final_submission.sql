ALTER TABLE public.live_quizzes
  ADD COLUMN IF NOT EXISTS answer_feedback_release TEXT NOT NULL DEFAULT 'after_attempt';

ALTER TABLE public.live_quizzes
  DROP CONSTRAINT IF EXISTS live_quizzes_answer_feedback_release_check;

ALTER TABLE public.live_quizzes
  ADD CONSTRAINT live_quizzes_answer_feedback_release_check
  CHECK (answer_feedback_release IN ('immediate', 'after_attempt'));

CREATE OR REPLACE FUNCTION public.prevent_live_quiz_attempt_reopen()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_reopen_function_owner NAME;
BEGIN
  IF OLD.status <> 'in_progress' AND NEW.status = 'in_progress' THEN
    -- The trusted SECURITY DEFINER reopen RPC runs as its owner, while the Edge
    -- Function fallback runs with service_role. Direct authenticated table updates
    -- run as authenticated and remain blocked by this guard.
    SELECT pg_catalog.pg_get_userbyid(proc.proowner)
    INTO v_reopen_function_owner
    FROM pg_catalog.pg_proc AS proc
    WHERE proc.oid = 'public.reopen_live_quiz_attempt(uuid,uuid)'::pg_catalog.regprocedure;

    IF NOT FOUND OR (
      current_user <> 'service_role'
      AND current_user IS DISTINCT FROM v_reopen_function_owner
    ) THEN
      RAISE EXCEPTION 'finalized_attempt_cannot_be_reopened' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_live_quiz_attempt_reopen ON public.live_quiz_attempts;

CREATE TRIGGER prevent_live_quiz_attempt_reopen
BEFORE UPDATE OF status ON public.live_quiz_attempts
FOR EACH ROW
EXECUTE FUNCTION public.prevent_live_quiz_attempt_reopen();

REVOKE ALL ON FUNCTION public.prevent_live_quiz_attempt_reopen() FROM PUBLIC, anon, authenticated, service_role;
-- This SECURITY DEFINER RPC accepts a user ID parameter, so it must not be directly
-- callable by browser sessions. The Edge Function authenticates the caller and passes
-- auth.user.id while using the service-role client.
REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) TO service_role;
