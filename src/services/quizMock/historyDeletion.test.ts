import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteQuizHistoryItem } from './historyDeletion.ts';

test('cancel leaves history untouched and sends no delete or refresh request', async () => {
  const calls: string[] = [];
  const deleted = await deleteQuizHistoryItem('session-a', false,
    async () => { calls.push('delete'); },
    () => { calls.push('remove'); },
    async () => { calls.push('refresh'); });
  assert.equal(deleted, false);
  assert.deepEqual(calls, []);
});

test('confirmed deletion removes only the chosen history row and refreshes from the service', async () => {
  const calls: string[] = [];
  const deleted = await deleteQuizHistoryItem('session-a', true,
    async (id) => { calls.push(`delete:${id}`); },
    (id) => { calls.push(`remove:${id}`); },
    async () => { calls.push('refresh'); });
  assert.equal(deleted, true);
  assert.deepEqual(calls, ['delete:session-a', 'remove:session-a', 'refresh']);
});

test('a failed delete leaves the visible history intact and does not refresh', async () => {
  const calls: string[] = [];
  await assert.rejects(() => deleteQuizHistoryItem('session-a', true,
    async () => { calls.push('delete'); throw new Error('delete failed'); },
    () => { calls.push('remove'); },
    async () => { calls.push('refresh'); }));
  assert.deepEqual(calls, ['delete']);
});
