-- Migration: 20261208130000_live_quiz_fullscreen_incidents_and_deductions.sql
-- Implements independent per-exit Live Quiz Arena fullscreen incidents, configurable reason deadlines,
-- elapsed submission timing, admin review with validated marks deduction & audit trail, cumulative multi-exit
-- penalty tracking without negative scores, and seamless re-entry resumption.

-- 1. Quiz setting for reason submission deadline duration (default 5 minutes = 300s)
ALTER TABLE public.live_quizzes
  ADD COLUMN IF NOT EXISTS fullscreen_reason_deadline_seconds INTEGER NOT NULL DEFAULT 300;

ALTER TABLE public.live_quizzes
  DROP CONSTRAINT IF EXISTS live_quizzes_fullscreen_reason_deadline_check;
ALTER TABLE public.live_quizzes
  ADD CONSTRAINT live_quizzes_fullscreen_reason_deadline_check
    CHECK (fullscreen_reason_deadline_seconds >= 30 AND fullscreen_reason_deadline_seconds <= 3600);

-- 2. Separate original score & penalty marks columns on attempts and results
ALTER TABLE public.live_quiz_attempts
  ADD COLUMN IF NOT EXISTS original_score NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty_marks NUMERIC(10, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.live_quiz_attempts
  DROP CONSTRAINT IF EXISTS live_quiz_attempts_penalty_non_negative;
ALTER TABLE public.live_quiz_attempts
  ADD CONSTRAINT live_quiz_attempts_penalty_non_negative
    CHECK (penalty_marks >= 0);

UPDATE public.live_quiz_attempts
SET original_score = GREATEST(0, COALESCE(score, 0))
WHERE original_score = 0
  AND penalty_marks = 0
  AND COALESCE(score, 0) > 0;

ALTER TABLE public.live_quiz_results
  ADD COLUMN IF NOT EXISTS original_score NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty_marks NUMERIC(10, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.live_quiz_results
  DROP CONSTRAINT IF EXISTS live_quiz_results_penalty_non_negative;
ALTER TABLE public.live_quiz_results
  ADD CONSTRAINT live_quiz_results_penalty_non_negative
    CHECK (penalty_marks >= 0);

UPDATE public.live_quiz_results
SET original_score = GREATEST(0, COALESCE(marks_obtained, 0))
WHERE original_score = 0
  AND penalty_marks = 0
  AND COALESCE(marks_obtained, 0) > 0;

-- 3. Independent Fullscreen Incident records (supports multiple exits per attempt cleanly)
CREATE TABLE IF NOT EXISTS public.live_quiz_fullscreen_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id TEXT NOT NULL REFERENCES public.colleges(id),
  quiz_id UUID NOT NULL REFERENCES public.live_quizzes(id) ON DELETE CASCADE,
  attempt_id UUID NOT NULL REFERENCES public.live_quiz_attempts(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.live_quiz_participants(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES auth.users(id),
  incident_number INTEGER NOT NULL CHECK (incident_number >= 1),
  fullscreen_exited_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  reason_deadline_at TIMESTAMPTZ NOT NULL,
  reason_submitted_at TIMESTAMPTZ,
  elapsed_seconds INTEGER CHECK (elapsed_seconds IS NULL OR elapsed_seconds >= 0),
  submitted_within_deadline BOOLEAN,
  student_reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending_reason'
    CHECK (status IN ('pending_reason', 'pending_review', 'approved', 'rejected', 'expired')),
  admin_decision TEXT
    CHECK (admin_decision IS NULL OR admin_decision IN ('approved', 'rejected')),
  admin_id UUID REFERENCES auth.users(id),
  admin_decision_reason TEXT,
  admin_decision_at TIMESTAMPTZ,
  deduction_marks NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (deduction_marks >= 0),
  reentry_approved_at TIMESTAMPTZ,
  reentry_resumed_at TIMESTAMPTZ,
  preserved_remaining_seconds INTEGER NOT NULL DEFAULT 0 CHECK (preserved_remaining_seconds >= 0),
  score_at_exit NUMERIC(10, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT live_quiz_fullscreen_incidents_attempt_num_key UNIQUE (attempt_id, incident_number)
);

-- Enforce that at most one unreviewed/active incident workflow can be pending on a single attempt at a time
CREATE UNIQUE INDEX IF NOT EXISTS live_quiz_fullscreen_incidents_one_active_pending_idx
  ON public.live_quiz_fullscreen_incidents (attempt_id)
  WHERE status IN ('pending_reason', 'pending_review');

CREATE INDEX IF NOT EXISTS live_quiz_fullscreen_incidents_quiz_status_idx
  ON public.live_quiz_fullscreen_incidents (quiz_id, status, fullscreen_exited_at DESC);

CREATE INDEX IF NOT EXISTS live_quiz_fullscreen_incidents_college_idx
  ON public.live_quiz_fullscreen_incidents (college_id, fullscreen_exited_at DESC);

CREATE INDEX IF NOT EXISTS live_quiz_fullscreen_incidents_student_idx
  ON public.live_quiz_fullscreen_incidents (student_id, fullscreen_exited_at DESC);

ALTER TABLE public.live_quiz_fullscreen_incidents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.live_quiz_fullscreen_incidents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.live_quiz_fullscreen_incidents TO authenticated;
GRANT ALL ON TABLE public.live_quiz_fullscreen_incidents TO service_role;

DROP POLICY IF EXISTS live_quiz_fullscreen_incidents_select ON public.live_quiz_fullscreen_incidents;
CREATE POLICY live_quiz_fullscreen_incidents_select
  ON public.live_quiz_fullscreen_incidents
  FOR SELECT
  TO authenticated
  USING (
    student_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.live_quiz_admin_colleges AS membership
      WHERE membership.user_id = (SELECT auth.uid())
        AND membership.college_id = live_quiz_fullscreen_incidents.college_id
        AND membership.status = 'approved'
    )
  );

-- 4. Link notifications & audit logs to incidents
ALTER TABLE public.live_quiz_admin_notifications
  ADD COLUMN IF NOT EXISTS latest_incident_id UUID REFERENCES public.live_quiz_fullscreen_incidents(id) ON DELETE SET NULL;

ALTER TABLE public.live_quiz_security_audit_logs
  ADD COLUMN IF NOT EXISTS incident_id UUID REFERENCES public.live_quiz_fullscreen_incidents(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS live_quiz_security_audit_logs_incident_idx
  ON public.live_quiz_security_audit_logs (incident_id, created_at ASC);

-- 5. Authoritative score helpers separating original response score, cumulative penalty, and floored final score
CREATE OR REPLACE FUNCTION public.live_quiz_attempt_raw_score(p_attempt_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    round(
      GREATEST(
        0,
        sum(
          CASE
            WHEN response.selected_option = answer_key.correct_option THEN coalesce(question.marks, quiz.marks_per_question, 1.00)
            WHEN response.selected_option IS NOT NULL AND quiz.negative_marking THEN -coalesce(question.negative_marks, quiz.negative_marks, 0.00)
            ELSE 0
          END
        )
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
  WHERE attempt.id = p_attempt_id;
$$;

REVOKE ALL ON FUNCTION public.live_quiz_attempt_raw_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_raw_score(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.live_quiz_attempt_penalty_marks(p_attempt_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    round(
      GREATEST(
        0,
        sum(coalesce(inc.deduction_marks, 0))
      ),
      2
    ),
    0
  )
  FROM public.live_quiz_fullscreen_incidents AS inc
  WHERE inc.attempt_id = p_attempt_id
    AND inc.status = 'approved';
$$;

REVOKE ALL ON FUNCTION public.live_quiz_attempt_penalty_marks(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_penalty_marks(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.live_quiz_attempt_score(p_attempt_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT round(
    GREATEST(
      0,
      public.live_quiz_attempt_raw_score(p_attempt_id) - public.live_quiz_attempt_penalty_marks(p_attempt_id)
    ),
    2
  );
$$;

REVOKE ALL ON FUNCTION public.live_quiz_attempt_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_score(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.recalculate_live_quiz_attempt_scores(p_attempt_id UUID)
RETURNS TABLE (
  original_score NUMERIC(10, 2),
  penalty_marks NUMERIC(10, 2),
  final_score NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  v_raw NUMERIC(10, 2);
  v_penalty NUMERIC(10, 2);
  v_final NUMERIC(10, 2);
BEGIN
  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_raw := coalesce(public.live_quiz_attempt_raw_score(p_attempt_id), 0);
  v_penalty := coalesce(public.live_quiz_attempt_penalty_marks(p_attempt_id), 0);
  v_final := round(GREATEST(0, v_raw - v_penalty), 2);

  UPDATE public.live_quiz_attempts
  SET original_score = v_raw,
      penalty_marks = v_penalty,
      score = CASE WHEN status IN ('submitted', 'timed_out') THEN v_final ELSE score END
  WHERE id = p_attempt_id;

  UPDATE public.live_quiz_results
  SET original_score = v_raw,
      penalty_marks = v_penalty,
      marks_obtained = CASE WHEN submission_status IN ('submitted', 'timed_out') THEN v_final ELSE marks_obtained END
  WHERE attempt_id = p_attempt_id;

  RETURN QUERY SELECT v_raw, v_penalty, v_final;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_live_quiz_attempt_scores(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_live_quiz_attempt_scores(UUID) TO service_role;

-- 6. Update evaluation and result recording functions to apply incident deductions without double subtraction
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
  perm_row public.live_quiz_reopen_permissions%ROWTYPE;
  latest_resumed_inc public.live_quiz_fullscreen_incidents%ROWTYPE;
  correct_count INTEGER := 0;
  incorrect_count INTEGER := 0;
  unanswered_count INTEGER := 0;
  total_questions_count INTEGER := 0;
  raw_marks NUMERIC(10, 2) := 0;
  penalty NUMERIC(10, 2) := 0;
  obtained_marks NUMERIC(10, 2) := 0;
  accuracy_value NUMERIC(5, 2) := 0;
  time_taken_value INTEGER := 0;
  total_duration_secs INTEGER := 0;
  prior_time_secs INTEGER := 0;
  session_time_secs INTEGER := 0;
  elapsed_secs INTEGER := 0;
  question_row RECORD;
  q_marks NUMERIC(10, 2);
  q_neg_marks NUMERIC(10, 2);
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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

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
    q_marks := coalesce(question_row.marks, quiz_row.marks_per_question, 1.00);
    q_neg_marks := coalesce(question_row.negative_marks, quiz_row.negative_marks, 0.00);

    IF question_row.selected_option IS NULL THEN
      unanswered_count := unanswered_count + 1;
    ELSIF question_row.selected_option = question_row.correct_option THEN
      correct_count := correct_count + 1;
      raw_marks := raw_marks + q_marks;
    ELSE
      incorrect_count := incorrect_count + 1;
      IF quiz_row.negative_marking THEN
        raw_marks := raw_marks - q_neg_marks;
      END IF;
    END IF;
  END LOOP;

  raw_marks := round(GREATEST(0, raw_marks), 2);
  penalty := coalesce(public.live_quiz_attempt_penalty_marks(p_attempt_id), 0);
  obtained_marks := round(GREATEST(0, raw_marks - penalty), 2);

  total_questions_count := GREATEST(1, coalesce(quiz_row.question_count, (correct_count + incorrect_count + unanswered_count)));
  accuracy_value := round((correct_count::NUMERIC / total_questions_count::NUMERIC) * 100, 2);

  total_duration_secs := coalesce(quiz_row.attempt_duration_minutes, 30) * 60;

  SELECT * INTO latest_resumed_inc
  FROM public.live_quiz_fullscreen_incidents
  WHERE attempt_id = attempt_row.id
    AND status = 'approved'
    AND reentry_resumed_at IS NOT NULL
  ORDER BY incident_number DESC
  LIMIT 1;

  IF FOUND AND latest_resumed_inc.reentry_resumed_at IS NOT NULL THEN
    prior_time_secs := GREATEST(0, total_duration_secs - coalesce(latest_resumed_inc.preserved_remaining_seconds, total_duration_secs));
    session_time_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.submitted_at - latest_resumed_inc.reentry_resumed_at))::INTEGER);
    session_time_secs := LEAST(session_time_secs, coalesce(latest_resumed_inc.preserved_remaining_seconds, total_duration_secs));
    elapsed_secs := LEAST(total_duration_secs, prior_time_secs + session_time_secs);
  ELSE
    SELECT * INTO perm_row
    FROM public.live_quiz_reopen_permissions
    WHERE attempt_id = attempt_row.id AND status = 'consumed'
    ORDER BY consumed_at DESC
    LIMIT 1;

    IF FOUND AND perm_row.consumed_at IS NOT NULL THEN
      prior_time_secs := GREATEST(0, total_duration_secs - coalesce(perm_row.preserved_remaining_seconds, total_duration_secs));
      session_time_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.submitted_at - perm_row.consumed_at))::INTEGER);
      session_time_secs := LEAST(session_time_secs, coalesce(perm_row.preserved_remaining_seconds, total_duration_secs));
      elapsed_secs := LEAST(total_duration_secs, prior_time_secs + session_time_secs);
    ELSE
      elapsed_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.submitted_at - attempt_row.started_at))::INTEGER);
      elapsed_secs := LEAST(total_duration_secs, elapsed_secs);
    END IF;
  END IF;

  time_taken_value := elapsed_secs * 1000;

  RETURN QUERY SELECT
    correct_count,
    incorrect_count,
    unanswered_count,
    obtained_marks,
    coalesce(quiz_row.total_marks, (total_questions_count * coalesce(quiz_row.marks_per_question, 1.00))),
    accuracy_value,
    time_taken_value,
    attempt_row.status,
    attempt_row.submitted_at;
END;
$$;

REVOKE ALL ON FUNCTION public.live_quiz_attempt_evaluation(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_evaluation(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.record_live_quiz_attempt_result(p_attempt_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  eval_row RECORD;
  v_raw NUMERIC(10, 2);
  v_penalty NUMERIC(10, 2);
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

  v_raw := coalesce(public.live_quiz_attempt_raw_score(p_attempt_id), 0);
  v_penalty := coalesce(public.live_quiz_attempt_penalty_marks(p_attempt_id), 0);

  INSERT INTO public.live_quiz_results (
    quiz_id,
    participant_id,
    attempt_id,
    submission_status,
    submission_reason,
    correct_answers,
    incorrect_answers,
    unanswered_questions,
    original_score,
    penalty_marks,
    marks_obtained,
    total_marks,
    accuracy_percentage,
    time_taken_ms,
    submitted_at,
    created_at,
    version,
    initial_submitted_at,
    initial_score,
    initial_submission_reason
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
    v_raw,
    v_penalty,
    eval_row.marks_obtained,
    eval_row.total_marks,
    eval_row.accuracy_percentage,
    eval_row.time_taken_ms,
    attempt_row.submitted_at,
    clock_timestamp(),
    1,
    attempt_row.submitted_at,
    eval_row.marks_obtained,
    coalesce(attempt_row.submission_reason, 'normal')
  )
  ON CONFLICT (participant_id) DO UPDATE
    SET submission_status = EXCLUDED.submission_status,
        submission_reason = EXCLUDED.submission_reason,
        correct_answers = EXCLUDED.correct_answers,
        incorrect_answers = EXCLUDED.incorrect_answers,
        unanswered_questions = EXCLUDED.unanswered_questions,
        original_score = EXCLUDED.original_score,
        penalty_marks = EXCLUDED.penalty_marks,
        marks_obtained = EXCLUDED.marks_obtained,
        total_marks = EXCLUDED.total_marks,
        accuracy_percentage = EXCLUDED.accuracy_percentage,
        time_taken_ms = EXCLUDED.time_taken_ms,
        submitted_at = EXCLUDED.submitted_at,
        version = public.live_quiz_results.version + 1
  RETURNING id INTO result_id;

  INSERT INTO public.live_quiz_result_history (
    result_id,
    quiz_id,
    participant_id,
    attempt_id,
    version,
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
    recorded_at,
    change_reason
  )
  VALUES (
    result_id,
    attempt_row.quiz_id,
    attempt_row.participant_id,
    attempt_row.id,
    (SELECT version FROM public.live_quiz_results WHERE id = result_id),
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
    clock_timestamp(),
    CASE
      WHEN EXISTS (
        SELECT 1 FROM public.live_quiz_result_history
        WHERE attempt_id = attempt_row.id
      ) THEN 'resumed_final_submission'
      ELSE 'initial_submission'
    END
  );

  RETURN result_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_live_quiz_attempt_result(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_live_quiz_attempt_result(UUID) TO service_role;

-- 7. Automatic expiration routine for overdue pending_reason incidents
CREATE OR REPLACE FUNCTION public.expire_overdue_fullscreen_incidents(
  p_quiz_id UUID DEFAULT NULL,
  p_attempt_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  inc_row public.live_quiz_fullscreen_incidents%ROWTYPE;
  expired_count INTEGER := 0;
  now_time TIMESTAMPTZ := clock_timestamp();
BEGIN
  FOR inc_row IN
    SELECT *
    FROM public.live_quiz_fullscreen_incidents
    WHERE status = 'pending_reason'
      AND reason_submitted_at IS NULL
      AND reason_deadline_at < now_time
      AND (p_quiz_id IS NULL OR quiz_id = p_quiz_id)
      AND (p_attempt_id IS NULL OR attempt_id = p_attempt_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.live_quiz_fullscreen_incidents
    SET status = 'expired',
        submitted_within_deadline = FALSE,
        updated_at = now_time
    WHERE id = inc_row.id;

    UPDATE public.live_quiz_reopen_permissions
    SET status = 'expired',
        updated_at = now_time
    WHERE attempt_id = inc_row.attempt_id
      AND status = 'requested';

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      incident_id, actor_id, actor_role, event_type, details
    )
    VALUES (
      inc_row.college_id, inc_row.quiz_id, inc_row.attempt_id, inc_row.participant_id, inc_row.student_id,
      inc_row.id, NULL, 'system', 'fullscreen_reason_deadline_expired',
      jsonb_build_object(
        'incident_number', inc_row.incident_number,
        'fullscreen_exited_at', inc_row.fullscreen_exited_at,
        'reason_deadline_at', inc_row.reason_deadline_at,
        'expired_at', now_time
      )
    );

    expired_count := expired_count + 1;
  END LOOP;

  RETURN expired_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_overdue_fullscreen_incidents(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_overdue_fullscreen_incidents(UUID, UUID) TO service_role;

-- 8. Multi-incident submit_live_quiz_attempt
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
  raw_score NUMERIC(10, 2);
  penalty NUMERIC(10, 2);
  calculated_score NUMERIC(10, 2);
  new_exit_count INTEGER;
  next_incident_num INTEGER;
  preserved_secs INTEGER := 0;
  deadline_secs INTEGER := 300;
  reason_deadline TIMESTAMPTZ;
  v_incident_id UUID;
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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;

  -- Idempotency guard: duplicate submit / duplicate fullscreen events do not create duplicate incidents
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
  IF submit_time > attempt_row.deadline_at THEN
    final_status := 'timed_out';
    final_reason := 'timed_out';
    submit_time := attempt_row.deadline_at;
  ELSIF p_submission_reason = 'fullscreen_exit' THEN
    final_status := 'submitted';
    final_reason := 'fullscreen_exit';
  ELSE
    final_status := 'submitted';
    final_reason := 'normal';
  END IF;

  raw_score := coalesce(public.live_quiz_attempt_raw_score(p_attempt_id), 0);
  penalty := coalesce(public.live_quiz_attempt_penalty_marks(p_attempt_id), 0);
  calculated_score := round(GREATEST(0, raw_score - penalty), 2);

  IF final_reason = 'fullscreen_exit' THEN
    new_exit_count := coalesce(attempt_row.fullscreen_exit_count, 0) + 1;

    -- Close any unexpectedly lingering unreviewed incident before inserting new exit incident
    UPDATE public.live_quiz_fullscreen_incidents
    SET status = 'expired',
        updated_at = submit_time
    WHERE attempt_id = p_attempt_id
      AND status IN ('pending_reason', 'pending_review');

    SELECT coalesce(MAX(incident_number), 0) + 1
    INTO next_incident_num
    FROM public.live_quiz_fullscreen_incidents
    WHERE attempt_id = p_attempt_id;

    preserved_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (attempt_row.deadline_at - submit_time)))::INTEGER);
    IF quiz_row.scheduled_end_at IS NOT NULL THEN
      preserved_secs := LEAST(
        preserved_secs,
        GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - submit_time)))::INTEGER)
      );
    END IF;

    deadline_secs := GREATEST(30, LEAST(3600, coalesce(quiz_row.fullscreen_reason_deadline_seconds, 300)));
    reason_deadline := submit_time + (deadline_secs || ' seconds')::INTERVAL;

    INSERT INTO public.live_quiz_fullscreen_incidents (
      college_id,
      quiz_id,
      attempt_id,
      participant_id,
      student_id,
      incident_number,
      fullscreen_exited_at,
      reason_deadline_at,
      status,
      preserved_remaining_seconds,
      score_at_exit,
      created_at,
      updated_at
    )
    VALUES (
      quiz_row.college_id,
      quiz_row.id,
      p_attempt_id,
      participant_row.id,
      p_user_id,
      next_incident_num,
      submit_time,
      reason_deadline,
      'pending_reason',
      preserved_secs,
      calculated_score,
      submit_time,
      submit_time
    )
    RETURNING id INTO v_incident_id;

    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        fullscreen_exit_count = new_exit_count,
        fullscreen_reason_submitted = FALSE,
        fullscreen_reason_submitted_at = NULL,
        permanently_submitted = FALSE
    WHERE id = p_attempt_id;

    -- Reset legacy single reopen permission row to reflect awaiting review of latest exit if present
    DELETE FROM public.live_quiz_reopen_permissions
    WHERE attempt_id = p_attempt_id;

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
      latest_incident_id,
      created_at,
      read_at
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
      v_incident_id,
      submit_time,
      NULL
    )
    ON CONFLICT ON CONSTRAINT live_quiz_admin_notifications_attempt_event_key DO UPDATE
      SET submission_status = EXCLUDED.submission_status,
          latest_incident_id = EXCLUDED.latest_incident_id,
          created_at = EXCLUDED.created_at,
          read_at = NULL;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      incident_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id,
      v_incident_id, p_user_id, 'student', 'fullscreen_exit',
      jsonb_build_object(
        'incident_id', v_incident_id,
        'incident_number', next_incident_num,
        'submitted_at', submit_time,
        'reason_deadline_at', reason_deadline,
        'preserved_remaining_seconds', preserved_secs,
        'score', calculated_score,
        'exit_number', new_exit_count
      )
    );

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id,
      incident_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id,
      v_incident_id, NULL, 'system', 'auto_submitted',
      jsonb_build_object(
        'incident_id', v_incident_id,
        'incident_number', next_incident_num,
        'submitted_at', submit_time,
        'score', calculated_score,
        'reason', 'fullscreen_exit',
        'exit_number', new_exit_count
      )
    );
  ELSIF final_reason = 'timed_out' THEN
    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        permanently_submitted = TRUE
    WHERE id = p_attempt_id;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, NULL, 'system', 'session_timed_out',
      jsonb_build_object('submitted_at', submit_time, 'original_score', raw_score, 'penalty_marks', penalty, 'score', calculated_score)
    );
  ELSE
    UPDATE public.live_quiz_attempts
    SET status = final_status,
        submitted_at = submit_time,
        original_score = raw_score,
        penalty_marks = penalty,
        score = calculated_score,
        submission_reason = final_reason,
        permanently_submitted = TRUE
    WHERE id = p_attempt_id;

    INSERT INTO public.live_quiz_security_audit_logs (
      college_id, quiz_id, attempt_id, participant_id, student_id, actor_id, actor_role, event_type, details
    ) VALUES (
      quiz_row.college_id, quiz_row.id, p_attempt_id, participant_row.id, p_user_id, p_user_id, 'student', 'session_completed',
      jsonb_build_object('submitted_at', submit_time, 'original_score', raw_score, 'penalty_marks', penalty, 'score', calculated_score)
    );
  END IF;

  RETURN QUERY SELECT p_attempt_id, final_status, submit_time, calculated_score, final_reason;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_live_quiz_attempt(UUID, UUID, TEXT) TO service_role;

