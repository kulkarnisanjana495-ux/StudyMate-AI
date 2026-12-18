export interface BudgetedChunkLike {
  chunk_index: number;
  page_number: number;
  page_end: number;
  heading?: string;
  content: string;
  score?: number;
}

export interface TutorPromptComponents {
  systemInstructions: string;
  metadataHeader?: string;
  visualGuidance?: string;
  pageCitationRule?: string;
  answerContract: string;
  question: string;
  writtenAnswer?: string;
  revisionContext?: string;
  priorMessages: Array<{ role: string; content: string }>;
  chunks: BudgetedChunkLike[];
  fallbackExcerpts?: string;
  pageNumbers: number[];
  printedPageMap?: Record<number, string>;
  visualCatalog?: string;
  compactVisualCatalog?: string;
}

export interface TutorPromptSpec {
  kind: 'structured_tutor_prompt';
  components: TutorPromptComponents;
  renderedPrompt: string;
  responseSchema?: {
    name: string;
    schema: Record<string, unknown>;
  };
}

export type TutorPromptInput = string | TutorPromptSpec;

export interface ModelRequestBudgetProfile {
  provider: 'groq' | 'gemini';
  model: string;
  tpmLimit: number;
  maxTotalTokens: number;
  maxInputTokens: number;
  maxSerializedBytes: number;
  retryMaxInputTokens: number;
  retryMaxOutputTokens: number;
  maxOutputTokensCap: number;
}

export interface TutorRequestSizeMetrics {
  provider: 'groq' | 'gemini';
  model: string;
  serialized_bytes: number;
  estimated_input_tokens: number;
  reserved_output_tokens: number;
  system_prompt_chars: number;
  question_chars: number;
  pdf_context_chars: number;
  retrieved_chunk_count: number;
  deduplicated_chunk_count: number;
  history_chars: number;
  history_message_count: number;
  visual_context_chars: number;
  duplicate_context_removed: number;
  budget_adjusted: boolean;
}

export interface BudgetedPromptResult {
  prompt: string;
  maxOutputTokens: number;
  deliveredChunks?: BudgetedChunkLike[];
  deliveredPageNumbers?: number[];
  metrics: TutorRequestSizeMetrics;
}

export const GROQ_REQUEST_BUDGET: ModelRequestBudgetProfile = {
  provider: 'groq',
  model: 'openai/gpt-oss-120b',
  tpmLimit: 8_000,
  maxTotalTokens: 6_500,
  maxInputTokens: 4_200,
  maxSerializedBytes: 20_000,
  retryMaxInputTokens: 2_600,
  retryMaxOutputTokens: 1_400,
  maxOutputTokensCap: 2_300,
};

export const GEMINI_REQUEST_BUDGET: ModelRequestBudgetProfile = {
  provider: 'gemini',
  model: 'gemini-3.5-flash-lite',
  tpmLimit: 1_000_000,
  maxTotalTokens: 120_000,
  maxInputTokens: 100_000,
  maxSerializedBytes: 500_000,
  retryMaxInputTokens: 48_000,
  retryMaxOutputTokens: 8_000,
  maxOutputTokensCap: 12_000,
};

const STOP_WORDS = new Set([
  'about', 'above', 'after', 'again', 'along', 'also', 'among', 'and', 'another', 'answer',
  'basic', 'because', 'between', 'both', 'brief', 'briefly', 'compare', 'contrast', 'could',
  'define', 'describe', 'detail', 'details', 'different', 'discuss', 'distinguish', 'does',
  'during', 'each', 'either', 'explain', 'explanation', 'following', 'from', 'give', 'have',
  'help', 'include', 'including', 'into', 'list', 'many', 'marks', 'mention', 'method',
  'methods', 'more', 'most', 'note', 'notes', 'other', 'please', 'question', 'regarding',
  'short', 'should', 'some', 'state', 'such', 'technique', 'techniques', 'than', 'that',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'types',
  'under', 'using', 'very', 'what', 'when', 'where', 'which', 'while', 'with', 'working',
  'write',
]);

