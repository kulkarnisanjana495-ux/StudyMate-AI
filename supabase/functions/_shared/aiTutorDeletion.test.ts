import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteOwnedTutorConversation } from '../ai-tutor/conversationDeletion.ts';
import {
  createCleanupIncompleteConversationsRequest,
  createDeleteAllConversationsRequest,
  createDeleteConversationRequest,
  parseTutorDeletionRequest,
} from './aiTutorDeletion.ts';

test('individual deletion payload matches the Edge Function request contract', () => {
  const payload = createDeleteConversationRequest('aa000000-0000-4000-8000-000000000001');
  assert.deepEqual(payload, { action: 'delete_conversation', conversation_id: 'aa000000-0000-4000-8000-000000000001' });
  assert.deepEqual(parseTutorDeletionRequest(payload), { type: 'one', conversationId: 'aa000000-0000-4000-8000-000000000001' });
});

test('frontend payload reaches the owned Edge deletion flow regardless of message history', async () => {
  const scenarios = [
    { id: 'aa000000-0000-4000-8000-000000000001', messages: ['user', 'assistant', 'assistant'] },
    { id: 'aa000000-0000-4000-8000-000000000002', messages: ['user'] },
    { id: 'aa000000-0000-4000-8000-000000000003', messages: [] },
  ];

  for (const scenario of scenarios) {
    const payload = createDeleteConversationRequest(scenario.id);
    const parsed = parseTutorDeletionRequest(payload);
    assert.deepEqual(parsed, { type: 'one', conversationId: scenario.id });
    assert.ok(parsed?.type === 'one');
    const deletedMessages: string[] = [];
    const result = await deleteOwnedTutorConversation(parsed.conversationId, 'authenticated-user', {
      findOwnedConversation: async (id, userId) => ({
        found: id === scenario.id && userId === 'authenticated-user', error: false,
      }),
      deleteOwnedConversation: async () => {
        deletedMessages.push(...scenario.messages);
        return { deleted: true, error: false };
      },
    });
    assert.deepEqual(result, { status: 'deleted' });
    assert.deepEqual(deletedMessages, scenario.messages);
  }
});

test('delete-all payload is supported without a conversation ID', () => {
  const payload = createDeleteAllConversationsRequest();
  assert.deepEqual(payload, { action: 'delete_all_conversations' });
  assert.deepEqual(parseTutorDeletionRequest(payload), { type: 'all' });
});

test('incomplete cleanup payload is supported without a conversation ID', () => {
  const payload = createCleanupIncompleteConversationsRequest();
  assert.deepEqual(payload, { action: 'cleanup_incomplete_conversations' });
  assert.deepEqual(parseTutorDeletionRequest(payload), { type: 'cleanup_incomplete' });
});

test('individual deletion rejects a missing conversation ID and unknown actions', () => {
  assert.equal(parseTutorDeletionRequest({ action: 'delete_conversation' }), null);
  assert.equal(parseTutorDeletionRequest(createDeleteConversationRequest('  ')), null);
  assert.equal(parseTutorDeletionRequest(createDeleteConversationRequest('not-a-uuid')), null);
  assert.equal(parseTutorDeletionRequest({ action: 'delete_everything' }), null);
});

test('delete-all retains compatibility with the prior action name', () => {
  assert.deepEqual(parseTutorDeletionRequest({ action: 'delete_all_history' }), { type: 'all' });
});
