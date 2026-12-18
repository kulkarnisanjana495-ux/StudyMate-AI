import {
  detectDirectMcqRequest,
  extractExplicitDirectMcqCount,
  extractDirectMcqTopic,
  parseExplicitMarksFromPrompt,
  type DirectMcqAnswerStyle,
} from './aiTutorDirectMcq.ts';

export type TutorMode = 'explanation' | 'quiz';
export type TutorIntent = TutorMode | 'ambiguous';
export type TutorOutputIntent = 'explanation' | 'mcq';
export type TutorDifficulty = 'beginner' | 'intermediate' | 'expert';
export type TutorClarificationStage =
  | 'choose_output_type'
  | 'choose_marks'
  | 'choose_difficulty'
  | 'choose_mcq_count';

export type TutorConversationalIntentKind =
  | 'greeting'
  | 'general_conversation'
  | 'educational_question'
  | 'direct_mcq_request'
  | 'mcq_request'
  | 'follow_up'
  | 'ambiguous';

export interface TutorMessageIntentResult {
  kind: TutorConversationalIntentKind;
  mode?: TutorMode;
  reply?: string;
  quizTopic?: string;
  quizCount?: number;
  hasExplicitCount?: boolean;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
  explicitMarks?: { marks: string; customMarks?: number; numericMarks: number } | null;
  explicitDifficulty?: TutorDifficulty | null;
  requiresExamSelection?: boolean;
}

export type TutorPendingClarification =
  | {
      stage: 'choose_output_type';
      question: string;
      presetDifficulty?: TutorDifficulty;
    }
  | {
      stage: 'choose_marks';
      question: string;
      presetDifficulty?: TutorDifficulty;
    }
  | {
      stage: 'choose_difficulty';
      question: string;
      marks: string | null;
      customMarks?: number;
    }
  | {
      stage: 'choose_mcq_count';
      question: string;
      mcqAnswerStyle?: DirectMcqAnswerStyle;
      quizMode?: 'direct' | 'interactive';
      topic?: string;
    };

export interface TutorConditionalActionPlan {
  action:
    | 'reply_locally'
    | 'generate_explanation'
    | 'generate_mcq'
    | 'launch_quiz'
    | 'ask_output_type'
    | 'ask_marks'
    | 'ask_difficulty'
    | 'ask_mcq_count';
  outputIntent?: TutorOutputIntent;
  reply?: string;
  marks?: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
  quizTopic?: string;
  quizMode?: 'direct' | 'interactive';
  isFollowUp?: boolean;
}

export type PendingClarificationResolution =
  | { type: 'output_type_selected'; outputIntent: TutorOutputIntent }
  | { type: 'marks_selected'; marks: string | null; customMarks?: number }
  | { type: 'difficulty_selected'; difficulty: TutorDifficulty }
  | { type: 'mcq_count_selected'; count: number }
  | { type: 'invalid'; error: string }
  | { type: 'unrelated_new_message' };

const QUIZ_PATTERNS = [
  /\b(?:take|start|launch|open|begin|conduct|play|create|make|give\s+me)\s+(?:an?\s+)?(?:interactive\s+)?(?:mcq\s+)?quiz\b/gi,
  /\b(?:start|take|begin)\s+(?:a\s+)?(?:practice\s+)?test\b/gi,
  /\btest\s+my\s+(?:knowledge|understanding|skills?|prep|preparation)\b/gi,
  /\btest\s+me\b(?:\s+with\s+questions?)?/gi,
];

const EXPLICIT_EXPLANATION_PREFIX_REGEX =
  /^\s*(?:(?:hey|hi|hello)(?:\s+there)?[,\s]+)?(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|kindly\s+)?(?:explain|describe|elaborate(?:\s+on)?|teach\s+me(?:\s+about)?|define|differentiate(?:\s+between)?|distinguish(?:\s+between)?|compare(?:\s+and\s+contrast)?|contrast|discuss|derive|prove|summarize|summarise|outline|enumerate|list|state(?:\s+and\s+explain)?|calculate|compute|solve|evaluate|draw|sketch|illustrate|write\s+(?:a|an)\s+(?:short\s+|brief\s+|detailed\s+)?(?:note|notes|essay|answer|summary|explanation|program|code|function|query|script)|short\s+notes?\s+(?:on|about)|implement|give\s+(?:me\s+)?(?:an?\s+)?example\s+of|show\s+(?:me\s+)?(?:an?\s+)?example\s+of|how\s+(?:does|do)\b|why\s+(?:is|are|does|do)\b)\b/i;

