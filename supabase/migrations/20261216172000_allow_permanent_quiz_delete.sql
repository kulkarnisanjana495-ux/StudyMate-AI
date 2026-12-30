CREATE OR REPLACE FUNCTION public.prevent_live_quiz_delete_with_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres') THEN
    RETURN OLD;
  END IF;

  IF EXISTS (SELECT 1 FROM public.live_quiz_attempts WHERE quiz_id = OLD.id) OR
     EXISTS (SELECT 1 FROM public.live_quiz_participants WHERE quiz_id = OLD.id) THEN
    RAISE EXCEPTION 'cannot_delete_quiz_with_student_history'
      USING ERRCODE = '55000',
            DETAIL = 'Quizzes with student attempts or participants cannot be permanently deleted. They must be archived.';
  END IF;

  RETURN OLD;
END;
$$;