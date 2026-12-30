import { extractTimetableTextFromDocx } from './docxTimetableExtractor';

export type SupportedTimetableDocument = {
  kind: 'doc' | 'docx' | 'pdf' | 'image';
  contentType: string;
};

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOC_TYPE = 'application/msword';
export const MAX_TIMETABLE_UPLOAD_SIZE = 12_000_000;
export const UNSUPPORTED_TIMETABLE_FILE_MESSAGE = 'Unsupported file format. Upload a DOC, DOCX or text-based PDF timetable.';
const MAX_PDF_PAGES = 60;
const MIN_EMBEDDED_PAGE_TEXT_LENGTH = 48;
const TIMETABLE_DATE_PATTERN = /\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/;
const TIMETABLE_TIME_PATTERN = /\b(?:[01]?\d|2[0-3])[:.]\d{2}\s*(?:a\.?m\.?|p\.?m\.?)?\b/i;
const hasReadableExamRow = (text: string) => text.split(/\r?\n/).some((line) => {
  if (!TIMETABLE_DATE_PATTERN.test(line) || !TIMETABLE_TIME_PATTERN.test(line)) return false;
  const subjectText = line
    .replace(TIMETABLE_DATE_PATTERN, ' ')
    .replace(TIMETABLE_TIME_PATTERN, ' ')
    .replace(/\b(?:a\.?m\.?|p\.?m\.?)\b/gi, ' ');
  return /[A-Za-z]{3,}/.test(subjectText);
});
type TimetableOcrWorker = Awaited<ReturnType<typeof import('tesseract.js').createWorker>>;

type OcrWord = { text: string; left: number; top: number; width: number; height: number };

const formatOcrTableLayout = (tsv?: string | null) => {
  if (!tsv) return '';
  const words: OcrWord[] = tsv.split(/\r?\n/).slice(1).flatMap((line) => {
    const columns = line.split('\t');
    if (columns[0] !== '5' || Number(columns[10]) < 0) return [];
    const text = columns.slice(11).join('\t').trim();
    const [left, top, width, height] = columns.slice(6, 10).map(Number);
    if (!text || ![left, top, width, height].every(Number.isFinite)) return [];
    return [{ text, left, top, width, height }];
  });
  const rows: Array<{ centerY: number; height: number; words: OcrWord[] }> = [];
  for (const word of words.sort((left, right) => left.top - right.top || left.left - right.left)) {
    const centerY = word.top + word.height / 2;
    const row = rows.find((candidate) => (
      Math.abs(candidate.centerY - centerY) <= Math.max(5, Math.min(candidate.height, word.height) * 0.5)
    ));
    if (row) {
      row.words.push(word);
      row.centerY = (row.centerY + centerY) / 2;
      row.height = Math.max(row.height, word.height);
    } else {
      rows.push({ centerY, height: word.height, words: [word] });
    }
  }
  return rows
    .sort((left, right) => left.centerY - right.centerY)
    .map((row) => {
      let previousRight = 0;
      let previousHeight = 0;
      return row.words.sort((left, right) => left.left - right.left).map((word, index) => {
        const gap = word.left - previousRight;
        const separator = index === 0 ? '' : gap > Math.max(18, Math.min(60, Math.max(previousHeight, word.height) * 1.5)) ? '\t' : ' ';
        previousRight = word.left + word.width;
        previousHeight = word.height;
        return `${separator}${word.text}`;
      }).join('');
    })
    .filter(Boolean)
    .join('\n');
};

export const identifyTimetableDocument = (file: File): SupportedTimetableDocument | null => {
  const extension = file.name.toLowerCase().split('.').pop() || '';
  if (extension === 'doc') return { kind: 'doc', contentType: DOC_TYPE };
  if (extension === 'docx') return { kind: 'docx', contentType: DOCX_TYPE };
  if (extension === 'pdf') return { kind: 'pdf', contentType: 'application/pdf' };
  const imageTypes: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  };
  if (imageTypes[extension]) return { kind: 'image', contentType: imageTypes[extension] };
  return null;
};

const createOcrWorker = async (file: File, pageNumber?: number): Promise<TimetableOcrWorker> => {
  try {
    const tesseract = await import('tesseract.js');
    const worker = await tesseract.createWorker('eng');
    await worker.setParameters({
      preserve_interword_spaces: '1',
      tessedit_pageseg_mode: tesseract.PSM.SINGLE_BLOCK,
    });
    return worker;
  } catch (error) {
    console.error('[exam-timetable] OCR worker initialization failed', {
      operation: 'initialize_timetable_ocr',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'unknown',
      pageNumber,
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
    });
    throw new Error('OCR_INITIALIZATION_FAILED');
  }
};

const terminateOcrWorker = async (worker: TimetableOcrWorker, file: File) => {
  try {
    await worker.terminate();
  } catch (error) {
    console.error('[exam-timetable] OCR worker cleanup failed', {
      operation: 'terminate_timetable_ocr',
      fileName: file.name,
      fileSize: file.size,
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
    });
  }
};