const EXPLICIT_EXPLANATION_PHRASE_REGEX =
  /\b(?:explain\s+(?:this|the|how|why|in\s+detail|with)|in\s+detail\b|short\s+notes?\s+(?:on|about)|write\s+(?:a|an)\s+(?:short\s+|brief\s+|detailed\s+)?(?:note|essay|explanation)|working\s+principle\s+of|differentiate\s+between|difference(?:s)?\s+between|distinguish\s+between|compare\s+(?:and\s+contrast\s+)?|advantages\s+and\s+disadvantages|merits\s+and\s+demerits|pros\s+and\s+cons|step[\s-]+by[\s-]+step\s+(?:explanation|working|derivation|solution))\b/i;

const LIGHTWEIGHT_CLARIFICATION_FOLLOW_UP_REGEX =
  /^\s*(?:(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:explain\s+(?:this|that|it)(?:\s+(?:again|further|more|simply|clearly|step\s+by\s+step|in\s+detail))?|explain\s+again|repeat\s+(?:that|this|it)|continue|go\s+on|tell\s+me\s+more|elaborate(?:\s+(?:more|on\s+(?:that|this|it)))?|give\s+(?:me\s+)?(?:another|an?)\s+example|another\s+example(?:\s+please)?|simpler\s+explanation|in\s+simple\s+terms|summarize\s+(?:that|this|it)|(?:clarify|rephrase)(?:\s+(?:that|this|it|that\s+point|what\s+you\s+meant))?(?:\s+please)?|what\s+(?:do|did)\s+you\s+mean(?:\s+by\s+.+)?|why|why\s+so|how))\s*[?.!]*$/i;

const ACADEMIC_FOLLOW_UP_PREFIX_REGEX =
  /^\s*(?:(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:what\s+(?:about|if)\s+\S+|how\s+(?:about|is|are|can|could|should|would|did)\s+\S+|why\s+(?:should|would|could|can)\s+\S+|what\s+(?:is|are)\s+the\s+(?:function|functions|role|purpose|significance|importance|advantage|advantages|disadvantage|disadvantages|difference|differences|working|mechanism|use|uses|effect|effects|cause|causes|step|steps|component|components|principle)\b))/i;

const EXPLICIT_FOLLOW_UP_PHRASE_REGEX =
  /^\s*(?:(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:explain\s+(?:this|that|it)(?:\s+(?:again|further|more|simply|clearly|step\s+by\s+step|in\s+detail))?|explain\s+again|repeat\s+(?:that|this|it)|continue|go\s+on|tell\s+me\s+more|elaborate(?:\s+(?:more|on\s+(?:that|this|it)))?|give\s+(?:me\s+)?(?:another|an?)\s+example|another\s+example(?:\s+please)?|simpler\s+explanation|in\s+simple\s+terms|summarize\s+(?:that|this|it)|what\s+about\s+.+|what\s+if\s+.+|why\??|why\s+so\??|how\??))\s*[?.!]*$/i;

const ANAPHORIC_REFERENCE_REGEX =
  /\b(?:it|its|this|that|these|those|they|them|theirs|same|above|previous|earlier|former|latter)\b/i;

const FOLLOW_UP_STOPWORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'a', 'an', 'of', 'in', 'to', 'for',
  'on', 'at', 'by', 'with', 'from', 'as', 'that', 'this', 'which', 'what', 'when', 'where', 'who',
  'how', 'why', 'do', 'does', 'did', 'has', 'have', 'had', 'and', 'or', 'not', 'can', 'could',
  'would', 'should', 'please', 'tell', 'me', 'about', 'explain', 'describe', 'define', 'give',
  'write', 'short', 'note', 'marks', 'mark', 'working', 'principle', 'pdf', 'chapter', 'topic',
]);

const GREETING_CORE_REGEX =
  /^(?:hello|hi+|hey+|hiya|howdy|greetings|namaste|good\s+(?:morning|afternoon|evening|day)|yo)(?:\s+there|\s+ai\s+tutor|\s+tutor)?$/i;

