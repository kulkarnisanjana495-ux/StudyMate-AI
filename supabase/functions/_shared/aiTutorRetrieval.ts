import {
  buildStructuredDocumentChunks,
  type StructuredTutorChunk,
} from './aiTutorChunking.ts';
import { deduplicatePdfChunkList } from './aiTutorBudget.ts';
import {
  extractRequestedPageNumbers,
  isDiagramOrDrawRequest,
  type TutorPdfVisualRecord,
} from './aiTutorVisuals.ts';

export interface SemanticChunkMatch {
  chunk_index?: number;
  page_number: number;
  page_end?: number;
  heading?: string;
  content: string;
  similarity: number;
}

export interface RetrievalDiagnostics {
  strategy: 'hybrid_semantic_lexical' | 'lexical_chunks' | 'fallback_expanded' | 'none';
  indexed_chunk_count: number;
  retrieved_chunk_count: number;
  top_scores: number[];
  core_term_coverage: number;
  selected_pages: number[];
  fallback_triggered: boolean;
  fallback_reason: string | null;
  semantic_matches_count: number;
}

export interface RetrievedTutorContext {
  chunks: Array<StructuredTutorChunk & { score: number }>;
  excerpts: string;
  pageNumbers: number[];
  hasEvidence: boolean;
  diagnostics: RetrievalDiagnostics;
}

const QUESTION_BOILERPLATE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'what', 'when', 'where', 'which', 'who', 'whom', 'whose',
  'why', 'how', 'explain', 'explaining', 'explanation', 'describe', 'describing', 'discuss',
  'discussing', 'define', 'defining', 'differentiate', 'distinguish', 'compare', 'contrast',
  'difference', 'differences', 'list', 'enumerate', 'mention', 'state', 'name', 'draw', 'sketch',
  'illustrate', 'write', 'short', 'note', 'notes', 'brief', 'briefly', 'detail', 'details',
  'detailed', 'elaborate', 'typical', 'involved', 'various', 'different', 'suitable', 'respect',
  'reference', 'context', 'meant', 'term', 'pdf', 'textbook', 'uploaded', 'document', 'question',
  'answer', 'please', 'tell', 'show', 'neat', 'labelled', 'labeled', 'following', 'below',
  'above', 'given', 'marks', 'mark', 'using', 'used', 'make', 'create', 'into', 'onto', 'upon',
  'about', 'between', 'among', 'their', 'there', 'these', 'those', 'this', 'that', 'they',
  'them', 'then', 'than', 'have', 'has', 'had', 'does', 'did', 'are', 'was', 'were', 'been',
  'being', 'can', 'could', 'will', 'would', 'should', 'may', 'might', 'must', 'also', 'only',
  'such', 'some', 'any', 'all', 'each', 'every', 'both', 'very', 'more', 'most', 'other',
  'one', 'two', 'three', 'four', 'five', 'page', 'pages', 'pg', 'fig', 'figure',
  'mcq', 'mcqs', 'multiple', 'choice', 'objective', 'quiz', 'exam', 'oriented', 'important',
  'explanations', 'answers', 'answer', 'without', 'revealing', 'showing', 'end', 'bottom',
  'repeating', 'previous', 'ones', 'generate', 'give', 'prepare', 'another', 'next',
]);

// Generic academic cue terms that help disambiguate sections inside the right topic
// without letting Table-of-Contents pages dominate over real technical nouns.
const STRUCTURAL_CUE_TERMS = new Set([
  'advantage', 'advantages', 'disadvantage', 'disadvantages', 'merit', 'merits',
  'demerit', 'demerits', 'limitation', 'limitations', 'benefit', 'benefits',
  'working', 'work', 'principle', 'principles', 'design', 'operation', 'procedure',
  'mechanism', 'diagram', 'flowchart', 'circuit', 'architecture', 'component',
  'components', 'classification', 'type', 'types', 'application', 'applications',
  'feature', 'features', 'property', 'properties', 'formula', 'equation', 'equations',
  'step', 'steps', 'process', 'processes', 'technique', 'techniques', 'method',
  'methods', 'example', 'examples', 'definition', 'significance', 'importance',
  'purpose', 'role', 'function', 'functions', 'structure', 'construction',
]);

const SHORT_DOMAIN_TOKENS = new Set([
  'ph', 'co', 'o2', 'n2', 'h2', 'ac', 'dc', 'uv', 'ir', 'os', 'db', 'ai', 'ml',
  'io', '2d', '3d', 'pm', 'hc', 'so', 'no', 'er', 'rf', 'op', 'alu', 'cpu', 'sql',
]);

