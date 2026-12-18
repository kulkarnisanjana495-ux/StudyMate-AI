ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS usn TEXT,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS branch TEXT,
  ADD COLUMN IF NOT EXISTS division TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'profiles_live_quiz_usn_nonempty'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_live_quiz_usn_nonempty
      CHECK (usn IS NULL OR length(btrim(usn)) > 0);
  END IF;
END
$$;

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
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role';

  IF TG_OP = 'INSERT'
     AND NOT trusted_assignment
     AND (
       NEW.usn IS NOT NULL
       OR NEW.college_id IS NOT NULL
       OR NEW.college_name IS NOT NULL
       OR NEW.department IS NOT NULL
       OR NEW.year_of_study IS NOT NULL
       OR NEW.branch IS NOT NULL
       OR NEW.division IS NOT NULL
       OR NEW.semester IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'Academic identity assignment requires a trusted administrative process'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE'
     AND NOT trusted_assignment
     AND (
       NEW.usn IS DISTINCT FROM OLD.usn
       OR NEW.college_id IS DISTINCT FROM OLD.college_id
       OR NEW.college_name IS DISTINCT FROM OLD.college_name
       OR NEW.department IS DISTINCT FROM OLD.department
       OR NEW.year_of_study IS DISTINCT FROM OLD.year_of_study
       OR NEW.branch IS DISTINCT FROM OLD.branch
       OR NEW.division IS DISTINCT FROM OLD.division
       OR NEW.semester IS DISTINCT FROM OLD.semester
     ) THEN
    RAISE EXCEPTION 'Academic identity changes require a trusted administrative process'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS normalize_live_quiz_profile_fields ON public.profiles;
CREATE TRIGGER normalize_live_quiz_profile_fields
  BEFORE INSERT OR UPDATE OF
    usn, college_id, college_name, department, year_of_study, branch, division, semester
  ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_live_quiz_profile_fields();

CREATE UNIQUE INDEX IF NOT EXISTS profiles_college_normalized_usn_key
  ON public.profiles (college_id, lower(btrim(usn)))
  WHERE usn IS NOT NULL AND btrim(usn) <> '';

ALTER TABLE public.live_quizzes
  ADD COLUMN IF NOT EXISTS join_code TEXT,
  ADD COLUMN IF NOT EXISTS hosted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

ALTER TABLE public.live_quizzes
  DROP CONSTRAINT IF EXISTS live_quizzes_status_check;

ALTER TABLE public.live_quizzes
  ADD CONSTRAINT live_quizzes_status_check
  CHECK (status IN ('draft', 'hosted', 'live', 'completed', 'cancelled'));

CREATE UNIQUE INDEX IF NOT EXISTS live_quizzes_active_join_code_key
  ON public.live_quizzes (join_code)
  WHERE join_code IS NOT NULL AND status IN ('hosted', 'live');

CREATE TABLE IF NOT EXISTS public.live_quiz_room_state (
  quiz_id UUID PRIMARY KEY REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('hosted', 'live', 'completed', 'cancelled')),
  started_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.live_quiz_room_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_room_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_room_state TO authenticated;

CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_quiz(p_quiz_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.live_quizzes AS quiz
      JOIN public.live_quiz_admin_colleges AS membership
        ON membership.college_id = quiz.college_id
      WHERE quiz.id = p_quiz_id
        AND membership.user_id = auth.uid()
    )
$$;

REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) TO authenticated;

DROP POLICY IF EXISTS "College admins read participant counts" ON public.live_quiz_participants;
DROP POLICY IF EXISTS "Arena members read quiz participants" ON public.live_quiz_participants;
CREATE POLICY "Arena members read quiz participants"
  ON public.live_quiz_participants FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_live_quiz_admin_for_quiz(quiz_id)
  );

DROP POLICY IF EXISTS "Arena members read quiz room state" ON public.live_quiz_room_state;
CREATE POLICY "Arena members read quiz room state"
  ON public.live_quiz_room_state FOR SELECT TO authenticated
  USING (
    public.is_live_quiz_admin_for_quiz(quiz_id)
    OR EXISTS (
      SELECT 1
      FROM public.live_quiz_participants AS participant
      WHERE participant.quiz_id = live_quiz_room_state.quiz_id
        AND participant.user_id = auth.uid()
    )
  );

CREATE OR REPLACE FUNCTION public.sync_live_quiz_room_state()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('hosted', 'live', 'completed', 'cancelled') THEN
    INSERT INTO public.live_quiz_room_state (quiz_id, status, started_at, updated_at)
    VALUES (NEW.id, NEW.status, NEW.started_at, now())
    ON CONFLICT (quiz_id) DO UPDATE
      SET status = EXCLUDED.status,
          started_at = EXCLUDED.started_at,
          updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.live_quiz_room_state WHERE quiz_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_live_quiz_room_state ON public.live_quizzes;
CREATE TRIGGER sync_live_quiz_room_state
  AFTER INSERT OR UPDATE OF status, started_at
  ON public.live_quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_live_quiz_room_state();

INSERT INTO public.live_quiz_room_state (quiz_id, status, started_at)
SELECT id, status, started_at
FROM public.live_quizzes
WHERE status IN ('hosted', 'live', 'completed', 'cancelled')
ON CONFLICT (quiz_id) DO UPDATE
  SET status = EXCLUDED.status,
      started_at = EXCLUDED.started_at,
      updated_at = now();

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
  already_joined_value BOOLEAN := false;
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
    AND status = 'hosted'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = 'P0002';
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

  IF profile_row.college_id IS DISTINCT FROM quiz_row.college_id
     OR NULLIF(btrim(profile_row.department), '') IS NULL
     OR NULLIF(btrim(profile_row.year_of_study), '') IS NULL
     OR NULLIF(btrim(profile_row.branch), '') IS NULL
     OR NULLIF(btrim(profile_row.division), '') IS NULL
     OR NULLIF(btrim(profile_row.semester), '') IS NULL THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_departments) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_departments) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.department))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_years) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_years) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.year_of_study))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_branches) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_branches) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.branch))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_divisions) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_divisions) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.division))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_semesters) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_semesters) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.semester))
  ) THEN
    RAISE EXCEPTION 'profile_incomplete_or_ineligible' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.live_quiz_participants (quiz_id, user_id)
  VALUES (quiz_row.id, p_user_id)
  ON CONFLICT (quiz_id, user_id) DO NOTHING
  RETURNING id INTO participant_value;

  IF participant_value IS NULL THEN
    already_joined_value := true;
    SELECT id INTO participant_value
    FROM public.live_quiz_participants
    WHERE quiz_id = quiz_row.id AND user_id = p_user_id;
  END IF;

  RETURN QUERY SELECT quiz_row.id, participant_value, already_joined_value;
END;
$$;

REVOKE ALL ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_live_quiz_session(UUID, TEXT, TEXT)
  TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'The supabase_realtime publication is required for Live Quiz Arena.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'live_quiz_participants'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.live_quiz_participants';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'live_quiz_room_state'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.live_quiz_room_state';
  END IF;
END
$$;
