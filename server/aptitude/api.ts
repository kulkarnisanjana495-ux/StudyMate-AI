import { ApiError, json, userClient } from '../pdfLearning/auth.ts';

export interface RecentAptitudeQuestion {
  id: string;
  topicId: string;
  question: string;
}

export async function getRecentAptitudeQuestionHistory(
  request: Request,
  topicIds: string[],
  session?: Awaited<ReturnType<typeof userClient>>,
): Promise<RecentAptitudeQuestion[]> {
  const { client, userId } = session ?? await userClient(request);
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await client
    .from('aptitude_attempts')
    .select('questions')
    .eq('user_id', userId)
    .eq('status', 'submitted')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    console.error('[aptitude] Recent question history lookup failed', {
      code: error.code || 'unknown',
    });
    throw new ApiError(503, 'Could not load recent question history. Please retry.');
  }

  const seenIds = new Set<string>();
  const seenStems = new Set<string>();
  const recentQuestions: RecentAptitudeQuestion[] = [];
  for (const attempt of data || []) {
    if (!Array.isArray(attempt.questions)) continue;
    for (const value of attempt.questions) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const question = value as Record<string, unknown>;
      if (typeof question.id !== 'string' || typeof question.topicId !== 'string' ||
          !topicIds.includes(question.topicId) || typeof question.question !== 'string' ||
          !question.question.trim()) continue;
      const stem = question.question.trim();
      if (seenIds.has(question.id) || seenStems.has(stem.toLocaleLowerCase())) continue;
      seenIds.add(question.id);
      seenStems.add(stem.toLocaleLowerCase());
      recentQuestions.push({ id: question.id, topicId: question.topicId, question: stem });
    }
  }
  return recentQuestions;
}

export async function callAptitudeRpc(request: Request, name: string, args: Record<string, unknown>, operation: string, session?: Awaited<ReturnType<typeof userClient>>): Promise<unknown> {
  const { client } = session ?? await userClient(request);
  const { data, error } = await client.rpc(name, args);
  if (error) {
    const message = error.message || '';
    if (/question bank does not have enough/i.test(message)) {
      throw new ApiError(503, 'The complete requested question set could not be prepared. No incomplete attempt was saved.');
    }
    if (/authentication required|attempt not found|invalid topic|invalid difficulty|invalid test type|invalid practice mode|invalid option|choose at least one topic|choose from 1 to 60|invalid duration/i.test(message)) {
      throw new ApiError(400, message);
    }
    if (/already been submitted|time has expired/i.test(message)) throw new ApiError(409, message);
    const code = typeof error.code === 'string' ? error.code : 'unknown';
    const safeMessage = message.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').replace(/gsk_[\w-]+/gi, '[REDACTED]').slice(0, 240);
    console.error('[aptitude] Database operation failed', { operation, code, message: safeMessage });
    if (code === 'PGRST202' || code === '42883') {
      throw new ApiError(503, `The aptitude workflow function is unavailable in Supabase (${code}). Verify that the required Aptitude migrations, including 20261123140000_add_generated_aptitude_attempts.sql, were applied, then refresh the PostgREST schema cache.`);
    }
    if (code === '42P01') {
      throw new ApiError(503, `Aptitude database tables are missing (${code}). Verify that the required Aptitude migrations were applied.`);
    }
    if (code === '42501') throw new ApiError(403, 'Supabase denied access to the aptitude attempt workflow. Verify the authenticated session and EXECUTE grant for the attempt function.');
    if (code === '23503' || code === '23514') throw new ApiError(409, 'The selected aptitude question bank is incomplete or incompatible with the saved attempt schema. Check the applied Aptitude migrations.');
    throw new ApiError(500, `Could not ${operation} because Supabase returned database error ${code}. Check the server log for its sanitized diagnostic.`);
  }
  return data;
}

export async function aptitudeRpc(request: Request, name: string, args: Record<string, unknown>, operation: string): Promise<Response> {
  try {
    return json(await callAptitudeRpc(request, name, args, operation));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    console.error('[aptitude] API operation failed', { operation, errorName });
    return json({ error: `Could not ${operation} (${errorName}). Check the server log and retry.` }, 500);
  }
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
