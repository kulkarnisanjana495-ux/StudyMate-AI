import { repairMangledLatexControlChars } from './aiTutorLatex.ts';
import { verifySyllogismMcqConsistency } from './aiTutorSyllogism.ts';

export type DirectMcqAnswerStyle = 'with_answers' | 'without_answers' | 'answers_at_end';

export interface DirectMcqQuestion {
  question: string;
  options: [string, string, string, string];
  correct_index: number;
  explanation: string;
  source_pages?: number[];
}

export interface DirectMcqDetection {
  isDirectMcq: boolean;
  isInteractiveQuiz: boolean;
  answerStyle: DirectMcqAnswerStyle;
  count: number;
  hasExplicitCount: boolean;
  topic: string;
  difficultyOverride: 'beginner' | 'intermediate' | 'expert' | null;
  examOriented: boolean;
  requestingMore: boolean;
  hasExplicitTopic: boolean;
}

const INTERACTIVE_QUIZ_REGEX =
  /\b(?:(?:take|start|launch|open|begin|conduct|play|create|make|give\s+me)\s+(?:an?\s+)?(?:interactive\s+)?(?:mcq\s+)?quiz|test\s+my\s+(?:knowledge|understanding|skills?|preparation|prep)|test\s+me(?:\s+(?:on|with|in|about))?|(?:start|take|begin)\s+(?:a\s+)?(?:practice\s+)?test)\b/i;

const DIRECT_MCQ_MENTION_REGEX =
  /\b(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?)\b|\b(?:questions?\s+with\s+(?:4|four)\s+options|(?:4|four)[\s-]+option(?:s)?\s+questions?)\b|\b(?:generate|give\s+me|create|make|prepare|provide|write)\s+(?:\d{1,2}\s+)?(?:(?:some|more|additional|important|exam[- ]?oriented|beginner|basic|easy|intermediate|medium|advanced|hard|expert|pdf[- ]based)\s+)*(?:quantitative\s+(?:aptitude|reasoning)|logical\s+reasoning|verbal\s+(?:ability|reasoning)|syllogis[mt]s?|data\s+interpretation|non[- ]?verbal\s+reasoning|aptitude|general\s+knowledge|gk)(?:\s+(?:practice|sample|mock))?\s+questions?\b/i;

const WITHOUT_ANSWERS_REGEX =
  /\b(?:without\s+(?:revealing\s+|showing\s+|giving\s+)?(?:any\s+)?answers?|no\s+answers?(?:\s+yet)?|hide\s+(?:the\s+)?answers?|only\s+questions?|questions?\s+only|do\s+not\s+(?:show|include|reveal)\s+(?:the\s+)?answers?)\b/i;

const ANSWERS_AT_END_REGEX =
  /\b(?:answers?\s+(?:at\s+(?:the\s+)?(?:end|bottom)|separately)|(?:show|give|put|provide|include)\s+(?:the\s+)?(?:answers?|answer\s+key)\s+at\s+(?:the\s+)?(?:end|bottom)|answer\s+key\s+at\s+(?:the\s+)?(?:end|bottom))\b/i;

const REQUESTING_MORE_REGEX =
  /\b(?:more|another|next|additional|different|extra|new)\s+(?:\d{1,2}\s+)?(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?|questions?|ones?)\b|\b(?:generate|give|create|make|write|prepare|provide)\s+(?:me\s+)?(?:(?:\d{1,2}|some)\s+)?more\b|\b\d{1,2}\s+more\b/i;

const EXAM_ORIENTED_REGEX =
  /\b(?:exam[- ]?oriented|important|high[- ]yield|expected|frequently\s+asked|university\s+exam|viva)\b/i;

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  twentyfive: 25,
  thirty: 30,
};

export function extractExplicitDirectMcqCount(prompt: string): number | undefined {
  const sanitized = prompt
    .replace(/\b(?:with|having)\s+(?:4|four)\s+options?\b/gi, '')
    .replace(/\b(?:4|four)[\s-]+option(?:s)?\b/gi, '');
  const match = sanitized.match(
    /\b(\d{1,2})\s+(?!marks?\b|options?\b)(?:[a-z0-9&-]+\s+){0,4}(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?|quiz\s+questions?|questions?|ones?)\b|\b(\d{1,2})\s+more\b/i,
  );
  if (match) {
    const count = Number.parseInt(match[1] || match[2], 10);
    if (Number.isInteger(count) && count >= 1) return Math.min(30, count);
  }
  const wordMatch = sanitized.match(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty)\s+(?!marks?\b|options?\b)(?:[a-z0-9&-]+\s+){0,4}(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?|quiz\s+questions?|questions?|ones?|more)\b/i,
  );
  if (wordMatch) {
    const parsed = NUMBER_WORDS[wordMatch[1].toLowerCase()];
    if (parsed) return parsed;
  }
  return undefined;
}

export function extractDirectMcqCount(prompt: string, defaultCount = 5): number {
  return extractExplicitDirectMcqCount(prompt) ?? defaultCount;
}

