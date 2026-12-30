/**
 * AI Tutor Irrelevant Question & Intent Classification
 *
 * Detects student questions that are outside the scope of their academic study session
 * (e.g. Previous Year Question papers requests, profile updates, Live Quiz Arena navigation,
 * admin contact, casual chit-chat / jokes / weather) and returns immediate polite explanations
 * and module redirects with zero additional LLM latency or cost.
 *
 * Ensures that all valid academic questions (including rephrased queries, requests for
 * examples/analogies, follow-ups, comparisons, and syllabus/exam prep) continue normally.
 */

export type TutorIrrelevantCategory =
  | 'question_papers'
  | 'profile_management'
  | 'live_quiz_arena'
  | 'admin_support'
  | 'casual_off_topic'
  | 'casual_greeting';

export interface TutorRelevanceClassification {
  isRelevant: boolean;
  category?: TutorIrrelevantCategory;
  responseMessage?: string;
  redirectTarget?: string;
}

export const TUTOR_SCOPE_RESPONSES = {
  question_papers: {
    category: 'question_papers' as const,
    redirectTarget: '/question-papers',
    responseMessage:
      'This question is outside the scope of your current study topic. However, you can search, view, and download previous-year question papers, model question papers, and solved papers in the [Question Papers](/question-papers) section of StudyMate AI. Best of luck with your exams!',
  },
  profile_management: {
    category: 'profile_management' as const,
    redirectTarget: '/profile',
    responseMessage:
      'This question is outside the scope of your current study session. You can manage your academic profile, update your USN, department, semester, college details, and avatar directly in the [Profile](/profile) section of StudyMate AI.',
  },
  live_quiz_arena: {
    category: 'live_quiz_arena' as const,
    redirectTarget: '/live-quiz-arena',
    responseMessage:
      'This question is outside the scope of your current study session. To enter your Live Quiz Code, join live college competitions, or view contest rankings, please visit the [Live Quiz Arena](/live-quiz-arena) from the sidebar navigation.',
  },
  admin_support: {
    category: 'admin_support' as const,
    redirectTarget: undefined,
    responseMessage:
      'This question is outside the scope of your current academic study topic. For student cohort verification, academic approvals, or administrative support, please contact your verified college administrator or department coordinator directly, or reach out to StudyMate AI support.',
  },
  casual_off_topic: {
    category: 'casual_off_topic' as const,
    redirectTarget: undefined,
    responseMessage:
      'This question is outside the scope of your current study session. As your StudyMate AI Tutor, I am dedicated to helping you master academic concepts, solve subject doubts, and prepare for your exams. Please feel free to ask any questions related to your current subject, syllabus, or uploaded study material!',
  },
} as const;

/**
 * Checks if a question is asking for previous year question papers or PYQs.
 */
function isQuestionPaperRequest(text: string): boolean {
  // Explicit PYQ acronyms
  if (/\b(?:pyqs?|p-y-q-s?)\b/i.test(text)) return true;

  // Previous year papers / past year papers / solved papers
  if (/\b(?:previous|past|prior|old|last\s+\d+\s+years?)\s+(?:year\s+)?(?:question\s+)?papers?\b/i.test(text)) {
    return true;
  }
  if (/\bmodel\s+(?:question\s+)?papers?\b/i.test(text)) {
    return true;
  }
  if (/\bsolved\s+(?:question\s+)?papers?\b/i.test(text)) {
    return true;
  }

  // "Can I get / where to find / download question papers"
  const hasQuestionPaper = /\bquestion\s+papers?\b/i.test(text);
  if (hasQuestionPaper) {
    const hasRetrievalAction = /\b(?:get|find|download|access|where|give\s+me|send\s+me|looking\s+for|available|provide|have\s+any)\b/i.test(text);
    if (hasRetrievalAction) return true;
  }

  return false;
}

/**
 * Checks if a question is asking how to update user profile or account settings.
 */
