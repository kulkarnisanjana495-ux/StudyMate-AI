export const AI_TUTOR_DELETE_CONVERSATION_ACTION = 'delete_conversation';
export const AI_TUTOR_CLEANUP_INCOMPLETE_CONVERSATIONS_ACTION = 'cleanup_incomplete_conversations';
export const AI_TUTOR_DELETE_ALL_CONVERSATIONS_ACTION = 'delete_all_conversations';
export const AI_TUTOR_PREVIEW_DELETE_ALL_CONVERSATIONS_ACTION = 'preview_delete_all_conversations';

export type TutorDeletionRequest =
  | { type: 'one'; conversationId: string }
  | { type: 'cleanup_incomplete' }
  | { type: 'all' };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDeleteConversationRequest(conversationId: string) {
  return { action: AI_TUTOR_DELETE_CONVERSATION_ACTION, conversation_id: conversationId } as const;
}

export function createDeleteAllConversationsRequest() {
  return { action: AI_TUTOR_DELETE_ALL_CONVERSATIONS_ACTION } as const;
}

export function createCleanupIncompleteConversationsRequest() {
  return { action: AI_TUTOR_CLEANUP_INCOMPLETE_CONVERSATIONS_ACTION } as const;
}

export function parseTutorDeletionRequest(body: unknown): TutorDeletionRequest | null {
  if (typeof body !== 'object' || body === null || !('action' in body)) return null;
  const request = body as { action?: unknown; conversation_id?: unknown };

  if (request.action === AI_TUTOR_DELETE_CONVERSATION_ACTION) {
    if (typeof request.conversation_id !== 'string' || !UUID_PATTERN.test(request.conversation_id)) return null;
    return { type: 'one', conversationId: request.conversation_id };
  }
  if (request.action === AI_TUTOR_CLEANUP_INCOMPLETE_CONVERSATIONS_ACTION) {
    return { type: 'cleanup_incomplete' };
  }
  if (request.action === AI_TUTOR_DELETE_ALL_CONVERSATIONS_ACTION || request.action === 'delete_all_history') {
    return { type: 'all' };
  }
  return null;
}
