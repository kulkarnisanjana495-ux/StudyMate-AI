import { isMarksRelevantPrompt, type DirectMcqAnswerStyle } from '../_shared/aiTutorDirectMcq.ts';
import type { TutorDifficulty, TutorOutputIntent } from '../_shared/aiTutorIntent.ts';
import { normalizeTutorDifficulty } from '../_shared/aiTutorRequestContract.ts';
import type { TutorSourceCitation, TutorVerificationSummary } from '../_shared/aiTutorEvidence.ts';
import type { TutorMessageVisual } from '../_shared/aiTutorVisuals.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseTutorEditQuestionRequest(body: unknown): {
  conversationId: string;
  messageId: string;
  question: string;
  marks: string | null;
  customMarks?: number;
  difficulty?: TutorDifficulty;
  intent?: TutorOutputIntent;
  mcqCount?: number;
  mcqAnswerStyle?: DirectMcqAnswerStyle;
} | null {
  if (!body || typeof body !== 'object') return null;
  const input = body as Record<string, unknown>;
  if (input.action !== 'edit_question') return null;
  const conversationId = typeof input.conversation_id === 'string' ? input.conversation_id.trim() : '';
  const messageId = typeof input.message_id === 'string' ? input.message_id.trim() : '';
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!UUID_REGEX.test(conversationId) || !UUID_REGEX.test(messageId) || !question || question.length > 1500) {
    return null;
  }

  let intent: TutorOutputIntent | undefined;
  if (input.intent !== undefined && input.intent !== null) {
    if (input.intent !== 'explanation' && input.intent !== 'mcq') return null;
    intent = input.intent;
  }

  let difficulty: TutorDifficulty | undefined;
  if (input.difficulty !== undefined && input.difficulty !== null) {
    const parsedDifficulty = normalizeTutorDifficulty(input.difficulty);
    if (!parsedDifficulty) return null;
    difficulty = parsedDifficulty;
  }

  let mcqCount: number | undefined;
  if (input.mcq_count !== undefined && input.mcq_count !== null) {
    const rawCount =
      typeof input.mcq_count === 'number'
        ? input.mcq_count
        : typeof input.mcq_count === 'string' && /^\d{1,2}$/.test(input.mcq_count.trim())
          ? Number.parseInt(input.mcq_count.trim(), 10)
          : NaN;
    if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > 30) return null;
    mcqCount = rawCount;
  }

  let mcqAnswerStyle: DirectMcqAnswerStyle | undefined;
  if (input.mcq_answer_style !== undefined && input.mcq_answer_style !== null) {
    if (
      input.mcq_answer_style !== 'with_answers' &&
      input.mcq_answer_style !== 'without_answers' &&
      input.mcq_answer_style !== 'answers_at_end'
    ) {
      return null;
    }
    mcqAnswerStyle = input.mcq_answer_style;
  }

  const intentPayload = {
    ...(intent ? { intent } : {}),
    ...(difficulty && intent !== 'mcq' ? { difficulty } : {}),
    ...(mcqCount !== undefined ? { mcqCount } : {}),
    ...(mcqAnswerStyle ? { mcqAnswerStyle } : {}),
  };

  if (intent === 'mcq') {
    return { conversationId, messageId, question, marks: null, ...intentPayload };
  }

  const customMarks =
    typeof input.custom_marks === 'number' && Number.isInteger(input.custom_marks)
      ? input.custom_marks
      : undefined;

  if (input.marks === null || input.marks === undefined) {
    return { conversationId, messageId, question, marks: null, ...intentPayload };
  }

  if (typeof input.marks !== 'string') return null;
  const marks = input.marks.trim().toLowerCase();

  if (marks === '' && !isMarksRelevantPrompt(question)) {
    return { conversationId, messageId, question, marks: null, ...intentPayload };
  }
  if (['auto', 'none'].includes(marks)) {
    return { conversationId, messageId, question, marks: null, ...intentPayload };
  }
  if (['2', '5', '7', '10', '15'].includes(marks)) {
    return { conversationId, messageId, question, marks, ...intentPayload };
  }
  if (marks === 'custom' && customMarks !== undefined && customMarks >= 1 && customMarks <= 100) {
    return { conversationId, messageId, question, marks, customMarks, ...intentPayload };
  }
  return null;
}

export interface EditableMessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: 'user' | 'assistant';
  content: string;
  source_pages: number[];
  source_visuals?: TutorMessageVisual[];
  marks_requested: string | null;
  difficulty_level?: TutorDifficulty | null;
  output_intent?: TutorOutputIntent | null;
  mcq_count?: number | null;
  created_at: string;
}

