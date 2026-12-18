-- Question papers are globally discoverable by authenticated students.
-- College affiliation is stored as text from profiles.college_name; this migration
-- does not depend on colleges or profiles.college_id.

CREATE TABLE IF NOT EXISTS public.question_papers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  university TEXT NOT NULL CHECK (length(btrim(university)) > 0),
  college_name TEXT NOT NULL CHECK (length(btrim(college_name)) > 0),
  department TEXT NOT NULL CHECK (length(btrim(department)) > 0),
  semester TEXT NOT NULL CHECK (length(btrim(semester)) > 0),
  subject TEXT NOT NULL CHECK (length(btrim(subject)) > 0),
  exam_year INTEGER NOT NULL CHECK (exam_year BETWEEN 1900 AND 2100),
  exam_type TEXT NOT NULL CHECK (length(btrim(exam_type)) > 0),
  storage_path TEXT NOT NULL UNIQUE,
  uploader_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT question_papers_storage_path_owner CHECK (
    split_part(storage_path, '/', 1) = uploader_id::text
  )
);
CREATE INDEX IF NOT EXISTS question_papers_created_at_idx
  ON public.question_papers (created_at DESC);
CREATE INDEX IF NOT EXISTS question_papers_college_name_idx
  ON public.question_papers (college_name);
CREATE INDEX IF NOT EXISTS question_papers_department_semester_idx
  ON public.question_papers (department, semester);
CREATE INDEX IF NOT EXISTS question_papers_subject_idx
  ON public.question_papers (subject);
CREATE INDEX IF NOT EXISTS question_papers_uploader_id_idx
  ON public.question_papers (uploader_id);
ALTER TABLE public.question_papers ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.question_papers TO authenticated;
DROP POLICY IF EXISTS "Authenticated students can read question papers" ON public.question_papers;
CREATE POLICY "Authenticated students can read question papers"
  ON public.question_papers FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Students can upload papers for their profile college" ON public.question_papers;
CREATE POLICY "Students can upload papers for their profile college"
  ON public.question_papers FOR INSERT TO authenticated
  WITH CHECK (
    uploader_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND NULLIF(btrim(p.college_name), '') = question_papers.college_name
    )
  );
DROP POLICY IF EXISTS "Uploaders can update their question papers" ON public.question_papers;
CREATE POLICY "Uploaders can update their question papers"
  ON public.question_papers FOR UPDATE TO authenticated
  USING (uploader_id = auth.uid())
  WITH CHECK (uploader_id = auth.uid());
DROP POLICY IF EXISTS "Uploaders can delete their question papers" ON public.question_papers;
CREATE POLICY "Uploaders can delete their question papers"
  ON public.question_papers FOR DELETE TO authenticated
  USING (uploader_id = auth.uid());
CREATE OR REPLACE FUNCTION public.set_question_papers_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS question_papers_updated_at ON public.question_papers;
CREATE TRIGGER question_papers_updated_at
  BEFORE UPDATE ON public.question_papers
  FOR EACH ROW EXECUTE FUNCTION public.set_question_papers_updated_at();
-- Private bucket: files can be signed only when a visible paper row references them.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('question-papers', 'question-papers', false, 15728640, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
DROP POLICY IF EXISTS "Students can upload question paper PDFs" ON storage.objects;
CREATE POLICY "Students can upload question paper PDFs"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'question-papers'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) = 'pdf'
  );
DROP POLICY IF EXISTS "Students can read published question paper files" ON storage.objects;
CREATE POLICY "Students can read published question paper files"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'question-papers'
    AND EXISTS (
      SELECT 1 FROM public.question_papers qp
      WHERE qp.storage_path = storage.objects.name
    )
  );
DROP POLICY IF EXISTS "Uploaders can update their question paper files" ON storage.objects;
CREATE POLICY "Uploaders can update their question paper files"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'question-papers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'question-papers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
DROP POLICY IF EXISTS "Uploaders can delete their question paper files" ON storage.objects;
CREATE POLICY "Uploaders can delete their question paper files"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'question-papers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
