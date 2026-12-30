-- Repair the exam timetable schema without dropping the table or its data.
-- The original migration is 20261009_create_exam_timetable_exams.sql.
CREATE TABLE IF NOT EXISTS public.exam_timetable_exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  subject_code TEXT,
  exam_date DATE NOT NULL,
  exam_time TEXT,
  venue TEXT,
  semester TEXT,
  exam_type TEXT,
  branch TEXT,
  source_text TEXT,
  source_file_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add any missing columns for a partially-created version of this table.
-- Existing rows are retained. Required fields are validated below before
-- NOT NULL constraints are applied, so invalid legacy data causes a clear
-- migration failure rather than being silently assigned fabricated values.
ALTER TABLE public.exam_timetable_exams
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS user_id UUID,
  ADD COLUMN IF NOT EXISTS subject TEXT,
  ADD COLUMN IF NOT EXISTS subject_code TEXT,
  ADD COLUMN IF NOT EXISTS exam_date DATE,
  ADD COLUMN IF NOT EXISTS exam_time TEXT,
  ADD COLUMN IF NOT EXISTS venue TEXT,
  ADD COLUMN IF NOT EXISTS semester TEXT,
  ADD COLUMN IF NOT EXISTS exam_type TEXT,
  ADD COLUMN IF NOT EXISTS branch TEXT,
  ADD COLUMN IF NOT EXISTS source_text TEXT,
  ADD COLUMN IF NOT EXISTS source_file_name TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.exam_timetable_exams WHERE id IS NULL) THEN
    RAISE EXCEPTION 'exam_timetable_exams contains rows without id; populate valid UUID ids before retrying this migration';
  END IF;
  IF EXISTS (SELECT 1 FROM public.exam_timetable_exams WHERE user_id IS NULL) THEN
    RAISE EXCEPTION 'exam_timetable_exams contains rows without user_id; assign each row to its real auth.users ID before retrying this migration';
  END IF;
  IF EXISTS (SELECT 1 FROM public.exam_timetable_exams WHERE subject IS NULL) THEN
    RAISE EXCEPTION 'exam_timetable_exams contains rows without subject; repair those rows before retrying this migration';
  END IF;
  IF EXISTS (SELECT 1 FROM public.exam_timetable_exams WHERE exam_date IS NULL) THEN
    RAISE EXCEPTION 'exam_timetable_exams contains rows without exam_date; repair those rows before retrying this migration';
  END IF;
END $$;

ALTER TABLE public.exam_timetable_exams
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN id SET NOT NULL,
  ALTER COLUMN user_id SET NOT NULL,
  ALTER COLUMN subject SET NOT NULL,
  ALTER COLUMN exam_date SET NOT NULL,
  ALTER COLUMN created_at SET DEFAULT NOW(),
  ALTER COLUMN created_at SET NOT NULL;

DO $$
DECLARE column_spec RECORD;
        actual_type TEXT;
BEGIN
  FOR column_spec IN
    SELECT * FROM (VALUES
      ('id', 'uuid'),
      ('user_id', 'uuid'),
      ('subject', 'text'),
      ('subject_code', 'text'),
      ('exam_date', 'date'),
      ('exam_time', 'text'),
      ('venue', 'text'),
      ('semester', 'text'),
      ('exam_type', 'text'),
      ('branch', 'text'),
      ('source_text', 'text'),
      ('source_file_name', 'text'),
      ('created_at', 'timestamp with time zone')
    ) AS expected(column_name, expected_type)
  LOOP
    SELECT format_type(a.atttypid, a.atttypmod)
      INTO actual_type
    FROM pg_attribute a
    WHERE a.attrelid = 'public.exam_timetable_exams'::regclass
      AND a.attname = column_spec.column_name
      AND NOT a.attisdropped;

    IF actual_type IS DISTINCT FROM column_spec.expected_type THEN
      RAISE EXCEPTION 'exam_timetable_exams column % must be %, found %',
        column_spec.column_name, column_spec.expected_type, actual_type;
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.exam_timetable_exams'::regclass
      AND contype = 'p'
  ) THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_pkey PRIMARY KEY (id);
  ELSIF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid
      AND c.conkey = ARRAY[a.attnum]::smallint[]
    WHERE c.conrelid = 'public.exam_timetable_exams'::regclass
      AND c.contype = 'p'
      AND a.attname = 'id'
  ) THEN
    RAISE EXCEPTION 'exam_timetable_exams has a primary key other than id; resolve that schema mismatch before retrying';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public.exam_timetable_exams'::regclass
      AND c.contype = 'f'
      AND a.attname = 'user_id'
      AND c.confrelid = 'auth.users'::regclass
  ) THEN
    ALTER TABLE public.exam_timetable_exams
      ADD CONSTRAINT exam_timetable_exams_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_exam_timetable_exams_user_date
  ON public.exam_timetable_exams (user_id, exam_date);

ALTER TABLE public.exam_timetable_exams ENABLE ROW LEVEL SECURITY;

-- Remove prior policies on this dedicated table so a permissive legacy policy
-- cannot widen access beyond the owner's records.
DO $$
DECLARE existing_policy RECORD;
BEGIN
  FOR existing_policy IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'exam_timetable_exams'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.exam_timetable_exams', existing_policy.policyname);
  END LOOP;
END $$;

CREATE POLICY "Users read own exam timetable"
  ON public.exam_timetable_exams
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users insert own exam timetable"
  ON public.exam_timetable_exams
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON TABLE public.exam_timetable_exams FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.exam_timetable_exams TO authenticated;

-- Make the new table/columns visible to PostgREST immediately.
NOTIFY pgrst, 'reload schema';