-- 9. Student reason submission against latest or target incident with server elapsed time & deadline check
DROP FUNCTION IF EXISTS public.request_live_quiz_reopening(UUID, UUID, TEXT);
CREATE OR REPLACE FUNCTION public.request_live_quiz_reopening(
  p_attempt_id UUID,
  p_student_id UUID,
  p_reason TEXT,
  p_incident_id UUID DEFAULT NULL
)
RETURNS TABLE (
  permission_id UUID,
  attempt_id UUID,
  quiz_id UUID,
  preserved_remaining_seconds INTEGER,
  status TEXT,
  requested_at TIMESTAMPTZ,
  incident_id UUID,
  elapsed_seconds INTEGER,
  submitted_within_deadline BOOLEAN,
  reason_deadline_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  inc_row public.live_quiz_fullscreen_incidents%ROWTYPE;
  now_time TIMESTAMPTZ := clock_timestamp();
  clean_reason TEXT;
  remaining_secs INTEGER;
  elapsed_secs INTEGER;
  within_deadline BOOLEAN;
  next_inc_status TEXT;
  next_perm_status TEXT;
  new_perm_id UUID;
BEGIN
  IF p_attempt_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid_reopen_request' USING ERRCODE = '22023';
  END IF;

  clean_reason := btrim(coalesce(p_reason, ''));
  IF char_length(clean_reason) < 3 THEN
    RAISE EXCEPTION 'reopen_reason_required' USING ERRCODE = '22023';
  END IF;
  IF char_length(clean_reason) > 1000 THEN
    clean_reason := left(clean_reason, 1000);
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_student_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    RAISE EXCEPTION 'quiz_deadline_passed' USING ERRCODE = '55000';
  END IF;
  IF attempt_row.status <> 'submitted' THEN
    RAISE EXCEPTION 'attempt_not_submitted' USING ERRCODE = '55000';
  END IF;
  IF coalesce(attempt_row.submission_reason, 'normal') <> 'fullscreen_exit' THEN
    RAISE EXCEPTION 'attempt_not_fullscreen_exit' USING ERRCODE = '55000';
  END IF;

  IF p_incident_id IS NOT NULL THEN
    SELECT * INTO inc_row
    FROM public.live_quiz_fullscreen_incidents AS inc
    WHERE inc.id = p_incident_id
      AND inc.attempt_id = p_attempt_id
    FOR UPDATE;
  ELSE
    SELECT * INTO inc_row
    FROM public.live_quiz_fullscreen_incidents AS inc
    WHERE inc.attempt_id = p_attempt_id
    ORDER BY inc.incident_number DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF inc_row.reason_submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'reason_already_submitted' USING ERRCODE = '23505';
  END IF;

  IF inc_row.status = 'approved' THEN
    RAISE EXCEPTION 'reopen_already_granted' USING ERRCODE = '23505';
  ELSIF inc_row.status = 'rejected' THEN
    RAISE EXCEPTION 'reopen_already_rejected' USING ERRCODE = '55000';
  END IF;

  remaining_secs := coalesce(inc_row.preserved_remaining_seconds, 0);
  IF quiz_row.scheduled_end_at IS NOT NULL THEN
    remaining_secs := LEAST(remaining_secs, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time)))::INTEGER));
  END IF;
  IF remaining_secs <= 0 THEN
    RAISE EXCEPTION 'attempt_has_no_remaining_time' USING ERRCODE = '22000';
  END IF;

  elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now_time - inc_row.fullscreen_exited_at)))::INTEGER);
  within_deadline := (now_time <= inc_row.reason_deadline_at) AND (inc_row.status <> 'expired');

  IF within_deadline THEN
    next_inc_status := 'pending_review';
    next_perm_status := 'requested';
  ELSE
    next_inc_status := 'expired';
    next_perm_status := 'expired';
  END IF;

  UPDATE public.live_quiz_fullscreen_incidents
  SET student_reason = clean_reason,
      reason_submitted_at = now_time,
      elapsed_seconds = elapsed_secs,
      submitted_within_deadline = within_deadline,
      status = next_inc_status,
      updated_at = now_time
  WHERE id = inc_row.id;

  UPDATE public.live_quiz_attempts
  SET fullscreen_reason_submitted = TRUE,
      fullscreen_reason_submitted_at = now_time
  WHERE id = p_attempt_id;

  INSERT INTO public.live_quiz_reopen_permissions (
    attempt_id,
    quiz_id,
    participant_id,
    student_id,
    college_id,
    granted_by_admin_id,
    status,
    student_reason,
    student_requested_at,
    granted_at,
    initial_submitted_at,
    initial_score,
    initial_submission_reason,
    preserved_remaining_seconds,
    updated_at
  )
  VALUES (
    attempt_row.id,
    quiz_row.id,
    participant_row.id,
    p_student_id,
    quiz_row.college_id,
    NULL,
    next_perm_status,
    clean_reason,
    now_time,
    NULL,
    coalesce(attempt_row.submitted_at, inc_row.fullscreen_exited_at, now_time),
    attempt_row.score,
    'fullscreen_exit',
    remaining_secs,
    now_time
  )
  ON CONFLICT (attempt_id) DO UPDATE
    SET status = EXCLUDED.status,
        student_reason = EXCLUDED.student_reason,
        student_requested_at = EXCLUDED.student_requested_at,
        granted_by_admin_id = NULL,
        granted_at = NULL,
        consumed_at = NULL,
        preserved_remaining_seconds = EXCLUDED.preserved_remaining_seconds,
        updated_at = now_time
  RETURNING id INTO new_perm_id;

  INSERT INTO public.live_quiz_security_audit_logs (
    college_id, quiz_id, attempt_id, participant_id, student_id,
    incident_id, actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, p_student_id,
    inc_row.id, p_student_id, 'student', 'student_requested_reopen',
    jsonb_build_object(
      'permission_id', new_perm_id,
      'incident_id', inc_row.id,
      'incident_number', inc_row.incident_number,
      'student_reason', clean_reason,
      'fullscreen_exited_at', inc_row.fullscreen_exited_at,
      'reason_deadline_at', inc_row.reason_deadline_at,
      'reason_submitted_at', now_time,
      'elapsed_seconds', elapsed_secs,
      'submitted_within_deadline', within_deadline,
      'preserved_remaining_seconds', remaining_secs,
      'status', next_inc_status
    )
  );

  RETURN QUERY SELECT
    new_perm_id,
    attempt_row.id,
    quiz_row.id,
    remaining_secs,
    next_perm_status,
    now_time,
    inc_row.id,
    elapsed_secs,
    within_deadline,
    inc_row.reason_deadline_at;