const GREETING_WITH_GENERIC_HELP_REGEX =
  /^(?:hello|hi+|hey+|hiya|good\s+(?:morning|afternoon|evening|day)|namaste)(?:\s+there|\s+ai\s+tutor|\s+tutor)?(?:[,\s]+(?:how\s+are\s+you(?:\s+doing)?|can\s+you\s+help(?:\s+me)?|could\s+you\s+help(?:\s+me)?|i\s+need\s+(?:some\s+)?help|help\s+me(?:\s+study)?|are\s+you\s+there))?\s*[!.?]*$/i;

const GENERAL_CONVERSATION_REGEX =
  /^(?:thanks?(?:\s+you)?(?:\s+so\s+much|\s+a\s+lot|\s+very\s+much)?|thank\s+you(?:\s+so\s+much|\s+a\s+lot|\s+very\s+much)?|ty|okay+|ok+|alright|got\s+it|understood|makes\s+sense|sounds\s+good|great|awesome|cool|nice|perfect|bye|goodbye|see\s+you(?:\s+soon|\s+later)?|can\s+you\s+help\s+me|could\s+you\s+help\s+me|i\s+need\s+help|how\s+are\s+you(?:\s+doing)?)\s*[!.?]*$/i;

const GENERIC_NAME_PLACEHOLDERS = new Set(['student', 'user', 'administrator', 'admin', 'guest', 'unknown']);
const HONORIFIC_PREFIXES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'prof']);

const NUMBER_WORDS_SMALL: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, twentyfive: 25, thirty: 30,
};

