import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { handleExamTimetableDeletionRequest } from './examTimetableDeletionService.js';

afterEach(() => vi.restoreAllMocks());

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const timetableId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const examId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const otherExamId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const objectPath = `${userId}/${timetableId}/original.docx`;

const createFakeClientFactory = ({
  storageFails = false,
  databaseFails = false,
  cleanupQueueColumnMissing = false,
  databaseError = { code: '23503', message: 'blocked by child', details: 'constraint violation', hint: 'check child rows' },
} = {}) => {
  const state = {
    documents: [
      { id: timetableId, user_id: userId, storage_bucket: 'exam-timetables', storage_path: objectPath },
      { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', user_id: otherUserId, storage_bucket: null, storage_path: null },
    ],
    exams: [
      { id: examId, user_id: userId, timetable_id: timetableId },
      { id: otherExamId, user_id: otherUserId, timetable_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
    ],
    objects: new Set([objectPath]),
    storageFails,
    databaseFails,
    cleanupQueueColumnMissing,
    databaseError,
  };
  let callCount = 0;

  class Query {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.operation = 'select';
      this.values = null;
      this.columns = '';
    }

    select(columns = '') { this.columns = columns; return this; }
    eq(field, value) { this.filters.push([field, 'eq', value]); return this; }
    in(field, values) { this.filters.push([field, 'in', values]); return this; }
    update(values) { this.operation = 'update'; this.values = values; return this; }
    maybeSingle() { return Promise.resolve(this.execute(true)); }
    then(resolve, reject) { return Promise.resolve(this.execute(false)).then(resolve, reject); }

    execute(single) {
      if (this.columns.includes('source_file_bucket') || this.columns.includes('source_file_path')) {
        return { data: null, error: { code: '42703', message: 'column exam_timetable_exams.source_file_bucket does not exist' } };
      }
      if (state.cleanupQueueColumnMissing && this.columns.includes('deletion_requested_at')) {
        return { data: null, error: { code: '42703', message: 'column deletion_requested_at does not exist' } };
      }
      const rows = this.table === 'exam_timetable_documents' ? state.documents : state.exams;
      const matches = rows.filter((row) => this.filters.every(([field, operator, value]) => (
        operator === 'eq' ? row[field] === value : value.includes(row[field])
      )));
      if (this.operation === 'update') matches.forEach((row) => Object.assign(row, this.values));
      const result = this.operation === 'update' ? matches : matches;
      return { data: single ? result[0] || null : result, error: null };
    }
  }

  const clientFactory = () => {
    callCount += 1;
    return {
      auth: {
        getUser: async (token) => token === 'valid-token'
          ? { data: { user: { id: userId } }, error: null }
          : { data: { user: null }, error: { status: 401 } },
      },
      from: (table) => new Query(table),
      storage: {
        from: (bucket) => ({
          info: async (path) => state.objects.has(path)
            ? { data: { bucketId: bucket }, error: null }
            : { data: null, error: { status: 404, code: 'NotFound' } },
          remove: async (paths) => {
            if (state.storageFails) return { error: { status: 503, message: 'storage unavailable' } };
            paths.forEach((path) => state.objects.delete(path));
            return { error: null };
          },
        }),
      },
      rpc: async (name, args) => {
        assert.equal(name, 'delete_exam_timetable_owned');
        if (state.databaseFails) return { data: null, error: state.databaseError };
        const matchingExams = state.exams.filter((exam) => exam.user_id === userId
          && (args.p_timetable_id ? exam.timetable_id === args.p_timetable_id : args.p_exam_ids.includes(exam.id)));
        const deletedIds = matchingExams.map((exam) => exam.id);
        state.exams = state.exams.filter((exam) => !deletedIds.includes(exam.id));
        if (args.p_timetable_id) {
          state.documents = state.documents.filter((document) => !(document.id === args.p_timetable_id && document.user_id === userId));
        }
        return { data: [{ deleted_ids: deletedIds, deleted_count: deletedIds.length }], error: null };
      },
    };
  };

  return { clientFactory, state, getCallCount: () => callCount };
};

const makeRequest = (clientFactory) => handleExamTimetableDeletionRequest({
  body: { timetableId, examIds: [] },
  authorization: 'Bearer valid-token',
  env: { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'public-key' },
  clientFactory,
});

test('deletes only the authenticated timetable and verifies Storage and database cleanup', async () => {
  const { clientFactory, state } = createFakeClientFactory();
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await makeRequest(clientFactory);

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(state.documents.some((document) => document.id === timetableId), false);
  assert.equal(state.exams.some((exam) => exam.id === examId), false);
  assert.equal(state.objects.has(objectPath), false);
  assert.equal(state.documents.some((document) => document.user_id === otherUserId), true);
  assert.equal(state.exams.some((exam) => exam.user_id === otherUserId), true);
});

test('deletes the uploaded document and Storage object when extraction produced zero exams', async () => {
  const { clientFactory, state } = createFakeClientFactory();
  state.exams = state.exams.filter((exam) => exam.timetable_id !== timetableId);
  const result = await makeRequest(clientFactory);

  assert.equal(result.status, 200);
  assert.equal(result.body.complete, true);
  assert.equal(result.body.deletedCount, 0);
  assert.equal(state.documents.some((document) => document.id === timetableId), false);
  assert.equal(state.objects.has(objectPath), false);
  assert.equal(state.exams.some((exam) => exam.user_id === otherUserId), true);
});

test('keeps records when Storage deletion fails and completes cleanup on retry', async () => {
  const { clientFactory, state } = createFakeClientFactory({ storageFails: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await makeRequest(clientFactory);

  assert.equal(result.status, 202);
  assert.equal(result.body.accepted, true);
  assert.equal(result.body.complete, false);
  assert.equal(state.documents.some((document) => document.id === timetableId), true);
  assert.ok(state.documents.find((document) => document.id === timetableId).deletion_requested_at);
  assert.equal(state.exams.some((exam) => exam.id === examId), true);
  assert.equal(state.objects.has(objectPath), true);

  state.storageFails = false;
  const retryResult = await makeRequest(clientFactory);
  assert.equal(retryResult.status, 200);
  assert.equal(state.documents.some((document) => document.id === timetableId), false);
  assert.equal(state.exams.some((exam) => exam.id === examId), false);
});

test('retains the document reference after database failure and completes deletion on retry', async () => {
  const { clientFactory, state } = createFakeClientFactory({ databaseFails: true });
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await makeRequest(clientFactory);

  assert.equal(result.status, 202);
  assert.equal(result.body.accepted, true);
  assert.equal(result.body.complete, false);
  assert.equal(state.documents.some((document) => document.id === timetableId), true);
  assert.equal(state.documents.find((document) => document.id === timetableId).storage_path, objectPath);
  assert.equal(state.exams.some((exam) => exam.id === examId), true);
  assert.equal(state.objects.has(objectPath), false);
  const loggedError = errorLog.mock.calls[0][1];
  assert.doesNotMatch(result.body.message, /blocked by child/);
  assert.equal(loggedError.code, '23503');
  assert.equal(loggedError.operation, 'delete_owned_timetable');
  state.databaseFails = false;
  const retryResult = await makeRequest(clientFactory);
  assert.equal(retryResult.status, 200);
  assert.equal(state.documents.some((document) => document.id === timetableId), false);
  assert.equal(state.exams.some((exam) => exam.id === examId), false);
});

test('refuses to delete when the required cleanup-queue column is missing', async () => {
  const { clientFactory, state } = createFakeClientFactory({ cleanupQueueColumnMissing: true, storageFails: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await makeRequest(clientFactory);

  assert.equal(result.status, 502);
  assert.equal(result.body.error, '42703');
  assert.equal(state.documents.some((document) => document.id === timetableId), true);
  assert.equal(state.exams.some((exam) => exam.id === examId), true);
  assert.equal(state.objects.has(objectPath), true);
  assert.equal(state.documents.some((document) => document.user_id === otherUserId), true);
});

test('rejects mixed-owner legacy IDs before removing any Storage object', async () => {
  const { clientFactory, state } = createFakeClientFactory();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await handleExamTimetableDeletionRequest({
    body: { examIds: [examId, otherExamId] },
    authorization: 'Bearer valid-token',
    env: { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'public-key' },
    clientFactory,
  });

  assert.equal(result.status, 404);
  assert.equal(state.objects.has(objectPath), true);
  assert.equal(state.exams.some((exam) => exam.id === examId), true);
});

test('requires a valid authenticated student before accessing timetable data', async () => {
  const { clientFactory, state } = createFakeClientFactory();
  const result = await handleExamTimetableDeletionRequest({
    body: { timetableId, examIds: [] },
    authorization: 'Bearer invalid-token',
    env: { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'public-key' },
    clientFactory,
  });

  assert.equal(result.status, 401);
  assert.equal(state.documents.some((document) => document.id === timetableId), true);
  assert.equal(state.objects.has(objectPath), true);
});

test('resumes a pending encoded PDF, without deleting another object or repeating completed cleanup',async()=>{
  const {clientFactory,state}=createFakeClientFactory();
  const pdf=userId+'/'+timetableId+'/5th sem BE CSE 2nd CIE TT.pdf';
  Object.assign(state.documents[0],{storage_path:pdf.replaceAll(' ','%20'),deletion_requested_at:'now'});
  state.objects.add(pdf);
  state.exams=state.exams.filter(e=>e.id!==examId);
  assert.equal((await makeRequest(clientFactory)).status,200);
  assert.equal(state.objects.has(pdf),false);
  assert.equal(state.objects.has(objectPath),true);
  assert.equal((await makeRequest(clientFactory)).status,200);
});

test('resumes when the object is already gone',async()=>{
  const {clientFactory,state}=createFakeClientFactory();
  state.objects.clear();
  state.documents[0].deletion_requested_at='now';
  assert.equal((await makeRequest(clientFactory)).status,200);
  assert.equal(state.documents.length,1);
});

test('coalesces concurrent requests for the same authenticated document',async()=>{
  const {clientFactory,state}=createFakeClientFactory();
  const remove=vi.spyOn(state.objects,'delete');
  const results=await Promise.all([makeRequest(clientFactory),makeRequest(clientFactory)]);
  assert.deepEqual(results.map(result=>result.status),[200,200]);
  assert.equal(remove.mock.calls.length,1);
});

test('retry-only requests cannot start a deletion for an active document',async()=>{
  const {clientFactory,state}=createFakeClientFactory();
  vi.spyOn(console,'error').mockImplementation(()=>{});
  const result=await handleExamTimetableDeletionRequest({
    body:{timetableId,retryOnly:true},authorization:'Bearer valid-token',
    env:{VITE_SUPABASE_URL:'https://example.supabase.co',VITE_SUPABASE_ANON_KEY:'public-key'},clientFactory
  });
  assert.equal(result.status,404);
  assert.equal(state.objects.has(objectPath),true);
});
