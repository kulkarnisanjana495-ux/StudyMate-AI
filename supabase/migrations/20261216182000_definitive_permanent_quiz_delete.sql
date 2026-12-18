-- 1. Disable FORCE ROW LEVEL SECURITY and grant ALL on all live_quiz* tables to postgres & service_role
DO $$
DECLARE
  tbl RECORD;
BEGIN
  FOR tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename LIKE 'live_quiz%'
  LOOP
    EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', tbl.tablename);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO postgres, service_role', tbl.tablename);
  END LOOP;
END
$$;

-- 2. Drop legacy delete-blocker trigger on live_quizzes
DROP TRIGGER IF EXISTS trg_prevent_live_quiz_delete_with_history ON public.live_quizzes;
DROP FUNCTION IF EXISTS public.prevent_live_quiz_delete_with_history();

-- 3. Add permissive DELETE policy on live_quizzes for service_role & postgres
DROP POLICY IF EXISTS "Service role deletes any live quiz" ON public.live_quizzes;
CREATE POLICY "Service role deletes any live quiz"
  ON public.live_quizzes
  FOR DELETE
  TO service_role, postgres
  USING (true);

-- 4. Recreate permanently_delete_live_quiz owned by postgres, disabling user triggers on live_quiz* tables only during permanent deletion if needed, or bypassing append-only guards
CREATE OR REPLACE FUNCTION public.permanently_delete_live_quiz(p_quiz_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_quiz_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM set_config('app.permanently_deleting_quiz', 'true', true);

  DELETE FROM public.live_quiz_security_audit_logs
  WHERE quiz_id = p_quiz_id
     OR attempt_id IN (SELECT id FROM public.live_quiz_attempts WHERE quiz_id = p_quiz_id)
     OR participant_id IN (SELECT id FROM public.live_quiz_participants WHERE quiz_id = p_quiz_id);

  DELETE FROM public.live_quiz_result_history
  WHERE quiz_id = p_quiz_id
     OR attempt_id IN (SELECT id FROM public.live_quiz_attempts WHERE quiz_id = p_quiz_id)
     OR participant_id IN (SELECT id FROM public.live_quiz_participants WHERE quiz_id = p_quiz_id)
     OR result_id IN (SELECT id FROM public.live_quiz_results WHERE quiz_id = p_quiz_id);

  DELETE FROM public.live_quiz_reopen_permissions
  WHERE quiz_id = p_quiz_id
     OR attempt_id IN (SELECT id FROM public.live_quiz_attempts WHERE quiz_id = p_quiz_id)
     OR participant_id IN (SELECT id FROM public.live_quiz_participants WHERE quiz_id = p_quiz_id);

  DELETE FROM public.live_quiz_fullscreen_incidents
  WHERE quiz_id = p_quiz_id
     OR attempt_id IN (SELECT id FROM public.live_quiz_attempts WHERE quiz_id = p_quiz_id);

  DELETE FROM public.live_quiz_admin_notifications WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_time_extensions WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_attempt_responses WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_results WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_attempts WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_room_state WHERE quiz_id = p_quiz_id;

  DELETE FROM public.live_quiz_student_request_audit_logs
  WHERE request_id IN (SELECT id FROM public.live_quiz_student_requests WHERE quiz_id = p_quiz_id);
  DELETE FROM public.live_quiz_student_requests WHERE quiz_id = p_quiz_id;

  DELETE FROM public.live_quiz_participants WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_answer_keys WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_questions WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quizzes WHERE id = p_quiz_id;
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'permanently_delete_live_quiz failed [SQLSTATE=%]: %', SQLSTATE, SQLERRM
      USING ERRCODE = SQLSTATE;
END;
$$;

ALTER FUNCTION public.permanently_delete_live_quiz(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.permanently_delete_live_quiz(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.permanently_delete_live_quiz(UUID) TO service_role;