/** Extract a student's first name cleanly from their authenticated display name; never hardcode fallback names. */
export function extractStudentFirstName(fullName?: string | null): string | null {
  if (typeof fullName !== 'string') return null;
  const trimmed = fullName.trim();
  if (!trimmed || trimmed.includes('@')) return null;
  const tokens = trimmed
    .split(/\s+/)
    .map((token) => token.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ'-]/g, ''))
    .filter(Boolean);
  const firstToken =
    tokens.length > 1 && HONORIFIC_PREFIXES.has(tokens[0].toLowerCase()) ? tokens[1] : tokens[0] || '';
  if (firstToken.length < 2 || GENERIC_NAME_PLACEHOLDERS.has(firstToken.toLowerCase())) return null;
  return firstToken[0].toUpperCase() + firstToken.slice(1);
}

const DIFFICULTY_DOMAIN_FALSE_POSITIVES =
  /\b(?:intermediate\s+(?:value\s+theorem|code|representation|language|node|nodes|host|hosts|state|states|layer|layers|step|steps|product|products|metabolite|metabolites|frequency|frequencies)|expert\s+systems?)\b/gi;

const EXPLICIT_BEGINNER_REGEX =
  /\b(?:beginner(?:'s|\s+level|\s+friendly|\s+mode)?|for\s+beginners?|in\s+beginner\s+(?:terms|style)|at\s+(?:a\s+)?(?:beginner|basic)\s+level|explain\s+(?:in\s+)?simple\s+terms|in\s+simple\s+words|easy\s+(?:level|terms)|layman(?:'s)?\s+terms)\b/i;

const EXPLICIT_INTERMEDIATE_REGEX =
  /\b(?:intermediate\s+(?:level|mode|depth)|at\s+(?:an?\s+)?intermediate\s+(?:level|depth)|for\s+intermediate\s+(?:students?|learners?)|medium\s+(?:level|difficulty))\b/i;

const EXPLICIT_EXPERT_REGEX =
  /\b(?:expert\s+(?:level|mode|depth)|at\s+(?:an?\s+)?(?:expert|advanced)\s+(?:level|depth)|for\s+experts?|in[\s-]+depth\s+technical\s+(?:level|depth))\b/i;

/**
 * Extracts an explicitly specified explanation difficulty level (`beginner`,
 * `intermediate`, or `expert`) while guarding against academic topic phrases
 * like "intermediate value theorem" or "expert system".
 */
export function extractExplicitDifficultyFromPrompt(prompt: string): TutorDifficulty | null {
  const sanitized = prompt.replace(DIFFICULTY_DOMAIN_FALSE_POSITIVES, ' ').trim();
  if (!sanitized) return null;
  if (EXPLICIT_BEGINNER_REGEX.test(sanitized)) return 'beginner';
  if (EXPLICIT_INTERMEDIATE_REGEX.test(sanitized)) return 'intermediate';
  if (EXPLICIT_EXPERT_REGEX.test(sanitized)) return 'expert';
  return null;
}

export function extractTutorQuizCount(prompt: string): number | undefined {
  const sanitized = prompt
    .replace(/\b(?:with|having)\s+(?:4|four)\s+options?\b/gi, '')
    .replace(/\b(?:4|four)[\s-]+option(?:s)?\b/gi, '');
  const match = sanitized.match(
    /\b(\d{1,2})\s*(?!marks?\b|options?\b)(?:mcqs?|multiple[\s-]?choice\s+questions?|objective\s+questions?|questions?|quiz\s+questions?)\b/i,
  );
  if (!match) return undefined;
  const count = Number.parseInt(match[1], 10);
  return Number.isInteger(count) && count >= 1 && count <= 30 ? count : undefined;
}

function buildPersonalizedGreetingReply(
  cleanPrompt: string,
  firstName: string | null,
  greetingAlreadyUsed: boolean,
): string {
  const lower = cleanPrompt.toLowerCase();
  const useName = Boolean(firstName && !greetingAlreadyUsed);
  const nameClause = useName ? `, ${firstName}` : '';

  if (/\b(?:can\s+you\s+help|could\s+you\s+help|need\s+(?:some\s+)?help|help\s+me)\b/i.test(lower)) {
    return `Hello${nameClause}! 👋 Of course — what subject, question, or PDF topic would you like to study today?`;
  }
  if (/^good\s+morning\b/i.test(lower)) {
    return `Good morning${nameClause}! How can I help you today?`;
  }
  if (/^good\s+afternoon\b/i.test(lower)) {
    return `Good afternoon${nameClause}! How can I help you today?`;
  }
  if (/^good\s+evening\b/i.test(lower)) {
    return `Good evening${nameClause}! How can I help you today?`;
  }
  if (/^hey+\b/i.test(lower)) {
    return `Hey${nameClause}! What can I help you with?`;
  }
  if (/^hi+\b/i.test(lower)) {
    return `Hi${nameClause}! What would you like to learn today?`;
  }
  return `Hello${nameClause}! 👋 How can I help you today?`;
}

function buildGeneralConversationReply(cleanPrompt: string): string {
  const lower = cleanPrompt.toLowerCase();
  if (/\b(?:thank|thanks|ty)\b/i.test(lower)) {
    return "You're welcome! Let me know if you'd like to explore another topic or practice MCQs.";
  }
  if (/\b(?:bye|goodbye|see\s+you)\b/i.test(lower)) {
    return 'Goodbye! Best of luck with your studies — come back anytime you have questions.';
  }
  if (/\b(?:can\s+you\s+help|could\s+you\s+help|i\s+need\s+help)\b/i.test(lower)) {
    return 'Of course! Tell me the question, concept, or PDF topic you would like help with.';
  }
  if (/\bhow\s+are\s+you\b/i.test(lower)) {
    return "I'm doing great and ready to help you study! What would you like to work on today?";
  }
  return "Glad that helped! Let me know whenever you want to ask a question or follow up on a topic.";
}

function extractSubstantiveTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !FOLLOW_UP_STOPWORDS.has(w));
  return new Set(words);
}

/**
 * Checks whether a question is an explicit explanation request (e.g. "Explain...",
 * "Describe...", "Define...", "Write a short note on...", "Differentiate...",
 * "Discuss the advantages...") rather than an open "What is X?" or bare topic.
 */
export function hasExplicitExplanationIntent(prompt: string): boolean {
  const clean = prompt.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (parseExplicitMarksFromPrompt(clean)) return true;
  if (EXPLICIT_EXPLANATION_PREFIX_REGEX.test(clean)) return true;
  if (EXPLICIT_EXPLANATION_PHRASE_REGEX.test(clean)) return true;
  return false;
}

/**
 * Checks whether a student message inside an active explanation conversation is a
 * contextual follow-up referring to the previous answer/topic.
 */
