import {bindAttemptSession,attemptSessionError} from '../_shared/attemptSession.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { quizMockJsonResponse as corsJsonResponse, quizMockPreflightResponse } from '../_shared/quizMockCors.ts';
import { parseQuizMockViolationRequest, QUIZ_MOCK_ACTIONS, validateQuizMockActionRequest } from '../_shared/quizMockContract.ts';
import { deleteOwnedQuizMockSession } from '../_shared/quizMockDeletion.ts';
import { repairQuizMockMojibake } from '../_shared/quizMockText.ts';
import { shouldAutoSubmitQuizMock } from '../_shared/quizMockSecurity.ts';
import { buildSubmittedQuizAnswerReview, calculateQuizResult, canRevealQuizAnswers, findDuplicateQuestionIndices, generateUniqueQuestionSet, normalizeGeneratedQuizQuestions, normalizeQuizScope, quizDifficultyGuidance, sanitizeQuizMockResponse, sanitizeQuizQuestions } from '../_shared/quizMockDomain.ts';

type Difficulty = 'beginner' | 'intermediate' | 'advanced';
type QuestionType = 'mcq' | 'true_false' | 'mixed';
type QuizInput = {
  session_type: 'practice' | 'mock';
  title: string;
  subject: string;
  topic: string;
  concept: string;
  additional_instructions: string;
  difficulty: Difficulty;
  question_count: number;
  question_type: QuestionType;
  duration_minutes: number;
  marks_per_question: number;
  negative_marking: boolean;
  negative_marks: number;
};

function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('secure_backend_unavailable');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function logDatabaseFailure(operation: string, table: string, error: unknown): void {
  const databaseError = asRecord(error);
  console.error(JSON.stringify({
    event: 'quiz_mock_database_failure',
    operation,
    table,
    error_code: typeof databaseError?.code === 'string' ? databaseError.code : null,
  }));
}
function safeErrorCategory(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'provider_timeout' || message === 'provider_rate_limited') return message;
  if (message === 'provider_unavailable') return 'provider_unavailable';
  if (message === 'provider_invalid_response') return 'provider_invalid_response';
  if (message === 'insufficient_unique_questions') return 'insufficient_unique_questions';
  if (message === 'question_history_unavailable') return 'question_history_unavailable';
  if (message === 'secure_backend_unavailable') return 'secure_backend_unavailable';
  return 'request_failed';
}

function validateInput(body: Record<string, unknown>): QuizInput | null {
  const sessionType = body.session_type;
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  const concept = typeof body.concept === 'string' ? body.concept.trim() : '';
  const additional = typeof body.additional_instructions === 'string' ? body.additional_instructions.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const difficulty = body.difficulty;
  const questionType = body.question_type;
  const count = Number(body.question_count);
  const duration = Number(body.duration_minutes);
  const marks = Number(body.marks_per_question);
  const negativeMarks = Number(body.negative_marks);
  if ((sessionType !== 'practice' && sessionType !== 'mock') || !subject || subject.length > 120 ||
      !topic || topic.length > 200 || concept.length > 250 || additional.length > 1200 ||
      !['beginner', 'intermediate', 'advanced'].includes(String(difficulty)) ||
      !['mcq', 'true_false', 'mixed'].includes(String(questionType)) ||
      !Number.isInteger(count) || count < 5 || count > 50 ||
      !Number.isFinite(marks) || marks <= 0 || marks > 100 ||
      !Number.isFinite(negativeMarks) || negativeMarks < 0 || negativeMarks > marks ||
      (sessionType === 'mock' && (!Number.isInteger(duration) || duration < 1 || duration > 300))) return null;
  return {
    session_type: sessionType,
    title: repairQuizMockMojibake(title || subject + ' \u2013 ' + topic).slice(0, 160),
    subject, topic, concept, additional_instructions: additional,
    difficulty: difficulty as Difficulty,
    question_count: count,
    question_type: questionType as QuestionType,
    duration_minutes: sessionType === 'mock' ? duration : 0,
    marks_per_question: marks,
    negative_marking: sessionType === 'mock' && body.negative_marking === true,
    negative_marks: body.negative_marking === true ? negativeMarks : 0,
  };
}

function configuredViolationLimit(): number {
  const configured = Number(Deno.env.get('QUIZ_MOCK_MAX_VIOLATIONS') || 3);
  return Number.isInteger(configured) && configured >= 1 && configured <= 10 ? configured : 3;
}