const SAFE_ACADEMIC_SYNONYMS: Record<string, string[]> = {
  advantages: ['merits', 'benefits'],
  advantage: ['merit', 'benefit'],
  merits: ['advantages', 'benefits'],
  benefits: ['advantages', 'merits'],
  disadvantages: ['demerits', 'limitations', 'drawbacks'],
  disadvantage: ['demerit', 'limitation', 'drawback'],
  demerits: ['disadvantages', 'limitations'],
  limitations: ['disadvantages', 'drawbacks', 'constraints'],
  working: ['operation', 'mechanism', 'principle'],
  operation: ['working', 'functioning'],
  mechanism: ['working', 'action'],
  train: ['apparatus', 'assembly', 'setup', 'arrangement'],
  particulate: ['particle', 'particles', 'aerosol', 'dust'],
  particle: ['particulate', 'particles'],
  particles: ['particulate', 'aerosol', 'dust'],
  collection: ['collect', 'collector', 'capture', 'removal'],
  collector: ['collect', 'collection'],
  precipitator: ['precipitation', 'esp', 'electrostatic'],
  pollutants: ['emissions', 'contaminants', 'effluents'],
  pollutant: ['emission', 'contaminant'],
  flue: ['stack', 'chimney', 'exhaust'],
  stack: ['chimney', 'flue'],
  chimney: ['stack', 'flue'],
  gaseous: ['gas', 'vapour', 'vapor', 'effluent'],
  absorption: ['absorber', 'absorbent', 'absorb', 'scrubbing', 'scrubber'],
  absorber: ['absorption', 'absorbent'],
  adsorption: ['adsorber', 'adsorbent', 'adsorb', 'activated carbon'],
  adsorber: ['adsorption', 'adsorbent'],
  condensation: ['condenser', 'condense'],
  condenser: ['condensation', 'condense'],
  combustion: ['incineration', 'incinerator', 'thermal oxidation', 'flare', 'afterburner'],
  incineration: ['combustion', 'thermal oxidation'],
  vocs: ['voc', 'volatile organic'],
  voc: ['vocs', 'volatile organic'],
  database: ['dbms', 'relational'],
  dbms: ['database'],
  normalization: ['normal', 'nf', '1nf', '2nf', '3nf', 'bcnf'],
  diagram: ['figure', 'schematic', 'illustration'],
  circuit: ['schematic', 'network'],
  velocity: ['speed'],
  filtration: ['filter', 'baghouse'],
  filter: ['filtration', 'baghouse'],
  impingement: ['impinger', 'impaction'],
  impinger: ['impingement'],
  cyclone: ['centrifugal'],
};

const REFERENTIAL_WORDS_REGEX = /\b(it|its|this|that|these|those|they|them|above|same|mentioned)\b/i;

const UNICODE_SUB_SUP_MAP: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  'ₓ': 'x', 'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o',
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
};

export function normalizeChemicalAndCompoundTerms(text: string): string {
  const asciiSubSup = text
    .replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]+)\}/gi, '$1')
    .replace(/\\(?:frac|dfrac|tfrac)\{([^{}]+)\}\{([^{}]+)\}/gi, ' $1 $2 ')
    .replace(/\\(?:sqrt|bar|hat|vec)\{([^{}]+)\}/gi, ' $1 ')
    .replace(/\\(?:eta|alpha|beta|gamma|delta|theta|lambda|mu|rho|sigma|omega|phi|psi)\b/gi, ' ')
    .replace(/([A-Za-z0-9]+)_\{?([A-Za-z0-9]+)\}?/g, '$1$2')
    .replace(/[₀₁₂₃₄₅₆₇₈₉ₓₐₑₒ⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => UNICODE_SUB_SUP_MAP[ch] || ch);
  return asciiSubSup
    .toLowerCase()
    .replace(/\bso\s*[-_]?\s*2\b/g, 'so2')
    .replace(/\bno\s*[-_]?\s*(?:x|2)\b/g, (m) => m.replace(/[\s_-]+/g, ''))
    .replace(/\bco\s*[-_]?\s*2\b/g, 'co2')
    .replace(/\bo\s*[-_]?\s*3\b/g, 'o3')
    .replace(/\bpm\s*[-_]?\s*(10|2\.5|25)\b/g, (_, d) => `pm${d.replace('.', '')}`)
    .replace(/([a-z]{2,})-([a-z]{2,})/g, '$1$2 $1 $2')
    .replace(/\bh2\s*so4\b/g, 'h2so4');
}

