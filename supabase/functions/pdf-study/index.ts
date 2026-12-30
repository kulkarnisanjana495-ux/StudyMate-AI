import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { embedTexts, embeddingDimensions, generateJson } from '../_shared/gemini.ts';

type RetrievedChunk = { chunk_id: string; page_number: number; content: string; similarity: number };

function asPositiveInteger(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return jsonResponse({ error: 'Sign in to study this PDF.' }, 401);
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);

    const body = await request.json();
    const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
    const mode = body.mode;
    if (!sessionId || (mode !== 'explanation' && mode !== 'quiz')) return jsonResponse({ error: 'A valid study session and mode are required.' }, 400);

    const { data: session, error: sessionError } = await supabase.from('pdf_study_sessions')
      .select('id, user_id, document_id, document_title, expertise_level')
      .eq('id', sessionId).eq('user_id', auth.user.id).maybeSingle();
    if (sessionError || !session) return jsonResponse({ error: 'The study session could not be found.' }, 404);
    if (!session.document_id) return jsonResponse({ error: 'The source PDF is no longer available. You can still review this session history.' }, 410);

    const { data: document, error: documentError } = await supabase.from('pdf_learning_documents')
      .select('id, title, status').eq('id', session.document_id).eq('user_id', auth.user.id).maybeSingle();
    if (documentError || !document || document.status !== 'ready') {
      return jsonResponse({ error: 'This PDF is unavailable or still processing. Select a ready document to continue.' }, 409);
    }

    const { error: modeError } = await supabase.from('pdf_study_sessions')
      .update({ active_mode: mode, updated_at: new Date().toISOString() })
      .eq('id', session.id).eq('user_id', auth.user.id);
    if (modeError) return jsonResponse({ error: 'The study mode could not be saved.' }, 500);

    let queryText: string;
    let conversationContext = '';
    let marks = '';
    let questionCount = 0;
    if (mode === 'explanation') {
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question || question.length > 1500) return jsonResponse({ error: 'Enter a question of up to 1,500 characters.' }, 400);
      const marksValue = typeof body.marks === 'string' ? body.marks.trim() : '';
      const allowedMarks = ['2', '5', '10', '15'];
      if (allowedMarks.includes(marksValue)) marks = marksValue + ' marks';
      else if (marksValue.toLowerCase() === 'custom') {
        const custom = asPositiveInteger(body.custom_marks);
        if (!custom || custom > 100) return jsonResponse({ error: 'Custom marks must be a positive whole number up to 100.' }, 400);
        marks = custom + ' marks (custom)';
      } else return jsonResponse({ error: 'Choose a supported answer length.' }, 400);
      queryText = question;
      const { data: previousTurns } = await supabase.from('pdf_explanation_turns')
        .select('question, answer').eq('session_id', session.id).eq('user_id', auth.user.id)
        .order('created_at', { ascending: false }).limit(3);
      const recentTurns = (previousTurns || []).reverse() as Array<{ question: string; answer: string }>;
      if (recentTurns.length) {
        conversationContext = recentTurns.map((turn) => 'Student: ' + turn.question + '\nTutor: ' + turn.answer).join('\n');
        queryText = recentTurns.map((turn) => turn.question).join('\n') + '\n' + question;
      }
    } else {
      const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
      questionCount = asPositiveInteger(body.question_count) || 0;
      if (!topic || topic.length > 200) return jsonResponse({ error: 'Enter a quiz topic of up to 200 characters.' }, 400);
      if (questionCount < 1 || questionCount > 30) return jsonResponse({ error: 'Choose between 1 and 30 quiz questions.' }, 400);
      queryText = topic;
    }

    const [queryEmbedding] = await embedTexts([queryText], 'RETRIEVAL_QUERY');
    if (!queryEmbedding || queryEmbedding.length !== embeddingDimensions) return jsonResponse({ error: 'Could not create a search query for this PDF.' }, 502);
    const { data: retrieved, error: retrievalError } = await supabase.rpc('match_pdf_learning_chunks', {
      p_document_id: session.document_id,
      p_query_embedding: '[' + queryEmbedding.join(',') + ']',
      p_match_count: 8,
    });
    if (retrievalError) return jsonResponse({ error: 'AI Tutor PDF search is unavailable. Check that the AI Tutor database migration has been applied.' }, 503);
    const chunks = (retrieved || []) as RetrievedChunk[];
    if (!chunks.length) {
      if (mode === 'explanation') {
        return jsonResponse({
          answer: 'The selected PDF does not contain enough searchable evidence to answer this question.',
          insufficient_evidence: true,
          source_document: session.document_title,
          source_pages: [],
        });
      }
      return jsonResponse({ error: 'The selected PDF does not contain enough evidence for this quiz topic. Try another topic.' }, 422);
    }

    const allowedPages = [...new Set(chunks.map((chunk) => chunk.page_number))].sort((a, b) => a - b);
    const excerpts = chunks.map((chunk) => '[PDF page ' + chunk.page_number + ']\n' + chunk.content).join('\n\n');
    if (mode === 'explanation') {
      const question = body.question.trim();
      const prompt = [
        'You are a PDF-grounded study tutor. Use only the supplied PDF excerpts as evidence; do not add outside facts.',
        'The student expertise level is ' + session.expertise_level + '.',
        'Write an answer appropriate for ' + marks + ', adapting vocabulary, depth, structure, and detail to the expertise level and marks.',
        'If the excerpts do not adequately answer the question, set insufficient_evidence to true and state that limitation plainly.',
        'Do not invent facts, page numbers, or citations. Do not put page citations in the answer text; the application attaches source pages from retrieved excerpts.',
        conversationContext ? 'Prior conversation for continuity only. Verify factual claims against the current PDF excerpts:\n' + conversationContext : '',
        'Return JSON only with keys answer (string) and insufficient_evidence (boolean).',
        'Question: ' + question,
        'PDF excerpts:\n' + excerpts,
      ].join('\n\n');
      const generated = await generateJson(prompt, 5000);
      const insufficient = generated.insufficient_evidence === true;
      const answer = typeof generated.answer === 'string' ? generated.answer.trim() : '';
      if (!answer) return jsonResponse({ error: 'The AI service returned an empty answer. Please try again.' }, 502);
      return jsonResponse({
        answer: insufficient ? 'The selected PDF does not provide enough evidence for a reliable answer to this question.' : answer,
        insufficient_evidence: insufficient,
        source_document: session.document_title,
        source_pages: insufficient ? [] : allowedPages,
      });
    }

    const quizTopic = body.topic.trim();
    const prompt = [
      'Create exactly ' + questionCount + ' multiple-choice questions using only the supplied PDF excerpts. Do not use outside knowledge.',
      'Student expertise level: ' + session.expertise_level + '. Quiz topic: ' + quizTopic + '.',
      'Every item must have a clear question, exactly four distinct answer options, exactly one correct answer, a concise correct-answer explanation, and source_pages containing one or more actual page numbers from the excerpts that support that question.',
      'If the excerpts do not contain enough evidence to create all requested questions, return JSON with insufficient_evidence true and an empty questions array.',
      'Return JSON only: {"insufficient_evidence": boolean, "questions": [{"question": string, "options": [string, string, string, string], "answer_index": integer from 0 to 3, "explanation": string, "source_pages": [integer]}]}.',
      'Available PDF page numbers: ' + allowedPages.join(', '),
      'PDF excerpts:\n' + excerpts,
    ].join('\n\n');
    const generated = await generateJson(prompt, 12000);
    if (generated.insufficient_evidence === true) {
      return jsonResponse({ error: 'The selected PDF does not provide enough evidence to create this quiz. Try a narrower topic or fewer questions.' }, 422);
    }
    if (!Array.isArray(generated.questions) || generated.questions.length !== questionCount) {
      return jsonResponse({ error: 'The AI service did not return the requested number of valid questions. Please try again.' }, 502);
    }
    const normalizedQuestions = generated.questions.map((item: any) => {
      if (!item || typeof item.question !== 'string' || !item.question.trim() ||
          !Array.isArray(item.options) || item.options.length !== 4 ||
          item.options.some((option: unknown) => typeof option !== 'string' || !option.trim()) ||
          new Set(item.options).size !== 4 ||
          !Number.isInteger(item.answer_index) || item.answer_index < 0 || item.answer_index > 3 ||
          typeof item.explanation !== 'string' || !item.explanation.trim() ||
          !Array.isArray(item.source_pages)) return null;
      const pages = [...new Set<number>(item.source_pages.filter((page: unknown): page is number => typeof page === 'number' && Number.isInteger(page) && allowedPages.includes(page)))];
      if (!pages.length) return null;
      return {
        question: item.question.trim(),
        options: item.options.map((option: string) => option.trim()),
        answer_index: item.answer_index,
        explanation: item.explanation.trim(),
        source_pages: pages.sort((a: number, b: number) => a - b),
      };
    });
    if (normalizedQuestions.some((item: unknown) => item === null)) {
      return jsonResponse({ error: 'The AI service returned malformed quiz questions. Please generate the quiz again.' }, 502);
    }
    const answerKeys = normalizedQuestions.map((item: any) => ({
      answer_index: item.answer_index,
      explanation: item.explanation,
    }));
    const studentQuestions = normalizedQuestions.map((item: any) => ({
      question: item.question,
      options: item.options,
      source_pages: item.source_pages,
    }));
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceRoleKey) return jsonResponse({ error: 'Secure quiz storage is not configured on the server.' }, 500);
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: savedQuiz, error: quizError } = await admin.from('pdf_generated_quizzes').insert({
      session_id: session.id,
      user_id: auth.user.id,
      topic: quizTopic,
      question_count: questionCount,
      questions: studentQuestions,
      source_pages: [...new Set(normalizedQuestions.flatMap((item: any) => item.source_pages))],
    }).select('id, session_id, user_id, topic, question_count, questions, source_pages, created_at').single();
    if (quizError || !savedQuiz) return jsonResponse({ error: 'The generated quiz could not be saved securely.' }, 500);
    const { error: keyError } = await admin.from('pdf_quiz_answer_keys').insert({
      quiz_id: savedQuiz.id,
      user_id: auth.user.id,
      answer_keys: answerKeys,
    });
    if (keyError) {
      await admin.from('pdf_generated_quizzes').delete().eq('id', savedQuiz.id).eq('user_id', auth.user.id);
      return jsonResponse({ error: 'The generated quiz answer key could not be stored securely.' }, 500);
    }
    return jsonResponse(savedQuiz);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Study content could not be generated.';
    return jsonResponse({ error: message }, 500);
  }
});