export function isSyllogismOrLogicTopic(topicOrPrompt: string): boolean {
  return /\b(?:syllogis[mt]s?|deductive\s+reasoning|logical\s+reasoning|statements?\s+and\s+conclusions?|venn\s+diagrams?|categorical\s+propositions?)\b/i.test(
    topicOrPrompt,
  );
}

export function isNumericalAptitudeTopic(topicOrPrompt: string): boolean {
  return /\b(?:aptitude|quantitative|numerical|arithmetic|algebra|geometry|trigonometry|probability|permutation|combination|percentage|profit|loss|ratio|proportion|time\s+and\s+(?:work|distance)|simple\s+interest|compound\s+interest|calculus|equations?|physics|chemistry|stoichiometry|thermodynamics|statistics)\b/i.test(
    topicOrPrompt,
  );
}

export function extractDirectMcqDifficulty(
  prompt: string,
): 'beginner' | 'intermediate' | 'expert' | null {
  if (/\b(?:beginner|basic|easy|introductory|fundamental)\b/i.test(prompt)) {
    return 'beginner';
  }
  if (/\b(?:advanced|hard|challenging|expert|difficult|tricky)\b/i.test(prompt)) {
    return 'expert';
  }
  if (/\b(?:intermediate|medium|moderate|standard)\b/i.test(prompt)) {
    return 'intermediate';
  }
  return null;
}

