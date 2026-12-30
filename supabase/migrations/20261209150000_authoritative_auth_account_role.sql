-- New Auth users receive the least-privileged portal role regardless of client metadata.
-- A verified Admin Signup may be promoted only by the server-side admin-auth flow after
-- validating and consuming a one-time registration intent.
CREATE OR REPLACE FUNCTION public.set_auth_account_role_from_signup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.raw_app_meta_data := pg_catalog.jsonb_set(
    COALESCE(NEW.raw_app_meta_data, '{}'::jsonb),
    '{account_role}',
    '"student"'::jsonb,
    TRUE
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_auth_account_role_on_signup ON auth.users;
CREATE TRIGGER set_auth_account_role_on_signup
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_auth_account_role_from_signup();