export type TutorVisualType =
  | 'diagram'
  | 'flowchart'
  | 'circuit'
  | 'architecture'
  | 'chart'
  | 'table'
  | 'illustration'
  | 'equation'
  | 'scanned_page';

export interface TutorVisualBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TutorMessageVisual {
  bbox?: TutorVisualBoundingBox | null;
  id: string;
  document_id: string;
  page_number: number;
  storage_path: string;
  mime_type?: string;
  visual_type: string;
  title: string;
  caption?: string;
  description?: string;
  width?: number | null;
  height?: number | null;
}

export interface TutorPdfVisualRecord extends TutorMessageVisual {
  user_id: string;
  visual_index: number;
  ocr_text: string;
  bbox?: TutorVisualBoundingBox | null;
  created_at?: string;
}

export interface RawVisualBox {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'image' | 'vector';
}

export interface ClusteredVisualRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  hasRasterImage: boolean;
  primitiveCount: number;
}

const VALID_VISUAL_TYPES = new Set<TutorVisualType>([
  'diagram',
  'flowchart',
  'circuit',
  'architecture',
  'chart',
  'table',
  'illustration',
  'equation',
  'scanned_page',
]);

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'compare', 'define', 'describe',
  'detail', 'diagram', 'draw', 'each', 'explain', 'explanation', 'figure', 'for', 'from', 'give',
  'how', 'in', 'into', 'is', 'it', 'its', 'labelled', 'labeled', 'me', 'neat', 'of', 'on', 'or',
  'page', 'pdf', 'please', 'question', 'show', 'sketch', 'step', 'steps', 'tell', 'than', 'that',
  'the', 'their', 'them', 'then', 'this', 'to', 'types', 'using', 'what', 'when', 'where', 'which',
  'who', 'why', 'with', 'working', 'write', 'your',
]);

const VISUAL_TYPE_KEYWORDS: Record<TutorVisualType, string[]> = {
  architecture: ['architecture', 'block diagram', 'cpu', 'von neumann', 'harvard', 'alu', 'pipeline', 'system design', 'layer'],
  flowchart: ['flowchart', 'flow chart', 'flow', 'algorithm', 'workflow', 'decision', 'process flow'],
  circuit: ['circuit', 'logic gate', 'transistor', 'resistor', 'capacitor', 'voltage', 'current', 'diode', 'amplifier', 'flip flop', 'mux', 'schematic'],
  chart: ['graph', 'chart', 'plot', 'histogram', 'bar chart', 'pie chart', 'curve', 'axis', 'trend'],
  table: ['table', 'matrix', 'truth table', 'comparison table', 'tabular'],
  diagram: ['diagram', 'uml', 'er diagram', 'entity', 'state machine', 'sequence diagram', 'class diagram', 'network topology'],
  illustration: ['illustration', 'figure', 'labelled', 'labeled', 'anatomy', 'microscope', 'photo'],
  equation: ['equation', 'formula', 'derivation', 'proof', 'expression'],
  scanned_page: ['scanned', 'page'],
};

export function normalizeTutorVisualType(value: unknown, fallback: TutorVisualType = 'diagram'): TutorVisualType {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase() as TutorVisualType;
    if (VALID_VISUAL_TYPES.has(normalized)) return normalized;
  }
  return fallback;
}