export function extractDirectMcqTopic(prompt: string): string {
  const cleaned = prompt
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+)?/i, '')
    .replace(
      /^(?:give|create|make|generate|write|prepare|provide|conduct|start|take)\s+(?:me\s+)?(?:\d{1,2}\s+)?(?:(?:some|more|additional|important|exam[- ]?oriented|beginner|basic|easy|intermediate|medium|advanced|hard|expert|pdf[- ]based)\s+)*(?:an?\s+)?(?:mcqs?|mcq\s+quiz|multiple[\s-]?choice\s+questions?|objective\s+questions?|questions?|quiz|test)\b/i,
      '',
    )
    .replace(
      /^(?:give|create|make|generate|write|prepare|provide)\s+(?:me\s+)?(?:(?:\d{1,2}|some)\s+)?more\b/i,
      '',
    )
    .replace(
      /^(?:give|create|make|generate|write|prepare|provide)\s+(?:me\s+)?(?:\d{1,2}\s+)?(?:(?:some|more|additional|important|exam[- ]?oriented|beginner|basic|easy|intermediate|medium|advanced|hard|expert|pdf[- ]based)\s+)*/i,
      '',
    )
    .replace(
      /^(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?)\b/i,
      '',
    )
    .replace(WITHOUT_ANSWERS_REGEX, '')
    .replace(ANSWERS_AT_END_REGEX, '')
    .replace(
      /\b(?:with\s+(?:answers?(?:\s+and\s+explanations?)?|explanations?|solutions?)|and\s+(?:answers?|explanations?)|from\s+(?:this|the|my)\s+(?:uploaded\s+|attached\s+)?(?:pdf|notes|textbook|document)|based\s+on\s+(?:the\s+)?(?:uploaded\s+|attached\s+)?(?:pdf|notes|textbook|document)|without\s+repeating\s+(?:previous\s+)?(?:ones|questions?))\b/gi,
      '',
    )
    .replace(/^(?:\s*(?:on|about|for|of|in|regarding)\b[:–-\s]*)+/i, '')
    .replace(/\s*[.,;:?!]+\s*$/, '')
    .replace(/\s*\b(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?|practice\s+questions?|questions?)\b\s*$/i, '')
    .replace(/(?:\s+(?:on|about|for|of|and))+\s*$/i, '')
    .replace(/\s*[.,;:?!]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

const STANDARD_MARKS_VALUES = new Set(['2', '5', '7', '10', '15']);
const NON_MARKS_PRACTICE_TOPIC_REGEX =
  /\b(?:aptitude|quant(?:itative(?:\s+(?:aptitude|reasoning))?)?|logical\s+reasoning|verbal\s+(?:ability|reasoning)|syllogis[mt]s?|data\s+interpretation|non[- ]?verbal\s+reasoning|general\s+knowledge|\bgk\b|mcqs?|multiple[\s-]?choice(?:\s+questions?)?|objective\s+(?:questions?|test)|practice\s+questions?|quiz\s+questions?|trivia)\b/i;

const EXPLICIT_ACADEMIC_EXPLANATION_PREFIX_REGEX =
  /^\s*(?:explain|define|describe|derive|compare|contrast|discuss|outline|summarize|state\s+and\s+explain|write\s+(?:a|an)\s+(?:essay|note|short\s+note|long\s+answer)|what\s+is\s+(?:an?\s+)?(?:difference|principle|working|mechanism))\b/i;

export interface TutorEditIntentContext {
  originalQuestion?: string | null;
  originalMarksRequested?: string | null;
  originalOutputIntent?: 'explanation' | 'mcq' | null;
  originalMcqCount?: number | null;
}

export function countMcqsInAssistantMessage(content: string): number {
  if (!content || typeof content !== 'string') return 0;
  const matches = content.match(/(?:^|\n)\s*\*\*\d+\.\s*Question:?\*\*/gi);
  if (matches && matches.length > 0) return matches.length;
  const altMatches = content.match(/(?:^|\n)\s*(?:\*\*)?Question\s+\d+\.?(?:\*\*)?/gi);
  return altMatches ? altMatches.length : 0;
}

export function parseExplicitMarksFromPrompt(
  prompt: string,
): { marks: string; customMarks?: number; numericMarks: number } | null {
  const match = prompt.match(/\b(?:for\s+|of\s+|worth\s+|in\s+)?(\d{1,3})\s*marks?\b/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) return null;
  if (STANDARD_MARKS_VALUES.has(String(parsed))) {
    return { marks: String(parsed), numericMarks: parsed };
  }
  return { marks: 'custom', customMarks: parsed, numericMarks: parsed };
}

/**
 * Checks if an edited question is continuing an original MCQ/aptitude/practice intent
 * (e.g. "Make them harder", "Change to quantitative aptitude", "Focus on Only a few cases").
 */
export function shouldPreserveEditedMcqIntent(
  editedPrompt: string,
  priorMessages: Array<{ role: string; content: string }> = [],
  editContext?: TutorEditIntentContext,
): boolean {
  const originalQuestion = editContext?.originalQuestion?.trim() || '';
  if (!originalQuestion) return false;
  if (editContext?.originalMarksRequested && /\d+\s*marks?/i.test(editContext.originalMarksRequested)) {
    return false;
  }
  if (parseExplicitMarksFromPrompt(editedPrompt)) return false;

  const originalDetection = detectDirectMcqRequest(originalQuestion, priorMessages);
  const originalWasPractice =
    editContext?.originalOutputIntent === 'mcq' ||
    originalDetection.isDirectMcq ||
    NON_MARKS_PRACTICE_TOPIC_REGEX.test(originalQuestion);
  if (!originalWasPractice) return false;

  const editedLower = editedPrompt.trim();
  const switchedToAcademicEssay =
    EXPLICIT_ACADEMIC_EXPLANATION_PREFIX_REGEX.test(editedLower) &&
    !DIRECT_MCQ_MENTION_REGEX.test(editedLower) &&
    !NON_MARKS_PRACTICE_TOPIC_REGEX.test(editedLower) &&
    !REQUESTING_MORE_REGEX.test(editedLower);

  return !switchedToAcademicEssay;
}

/**
 * Determines whether marks (2/5/10/15/custom) are relevant for the student's question.
 * Returns false for aptitude/logical/quantitative/verbal practice, MCQs, and quizzes
 * unless the prompt explicitly asks for an answer worth N marks.
 */
export function isMarksRelevantPrompt(
  prompt: string,
  priorMessages: Array<{ role: string; content: string }> = [],
  editContext?: TutorEditIntentContext,
): boolean {
  if (!prompt || !prompt.trim()) return false;
  if (parseExplicitMarksFromPrompt(prompt)) return true;

  if (shouldPreserveEditedMcqIntent(prompt, priorMessages, editContext)) {
    return false;
  }

  const mcq = detectDirectMcqRequest(prompt, priorMessages);
  if (mcq.isDirectMcq || mcq.isInteractiveQuiz) return false;

  if (NON_MARKS_PRACTICE_TOPIC_REGEX.test(prompt)) {
    return false;
  }

  return true;
}

export interface ResolvedTutorMarksSelection {
  marksApplicable: boolean;
  marks: string | null;
  customMarks?: number;
  numericMarks: number | null;
  marksRequestedLabel: string | null;
}

/**
 * Resolves marks consistently across frontend and backend without silently forcing 5 marks
 * on non-marks requests (MCQs, aptitude, logical reasoning, quantitative, verbal ability, GK).
 */
export function resolveTutorMarksSelection(input: {
  prompt: string;
  selectedMarks?: string | null;
  customMarks?: number | null;
  priorMessages?: Array<{ role: string; content: string }>;
  originalQuestion?: string | null;
  originalMarksRequested?: string | null;
  originalOutputIntent?: 'explanation' | 'mcq' | null;
  originalMcqCount?: number | null;
  preserveUndefinedFromOriginal?: boolean;
}): ResolvedTutorMarksSelection {
  const explicit = parseExplicitMarksFromPrompt(input.prompt);
  if (explicit) {
    return {
      marksApplicable: true,
      marks: explicit.marks,
      ...(explicit.customMarks !== undefined ? { customMarks: explicit.customMarks } : {}),
      numericMarks: explicit.numericMarks,
      marksRequestedLabel: `${explicit.numericMarks} marks`,
    };
  }

  const editContext: TutorEditIntentContext | undefined =
    input.originalQuestion ||
    input.originalMarksRequested !== undefined ||
    input.originalOutputIntent !== undefined ||
    input.originalMcqCount !== undefined
      ? {
          originalQuestion: input.originalQuestion,
          originalMarksRequested: input.originalMarksRequested,
          originalOutputIntent: input.originalOutputIntent,
          originalMcqCount: input.originalMcqCount,
        }
      : undefined;

  if (!isMarksRelevantPrompt(input.prompt, input.priorMessages || [], editContext)) {
    return {
      marksApplicable: false,
      marks: null,
      numericMarks: null,
      marksRequestedLabel: null,
    };
  }

  const rawSelected = typeof input.selectedMarks === 'string'
    ? input.selectedMarks.trim().toLowerCase()
    : '';
  if (STANDARD_MARKS_VALUES.has(rawSelected)) {
    const parsed = Number.parseInt(rawSelected, 10);
    return {
      marksApplicable: true,
      marks: rawSelected,
      numericMarks: parsed,
      marksRequestedLabel: `${parsed} marks`,
    };
  }
  if (rawSelected === 'custom' && typeof input.customMarks === 'number' && Number.isInteger(input.customMarks)) {
    if (input.customMarks >= 1 && input.customMarks <= 100) {
      return {
        marksApplicable: true,
        marks: 'custom',
        customMarks: input.customMarks,
        numericMarks: input.customMarks,
        marksRequestedLabel: `${input.customMarks} marks`,
      };
    }
  }

  if (
    input.preserveUndefinedFromOriginal &&
    input.selectedMarks === undefined &&
    typeof input.originalMarksRequested === 'string'
  ) {
    const origMatch = input.originalMarksRequested.trim().match(/^(\d{1,3})\s+marks?$/i);
    if (origMatch) {
      const parsedOrig = Number.parseInt(origMatch[1], 10);
      if (parsedOrig >= 1 && parsedOrig <= 100) {
        const isStd = STANDARD_MARKS_VALUES.has(String(parsedOrig));
        return {
          marksApplicable: true,
          marks: isStd ? String(parsedOrig) : 'custom',
          ...(!isStd ? { customMarks: parsedOrig } : {}),
          numericMarks: parsedOrig,
          marksRequestedLabel: `${parsedOrig} marks`,
        };
      }
    }
  }

  return {
    marksApplicable: true,
    marks: null,
    numericMarks: null,
    marksRequestedLabel: null,
  };
}

export type ValidatedBackendMarksInput =
  | {
      ok: true;
      marks: string | null;
      customMarks: number | null;
      wasOmitted: boolean;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validates backend `marks` and `custom_marks` conditionally based on whether
 * the question requires/supports examination-style marks. Missing or null marks
 * are always accepted when marks are not applicable (MCQs, aptitude, practice).
 */
export function validateBackendMarksPayload(input: {
  rawMarks: unknown;
  rawCustomMarks: unknown;
  marksApplicable: boolean;
}): ValidatedBackendMarksInput {
  if (input.rawMarks === null || input.rawMarks === undefined) {
    return {
      ok: true,
      marks: null,
      customMarks: null,
      wasOmitted: input.rawMarks === undefined,
    };
  }

  if (typeof input.rawMarks !== 'string') {
    if (!input.marksApplicable) {
      return { ok: true, marks: null, customMarks: null, wasOmitted: false };
    }
    return { ok: false, error: 'Select 2, 5, 7, 10, 15, custom marks, or auto.' };
  }

  const trimmed = input.rawMarks.trim().toLowerCase();
  if (trimmed === '' || trimmed === 'auto' || trimmed === 'none') {
    return { ok: true, marks: null, customMarks: null, wasOmitted: false };
  }

  if (!input.marksApplicable) {
    // Non-marks practice/MCQ requests ignore any leftover marks selector instead of failing validation
    return { ok: true, marks: null, customMarks: null, wasOmitted: false };
  }

  if (STANDARD_MARKS_VALUES.has(trimmed)) {
    return { ok: true, marks: trimmed, customMarks: null, wasOmitted: false };
  }

  if (trimmed === 'custom') {
    const parsedCustom =
      typeof input.rawCustomMarks === 'number' && Number.isInteger(input.rawCustomMarks)
        ? input.rawCustomMarks
        : typeof input.rawCustomMarks === 'string' && /^\d{1,3}$/.test(input.rawCustomMarks.trim())
          ? Number.parseInt(input.rawCustomMarks.trim(), 10)
          : null;
    if (!parsedCustom || parsedCustom < 1 || parsedCustom > 100) {
      return { ok: false, error: 'Custom marks must be a whole number from 1 to 100.' };
    }
    return { ok: true, marks: 'custom', customMarks: parsedCustom, wasOmitted: false };
  }

  return { ok: false, error: 'Select 2, 5, 7, 10, 15, custom marks, or auto.' };
}

/**
 * Classifies whether a student message asks for:
 * - Mode B (interactive quiz with selection/submission/scoring): "Take a quiz on DBMS", "Test my knowledge", "Start an MCQ quiz"
 * - Mode A (direct self-study MCQs in chat): "Generate MCQs on DBMS", "Give me 10 MCQs with answers", etc.
 */
export function detectDirectMcqRequest(
  prompt: string,
  priorMessages: Array<{ role: string; content: string }> = [],
  editContext?: TutorEditIntentContext,
): DirectMcqDetection {
  const clean = prompt.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  const originalClean = editContext?.originalQuestion?.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim() || '';
  const originalDetection =
    originalClean && originalClean !== clean
      ? detectDirectMcqRequest(originalClean, priorMessages)
      : null;
  const originalWasMcq =
    editContext?.originalOutputIntent === 'mcq' || Boolean(originalDetection?.isDirectMcq);
  const originalMcqFallbackCount =
    typeof editContext?.originalMcqCount === 'number' && editContext.originalMcqCount >= 1
      ? editContext.originalMcqCount
      : originalDetection?.isDirectMcq
        ? originalDetection.count
        : 5;

  const explicitCount = extractExplicitDirectMcqCount(clean);
  const hasExplicitCount = explicitCount !== undefined;
  const count = explicitCount ?? originalMcqFallbackCount;
  const difficultyOverride = extractDirectMcqDifficulty(clean);
  const examOriented = EXAM_ORIENTED_REGEX.test(clean);
  const requestingMore = REQUESTING_MORE_REGEX.test(clean);
  const hasExplicitAnswerStyle =
    WITHOUT_ANSWERS_REGEX.test(clean) ||
    ANSWERS_AT_END_REGEX.test(clean) ||
    /\bwith\s+(?:answers?|explanations?)\b/i.test(clean);
  const answerStyle: DirectMcqAnswerStyle = WITHOUT_ANSWERS_REGEX.test(clean)
    ? 'without_answers'
    : ANSWERS_AT_END_REGEX.test(clean)
      ? 'answers_at_end'
      : hasExplicitAnswerStyle || !originalDetection?.isDirectMcq
        ? 'with_answers'
        : originalDetection.answerStyle;

  // Conceptual questions asking ABOUT the term MCQ ("What is an MCQ?", "Explain what an MCQ is") stay non-MCQ explanations
  if (
    /^\s*(?:(?:explain|describe|define|what\s+(?:is|are))\s+(?:what\s+)?(?:an?\s+)?mcqs?|define\s+mcqs?|compare\s+mcqs?)\b/i.test(
      clean,
    )
  ) {
    return {
      isDirectMcq: false,
      isInteractiveQuiz: false,
      answerStyle,
      count,
      hasExplicitCount,
      topic: '',
      difficultyOverride,
      examOriented,
      requestingMore,
      hasExplicitTopic: false,
    };
  }

  // Interactive Quiz triggers (Mode B) — unless student explicitly specifies inline answer style like "with answers at the end"
  const hasExplicitAnswerPresentation =
    WITHOUT_ANSWERS_REGEX.test(clean) ||
    ANSWERS_AT_END_REGEX.test(clean) ||
    /\bwith\s+(?:answers?|explanations?)\b/i.test(clean);

  if (INTERACTIVE_QUIZ_REGEX.test(clean) && !hasExplicitAnswerPresentation) {
    const quizTopic = extractDirectMcqTopic(clean);
    return {
      isDirectMcq: false,
      isInteractiveQuiz: true,
      answerStyle,
      count,
      hasExplicitCount,
      topic: quizTopic,
      difficultyOverride,
      examOriented,
      requestingMore,
      hasExplicitTopic: Boolean(quizTopic),
    };
  }

  const mentionsMcq = DIRECT_MCQ_MENTION_REGEX.test(clean);
  const priorHadDirectMcq = priorMessages.some(
    (m) =>
      (m.role === 'assistant' && /\*\*(?:\d+\.\s*Question|Question\s+\d+\.?)\*\*/i.test(m.content)) ||
      (m.role === 'user' && DIRECT_MCQ_MENTION_REGEX.test(m.content)),
  );
  const followUpMoreMcqs = requestingMore && priorHadDirectMcq;
  const preservedFromOriginalMcq =
    originalWasMcq &&
    (shouldPreserveEditedMcqIntent(clean, priorMessages, editContext) ||
      (editContext?.originalOutputIntent === 'mcq' &&
        !EXPLICIT_ACADEMIC_EXPLANATION_PREFIX_REGEX.test(clean) &&
        !parseExplicitMarksFromPrompt(clean)));

  if (!mentionsMcq && !followUpMoreMcqs && !preservedFromOriginalMcq) {
    return {
      isDirectMcq: false,
      isInteractiveQuiz: false,
      answerStyle,
      count,
      hasExplicitCount,
      topic: '',
      difficultyOverride,
      examOriented,
      requestingMore,
      hasExplicitTopic: false,
    };
  }

  let topic = extractDirectMcqTopic(clean);
  const hasExplicitTopic = Boolean(topic) && !/^(?:more|another|same|above|this|that|it)$/i.test(topic);
  if (
    !mentionsMcq &&
    !followUpMoreMcqs &&
    preservedFromOriginalMcq &&
    originalDetection?.isDirectMcq &&
    originalDetection.topic &&
    (!hasExplicitTopic || /\b(?:them|those|these|ones)\b/i.test(clean))
  ) {
    topic = originalDetection.topic;
  } else if (!hasExplicitTopic && originalDetection?.isDirectMcq && originalDetection.topic) {
    topic = originalDetection.topic;
  } else if (!hasExplicitTopic && priorMessages.length > 0) {
    const recentUserWithTopic = [...priorMessages]
      .reverse()
      .find((m) => m.role === 'user' && extractDirectMcqTopic(m.content).length >= 2);
    if (recentUserWithTopic) {
      topic = extractDirectMcqTopic(recentUserWithTopic.content);
    } else {
      const recentTopicText = [...priorMessages]
        .reverse()
        .find((m) => m.role === 'user' && !REQUESTING_MORE_REGEX.test(m.content));
      if (recentTopicText) topic = recentTopicText.content.trim().slice(0, 100);
    }
  }

  return {
    isDirectMcq: true,
    isInteractiveQuiz: false,
    answerStyle,
    count,
    hasExplicitCount,
    topic,
    difficultyOverride,
    examOriented,
    requestingMore,
    hasExplicitTopic,
  };
}

function normalizeMcqStemKey(rawStem: string): string {
  return rawStem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const STEM_STOPWORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'a', 'an', 'of', 'in', 'to', 'for',
  'on', 'at', 'by', 'with', 'from', 'as', 'that', 'this', 'which', 'what', 'when', 'where', 'who',
  'how', 'why', 'do', 'does', 'did', 'has', 'have', 'had', 'and', 'or', 'not',
]);

function substantiveStemTokens(key: string): string[] {
  return key
    .split(' ')
    .filter((token) => token.length > 0 && !STEM_STOPWORDS.has(token) && (token.length >= 3 || /\d/.test(token)));
}

function isNearDuplicateStem(stem: string, seenKeys: Set<string>): boolean {
  const key = normalizeMcqStemKey(stem);
  if (!key) return true;
  if (seenKeys.has(key)) return true;

  const words = substantiveStemTokens(key);
  if (words.length < 6) return false;
  const wordSet = new Set(words);
  for (const existing of seenKeys) {
    const existingWords = substantiveStemTokens(existing);
    if (existingWords.length < 6) continue;
    let overlap = 0;
    for (const w of wordSet) {
      if (existingWords.includes(w)) overlap += 1;
    }
    const existingSet = new Set(existingWords);
    const overlapRatio = overlap / Math.max(wordSet.size, existingSet.size);
    if (overlapRatio >= 0.94 && wordSet.size === existingSet.size && overlap === wordSet.size) {
      return true;
    }
  }
  return false;
}

/** Extracts previously generated MCQ question stems from conversation history to prevent repetition. */
export function extractPreviousMcqStems(
  priorMessages: Array<{ role: string; content: string }>,
): string[] {
  const stems: string[] = [];
  const seen = new Set<string>();

  for (const msg of priorMessages) {
    if (msg.role !== 'assistant' || !msg.content) continue;
    const stemPatterns = [
      /(?:^|\n)\s*\*\*\d+\.\s*Question:?\*\*\s*(?:\n\s*)+([^\n]+)/gi,
      /(?:^|\n)\s*\*\*\d+\.\s*Question:?\*\*[ \t]+([^\n]+)/gi,
      /(?:^|\n)\s*\*\*Question\s+\d+\.?\*\*\s*(?:\n\s*)+([^\n]+)/gi,
      /(?:^|\n)\s*\*\*Question\s+\d+\.?\*\*[ \t]+([^\n]+)/gi,
      /(?:^|\n)\s*Question\s+\d+\.?\s*(?:\n\s*)+([^\n]+)/gi,
      /(?:^|\n)\s*Question\s+\d+\.?[ \t]+([^\n]+)/gi,
    ];
    for (const pattern of stemPatterns) {
      for (const match of msg.content.matchAll(pattern)) {
        const rawStem = match[1].trim();
        if (/^(?:\*\*Options:\*\*|[A-D]\)\s+)/i.test(rawStem)) continue;
        const key = normalizeMcqStemKey(rawStem);
        if (rawStem && key && !seen.has(key)) {
          seen.add(key);
          stems.push(rawStem.slice(0, 140));
        }
      }
    }
  }

  return stems.slice(-25);
}

