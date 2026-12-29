import type { DirectMcqAnswerStyle } from './aiTutorDirectMcq.ts';
import type { TutorDifficulty, TutorOutputIntent } from './aiTutorIntent.ts';

export const AI_TUTOR_CONVERSATION_ACTIONS = [
  'ask',
  'edit_question',
  'regenerate_diagram',
  'generate_quiz',
] as const;

export const AI_TUTOR_DIFFICULTY_LEVELS = [
  'beginner',
  'intermediate',
  'expert',
] as const;

export type AiTutorConversationAction = (typeof AI_TUTOR_CONVERSATION_ACTIONS)[number];

export function normalizeTutorDifficulty(value: unknown): TutorDifficulty | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().toLowerCase();
  if (cleaned === 'beginner' || cleaned === 'intermediate' || cleaned === 'expert') {
    return cleaned;
  }
  return null;
}

export const AI_TUTOR_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidTutorUuid(value: unknown): value is string {
  return typeof value === 'string' && AI_TUTOR_UUID_REGEX.test(value.trim());
}

export function normalizeTutorUuid(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export interface AskTutorRequestPayload {
  action: 'ask';
  conversation_id: string;
  question: string;
  marks: string | null;
  custom_marks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcq_count?: number;
  mcq_answer_style?: DirectMcqAnswerStyle;
}

export interface EditTutorQuestionRequestPayload {
  action: 'edit_question';
  conversation_id: string;
  message_id: string;
  question: string;
  marks: string | null;
  custom_marks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcq_count?: number;
  mcq_answer_style?: DirectMcqAnswerStyle;
}

export interface GenerateTutorQuizRequestPayload {
  action: 'generate_quiz';
  conversation_id: string;
  topic: string;
  question_count: number;
}

export type TutorConversationRequestPayload =
  | AskTutorRequestPayload
  | EditTutorQuestionRequestPayload
  | GenerateTutorQuizRequestPayload;

export function buildAskTutorRequest(input: {
  conversationId: string;
  question: string;
  marks: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
}): AskTutorRequestPayload {
  const conversationId = normalizeTutorUuid(input.conversationId);
  if (!isValidTutorUuid(conversationId)) {
    throw new Error('Create or open a saved AI Tutor conversation before sending a question.');
  }
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question || question.length > 1500) {
    throw new Error('Enter a question of up to 1,500 characters.');
  }
  const normalizedIntent: TutorOutputIntent | undefined =
    input.intent === 'mcq' || input.intent === 'explanation' ? input.intent : undefined;
  const normalizedDifficulty = normalizeTutorDifficulty(input.difficulty) ?? undefined;
  const validMcqCount =
    typeof input.mcqCount === 'number' &&
    Number.isInteger(input.mcqCount) &&
    input.mcqCount >= 1 &&
    input.mcqCount <= 30
      ? input.mcqCount
      : undefined;
  const validAnswerStyle: DirectMcqAnswerStyle | undefined =
    input.mcqAnswerStyle === 'with_answers' ||
    input.mcqAnswerStyle === 'without_answers' ||
    input.mcqAnswerStyle === 'answers_at_end'
      ? input.mcqAnswerStyle
      : undefined;

  if (normalizedIntent === 'mcq') {
    return {
      action: 'ask',
      conversation_id: conversationId,
      question,
      marks: null,
      intent: 'mcq',
      ...(validMcqCount !== undefined ? { mcq_count: validMcqCount } : {}),
      ...(validAnswerStyle ? { mcq_answer_style: validAnswerStyle } : {}),
    };
  }

  const normalizedMarks = typeof input.marks === 'string' && input.marks.trim()
    ? input.marks.trim().toLowerCase()
    : null;
  if (normalizedMarks === 'custom' && typeof input.customMarks === 'number' && Number.isInteger(input.customMarks)) {
    return {
      action: 'ask',
      conversation_id: conversationId,
      question,
      marks: 'custom',
      custom_marks: input.customMarks,
      ...(normalizedDifficulty ? { difficulty: normalizedDifficulty } : {}),
      ...(normalizedIntent ? { intent: normalizedIntent } : {}),
    };
  }
  return {
    action: 'ask',
    conversation_id: conversationId,
    question,
    marks: normalizedMarks,
    ...(normalizedDifficulty ? { difficulty: normalizedDifficulty } : {}),
    ...(normalizedIntent ? { intent: normalizedIntent } : {}),
    ...(validMcqCount !== undefined ? { mcq_count: validMcqCount } : {}),
    ...(validAnswerStyle ? { mcq_answer_style: validAnswerStyle } : {}),
  };
}

