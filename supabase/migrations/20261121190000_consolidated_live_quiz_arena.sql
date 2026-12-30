-- ============================================================================
-- StudyMate AI: Live Quiz Arena - Consolidated Database Migration
-- Version: 20261121190000
-- Combines and hardens migrations:
--   1. 20261119190000_create_live_quiz_arena_admin.sql
--   2. 20261119195000_create_live_quiz_question_management.sql
--   3. 20261119200000_add_live_quiz_hosting_and_student_identity.sql
--   4. 20261119210000_add_live_quiz_student_attempts.sql
--   5. 20261120110000_add_live_quiz_results.sql
--   6. 20261120123000_harden_live_quiz_lifecycle.sql
--   7. 20261120140000_add_admin_invitation_and_secret_code.sql
--   8. 20261121110000_admin_three_secret_selection.sql
--
-- Security guarantees:
--   - Strict separation between admin and student authentication and authorization.
--   - Admin approval default is 'pending'; no unapproved admin can manage quizzes.
--   - Secret setup completion is decoupled from administrative authorization.
--   - Student academic identity (USN, dept, branch, div) assignable only by trusted admin.
--   - Student profile completion (name, college, year, semester, photo) preserved.
--   - Brute-force lockout enforced atomically (5 failed attempts -> 30-min lockout).
--   - Questions and answer keys protected; answer keys revoked from authenticated.
--   - Early quiz ending by admin immediately finalizes in-progress attempts.
--   - Quiz cancellation preserves attempt/response history with score calculation.
--   - All SECURITY DEFINER functions use SET search_path = ''.
--   - Storage, Realtime, and pg_cron configurations include non-fatal fallbacks.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. PREREQUISITES & EXTENSIONS
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
-- pg_cron extension enrollment (non-fatal if unavailable)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron extension could not be loaded; automatic background scheduling may be unavailable in this environment.';
END $$;
-- 1. Ensure public.colleges exists
CREATE TABLE IF NOT EXISTS public.colleges (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  city TEXT NOT NULL,
  aishe_code TEXT NOT NULL UNIQUE,
  college_type TEXT NOT NULL DEFAULT 'Engineering Institution',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_colleges_name_search ON public.colleges USING gin (to_tsvector('english', name));
CREATE INDEX IF NOT EXISTS idx_colleges_state ON public.colleges (state);
CREATE INDEX IF NOT EXISTS idx_colleges_city ON public.colleges (city);
CREATE INDEX IF NOT EXISTS idx_colleges_aishe_code ON public.colleges (aishe_code);
ALTER TABLE public.colleges ENABLE ROW LEVEL SECURITY;
-- Least-privilege grants on public.colleges:
-- PUBLIC, anon, and authenticated users retain SELECT only for directory lookups.
-- Direct modifications/DDL privileges (DELETE, TRUNCATE, REFERENCES, TRIGGER, INSERT, UPDATE) revoked from anon and authenticated.
-- Full administrative privileges preserved for postgres and service_role.
REVOKE ALL ON TABLE public.colleges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.colleges TO anon, authenticated;
GRANT ALL ON TABLE public.colleges TO postgres, service_role;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'colleges'
      AND policyname = 'Public read access to colleges directory'
  ) THEN
    CREATE POLICY "Public read access to colleges directory"
      ON public.colleges FOR SELECT
      USING (true);
  END IF;
END $$;
-- 2. Extend public.profiles for academic identity
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS college_id TEXT REFERENCES public.colleges(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS usn TEXT,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS branch TEXT,
  ADD COLUMN IF NOT EXISTS division TEXT;
CREATE INDEX IF NOT EXISTS idx_profiles_college_id ON public.profiles (college_id);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'profiles_live_quiz_usn_nonempty'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_live_quiz_usn_nonempty
      CHECK (usn IS NULL OR length(btrim(usn)) > 0);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS profiles_college_normalized_usn_key
  ON public.profiles (college_id, lower(btrim(usn)))
  WHERE usn IS NOT NULL AND btrim(usn) <> '';
-- Ensure public.profiles has baseline RLS enabled and user-scoped policies
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
-- Least-privilege grants on public.profiles:
-- Authenticated users retain SELECT, INSERT, and UPDATE only, strictly scoped by RLS.
-- Unnecessary direct grants (DELETE, TRUNCATE, REFERENCES, TRIGGER) revoked from anon and authenticated.
-- Full administrative privileges preserved for postgres and service_role.
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.profiles FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO postgres, service_role;
DO $$
BEGIN
  -- 1. SELECT policy check (recognizes 'Users can view own profile' or 'Users can view their own profile')
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname IN ('Users can view own profile', 'Users can view their own profile')
  ) THEN
    CREATE POLICY "Users can view own profile"
      ON public.profiles FOR SELECT TO authenticated
      USING (auth.uid() = id);
  END IF;

  -- 2. UPDATE policy check (recognizes 'Users can update own profile' or 'Users can update their own profile')
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname IN ('Users can update own profile', 'Users can update their own profile')
  ) THEN
    CREATE POLICY "Users can update own profile"
      ON public.profiles FOR UPDATE TO authenticated
      USING (auth.uid() = id)
      WITH CHECK (auth.uid() = id);
  END IF;

  -- 3. INSERT policy check (recognizes 'Users can insert own profile' or 'Users can insert their own profile')
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname IN ('Users can insert own profile', 'Users can insert their own profile')
  ) THEN
    CREATE POLICY "Users can insert own profile"
      ON public.profiles FOR INSERT TO authenticated
      WITH CHECK (auth.uid() = id);
  END IF;
END $$;
-- Academic identity protection trigger on public.profiles
-- Allows student profile completion (name, college_name, college_id, year_of_study, semester, avatar_url)
-- Strictly restricts USN, department, branch, division assignment/modification to trusted admin/service role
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

  IF TG_OP = 'INSERT' THEN
    IF NOT trusted_assignment AND (
      NEW.usn IS NOT NULL
      OR NEW.department IS NOT NULL
      OR NEW.branch IS NOT NULL
      OR NEW.division IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Academic identity assignment (USN/department/branch/division) requires a trusted administrative process'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NOT trusted_assignment THEN
      IF (
        NEW.usn IS DISTINCT FROM OLD.usn
        OR NEW.department IS DISTINCT FROM OLD.department
        OR NEW.branch IS DISTINCT FROM OLD.branch
        OR NEW.division IS DISTINCT FROM OLD.division
      ) THEN
        RAISE EXCEPTION 'Academic identity modifications (USN/department/branch/division) require a trusted administrative process'
          USING ERRCODE = '42501';
      END IF;

      -- If USN was already locked to a college, student cannot change college_id on their own
      IF OLD.usn IS NOT NULL AND NEW.college_id IS DISTINCT FROM OLD.college_id THEN
        RAISE EXCEPTION 'College affiliation cannot be changed once an official USN is assigned'
          USING ERRCODE = '42501';
      END IF;
    END IF;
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
-- ----------------------------------------------------------------------------
-- 1. LIVE QUIZ ADMIN COLLEGES & MEMBERSHIPS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_admin_colleges (
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'revoked')),
  secret_code_hash TEXT,
  secret_code_salt TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  invited_by UUID REFERENCES auth.users(id),
  invited_at TIMESTAMPTZ,
  approved_by UUID REFERENCES auth.users(id),
  approved_at TIMESTAMPTZ,
  admin_id TEXT,
  pending_secret_options JSONB,
  pending_secret_expires_at TIMESTAMPTZ,
  secret_selected_at TIMESTAMPTZ,
  secret_setup_completed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, college_id)
);
-- Backfill legacy records if any exist without status
UPDATE public.live_quiz_admin_colleges
SET status = 'approved'
WHERE status IS NULL;
-- Backfill secret_setup_completed for existing configured records
UPDATE public.live_quiz_admin_colleges
SET secret_setup_completed = true
WHERE secret_code_hash IS NOT NULL AND secret_setup_completed = false;
CREATE INDEX IF NOT EXISTS live_quiz_admin_colleges_status_idx
  ON public.live_quiz_admin_colleges (status);