export interface DirectMcqValidationFailure {
  index: number;
  reason: string;
}

function validateExplanationSubstance(
  explanation: string,
  options: [string, string, string, string],
  correctIndex: number,
): string | null {
  const trimmed = explanation.trim();
  if (!trimmed) return 'missing explanation';

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (trimmed.length < 36 || wordCount < 7) {
    return 'overly brief or incomplete explanation';
  }

  // Reject tautological / circular explanations
  if (/^(?:option\s+[a-d]|the\s+(?:correct\s+)?answer)\s+is\s+(?:right|correct)\.?$/i.test(trimmed)) {
    return 'tautological explanation without reasoning';
  }

  // Detect explicit answer-letter contradiction inside explanation (e.g. Answer is C when correct_index is 1 = B)
  const letters = ['A', 'B', 'C', 'D'] as const;
  const expectedLetter = letters[correctIndex];
  const answerClaimMatch = trimmed.match(
    /(?:^|[.!?\n]\s*)(?:therefore|thus|hence|so)?,?\s*(?:the\s+)?(?:correct\s+)?(?:answer|option)\s*(?:is|:)\s*(?:option\s+)?\(?([A-D])\)?(?=[\s.,;:!)]|$)/i,
  );
  if (answerClaimMatch && answerClaimMatch[1].toUpperCase() !== expectedLetter) {
    return `explanation states Option ${answerClaimMatch[1].toUpperCase()} while correct_index is ${expectedLetter}`;
  }

  // Detect contradiction between truth-value judgment stated affirmatively in conclusion sentence vs chosen option
  const optLower = options[correctIndex].toLowerCase();
  const conclusionJudgmentMatch = trimmed.match(
    /(?:therefore|thus|hence|consequently|the\s+conclusion\s+is)[^.!?]{0,80}\b(definitely\s+true|definitely\s+false|cannot\s+be\s+determined)\b/i,
  );
  if (conclusionJudgmentMatch) {
    const judged = conclusionJudgmentMatch[1].toLowerCase();
    const optTruth = optLower.match(/\b(definitely\s+true|definitely\s+false|cannot\s+be\s+determined)\b/i)?.[1]?.toLowerCase();
    if (optTruth && judged !== optTruth) {
      return `explanation concludes "${judged}" while selected option says "${optTruth}"`;
    }
  }

  return null;
}

