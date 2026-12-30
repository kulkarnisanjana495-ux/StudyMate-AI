import { afterEach, describe, expect, it, vi } from 'vitest';

const { getDocument, createWorker } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  createWorker: vi.fn(),
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument,
}));

vi.mock('tesseract.js', () => ({
  createWorker,
  PSM: { SINGLE_BLOCK: '6' },
}));

import {
  extractTimetableDocumentText,
  MAX_TIMETABLE_UPLOAD_SIZE,
  UNSUPPORTED_TIMETABLE_FILE_MESSAGE,
  validateTimetableUploadFile,
} from './timetableDocumentExtractor';

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Word-only timetable upload validation', () => {
  it('accepts signed DOC and DOCX files with their matching MIME types', async () => {
    const doc = new File([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'exam.doc', { type: 'application/msword' });
    const docx = new File([Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x01])], 'exam.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(validateTimetableUploadFile(doc)).resolves.toBe(true);
    await expect(validateTimetableUploadFile(docx)).resolves.toBe(true);
  });

  it('rejects invalid PDF and image signatures even when their MIME types are correct', async () => {
    const unsupported = [
      ['exam.pdf', 'application/pdf'],
      ['exam.jpg', 'image/jpeg'],
      ['exam.jpeg', 'image/jpeg'],
      ['exam.png', 'image/png'],
      ['exam.webp', 'image/webp'],
      ['exam.txt', 'text/plain'],
    ];
    for (const [name, type] of unsupported) {
      await expect(validateTimetableUploadFile(new File(['data'], name, { type }))).resolves.toBe(false);
    }
  });

  it('allows real PDF and PNG signatures into the review workflow',async()=>{
    expect(await validateTimetableUploadFile(new File(['%PDF-1.7'],'test.pdf',{type:'application/pdf'}))).toBe(true);
    expect(await validateTimetableUploadFile(new File([Uint8Array.from([137,80,78,71,13,10,26,10])],'test.png',{type:'image/png'}))).toBe(true);
  });
  it('rejects MIME mismatches, signature mismatches, and files over 12 MB', async () => {
    const wrongMime = new File([Uint8Array.from([0x50, 0x4b, 0x03, 0x04])], 'exam.docx', { type: 'application/msword' });
    const wrongSignature = new File(['not a Word document'], 'exam.doc', { type: 'application/msword' });
    const tooLarge = new File([new Uint8Array(MAX_TIMETABLE_UPLOAD_SIZE + 1)], 'exam.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(validateTimetableUploadFile(wrongMime)).resolves.toBe(false);
    await expect(validateTimetableUploadFile(wrongSignature)).resolves.toBe(false);
    await expect(validateTimetableUploadFile(tooLarge)).resolves.toBe(false);
  });

  it('keeps the upload helper and unsupported-format message exact', () => {
    expect(UNSUPPORTED_TIMETABLE_FILE_MESSAGE).toBe('Unsupported file format. Upload a DOC, DOCX, PDF, JPG, PNG or WebP timetable.');
  });
});

const createPdfPage = (items: Array<{ str: string; transform: number[] }>, render = vi.fn(async () => ({ promise: Promise.resolve() }))) => ({
  getTextContent: async () => ({ items }),
  getViewport: () => ({ width: 100, height: 100 }),
  render: () => ({ promise: render() }),
});

const setupPdf = (pages: ReturnType<typeof createPdfPage>[]) => {
  getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: pages.length,
      getPage: async (pageNumber: number) => pages[pageNumber - 1],
    }),
    destroy: vi.fn(),
  });
};

