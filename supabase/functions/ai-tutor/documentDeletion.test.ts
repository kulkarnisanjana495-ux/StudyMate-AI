import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteOwnedTutorDocument, type TutorDocumentRecord } from './documentDeletion.ts';

const owner = 'student-a';
const conversationId = 'chat-1';
const documentA: TutorDocumentRecord = {
  id: 'pdf-a', user_id: owner, storage_path: owner + '/a.pdf',
};

function dependencies(document: TutorDocumentRecord | null = documentA) {
  const state = { document, status: 'ready', references: document ? 1 : 0, storedFiles: new Set([document?.storage_path || '']), pages: ['page-a'], detachedConversationIds: [] as string[] };
  const calls: string[] = [];
  return {
    state,
    calls,
    deps: {
      findOwnedDocument: async (id: string, userId: string) => ({
        document: state.document?.id === id && state.document.user_id === userId ? state.document : null,
      }),
      findOwnedConversation: async (id: string, userId: string) => ({
        conversation: id === conversationId && userId === owner && state.document
          ? { id, user_id: owner, document_id: state.document.id }
          : null,
      }),
      detachOwnedConversation: async (id: string, docId: string, userId: string) => {
        calls.push('detach_conversation');
        if (id !== conversationId || docId !== state.document?.id || userId !== owner) return { errorCode: 'NOT_FOUND' };
        state.references -= 1;
        state.detachedConversationIds.push(id);
        return {};
      },
      countDocumentReferences: async () => ({ count: state.references }),
      markUnavailable: async (id: string, userId: string) => {
        calls.push('mark_unavailable');
        if (state.document?.id === id && state.document.user_id === userId) state.status = 'failed';
        return {};
      },
      removeStorageObject: async (path: string) => {
        calls.push('remove_storage');
        state.storedFiles.delete(path);
        return {};
      },
      deleteOwnedDocument: async (id: string, userId: string) => {
        calls.push('delete_row');
        if (state.document?.id !== id || state.document.user_id !== userId) return { deleted: false };
        state.document = null;
        state.pages = [];
        return { deleted: true };
      },
    },
  };
}

test('deletes only the requested PDF, its pages, and its conversation association', async () => {
  const setup = dependencies();
  const unrelatedPdfPath = owner + '/pdf-b.pdf';
  setup.state.storedFiles.add(unrelatedPdfPath);
  const result = await deleteOwnedTutorDocument(documentA.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'deleted', detached: true, remainingReferences: 0 });
  assert.deepEqual(setup.calls, ['detach_conversation', 'mark_unavailable', 'remove_storage', 'delete_row']);
  assert.equal(setup.state.document, null);
  assert.equal(setup.state.pages.length, 0);
  assert.deepEqual(setup.state.detachedConversationIds, ['chat-1']);
  assert.equal(setup.state.storedFiles.has(documentA.storage_path), false);
  assert.equal(setup.state.storedFiles.has(unrelatedPdfPath), true);
});

test('does not delete another student\'s document or storage object', async () => {
  const setup = dependencies();
  const result = await deleteOwnedTutorDocument(documentA.id, 'student-b', conversationId, setup.deps);
  assert.deepEqual(result, { status: 'not_found' });
  assert.deepEqual(setup.calls, []);
  assert.equal(setup.state.document?.id, documentA.id);
  assert.equal(setup.state.storedFiles.has(documentA.storage_path), true);
});

test('does not remove metadata when storage deletion fails and leaves retrieval disabled', async () => {
  const setup = dependencies();
  setup.deps.removeStorageObject = async () => {
    setup.calls.push('remove_storage');
    return { errorCode: 'STORAGE_ERROR' };
  };
  const result = await deleteOwnedTutorDocument(documentA.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'failed', stage: 'storage_delete', errorCode: 'STORAGE_ERROR' });
  assert.equal(setup.state.status, 'failed');
  assert.equal(setup.state.document?.id, documentA.id);
  assert.deepEqual(setup.calls, ['detach_conversation', 'mark_unavailable', 'remove_storage']);
});

test('reports database deletion failure after storage succeeds and keeps retrieval disabled', async () => {
  const setup = dependencies();
  setup.deps.deleteOwnedDocument = async () => ({ deleted: false, errorCode: 'DB_ERROR' });
  const result = await deleteOwnedTutorDocument(documentA.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'failed', stage: 'database_delete', errorCode: 'DB_ERROR' });
  assert.equal(setup.state.status, 'failed');
  assert.equal(setup.state.document?.id, documentA.id);
  assert.equal(setup.state.storedFiles.has(documentA.storage_path), false);
});

test('rejects non-owner-prefixed storage paths before removal', async () => {
  const unsafe = { ...documentA, storage_path: 'student-b/other.pdf' };
  const setup = dependencies(unsafe);
  const result = await deleteOwnedTutorDocument(unsafe.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'failed', stage: 'storage_delete' });
  assert.deepEqual(setup.calls, []);
});

test('detaches only the selected conversation and retains PDF data while another conversation uses it', async () => {
  const setup = dependencies();
  setup.state.references = 2;
  const result = await deleteOwnedTutorDocument(documentA.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'detached', remainingReferences: 1 });
  assert.deepEqual(setup.calls, ['detach_conversation']);
  assert.equal(setup.state.document?.id, documentA.id);
  assert.equal(setup.state.status, 'ready');
  assert.equal(setup.state.storedFiles.has(documentA.storage_path), true);
  assert.equal(setup.state.pages.length, 1);
});

test('requires a conversation ID when the document is still attached', async () => {
  const setup = dependencies();
  const result = await deleteOwnedTutorDocument(documentA.id, owner, null, setup.deps);
  assert.deepEqual(result, { status: 'conversation_required' });
  assert.deepEqual(setup.calls, []);
});

test('rejects deletion when the selected conversation is not owned by the caller', async () => {
  const setup = dependencies();
  setup.deps.findOwnedConversation = async () => ({ conversation: null });
  const result = await deleteOwnedTutorDocument(documentA.id, owner, conversationId, setup.deps);
  assert.deepEqual(result, { status: 'not_found' });
  assert.deepEqual(setup.calls, []);
  assert.equal(setup.state.storedFiles.has(documentA.storage_path), true);
});
