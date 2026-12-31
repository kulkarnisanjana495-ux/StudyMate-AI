import { createCanvas } from '@napi-rs/canvas';
import {analyzeFigurePage,type FigurePage} from './figureRegions.ts';
import {readLayouts,analysisScale} from './figureLayout.ts';
// Node PDF.js reads the registered WorkerMessageHandler before trying its
// relative dynamic import, which a serverless file tracer can miss.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export type ExtractedPage = { page_number: number; text: string };
export type RenderedPdfPage = { page_number: number; page_numbers: number[]; mime_type: 'image/jpeg'; image_data: string };

export async function extractPdfPages(data: Uint8Array): Promise<{ pages: ExtractedPage[]; totalPages: number }> {
  const task = getDocument({ data: new Uint8Array(data), useSystemFonts: true, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const totalPages = pdf.numPages;
    const pages: ExtractedPage[] = [];
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const items = textContent.items.filter(item => 'str' in item);
      const mid = page.getViewport({scale:1}).width / 2;
      const left = items.filter(i=>i.transform[4]+i.width < mid-3);
      const right = items.filter(i=>i.transform[4]>mid+3);
      const columns = left.length>=6 && right.length>=6 && left.length+right.length===items.length;
      const ordered = columns ? [...left,...right] : items;
      const text = ordered.map((item,index)=>{
        const prev = ordered[index-1];
        const newline = prev && (prev.hasEOL || Math.abs(prev.transform[5]-item.transform[5])>Math.max(3,item.height*.65));
        const gap = prev && item.transform[4]-prev.transform[4]-prev.width;
        return (newline ? '\n' : gap>15 ? '\t' : gap>1 ? ' ' : '') + item.str;
      }).join('').replaceAll('\0', '').normalize('NFC').replace(/(\p{Ll})-\s*\n\s*(?=\p{Ll})/gu,'$1').trim();
      pages.push({ page_number: pageNumber, text });
      page.cleanup();
    }
    return { pages, totalPages };
  } finally { await task.destroy(); }
}

/** Render only the pages selected by RAG. The small, bounded JPEGs are sent to the vision-capable providers. */
// Sparse, single-figure pages can be safely cropped to all visible ink.
// Keep dense pages intact when a predicted region is too small to verify.
export function verifiedCrop(predicted:string|undefined, ink:string|undefined, sparse:boolean) {
  if(sparse && ink) {
    const [l,t,r,b]=ink.split(',').map(Number);
    if(r-l>=120 && b-t>=120) return ink;
  }
  if(!predicted) return null;
  const [l,t,r,b]=predicted.split(',').map(Number);
  if(r-l<100 || b-t<80) return null;
  return [Math.max(0,l-15),Math.max(0,t-15),Math.min(1000,r+15),Math.min(1000,b+15)].join(',');
}

export async function renderPdfPages(data: Uint8Array, requestedPages: number[] | ((pageCount: number) => number[]), maxPages = 12, inkBounds?:Map<number,string>,layouts?:Map<number,FigurePage>): Promise<RenderedPdfPage[]> {
  const task = getDocument({ data: new Uint8Array(data), useSystemFonts: true, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const pages: RenderedPdfPage[] = [];
    const requested = typeof requestedPages === 'function' ? requestedPages(pdf.numPages) : requestedPages;
    const pageNumbers = Array.from(new Set(requested.filter((n) => Number.isInteger(n) && n > 0 && n <= pdf.numPages))).slice(0, Math.min(12, Math.max(0, maxPages)));
    const rowMap=layouts?await readLayouts(pdf,pageNumbers):undefined;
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
      const viewport = page.getViewport({ scale: layouts ? analysisScale(baseViewport) : thumbnailSheet ? Math.min(1.5, 440 / baseViewport.width, 580 / baseViewport.height) : Math.min(1.5, 1400 / baseViewport.width, 1800 / baseViewport.height) });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const canvasContext = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      await page.render({ canvas, canvasContext, viewport } as unknown as Parameters<typeof page.render>[0]).promise;
      if(layouts){
        const lines=rowMap?.get(pageNumber)??[];
        const {width,height}=canvas;
        layouts.set(pageNumber,analyzeFigurePage(canvas.getContext('2d').getImageData(0,0,width,height).data,width,height,lines));
      }
      if(inkBounds) {
        const {width:w,height:h}=canvas;
        const pixels=canvas.getContext('2d').getImageData(0,0,w,h).data;
        let l=w,t=h,r=-1,b=-1;
        for(let y=0;y<h;y++) for(let x=0;x<w;x++){
          const i=4*(y*w+x);
          if(pixels[i+3]<40 || Math.min(pixels[i],pixels[i+1],pixels[i+2])>220) continue;
          l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
        }
        if(r>=0) inkBounds.set(pageNumber,[l/w*1000-20,t/h*1000-20,(r+1)/w*1000+20,(b+1)/h*1000+20]
          .map(n=>Math.min(1000,Math.max(0,Math.round(n)))).join(','));
      }
      if (sheet && sheetContext) {
        const fit=Math.min(440/canvas.width,580/canvas.height);
        const left = (index % 2) * 470 + (470 - canvas.width*fit)/2;
        const top = Math.floor(index / 2) * 630;
        sheetContext.drawImage(canvas,left,top+24,canvas.width*fit,canvas.height*fit);
        sheetContext.fillStyle = '#111827'; sheetContext.font = '18px sans-serif'; sheetContext.fillText(`PDF page ${pageNumber}`, (index % 2) * 470 + 12, top + 19);
      } else {
        pages.push({ page_number: pageNumber, page_numbers: [pageNumber], mime_type: 'image/jpeg', image_data: canvas.toBuffer('image/jpeg', 76).toString('base64') });
      }
      page.cleanup();
      }
      if (sheet) pages.push({ page_number: group[0], page_numbers: group, mime_type: 'image/jpeg', image_data: sheet.toBuffer('image/jpeg', 78).toString('base64') });
    }
    return pages;
  } finally { await task.destroy(); }
}

const CHUNK_LENGTH = 1200;
const CHUNK_OVERLAP = 160;
export function chunkPages(pages: ExtractedPage[], documentId: string, userId: string) {
  const chunks: Array<{ document_id: string; user_id: string; page_number: number; chunk_index: number; content: string }> = [];
  for (const page of pages) {
    let start = 0; let chunkIndex = 0;
    while (start < page.text.length) {
      let end = Math.min(start + CHUNK_LENGTH, page.text.length);
      if (end < page.text.length) { const line = page.text.lastIndexOf('\n', end); const boundary = line > start + CHUNK_LENGTH / 2 ? line : page.text.lastIndexOf(' ', end); if (boundary > start + CHUNK_LENGTH / 2) end = boundary; }
      if (end < page.text.length && /[\uD800-\uDBFF]/.test(page.text[end-1])) end--;
      const content = page.text.slice(start, end).trim();
      if (content) chunks.push({ document_id: documentId, user_id: userId, page_number: page.page_number, chunk_index: chunkIndex++, content });
      if (end >= page.text.length) break;
      start = Math.max(start + 1, end - CHUNK_OVERLAP);
      if (/[\uDC00-\uDFFF]/.test(page.text[start])) start++;
    }
  }
  return chunks;
}