END;
$$;

REVOKE ALL ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_live_quiz_reopening(UUID, UUID, TEXT, UUID) TO authenticated, service_role;

-- 10. Authoritative Admin Incident Review & Marks Deduction routine
CREATE OR REPLACE FUNCTION public.review_live_quiz_fullscreen_incident(
  p_incident_id UUID,
  p_admin_id UUID,
  p_decision TEXT,
  p_reason TEXT DEFAULT NULL,
  p_deduction_marks NUMERIC DEFAULT 0,
  p_confirm_change BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  incident_id UUID,
  attempt_id UUID,
  quiz_id UUID,
  student_id UUID,
  previous_decision TEXT,
  new_decision TEXT,
  deduction_marks NUMERIC(10, 2),
  original_score NUMERIC(10, 2),
  penalty_marks NUMERIC(10, 2),
  final_score NUMERIC(10, 2),
  reviewed_at TIMESTAMPTZ,
  remaining_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  inc_row public.live_quiz_fullscreen_incidents%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  clean_decision TEXT;
  clean_reason TEXT;
  prev_decision TEXT;
  prev_deduction NUMERIC(10, 2);
  v_deduction NUMERIC(10, 2);
  now_time TIMESTAMPTZ := clock_timestamp();
  is_quiz_ended BOOLEAN;
  remaining_secs INTEGER;
  score_rec RECORD;
  v_event_type TEXT;
BEGIN
  IF p_incident_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'invalid_review_request' USING ERRCODE = '22023';
  END IF;

  clean_decision := lower(btrim(coalesce(p_decision, '')));
  IF clean_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid_decision' USING ERRCODE = '22023';
  END IF;

  clean_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF clean_reason IS NOT NULL AND char_length(clean_reason) > 500 THEN
    clean_reason := left(clean_reason, 500);
  END IF;

  v_deduction := round(coalesce(p_deduction_marks, 0), 2);
  IF v_deduction < 0 THEN
    RAISE EXCEPTION 'invalid_deduction_marks' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO inc_row
  FROM public.live_quiz_fullscreen_incidents
  WHERE id = p_incident_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts
  WHERE id = inc_row.attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants
  WHERE id = attempt_row.participant_id;

  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = attempt_row.quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF (quiz_row.created_by IS DISTINCT FROM p_admin_id) AND NOT EXISTS (
    SELECT 1
    FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = p_admin_id
      AND m.college_id = quiz_row.college_id
      AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'admin_not_authorized' USING ERRCODE = '42501';
  END IF;

  prev_decision := inc_row.admin_decision;
  prev_deduction := coalesce(inc_row.deduction_marks, 0);

  IF prev_decision IS NOT NULL AND NOT coalesce(p_confirm_change, FALSE) THEN
    RAISE EXCEPTION 'decision_change_confirmation_required' USING ERRCODE = '55000';
  END IF;

  is_quiz_ended := (
    quiz_row.status IN ('completed', 'cancelled', 'archived')
    OR quiz_row.archived_at IS NOT NULL
    OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time)
  );

  remaining_secs := coalesce(inc_row.preserved_remaining_seconds, 0);
  IF quiz_row.scheduled_end_at IS NOT NULL THEN
    remaining_secs := LEAST(remaining_secs, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time)))::INTEGER));
  END IF;

  IF clean_decision = 'approved' THEN
    IF is_quiz_ended OR remaining_secs <= 0 THEN
      IF inc_row.status IN ('pending_reason', 'pending_review') THEN
        UPDATE public.live_quiz_fullscreen_incidents
        SET status = 'expired',
            updated_at = now_time
        WHERE id = inc_row.id;
      END IF;

      INSERT INTO public.live_quiz_security_audit_logs (
        college_id, quiz_id, attempt_id, participant_id, student_id,
        incident_id, actor_id, actor_role, event_type, details
      ) VALUES (
        quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, inc_row.student_id,
        inc_row.id, p_admin_id, 'admin', 'admin_reopen_rejected_post_deadline',
        jsonb_build_object(
          'error_code', 'QUIZ_DEADLINE_PASSED',
          'incident_id', inc_row.id,
          'reason', 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.',
          'reviewed_at', now_time
        )
      );

      RAISE EXCEPTION 'QUIZ_DEADLINE_PASSED' USING ERRCODE = '55000';
    END IF;

    IF v_deduction > coalesce(quiz_row.total_marks, 0) THEN
      RAISE EXCEPTION 'deduction_exceeds_total_marks' USING ERRCODE = '22023';
    END IF;

    UPDATE public.live_quiz_fullscreen_incidents
    SET status = 'approved',
        admin_decision = 'approved',
        admin_id = p_admin_id,
        admin_decision_reason = clean_reason,
        admin_decision_at = now_time,
        deduction_marks = v_deduction,
        reentry_approved_at = coalesce(reentry_approved_at, now_time),
        updated_at = now_time
    WHERE id = inc_row.id;

    UPDATE public.live_quiz_attempts
    SET permanently_submitted = FALSE
    WHERE id = attempt_row.id
      AND status = 'submitted';

    INSERT INTO public.live_quiz_reopen_permissions (
      attempt_id, quiz_id, participant_id, student_id, college_id,
      granted_by_admin_id, admin_reason, status, granted_at,
      student_reason, student_requested_at,
      initial_submitted_at, initial_score, initial_submission_reason,
      preserved_remaining_seconds, updated_at
    )
    VALUES (
      attempt_row.id, quiz_row.id, participant_row.id, inc_row.student_id, quiz_row.college_id,
      p_admin_id, clean_reason, CASE WHEN inc_row.reentry_resumed_at IS NULL THEN 'granted' ELSE 'consumed' END, now_time,
      inc_row.student_reason, inc_row.reason_submitted_at,
      coalesce(attempt_row.submitted_at, inc_row.fullscreen_exited_at), attempt_row.score, 'fullscreen_exit',
      remaining_secs, now_time
    )
    ON CONFLICT (attempt_id) DO UPDATE
      SET granted_by_admin_id = EXCLUDED.granted_by_admin_id,
          admin_reason = EXCLUDED.admin_reason,
          status = CASE WHEN inc_row.reentry_resumed_at IS NULL THEN 'granted' ELSE public.live_quiz_reopen_permissions.status END,
          granted_at = coalesce(public.live_quiz_reopen_permissions.granted_at, now_time),
          preserved_remaining_seconds = EXCLUDED.preserved_remaining_seconds,
          updated_at = now_time;

    v_event_type := CASE
      WHEN prev_decision IS NOT NULL THEN 'admin_reapproved_reopening'
      ELSE 'admin_approved_reopening'
    END;
  ELSE
    v_deduction := 0;

    UPDATE public.live_quiz_fullscreen_incidents
    SET status = 'rejected',
        admin_decision = 'rejected',
        admin_id = p_admin_id,
        admin_decision_reason = clean_reason,
        admin_decision_at = now_time,
        deduction_marks = 0,
        updated_at = now_time
    WHERE id = inc_row.id;

    UPDATE public.live_quiz_attempts
    SET permanently_submitted = TRUE
    WHERE id = attempt_row.id
      AND status = 'submitted';

    INSERT INTO public.live_quiz_reopen_permissions (
      attempt_id, quiz_id, participant_id, student_id, college_id,
      granted_by_admin_id, admin_reason, status, granted_at,
      student_reason, student_requested_at,
      initial_submitted_at, initial_score, initial_submission_reason,
      preserved_remaining_seconds, updated_at
    )
    VALUES (
      attempt_row.id, quiz_row.id, participant_row.id, inc_row.student_id, quiz_row.college_id,
      p_admin_id, clean_reason, 'rejected', now_time,
      inc_row.student_reason, inc_row.reason_submitted_at,
      coalesce(attempt_row.submitted_at, inc_row.fullscreen_exited_at), attempt_row.score, 'fullscreen_exit',
      remaining_secs, now_time
    )
    ON CONFLICT (attempt_id) DO UPDATE
      SET granted_by_admin_id = EXCLUDED.granted_by_admin_id,
          admin_reason = EXCLUDED.admin_reason,
          status = 'rejected',
          granted_at = now_time,
          updated_at = now_time;

    v_event_type := 'admin_rejected_reopening';
  END IF;

  SELECT * INTO score_rec
  FROM public.recalculate_live_quiz_attempt_scores(attempt_row.id);

  INSERT INTO public.live_quiz_security_audit_logs (
    college_id, quiz_id, attempt_id, participant_id, student_id,
    incident_id, actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, participant_row.id, inc_row.student_id,
    inc_row.id, p_admin_id, 'admin', v_event_type,
    jsonb_build_object(
      'incident_id', inc_row.id,
      'incident_number', inc_row.incident_number,
      'previous_decision', prev_decision,
      'new_decision', clean_decision,
      'previous_deduction_marks', prev_deduction,
      'new_deduction_marks', v_deduction,
      'deduction_marks', v_deduction,
      'original_score', score_rec.original_score,
      'penalty_marks', score_rec.penalty_marks,
      'final_score', score_rec.final_score,
      'reason', clean_reason,
      'remaining_seconds', remaining_secs,
      'timestamp', now_time
    )
  );

  RETURN QUERY SELECT
    inc_row.id,
    attempt_row.id,
    quiz_row.id,
    inc_row.student_id,
    prev_decision,
    clean_decision,
    v_deduction,
    score_rec.original_score,
    score_rec.penalty_marks,
    score_rec.final_score,
    now_time,
    remaining_secs;