const recognizeImage = async (
  image: File | HTMLCanvasElement,
  worker: TimetableOcrWorker,
  file: File,
  pageNumber?: number,
): Promise<string> => {
  let imageUrl: string | null = null;
  try {
    let source: HTMLCanvasElement | HTMLImageElement = image as HTMLCanvasElement;
    if (image instanceof File) {
      imageUrl = URL.createObjectURL(image);
      source = new Image();
      source.src = imageUrl;
      await source.decode();
    }
    const result = await worker.recognize(source, {}, { text: true, tsv: true });
    const text = result.data.text.trim();
    const tableLayout = formatOcrTableLayout(result.data.tsv);
    return [
      text ? `OCR text:\n${text}` : '',
      tableLayout ? `OCR table layout (tabs separate aligned columns):\n${tableLayout}` : '',
    ].filter(Boolean).join('\n\n');
  } catch (error) {
    console.error('[exam-timetable] OCR recognition failed', {
      operation: 'recognize_timetable_image',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'unknown',
      pageNumber,
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
    });
    throw new Error('OCR_RECOGNITION_FAILED');
  } finally {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }
};

const verifyFileSignature = async (file: File, kind: SupportedTimetableDocument['kind']) => {
  if (!file.size) throw new Error('DOCUMENT_EMPTY');
  const expectedMimeType = identifyTimetableDocument(file)?.contentType;
  if (file.type && file.type !== 'application/octet-stream' && file.type !== expectedMimeType) {
    throw new Error('UNSUPPORTED_FILE_MIME');
  }
  const bytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const startsWith = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  let valid = false;
  if (kind === 'doc') {
    valid = startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
  } else if (kind === 'pdf') {
    const header = new TextDecoder().decode(bytes);
    valid = header.indexOf('%PDF-') >= 0 && header.indexOf('%PDF-') <= 1024;
  } else if (kind === 'docx') {
    valid = startsWith(0x50, 0x4b, 0x03, 0x04)
      || startsWith(0x50, 0x4b, 0x05, 0x06)
      || startsWith(0x50, 0x4b, 0x07, 0x08);
  } else if (kind === 'image') {
    const extension = file.name.toLowerCase().split('.').pop();
    if (extension === 'jpg' || extension === 'jpeg') valid = startsWith(0xff, 0xd8, 0xff);
    else if (extension === 'png') valid = startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    else if (extension === 'webp') {
      valid = new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF'
        && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP';
    }
  }
  if (!valid) {
    console.error('[exam-timetable] File extension and binary signature do not match.', {
      operation: 'verify_timetable_file_signature',
      fileName: file.name,
      fileSize: file.size,
      expectedMimeType: identifyTimetableDocument(file)?.contentType,
      declaredMimeType: file.type || 'unknown',
    });
    throw new Error('DOCUMENT_SIGNATURE_MISMATCH');
  }
  if (file.type && file.type !== 'application/octet-stream' && file.type !== identifyTimetableDocument(file)?.contentType) {
    console.warn('[exam-timetable] Declared MIME type differs from the verified file signature.', {
      operation: 'verify_timetable_file_mime_type',
      fileName: file.name,
      fileSize: file.size,
      expectedMimeType: identifyTimetableDocument(file)?.contentType,
      declaredMimeType: file.type,
    });
  }
};

export async function validateTimetableUploadFile(file: File): Promise<boolean> {
  if (!file.size || file.size > MAX_TIMETABLE_UPLOAD_SIZE) return false;
  const supported = identifyTimetableDocument(file);
  if (!supported || supported.kind === 'image') return false;
  try {
    await verifyFileSignature(file, supported.kind);
    return true;
  } catch {
    return false;
  }
}

const recognizeStandaloneImage = async (file: File) => {
  const worker = await createOcrWorker(file);
  try {
    return await recognizeImage(file, worker, file);
  } finally {
    await terminateOcrWorker(worker, file);
  }
};

