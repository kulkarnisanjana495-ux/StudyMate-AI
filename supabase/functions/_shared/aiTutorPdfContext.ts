export type TutorPdfConversationScope = {
  user_id: string;
  document_id: string | null;
};

export type TutorPdfDocumentScope = {
  id: string;
  user_id: string;
};

export type TutorPdfPageRecord = {
  document_id: string;
  user_id: string;
  page_number: number;
  content: string;
};

export function isOwnedTutorConversationDocumentAssociation(
  callerUserId: string,
  conversation: TutorPdfConversationScope,
  document: TutorPdfDocumentScope | null,
): boolean {
  if (conversation.user_id !== callerUserId) return false;
  if (conversation.document_id === null) return document === null;
  return document?.id === conversation.document_id && document.user_id === callerUserId;
}

export function scopeTutorPdfPagesToConversation(
  callerUserId: string,
  conversation: TutorPdfConversationScope,
  document: TutorPdfDocumentScope | null,
  pages: TutorPdfPageRecord[],
): TutorPdfPageRecord[] {
  if (!document || !isOwnedTutorConversationDocumentAssociation(callerUserId, conversation, document)) return [];
  return pages.filter((page) => page.document_id === document.id && page.user_id === callerUserId);
}
