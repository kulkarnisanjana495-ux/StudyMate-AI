import type { TutorConversation, TutorDocument } from './aiTutorService';

export function resolveTutorConversationDocument(
  conversation: Pick<TutorConversation, 'user_id' | 'document_id'> | null,
  documents: TutorDocument[],
  viewerUserId: string,
): TutorDocument | null {
  if (!conversation || conversation.user_id !== viewerUserId || !conversation.document_id) return null;
  return documents.find((document) => document.id === conversation.document_id && document.user_id === viewerUserId) || null;
}

export function getTutorPdfReadinessBlockReason(input: {
  isUploadInProgress: boolean;
  conversationDocument?: Pick<TutorDocument, 'status'> | null;
  pendingDocument?: Pick<TutorDocument, 'status'> | null;
}): string | null {
  if (input.isUploadInProgress) {
    return 'Your PDF is still being extracted and indexed. Wait for indexing to finish before submitting your question.';
  }
  const activeDoc = input.conversationDocument ?? input.pendingDocument ?? null;
  if (!activeDoc) return null;
  if (activeDoc.status === 'failed') {
    return 'The attached PDF failed indexing. Retry indexing or remove the attachment before asking.';
  }
  if (activeDoc.status !== 'ready') {
    return 'The attached PDF is still processing. Wait until it is ready before asking.';
  }
  return null;
}