export function stemToken(word: string): string {
  if (word.length <= 3) return word;
  let w = word;
  if (w.endsWith('ations') && w.length > 7) w = w.slice(0, -6) + 'e';
  else if (w.endsWith('ation') && w.length > 6) w = w.slice(0, -5) + 'e';
  else if (w.endsWith('ities') && w.length > 6) w = w.slice(0, -5) + 'y';
  else if (w.endsWith('ments') && w.length > 6) w = w.slice(0, -5);
  else if (w.endsWith('ment') && w.length > 5) w = w.slice(0, -4);
  else if (w.endsWith('ings') && w.length > 6) w = w.slice(0, -4);
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ied') && w.length > 5) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('es') && w.length > 4 && !w.endsWith('ses') && !w.endsWith('ces')) w = w.slice(0, -2);
  else if (w.endsWith('es') && w.length > 5 && w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('ly') && w.length > 5) w = w.slice(0, -2);
  else if (w.endsWith('ers') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('er') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && w.length > 3 && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    w = w.slice(0, -1);
  }
  return w;
}

export function tokenizeTextForIndex(text: string): string[] {
  const normalized = normalizeChemicalAndCompoundTerms(text);
  const rawTokens = normalized.match(/[a-z0-9]+/g) || [];
  return rawTokens.filter((token) => token.length >= 3 || SHORT_DOMAIN_TOKENS.has(token));
}

export interface NormalizedSearchQuery {
  rawQuery: string;
  coreTerms: Array<{ term: string; stem: string; weight: number }>;
  cueTerms: Array<{ term: string; stem: string; weight: number }>;
  bigrams: string[];
  comparisonGroups: [string[], string[]] | null;
  requestedPages: number[];
  wantsDiagram: boolean;
}

export function extractComparisonGroups(question: string): [string[], string[]] | null {
  const cleaned = question.replace(/[?.!]+$/g, '').trim();
  const match =
    cleaned.match(/\b(?:compare|differentiate\s+between|distinguish\s+between|differences?\s+between|contrast)\s+(.+?)\s+(?:and|vs\.?|versus|with)\s+(.+)$/i) ||
    cleaned.match(/^\s*(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i);
  if (!match) return null;

  const leftTokens = tokenizeTextForIndex(match[1])
    .filter((t) => !QUESTION_BOILERPLATE_STOPWORDS.has(t) && !STRUCTURAL_CUE_TERMS.has(t));
  const rightTokens = tokenizeTextForIndex(match[2])
    .filter((t) => !QUESTION_BOILERPLATE_STOPWORDS.has(t) && !STRUCTURAL_CUE_TERMS.has(t));

  if (!leftTokens.length || !rightTokens.length) return null;
  return [
    [...new Set(leftTokens)],
    [...new Set(rightTokens)],
  ];
}

const EXPLICIT_FOLLOW_UP_REGEX =
  /^\s*(?:why\b|how\b|what\s+about\b|what\s+if\b|explain\s+(?:it|this|that|them|more|again)\b|describe\s+(?:it|this|that|them)\b|compare\s+(?:them|these|those)\b|give\s+(?:me\s+)?another\s+example\b|(?:list|explain|state|discuss|elaborate)\s+(?:its|their|the\s+above)\b)|\b(?:the\s+(?:above|same|previous|latter|former)\s+(?:concept|method|process|technique|device|topic)|mentioned\s+(?:above|earlier)|its\s+[a-z]{3,}|their\s+[a-z]{3,})\b/i;

export function resolveSearchQueryWithContext(
  question: string,
  priorMessages: Array<{ role: string; content: string }> = [],
): string {
  const trimmed = question.trim();
  if (!priorMessages.length) return trimmed;

  const baseTokens = tokenizeTextForIndex(trimmed).filter(
    (t) => !QUESTION_BOILERPLATE_STOPWORDS.has(t) && !STRUCTURAL_CUE_TERMS.has(t),
  );
  const isShortPronounFollowUp = baseTokens.length <= 2 && REFERENTIAL_WORDS_REGEX.test(trimmed);
  const isReferential = baseTokens.length <= 1 || isShortPronounFollowUp || EXPLICIT_FOLLOW_UP_REGEX.test(trimmed);
  if (!isReferential) return trimmed;

  const recentUser = [...priorMessages].reverse().find((m) => m.role === 'user' && m.content.trim());
  if (!recentUser) return trimmed;

  const anchorTokens = tokenizeTextForIndex(recentUser.content)
    .filter((t) => !QUESTION_BOILERPLATE_STOPWORDS.has(t) && !STRUCTURAL_CUE_TERMS.has(t))
    .slice(0, 6);

  if (!anchorTokens.length) return trimmed;
  return `${trimmed} ${anchorTokens.join(' ')}`.trim();
}

export function normalizeAcademicQuery(question: string): NormalizedSearchQuery {
  const tokens = tokenizeTextForIndex(question);
  const coreSeen = new Set<string>();
  const cueSeen = new Set<string>();
  const coreTerms: Array<{ term: string; stem: string; weight: number }> = [];
  const cueTerms: Array<{ term: string; stem: string; weight: number }> = [];
  const nonStopSequence: string[] = [];

  for (const token of tokens) {
    if (QUESTION_BOILERPLATE_STOPWORDS.has(token)) continue;
    nonStopSequence.push(token);

    if (STRUCTURAL_CUE_TERMS.has(token)) {
      if (!cueSeen.has(token)) {
        cueSeen.add(token);
        cueTerms.push({ term: token, stem: stemToken(token), weight: 0.35 });
      }
      continue;
    }

    if (!coreSeen.has(token)) {
      coreSeen.add(token);
      coreTerms.push({ term: token, stem: stemToken(token), weight: 1.0 });
    }
  }

  // Build consecutive content bigrams for exact technical phrases ("stack sampling", "isokinetic sampling", "sampling train")
  const bigrams: string[] = [];
  for (let i = 0; i + 1 < nonStopSequence.length; i += 1) {
    const a = nonStopSequence[i];
    const b = nonStopSequence[i + 1];
    if (!STRUCTURAL_CUE_TERMS.has(a) || !STRUCTURAL_CUE_TERMS.has(b)) {
      bigrams.push(`${a} ${b}`);
    }
  }

  return {
    rawQuery: question,
    coreTerms,
    cueTerms,
    bigrams: [...new Set(bigrams)],
    comparisonGroups: extractComparisonGroups(question),
    requestedPages: extractRequestedPageNumbers(question),
    wantsDiagram: isDiagramOrDrawRequest(question),
  };
}

function expandNormalizedQueryForFallback(query: NormalizedSearchQuery): NormalizedSearchQuery {
  const extraCore = [...query.coreTerms];
  const seen = new Set(extraCore.map((item) => item.term));

  for (const item of [...query.coreTerms, ...query.cueTerms]) {
    const synonyms = SAFE_ACADEMIC_SYNONYMS[item.term] || SAFE_ACADEMIC_SYNONYMS[item.stem] || [];
    for (const syn of synonyms) {
      const clean = syn.toLowerCase().trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        extraCore.push({ term: clean, stem: stemToken(clean), weight: 0.65 });
      }
    }
  }

  return {
    ...query,
    coreTerms: extraCore,
  };
}

