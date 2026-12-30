-- Remove college-membership approval from Live Quiz Arena Admin authorization.
-- This forward migration preserves existing tables and rows. Admin account college
-- binding is authoritative; Edge Functions validate the secret-authenticated session
-- before using their service-role client. Direct authenticated RPC/RLS access must
-- present the same live session proof.

CREATE OR REPLACE FUNCTION public.live_quiz_admin_authorized_for_college(
  p_user_id UUID,
  p_college_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user auth.users%ROWTYPE;
  v_account public.admin_accounts%ROWTYPE;
  v_session_id UUID;
BEGIN
  IF p_user_id IS NULL OR p_college_id IS NULL OR btrim(p_college_id) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT u.* INTO v_user
  FROM auth.users AS u
  WHERE u.id = p_user_id;
  IF NOT FOUND
    OR v_user.email_confirmed_at IS NULL
    OR v_user.raw_app_meta_data ->> 'account_role' IS DISTINCT FROM 'admin' THEN
    RETURN FALSE;
  END IF;

  SELECT a.* INTO v_account
  FROM public.admin_accounts AS a
  WHERE a.user_id = p_user_id;
  IF NOT FOUND
    OR v_account.college_id IS DISTINCT FROM p_college_id
    OR (v_account.locked_until IS NOT NULL AND v_account.locked_until > clock_timestamp()) THEN
    RETURN FALSE;
  END IF;

  -- Edge Functions call these routines with the service-role client only after
  -- validating the request's Auth session, email, Admin role, secret proof, and
  -- account college. A browser JWT must instead prove its own live Auth session.
  IF auth.role() = 'service_role' THEN
    RETURN TRUE;
  END IF;

  IF auth.uid() IS DISTINCT FROM p_user_id THEN
    RETURN FALSE;
  END IF;

  BEGIN
    v_session_id := NULLIF(auth.jwt() ->> 'session_id', '')::UUID;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN FALSE;
  END;

  IF v_session_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM auth.sessions AS session
      WHERE session.id = v_session_id AND session.user_id = p_user_id
    )
    OR NOT EXISTS (
      SELECT 1 FROM public.admin_auth_session_proofs AS proof
      WHERE proof.session_id = v_session_id
        AND proof.user_id = p_user_id
        AND proof.revoked_at IS NULL
        AND proof.expires_at > clock_timestamp()
    ) THEN
    RETURN FALSE;
  END IF;
  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.live_quiz_admin_authorized_for_college(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_admin_authorized_for_college(UUID, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_college(p_college_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND public.live_quiz_admin_authorized_for_college(auth.uid(), p_college_id)
$function$;

REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_quiz(p_quiz_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.live_quizzes AS quiz
      WHERE quiz.id = p_quiz_id
        AND public.live_quiz_admin_authorized_for_college(auth.uid(), quiz.college_id)
    )
$function$;

REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) TO authenticated, service_role;

DO $helper_postflight$
DECLARE
  v_oid OID;
  v_identity TEXT;
BEGIN
  FOREACH v_identity IN ARRAY ARRAY[
    'public.live_quiz_admin_authorized_for_college(uuid,text)',
    'public.is_live_quiz_admin_for_college(text)',
    'public.is_live_quiz_admin_for_quiz(uuid)'
  ] LOOP
    v_oid := to_regprocedure(v_identity)::OID;
    IF v_oid IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_proc AS p WHERE p.oid = v_oid AND p.provolatile = 'v'
    ) THEN
      RAISE EXCEPTION 'Authorization helper % is missing or not VOLATILE', v_identity;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc AS p,
        LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS acl
      WHERE p.oid = v_oid AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
    ) OR has_function_privilege('anon', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Authorization helper % is executable by PUBLIC or anon', v_identity;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('service_role',
      'public.live_quiz_admin_authorized_for_college(uuid,text)', 'EXECUTE')
    OR has_function_privilege('authenticated',
      'public.live_quiz_admin_authorized_for_college(uuid,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated',
      'public.is_live_quiz_admin_for_college(text)', 'EXECUTE')
    OR NOT has_function_privilege('service_role',
      'public.is_live_quiz_admin_for_college(text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated',
      'public.is_live_quiz_admin_for_quiz(uuid)', 'EXECUTE')
    OR NOT has_function_privilege('service_role',
      'public.is_live_quiz_admin_for_quiz(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Authorization helper grants do not match the expected boundary';
  END IF;
END;
$helper_postflight$;

-- Preserve each affected RPC's current signature, grants, validation and return
-- contract. Only its approved-membership predicate is replaced.
DO $migration$
DECLARE
  v_proc RECORD;
  v_definition TEXT;
  v_rewritten TEXT;
  v_signature TEXT;
  v_proc_oid OID;
  v_target_oids OID[] := ARRAY[]::OID[];
  v_signatures TEXT[] := ARRAY[
    'public.save_live_quiz_question_set(uuid,uuid,jsonb)',
    'public.host_live_quiz(uuid,uuid,text)',
    'public.start_live_quiz(uuid,uuid)',
    'public.close_live_quiz_joins(uuid,uuid)',
    'public.end_live_quiz(uuid,uuid)',
    'public.close_live_quiz(uuid,uuid)',
    'public.cancel_live_quiz(uuid,uuid)',
    'public.release_live_quiz_results(uuid,uuid)',
    'public.extend_live_quiz_time(uuid,uuid,integer,text)',
    'public.set_student_cohort_approval_status(uuid,text,uuid,text,text)',
    'public.set_live_quiz_reopen_decision(uuid,uuid,text,text)',
    'public.approve_live_quiz_reopening(uuid,uuid,text)',
    'public.reject_live_quiz_reopening(uuid,uuid,text)',
    'public.review_live_quiz_fullscreen_incident(uuid,uuid,text,text,numeric,boolean)'
  ];
BEGIN
  FOREACH v_signature IN ARRAY v_signatures LOOP
    v_proc_oid := to_regprocedure(v_signature)::OID;
    IF v_proc_oid IS NULL THEN
      RAISE EXCEPTION 'Expected RPC % is missing', v_signature;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc AS p
      WHERE p.oid = v_proc_oid
        AND p.prosrc ILIKE '%live_quiz_admin_colleges%'
    ) THEN
      v_target_oids := array_append(v_target_oids, v_proc_oid);
    END IF;
  END LOOP;

  FOR v_proc IN
    SELECT p.oid, p.proname, p.prosrc
    FROM pg_proc AS p
    WHERE p.oid = ANY (v_target_oids)
  LOOP
    v_definition := pg_get_functiondef(v_proc.oid);
    v_rewritten := regexp_replace(
      v_definition,
      $regex$NOT EXISTS\s*\(\s*SELECT 1\s+FROM\s+(?:public\.)?live_quiz_admin_colleges\s+(?:AS\s+)?([a-z_]+)\s+WHERE\s+\1\.user_id\s*=\s*([a-z_.]+)\s+AND\s+\1\.college_id\s*=\s*([a-z_.]+)\s+AND\s+\1\.status\s*=\s*'approved'\s*\)$regex$,
      'NOT public.live_quiz_admin_authorized_for_college(\2, \3)',
      'gi'
    );
    v_rewritten := regexp_replace(
      v_rewritten,
      $regex$IF\s*\(\s*quiz_row\.created_by\s+IS\s+DISTINCT\s+FROM\s+p_admin_id\s*\)\s+AND\s+NOT\s+public\.live_quiz_admin_authorized_for_college\(p_admin_id,\s*quiz_row\.college_id\)\s+THEN$regex$,
      'IF NOT public.live_quiz_admin_authorized_for_college(p_admin_id, quiz_row.college_id) THEN',
      'gi'
    );

    IF v_rewritten = v_definition THEN
      RAISE EXCEPTION 'Expected approved-membership authorization in %.% was not rewritten',
        v_proc.proname, pg_get_function_identity_arguments(v_proc.oid);
    END IF;
    IF v_rewritten ILIKE '%live_quiz_admin_colleges%' THEN
      RAISE EXCEPTION 'Unconverted membership dependency remains in %.%',
        v_proc.proname, pg_get_function_identity_arguments(v_proc.oid);
    END IF;

    EXECUTE v_rewritten;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_proc AS p
    WHERE p.oid = ANY (v_target_oids)
      AND p.prosrc ILIKE '%live_quiz_admin_colleges%'
  ) THEN
    RAISE EXCEPTION 'At least one expected Admin RPC still references college membership';
  END IF;
