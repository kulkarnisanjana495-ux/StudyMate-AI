export type TutorConversationSummary = { id: string; user_id: string };
export type TutorMessageSummary = {
  conversation_id: string;
  user_id: string;
  role: string;
  content: string;
};

export function findIncompleteTutorConversationIds(
  userId: string,
  conversations: TutorConversationSummary[],
  messages: TutorMessageSummary[],
): string[] {
  const ownedConversationIds = conversations
    .filter((conversation) => conversation.user_id === userId)
    .map((conversation) => conversation.id);
  const ownedIdSet = new Set(ownedConversationIds);
  const completedIds = new Set(messages
    .filter((message) => message.user_id === userId && ownedIdSet.has(message.conversation_id) &&
      message.role === 'assistant' && message.content.trim().length > 0)
    .map((message) => message.conversation_id));

  return ownedConversationIds.filter((conversationId) => !completedIds.has(conversationId));
}
