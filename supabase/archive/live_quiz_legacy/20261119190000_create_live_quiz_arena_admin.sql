-- Admin memberships are provisioned only through a trusted operator or service role.
CREATE TABLE IF NOT EXISTS public.live_quiz_admin_colleges (
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, college_id)
);

ALTER TABLE public.live_quiz_admin_colleges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_admin_colleges FROM PUBLIC, anon, authenticated;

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
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 300),
  total_marks NUMERIC(10, 2) NOT NULL CHECK (total_marks > 0),
  question_count INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 200),
  marks_per_question NUMERIC(8, 2) NOT NULL CHECK (marks_per_question > 0),
  negative_marking BOOLEAN NOT NULL DEFAULT false,
  negative_marks NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
  result_release TEXT NOT NULL CHECK (result_release IN ('after_submission', 'after_quiz', 'manual')),
  shuffle_questions BOOLEAN NOT NULL DEFAULT false,
  shuffle_options BOOLEAN NOT NULL DEFAULT false,
  attempt_limit INTEGER NOT NULL DEFAULT 1 CHECK (attempt_limit BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'hosted', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quizzes_total_marks_match_question_marks
    CHECK (total_marks = question_count * marks_per_question),
  CONSTRAINT live_quizzes_negative_marking_config
    CHECK (
      (negative_marking AND negative_marks <= marks_per_question)
      OR (NOT negative_marking AND negative_marks = 0)
    )
);

CREATE INDEX IF NOT EXISTS live_quizzes_college_status_created_idx
  ON public.live_quizzes (college_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS live_quizzes_created_by_created_idx
  ON public.live_quizzes (created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS public.live_quiz_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_quiz_participants_quiz_user_key UNIQUE (quiz_id, user_id)
);

ALTER TABLE public.live_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_quiz_participants ENABLE ROW LEVEL SECURITY;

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
    )
$$;

REVOKE ALL ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_live_quiz_admin_for_college(TEXT) TO authenticated;

REVOKE ALL ON public.live_quizzes, public.live_quiz_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_quizzes TO authenticated;
GRANT SELECT ON public.live_quiz_participants TO authenticated;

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

DROP POLICY IF EXISTS "College admins read participant counts" ON public.live_quiz_participants;
CREATE POLICY "College admins read participant counts"
  ON public.live_quiz_participants FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.live_quizzes AS quiz
      WHERE quiz.id = live_quiz_participants.quiz_id
        AND public.is_live_quiz_admin_for_college(quiz.college_id)
    )
  );