function isProfileUpdateRequest(text: string): boolean {
  // Guard against scientific/academic uses:
  // "velocity profile", "aerodynamic profile", "soil profile", "temperature profile", "code profiling", etc.
  if (/\b(?:velocity|soil|aerodynamic|temperature|depth|pressure|profiler|profiling|chromatographic|beam|wing|airfoil|camber)\s+profiles?\b/i.test(text)) {
    return false;
  }
  if (/\bprofiles?\s+of\s+(?:velocity|soil|temperature|pressure|wind|fluid|flow)\b/i.test(text)) {
    return false;
  }

  // Account / student profile update patterns
  if (/\b(?:update|change|edit|modify|reset)\s+(?:my\s+)?(?:profile|usn|avatar|account\s+details|password|display\s+name)\b/i.test(text)) {
    return true;
  }
  if (/\bhow\s+(?:do|can)\s+i\s+(?:update|change|edit|modify)\s+(?:my\s+)?(?:profile|usn|department|branch|semester|college|avatar|details|password)\b/i.test(text)) {
    return true;
  }
  if (/\bwhere\s+(?:do|can)\s+i\s+(?:update|change|edit)\s+(?:my\s+)?(?:profile|usn|details)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:account\s+settings|edit\s+profile|profile\s+settings)\b/i.test(text) && text.trim().split(/\s+/).length <= 6) {
    return true;
  }

  return false;
}

/**
 * Checks if a question is asking about joining Live Quiz Arena or quiz codes.
 */
function isLiveQuizArenaRequest(text: string): boolean {
  // Guard against tutor's own quiz feature ("quiz me on...", "make a quiz", "create an MCQ quiz")
  if (/\b(?:quiz\s+me|generate\s+(?:a\s+)?quiz|make\s+(?:a\s+)?quiz|create\s+(?:a\s+)?quiz|practice\s+quiz|mcq\s+quiz)\b/i.test(text)) {
    return false;
  }

  // Live Quiz Arena joining / codes / competitions
  if (/\b(?:join|enter|attend|access)\s+(?:the\s+)?(?:live\s+quiz(?:\s+arena)?|quiz\s+arena)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:live\s+quiz\s+code|arena\s+(?:quiz\s+)?code|quiz\s+code)\b/i.test(text) &&
      /\b(?:code|join|enter|arena|live)\b/i.test(text)) {
    return true;
  }
  if (/\bwhere\s+(?:do|can)\s+i\s+(?:enter|type|input|find)\s+(?:the\s+)?(?:live\s+)?quiz\s+code\b/i.test(text)) {
    return true;
  }
  if (/\bhow\s+(?:do|can)\s+i\s+(?:join|participate\s+in)\s+(?:the\s+)?(?:live\s+quiz(?:\s+arena)?|quiz\s+arena)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:when\s+is|schedule\s+for|timing\s+of)\s+(?:the\s+)?(?:next\s+)?(?:live\s+quiz|quiz\s+arena|live\s+competition)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:live\s+quiz\s+competition|live\s+quiz\s+arena)\b/i.test(text)) {
    return true;
  }

  return false;
}

/**
 * Checks if a question is asking to contact administration or support.
 */
function isAdminSupportRequest(text: string): boolean {
  // Guard against academic concepts: "system administrator in OS", "database administrator in DBMS"
  if (/\b(?:database\s+administrator|system\s+administrator|dba|admin\s+rights|admin\s+privileges|administrator\s+role\s+in)\b/i.test(text) &&
      !/\b(?:how|contact|reach|call|email|message|helpdesk|support|approval)\b/i.test(text)) {
    return false;
  }

  if (/\b(?:how\s+(?:do|can)\s+i|where\s+(?:do|can)\s+i|can\s+i|should\s+i)\s+(?:contact|reach(?:\s+out)?(?:\s+to)?|message|email|call)\s+(?:the\s+)?(?:admin|administrator|college\s+admin|support|helpdesk|operator)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:contact|reach\s+out\s+to|message|email)\s+(?:the\s+)?(?:admin|administrator|support\s+team|college\s+operator|helpdesk|college\s+admin)\b/i.test(text)) {
    return true;
  }
  if (/\bwho\s+is\s+(?:the\s+)?(?:admin|administrator|college\s+admin)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:admin|administrator|helpdesk)\s+contact(?:\s+details)?\b/i.test(text)) {
    return true;
  }
  if (/\bhow\s+to\s+get\s+admin\s+approval\b/i.test(text)) {
    return true;
  }
  if (/\b(?:admin|administrator|operator)\s+(?:for\s+)?approval\b/i.test(text)) {
    return true;
  }

  return false;
}

/**
 * Checks if a question is casual chit-chat, weather, jokes, or non-academic entertainment.
 */