export function cleanMcqTextField(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return repairMangledLatexControlChars(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function stripMcqStemPrefix(text: string): string {
  return text
    .replace(
      /^(?:\*\*\s*(?:Question\s+\d+|\d+\s*\.\s*Question)\s*[:.]?\s*\*\*|\*\*\s*\d+[.)]\s*\*\*|Question\s+\d+\s*[.):]?|\d+\.\s*Question\s*[:.]?|\d+[.)])\s*/i,
      '',
    )
    .trim();
}

export function normalizeDirectMcqBatch(
  rawQuestions: unknown,
  options: { priorStems?: string[] } = {},
): {
  questions: DirectMcqQuestion[];
  rejected: DirectMcqValidationFailure[];
} {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return { questions: [], rejected: [{ index: 0, reason: 'missing questions array' }] };
  }

  const normalized: DirectMcqQuestion[] = [];
  const rejected: DirectMcqValidationFailure[] = [];
  const seenKeys = new Set<string>((options.priorStems || []).map(normalizeMcqStemKey).filter(Boolean));

  rawQuestions.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      rejected.push({ index, reason: 'malformed question object' });
      return;
    }
    const obj = item as Record<string, unknown>;
    const rawQuestion = cleanMcqTextField(obj.question);
    const question = stripMcqStemPrefix(rawQuestion);

    const optionsRaw = Array.isArray(obj.options) ? obj.options : null;
    if (!question || !optionsRaw || optionsRaw.length !== 4) {
      rejected.push({ index, reason: 'missing question stem or 4 options' });
      return;
    }

    const opts = optionsRaw.map((opt) =>
      cleanMcqTextField(opt).replace(/^[A-Da-d][.):]\s*/, '').trim(),
    );
    if (opts.some((opt) => !opt) || new Set(opts.map((o) => o.toLowerCase())).size !== 4) {
      rejected.push({ index, reason: 'empty or duplicate options' });
      return;
    }

    const correctIndex = Number(obj.correct_index);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
      rejected.push({ index, reason: 'invalid correct_index' });
      return;
    }

    const rawExplanation = cleanMcqTextField(obj.explanation);
    const explanation = rawExplanation
      .replace(/^(?:\*\*\s*Explanation\s*[:.]?\s*\*\*|Explanation\s*[:.]?)\s*/i, '')
      .trim();

    const typedOpts: [string, string, string, string] = [opts[0], opts[1], opts[2], opts[3]];
    const explanationError = validateExplanationSubstance(explanation, typedOpts, correctIndex);
    if (explanationError) {
      rejected.push({ index, reason: explanationError });
      return;
    }

    const syllogismCheck = verifySyllogismMcqConsistency(question, typedOpts, correctIndex);
    if (!syllogismCheck.valid) {
      rejected.push({ index, reason: syllogismCheck.reason || 'syllogism logic mismatch' });
      return;
    }

    if (isNearDuplicateStem(question, seenKeys)) {
      rejected.push({ index, reason: 'duplicate question stem' });
      return;
    }
    seenKeys.add(normalizeMcqStemKey(question));

    const sourcePages = Array.isArray(obj.source_pages)
      ? [...new Set(obj.source_pages.map(Number).filter((p) => Number.isInteger(p) && p > 0))].sort(
          (a, b) => a - b,
        )
      : undefined;

    normalized.push({
      question,
      options: typedOpts,
      correct_index: correctIndex,
      explanation,
      ...(sourcePages && sourcePages.length > 0 ? { source_pages: sourcePages } : {}),
    });
  });

  return { questions: normalized, rejected };
}

