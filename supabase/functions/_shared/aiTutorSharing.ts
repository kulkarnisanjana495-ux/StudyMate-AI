export const AI_TUTOR_GET_SHARE_STATUS_ACTION = 'get_share_status';
export const AI_TUTOR_CREATE_SHARE_LINK_ACTION = 'create_share_link';
export const AI_TUTOR_REVOKE_SHARE_LINK_ACTION = 'revoke_share_link';
export const AI_TUTOR_GET_SHARED_CONVERSATION_ACTION = 'get_shared_conversation';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export interface SharedTutorMessagePayload {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source_pages: number[];
  marks_requested: string | null;
  created_at: string;
}

export interface SharedTutorConversationPayload {
  title: string;
  expertise_level: string;
  active_mode: string;
  shared_at: string;
  updated_at: string;
  read_only: true;
  messages: SharedTutorMessagePayload[];
}

export type TutorShareRequest =
  | { action: 'get_share_status'; conversationId: string }
  | { action: 'create_share_link'; conversationId: string }
  | { action: 'revoke_share_link'; conversationId: string }
  | { action: 'get_shared_conversation'; shareToken: string };

export function generateShareToken(): string {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  let binary = '';
  for (const byte of randomBytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isValidShareToken(value: unknown): value is string {
  return typeof value === 'string' && SHARE_TOKEN_PATTERN.test(value.trim());
}

export function parseTutorShareRequest(body: unknown): TutorShareRequest | null {
  if (!body || typeof body !== 'object') return null;
  const input = body as Record<string, unknown>;
  const action = input.action;

  if (
    action === AI_TUTOR_GET_SHARE_STATUS_ACTION ||
    action === AI_TUTOR_CREATE_SHARE_LINK_ACTION ||
    action === AI_TUTOR_REVOKE_SHARE_LINK_ACTION
  ) {
    if (typeof input.conversation_id !== 'string' || !UUID_PATTERN.test(input.conversation_id)) {
      return null;
    }
    return { action, conversationId: input.conversation_id };
  }

  if (action === AI_TUTOR_GET_SHARED_CONVERSATION_ACTION) {
    if (!isValidShareToken(input.share_token)) return null;
    return { action, shareToken: input.share_token.trim() };
  }

  return null;
}

/**
 * Strips all owner identifiers (user_id, email, conversation_id, document_id,
 * PDF storage paths, and signed storage URLs) from shared conversation data so
 * anonymous recipients receive strictly read-only conversation content.
 */
export function sanitizeSharedConversationPayload(
  share: { created_at: string },
  conversation: {
    title: string;
    expertise_level: string;
    active_mode: string;
    updated_at: string;
  },
  messages: Array<{
    id: string;
    role: string;
    content: string;
    source_pages?: unknown;
    marks_requested?: unknown;
    created_at: string;
  }>,
): SharedTutorConversationPayload {
  const orderedMessages: SharedTutorMessagePayload[] = [...messages]
    .filter((msg) => msg.role === 'user' || msg.role === 'assistant')
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((msg) => ({
      id: msg.id,
      role: msg.role as 'user' | 'assistant',
      content: msg.content,
      source_pages: Array.isArray(msg.source_pages)
        ? msg.source_pages.filter((page): page is number => Number.isInteger(page) && page > 0)
        : [],
      marks_requested: typeof msg.marks_requested === 'string' ? msg.marks_requested : null,
      created_at: msg.created_at,
    }));

  return {
    title: conversation.title,
    expertise_level: conversation.expertise_level,
    active_mode: conversation.active_mode,
    shared_at: share.created_at,
    updated_at: conversation.updated_at,
    read_only: true,
    messages: orderedMessages,
  };
}
