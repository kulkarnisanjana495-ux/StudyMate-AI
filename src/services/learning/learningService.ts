import { supabase } from '../../lib/supabase';

export type GeneratedQuestion = {
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
};

export async function requestLearningApi<T>(payload: Record<string, unknown>): Promise<T> {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !session?.access_token) throw new Error('Please sign in again to use this module.');
  let response: Response;
  try {
    response = await fetch('/api/learning', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('The learning service could not be reached. Please check your connection and retry.');
  }
  const result = await response.json().catch(() => ({})) as T & { message?: string; error?: string };
  if (!response.ok) {
    if (result.error === 'AI_NOT_CONFIGURED') throw new Error(result.message || 'The server needs GEMINI_API_KEY to enable this AI feature.');
    if (result.error === 'SUPABASE_AUTH_NOT_CONFIGURED') throw new Error('The server needs Supabase configuration to enable this feature.');
    throw new Error(result.message || 'The learning request failed. Please retry.');
  }
  return result;
}

export async function logLearningActivity(
  userId: string,
  activityType: string,
  title: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await supabase.from('student_learning_activity').insert({
    user_id: userId,
    activity_type: activityType,
    title,
    details,
  });
  if (error) throw error;
}

export async function saveQuizAttempt(input: {
  userId: string;
  module: 'quiz' | 'mock-test' | 'aptitude';
  subject: string;
  topic: string;
  difficulty: string;
  questions: GeneratedQuestion[];
  answers: number[];
  startedAt: number;
}): Promise<void> {
  const score = input.questions.reduce((sum, question, index) => sum + (question.answerIndex === input.answers[index] ? 1 : 0), 0);
  const { error } = await supabase.from('student_quiz_attempts').insert({
    user_id: input.userId,
    module: input.module,
    subject: input.subject,
    topic: input.topic || null,
    difficulty: input.difficulty,
    questions: input.questions,
    answers: input.answers,
    score,
    total_questions: input.questions.length,
    duration_seconds: Math.max(0, Math.round((Date.now() - input.startedAt) / 1000)),
  });
  if (error) throw error;
  await logLearningActivity(input.userId, 'quiz_attempt', `${input.module === 'aptitude' ? 'Aptitude practice' : input.module === 'mock-test' ? 'Mock test' : 'Quiz'} completed`, {
    subject: input.subject, topic: input.topic, score, total: input.questions.length,
  });
}
