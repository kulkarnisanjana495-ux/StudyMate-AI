import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDeleteTutorDocumentRequest,
  parseDeleteTutorDocumentRequest,
} from './aiTutorDocumentDeletion.ts';

const conversationId = 'a1000000-0000-4000-8000-000000000001';
const documentId = 'b1000000-0000-4000-8000-000000000002';

test('PDF delete request carries the action, conversation ID, and document ID', () => {
  const payload = createDeleteTutorDocumentRequest(conversationId, documentId);
  assert.deepEqual(payload, {
    action: 'delete_document',
    conversation_id: conversationId,
    document_id: documentId,
  });
  assert.deepEqual(parseDeleteTutorDocumentRequest(payload), { conversationId, documentId });
});

test('allows an unattached PDF to be deleted with an explicit null conversation ID', () => {
  const payload = createDeleteTutorDocumentRequest(null, documentId);
  assert.deepEqual(parseDeleteTutorDocumentRequest(payload), { conversationId: null, documentId });
});

test('rejects a missing or invalid conversation/document ID', () => {
  assert.equal(parseDeleteTutorDocumentRequest({ action: 'delete_document', document_id: documentId }), null);
  assert.equal(parseDeleteTutorDocumentRequest({ action: 'delete_document', conversation_id: 'bad', document_id: documentId }), null);
  assert.equal(parseDeleteTutorDocumentRequest({ action: 'delete_document', conversation_id: null, document_id: 'bad' }), null);
  assert.equal(parseDeleteTutorDocumentRequest({ action: 'delete_conversation', conversation_id: conversationId, document_id: documentId }), null);
});
