-- Store each authenticated student's saved question papers.
CREATE TABLE IF NOT EXISTS public.paper_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  paper_id UUID NOT NULL REFERENCES public.question_papers (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT paper_bookmarks_user_paper_key UNIQUE (user_id, paper_id)
);
-- The unique constraint indexes (user_id, paper_id); this index supports
-- foreign-key checks and cascades when a question paper is deleted.
CREATE INDEX IF NOT EXISTS paper_bookmarks_paper_id_idx
  ON public.paper_bookmarks (paper_id);
ALTER TABLE public.paper_bookmarks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paper_bookmarks FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON public.paper_bookmarks TO authenticated;
DROP POLICY IF EXISTS "Students can read their own paper bookmarks" ON public.paper_bookmarks;
CREATE POLICY "Students can read their own paper bookmarks"
  ON public.paper_bookmarks FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Students can create their own paper bookmarks" ON public.paper_bookmarks;
CREATE POLICY "Students can create their own paper bookmarks"
  ON public.paper_bookmarks FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Students can delete their own paper bookmarks" ON public.paper_bookmarks;
CREATE POLICY "Students can delete their own paper bookmarks"
  ON public.paper_bookmarks FOR DELETE TO authenticated
  USING (auth.uid() = user_id);