END;
$migration$;

DO $rpc_postflight$
DECLARE
  v_signature TEXT;
  v_expected TEXT[] := ARRAY[
    'public.save_live_quiz_question_set(uuid,uuid,jsonb)',
    'public.host_live_quiz(uuid,uuid,text)',
    'public.start_live_quiz(uuid,uuid)',
    'public.close_live_quiz_joins(uuid,uuid)',
    'public.end_live_quiz(uuid,uuid)',
    'public.close_live_quiz(uuid,uuid)',
    'public.cancel_live_quiz(uuid,uuid)',
    'public.release_live_quiz_results(uuid,uuid)',
    'public.extend_live_quiz_time(uuid,uuid,integer,text)',
    'public.set_student_cohort_approval_status(uuid,text,uuid,text,text)',
    'public.set_live_quiz_reopen_decision(uuid,uuid,text,text)',
    'public.approve_live_quiz_reopening(uuid,uuid,text)',
    'public.reject_live_quiz_reopening(uuid,uuid,text)',
    'public.review_live_quiz_fullscreen_incident(uuid,uuid,text,text,numeric,boolean)'
  ];
  v_oid OID;
BEGIN
  FOREACH v_signature IN ARRAY v_expected LOOP
    v_oid := to_regprocedure(v_signature)::OID;
    IF v_oid IS NULL OR EXISTS (
      SELECT 1 FROM pg_proc AS p
      WHERE p.oid = v_oid AND p.prosrc ILIKE '%live_quiz_admin_colleges%'
    ) THEN
      RAISE EXCEPTION 'RPC % is missing or retains membership authorization', v_signature;
    END IF;
  END LOOP;
  IF cardinality(v_expected) <> 14 THEN
    RAISE EXCEPTION 'Expected exactly 14 RPC definitions in the authorization migration';
  END IF;
