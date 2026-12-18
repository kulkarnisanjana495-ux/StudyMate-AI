import type * as PdfJsNamespace from 'pdfjs-dist';
import {
  clusterVisualBoundingBoxes,
  findCaptionForRegion,
  type RawVisualBox,
  type TutorVisualBoundingBox,
  type TutorVisualType,
} from '../../../supabase/functions/_shared/aiTutorVisuals';

export interface ExtractedPdfVisualBlob {
  page_number: number;
  visual_index: number;
  mime_type: 'image/png';
  blob: Blob;
  width: number;
  height: number;
  visual_type: TutorVisualType;
  caption: string;
  bbox: TutorVisualBoundingBox;
}

export interface PdfVisualExtractionResult {
  pageCount: number;
  scannedPages: number;
  visuals: ExtractedPdfVisualBlob[];
}

const MAX_SCAN_PAGES = 250;
const MAX_UPLOADED_VISUALS = 90;
const SCANNED_PAGE_TEXT_LIMIT = 25;

type Matrix6 = [number, number, number, number, number, number];

function multiplyMatrices(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function transformRect(
  viewportTransform: Matrix6,
  ctm: Matrix6,
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number; width: number; height: number } {
  const combined = multiplyMatrices(viewportTransform, ctm);
  const corners: Array<[number, number]> = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of corners) {
    const tx = combined[0] * px + combined[2] * py + combined[4];
    const ty = combined[1] * px + combined[3] * py + combined[5];
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function collectRawVisualBoxes(
  operatorList: { fnArray: number[]; argsArray: unknown[] },
  viewportTransform: Matrix6,
  OPS: typeof PdfJsNamespace.OPS,
): RawVisualBox[] {
  const boxes: RawVisualBox[] = [];
  const stack: Matrix6[] = [];
  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];

  for (let i = 0; i < operatorList.fnArray.length; i += 1) {
    const fn = operatorList.fnArray[i];
    const args = operatorList.argsArray[i] as unknown[];

    if (fn === OPS.save) {
      stack.push([...ctm] as Matrix6);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([...ctm] as Matrix6);
      if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
        ctm = multiplyMatrices(ctm, args[0].slice(0, 6) as Matrix6);
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiplyMatrices(ctm, args.slice(0, 6) as Matrix6);
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageXObjectRepeat ||
      fn === (OPS as Record<string, number>).paintJpegXObject
    ) {
      // PDF paints images into the unit square [0,0]..[1,1] transformed by CTM
      const rect = transformRect(viewportTransform, ctm, 0, 0, 1, 1);
      if (rect.width >= 16 && rect.height >= 16) {
        boxes.push({ ...rect, kind: 'image' });
      }
    } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
      const rect = transformRect(
        viewportTransform,
        ctm,
        Number(args[0]) || 0,
        Number(args[1]) || 0,
        Number(args[2]) || 0,
        Number(args[3]) || 0,
      );
      if (rect.width >= 4 || rect.height >= 4) {
        boxes.push({ ...rect, kind: 'vector' });
      }
    } else if (fn === OPS.constructPath && Array.isArray(args)) {
      // pdfjs-dist v4 provides [ops, coords, minMax] where coords may be an Array or TypedArray
      const minMax = args[2] as ArrayLike<number> | undefined;
      if (
        minMax &&
        minMax.length >= 4 &&
        [minMax[0], minMax[1], minMax[2], minMax[3]].every((v) => Number.isFinite(Number(v)))
      ) {
        const minX = Number(minMax[0]);
        const minY = Number(minMax[1]);
        const maxX = Number(minMax[2]);
        const maxY = Number(minMax[3]);
        const rect = transformRect(
          viewportTransform,
          ctm,
          minX,
          minY,
          Math.max(1, maxX - minX),
          Math.max(1, maxY - minY),
        );
        if (rect.width >= 4 || rect.height >= 4) {
          boxes.push({ ...rect, kind: 'vector' });
        }
      } else {
        const rawCoords = args[1];
        const coords: ArrayLike<number> | null =
          Array.isArray(rawCoords) || ArrayBuffer.isView(rawCoords)
            ? (rawCoords as ArrayLike<number>)
            : null;
        if (coords && coords.length >= 2) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (let c = 0; c + 1 < coords.length; c += 2) {
            const x = Number(coords[c]);
            const y = Number(coords[c + 1]);
            if (Number.isFinite(x) && Number.isFinite(y)) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
          if (Number.isFinite(minX) && Number.isFinite(minY)) {
            const rect = transformRect(
              viewportTransform,
              ctm,
              minX,
              minY,
              Math.max(1, maxX - minX),
              Math.max(1, maxY - minY),
            );
            if (rect.width >= 4 || rect.height >= 4) {
              boxes.push({ ...rect, kind: 'vector' });
            }
          }
        }
      }
    }
  }

  return boxes;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png', 0.92);
  });
}