END;
$$;

REVOKE ALL ON FUNCTION public.review_live_quiz_fullscreen_incident(UUID, UUID, TEXT, TEXT, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_live_quiz_fullscreen_incident(UUID, UUID, TEXT, TEXT, NUMERIC, BOOLEAN) TO authenticated, service_role;

-- 11. Multi-incident reopen_live_quiz_attempt (consumes approved incident re-entry while keeping prior exit history intact)
CREATE OR REPLACE FUNCTION public.reopen_live_quiz_attempt(
  p_attempt_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  attempt_id UUID,
  status TEXT,
  deadline_at TIMESTAMPTZ,
  remaining_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  attempt_row public.live_quiz_attempts%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  quiz_row public.live_quizzes%ROWTYPE;
  inc_row public.live_quiz_fullscreen_incidents%ROWTYPE;
  perm_row public.live_quiz_reopen_permissions%ROWTYPE;
  now_time TIMESTAMPTZ := clock_timestamp();
  remaining_secs INTEGER;
  new_deadline TIMESTAMPTZ;
  has_incident BOOLEAN := FALSE;
BEGIN
  IF p_attempt_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_reopen_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS a
  WHERE a.id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.id = attempt_row.participant_id;

  IF NOT FOUND OR participant_row.user_id <> p_user_id THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO quiz_row
  FROM public.live_quizzes AS q
  WHERE q.id = attempt_row.quiz_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.status = 'cancelled' THEN
    RAISE EXCEPTION 'quiz_cancelled' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.status = 'completed' OR (quiz_row.scheduled_end_at IS NOT NULL AND quiz_row.scheduled_end_at <= now_time) THEN
    RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
  END IF;

  IF attempt_row.status = 'in_progress' THEN
    remaining_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (attempt_row.deadline_at - now_time)))::INTEGER);
    RETURN QUERY SELECT attempt_row.id, 'in_progress'::TEXT, attempt_row.deadline_at, remaining_secs;
    RETURN;
  END IF;

  SELECT * INTO inc_row
  FROM public.live_quiz_fullscreen_incidents AS inc
  WHERE inc.attempt_id = p_attempt_id
  ORDER BY inc.incident_number DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    has_incident := TRUE;
    IF inc_row.status = 'rejected' THEN
      RAISE EXCEPTION 'reopen_permission_rejected' USING ERRCODE = '55000';
    ELSIF inc_row.status IN ('pending_reason', 'pending_review') THEN
      RAISE EXCEPTION 'reopen_permission_pending' USING ERRCODE = '55000';
    ELSIF inc_row.status = 'expired' THEN
      RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
    ELSIF inc_row.status <> 'approved' THEN
      RAISE EXCEPTION 'reopen_permission_not_valid' USING ERRCODE = '55000';
    ELSIF inc_row.reentry_resumed_at IS NOT NULL THEN
      RAISE EXCEPTION 'reopen_permission_already_used' USING ERRCODE = '55000';
    END IF;

    remaining_secs := LEAST(
      coalesce(inc_row.preserved_remaining_seconds, 0),
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time)))::INTEGER)
    );
  ELSE
    SELECT * INTO perm_row
    FROM public.live_quiz_reopen_permissions AS perm
    WHERE perm.attempt_id = p_attempt_id
    ORDER BY perm.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'reopen_permission_not_found' USING ERRCODE = 'P0002';
    ELSIF perm_row.status = 'consumed' THEN
      RAISE EXCEPTION 'reopen_permission_already_used' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'rejected' THEN
      RAISE EXCEPTION 'reopen_permission_rejected' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'requested' THEN
      RAISE EXCEPTION 'reopen_permission_pending' USING ERRCODE = '55000';
    ELSIF perm_row.status = 'expired' THEN
      RAISE EXCEPTION 'reopening_expired' USING ERRCODE = '55000';
    ELSIF perm_row.status <> 'granted' THEN
      RAISE EXCEPTION 'reopen_permission_not_valid' USING ERRCODE = '55000';
    END IF;

    remaining_secs := LEAST(
      coalesce(perm_row.preserved_remaining_seconds, 0),
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (quiz_row.scheduled_end_at - now_time)))::INTEGER)
    );
  END IF;

  IF remaining_secs <= 0 THEN
    IF has_incident THEN
      UPDATE public.live_quiz_fullscreen_incidents
      SET status = 'expired',
          updated_at = now_time
      WHERE id = inc_row.id;
    END IF;
    UPDATE public.live_quiz_reopen_permissions
    SET status = 'expired',
        updated_at = now_time
    WHERE attempt_id = p_attempt_id
      AND status = 'granted';
    RETURN QUERY SELECT attempt_row.id, 'expired'::TEXT, attempt_row.deadline_at, 0;
    RETURN;
  END IF;

  new_deadline := LEAST(
    now_time + (remaining_secs || ' seconds')::INTERVAL,
    quiz_row.scheduled_end_at
  );

  IF has_incident THEN
    UPDATE public.live_quiz_fullscreen_incidents
    SET reentry_resumed_at = now_time,
        updated_at = now_time
    WHERE id = inc_row.id;
  END IF;

  UPDATE public.live_quiz_reopen_permissions
  SET status = 'consumed',
      consumed_at = now_time,
      updated_at = now_time
  WHERE attempt_id = p_attempt_id
    AND status = 'granted';

  INSERT INTO public.live_quiz_result_history (
    result_id, quiz_id, participant_id, attempt_id, version,
    submission_status, submission_reason, correct_answers, incorrect_answers,
    unanswered_questions, marks_obtained, total_marks, accuracy_percentage,
    time_taken_ms, submitted_at, recorded_at, change_reason
  )
  SELECT
    r.id, r.quiz_id, r.participant_id, r.attempt_id, r.version,
    r.submission_status, r.submission_reason, r.correct_answers, r.incorrect_answers,
    r.unanswered_questions, r.marks_obtained, r.total_marks, r.accuracy_percentage,
    r.time_taken_ms, r.submitted_at, now_time, 'reopened_after_fullscreen_exit'
  FROM public.live_quiz_results AS r
  WHERE r.attempt_id = attempt_row.id;

  UPDATE public.live_quiz_results AS res
  SET submission_status = 'in_progress',
      initial_submitted_at = coalesce(res.initial_submitted_at, res.submitted_at),
      initial_score = coalesce(res.initial_score, res.marks_obtained),
      initial_submission_reason = coalesce(res.initial_submission_reason, res.submission_reason),
      reopened_at = now_time,
      version = res.version + 1
  WHERE res.attempt_id = attempt_row.id;

  UPDATE public.live_quiz_attempts AS a
  SET status = 'in_progress',
      submitted_at = NULL,
      score = NULL,
      deadline_at = new_deadline,
      submission_reason = 'normal',
      reopen_count = coalesce(a.reopen_count, 0) + 1,
      permanently_submitted = FALSE
  WHERE a.id = attempt_row.id;

  INSERT INTO public.live_quiz_security_audit_logs (
    college_id, quiz_id, attempt_id, participant_id, student_id,
    incident_id, actor_id, actor_role, event_type, details
  )
  VALUES (
    quiz_row.college_id, quiz_row.id, attempt_row.id, attempt_row.participant_id, p_user_id,
    CASE WHEN has_incident THEN inc_row.id ELSE NULL END,
    p_user_id, 'student', 'student_reopened_attempt',
    jsonb_build_object(
      'incident_id', CASE WHEN has_incident THEN inc_row.id ELSE NULL END,
      'incident_number', CASE WHEN has_incident THEN inc_row.incident_number ELSE NULL END,
      'deadline_at', new_deadline,
      'preserved_remaining_seconds', remaining_secs,
      'reopen_count', coalesce(attempt_row.reopen_count, 0) + 1
    )
  );

  RETURN QUERY SELECT attempt_row.id, 'in_progress'::TEXT, new_deadline, remaining_secs;
