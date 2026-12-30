-- Secure backend-controlled read-only sharing for AI Tutor conversations.
-- Only conversation owners can read their share metadata via RLS, while public
-- read-only access goes strictly through the validated active share_token handler.

CREATE TABLE IF NOT EXISTS public.ai_tutor_shared_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  share_token TEXT NOT NULL UNIQUE CHECK (length(share_token) >= 32),
  is_active BOOLEAN NOT NULL DEFAULT true,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_tutor_shared_conversations_conv_owner_fkey
    FOREIGN KEY (conversation_id, user_id)
    REFERENCES public.ai_tutor_conversations (id, user_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS ai_tutor_shared_conversations_active_conv_idx
  ON public.ai_tutor_shared_conversations (conversation_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS ai_tutor_shared_conversations_token_active_idx
  ON public.ai_tutor_shared_conversations (share_token)
  WHERE is_active = true;

ALTER TABLE public.ai_tutor_shared_conversations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_tutor_shared_conversations FROM PUBLIC, anon;
GRANT SELECT ON public.ai_tutor_shared_conversations TO authenticated;

DROP POLICY IF EXISTS "AI Tutor owners read their share links" ON public.ai_tutor_shared_conversations;
CREATE POLICY "AI Tutor owners read their share links"
  ON public.ai_tutor_shared_conversations FOR SELECT TO authenticated
  USING (user_id = auth.uid());