END;
$rpc_postflight$;

-- Explicitly replace the remaining membership-based RLS policies while preserving
-- existing student/self branches.
DROP POLICY IF EXISTS live_quiz_admin_notifications_select ON public.live_quiz_admin_notifications;
CREATE POLICY live_quiz_admin_notifications_select ON public.live_quiz_admin_notifications
  FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(live_quiz_admin_notifications.college_id));

DROP POLICY IF EXISTS live_quiz_fullscreen_incidents_select ON public.live_quiz_fullscreen_incidents;
CREATE POLICY live_quiz_fullscreen_incidents_select ON public.live_quiz_fullscreen_incidents
  FOR SELECT TO authenticated
  USING (
    student_id = (SELECT auth.uid() AS uid)
    OR public.is_live_quiz_admin_for_college(live_quiz_fullscreen_incidents.college_id)
  );

DROP POLICY IF EXISTS live_quiz_reopen_permissions_select ON public.live_quiz_reopen_permissions;
CREATE POLICY live_quiz_reopen_permissions_select ON public.live_quiz_reopen_permissions
  FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_live_quiz_admin_for_college(live_quiz_reopen_permissions.college_id)
  );

DROP POLICY IF EXISTS live_quiz_security_audit_logs_select ON public.live_quiz_security_audit_logs;
CREATE POLICY live_quiz_security_audit_logs_select ON public.live_quiz_security_audit_logs
  FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(live_quiz_security_audit_logs.college_id));

DROP POLICY IF EXISTS "Authorized admins view quiz time extensions" ON public.live_quiz_time_extensions;
CREATE POLICY "Authorized admins view quiz time extensions" ON public.live_quiz_time_extensions
  FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(live_quiz_time_extensions.college_id));

DROP POLICY IF EXISTS live_quiz_result_history_select ON public.live_quiz_result_history;
CREATE POLICY live_quiz_result_history_select ON public.live_quiz_result_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_participants AS p
      WHERE p.id = live_quiz_result_history.participant_id
        AND p.user_id = auth.uid()
    )
    OR public.is_live_quiz_admin_for_quiz(live_quiz_result_history.quiz_id)
  );

-- Approval RPCs have no remaining application caller. Remove all API-role access
-- while retaining their historical definitions and existing membership rows.
REVOKE ALL ON FUNCTION public.register_live_quiz_admin_membership(UUID, TEXT, TEXT, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.approve_live_quiz_admin_membership_atomic(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.revoke_live_quiz_admin_membership(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reset_admin_secret_key_from_auth_recovery(UUID, TIMESTAMPTZ, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

-- Assert that no public policy or active Arena RPC still checks membership rows.
DO $assertions$
DECLARE
  v_remaining TEXT;
BEGIN
  SELECT p.proname INTO v_remaining
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'save_live_quiz_question_set', 'host_live_quiz', 'start_live_quiz',
      'close_live_quiz_joins', 'end_live_quiz', 'close_live_quiz',
      'cancel_live_quiz', 'release_live_quiz_results', 'extend_live_quiz_time',
      'set_student_cohort_approval_status', 'set_live_quiz_reopen_decision',
      'approve_live_quiz_reopening', 'reject_live_quiz_reopening',
      'review_live_quiz_fullscreen_incident'
    )
    AND p.prosrc ILIKE '%live_quiz_admin_colleges%'
  LIMIT 1;
  IF v_remaining IS NOT NULL THEN
    RAISE EXCEPTION 'Admin RPC % still references college membership', v_remaining;
  END IF;

  SELECT p.polname INTO v_remaining
  FROM pg_policy AS p
  JOIN pg_class AS c ON c.oid = p.polrelid
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND (
      coalesce(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%live_quiz_admin_colleges%'
      OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%live_quiz_admin_colleges%'
    )
  LIMIT 1;
  IF v_remaining IS NOT NULL THEN
    RAISE EXCEPTION 'RLS policy % still references college membership', v_remaining;
  END IF;
END;
$assertions$;