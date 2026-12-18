-- Prevent legacy practice feedback and unneeded write capabilities from being exposed.
-- Completely revoke all table-level privileges from authenticated to eliminate default
-- INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, and TRIGGER grants.
-- Ownership remains enforced by the existing RLS policy; only safe response
-- fields are selectable by authenticated users. Answer evaluation stays server-side.
REVOKE ALL ON TABLE public.quiz_mock_responses FROM authenticated;
REVOKE SELECT (feedback) ON TABLE public.quiz_mock_responses FROM authenticated;
GRANT SELECT (
  id,
  session_id,
  question_id,
  user_id,
  selected_answer,
  visited,
  marked_for_review,
  time_spent_seconds,
  updated_at
) ON TABLE public.quiz_mock_responses TO authenticated;
