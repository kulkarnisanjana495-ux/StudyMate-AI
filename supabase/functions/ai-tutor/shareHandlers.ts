import {
  generateShareToken,
  isValidShareToken,
  sanitizeSharedConversationPayload,
  type SharedTutorConversationPayload,
} from '../_shared/aiTutorSharing.ts';

export interface ShareRecordRow {
  id: string;
  conversation_id: string;
  user_id: string;
  share_token: string;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
}

export interface ConversationOwnerRow {
  id: string;
  user_id: string;
  title: string;
  expertise_level: string;
  active_mode: string;
  updated_at: string;
}

export interface SharedMessageRow {
  id: string;
  role: string;
  content: string;
  source_pages: number[];
  marks_requested: string | null;
  created_at: string;
}

export interface ShareHandlerDependencies {
  findOwnedConversation: (
    conversationId: string,
    userId: string,
  ) => Promise<{ conversation: ConversationOwnerRow | null; errorCode?: string }>;
  findActiveShareByConversation: (
    conversationId: string,
    userId: string,
  ) => Promise<{ share: ShareRecordRow | null; errorCode?: string }>;
  insertShareRecord: (input: {
    conversation_id: string;
    user_id: string;
    share_token: string;
  }) => Promise<{ share: ShareRecordRow | null; errorCode?: string }>;
  revokeSharesByConversation: (
    conversationId: string,
    userId: string,
    revokedAt: string,
  ) => Promise<{ revokedCount: number; errorCode?: string }>;
  findActiveShareByToken: (
    shareToken: string,
  ) => Promise<{ share: ShareRecordRow | null; errorCode?: string }>;
  loadConversationForShare: (
    conversationId: string,
    userId: string,
  ) => Promise<{ conversation: ConversationOwnerRow | null; errorCode?: string }>;
  loadMessagesForShare: (
    conversationId: string,
    userId: string,
  ) => Promise<{ messages: SharedMessageRow[] | null; errorCode?: string }>;
}

export async function handleGetShareStatus(
  userId: string,
  conversationId: string,
  deps: ShareHandlerDependencies,
): Promise<
  | { status: 200; body: { is_shared: boolean; share_token: string | null; created_at: string | null } }
  | { status: 404 | 500; error: string }
> {
  const convLookup = await deps.findOwnedConversation(conversationId, userId);
  if (convLookup.errorCode) return { status: 500, error: 'Could not verify conversation ownership.' };
  if (!convLookup.conversation || convLookup.conversation.user_id !== userId) {
    return { status: 404, error: 'The AI Tutor conversation was not found.' };
  }

  const shareLookup = await deps.findActiveShareByConversation(conversationId, userId);
  if (shareLookup.errorCode) return { status: 500, error: 'Could not check sharing status.' };
  const active = shareLookup.share && shareLookup.share.is_active ? shareLookup.share : null;

  return {
    status: 200,
    body: {
      is_shared: Boolean(active),
      share_token: active?.share_token || null,
      created_at: active?.created_at || null,
    },
  };
}

export async function handleCreateShareLink(
  userId: string,
  conversationId: string,
  deps: ShareHandlerDependencies,
): Promise<
  | { status: 200; body: { share_token: string; created_at: string; reused: boolean } }
  | { status: 404 | 500; error: string }
> {
  const convLookup = await deps.findOwnedConversation(conversationId, userId);
  if (convLookup.errorCode) return { status: 500, error: 'Could not verify conversation ownership.' };
  if (!convLookup.conversation || convLookup.conversation.user_id !== userId) {
    return { status: 404, error: 'The AI Tutor conversation was not found.' };
  }

  const existing = await deps.findActiveShareByConversation(conversationId, userId);
  if (existing.errorCode) return { status: 500, error: 'Could not verify existing share link.' };
  if (existing.share && existing.share.is_active && existing.share.user_id === userId) {
    return {
      status: 200,
      body: {
        share_token: existing.share.share_token,
        created_at: existing.share.created_at,
        reused: true,
      },
    };
  }

  const created = await deps.insertShareRecord({
    conversation_id: conversationId,
    user_id: userId,
    share_token: generateShareToken(),
  });

  // Handle concurrent share creation gracefully by re-reading active link
  if (created.errorCode === '23505') {
    const raced = await deps.findActiveShareByConversation(conversationId, userId);
    if (raced.share && raced.share.is_active) {
      return {
        status: 200,
        body: {
          share_token: raced.share.share_token,
          created_at: raced.share.created_at,
          reused: true,
        },
      };
    }
  }

  if (created.errorCode || !created.share) {
    return { status: 500, error: 'The share link could not be created. Please retry.' };
  }

  return {
    status: 200,
    body: {
      share_token: created.share.share_token,
      created_at: created.share.created_at,
      reused: false,
    },
  };
}

export async function handleRevokeShareLink(
  userId: string,
  conversationId: string,
  deps: ShareHandlerDependencies,
): Promise<{ status: 200; body: { revoked: true; revoked_count: number } } | { status: 404 | 500; error: string }> {
  const convLookup = await deps.findOwnedConversation(conversationId, userId);
  if (convLookup.errorCode) return { status: 500, error: 'Could not verify conversation ownership.' };
  if (!convLookup.conversation || convLookup.conversation.user_id !== userId) {
    return { status: 404, error: 'The AI Tutor conversation was not found.' };
  }

  const revoke = await deps.revokeSharesByConversation(conversationId, userId, new Date().toISOString());
  if (revoke.errorCode) return { status: 500, error: 'The share link could not be revoked. Please retry.' };

  return {
    status: 200,
    body: {
      revoked: true,
      revoked_count: revoke.revokedCount,
    },
  };
}

export async function handleGetSharedConversation(
  shareToken: string,
  deps: Pick<
    ShareHandlerDependencies,
    'findActiveShareByToken' | 'loadConversationForShare' | 'loadMessagesForShare'
  >,
): Promise<
  | { status: 200; body: { conversation: SharedTutorConversationPayload } }
  | { status: 400 | 404 | 500; error: string }
> {
  if (!isValidShareToken(shareToken)) {
    return { status: 400, error: 'This shared conversation link is malformed.' };
  }

  const shareLookup = await deps.findActiveShareByToken(shareToken.trim());
  if (shareLookup.errorCode) {
    return { status: 500, error: 'The shared conversation could not be loaded.' };
  }
  const share = shareLookup.share;
  if (!share || !share.is_active) {
    return { status: 404, error: 'This shared conversation link is invalid or has been revoked.' };
  }

  const [convResult, messagesResult] = await Promise.all([
    deps.loadConversationForShare(share.conversation_id, share.user_id),
    deps.loadMessagesForShare(share.conversation_id, share.user_id),
  ]);

  if (convResult.errorCode || messagesResult.errorCode) {
    return { status: 500, error: 'The shared conversation content could not be loaded.' };
  }
  if (!convResult.conversation) {
    return { status: 404, error: 'This shared conversation is no longer available.' };
  }

  return {
    status: 200,
    body: {
      conversation: sanitizeSharedConversationPayload(
        share,
        convResult.conversation,
        messagesResult.messages || [],
      ),
    },
  };
}