export interface EditQuestionDependencies {
  findTargetMessage: (
    conversationId: string,
    messageId: string,
    userId: string,
  ) => Promise<{ message: EditableMessageRow | null; errorCode?: string }>;
  loadPriorMessages: (
    conversationId: string,
    userId: string,
    beforeCreatedAt: string,
  ) => Promise<{ messages: Array<{ role: string; content: string }>; errorCode?: string }>;
  generateReply: (
    priorContext: Array<{ role: string; content: string }>,
    targetMessage?: EditableMessageRow,
  ) => Promise<{
    answer: string;
    sourcePages: number[];
    sourceVisuals: TutorMessageVisual[];
    sourceCitations?: TutorSourceCitation[];
    verificationSummary?: TutorVerificationSummary;
    structuredDiagram?: unknown;
    diagramError?: string | null;
    redirectTarget?: string | null;
    marksRequested?: string | null;
    difficultyLevel?: TutorDifficulty | null;
    outputIntent?: TutorOutputIntent | null;
    mcqCount?: number | null;
  }>;
  deleteMessagesAfter: (
    conversationId: string,
    userId: string,
    afterCreatedAt: string,
  ) => Promise<{ errorCode?: string }>;
  updateEditedUserMessage: (
    messageId: string,
    conversationId: string,
    userId: string,
    content: string,
    marksRequested: string | null,
    metadata?: {
      difficultyLevel?: TutorDifficulty | null;
      outputIntent?: TutorOutputIntent | null;
      mcqCount?: number | null;
    },
  ) => Promise<{ errorCode?: string }>;
  insertAssistantReply: (row: {
    id: string;
    conversation_id: string;
    user_id: string;
    role: 'assistant';
    content: string;
    source_pages: number[];
    source_visuals: TutorMessageVisual[];
    structured_diagram?: Record<string, unknown> | null;
    marks_requested: string | null;
    difficulty_level?: TutorDifficulty | null;
    output_intent?: TutorOutputIntent | null;
    mcq_count?: number | null;
    created_at: string;
  }) => Promise<{ errorCode?: string }>;
  loadConversationMessages?: (
    conversationId: string,
    userId: string,
  ) => Promise<{ messages: EditableMessageRow[] | null; errorCode?: string }>;
  touchConversation: (conversationId: string, userId: string, updatedAt: string) => Promise<void>;
}

export interface EditStageTimingsMs {
  target_lookup_ms: number;
  prior_context_ms: number;
  generation_ms: number;
  db_delete_after_ms: number;
  db_write_ms: number;
  db_reload_ms: number;
  total_edit_handler_ms: number;
}

export async function handleEditTutorQuestion(
  input: {
    userId: string;
    conversationId: string;
    messageId: string;
    editedQuestion: string;
    marksRequested: string | null;
  },
  deps: EditQuestionDependencies,
): Promise<
  | {
      status: 200;
      body: {
        messages?: EditableMessageRow[];
        edited_message: EditableMessageRow;
        regenerated_reply: EditableMessageRow;
        edited_message_id: string;
        source_citations?: TutorSourceCitation[];
        verification_summary?: TutorVerificationSummary;
        redirect_target?: string | null;
        stage_timings_ms: EditStageTimingsMs;
      };
    }
  | { status: 400 | 403 | 404 | 500; error: string }