export function estimateTokenCount(text: string): number {
  const normalized = text.trim();
  if (!normalized) return 0;
  const words = normalized.split(/\s+/).length;
  let specialCount = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (
      code > 127 ||
      (code >= 33 && code <= 47) ||
      (code >= 58 && code <= 64) ||
      (code >= 91 && code <= 96) ||
      (code >= 123 && code <= 126)
    ) {
      specialCount += 1;
    }
  }
  const charEstimate = Math.ceil(normalized.length / 3.4);
  const structuralEstimate = Math.ceil(words * 1.32 + specialCount * 0.25);
  return Math.max(charEstimate, structuralEstimate);
}

export function measureSerializedPayloadBytes(
  provider: 'groq' | 'gemini',
  model: string,
  prompt: string,
  maxOutputTokens: number,
): number {
  const body =
    provider === 'groq'
      ? JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          max_completion_tokens: maxOutputTokens,
        })
      : JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
            maxOutputTokens,
          },
        });
  return new TextEncoder().encode(body).length;
}

function normalizeForDeduplication(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function deduplicatePdfChunkList<T extends BudgetedChunkLike>(chunks: T[]): {
  chunks: T[];
  duplicateChunksRemoved: number;
  duplicateLinesRemoved: number;
} {
  const seenChunkIndices = new Set<number>();
  const seenWholeContent = new Set<string>();
  const seenLongLines = new Set<string>();
  const result: T[] = [];
  let duplicateChunksRemoved = 0;
  let duplicateLinesRemoved = 0;

  for (const chunk of chunks) {
    if (seenChunkIndices.has(chunk.chunk_index)) {
      duplicateChunksRemoved += 1;
      continue;
    }
    const wholeNorm = normalizeForDeduplication(chunk.content);
    if (!wholeNorm || seenWholeContent.has(wholeNorm)) {
      duplicateChunksRemoved += 1;
      continue;
    }

    const lines = chunk.content.split(/\r?\n/);
    const keptLines: string[] = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== '') {
          keptLines.push('');
        }
        continue;
      }
      const lineNorm = normalizeForDeduplication(trimmed);
      if (lineNorm.length >= 36 && seenLongLines.has(lineNorm)) {
        duplicateLinesRemoved += 1;
        continue;
      }
      if (lineNorm.length >= 36) {
        seenLongLines.add(lineNorm);
      }
      keptLines.push(trimmed);
    }

    const cleanedContent = keptLines.join('\n').trim();
    if (!cleanedContent) {
      duplicateChunksRemoved += 1;
      continue;
    }
    seenChunkIndices.add(chunk.chunk_index);
    seenWholeContent.add(wholeNorm);
    result.push({ ...chunk, content: cleanedContent });
  }

  return { chunks: result, duplicateChunksRemoved, duplicateLinesRemoved };
}

export function deduplicateConversationHistory(
  priorMessages: Array<{ role: string; content: string }>,
  currentQuestion: string,
): { messages: Array<{ role: string; content: string }>; removedCount: number } {
  const currentNorm = normalizeForDeduplication(currentQuestion);
  const seenRecentUserNorms = new Set<string>();
  const deduped: Array<{ role: string; content: string }> = [];
  let removedCount = 0;
  let skipPairedAssistant = false;

  for (const msg of priorMessages) {
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!content) {
      removedCount += 1;
      continue;
    }
    const norm = normalizeForDeduplication(content);
    if (skipPairedAssistant && msg.role === 'assistant') {
      skipPairedAssistant = false;
      removedCount += 1;
      continue;
    }
    skipPairedAssistant = false;

    const prev = deduped[deduped.length - 1];
    if (prev && prev.role === msg.role && normalizeForDeduplication(prev.content) === norm) {
      removedCount += 1;
      continue;
    }
    if (msg.role === 'user' && currentNorm && norm === currentNorm) {
      removedCount += 1;
      skipPairedAssistant = true;
      continue;
    }
    if (msg.role === 'user') {
      if (seenRecentUserNorms.has(norm)) {
        removedCount += 1;
        skipPairedAssistant = true;
        continue;
      }
      seenRecentUserNorms.add(norm);
    }
    deduped.push({ role: msg.role, content });
  }

  return { messages: deduped, removedCount };
}

