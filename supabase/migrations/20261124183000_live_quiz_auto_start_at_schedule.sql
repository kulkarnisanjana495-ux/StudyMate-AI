-- Forward-only Migration: Auto-start scheduled quizzes at scheduled_start_at and protect student attempt duration
-- 1. Updates auto_start_scheduled_live_quizzes to start ALL hosted quizzes at scheduled_start_at (regardless of start_mode)
-- 2. Updates start_live_quiz_attempt to auto-start on-the-fly and guarantee full attempt_duration_minutes to students
-- 3. Reschedules pg_cron job live_quiz_arena_auto_start_quizzes

-- ----------------------------------------------------------------------------
-- 1. Auto-start routine: auto_start_scheduled_live_quizzes
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_start_scheduled_live_quizzes()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  started_count INTEGER := 0;
  quiz_record RECORD;
  start_time TIMESTAMPTZ;
BEGIN
  FOR quiz_record IN
    SELECT id
    FROM public.live_quizzes
    WHERE status = 'hosted'
      AND scheduled_start_at <= clock_timestamp()
      AND scheduled_end_at > clock_timestamp()
      AND (archived_at IS NULL)
    FOR UPDATE SKIP LOCKED
  LOOP
    start_time := clock_timestamp();
    UPDATE public.live_quizzes
    SET status = 'live',
        started_at = coalesce(started_at, start_time),
        updated_at = start_time
    WHERE id = quiz_record.id
      AND status = 'hosted';

    started_count := started_count + 1;
  END LOOP;

  RETURN started_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_start_scheduled_live_quizzes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_start_scheduled_live_quizzes() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Reschedule pg_cron job for automated minute-by-minute execution
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule(jobid)
      FROM cron.job
      WHERE jobname = 'live_quiz_arena_auto_start_quizzes';
    EXCEPTION WHEN OTHERS THEN
      -- Ignore if not present
    END;

    PERFORM cron.schedule(
      'live_quiz_arena_auto_start_quizzes',
      '* * * * *',
      'SELECT public.auto_start_scheduled_live_quizzes();'
    );
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Update start_live_quiz_attempt: On-the-fly auto-start & full attempt duration
-- ----------------------------------------------------------------------------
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

  -- Time-based fallback: if quiz is hosted and scheduled start has arrived, transition immediately!
  IF quiz_row.status = 'hosted'
     AND quiz_row.scheduled_start_at IS NOT NULL
     AND quiz_row.scheduled_start_at <= clock_timestamp()
     AND quiz_row.scheduled_end_at > clock_timestamp() THEN
    start_time := clock_timestamp();
    UPDATE public.live_quizzes
    SET status = 'live',
        started_at = coalesce(started_at, start_time),
        updated_at = start_time
    WHERE id = p_quiz_id AND status = 'hosted';
    quiz_row.status := 'live';
    quiz_row.started_at := coalesce(quiz_row.started_at, start_time);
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

  -- Last time to start: Reject new attempts if scheduled_end_at has passed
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

  -- Student gets independent attempt duration timer from their actual start time
  start_time := clock_timestamp();
  deadline_time := start_time + make_interval(mins => quiz_row.attempt_duration_minutes);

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
