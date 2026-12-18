DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.live_quiz_attempts
    GROUP BY participant_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Live Quiz Arena has participants with multiple attempts. No attempts were deleted; review and resolve those records before enforcing one attempt per participant.'
      USING ERRCODE = '23514';
  END IF;
END
$$;

ALTER TABLE public.live_quizzes
  ALTER COLUMN attempt_limit SET DEFAULT 1,
  DROP CONSTRAINT IF EXISTS live_quizzes_attempt_limit_check;

UPDATE public.live_quizzes
SET attempt_limit = 1
WHERE attempt_limit <> 1;

ALTER TABLE public.live_quizzes
  ADD CONSTRAINT live_quizzes_attempt_limit_check CHECK (attempt_limit = 1),
  ADD COLUMN results_released_at TIMESTAMPTZ;

ALTER TABLE public.live_quiz_attempts
  ADD CONSTRAINT live_quiz_attempts_participant_once_key UNIQUE (participant_id);

DROP INDEX IF EXISTS public.live_quiz_attempts_one_active_per_participant_key;

CREATE TABLE public.live_quiz_results (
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

CREATE INDEX live_quiz_results_quiz_score_idx
  ON public.live_quiz_results (quiz_id, marks_obtained DESC, time_taken_ms, submitted_at);

ALTER TABLE public.live_quiz_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_results FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.live_quiz_results TO service_role;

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
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  expected_question_count INTEGER;
  available_question_count INTEGER;
  current_status TEXT;
BEGIN
  SELECT quiz.question_count, attempt.status
  INTO expected_question_count, current_status
  FROM public.live_quiz_attempts AS attempt
  JOIN public.live_quizzes AS quiz ON quiz.id = attempt.quiz_id
  WHERE attempt.id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF current_status NOT IN ('submitted', 'timed_out') THEN
    RAISE EXCEPTION 'attempt_not_finalized' USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::INTEGER
  INTO available_question_count
  FROM public.live_quiz_attempts AS attempt
  JOIN public.live_quiz_questions AS question ON question.quiz_id = attempt.quiz_id
  JOIN public.live_quiz_answer_keys AS answer_key
    ON answer_key.quiz_id = question.quiz_id
   AND answer_key.question_id = question.id
  WHERE attempt.id = p_attempt_id;
  IF available_question_count <> expected_question_count THEN
    RAISE EXCEPTION 'quiz_answer_key_incomplete' USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
  WITH target_attempt AS (
    SELECT attempt.*, quiz.total_marks AS quiz_total_marks, quiz.question_count AS quiz_question_count
    FROM public.live_quiz_attempts AS attempt
    JOIN public.live_quizzes AS quiz ON quiz.id = attempt.quiz_id
    WHERE attempt.id = p_attempt_id
      AND attempt.status IN ('submitted', 'timed_out')
  ),
  question_results AS (
    SELECT
      question.id,
      response.selected_option,
      answer_key.correct_option,
      (
        target_attempt.option_order -> question.id::TEXT
          ->> response.selected_option::TEXT
      )::SMALLINT AS selected_original_option
    FROM target_attempt
    JOIN public.live_quiz_questions AS question
      ON question.quiz_id = target_attempt.quiz_id
    JOIN public.live_quiz_answer_keys AS answer_key
      ON answer_key.quiz_id = question.quiz_id
     AND answer_key.question_id = question.id
    LEFT JOIN public.live_quiz_attempt_responses AS response
      ON response.attempt_id = target_attempt.id
     AND response.quiz_id = target_attempt.quiz_id
     AND response.question_id = question.id
  )
  SELECT
    count(*) FILTER (
      WHERE question_results.selected_option IS NOT NULL
        AND question_results.selected_original_option = question_results.correct_option
    )::INTEGER,
    count(*) FILTER (
      WHERE question_results.selected_option IS NOT NULL
        AND question_results.selected_original_option <> question_results.correct_option
    )::INTEGER,
    count(*) FILTER (WHERE question_results.selected_option IS NULL)::INTEGER,
    target_attempt.score::NUMERIC(10, 2),
    target_attempt.quiz_total_marks::NUMERIC(10, 2),
    round(
      count(*) FILTER (
        WHERE question_results.selected_option IS NOT NULL
          AND question_results.selected_original_option = question_results.correct_option
      ) * 100.0 / NULLIF(count(*), 0),
      2
    )::NUMERIC(5, 2),
    greatest(
      0,
      least(
        floor(extract(epoch FROM (target_attempt.submitted_at - target_attempt.started_at)) * 1000),
        floor(extract(epoch FROM (target_attempt.deadline_at - target_attempt.started_at)) * 1000)
      )
    )::INTEGER,
    target_attempt.status,
    target_attempt.submitted_at
  FROM target_attempt
  JOIN question_results ON TRUE
  GROUP BY target_attempt.score, target_attempt.quiz_total_marks,
    target_attempt.submitted_at, target_attempt.started_at,
    target_attempt.deadline_at, target_attempt.status;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_live_quiz_attempt_result(p_attempt_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result_id_value UUID;
BEGIN
  SELECT id INTO result_id_value
  FROM public.live_quiz_results
  WHERE attempt_id = p_attempt_id;
  IF FOUND THEN
    RETURN result_id_value;
  END IF;

  INSERT INTO public.live_quiz_results (
    quiz_id, participant_id, attempt_id, submission_status, correct_answers,
    incorrect_answers, unanswered_questions, marks_obtained, total_marks,
    accuracy_percentage, time_taken_ms, submitted_at
  )
  SELECT
    attempt.quiz_id,
    attempt.participant_id,
    attempt.id,
    evaluation.submission_status,
    evaluation.correct_answers,
    evaluation.incorrect_answers,
    evaluation.unanswered_questions,
    evaluation.marks_obtained,
    evaluation.total_marks,
    evaluation.accuracy_percentage,
    evaluation.time_taken_ms,
    evaluation.submitted_at
  FROM (
    SELECT id, quiz_id, participant_id
    FROM public.live_quiz_attempts
    WHERE id = p_attempt_id
      AND status IN ('submitted', 'timed_out')
  ) AS attempt
  CROSS JOIN LATERAL public.live_quiz_attempt_evaluation(attempt.id) AS evaluation
  ON CONFLICT (participant_id) DO NOTHING
  RETURNING id INTO result_id_value;

  IF result_id_value IS NULL THEN
    SELECT id INTO result_id_value
    FROM public.live_quiz_results
    WHERE attempt_id = p_attempt_id;
  END IF;

  IF result_id_value IS NULL THEN
    RAISE EXCEPTION 'quiz_result_conflict' USING ERRCODE = '23505';
  END IF;

  RETURN result_id_value;
END;
$$;

CREATE OR REPLACE FUNCTION public.on_live_quiz_attempt_finalized()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.record_live_quiz_attempt_result(NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER live_quiz_attempt_result_after_finalization
  AFTER UPDATE OF status ON public.live_quiz_attempts
  FOR EACH ROW
  WHEN (OLD.status = 'in_progress' AND NEW.status IN ('submitted', 'timed_out'))
  EXECUTE FUNCTION public.on_live_quiz_attempt_finalized();

CREATE OR REPLACE FUNCTION public.start_live_quiz_attempt(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  attempt_id UUID,
  quiz_id UUID,
  attempt_number INTEGER,
  status TEXT,
  question_order UUID[],
  option_order JSONB,
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  attempt_limit INTEGER,
  attempts_used INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  participant_row public.live_quiz_participants%ROWTYPE;
  attempt_row public.live_quiz_attempts%ROWTYPE;
  question_order_value UUID[];
  option_order_value JSONB := '{}'::JSONB;
  one_question UUID;
  option_order_array INTEGER[];
  attempt_start_time TIMESTAMPTZ;
  attempt_deadline_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO quiz_row
  FROM public.live_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO participant_row
  FROM public.live_quiz_participants AS participant
  WHERE participant.quiz_id = p_quiz_id
    AND participant.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'participant_not_registered' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO attempt_row
  FROM public.live_quiz_attempts AS attempt
  WHERE attempt.participant_id = participant_row.id
  FOR UPDATE;
  IF FOUND THEN
    IF attempt_row.status = 'in_progress'
       AND attempt_row.deadline_at <= clock_timestamp() THEN
      UPDATE public.live_quiz_attempts
      SET status = 'timed_out',
          submitted_at = attempt_row.deadline_at,
          score = public.live_quiz_attempt_score(attempt_row.id)
      WHERE id = attempt_row.id
      RETURNING * INTO attempt_row;
    END IF;

    RETURN QUERY SELECT attempt_row.id, attempt_row.quiz_id, attempt_row.attempt_number,
      attempt_row.status, attempt_row.question_order, attempt_row.option_order,
      attempt_row.started_at, attempt_row.deadline_at, 1,
      1;
    RETURN;
  END IF;

  IF quiz_row.status <> 'live'
     OR clock_timestamp() < quiz_row.scheduled_start_at
     OR clock_timestamp() >= quiz_row.scheduled_end_at THEN
    RAISE EXCEPTION 'attempt_unavailable' USING ERRCODE = '55000';
  END IF;

  SELECT coalesce(array_agg(question.id ORDER BY random()), '{}'::UUID[])
  INTO question_order_value
  FROM public.live_quiz_questions AS question
  WHERE question.quiz_id = p_quiz_id;

  FOREACH one_question IN ARRAY question_order_value LOOP
    SELECT array_agg(option_index ORDER BY
      CASE WHEN quiz_row.shuffle_options THEN random() ELSE option_index::DOUBLE PRECISION END,
      option_index
    )
    INTO option_order_array
    FROM generate_series(0, 3) AS options(option_index);
    option_order_value := option_order_value ||
      jsonb_build_object(one_question::TEXT, to_jsonb(option_order_array));
  END LOOP;

  attempt_start_time := clock_timestamp();
  attempt_deadline_time := attempt_start_time + make_interval(mins => quiz_row.attempt_duration_minutes);

  INSERT INTO public.live_quiz_attempts (
    quiz_id, participant_id, attempt_number, question_order, option_order,
    started_at, deadline_at
  )
  VALUES (
    p_quiz_id, participant_row.id, 1, question_order_value,
    option_order_value, attempt_start_time, attempt_deadline_time
  )
  RETURNING * INTO attempt_row;

  RETURN QUERY SELECT attempt_row.id, attempt_row.quiz_id, attempt_row.attempt_number,
    attempt_row.status, attempt_row.question_order, attempt_row.option_order,
    attempt_row.started_at, attempt_row.deadline_at, 1, 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_live_quiz_results(
  p_quiz_id UUID,
  p_user_id UUID
)
RETURNS TABLE (quiz_id UUID, released_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  quiz_row public.live_quizzes%ROWTYPE;
  release_time TIMESTAMPTZ;
BEGIN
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
  ) THEN
    RAISE EXCEPTION 'college_admin_required' USING ERRCODE = '42501';
  END IF;
  IF quiz_row.result_release <> 'manual' THEN
    RAISE EXCEPTION 'manual_release_not_configured' USING ERRCODE = '55000';
  END IF;
  IF quiz_row.status NOT IN ('completed', 'cancelled')
     OR EXISTS (
       SELECT 1 FROM public.live_quiz_attempts AS attempt
       WHERE attempt.quiz_id = p_quiz_id AND attempt.status = 'in_progress'
     ) THEN
    RAISE EXCEPTION 'quiz_attempts_still_active' USING ERRCODE = '55000';
  END IF;

  release_time := coalesce(quiz_row.results_released_at, clock_timestamp());
  UPDATE public.live_quizzes
  SET results_released_at = release_time, updated_at = clock_timestamp()
  WHERE id = p_quiz_id;

  RETURN QUERY SELECT p_quiz_id, release_time;
END;
$$;

REVOKE ALL ON FUNCTION public.live_quiz_attempt_evaluation(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_live_quiz_attempt_result(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_live_quiz_results(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_quiz_attempt_evaluation(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_live_quiz_attempt_result(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_live_quiz_results(UUID, UUID) TO service_role;

DO $$
DECLARE
  finalized_attempt RECORD;
BEGIN
  FOR finalized_attempt IN
    SELECT id
    FROM public.live_quiz_attempts
    WHERE status IN ('submitted', 'timed_out')
  LOOP
    PERFORM public.record_live_quiz_attempt_result(finalized_attempt.id);
  END LOOP;
END
$$;
