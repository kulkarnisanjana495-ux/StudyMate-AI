export interface RankedPdfChunk {
  page_number: number;
  chunk_index: number;
  content: string;
  score: number;
  stage: number;
}

function contextLimits(marks?: number) {
  return marks === undefined ? [6, 5600, 2] : marks <= 2 ? [6, 6000, 3] : marks <= 5 ? [10, 10000, 4] : marks <= 10 ? [14, 15000, 5] : [20, 22000, 6];
}

type SelectionExclusionReason =
  | 'empty_content'
  | 'duplicate_content'
  | 'six_chunk_limit'
  | 'two_chunks_per_page_limit'
  | '5600_character_limit';

type ScoreComparison = 'higher_or_comparable_to_selected_minimum' | 'lower_than_selected_minimum' | 'unavailable' | 'not_applicable';

export interface AnswerChunkSelectionDiagnostics {
  candidateCountBeforeSelection: number;
  uniqueContentCandidateCount: number;
  selectedChunkCount: number;
  lowestSelectedScore: number | null;
  candidates: Array<{
    candidateIndex: number;
    page: number;
    chunk: number;
    stage: number;
    score: number | null;
    selected: boolean;
    exclusionReason: SelectionExclusionReason | null;
    scoreComparedWithSelectedMinimum: ScoreComparison;
  }>;
  selectedChunks: Array<{ page: number; chunk: number; stage: number; score: number | null }>;
}

/** Select whole, high-ranked chunks while retaining page diversity and removing duplicates. */
export function selectAnswerChunks(input: RankedPdfChunk[], marks?: number): RankedPdfChunk[] {
  const [MAX_CONTEXT_CHUNKS, MAX_CONTEXT_CHARACTERS, pageLimit] = contextLimits(marks);
  const unique = new Map<string, RankedPdfChunk>();
  for (const chunk of input) {
    const normalized = chunk.content.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const previous = unique.get(normalized);
    if (!previous || chunk.stage > previous.stage || (chunk.stage === previous.stage && chunk.score > previous.score)) unique.set(normalized, chunk);
  }

  const ranked = Array.from(unique.values()).sort((a, b) => b.stage - a.stage || b.score - a.score || a.page_number - b.page_number || a.chunk_index - b.chunk_index);
  const pageCounts = new Map<number, number>();
  const selected: RankedPdfChunk[] = [];
  let characterCount = 0;
  for (const chunk of ranked) {
    if (selected.length >= MAX_CONTEXT_CHUNKS) break;
    if ((pageCounts.get(chunk.page_number) || 0) >= pageLimit) continue;
    if (characterCount + chunk.content.length > MAX_CONTEXT_CHARACTERS) continue;
    selected.push(chunk);
    pageCounts.set(chunk.page_number, (pageCounts.get(chunk.page_number) || 0) + 1);
    characterCount += chunk.content.length;
  }
  return selected;
}

