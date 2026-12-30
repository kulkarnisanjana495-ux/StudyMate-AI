import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteOwnedTutorConversation, deleteOwnedTutorConversations } from './conversationDeletion.ts';

test('deleting one owned conversation leaves other conversations and messages untouched', async () => {
  const conversations = new Set(['student-a:conversation-1', 'student-a:conversation-2']);
  const messages = new Set([
    'conversation-1:user-message',
    'conversation-1:assistant-response-1',
    'conversation-1:assistant-response-2',
    'conversation-2:assistant-message',
  ]);
  const result = await deleteOwnedTutorConversation('conversation-1', 'student-a', {
    findOwnedConversation: async (conversationId, userId) => ({
      found: conversations.has(userId + ':' + conversationId), error: false,
    }),
    deleteOwnedConversation: async (conversationId, userId) => {
      const ownedKey = userId + ':' + conversationId;
      if (!conversations.delete(ownedKey)) return { deleted: false, error: false };
      for (const message of messages) {
        if (message.startsWith(conversationId + ':')) messages.delete(message);
      }
      return { deleted: true, error: false };
    },
  });

  assert.deepEqual(result, { status: 'deleted' });
  assert.deepEqual([...conversations], ['student-a:conversation-2']);
  assert.deepEqual([...messages], ['conversation-2:assistant-message']);
});

async function assertMessageIndependentDeletion(messageRows: string[]) {
  const conversations = new Set(['student-a:target', 'student-a:unrelated']);
  const messages = new Set([...messageRows, 'unrelated:message']);
  const result = await deleteOwnedTutorConversation('target', 'student-a', {
    findOwnedConversation: async (conversationId, userId) => ({
      found: conversations.has(userId + ':' + conversationId), error: false,
    }),
    deleteOwnedConversation: async (conversationId, userId) => {
      if (!conversations.delete(userId + ':' + conversationId)) return { deleted: false, error: false };
      for (const message of messages) {
        if (message.startsWith(conversationId + ':')) messages.delete(message);
      }
      return { deleted: true, error: false };
    },
  });

  assert.deepEqual(result, { status: 'deleted' });
  assert.deepEqual([...conversations], ['student-a:unrelated']);
  assert.deepEqual([...messages], ['unrelated:message']);
}

test('deleting a conversation with only a user message succeeds', async () => {
  await assertMessageIndependentDeletion(['target:user-message']);
});

test('deleting an empty conversation succeeds', async () => {
  await assertMessageIndependentDeletion([]);
});

test('deleting a conversation after AI generation failed succeeds', async () => {
  await assertMessageIndependentDeletion(['target:question-without-answer']);
});

test('a user cannot delete a conversation owned by another student', async () => {
  let deleteCalled = false;
  const result = await deleteOwnedTutorConversation('conversation-1', 'student-b', {
    findOwnedConversation: async () => ({ found: false, error: false }),
    deleteOwnedConversation: async () => {
      deleteCalled = true;
      return { deleted: true, error: false };
    },
  });

  assert.deepEqual(result, { status: 'not_found' });
  assert.equal(deleteCalled, false);
});

test('a failed database delete is reported as a failure', async () => {
  const result = await deleteOwnedTutorConversation('conversation-1', 'student-a', {
    findOwnedConversation: async () => ({ found: true, error: false }),
    deleteOwnedConversation: async () => ({ deleted: false, error: true, errorCode: 'XX000' }),
  });

  assert.deepEqual(result, { status: 'failed', errorCode: 'XX000' });
});

test('delete-all removes each supplied owned conversation in batches', async () => {
  const seen: Array<{ ids: string[]; userId: string }> = [];
  const result = await deleteOwnedTutorConversations('student-a', ['chat-1', 'chat-2', 'chat-3'], async (ids, userId) => {
    seen.push({ ids, userId });
    return { deletedIds: ids };
  });

  assert.deepEqual(seen, [{ ids: ['chat-1', 'chat-2', 'chat-3'], userId: 'student-a' }]);
  assert.deepEqual(result, { deletedIds: ['chat-1', 'chat-2', 'chat-3'] });
});

test('delete-all with empty history makes no database delete request', async () => {
  let deleteCalled = false;
  const result = await deleteOwnedTutorConversations('student-a', [], async () => {
    deleteCalled = true;
    return { deletedIds: [] };
  });

  assert.deepEqual(result, { deletedIds: [] });
  assert.equal(deleteCalled, false);
});

test('delete-all returns failure when a database batch fails', async () => {
  const result = await deleteOwnedTutorConversations('student-a', ['chat-1'], async () => ({
    deletedIds: [], failed: true, errorCode: 'XX000',
  }));

  assert.deepEqual(result, { deletedIds: [], failed: true, errorCode: 'XX000' });
});
