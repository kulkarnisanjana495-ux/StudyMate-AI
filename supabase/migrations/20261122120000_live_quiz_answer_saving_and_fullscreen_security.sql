-- Migration: Live Quiz Arena answer saving fix, fullscreen exam security, and admin notifications
-- 1. Fix save_live_quiz_attempt_response ambiguous column error (Postgres 42702) and return status
-- 2. Add submission_reason to live_quiz_attempts and live_quiz_results
-- 3. Create live_quiz_admin_notifications table for security alerts (fullscreen exit)
-- 4. Update submit_live_quiz_attempt to handle fullscreen_exit reason and dispatch trusted notifications
-- 5. Update record_live_quiz_attempt_result to persist submission_reason to live_quiz_results

-- 1. Update save_live_quiz_attempt_response
DROP FUNCTION IF EXISTS public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT);
CREATE OR REPLACE FUNCTION public.save_live_quiz_attempt_response(
  p_attempt_id UUID,
  p_user_id UUID,
  p_question_id UUID,
  p_selected_option SMALLINT
)
RETURNS TABLE (status TEXT, saved_at TIMESTAMPTZ)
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
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status <> 'in_progress'
     OR attempt_row.deadline_at <= clock_timestamp()
     OR quiz_row.scheduled_end_at <= clock_timestamp() THEN
    IF attempt_row.status = 'in_progress' THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = LEAST(attempt_row.deadline_at, quiz_row.scheduled_end_at, clock_timestamp()),
          score = public.live_quiz_attempt_score(attempt_row.id),
          submission_reason = 'timed_out'
      WHERE id = attempt_row.id;
    END IF;
    RAISE EXCEPTION 'attempt_closed' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_questions AS q
    WHERE q.id = p_question_id AND q.quiz_id = attempt_row.quiz_id
  ) THEN
    RAISE EXCEPTION 'question_not_found' USING ERRCODE = 'P0002';
  END IF;

  saved_time := clock_timestamp();

  IF p_selected_option IS NULL THEN
    DELETE FROM public.live_quiz_attempt_responses AS r
    WHERE r.attempt_id = p_attempt_id AND r.question_id = p_question_id;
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

  RETURN QUERY SELECT attempt_row.status, saved_time;
END;
$$;
REVOKE ALL ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_live_quiz_attempt_response(UUID, UUID, UUID, SMALLINT) TO service_role;
-- 2. Add submission_reason to live_quiz_attempts and live_quiz_results
ALTER TABLE public.live_quiz_attempts
  ADD COLUMN IF NOT EXISTS submission_reason TEXT NOT NULL DEFAULT 'normal';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'live_quiz_attempts_submission_reason_check'
  ) THEN
    ALTER TABLE public.live_quiz_attempts
      ADD CONSTRAINT live_quiz_attempts_submission_reason_check
      CHECK (submission_reason IN ('normal', 'timed_out', 'fullscreen_exit'));
  END IF;
END $$;
ALTER TABLE public.live_quiz_results
  ADD COLUMN IF NOT EXISTS submission_reason TEXT NOT NULL DEFAULT 'normal';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'live_quiz_results_submission_reason_check'
  ) THEN
    ALTER TABLE public.live_quiz_results
      ADD CONSTRAINT live_quiz_results_submission_reason_check
      CHECK (submission_reason IN ('normal', 'timed_out', 'fullscreen_exit'));
  END IF;
END $$;
-- 3. Create live_quiz_admin_notifications table for security alerts
CREATE TABLE IF NOT EXISTS public.live_quiz_admin_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges(id) ON DELETE CASCADE,
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE CASCADE,
  attempt_id UUID NOT NULL REFERENCES public.live_quiz_attempts(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.live_quiz_participants(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  student_name TEXT NOT NULL,
  student_usn TEXT NOT NULL,
  quiz_title TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('fullscreen_exit')),
  submission_status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  read_at TIMESTAMPTZ,
  CONSTRAINT live_quiz_admin_notifications_attempt_event_key UNIQUE (attempt_id, event_type)
);
CREATE INDEX IF NOT EXISTS live_quiz_admin_notifications_college_created_idx
  ON public.live_quiz_admin_notifications (college_id, created_at DESC);
