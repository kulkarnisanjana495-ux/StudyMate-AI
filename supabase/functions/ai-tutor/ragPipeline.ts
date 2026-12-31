import { tutorOutputBudget } from '../_shared/academicDepth.ts';
import {visualFollowUp} from '../_shared/aiTutorVisuals.ts';
import {locateEvidenceFigure} from '../_shared/aiTutorFigureEvidence.ts';
import { buildStructuredDocumentChunks, type StructuredTutorChunk } from '../_shared/aiTutorChunking.ts';
import {
  buildDirectMcqAnswerPrompt,
  buildDirectMcqPromptComponents,
  buildTutorAnswerPrompt,
  buildTutorPromptComponents,
  type TutorSourcePage,
} from './answerGeneration.ts';
import {
  detectDirectMcqRequest,
  extractDirectMcqTopic,
  extractPreviousMcqStems,
  formatDirectMcqsMarkdown,
  normalizeDirectMcqBatch,
  rebalanceDirectMcqAnswerIndices,
  type DirectMcqAnswerStyle,
  type DirectMcqQuestion,
} from '../_shared/aiTutorDirectMcq.ts';
import type { TutorOutputIntent } from '../_shared/aiTutorIntent.ts';
import {
  fitTutorPromptToBudget,
  formatBudgetedConversationHistory,
  GROQ_REQUEST_BUDGET,
  type BudgetedChunkLike,
  type TutorPromptInput,
  type TutorPromptSpec,
} from '../_shared/aiTutorBudget.ts';
import {
  detectPrintedPageMap,
  verifyTutorAnswerEvidence,
  type TutorSourceCitation,
  type TutorVerificationSummary,
} from '../_shared/aiTutorEvidence.ts';
import {
  retrieveHybridTutorContext,
  resolveSearchQueryWithContext,
  type RetrievedTutorContext,
  type SemanticChunkMatch,
} from '../_shared/aiTutorRetrieval.ts';
import {
  retrieveRelevantVisuals, selectMessageVisuals, normalizeVisualQuestion,
  classifyDiagramRequest,
  enforceManualDiagramGuidanceAnswer,
  type TutorMessageVisual,
  type TutorPdfVisualRecord,
} from '../_shared/aiTutorVisuals.ts';
import { selectTutorAnswer } from './answerSelection.ts';

const SEMANTIC_SEARCH_TIMEOUT_MS = 4500;

function sampleDistributedChunksForPdfMcqs(
  allChunks: StructuredTutorChunk[],
  maxCount = 10,
): Array<StructuredTutorChunk & { score: number }> {
  if (!allChunks.length) return [];
  const step = Math.max(1, Math.floor(allChunks.length / maxCount));
  const picked: Array<StructuredTutorChunk & { score: number }> = [];
  for (let i = 0; i < allChunks.length && picked.length < maxCount; i += step) {
    picked.push({ ...allChunks[i], score: 5 });
  }
  return picked;
}

function resolveResponseSelection(
  hasPdf: boolean,
  hasEvidence: boolean,
  generated: Record<string, unknown>,
  directMcq: ReturnType<typeof detectDirectMcqRequest>,
  overrideMcqs?: DirectMcqQuestion[] | null,
): {
  answer: string;
  insufficientEvidence: boolean;
  mcqs: DirectMcqQuestion[] | null;
  verificationTargetAnswer: string;
} {
  if (directMcq.isDirectMcq) {
    const mcqs = overrideMcqs ?? normalizeDirectMcqBatch(generated.questions).questions;
    if (mcqs && mcqs.length > 0 && generated.insufficient_evidence !== true && (!hasPdf || hasEvidence)) {
      const claimLines = mcqs
        .map((q) => `- ${q.question} ${q.options[q.correct_index]}. ${q.explanation}`)
        .join('\n');
      return {
        answer: formatDirectMcqsMarkdown(mcqs, directMcq.answerStyle),
        insufficientEvidence: false,
        mcqs,
        verificationTargetAnswer: claimLines,
      };
    }
  }
  const base = selectTutorAnswer(hasPdf, hasEvidence, generated);
  return {
    ...base,
    mcqs: null,
    verificationTargetAnswer: base.answer,
  };
}

export interface TutorRagExecutionInput {
  documentId?: string | null;
  question: string;
  originalQuestion?: string | null;
  originalMarksRequested?: string | null;
  marks?: number | null;
  intentOverride?: TutorOutputIntent | null;
  mcqCountOverride?: number | null;
  mcqAnswerStyleOverride?: DirectMcqAnswerStyle | null;
  originalOutputIntent?: TutorOutputIntent | null;
  originalMcqCount?: number | null;
  expertise: 'beginner' | 'intermediate' | 'expert';
  hasPdf: boolean;
  documentStatus?: string | null;
  priorMessages: Array<{ role: string; content: string }>;
  pages: TutorSourcePage[];
  chunks?: StructuredTutorChunk[];
  visuals?: TutorPdfVisualRecord[];
  findSemanticMatches?: (searchQuery: string) => Promise<SemanticChunkMatch[]>;
  generateJson: (prompt: string, maxOutputTokens: number) => Promise<Record<string, unknown>>;
  generateJsonWithSpec?: (promptInput: TutorPromptInput, maxOutputTokens: number) => Promise<Record<string, unknown>>;
  planDiagram?: (promptInput: TutorPromptInput, maxOutputTokens: number) => Promise<Record<string, unknown>>;
  logStage?: (stage: string, details: Record<string, string | number | boolean | null>) => void;
}