export function isContextualExplanationFollowUp(
  prompt: string,
  priorMessages: Array<{ role: string; content: string }> = [],
): boolean {
  if (!priorMessages || priorMessages.length === 0) return false;
  const clean = prompt.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!clean) return false;

  // Don't treat a fresh "Write a short note on <brand new topic>" or explicit new marks request without overlap as simple follow-up
  if (EXPLICIT_FOLLOW_UP_PHRASE_REGEX.test(clean)) return true;
  if (ANAPHORIC_REFERENCE_REGEX.test(clean)) return true;

  const recentContext = priorMessages
    .slice(-4)
    .map((m) => m.content)
    .join(' ');
  const recentTokens = extractSubstantiveTokens(recentContext);
  const promptTokens = extractSubstantiveTokens(clean);
  if (promptTokens.size === 0) return false;

  for (const token of promptTokens) {
    if (recentTokens.has(token)) {
      return true;
    }
  }
  return false;
}

/** Explicit requests select a mode; open "What is X?" and bare topics remain ambiguous. */
export function detectTutorIntent(prompt: string): TutorIntent {
  const normalized = prompt.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!normalized) return 'ambiguous';

  // Priority 1: Explicit MCQ or interactive quiz requests (even when "explain"/"with explanations" appears inside the MCQ ask)
  const directMcq = detectDirectMcqRequest(normalized);
  if (directMcq.isDirectMcq) {
    return 'explanation';
  }
  if (directMcq.isInteractiveQuiz) {
    return 'quiz';
  }
  for (const pattern of QUIZ_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(normalized)) {
      return 'quiz';
    }
  }

  // Priority 2: Explicit explanation requests or follow-up phrases
  if (hasExplicitExplanationIntent(normalized) || EXPLICIT_FOLLOW_UP_PHRASE_REGEX.test(normalized)) {
    return 'explanation';
  }

  return 'ambiguous';
}

/**
 * Full conversational intent classifier distinguishing greetings, small talk,
 * explicit explanation requests, direct self-study MCQs, interactive quizzes,
 * contextual follow-ups, and unclear/open topics ("What is DBMS?", "What is a thermal power plant?").
 */
export function classifyTutorMessageIntent(
  prompt: string,
  options: {
    hasConversationHistory?: boolean;
    priorMessages?: Array<{ role: string; content: string }>;
    hasPdf?: boolean;
    displayName?: string | null;
    greetingAlreadyUsed?: boolean;
  } = {},
): TutorMessageIntentResult {
  const clean = prompt.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!clean) return { kind: 'ambiguous' };

  const priorMessages = options.priorMessages || [];
  const hasHistory = Boolean(options.hasConversationHistory || priorMessages.length > 0);
  const firstName = extractStudentFirstName(options.displayName);
  const greetingAlreadyUsed = Boolean(options.greetingAlreadyUsed);

  // 0. Pure greetings & small talk (checked first for crisp short phrases so "Hi" / "Hello" / "Thank you" never hit RAG)
  const withoutTrailingPunct = clean.replace(/[!?.]+$/, '').trim();
  if (GREETING_CORE_REGEX.test(withoutTrailingPunct) || GREETING_WITH_GENERIC_HELP_REGEX.test(clean)) {
    return {
      kind: 'greeting',
      reply: buildPersonalizedGreetingReply(clean, firstName, greetingAlreadyUsed),
    };
  }
  if (GENERAL_CONVERSATION_REGEX.test(clean)) {
    return {
      kind: 'general_conversation',
      reply: buildGeneralConversationReply(clean),
    };
  }

  // 1. Priority 1: Explicit MCQ generation / interactive quiz requests
  const directMcq = detectDirectMcqRequest(clean, priorMessages);
  const explicitCount = extractExplicitDirectMcqCount(clean) ?? extractTutorQuizCount(clean);

  if (directMcq.isInteractiveQuiz) {
    return {
      kind: 'mcq_request',
      mode: 'quiz',
      quizTopic: directMcq.topic || getTutorQuizTopic(clean),
      quizCount: explicitCount,
      hasExplicitCount: explicitCount !== undefined,
    };
  }

  if (directMcq.isDirectMcq) {
    return {
      kind: 'direct_mcq_request',
      mode: 'explanation',
      mcqAnswerStyle: directMcq.answerStyle,
      quizTopic: directMcq.topic || getTutorQuizTopic(clean),
      quizCount: directMcq.hasExplicitCount ? directMcq.count : undefined,
      hasExplicitCount: directMcq.hasExplicitCount,
    };
  }

  const explicitMarks = parseExplicitMarksFromPrompt(clean);
  const explicitDifficulty = extractExplicitDifficultyFromPrompt(clean);

  // 2. Priority 3 check inside active explanation history:
  //    a) Lightweight meta-clarifications ("Explain that again", "Continue", "Another example") respond naturally without exam-marks selection
  //    b) Academic follow-up questions ("Explain the function of the condenser", "Why is the condenser needed?") preserve context AND enforce conditional marks -> difficulty checks
  const lastAssistantMsg = [...priorMessages].reverse().find((m) => m.role === 'assistant');
  const priorWasMcq = Boolean(
    lastAssistantMsg && /\*\*(?:\d+\.\s*Question|Question\s+\d+\.?)\*\*/i.test(lastAssistantMsg.content),
  );
  if (
    hasHistory &&
    !priorWasMcq &&
    !explicitMarks &&
    LIGHTWEIGHT_CLARIFICATION_FOLLOW_UP_REGEX.test(clean)
  ) {
    return {
      kind: 'follow_up',
      mode: 'explanation',
      explicitMarks: null,
      explicitDifficulty,
      requiresExamSelection: false,
    };
  }

  // 3. Priority 2: Explicit explanation request or academic follow-up (with or without marks / difficulty)
  if (hasExplicitExplanationIntent(clean) || (hasHistory && !priorWasMcq && ACADEMIC_FOLLOW_UP_PREFIX_REGEX.test(clean))) {
    if (hasHistory && !priorWasMcq && isContextualExplanationFollowUp(clean, priorMessages)) {
      return {
        kind: 'follow_up',
        mode: 'explanation',
        explicitMarks,
        explicitDifficulty,
        requiresExamSelection: true,
      };
    }
    return {
      kind: 'educational_question',
      mode: 'explanation',
      explicitMarks,
      explicitDifficulty,
    };
  }

  // Contextual follow-up questions referring to prior academic topic/entities inside explanation chat
  if (
    hasHistory &&
    !priorWasMcq &&
    (isContextualExplanationFollowUp(clean, priorMessages) || EXPLICIT_FOLLOW_UP_PHRASE_REGEX.test(clean))
  ) {
    return {
      kind: 'follow_up',
      mode: 'explanation',
      explicitMarks,
      explicitDifficulty,
      requiresExamSelection: true,
    };
  }

  // 4. Priority 4: Unclear / open questions ("What is DBMS?", "What is a thermal power plant?", bare topics, generic PDF topic queries)
  return { kind: 'ambiguous', explicitDifficulty };
}