function trimToTokenTarget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokenCount(text) <= maxTokens) return text;
  const maxChars = Math.max(80, Math.floor(maxTokens * 3.1));
  if (text.length <= maxChars) return text;
  const sliced = text.slice(0, maxChars);
  const sentenceBreak = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf('\n'));
  const cut = sentenceBreak > maxChars * 0.55 ? sentenceBreak + 1 : maxChars;
  return sliced.slice(0, cut).trimEnd() + ' ...';
}

export function formatBudgetedConversationHistory(
  priorMessages: Array<{ role: string; content: string }>,
  currentQuestion: string,
  maxHistoryTokens: number,
): { text: string; includedCount: number; duplicateRemoved: number } {
  const { messages, removedCount } = deduplicateConversationHistory(priorMessages, currentQuestion);
  if (!messages.length || maxHistoryTokens <= 0) {
    return { text: '', includedCount: 0, duplicateRemoved: removedCount };
  }

  const recentSliceStart = Math.max(0, messages.length - 4);
  const olderTurns = messages.slice(0, recentSliceStart);
  const recentTurns = messages.slice(recentSliceStart);

  let olderSummary = '';
  let olderBudget = 0;
  if (olderTurns.length > 0 && maxHistoryTokens >= 180) {
    olderBudget = Math.floor(maxHistoryTokens * 0.28);
    const anchors = olderTurns
      .filter((m) => m.role === 'user')
      .slice(-4)
      .map((m) => m.content.replace(/\s+/g, ' ').slice(0, 90))
      .filter(Boolean);
    if (anchors.length > 0) {
      olderSummary = trimToTokenTarget(
        `Earlier covered topics: ${anchors.join(' | ')}`,
        olderBudget,
      );
    }
  }

  const recentBudget = Math.max(80, maxHistoryTokens - estimateTokenCount(olderSummary));
  const selectedRecent: string[] = [];
  let usedTokens = 0;

  for (let idx = recentTurns.length - 1; idx >= 0; idx -= 1) {
    const msg = recentTurns[idx];
    const prefix = msg.role === 'user' ? 'Student: ' : 'Tutor: ';
    const perTurnCap = msg.role === 'user' ? 140 : 180;
    const candidate = prefix + trimToTokenTarget(msg.content.replace(/\s+/g, ' '), perTurnCap);
    const candidateTokens = estimateTokenCount(candidate);

    if (usedTokens + candidateTokens <= recentBudget) {
      selectedRecent.push(candidate);
      usedTokens += candidateTokens;
    } else if (selectedRecent.length === 0) {
      selectedRecent.push(trimToTokenTarget(candidate, recentBudget));
      break;
    } else {
      break;
    }
  }

  const lines = [
    ...(olderSummary ? [olderSummary] : []),
    ...selectedRecent.reverse(),
  ];

  return {
    text: lines.join('\n'),
    includedCount: recentTurns.length + (olderSummary ? olderTurns.length : 0),
    duplicateRemoved: removedCount,
  };
}

