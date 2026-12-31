-- Targeted release for the verified missing service RPC. No account backfill.
CREATE OR REPLACE FUNCTION public.store_admin_account_secret(
  p_user uuid, p_hash text, p_salt text, p_first boolean, p_expected timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.admin_accounts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.admin_accounts WHERE user_id=p_user FOR UPDATE;
  IF NOT FOUND OR nullif(btrim(p_hash),'') IS NULL OR nullif(btrim(p_salt),'') IS NULL OR a.locked_until>clock_timestamp() OR p_first IS NULL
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
