import assert from 'node:assert/strict';
import test from 'node:test';
import { isOwnedTutorConversationDocumentAssociation, scopeTutorPdfPagesToConversation } from './aiTutorPdfContext.ts';

const userId = 'student-1';
const otherUserId = 'student-2';
const documentA = { id: 'pdf-a', user_id: userId };
const documentB = { id: 'pdf-b', user_id: userId };
const pageRecords = [
  { document_id: 'pdf-a', user_id: userId, page_number: 1, content: 'PDF A page 1' },
  { document_id: 'pdf-b', user_id: userId, page_number: 1, content: 'PDF B page 1' },
  { document_id: 'pdf-a', user_id: otherUserId, page_number: 1, content: 'Other user private page' },
];

test('separate conversations retrieve only their own associated PDF pages', () => {
  const chat1 = { user_id: userId, document_id: documentA.id };
  const chat2 = { user_id: userId, document_id: null };
  const chat3 = { user_id: userId, document_id: documentB.id };
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat1, documentA, pageRecords).map((page) => page.content), ['PDF A page 1']);
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat2, null, pageRecords), []);
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat3, documentB, pageRecords).map((page) => page.content), ['PDF B page 1']);
});

test('switching PDF conversations clears context and reopening restores only the selected PDF', () => {
  const chat1 = { user_id: userId, document_id: documentA.id };
  const chat2 = { user_id: userId, document_id: null };
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat1, documentA, pageRecords).map((page) => page.content), ['PDF A page 1']);
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat2, null, pageRecords), []);
  assert.deepEqual(scopeTutorPdfPagesToConversation(userId, chat1, documentA, pageRecords).map((page) => page.content), ['PDF A page 1']);
});

test('rejects mismatched, foreign-owner, and stale document associations', () => {
  const conversation = { user_id: userId, document_id: documentA.id };
  assert.equal(isOwnedTutorConversationDocumentAssociation(userId, conversation, documentA), true);
  assert.equal(isOwnedTutorConversationDocumentAssociation(userId, conversation, documentB), false);
  assert.equal(isOwnedTutorConversationDocumentAssociation(userId, conversation, { id: documentA.id, user_id: otherUserId }), false);
  assert.equal(isOwnedTutorConversationDocumentAssociation(otherUserId, conversation, documentA), false);
  assert.deepEqual(scopeTutorPdfPagesToConversation(otherUserId, conversation, documentA, pageRecords), []);
});