> {
  const editStartedAt = Date.now();
  const question = input.editedQuestion.trim();
  if (!question || question.length > 1500) {
    return { status: 400, error: 'Enter an edited question of up to 1,500 characters.' };
  }

  const targetLookupStartedAt = Date.now();
  const lookup = await deps.findTargetMessage(input.conversationId, input.messageId, input.userId);
  const targetLookupMs = Date.now() - targetLookupStartedAt;
  if (lookup.errorCode) {
    return { status: 500, error: 'Could not verify the selected question.' };
  }
  const target = lookup.message;
  if (!target || target.user_id !== input.userId || target.conversation_id !== input.conversationId) {
    return { status: 404, error: 'The selected question was not found in this conversation.' };
  }
  if (target.role !== 'user') {
    return { status: 403, error: 'Only student-submitted questions can be edited.' };
  }

  const priorStartedAt = Date.now();
  const priorResult = await deps.loadPriorMessages(
    input.conversationId,
    input.userId,
    target.created_at,
  );
  const priorContextMs = Date.now() - priorStartedAt;
  if (priorResult.errorCode) {
    return { status: 500, error: 'Could not load earlier conversation context.' };
  }

  // Generate the replacement reply BEFORE modifying existing stored messages so
  // provider failures preserve the original history and the student's draft.
  const generationStartedAt = Date.now();
  const generated = await deps.generateReply(priorResult.messages, target);
  const generationMs = Date.now() - generationStartedAt;

  const deleteStartedAt = Date.now();
  const deleteAfter = await deps.deleteMessagesAfter(
    input.conversationId,
    input.userId,
    target.created_at,
  );
  const dbDeleteAfterMs = Date.now() - deleteStartedAt;
  if (deleteAfter.errorCode) {
    return { status: 500, error: 'Could not replace the previous response. Please retry.' };
  }

  const targetMs = Date.parse(target.created_at);
  const replyCreatedAt = new Date((Number.isFinite(targetMs) ? targetMs : Date.now()) + 1).toISOString();
  const effectiveMarksRequested =
    generated.marksRequested !== undefined ? generated.marksRequested : input.marksRequested;
  const effectiveDifficultyLevel = generated.difficultyLevel;
  const effectiveOutputIntent = generated.outputIntent;
  const effectiveMcqCount = generated.mcqCount;
  const extraMetadata = {
    ...(effectiveDifficultyLevel !== undefined ? { difficulty_level: effectiveDifficultyLevel } : {}),
    ...(effectiveOutputIntent !== undefined ? { output_intent: effectiveOutputIntent } : {}),
    ...(effectiveMcqCount !== undefined ? { mcq_count: effectiveMcqCount } : {}),
  };
  const assistantRow = {
    id: crypto.randomUUID(),
    conversation_id: input.conversationId,
    user_id: input.userId,
    role: 'assistant' as const,
    content: generated.answer,
    source_pages: generated.sourcePages,
    source_visuals: generated.sourceVisuals,
    structured_diagram:
      generated.structuredDiagram && typeof generated.structuredDiagram === 'object'
        ? (generated.structuredDiagram as Record<string, unknown>)
        : null,
    marks_requested: effectiveMarksRequested,
    ...extraMetadata,
    created_at: replyCreatedAt,
  };

  const writeStartedAt = Date.now();
  const [updateUser, insertReply] = await Promise.all([
    deps.updateEditedUserMessage(
      target.id,
      input.conversationId,
      input.userId,
      question,
      effectiveMarksRequested,
      Object.keys(extraMetadata).length > 0
        ? {
            difficultyLevel: effectiveDifficultyLevel,
            outputIntent: effectiveOutputIntent,
            mcqCount: effectiveMcqCount,
          }
        : undefined,
    ),
    deps.insertAssistantReply(assistantRow),
    deps.touchConversation(input.conversationId, input.userId, new Date().toISOString()),
  ]);
  const dbWriteMs = Date.now() - writeStartedAt;

  if (updateUser.errorCode) {
    return { status: 500, error: 'The edited question could not be saved. Please retry.' };
  }
  if (insertReply.errorCode) {
    return { status: 500, error: 'The regenerated answer could not be saved. Please retry.' };
  }

  const editedMessage: EditableMessageRow = {
    ...target,
    content: question,
    marks_requested: effectiveMarksRequested,
    ...extraMetadata,
  };
  const regeneratedReply: EditableMessageRow = {
    ...assistantRow,
  };

  let reloadedMessages: EditableMessageRow[] | undefined;
  let dbReloadMs = 0;
  if (deps.loadConversationMessages) {
    const reloadStartedAt = Date.now();
    const reloaded = await deps.loadConversationMessages(input.conversationId, input.userId);
    dbReloadMs = Date.now() - reloadStartedAt;
    if (reloaded.errorCode || !reloaded.messages) {
      return { status: 500, error: 'Updated messages could not be reloaded. Please refresh.' };
    }
    reloadedMessages = reloaded.messages;
  }

  return {
    status: 200,
    body: {
      ...(reloadedMessages ? { messages: reloadedMessages } : {}),
      edited_message: editedMessage,
      regenerated_reply: regeneratedReply,
      edited_message_id: target.id,
      ...(generated.sourceCitations ? { source_citations: generated.sourceCitations } : {}),
      ...(generated.verificationSummary ? { verification_summary: generated.verificationSummary } : {}),
      ...(generated.structuredDiagram ? { structured_diagram: generated.structuredDiagram } : {}),
      ...(generated.diagramError ? { diagram_error: generated.diagramError } : {}),
      ...(generated.redirectTarget ? { redirect_target: generated.redirectTarget } : {}),
      stage_timings_ms: {
        target_lookup_ms: targetLookupMs,
        prior_context_ms: priorContextMs,
        generation_ms: generationMs,
        db_delete_after_ms: dbDeleteAfterMs,
        db_write_ms: dbWriteMs,
        db_reload_ms: dbReloadMs,
        total_edit_handler_ms: Date.now() - editStartedAt,
      },
    },
  };
}
