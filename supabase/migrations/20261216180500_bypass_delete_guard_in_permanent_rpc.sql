CREATE OR REPLACE FUNCTION public.prevent_live_quiz_delete_with_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF COALESCE(current_setting('app.permanently_deleting_quiz', true), '') = 'true'
     OR current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN OLD;
  END IF;

  IF EXISTS (SELECT 1 FROM public.live_quiz_attempts WHERE quiz_id = OLD.id) OR
     EXISTS (SELECT 1 FROM public.live_quiz_participants WHERE quiz_id = OLD.id) THEN
    RAISE EXCEPTION 'cannot_delete_quiz_with_student_history'
      USING ERRCODE = '55000',
            DETAIL = 'Quizzes with student attempts or participants cannot be permanently deleted. They must be archived.';
  END IF;

  RETURN OLD;
END;
$$;

ALTER FUNCTION public.prevent_live_quiz_delete_with_history() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_prevent_live_quiz_delete_with_history ON public.live_quizzes;
CREATE TRIGGER trg_prevent_live_quiz_delete_with_history
  BEFORE DELETE ON public.live_quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_live_quiz_delete_with_history();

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
END;
$$;

ALTER FUNCTION public.permanently_delete_live_quiz(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.permanently_delete_live_quiz(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.permanently_delete_live_quiz(UUID) TO service_role;
GRANT DELETE ON TABLE public.live_quizzes TO postgres, service_role;