export function isLikelyTocOrIndexChunk(content: string): boolean {
  const dotLeaders = (content.match(/\.{4,}\s*\d+/g) || []).length;
  if (dotLeaders >= 3) return true;
  const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 6) {
    const numberedTocLines = lines.filter((line) => /^\d+(?:\.\d+)*\s+.+\s+\d{1,3}$/.test(line)).length;
    if (numberedTocLines >= 4 && numberedTocLines / lines.length >= 0.45) return true;
  }
  return false;
}

interface IndexedChunkEntry {
  chunk: StructuredTutorChunk;
  bodyTokens: Set<string>;
  bodyStems: Map<string, number>;
  headingTokens: Set<string>;
  headingStems: Set<string>;
  visualTextLower: string;
  normalizedFullLower: string;
  isTocLike: boolean;
}

function scoreChunksHybrid(
  entries: IndexedChunkEntry[],
  idfByStem: Map<string, number>,
  query: NormalizedSearchQuery,
  semanticByChunkKey: Map<string, number>,
): Array<{
  entry: IndexedChunkEntry;
  score: number;
  coreMatchedCount: number;
  lexicalScore: number;
  semanticScore: number;
}> {
  const coreDenominator = Math.max(1, query.coreTerms.length);
  const allTerms = [...query.coreTerms, ...query.cueTerms];

  const results: Array<{
    entry: IndexedChunkEntry;
    score: number;
    coreMatchedCount: number;
    lexicalScore: number;
    semanticScore: number;
  }> = [];

  for (const entry of entries) {
    let lexicalScore = 0;
    let coreMatchedCount = 0;
    let explicitBoost = 0;
    let semanticScore = 0;
    let matchedHeadingHit = false;
    let bigramHitCount = 0;
    let maxCoreStemTf = 0;

    // 1. Explicit page request boost
    for (const reqPage of query.requestedPages) {
      if (reqPage >= entry.chunk.page_number && reqPage <= entry.chunk.page_end) {
        explicitBoost += 18;
      }
    }

    // 2. Semantic embedding contribution (if computed)
    const semanticKey = `${entry.chunk.page_number}:${entry.chunk.chunk_index}`;
    const rawSem = semanticByChunkKey.get(semanticKey);
    if (typeof rawSem === 'number' && Number.isFinite(rawSem) && rawSem > 0.28) {
      semanticScore = Math.max(0, (rawSem - 0.28) / 0.72) * 14;
    }

    // 3. Weighted IDF + field matching (exact token vs stem + heading + visual boost)
    for (const item of allTerms) {
      const idf = idfByStem.get(item.stem) ?? 1.2;
      const inBodyExact = entry.bodyTokens.has(item.term);
      const stemTf = entry.bodyStems.get(item.stem) || 0;
      const inHeadingExact = entry.headingTokens.has(item.term);
      const inHeadingStem = entry.headingStems.has(item.stem);
      const inVisual = entry.visualTextLower ? entry.visualTextLower.includes(item.term) : false;

      if (!inBodyExact && stemTf === 0 && !inHeadingExact && !inHeadingStem && !inVisual) {
        continue;
      }

      if (item.weight >= 0.8) {
        coreMatchedCount += 1;
        if (stemTf > maxCoreStemTf) maxCoreStemTf = stemTf;
        if (inHeadingExact || inHeadingStem || inVisual) matchedHeadingHit = true;
      }

      // Saturating TF (BM25-style)
      const tfFactor = stemTf > 0 ? (stemTf * 2.2) / (stemTf + 1.2) : 0.75;
      let termPoints = idf * item.weight * tfFactor;
      if (inBodyExact) termPoints *= 1.18;
      if (inHeadingExact) termPoints += idf * item.weight * 1.9;
      else if (inHeadingStem) termPoints += idf * item.weight * 1.3;
      if (inVisual) termPoints += idf * item.weight * (query.wantsDiagram ? 1.8 : 0.9);

      lexicalScore += termPoints;
    }

    // 4. Multi-word bigram / technical phrase boost (exact + stemmed)
    for (const bigram of query.bigrams) {
      if (entry.normalizedFullLower.includes(bigram)) {
        lexicalScore += 3.6;
        bigramHitCount += 1;
      } else {
        const stemmedBigram = bigram
          .split(' ')
          .map((part) => stemToken(part))
          .join(' ');
        if (stemmedBigram && entry.normalizedFullLower.includes(stemmedBigram)) {
          lexicalScore += 2.2;
          bigramHitCount += 1;
        }
      }
    }

    // Reject pure cue-word matches (e.g. only "advantages" or "working") when zero core topic terms match
    if (explicitBoost === 0 && semanticScore === 0 && query.coreTerms.length > 0 && coreMatchedCount === 0) {
      continue;
    }

    // Reject single incidental word noise on multi-term unrelated queries when no semantic/explicit match exists
    if (
      explicitBoost === 0 &&
      semanticScore === 0 &&
      query.coreTerms.length >= 3 &&
      coreMatchedCount < 2 &&
      !matchedHeadingHit &&
      bigramHitCount === 0 &&
      maxCoreStemTf < 2
    ) {
      continue;
    }

    // 5. Core-concept coverage ratio bonus (rewards chunks covering multiple core query terms together)
    if (query.coreTerms.length > 0 && coreMatchedCount > 0) {
      const coverageRatio = coreMatchedCount / coreDenominator;
      lexicalScore *= 0.75 + coverageRatio * 0.75;
    }

    // 6. Downrank Table-of-Contents / index pages unless requested explicitly
    if (entry.isTocLike && explicitBoost === 0) {
      lexicalScore *= 0.25;
    }

    const totalScore = explicitBoost + lexicalScore + semanticScore;
    if (totalScore > 0) {
      results.push({
        entry,
        score: totalScore,
        coreMatchedCount,
        lexicalScore,
        semanticScore,
      });
    }
  }

  results.sort(
    (a, b) =>
      b.score - a.score ||
      b.coreMatchedCount - a.coreMatchedCount ||
      a.entry.chunk.page_number - b.entry.chunk.page_number ||
      a.entry.chunk.chunk_index - b.entry.chunk.chunk_index,
  );

  return results;
}