ALTER TABLE public.live_quiz_admin_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_admin_notifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.live_quiz_admin_notifications TO service_role;
GRANT SELECT ON public.live_quiz_admin_notifications TO authenticated;
DROP POLICY IF EXISTS live_quiz_admin_notifications_select ON public.live_quiz_admin_notifications;
CREATE POLICY live_quiz_admin_notifications_select ON public.live_quiz_admin_notifications
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.live_quiz_admin_colleges AS membership
      WHERE membership.user_id = auth.uid()
        AND membership.college_id = live_quiz_admin_notifications.college_id
        AND membership.status = 'approved'
    )
  );
-- 4. Update submit_live_quiz_attempt to handle submission_reason and notifications
DROP FUNCTION IF EXISTS public.submit_live_quiz_attempt(UUID, UUID);
DROP FUNCTION IF EXISTS public.submit_live_quiz_attempt(UUID, UUID, TEXT);
CREATE OR REPLACE FUNCTION public.submit_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID,
  p_submission_reason TEXT DEFAULT 'normal'
)
RETURNS TABLE (
  attempt_id UUID,
  status TEXT,
  submitted_at TIMESTAMPTZ,
  score NUMERIC,
  submission_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  profile_row public.profiles%ROWTYPE;
  final_status TEXT;
  final_reason TEXT;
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
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'participant_not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status <> 'in_progress' THEN
    RETURN QUERY SELECT
      attempt_row.id,
      attempt_row.status,
      attempt_row.submitted_at,
      attempt_row.score,
      coalesce(attempt_row.submission_reason, 'normal');
    RETURN;
  END IF;

  submit_time := clock_timestamp();
  IF submit_time > attempt_row.deadline_at OR submit_time > quiz_row.scheduled_end_at THEN
    final_status := 'timed_out';
    final_reason := 'timed_out';
    submit_time := LEAST(attempt_row.deadline_at, quiz_row.scheduled_end_at, submit_time);
  ELSIF p_submission_reason = 'fullscreen_exit' THEN
    final_status := 'submitted';
    final_reason := 'fullscreen_exit';
  ELSE
    final_status := 'submitted';
    final_reason := 'normal';
  END IF;

  calculated_score := public.live_quiz_attempt_score(p_attempt_id);

  UPDATE public.live_quiz_attempts
  SET status = final_status,
      submitted_at = submit_time,
      score = calculated_score,
      submission_reason = final_reason
  WHERE id = p_attempt_id;

  -- Insert security notification if fullscreen exit
  IF final_reason = 'fullscreen_exit' THEN
    SELECT * INTO profile_row FROM public.profiles WHERE id = p_user_id;

    INSERT INTO public.live_quiz_admin_notifications (
      college_id,
      quiz_id,
      attempt_id,
      participant_id,
      student_id,
      student_name,
      student_usn,
      quiz_title,
      event_type,
      submission_status,
      created_at
    )
    VALUES (
      quiz_row.college_id,
      quiz_row.id,
      p_attempt_id,
      participant_row.id,
      p_user_id,
      coalesce(nullif(trim(profile_row.name), ''), 'Student'),
      coalesce(nullif(trim(profile_row.usn), ''), participant_row.normalized_usn, 'N/A'),
      quiz_row.title,
      'fullscreen_exit',
      final_status,
      submit_time
    )
    ON CONFLICT ON CONSTRAINT live_quiz_admin_notifications_attempt_event_key DO NOTHING;
  END IF;

  RETURN QUERY SELECT p_attempt_id, final_status, submit_time, calculated_score, final_reason;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) TO service_role;
-- 5. Update record_live_quiz_attempt_result to persist submission_reason to live_quiz_results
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
    submission_reason,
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
    coalesce(attempt_row.submission_reason, 'normal'),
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
        submission_reason = EXCLUDED.submission_reason,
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
