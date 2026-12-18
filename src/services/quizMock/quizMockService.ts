import { QUIZ_MOCK_ACTIONS } from '../../../supabase/functions/_shared/quizMockContract';
import { repairQuizMockMojibake } from '../../../supabase/functions/_shared/quizMockText';
import { supabase } from '../../lib/supabase';
import { readFunctionErrorBody } from './functionError';

export type QuizSessionType = 'practice' | 'mock';
export type QuizDifficulty = 'beginner' | 'intermediate' | 'advanced';
export type QuizQuestionType = 'mcq' | 'true_false' | 'mixed';
export type QuizSessionStatus = 'ready' | 'in_progress' | 'submitted' | 'timed_out';

export interface QuizMockSession {
  id: string;
  user_id: string;
  session_type: QuizSessionType;
  title: string;
  subject: string;
  topic: string;
  concept: string;
  additional_instructions: string;
  difficulty: QuizDifficulty;
  question_count: number;
  question_type: QuizQuestionType;
  config: {
    duration_minutes: number;
    duration_seconds: number;
    marks_per_question: number;
    negative_marking: boolean;
    negative_marks: number;
    question_type: QuizQuestionType;
  };
  status: QuizSessionStatus;
  violation_count: number;
  max_violations: number;
  started_at: string | null;
  deadline_at: string | null;
  submitted_at: string | null;
  created_at: string;
  updated_at: string;
  quiz_mock_results?: QuizMockResult[];
}

export interface QuizMockQuestion {
  id: string;
  position: number;
  question_type: 'mcq' | 'true_false';
  question_text: string;
  options: string[];
  topic: string;
  difficulty: QuizDifficulty;
  marks: number;
}

export interface QuizMockResponse {
  id: string;
  session_id: string;
  question_id: string;
  user_id: string;
  selected_answer: number | null;
  visited: boolean;
  marked_for_review: boolean;
  time_spent_seconds: number;
  updated_at: string;
}

export interface QuizMockResult {
  id: string;
  session_id: string;
  user_id: string;
  total_questions: number;
  attempted: number;
  correct: number;
  incorrect: number;
  unanswered: number;
  total_marks: number;
  marks_obtained: number;
  negative_marks: number;
  percentage: number;
  accuracy: number;
  time_taken_seconds: number;
  topic_performance: Array<{ topic: string; total: number; correct: number; incorrect: number; unanswered: number }>;
  difficulty_performance: Array<{ difficulty: string; total: number; correct: number; incorrect: number; unanswered: number }>;
  created_at: string;
}

export interface QuizMockPayload {
  session: QuizMockSession;
  questions: QuizMockQuestion[];
  responses?: QuizMockResponse[];
  answer_keys?: Array<{ question_id: string; correct_answer: number; explanation: string; is_correct: boolean; marks_awarded: number }>;
  result?: QuizMockResult | null;
}

function normalizeSessionTitle(session: QuizMockSession): QuizMockSession {
  return { ...session, title: repairQuizMockMojibake(session.title) };
}

function normalizePayloadTitle<T extends QuizMockPayload>(payload: T): T {
  return { ...payload, session: normalizeSessionTitle(payload.session) };
}

async function invokeQuizMock<T>(body: Record<string, unknown>): Promise<T> {
  const action = typeof body.action === 'string' ? body.action : '(missing)';
  console.info('[quiz-mock] request', {
    action,
    hasSessionId: typeof body.session_id === 'string' && body.session_id.length > 0,
    hasQuestionId: typeof body.question_id === 'string' && body.question_id.length > 0,
  });
  const { data, error } = await supabase.functions.invoke('quiz-mock', { body });
  if (error || data?.error) {
    const responseError = error ? await readFunctionErrorBody(error) : null;
    const errorData = {
      ...(responseError || {}),
      ...(data && typeof data === 'object' && !Array.isArray(data) ? data : {}),
    };
    const message = errorData?.error || errorData?.message || error?.message || 'Unknown request failure';
    const diagnostic = [
      typeof errorData?.http_status === 'number' ? `HTTP status: ${errorData.http_status}` : '',
      typeof errorData?.error_code === 'string' ? `Backend code: ${errorData.error_code}` : '',
      typeof errorData?.error_detail === 'string' ? `Backend detail: ${errorData.error_detail}` : '',
      typeof errorData?.received_action === 'string' ? `Received action: ${errorData.received_action}` : '',
      Array.isArray(errorData?.supported_actions) ? `Supported actions: ${errorData.supported_actions.join(', ')}` : '',
      typeof errorData?.request_id === 'string' ? `Request ID: ${errorData.request_id}` : '',
    ].filter(Boolean).join('\n');
    console.error('[quiz-mock] request failed', {
      action,
      message,
      errorName: error?.name || null,
      errorCode: errorData?.error_code || null,
      errorDetail: errorData?.error_detail || null,
      receivedAction: errorData?.received_action || null,
      supportedActions: errorData?.supported_actions || null,
      requestId: errorData?.request_id || null,
    });
    throw new Error([message, diagnostic].filter(Boolean).join('\n'));
  }
  console.info('[quiz-mock] request succeeded', { action });
  return data as T;
}