const extractPdfText = async (file: File, requireTimetableSignals: boolean): Promise<string> => {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() });
  let pdfDocument;
  try {
    pdfDocument = await loadingTask.promise;
  } catch (error) {
    console.error('[exam-timetable] PDF open failed', {
      operation: 'open_pdf_for_timetable_extraction',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/pdf',
      error,
    });
    throw new Error('PDF_PARSE_FAILED');
  }
  const embeddedPageText: string[] = [];
  let ocrWorker: TimetableOcrWorker | null = null;
  let embeddedTextIncomplete = false;
  try {
    if (pdfDocument.numPages > MAX_PDF_PAGES) throw new Error('DOCUMENT_TOO_MANY_PAGES');
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      const page = await pdfDocument.getPage(pageNumber);
      let content: Awaited<ReturnType<typeof page.getTextContent>>;
      try {
        content = await page.getTextContent();
      } catch (error) {
        embeddedPageText.push('');
        embeddedTextIncomplete = true;
        console.warn('[exam-timetable] Embedded PDF text extraction failed; the page will be processed with OCR', {
          operation: 'extract_embedded_pdf_page_text',
          fileName: file.name,
          fileSize: file.size,
          pageNumber,
          error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
        });
        continue;
      }
      const positionedItems = content.items
        .filter((item): item is typeof item & { str: string; transform: number[] } => (
          'str' in item && 'transform' in item && typeof item.str === 'string'
        ))
        .map((item) => ({
          text: item.str.trim(),
          x: item.transform[4] || 0,
          y: item.transform[5] || 0,
        }))
        .filter((item) => item.text);
      const lines: Array<{ y: number; items: typeof positionedItems }> = [];
      for (const item of positionedItems.sort((left, right) => right.y - left.y || left.x - right.x)) {
        const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 3);
        if (line) line.items.push(item);
        else lines.push({ y: item.y, items: [item] });
      }
      const text = lines
        .sort((left, right) => right.y - left.y)
        .map((line) => {
          const items = line.items.sort((left, right) => left.x - right.x);
          let previousRight = items[0]?.x || 0;
          return items.map((item, index) => {
            const gap = item.x - previousRight;
            previousRight = item.x + item.text.length * 4;
            return `${index && gap > 28 ? '\t' : index ? ' ' : ''}${item.text}`;
          }).join('');
        })
        .filter(Boolean)
        .join('\n');
      const hasTimetableSignals = hasReadableExamRow(text);
      embeddedPageText.push(text);
      if (text.length < MIN_EMBEDDED_PAGE_TEXT_LENGTH || (requireTimetableSignals && !hasTimetableSignals)) {
        embeddedTextIncomplete = true;
        console.info('[exam-timetable] Embedded PDF text is incomplete; switching the document to page OCR', {
          operation: 'fallback_to_timetable_ocr',
          fileName: file.name,
          fileSize: file.size,
          pageNumber,
          pageCount: pdfDocument.numPages,
          embeddedTextLength: text.length,
          hasReadableExamRow: hasTimetableSignals,
        });
      }
    }

    if (!embeddedTextIncomplete && embeddedPageText.length === pdfDocument.numPages) {
      return embeddedPageText.join('\n').trim();
    }

    const ocrPages: string[] = [];
    ocrWorker = await createOcrWorker(file, 1);
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      const page = await pdfDocument.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 3 });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        const context = canvas.getContext('2d');
        if (!context) throw new Error('DOCUMENT_RENDER_FAILED');
        try {
          await page.render({ canvas, canvasContext: context, viewport }).promise;
        } catch (error) {
          console.error('[exam-timetable] PDF page conversion for OCR failed', {
            operation: 'render_pdf_page_for_ocr',
            fileName: file.name,
            fileSize: file.size,
            pageNumber,
            error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
          });
          throw new Error('DOCUMENT_RENDER_FAILED');
        }
        const recognizedText = await recognizeImage(canvas, ocrWorker, file, pageNumber);
        const combinedText = [embeddedPageText[pageNumber - 1], recognizedText].filter(Boolean).join('\n');
        if (combinedText) ocrPages.push(combinedText);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    const extractedText = ocrPages.join('\n').trim();
    if (!extractedText) throw new Error('OCR_NO_TEXT');
    return extractedText;
  } finally {
    try {
      if (ocrWorker) await terminateOcrWorker(ocrWorker, file);
    } finally {
      await loadingTask.destroy();
    }
  }
};

export async function extractTimetableDocumentText(
  file: File,
  options: { purpose?: 'timetable' | 'study-material' } = {},
): Promise<{ text: string; contentType: string }> {
  const supported = identifyTimetableDocument(file);
  if (!supported) throw new Error('UNSUPPORTED_FILE');
  try {
    let text: string;
    await verifyFileSignature(file, supported.kind);
    if (supported.kind === 'doc') throw new Error('DOC_SERVER_EXTRACTION_REQUIRED');
    if (supported.kind === 'docx') text = await extractTimetableTextFromDocx(file);
    else if (supported.kind === 'pdf') text = await extractPdfText(file, options.purpose !== 'study-material');
    else text = await recognizeStandaloneImage(file);
    if (!text.trim()) throw new Error(supported.kind === 'image' ? 'OCR_NO_TEXT' : 'DOCUMENT_EMPTY');
    return { text, contentType: supported.contentType };
  } catch (error) {
    if (error instanceof Error && [
      'UNSUPPORTED_FILE', 'DOCUMENT_EMPTY', 'DOCUMENT_TOO_MANY_PAGES', 'PDF_PARSE_FAILED',
      'DOCUMENT_RENDER_FAILED', 'DOCUMENT_SIGNATURE_MISMATCH', 'OCR_INITIALIZATION_FAILED',
      'OCR_RECOGNITION_FAILED', 'OCR_NO_TEXT', 'DOCX_CORRUPTED', 'DOCX_TOO_LARGE',
      'DOCX_UNSUPPORTED_COMPRESSION', 'DOCX_EMPTY',
    ].includes(error.message)) throw error;
    console.error('[exam-timetable] Document text extraction failed', {
      operation: 'extract_timetable_document_text',
      fileName: file.name,
      fileSize: file.size,
      mimeType: supported.contentType,
      error,
    });
    throw new Error('DOCUMENT_EXTRACTION_FAILED');
  }
}