END;
$$;

REVOKE ALL ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_live_quiz_attempt(UUID, UUID) TO authenticated, service_role;

-- 12. Ensure submit_live_quiz_question_response stays accurate with original_score / penalty_marks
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
  PERFORM public.expire_overdue_fullscreen_incidents(p_quiz_id, NULL);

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
        submitted_at = LEAST(attempt.deadline_at, clock_timestamp()),
        original_score = public.live_quiz_attempt_raw_score(attempt.id),
        penalty_marks = public.live_quiz_attempt_penalty_marks(attempt.id),
        score = public.live_quiz_attempt_score(attempt.id),
        permanently_submitted = TRUE
    WHERE attempt.quiz_id = quiz_row.id
      AND attempt.status = 'in_progress'
      AND attempt.deadline_at <= clock_timestamp();
    GET DIAGNOSTICS current_count = ROW_COUNT;
    finalized_count := finalized_count + current_count;

    IF quiz_row.status IN ('hosted', 'live')
       AND quiz_row.scheduled_end_at <= clock_timestamp()
       AND NOT EXISTS (
         SELECT 1 FROM public.live_quiz_attempts AS active_att
         WHERE active_att.quiz_id = quiz_row.id
           AND active_att.status = 'in_progress'
           AND active_att.deadline_at > clock_timestamp()
       ) THEN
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