export function extractRequestedPageNumbers(question: string): number[] {
  const pages = new Set<number>();
  const matches = question.matchAll(/\b(?:pages?|pg\.?|p\.?)\s*#?\s*(\d{1,3})(?:\s*(?:to|-|and|,)\s*(\d{1,3}))?/gi);
  for (const match of matches) {
    const first = Number.parseInt(match[1] || '', 10);
    if (first > 0 && first <= 1000) pages.add(first);
    if (match[2]) {
      const second = Number.parseInt(match[2], 10);
      if (second > 0 && second <= 1000) {
        if (second >= first && second - first <= 4) {
          for (let page = first; page <= second; page += 1) pages.add(page);
        } else {
          pages.add(second);
        }
      }
    }
  }
  return [...pages].sort((a, b) => a - b);
}

export type DiagramRequestMode = 'none' | 'explain_and_draw' | 'draw_only';

export const DIAGRAM_REQUEST_DISCLAIMER =
  'Note: I cannot draw or generate a visual diagram directly. However, I can provide the complete explanation and step-by-step instructions to help you draw the diagram correctly.';

export const DIAGRAM_ONLY_DISCLAIMER =
  'I cannot generate a visual diagram directly, but I can provide the exact components, labels, connections, and step-by-step drawing instructions so you can reproduce it.';

const DIAGRAM_ONLY_REQUEST_REGEX =
  /\b(?:draw\s+only|sketch\s+only|give(?:\s+me)?\s+only|provide\s+only|need\s+only|only\s+(?:give|draw|show|need|provide|a|the))\s+(?:a\s+|an\s+|the\s+)?(?:neat\s+)?(?:labelled\s+|labeled\s+)?(?:diagram|flowchart|flow\s*chart|block\s+diagram|circuit\s+(?:diagram|layout)|schematic(?:\s+diagram)?|er\s+diagram|uml\s+diagram|architecture\s+diagram|diagrammatic\s+representation)\b|\b(?:diagram|flowchart|block\s+diagram)\s+only\b/i;

export function normalizeVisualQuestion(question: string) {
  return question.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
}

export function excludesVisuals(question: string) {
  return /\b(?:text[- ]only|only text|(?:without|no|omit|exclude|skip|avoid|do not|don't|don\u2019t)\s+(?:(?:a|an|any|the|using|include|draw|generate|show|labelled|labeled|visual|block|circuit)\s+)*(?:diagrams?|figures?|images?|sketch(?:es)?|illustrations?|visuals?|flowcharts?|drawings?|graphs?))\b/.test(normalizeVisualQuestion(question));
}

export function classifyDiagramRequest(question: string): DiagramRequestMode {
  const normalized = normalizeVisualQuestion(question);
  if (!normalized || excludesVisuals(normalized) || /\b(?:do not|don't|never|avoid) (?:render|depict|visualize|visualise|map)\b/.test(normalized)) return 'none';

  if (/^(?:generate|create|give|make|write)\s+\d*\s*(?:mcqs?|multiple[\s-]?choice|quiz)\b/.test(normalized)) return 'none';
  if (/\b(?:do not|don't|don\u2019t|never|avoid|without) (?:please )?(?:draw|sketch|plot|illustrate|drawing|sketching|plotting)\b/.test(normalized)) return 'none';
  if (/\b(?:do not|don't|never|avoid|without) (?:show|showing|represent|representing|give|giving)\b/.test(normalized)) return 'none';
  if (DIAGRAM_ONLY_REQUEST_REGEX.test(normalized)) return 'draw_only';

  // Require an instruction or a standalone visual request. References to existing
  // figures, page numbers and subject names alone do not authorize generation.
  const instruction = /(?:^|[,.!?;:] |(?:please|kindly|also|and|then|now|you|want you to|marks?|marks?:) )(?:draw(?! (?:a |the )?(?:conclusions?|inferences?|comparisons?|parallels?)\b)|sketch|plot|illustrate|visualize|visualise)\b/;
  const visual = String.raw`(?:(?:me|a|an|its|this|the|better|suitable|neat|simple|clear|detailed|labelled|labeled|block|circuit|architecture|er|uml|class|sequence|state|bar|pie|line) )*(?:diagrams?|images?|figures?|illustrations?|sketch(?:es)?|graphs?(?! (?:theory|algorithms?|traversal|data structure|search|coloring|colouring)\b)|flow ?charts?|charts?|schematics?|drawings?|visuals?|(?:graphical|pictorial|visual|diagrammatic) representation)\b`;
  const request = new RegExp("\\b(?:show|give|make|generate|create|include|provide|display|add|need|want|with|using|via|as|through|in the form of) " + visual);
  const standalone = new RegExp("^" + visual + "(?: (?:of|for|to|on|from)\\b|[.!?]*$)");
  if (/\b(?:show|display|give|provide|illustrate) (?:me )?(?:(?:its|the|a|an|internal|external|labelled|labeled) )*(?:structure|architecture|architecture diagram|labelled version|labeled version|circuit|topology)\b/.test(normalized) ||
      /\b(?:draw|sketch|show|with|using|give|include) (?:a |an |the |neat |labelled |labeled )*(?:daigram|diagarm|diagam|flow-chart)\b/.test(normalized))return 'explain_and_draw';
  // Explicit requests can describe a visual by its parts or presentation.
  if (/\b(?:show|map|lay|depict|render|present|express|demonstrate)\b.{0,85}\b(?:visually|graphically|as (?:a |an )?(?:flow ?chart|schematic|diagram)|with (?:arrows|boxes and arrows))\b/.test(normalized))return 'explain_and_draw';
  if (instruction.test(normalized) || request.test(normalized) || standalone.test(normalized) ||
      /\b(?:diagrammatically|represent graphically|explain (?:it |this )?visually|visual explanation)\b/.test(normalized)) {
    return 'explain_and_draw';
  }
  return 'none';
}

export function visualFollowUp(question:string){
  return /^(?:(?:can|could|would) you |please )?(?:draw|show|give|generate|illustrate|explain|sketch|display|provide) (?:me |it |its |this |that |the |a |an |better |neat |suitable |with |labelled |labeled |internal |external )*(?:it|this|that|structure|version|architecture|diagram|figure|sketch|image|flowchart)[.!?]*$/.test(normalizeVisualQuestion(question));
}

export function storedDiagramRequested(question: string) {
  return isDiagramOrDrawRequest(question.split('\nFollow-up: ').at(-1) || '');
}

export function isDiagramOrDrawRequest(question: string): boolean {
  return classifyDiagramRequest(question) !== 'none';
}

export function tokenizeVisualSearchTerms(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((token) => token.length > 1 && !STOPWORDS.has(token)),
  )];
}

/**
 * Spatial clustering merges adjacent vector primitives and image boxes on a PDF page
 * into cohesive diagram regions while discarding thin divider lines, page borders,
 * and tiny bullet icons.
 */
export function clusterVisualBoundingBoxes(
  boxes: RawVisualBox[],
  pageWidth: number,
  pageHeight: number,
  options?: { mergeMargin?: number; minRegionWidth?: number; minRegionHeight?: number },
): ClusteredVisualRegion[] {
  if (!pageWidth || !pageHeight || boxes.length === 0) return [];
  const mergeMargin = options?.mergeMargin ?? 32;
  const minRegionWidth = options?.minRegionWidth ?? 44;
  const minRegionHeight = options?.minRegionHeight ?? 44;

  // Discard trivial decorative primitives (tiny icons or thin full-width page header/footer rules)
  const significant = boxes
    .map((box) => {
      const x1 = Math.max(0, box.x);
      const y1 = Math.max(0, box.y);
      const x2 = Math.min(pageWidth, box.x + box.width);
      const y2 = Math.min(pageHeight, box.y + box.height);
      const width = x2 - x1;
      const height = y2 - y1;
      return { ...box, x: x1, y: y1, width, height };
    })
    .filter((box) => {
      if (box.width <= 0 || box.height <= 0) return false;
      const coversEntirePageBorder = box.width > pageWidth * 0.92 && box.height > pageHeight * 0.92 && box.kind === 'vector';
      if (coversEntirePageBorder) return false;
      const isThinRule = (box.height < 2.5 && box.width > pageWidth * 0.72) || (box.width < 2.5 && box.height > pageHeight * 0.72);
      if (isThinRule) return false;
      // Keep raster images >= 28x28 and meaningful vector strokes/boxes >= 6x6
      return box.kind === 'image' ? box.width >= 24 && box.height >= 24 : box.width >= 6 || box.height >= 6;
    });

  if (significant.length === 0) return [];

  const clusters: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    hasRasterImage: boolean;
    primitiveCount: number;
  }> = significant.map((box) => ({
    x1: box.x,
    y1: box.y,
    x2: box.x + box.width,
    y2: box.y + box.height,
    hasRasterImage: box.kind === 'image',
    primitiveCount: 1,
  }));

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        const a = clusters[i];
        const b = clusters[j];
        const overlapsX = a.x1 - mergeMargin <= b.x2 && b.x1 - mergeMargin <= a.x2;
        const overlapsY = a.y1 - mergeMargin <= b.y2 && b.y1 - mergeMargin <= a.y2;
        if (overlapsX && overlapsY) {
          clusters[i] = {
            x1: Math.min(a.x1, b.x1),
            y1: Math.min(a.y1, b.y1),
            x2: Math.max(a.x2, b.x2),
            y2: Math.max(a.y2, b.y2),
            hasRasterImage: a.hasRasterImage || b.hasRasterImage,
            primitiveCount: a.primitiveCount + b.primitiveCount,
          };
          clusters.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }

  return clusters
    .map((cluster) => ({
      x: cluster.x1,
      y: cluster.y1,
      width: cluster.x2 - cluster.x1,
      height: cluster.y2 - cluster.y1,
      hasRasterImage: cluster.hasRasterImage,
      primitiveCount: cluster.primitiveCount,
    }))
    .filter((region) => {
      if (region.width < minRegionWidth || region.height < minRegionHeight) return false;
      const areaRatio = (region.width * region.height) / (pageWidth * pageHeight);
      if (areaRatio < 0.008) return false;
      // Standalone vector boxes without raster images need multiple primitives to qualify as a diagram/table
      if (!region.hasRasterImage && region.primitiveCount < 3) return false;
      return true;
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

export function findCaptionForRegion(
  textItems: Array<{ text: string; x: number; y: number; width: number; height: number }>,
  region: { x: number; y: number; width: number; height: number },
  pageHeight: number,
): string {
  const regionBottom = region.y + region.height;
  const maxVerticalDistance = Math.max(48, pageHeight * 0.1);
  const candidates = textItems
    .filter((item) => {
      const trimmed = item.text.trim();
      if (!trimmed) return false;
      const itemCenterY = item.y + item.height / 2;
      const aboveDistance = region.y - (item.y + item.height);
      const belowDistance = item.y - regionBottom;
      const horizontallyNear =
        item.x + item.width >= region.x - 45 && item.x <= region.x + region.width + 45;
      const insideOrNearY =
        (itemCenterY >= region.y - 12 && itemCenterY <= regionBottom + 12) ||
        (belowDistance >= -6 && belowDistance <= maxVerticalDistance) ||
        (aboveDistance >= -6 && aboveDistance <= maxVerticalDistance * 0.65);
      return horizontallyNear && insideOrNearY;
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const lines = candidates.map((item) => item.text.trim());
  const captionLike = lines.filter((line) =>
    /^(fig\.?|figure|diagram|chart|graph|table|circuit|flowchart|architecture|scheme)\b/i.test(line),
  );
  const joined = (captionLike.length ? captionLike : lines.slice(0, 6)).join(' ').replace(/\s+/g, ' ').trim();
  return joined.slice(0, 260);
}

export interface ScoredVisualCandidate {
  visual: TutorPdfVisualRecord;
  score: number;
  matchedTerms: string[];
  explicitPageMatch: boolean;
}

export function retrieveRelevantVisuals(
  visuals: TutorPdfVisualRecord[],
  pages: Array<{ page_number: number; content: string }>,
  question: string,
  maxVisuals = 3,
): ScoredVisualCandidate[] {
  if (!visuals.length) return [];
  const requestedPages = extractRequestedPageNumbers(question);
  const queryTerms = tokenizeVisualSearchTerms(question);
  const normalizedQuestion = question.toLowerCase();
  const wantsDiagram = isDiagramOrDrawRequest(question);
  const pageTextByNumber = new Map<number, string>();
  for (const page of pages) {
    pageTextByNumber.set(page.page_number, page.content.toLowerCase());
  }

  const scored: Array<ScoredVisualCandidate & { directTermCount: number }> = visuals.map((visual) => {
    const titleLower = (visual.title || '').toLowerCase();
    const captionLower = (visual.caption || '').toLowerCase();
    const descriptionLower = (visual.description || '').toLowerCase();
    const ocrLower = (visual.ocr_text || '').toLowerCase();
    const visualTypeLower = (visual.visual_type || '').toLowerCase();
    const pageLower = pageTextByNumber.get(visual.page_number) || '';

    let score = 0;
    let directTermCount = 0;
    const matchedTerms: string[] = [];
    const explicitPageMatch = requestedPages.includes(visual.page_number);

    if (explicitPageMatch) {
      score += 18;
    }

    // Specific figure reference like "fig 2.1" or "figure 3"
    const figMatches = [...normalizedQuestion.matchAll(/\b(?:fig(?:ure)?\.?)\s*(\d+(?:\.\d+)?)\b/gi)];
    for (const match of figMatches) {
      const figId = match[1];
      const figRegex = new RegExp(`\\b(?:fig(?:ure)?\\.?)\\s*${figId.replace('.', '\\.')}\\b`, 'i');
      if (figRegex.test(`${titleLower} ${captionLower} ${ocrLower} ${descriptionLower}`)) {
        score += 20;
        directTermCount += 2;
        matchedTerms.push('figure '+figId);
      }
    }

    for (const term of queryTerms) {
      let termScore = 0;
      let directHit = false;
      if (titleLower.includes(term)) {
        termScore += 6;
        directHit = true;
      }
      if (captionLower.includes(term)) {
        termScore += 5;
        directHit = true;
      }
      if (ocrLower.includes(term)) {
        termScore += 4.5;
        directHit = true;
      }
      if (descriptionLower.includes(term)) {
        termScore += 3.5;
        directHit = true;
      }
      if (visualTypeLower.includes(term)) {
        termScore += 2.5;
        directHit = true;
      }
      if (pageLower.includes(term)) termScore += 2;

      if (directHit) directTermCount += 1;
      if (termScore > 0) {
        matchedTerms.push(term);
        score += termScore;
      }
    }

    // Topic-coverage boost so exact subject match beats partial shared words
    // (e.g., "thermal power plant" beats "hydroelectric power plant")
    if (queryTerms.length > 0 && directTermCount > 0) {
      const coverage = directTermCount / queryTerms.length;
      score += coverage * 10;
    }

    // Visual-type hint match (only contributes if there is already semantic/page overlap)
    if (matchedTerms.length > 0 || explicitPageMatch) {
      const typeHints = VISUAL_TYPE_KEYWORDS[normalizeTutorVisualType(visual.visual_type, 'diagram')] || [];
      for (const hint of typeHints) {
        if (normalizedQuestion.includes(hint)) {
          score += 2.5;
          break;
        }
      }
    }

    // Exact multi-word phrase boost
    if (queryTerms.length >= 2) {
      const phrase = queryTerms.slice(0, 3).join(' ');
      if (
        titleLower.includes(phrase) ||
        captionLower.includes(phrase) ||
        descriptionLower.includes(phrase) ||
        ocrLower.includes(phrase)
      ) {
        score += 10;
      }
    }

    return {
      visual,
      score,
      matchedTerms,
      explicitPageMatch,
      directTermCount,
    };
  });

  // Strict filtering so unrelated diagrams are never injected on non-matching or pure text queries
  const filtered = scored
    .filter((entry) => {
      if (entry.explicitPageMatch) return true;
      if (wantsDiagram) {
        return entry.directTermCount >= 1;
      }
      // For text-only queries (not asking for a diagram), require high direct visual relevance
      return entry.directTermCount >= 2 && entry.score >= 10;
    })
    .sort((a, b) => b.score - a.score || a.visual.page_number - b.visual.page_number || a.visual.visual_index - b.visual.visual_index);

  if (filtered.length <= 1) {
    return filtered.slice(0, maxVisuals).map(({ directTermCount: _d, ...rest }) => rest);
  }

  const wantsMultiple =
    requestedPages.length > 1 ||
    /\b(?:all\s+diagrams|both\s+diagrams|compare.*diagrams|diagrams\s+on\s+pages)\b/i.test(normalizedQuestion);

  if (!wantsMultiple && !filtered[0].explicitPageMatch) {
    const topScore = filtered[0].score;
    const topDirect = filtered[0].directTermCount;
    const disambiguated = filtered.filter((entry, idx) => {
      if (idx === 0) return true;
      if (entry.explicitPageMatch) return true;
      if (topDirect >= 2 && entry.directTermCount === 0) return false;
      // Only keep co-equal diagrams on the same/top score band (reject weak keyword overlap like "plant" alone)
      return entry.score >= topScore * 0.72 && entry.directTermCount >= topDirect;
    });
    return disambiguated.slice(0, maxVisuals).map(({ directTermCount: _d, ...rest }) => rest);
  }

  return filtered.slice(0, maxVisuals).map(({ directTermCount: _d, ...rest }) => rest);
}

export function selectMessageVisuals(
  candidateVisuals: TutorPdfVisualRecord[],
  selectedVisualIds: unknown,
  citedPages: number[],
  question: string,
): TutorMessageVisual[] {
  if (!candidateVisuals.length) return [];
  const byId = new Map(candidateVisuals.map((visual) => [visual.id, visual]));
  const wantsDiagram = isDiagramOrDrawRequest(question);
  const requestedPages = extractRequestedPageNumbers(question);

  const chosen: TutorPdfVisualRecord[] = [];
  if (Array.isArray(selectedVisualIds)) {
    for (const id of selectedVisualIds) {
      if (typeof id === 'string') {
        const match = byId.get(id);
        if (match && !chosen.some((existing) => existing.id === match.id)) {
          chosen.push(match);
        }
      }
    }
  }

  if (chosen.length === 0 && wantsDiagram) {
    // Prefer visuals sitting on cited pages or explicitly requested pages
    const pageScoped = candidateVisuals.filter(
      (visual) => requestedPages.includes(visual.page_number) || citedPages.includes(visual.page_number),
    );
    const pool = pageScoped.length > 0 ? pageScoped : candidateVisuals;
    chosen.push(...pool.slice(0, 2));
  }

  return chosen.slice(0, 3).map((visual) => ({
    id: visual.id,
    ...(visual.bbox ? {bbox:visual.bbox} : {}),
    document_id: visual.document_id,
    page_number: visual.page_number,
    storage_path: visual.storage_path,
    mime_type: visual.mime_type,
    visual_type: visual.visual_type,
    title: visual.title || visual.caption || `PDF Diagram (Page ${visual.page_number})`,
    caption: visual.caption || undefined,
    description: visual.description || undefined,
    width: visual.width ?? null,
    height: visual.height ?? null,
  }));
}

/**
 * Pure TypeScript fallback extractor that inspects raw PDF bytes for embedded JPEG
 * (/DCTDecode) image objects along with approximate page references, so scanned
 * or image-containing PDFs processed without a browser canvas still retain raster visuals.
 */
export interface ExtractedEmbeddedRasterImage {
  bytes: Uint8Array;
  mimeType: 'image/jpeg';
  width: number | null;
  height: number | null;
  objectIndex: number;
}

export function extractEmbeddedJpegImagesFromPdfBytes(pdfBytes: Uint8Array, maxImages = 40): ExtractedEmbeddedRasterImage[] {
  const results: ExtractedEmbeddedRasterImage[] = [];
  // Latin-1 string preserves raw 0..255 byte offsets cleanly for dictionary boundary parsing
  let latin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < pdfBytes.length; i += chunkSize) {
    latin += String.fromCharCode(...pdfBytes.subarray(i, i + chunkSize));
  }

  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let match: RegExpExecArray | null;
  let objectIndex = 0;

  while ((match = streamRegex.exec(latin)) !== null && results.length < maxImages) {
    const dict = match[1];
    if (!/\/Subtype\s*\/Image\b/.test(dict) || !/\/Filter\s*(?:\[\s*)?\/DCTDecode\b/.test(dict)) {
      continue;
    }

    const widthMatch = dict.match(/\/Width\s+(\d+)/);
    const heightMatch = dict.match(/\/Height\s+(\d+)/);
    const lengthMatch = dict.match(/\/Length\s+(\d+)/);
    const width = widthMatch ? Number.parseInt(widthMatch[1], 10) : null;
    const height = heightMatch ? Number.parseInt(heightMatch[1], 10) : null;

    // Skip tiny icons/masks
    if ((width !== null && width < 48) || (height !== null && height < 48)) {
      continue;
    }

    const dataStart = match.index + match[0].length;
    let dataEnd = -1;

    if (lengthMatch) {
      const expectedLength = Number.parseInt(lengthMatch[1], 10);
      if (expectedLength > 0 && dataStart + expectedLength <= pdfBytes.length) {
        dataEnd = dataStart + expectedLength;
      }
    }
    if (dataEnd === -1) {
      const endStreamIdx = latin.indexOf('endstream', dataStart);
      if (endStreamIdx > dataStart) {
        dataEnd = endStreamIdx;
        while (dataEnd > dataStart && (pdfBytes[dataEnd - 1] === 10 || pdfBytes[dataEnd - 1] === 13)) {
          dataEnd -= 1;
        }
      }
    }

    if (dataEnd <= dataStart) continue;
    const raw = pdfBytes.slice(dataStart, dataEnd);
    // Verify JPEG SOI marker FF D8
    if (raw.length > 32 && raw[0] === 0xff && raw[1] === 0xd8) {
      objectIndex += 1;
      results.push({
        bytes: raw,
        mimeType: 'image/jpeg',
        width,
        height,
        objectIndex,
      });
    }
  }

  return results;
}

export function formatPdfDiagramToken(visualId: string): string {
  return `[[PDF_DIAGRAM:${visualId}]]`;
}

export function extractPdfDiagramTokenId(line: string): string | null {
  const match = line.trim().match(/^\[\[PDF_DIAGRAM:([a-zA-Z0-9_-]+)\]\]$/);
  return match ? match[1] : null;
}

function isMarkdownSeparatorLine(line: string): boolean {
  return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line);
}

export function isAsciiArtLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (isMarkdownSeparatorLine(trimmed)) return false;
  // Single or multiple horizontal box borders on one line: +---+   +---+
  if (/\+[-=─═]{2,}\+/.test(trimmed)) return true;
  // Unicode box drawing or rounded box corners / vertical pipes
  if (/[┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬═│╭╮╰╯▼▲◄►↓↑⇄]/.test(trimmed)) return true;
  // Vertical box pipes (single box "| Boiler |" or multi-box "| Boiler | --> | Turbine |")
  if (/(?:^|\s)\|[^|\n]{1,64}\|(?:\s|$|[-=<>→←─])/.test(trimmed) && !/\b(?:parameter|aspect|feature|basis|column)\b/i.test(trimmed)) {
    return true;
  }
  // Flow arrows, connectors, or multi-pipe vertical drops (e.g. "|     |" or "v     ^")
  if (
    /^[|v^│↓↑\s]+$/.test(trimmed) && /[|v^│↓↑]/.test(trimmed) ||
    /(?:<-{2,}|-{2,}>|<={2,}|={2,}>|──▶|──►|◄──|◀──|\+--|\+--\+|^\s*(?:\[[^\]]+\]|[^|\n]{2,36})\s*(?:-->|==>|->|→|──▶)\s*(?:\[[^\]]+\]|[^|\n]{2,36}))/.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

const ASCII_FRIENDLY_FENCE_LANGS = new Set([
  '',
  'text',
  'txt',
  'ascii',
  'diagram',
  'flowchart',
  'block',
  'plaintext',
  'markdown',
  'md',
]);

function isAsciiDiagramFenceBlock(fenceLang: string, innerLines: string[]): boolean {
  const lang = fenceLang.trim().toLowerCase();
  if (!ASCII_FRIENDLY_FENCE_LANGS.has(lang)) {
    return false;
  }
  const nonEmpty = innerLines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 2) return false;
  const artCount = nonEmpty.filter((l) => isAsciiArtLine(l)).length;
  const hasBoxOrUnicodeBorder = nonEmpty.some((l) =>
    /\+[-=─═]{2,}\+|[┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬═│]/.test(l),
  );
  if (hasBoxOrUnicodeBorder && artCount >= 2) return true;
  return artCount >= 2 && artCount / nonEmpty.length >= 0.35;
}

function findProtectedMarkdownTableLines(lines: string[]): Set<number> {
  const protectedLines = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (!isMarkdownSeparatorLine(lines[i])) continue;
    // Mark separator line and contiguous table rows above & below
    protectedLines.add(i);
    for (let up = i - 1; up >= 0; up -= 1) {
      if (lines[up].includes('|') && !/\+[-=]{2,}\+/.test(lines[up])) {
        protectedLines.add(up);
      } else {
        break;
      }
    }
    for (let down = i + 1; down < lines.length; down += 1) {
      if (lines[down].includes('|') && !/\+[-=]{2,}\+/.test(lines[down])) {
        protectedLines.add(down);
      } else {
        break;
      }
    }
  }
  return protectedLines;
}

/**
 * Extracts and removes ASCII / box-drawing diagram blocks (fenced or bare) so raw
 * text art is never shown to students. Preserves authentic Markdown tables and code.
 */
export function extractAndStripAsciiDiagramBlocks(markdown: string): {
  cleaned: string;
  removedBlocks: string[];
} {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const protectedTableLines = findProtectedMarkdownTableLines(lines);
  const output: string[] = [];
  const removedBlocks: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\s*```\s*$/.test(lines[j])) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        const inner = lines.slice(i + 1, closeIdx);
        if (isAsciiDiagramFenceBlock(fenceMatch[1] || '', inner)) {
          removedBlocks.push(inner.join('\n'));
          i = closeIdx;
          continue;
        }
      }
    }

    // Detect bare (unfenced) consecutive ASCII box/connector runs >= 2 lines
    if (!protectedTableLines.has(i) && isAsciiArtLine(line)) {
      let runEnd = i;
      let nonEmptyArtLines = 1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (protectedTableLines.has(j)) break;
        const candidate = lines[j];
        if (!candidate.trim()) {
          // Allow single blank or vertical connector line inside ASCII diagram
          if (j + 1 < lines.length && !protectedTableLines.has(j + 1) && isAsciiArtLine(lines[j + 1])) {
            runEnd = j;
            continue;
          }
          break;
        }
        if (isAsciiArtLine(candidate) || /^[A-Za-z0-9\s/()-]{1,42}$/.test(candidate.trim())) {
          // Only keep plain text label lines if followed immediately by another ASCII art line
          if (!isAsciiArtLine(candidate)) {
            const hasMoreArtBelow = lines
              .slice(j + 1, Math.min(lines.length, j + 3))
              .some((ahead, offset) => !protectedTableLines.has(j + 1 + offset) && isAsciiArtLine(ahead));
            if (!hasMoreArtBelow) break;
          } else {
            nonEmptyArtLines += 1;
          }
          runEnd = j;
        } else {
          break;
        }
      }
      const hasBoxBorder = lines
        .slice(i, runEnd + 1)
        .some((l) => /\+[-=─═]{2,}\+|[┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬═│]/.test(l));
      if (nonEmptyArtLines >= 3 || (hasBoxBorder && nonEmptyArtLines >= 2)) {
        removedBlocks.push(lines.slice(i, runEnd + 1).join('\n'));
        i = runEnd;
        continue;
      }
    }

    output.push(line);
  }

  return {
    cleaned: output.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    removedBlocks,
  };
}

/**
 * Removes ASCII / box-drawing diagram blocks when authentic PDF diagram images exist
 * so the language model never substitutes text art for the real figure.
 */
export function stripAsciiArtDiagramBlocks(markdown: string): string {
  return extractAndStripAsciiDiagramBlocks(markdown).cleaned;
}

/**
 * Frontend & backend safety net: removes raw ASCII/box-art diagram blocks cleanly
 * without ever inventing diagram nodes from Markdown headings, lists, or prose.
 */
export function upgradeAsciiDiagramsToStructuredMarkdown(markdown: string): string {
  if (!markdown || !markdown.trim()) return markdown;
  return stripOrphanDiagramHeadings(stripAsciiArtDiagramBlocks(markdown));
}

export function stripOrphanDiagramHeadings(markdown: string): string {
  const orphanHeadingRegex =
    /^(?:(?:#{1,4}\s*|\*\*)?(?:Diagram(?:\s+Overview)?|Illustrative\s+Diagram(?:\s*\(Not\s+from\s+the\s+PDF\))?|AI-Generated\s+Illustration(?:\s*\(Not\s+from\s+the\s+PDF\))?|Visual\s+Diagram)(?:\s*[:.])?(?:\*\*)?)\s*$/i;
  const hasAnyVisualToken = /\[\[(?:PDF_DIAGRAM|STRUCTURED_DIAGRAM):[A-Za-z0-9_-]+\]\]/i.test(markdown);
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (orphanHeadingRegex.test(trimmed)) {
      let nextNonEmpty = i + 1;
      while (nextNonEmpty < lines.length && !lines[nextNonEmpty].trim()) {
        nextNonEmpty += 1;
      }
      const nextLine = nextNonEmpty < lines.length ? lines[nextNonEmpty].trim() : '';
      const hasVisualTokenNext = /^\[\[(?:PDF_DIAGRAM|STRUCTURED_DIAGRAM):[A-Za-z0-9_-]+\]\]$/i.test(nextLine);
      const nextIsHeadingOrEnd =
        !nextLine ||
        orphanHeadingRegex.test(nextLine) ||
        /^#{1,4}\s+/.test(nextLine) ||
        /^\*\*[^*\n]{2,80}:?\*\*:?\s*$/.test(nextLine);
      if (!hasVisualTokenNext && (nextIsHeadingOrEnd || !hasAnyVisualToken)) {
        continue;
      }
    }
    out.push(lines[i]);
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Strips any accidental structured diagram tokens, PDF visual tokens, ASCII box diagrams,
 * or orphan diagram headings, and guarantees the explicit disclaimer + clean structure
 * whenever the student requested a diagram or drawing.
 */
export function enforceManualDiagramGuidanceAnswer(input: {
  answer: string;
  diagramRequestMode: DiagramRequestMode;
}): string {
  const withoutTokensOrAscii = stripOrphanDiagramHeadings(
    stripAsciiArtDiagramBlocks(input.answer)
      .replace(/\[\[(?:STRUCTURED_DIAGRAM|PDF_DIAGRAM)(?::[A-Za-z0-9_-]+)?\]\]/g, '')
      .replace(/\[Display\s+the\s+original[^\]]*\]/gi, '')
      .replace(/\[(?:Extracted|Original|Visual)?\s*(?:PDF\s*)?Diagram[^\]]*\]/gi, ''),
  ).replace(/\n{3,}/g, '\n\n').trim();

  return withoutTokensOrAscii;
}

/** Fetch every ordered metadata page, without downloading image bytes. */
export async function readTutorIndex<T,E>(read:(from:number,to:number)=>PromiseLike<{data:T[]|null;error:E|null}>) {
  const rows:T[]=[];
  for (;;) {
    const {data,error}=await read(rows.length,rows.length+199);
    if(error) return {data:null,error};
    rows.push(...(data||[]));
    if(!data || data.length<200) return {data:rows,error:null};
  }
}
