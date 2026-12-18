export type ConversationDeletionDependencies = {
  findOwnedConversation: (conversationId: string, userId: string) => Promise<{
    found: boolean;
    error: boolean;
  }>;
  deleteOwnedConversation: (conversationId: string, userId: string) => Promise<{
    deleted: boolean;
    error: boolean;
    errorCode?: string;
  }>;
};

export type ConversationDeletionResult =
  | { status: 'deleted' }
  | { status: 'not_found' }
  | { status: 'failed'; errorCode?: string };

export type BulkConversationDeletionResult = {
  deletedIds: string[];
  failed?: boolean;
  errorCode?: string;
};

export async function deleteOwnedTutorConversation(
  conversationId: string,
  userId: string,
  dependencies: ConversationDeletionDependencies,
): Promise<ConversationDeletionResult> {
  try {
    const ownership = await dependencies.findOwnedConversation(conversationId, userId);
    if (ownership.error || !ownership.found) return { status: 'not_found' };

    const deletion = await dependencies.deleteOwnedConversation(conversationId, userId);
    if (deletion.error) return { status: 'failed', errorCode: deletion.errorCode };
    if (!deletion.deleted) return { status: 'failed', errorCode: 'NO_ROW_DELETED' };
    return { status: 'deleted' };
  } catch {
    return { status: 'failed' };
  }
}

export async function deleteOwnedTutorConversations(
  userId: string,
  conversationIds: string[],
  deleteBatch: (conversationIds: string[], userId: string) => Promise<BulkConversationDeletionResult>,
): Promise<BulkConversationDeletionResult> {
  const deletedIds: string[] = [];
  for (let offset = 0; offset < conversationIds.length; offset += 100) {
    try {
      const batchResult = await deleteBatch(conversationIds.slice(offset, offset + 100), userId);
      deletedIds.push(...batchResult.deletedIds);
      if (batchResult.failed || batchResult.errorCode) {
        return { deletedIds, failed: true, errorCode: batchResult.errorCode };
      }
    } catch {
      return { deletedIds, failed: true };
    }
  }
  return { deletedIds };
}
