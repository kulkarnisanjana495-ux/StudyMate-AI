export interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

export interface StructuredTutorChunk {
  chunk_index: number;
  page_number: number;
  page_end: number;
  heading: string;
  content: string;
}

const DEFAULT_TARGET_CHUNK_CHARS = 1150;
const DEFAULT_MAX_CHUNK_CHARS = 1650;
const DEFAULT_OVERLAP_CHARS = 220;

function normalizeUnicodeLigatures(text: string): string {
  return text
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
}

/**
 * Reconstructs lines and paragraph breaks from pdf.js text items while repairing
 * end-of-line hyphenation splits (e.g. "iso-\nkinetic" -> "isokinetic").
 */
export function extractStructuredPageTextFromPdfItems(items: PdfTextItemLike[]): string {
  if (!Array.isArray(items) || items.length === 0) return '';

  type PositionedItem = {
    text: string;
    x: number;
    y: number;
    height: number;
    width: number;
    hasEOL: boolean;
  };

  const positioned: PositionedItem[] = [];
  for (const raw of items) {
    const str = normalizeUnicodeLigatures(typeof raw?.str === 'string' ? raw.str : '');
    if (!str) continue;
    const transform = Array.isArray(raw.transform) && raw.transform.length >= 6
      ? raw.transform
      : [1, 0, 0, 1, 0, 0];
    const height = Math.max(6, Math.abs(Number(raw.height) || Number(transform[3]) || Number(transform[0]) || 10));
    const x = Number.isFinite(Number(transform[4])) ? Number(transform[4]) : 0;
    const y = Number.isFinite(Number(transform[5])) ? Number(transform[5]) : 0;
    const width = Number.isFinite(Number(raw.width)) ? Math.max(0, Number(raw.width)) : str.length * (height * 0.45);
    positioned.push({
      text: str,
      x,
      y,
      height,
      width,
      hasEOL: Boolean(raw.hasEOL),
    });
  }

  if (positioned.length === 0) return '';

  const lines: Array<{ text: string; y: number; height: number }> = [];
  let currentParts: string[] = [];
  let currentY = positioned[0].y;
  let currentHeight = positioned[0].height;
  let prevEndX = positioned[0].x;
  let hasCoords = positioned.some((item) => item.x !== 0 || item.y !== 0);

  const flushLine = () => {
    const joined = currentParts.join('').replace(/[ \t]+/g, ' ').trim();
    if (joined) {
      lines.push({ text: joined, y: currentY, height: currentHeight });
    }
    currentParts = [];
  };

  for (let i = 0; i < positioned.length; i += 1) {
    const item = positioned[i];
    const trimmed = item.text;
    if (i > 0) {
      const yDelta = hasCoords ? Math.abs(item.y - currentY) : 0;
      const lineThreshold = Math.max(3, Math.min(currentHeight, item.height) * 0.55);
      const lineChanged = hasCoords
        ? yDelta > lineThreshold
        : positioned[i - 1].hasEOL;

      if (lineChanged) {
        flushLine();
        currentY = item.y;
        currentHeight = item.height;
        prevEndX = item.x;
      } else if (hasCoords) {
        const gap = item.x - prevEndX;
        const spaceThreshold = Math.max(0.45, item.height * 0.07);
        const lastPart = currentParts[currentParts.length - 1] || '';
        const prevChar = lastPart.slice(-1);
        const nextChar = trimmed.charAt(0);
        const suppressPunctuationSpace = /^[,.;:!?)\]}%]$/.test(nextChar) || /^[([{\/]$/.test(prevChar);
        if (gap > spaceThreshold && lastPart && !/\s$/.test(lastPart) && !/^\s/.test(trimmed) && !suppressPunctuationSpace) {
          currentParts.push(' ');
        }
      } else {
        const lastPart = currentParts[currentParts.length - 1] || '';
        if (lastPart && !/\s$/.test(lastPart) && !/^\s/.test(trimmed)) {
          currentParts.push(' ');
        }
      }
    }

    currentParts.push(trimmed);
    prevEndX = item.x + item.width;
    if (!hasCoords && item.hasEOL) {
      flushLine();
    }
  }
  flushLine();

  if (lines.length === 0) return '';

  // Estimate normal line spacing to preserve paragraph breaks
  const deltas: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const dy = Math.abs(lines[i - 1].y - lines[i].y);
    if (dy > 2 && dy < lines[i].height * 4) deltas.push(dy);
  }
  deltas.sort((a, b) => a - b);
  const medianDelta = deltas.length ? deltas[Math.floor(deltas.length / 2)] : Math.max(12, lines[0].height * 1.25);

  let output = lines[0].text;
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1];
    const curr = lines[i];
    const dy = hasCoords ? Math.abs(prev.y - curr.y) : medianDelta;
    const isParagraphGap = hasCoords && dy > Math.max(medianDelta * 1.45, Math.max(prev.height, curr.height) * 1.65);

    // Repair word hyphenation across soft line breaks
    if (!isParagraphGap && /[A-Za-z]{2,}-$/.test(output) && /^[a-z]{2,}/.test(curr.text)) {
      output = output.slice(0, -1) + curr.text;
    } else if (isParagraphGap) {
      output += `\n\n${curr.text}`;
    } else {
      output += `\n${curr.text}`;
    }
  }

  return cleanPdfPageText(output);
}

