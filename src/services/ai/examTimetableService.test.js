import {examPeriod} from '../../../supabase/functions/_shared/examPeriod.ts';
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

import { handleExamTimetableRequest } from './examTimetableService.js';

afterEach(() => {
  vi.restoreAllMocks();
  generateContent.mockReset();
});

const env = {
  VITE_SUPABASE_URL: 'https://example.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'public-key',
};

const timetableText = [
  'Date\tTime\tSubject\tCourse Code',
  '14-12-2026\t10:30 AM - 12:00 PM\tFinite Automata & Formal Languages\tBCSA501C',
].join('\n');

const modelResponse = {
  exams: [{
    subject_name: 'Finite Automata & Formal Languages',
    course_code: 'BCSA501C',
    exam_date: '2026-12-14',
    start_time: '10:30 AM',
    end_time: '12:00 PM',
    evidence: '14-12-2026 10:30 AM - 12:00 PM Finite Automata & Formal Languages BCSA501C',
    subject_confidence: 0.99,
    date_confidence: 0.99,
  }],
};

const makeClient = ({ userId = 'student-1', download, savedDocument, storageInfo } = {}) => ({
  auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
  from: () => ({
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ data: savedDocument, error: null }),
  }),
  storage: {
    from: (bucket) => ({
      download: (path) => download(bucket, path),
      info: async () => ({ data: storageInfo, error: null }),
    }),
  },
});

test('downloads a legacy DOC and returns only the extracted subject/date examination details', async () => {
  const downloadedFile = new Blob([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3, 4])]);
  let downloadedReference;
  let clientOptions;
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/msword',
      storageReference: { bucket: 'exam-timetables', path: 'student-1/timetable/document.doc' },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: (_url, _key, options) => {
      clientOptions = options;
      return makeClient({
        download: async (bucket, path) => {
          downloadedReference = { bucket, path };
          return { data: downloadedFile, error: null };
        },
      });
    },
    extractWordText: async (file) => {
      assert.equal(file, downloadedFile);
      return timetableText;
    },
    generateStructuredTimetable: async () => modelResponse,
  });

  assert.deepEqual(downloadedReference, {
    bucket: 'exam-timetables',
    path: 'student-1/timetable/document.doc',
  });
  assert.equal(clientOptions.global.headers.Authorization, 'Bearer access-token');
  assert.equal(result.status, 200);
  assert.equal(result.body.exams[0].subject, 'Finite Automata & Formal Languages');
  assert.equal(result.body.exams[0].subjectCode, 'BCSA501C');
  assert.equal(result.body.exams[0].date, '2026-12-14');
  assert.equal(examPeriod(result.body.exams,'2026-12-29').status,'expired');
  for (const obsoleteField of ['startTime', 'endTime', 'time']) {
    assert.equal(obsoleteField in result.body.exams[0], false);
  }
});

test('returns rows with validation issues for student correction instead of rejecting the whole timetable', async () => {
  const text = [
    '=== TABLE ===',
    'Exam Date | Subject | Start Time | End Time',
    '2026-12-14 | Computer Networks | 10:30 AM |',
    '2026-12-15 | Database Systems | 10:30 AM | 12:00 PM',
    '=== PARAGRAPH ===',
    'Academic year starts on 2026-06-01.',
  ].join('\n');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/msword',
      storageReference: { bucket: 'exam-timetables', path: 'student-1/timetable/document.doc' },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      download: async () => ({ data: new Blob([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3, 4])]), error: null }),
    }),
    extractWordText: async () => text,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.validation.needsReview, true);
  assert.deepEqual(result.body.exams.map(({ subject, date }) => ({ subject, date })), [
    { subject: 'Computer Networks', date: '2026-12-14' },
    { subject: 'Database Systems', date: '2026-12-15' },
  ]);
  assert.deepEqual(result.body.exams[0].validationIssues, []);
  assert.deepEqual(result.body.validation.invalidRows, []);
  assert.deepEqual(result.body.validation.unmatchedSourceDates, ['2026-06-01']);
  assert.equal(warn.mock.calls.some(([, details]) => details.invalidRows?.length === 1), false);
});