export function buildEditTutorQuestionRequest(input: {
  conversationId: string;
  messageId: string;
  question: string;
  marks: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
}): EditTutorQuestionRequestPayload {
  const conversationId = normalizeTutorUuid(input.conversationId);
  if (!isValidTutorUuid(conversationId)) {
    throw new Error('A valid saved conversation is required before editing a question.');
  }
  const messageId = normalizeTutorUuid(input.messageId);
  if (!isValidTutorUuid(messageId)) {
    throw new Error('A valid saved question ID is required before editing.');
  }
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question || question.length > 1500) {
    throw new Error('Enter a question of up to 1,500 characters.');
  }
  const normalizedIntent: TutorOutputIntent | undefined =
    input.intent === 'mcq' || input.intent === 'explanation' ? input.intent : undefined;
  const normalizedDifficulty = normalizeTutorDifficulty(input.difficulty) ?? undefined;
  const validMcqCount =
    typeof input.mcqCount === 'number' &&
    Number.isInteger(input.mcqCount) &&
    input.mcqCount >= 1 &&
    input.mcqCount <= 30
      ? input.mcqCount
      : undefined;
  const validAnswerStyle: DirectMcqAnswerStyle | undefined =
    input.mcqAnswerStyle === 'with_answers' ||
    input.mcqAnswerStyle === 'without_answers' ||
    input.mcqAnswerStyle === 'answers_at_end'
      ? input.mcqAnswerStyle
      : undefined;

  if (normalizedIntent === 'mcq') {
    return {
      action: 'edit_question',
      conversation_id: conversationId,
      message_id: messageId,
      question,
      marks: null,
      intent: 'mcq',
      ...(validMcqCount !== undefined ? { mcq_count: validMcqCount } : {}),
      ...(validAnswerStyle ? { mcq_answer_style: validAnswerStyle } : {}),
    };
  }

  const normalizedMarks = typeof input.marks === 'string' && input.marks.trim()
    ? input.marks.trim().toLowerCase()
    : null;
  if (normalizedMarks === 'custom' && typeof input.customMarks === 'number' && Number.isInteger(input.customMarks)) {
    return {
      action: 'edit_question',
      conversation_id: conversationId,
      message_id: messageId,
      question,
      marks: 'custom',
      custom_marks: input.customMarks,
      ...(normalizedDifficulty ? { difficulty: normalizedDifficulty } : {}),
      ...(normalizedIntent ? { intent: normalizedIntent } : {}),
    };
  }
  return {
    action: 'edit_question',
    conversation_id: conversationId,
    message_id: messageId,
    question,
    marks: normalizedMarks,
    ...(normalizedDifficulty ? { difficulty: normalizedDifficulty } : {}),
    ...(normalizedIntent ? { intent: normalizedIntent } : {}),
    ...(validMcqCount !== undefined ? { mcq_count: validMcqCount } : {}),
    ...(validAnswerStyle ? { mcq_answer_style: validAnswerStyle } : {}),
  };
}

export function buildGenerateTutorQuizRequest(input: {
  conversationId: string;
  topic: string;
  questionCount: number;
}): GenerateTutorQuizRequestPayload {
  const conversationId = normalizeTutorUuid(input.conversationId);
  if (!isValidTutorUuid(conversationId)) {
    throw new Error('Create or open a saved AI Tutor conversation before generating a quiz.');
  }
  const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
  if (!topic || topic.length > 200) {
    throw new Error('Enter a quiz topic of up to 200 characters.');
  }
  if (!Number.isInteger(input.questionCount) || input.questionCount < 1 || input.questionCount > 30) {
    throw new Error('Choose between 1 and 30 questions.');
  }
  return {
    action: 'generate_quiz',
    conversation_id: conversationId,
    topic,
    question_count: input.questionCount,
  };
}

