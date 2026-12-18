import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteOwnedQuizMockSession } from './quizMockDeletion.ts';

const sessionId = '123e4567-e89b-12d3-a456-426614174000';
const ownerId = 'owner-user';

test('deletes exactly one session after authenticated ownership is verified', async () => {
  const calls: string[] = [];
  const result = await deleteOwnedQuizMockSession(sessionId, ownerId, {
    isOwnedByUser: async (id, userId) => { calls.push(`check:${id}:${userId}`); return true; },
    deleteOwnedSession: async (id, userId) => { calls.push(`delete:${id}:${userId}`); return true; },
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [`check:${sessionId}:${ownerId}`, `delete:${sessionId}:${ownerId}`]);
});

test('does not delete when the authenticated user does not own the session', async () => {
  let deleteCalled = false;
  const result = await deleteOwnedQuizMockSession(sessionId, ownerId, {
    isOwnedByUser: async () => false,
    deleteOwnedSession: async () => { deleteCalled = true; return true; },
  });
  assert.deepEqual(result, { ok: false, reason: 'not_found' });
  assert.equal(deleteCalled, false);
});

test('does not call the database for invalid session IDs', async () => {
  let ownershipChecked = false;
  const result = await deleteOwnedQuizMockSession('bad-id', ownerId, {
    isOwnedByUser: async () => { ownershipChecked = true; return true; },
    deleteOwnedSession: async () => true,
  });
  assert.deepEqual(result, { ok: false, reason: 'invalid_session_id' });
  assert.equal(ownershipChecked, false);
});

test('reports deletion failures without claiming success', async () => {
  const result = await deleteOwnedQuizMockSession(sessionId, ownerId, {
    isOwnedByUser: async () => true,
    deleteOwnedSession: async () => false,
  });
  assert.deepEqual(result, { ok: false, reason: 'delete_failed' });
});