async function getPreviousQuestionTexts(
  admin: ReturnType<typeof serviceClient>,
  userId: string,
  input: QuizInput,
): Promise<string[]> {
  const { data: sessions, error: sessionsError } = await admin.from('quiz_mock_sessions')
    .select('id, subject, topic, concept').eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(200);
  if (sessionsError) {
    logDatabaseFailure('SELECT', 'quiz_mock_sessions', sessionsError);
    throw new Error('question_history_unavailable');
  }
  const subject = normalizeQuizScope(input.subject);
  const topic = normalizeQuizScope(input.topic);
  const concept = normalizeQuizScope(input.concept);
  const sessionIds = (sessions || []).filter((session) =>
    normalizeQuizScope(String(session.subject || '')) === subject &&
    normalizeQuizScope(String(session.topic || '')) === topic &&
    normalizeQuizScope(String(session.concept || '')) === concept
  ).map((session) => session.id as string);
  if (sessionIds.length === 0) return [];
  const { data: questions, error: questionsError } = await admin.from('quiz_mock_questions')
    .select('question_text').eq('user_id', userId).in('session_id', sessionIds)
    .order('created_at', { ascending: false }).limit(2000);
  if (questionsError) {
    logDatabaseFailure('SELECT', 'quiz_mock_questions', questionsError);
    throw new Error('question_history_unavailable');
  }
  return (questions || []).map((question) => String(question.question_text));
}

function promptFor(input: QuizInput, excludedQuestionTexts: string[] = [], attempt = 0): string {
  return [
    'Create a high-quality college/university quiz as JSON only: {"questions":[{"question_text":"...","question_type":"mcq|true_false","options":["..."],"correct_answer":0,"explanation":"...","topic":"...","difficulty":"beginner|intermediate|advanced"}]}',
    'Subject: ' + input.subject,
    'Topic: ' + input.topic,
    'Specific concept: ' + (input.concept || 'Use the selected topic broadly.'),
    'Difficulty: ' + input.difficulty + '. ' + quizDifficultyGuidance(input.difficulty) + ' Return exactly ' + input.question_count + ' non-repetitive questions.',
    'Generation attempt ' + (attempt + 1) + '. Return exactly the requested number; do not reduce the count.',
    excludedQuestionTexts.length ? 'Do not repeat or paraphrase these prior/rejected question prompts. Use different scenarios, data, or subskills:\n' + excludedQuestionTexts.slice(0, 50).map((text, index) => (index + 1) + '. ' + text.slice(0, 500)).join('\n') : '',
    'Question type: ' + input.question_type + '. MCQ requires exactly four options; true_false requires exactly ["True","False"]. correct_answer is a zero-based option index.',
    input.question_type === 'mixed' ? 'Include both MCQs and true/false questions.' : '',
    'Include one defensible correct answer, realistic distractors, and a concise meaningful explanation for every question. Do not repeat question concepts or wording.',
    input.additional_instructions ? 'Additional instructions: ' + input.additional_instructions : '',
    'Keep questions and answers accurate, unambiguous, and suitable for the stated difficulty. Return no markdown or prose outside JSON.',
  ].filter(Boolean).join('\n');
}

async function readJsonResponse(response: Response): Promise<unknown> {
  if (response.status === 429) throw new Error('provider_rate_limited');
  if (response.status === 401 || response.status === 403) throw new Error('provider_credentials');
  if (!response.ok) throw new Error('provider_unavailable');
  try { return await response.json(); } catch { throw new Error('provider_invalid_response'); }
}

function parseQuestionEnvelope(value: unknown): unknown {
  const object = asRecord(value);
  if (object && Array.isArray(object.questions)) return object.questions;
  if (Array.isArray(value)) return value;
  throw new Error('provider_invalid_response');
}

async function generateWithGroq(prompt: string, key: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: Deno.env.get('GROQ_QUIZ_MODEL') || 'openai/gpt-oss-120b',
      messages: [{ role: 'system', content: 'You create accurate, varied, schema-valid academic quiz questions.' }, { role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
      temperature: 0.45,
      max_tokens: 12000,
    }),
    signal, redirect: 'error',
  });
  const payload = asRecord(await readJsonResponse(response));
  const choices = payload && Array.isArray(payload.choices) ? payload.choices : [];
  const message = asRecord(asRecord(choices[0])?.message);
  if (!message || typeof message.content !== 'string') throw new Error('provider_invalid_response');
  let parsed: unknown;
  try { parsed = JSON.parse(message.content); } catch { throw new Error('provider_invalid_response'); }
  return parseQuestionEnvelope(parsed);
}

async function generateWithGemini(prompt: string, key: string, signal: AbortSignal): Promise<unknown> {
  const model = Deno.env.get('GEMINI_QUIZ_MODEL') || Deno.env.get('GEMINI_TUTOR_FALLBACK_MODEL') || 'gemini-3.5-flash-lite';
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.45, maxOutputTokens: 12000 },
    }),
    signal, redirect: 'error',
  });
  const payload = asRecord(await readJsonResponse(response));
  const candidates = payload && Array.isArray(payload.candidates) ? payload.candidates : [];
  const content = asRecord(asRecord(candidates[0])?.content);
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  const text = parts.map((part) => asRecord(part)?.text).find((part) => typeof part === 'string');
  if (typeof text !== 'string') throw new Error('provider_invalid_response');
  let parsed: unknown;
  try { parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch { throw new Error('provider_invalid_response'); }
  return parseQuestionEnvelope(parsed);
}

