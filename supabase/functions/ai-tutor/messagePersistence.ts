import type { TutorDifficulty, TutorOutputIntent } from '../_shared/aiTutorIntent.ts';
import type { TutorMessageVisual } from '../_shared/aiTutorVisuals.ts';

export type TutorMessageInsert = {
  id: string;
  conversation_id: string;
  user_id: string;
  role: 'user' | 'assistant';
  content: string;
  source_pages: number[];
  source_visuals?: TutorMessageVisual[];
  structured_diagram?: Record<string, unknown> | null;
  marks_requested: string | null;
  difficulty_level?: TutorDifficulty | null;
  output_intent?: TutorOutputIntent | null;
  mcq_count?: number | null;
  created_at: string;
};

export type TutorMessagePersistenceError = { code?: string; message?: string };
export type TutorMessagePersistenceResult =
  | { ok: true; messages: Array<Record<string, unknown>>; retriedWithoutMarks: boolean }
  | { ok: false; error: TutorMessagePersistenceError; retriedWithoutMarks: boolean };

export type TutorMessagePersistenceDependencies = {
  upsert: (rows: Array<Record<string, unknown>>) => Promise<{ error: TutorMessagePersistenceError | null }>;
  load: (ids: string[], conversationId: string, userId: string) => Promise<{
    messages: Array<Record<string, unknown>> | null;
    error: TutorMessagePersistenceError | null;
  }>;
};

function isMissingColumn(error: TutorMessagePersistenceError | null, columnName: string): boolean {
  if (!error) return false;
  const mentionsColumn = new RegExp(columnName, 'i').test(error.message || '');
  const missingColumnCode = error.code === 'PGRST204' || error.code === '42703';
  return mentionsColumn && missingColumnCode;
}

export function createTutorMessageRows(
  conversationId: string,
  userId: string,
  question: string,
  answer: string,
  citationPages: number[],
  marksRequested: string | null,
  messageIds: [string, string] = [crypto.randomUUID(), crypto.randomUUID()],
  createdAt = new Date().toISOString(),
  sourceVisuals: TutorMessageVisual[] = [],
  structuredDiagram: Record<string, unknown> | null = null,
  metadata?: {
    difficultyLevel?: TutorDifficulty | null;
    outputIntent?: TutorOutputIntent | null;
    mcqCount?: number | null;
  },
): [TutorMessageInsert, TutorMessageInsert] {
  const assistantCreatedAt = new Date(Date.parse(createdAt) + 1).toISOString();
  const extraMetadata = metadata
    ? {
        ...(metadata.difficultyLevel !== undefined ? { difficulty_level: metadata.difficultyLevel } : {}),
        ...(metadata.outputIntent !== undefined ? { output_intent: metadata.outputIntent } : {}),
        ...(metadata.mcqCount !== undefined ? { mcq_count: metadata.mcqCount } : {}),
      }
    : {};
  return [
    {
      id: messageIds[0],
      conversation_id: conversationId,
      user_id: userId,
      role: 'user',
      content: question,
      source_pages: [],
      source_visuals: [],
      structured_diagram: null,
      marks_requested: marksRequested,
      ...extraMetadata,
      created_at: createdAt,
    },
    {
      id: messageIds[1],
      conversation_id: conversationId,
      user_id: userId,
      role: 'assistant',
      content: answer,
      source_pages: citationPages,
      source_visuals: sourceVisuals,
      structured_diagram: structuredDiagram,
      marks_requested: marksRequested,
      ...extraMetadata,
      created_at: assistantCreatedAt,
    },
  ];
}

/**
 * Persist a generated pair idempotently. Existing deployments may still be
 * missing optional columns like marks_requested, difficulty_level, output_intent,
 * mcq_count, source_visuals, or structured_diagram;
 * retry only when PostgREST/Postgres reports that exact missing column.
 */
export async function persistTutorMessageRows(
  rows: [TutorMessageInsert, TutorMessageInsert],
  dependencies: TutorMessagePersistenceDependencies,
): Promise<TutorMessagePersistenceResult> {
  let rowsToSave: Array<Record<string, unknown>> = rows;
  let retriedWithoutMarks = false;
  let result = await dependencies.upsert(rowsToSave);

  if (isMissingColumn(result.error, 'difficulty_level|output_intent|mcq_count')) {
    rowsToSave = rowsToSave.map(({ difficulty_level: _d, output_intent: _o, mcq_count: _m, ...row }) => row);
    result = await dependencies.upsert(rowsToSave);
  }

  if (isMissingColumn(result.error, 'structured_diagram')) {
    rowsToSave = rowsToSave.map(({ structured_diagram: _structuredDiagram, ...row }) => row);
    result = await dependencies.upsert(rowsToSave);
  }

  if (isMissingColumn(result.error, 'source_visuals')) {
    rowsToSave = rowsToSave.map(({ source_visuals: _sourceVisuals, ...row }) => row);
    result = await dependencies.upsert(rowsToSave);
  }

  if (isMissingColumn(result.error, 'marks_requested')) {
    retriedWithoutMarks = true;
    rowsToSave = rowsToSave.map(({ marks_requested: _marksRequested, ...row }) => row);
    result = await dependencies.upsert(rowsToSave);
  }

  if (result.error) return { ok: false, error: result.error, retriedWithoutMarks };

  const stored = await dependencies.load(rows.map(({ id }) => id), rows[0].conversation_id, rows[0].user_id);
  if (stored.error) return { ok: false, error: stored.error, retriedWithoutMarks };
  const messages = stored.messages || [];
  const byId = new Map(messages.map((message) => [message.id, message]));
  const ordered = rows.map(({ id }) => byId.get(id)).filter((message): message is Record<string, unknown> => Boolean(message));
  if (ordered.length !== rows.length) {
    return { ok: false, error: { code: 'PERSISTENCE_VERIFY_FAILED' }, retriedWithoutMarks };
  }

  return { ok: true, messages: ordered, retriedWithoutMarks };
}
