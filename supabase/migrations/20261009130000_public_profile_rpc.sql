-- Expose only the approved public-profile fields to authenticated users.
-- This does not add a profile table or broaden direct SELECT access to profiles.
CREATE OR REPLACE FUNCTION public.get_public_profiles(requested_user_ids UUID[])
RETURNS TABLE (
  id UUID,
  name TEXT,
  college_name TEXT,
  year_of_study TEXT,
  semester TEXT,
  avatar_url TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id, p.name, p.college_name, p.year_of_study, p.semester, p.avatar_url
  FROM public.profiles AS p
  WHERE auth.uid() IS NOT NULL
    AND requested_user_ids IS NOT NULL
    AND cardinality(requested_user_ids) <= 100
    AND p.id = ANY(requested_user_ids)
$$;
REVOKE ALL ON FUNCTION public.get_public_profiles(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_public_profiles(UUID[]) TO authenticated;