/** Validates raw structured MCQ JSON returned by Groq/Gemini. */
export function normalizeDirectMcqQuestions(rawQuestions: unknown): DirectMcqQuestion[] | null {
  const { questions } = normalizeDirectMcqBatch(rawQuestions);
  return questions.length > 0 ? questions : null;
}

function isPositionalOptionText(option: string): boolean {
  return /\b(?:all|none|both|neither)\s+of\s+(?:the\s+)?above\b|\b(?:only|both|neither)\s+(?:option|choice)\s*[a-d]\b|\b(?:both|neither|either)\s+[a-d]\s+(?:and|or|nor)\s+[a-d]\b/i.test(
    option,
  );
}

/**
 * Balances answer-letter patterns across A/B/C/D when a batch leans heavily on one index,
 * without altering options whose wording depends on fixed ordering ("All of the above") or
 * explanations that explicitly cite option letters.
 */
export function rebalanceDirectMcqAnswerIndices(questions: DirectMcqQuestion[]): DirectMcqQuestion[] {
  if (questions.length < 4) return questions;

  const counts = [0, 0, 0, 0];
  questions.forEach((q) => {
    counts[q.correct_index] += 1;
  });
  const maxShare = Math.max(...counts) / questions.length;
  if (maxShare < 0.6) return questions;

  let nextTarget = 0;
  return questions.map((q) => {
    const desiredIndex = nextTarget % 4;
    nextTarget += 1;
    if (desiredIndex === q.correct_index) return q;
    if (
      q.options.some(isPositionalOptionText) ||
      /\b(?:option|choice)\s+[A-D]\b/i.test(q.explanation)
    ) {
      return q;
    }
    const updatedOptions: [string, string, string, string] = [...q.options] as [
      string,
      string,
      string,
      string,
    ];
    const temp = updatedOptions[desiredIndex];
    updatedOptions[desiredIndex] = updatedOptions[q.correct_index];
    updatedOptions[q.correct_index] = temp;
    return {
      ...q,
      options: updatedOptions,
      correct_index: desiredIndex,
    };
  });
}

