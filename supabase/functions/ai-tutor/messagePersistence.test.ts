import assert from 'node:assert/strict';
import test from 'node:test';
import { createTutorMessageRows, persistTutorMessageRows } from './messagePersistence.ts';

test('persists selected marks alongside the user question and generated answer', () => {
  const rows = createTutorMessageRows('conversation-1', 'user-1', 'Explain normalization.', 'Answer.', [4], '10 marks');
  assert.deepEqual(Object.keys(rows[0]).sort(), Object.keys(rows[1]).sort());
  assert.equal(rows[0].marks_requested, '10 marks');
  assert.equal(rows[1].marks_requested, '10 marks');
  assert.deepEqual(rows[0].source_pages, []);
  assert.deepEqual(rows[1].source_pages, [4]);
  assert.ok(rows[0].id);
  assert.ok(rows[1].id);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.ok(Date.parse(rows[0].created_at) < Date.parse(rows[1].created_at));
});

test('retries a confirmed missing marks_requested column while keeping uniform source_pages fields', async () => {
  const rows = createTutorMessageRows('conversation-1', 'user-1', 'Question.', 'Generated answer.', [3, 4], '5 marks');
  const attempts: Array<Array<Record<string, unknown>>> = [];
  const stored = new Map<string, Record<string, unknown>>();
  const result = await persistTutorMessageRows(rows, {
    upsert: async (batch) => {
      attempts.push(batch);
      if (batch[0].marks_requested !== undefined) {
        return { error: { code: 'PGRST204', message: "Could not find the 'marks_requested' column in the schema cache." } };
      }
      batch.forEach((row) => stored.set(String(row.id), { ...row }));
      return { error: null };
    },
    load: async (ids) => ({ messages: ids.map((id) => stored.get(id)!).filter(Boolean), error: null }),
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.retriedWithoutMarks, true);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0].map((row) => row.source_pages), [[], [3, 4]]);
  assert.deepEqual(Object.keys(attempts[0][0]).sort(), Object.keys(attempts[0][1]).sort());
  assert.deepEqual(Object.keys(attempts[1][0]).sort(), Object.keys(attempts[1][1]).sort());
  assert.deepEqual(result.messages.map((row) => row.role), ['user', 'assistant']);
});

test('upsert with stable message IDs makes a save retry idempotent', async () => {
  const rows = createTutorMessageRows('conversation-1', 'user-1', 'Question.', 'Generated answer.', [], '5 marks');
  const stored = new Map<string, Record<string, unknown>>();
  const dependencies = {
    upsert: async (batch: Array<Record<string, unknown>>) => {
      batch.forEach((row) => { if (!stored.has(String(row.id))) stored.set(String(row.id), row); });
      return { error: null };
    },
    load: async (ids: string[]) => ({ messages: ids.map((id) => stored.get(id)!).filter(Boolean), error: null }),
  };
  const first = await persistTutorMessageRows(rows, dependencies);
  const retry = await persistTutorMessageRows(rows, dependencies);
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  assert.equal(stored.size, 2);
});

test('preserves a generated answer and returns the database error when persistence still fails', async () => {
  const rows = createTutorMessageRows('conversation-1', 'user-1', 'Question.', 'Do not lose this answer.', [], '5 marks');
  const result = await persistTutorMessageRows(rows, {
    upsert: async () => ({ error: { code: '23503', message: 'foreign key violation' } }),
    load: async () => ({ messages: null, error: null }),
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, '23503');
  assert.equal(rows[1].content, 'Do not lose this answer.');
});