describe('saved timetable PDF extraction', () => {
  it('preserves embedded PDF table rows and columns for timetable parsing', async () => {
    setupPdf([createPdfPage([
      { str: '14-12-2026', transform: [1, 0, 0, 1, 10, 100] },
      { str: '10:30 AM - 12:00 PM', transform: [1, 0, 0, 1, 100, 100] },
      { str: 'Finite Automata & Formal Languages', transform: [1, 0, 0, 1, 250, 100] },
      { str: 'BCSA501C', transform: [1, 0, 0, 1, 450, 100] },
      { str: 'Additional examination timetable details for the current semester', transform: [1, 0, 0, 1, 10, 80] },
    ])]);

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'timetable.pdf', { type: 'application/pdf' }));

    expect(result.contentType).toBe('application/pdf');
    expect(result.text).toContain('14-12-2026\t10:30 AM - 12:00 PM\tFinite Automata & Formal Languages\tBCSA501C');
  });

  it('uses OCR when a PDF page has no embedded timetable text', async () => {
    setupPdf([createPdfPage([])]);
    const recognize = vi.fn(async () => ({ data: { text: '15-12-2026 Web Technologies BCSA503C' } }));
    const terminate = vi.fn();
    createWorker.mockResolvedValue({ recognize, setParameters: vi.fn(async () => ({})), terminate });
    vi.stubGlobal('window', {
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({}),
        }),
      },
    });

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'scan.pdf', { type: 'application/pdf' }));

    expect(result.text).toContain('15-12-2026 Web Technologies BCSA503C');
    expect(recognize).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('does not run OCR on readable study-material PDF text without timetable rows', async () => {
    setupPdf([createPdfPage([
      { str: 'Chapter 1: Introduction to computer networks and layered architectures', transform: [1, 0, 0, 1, 10, 100] },
      { str: 'This chapter covers protocols, routing, and reliable data communication.', transform: [1, 0, 0, 1, 10, 80] },
    ])]);

    const result = await extractTimetableDocumentText(
      new File(['%PDF-1.7\npdf'], 'network-syllabus.pdf', { type: 'application/pdf' }),
      { purpose: 'study-material' },
    );

    expect(result.text).toContain('Chapter 1: Introduction to computer networks');
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('uses OCR when embedded text has dates and times but no readable subject row', async () => {
    setupPdf([createPdfPage([
      { str: '14-12-2026', transform: [1, 0, 0, 1, 10, 100] },
      { str: '10:30 AM - 12:00 PM', transform: [1, 0, 0, 1, 100, 100] },
      { str: 'Additional examination timetable details for the current semester', transform: [1, 0, 0, 1, 10, 80] },
    ])]);
    const recognize = vi.fn(async () => ({ data: { text: '14-12-2026 10:30 AM Software Engineering' } }));
    const terminate = vi.fn();
    createWorker.mockResolvedValue({ recognize, setParameters: vi.fn(async () => ({})), terminate });
    vi.stubGlobal('window', {
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({}),
        }),
      },
    });

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'incomplete.pdf', { type: 'application/pdf' }));

    expect(result.text).toContain('Software Engineering');
    expect(recognize).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('runs OCR for incomplete embedded text and retains it alongside recognized rows', async () => {
    setupPdf([createPdfPage([
      { str: 'Exam Timetable', transform: [1, 0, 0, 1, 10, 100] },
    ])]);
    createWorker.mockResolvedValue({
      recognize: vi.fn(async () => ({ data: { text: '16-12-2026 Prompt Engineering BCSA001E' } })),
      setParameters: vi.fn(async () => ({})),
      terminate: vi.fn(),
    });
    vi.stubGlobal('window', {
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({}),
        }),
      },
    });

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'partial.pdf', { type: 'application/pdf' }));

    expect(result.text).toContain('Exam Timetable');
    expect(result.text).toContain('16-12-2026 Prompt Engineering BCSA001E');
  });

  it('reuses one OCR worker and processes every page when any embedded page is incomplete', async () => {
    setupPdf([
      createPdfPage([
        { str: '14-12-2026', transform: [1, 0, 0, 1, 10, 100] },
        { str: '10:30 AM - 12:00 PM', transform: [1, 0, 0, 1, 100, 100] },
        { str: 'Finite Automata & Formal Languages', transform: [1, 0, 0, 1, 250, 100] },
        { str: 'BCSA501C', transform: [1, 0, 0, 1, 450, 100] },
        { str: 'Additional examination timetable details for the current semester', transform: [1, 0, 0, 1, 10, 80] },
      ]),
      createPdfPage([]),
    ]);
    const recognize = vi.fn()
      .mockResolvedValueOnce({ data: { text: 'first page OCR' } })
      .mockResolvedValueOnce({ data: { text: 'second page OCR' } });
    const terminate = vi.fn();
    createWorker.mockResolvedValue({ recognize, setParameters: vi.fn(async () => ({})), terminate });
    vi.stubGlobal('window', {
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({}),
        }),
      },
    });

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'mixed.pdf', { type: 'application/pdf' }));

    expect(result.text).toContain('first page OCR');
    expect(result.text).toContain('second page OCR');
    expect(createWorker).toHaveBeenCalledOnce();
    expect(recognize).toHaveBeenCalledTimes(2);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('reports OCR initialization failures distinctly', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setupPdf([createPdfPage([])]);
    createWorker.mockRejectedValue(new Error('worker initialization failed'));

    await expect(extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'scan.pdf', { type: 'application/pdf' })))
      .rejects.toThrow('OCR_INITIALIZATION_FAILED');
  });

  it('retains OCR table column positions in the extracted text', async () => {
    setupPdf([createPdfPage([])]);
    const tsv = [
      'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
      '5\t1\t1\t1\t1\t1\t10\t100\t80\t20\t95\t14-12-2026',
      '5\t1\t1\t1\t1\t2\t130\t100\t100\t20\t95\t10:30AM',
      '5\t1\t1\t1\t1\t3\t400\t100\t180\t20\t95\tFinite Automata',
    ].join('\n');
    createWorker.mockResolvedValue({
      recognize: vi.fn(async () => ({ data: { text: '14-12-2026 10:30AM Finite Automata', tsv } })),
      setParameters: vi.fn(async () => ({})),
      terminate: vi.fn(),
    });
    vi.stubGlobal('window', {
      document: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({}),
        }),
      },
    });

    const result = await extractTimetableDocumentText(new File(['%PDF-1.7\npdf'], 'table.pdf', { type: 'application/pdf' }));

    expect(result.text).toContain('OCR table layout (tabs separate aligned columns):');
    expect(result.text).toContain('14-12-2026\t10:30AM\tFinite Automata');
  });

  it('rejects a PDF filename whose bytes are not a PDF', async () => {
    await expect(extractTimetableDocumentText(new File(['not a PDF'], 'invalid.pdf', { type: 'application/pdf' })))
      .rejects.toThrow('DOCUMENT_SIGNATURE_MISMATCH');
    expect(getDocument).not.toHaveBeenCalled();
  });
});