test('returns extracted legacy DOC text without invoking timetable AI analysis', async () => {
  const documentId = 'c4cf9453-d58b-44af-9b41-8de0d96362c3';
  const savedDocument = {
    id: documentId,
    user_id: 'student-1',
    original_filename: 'notes.doc',
    content_type: 'application/msword',
    storage_bucket: 'exam-timetables',
    storage_path: `student-1/${documentId}/notes.doc`,
    storage_delete_completed_at: null,
  };
  const extractedText = 'Chapter 1: Introduction to data structures\n- Linked lists and trees';
  const generate = vi.fn();
  const result = await handleExamTimetableRequest({
    body: {
      action: 'extract-text',
      mimeType: 'application/msword',
      documentId,
      storageReference: { bucket: savedDocument.storage_bucket, path: savedDocument.storage_path },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument,
      storageInfo: { bucket_id: 'exam-timetables' },
      download: async () => ({
        data: new Blob([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1])]),
        error: null,
      }),
    }),
    extractWordText: async () => extractedText,
    generateStructuredTimetable: generate,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.extractedText, extractedText);
  assert.equal(result.body.documentId, documentId);
  assert.equal(generate.mock.calls.length, 0);
});

test('preserves Word table row and cell boundaries for structured DOCX analysis', async () => {
  const documentId = 'c4cf9453-d58b-44af-9b41-8de0d96362c3';
  const savedDocument = {
    id: documentId,
    user_id: 'student-1',
    original_filename: 'timetable.docx',
    content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    storage_bucket: 'exam-timetables',
    storage_path: `student-1/${documentId}/timetable.docx`,
    storage_delete_completed_at: null,
  };
  const extractedText = [
    '=== PARAGRAPH ===',
    'College of Computer Science and Engineering',
    '=== TABLE ===',
    'Date / Time | 10:30 AM - 12:00 PM | 2:30 PM - 4:00 PM',
    '14-12-2026 | Finite Automata & Formal Languages (BCSA501C) | Open Elective Course-I',
  ].join('\n');
  const savedDocx = new Blob([Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])]);

  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      documentId,
      storageReference: { bucket: savedDocument.storage_bucket, path: savedDocument.storage_path },
      extractedText: '',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument,
      storageInfo: { bucket_id: 'exam-timetables' },
      download: async () => ({ data: savedDocx, error: null }),
    }),
    extractSavedDocumentText: async (file, mimeType) => {
      assert.equal(file, savedDocx);
      assert.equal(mimeType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      return extractedText;
    },
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.exams.length, 2);
  assert.deepEqual(result.body.exams.map((exam) => ({
    subject: exam.subject,
    subjectCode: exam.subjectCode,
    date: exam.date,
  })), [
    {
      subject: 'Finite Automata & Formal Languages',
      subjectCode: 'BCSA501C',
      date: '2026-12-14',
    },
    {
      subject: 'Open Elective Course-I',
      subjectCode: '',
      date: '2026-12-14',
    },
  ]);
  assert.equal(generateContent.mock.calls.length, 0);
});

test('rejects PDF and image MIME types paired with a DOC path', async () => {
  for (const mimeType of ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) {
    const result = await handleExamTimetableRequest({
      body: { mimeType, storageReference: { bucket: 'exam-timetables', path: 'student-1/exam.doc' } },
      authorization: 'Bearer access-token',
      env,
      clientFactory: () => makeClient({}),
    });
    assert.equal(result.status, 415, mimeType);
    assert.equal(result.body.error, 'UNSUPPORTED_FILE', mimeType);
  }
});

test('rejects Word MIME types when authenticated document metadata has a different extension or MIME type', async () => {
  const documentId = '4182e937-53ed-4b84-b226-e6592e7a48bc';
  let downloadCalled = false;
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      documentId,
      storageReference: { bucket: 'exam-timetables', path: `student-1/${documentId}/exam.docx` },
      extractedText: 'Date | Time | Subject',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument: {
        id: documentId,
        user_id: 'student-1',
        original_filename: 'exam.pdf',
        content_type: 'application/pdf',
        storage_bucket: 'exam-timetables',
        storage_path: `student-1/${documentId}/exam.docx`,
        storage_delete_completed_at: null,
      },
      download: async () => { downloadCalled = true; return { data: new Blob([]), error: null }; },
    }),
  });

  assert.equal(result.status, 415);
  assert.equal(result.body.error, 'UNSUPPORTED_FILE');
  assert.equal(downloadCalled, false);
});

