-- ============================================================================
-- Migration: Live Quiz Arena Timing, Marks, Answer Saving, and Availability Fix
-- Timestamp: 20261123160000
-- ============================================================================
-- 1. Correct marks and score calculation:
--    - Floor obtained marks at 0 to prevent negative total scores.
--    - Respect quiz-level negative marking toggle and question-level negative marks.
--    - Never award marks for unanswered questions.
-- 2. Correct accuracy calculation:
--    - Calculate accuracy as (correct_answers / total_questions) * 100.
--    - Keep marks and accuracy separate.
-- 3. Correct time taken calculation across reopening cycles:
--    - Authoritative server calculation bounded within [0, quiz_duration_seconds].
--    - For reopened attempts, calculate actual active time:
--      prior_active_time + current_session_active_time.
--    - Exclude idle waiting time between submission and admin reopening.
-- 4. Correct quiz start availability:
--    - Prevent starting before scheduled_start_at.
--    - Authoritative attempt deadline bounded by attempt_duration_minutes and scheduled_end_at.
-- 5. Safe recalculation routine:
--    - public.recalculate_live_quiz_results to re-evaluate existing results safely.
-- ============================================================================

-- 1. Security definer routine: live_quiz_attempt_score
CREATE OR REPLACE FUNCTION public.live_quiz_attempt_score(p_attempt_id UUID)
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

REVOKE ALL ON FUNCTION public.live_quiz_attempt_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_score(UUID) TO service_role;

-- 2. Security definer routine: live_quiz_attempt_evaluation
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
  correct_count INTEGER := 0;
  incorrect_count INTEGER := 0;
  unanswered_count INTEGER := 0;
  total_questions_count INTEGER := 0;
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

  -- Grade each question accurately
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
      obtained_marks := obtained_marks + q_marks;
    ELSE
      incorrect_count := incorrect_count + 1;
      IF quiz_row.negative_marking THEN
        obtained_marks := obtained_marks - q_neg_marks;
      END IF;
    END IF;
  END LOOP;

  IF obtained_marks < 0 THEN
    obtained_marks := 0;
  END IF;
  obtained_marks := round(obtained_marks, 2);

  -- Authoritative accuracy calculation: (correct_answers / total_questions) * 100
  total_questions_count := GREATEST(1, coalesce(quiz_row.question_count, (correct_count + incorrect_count + unanswered_count)));
  accuracy_value := round((correct_count::NUMERIC / total_questions_count::NUMERIC) * 100, 2);

  -- Authoritative elapsed time calculation
  total_duration_secs := coalesce(quiz_row.attempt_duration_minutes, 30) * 60;

  -- Check if this attempt had consumed reopening permissions
  SELECT * INTO perm_row
  FROM public.live_quiz_reopen_permissions
  WHERE attempt_id = attempt_row.id AND status = 'consumed'
  ORDER BY consumed_at DESC
  LIMIT 1;

  IF FOUND AND perm_row.consumed_at IS NOT NULL THEN
    -- Active time in previous sessions before reopening
    prior_time_secs := GREATEST(0, total_duration_secs - coalesce(perm_row.preserved_remaining_seconds, total_duration_secs));
    -- Active time in resumed session
    session_time_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.submitted_at - perm_row.consumed_at))::INTEGER);
    session_time_secs := LEAST(session_time_secs, coalesce(perm_row.preserved_remaining_seconds, total_duration_secs));
    elapsed_secs := LEAST(total_duration_secs, prior_time_secs + session_time_secs);
  ELSE
    -- Standard single-session attempt
    elapsed_secs := GREATEST(0, EXTRACT(EPOCH FROM (attempt_row.submitted_at - attempt_row.started_at))::INTEGER);
    elapsed_secs := LEAST(total_duration_secs, elapsed_secs);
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

-- 3. Security definer routine: record_live_quiz_attempt_result (Preserves result history)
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
        marks_obtained = EXCLUDED.marks_obtained,
        total_marks = EXCLUDED.total_marks,
        accuracy_percentage = EXCLUDED.accuracy_percentage,
        time_taken_ms = EXCLUDED.time_taken_ms,
        submitted_at = EXCLUDED.submitted_at,
        version = public.live_quiz_results.version + 1
  RETURNING id INTO result_id;

  -- Record snapshot in live_quiz_result_history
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