CREATE INDEX IF NOT EXISTS live_quiz_admin_colleges_user_id_idx
  ON public.live_quiz_admin_colleges (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS live_quiz_admin_colleges_admin_id_idx
  ON public.live_quiz_admin_colleges (admin_id)
  WHERE admin_id IS NOT NULL;
ALTER TABLE public.live_quiz_admin_colleges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_admin_colleges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_admin_colleges TO authenticated;
GRANT ALL ON public.live_quiz_admin_colleges TO service_role;
DROP POLICY IF EXISTS "Admins read their own college memberships" ON public.live_quiz_admin_colleges;
CREATE POLICY "Admins read their own college memberships"
  ON public.live_quiz_admin_colleges FOR SELECT TO authenticated
  USING (user_id = auth.uid());
-- Helper functions for admin authorization (Strictly requires status = 'approved')
CREATE OR REPLACE FUNCTION public.is_live_quiz_admin_for_college(p_college_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_college_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.live_quiz_admin_colleges AS membership
      WHERE membership.user_id = auth.uid()
        AND membership.college_id = p_college_id
        AND membership.status = 'approved'
    )
$$;
REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) TO service_role;
-- ----------------------------------------------------------------------------
-- 2. COLLEGE ADMIN INVITATIONS & LOGIN ATTEMPTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.college_admin_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (length(btrim(email)) > 0),
  invitation_code_hash TEXT NOT NULL,
  invitation_code_salt TEXT NOT NULL,
  invited_by UUID NOT NULL REFERENCES auth.users(id),
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by UUID REFERENCES auth.users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'used', 'expired', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.college_admin_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.college_admin_invitations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.college_admin_invitations TO service_role;
CREATE INDEX IF NOT EXISTS college_admin_invitations_college_idx
  ON public.college_admin_invitations (college_id);
CREATE INDEX IF NOT EXISTS college_admin_invitations_email_idx
  ON public.college_admin_invitations (email);
CREATE INDEX IF NOT EXISTS college_admin_invitations_status_idx
  ON public.college_admin_invitations (status);
CREATE TABLE IF NOT EXISTS public.college_admin_login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE CASCADE,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  success BOOLEAN NOT NULL DEFAULT false,
  failure_reason TEXT,
  ip_address TEXT,
  user_agent TEXT
);
ALTER TABLE public.college_admin_login_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.college_admin_login_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.college_admin_login_attempts TO service_role;
CREATE INDEX IF NOT EXISTS college_admin_login_attempts_user_idx
  ON public.college_admin_login_attempts (user_id, attempted_at DESC);
CREATE INDEX IF NOT EXISTS college_admin_login_attempts_college_idx
  ON public.college_admin_login_attempts (college_id, attempted_at DESC);
-- Brute-force rate limiting helper functions
CREATE OR REPLACE FUNCTION public.record_admin_failed_attempt(
  p_user_id UUID,
  p_college_id TEXT,
  p_attempted_at TIMESTAMPTZ,
  p_failure_reason TEXT,
  p_max_attempts INT,
  p_lockout_minutes INT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_new_failures INT;
  v_lockout_until TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_college_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.college_admin_login_attempts (
    user_id, college_id, attempted_at, success, failure_reason
  )
  VALUES (
    p_user_id, p_college_id, COALESCE(p_attempted_at, clock_timestamp()), false, p_failure_reason
  );

  UPDATE public.live_quiz_admin_colleges
  SET failed_attempts = failed_attempts + 1
  WHERE user_id = p_user_id AND college_id = p_college_id
  RETURNING failed_attempts INTO v_new_failures;

  IF v_new_failures >= p_max_attempts THEN
    v_lockout_until := COALESCE(p_attempted_at, clock_timestamp()) + (p_lockout_minutes || ' minutes')::INTERVAL;
    UPDATE public.live_quiz_admin_colleges
    SET locked_until = v_lockout_until
    WHERE user_id = p_user_id AND college_id = p_college_id;
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION public.reset_admin_failed_attempts(
  p_user_id UUID,
  p_college_id TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL OR p_college_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.live_quiz_admin_colleges
  SET failed_attempts = 0, locked_until = NULL
  WHERE user_id = p_user_id AND college_id = p_college_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_admin_failed_attempt(UUID, TEXT, TIMESTAMPTZ, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_admin_failed_attempt(UUID, TEXT, TIMESTAMPTZ, TEXT, INT, INT) TO service_role;
REVOKE ALL ON FUNCTION public.reset_admin_failed_attempts(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_admin_failed_attempts(UUID, TEXT) TO service_role;
-- ----------------------------------------------------------------------------
-- 3. AUDIENCE CATALOG
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_audience_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  department TEXT NOT NULL CHECK (length(btrim(department)) > 0),
  year_of_study TEXT NOT NULL CHECK (length(btrim(year_of_study)) > 0),
  branch TEXT NOT NULL CHECK (length(btrim(branch)) > 0),
  division TEXT NOT NULL CHECK (length(btrim(division)) > 0),
  semester TEXT NOT NULL CHECK (length(btrim(semester)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_audience_catalog_cohort_key
    UNIQUE (college_id, department, year_of_study, branch, division, semester)
);
CREATE INDEX IF NOT EXISTS live_quiz_audience_catalog_college_idx
  ON public.live_quiz_audience_catalog (college_id);
ALTER TABLE public.live_quiz_audience_catalog ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_audience_catalog FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_audience_catalog TO authenticated;
GRANT ALL ON public.live_quiz_audience_catalog TO service_role;
DROP POLICY IF EXISTS "College admins read audience catalog" ON public.live_quiz_audience_catalog;
CREATE POLICY "College admins read audience catalog"
  ON public.live_quiz_audience_catalog FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(college_id));
-- ----------------------------------------------------------------------------
-- 4. LIVE QUIZZES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1200),
  subject TEXT NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 120),
  instructions TEXT NOT NULL DEFAULT '' CHECK (length(instructions) <= 1200),
  audience_departments TEXT[] NOT NULL DEFAULT '{}',
  audience_years TEXT[] NOT NULL DEFAULT '{}',
  audience_branches TEXT[] NOT NULL DEFAULT '{}',
  audience_divisions TEXT[] NOT NULL DEFAULT '{}',
  audience_semesters TEXT[] NOT NULL DEFAULT '{}',
  attempt_duration_minutes INTEGER NOT NULL CHECK (attempt_duration_minutes BETWEEN 1 AND 300),
  scheduled_start_at TIMESTAMPTZ NOT NULL,
  scheduled_end_at TIMESTAMPTZ NOT NULL,
  total_marks NUMERIC(10, 2) NOT NULL CHECK (total_marks > 0),
  question_count INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 200),
  marks_per_question NUMERIC(8, 2) NOT NULL CHECK (marks_per_question > 0),
  negative_marking BOOLEAN NOT NULL DEFAULT false,
  negative_marks NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  result_release TEXT NOT NULL CHECK (result_release IN ('after_submission', 'after_quiz', 'manual')),
  shuffle_questions BOOLEAN NOT NULL DEFAULT true,
  shuffle_options BOOLEAN NOT NULL DEFAULT false,
  attempt_limit INTEGER NOT NULL DEFAULT 1 CHECK (attempt_limit = 1),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'hosted', 'live', 'completed', 'cancelled')),
  join_code TEXT,
  hosted_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  join_closed_at TIMESTAMPTZ,
  results_released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quizzes_total_marks_match_question_marks
    CHECK (total_marks = question_count * marks_per_question),
  CONSTRAINT live_quizzes_negative_marking_config
    CHECK (
      (negative_marking AND negative_marks <= marks_per_question)
      OR (NOT negative_marking AND negative_marks = 0)
    ),
  CONSTRAINT live_quizzes_schedule_check
    CHECK (scheduled_end_at > scheduled_start_at)
);
CREATE INDEX IF NOT EXISTS live_quizzes_college_status_created_idx
  ON public.live_quizzes (college_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS live_quizzes_created_by_created_idx
  ON public.live_quizzes (created_by, created_at DESC);
CREATE INDEX IF NOT EXISTS live_quizzes_status_schedule_end_idx
  ON public.live_quizzes (status, scheduled_end_at);
CREATE UNIQUE INDEX IF NOT EXISTS live_quizzes_active_join_code_key
  ON public.live_quizzes (join_code)
  WHERE join_code IS NOT NULL AND status IN ('hosted', 'live');
ALTER TABLE public.live_quizzes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quizzes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quizzes TO authenticated;
GRANT ALL ON public.live_quizzes TO service_role;
DROP POLICY IF EXISTS "College admins read their live quizzes" ON public.live_quizzes;
CREATE POLICY "College admins read their live quizzes"
  ON public.live_quizzes FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(college_id));