export async function createQuizMock(input: {
  sessionType: QuizSessionType;
  title?: string;
  subject: string;
  topic: string;
  concept: string;
  additionalInstructions: string;
  difficulty: QuizDifficulty;
  questionCount: number;
  questionType: QuizQuestionType;
  durationMinutes: number;
  marksPerQuestion: number;
  negativeMarking: boolean;
  negativeMarks: number;
}): Promise<QuizMockPayload> {
  const payload = await invokeQuizMock<QuizMockPayload>({
    action: QUIZ_MOCK_ACTIONS.generate, session_type: input.sessionType, title: input.title,
    subject: input.subject, topic: input.topic, concept: input.concept,
    additional_instructions: input.additionalInstructions, difficulty: input.difficulty,
    question_count: input.questionCount, question_type: input.questionType,
    duration_minutes: input.durationMinutes, marks_per_question: input.marksPerQuestion,
    negative_marking: input.negativeMarking, negative_marks: input.negativeMarks,
  });
  return normalizePayloadTitle(payload);
}

export async function getQuizMockHistory(): Promise<QuizMockSession[]> {
  const result = await invokeQuizMock<{ sessions: QuizMockSession[] }>({ action: QUIZ_MOCK_ACTIONS.history });
  return result.sessions.map(normalizeSessionTitle);
}

export async function getQuizMockSession(sessionId: string): Promise<QuizMockPayload> {
  return normalizePayloadTitle(await invokeQuizMock<QuizMockPayload>({ action: QUIZ_MOCK_ACTIONS.getSession, session_id: sessionId }));
}

export async function startQuizMock(sessionId: string): Promise<QuizMockPayload> {
  return normalizePayloadTitle(await invokeQuizMock<QuizMockPayload>({ action: QUIZ_MOCK_ACTIONS.startMock, session_id: sessionId }));
}

export async function savePracticeResponse(sessionId: string, questionId: string, selectedAnswer: number | null, timeSpentDeltaSeconds = 0) {
  return invokeQuizMock<{ response: QuizMockResponse }>({
    action: QUIZ_MOCK_ACTIONS.savePracticeResponse, session_id: sessionId, question_id: questionId,
    selected_answer: selectedAnswer, time_spent_delta_seconds: timeSpentDeltaSeconds,
  });
}

export async function saveMockResponse(input: {
  sessionId: string;
  questionId: string;
  selectedAnswer: number | null;
  markedForReview: boolean;
  timeSpentDeltaSeconds: number;
}) {
  return invokeQuizMock<{ response: QuizMockResponse }>({
    action: QUIZ_MOCK_ACTIONS.saveMockResponse, session_id: input.sessionId, question_id: input.questionId,
    selected_answer: input.selectedAnswer, marked_for_review: input.markedForReview,
    time_spent_delta_seconds: input.timeSpentDeltaSeconds,
  });
}

export async function recordQuizMockViolation(input: {
  sessionId: string;
  eventId: string;
  violationType: 'tab_switch' | 'fullscreen_exit';
  questionNumber: number;
}) {
  return invokeQuizMock<{
    violation_count: number;
    max_violations: number;
    remaining_attempts: number;
    recorded: boolean;
    auto_submitted?: boolean;
    result?: QuizMockResult;
  }>({
    action: QUIZ_MOCK_ACTIONS.recordViolation,
    session_id: input.sessionId,
    event_id: input.eventId,
    violation_type: input.violationType,
    question_number: input.questionNumber,
  });
}

export async function submitQuizMock(sessionId: string) {
  return invokeQuizMock<{ result: QuizMockResult; answer_review: boolean; already_submitted?: boolean }>({
    action: QUIZ_MOCK_ACTIONS.submit, session_id: sessionId,
  });
}

export async function deleteQuizMockSession(sessionId: string) {
  return invokeQuizMock<{ deleted: true; session_id: string }>({
    action: QUIZ_MOCK_ACTIONS.deleteSession,
    session_id: sessionId,
  });
}
