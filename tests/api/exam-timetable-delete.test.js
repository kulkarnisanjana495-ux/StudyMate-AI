import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { beforeEach, test, vi } from 'vitest';

const { handleDeletion } = vi.hoisted(() => ({ handleDeletion: vi.fn() }));

vi.mock('../../src/services/ai/examTimetableDeletionService.js', () => ({
  handleExamTimetableDeletionRequest: handleDeletion,
}));

import handler from '../../api/exam-timetable-delete.js';

beforeEach(() => handleDeletion.mockReset());

const makeResponse = () => ({
  headers: {},
  statusCode: 200,
  body: null,
  setHeader(name, value) { this.headers[name] = value; },
  status(value) { this.statusCode = value; return this; },
  json(value) { this.body = value; return this; },
});

test('routes DELETE requests to the authenticated deletion service', async () => {
  handleDeletion.mockResolvedValue({
    status: 200,
    body: { accepted: true, complete: true, success: true },
  });
  const response = makeResponse();

  await handler({
    method: 'DELETE',
    headers: { 'x-request-id': 'delete-test-1', authorization: 'Bearer access-token' },
    body: { timetableId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', examIds: [] },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['X-Request-ID'], 'delete-test-1');
  assert.equal(response.body.complete, true);
  assert.equal(handleDeletion.mock.calls.length, 1);
});

test('does not process a non-DELETE request', async () => {
  const response = makeResponse();

  await handler({ method: 'POST', headers: {}, body: {} }, response);

  assert.equal(response.statusCode, 405);
  assert.equal(response.body.error, 'METHOD_NOT_ALLOWED');
  assert.equal(handleDeletion.mock.calls.length, 0);
});

test('reads JSON from a DELETE request stream when the platform body parser is disabled', async () => {
  const body = { timetableId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', examIds: [] };
  handleDeletion.mockResolvedValue({
    status: 200,
    body: { accepted: true, complete: true, success: true },
  });
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'DELETE',
    headers: { authorization: 'Bearer access-token' },
  });

  await handler(request, makeResponse());

  assert.deepEqual(handleDeletion.mock.calls[0][0].body, body);
});
