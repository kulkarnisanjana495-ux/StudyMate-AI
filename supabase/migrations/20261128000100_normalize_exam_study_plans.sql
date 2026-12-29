-- Store generated study plans and their daily tasks as owned, queryable rows.
-- Existing JSONB study_plan values remain intact for backward compatibility.
CREATE UNIQUE INDEX IF NOT EXISTS exam_timetable_exams_id_user_timetable_key
  ON public.exam_timetable_exams (id, user_id, timetable_id);

CREATE TABLE IF NOT EXISTS public.exam_study_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  timetable_id UUID NOT NULL,
  available_study_hours INTEGER NOT NULL CHECK (available_study_hours BETWEEN 1 AND 12),
  preferred_study_time TEXT NOT NULL CHECK (preferred_study_time IN (
    'Early Morning', 'Morning', 'Afternoon', 'Evening', 'Night', 'Flexible'
  )),
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_study_plans_document_owner_fk
    FOREIGN KEY (timetable_id, user_id)
    REFERENCES public.exam_timetable_documents (id, user_id) ON DELETE CASCADE,
  CONSTRAINT exam_study_plans_user_timetable_unique UNIQUE (user_id, timetable_id),
  CONSTRAINT exam_study_plans_id_user_unique UNIQUE (id, user_id)
);

CREATE TABLE IF NOT EXISTS public.exam_study_tasks (
  id TEXT PRIMARY KEY,
  study_plan_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  timetable_id UUID NOT NULL,
  exam_id UUID NOT NULL,
  scheduled_date DATE NOT NULL,
  subject TEXT NOT NULL,
  department TEXT,
  topic TEXT NOT NULL,
  task_description TEXT NOT NULL,
  task_type TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  scheduled_start_time TIME,
  scheduled_end_time TIME,
  preferred_study_time TEXT NOT NULL CHECK (preferred_study_time IN (
    'Early Morning', 'Morning', 'Afternoon', 'Evening', 'Night', 'Flexible'
  )),
  completion_status TEXT NOT NULL CHECK (completion_status IN ('pending', 'completed', 'missed')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('Easy', 'Medium', 'Difficult', 'Hard')),
  is_scheduled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_study_tasks_plan_owner_fk
    FOREIGN KEY (study_plan_id, user_id)
    REFERENCES public.exam_study_plans (id, user_id) ON DELETE CASCADE,
  CONSTRAINT exam_study_tasks_exam_owner_timetable_fk
    FOREIGN KEY (exam_id, user_id, timetable_id)
    REFERENCES public.exam_timetable_exams (id, user_id, timetable_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS exam_study_tasks_plan_day_idx
  ON public.exam_study_tasks (study_plan_id, scheduled_date, scheduled_start_time);
CREATE INDEX IF NOT EXISTS exam_study_tasks_user_exam_idx
  ON public.exam_study_tasks (user_id, exam_id);

ALTER TABLE public.exam_study_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_study_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students manage own exam study plans" ON public.exam_study_plans;
CREATE POLICY "Students manage own exam study plans"
  ON public.exam_study_plans FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Students manage own exam study tasks" ON public.exam_study_tasks;
CREATE POLICY "Students manage own exam study tasks"
  ON public.exam_study_tasks FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.exam_study_plans TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.exam_study_tasks TO authenticated;
REVOKE ALL ON public.exam_study_plans FROM anon;
REVOKE ALL ON public.exam_study_tasks FROM anon;

NOTIFY pgrst, 'reload schema';