-- 4. Security definer routine: start_live_quiz_attempt
--    - Enforces scheduled start window (cannot start before scheduled_start_at).
--    - Enforces authoritative attempt_duration_minutes bounded by scheduled_end_at.
--    - Starts timer strictly when the attempt begins.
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

  IF quiz_row.status = 'archived' OR quiz_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'quiz_archived' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.status <> 'live' THEN
    IF quiz_row.scheduled_start_at IS NOT NULL AND quiz_row.scheduled_start_at > clock_timestamp() THEN
      RAISE EXCEPTION 'schedule_not_started' USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'quiz_not_live' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.started_at IS NULL AND quiz_row.scheduled_start_at IS NOT NULL AND quiz_row.scheduled_start_at > clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_not_started' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS p
  WHERE p.quiz_id = p_quiz_id AND p.user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_registered' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO existing_attempt
  FROM public.live_quiz_attempts AS a
  WHERE a.participant_id = participant_row.id;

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
    start_time + make_interval(mins => quiz_row.attempt_duration_minutes),
    quiz_row.scheduled_end_at
  );

  FOR question_item IN
    SELECT q.id
    FROM public.live_quiz_questions AS q
    WHERE q.quiz_id = p_quiz_id
    ORDER BY random()
  LOOP
    question_order_value := array_append(question_order_value, question_item.id);
    indexes_array := ARRAY[0, 1, 2, 3];
    FOR idx IN REVERSE 4..2 LOOP
      rand_idx := floor(random() * idx + 1)::INTEGER;
      swap_val := indexes_array[idx];
      indexes_array[idx] := indexes_array[rand_idx];
      indexes_array[rand_idx] := swap_val;
    END LOOP;
    option_order_value := jsonb_set(
      option_order_value,
      ARRAY[question_item.id::TEXT],
      to_jsonb(indexes_array)
    );
  END LOOP;

  IF cardinality(question_order_value) = 0 THEN
    RAISE EXCEPTION 'no_questions_available' USING ERRCODE = '55000';
  END IF;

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

-- 5. Safe recalculation routine: recalculate_live_quiz_results
--    - Recalculates submitted/timed_out results safely without modifying or deleting answers.
CREATE OR REPLACE FUNCTION public.recalculate_live_quiz_results(p_quiz_id UUID DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  attempt_rec RECORD;
  recalculated_count INTEGER := 0;
BEGIN
  FOR attempt_rec IN
    SELECT id
    FROM public.live_quiz_attempts
    WHERE status IN ('submitted', 'timed_out')
      AND submitted_at IS NOT NULL
      AND (p_quiz_id IS NULL OR quiz_id = p_quiz_id)
    ORDER BY id
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.record_live_quiz_attempt_result(attempt_rec.id);
    recalculated_count := recalculated_count + 1;
  END LOOP;

  RETURN recalculated_count;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_live_quiz_results(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_live_quiz_results(UUID) TO service_role;

-- 6. Security definer routine: start_live_quiz
--    - Enables admin to manually start scheduled quiz at any time (even before scheduled_start_at).
--    - Idempotent: returns existing live state on repeated clicks without duplicate errors.
--    - Automatically syncs scheduled_start_at to actual start time when started early.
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

  -- Idempotency check: if already live, return current start time safely without error
  IF quiz_row.status = 'live' THEN
    RETURN QUERY SELECT p_quiz_id, 'live'::TEXT, quiz_row.started_at;
    RETURN;
  END IF;

  IF quiz_row.status <> 'hosted' THEN
    RAISE EXCEPTION 'quiz_not_hosted' USING ERRCODE = '55000';
  END IF;

  IF quiz_row.scheduled_end_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'schedule_ended' USING ERRCODE = '55000';
  END IF;

  start_time := clock_timestamp();
  UPDATE public.live_quizzes
  SET status = 'live',
      started_at = coalesce(started_at, start_time),
      scheduled_start_at = LEAST(scheduled_start_at, start_time),
      updated_at = start_time
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, 'live'::TEXT, start_time;
END;
$$;

REVOKE ALL ON FUNCTION public.start_live_quiz(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_live_quiz(UUID, UUID) TO service_role;