function extractConceptTerms(question: string): string[] {
  const tokens = question
    .toLowerCase()
    .replace(/[^a-z0-9₀-₉ₓ]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return [...new Set(tokens)].slice(0, 12);
}

export function formatChunkExcerpt(
  chunk: BudgetedChunkLike,
  printedPageMap?: Record<number, string>,
): string {
  const pageLabel =
    chunk.page_end > chunk.page_number
      ? `[PDF pages ${chunk.page_number}-${chunk.page_end}]`
      : `[PDF page ${chunk.page_number}]`;
  const printedLabel = printedPageMap?.[chunk.page_number];
  const chunkMeta = printedLabel
    ? `Chunk ID: c${chunk.chunk_index} | Printed textbook page: ${printedLabel} (cite PDF page ${chunk.page_number})`
    : `Chunk ID: c${chunk.chunk_index}`;
  const headingLine = chunk.heading ? `Section: ${chunk.heading}\n` : '';
  return `${pageLabel}\n${chunkMeta}\n${headingLine}${chunk.content}`;
}

export function selectChunksWithinTokenBudget<T extends BudgetedChunkLike>(
  rawChunks: T[],
  question: string,
  maxExcerptTokens: number,
  printedPageMap?: Record<number, string>,
): {
  excerpts: string;
  selectedChunks: T[];
  pageNumbers: number[];
  duplicateRemovedCount: number;
} {
  const deduped = deduplicatePdfChunkList(rawChunks);
  const candidates = [...deduped.chunks];
  const duplicateRemovedCount = deduped.duplicateChunksRemoved + deduped.duplicateLinesRemoved;

  if (!candidates.length || maxExcerptTokens <= 0) {
    return { excerpts: '', selectedChunks: [], pageNumbers: [], duplicateRemovedCount };
  }

  candidates.sort(
    (a, b) =>
      (b.score ?? 0) - (a.score ?? 0) ||
      a.page_number - b.page_number ||
      a.chunk_index - b.chunk_index,
  );

  const conceptTerms = extractConceptTerms(question);
  const conceptPriorityMap = new Map<number, T>();

  // Step 1: Guarantee coverage across distinct concept terms / distinct pages first.
  for (const term of conceptTerms) {
    const match = candidates.find((chunk) => {
      if (conceptPriorityMap.has(chunk.chunk_index)) return false;
      const haystack = `${chunk.heading || ''} ${chunk.content}`.toLowerCase();
      return haystack.includes(term);
    });
    if (match) {
      conceptPriorityMap.set(match.chunk_index, match);
    }
  }

  const conceptChunks = [...conceptPriorityMap.values()];
  const supportingChunks = candidates.filter((chunk) => !conceptPriorityMap.has(chunk.chunk_index));

  const selectedMap = new Map<number, T>();
  let usedTokens = 0;

  // Pass 1: Allocate a balanced initial slice to each distinct concept chunk so no single
  // verbose chunk can crowd out other required concepts/pages.
  const conceptSlots = Math.max(1, Math.min(conceptChunks.length, 6));
  const perConceptInitialCap = Math.max(180, Math.floor((maxExcerptTokens * 0.85) / conceptSlots));

  for (const chunk of conceptChunks) {
    const remaining = maxExcerptTokens - usedTokens;
    if (remaining < 90 && selectedMap.size > 0) break;
    const targetTokens =
      conceptChunks.length > 1
        ? Math.min(perConceptInitialCap, Math.max(90, remaining))
        : Math.max(90, remaining);
    const fullTokens = estimateTokenCount(formatChunkExcerpt(chunk));
    const fittedChunk =
      fullTokens <= targetTokens
        ? chunk
        : { ...chunk, content: trimToTokenTarget(chunk.content, Math.max(70, targetTokens - 22)) };
    selectedMap.set(chunk.chunk_index, fittedChunk);
    usedTokens += estimateTokenCount(formatChunkExcerpt(fittedChunk));
  }

  // Pass 2: Expand truncated concept chunks if leftover budget remains, then append supporting chunks.
  for (const chunk of [...conceptChunks, ...supportingChunks]) {
    const remaining = maxExcerptTokens - usedTokens;
    if (remaining < 90 && selectedMap.size > 0) break;

    const existing = selectedMap.get(chunk.chunk_index);
    const fullTokens = estimateTokenCount(formatChunkExcerpt(chunk));
    if (existing) {
      const existingTokens = estimateTokenCount(formatChunkExcerpt(existing));
      const delta = fullTokens - existingTokens;
      if (delta > 0 && delta <= remaining) {
        selectedMap.set(chunk.chunk_index, chunk);
        usedTokens += delta;
      }
      continue;
    }

    if (fullTokens <= remaining || selectedMap.size === 0) {
      const fitted =
        fullTokens <= Math.max(90, remaining)
          ? chunk
          : { ...chunk, content: trimToTokenTarget(chunk.content, Math.max(70, remaining - 22)) };
      selectedMap.set(chunk.chunk_index, fitted);
      usedTokens += estimateTokenCount(formatChunkExcerpt(fitted));
    }
  }

  const selected = [...selectedMap.values()];
  selected.sort((a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index);

  const pages = new Set<number>();
  for (const chunk of selected) {
    for (let p = chunk.page_number; p <= chunk.page_end; p += 1) {
      pages.add(p);
    }
  }

  return {
    excerpts: selected.map((chunk) => formatChunkExcerpt(chunk, printedPageMap)).join('\n\n'),
    selectedChunks: selected,
    pageNumbers: [...pages].sort((a, b) => a - b),
    duplicateRemovedCount,
  };
}

function assembleStructuredPromptText(input: {
  components: TutorPromptComponents;
  contextText: string;
  excerpts: string;
  pageNumbers: number[];
  visualCatalog: string;
}): string {
  const c = input.components;
  return [
    c.systemInstructions,
    c.metadataHeader || '',
    c.visualGuidance || '',
    c.pageNumbers.length > 0 || input.pageNumbers.length > 0
      ? `Cite only supplied page numbers: ${(input.pageNumbers.length ? input.pageNumbers : c.pageNumbers).join(', ') || 'none'}.`
      : c.pageCitationRule || '',
    input.contextText ? 'Conversation history for follow-up context:\n' + input.contextText : '',
    c.answerContract,
    'Current student question: ' + c.question,
    c.writtenAnswer
      ? 'Complete Final Written Answer (AUTHORITATIVE SOURCE OF TRUTH — represent every component, stage, condition, branch, and relationship accurately):\n' +
        c.writtenAnswer
      : '',
    c.revisionContext || '',
    input.excerpts ? 'Relevant PDF excerpts:\n' + input.excerpts : '',
    input.visualCatalog ? 'Retrieved PDF Diagrams and Visuals:\n' + input.visualCatalog : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function computeEffectiveMaxOutputTokens(
  requestedMaxOutputTokens: number,
  estimatedInputTokens: number,
  profile: ModelRequestBudgetProfile,
  isRetryReduction: boolean,
): number {
  const baseCap = isRetryReduction
    ? Math.min(requestedMaxOutputTokens, profile.retryMaxOutputTokens)
    : Math.min(requestedMaxOutputTokens, profile.maxOutputTokensCap);

  if (profile.provider === 'gemini') return Math.max(100, baseCap);
  const remaining = profile.maxTotalTokens - estimatedInputTokens;
  if (remaining <= 0) return Math.min(baseCap, 900);
  return Math.max(Math.min(baseCap, 900), Math.min(baseCap, remaining));
}

function compactFlatPromptString(prompt: string, targetInputTokens: number): {
  prompt: string;
  adjusted: boolean;
} {
  if (estimateTokenCount(prompt) <= targetInputTokens) {
    return { prompt, adjusted: false };
  }

  // Split around PDF excerpts if present so system instructions & question are preserved intact.
  const markerCandidate = ['Relevant PDF excerpts:\n', 'PDF excerpts:\n']
    .map((m) => ({ marker: m, index: prompt.indexOf(m) }))
    .find((entry) => entry.index !== -1);
  if (!markerCandidate) {
    return { prompt: trimToTokenTarget(prompt, targetInputTokens), adjusted: true };
  }

  const excerptMarker = markerCandidate.index;
  const prefix = prompt.slice(0, excerptMarker + markerCandidate.marker.length);
  const suffixStart = prompt.indexOf('\n\nRetrieved PDF Diagrams', excerptMarker);
  const excerptBody = suffixStart === -1
    ? prompt.slice(excerptMarker + markerCandidate.marker.length)
    : prompt.slice(excerptMarker + markerCandidate.marker.length, suffixStart);
  const suffix = suffixStart === -1 ? '' : prompt.slice(suffixStart);

  const fixedTokens = estimateTokenCount(prefix) + estimateTokenCount(suffix);
  const remainingForExcerpts = Math.max(300, targetInputTokens - fixedTokens);

  const pageBlocks = excerptBody.split(/\n{2,}(?=\[PDF page)/);
  const keptBlocks: string[] = [];
  let usedTokens = 0;

  for (const block of pageBlocks) {
    const blockTokens = estimateTokenCount(block);
    if (keptBlocks.length === 0 || usedTokens + blockTokens <= remainingForExcerpts) {
      keptBlocks.push(keptBlocks.length === 0 && blockTokens > remainingForExcerpts
        ? trimToTokenTarget(block, remainingForExcerpts)
        : block);
      usedTokens += Math.min(blockTokens, remainingForExcerpts);
    }
  }

  return {
    prompt: prefix + keptBlocks.join('\n\n') + suffix,
    adjusted: true,
  };
}

export function fitTutorPromptToBudget(
  input: TutorPromptInput,
  requestedMaxOutputTokens: number,
  profile: ModelRequestBudgetProfile,
  options: { isRetryReduction?: boolean } = {},
): BudgetedPromptResult {
  const targetInputTokens = options.isRetryReduction
    ? profile.retryMaxInputTokens
    : profile.maxInputTokens;

  if (typeof input === 'string') {
    const rawTokens = estimateTokenCount(input);
    const compacted = compactFlatPromptString(input, targetInputTokens);
    const inputTokens = estimateTokenCount(compacted.prompt);
    const effectiveOutput = computeEffectiveMaxOutputTokens(
      requestedMaxOutputTokens,
      inputTokens,
      profile,
      Boolean(options.isRetryReduction),
    );
    const serializedBytes = measureSerializedPayloadBytes(
      profile.provider,
      profile.model,
      compacted.prompt,
      effectiveOutput,
    );

    return {
      prompt: compacted.prompt,
      maxOutputTokens: effectiveOutput,
      metrics: {
        provider: profile.provider,
        model: profile.model,
        serialized_bytes: serializedBytes,
        estimated_input_tokens: inputTokens,
        reserved_output_tokens: effectiveOutput,
        system_prompt_chars: compacted.prompt.length,
        question_chars: 0,
        pdf_context_chars: 0,
        retrieved_chunk_count: 0,
        deduplicated_chunk_count: 0,
        history_chars: 0,
        history_message_count: 0,
        visual_context_chars: 0,
        duplicate_context_removed: rawTokens > inputTokens ? 1 : 0,
        budget_adjusted: compacted.adjusted || effectiveOutput !== requestedMaxOutputTokens,
      },
    };
  }

  const c = input.components;
  const fixedHeader = [
    c.systemInstructions,
    c.metadataHeader || '',
    c.visualGuidance || '',
    c.answerContract,
    'Current student question: ' + c.question,
    c.writtenAnswer
      ? 'Complete Final Written Answer (AUTHORITATIVE SOURCE OF TRUTH):\n' + c.writtenAnswer
      : '',
    c.revisionContext || '',
  ].filter(Boolean).join('\n\n');
  const fixedTokens = estimateTokenCount(fixedHeader) + 32;
  const remainingTokens = Math.max(400, targetInputTokens - fixedTokens);

  const hasPdf = c.chunks.length > 0 || Boolean(c.fallbackExcerpts);
  const visualMaxTokens = options.isRetryReduction ? 180 : 420;
  let visualCatalogText = options.isRetryReduction
    ? (c.compactVisualCatalog || c.visualCatalog || '')
    : (c.visualCatalog || '');
  if (estimateTokenCount(visualCatalogText) > visualMaxTokens) {
    visualCatalogText = trimToTokenTarget(visualCatalogText, visualMaxTokens);
  }
  const visualTokens = estimateTokenCount(visualCatalogText);

  const historyShare = hasPdf
    ? (options.isRetryReduction ? 0.14 : 0.18)
    : 0.85;
  const historyBudget = c.priorMessages.length > 0
    ? Math.max(120, Math.floor((remainingTokens - visualTokens) * historyShare))
    : 0;
  const historyResult = formatBudgetedConversationHistory(
    c.priorMessages,
    c.question,
    historyBudget,
  );
  const historyTokens = estimateTokenCount(historyResult.text);

  const excerptBudget = hasPdf
    ? Math.max(350, remainingTokens - visualTokens - historyTokens)
    : 0;

  let finalExcerpts = '';
  let keptChunksCount = 0;
  let dedupDuplicates = 0;
  let finalPages = c.pageNumbers;
  let deliveredChunks: BudgetedChunkLike[] = [];

  if (c.chunks.length > 0) {
    const chunkFit = selectChunksWithinTokenBudget(c.chunks, c.question, excerptBudget, c.printedPageMap);
    finalExcerpts = chunkFit.excerpts;
    keptChunksCount = chunkFit.selectedChunks.length;
    deliveredChunks = chunkFit.selectedChunks;
    dedupDuplicates = chunkFit.duplicateRemovedCount;
    finalPages = [...new Set([
      ...chunkFit.pageNumbers,
      ...c.pageNumbers.filter((p) => finalExcerpts.includes(`[PDF page ${p}]`) || finalExcerpts.includes(`[PDF pages ${p}-`)),
    ])].sort((a, b) => a - b);
    if (!finalPages.length) finalPages = c.pageNumbers;
  } else if (c.fallbackExcerpts) {
    finalExcerpts = trimToTokenTarget(c.fallbackExcerpts, excerptBudget);
    keptChunksCount = finalExcerpts ? 1 : 0;
  }

  let assembled = assembleStructuredPromptText({
    components: c,
    contextText: historyResult.text,
    excerpts: finalExcerpts,
    pageNumbers: finalPages,
    visualCatalog: visualCatalogText,
  });

  let inputTokens = estimateTokenCount(assembled);
  let effectiveOutput = computeEffectiveMaxOutputTokens(
    requestedMaxOutputTokens,
    inputTokens,
    profile,
    Boolean(options.isRetryReduction),
  );
  let serializedBytes = measureSerializedPayloadBytes(
    profile.provider,
    profile.model,
    assembled,
    effectiveOutput,
  );

  // Final token and byte guard (without ever touching system instructions or current question).
  if ((serializedBytes > profile.maxSerializedBytes || inputTokens > targetInputTokens) && finalExcerpts.length > 500) {
    const byteRatio = profile.maxSerializedBytes / Math.max(serializedBytes, 1);
    const tokenRatio = targetInputTokens / Math.max(inputTokens, 1);
    const ratio = Math.min(byteRatio, tokenRatio);
    const tightenedTokens = Math.max(250, Math.floor(estimateTokenCount(finalExcerpts) * ratio * 0.85));
    const reFit = c.chunks.length > 0
      ? selectChunksWithinTokenBudget(c.chunks, c.question, tightenedTokens, c.printedPageMap)
      : null;
    finalExcerpts = reFit ? reFit.excerpts : trimToTokenTarget(finalExcerpts, tightenedTokens);
    if (reFit) {
      keptChunksCount = reFit.selectedChunks.length;
      deliveredChunks = reFit.selectedChunks;
      finalPages = reFit.pageNumbers.length ? reFit.pageNumbers : finalPages;
    }
    assembled = assembleStructuredPromptText({
      components: c,
      contextText: historyResult.text,
      excerpts: finalExcerpts,
      pageNumbers: finalPages,
      visualCatalog: visualCatalogText,
    });
    inputTokens = estimateTokenCount(assembled);
    effectiveOutput = computeEffectiveMaxOutputTokens(
      requestedMaxOutputTokens,
      inputTokens,
      profile,
      Boolean(options.isRetryReduction),
    );
    serializedBytes = measureSerializedPayloadBytes(
      profile.provider,
      profile.model,
      assembled,
      effectiveOutput,
    );
  }

  return {
    prompt: assembled,
    maxOutputTokens: effectiveOutput,
    deliveredChunks,
    deliveredPageNumbers: finalPages,
    metrics: {
      provider: profile.provider,
      model: profile.model,
      serialized_bytes: serializedBytes,
      estimated_input_tokens: inputTokens,
      reserved_output_tokens: effectiveOutput,
      system_prompt_chars:
        c.systemInstructions.length + (c.metadataHeader?.length || 0) +
        (c.visualGuidance?.length || 0) + c.answerContract.length,
      question_chars: c.question.length,
      pdf_context_chars: finalExcerpts.length,
      retrieved_chunk_count: c.chunks.length,
      deduplicated_chunk_count: keptChunksCount,
      history_chars: historyResult.text.length,
      history_message_count: historyResult.includedCount,
      visual_context_chars: visualCatalogText.length,
      duplicate_context_removed: dedupDuplicates + historyResult.duplicateRemoved,
      budget_adjusted:
        Boolean(options.isRetryReduction) ||
        assembled.length !== input.renderedPrompt.length ||
        effectiveOutput !== requestedMaxOutputTokens,
    },
  };
}
