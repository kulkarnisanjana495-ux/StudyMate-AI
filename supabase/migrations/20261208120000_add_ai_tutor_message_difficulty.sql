-- Migration: 20261208120000_add_ai_tutor_message_difficulty.sql
-- Adds per-message difficulty_level, output_intent, and mcq_count persistence for AI Tutor conversations.

ALTER TABLE public.ai_tutor_messages
  ADD COLUMN IF NOT EXISTS difficulty_level TEXT
    CHECK (difficulty_level IS NULL OR difficulty_level IN ('beginner', 'intermediate', 'expert')),
  ADD COLUMN IF NOT EXISTS output_intent TEXT
    CHECK (output_intent IS NULL OR output_intent IN ('explanation', 'mcq')),
  ADD COLUMN IF NOT EXISTS mcq_count INTEGER
    CHECK (mcq_count IS NULL OR (mcq_count >= 1 AND mcq_count <= 20));

CREATE INDEX IF NOT EXISTS ai_tutor_messages_difficulty_idx
  ON public.ai_tutor_messages (conversation_id, created_at ASC)
  WHERE difficulty_level IS NOT NULL;