export type TutorConversationRequestValidationResult =
  | {
      ok: true;
      action: AiTutorConversationAction;
      conversationId: string;
      messageId: string | null;
    }
  | {
      ok: false;
      status: 400;
      error: string;
      errorCategory:
        | 'missing_action'
        | 'invalid_action'
        | 'missing_conversation_id'
        | 'invalid_conversation_id'
        | 'missing_message_id'
        | 'invalid_message_id'
        | 'invalid_intent'
        | 'invalid_difficulty'
        | 'invalid_mcq_count';
    };

/**
 * Explicitly validates action, conversation_id, and (when required) message_id for
 * conversation-scoped AI Tutor Edge Function calls without collapsing unrelated failures.
 */
export function validateTutorConversationRequest(
  rawBody: unknown,
): TutorConversationRequestValidationResult {
  const body =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  const rawAction = typeof body.action === 'string' ? body.action.trim() : '';
  if (!rawAction) {
    return {
      ok: false,
      status: 400,
      error: "Missing required 'action' field in AI Tutor request.",
      errorCategory: 'missing_action',
    };
  }

  if (!(AI_TUTOR_CONVERSATION_ACTIONS as readonly string[]).includes(rawAction)) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported AI Tutor action '${rawAction}'. Expected one of: ${AI_TUTOR_CONVERSATION_ACTIONS.join(', ')}.`,
      errorCategory: 'invalid_action',
    };
  }

  const action = rawAction as AiTutorConversationAction;
  const rawConversationId = normalizeTutorUuid(body.conversation_id);
  if (!rawConversationId) {
    return {
      ok: false,
      status: 400,
      error: "Missing required 'conversation_id' field. Create or select a saved conversation first.",
      errorCategory: 'missing_conversation_id',
    };
  }

  if (!isValidTutorUuid(rawConversationId)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid 'conversation_id'. Expected a persisted conversation UUID.",
      errorCategory: 'invalid_conversation_id',
    };
  }

  if (action === 'ask' || action === 'edit_question') {
    if (body.intent !== undefined && body.intent !== null && body.intent !== 'explanation' && body.intent !== 'mcq') {
      return {
        ok: false,
        status: 400,
        error: "Invalid 'intent'. Expected 'explanation' or 'mcq'.",
        errorCategory: 'invalid_intent',
      };
    }
    if (body.difficulty !== undefined && body.difficulty !== null && !normalizeTutorDifficulty(body.difficulty)) {
      return {
        ok: false,
        status: 400,
        error: "Invalid 'difficulty'. Expected 'beginner', 'intermediate', or 'expert'.",
        errorCategory: 'invalid_difficulty',
      };
    }
    if (body.mcq_count !== undefined && body.mcq_count !== null) {
      const parsedCount =
        typeof body.mcq_count === 'number'
          ? body.mcq_count
          : typeof body.mcq_count === 'string' && /^\d{1,2}$/.test(body.mcq_count.trim())
            ? Number.parseInt(body.mcq_count.trim(), 10)
            : NaN;
      if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 30) {
        return {
          ok: false,
          status: 400,
          error: "Invalid 'mcq_count'. Expected a positive integer from 1 to 30.",
          errorCategory: 'invalid_mcq_count',
        };
      }
    }
  }

  const rawMessageId = normalizeTutorUuid(body.message_id);
  if (action === 'edit_question' || action === 'regenerate_diagram') {
    if (!rawMessageId) {
      return {
        ok: false,
        status: 400,
        error: `Missing required 'message_id' field for '${action}'.`,
        errorCategory: 'missing_message_id',
      };
    }
    if (!isValidTutorUuid(rawMessageId)) {
      return {
        ok: false,
        status: 400,
        error: `Invalid 'message_id' for '${action}'. Expected a persisted message UUID.`,
        errorCategory: 'invalid_message_id',
      };
    }
    return {
      ok: true,
      action,
      conversationId: rawConversationId,
      messageId: rawMessageId,
    };
  }

  return {
    ok: true,
    action,
    conversationId: rawConversationId,
    messageId: isValidTutorUuid(rawMessageId) ? rawMessageId : null,
  };
}
