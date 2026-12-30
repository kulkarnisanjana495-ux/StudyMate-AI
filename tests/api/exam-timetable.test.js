import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { handleExamTimetableRequest } = vi.hoisted(() => ({
  handleExamTimetableRequest: vi.fn(),
}));

vi.mock('../../src/services/ai/examTimetableService.js', () => ({ handleExamTimetableRequest }));

import handler from '../../api/exam-timetable.js';

describe('exam timetable text extraction endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes the authenticated legacy-DOC extraction action through to the document service', async () => {
    handleExamTimetableRequest.mockResolvedValue({
      status: 200,
      body: { extractedText: 'Éxamen – Álgebra 東京' },
    });
    const storagePath = 'student/document/timetable-éxamen-東京.doc';
    const request = Readable.from([JSON.stringify({
      storageReference: { bucket: 'exam-timetables', path: storagePath },
    })]);
    request.method = 'POST';
    request.headers = {
      'content-type': 'application/json; charset=utf-8',
      'x-exam-timetable-action': 'extract-text',
      'x-timetable-mime-type': 'application/msword',
      'x-timetable-document-id': 'c4cf9453-d58b-44af-9b41-8de0d96362c3',
      'x-timetable-storage-bucket': 'exam-timetables',
      'x-timetable-storage-path': storagePath,
      'x-request-id': 'request-1',
      authorization: 'Bearer access-token',
    };
    const response = {
      headers: {},
      statusCode: 0,
      body: null,
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };

    await handler(request, response);

    expect(response.statusCode).toBe(200);
    expect(response.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(response.body.extractedText).toBe('Éxamen – Álgebra 東京');
    expect(handleExamTimetableRequest).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        action: 'extract-text',
        mimeType: 'application/msword',
        documentId: 'c4cf9453-d58b-44af-9b41-8de0d96362c3',
        storageReference: { bucket: 'exam-timetables', path: storagePath },
      }),
    }));
  });
});