test('rejects PDF uploads with missing ownership metadata', async () => {
  const documentId = 'c88ed2f5-ad92-4c28-a7a2-c8b3db75521f';
  const savedDocument = {
    id: documentId,
    user_id: 'student-1',
    storage_bucket: 'exam-timetables',
    storage_path: `student-1/${documentId}/timetable.pdf`,
    storage_delete_completed_at: null,
  };
  const savedPdf = new Blob(['%PDF-1.7\nactual document bytes']);
  const generate = vi.fn();

  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/pdf',
      documentId,
      storageReference: { bucket: savedDocument.storage_bucket, path: savedDocument.storage_path },
      extractedText: '',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument,
      storageInfo: { bucket_id: 'exam-timetables' },
      download: async () => ({ data: savedPdf, error: null }),
    }),
    extractSavedDocumentText: async (file, mimeType) => {
      assert.equal(file, savedPdf);
      assert.equal(mimeType, 'application/pdf');
      return timetableText;
    },
    generateStructuredTimetable: generate,
  });

  assert.equal(result.status, 415);
  assert.equal(result.body.error, 'UNSUPPORTED_FILE');
  assert.equal(generate.mock.calls.length, 0);
});

test('rejects scanned PDF uploads without saved MIME metadata before downloading', async () => {
  const documentId = '94adcc67-e43a-4a21-9a7f-0e9326f2a906';
  const savedPdf = new Blob(['%PDF-1.7\noriginal scanned PDF bytes']);
  const generate = vi.fn();
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/pdf',
      documentId,
      storageReference: { bucket: 'exam-timetables', path: `student-1/${documentId}/timetable.pdf` },
      extractedText: '',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument: {
        id: documentId,
        user_id: 'student-1',
        storage_bucket: 'exam-timetables',
        storage_path: `student-1/${documentId}/timetable.pdf`,
        storage_delete_completed_at: null,
      },
      storageInfo: { bucket_id: 'exam-timetables', name: 'timetable.pdf' },
      download: async (bucket, path) => {
        assert.equal(bucket, 'exam-timetables');
        assert.equal(path, `student-1/${documentId}/timetable.pdf`);
        return { data: savedPdf, error: null };
      },
    }),
    generateStructuredTimetable: generate,
  });

  assert.equal(result.status, 415);
  assert.equal(result.body.error, 'UNSUPPORTED_FILE');
  assert.equal(generate.mock.calls.length, 0);
});

test('rejects incomplete PDF metadata before model analysis', async () => {
  const documentId = '516a44d8-6ab5-48ef-8c11-8c22a741f20b';
  const savedPdf = new Blob(['%PDF-1.7\nactual scan']);
  generateContent.mockResolvedValue({ text: JSON.stringify(modelResponse), usageMetadata: {} });

  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/pdf',
      documentId,
      storageReference: { bucket: 'exam-timetables', path: `student-1/${documentId}/actual.pdf` },
      extractedText: '',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument: {
        id: documentId,
        user_id: 'student-1',
        storage_bucket: 'exam-timetables',
        storage_path: `student-1/${documentId}/actual.pdf`,
        storage_delete_completed_at: null,
      },
      storageInfo: { bucket_id: 'exam-timetables' },
      download: async () => ({ data: savedPdf, error: null }),
    }),
  });

  assert.equal(result.status, 415);
  assert.equal(result.body.error, 'UNSUPPORTED_FILE');
  assert.equal(generateContent.mock.calls.length, 0);
});

test('rejects OCR text when saved metadata is incomplete', async () => {
  const documentId = 'c45419b1-e067-49b8-a13e-33366518e11c';
  const savedDocument = {
    id: documentId,
    user_id: 'student-1',
    storage_bucket: 'exam-timetables',
    storage_path: `student-1/${documentId}/actual.pdf`,
    storage_delete_completed_at: null,
  };
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/pdf',
      documentId,
      storageReference: { bucket: savedDocument.storage_bucket, path: savedDocument.storage_path },
      extractedText: '',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument,
      storageInfo: { bucket_id: 'exam-timetables' },
      download: async () => ({ data: new Blob(['%PDF-1.7\nactual scan']), error: null }),
    }),
    requestId: 'transient-provider-retry-test',
  });

  assert.equal(result.status, 415);
  assert.equal(result.body.error, 'UNSUPPORTED_FILE');
  assert.equal(generateContent.mock.calls.length, 0);
});

