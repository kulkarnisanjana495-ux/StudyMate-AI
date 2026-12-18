import assert from 'node:assert/strict';
import test from 'node:test';
import { findIncompleteTutorConversationIds } from './incompleteConversations.ts';

const conversations = [
  { id: 'complete', user_id: 'student-a' },
  { id: 'empty', user_id: 'student-a' },
  { id: 'user-only', user_id: 'student-a' },
  { id: 'failed-generation', user_id: 'student-a' },
  { id: 'other-student', user_id: 'student-b' },
];

test('incomplete cleanup candidates include empty, user-only, and failed chats only', () => {
  const messages = [
    { conversation_id: 'complete', user_id: 'student-a', role: 'user', content: 'Question' },
    { conversation_id: 'complete', user_id: 'student-a', role: 'assistant', content: 'Generated answer' },
    { conversation_id: 'user-only', user_id: 'student-a', role: 'user', content: 'Question only' },
    { conversation_id: 'failed-generation', user_id: 'student-a', role: 'user', content: 'Question that failed' },
  ];

  assert.deepEqual(findIncompleteTutorConversationIds('student-a', conversations, messages), [
    'empty', 'user-only', 'failed-generation',
  ]);
});

test('whitespace assistant content does not make a conversation complete', () => {
  assert.deepEqual(findIncompleteTutorConversationIds('student-a', conversations, [
    { conversation_id: 'complete', user_id: 'student-a', role: 'assistant', content: '  \n ' },
  ]), ['complete', 'empty', 'user-only', 'failed-generation']);
});

test('assistant responses and conversations belonging to another user are ignored', () => {
  assert.deepEqual(findIncompleteTutorConversationIds('student-a', conversations, [
    { conversation_id: 'other-student', user_id: 'student-b', role: 'assistant', content: 'Private response' },
  ]), ['complete', 'empty', 'user-only', 'failed-generation']);
});
