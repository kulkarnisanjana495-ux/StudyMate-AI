import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export type ExtractedPage = { page_number: number; text: string };
export type RenderedPdfPage = { page_number: number; page_numbers: number[]; mime_type: 'image/jpeg'; image_data: string };

export async function extractPdfPages(data: Uint8Array): Promise<{ pages: ExtractedPage[]; totalPages: number }> {
  const task = getDocument({ data: data.slice(), useSystemFonts: true, disableFontFace: true });
  const pdf = await task.promise;
  const totalPages = pdf.numPages;
  const pages: ExtractedPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const text = textContent.items.filter((item) => 'str' in item).map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ').trim();
      pages.push({ page_number: pageNumber, text });
      page.cleanup();
    }
  } finally { await task.destroy(); }
  return { pages, totalPages };
}

/** Render only the pages selected by RAG. The small, bounded JPEGs are sent to the vision-capable providers. */
export async function renderPdfPages(data: Uint8Array, requestedPages: number[] | ((pageCount: number) => number[]), maxPages = 12): Promise<RenderedPdfPage[]> {
  const task = getDocument({ data: data.slice(), useSystemFonts: true, disableFontFace: true });
  const pdf = await task.promise;
  const pages: RenderedPdfPage[] = [];
  try {
    const requested = typeof requestedPages === 'function' ? requestedPages(pdf.numPages) : requestedPages;
    const pageNumbers = Array.from(new Set(requested.filter((n) => Number.isInteger(n) && n > 0 && n <= pdf.numPages))).slice(0, Math.min(12, Math.max(0, maxPages)));
    const thumbnailSheet = pageNumbers.length > 3;
    for (let offset = 0; offset < pageNumbers.length; offset += thumbnailSheet ? 4 : 1) {
      const group = pageNumbers.slice(offset, offset + (thumbnailSheet ? 4 : 1));
      const sheet = thumbnailSheet ? createCanvas(940, 1260) : null;
      const sheetContext = sheet?.getContext('2d');
      if (sheet && sheetContext) { sheetContext.fillStyle = '#ffffff'; sheetContext.fillRect(0, 0, sheet.width, sheet.height); }
      for (let index = 0; index < group.length; index += 1) {
      const pageNumber = group[index];
      const page = await pdf.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: thumbnailSheet ? Math.min(0.55, 440 / baseViewport.width, 580 / baseViewport.height) : Math.min(1.5, 1400 / baseViewport.width, 1800 / baseViewport.height) });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const canvasContext = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      await page.render({ canvas, canvasContext, viewport } as unknown as Parameters<typeof page.render>[0]).promise;
      if (sheet && sheetContext) {
        const left = (index % 2) * 470 + Math.floor((470 - canvas.width) / 2);
        const top = Math.floor(index / 2) * 630;
        sheetContext.drawImage(canvas, left, top + 24);
        sheetContext.fillStyle = '#111827'; sheetContext.font = '18px sans-serif'; sheetContext.fillText(`PDF page ${pageNumber}`, (index % 2) * 470 + 12, top + 19);
      } else {
        pages.push({ page_number: pageNumber, page_numbers: [pageNumber], mime_type: 'image/jpeg', image_data: canvas.toBuffer('image/jpeg', 76).toString('base64') });
      }
      page.cleanup();
      }
      if (sheet) pages.push({ page_number: group[0], page_numbers: group, mime_type: 'image/jpeg', image_data: sheet.toBuffer('image/jpeg', 78).toString('base64') });
    }
  } finally { await task.destroy(); }
  return pages;
}

const CHUNK_LENGTH = 1200;
const CHUNK_OVERLAP = 160;
export function chunkPages(pages: ExtractedPage[], documentId: string, userId: string) {
  const chunks: Array<{ document_id: string; user_id: string; page_number: number; chunk_index: number; content: string }> = [];
  for (const page of pages) {
    let start = 0; let chunkIndex = 0;
    while (start < page.text.length) {
      let end = Math.min(start + CHUNK_LENGTH, page.text.length);
      if (end < page.text.length) { const boundary = page.text.lastIndexOf(' ', end); if (boundary > start + CHUNK_LENGTH / 2) end = boundary; }
      const content = page.text.slice(start, end).trim();
      if (content) chunks.push({ document_id: documentId, user_id: userId, page_number: page.page_number, chunk_index: chunkIndex++, content });
      if (end >= page.text.length) break;
      start = Math.max(start + 1, end - CHUNK_OVERLAP);
    }
  }
  return chunks;
}