/**
 * Resolves the exact next step for a submitted message across both initial chat
 * and active conversation turns: generate directly, reply locally, or ask ONE
 * missing conditional clarification (Explanation/MCQ, Marks, Difficulty, or MCQ count).
 */
export function resolveTutorConditionalActionPlan(
  prompt: string,
  options: {
    hasConversationHistory?: boolean;
    priorMessages?: Array<{ role: string; content: string }>;
    hasPdf?: boolean;
    displayName?: string | null;
    greetingAlreadyUsed?: boolean;
    selectedComposerMarks?: string | null;
    selectedComposerCustomMarks?: number | null;
    selectedComposerDifficulty?: TutorDifficulty | null;
  } = {},
): TutorConditionalActionPlan {
  const intent = classifyTutorMessageIntent(prompt, options);

  if (intent.kind === 'greeting' || intent.kind === 'general_conversation') {
    return {
      action: 'reply_locally',
      reply: intent.reply || 'Hello! How can I help you today?',
    };
  }

  if (intent.kind === 'mcq_request') {
    return {
      action: 'launch_quiz',
      outputIntent: 'mcq',
      quizMode: 'interactive',
      quizTopic: intent.quizTopic,
      mcqCount: intent.quizCount,
    };
  }

  if (intent.kind === 'direct_mcq_request') {
    if (intent.hasExplicitCount && intent.quizCount) {
      return {
        action: 'generate_mcq',
        outputIntent: 'mcq',
        quizMode: 'direct',
        mcqCount: intent.quizCount,
        mcqAnswerStyle: intent.mcqAnswerStyle || 'with_answers',
        quizTopic: intent.quizTopic,
      };
    }
    return {
      action: 'ask_mcq_count',
      outputIntent: 'mcq',
      quizMode: 'direct',
      mcqAnswerStyle: intent.mcqAnswerStyle || 'with_answers',
      quizTopic: intent.quizTopic,
    };
  }

  const resolvedDifficulty: TutorDifficulty | undefined =
    intent.explicitDifficulty ?? options.selectedComposerDifficulty ?? undefined;

  if (intent.kind === 'follow_up' && intent.requiresExamSelection === false) {
    return {
      action: 'generate_explanation',
      outputIntent: 'explanation',
      marks: null,
      ...(resolvedDifficulty ? { difficulty: resolvedDifficulty } : {}),
      isFollowUp: true,
    };
  }

  if (intent.kind === 'educational_question' || intent.kind === 'follow_up') {
    const isFollowUpFlag = intent.kind === 'follow_up' ? { isFollowUp: true } : {};
    if (intent.explicitMarks) {
      return resolvedDifficulty
        ? {
            action: 'generate_explanation',
            outputIntent: 'explanation',
            marks: intent.explicitMarks.marks,
            customMarks: intent.explicitMarks.customMarks,
            difficulty: resolvedDifficulty,
            ...isFollowUpFlag,
          }
        : {
            action: 'ask_difficulty',
            outputIntent: 'explanation',
            marks: intent.explicitMarks.marks,
            customMarks: intent.explicitMarks.customMarks,
            ...isFollowUpFlag,
          };
    }
    const rawComposerMarks = typeof options.selectedComposerMarks === 'string'
      ? options.selectedComposerMarks.trim().toLowerCase()
      : '';
    if (rawComposerMarks === 'auto') {
      return resolvedDifficulty
        ? {
            action: 'generate_explanation',
            outputIntent: 'explanation',
            marks: null,
            difficulty: resolvedDifficulty,
            ...isFollowUpFlag,
          }
        : {
            action: 'ask_difficulty',
            outputIntent: 'explanation',
            marks: null,
            ...isFollowUpFlag,
          };
    }
    if (['2', '5', '7', '10', '15'].includes(rawComposerMarks)) {
      return resolvedDifficulty
        ? {
            action: 'generate_explanation',
            outputIntent: 'explanation',
            marks: rawComposerMarks,
            difficulty: resolvedDifficulty,
            ...isFollowUpFlag,
          }
        : {
            action: 'ask_difficulty',
            outputIntent: 'explanation',
            marks: rawComposerMarks,
            ...isFollowUpFlag,
          };
    }
    if (
      rawComposerMarks === 'custom' &&
      typeof options.selectedComposerCustomMarks === 'number' &&
      Number.isInteger(options.selectedComposerCustomMarks) &&
      options.selectedComposerCustomMarks >= 1 &&
      options.selectedComposerCustomMarks <= 100
    ) {
      return resolvedDifficulty
        ? {
            action: 'generate_explanation',
            outputIntent: 'explanation',
            marks: 'custom',
            customMarks: options.selectedComposerCustomMarks,
            difficulty: resolvedDifficulty,
            ...isFollowUpFlag,
          }
        : {
            action: 'ask_difficulty',
            outputIntent: 'explanation',
            marks: 'custom',
            customMarks: options.selectedComposerCustomMarks,
            ...isFollowUpFlag,
          };
    }
    return {
      action: 'ask_marks',
      outputIntent: 'explanation',
      ...(resolvedDifficulty ? { difficulty: resolvedDifficulty } : {}),
      ...isFollowUpFlag,
    };
  }

  return {
    action: 'ask_output_type',
    ...(resolvedDifficulty ? { difficulty: resolvedDifficulty } : {}),
  };
}

