import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateShareToken,
  isValidShareToken,
  parseTutorShareRequest,
} from '../_shared/aiTutorSharing.ts';
import {
  handleCreateShareLink,
  handleGetSharedConversation,
  handleGetShareStatus,
  handleRevokeShareLink,
  type ConversationOwnerRow,
  type SharedMessageRow,
  type ShareHandlerDependencies,
  type ShareRecordRow,
} from './shareHandlers.ts';

function createInMemoryShareDeps(seed?: {
  conversations?: ConversationOwnerRow[];
  messagesByConversation?: Record<string, SharedMessageRow[]>;
}) {
  const conversations = seed?.conversations || [];
  const messagesByConversation = seed?.messagesByConversation || {};
  const shares: ShareRecordRow[] = [];

  const deps: ShareHandlerDependencies = {
    findOwnedConversation: async (conversationId, userId) => ({
      conversation:
        conversations.find((c) => c.id === conversationId && c.user_id === userId) || null,
    }),
    findActiveShareByConversation: async (conversationId, userId) => ({
      share:
        shares.find(
          (s) => s.conversation_id === conversationId && s.user_id === userId && s.is_active,
        ) || null,
    }),
    insertShareRecord: async ({ conversation_id, user_id, share_token }) => {
      const existing = shares.find((s) => s.conversation_id === conversation_id && s.is_active);
      if (existing) return { share: null, errorCode: '23505' };
      const row: ShareRecordRow = {
        id: 'share-' + (shares.length + 1),
        conversation_id,
        user_id,
        share_token,
        is_active: true,
        revoked_at: null,
        created_at: '2026-12-03T12:00:00.000Z',
      };
      shares.push(row);
      return { share: row };
    },
    revokeSharesByConversation: async (conversationId, userId, revokedAt) => {
      let revokedCount = 0;
      for (const share of shares) {
        if (share.conversation_id === conversationId && share.user_id === userId && share.is_active) {
          share.is_active = false;
          share.revoked_at = revokedAt;
          revokedCount += 1;
        }
      }
      return { revokedCount };
    },
    findActiveShareByToken: async (shareToken) => ({
      share: shares.find((s) => s.share_token === shareToken && s.is_active) || null,
    }),
    loadConversationForShare: async (conversationId, userId) => ({
      conversation:
        conversations.find((c) => c.id === conversationId && c.user_id === userId) || null,
    }),
    loadMessagesForShare: async (conversationId) => ({
      messages: messagesByConversation[conversationId] || [],
    }),
  };

  return { deps, shares };
}

test('share token generation creates unpredictable URL-safe tokens and parses valid requests', () => {
  const tokenA = generateShareToken();
  const tokenB = generateShareToken();
  assert.notEqual(tokenA, tokenB);
  assert.equal(isValidShareToken(tokenA), true);
  assert.ok(tokenA.length >= 43);
  assert.equal(isValidShareToken('short-token'), false);
  assert.equal(isValidShareToken('bad token with spaces!'), false);

  const validConvId = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(
    parseTutorShareRequest({ action: 'create_share_link', conversation_id: validConvId }),
    { action: 'create_share_link', conversationId: validConvId },
  );
  assert.equal(
    parseTutorShareRequest({ action: 'create_share_link', conversation_id: 'not-a-uuid' }),
    null,
  );
});

test('share creation, reuse, public cross-device read, PII redaction, authorization, and revocation', async () => {
  const ownerId = 'owner-user-1111';
  const attackerId = 'other-user-9999';
  const convId = '11111111-1111-4111-8111-111111111111';

  const { deps } = createInMemoryShareDeps({
    conversations: [
      {
        id: convId,
        user_id: ownerId,
        title: 'Stack Sampling Study Notes',
        expertise_level: 'intermediate',
        active_mode: 'explanation',
        updated_at: '2026-12-03T12:05:00.000Z',
      },
    ],
    messagesByConversation: {
      [convId]: [
        {
          id: 'm2',
          role: 'assistant',
          content: '**1. Definition**\n\nStack sampling measures emissions (p45).',
          source_pages: [45],
          marks_requested: '10 marks',
          created_at: '2026-12-03T12:00:10.000Z',
        },
        {
          id: 'm1',
          role: 'user',
          content: 'Explain stack sampling in detail.',
          source_pages: [],
          marks_requested: '10 marks',
          created_at: '2026-12-03T12:00:05.000Z',
        },
      ],
    },
  });

  // 1. Unauthorized user cannot create, check status, or revoke a share link
  const unauthCreate = await handleCreateShareLink(attackerId, convId, deps);
  assert.equal(unauthCreate.status, 404);
  const unauthStatus = await handleGetShareStatus(attackerId, convId, deps);
  assert.equal(unauthStatus.status, 404);
  const unauthRevoke = await handleRevokeShareLink(attackerId, convId, deps);
  assert.equal(unauthRevoke.status, 404);

  // 2. Owner creates share link cleanly
  const firstCreate = await handleCreateShareLink(ownerId, convId, deps);
  assert.equal(firstCreate.status, 200);
  assert.ok('body' in firstCreate);
  assert.equal(firstCreate.body.reused, false);
  const token = firstCreate.body.share_token;
  assert.equal(isValidShareToken(token), true);

  // 3. Repeating share link creation reuses the active share link cleanly
  const secondCreate = await handleCreateShareLink(ownerId, convId, deps);
  assert.equal(secondCreate.status, 200);
  assert.ok('body' in secondCreate);
  assert.equal(secondCreate.body.reused, true);
  assert.equal(secondCreate.body.share_token, token);

  // 4. Anonymous viewer (no auth) fetches chronological conversation without owner PII or storage URLs
  const publicRead = await handleGetSharedConversation(token, deps);
  assert.equal(publicRead.status, 200);
  assert.ok('body' in publicRead);
  const payload = publicRead.body.conversation;
  assert.equal(payload.read_only, true);
  assert.equal(payload.title, 'Stack Sampling Study Notes');
  assert.equal(payload.messages.length, 2);
  // Sorted chronologically even though DB returned m2 before m1
  assert.equal(payload.messages[0].id, 'm1');
  assert.equal(payload.messages[0].role, 'user');
  assert.equal(payload.messages[1].id, 'm2');
  assert.deepEqual(payload.messages[1].source_pages, [45]);

  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, new RegExp(ownerId));
  assert.doesNotMatch(serialized, new RegExp(convId));
  assert.doesNotMatch(serialized, /storage_path|signedUrl|ai-tutor-pdfs|email/i);

  // 5. Refreshing shared page repeats read cleanly
  const refreshRead = await handleGetSharedConversation(token, deps);
  assert.equal(refreshRead.status, 200);

  // 6. Owner revokes share link; subsequent reads immediately fail with 404
  const revokeResult = await handleRevokeShareLink(ownerId, convId, deps);
  assert.equal(revokeResult.status, 200);
  assert.ok('body' in revokeResult);
  assert.equal(revokeResult.body.revoked, true);

  const afterRevokeStatus = await handleGetShareStatus(ownerId, convId, deps);
  assert.equal(afterRevokeStatus.status, 200);
  assert.ok('body' in afterRevokeStatus);
  assert.equal(afterRevokeStatus.body.is_shared, false);

  const afterRevokePublicRead = await handleGetSharedConversation(token, deps);
  assert.equal(afterRevokePublicRead.status, 404);
});