async function generateQuestionCandidate(input: QuizInput, excludedQuestionTexts: string[], attempt: number, deadline: number) {
  const prompt = promptFor(input, excludedQuestionTexts, attempt);
  let failure = 'provider_unavailable';
  for (const [name, provider] of [['GROQ_API_KEY', generateWithGroq], ['GEMINI_API_KEY', generateWithGemini]] as const) {
    const keys = new Set(['', '1', '_1', '_01', '2', '_2', '_02', '3', '_3', '_03']
      .map(suffix => Deno.env.get(name + suffix)?.trim()).filter(Boolean));
    for (const key of keys) {
      if (!key) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('provider_timeout');
      const signal = AbortSignal.timeout(Math.min(45000, remaining));
      try {
        const generated = await provider(prompt, key, signal);
        const normalized = normalizeGeneratedQuizQuestions(
          generated, input.question_count, input.question_type, input.topic, input.difficulty, input.marks_per_question,
        );
        if (normalized) return normalized;
        failure = 'provider_invalid_response';
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        if (reason === 'provider_credentials' || reason === 'provider_rate_limited') {
          failure = reason === 'provider_credentials' ? 'provider_unavailable' : reason;
          continue;
        }
        failure = signal.aborted ? 'provider_timeout' : reason === 'provider_invalid_response' ? reason : 'provider_unavailable';
      }
      // Model, response or transport failures call for a different provider.
      break;
    }
  }
  throw new Error(failure);
}

async function generateQuestions(input: QuizInput, previousQuestionTexts: string[]) {
  const deadline = Date.now() + 90000;
  return generateUniqueQuestionSet({
    questionCount: input.question_count,
    previousQuestionTexts,
    maxAttempts: 3,
    generate: (excludedQuestionTexts, attempt) => generateQuestionCandidate(input, excludedQuestionTexts, attempt, deadline),
  });
}

async function getOwnedSession(userClient: ReturnType<typeof serviceClient>, id: unknown, userId: string) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return { session: null, error: 'A valid quiz session is required.' };
  const { data, error } = await userClient.from('quiz_mock_sessions').select('*').eq('id', id).eq('user_id', userId).maybeSingle();
  return error || !data ? { session: null, error: 'This quiz session was not found in your history.' } : { session: data, error: null };
}

async function finalizeSession(admin: ReturnType<typeof serviceClient>, session: Record<string, unknown>, status: 'submitted' | 'timed_out') {
  const sessionId = session.id as string;
  const userId = session.user_id as string;
  const submittedAt = new Date().toISOString();
  const { data: claimedSession, error: claimError } = await admin.from('quiz_mock_sessions')
    .update({ status, submitted_at: submittedAt, updated_at: submittedAt })
    .eq('id', sessionId).eq('user_id', userId).eq('status', 'in_progress')
    .select('*').maybeSingle();
  if (claimError) throw new Error('quiz_session_finalize_failed');
  let finalSession = claimedSession as Record<string, unknown> | null;
  if (!finalSession) {
    const [{ data: refreshed, error: refreshError }, { data: previousResult, error: previousResultError }] = await Promise.all([
      admin.from('quiz_mock_sessions').select('*').eq('id', sessionId).eq('user_id', userId).maybeSingle(),
      admin.from('quiz_mock_results').select('*').eq('session_id', sessionId).eq('user_id', userId).maybeSingle(),
    ]);
    if (refreshError || previousResultError || !refreshed) throw new Error('quiz_session_finalize_failed');
    if (previousResult) return previousResult;
    if (refreshed.status !== 'submitted' && refreshed.status !== 'timed_out') throw new Error('quiz_session_finalize_failed');
    finalSession = refreshed as Record<string, unknown>;
  }
  const [{ data: questions, error: questionsError }, { data: responses, error: responsesError }, { data: keys, error: keysError }] = await Promise.all([
    admin.from('quiz_mock_questions').select('id, position, topic, difficulty, marks').eq('session_id', sessionId).eq('user_id', userId).order('position'),
    admin.from('quiz_mock_responses').select('question_id, selected_answer, time_spent_seconds').eq('session_id', sessionId).eq('user_id', userId),
    admin.from('quiz_mock_answer_keys').select('question_id, correct_answer').eq('session_id', sessionId).eq('user_id', userId),
  ]);
  if (questionsError || responsesError || keysError || !questions || !keys || questions.length !== Number(session.question_count)) {
    throw new Error('quiz_result_data_unavailable');
  }
  const keyById = new Map(keys.map((key) => [key.question_id as string, key.correct_answer as number]));
  const responsePosition = new Map((responses || []).map((response) => {
    const question = questions.find((item) => item.id === response.question_id);
    return [question?.position as number, response.selected_answer as number | null];
  }));
  const scoringQuestions = questions.map((question) => ({
    position: question.position as number,
    topic: question.topic as string,
    difficulty: question.difficulty as Difficulty,
    marks: Number(question.marks),
  }));
  const scoringResponses = [...responsePosition.entries()].map(([question_position, selected_answer]) => ({ question_position, selected_answer }));
  const answerKeys = questions.map((question) => keyById.get(question.id as string) ?? -1);
  const config = asRecord(finalSession.config) || {};
  const startedAt = typeof finalSession.started_at === 'string' ? new Date(finalSession.started_at).getTime() : Date.now();
  const timeTaken = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const result = calculateQuizResult({
    questions: scoringQuestions,
    responses: scoringResponses,
    answerKeys,
    negativeMarksPerWrong: Number(config.negative_marks || 0),
    timeTakenSeconds: timeTaken,
  });
  const { data: savedResult, error: resultError } = await admin.from('quiz_mock_results').upsert({
    session_id: sessionId, user_id: userId, ...result,
  }, { onConflict: 'session_id' }).select('*').single();
  if (resultError || !savedResult) throw new Error('quiz_result_save_failed');
  return savedResult;
}

