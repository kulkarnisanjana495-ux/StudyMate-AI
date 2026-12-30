import type { StructuredTutorChunk } from './aiTutorChunking.ts';
import {
  isLikelyTocOrIndexChunk,
  normalizeChemicalAndCompoundTerms,
  stemToken,
  tokenizeTextForIndex,
} from './aiTutorRetrieval.ts';
import type { TutorPdfVisualRecord } from './aiTutorVisuals.ts';

export interface PrintedPageMappingEntry {
  pdf_page: number;
  printed_page: string | null;
  offset: number | null;
}

export interface TutorSourceCitation {
  page_number: number;
  printed_page?: string | null;
  chunk_index: number;
  heading?: string;
  excerpt: string;
  supported_claims: string[];
  verification_status: 'verified' | 'visual_verified';
  confidence: number;
}

export type TutorAnswerSourceKind =
  | 'pdf_verified'
  | 'pdf_partial_with_general_note'
  | 'insufficient_pdf_evidence'
  | 'general_knowledge';

export interface TutorVerificationSummary {
  status: 'verified' | 'partially_verified' | 'unverified' | 'insufficient_evidence' | 'general_knowledge';
  answer_source: TutorAnswerSourceKind;
  verified_claim_count: number;
  unsupported_claim_count: number;
  repair_attempted: boolean;
  repair_succeeded: boolean;
  verified_pages: number[];
}

export interface ClaimVerificationDetail {
  claim: string;
  verified: boolean;
  chunk_index: number | null;
  page_numbers: number[];
  confidence: number;
  matched_terms: string[];
  model_cited_pages: number[];
  repaired_citation: boolean;
}

export interface EvidenceVerificationResult {
  cleanedAnswer: string;
  verifiedPages: number[];
  citations: TutorSourceCitation[];
  claimDetails: ClaimVerificationDetail[];
  verifiedClaims: ClaimVerificationDetail[];
  unsupportedClaims: ClaimVerificationDetail[];
  summary: TutorVerificationSummary;
}

const CLAIM_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'they', 'them', 'their',
  'what', 'when', 'where', 'which', 'while', 'into', 'onto', 'upon', 'about', 'above', 'below',
  'between', 'among', 'such', 'each', 'every', 'both', 'more', 'most', 'other', 'some', 'many',
  'used', 'using', 'uses', 'make', 'makes', 'made', 'include', 'includes', 'including', 'called',
  'known', 'defined', 'refers', 'refer', 'means', 'meaning', 'provides', 'provide', 'helps', 'help',
  'allows', 'allow', 'consists', 'consist', 'contains', 'contain', 'occurs', 'occur', 'involves',
  'involve', 'based', 'also', 'only', 'well', 'thus', 'therefore', 'however', 'whereas', 'furthermore',
  'example', 'section', 'page', 'pages', 'figure', 'pdf', 'textbook', 'answer', 'points', 'following',
  'process', 'method', 'methods', 'technique', 'techniques', 'system', 'systems', 'concept', 'way',
  'general', 'knowledge', 'outside', 'uploaded', 'attached',
]);

const LIGHT_CLAIM_SYNONYMS: Record<string, string[]> = {
  advantages: ['merits', 'benefits'],
  advantage: ['merit', 'benefit'],
  merits: ['advantages', 'benefits'],
  benefits: ['advantages', 'merits'],
  disadvantages: ['demerits', 'limitations', 'drawbacks'],
  disadvantage: ['demerit', 'limitation', 'drawback'],
  limitations: ['disadvantages', 'drawbacks'],
  absorption: ['absorber', 'absorbent', 'scrubbing', 'scrubber'],
  adsorption: ['adsorber', 'adsorbent'],
  combustion: ['incineration', 'oxidation'],
  incineration: ['combustion', 'oxidation'],
  condensation: ['condenser', 'condense'],
  filtration: ['filter', 'baghouse'],
  velocity: ['speed'],
};