function inferInitialVisualType(caption: string, hasRaster: boolean, isScannedPage: boolean): TutorVisualType {
  if (isScannedPage) return 'scanned_page';
  const lower = caption.toLowerCase();
  if (/\bflow\s*chart\b/.test(lower)) return 'flowchart';
  if (/\bcircuit|schematic|gate|amplifier|mux\b/.test(lower)) return 'circuit';
  if (/\barchitecture|block diagram|pipeline|system\b/.test(lower)) return 'architecture';
  if (/\bgraph|chart|plot|curve|histogram\b/.test(lower)) return 'chart';
  if (/\btable|truth table|matrix\b/.test(lower)) return 'table';
  return hasRaster ? 'diagram' : 'diagram';
}

export async function extractPdfVisualAssets(
  file: File,
  onProgress?: (status: string) => void,
): Promise<PdfVisualExtractionResult> {
  if (typeof document === 'undefined') {
    return { pageCount: 0, scannedPages: 0, visuals: [] };
  }

  let pdf: PdfJsNamespace.PDFDocumentProxy | null = null;
  try {
    const [pdfjsLib, workerModule] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    if (workerModule?.default) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;
    }

    const buffer = await file.arrayBuffer();
    pdf = await pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      isEvalSupported: false,
    }).promise;

    const totalPages = pdf.numPages;
    const scanLimit = Math.min(totalPages, MAX_SCAN_PAGES);
    const visuals: ExtractedPdfVisualBlob[] = [];
    let scannedPages = 0;

    for (let pageNumber = 1; pageNumber <= scanLimit; pageNumber += 1) {
      if (visuals.length >= MAX_UPLOADED_VISUALS) break;
      if (onProgress && (pageNumber === 1 || pageNumber % 5 === 0)) {
        onProgress(`Scanning page ${pageNumber} of ${totalPages} for text and diagrams...`);
      }

      const page = await pdf.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const [textContent, operatorList] = await Promise.all([
        page.getTextContent(),
        page.getOperatorList(),
      ]);

      const textItems = textContent.items
        .map((item) => {
          const typed = item as { str?: string; transform?: number[]; width?: number; height?: number };
          const text = typed.str || '';
          const transform = typed.transform || [1, 0, 0, 1, 0, 0];
          const [vx, vy] = baseViewport.convertToViewportPoint(transform[4], transform[5]);
          const height = Math.max(8, Math.abs(typed.height || transform[3] || 10));
          return {
            text,
            x: vx,
            y: vy - height,
            width: Math.max(4, typed.width || text.length * 4),
            height,
          };
        })
        .filter((item) => item.text.trim().length > 0);

      const fullTextChars = textItems.reduce((acc, item) => acc + item.text.replace(/\s+/g, '').length, 0);
      const viewportTransform = baseViewport.transform as Matrix6;
      const rawBoxes = collectRawVisualBoxes(operatorList, viewportTransform, pdfjsLib.OPS);
      const clustered = clusterVisualBoundingBoxes(rawBoxes, baseViewport.width, baseViewport.height);

      const pageArea = Math.max(1, baseViewport.width * baseViewport.height);
      const hasLargeRasterRegion = clustered.some(
        (region) => region.hasRasterImage && (region.width * region.height) / pageArea >= 0.35,
      );
      const isScannedPage =
        (fullTextChars < SCANNED_PAGE_TEXT_LIMIT && (rawBoxes.length > 0 || clustered.length > 0)) ||
        (fullTextChars < 90 && hasLargeRasterRegion);
      if (isScannedPage) scannedPages += 1;

      const regionsToCapture = isScannedPage
        ? [{
            x: 0,
            y: 0,
            width: baseViewport.width,
            height: baseViewport.height,
            hasRasterImage: true,
            primitiveCount: 1,
          }]
        : clustered;

      if (regionsToCapture.length === 0) continue;

      const renderScale = Math.min(2, Math.max(1.35, 1320 / Math.max(1, baseViewport.width)));
      const renderViewport = page.getViewport({ scale: renderScale });
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = Math.max(1, Math.round(renderViewport.width));
      pageCanvas.height = Math.max(1, Math.round(renderViewport.height));
      const ctx = pageCanvas.getContext('2d', { alpha: false });
      if (!ctx) continue;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);

      await page.render({
        canvasContext: ctx,
        viewport: renderViewport,
      }).promise;

      let pageVisualIndex = 0;
      for (const region of regionsToCapture) {
        if (visuals.length >= MAX_UPLOADED_VISUALS) break;

        const padX = isScannedPage ? 0 : 18;
        const padTop = isScannedPage ? 0 : 16;
        const padBottom = isScannedPage ? 0 : 28; // extra space for figure captions below diagram

        const sx = Math.max(0, Math.floor((region.x - padX) * renderScale));
        const sy = Math.max(0, Math.floor((region.y - padTop) * renderScale));
        const ex = Math.min(pageCanvas.width, Math.ceil((region.x + region.width + padX) * renderScale));
        const ey = Math.min(pageCanvas.height, Math.ceil((region.y + region.height + padBottom) * renderScale));
        const cropWidth = ex - sx;
        const cropHeight = ey - sy;
        if (cropWidth < 64 || cropHeight < 64) continue;

        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = cropWidth;
        cropCanvas.height = cropHeight;
        const cropCtx = cropCanvas.getContext('2d', { alpha: false });
        if (!cropCtx) continue;

        cropCtx.fillStyle = '#ffffff';
        cropCtx.fillRect(0, 0, cropWidth, cropHeight);
        cropCtx.drawImage(pageCanvas, sx, sy, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);

        const blob = await canvasToPngBlob(cropCanvas);
        cropCanvas.width = 0;
        cropCanvas.height = 0;
        if (!blob || blob.size < 256) continue;

        pageVisualIndex += 1;
        const caption = isScannedPage
          ? `Scanned Page ${pageNumber}`
          : findCaptionForRegion(textItems, region, baseViewport.height);

        visuals.push({
          page_number: pageNumber,
          visual_index: pageVisualIndex,
          mime_type: 'image/png',
          blob,
          width: cropWidth,
          height: cropHeight,
          visual_type: inferInitialVisualType(caption, region.hasRasterImage, isScannedPage),
          caption,
          bbox: {
            x: Number((region.x / baseViewport.width).toFixed(4)),
            y: Number((region.y / baseViewport.height).toFixed(4)),
            width: Number((region.width / baseViewport.width).toFixed(4)),
            height: Number((region.height / baseViewport.height).toFixed(4)),
          },
        });
      }

      pageCanvas.width = 0;
      pageCanvas.height = 0;
    }

    return { pageCount: totalPages, scannedPages, visuals };
  } catch (error) {
    console.warn('Browser PDF visual extraction fell back to server processing:', error);
    return { pageCount: 0, scannedPages: 0, visuals: [] };
  } finally {
    await pdf?.destroy().catch(() => undefined);
  }
}

export async function extractPdfVisualAssetsFromBuffer(
  buffer: ArrayBuffer | Uint8Array,
  onProgress?: (status: string) => void,
): Promise<PdfVisualExtractionResult> {
  if (typeof File !== 'undefined') {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    const virtualFile = new File([copy.buffer], 'document.pdf', { type: 'application/pdf' });
    return extractPdfVisualAssets(virtualFile, onProgress);
  }
  return { pageCount: 0, scannedPages: 0, visuals: [] };
}
