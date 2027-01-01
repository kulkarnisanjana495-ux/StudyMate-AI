import { supabase } from '../../lib/supabase';

export type AptitudeDifficulty = 'easy' | 'medium' | 'hard' | 'mixed';
export type AptitudePracticeMode = 'learning' | 'practice' | 'timed';

export interface AptitudeQuestion {
  id: string; topicId: string; categoryId: string; difficulty: Exclude<AptitudeDifficulty, 'mixed'>;
  question: string; options: [string, string, string, string]; hint?: string;
  correctOption?: number; explanation?: string;
}
export interface AptitudeResponse { questionId: string; selectedOption: number | null; flagged: boolean; timeSpentSeconds?: number }
export interface AptitudeAttempt {
  id: string; user_id: string; topic_ids: string[]; difficulty: AptitudeDifficulty;
  question_count: number; correct_count: number; incorrect_count: number; unanswered_count: number;
  score: number; accuracy: number; time_taken_seconds: number; questions: AptitudeQuestion[];
  responses: AptitudeResponse[]; created_at: string; status?: 'in_progress'|'submitted';
  practice_mode?: AptitudePracticeMode; duration_seconds?: number; expires_at?: string|null;
}
export interface StartAptitudeRequest {
  requestId: string; practiceMode: AptitudePracticeMode;
  topicIds: string[]; difficulty: AptitudeDifficulty; questionCount: number; durationSeconds: number; questionIds?: string[];
}
export interface AptitudeAnswerReveal { correctOption: number; explanation: string; isCorrect: boolean }

async function postAptitudeRequest<T>(path: string, body: unknown, status?: (message:string)=>void, signal?: AbortSignal): Promise<T> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error('Sign in again to continue.');
  status?.('Checking available questions and generating any missing ones...');
  const response = await fetch(path, { signal: path.endsWith('/generate') ? AbortSignal.timeout(48_000) : signal, method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify(body) });
  if(response.ok) status?.('Preparing your practice session...');
  const result = await response.json().catch(() => { throw new Error('The practice service returned an incomplete response. Please retry.'); }) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'Aptitude Practice could not complete the request.');
  return result;
}

function fromRpc(value: Record<string, unknown>): AptitudeAttempt {
  return {
    id: String(value.id), user_id: '',
    topic_ids: value.topicIds as string[], difficulty: value.difficulty as AptitudeDifficulty,
    question_count: Number(value.questionCount), correct_count: Number(value.correctCount || 0),
    incorrect_count: Number(value.incorrectCount || 0), unanswered_count: Number(value.unansweredCount || 0),
    score: Number(value.score || 0), accuracy: Number(value.accuracy || 0),
    time_taken_seconds: Number(value.timeTakenSeconds || 0), questions: value.questions as AptitudeQuestion[],
    responses: value.responses as AptitudeResponse[], created_at: String(value.createdAt),
    status: value.status as AptitudeAttempt['status'], practice_mode: value.practiceMode as AptitudePracticeMode,
    duration_seconds: Number(value.durationSeconds || 0),
    expires_at: value.expiresAt ? String(value.expiresAt) : null,
  };
}

export async function restoreAptitudeStart(request: StartAptitudeRequest): Promise<AptitudeAttempt | null> {
  const value = await postAptitudeRequest<Record<string, unknown> | null>('/api/aptitude/generate', { ...request, restoreOnly: true });
  return value ? fromRpc(value) : null;
}

export async function startAptitudeAttempt(request: StartAptitudeRequest, status?: (message:string)=>void): Promise<AptitudeAttempt> {
  return fromRpc(await postAptitudeRequest<Record<string, unknown>>('/api/aptitude/generate', request, status));
}
export async function getAptitudeAttempt(attemptId: string): Promise<AptitudeAttempt> {
  return fromRpc(await postAptitudeRequest<Record<string, unknown>>('/api/aptitude/attempt', { attemptId }));
}
export async function saveAptitudeResponse(attemptId: string, response: AptitudeResponse): Promise<void> {
  await postAptitudeRequest('/api/aptitude/response', { attemptId, ...response, timeSpentSeconds: response.timeSpentSeconds || 0 });
}
export function revealAptitudeAnswer(attemptId: string, questionId: string): Promise<AptitudeAnswerReveal> {
  return postAptitudeRequest('/api/aptitude/reveal', { attemptId, questionId });
}
export async function submitAptitudeAttempt(attemptId: string): Promise<AptitudeAttempt> {
  return fromRpc(await postAptitudeRequest<Record<string, unknown>>('/api/aptitude/submit', { attemptId }));
}
export async function saveAptitudeAttempt(input: Partial<AptitudeAttempt> & {id:string}): Promise<void> {
  await submitAptitudeAttempt(input.id);
}
export function listAptitudeMistakes(signal?:AbortSignal): Promise<Array<Record<string, unknown>>> {
  return postAptitudeRequest('/api/aptitude/mistakes', {},undefined,signal);
}
export function listAptitudeBookmarks(signal?:AbortSignal): Promise<AptitudeQuestion[]> {
  return postAptitudeRequest('/api/aptitude/bookmarks', { action: 'list' },undefined,signal);
}
export async function toggleAptitudeBookmark(questionId: string, saved: boolean): Promise<void> {
  await postAptitudeRequest('/api/aptitude/bookmarks', { action: saved ? 'remove' : 'add', questionId });
}
export function getDailyAptitudeChallenge(signal?:AbortSignal): Promise<Record<string, unknown>> {
  return postAptitudeRequest('/api/aptitude/daily', { action: 'get' },undefined,signal);
}
export function submitDailyAptitudeChallenge(selectedOption: number): Promise<Record<string, unknown>> {
  return postAptitudeRequest('/api/aptitude/daily', { action: 'submit', selectedOption });
}

export function calculateSummary(questions: AptitudeQuestion[], responses: AptitudeResponse[]) {
  const responseById = new Map(responses.map((response) => [response.questionId, response]));
  let correct = 0, incorrect = 0, unanswered = 0;
  for (const question of questions) {
    const selected = responseById.get(question.id)?.selectedOption;
    if (selected === null || selected === undefined) unanswered += 1;
    else if (selected === question.correctOption) correct += 1;
    else incorrect += 1;
  }
  return { correct, incorrect, unanswered, accuracy: questions.length ? Math.round((correct / questions.length) * 10000) / 100 : 0 };
}

export async function listAptitudeAttempts(limit = 100): Promise<AptitudeAttempt[]> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in again to view your results.');
  const { data, error } = await supabase.from('aptitude_attempts').select('*')
    .eq('user_id', auth.user.id).eq('status','submitted').order('created_at', { ascending: false }).limit(limit);
  if (error) throw new Error('Could not load aptitude history: ' + error.message);
  return ((data || []) as AptitudeAttempt[]).filter((attempt) => attempt.user_id === auth.user.id);
}
