-- Persist optional validated structured diagram metadata directly alongside AI Tutor messages.
-- Preserves full backward compatibility with existing rows (NULL) and strict owner RLS.
ALTER TABLE public.ai_tutor_messages
  ADD COLUMN IF NOT EXISTS structured_diagram JSONB DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ai_tutor_messages_structured_diagram_object'
      AND conrelid = 'public.ai_tutor_messages'::regclass
  ) THEN
    ALTER TABLE public.ai_tutor_messages
      ADD CONSTRAINT ai_tutor_messages_structured_diagram_object
      CHECK (structured_diagram IS NULL OR jsonb_typeof(structured_diagram) = 'object');
  END IF;
END $$;