/**
 * Cleans extracted PDF page text while preserving paragraph breaks, headings,
 * bullet lists, and inline hyphen-repaired terms.
 */
export function cleanPdfPageText(raw: string): string {
  return normalizeUnicodeLigatures(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/([A-Za-z]{2,})-\s*\n([a-z]{2,})/g, '$1$2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function detectHeadingLine(rawLine: string): string | null {
  const line = rawLine.trim().replace(/^#{1,6}\s+/, '').trim();
  if (!line || line.length < 3 || line.length > 105) return null;
  if (/^\[(?:DIAGRAM|FLOWCHART|CIRCUIT|ARCHITECTURE|CHART|TABLE|ILLUSTRATION|EQUATION|SCANNED_PAGE)\b/i.test(line)) {
    return line;
  }
  if (/^[-*•]\s+/.test(line)) return null;
  if (/[.=<>]$/.test(line) && !/^(?:chapter|unit|section|part|fig(?:ure)?|table)\b/i.test(line)) return null;

  // Numbered / chapter / unit headings
  if (/^(?:(?:chapter|unit|module|section|part)\s+[0-9ivxlcdm]+(?:\.\d+)*|\d+(?:\.\d+){1,3})\s*[:.-]?\s+\S+/i.test(line)) {
    return line;
  }

  // Inline bold markdown heading
  const boldMatch = line.match(/^\*\*([^*]{3,90})\*\*:?$/);
  if (boldMatch) return boldMatch[1].trim();

  // ALL CAPS heading or concise Title Case heading (2-10 words)
  const words = line.split(/\s+/);
  if (words.length >= 1 && words.length <= 10) {
    const letters = line.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 4 && line === line.toUpperCase() && /[A-Z]/.test(line)) {
      return line;
    }
    const capitalizedWords = words.filter((w) => /^[A-Z0-9]/.test(w)).length;
    if (words.length >= 2 && words.length <= 9 && capitalizedWords >= Math.ceil(words.length * 0.7) && !/[;!?]$/.test(line)) {
      return line;
    }
  }

  return null;
}

function splitPageIntoLogicalBlocks(content: string): Array<{ heading: string | null; text: string }> {
  const cleaned = cleanPdfPageText(content);
  if (!cleaned) return [];

  // Split by paragraph gaps or explicit heading lines inside single-newline blocks
  const rawParagraphs = cleaned.split(/\n{2,}/);
  const blocks: Array<{ heading: string | null; text: string }> = [];

  for (const para of rawParagraphs) {
    const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    let currentLines: string[] = [];
    let currentHeading: string | null = null;

    for (const line of lines) {
      const heading = detectHeadingLine(line);
      if (heading && currentLines.length > 0) {
        blocks.push({ heading: currentHeading, text: currentLines.join('\n') });
        currentLines = [line];
        currentHeading = heading;
      } else if (heading && currentLines.length === 0) {
        currentHeading = heading;
        currentLines.push(line);
      } else {
        currentLines.push(line);
      }
    }

    if (currentLines.length > 0) {
      blocks.push({ heading: currentHeading, text: currentLines.join('\n') });
    }
  }

  return blocks;
}

function splitLongBlock(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentences = text.match(/[^.!?\n]+(?:[.!?]+|\n|$)/g) || [text];
  const pieces: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    const next = current ? `${current} ${sentence.trim()}`.trim() : sentence.trim();
    if (next.length <= maxChars) {
      current = next;
    } else {
      if (current) pieces.push(current);
      if (sentence.trim().length > maxChars) {
        // Hard word-boundary split fallback
        let start = 0;
        const clean = sentence.trim();
        while (start < clean.length) {
          let end = Math.min(start + maxChars, clean.length);
          if (end < clean.length) {
            const space = clean.lastIndexOf(' ', end);
            if (space > start + maxChars * 0.6) end = space;
          }
          const slice = clean.slice(start, end).trim();
          if (slice) pieces.push(slice);
          if (end >= clean.length) break;
          start = Math.max(start + 1, end - 140);
        }
        current = '';
      } else {
        current = sentence.trim();
      }
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

function trailingOverlapText(text: string, overlapChars: number): string {
  if (text.length <= overlapChars) return text;
  const window = text.slice(-overlapChars * 1.4);
  const sentenceBreak = window.search(/[.!?]\s+/);
  if (sentenceBreak >= 0 && window.length - sentenceBreak - 2 >= 60) {
    return window.slice(sentenceBreak + 2).trim();
  }
  const spaceIdx = text.indexOf(' ', Math.max(0, text.length - overlapChars));
  return (spaceIdx >= 0 ? text.slice(spaceIdx + 1) : text.slice(-overlapChars)).trim();
}

/**
 * Converts extracted pages into structure-aware overlapping chunks that preserve
 * section headings, paragraph boundaries, definitions, and exact PDF page numbers.
 */
export function buildStructuredDocumentChunks(
  pages: Array<{ page_number: number; content: string }>,
  options?: {
    targetChunkChars?: number;
    maxChunkChars?: number;
    overlapChars?: number;
  },
): StructuredTutorChunk[] {
  const targetChars = options?.targetChunkChars ?? DEFAULT_TARGET_CHUNK_CHARS;
  const maxChars = options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const overlapChars = options?.overlapChars ?? DEFAULT_OVERLAP_CHARS;

  const sortedPages = [...pages]
    .filter((p) => Number.isInteger(p.page_number) && p.page_number > 0 && typeof p.content === 'string' && p.content.trim())
    .sort((a, b) => a.page_number - b.page_number);

  if (sortedPages.length === 0) return [];

  type AnnotatedBlock = {
    page_number: number;
    heading: string;
    isNewHeading: boolean;
    text: string;
  };

  const annotatedBlocks: AnnotatedBlock[] = [];
  let activeHeading = '';

  for (const page of sortedPages) {
    const blocks = splitPageIntoLogicalBlocks(page.content);
    for (const block of blocks) {
      let blockHeading = activeHeading;
      let isNewHeading = false;
      if (block.heading) {
        blockHeading = block.heading;
        isNewHeading = true;
        activeHeading = block.heading;
      }

      for (const piece of splitLongBlock(block.text, maxChars)) {
        annotatedBlocks.push({
          page_number: page.page_number,
          heading: blockHeading,
          isNewHeading,
          text: piece,
        });
        isNewHeading = false;
      }
    }
  }

  if (annotatedBlocks.length === 0) return [];

  const chunks: StructuredTutorChunk[] = [];
  let bufferParts: string[] = [];
  let bufferLength = 0;
  let startPage = annotatedBlocks[0].page_number;
  let endPage = annotatedBlocks[0].page_number;
  let chunkHeading = annotatedBlocks[0].heading;

  const flushChunk = (carryOverlap: boolean) => {
    const body = bufferParts.join('\n\n').trim();
    if (!body) return;
    chunks.push({
      chunk_index: chunks.length,
      page_number: startPage,
      page_end: Math.max(startPage, endPage),
      heading: chunkHeading,
      content: body,
    });
    if (carryOverlap && overlapChars > 0) {
      const overlap = trailingOverlapText(body, overlapChars);
      bufferParts = overlap ? [overlap] : [];
      bufferLength = overlap.length;
      startPage = endPage;
    } else {
      bufferParts = [];
      bufferLength = 0;
    }
  };

  for (let i = 0; i < annotatedBlocks.length; i += 1) {
    const block = annotatedBlocks[i];
    const isShortHeadingLead = block.isNewHeading && block.text.length < 180;
    const candidateLen = bufferLength + (bufferParts.length ? 2 : 0) + block.text.length;
    const prevBufferText = bufferParts.length ? bufferParts[bufferParts.length - 1].trim() : '';
    const prevEndsSentence = /[.!?:]$/.test(prevBufferText);
    const crossedPageBoundary =
      bufferParts.length > 0 &&
      block.page_number > endPage &&
      prevEndsSentence &&
      (bufferLength >= 420 || !chunkHeading || block.heading !== chunkHeading);

    // Keep each headed section and each complete page segment cleanly separated so citations stay exact
    if (bufferParts.length > 0 && (block.isNewHeading || crossedPageBoundary)) {
      flushChunk(false);
      startPage = block.page_number;
      endPage = block.page_number;
      chunkHeading = block.heading;
    } else if (bufferParts.length > 0 && candidateLen > maxChars) {
      flushChunk(true);
      if (bufferParts.length === 0) {
        startPage = block.page_number;
      }
      endPage = block.page_number;
      chunkHeading = block.heading || chunkHeading;
    }

    if (bufferParts.length === 0) {
      startPage = block.page_number;
      endPage = block.page_number;
      chunkHeading = block.heading;
    } else {
      endPage = Math.max(endPage, block.page_number);
      if (!chunkHeading && block.heading) chunkHeading = block.heading;
    }

    bufferParts.push(block.text);
    bufferLength = bufferParts.join('\n\n').length;

    // Never split a standalone short heading away from its immediate explanation paragraph
    if (!isShortHeadingLead && bufferLength >= targetChars && i + 1 < annotatedBlocks.length) {
      const nextBlock = annotatedBlocks[i + 1];
      if (!nextBlock.isNewHeading && bufferLength + nextBlock.text.length + 2 > maxChars) {
        flushChunk(true);
      }
    }
  }

  flushChunk(false);
  return chunks;
}
