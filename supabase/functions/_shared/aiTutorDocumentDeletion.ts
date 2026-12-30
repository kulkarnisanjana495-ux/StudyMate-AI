export const AI_TUTOR_DELETE_DOCUMENT_ACTION = 'delete_document';

export type TutorDocumentDeletionRequest = {
  action: typeof AI_TUTOR_DELETE_DOCUMENT_ACTION;
  conversation_id: string | null;
  document_id: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createDeleteTutorDocumentRequest(
  conversationId: string | null,
  documentId: string,
): TutorDocumentDeletionRequest {
  return {
    action: AI_TUTOR_DELETE_DOCUMENT_ACTION,
    conversation_id: conversationId,
    document_id: documentId,
  };
}

export function parseDeleteTutorDocumentRequest(value: unknown): {
  conversationId: string | null;
  documentId: string;
} | null {
  if (!value || typeof value !== 'object') return null;
  const request = value as Record<string, unknown>;
  const conversationId = request.conversation_id;
  if (request.action !== AI_TUTOR_DELETE_DOCUMENT_ACTION ||
      (conversationId !== null && (typeof conversationId !== 'string' || !UUID_PATTERN.test(conversationId))) ||
      typeof request.document_id !== 'string' || !UUID_PATTERN.test(request.document_id)) return null;
  return { conversationId, documentId: request.document_id };
}
