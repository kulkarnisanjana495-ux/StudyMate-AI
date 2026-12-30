-- The existing set_auth_account_role_on_signup initializes all signups as students.
-- Only complete_admin_account_registration may promote a matching confirmed intent.
DROP TRIGGER IF EXISTS trg_ensure_default_account_role ON auth.users;
ALTER TABLE public.live_quiz_student_requests ADD COLUMN IF NOT EXISTS host_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS arena_request_host ON public.live_quiz_student_requests(host_user_id,college_id);
-- Keep prior decisions and their reviewers. Never infer a reviewer from a college.
UPDATE public.live_quiz_student_requests r SET host_user_id=r.reviewed_by
WHERE host_user_id IS NULL AND EXISTS (SELECT FROM public.admin_accounts a WHERE a.user_id=r.reviewed_by AND a.college_id=r.college_id);

CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_quiz(p_quiz_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT FROM public.live_quizzes q WHERE q.id=p_quiz_id AND q.created_by=auth.uid()
    AND public.live_quiz_admin_authorized_for_college(auth.uid(),q.college_id))
$$;

-- Keep student read policies. All direct admin mutations use the authenticated Edge handler.
DO $policies$
DECLARE p record;
BEGIN
  FOR p IN SELECT * FROM pg_policies WHERE schemaname='public' AND tablename LIKE 'live_quiz%'
    AND (coalesce(qual,'') || coalesce(with_check,'')) LIKE '%is_live_quiz_admin_for_college%'
  LOOP
    IF p.tablename IN ('live_quiz_student_requests','live_quiz_student_request_audit_logs') OR p.cmd <> 'SELECT' THEN
      EXECUTE format('DROP POLICY %I ON public.%I',p.policyname,p.tablename);
    ELSIF p.tablename='live_quizzes' THEN
      EXECUTE format('ALTER POLICY %I ON public.live_quizzes USING (public.is_live_quiz_admin_for_quiz(id))',p.policyname);
    ELSIF p.tablename IN ('live_quiz_fullscreen_incidents','live_quiz_reopen_permissions') THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (student_id=auth.uid() OR public.is_live_quiz_admin_for_quiz(quiz_id))',p.policyname,p.tablename);
    ELSIF p.tablename <> 'live_quiz_audience_catalog' THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (public.is_live_quiz_admin_for_quiz(quiz_id))',p.policyname,p.tablename);
    END IF;
  END LOOP;
END $policies$;

-- Preserve installed exam rules across the six and seven argument incident RPCs.
DO $repair$
DECLARE f record; def text;
BEGIN
  FOR f IN SELECT oid,proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('set_student_cohort_approval_status','review_live_quiz_fullscreen_incident','set_live_quiz_reopen_decision',
     'approve_live_quiz_reopening','reject_live_quiz_reopening','reset_live_quiz_reopening_pending')
  LOOP
    def := pg_get_functiondef(f.oid);
    IF f.proname='set_student_cohort_approval_status' THEN
      IF position('host_user_id' in def)=0 THEN
        def := replace(def,'IF NOT public.live_quiz_admin_authorized_for_college(v_effective_admin_id, p_college_id) THEN',
          'PERFORM 1 FROM public.live_quiz_student_requests r WHERE r.id=p_request_id AND r.college_id=p_college_id AND r.host_user_id=v_effective_admin_id FOR UPDATE;
           IF NOT FOUND OR NOT public.live_quiz_admin_authorized_for_college(v_effective_admin_id, p_college_id) THEN');
        IF position('host_user_id' in def)=0 THEN RAISE EXCEPTION 'Unexpected cohort function'; END IF;
        EXECUTE def;
      END IF;
    ELSIF f.proname='review_live_quiz_fullscreen_incident' THEN
      def := regexp_replace(def,$pattern$IF\s+\(quiz_row\.created_by IS DISTINCT FROM p_admin_id\) AND NOT EXISTS \(\s*SELECT 1\s+FROM public\.live_quiz_admin_colleges AS m\s+WHERE m\.college_id = quiz_row\.college_id\s+AND m\.status = 'approved'\s*\) THEN$pattern$,
        'IF NOT public.live_quiz_admin_authorized_for_college(p_admin_id, quiz_row.college_id) THEN');
      def := replace(def,'IF NOT public.live_quiz_admin_authorized_for_college(p_admin_id, quiz_row.college_id) THEN',
        'IF quiz_row.created_by IS DISTINCT FROM p_admin_id OR NOT public.live_quiz_admin_authorized_for_college(p_admin_id, quiz_row.college_id) THEN');
      IF def LIKE '%live_quiz_admin_colleges%' OR def NOT LIKE '%created_by IS DISTINCT FROM p_admin_id OR NOT%' THEN
        RAISE EXCEPTION 'Unexpected incident function';
      END IF;
      EXECUTE def;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.oid::regprocedure);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.oid::regprocedure);
  END LOOP;
END $repair$;

-- The Edge handler verifies current credentials before authorizing replacement.
-- Serialize with login and prevent partial revocation if a write fails.
CREATE OR REPLACE FUNCTION public.store_admin_account_secret(
  p_user uuid, p_hash text, p_salt text, p_first boolean, p_expected timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.admin_accounts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.admin_accounts WHERE user_id=p_user FOR UPDATE;
  IF NOT FOUND OR a.locked_until>clock_timestamp() OR p_first IS NULL
     OR a.secret_selected_at IS DISTINCT FROM p_expected
     OR NOT EXISTS(SELECT FROM auth.users u WHERE u.id=p_user AND u.email_confirmed_at IS NOT NULL
       AND u.raw_app_meta_data->>'account_role'='admin') THEN
    RAISE EXCEPTION 'Account unavailable or changed' USING ERRCODE='42501';
  END IF;
  IF p_first AND (a.secret_selected_at IS NOT NULL OR EXISTS(
      SELECT FROM public.admin_account_secret_credentials WHERE user_id=p_user)) THEN
    RAISE EXCEPTION 'Secret already configured' USING ERRCODE='23505';
  END IF;
  UPDATE public.admin_account_secret_credentials SET revoked_at=now() WHERE user_id=p_user AND revoked_at IS NULL;
  INSERT INTO public.admin_account_secret_credentials(user_id,source,secret_code_hash,secret_code_salt)
    VALUES(p_user,'account',p_hash,p_salt);
  UPDATE public.admin_accounts SET secret_selected_at=now(),updated_at=now(),failed_attempts=0,locked_until=NULL WHERE user_id=p_user;
  UPDATE public.admin_auth_session_proofs SET revoked_at=now() WHERE user_id=p_user AND revoked_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.store_admin_account_secret(uuid,text,text,boolean,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.store_admin_account_secret(uuid,text,text,boolean,timestamptz) TO service_role;
