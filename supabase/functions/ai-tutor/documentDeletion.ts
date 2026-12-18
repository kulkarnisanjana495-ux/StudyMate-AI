export type TutorDocumentRecord = {
  id: string;
  user_id: string;
  storage_path: string;
};

export type TutorDocumentDeletionResult =
  | { status: 'deleted'; detached: boolean; remainingReferences: number }
  | { status: 'detached'; remainingReferences: number }
  | { status: 'conversation_required' }
  | { status: 'not_found' }
  | { status: 'failed'; stage: 'document_lookup' | 'conversation_lookup' | 'conversation_detach' | 'reference_check' | 'mark_unavailable' | 'storage_delete' | 'database_delete'; errorCode?: string };

export type TutorDocumentDeletionDependencies = {
  findOwnedDocument: (documentId: string, userId: string) => Promise<{
    document: TutorDocumentRecord | null;
    errorCode?: string;
  }>;
  findOwnedConversation: (conversationId: string, userId: string) => Promise<{
    conversation: { id: string; user_id: string; document_id: string | null } | null;
    errorCode?: string;
  }>;
  detachOwnedConversation: (conversationId: string, documentId: string, userId: string) => Promise<{ errorCode?: string }>;
  countDocumentReferences: (documentId: string, userId: string) => Promise<{ count: number | null; errorCode?: string }>;
  markUnavailable: (documentId: string, userId: string) => Promise<{ errorCode?: string }>;
  removeStorageObject: (storagePath: string) => Promise<{ errorCode?: string }>;
  findVisualStoragePaths?: (documentId: string, userId: string) => Promise<{
    paths: string[];
    errorCode?: string;
  }>;
  removeStorageObjects?: (storagePaths: string[]) => Promise<{ errorCode?: string }>;
  deleteOwnedDocument: (documentId: string, userId: string) => Promise<{
    deleted: boolean;
    errorCode?: string;
  }>;
};

/**
 * Removes one owner's AI Tutor PDF and makes it unavailable to retrieval before
 * touching Storage. Deleting the document row relies on the existing FK rules:
 * conversation.document_id becomes NULL and extracted pages cascade-delete.
 */
export async function deleteOwnedTutorDocument(
  documentId: string,
  userId: string,
  conversationId: string | null,
  dependencies: TutorDocumentDeletionDependencies,
): Promise<TutorDocumentDeletionResult> {
  if (!documentId || !userId) return { status: 'not_found' };

  const lookup = await dependencies.findOwnedDocument(documentId, userId);
  if (lookup.errorCode) return { status: 'failed', stage: 'document_lookup', errorCode: lookup.errorCode };
  const document = lookup.document;
  if (!document || document.user_id !== userId || document.id !== documentId) return { status: 'not_found' };

  // Enforce the owner-prefixed storage convention again before using the
  // service-role client, even though the database also has a CHECK constraint.
  if (document.storage_path.split('/')[0] !== userId || !document.storage_path.endsWith('.pdf')) {
    return { status: 'failed', stage: 'storage_delete' };
  }

  let detached = false;
  if (conversationId) {
    const conversationLookup = await dependencies.findOwnedConversation(conversationId, userId);
    if (conversationLookup.errorCode) {
      return { status: 'failed', stage: 'conversation_lookup', errorCode: conversationLookup.errorCode };
    }
    const conversation = conversationLookup.conversation;
    if (!conversation || conversation.user_id !== userId || conversation.id !== conversationId ||
        conversation.document_id !== documentId) return { status: 'not_found' };

    const detach = await dependencies.detachOwnedConversation(conversationId, documentId, userId);
    if (detach.errorCode) return { status: 'failed', stage: 'conversation_detach', errorCode: detach.errorCode };
    detached = true;
  }

  const references = await dependencies.countDocumentReferences(documentId, userId);
  if (references.errorCode || references.count === null) {
    return { status: 'failed', stage: 'reference_check', errorCode: references.errorCode };
  }
  if (references.count > 0) {
    if (!conversationId) return { status: 'conversation_required' };
    return { status: 'detached', remainingReferences: references.count };
  }

  const unavailable = await dependencies.markUnavailable(documentId, userId);
  if (unavailable.errorCode) {
    return { status: 'failed', stage: 'mark_unavailable', errorCode: unavailable.errorCode };
  }

  if (dependencies.findVisualStoragePaths && dependencies.removeStorageObjects) {
    const visualsLookup = await dependencies.findVisualStoragePaths(documentId, userId);
    if (visualsLookup.errorCode) {
      return { status: 'failed', stage: 'storage_delete', errorCode: visualsLookup.errorCode };
    }
    const ownedVisualPaths = visualsLookup.paths.filter((path) => path.split('/')[0] === userId);
    if (ownedVisualPaths.length > 0) {
      const visualsStorage = await dependencies.removeStorageObjects(ownedVisualPaths);
      if (visualsStorage.errorCode) {
        return { status: 'failed', stage: 'storage_delete', errorCode: visualsStorage.errorCode };
      }
    }
  }

  const storage = await dependencies.removeStorageObject(document.storage_path);
  if (storage.errorCode) return { status: 'failed', stage: 'storage_delete', errorCode: storage.errorCode };

  const row = await dependencies.deleteOwnedDocument(documentId, userId);
  if (row.errorCode || !row.deleted) {
    return { status: 'failed', stage: 'database_delete', errorCode: row.errorCode };
  }

  return { status: 'deleted', detached, remainingReferences: 0 };
}
