-- Store the selected answer length with each AI Tutor question/answer pair.
-- Existing messages remain valid with NULL for historical mark metadata.
ALTER TABLE public.ai_tutor_messages
  ADD COLUMN IF NOT EXISTS marks_requested TEXT;
