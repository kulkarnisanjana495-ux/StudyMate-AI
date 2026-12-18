-- ============================================================================
-- Migration: 20261127160000_live_quiz_arena_audience_scope_and_profiles.sql
-- Description:
--   1. Add audience_colleges TEXT[] to live_quizzes to support All Colleges vs Selected College(s) audience scopes.
--   2. Add academic_verified BOOLEAN to profiles to clearly distinguish submitted vs verified academic profiles.
--   3. Update normalize_live_quiz_profile_fields trigger to allow students to submit their department, USN, and division
--      while strictly prohibiting students from marking themselves verified or altering verified details.
--   4. Update join_live_quiz_session function to support All Colleges cross-college open quizzes and flexible academic stream matching.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. LIVE_QUIZZES: AUDIENCE SCOPE AND TARGET COLLEGES
-- ----------------------------------------------------------------------------
ALTER TABLE public.live_quizzes
  ADD COLUMN IF NOT EXISTS audience_colleges TEXT[] NOT NULL DEFAULT '{}';

-- For existing quizzes, populate audience_colleges with college_id to preserve existing college isolation
UPDATE public.live_quizzes
SET audience_colleges = ARRAY[college_id]
WHERE (audience_colleges = '{}' OR audience_colleges IS NULL)
  AND college_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. PROFILES: SUBMITTED VS VERIFIED ACADEMIC PROFILES
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS academic_verified BOOLEAN NOT NULL DEFAULT false;

-- For existing provisioned profiles with assigned USN and college_id, mark as verified
UPDATE public.profiles
SET academic_verified = true
WHERE usn IS NOT NULL
  AND btrim(usn) <> ''
  AND college_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. PROFILES TRIGGER: ACADEMIC IDENTITY PROTECTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_live_quiz_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  trusted_assignment BOOLEAN;