DROP POLICY IF EXISTS "College admins create their live quizzes" ON public.live_quizzes;
CREATE POLICY "College admins create their live quizzes"
  ON public.live_quizzes FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND status = 'draft'
    AND public.is_live_quiz_admin_for_college(college_id)
  );
DROP POLICY IF EXISTS "College admins update their live quiz drafts" ON public.live_quizzes;
CREATE POLICY "College admins update their live quiz drafts"
  ON public.live_quizzes FOR UPDATE TO authenticated
  USING (status = 'draft' AND public.is_live_quiz_admin_for_college(college_id))
  WITH CHECK (status = 'draft' AND public.is_live_quiz_admin_for_college(college_id));
DROP POLICY IF EXISTS "College admins delete their live quiz drafts" ON public.live_quizzes;
CREATE POLICY "College admins delete their live quiz drafts"
  ON public.live_quizzes FOR DELETE TO authenticated
  USING (status = 'draft' AND public.is_live_quiz_admin_for_college(college_id));
-- Helper function for quiz-specific admin verification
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
        AND membership.status = 'approved'
    )
$$;
REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_quiz(UUID) TO service_role;
-- ----------------------------------------------------------------------------
-- 5. PARTICIPANTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  normalized_usn TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_participants_quiz_user_key UNIQUE (quiz_id, user_id),
  CONSTRAINT live_quiz_participants_id_quiz_key UNIQUE (id, quiz_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS live_quiz_participants_quiz_usn_key
  ON public.live_quiz_participants (quiz_id, normalized_usn)
  WHERE normalized_usn IS NOT NULL;
ALTER TABLE public.live_quiz_participants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_participants TO authenticated;
GRANT ALL ON public.live_quiz_participants TO service_role;
DROP POLICY IF EXISTS "Arena members read quiz participants" ON public.live_quiz_participants;
CREATE POLICY "Arena members read quiz participants"
  ON public.live_quiz_participants FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_live_quiz_admin_for_quiz(quiz_id)
  );
-- Policy on live_quizzes allowing students to read quizzes they have joined
DROP POLICY IF EXISTS "Students read live quizzes they joined" ON public.live_quizzes;
CREATE POLICY "Students read live quizzes they joined"
  ON public.live_quizzes FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_participants AS p
      WHERE p.quiz_id = live_quizzes.id
        AND p.user_id = auth.uid()
    )
  );
-- ----------------------------------------------------------------------------
-- 6. ROOM STATE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_room_state (
  quiz_id UUID PRIMARY KEY REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('hosted', 'live', 'completed', 'cancelled')),
  started_at TIMESTAMPTZ,
  scheduled_start_at TIMESTAMPTZ,
  scheduled_end_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.live_quiz_room_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_room_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_room_state TO authenticated;
GRANT ALL ON public.live_quiz_room_state TO service_role;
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
    INSERT INTO public.live_quiz_room_state (
      quiz_id, status, started_at, scheduled_start_at, scheduled_end_at, updated_at
    )
    VALUES (
      NEW.id, NEW.status, NEW.started_at, NEW.scheduled_start_at, NEW.scheduled_end_at, now()
    )
    ON CONFLICT (quiz_id) DO UPDATE
      SET status = EXCLUDED.status,
          started_at = EXCLUDED.started_at,
          scheduled_start_at = EXCLUDED.scheduled_start_at,
          scheduled_end_at = EXCLUDED.scheduled_end_at,
          updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.live_quiz_room_state WHERE quiz_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sync_live_quiz_room_state ON public.live_quizzes;
CREATE TRIGGER sync_live_quiz_room_state
  AFTER INSERT OR UPDATE OF status, started_at, scheduled_start_at, scheduled_end_at
  ON public.live_quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_live_quiz_room_state();
-- ----------------------------------------------------------------------------
-- 7. QUESTIONS & ANSWER KEYS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  question_text TEXT NOT NULL CHECK (length(btrim(question_text)) BETWEEN 1 AND 2000),
  options JSONB NOT NULL CHECK (
    CASE
      WHEN jsonb_typeof(options) = 'array' THEN jsonb_array_length(options) = 4
      ELSE false
    END
  ),
  marks NUMERIC(8, 2) NOT NULL CHECK (marks > 0),
  negative_marks NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
  question_image_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_questions_quiz_position_key UNIQUE (quiz_id, position),
  CONSTRAINT live_quiz_questions_id_quiz_key UNIQUE (id, quiz_id)
);
CREATE INDEX IF NOT EXISTS live_quiz_questions_quiz_position_idx
  ON public.live_quiz_questions (quiz_id, position);
CREATE TABLE IF NOT EXISTS public.live_quiz_answer_keys (
  question_id UUID PRIMARY KEY,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  correct_option SMALLINT NOT NULL CHECK (correct_option BETWEEN 0 AND 3),
  explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_answer_keys_question_quiz_fkey
    FOREIGN KEY (question_id, quiz_id)
    REFERENCES public.live_quiz_questions (id, quiz_id) ON DELETE CASCADE
);
ALTER TABLE public.live_quiz_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_quiz_answer_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_questions, public.live_quiz_answer_keys
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quiz_questions TO authenticated;
GRANT ALL ON public.live_quiz_questions, public.live_quiz_answer_keys TO service_role;
-- College admins may read questions for their college drafts/quizzes
DROP POLICY IF EXISTS "College admins read their live quiz questions" ON public.live_quiz_questions;
CREATE POLICY "College admins read their live quiz questions"
  ON public.live_quiz_questions FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.live_quizzes AS quiz
    WHERE quiz.id = live_quiz_questions.quiz_id
      AND public.is_live_quiz_admin_for_college(quiz.college_id)
  ));
-- Answer keys table is strictly accessible ONLY to service_role (NO authenticated SELECT policy)