function buildVisualTextByPage(visuals: TutorPdfVisualRecord[]): Map<number, string> {
  const map = new Map<number, string>();
  for (const v of visuals) {
    const existing = map.get(v.page_number) || '';
    const text = [v.title, v.caption, v.description, v.ocr_text, v.visual_type]
      .filter(Boolean)
      .join(' ');
    map.set(v.page_number, normalizeChemicalAndCompoundTerms(`${existing} ${text}`).trim());
  }
  return map;
}

/**
 * Full hybrid RAG retrieval for AI Tutor:
 * - Uses structure-aware chunks (stored or derived on-the-fly from pages)
 * - Combines weighted BM25/IDF lexical matching, stem normalization, heading & bigram boosts,
 *   visual OCR matching, and optional pgvector semantic similarity
 * - Guarantees coverage of both sides in compare/differentiate questions
 * - Automatically triggers safe expanded-synonym fallback when primary retrieval is empty/weak
 * - Preserves continuity via adjacent neighbor chunks without cutting off multi-page explanations
 */
export function retrieveHybridTutorContext(input: {
  pages: Array<{ page_number: number; content: string }>;
  chunks?: StructuredTutorChunk[];
  question: string;
  priorMessages?: Array<{ role: string; content: string }>;
  visuals?: TutorPdfVisualRecord[];
  matchedVisuals?: TutorPdfVisualRecord[];
  semanticMatches?: SemanticChunkMatch[];
  maxTotalChars?: number;
  maxPrimaryChunks?: number;
  forceExpandedFallback?: boolean;
}): RetrievedTutorContext {
  const visuals = input.visuals || [];
  const matchedVisuals = input.matchedVisuals || [];
  const semanticMatches = input.semanticMatches || [];
  const maxTotalChars = input.maxTotalChars ?? 22000;
  const maxPrimaryChunks = input.maxPrimaryChunks ?? 10;

  const baseChunks =
    input.chunks && input.chunks.length > 0
      ? input.chunks
      : buildStructuredDocumentChunks(input.pages);

  if (baseChunks.length === 0) {
    return {
      chunks: [],
      excerpts: '',
      pageNumbers: [],
      hasEvidence: false,
      diagnostics: {
        strategy: 'none',
        indexed_chunk_count: 0,
        retrieved_chunk_count: 0,
        top_scores: [],
        core_term_coverage: 0,
        selected_pages: [],
        fallback_triggered: false,
        fallback_reason: 'no_indexed_chunks',
        semantic_matches_count: semanticMatches.length,
      },
    };
  }

  const effectiveQuestion = resolveSearchQueryWithContext(input.question, input.priorMessages);
  const query = normalizeAcademicQuery(effectiveQuestion);

  if (!query.coreTerms.length && !query.cueTerms.length && !query.requestedPages.length) {
    return {
      chunks: [],
      excerpts: '',
      pageNumbers: [],
      hasEvidence: false,
      diagnostics: {
        strategy: 'none',
        indexed_chunk_count: baseChunks.length,
        retrieved_chunk_count: 0,
        top_scores: [],
        core_term_coverage: 0,
        selected_pages: [],
        fallback_triggered: false,
        fallback_reason: 'empty_query_terms',
        semantic_matches_count: semanticMatches.length,
      },
    };
  }

  const visualTextByPage = buildVisualTextByPage(visuals);

  const entries: IndexedChunkEntry[] = baseChunks.map((chunk) => {
    const bodyToks = tokenizeTextForIndex(chunk.content);
    const headingToks = tokenizeTextForIndex(chunk.heading);
    const bodyStems = new Map<string, number>();
    for (const tok of bodyToks) {
      const s = stemToken(tok);
      bodyStems.set(s, (bodyStems.get(s) || 0) + 1);
    }
    const headingStems = new Set(headingToks.map(stemToken));
    const visualLower = visualTextByPage.get(chunk.page_number) || '';
    const normalizedFullLower = normalizeChemicalAndCompoundTerms(
      `${chunk.heading} ${chunk.content} ${visualLower}`,
    );

    return {
      chunk,
      bodyTokens: new Set(bodyToks),
      bodyStems,
      headingTokens: new Set(headingToks),
      headingStems,
      visualTextLower: visualLower,
      normalizedFullLower,
      isTocLike: isLikelyTocOrIndexChunk(chunk.content),
    };
  });

  // Compute corpus IDF across chunks
  const dfByStem = new Map<string, number>();
  for (const entry of entries) {
    const chunkUniqueStems = new Set([...entry.bodyStems.keys(), ...entry.headingStems]);
    for (const stem of chunkUniqueStems) {
      dfByStem.set(stem, (dfByStem.get(stem) || 0) + 1);
    }
  }
  const N = entries.length;
  const idfByStem = new Map<string, number>();
  for (const [stem, df] of dfByStem.entries()) {
    idfByStem.set(stem, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  }

  // Map semantic vector matches to chunks cleanly with deterministic sort order
  const orderedSemanticMatches = [...semanticMatches].sort(
    (a, b) =>
      b.similarity - a.similarity ||
      a.page_number - b.page_number ||
      (a.chunk_index ?? 0) - (b.chunk_index ?? 0),
  );
  const semanticByChunkKey = new Map<string, number>();
  for (const match of orderedSemanticMatches) {
    if (typeof match.chunk_index === 'number') {
      semanticByChunkKey.set(`${match.page_number}:${match.chunk_index}`, match.similarity);
    } else {
      for (const entry of entries) {
        if (entry.chunk.page_number === match.page_number) {
          const key = `${entry.chunk.page_number}:${entry.chunk.chunk_index}`;
          const prev = semanticByChunkKey.get(key) || 0;
          if (match.similarity > prev) semanticByChunkKey.set(key, match.similarity);
        }
      }
    }
  }

  let ranked = scoreChunksHybrid(entries, idfByStem, query, semanticByChunkKey);

  const topCoverage =
    ranked.length > 0 && query.coreTerms.length > 0
      ? ranked[0].coreMatchedCount / query.coreTerms.length
      : ranked.length > 0
        ? 1
        : 0;

  let fallbackTriggered = false;
  let fallbackReason: string | null = null;

  const shouldTriggerFallback =
    input.forceExpandedFallback ||
    ranked.length === 0 ||
    (query.coreTerms.length >= 2 && topCoverage < 0.4 && semanticMatches.length === 0) ||
    (ranked.length > 0 && ranked[0].entry.isTocLike && ranked[0].coreMatchedCount < query.coreTerms.length);

  if (shouldTriggerFallback) {
    const expandedQuery = expandNormalizedQueryForFallback(query);
    if (expandedQuery.coreTerms.length > query.coreTerms.length || input.forceExpandedFallback) {
      fallbackTriggered = true;
      fallbackReason = input.forceExpandedFallback
        ? 'llm_evidence_recovery'
        : ranked.length === 0
          ? 'empty_primary_results'
          : 'weak_primary_coverage';
      const fallbackRanked = scoreChunksHybrid(entries, idfByStem, expandedQuery, semanticByChunkKey);
      if (fallbackRanked.length > ranked.length || (fallbackRanked[0]?.score || 0) > (ranked[0]?.score || 0)) {
        ranked = fallbackRanked;
      }
    }
  }

  // If no chunk matched at all (unless matchedVisuals exist for explicit page/figure request)
  if (ranked.length === 0 && matchedVisuals.length === 0) {
    return {
      chunks: [],
      excerpts: '',
      pageNumbers: [],
      hasEvidence: false,
      diagnostics: {
        strategy: fallbackTriggered ? 'fallback_expanded' : 'none',
        indexed_chunk_count: entries.length,
        retrieved_chunk_count: 0,
        top_scores: [],
        core_term_coverage: 0,
        selected_pages: [],
        fallback_triggered: fallbackTriggered,
        fallback_reason: fallbackReason || 'no_relevant_match',
        semantic_matches_count: semanticMatches.length,
      },
    };
  }

  // Select top chunks, ensuring both entities are covered for comparison questions
  const chosenMap = new Map<number, { entry: IndexedChunkEntry; score: number }>();

  const addEntry = (entry: IndexedChunkEntry, score: number) => {
    if (!chosenMap.has(entry.chunk.chunk_index)) {
      chosenMap.set(entry.chunk.chunk_index, { entry, score });
    }
  };

  if (query.comparisonGroups) {
    const [leftGroup, rightGroup] = query.comparisonGroups;
    const scoreForGroup = (group: string[]) =>
      ranked.find((item) =>
        group.some((tok) => item.entry.bodyStems.has(stemToken(tok)) || item.entry.headingStems.has(stemToken(tok))),
      );
    const leftBest = scoreForGroup(leftGroup);
    const rightBest = scoreForGroup(rightGroup);
    if (leftBest) addEntry(leftBest.entry, leftBest.score);
    if (rightBest) addEntry(rightBest.entry, rightBest.score);
  }

  for (const item of ranked.slice(0, maxPrimaryChunks)) {
    addEntry(item.entry, item.score);
  }

  // Multi-topic coverage guarantee: if the question asks for multiple specific methods or compounds
  // (e.g. absorption, adsorption, condensation, combustion), ensure the strongest matching chunk
  // for each covered core term is represented rather than crowded out by a single dense page.
  if (query.coreTerms.length >= 3) {
    const sortedCoreByRarity = [...query.coreTerms].sort(
      (a, b) => (idfByStem.get(b.stem) ?? 1) - (idfByStem.get(a.stem) ?? 1),
    );
    let extraAdded = 0;
    for (const termItem of sortedCoreByRarity) {
      if (extraAdded >= 4) break;
      const alreadyCovered = [...chosenMap.values()].some(
        ({ entry }) =>
          !entry.isTocLike &&
          (entry.bodyTokens.has(termItem.term) ||
            entry.bodyStems.has(termItem.stem) ||
            entry.headingStems.has(termItem.stem)),
      );
      if (alreadyCovered) continue;

      const candidate = ranked.find(
        (item) =>
          !item.entry.isTocLike &&
          (item.entry.bodyTokens.has(termItem.term) ||
            item.entry.bodyStems.has(termItem.stem) ||
            item.entry.headingStems.has(termItem.stem)),
      );
      if (candidate) {
        addEntry(candidate.entry, Math.max(candidate.score, (ranked[0]?.score || 5) * 0.65));
        extraAdded += 1;
      }
    }
  }

  // Guarantee text chunks for pages that have strongly matched visual diagrams
  for (const visual of matchedVisuals) {
    const pageChunk = entries.find((e) => e.chunk.page_number === visual.page_number);
    if (pageChunk) {
      addEntry(pageChunk, (ranked[0]?.score || 5) * 0.85);
    }
  }

  // Neighbor stitching: include immediate next continuation chunk (and previous chunk on fallback recovery)
  // when it belongs to the same heading or adjacent page so multi-page answers are never cut in half!
  const chunkByIndex = new Map(entries.map((e) => [e.chunk.chunk_index, e]));
  const topAnchors = ranked.slice(0, input.forceExpandedFallback ? 4 : 3);
  for (const anchor of topAnchors) {
    const next = chunkByIndex.get(anchor.entry.chunk.chunk_index + 1);
    if (
      next &&
      !next.isTocLike &&
      (input.forceExpandedFallback ||
        next.chunk.heading === anchor.entry.chunk.heading ||
        next.chunk.page_number <= anchor.entry.chunk.page_end + 1)
    ) {
      addEntry(next, anchor.score * 0.72);
    }
    if (input.forceExpandedFallback) {
      const prev = chunkByIndex.get(anchor.entry.chunk.chunk_index - 1);
      if (prev && !prev.isTocLike) {
        addEntry(prev, anchor.score * 0.68);
      }
    }
  }

  // Enforce total character budget by relevance order, never truncating a selected chunk to empty
  const prioritized = [...chosenMap.values()].sort((a, b) => b.score - a.score);
  const selectedWithinBudget: Array<StructuredTutorChunk & { score: number }> = [];
  let usedChars = 0;

  for (const { entry, score } of prioritized) {
    const chunkLen = entry.chunk.content.length;
    if (selectedWithinBudget.length === 0) {
      selectedWithinBudget.push({
        ...entry.chunk,
        content: entry.chunk.content.slice(0, maxTotalChars),
        score,
      });
      usedChars += Math.min(chunkLen, maxTotalChars);
      continue;
    }
    if (usedChars + chunkLen <= maxTotalChars) {
      selectedWithinBudget.push({ ...entry.chunk, score });
      usedChars += chunkLen;
    }
  }

  // Sort selected chunks in natural reading order and remove duplicated overlapping lines/paragraphs
  selectedWithinBudget.sort(
    (a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index,
  );
  const deduplicatedSelection = deduplicatePdfChunkList(selectedWithinBudget).chunks;

  const pageSet = new Set<number>();
  for (const chunk of deduplicatedSelection) {
    for (let p = chunk.page_number; p <= chunk.page_end; p += 1) {
      pageSet.add(p);
    }
  }
  for (const v of matchedVisuals) {
    pageSet.add(v.page_number);
  }
  const pageNumbers = [...pageSet].sort((a, b) => a - b);

  const excerpts = deduplicatedSelection
    .map((chunk) => {
      const pageLabel =
        chunk.page_end > chunk.page_number
          ? `[PDF pages ${chunk.page_number}-${chunk.page_end}]`
          : `[PDF page ${chunk.page_number}]`;
      const headingLine = chunk.heading ? `Section: ${chunk.heading}\n` : '';
      return `${pageLabel}\n${headingLine}${chunk.content}`;
    })
    .join('\n\n');

  const finalCoverage =
    ranked.length > 0 && query.coreTerms.length > 0
      ? Number((ranked[0].coreMatchedCount / query.coreTerms.length).toFixed(2))
      : ranked.length > 0
        ? 1
        : 0;

  return {
    chunks: selectedWithinBudget,
    excerpts,
    pageNumbers,
    hasEvidence: pageNumbers.length > 0 && selectedWithinBudget.length > 0,
    diagnostics: {
      strategy: fallbackTriggered
        ? 'fallback_expanded'
        : semanticMatches.length > 0
          ? 'hybrid_semantic_lexical'
          : 'lexical_chunks',
      indexed_chunk_count: entries.length,
      retrieved_chunk_count: selectedWithinBudget.length,
      top_scores: ranked.slice(0, 4).map((r) => Number(r.score.toFixed(2))),
      core_term_coverage: finalCoverage,
      selected_pages: pageNumbers,
      fallback_triggered: fallbackTriggered,
      fallback_reason: fallbackReason,
      semantic_matches_count: semanticMatches.length,
    },
  };
}
