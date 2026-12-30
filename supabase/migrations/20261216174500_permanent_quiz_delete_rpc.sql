GRANT DELETE, SELECT, UPDATE ON ALL TABLES IN SCHEMA public TO service_role;

CREATE OR REPLACE FUNCTION public.permanently_delete_live_quiz(p_quiz_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_quiz_id IS NULL THEN
    RETURN;
  END IF;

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

REVOKE ALL ON FUNCTION public.permanently_delete_live_quiz(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.permanently_delete_live_quiz(UUID) TO service_role;