function configuredQuizMockOrigins(): string[] {
  return (Deno.env.get('QUIZ_MOCK_ALLOWED_ORIGINS') || '').split(',').map((origin) => origin.trim()).filter(Boolean);
}

Deno.serve(async (request) => {
  const requestId = crypto.randomUUID();
  const origins = configuredQuizMockOrigins();
  const localDev = Deno.env.get('QUIZ_MOCK_ALLOW_LOCAL_DEV')?.trim().toLowerCase() === 'true';
  let operation = 'unknown';
  if (request.method === 'OPTIONS') {
    const response = quizMockPreflightResponse(request, origins, localDev);
    console.info(JSON.stringify({ event: 'quiz_mock_preflight', request_id: requestId,
      allowed: response.headers.has('Access-Control-Allow-Origin') }));
    return response;
  }
  function quizMockJsonResponse(req: Request, body: unknown, status = 200): Response {
    const response = corsJsonResponse(req, body, status, origins, localDev);
    response.headers.set('x-request-id', requestId);
    console.info(JSON.stringify({ event: 'quiz_mock_response', request_id: requestId, action: operation, status }));
    return response;
  }
  if (request.method !== 'POST') return quizMockJsonResponse(request, { error: 'Method not allowed.' }, 405);
  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return quizMockJsonResponse(request, { error: 'Sign in to use Quiz & Mock Test.' }, 401);
    const url = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    if (!url || !anonKey) return quizMockJsonResponse(request, { error: 'Quiz & Mock Test authentication is not configured.' }, 500);
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await userClient.auth.getUser();
    if (authError || !auth.user) return quizMockJsonResponse(request, { error: 'Your session is invalid. Sign in again.' }, 401);
    const body = asRecord(await request.json());
    if (!body) return quizMockJsonResponse(request, { error: 'A valid quiz action is required.' }, 400);
    const requestedAction = Object.values(QUIZ_MOCK_ACTIONS).find(a => a === body.action) || 'unknown';
    operation = requestedAction;
    console.info(JSON.stringify({ event: 'quiz_mock_request', request_id: requestId, action: requestedAction,
      has_session_id: typeof body.session_id === 'string' && body.session_id.length > 0,
      has_question_id: typeof body.question_id === 'string' && body.question_id.length > 0 }));
    const validatedAction = validateQuizMockActionRequest(body);
    if (!validatedAction.ok) {
      console.warn(JSON.stringify({ event: 'quiz_mock_action_rejected', request_id: requestId,
        action: requestedAction, reason: validatedAction.reason }));
      return quizMockJsonResponse(request, validatedAction.reason === 'unknown_action'
        ? { error: 'Unknown quiz action.', received_action: requestedAction, supported_actions: Object.values(QUIZ_MOCK_ACTIONS) }
        : { error: 'Quiz action is missing required fields.', missing_fields: validatedAction.missing }, 400);
    }
    const action = validatedAction.action;
    console.info(JSON.stringify({ event: 'quiz_mock_dispatch', request_id: requestId, action }));
    if (Deno.env.get('QUIZ_ATTEMPT_MAINTENANCE') === 'true' &&
        (action === QUIZ_MOCK_ACTIONS.startMock ||
         (action === QUIZ_MOCK_ACTIONS.generate && body.session_type === 'mock'))) {
      return quizMockJsonResponse(request, {
        code: 'quiz_maintenance',
        error: 'New mock test and live quiz attempts are paused for maintenance. Please try again later.',
      }, 503);
    }
    if (action === QUIZ_MOCK_ACTIONS.history) {
      const { data, error } = await userClient.from('quiz_mock_sessions').select('*, quiz_mock_results(*)')
        .eq('user_id', auth.user.id).order('created_at', { ascending: false }).limit(100);
      if (error) {
        logDatabaseFailure('SELECT', 'quiz_mock_sessions', error);
        return quizMockJsonResponse(request, { error: 'Quiz history could not be loaded.', error_category: 'database' }, 500);
      }
      return quizMockJsonResponse(request, { sessions: data || [] });
    }
    const admin = serviceClient();

    if (action === QUIZ_MOCK_ACTIONS.generate) {
      const input = validateInput(body);
      if (!input) return quizMockJsonResponse(request, { error: 'Check the quiz subject, topic, difficulty, question count, and scoring settings.' }, 400);
      let previousQuestionTexts: string[];
      try {
        previousQuestionTexts = await getPreviousQuestionTexts(admin, auth.user.id, input);
      } catch {
        return quizMockJsonResponse(request, { error: 'Recent quiz questions could not be checked for duplicates. Please retry.' }, 503);
      }
      let drafts;
      try {
        drafts = await generateQuestions(input, previousQuestionTexts);
      } catch (generationError) {
        if (generationError instanceof Error && generationError.message === 'insufficient_unique_questions') {
          return quizMockJsonResponse(request, { error: 'Could not generate enough distinct questions for this topic and concept. Try a more specific concept or retry later.' }, 422);
        }
        throw generationError;
      }
      // Persistence guard: do not create a session if generated questions repeat
      // one another or this student's prior questions for the same topic/concept.
      if (findDuplicateQuestionIndices(drafts.map((draft) => draft.question_text), previousQuestionTexts).length > 0) {
        return quizMockJsonResponse(request, { error: 'Could not generate enough distinct questions for this topic and concept. No quiz was saved.' }, 422);
      }
      const now = new Date().toISOString();
      const config = {
        duration_minutes: input.duration_minutes,
        duration_seconds: input.duration_minutes * 60,
        marks_per_question: input.marks_per_question,
        negative_marking: input.negative_marking,
        negative_marks: input.negative_marks,
        question_type: input.question_type,
      };
      const { data: session, error: sessionError } = await admin.from('quiz_mock_sessions').insert({
        user_id: auth.user.id,
        session_type: input.session_type,
        title: input.title,
        subject: input.subject,
        topic: input.topic,
        concept: input.concept,
        additional_instructions: input.additional_instructions,
        difficulty: input.difficulty,
        question_count: input.question_count,
        question_type: input.question_type,
        config,
        max_violations: input.session_type === 'mock' ? configuredViolationLimit() : 3,
        status: input.session_type === 'practice' ? 'in_progress' : 'ready',
        started_at: input.session_type === 'practice' ? now : null,
      }).select('*').single();
      if (sessionError) logDatabaseFailure('INSERT', 'quiz_mock_sessions', sessionError);
      if (sessionError || !session) return quizMockJsonResponse(request, { error: 'The quiz could not be saved. Please retry.' }, 500);
      const { data: questions, error: questionError } = await admin.from('quiz_mock_questions').insert(drafts.map((draft) => ({
        session_id: session.id, user_id: auth.user.id, position: draft.position,
        question_type: draft.question_type, question_text: draft.question_text, options: draft.options,
        topic: draft.topic, difficulty: draft.difficulty, marks: draft.marks,
      }))).select('*').order('position');
      if (questionError) logDatabaseFailure('INSERT', 'quiz_mock_questions', questionError);
      if (questionError || !questions || questions.length !== drafts.length) {
        await admin.from('quiz_mock_sessions').delete().eq('id', session.id).eq('user_id', auth.user.id);
        return quizMockJsonResponse(request, { error: 'The generated questions could not be saved. Please retry.' }, 500);
      }
      const keyRows = drafts.map((draft) => {
        const question = questions.find((row) => row.position === draft.position);
        return { question_id: question.id, session_id: session.id, user_id: auth.user.id,
          correct_answer: draft.correct_answer, explanation: draft.explanation };
      });
      const { error: keyError } = await admin.from('quiz_mock_answer_keys').insert(keyRows);
      if (keyError) {
        logDatabaseFailure('INSERT', 'quiz_mock_answer_keys', keyError);
        await admin.from('quiz_mock_sessions').delete().eq('id', session.id).eq('user_id', auth.user.id);
        return quizMockJsonResponse(request, { error: 'The answer keys could not be stored securely. Please retry.' }, 500);
      }
      return quizMockJsonResponse(request, { session, questions: sanitizeQuizQuestions(questions as Array<Record<string, unknown>>) });
    }


    if (action === QUIZ_MOCK_ACTIONS.deleteSession) {
      const target = await getOwnedSession(userClient, body.session_id, auth.user.id);
      if (target.session?.session_type==='mock' && target.session.status==='in_progress') {
        return quizMockJsonResponse(request,{error:'Submit this mock test before deleting it.'},409);
      }
      const deletion = await deleteOwnedQuizMockSession(body.session_id, auth.user.id, {
        isOwnedByUser: async (sessionId, userId) => {
          const { data, error } = await userClient.from('quiz_mock_sessions').select('id')
            .eq('id', sessionId).eq('user_id', userId).maybeSingle();
          if (error) {
            logDatabaseFailure('SELECT', 'quiz_mock_sessions', error);
            throw error;
          }
          return Boolean(data);
        },
        deleteOwnedSession: async (sessionId, userId) => {
          const { data, error } = await admin.from('quiz_mock_sessions').delete()
            .eq('id', sessionId).eq('user_id', userId).select('id').maybeSingle();
          if (error) {
            logDatabaseFailure('DELETE', 'quiz_mock_sessions', error);
            throw error;
          }
          return Boolean(data);
        },
      });
      if (!deletion.ok) {
        if (deletion.reason === 'invalid_session_id') return quizMockJsonResponse(request, { error: 'A valid quiz session is required.' }, 400);
        if (deletion.reason === 'not_found') return quizMockJsonResponse(request, { error: 'This quiz session was not found in your history.' }, 404);
        return quizMockJsonResponse(request, { error: 'This quiz could not be deleted. Please retry.' }, 500);
      }
      return quizMockJsonResponse(request, { deleted: true, session_id: body.session_id });
    }

    const owned = await getOwnedSession(userClient, body.session_id, auth.user.id);
    if (!owned.session) return quizMockJsonResponse(request, { error: owned.error }, 404);
    let session = owned.session as Record<string, unknown>;

    if (session.session_type==='mock' && (session.status==='in_progress' ||
        (action===QUIZ_MOCK_ACTIONS.startMock && session.status==='ready'))) {
      if (!await bindAttemptSession(admin,authorization.replace(/^Bearer\s+/i,'').trim(),auth.user.id,'mock',session.id)) {
        return quizMockJsonResponse(request,{error:attemptSessionError},409);
      }
    }

    if (action === QUIZ_MOCK_ACTIONS.recordViolation) {
      if (session.session_type !== 'mock' || session.status !== 'in_progress') {
        return quizMockJsonResponse(request, { error: 'This mock test is not accepting security events.' }, 409);
      }
      if (typeof session.deadline_at === 'string' && Date.now() >= new Date(session.deadline_at).getTime()) {
        const result = await finalizeSession(admin, session, 'timed_out');
        return quizMockJsonResponse(request, { error: 'Time expired. Your mock test was submitted.', auto_submitted: true, result }, 409);
      }
      const violationRequest = parseQuizMockViolationRequest(body, Number(session.question_count));
      if (!violationRequest) {
        return quizMockJsonResponse(request, { error: 'A valid mock-test security event is required.' }, 400);
      }
      const { data: recordedRows, error: recordError } = await userClient.rpc('record_quiz_mock_violation', {
        p_event_id: violationRequest.event_id,
        p_question_number: violationRequest.question_number,
        p_session_id: session.id,
        p_violation_type: violationRequest.violation_type,
      });
      if (recordError || !Array.isArray(recordedRows) || !recordedRows[0]) {
        logDatabaseFailure('RPC', 'record_quiz_mock_violation', recordError);
        const databaseError = asRecord(recordError);
        return quizMockJsonResponse(request, {
          error: 'This security event could not be recorded. Your test remains active; please retry.',
          error_code: typeof databaseError?.code === 'string' ? databaseError.code : 'empty_rpc_result',
          request_id: requestId,
        }, 500);
      }
      const violation = { ...recordedRows[0] } as {
        violation_count: number;
        max_violations: number;
        remaining_attempts: number;
        recorded: boolean;
      };
      violation.remaining_attempts ??= Math.max(0, violation.max_violations - violation.violation_count);
      if (shouldAutoSubmitQuizMock(violation.violation_count, violation.max_violations)) {
        const result = await finalizeSession(admin, { ...session, violation_count: violation.violation_count }, 'submitted');
        return quizMockJsonResponse(request, { ...violation, auto_submitted: true, result });
      }
      return quizMockJsonResponse(request, violation);
    } else if (action === QUIZ_MOCK_ACTIONS.startMock) {
      if (session.session_type !== 'mock') return quizMockJsonResponse(request, { error: 'This is not a mock test.' }, 400);
      if (session.status === 'ready') {
        const startedAt = new Date();
        const duration = Number((asRecord(session.config) || {}).duration_seconds || 0);
        const { data, error } = await admin.from('quiz_mock_sessions').update({
          status: 'in_progress', started_at: startedAt.toISOString(),
          deadline_at: new Date(startedAt.getTime() + duration * 1000).toISOString(), updated_at: startedAt.toISOString(),
        }).eq('id', session.id).eq('user_id', auth.user.id).eq('status', 'ready').select('*').maybeSingle();
        if (error || !data) return quizMockJsonResponse(request, { error: 'The mock test could not be started.' }, 500);
        session = data;
      }
      if (session.status !== 'in_progress') return quizMockJsonResponse(request, { error: 'This mock test has already been submitted.' }, 409);
    } else if (action === QUIZ_MOCK_ACTIONS.getSession) {
      if (session.status === 'in_progress' && session.session_type === 'mock' &&
          typeof session.deadline_at === 'string' && Date.now() >= new Date(session.deadline_at).getTime()) {
        await finalizeSession(admin, session, 'timed_out');
        const { data: refreshed } = await userClient.from('quiz_mock_sessions').select('*').eq('id', session.id).eq('user_id', auth.user.id).single();
        if (refreshed) session = refreshed;
      } else if (session.session_type === 'mock' && (session.status === 'submitted' || session.status === 'timed_out')) {
        await finalizeSession(admin, session, session.status);
      }
    } else if (action === QUIZ_MOCK_ACTIONS.saveMockResponse) {
      if (session.session_type !== 'mock' || session.status !== 'in_progress') return quizMockJsonResponse(request, { error: 'This mock test is not accepting responses.' }, 409);
      if (shouldAutoSubmitQuizMock(Number(session.violation_count || 0), Number(session.max_violations || configuredViolationLimit()))) {
        const result = await finalizeSession(admin, session, 'submitted');
        return quizMockJsonResponse(request, { error: 'The security violation limit was reached. Your mock test was submitted.', auto_submitted: true, result }, 409);
      }
      if (typeof session.deadline_at === 'string' && Date.now() >= new Date(session.deadline_at).getTime()) {
        const result = await finalizeSession(admin, session, 'timed_out');
        return quizMockJsonResponse(request, { error: 'Time expired. Your mock test was submitted.', auto_submitted: true, result }, 409);
      }
      const questionId = typeof body.question_id === 'string' ? body.question_id : '';
      const { data: question, error: questionError } = await userClient.from('quiz_mock_questions').select('id, options')
        .eq('id', questionId).eq('session_id', session.id).eq('user_id', auth.user.id).maybeSingle();
      if (questionError || !question) return quizMockJsonResponse(request, { error: 'That question does not belong to this test.' }, 404);
      const answer = body.selected_answer === null ? null : Number(body.selected_answer);
      const optionCount = Array.isArray(question.options) ? question.options.length : 0;
      if (answer !== null && (!Number.isInteger(answer) || answer < 0 || answer >= optionCount)) return quizMockJsonResponse(request, { error: 'Select a valid answer option.' }, 400);
      const timeDelta = Math.max(0, Math.min(3600, Number(body.time_spent_delta_seconds) || 0));
      const { data: previous } = await admin.from('quiz_mock_responses').select('time_spent_seconds')
        .eq('session_id', session.id).eq('question_id', questionId).eq('user_id', auth.user.id).maybeSingle();
      const { data: saved, error } = await admin.from('quiz_mock_responses').upsert({
        session_id: session.id, question_id: questionId, user_id: auth.user.id,
        selected_answer: answer,
        visited: true,
        marked_for_review: body.marked_for_review === true,
        time_spent_seconds: Math.min(36000, Number(previous?.time_spent_seconds || 0) + timeDelta),
        updated_at: new Date().toISOString(),
      }, { onConflict: 'session_id,question_id' }).select('*').single();
      if (error || !saved) {
        console.error(JSON.stringify({ event: 'quiz_mock_response_save_failed', request_id: requestId, action,
          operation: 'upsert', table: 'quiz_mock_responses', code: error?.code || null }));
        return quizMockJsonResponse(request, { error: 'Your answer could not be saved.' }, 500);
      }
      console.info(JSON.stringify({ event: 'quiz_mock_response_saved', request_id: requestId, action, operation: 'upsert' }));
      return quizMockJsonResponse(request, { response: saved });
    } else if (action === QUIZ_MOCK_ACTIONS.savePracticeResponse) {
      if (session.session_type !== 'practice' || session.status !== 'in_progress') return quizMockJsonResponse(request, { error: 'This practice quiz is not accepting answers.' }, 409);
      const questionId = typeof body.question_id === 'string' ? body.question_id : '';
      const { data: question, error: questionError } = await userClient.from('quiz_mock_questions').select('id, options')
        .eq('id', questionId).eq('session_id', session.id).eq('user_id', auth.user.id).maybeSingle();
      if (questionError || !question) return quizMockJsonResponse(request, { error: 'That question does not belong to this quiz.' }, 404);
      const selectedAnswer = body.selected_answer === null ? null : Number(body.selected_answer);
      const options = Array.isArray(question.options) ? question.options : [];
      if (selectedAnswer !== null && (!Number.isInteger(selectedAnswer) || selectedAnswer < 0 || selectedAnswer >= options.length)) {
        return quizMockJsonResponse(request, { error: 'Select a valid answer option.' }, 400);
      }
      const { data: previous } = await admin.from('quiz_mock_responses').select('time_spent_seconds')
        .eq('session_id', session.id).eq('question_id', questionId).eq('user_id', auth.user.id).maybeSingle();
      const timeDelta = Math.max(0, Math.min(3600, Number(body.time_spent_delta_seconds) || 0));
      const { data: saved, error } = await admin.from('quiz_mock_responses').upsert({
        session_id: session.id, question_id: questionId, user_id: auth.user.id,
        selected_answer: selectedAnswer, visited: true, marked_for_review: false, feedback: null,
        time_spent_seconds: Math.min(36000, Number(previous?.time_spent_seconds || 0) + timeDelta),
        updated_at: new Date().toISOString(),
      }, { onConflict: 'session_id,question_id' }).select('*').single();
      if (error || !saved) {
        console.error(JSON.stringify({ event: 'quiz_mock_response_save_failed', request_id: requestId, action,
          operation: 'upsert', table: 'quiz_mock_responses', code: error?.code || null }));
        return quizMockJsonResponse(request, { error: 'Your response could not be saved.' }, 500);
      }
      console.info(JSON.stringify({ event: 'quiz_mock_response_saved', request_id: requestId, action, operation: 'upsert' }));
      return quizMockJsonResponse(request, { response: sanitizeQuizMockResponse(saved as Record<string, unknown>) });
    } else if (action === QUIZ_MOCK_ACTIONS.submit) {
      if (session.status === 'submitted' || session.status === 'timed_out') {
        const { data: previousResult } = await userClient.from('quiz_mock_results').select('*').eq('session_id', session.id).eq('user_id', auth.user.id).maybeSingle();
        const result = previousResult || await finalizeSession(admin, session, session.status);
        if (!result) return quizMockJsonResponse(request, { error: 'The submitted result could not be loaded.' }, 500);
        return quizMockJsonResponse(request, { result, already_submitted: true });
      }
      if (session.status !== 'in_progress') return quizMockJsonResponse(request, { error: 'This quiz has not been started.' }, 409);
      const timedOut = session.session_type === 'mock' && typeof session.deadline_at === 'string' && Date.now() >= new Date(session.deadline_at).getTime();
      const result = await finalizeSession(admin, session, timedOut ? 'timed_out' : 'submitted');
      return quizMockJsonResponse(request, { result, answer_review: true });
    } else {
      return quizMockJsonResponse(request, { error: 'Unknown quiz action.' }, 400);
    }

    const [{ data: questions, error: questionError }, { data: responses, error: responseError }] = await Promise.all([
      userClient.from('quiz_mock_questions').select('*').eq('session_id', session.id).eq('user_id', auth.user.id).order('position'),
      userClient.from('quiz_mock_responses').select('id, session_id, question_id, user_id, selected_answer, visited, marked_for_review, time_spent_seconds, updated_at').eq('session_id', session.id).eq('user_id', auth.user.id),
    ]);
    if (questionError || responseError || !questions) return quizMockJsonResponse(request, { error: 'This quiz could not be loaded.' }, 500);
    const responseRows = responses || [];
    let answerKeys: Array<Record<string, unknown>> = [];
    if (canRevealQuizAnswers(String(session.status))) {
      const { data: keys, error: keyError } = await admin.from('quiz_mock_answer_keys')
        .select('question_id, correct_answer, explanation').eq('session_id', session.id).eq('user_id', auth.user.id);
      if (keyError || !keys) return quizMockJsonResponse(request, { error: 'The review for this quiz could not be loaded.' }, 500);
      const config = asRecord(session.config) || {};
      answerKeys = buildSubmittedQuizAnswerReview({
        questions: questions.map((question) => ({ id: question.id as string, marks: Number(question.marks) })),
        responses: responseRows.map((response) => ({ question_id: response.question_id as string, selected_answer: response.selected_answer as number | null })),
        answerKeys: keys.map((key) => ({ question_id: key.question_id as string, correct_answer: key.correct_answer as number, explanation: key.explanation as string })),
        negativeMarksPerWrong: config.negative_marking === true ? Number(config.negative_marks || 0) : 0,
      });
    }
    const { data: result } = await userClient.from('quiz_mock_results').select('*').eq('session_id', session.id).eq('user_id', auth.user.id).maybeSingle();
    return quizMockJsonResponse(request, { session, questions: sanitizeQuizQuestions(questions as Array<Record<string, unknown>>), responses: responseRows, answer_keys: answerKeys, result });
  } catch (error) {
    const category = safeErrorCategory(error);
    console.error(JSON.stringify({ event: 'quiz_mock_request_failed', request_id: requestId, action: operation, error_category: category }));
    const status = category === 'provider_timeout' ? 504 : category === 'provider_rate_limited' ? 429
      : category.startsWith('provider_') ? 502 : 500;
    const message = status === 502 ? 'Question generation is temporarily unavailable or returned invalid questions. Please retry.' : 'Quiz & Mock Test could not complete this request. Please retry.';
    return quizMockJsonResponse(request, { error: message, error_category: category }, status);
  }
});