function parseEdgePrintedPageCandidate(line: string): { label: string; numeric: number; explicitLabel: boolean } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 48) return null;

  const explicit = trimmed.match(/^(?:page|pg\.?|p\.?)\s*[:#-]?\s*(\d{1,4})\b(?:\s+of\s+\d+)?$/i);
  if (explicit) {
    const num = Number.parseInt(explicit[1], 10);
    if (num >= 1 && num <= 2500) {
      return { label: explicit[1], numeric: num, explicitLabel: true };
    }
  }

  const dashed = trimmed.match(/^[-–—|\[]\s*(\d{1,4})\s*[-–—|\]]$/);
  if (dashed) {
    const num = Number.parseInt(dashed[1], 10);
    if (num >= 1 && num <= 2500) {
      return { label: dashed[1], numeric: num, explicitLabel: true };
    }
  }

  const bareNumber = trimmed.match(/^(\d{1,4})$/);
  if (bareNumber) {
    const num = Number.parseInt(bareNumber[1], 10);
    if (num >= 1 && num <= 2500) {
      return { label: bareNumber[1], numeric: num, explicitLabel: false };
    }
  }

  const headerFooterPipe = trimmed.match(/^(\d{1,4})\s*[|·•-]\s*[A-Za-z][A-Za-z0-9\s,.:-]{3,40}$/) ||
    trimmed.match(/^[A-Za-z][A-Za-z0-9\s,.:-]{3,40}\s*[|·•-]\s*(\d{1,4})$/);
  if (headerFooterPipe) {
    const num = Number.parseInt(headerFooterPipe[1], 10);
    if (num >= 1 && num <= 2500) {
      return { label: headerFooterPipe[1], numeric: num, explicitLabel: false };
    }
  }

  return null;
}

/**
 * Detects printed textbook page labels on PDF page headers/footers WITHOUT changing
 * the canonical 1-based physical PDF page number. Only records printed labels that differ
 * cleanly across consecutive/offset pages or carry explicit "Page X" markers.
 */
export function detectPrintedPageMap(
  pages: Array<{ page_number: number; content: string }>,
): Map<number, PrintedPageMappingEntry> {
  const result = new Map<number, PrintedPageMappingEntry>();
  const sorted = [...pages].sort((a, b) => a.page_number - b.page_number);
  const candidatesByPage = new Map<number, { label: string; numeric: number; explicitLabel: boolean }>();
  const offsetCounts = new Map<number, number>();

  for (const page of sorted) {
    const lines = page.content.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const edgeLines = [
      ...lines.slice(0, 2),
      ...(lines.length > 2 ? lines.slice(-2) : []),
    ];

    for (const edgeLine of edgeLines) {
      const parsed = parseEdgePrintedPageCandidate(edgeLine);
      if (!parsed) continue;
      const offset = page.page_number - parsed.numeric;
      if (Math.abs(offset) <= 80) {
        candidatesByPage.set(page.page_number, parsed);
        offsetCounts.set(offset, (offsetCounts.get(offset) || 0) + 1);
        break;
      }
    }
  }

  let dominantOffset: number | null = null;
  let dominantCount = 0;
  for (const [offset, count] of offsetCounts.entries()) {
    if (count > dominantCount) {
      dominantOffset = offset;
      dominantCount = count;
    }
  }

  for (const page of sorted) {
    const candidate = candidatesByPage.get(page.page_number);
    const fitsDominant =
      dominantOffset !== null &&
      dominantCount >= 2 &&
      candidate &&
      page.page_number - candidate.numeric === dominantOffset;

    if (candidate && (fitsDominant || candidate.explicitLabel)) {
      const printedDiffers = candidate.numeric !== page.page_number;
      result.set(page.page_number, {
        pdf_page: page.page_number,
        printed_page: printedDiffers ? candidate.label : null,
        offset: printedDiffers ? page.page_number - candidate.numeric : 0,
      });
    } else if (dominantOffset !== null && dominantCount >= 2 && dominantOffset !== 0) {
      const inferredPrinted = page.page_number - dominantOffset;
      result.set(page.page_number, {
        pdf_page: page.page_number,
        printed_page: inferredPrinted >= 1 ? String(inferredPrinted) : null,
        offset: dominantOffset,
      });
    }
  }

  return result;
}

function stripInlineCitationMarkers(text: string): string {
  return text
    .replace(/\[(?:PDF\s*)?(?:p\.?|page)\s*\d{1,4}(?:\s*[-–,]\s*\d{1,4})*\]/gi, '')
    .replace(/\((?:PDF\s*)?(?:p\.?|page)\s*\d{1,4}(?:\s*[,;/]\s*(?:p\.?|page)?\s*\d{1,4})*\)/gi, '')
    .replace(/\b(?:PDF\s*)?pages?\s+\d{1,4}(?:\s*(?:and|,|-|–)\s*\d{1,4})*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function extractInlineCitedPages(text: string): number[] {
  const found: number[] = [];
  const patterns = [
    /\((?:PDF\s*)?(?:p\.?|page)\s*(\d{1,4}(?:\s*[,;/]\s*(?:p\.?|page)?\s*\d{1,4})*)\)/gi,
    /\[(?:PDF\s*)?(?:p\.?|page)\s*(\d{1,4}(?:\s*[,;/]\s*(?:p\.?|page)?\s*\d{1,4})*)\]/gi,
    /\b(?:p\.|page)\s*(\d{1,4})\b/gi,
  ];
  for (const regex of patterns) {
    for (const match of text.matchAll(regex)) {
      const nums = (match[1] || '').match(/\d{1,4}/g) || [];
      for (const rawNum of nums) {
        const parsed = Number.parseInt(rawNum, 10);
        if (Number.isInteger(parsed) && parsed > 0 && !found.includes(parsed)) {
          found.push(parsed);
        }
      }
    }
  }
  return found;
}

function extractClaimTokens(text: string): {
  tokens: string[];
  stems: string[];
  bigrams: string[];
  numbers: string[];
} {
  const withoutCitations = stripInlineCitationMarkers(text);
  const normalized = normalizeChemicalAndCompoundTerms(withoutCitations);
  const allTokens = tokenizeTextForIndex(withoutCitations);
  const coreTokens: string[] = [];
  const seen = new Set<string>();

  for (const tok of allTokens) {
    if (CLAIM_STOPWORDS.has(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      coreTokens.push(tok);
    }
  }

  const stems = [...new Set(coreTokens.map(stemToken))];
  const bigrams: string[] = [];
  for (let i = 0; i + 1 < allTokens.length; i += 1) {
    const a = allTokens[i];
    const b = allTokens[i + 1];
    if (!CLAIM_STOPWORDS.has(a) && !CLAIM_STOPWORDS.has(b)) {
      bigrams.push(`${a} ${b}`);
    }
  }

  const numberMatches = normalized.match(/\b\d+(?:\.\d+)?%?\b/g) || [];
  const technicalNumbers = [...new Set(
    numberMatches.filter((num) => num.length >= 2 || num.includes('.')),
  )];

  return {
    tokens: coreTokens,
    stems,
    bigrams: [...new Set(bigrams)],
    numbers: technicalNumbers,
  };
}

function buildSearchableTextIndex(text: string): {
  tokens: Set<string>;
  stems: Set<string>;
  normalizedLower: string;
  numbers: Set<string>;
} {
  const toks = tokenizeTextForIndex(text);
  const normalizedLower = normalizeChemicalAndCompoundTerms(text);
  const numMatches = normalizedLower.match(/\b\d+(?:\.\d+)?%?\b/g) || [];
  return {
    tokens: new Set(toks),
    stems: new Set(toks.map(stemToken)),
    normalizedLower,
    numbers: new Set(numMatches),
  };
}

interface ClaimCandidateScore {
  chunk: StructuredTutorChunk & { score?: number };
  matchedTerms: string[];
  stemCoverage: number;
  phraseHits: number;
  numericMismatchCount: number;
  score: number;
  isVisualMatch: boolean;
}

function scoreClaimAgainstEvidence(
  claimInfo: ReturnType<typeof extractClaimTokens>,
  targetIndex: ReturnType<typeof buildSearchableTextIndex>,
  chunk: StructuredTutorChunk & { score?: number },
  isVisualMatch = false,
): ClaimCandidateScore {
  const matchedTerms: string[] = [];
  let weightedMatches = 0;

  for (const tok of claimInfo.tokens) {
    const stem = stemToken(tok);
    if (targetIndex.tokens.has(tok) || targetIndex.stems.has(stem)) {
      matchedTerms.push(tok);
      weightedMatches += 1;
      continue;
    }
    const synonyms = LIGHT_CLAIM_SYNONYMS[tok] || LIGHT_CLAIM_SYNONYMS[stem] || [];
    if (synonyms.some((syn) => targetIndex.stems.has(stemToken(syn)) || targetIndex.normalizedLower.includes(syn))) {
      matchedTerms.push(tok);
      weightedMatches += 0.75;
    }
  }

  let phraseHits = 0;
  for (const bg of claimInfo.bigrams) {
    if (targetIndex.normalizedLower.includes(bg)) {
      phraseHits += 1;
    }
  }

  let numericMismatchCount = 0;
  for (const num of claimInfo.numbers) {
    const bare = num.replace(/%$/, '');
    if (!targetIndex.numbers.has(num) && !targetIndex.numbers.has(bare)) {
      numericMismatchCount += 1;
    }
  }

  const denom = Math.max(1, claimInfo.tokens.length);
  const stemCoverage = weightedMatches / denom;
  const rawScore =
    weightedMatches * 1.6 +
    stemCoverage * 5.0 +
    phraseHits * 1.8 -
    numericMismatchCount * 1.4;

  return {
    chunk,
    matchedTerms,
    stemCoverage,
    phraseHits,
    numericMismatchCount,
    score: rawScore,
    isVisualMatch,
  };
}

function meetsVerificationThreshold(
  claimInfo: ReturnType<typeof extractClaimTokens>,
  candidate: ClaimCandidateScore,
): boolean {
  const termCount = claimInfo.tokens.length;
  if (termCount === 0) return false;
  if (candidate.matchedTerms.length === 0) return false;

  // Reject clear numeric contradictions on quantitative claims when the chunk fails most claimed terms
  if (claimInfo.numbers.length > 0 && candidate.numericMismatchCount === claimInfo.numbers.length && candidate.stemCoverage < 0.55) {
    return false;
  }

  if (termCount === 1) {
    return candidate.matchedTerms.length === 1;
  }
  if (termCount <= 3) {
    return (
      candidate.matchedTerms.length >= 2 ||
      (candidate.matchedTerms.length === 1 && (candidate.phraseHits >= 1 || candidate.isVisualMatch || candidate.score >= 1.5))
    );
  }
  return (
    (candidate.matchedTerms.length >= 2 && candidate.stemCoverage >= 0.18) ||
    candidate.matchedTerms.length >= 3 ||
    (candidate.matchedTerms.length >= 1 && (candidate.phraseHits >= 1 || candidate.score >= 2.2))
  );
}

interface AnswerUnit {
  rawLineIndex: number;
  text: string;
  isVerifiableClaim: boolean;
}

function isPureFormattingOrIntroLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^\|[\s:-]+\|/.test(trimmed)) return true;
  if (/^\[\[(?:PDF_DIAGRAM|STRUCTURED_DIAGRAM):[A-Za-z0-9_-]+\]\]$/i.test(trimmed)) return true;
  if (/^\[\[STRUCTURED_DIAGRAM\]\]$/i.test(trimmed)) return true;
  if (/^\*\*Source:\*\*/i.test(trimmed)) return true;
  if (/^\*\*[^*]{1,80}\*\*:?$/.test(trimmed)) return true;
  if (/^(?:the following|here are|below is|summary|note:?)$/i.test(stripInlineCitationMarkers(trimmed))) return true;
  return false;
}

function extractAnswerUnits(answer: string): {
  lines: string[];
  units: AnswerUnit[];
} {
  const lines = answer.split('\n');
  const units: AnswerUnit[] = [];
  let inCodeFence = false;
  let inGeneralSection = false;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (/^(?:###?\s*)?(?:\*\*)?(?:General knowledge \(not from your PDF\)|Illustrative Diagram \(Not from the PDF\)|AI-Generated Illustration|Outside (?:the )?(?:Uploaded )?PDF)/i.test(trimmed)) {
      inGeneralSection = true;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed) && !/not from (?:your|the) pdf/i.test(trimmed)) {
      inGeneralSection = false;
    }

    if (inGeneralSection || isPureFormattingOrIntroLine(trimmed)) continue;

    const cleanTokens = extractClaimTokens(trimmed).tokens;
    const isListClaim = /^(?:[-*•]|\d+\.)\s+/.test(trimmed);
    if (cleanTokens.length === 0) continue;
    if (cleanTokens.length === 1 && !(isListClaim || cleanTokens[0].length >= 4)) continue;

    units.push({
      rawLineIndex: i,
      text: trimmed.replace(/^[-*•]\s+/, '').replace(/^\d+\.\s+/, '').trim(),
      isVerifiableClaim: true,
    });
  }

  return { lines, units };
}

function extractBestSupportingExcerpt(
  chunkContent: string,
  claimTerms: string[],
  maxChars = 420,
): string {
  const clean = chunkContent.replace(/\s+\n/g, '\n').trim();
  if (clean.length <= maxChars) return clean;

  const segments = clean
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return clean.slice(0, maxChars).trimEnd() + '…';

  const normalizedTerms = new Set(claimTerms.map(stemToken));
  let bestIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < segments.length; i += 1) {
    const toks = tokenizeTextForIndex(segments[i]).map(stemToken);
    let score = 0;
    for (const t of toks) {
      if (normalizedTerms.has(t)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  const chosen: string[] = [segments[bestIdx]];
  let currentLen = segments[bestIdx].length;
  let left = bestIdx - 1;
  let right = bestIdx + 1;

  while (currentLen < maxChars && (left >= 0 || right < segments.length)) {
    if (right < segments.length && currentLen + segments[right].length + 1 <= maxChars) {
      chosen.push(segments[right]);
      currentLen += segments[right].length + 1;
      right += 1;
    } else if (left >= 0 && currentLen + segments[left].length + 1 <= maxChars) {
      chosen.unshift(segments[left]);
      currentLen += segments[left].length + 1;
      left -= 1;
    } else {
      break;
    }
  }

  const snippet = chosen.join(' ').trim();
  if (snippet.length <= maxChars) return snippet;
  return snippet.slice(0, maxChars - 1).trimEnd() + '…';
}

function resolvePhysicalPagesForVerifiedChunk(
  chunk: StructuredTutorChunk,
  claimInfo: ReturnType<typeof extractClaimTokens>,
  pageIndexByNumber: Map<number, ReturnType<typeof buildSearchableTextIndex>>,
): number[] {
  if (chunk.page_end <= chunk.page_number || pageIndexByNumber.size === 0) {
    return [chunk.page_number];
  }

  const scoredPages: Array<{ page: number; matched: number }> = [];
  for (let p = chunk.page_number; p <= chunk.page_end; p += 1) {
    const pageIdx = pageIndexByNumber.get(p);
    if (!pageIdx) continue;
    let matched = 0;
    for (const tok of claimInfo.tokens) {
      const stem = stemToken(tok);
      if (pageIdx.tokens.has(tok) || pageIdx.stems.has(stem)) {
        matched += 1;
      }
    }
    if (matched > 0) scoredPages.push({ page: p, matched });
  }

  if (scoredPages.length === 0) return [chunk.page_number];
  const maxMatched = Math.max(...scoredPages.map((s) => s.matched));
  return scoredPages
    .filter((s) => s.matched >= Math.max(1, maxMatched - 1))
    .map((s) => s.page);
}

function rewriteLinePageCitations(rawLine: string, verifiedPages: number[]): string {
  const withoutOldCitations = rawLine
    .replace(/\s*\[(?:PDF\s*)?(?:p\.?|page)\s*\d{1,4}(?:\s*[,;/–-]\s*(?:p\.?|page)?\s*\d{1,4})*\]/gi, '')
    .replace(/\s*\((?:PDF\s*)?(?:p\.?|page)\s*\d{1,4}(?:\s*[,;/]\s*(?:p\.?|page)?\s*\d{1,4})*\)/gi, '')
    .trimEnd();

  if (verifiedPages.length === 0) {
    return withoutOldCitations;
  }

  const formatted = verifiedPages.map((p) => `p${p}`).join(', ');
  const trailingPunctMatch = withoutOldCitations.match(/([.!?])$/);
  if (trailingPunctMatch) {
    return `${withoutOldCitations.slice(0, -1).trimEnd()} (${formatted})${trailingPunctMatch[1]}`;
  }
  return `${withoutOldCitations} (${formatted})`;
}

/**
 * Verifies every factual claim in a generated answer directly against the actual
 * retrieved PDF chunks and physical PDF pages—never trusting LLM-claimed page numbers blindly.
 */
export function verifyTutorAnswerEvidence(input: {
  answer: string;
  modelClaims?: unknown;
  deliveredChunks: Array<StructuredTutorChunk & { score?: number }>;
  pages: Array<{ page_number: number; content: string }>;
  selectedVisuals: TutorPdfVisualRecord[];
  printedPageMap?: Map<number, PrintedPageMappingEntry>;
}): EvidenceVerificationResult {
  const printedMap = input.printedPageMap ?? detectPrintedPageMap(input.pages);

  const pageContentByNumber = new Map<number, string>();
  const pageIndexByNumber = new Map<number, ReturnType<typeof buildSearchableTextIndex>>();
  for (const page of input.pages) {
    pageContentByNumber.set(page.page_number, page.content);
    pageIndexByNumber.set(page.page_number, buildSearchableTextIndex(page.content));
  }

  const chunkIndexes = input.deliveredChunks.map((chunk) => ({
    chunk,
    isToc: isLikelyTocOrIndexChunk(chunk.content),
    index: buildSearchableTextIndex(`${chunk.heading || ''} ${chunk.content}`),
  }));

  const visualIndexes = input.selectedVisuals.map((visual) => ({
    visual,
    syntheticChunk: {
      chunk_index: -(visual.visual_index || 1),
      page_number: visual.page_number,
      page_end: visual.page_number,
      heading: visual.title || visual.caption || `Diagram on Page ${visual.page_number}`,
      content: [visual.title, visual.caption, visual.description, visual.ocr_text]
        .filter(Boolean)
        .join('. '),
    } satisfies StructuredTutorChunk,
    index: buildSearchableTextIndex(
      [visual.title, visual.caption, visual.description, visual.ocr_text]
        .filter(Boolean)
        .join(' '),
    ),
  }));

  // Index optional LLM-supplied claim->chunk hints so we inspect cited chunks first,
  // while still strictly validating them against actual chunk text.
  const modelClaimHints: Array<{
    claimTokens: Set<string>;
    chunkIds: number[];
    sourcePages: number[];
  }> = [];
  if (Array.isArray(input.modelClaims)) {
    for (const raw of input.modelClaims) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const statement = typeof obj.statement === 'string' ? obj.statement : '';
      const toks = new Set(extractClaimTokens(statement).tokens.map(stemToken));
      const chunkIds = Array.isArray(obj.chunk_ids)
        ? obj.chunk_ids
            .map((id) => (typeof id === 'number' ? id : Number(String(id).replace(/^c/i, ''))))
            .filter((n) => Number.isInteger(n))
        : [];
      const sourcePages = Array.isArray(obj.source_pages)
        ? obj.source_pages.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      if (toks.size > 0 || chunkIds.length > 0 || sourcePages.length > 0) {
        modelClaimHints.push({ claimTokens: toks, chunkIds, sourcePages });
      }
    }
  }

  const { lines, units } = extractAnswerUnits(input.answer);
  const claimDetails: ClaimVerificationDetail[] = [];
  const citationAccumulator = new Map<
    string,
    {
      page_number: number;
      chunk_index: number;
      heading: string;
      content: string;
      terms: Set<string>;
      claims: string[];
      verification_status: 'verified' | 'visual_verified';
      maxConfidence: number;
    }
  >();

  const rewrittenLines = [...lines];

  for (const unit of units) {
    const rawLine = lines[unit.rawLineIndex];
    const inlineCitedPages = extractInlineCitedPages(rawLine);
    const claimInfo = extractClaimTokens(unit.text);
    const claimStems = new Set(claimInfo.stems);

    // Find hinted chunk IDs from modelClaims if available
    const matchedHint = modelClaimHints.find((hint) => {
      if (hint.claimTokens.size === 0 || claimStems.size === 0) return false;
      let overlap = 0;
      for (const s of claimStems) {
        if (hint.claimTokens.has(s)) overlap += 1;
      }
      return overlap >= Math.max(1, Math.floor(claimStems.size * 0.4));
    });

    const preferredPages = new Set([
      ...inlineCitedPages,
      ...(matchedHint?.sourcePages || []),
    ]);
    const preferredChunkIds = new Set(matchedHint?.chunkIds || []);

    const scoredCandidates: (ClaimCandidateScore & { isToc?: boolean })[] = [];
    for (const item of chunkIndexes) {
      const scored = scoreClaimAgainstEvidence(claimInfo, item.index, item.chunk, false);
      const isPreferredPage =
        preferredChunkIds.has(item.chunk.chunk_index) ||
        preferredPages.has(item.chunk.page_number);
      const tocPenalty = item.isToc ? -4.5 : 0;
      scoredCandidates.push({
        ...scored,
        score: scored.score + (isPreferredPage ? 0.5 : 0) + tocPenalty,
        isToc: item.isToc,
      });
    }
    for (const vItem of visualIndexes) {
      const scored = scoreClaimAgainstEvidence(claimInfo, vItem.index, vItem.syntheticChunk, true);
      scoredCandidates.push({ ...scored, isToc: false });
    }

    scoredCandidates.sort((a, b) => b.score - a.score || a.chunk.page_number - b.chunk.page_number);

    const nonTocVerified = scoredCandidates.filter(
      (candidate) => !candidate.isToc && meetsVerificationThreshold(claimInfo, candidate),
    );
    const verifiedCandidates =
      nonTocVerified.length > 0
        ? nonTocVerified
        : scoredCandidates.filter((candidate) => meetsVerificationThreshold(claimInfo, candidate));
    const bestVerified = verifiedCandidates[0];

    if (bestVerified) {
      const coveredTerms = new Set(bestVerified.matchedTerms);
      const acceptedCandidates: ClaimCandidateScore[] = [bestVerified];

      for (const extra of verifiedCandidates.slice(1)) {
        const extraChunkPages = extra.isVisualMatch
          ? [extra.chunk.page_number]
          : resolvePhysicalPagesForVerifiedChunk(extra.chunk, claimInfo, pageIndexByNumber);
        const wasCitedForClaim =
          extraChunkPages.some((p) => preferredPages.has(p)) ||
          preferredChunkIds.has(extra.chunk.chunk_index);
        const addsNewTerm = extra.matchedTerms.some((t) => !coveredTerms.has(t));
        if (wasCitedForClaim || (addsNewTerm && extra.matchedTerms.length >= 2)) {
          acceptedCandidates.push(extra);
          for (const t of extra.matchedTerms) coveredTerms.add(t);
        }
      }

      const exactPagesSet = new Set<number>();
      for (const candidate of acceptedCandidates) {
        const resolvedPages = candidate.isVisualMatch
          ? [candidate.chunk.page_number]
          : resolvePhysicalPagesForVerifiedChunk(candidate.chunk, claimInfo, pageIndexByNumber);
        for (const p of resolvedPages) exactPagesSet.add(p);
      }
      const exactPages = [...exactPagesSet].sort((a, b) => a - b);

      // Ensure inline citations on this line reflect ONLY empirically verified PDF pages
      const hadWrongCitation =
        inlineCitedPages.length > 0 &&
        inlineCitedPages.some((p) => !exactPages.includes(p));

      if (inlineCitedPages.length > 0 || matchedHint) {
        rewrittenLines[unit.rawLineIndex] = rewriteLinePageCitations(rawLine, exactPages);
      }

      const confidence = Math.min(1, Number(Math.max(bestVerified.stemCoverage, 0.35).toFixed(2)));
      const unionMatchedTerms = [...coveredTerms];
      claimDetails.push({
        claim: unit.text,
        verified: true,
        chunk_index: bestVerified.chunk.chunk_index,
        page_numbers: exactPages,
        confidence,
        matched_terms: unionMatchedTerms,
        model_cited_pages: inlineCitedPages,
        repaired_citation: hadWrongCitation,
      });

      for (const candidate of acceptedCandidates) {
        const resolvedPages = candidate.isVisualMatch
          ? [candidate.chunk.page_number]
          : resolvePhysicalPagesForVerifiedChunk(candidate.chunk, claimInfo, pageIndexByNumber);
        const candidateConf = Math.min(1, Number(Math.max(candidate.stemCoverage, 0.35).toFixed(2)));

        for (const pageNum of resolvedPages) {
          const key = `${pageNum}:${candidate.chunk.chunk_index}`;
          const existing = citationAccumulator.get(key);
          const pageSpecificContent =
            !candidate.isVisualMatch && candidate.chunk.page_end > candidate.chunk.page_number
              ? (pageContentByNumber.get(pageNum) || candidate.chunk.content)
              : candidate.chunk.content;

          if (existing) {
            for (const t of candidate.matchedTerms) existing.terms.add(t);
            if (!existing.claims.includes(unit.text)) existing.claims.push(unit.text);
            if (candidateConf > existing.maxConfidence) existing.maxConfidence = candidateConf;
          } else {
            citationAccumulator.set(key, {
              page_number: pageNum,
              chunk_index: candidate.chunk.chunk_index,
              heading: candidate.chunk.heading || '',
              content: pageSpecificContent,
              terms: new Set(candidate.matchedTerms),
              claims: [unit.text],
              verification_status: candidate.isVisualMatch ? 'visual_verified' : 'verified',
              maxConfidence: candidateConf,
            });
          }
        }
      }
    } else {
      // Strip any hallucinated inline citations from unverified statements!
      if (inlineCitedPages.length > 0) {
        rewrittenLines[unit.rawLineIndex] = rewriteLinePageCitations(rawLine, []);
      }

      claimDetails.push({
        claim: unit.text,
        verified: false,
        chunk_index: null,
        page_numbers: [],
        confidence: 0,
        matched_terms: [],
        model_cited_pages: inlineCitedPages,
        repaired_citation: inlineCitedPages.length > 0,
      });
    }
  }

  const verifiedClaims = claimDetails.filter((c) => c.verified);
  const unsupportedClaims = claimDetails.filter((c) => !c.verified);

  const citations: TutorSourceCitation[] = [...citationAccumulator.values()]
    .sort((a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index)
    .map((entry) => ({
      page_number: entry.page_number,
      printed_page: printedMap.get(entry.page_number)?.printed_page ?? null,
      chunk_index: entry.chunk_index,
      ...(entry.heading ? { heading: entry.heading } : {}),
      excerpt: extractBestSupportingExcerpt(entry.content, [...entry.terms]),
      supported_claims: entry.claims.slice(0, 6),
      verification_status: entry.verification_status,
      confidence: entry.maxConfidence,
    }));

  const verifiedPages = [...new Set(citations.map((c) => c.page_number))].sort((a, b) => a - b);

  let status: TutorVerificationSummary['status'];
  let answerSource: TutorAnswerSourceKind;
  if (verifiedClaims.length === 0) {
    status = 'unverified';
    answerSource = 'insufficient_pdf_evidence';
  } else if (unsupportedClaims.length > 0) {
    status = 'partially_verified';
    answerSource = 'pdf_partial_with_general_note';
  } else {
    status = 'verified';
    answerSource = 'pdf_verified';
  }

  return {
    cleanedAnswer: rewrittenLines.join('\n'),
    verifiedPages,
    citations,
    claimDetails,
    verifiedClaims,
    unsupportedClaims,
    summary: {
      status,
      answer_source: answerSource,
      verified_claim_count: verifiedClaims.length,
      unsupported_claim_count: unsupportedClaims.length,
      repair_attempted: false,
      repair_succeeded: false,
      verified_pages: verifiedPages,
    },
  };
}