/**
 * Parses typed replies when the student responds directly in text while a
 * conditional clarification prompt ("What would you like to generate?", marks,
 * difficulty, or MCQ count) is active.
 */
export function resolvePendingClarificationReply(
  replyText: string,
  pending: TutorPendingClarification,
): PendingClarificationResolution {
  const clean = replyText.trim();
  const lower = clean.toLowerCase();
  if (!clean) return { type: 'unrelated_new_message' };

  if (pending.stage === 'choose_output_type') {
    if (/^(?:1|explanation|explain|descriptive|theory|answer)\b[!.]*$/i.test(lower)) {
      return { type: 'output_type_selected', outputIntent: 'explanation' };
    }
    if (/^(?:2|mcqs?|multiple[\s-]?choice(?:\s+questions?)?|objective(?:\s+questions?)?|quiz)\b[!.]*$/i.test(lower)) {
      return { type: 'output_type_selected', outputIntent: 'mcq' };
    }
    return { type: 'unrelated_new_message' };
  }

  if (pending.stage === 'choose_marks') {
    if (/^(?:auto(?:\s*\(marks\s+not\s+required\))?|not\s+required|no\s+marks|none|skip)\b[!.]*$/i.test(lower)) {
      return { type: 'marks_selected', marks: null };
    }
    const marksMatch = lower.match(/^(?:for\s+)?(\d+(?:\.\d+)?)\s*(?:marks?)?[!.]*$/);
    if (marksMatch) {
      const num = Number(marksMatch[1]);
      if (!Number.isInteger(num) || num < 1 || num > 100) {
        return { type: 'invalid', error: 'Custom marks must be a positive whole number from 1 to 100.' };
      }
      if ([2, 5, 7, 10, 15].includes(num)) {
        return { type: 'marks_selected', marks: String(num) };
      }
      return { type: 'marks_selected', marks: 'custom', customMarks: num };
    }
    if (/^-\d+\s*(?:marks?)?$/.test(lower)) {
      return { type: 'invalid', error: 'Custom marks must be a positive whole number from 1 to 100.' };
    }
    return { type: 'unrelated_new_message' };
  }

  if (pending.stage === 'choose_difficulty') {
    if (/^(?:1|beginner(?:\s+level)?|easy|simple)\b[!.]*$/i.test(lower)) {
      return { type: 'difficulty_selected', difficulty: 'beginner' };
    }
    if (/^(?:2|intermediate(?:\s+level)?|medium)\b[!.]*$/i.test(lower)) {
      return { type: 'difficulty_selected', difficulty: 'intermediate' };
    }
    if (/^(?:3|expert(?:\s+level)?|advanced)\b[!.]*$/i.test(lower)) {
      return { type: 'difficulty_selected', difficulty: 'expert' };
    }
    return { type: 'unrelated_new_message' };
  }

  if (pending.stage === 'choose_mcq_count') {
    const numMatch = lower.match(/^(?:generate\s+|give\s+me\s+)?(\d+(?:\.\d+)?)\s*(?:mcqs?|questions?|ones?)?[!.]*$/);
    if (numMatch) {
      const count = Number(numMatch[1]);
      if (!Number.isInteger(count) || count < 1 || count > 30) {
        return { type: 'invalid', error: 'Enter a positive whole number of MCQs from 1 to 30.' };
      }
      return { type: 'mcq_count_selected', count };
    }
    const wordKey = lower.replace(/\s+/g, '').replace(/(?:mcqs?|questions?|ones?|[!.])$/g, '');
    if (NUMBER_WORDS_SMALL[wordKey]) {
      return { type: 'mcq_count_selected', count: NUMBER_WORDS_SMALL[wordKey] };
    }
    if (/^-\d+/.test(lower)) {
      return { type: 'invalid', error: 'Enter a positive whole number of MCQs from 1 to 30.' };
    }
    return { type: 'unrelated_new_message' };
  }

  return { type: 'unrelated_new_message' };
}