-- ----------------------------------------------------------------------------
-- 8. STUDENT ATTEMPTS & RESPONSES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  participant_id UUID NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'timed_out')),
  question_order UUID[] NOT NULL,
  option_order JSONB NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  deadline_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  score NUMERIC(10, 2),
  CONSTRAINT live_quiz_attempts_participant_quiz_fkey
    FOREIGN KEY (participant_id, quiz_id)
    REFERENCES public.live_quiz_participants (id, quiz_id) ON DELETE CASCADE,
  CONSTRAINT live_quiz_attempts_quiz_attempt_key
    UNIQUE (id, quiz_id),
  CONSTRAINT live_quiz_attempts_participant_number_key
    UNIQUE (participant_id, attempt_number),
  CONSTRAINT live_quiz_attempts_participant_once_key
    UNIQUE (participant_id),
  CONSTRAINT live_quiz_attempts_submission_state_check
    CHECK (
      (status = 'in_progress' AND submitted_at IS NULL AND score IS NULL)
      OR (status IN ('submitted', 'timed_out') AND submitted_at IS NOT NULL AND score IS NOT NULL)
    ),
  CONSTRAINT live_quiz_attempts_deadline_check CHECK (deadline_at > started_at)
);
CREATE INDEX IF NOT EXISTS live_quiz_attempts_deadline_idx
  ON public.live_quiz_attempts (deadline_at)
  WHERE status = 'in_progress';
CREATE INDEX IF NOT EXISTS live_quiz_attempts_quiz_status_idx
  ON public.live_quiz_attempts (quiz_id, status);
