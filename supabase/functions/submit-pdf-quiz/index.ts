import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return jsonResponse({ error: 'Sign in to submit this quiz.' }, 401);

    const url = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Secure quiz submission is not configured on the server.' }, 500);
    }
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const admin = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await userClient.auth.getUser();
    if (authError || !auth.user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);

    const body = await request.json();
    const action = body.action;
    const attemptId = typeof body.attemptId === 'string' ? body.attemptId : '';
    if (!attemptId || (action !== 'submit' && action !== 'review')) {
      return jsonResponse({ error: 'A valid quiz attempt and action are required.' }, 400);
    }

    // Establish ownership with the caller's JWT/RLS before using the service key.
    const { data: attempt, error: attemptError } = await userClient.from('pdf_quiz_attempts')
      .select('id, quiz_id, session_id, user_id, answers, score, status, started_at, submitted_at')
      .eq('id', attemptId).eq('user_id', auth.user.id).maybeSingle();
    if (attemptError || !attempt) return jsonResponse({ error: 'The quiz attempt could not be found.' }, 404);
    const { data: quiz, error: quizError } = await userClient.from('pdf_generated_quizzes')
      .select('id, user_id, session_id, question_count, questions')
      .eq('id', attempt.quiz_id).eq('user_id', auth.user.id).eq('session_id', attempt.session_id).maybeSingle();
    if (quizError || !quiz) return jsonResponse({ error: 'The quiz could not be found.' }, 404);

    if (action === 'submit') {
      if (attempt.status !== 'in_progress') return jsonResponse({ error: 'This quiz attempt has already been submitted.' }, 409);
      const answers = body.answers;
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return jsonResponse({ error: 'Quiz answers are invalid.' }, 400);
      }
      for (const [index, value] of Object.entries(answers)) {
        const questionIndex = Number(index);
        if (!/^\d+$/.test(index) || !Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= quiz.questions.length ||
            typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= quiz.questions[questionIndex].options.length) {
          return jsonResponse({ error: 'One or more quiz answers are invalid.' }, 400);
        }
      }

      const { data: keyRow, error: keyError } = await admin.from('pdf_quiz_answer_keys')
        .select('user_id, answer_keys').eq('quiz_id', quiz.id).maybeSingle();
      if (keyError || !keyRow || keyRow.user_id !== auth.user.id || !Array.isArray(keyRow.answer_keys) ||
          keyRow.answer_keys.length !== quiz.question_count) {
        return jsonResponse({ error: 'The trusted answer key is unavailable. Contact support before retrying.' }, 500);
      }
      const score = keyRow.answer_keys.reduce((total: number, item: { answer_index: number }, index: number) =>
        total + (answers[String(index)] === item.answer_index ? 1 : 0), 0);
      const submittedAt = new Date().toISOString();
      const { data: savedAttempt, error: saveError } = await admin.from('pdf_quiz_attempts')
        .update({ answers, score, status: 'submitted', submitted_at: submittedAt })
        .eq('id', attempt.id).eq('user_id', auth.user.id).eq('status', 'in_progress')
        .select('id, quiz_id, session_id, user_id, answers, score, status, started_at, submitted_at').maybeSingle();
      if (saveError || !savedAttempt) return jsonResponse({ error: 'The quiz could not be submitted. Reload the attempt and try again.' }, 409);
      return jsonResponse({ attempt: savedAttempt, answer_keys: keyRow.answer_keys });
    }

    if (attempt.status !== 'submitted') return jsonResponse({ error: 'Submit the quiz before viewing its answer key.' }, 403);
    const { data: keyRow, error: keyError } = await admin.from('pdf_quiz_answer_keys')
      .select('user_id, answer_keys').eq('quiz_id', quiz.id).maybeSingle();
    if (keyError || !keyRow || keyRow.user_id !== auth.user.id) {
      return jsonResponse({ error: 'The quiz review is unavailable.' }, 404);
    }
    return jsonResponse({ attempt, answer_keys: keyRow.answer_keys });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The quiz could not be submitted.';
    return jsonResponse({ error: message }, 500);
  }
});