/**
 * Formats validated MCQs deterministically into clean Markdown matching the student's
 * requested answer presentation (`with_answers`, `without_answers`, or `answers_at_end`).
 */
export function formatDirectMcqsMarkdown(
  questions: DirectMcqQuestion[],
  answerStyle: DirectMcqAnswerStyle,
): string {
  if (questions.length === 0) return '';
  const letters = ['A', 'B', 'C', 'D'] as const;

  const questionBlocks = questions.map((q, index) => {
    const qNumber = index + 1;
    const optionLines = q.options.map((opt, idx) => `${letters[idx]}) ${opt.trim()}`).join('\n\n');
    const citeSuffix =
      q.source_pages && q.source_pages.length > 0
        ? ` (${q.source_pages.map((p) => `p${p}`).join(', ')})`
        : '';

    if (answerStyle === 'without_answers' || answerStyle === 'answers_at_end') {
      return [
        `**${qNumber}. Question**`,
        q.question,
        `**Options:**`,
        optionLines,
      ].join('\n\n');
    }

    const correctLetter = letters[q.correct_index];
    const correctOption = q.options[q.correct_index];
    return [
      `**${qNumber}. Question**`,
      q.question,
      `**Options:**`,
      optionLines,
      `**Answer:** ${correctLetter}) ${correctOption}`,
      `**Explanation:**`,
      `${q.explanation}${citeSuffix}`,
    ].join('\n\n');
  });

  if (answerStyle !== 'answers_at_end') {
    return questionBlocks.join('\n\n---\n\n');
  }

  const answerKeyBlocks = questions.map((q, index) => {
    const qNumber = index + 1;
    const correctLetter = letters[q.correct_index];
    const correctOption = q.options[q.correct_index];
    const citeSuffix =
      q.source_pages && q.source_pages.length > 0
        ? ` (${q.source_pages.map((p) => `p${p}`).join(', ')})`
        : '';

    return [
      `**${qNumber}. Answer:** ${correctLetter}) ${correctOption}`,
      `**Explanation:**`,
      `${q.explanation}${citeSuffix}`,
    ].join('\n\n');
  });

  return [
    questionBlocks.join('\n\n---\n\n'),
    '---',
    '### Answer Key & Explanations',
    answerKeyBlocks.join('\n\n---\n\n'),
  ].join('\n\n');
}