CREATE TABLE IF NOT EXISTS public.live_quiz_attempt_responses (
  attempt_id UUID NOT NULL,
  quiz_id UUID NOT NULL,
  question_id UUID NOT NULL,
  selected_option SMALLINT CHECK (selected_option BETWEEN 0 AND 3),
  saved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (attempt_id, question_id),
  FOREIGN KEY (attempt_id, quiz_id)
    REFERENCES public.live_quiz_attempts (id, quiz_id) ON DELETE CASCADE,
  FOREIGN KEY (question_id, quiz_id)
    REFERENCES public.live_quiz_questions (id, quiz_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS live_quiz_attempt_responses_quiz_idx
  ON public.live_quiz_attempt_responses (quiz_id, question_id);
ALTER TABLE public.live_quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_quiz_attempt_responses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_attempts, public.live_quiz_attempt_responses
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.live_quiz_attempts, public.live_quiz_attempt_responses TO service_role;
-- ----------------------------------------------------------------------------
-- 9. LIVE QUIZ RESULTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_quiz_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  participant_id UUID NOT NULL,
  attempt_id UUID NOT NULL,
  submission_status TEXT NOT NULL CHECK (submission_status IN ('submitted', 'timed_out')),
  correct_answers INTEGER NOT NULL CHECK (correct_answers >= 0),
  incorrect_answers INTEGER NOT NULL CHECK (incorrect_answers >= 0),
  unanswered_questions INTEGER NOT NULL CHECK (unanswered_questions >= 0),
  marks_obtained NUMERIC(10, 2) NOT NULL CHECK (marks_obtained >= 0),
  total_marks NUMERIC(10, 2) NOT NULL CHECK (total_marks > 0),
  accuracy_percentage NUMERIC(5, 2) NOT NULL CHECK (accuracy_percentage BETWEEN 0 AND 100),
  time_taken_ms INTEGER NOT NULL CHECK (time_taken_ms >= 0),
  submitted_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT live_quiz_results_participant_once_key UNIQUE (participant_id),
  CONSTRAINT live_quiz_results_attempt_once_key UNIQUE (attempt_id),
  CONSTRAINT live_quiz_results_participant_quiz_fkey
    FOREIGN KEY (participant_id, quiz_id)
    REFERENCES public.live_quiz_participants (id, quiz_id) ON DELETE CASCADE,
  CONSTRAINT live_quiz_results_attempt_quiz_fkey
    FOREIGN KEY (attempt_id, quiz_id)
    REFERENCES public.live_quiz_attempts (id, quiz_id) ON DELETE CASCADE,
  CONSTRAINT live_quiz_results_answer_count_check
    CHECK (correct_answers + incorrect_answers + unanswered_questions > 0)
);
CREATE INDEX IF NOT EXISTS live_quiz_results_quiz_score_idx
  ON public.live_quiz_results (quiz_id, marks_obtained DESC, time_taken_ms, submitted_at);
ALTER TABLE public.live_quiz_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_results FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.live_quiz_results TO service_role;
-- ----------------------------------------------------------------------------
-- 10. SECURITY DEFINER ROUTINES & LIFECYCLE MANAGEMENT
-- ----------------------------------------------------------------------------

-- Enforce question config consistency trigger
CREATE OR REPLACE FUNCTION public.enforce_live_quiz_question_config()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  saved_count INTEGER;
  saved_marks NUMERIC(10, 2);
BEGIN
  SELECT count(*)::INTEGER, coalesce(sum(question.marks), 0)
  INTO saved_count, saved_marks
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = NEW.id;

  IF saved_count > NEW.question_count
     OR saved_marks > NEW.total_marks
     OR (saved_count = NEW.question_count AND saved_marks <> NEW.total_marks) THEN
    RAISE EXCEPTION 'quiz_settings_conflict_with_saved_questions'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS live_quiz_question_config_guard ON public.live_quizzes;
CREATE TRIGGER live_quiz_question_config_guard
  BEFORE UPDATE OF question_count, total_marks ON public.live_quizzes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_live_quiz_question_config();
-- Atomic question set persistence
CREATE OR REPLACE FUNCTION public.save_live_quiz_question_set(
  p_quiz_id UUID,
  p_user_id UUID,
  p_questions JSONB
)
RETURNS TABLE (saved_count INTEGER, saved_marks NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  question_value JSONB;
  normalized_questions JSONB := '[]'::JSONB;
  question_id UUID;
  question_text_value TEXT;
  options_value JSONB;
  option_count INTEGER;
  correct_option_value INTEGER;
  marks_value NUMERIC;
  negative_marks_value NUMERIC;
  difficulty_value TEXT;
  explanation_value TEXT;
  image_path_value TEXT;
  correct_option_numeric NUMERIC;
  total_marks_value NUMERIC(10, 2) := 0;
  question_count_value INTEGER := 0;
  seen_question_ids UUID[] := '{}';
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF quiz_row.status <> 'draft' THEN
    RAISE EXCEPTION 'quiz_not_editable' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_questions) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_question_set' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_questions) > quiz_row.question_count THEN
    RAISE EXCEPTION 'question_count_exceeded' USING ERRCODE = '22023';
  END IF;

  FOR question_value IN
    SELECT item.value FROM jsonb_array_elements(p_questions) AS item(value)
  LOOP
    question_text_value := nullif(btrim(question_value ->> 'question_text'), '');
    options_value := question_value -> 'options';
    difficulty_value := question_value ->> 'difficulty';
    explanation_value := coalesce(question_value ->> 'explanation', '');
    image_path_value := nullif(question_value ->> 'question_image_path', '');
    IF question_value ? 'question_image_path'
       AND jsonb_typeof(question_value -> 'question_image_path') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_question_image' USING ERRCODE = '22023';
    END IF;

    IF question_text_value IS NULL OR length(question_text_value) > 2000
       OR jsonb_typeof(question_value -> 'question_text') IS DISTINCT FROM 'string'
       OR jsonb_typeof(question_value -> 'correct_option') IS DISTINCT FROM 'number'
       OR jsonb_typeof(question_value -> 'marks') IS DISTINCT FROM 'number'
       OR (question_value ? 'negative_marks' AND jsonb_typeof(question_value -> 'negative_marks') NOT IN ('number', 'null'))
       OR (question_value ? 'explanation' AND jsonb_typeof(question_value -> 'explanation') NOT IN ('string', 'null'))
       OR difficulty_value IS NULL
       OR difficulty_value NOT IN ('beginner', 'intermediate', 'advanced')
       OR length(explanation_value) > 2000 THEN
      RAISE EXCEPTION 'invalid_question' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(options_value) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(options_value) <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    SELECT count(DISTINCT lower(btrim(item.option_value #>> '{}'))) INTO option_count
    FROM jsonb_array_elements(options_value) AS item(option_value)
    WHERE jsonb_typeof(item.option_value) = 'string'
      AND length(btrim(item.option_value #>> '{}')) BETWEEN 1 AND 500;
    IF option_count <> 4 THEN
      RAISE EXCEPTION 'invalid_question_options' USING ERRCODE = '22023';
    END IF;

    correct_option_numeric := (question_value ->> 'correct_option')::NUMERIC;
    IF correct_option_numeric <> trunc(correct_option_numeric)
       OR correct_option_numeric NOT BETWEEN 0 AND 3 THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;
    correct_option_value := correct_option_numeric::INTEGER;
    marks_value := (question_value ->> 'marks')::NUMERIC;
    negative_marks_value := coalesce((question_value ->> 'negative_marks')::NUMERIC, 0);
    IF marks_value IS NULL
       OR marks_value <= 0
       OR marks_value <> round(marks_value, 2)
       OR negative_marks_value < 0
       OR negative_marks_value <> round(negative_marks_value, 2)
       OR (quiz_row.negative_marking AND negative_marks_value > marks_value)
       OR (NOT quiz_row.negative_marking AND negative_marks_value <> 0) THEN
      RAISE EXCEPTION 'invalid_question_marks_or_answer' USING ERRCODE = '22023';
    END IF;

    IF image_path_value IS NOT NULL AND (
      length(image_path_value) > 512
      OR split_part(image_path_value, '/', 1) <> p_quiz_id::TEXT
      OR split_part(image_path_value, '/', 2) = ''
      OR split_part(image_path_value, '/', 3) = ''
      OR split_part(image_path_value, '/', 4) <> ''
      OR NOT EXISTS (
        SELECT 1 FROM storage.objects AS object
        WHERE object.bucket_id = 'live-quiz-images'
          AND object.name = image_path_value
      )
    ) THEN
      RAISE EXCEPTION 'invalid_question_image' USING ERRCODE = '22023';
    END IF;

    IF question_value ? 'id' AND jsonb_typeof(question_value -> 'id') <> 'null' THEN
      IF jsonb_typeof(question_value -> 'id') IS DISTINCT FROM 'string'
         OR question_value ->> 'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_question_id' USING ERRCODE = '22023';
      END IF;
      question_id := (question_value ->> 'id')::UUID;
      IF question_id = ANY(seen_question_ids) OR EXISTS (
        SELECT 1 FROM public.live_quiz_questions AS existing
        WHERE existing.id = question_id AND existing.quiz_id <> p_quiz_id
      ) THEN
        RAISE EXCEPTION 'duplicate_question_id' USING ERRCODE = '22023';
      END IF;
    ELSE
      question_id := gen_random_uuid();
    END IF;
    seen_question_ids := array_append(seen_question_ids, question_id);

    question_count_value := question_count_value + 1;
    total_marks_value := total_marks_value + marks_value;
    normalized_questions := normalized_questions || jsonb_build_array(
      jsonb_set(question_value, '{id}', to_jsonb(question_id::TEXT), true)
    );
  END LOOP;

  IF total_marks_value > quiz_row.total_marks
     OR (question_count_value = quiz_row.question_count AND total_marks_value <> quiz_row.total_marks) THEN
    RAISE EXCEPTION 'question_marks_inconsistent' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.live_quiz_answer_keys WHERE quiz_id = p_quiz_id;
  DELETE FROM public.live_quiz_questions WHERE quiz_id = p_quiz_id;

  question_count_value := 0;
  FOR question_value IN
    SELECT item.value FROM jsonb_array_elements(normalized_questions) AS item(value)
  LOOP
    question_id := (question_value ->> 'id')::UUID;
    question_count_value := question_count_value + 1;
    INSERT INTO public.live_quiz_questions (
      id, quiz_id, position, question_text, options, marks, negative_marks,
      difficulty, question_image_path, updated_at
    ) VALUES (
      question_id,
      p_quiz_id,
      question_count_value - 1,
      btrim(question_value ->> 'question_text'),
      question_value -> 'options',
      (question_value ->> 'marks')::NUMERIC,
      coalesce((question_value ->> 'negative_marks')::NUMERIC, 0),
      question_value ->> 'difficulty',
      nullif(question_value ->> 'question_image_path', ''),
      now()
    );
    INSERT INTO public.live_quiz_answer_keys (
      question_id, quiz_id, correct_option, explanation
    ) VALUES (
      question_id,
      p_quiz_id,
      (question_value ->> 'correct_option')::SMALLINT,
      coalesce(question_value ->> 'explanation', '')
    );
  END LOOP;

  UPDATE public.live_quizzes
  SET updated_at = now()
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT question_count_value, total_marks_value;
END;
$$;
REVOKE ALL ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_question_set(UUID, UUID, JSONB) TO service_role;
-- Enforce participant join window trigger
CREATE OR REPLACE FUNCTION public.enforce_live_quiz_join_window()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = NEW.quiz_id
  FOR UPDATE;

  IF NOT FOUND
     OR quiz_row.status <> 'hosted'
     OR quiz_row.join_closed_at IS NOT NULL
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'quiz_not_available' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS live_quiz_participant_join_window ON public.live_quiz_participants;
CREATE TRIGGER live_quiz_participant_join_window
  BEFORE INSERT ON public.live_quiz_participants
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_live_quiz_join_window();
-- Join live quiz session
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
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_years) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_years) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.year_of_study))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_branches) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_branches) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.branch))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_divisions) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_divisions) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.division))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  IF cardinality(quiz_row.audience_semesters) > 0 AND NOT EXISTS (
    SELECT 1 FROM unnest(quiz_row.audience_semesters) AS selected(value)
    WHERE lower(btrim(selected.value)) = lower(btrim(profile_row.semester))
  ) THEN
    RAISE EXCEPTION 'audience_ineligible' USING ERRCODE = '42501';
  END IF;

  normalized_usn_value := lower(btrim(profile_row.usn));

  SELECT id
  INTO participant_value
  FROM public.live_quiz_participants
  WHERE quiz_id = quiz_row.id
    AND user_id = p_user_id;

  IF FOUND THEN
    already_joined_value := true;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.live_quiz_participants
      WHERE quiz_id = quiz_row.id
        AND normalized_usn = normalized_usn_value
        AND user_id <> p_user_id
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
-- Host live quiz
CREATE OR REPLACE FUNCTION public.host_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID,
  p_join_code TEXT
)
RETURNS TABLE (quiz_id UUID, status TEXT, join_code TEXT, hosted_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  host_time TIMESTAMPTZ;
  question_count_value INTEGER;
  answer_key_count INTEGER;
  question_marks NUMERIC(10, 2);
BEGIN
  IF p_quiz_id IS NULL
     OR p_user_id IS NULL
     OR p_join_code IS NULL
     OR p_join_code !~ '^[A-HJ-NP-Z2-9]{12}$' THEN
    RAISE EXCEPTION 'invalid_host_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status <> 'draft' THEN
    RAISE EXCEPTION 'quiz_not_draft' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::INTEGER, coalesce(sum(question.marks), 0)
  INTO question_count_value, question_marks
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = p_quiz_id;

  SELECT count(*)::INTEGER INTO answer_key_count
  FROM public.live_quiz_answer_keys AS answer_key
  WHERE answer_key.quiz_id = p_quiz_id;

  IF question_count_value <> quiz_row.question_count
     OR answer_key_count <> quiz_row.question_count
     OR question_marks <> quiz_row.total_marks THEN
    RAISE EXCEPTION 'quiz_questions_incomplete' USING ERRCODE = '22023';
  END IF;

  host_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'hosted',
      join_code = upper(btrim(p_join_code)),
      hosted_at = host_time,
      join_closed_at = NULL,
      updated_at = host_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'hosted'::TEXT, upper(btrim(p_join_code)), host_time;
END;
$$;
REVOKE ALL ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.host_live_quiz(UUID, UUID, TEXT) TO service_role;
-- Start live quiz
CREATE OR REPLACE FUNCTION public.start_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT, started_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  start_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_start_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status <> 'hosted' THEN
    RAISE EXCEPTION 'quiz_not_hosted' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  start_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'live', started_at = start_time, updated_at = start_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'live'::TEXT, start_time;
END;
$$;
REVOKE ALL ON FUNCTION public.start_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz(UUID, UUID) TO service_role;
-- Close live quiz joins
CREATE OR REPLACE FUNCTION public.close_live_quiz_joins(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, join_closed_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  closed_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_close_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('hosted', 'live') THEN
    RAISE EXCEPTION 'quiz_not_active' USING ERRCODE = '55000';
  END IF;

  closed_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET join_closed_at = closed_time, updated_at = closed_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, closed_time;
END;
$$;
REVOKE ALL ON FUNCTION public.close_live_quiz_joins(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_live_quiz_joins(UUID, UUID) TO service_role;
-- Calculate score for a single attempt
CREATE OR REPLACE FUNCTION public.live_quiz_attempt_score(p_attempt_id UUID)
RETURNS NUMERIC
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    round(
      sum(
        CASE
          WHEN response.selected_option = answer_key.correct_option THEN question.marks
          WHEN response.selected_option IS NOT NULL AND quiz.negative_marking THEN -question.negative_marks
          ELSE 0
        END
      ),
      2
    ),
    0
  )
  FROM public.live_quiz_attempts AS attempt
  JOIN public.live_quizzes AS quiz
    ON quiz.id = attempt.quiz_id
  JOIN public.live_quiz_questions AS question
    ON question.quiz_id = attempt.quiz_id
  JOIN public.live_quiz_answer_keys AS answer_key
    ON answer_key.question_id = question.id
   AND answer_key.quiz_id = attempt.quiz_id
  LEFT JOIN public.live_quiz_attempt_responses AS response
    ON response.attempt_id = attempt.id
   AND response.question_id = question.id
   AND response.quiz_id = attempt.quiz_id
  WHERE attempt.id = p_attempt_id
$$;
REVOKE ALL ON FUNCTION public.live_quiz_attempt_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_score(UUID) TO service_role;
-- Detailed attempt evaluation
CREATE OR REPLACE FUNCTION public.live_quiz_attempt_evaluation(p_attempt_id UUID)
RETURNS TABLE (
  correct_answers INTEGER,
  incorrect_answers INTEGER,
  unanswered_questions INTEGER,
  marks_obtained NUMERIC(10, 2),
  total_marks NUMERIC(10, 2),
  accuracy_percentage NUMERIC(5, 2),
  time_taken_ms INTEGER,
  submission_status TEXT,
  submitted_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  correct_count INTEGER := 0;
  incorrect_count INTEGER := 0;
  unanswered_count INTEGER := 0;
  obtained_marks NUMERIC(10, 2) := 0;
  accuracy_value NUMERIC(5, 2) := 0;
  time_taken_value INTEGER := 0;
  question_row RECORD;
BEGIN
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF attempt_row.status = 'in_progress' OR attempt_row.submitted_at IS NULL THEN
    RAISE EXCEPTION 'attempt_in_progress' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  FOR question_row IN
    SELECT
      question.id,
      question.marks,
      question.negative_marks,
      answer_key.correct_option,
      response.selected_option
    FROM public.live_quiz_questions AS question
    JOIN public.live_quiz_answer_keys AS answer_key
      ON answer_key.question_id = question.id
     AND answer_key.quiz_id = attempt_row.quiz_id
    LEFT JOIN public.live_quiz_attempt_responses AS response
      ON response.attempt_id = attempt_row.id
     AND response.question_id = question.id
     AND response.quiz_id = attempt_row.quiz_id
    WHERE question.quiz_id = attempt_row.quiz_id
  LOOP
    IF question_row.selected_option IS NULL THEN
      unanswered_count := unanswered_count + 1;
    ELSIF question_row.selected_option = question_row.correct_option THEN
      correct_count := correct_count + 1;
      obtained_marks := obtained_marks + question_row.marks;
    ELSE
      incorrect_count := incorrect_count + 1;
      IF quiz_row.negative_marking THEN
        obtained_marks := obtained_marks - question_row.negative_marks;
      END IF;
    END IF;
  END LOOP;

  IF obtained_marks < 0 THEN
    obtained_marks := 0;
  END IF;
  obtained_marks := round(obtained_marks, 2);

  IF (correct_count + incorrect_count) > 0 THEN
    accuracy_value := round((correct_count::NUMERIC / (correct_count + incorrect_count)::NUMERIC) * 100, 2);
  ELSE
    accuracy_value := 0;
  END IF;

  time_taken_value := GREATEST(
    0,
    round(EXTRACT(EPOCH FROM (attempt_row.submitted_at - attempt_row.started_at)) * 1000)::INTEGER
  );

  RETURN QUERY SELECT
    correct_count,
    incorrect_count,
    unanswered_count,
    obtained_marks,
    quiz_row.total_marks,
    accuracy_value,
    time_taken_value,
    attempt_row.status,
    attempt_row.submitted_at;
END;
$$;
REVOKE ALL ON FUNCTION public.live_quiz_attempt_evaluation(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_evaluation(UUID) TO service_role;
-- Persist attempt evaluation into live_quiz_results
CREATE OR REPLACE FUNCTION public.record_live_quiz_attempt_result(p_attempt_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  eval_row RECORD;
  result_id UUID;
BEGIN
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF attempt_row.status = 'in_progress' OR attempt_row.submitted_at IS NULL THEN
    RAISE EXCEPTION 'attempt_in_progress' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO eval_row
  FROM public.live_quiz_attempt_evaluation(p_attempt_id);

  INSERT INTO public.live_quiz_results (
    quiz_id,
    participant_id,
    attempt_id,
    submission_status,
    correct_answers,
    incorrect_answers,
    unanswered_questions,
    marks_obtained,
    total_marks,
    accuracy_percentage,
    time_taken_ms,
    submitted_at,
    created_at
  )
  VALUES (
    attempt_row.quiz_id,
    attempt_row.participant_id,
    attempt_row.id,
    attempt_row.status,
    eval_row.correct_answers,
    eval_row.incorrect_answers,
    eval_row.unanswered_questions,
    eval_row.marks_obtained,
    eval_row.total_marks,
    eval_row.accuracy_percentage,
    eval_row.time_taken_ms,
    attempt_row.submitted_at,
    clock_timestamp()
  )
  ON CONFLICT (participant_id) DO UPDATE
    SET submission_status = EXCLUDED.submission_status,
        correct_answers = EXCLUDED.correct_answers,
        incorrect_answers = EXCLUDED.incorrect_answers,
        unanswered_questions = EXCLUDED.unanswered_questions,
        marks_obtained = EXCLUDED.marks_obtained,
        total_marks = EXCLUDED.total_marks,
        accuracy_percentage = EXCLUDED.accuracy_percentage,
        time_taken_ms = EXCLUDED.time_taken_ms,
        submitted_at = EXCLUDED.submitted_at
  RETURNING id INTO result_id;

  RETURN result_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_live_quiz_attempt_result(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_live_quiz_attempt_result(UUID) TO service_role;
-- Trigger to record result upon attempt finalization
CREATE OR REPLACE FUNCTION public.on_live_quiz_attempt_finalized()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('submitted', 'timed_out')
     AND (OLD.status = 'in_progress' OR OLD.status IS NULL)
     AND NEW.submitted_at IS NOT NULL THEN
    PERFORM public.record_live_quiz_attempt_result(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_live_quiz_attempt_finalized ON public.live_quiz_attempts;
CREATE TRIGGER on_live_quiz_attempt_finalized
  AFTER UPDATE OF status, score ON public.live_quiz_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.on_live_quiz_attempt_finalized();
-- Finalize expired attempts (cron / cleanup)
CREATE OR REPLACE FUNCTION public.finalize_expired_live_quiz_attempts(p_quiz_id UUID DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  finalized_count INTEGER := 0;
  current_count INTEGER;
BEGIN
  FOR quiz_row IN
    SELECT quiz.*
    FROM public.live_quizzes AS quiz
    WHERE (p_quiz_id IS NULL OR quiz.id = p_quiz_id)
      AND (
        EXISTS (
          SELECT 1
          FROM public.live_quiz_attempts AS attempt
          WHERE attempt.quiz_id = quiz.id
            AND attempt.status = 'in_progress'
            AND attempt.deadline_at <= clock_timestamp()
        )
        OR (
          quiz.status IN ('hosted', 'live')
          AND quiz.scheduled_end_at <= clock_timestamp()
        )
      )
    ORDER BY quiz.id
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.live_quiz_attempts AS attempt
    SET status = 'timed_out',
        submitted_at = LEAST(attempt.deadline_at, quiz_row.scheduled_end_at, clock_timestamp()),
        score = public.live_quiz_attempt_score(attempt.id)
    WHERE attempt.quiz_id = quiz_row.id
      AND attempt.status = 'in_progress'
      AND (attempt.deadline_at <= clock_timestamp() OR quiz_row.scheduled_end_at <= clock_timestamp());
    GET DIAGNOSTICS current_count = ROW_COUNT;
    finalized_count := finalized_count + current_count;

    IF quiz_row.status IN ('hosted', 'live')
       AND quiz_row.scheduled_end_at <= clock_timestamp() THEN
      UPDATE public.live_quizzes
      SET status = 'completed', updated_at = clock_timestamp()
      WHERE id = quiz_row.id AND status IN ('hosted', 'live');
    END IF;
  END LOOP;

  RETURN finalized_count;
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_expired_live_quiz_attempts(UUID) TO service_role;
-- Start attempt
CREATE OR REPLACE FUNCTION public.start_live_quiz_attempt(
  p_quiz_id UUID,
  p_user_id UUID,
  p_client_started_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  attempt_id UUID,
  participant_id UUID,
  attempt_number INTEGER,
  question_order UUID[],
  option_order JSONB,
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  already_started BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  existing_attempt public.live_quiz_attempts%ROWTYPE;
  start_time TIMESTAMPTZ;
  deadline_time TIMESTAMPTZ;
  question_order_value UUID[] := '{}';
  option_order_value JSONB := '{}'::JSONB;
  question_item RECORD;
  indexes_array INTEGER[];
  idx INTEGER;
  rand_idx INTEGER;
  swap_val INTEGER;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_attempt_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF quiz_row.status <> 'live' THEN
    RAISE EXCEPTION 'quiz_not_live' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE quiz_id = p_quiz_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_registered' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO existing_attempt
  FROM public.live_quiz_attempts
  WHERE participant_id = participant_row.id;

  IF FOUND THEN
    IF existing_attempt.status = 'in_progress'
       AND existing_attempt.deadline_at <= clock_timestamp() THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = existing_attempt.deadline_at,
          score = public.live_quiz_attempt_score(existing_attempt.id)
      WHERE id = existing_attempt.id;
      RAISE EXCEPTION 'attempt_already_submitted' USING ERRCODE = '55000';
    END IF;

    IF existing_attempt.status IN ('submitted', 'timed_out') THEN
      RAISE EXCEPTION 'attempt_already_submitted' USING ERRCODE = '55000';
    END IF;

    RETURN QUERY SELECT
      existing_attempt.id,
      existing_attempt.participant_id,
      existing_attempt.attempt_number,
      existing_attempt.question_order,
      existing_attempt.option_order,
      existing_attempt.started_at,
      existing_attempt.deadline_at,
      true;
    RETURN;
  END IF;

  start_time := clock_timestamp();
  deadline_time := LEAST(
    start_time + (quiz_row.attempt_duration_minutes || ' minutes')::INTERVAL,
    quiz_row.scheduled_end_at
  );

  IF deadline_time <= start_time THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.shuffle_questions THEN
    SELECT array_agg(q.id ORDER BY random())
    INTO question_order_value
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id;
  ELSE
    SELECT array_agg(q.id ORDER BY q.position ASC)
    INTO question_order_value
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id;
  END IF;

  FOR question_item IN
    SELECT q.id
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id
  LOOP
    indexes_array := ARRAY[0, 1, 2, 3];
    IF quiz_row.shuffle_options THEN
      FOR idx IN REVERSE 4..2 LOOP
        rand_idx := 1 + floor(random() * idx)::INTEGER;
        swap_val := indexes_array[idx];
        indexes_array[idx] := indexes_array[rand_idx];
        indexes_array[rand_idx] := swap_val;
      END LOOP;
    END IF;
    option_order_value := option_order_value || jsonb_build_object(
      question_item.id::TEXT,
      to_jsonb(ARRAY[indexes_array[1], indexes_array[2], indexes_array[3], indexes_array[4]])
    );
  END LOOP;

  INSERT INTO public.live_quiz_attempts (
    quiz_id,
    participant_id,
    attempt_number,
    status,
    question_order,
    option_order,
    started_at,
    deadline_at
  )
  VALUES (
    p_quiz_id,
    participant_row.id,
    1,
    'in_progress',
    question_order_value,
    option_order_value,
    start_time,
    deadline_time
  )
  RETURNING * INTO existing_attempt;

  RETURN QUERY SELECT
    existing_attempt.id,
    existing_attempt.participant_id,
    existing_attempt.attempt_number,
    existing_attempt.question_order,
    existing_attempt.option_order,
    existing_attempt.started_at,
    existing_attempt.deadline_at,
    false;
END;
$$;
REVOKE ALL ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz_attempt(UUID, UUID, TIMESTAMPTZ) TO service_role;
-- Save attempt response
CREATE OR REPLACE FUNCTION public.save_live_quiz_attempt_response(
  p_attempt_id UUID,
  p_user_id UUID,
  p_question_id UUID,
  p_selected_option SMALLINT
)
RETURNS TABLE (attempt_id UUID, question_id UUID, saved_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  saved_time TIMESTAMPTZ;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL OR p_question_id IS NULL THEN
    RAISE EXCEPTION 'invalid_response_request' USING ERRCODE = '22023';
  END IF;
  IF p_selected_option IS NOT NULL AND (p_selected_option < 0 OR p_selected_option > 3) THEN
    RAISE EXCEPTION 'invalid_selected_option' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF attempt_row.status <> 'in_progress'
     OR attempt_row.deadline_at <= clock_timestamp()
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = LEAST(attempt_row.deadline_at, quiz_row.scheduled_end_at, clock_timestamp()),
          score = public.live_quiz_attempt_score(attempt_row.id)
      WHERE id = attempt_row.id;
    END IF;
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_questions
    WHERE id = p_question_id AND quiz_id = attempt_row.quiz_id
  ) THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  saved_time := clock_timestamp();

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses
    WHERE attempt_id = p_attempt_id AND question_id = p_question_id;
  ELSE
    INSERT INTO public.live_quiz_attempt_responses (
      attempt_id, quiz_id, question_id, selected_option, saved_at
    )
    VALUES (
      p_attempt_id, attempt_row.quiz_id, p_question_id, p_selected_option, saved_time
    )
    ON CONFLICT (attempt_id, question_id) DO UPDATE
      SET selected_option = EXCLUDED.selected_option,
          saved_at = EXCLUDED.saved_at;
  END IF;

  RETURN QUERY SELECT p_attempt_id, p_question_id, saved_time;
END;
$$;
REVOKE ALL ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) TO service_role;
-- Submit attempt
CREATE OR REPLACE FUNCTION public.submit_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID
)
RETURNS TABLE (attempt_id UUID, status TEXT, submitted_at TIMESTAMPTZ, score NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  submission_status TEXT;
  submit_time TIMESTAMPTZ;
  calculated_score NUMERIC;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_submit_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF attempt_row.status <> 'in_progress' THEN
    RETURN QUERY SELECT attempt_row.id, attempt_row.status, attempt_row.submitted_at, attempt_row.score;
    RETURN;
  END IF;

  submit_time := clock_timestamp();
  IF submit_time > attempt_row.deadline_at OR submit_time > quiz_row.scheduled_end_at THEN
    submission_status := 'timed_out';
    submit_time := LEAST(attempt_row.deadline_at, quiz_row.scheduled_end_at, submit_time);
  ELSE
    submission_status := 'submitted';
  END IF;

  calculated_score := public.live_quiz_attempt_score(p_attempt_id);

  UPDATE public.live_quiz_attempts
  SET status = submission_status,
      submitted_at = submit_time,
      score = calculated_score
  WHERE id = p_attempt_id;

  RETURN QUERY SELECT p_attempt_id, submission_status, submit_time, calculated_score;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID) TO service_role;
-- End live quiz early (immediately finalizes all active attempts and scores them)
CREATE OR REPLACE FUNCTION public.end_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT, ended_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  end_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_parameters' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('live', 'completed') THEN
    RAISE EXCEPTION 'quiz_not_endable' USING ERRCODE = '55000';
  END IF;

  end_time := clock_timestamp();

  -- Immediately finalize all active in_progress attempts
  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'submitted',
      submitted_at = end_time,
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id
    AND attempt.status = 'in_progress';

  IF quiz_row.status = 'live' THEN
    UPDATE public.live_quizzes
    SET status = 'completed', updated_at = end_time
    WHERE id = p_quiz_id;
  END IF;

  RETURN QUERY SELECT p_quiz_id, 'completed'::TEXT, end_time;
END;
$$;
REVOKE ALL ON FUNCTION public.end_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_live_quiz(UUID, UUID) TO service_role;
-- Close live quiz (finalizes active attempts)
CREATE OR REPLACE FUNCTION public.close_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  close_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_parameters' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('hosted', 'live') THEN
    RAISE EXCEPTION 'quiz_not_closable' USING ERRCODE = '55000';
  END IF;

  close_time := clock_timestamp();

  -- Immediately finalize all active in_progress attempts
  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'submitted',
      submitted_at = close_time,
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id
    AND attempt.status = 'in_progress';

  UPDATE public.live_quizzes
  SET status = 'completed', updated_at = close_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'completed'::TEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.close_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_live_quiz(UUID, UUID) TO service_role;
-- Cancel live quiz (preserves all response and attempt history for audit)
CREATE OR REPLACE FUNCTION public.cancel_live_quiz(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  cancel_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_parameters' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status = 'cancelled' THEN
    RETURN QUERY SELECT p_quiz_id, 'cancelled'::TEXT;
    RETURN;
  END IF;
  IF quiz_row.status NOT IN ('hosted', 'live', 'completed')
     OR (
       quiz_row.status = 'completed'
       AND NOT EXISTS (
         SELECT 1 FROM public.live_quiz_attempts AS attempt
         WHERE attempt.quiz_id = p_quiz_id AND attempt.status = 'in_progress'
       )
     ) THEN
    RAISE EXCEPTION 'quiz_not_cancellable' USING ERRCODE = '55000';
  END IF;

  cancel_time := clock_timestamp();

  -- Finalize active attempts without deletion to preserve audit history
  UPDATE public.live_quiz_attempts AS attempt
  SET status = 'timed_out',
      submitted_at = cancel_time,
      score = public.live_quiz_attempt_score(attempt.id)
  WHERE attempt.quiz_id = p_quiz_id
    AND attempt.status = 'in_progress';

  UPDATE public.live_quizzes
  SET status = 'cancelled', cancelled_at = cancel_time, updated_at = cancel_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'cancelled'::TEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_live_quiz(UUID, UUID) TO service_role;
-- Release quiz results
CREATE OR REPLACE FUNCTION public.release_live_quiz_results(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, results_released_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  release_time TIMESTAMPTZ;
BEGIN
  IF p_quiz_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_release_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS membership
    WHERE membership.user_id = p_user_id
      AND membership.college_id = quiz_row.college_id
      AND membership.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.status NOT IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'quiz_not_completed' USING ERRCODE = '55000';
  END IF;

  release_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET results_released_at = release_time, updated_at = release_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, release_time;
END;
$$;
REVOKE ALL ON FUNCTION public.release_live_quiz_results(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_live_quiz_results(UUID, UUID) TO service_role;
-- ----------------------------------------------------------------------------
-- 11. STORAGE BUCKET & POLICIES
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'live-quiz-images',
  'live-quiz-images',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
DROP POLICY IF EXISTS "Live quiz admins read draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins read draft question images"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'live-quiz-images'
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );
DROP POLICY IF EXISTS "Live quiz admins upload draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins upload draft question images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'live-quiz-images'
    AND split_part(storage.objects.name, '/', 2) = auth.uid()::TEXT
    AND split_part(storage.objects.name, '/', 3) <> ''
    AND split_part(storage.objects.name, '/', 4) = ''
    AND lower(storage.extension(storage.objects.name)) IN ('jpg', 'jpeg', 'png', 'webp')
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );
DROP POLICY IF EXISTS "Live quiz admins delete draft question images" ON storage.objects;
CREATE POLICY "Live quiz admins delete draft question images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'live-quiz-images'
    AND EXISTS (
      SELECT 1 FROM public.live_quizzes AS quiz
      WHERE quiz.id::TEXT = split_part(storage.objects.name, '/', 1)
        AND quiz.status = 'draft'
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );
-- ----------------------------------------------------------------------------
-- 12. REALTIME PUBLICATION REGISTRATION
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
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
  ELSE
    RAISE NOTICE 'Publication supabase_realtime does not exist; skipping realtime publication enrollment.';
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Realtime publication enrollment encountered an issue: %; continuing without failing migration.', SQLERRM;
END
$$;
-- ----------------------------------------------------------------------------
-- 13. PG_CRON SCHEDULED JOB REGISTRATION
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  existing_job BIGINT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    FOR existing_job IN SELECT jobid FROM cron.job WHERE jobname = 'live-quiz-auto-submit'
    LOOP
      PERFORM cron.unschedule(existing_job);
    END LOOP;
    PERFORM cron.schedule(
      'live-quiz-auto-submit',
      '* * * * *',
      'SELECT public.finalize_expired_live_quiz_attempts(NULL);'
    );
  ELSE
    RAISE NOTICE 'pg_cron extension is not available; automatic minute-by-minute attempt finalization cron job skipped.';
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron job registration encountered an issue: %; continuing without failing migration.', SQLERRM;
END
$$;