function isCasualOffTopic(text: string): boolean {
  const clean = text.trim();

  // Jokes / entertainment
  if (/\b(?:tell|give|share|crack)\s+(?:me\s+)?(?:a\s+)?joke\b/i.test(clean)) return true;
  if (/\bmake\s+me\s+laugh\b/i.test(clean)) return true;
  if (/\bcan\s+you\s+tell\s+(?:me\s+)?(?:a\s+)?joke\b/i.test(clean)) return true;

  // Weather queries (guarding against geological "weathering")
  if (/\bweathering\b/i.test(clean)) return false;
  if (/\bwhat(?:'s|\s+is)\s+the\s+weather\b/i.test(clean)) return true;
  if (/\bhow(?:'s|\s+is)\s+the\s+weather\b/i.test(clean)) return true;
  if (/\bweather\s+(?:today|tomorrow|outside|report|forecast|in\s+[a-z]+)\b/i.test(clean)) return true;
  if (/\bis\s+it\s+(?:raining|sunny|cloudy|cold|hot)\s+outside\b/i.test(clean)) return true;

  // Casual sports scores / matches / movies
  if (/\bwho\s+won\s+the\s+(?:cricket\s+match|football\s+match|match|ipl|game|world\s+cup)\b/i.test(clean)) return true;
  if (/\b(?:cricket|ipl|football|fifa)\s+(?:score|live\s+score)\b/i.test(clean)) return true;
  if (/\brecommend\s+(?:me\s+)?a\s+(?:good\s+)?movie\b/i.test(clean)) return true;
  if (/\bwhat\s+(?:movies?|songs?)\s+(?:do\s+you\s+like|should\s+i\s+watch)\b/i.test(clean)) return true;

  // Non-academic bot identity / personal questions
  if (/\b(?:sing|play)\s+(?:me\s+)?a\s+song\b/i.test(clean)) return true;
  if (/\bdo\s+you\s+have\s+feelings\b/i.test(clean)) return true;
  if (/\bare\s+you\s+(?:a\s+)?(?:human|robot|real)\b/i.test(clean) && clean.split(/\s+/).length <= 7) return true;
  if (/\bwhat\s+are\s+your\s+hobbies\b/i.test(clean)) return true;
  if (/\bwho\s+is\s+your\s+(?:girlfriend|boyfriend|crush)\b/i.test(clean)) return true;

  return false;
}

/**
 * Checks whether a question is unequivocally academic.
 * Academic questions must NEVER be flagged as irrelevant.
 */
function isDefinitelyAcademic(text: string): boolean {
  // Explanations, definitions, calculations, comparisons, examples, code requests
  const academicStarters = /^\s*(?:explain|describe|what\s+is|what\s+are|how\s+does|how\s+do|why\s+does|why\s+do|why\s+is|define|differentiate|distinguish|compare|contrast|calculate|derive|prove|solve|implement|write\s+(?:a\s+)?(?:program|code|function|query|script)|show\s+(?:an?\s+)?example|give\s+(?:an?\s+)?example|provide\s+(?:an?\s+)?example|illustrate|summarize|detail|analyze|outline)\b/i;
  if (academicStarters.test(text)) {
    // If it contains "question papers" or "profile" update specifically, let specific checkers handle it.
    if (!/\b(?:question\s+papers?|pyqs?|profile|live\s+quiz\s+code|admin)\b/i.test(text)) {
      return true;
    }
  }

  // Contextual follow-up patterns in a study chat
  const followUpPatterns = /^\s*(?:why\?|why\s+so\?|how\?|can\s+you\s+elaborate|(?:can\s+you\s+)?explain\s+(?:this|that|it|further|again|step)|what\s+about|what\s+if|is\s+this|is\s+that|does\s+this|so\s+does|in\s+other\s+words|(?:can\s+you\s+)?give\s+(?:me\s+)?another\s+example|simpler\s+explanation|in\s+simple\s+terms)\b/i;
  if (followUpPatterns.test(text)) {
    return true;
  }

  // Core STEM / academic technical vocabulary
  const stemKeywords = /\b(?:algorithm|data\s+structure|complexity|big\s*o|sorting|binary\s+tree|graph|matrix|array|linked\s+list|stack|queue|recursion|database|sql|table|relation|schema|foreign\s+key|normalization|os|operating\s+system|process|thread|deadlock|semaphore|paging|cache|memory|cpu|network|tcp|udp|ip|packet|routing|compiler|parsing|automata|turing|grammar|calculus|derivative|integral|differential|vector|polynomial|eigenvalue|theorem|proof|physics|chemistry|circuit|voltage|current|resistor|transistor|logic\s+gate|boolean|entropy|thermodynamics|newton|joule|friction|kinematics)\b/i;
  if (stemKeywords.test(text)) {
    // If it mentions previous question papers or profile update, let specific checks run,
    // but if it's asking about academic exam questions (e.g. "Important questions for trees and graphs"), it's academic!
    if (!/\b(?:update\s+my\s+profile|change\s+my\s+usn|contact\s+the\s+admin)\b/i.test(text)) {
      if (/\b(?:important\s+topics|important\s+questions|how\s+to\s+prepare|syllabus|key\s+concepts)\b/i.test(text)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Classifies whether a student's prompt is relevant to academic tutoring,
 * or whether it should receive an immediate redirect or scope notification.
 *
 * @param question The raw question or message sent by the student.
 * @param _sessionContext Optional context (topic title, attached PDF flag, message count).
 * @returns TutorRelevanceClassification
 */
export function classifyTutorQuestionRelevance(
  question: string,
  _sessionContext?: {
    topic?: string;
    hasPdf?: boolean;
    hasContext?: boolean;
  }
): TutorRelevanceClassification {
  const clean = (question || '').trim();
  if (!clean) {
    return { isRelevant: true };
  }

  // 1. Check for Question Paper / PYQ requests (Prompt explicitly requests redirect to Question Papers)
  if (isQuestionPaperRequest(clean)) {
    return {
      isRelevant: false,
      category: 'question_papers',
      responseMessage: TUTOR_SCOPE_RESPONSES.question_papers.responseMessage,
      redirectTarget: TUTOR_SCOPE_RESPONSES.question_papers.redirectTarget,
    };
  }

  // 2. Check for Profile update / account management requests
  if (isProfileUpdateRequest(clean)) {
    return {
      isRelevant: false,
      category: 'profile_management',
      responseMessage: TUTOR_SCOPE_RESPONSES.profile_management.responseMessage,
      redirectTarget: TUTOR_SCOPE_RESPONSES.profile_management.redirectTarget,
    };
  }

  // 3. Check for Live Quiz Arena / join code requests
  if (isLiveQuizArenaRequest(clean)) {
    return {
      isRelevant: false,
      category: 'live_quiz_arena',
      responseMessage: TUTOR_SCOPE_RESPONSES.live_quiz_arena.responseMessage,
      redirectTarget: TUTOR_SCOPE_RESPONSES.live_quiz_arena.redirectTarget,
    };
  }

  // 4. Check for administrator contact / support requests
  if (isAdminSupportRequest(clean)) {
    return {
      isRelevant: false,
      category: 'admin_support',
      responseMessage: TUTOR_SCOPE_RESPONSES.admin_support.responseMessage,
    };
  }

  // 5. Check for pure conversational greetings or thanks before PDF retrieval
  if (/^(?:hello|hi+|hey+|hiya|good\s+(?:morning|afternoon|evening)|namaste)(?:\s+there)?(?:[,\s]+(?:can\s+you\s+help(?:\s+me)?|how\s+are\s+you))?\s*[!.?]*$/i.test(clean)) {
    return {
      isRelevant: false,
      category: 'casual_greeting',
      responseMessage: 'Hello! 👋 How can I help you today?',
    };
  }
  if (/^(?:thanks?(?:\s+you)?|thank\s+you(?:\s+so\s+much)?|okay+|ok+|got\s+it|makes\s+sense)\s*[!.?]*$/i.test(clean)) {
    return {
      isRelevant: false,
      category: 'casual_greeting',
      responseMessage: "You're welcome! Let me know whenever you'd like to ask another question or practice MCQs.",
    };
  }

  // 6. Check for casual chit-chat, jokes, weather, entertainment
  if (isCasualOffTopic(clean)) {
    return {
      isRelevant: false,
      category: 'casual_off_topic',
      responseMessage: TUTOR_SCOPE_RESPONSES.casual_off_topic.responseMessage,
    };
  }

  // 6. Safeguard: All other questions (including technical definitions, follow-ups, comparisons,
  // problem solving, and subject-specific exam preparation) are marked relevant and proceed to LLM.
  return { isRelevant: true };
}
