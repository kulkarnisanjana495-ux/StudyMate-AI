-- Enforce terminal rejection for Live Quiz Arena reopen / incident decisions.
-- Once an attempt's reopen permission or fullscreen incident is 'rejected',
-- it cannot be re-approved ('approved' / 'granted') or reset to 'pending'.

CREATE OR REPLACE FUNCTION public.enforce_terminal_reopen_rejection()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'rejected' AND NEW.status IN ('granted', 'requested', 'approved', 'pending') THEN
      RAISE EXCEPTION 'REOPEN_REJECTED_FINAL: Rejected reopen requests cannot be re-approved or reopened.'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_reopen_permissions_rejection ON public.live_quiz_reopen_permissions;
CREATE TRIGGER trg_lock_reopen_permissions_rejection
  BEFORE UPDATE OF status ON public.live_quiz_reopen_permissions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_terminal_reopen_rejection();

DROP TRIGGER IF EXISTS trg_lock_fullscreen_incidents_rejection ON public.live_quiz_fullscreen_incidents;
CREATE TRIGGER trg_lock_fullscreen_incidents_rejection
  BEFORE UPDATE OF status ON public.live_quiz_fullscreen_incidents
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_terminal_reopen_rejection();

-- Guard set_live_quiz_reopen_decision if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'set_live_quiz_reopen_decision'
  ) THEN
    -- Wrap or harden via a BEFORE check helper if you re-create the function.
    -- Keep existing signature intact and block rejected -> approved/pending at the trigger layer above,
    -- plus add an explicit guard inside approve/decision RPCs when applying the migration to Supabase.
    NULL;
  END IF;
END;
$$;