/** Replays selection for development diagnostics without including source text. */
export function diagnoseAnswerChunkSelection(input: RankedPdfChunk[], marks?: number): AnswerChunkSelectionDiagnostics {
  const [MAX_CONTEXT_CHUNKS, MAX_CONTEXT_CHARACTERS, pageLimit] = contextLimits(marks);
  const candidates = input.map((chunk, candidateIndex) => ({
    chunk,
    candidateIndex,
    selected: false,
    exclusionReason: null as SelectionExclusionReason | null,
  }));
  const unique = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    const normalized = candidate.chunk.content.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    if (!normalized) {
      candidate.exclusionReason = 'empty_content';
      continue;
    }
    const previous = unique.get(normalized);
    if (!previous || candidate.chunk.stage > previous.chunk.stage ||
      (candidate.chunk.stage === previous.chunk.stage && candidate.chunk.score > previous.chunk.score)) {
      if (previous) previous.exclusionReason = 'duplicate_content';
      unique.set(normalized, candidate);
    } else {
      candidate.exclusionReason = 'duplicate_content';
    }
  }

  const ranked = Array.from(unique.values()).sort((a, b) =>
    b.chunk.stage - a.chunk.stage ||
    b.chunk.score - a.chunk.score ||
    a.chunk.page_number - b.chunk.page_number ||
    a.chunk.chunk_index - b.chunk.chunk_index);
  const pageCounts = new Map<number, number>();
  const selected: Array<(typeof candidates)[number]> = [];
  let characterCount = 0;
  for (let index = 0; index < ranked.length; index += 1) {
    const candidate = ranked[index];
    if (selected.length >= MAX_CONTEXT_CHUNKS) {
      for (const remaining of ranked.slice(index)) remaining.exclusionReason = 'six_chunk_limit';
      break;
    }
    if ((pageCounts.get(candidate.chunk.page_number) || 0) >= pageLimit) {
      candidate.exclusionReason = 'two_chunks_per_page_limit';
      continue;
    }
    if (characterCount + candidate.chunk.content.length > MAX_CONTEXT_CHARACTERS) {
      candidate.exclusionReason = '5600_character_limit';
      continue;
    }
    candidate.selected = true;
    candidate.exclusionReason = null;
    selected.push(candidate);
    pageCounts.set(candidate.chunk.page_number, (pageCounts.get(candidate.chunk.page_number) || 0) + 1);
    characterCount += candidate.chunk.content.length;
  }

  const selectedScores = selected
    .map(({ chunk }) => chunk.score)
    .filter(Number.isFinite);
  const lowestSelectedScore = selectedScores.length ? Math.min(...selectedScores) : null;
  return {
    candidateCountBeforeSelection: input.length,
    uniqueContentCandidateCount: unique.size,
    selectedChunkCount: selected.length,
    lowestSelectedScore,
    candidates: candidates.map(({ chunk, candidateIndex, selected: isSelected, exclusionReason }) => {
      const score = Number.isFinite(chunk.score) ? chunk.score : null;
      const scoreComparedWithSelectedMinimum: ScoreComparison = isSelected
        ? 'not_applicable'
        : score === null || lowestSelectedScore === null
          ? 'unavailable'
          : score >= lowestSelectedScore
            ? 'higher_or_comparable_to_selected_minimum'
            : 'lower_than_selected_minimum';
      return {
        candidateIndex,
        page: chunk.page_number,
        chunk: chunk.chunk_index,
        stage: chunk.stage,
        score,
        selected: isSelected,
        exclusionReason,
        scoreComparedWithSelectedMinimum,
      };
    }),
    selectedChunks: selected.map(({ chunk }) => ({
      page: chunk.page_number,
      chunk: chunk.chunk_index,
      stage: chunk.stage,
      score: Number.isFinite(chunk.score) ? chunk.score : null,
    })),
  };
}

/** Rejoin consecutive overlapping chunks without repeating their shared text. */
export function formatAnswerContext(chunks: RankedPdfChunk[]): string {
  const ordered = [...chunks].sort((a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index);
  const merged: Array<{ page: number; firstIndex: number; content: string }> = [];
  for (const chunk of ordered) {
    const previous = merged.at(-1);
    let content = chunk.content.trim();
    if (previous && previous.page === chunk.page_number && chunk.chunk_index === previous.firstIndex + 1) {
      const maxOverlap = Math.min(300, previous.content.length, content.length);
      let overlap = maxOverlap;
      while (overlap > 0 && previous.content.slice(-overlap).toLocaleLowerCase() !== content.slice(0, overlap).toLocaleLowerCase()) overlap -= 1;
      if (overlap >= 24) {
        previous.content += ` ${content.slice(overlap).trim()}`;
        previous.firstIndex = chunk.chunk_index;
        continue;
      }
    }
    merged.push({ page: chunk.page_number, firstIndex: chunk.chunk_index, content });
  }
  return merged.map((chunk) => `PDF page ${chunk.page}\n${chunk.content}`).join('\n\n---\n\n');
}