test('returns a specific parse failure for unstructured Word text without a model call', async () => {
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/msword',
      storageReference: { bucket: 'exam-timetables', path: 'student-1/timetable/document.doc' },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      download: async () => ({
        data: new Blob([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3, 4])]),
        error: null,
      }),
    }),
    extractWordText: async () => 'An unstructured document without an examination row.',
  });

  assert.equal(result.status, 422);
  assert.equal(result.body.error, 'NO_TIMETABLE_ENTRIES');
});

test('rejects a DOC storage reference outside the authenticated student folder', async () => {
  let downloadCalled = false;
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/msword',
      storageReference: { bucket: 'exam-timetables', path: 'another-student/timetable/document.doc' },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      download: async () => {
        downloadCalled = true;
        return { data: null, error: null };
      },
    }),
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, 'DOCUMENT_OWNER_MISMATCH');
  assert.equal(downloadCalled, false);
});

test('rejects a saved-document retry before extraction when its registry row is missing', async () => {
  let downloadCalled = false;
  const generate = vi.fn();
  const documentId = 'f1c7191a-f301-42ad-8369-d2b7252e07f5';
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      documentId,
      storageReference: {
        bucket: 'exam-timetables',
        path: `student-1/${documentId}/saved-timetable.docx`,
      },
      extractedText: 'Extracted timetable text',
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      savedDocument: null,
      download: async () => {
        downloadCalled = true;
        return { data: new Blob(['actual document bytes']), error: null };
      },
    }),
    generateStructuredTimetable: generate,
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.error, 'TIMETABLE_DOCUMENT_NOT_FOUND');
  assert.equal(downloadCalled, false);
  assert.equal(generate.mock.calls.length, 0);
});

test('surfaces a Storage download failure for a DOC instead of parsing missing bytes', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await handleExamTimetableRequest({
    body: {
      mimeType: 'application/msword',
      storageReference: { bucket: 'exam-timetables', path: 'student-1/timetable/document.doc' },
    },
    authorization: 'Bearer access-token',
    env,
    clientFactory: () => makeClient({
      download: async () => ({ data: null, error: { code: 'storage_error', status: 403, message: 'denied' } }),
    }),
  });

  assert.equal(result.status, 502);
  assert.equal(result.body.error, 'DOCUMENT_DOWNLOAD_FAILED');
});

test('reuses only owner-matched saved extraction and allows deliberate correction', async () => {
  const id = '4182e937-53ed-4b84-b226-e6592e7a48bc';
  const path = 'student-1/' + id + '/exam.doc';
  const savedDocument = {
    id, user_id:'student-1', original_filename:'exam.doc', content_type:'application/msword',
    storage_bucket:'exam-timetables', storage_path:path, extraction_status:'extracted',
    extracted_rows:[{subject:'Physics', exam_date:'2035-01-18', exam_time:'10 AM', subject_code:'PHY101'}],
  };
  const download = vi.fn(async () => ({data:new Blob([Uint8Array.from([208,207,17,224,161,177,26,225,1,2,3,4])]),error:null}));
  const network = vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('offline'));
  const analyze = action => handleExamTimetableRequest({
    body:{action, documentId:id, mimeType:savedDocument.content_type, storageReference:{bucket:savedDocument.storage_bucket,path}},
    authorization:'Bearer test', env, extractWordText:async()=>timetableText,
    clientFactory:()=>makeClient({savedDocument,download,storageInfo:{bucket_id:savedDocument.storage_bucket}}),
  });
  for (const action of ['analyze','analyze']) {
    const result = await analyze(action);
    assert.equal(result.body.exams[0].examTime,'10 AM');
    assert.equal(result.body.exams[0].subjectCode,'PHY101');
  }
  savedDocument.user_id='student-2';
  assert.equal((await analyze('analyze')).status,404);
  assert.equal(download.mock.calls.length,0);
  savedDocument.user_id='student-1';
  const corrected = await analyze('correct');
  assert.equal(corrected.status,200);
  assert.equal(corrected.body.exams[0].examTime,'10:30 AM - 12:00 PM');
  assert.equal(download.mock.calls.length,1);
  assert.equal(network.mock.calls.length,0);
});

