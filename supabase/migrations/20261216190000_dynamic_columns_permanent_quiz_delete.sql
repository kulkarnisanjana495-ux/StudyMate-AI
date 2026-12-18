CREATE OR REPLACE FUNCTION public.permanently_delete_live_quiz(p_quiz_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'live_quiz_security_audit_logs',
    'live_quiz_result_history',
    'live_quiz_reopen_permissions',
    'live_quiz_fullscreen_incidents',
    'live_quiz_admin_notifications',
    'live_quiz_time_extensions',
    'live_quiz_attempt_responses',
    'live_quiz_results',
    'live_quiz_attempts',
    'live_quiz_room_state',
    'live_quiz_student_request_audit_logs',
    'live_quiz_student_requests',
    'live_quiz_participants',
    'live_quiz_answer_keys',
    'live_quiz_questions'
  ];
  v_conds TEXT[];
  v_sql TEXT;
BEGIN
  IF p_quiz_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM set_config('app.permanently_deleting_quiz', 'true', true);

  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      CONTINUE;
    END IF;

    v_conds := ARRAY[]::TEXT[];

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'quiz_id'
    ) THEN
      v_conds := array_append(v_conds, format('quiz_id = %L::uuid', p_quiz_id));
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'attempt_id'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'live_quiz_attempts' AND column_name = 'quiz_id'
    ) THEN
      v_conds := array_append(
        v_conds,
        format('attempt_id IN (SELECT id FROM public.live_quiz_attempts WHERE quiz_id = %L::uuid)', p_quiz_id)
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'participant_id'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'live_quiz_participants' AND column_name = 'quiz_id'
    ) THEN
      v_conds := array_append(
        v_conds,
        format('participant_id IN (SELECT id FROM public.live_quiz_participants WHERE quiz_id = %L::uuid)', p_quiz_id)
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'result_id'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'live_quiz_results' AND column_name = 'quiz_id'
    ) THEN
      v_conds := array_append(
        v_conds,
        format('result_id IN (SELECT id FROM public.live_quiz_results WHERE quiz_id = %L::uuid)', p_quiz_id)
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'request_id'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'live_quiz_student_requests' AND column_name = 'quiz_id'
    ) THEN
      v_conds := array_append(
        v_conds,
        format('request_id IN (SELECT id FROM public.live_quiz_student_requests WHERE quiz_id = %L::uuid)', p_quiz_id)
      );
    END IF;

    IF array_length(v_conds, 1) IS NOT NULL THEN
      v_sql := format('DELETE FROM public.%I WHERE %s', v_table, array_to_string(v_conds, ' OR '));
      EXECUTE v_sql;
    END IF;
  END LOOP;

  DELETE FROM public.live_quizzes WHERE id = p_quiz_id;
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'permanently_delete_live_quiz failed [SQLSTATE=%] on %: %', SQLSTATE, COALESCE(v_table, 'live_quizzes'), SQLERRM
      USING ERRCODE = SQLSTATE;
END;
$$;

ALTER FUNCTION public.permanently_delete_live_quiz(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.permanently_delete_live_quiz(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.permanently_delete_live_quiz(UUID) TO service_role;