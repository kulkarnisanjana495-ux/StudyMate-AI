-- ============================================================================
-- Migration: 20261130131500_fix_ambiguous_quiz_id_in_join_live_quiz_session.sql
-- Description:
--   Permanently fixes Postgres error 42702 (column reference "quiz_id" is ambiguous)
--   in public.join_live_quiz_session() by:
--   1. Declaring #variable_conflict use_column directive.
--   2. Explicitly table-qualifying all references to live_quiz_participants (p.quiz_id, p.user_id, p.normalized_usn, p.id).
--   3. Ensuring on-the-fly auto-start and normalized_usn column usage.
-- ============================================================================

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
#variable_conflict use_column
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
    IF NOT (profile_row.college_id = ANY(quiz_row.audience_colleges)) THEN
      RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
    END IF;
  ELSIF (quiz_row.audience_colleges IS NULL OR cardinality(quiz_row.audience_colleges) = 0) THEN
    IF profile_row.college_id IS DISTINCT FROM quiz_row.college_id THEN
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

  -- Auto-start due quizzes: if scheduled start time has arrived, atomically transition to live
  IF quiz_row.status = 'hosted'
     AND quiz_row.scheduled_start_at IS NOT NULL
     AND quiz_row.scheduled_start_at <= clock_timestamp() THEN
    UPDATE public.live_quizzes
    SET status = 'live',
        started_at = COALESCE(started_at, clock_timestamp()),
        updated_at = clock_timestamp()
    WHERE id = quiz_row.id
      AND status = 'hosted';
    quiz_row.status := 'live';
  END IF;

  -- Table-qualified lookup using alias 'p' to eliminate all column ambiguity
  SELECT p.id INTO participant_value
  FROM public.live_quiz_participants AS p
  WHERE p.quiz_id = quiz_row.id AND p.user_id = p_user_id;

  IF participant_value IS NOT NULL THEN
    already_joined_value := true;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.live_quiz_participants AS p
      WHERE p.quiz_id = quiz_row.id
        AND upper(btrim(p.normalized_usn)) = normalized_usn_value
        AND p.user_id <> p_user_id
    ) THEN
      RAISE EXCEPTION 'usn_already_registered' USING ERRCODE = '23505';
    END IF;

    INSERT INTO public.live_quiz_participants (quiz_id, user_id, normalized_usn)
    VALUES (quiz_row.id, p_user_id, normalized_usn_value)
    RETURNING id INTO participant_value;
  END IF;

  RETURN QUERY SELECT quiz_row.id, participant_value, already_joined_value;
END;
$$;

REVOKE ALL ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT) TO service_role;