export type TutorRagExecutionResult =
  | {
      status: 'indexing_incomplete';
    }
  | {
      status: 'incomplete_mcq_count';
      requestedCount: number;
      generatedCount: number;
    }
  | {
      status: 'ok';
      answer: string;
      sourcePages: number[];
      sourceVisuals: TutorMessageVisual[];
      sourceCitations: TutorSourceCitation[];
      verificationSummary: TutorVerificationSummary;
      insufficientEvidence: boolean;
      structuredDiagram?: Record<string, unknown> | null;
      diagramError?: null;
      diagnostics: {
        document_id: string | null;
        document_status: string;
        extracted_page_count: number;
        indexed_chunk_count: number;
        retrieved_chunk_count: number;
        retrieved_chunk_ids: string;
        retrieved_page_numbers: string;
        retrieval_scores: string;
        top_score: number | null;
        selected_source_pages: string;
        fallback_retrieval_triggered: boolean;
        secondary_llm_retry_triggered: boolean;
        answer_from_pdf_evidence: boolean;
        retrieval_strategy: string;
        semantic_search_timed_out: boolean;
        evidence_validation_status: string;
        answer_source: string;
        repair_attempted: boolean;
        repair_succeeded: boolean;
      };
      timingsMs?: {
        semantic_search_ms: number;
        hybrid_context_ms: number;
        ai_provider_ms: number;
        rag_total_ms: number;
      };
    };

function redactSafeQuestionExcerpt(question: string): string {
  return question
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:gsk_|AIza|eyJ)[A-Za-z0-9._-]{8,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function summarizeVisualCandidatePages(visuals: TutorPdfVisualRecord[]): number[] {
  return [...new Set(visuals.map((v) => v.page_number))];
}

function sameNumberSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((n) => setB.has(n));
}

function resolveDeliveredChunks(
  response: Record<string, unknown> | undefined,
  budgetedChunks: BudgetedChunkLike[] | undefined,
  retrievalChunks: Array<StructuredTutorChunk & { score: number }>,
): Array<StructuredTutorChunk & { score?: number }> {
  const providerDelivered =
    response &&
    (response as Record<symbol, unknown>)[Symbol.for('aiTutor.deliveredChunks')] as
      | BudgetedChunkLike[]
      | undefined;
  const chosen = providerDelivered && providerDelivered.length > 0 ? providerDelivered : budgetedChunks;
  if (!chosen || chosen.length === 0) return retrievalChunks;
  const byIndex = new Map(retrievalChunks.map((c) => [c.chunk_index, c]));
  return chosen.map(bc => ({...bc, heading:bc.heading ?? byIndex.get(bc.chunk_index)?.heading ?? ''}));
}

export function formatPriorConversationContext(
  priorMessages: Array<{ role: string; content: string }>,
  maxTotalChars = 3600,
): string {
  const approxTokenLimit = Math.max(80, Math.floor(maxTotalChars / 3.4));
  return formatBudgetedConversationHistory(priorMessages, '', approxTokenLimit).text.slice(0, maxTotalChars);
}