test('deduplicates concurrent recovery of the same private upload and releases the lock', async () => {
  const id = '4182e937-53ed-4b84-b226-e6592e7a48bc';
  const path = 'student-1/' + id + '/exam.doc';
  const savedDocument = {
    id, user_id:'student-1', original_filename:'exam.doc', content_type:'application/msword',
    storage_bucket:'exam-timetables', storage_path:path, extraction_status:'pending',
  };
  const response = () => Response.json({choices:[{message:{content:JSON.stringify({
    exams:[{subject:'Physics',date:'2035-01-18',subjectCode:'PHY101',examTime:'10 AM'}],
  })}}]});
  const network = vi.spyOn(globalThis,'fetch').mockImplementation(async () => {
    await new Promise(resolve=>setTimeout(resolve,10));
    return response();
  });
  const analyze = () => handleExamTimetableRequest({
    body:{action:'analyze', documentId:id, mimeType:savedDocument.content_type, storageReference:{bucket:savedDocument.storage_bucket,path}},
    authorization:'Bearer test', env:{...env,NVIDIA_API_KEY:'test',NVIDIA_MODEL:'test'},
    extractWordText:async()=>'Physics PHY101 on the eighteenth day of January 2035 at 10 AM',
    clientFactory:()=>makeClient({savedDocument,storageInfo:{bucket_id:savedDocument.storage_bucket},
      download:async()=>({data:new Blob([Uint8Array.from([208,207,17,224,161,177,26,225,1,2,3,4])]),error:null})}),
  });
  const responses = await Promise.all([analyze(),analyze()]);
  assert.equal(network.mock.calls.length,1);
  for (const result of responses) assert.equal(result.body.exams[0].subject,'Physics');
  await analyze();
  assert.equal(network.mock.calls.length,2);
});

test.each(['pdf','scan','png'])('uses only verified saved %s content for review',async kind=>{
  const documentId='c88ed2f5-ad92-4c28-a7a2-c8b3db75521f';
  const mimeType=kind==='png'?'image/png':'application/pdf';
  const filename=kind==='png'?'example.png':'example.pdf';
  const path='student-1/'+documentId+'/'+filename;
  const bucket='exam-timetables';
  const savedDocument={id:documentId,user_id:'student-1',storage_bucket:bucket,storage_path:path,
    original_filename:filename,content_type:mimeType,storage_delete_completed_at:null};
  const bytes=kind==='png'?Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0]):'%PDF-1.7 sample';
  const result=await handleExamTimetableRequest({
    body:{mimeType,documentId,storageReference:{bucket,path},extractedText:kind==='pdf'?'':timetableText},
    authorization:'Bearer access-token',env,
    clientFactory:()=>makeClient({savedDocument,storageInfo:{bucket_id:bucket},download:async()=>({data:new Blob([bytes]),error:null})}),
    extractSavedDocumentText:async()=>kind==='pdf'?timetableText:'',
  });
  if (kind === 'png') return assert.equal(result.status, 415);
  if (kind === 'scan') return assert.equal(result.body.error, 'PDF_NO_TEXT');
  assert.equal(result.status,200,result.body.error);
  assert.equal(result.body.exams[0].date,'2026-12-14');
  assert.equal(examPeriod(result.body.exams,'2026-12-29').status,'expired');
});

test('extracts an actual generated PDF and preserves its calendar date',async()=>{
  const {jsPDF}=await import('jspdf');
  const {extractTimetableTextFromSavedDocument}=await import('./timetableDocumentTextExtractor.js');
  const {extractTimetableRowsFromText}=await import('./timetableRowParser.js');
  const pdf=new jsPDF();
  pdf.text('Date',20,20);pdf.text('Subject',90,20);
  pdf.text('14-12-2026',20,30);pdf.text('Computer Networks',90,30);
  const text=await extractTimetableTextFromSavedDocument(new Blob([pdf.output('arraybuffer')]),'application/pdf');
  const rows=extractTimetableRowsFromText(text);
  assert.equal(rows[0]?.date,'2026-12-14',text);
  assert.equal(rows[0]?.subject,'Computer Networks',text);
  assert.equal(examPeriod(rows,'2026-12-29').status,'expired');
});