BEGIN
  NEW.usn := NULLIF(btrim(NEW.usn), '');
  NEW.college_id := NULLIF(btrim(NEW.college_id), '');
  NEW.college_name := NULLIF(btrim(NEW.college_name), '');
  NEW.department := NULLIF(btrim(NEW.department), '');
  NEW.year_of_study := NULLIF(btrim(NEW.year_of_study), '');
  NEW.branch := NULLIF(btrim(NEW.branch), '');
  NEW.division := NULLIF(btrim(NEW.division), '');
  NEW.semester := NULLIF(btrim(NEW.semester), '');

  trusted_assignment :=
    current_user IN ('postgres', 'service_role')
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR (COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role') = 'service_role';

  -- Non-service-role users cannot mark themselves as verified
  IF NOT trusted_assignment THEN
    IF TG_OP = 'INSERT' THEN
      NEW.academic_verified := false;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.academic_verified IS DISTINCT FROM OLD.academic_verified AND NEW.academic_verified = true THEN
        RAISE EXCEPTION 'Academic profile verification requires trusted administrator approval'
          USING ERRCODE = '42501';
      END IF;

      -- If already verified by admin, student cannot alter verified fields directly
      IF OLD.academic_verified = true THEN
        IF (
          NEW.usn IS DISTINCT FROM OLD.usn
          OR NEW.department IS DISTINCT FROM OLD.department
          OR NEW.branch IS DISTINCT FROM OLD.branch
          OR NEW.division IS DISTINCT FROM OLD.division
          OR NEW.college_id IS DISTINCT FROM OLD.college_id
        ) THEN
          RAISE EXCEPTION 'Verified academic details cannot be altered by student directly. Contact your college administrator.'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS normalize_live_quiz_profile_fields ON public.profiles;
CREATE TRIGGER normalize_live_quiz_profile_fields
  BEFORE INSERT OR UPDATE OF
    usn, college_id, college_name, department, year_of_study, branch, division, semester, academic_verified
  ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_live_quiz_profile_fields();

-- ----------------------------------------------------------------------------
-- 4. JOIN LIVE QUIZ SESSION: CROSS-COLLEGE SCOPE & ACADEMIC MATCHING
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_live_quiz_session(
  p_user_id UUID,
  p_join_code TEXT,
  p_entered_usn TEXT
)
RETURNS TABLE (quiz_id UUID, participant_id UUID, already_joined BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  profile_row public.profiles%ROWTYPE;
  participant_value UUID;
  normalized_usn_value TEXT;
  already_joined_value BOOLEAN := false;
  effective_dept TEXT;
BEGIN
  IF p_user_id IS NULL
     OR NULLIF(btrim(p_join_code), '') IS NULL
     OR NULLIF(btrim(p_entered_usn), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_join_request' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO quiz_row
  FROM public.live_quizzes
  WHERE join_code = upper(btrim(p_join_code))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status NOT IN ('hosted', 'live')
     OR quiz_row.join_closed_at IS NOT NULL
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = '55000';
  END IF;

  SELECT *
  INTO profile_row
  FROM public.profiles
  WHERE id = p_user_id;

  IF NOT FOUND
     OR NULLIF(btrim(profile_row.usn), '') IS NULL
     OR lower(btrim(profile_row.usn)) <> lower(btrim(p_entered_usn)) THEN
    RAISE EXCEPTION 'usn_not_verified' USING ERRCODE = '42501';
  END IF;

  -- Verify academic cohort completeness
  effective_dept := COALESCE(NULLIF(btrim(profile_row.department), ''), NULLIF(btrim(profile_row.branch), ''));
  IF effective_dept IS NULL
     OR NULLIF(btrim(profile_row.year_of_study), '') IS NULL
     OR NULLIF(btrim(profile_row.division), '') IS NULL
     OR NULLIF(btrim(profile_row.semester), '') IS NULL THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  -- Academic verification check
  IF profile_row.academic_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'profile_pending_verification' USING ERRCODE = '42501';
  END IF;

  -- College audience check:
  -- If audience_colleges has entries and does not contain 'all', student's college must match
  IF cardinality(quiz_row.audience_colleges) > 0 AND NOT ('all' = ANY(quiz_row.audience_colleges)) THEN
    IF NOT (profile_row.college_id = ANY(quiz_row.audience_colleges)) AND profile_row.college_id IS DISTINCT FROM quiz_row.college_id THEN
      RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Audience department filter
  IF cardinality(quiz_row.audience_departments) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_departments) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(effective_dept))
       OR lower(btrim(effective_dept)) LIKE '%' || lower(btrim(selected.value)) || '%'
       OR lower(btrim(selected.value)) LIKE '%' || lower(btrim(effective_dept)) || '%'
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  -- Audience year filter
  IF cardinality(quiz_row.audience_years) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_years) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.year_of_study))
       OR lower(btrim(profile_row.year_of_study)) LIKE '%' || lower(btrim(selected.value)) || '%'
       OR lower(btrim(selected.value)) LIKE '%' || lower(btrim(profile_row.year_of_study)) || '%'
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  -- Audience division filter
  IF cardinality(quiz_row.audience_divisions) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_divisions) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.division))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  -- Audience semester filter
  IF cardinality(quiz_row.audience_semesters) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_semesters) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.semester))
       OR lower(btrim(profile_row.semester)) LIKE '%' || lower(btrim(selected.value)) || '%'
       OR lower(btrim(selected.value)) LIKE '%' || lower(btrim(profile_row.semester)) || '%'
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  normalized_usn_value := upper(btrim(profile_row.usn));

  SELECT id INTO participant_value
  FROM public.live_quiz_participants
  WHERE quiz_id = quiz_row.id AND user_id = p_user_id;

  IF participant_value IS NOT NULL THEN
    already_joined_value := true;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.live_quiz_participants
      WHERE quiz_id = quiz_row.id
        AND upper(btrim(usn)) = normalized_usn_value
        AND user_id <> p_user_id
    ) THEN
      RAISE EXCEPTION 'usn_already_registered' USING ERRCODE = '23505';
    END IF;

    INSERT INTO public.live_quiz_participants (quiz_id, user_id, usn)
    VALUES (quiz_row.id, p_user_id, normalized_usn_value)
    RETURNING id INTO participant_value;
  END IF;

  RETURN QUERY SELECT quiz_row.id, participant_value, already_joined_value;
END;
$$;

REVOKE ALL ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) TO service_role;