export function selectTutorIntent(prompt: string, mode: TutorMode): { prompt: string; mode: TutorMode } {
  return { prompt: prompt.trim(), mode };
}

/** Strip common assessment wording so the quiz topic is useful and concise. */
export function getTutorQuizTopic(prompt: string): string {
  const topic = prompt.trim()
    .replace(/^(?:please\s+)?(?:give|create|make|generate|conduct|start)\s+(?:me\s+)?(?:\d+\s+)?(?:an?\s+)?(?:mcqs?|mcq\s+quiz|multiple[\s-]?choice questions?|objective questions?|quiz|test|assessment)(?:\s+on|\s+about|\s+for|\s+of)?\s*/i, '')
    .replace(/^(?:please\s+)?(?:mcqs?|multiple[\s-]?choice questions?|objective questions?)(?:\s+(?:on|about|for|of))?\s*[:–-]?\s*/i, '')
    .replace(/^(?:please\s+)?(?:test|assess)\s+my\s+(.+?)\s+(?:knowledge|understanding|skills?)$/i, '$1')
    .replace(/^(?:please\s+)?(?:test|assess)\s+my\s+(?:knowledge|understanding|skills?)\s+(?:of|in|about)\s*/i, '')
    .replace(/[?.!]+$/, '')
    .trim();
  return (topic || prompt.trim()).slice(0, 200);
}