export async function executeTutorRagGeneration(
  input: TutorRagExecutionInput,
): Promise<TutorRagExecutionResult> {
  const ragStartedAt = Date.now();
  const visuals = input.visuals || [];
  const chunks = input.chunks || [];

  if (input.hasPdf && input.pages.length === 0 && chunks.length === 0) {
    input.logStage?.('pdf_index_incomplete', {
      document_id: input.documentId || null,
      document_status: input.documentStatus || 'unknown',
      extracted_page_count: 0,
      indexed_chunk_count: 0,
    });
    return { status: 'indexing_incomplete' };
  }

  const detectedDirectMcq = detectDirectMcqRequest(input.question, input.priorMessages, {
    originalQuestion: input.originalQuestion,
    originalMarksRequested: input.originalMarksRequested,
    originalOutputIntent: input.originalOutputIntent,
    originalMcqCount: input.originalMcqCount,
  });

  const resolvedMcqCount =
    typeof input.mcqCountOverride === 'number' &&
    Number.isInteger(input.mcqCountOverride) &&
    input.mcqCountOverride >= 1 &&
    input.mcqCountOverride <= 30
      ? input.mcqCountOverride
      : detectedDirectMcq.count;

  const directMcq =
    input.intentOverride === 'mcq'
      ? {
          ...detectedDirectMcq,
          isDirectMcq: true,
          isInteractiveQuiz: false,
          count: resolvedMcqCount,
          hasExplicitCount: true,
          answerStyle: input.mcqAnswerStyleOverride ?? detectedDirectMcq.answerStyle,
          topic:
            detectedDirectMcq.topic ||
            extractDirectMcqTopic(input.question) ||
            input.question.replace(/[?.!]+$/, '').trim().slice(0, 140),
          hasExplicitTopic:
            detectedDirectMcq.hasExplicitTopic ||
            Boolean(extractDirectMcqTopic(input.question) || input.question.trim()),
        }
      : input.intentOverride === 'explanation'
        ? {
            ...detectedDirectMcq,
            isDirectMcq: false,
            isInteractiveQuiz: false,
          }
        : {
            ...detectedDirectMcq,
            count: resolvedMcqCount,
            ...(input.mcqAnswerStyleOverride ? { answerStyle: input.mcqAnswerStyleOverride } : {}),
          };

  const effectiveExpertise =
    directMcq.isDirectMcq && directMcq.difficultyOverride
      ? directMcq.difficultyOverride
      : input.expertise;
  const previousMcqStems = directMcq.isDirectMcq
    ? extractPreviousMcqStems(input.priorMessages)
    : [];
  const requestedMaxOutputTokens = directMcq.isDirectMcq
    ? Math.min(7000, Math.max(2400, directMcq.count * 260))
    : tutorOutputBudget(input.marks, input.question, input.hasPdf);

  const printedMap = input.hasPdf ? detectPrintedPageMap(input.pages) : new Map();
  const printedLabelRecord: Record<number, string> = {};
  for (const [pdfPage, entry] of printedMap.entries()) {
    if (entry.printed_page) {
      printedLabelRecord[pdfPage] = entry.printed_page;
    }
  }

  const diagramRequestMode = directMcq.isDirectMcq ? 'none' : classifyDiagramRequest(input.question);
  const needsDiagram = diagramRequestMode !== 'none';
  const retrievalQuestion =
    directMcq.isDirectMcq && directMcq.hasExplicitTopic && directMcq.topic
      ? directMcq.topic
      : input.question;
  const previous = [...input.priorMessages].reverse().find(m => m.role === 'user'&&!visualFollowUp(m.content));
  const followUp = visualFollowUp(input.question) || !/\b(?:diagram|figure|image|sketch) (?:of|for)\b/i.test(input.question) && /^(?:(?:can|could) you )?(?:draw|show|give|generate|illustrate|explain|sketch)\b.{0,28}\b(?:it|its|this|that|better diagram|the (?:labelled |labeled )?(?:diagram|figure|image))\b/.test(normalizeVisualQuestion(input.question));
  const contextSketch=needsDiagram && /^(?:please )?(?:explain )?(?:with |using )?(?:a |an |the )?(?:neat |labelled |labeled )*(?:sketch|figure|diagram|illustration)[.!?]*$/.test(normalizeVisualQuestion(input.question));
  const diagramQuestion = previous && (followUp || contextSketch) ? previous.content.slice(0,600)+'\nFollow-up: '+input.question : input.question;
  const searchQuery = resolveSearchQueryWithContext(followUp || contextSketch ? diagramQuestion : retrievalQuestion, input.priorMessages);

  const semanticStartedAt = Date.now();
  let semanticMatches: SemanticChunkMatch[] = [];
  let semanticSearchTimedOut = false;
  if (input.hasPdf && input.findSemanticMatches) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const raceResult = await Promise.race([
        input.findSemanticMatches(searchQuery).then((matches) => ({ timedOut: false, matches })),
        new Promise<{ timedOut: true; matches: SemanticChunkMatch[] }>((resolve) => {
          timeoutId = setTimeout(
            () => resolve({ timedOut: true, matches: [] }),
            SEMANTIC_SEARCH_TIMEOUT_MS,
          );
        }),
      ]);
      semanticSearchTimedOut = raceResult.timedOut;
      semanticMatches = raceResult.matches;
    } catch {
      semanticMatches = [];
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }
  const semanticSearchMs = Date.now() - semanticStartedAt;

  const candidates = !input.hasPdf || !needsDiagram ? [] :
    retrieveRelevantVisuals(visuals, input.pages, searchQuery, 12);
  // Semantic matches nominate figures for inspection only. A page match alone cannot select one.
  if (input.hasPdf && needsDiagram) {
    for (const match of semanticMatches.slice(0,4)) {
      for (const visual of visuals) {
        if (Math.abs(visual.page_number-match.page_number)>1 || !visual.caption && !visual.ocr_text && !visual.description) continue;
        if (!candidates.some(c=>c.visual.id===visual.id)) candidates.push({visual,score:0,matchedTerms:[],explicitPageMatch:false});
      }
    }
  }
  const ranked = candidates.map(candidate => ({
    ...candidate, score: candidate.score + 5 * Math.max(0,...semanticMatches
      .filter(match=>Math.abs(match.page_number-candidate.visual.page_number)<=1)
      .map(match=>match.similarity/(1+Math.abs(match.page_number-candidate.visual.page_number))))
  })).sort((a,b)=>b.score-a.score);
  const matchedVisuals = ranked.slice(0,6).map(item=>item.visual);
  const hybridStartedAt = Date.now();
  let retrieval: RetrievedTutorContext = input.hasPdf
    ? retrieveHybridTutorContext({
        pages: input.pages,
        chunks,
        question: retrievalQuestion,
        priorMessages: input.priorMessages,
        visuals,
        matchedVisuals,
        semanticMatches,
        maxTotalChars: 16000,
        maxPrimaryChunks: 10,
      })
    : {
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
          fallback_reason: null,
          semantic_matches_count: 0,
        },
      };

  // Broad PDF-wide MCQ requests ("Generate 5 MCQs from this PDF" / "5 more MCQs") without a specific
  // topic keyword sample chunks cleanly across the document instead of failing on empty query terms.
  if (
    directMcq.isDirectMcq &&
    input.hasPdf &&
    !retrieval.hasEvidence &&
    !directMcq.hasExplicitTopic
  ) {
    const candidatePool = chunks.length > 0 ? chunks : buildStructuredDocumentChunks(input.pages);
    const sampled = sampleDistributedChunksForPdfMcqs(candidatePool, 10);
    if (sampled.length > 0) {
      const sampledPages = [...new Set(sampled.map((c) => c.page_number))].sort((a, b) => a - b);
      retrieval = {
        chunks: sampled,
        excerpts: sampled
          .map((chunk) => `[PDF page ${chunk.page_number}]\nChunk ID: c${chunk.chunk_index}\n${chunk.content}`)
          .join('\n\n'),
        pageNumbers: sampledPages,
        hasEvidence: true,
        diagnostics: {
          ...retrieval.diagnostics,
          strategy: 'fallback_expanded',
          indexed_chunk_count: candidatePool.length,
          retrieved_chunk_count: sampled.length,
          top_scores: sampled.slice(0, 4).map((c) => c.score),
          selected_pages: sampledPages,
          fallback_triggered: true,
          fallback_reason: 'pdf_wide_mcq_sampling',
        },
      };
    }
  }

  const hybridContextMs = Date.now() - hybridStartedAt;
  const contextText = formatPriorConversationContext(input.priorMessages, 3600);

  let pageNumbers = [...new Set(retrieval.pageNumbers)].sort((a, b) => a - b);

  const buildPromptSpecForRetrieval = (
    currentRetrieval: RetrievedTutorContext,
    currentPages: number[],
    currentVisuals: TutorPdfVisualRecord[],
    overrideQuestion?: string,
    mcqOverrides?: {
      count?: number;
      extraStems?: string[];
      validationFeedback?: string[];
    },
  ): TutorPromptSpec => {
    const questionText = overrideQuestion ?? input.question;
    if (directMcq.isDirectMcq) {
      const targetCount = mcqOverrides?.count ?? directMcq.count;
      const mergedStems = [
        ...previousMcqStems,
        ...(mcqOverrides?.extraStems || []),
      ];
      const mcqParts = buildDirectMcqPromptComponents({
        question: questionText,
        topic: directMcq.topic,
        count: targetCount,
        answerStyle: directMcq.answerStyle,
        expertise: effectiveExpertise,
        examOriented: directMcq.examOriented,
        previousMcqStems: mergedStems,
        validationFeedback: mcqOverrides?.validationFeedback,
        hasPdf: input.hasPdf,
        pageNumbers: currentPages,
        printedPageMap: printedLabelRecord,
        visuals: currentVisuals,
      });
      const renderedPrompt = buildDirectMcqAnswerPrompt({
        question: questionText,
        topic: directMcq.topic,
        count: targetCount,
        answerStyle: directMcq.answerStyle,
        expertise: effectiveExpertise,
        examOriented: directMcq.examOriented,
        previousMcqStems: mergedStems,
        validationFeedback: mcqOverrides?.validationFeedback,
        hasPdf: input.hasPdf,
        context: contextText,
        excerpts: currentRetrieval.excerpts,
        pageNumbers: currentPages,
        printedPageMap: printedLabelRecord,
        visuals: currentVisuals,
      });
      return {
        kind: 'structured_tutor_prompt',
        components: {
          ...mcqParts,
          question: questionText,
          priorMessages: input.priorMessages,
          chunks: currentRetrieval.chunks,
          fallbackExcerpts: currentRetrieval.excerpts,
          pageNumbers: currentPages,
          printedPageMap: printedLabelRecord,
        },
        renderedPrompt,
      };
    }

    const parts = buildTutorPromptComponents({
      question: questionText,
      marks: input.marks,
      expertise: effectiveExpertise,
      hasPdf: input.hasPdf,
      pageNumbers: currentPages,
      printedPageMap: printedLabelRecord,
      visuals: currentVisuals,
      diagramRequestMode,
    });
    const renderedPrompt = buildTutorAnswerPrompt({
      question: questionText,
      marks: input.marks,
      expertise: effectiveExpertise,
      hasPdf: input.hasPdf,
      context: contextText,
      excerpts: currentRetrieval.excerpts,
      pageNumbers: currentPages,
      visuals: currentVisuals,
      diagramRequestMode,
    });
    return {
      kind: 'structured_tutor_prompt',
      components: {
        ...parts,
        question: questionText,
        priorMessages: input.priorMessages,
        chunks: currentRetrieval.chunks,
        fallbackExcerpts: currentRetrieval.excerpts,
        pageNumbers: currentPages,
        printedPageMap: printedLabelRecord,
      },
      renderedPrompt,
    };
  };

  const invokeCompletion = async (spec: TutorPromptSpec, maxTokens: number) => {
    const budgeted = fitTutorPromptToBudget(spec, maxTokens, GROQ_REQUEST_BUDGET);
    const response = input.generateJsonWithSpec
      ? await input.generateJsonWithSpec(spec, maxTokens)
      : await input.generateJson(budgeted.prompt, budgeted.maxOutputTokens);
    return { response, budgeted };
  };

  const primarySpec = buildPromptSpecForRetrieval(retrieval, pageNumbers, matchedVisuals);
  const primaryBudgeted = fitTutorPromptToBudget(primarySpec, requestedMaxOutputTokens, GROQ_REQUEST_BUDGET);
  let activeDeliveredChunks = resolveDeliveredChunks(undefined, primaryBudgeted.deliveredChunks, retrieval.chunks);

  const safeEvidenceExcerpts = activeDeliveredChunks
    .slice(0, 4)
    .map((c) => `p${c.page_number}#c${c.chunk_index}:${c.content.replace(/\s+/g, ' ').slice(0, 90)}`)
    .join(' | ');

  input.logStage?.('pdf_retrieval_completed', {
    document_id: input.documentId || null,
    question_excerpt: redactSafeQuestionExcerpt(input.question),
    has_pdf: input.hasPdf,
    document_status: input.documentStatus || (input.hasPdf ? 'ready' : 'none'),
    extracted_page_count: input.pages.length,
    indexed_chunk_count: retrieval.diagnostics.indexed_chunk_count,
    retrieved_chunk_count: retrieval.diagnostics.retrieved_chunk_count,
    retrieved_chunk_ids: activeDeliveredChunks.map((c) => `c${c.chunk_index}`).join(',') || 'none',
    retrieved_page_numbers: pageNumbers.join(',') || 'none',
    retrieval_scores: retrieval.diagnostics.top_scores.join(',') || 'none',
    top_score: retrieval.diagnostics.top_scores[0] ?? null,
    core_term_coverage: retrieval.diagnostics.core_term_coverage,
    selected_source_pages: pageNumbers.join(',') || 'none',
    evidence_excerpts: safeEvidenceExcerpts || 'none',
    fallback_triggered: retrieval.diagnostics.fallback_triggered,
    fallback_reason: retrieval.diagnostics.fallback_reason,
    semantic_matches_count: retrieval.diagnostics.semantic_matches_count,
    semantic_search_timed_out: semanticSearchTimedOut,
    retrieval_strategy: retrieval.diagnostics.strategy,
    prior_message_count: input.priorMessages.length,
    prompt_char_length: primaryBudgeted.prompt.length,
    serialized_bytes: primaryBudgeted.metrics.serialized_bytes,
    estimated_input_tokens: primaryBudgeted.metrics.estimated_input_tokens,
    reserved_output_tokens: primaryBudgeted.metrics.reserved_output_tokens,
    pdf_context_chars: primaryBudgeted.metrics.pdf_context_chars,
    history_chars: primaryBudgeted.metrics.history_chars,
    visual_context_chars: primaryBudgeted.metrics.visual_context_chars,
    duplicate_context_removed: primaryBudgeted.metrics.duplicate_context_removed,
    semantic_search_ms: semanticSearchMs,
    hybrid_context_ms: hybridContextMs,
  });

  const finalizeDirectMcqBatch = async (
    initialGenerated: Record<string, unknown>,
    currentRetrieval: RetrievedTutorContext,
    currentPages: number[],
    currentVisuals: TutorPdfVisualRecord[],
  ) => {
    const hasEvidenceNow = !input.hasPdf || currentPages.length > 0;
    if (!directMcq.isDirectMcq || initialGenerated.insufficient_evidence === true || !hasEvidenceNow) {
      return resolveResponseSelection(input.hasPdf, currentPages.length > 0, initialGenerated, directMcq);
    }

    const firstBatch = normalizeDirectMcqBatch(initialGenerated.questions, {
      priorStems: previousMcqStems,
    });
    const collected = [...firstBatch.questions];
    let latestRejections = firstBatch.rejected;

    // If the model returned fewer than requested or rejected low-quality/contradictory items,
    // top up with bounded batches while passing already-accepted stems so questions never duplicate.
    for (let round = 0; round < 5 && collected.length < directMcq.count; round += 1) {
      const remaining = directMcq.count - collected.length;
      const batchTarget = Math.min(remaining, 7);
      const extraStems = collected.map((q) => q.question.slice(0, 140));
      const topUpSpec = buildPromptSpecForRetrieval(
        currentRetrieval,
        currentPages,
        currentVisuals,
        undefined,
        {
          count: batchTarget,
          extraStems,
          validationFeedback: latestRejections.slice(0, 4).map((r) => r.reason),
        },
      );
      const topUpRun = await invokeCompletion(topUpSpec, requestedMaxOutputTokens);
      if (topUpRun.response.insufficient_evidence === true) break;

      const nextBatch = normalizeDirectMcqBatch(topUpRun.response.questions, {
        priorStems: [...previousMcqStems, ...extraStems],
      });
      if (nextBatch.questions.length === 0 && nextBatch.rejected.length === 0) break;
      const beforeCount = collected.length;
      collected.push(...nextBatch.questions);
      latestRejections = nextBatch.rejected;
      if (collected.length === beforeCount && latestRejections.length === 0) break;
    }

    if (collected.length === 0) {
      return resolveResponseSelection(input.hasPdf, currentPages.length > 0, initialGenerated, directMcq, []);
    }

    const balanced = rebalanceDirectMcqAnswerIndices(collected.slice(0, directMcq.count));
    return resolveResponseSelection(input.hasPdf, currentPages.length > 0, initialGenerated, directMcq, balanced);
  };

  const providerStartedAt = Date.now();
  const primaryRun = await invokeCompletion(primarySpec, requestedMaxOutputTokens);
  let generated = primaryRun.response;
  activeDeliveredChunks = resolveDeliveredChunks(generated, primaryRun.budgeted.deliveredChunks, retrieval.chunks);

  let selected = await finalizeDirectMcqBatch(generated, retrieval, pageNumbers, matchedVisuals);
  let secondaryRetryTriggered = false;

  // Evidence-recovery fallback: if retrieved pages looked insufficient to the LLM, expand retrieval
  // using synonym/decomposed concepts + wider neighbor context before returning "not found".
  if (input.hasPdf && selected.insufficientEvidence && input.pages.length > 0) {
    const expandedRetrieval = retrieveHybridTutorContext({
      pages: input.pages,
      chunks,
      question: retrievalQuestion,
      priorMessages: input.priorMessages,
      visuals,
      matchedVisuals,
      semanticMatches,
      maxTotalChars: 20000,
      maxPrimaryChunks: 14,
      forceExpandedFallback: true,
    });

    const expandedPages = [...new Set(expandedRetrieval.pageNumbers)].sort((a, b) => a - b);

    const discoveredNewEvidence =
      expandedRetrieval.chunks.length > retrieval.chunks.length ||
      !sameNumberSet(expandedPages, pageNumbers);

    if (expandedPages.length > 0 && discoveredNewEvidence) {
      secondaryRetryTriggered = true;
      retrieval = expandedRetrieval;
      pageNumbers = expandedPages;

      const recoverySpec = buildPromptSpecForRetrieval(retrieval, pageNumbers, matchedVisuals);
      const recoveryRun = await invokeCompletion(recoverySpec, requestedMaxOutputTokens);
      generated = recoveryRun.response;
      activeDeliveredChunks = resolveDeliveredChunks(generated, recoveryRun.budgeted.deliveredChunks, retrieval.chunks);
      selected = await finalizeDirectMcqBatch(generated, retrieval, pageNumbers, matchedVisuals);
    }

    input.logStage?.('pdf_fallback_recovery_evaluated', {
      secondary_llm_retry_triggered: secondaryRetryTriggered,
      expanded_chunk_count: expandedRetrieval.chunks.length,
      expanded_pages: expandedPages.join(',') || 'none',
      recovered_from_insufficient: !selected.insufficientEvidence,
    });
  }

  let repairAttempted = false;
  let repairSucceeded = false;
  let sourceCitations: TutorSourceCitation[] = [];
  let validPages: number[] = [];
  const confirmed = matchedVisuals.filter(v => Array.isArray(generated.selected_visual_ids) && generated.selected_visual_ids.includes(v.id));
  if (needsDiagram && !confirmed.length && ranked.length) {
    const best = ranked[0];
    const caption = normalizeVisualQuestion(best.visual.caption || '');
    const explicitFigure = best.matchedTerms.some(term=>term.startsWith('figure ') && caption.includes(term.slice(7)));
    if ((explicitFigure || (best.score >= 16 && best.matchedTerms.filter(term=>caption.includes(term)).length >= 2)) &&
        (!ranked[1] || best.score > ranked[1].score+5)) confirmed.push(best.visual);
  }
  const selectedVisuals = input.hasPdf && needsDiagram ? selectMessageVisuals(confirmed, confirmed.map(v=>v.id), [], input.question).slice(0,1) : [];
  const followUps = [...new Set(Array.isArray(generated.follow_ups) ? generated.follow_ups.filter((q): q is string =>
    typeof q === 'string' && q.trim().length > 8 && q.length <= 240 && q !== input.question) : [])].slice(0,3);
  let verificationSummary: TutorVerificationSummary;

  if (!input.hasPdf) {
    if (!directMcq.isDirectMcq && selected.answer) {
      selected = {
        ...selected,
        answer: enforceManualDiagramGuidanceAnswer({
          answer: selected.answer,
          diagramRequestMode,
        }),
      };
    }
    verificationSummary = {
      status: 'general_knowledge',
      answer_source: 'general_knowledge',
      verified_claim_count: 0,
      unsupported_claim_count: 0,
      repair_attempted: false,
      repair_succeeded: false,
      verified_pages: [],
    };
  } else if (selected.insufficientEvidence) {
    if (!directMcq.isDirectMcq && selected.answer) {
      selected = {
        ...selected,
        answer: enforceManualDiagramGuidanceAnswer({
          answer: selected.answer,
          diagramRequestMode,
        }),
      };
    }
    verificationSummary = {
      status: 'insufficient_evidence',
      answer_source: 'insufficient_pdf_evidence',
      verified_claim_count: 0,
      unsupported_claim_count: 0,
      repair_attempted: false,
      repair_succeeded: false,
      verified_pages: [],
    };
  } else {
    let verification = verifyTutorAnswerEvidence({
      answer: selected.verificationTargetAnswer,
      modelClaims: generated.claims,
      deliveredChunks: activeDeliveredChunks,
      pages: input.pages,
      selectedVisuals: confirmed.filter(v => selectedVisuals.some(chosen => chosen.id === v.id)),
      printedPageMap: printedMap,
    });

    const needsRepair =
      activeDeliveredChunks.length > 0 &&
      (verification.verifiedClaims.length === 0 ||
        verification.unsupportedClaims.length > verification.verifiedClaims.length);

    if (needsRepair) {
      repairAttempted = true;
      const unsupportedSummary = verification.unsupportedClaims
        .slice(0, 4)
        .map((u) => `"${u.claim.slice(0, 120)}"`)
        .join('; ');
      const repairInstruction = [
        input.question,
        `\n[Strict Evidence Repair Required: These statements could not be verified in the retrieved PDF chunks: ${unsupportedSummary || 'all draft statements'}.`,
        'Rewrite the answer using ONLY facts explicitly present in the supplied PDF Chunk IDs (`c...`) and PDF pages below.',
        'Put any external background facts ONLY inside `general_knowledge_answer` (never inside `answer`), or set `insufficient_evidence: true` if the supplied PDF chunks do not actually support an answer.]',
      ].join(' ');

      const repairSpec = buildPromptSpecForRetrieval(
        retrieval,
        pageNumbers,
        matchedVisuals,
        repairInstruction,
      );
      const repairRun = await invokeCompletion(repairSpec, requestedMaxOutputTokens);
      const repairedSelection = directMcq.isDirectMcq
        ? await finalizeDirectMcqBatch(repairRun.response, retrieval, pageNumbers, matchedVisuals)
        : resolveResponseSelection(
            input.hasPdf,
            pageNumbers.length > 0,
            repairRun.response,
            directMcq,
          );
      const repairChunks = resolveDeliveredChunks(repairRun.response, repairRun.budgeted.deliveredChunks, retrieval.chunks);

      if (repairedSelection.insufficientEvidence) {
        generated = repairRun.response;
        selected = repairedSelection;
        activeDeliveredChunks = repairChunks;
        repairSucceeded = true;
      } else {
        const reVerified = verifyTutorAnswerEvidence({
          answer: repairedSelection.verificationTargetAnswer,
          modelClaims: repairRun.response.claims,
          deliveredChunks: repairChunks,
          pages: input.pages,
          selectedVisuals: confirmed.filter(v => selectedVisuals.some(chosen => chosen.id === v.id)),
          printedPageMap: printedMap,
        });

        if (
          reVerified.verifiedClaims.length > verification.verifiedClaims.length ||
          (reVerified.verifiedClaims.length > 0 &&
            reVerified.unsupportedClaims.length < verification.unsupportedClaims.length)
        ) {
          generated = repairRun.response;
          selected = repairedSelection;
          activeDeliveredChunks = repairChunks;
          verification = reVerified;
          repairSucceeded = reVerified.unsupportedClaims.length === 0;
        }
      }
    }

    if (selected.insufficientEvidence || (verification.verifiedClaims.length === 0 && (activeDeliveredChunks.length === 0 || (verification.unsupportedClaims.length > 0 && !!generated.general_knowledge_answer)))) {
      // Never fabricate citations from unverified keywords or fallbackTopPages!
      const generalText =
        typeof generated.general_knowledge_answer === 'string' && generated.general_knowledge_answer.trim()
          ? generated.general_knowledge_answer.trim()
          : '';

      const rawFallbackAnswer =
        'The attached PDF does not provide enough verified evidence for a reliable answer.' +
        (generalText ? '\n\nGeneral knowledge (not from your PDF):\n' + generalText : '');

      selected = {
        answer: !directMcq.isDirectMcq
          ? enforceManualDiagramGuidanceAnswer({
              answer: rawFallbackAnswer,
              diagramRequestMode,
            })
          : rawFallbackAnswer,
        insufficientEvidence: true,
        mcqs: null,
        verificationTargetAnswer: '',
      };
      validPages = [];
      sourceCitations = [];
      verificationSummary = {
        status: 'unverified',
        answer_source: 'insufficient_pdf_evidence',
        verified_claim_count: 0,
        unsupported_claim_count: verification.unsupportedClaims.length,
        repair_attempted: repairAttempted,
        repair_succeeded: false,
        verified_pages: [],
      };
    } else {
      validPages = [...verification.verifiedPages].sort((a, b) => a - b);

      sourceCitations = [...verification.citations];
      sourceCitations.sort((a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index);

      let finalAnswerText = verification.cleanedAnswer;
      if (selected.mcqs && selected.mcqs.length > 0) {
        const groundedMcqs = selected.mcqs.map((q, idx) => {
          const detail = verification.claimDetails[idx];
          return {
            ...q,
            source_pages: detail?.verified ? detail.page_numbers : [],
          };
        });
        finalAnswerText = formatDirectMcqsMarkdown(groundedMcqs, directMcq.answerStyle);
      } else if (
        verification.unsupportedClaims.length > 0 &&
        verification.verifiedClaims.length === 0 &&
        validPages.length === 0 &&
        !/General knowledge \(not from your PDF\)|Unverified in Document/i.test(finalAnswerText)
      ) {
        const unverifiedList = verification.unsupportedClaims
          .slice(0, 3)
          .map((u) => `- ${u.claim}`)
          .join('\n');
        finalAnswerText = `${finalAnswerText}\n\n**Note — Not directly verified in retrieved PDF pages (no PDF citation attached):**\n${unverifiedList}`;
      }

      selected = {
        ...selected,
        answer: !directMcq.isDirectMcq
          ? enforceManualDiagramGuidanceAnswer({
              answer: finalAnswerText,
              diagramRequestMode,
            })
          : finalAnswerText,
      };
      verificationSummary = {
        ...verification.summary,
        repair_attempted: repairAttempted,
        repair_succeeded: repairSucceeded,
        verified_pages: validPages,
      };
    }
  }

  const aiProviderMs = Date.now() - providerStartedAt;
  const answerFromPdfEvidence = Boolean(input.hasPdf && !selected.insufficientEvidence && validPages.length > 0);

  const diagnostics = {
    document_id: input.documentId || null,
    document_status: input.documentStatus || (input.hasPdf ? 'ready' : 'none'),
    extracted_page_count: input.pages.length,
    indexed_chunk_count: retrieval.diagnostics.indexed_chunk_count,
    retrieved_chunk_count: retrieval.diagnostics.retrieved_chunk_count,
    retrieved_chunk_ids: activeDeliveredChunks.map((c) => `c${c.chunk_index}`).join(',') || 'none',
    retrieved_page_numbers: pageNumbers.join(',') || 'none',
    retrieval_scores: retrieval.diagnostics.top_scores.join(',') || 'none',
    top_score: retrieval.diagnostics.top_scores[0] ?? null,
    selected_source_pages: validPages.join(',') || 'none',
    fallback_retrieval_triggered: retrieval.diagnostics.fallback_triggered || secondaryRetryTriggered,
    secondary_llm_retry_triggered: secondaryRetryTriggered,
    answer_from_pdf_evidence: answerFromPdfEvidence,
    retrieval_strategy: retrieval.diagnostics.strategy,
    semantic_search_timed_out: semanticSearchTimedOut,
    evidence_validation_status: verificationSummary.status,
    answer_source: verificationSummary.answer_source,
    repair_attempted: repairAttempted,
    repair_succeeded: repairSucceeded,
  };

  const timingsMs = {
    semantic_search_ms: semanticSearchMs,
    hybrid_context_ms: hybridContextMs,
    ai_provider_ms: aiProviderMs,
    rag_total_ms: Date.now() - ragStartedAt,
  };

  input.logStage?.('evidence_verification_completed', {
    question_excerpt: redactSafeQuestionExcerpt(input.question),
    evidence_excerpts: safeEvidenceExcerpts || 'none',
    final_citation_pages: validPages.join(',') || 'none',
    verified_claim_count: verificationSummary.verified_claim_count,
    unsupported_claim_count: verificationSummary.unsupported_claim_count,
    visual_count: selectedVisuals.length,
    ...diagnostics,
  });

  input.logStage?.('generated_content_extracted', {
    has_pdf: input.hasPdf,
    insufficient_evidence: selected.insufficientEvidence,
    citation_count: validPages.length,
    visual_count: selectedVisuals.length,
    ...diagnostics,
    ...timingsMs,
  });

  if (
    directMcq.isDirectMcq &&
    !selected.insufficientEvidence &&
    (!selected.mcqs || selected.mcqs.length !== directMcq.count)
  ) {
    return {
      status: 'incomplete_mcq_count',
      requestedCount: directMcq.count,
      generatedCount: selected.mcqs?.length ?? 0,
    };
  }

  const evidencePages=new Set([...validPages,...activeDeliveredChunks.map(c=>c.page_number)]);
  const pdfFigure=needsDiagram && input.hasPdf && input.documentId
    ? locateEvidenceFigure(input.documentId,diagramQuestion,[
        ...activeDeliveredChunks.filter(c=>c.page_number===c.page_end),
        ...input.pages.filter(p=>evidencePages.has(p.page_number)),
      ].map(p=>({...p,printed_page:printedLabelRecord[p.page_number]}))) : undefined;
  if(pdfFigure && selectedVisuals.length) {
    // A selected ID on the correct page may point to the other figure.
    const matching=matchedVisuals.find(v=>v.id===selectedVisuals[0].id);
    const support=matching && locateEvidenceFigure(input.documentId!,diagramQuestion,[{
      page_number:matching.page_number,content:matching.caption || ('Fig: '+matching.title)
    }]);
    if(!support || support.page_number!==pdfFigure.page_number) selectedVisuals.length=0;
  }

  return {
    status: 'ok',
    answer: selected.answer,
    sourcePages: validPages,
    sourceVisuals: selectedVisuals,
    sourceCitations,
    verificationSummary,
    insufficientEvidence: selected.insufficientEvidence,
    structuredDiagram: needsDiagram ? {
      question: diagramQuestion, followUps, pdfFigure,
      status: selectedVisuals.length || pdfFigure ? 'ready' : 'generating',
      pending: !selectedVisuals.length && !pdfFigure,
      grounded: input.hasPdf && !selected.insufficientEvidence && validPages.length > 0,
      documentId: input.documentId,
    } : {status: 'not_required', pending: false, followUps},
    diagramError: null,
    diagnostics,
    timingsMs,
  };
}
