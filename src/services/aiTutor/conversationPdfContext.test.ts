import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getTutorPdfReadinessBlockReason,
  resolveTutorConversationDocument,
} from './conversationPdfContext.ts';

const documents = [
  { id: 'pdf-a', user_id: 'student-1', title: 'Unit 1', storage_path: 'student-1/a.pdf', status: 'ready' as const, page_count: 1, error_message: null, created_at: '' },
  { id: 'pdf-b', user_id: 'student-1', title: 'Unit 2', storage_path: 'student-1/b.pdf', status: 'ready' as const, page_count: 1, error_message: null, created_at: '' },
  { id: 'private-pdf', user_id: 'student-2', title: 'Private', storage_path: 'student-2/c.pdf', status: 'ready' as const, page_count: 1, error_message: null, created_at: '' },
];

test('resolves only the PDF associated with each conversation and clears a no-PDF chat', () => {
  const chat1 = { user_id: 'student-1', document_id: 'pdf-a' };
  const chat2 = { user_id: 'student-1', document_id: null };
  const chat3 = { user_id: 'student-1', document_id: 'pdf-b' };
  assert.equal(resolveTutorConversationDocument(chat1, documents, 'student-1')?.id, 'pdf-a');
  assert.equal(resolveTutorConversationDocument(chat2, documents, 'student-1'), null);
  assert.equal(resolveTutorConversationDocument(chat3, documents, 'student-1')?.id, 'pdf-b');
  assert.equal(resolveTutorConversationDocument(chat1, documents, 'student-1')?.id, 'pdf-a');
});

test('does not resolve another student’s document or another student’s conversation', () => {
  assert.equal(resolveTutorConversationDocument({ user_id: 'student-1', document_id: 'private-pdf' }, documents, 'student-1'), null);
  assert.equal(resolveTutorConversationDocument({ user_id: 'student-2', document_id: 'private-pdf' }, documents, 'student-1'), null);
});

test('blocks submitting questions while PDF upload or indexing is still running or failed', () => {
  assert.match(
    getTutorPdfReadinessBlockReason({ isUploadInProgress: true, conversationDocument: null }) || '',
    /still being extracted and indexed/i,
  );
  assert.match(
    getTutorPdfReadinessBlockReason({
      isUploadInProgress: false,
      conversationDocument: { status: 'processing' },
    }) || '',
    /still processing/i,
  );
  assert.match(
    getTutorPdfReadinessBlockReason({
      isUploadInProgress: false,
      pendingDocument: { status: 'failed' },
    }) || '',
    /failed indexing/i,
  );
  assert.equal(
    getTutorPdfReadinessBlockReason({
      isUploadInProgress: false,
      conversationDocument: documents[0],
    }),
    null,
  );
  assert.equal(
    getTutorPdfReadinessBlockReason({
      isUploadInProgress: false,
      conversationDocument: null,
      pendingDocument: null,
    }),
    null,
  );
});
