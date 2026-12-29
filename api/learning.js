import { createClient } from '@supabase/supabase-js';
import { GoogleGenAI } from '@google/genai';
import { extractTimetableTextFromSavedDocument } from '../src/services/ai/timetableDocumentTextExtractor.js';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DOCUMENT_CHARS = 500_000;
const ALLOWED_DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
]);
const STOP_WORDS = new Set(['about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'before', 'being', 'between', 'can', 'could', 'does', 'from', 'have', 'into', 'more', 'most', 'not', 'only', 'other', 'should', 'some', 'such', 'than', 'that', 'their', 'there', 'these', 'they', 'this', 'those', 'through', 'what', 'when', 'where', 'which', 'while', 'with', 'would']);

const jsonResponse = (response, status, body) => response.status(status).json(body);

const splitIntoChunks = (text) => {
  const pages = text.split(/(?=^=== PAGE \d+ ===$)/m).filter(Boolean);
  const chunks = [];
  for (const page of pages.length ? pages : [text]) {
    const pageMatch = page.match(/^=== PAGE (\d+) ===/);
    const pageNumber = pageMatch ? Number(pageMatch[1]) : null;
    const cleanPage = page.replace(/^=== PAGE \d+ ===\s*/m, '').trim();
    const paragraphs = cleanPage.split(/\n{2,}/);
    let chunk = '';
    for (const paragraph of paragraphs) {
      const next = chunk ? `${chunk}\n\n${paragraph}` : paragraph;
      if (next.length > 1400 && chunk) {
        chunks.push({ content: chunk, page_number: pageNumber });
        const overlap = chunk.slice(-180);
        chunk = `${overlap}\n${paragraph}`.slice(-1400);
      } else chunk = next;
    }
    if (chunk.trim()) chunks.push({ content: chunk.trim(), page_number: pageNumber });
  }
  return chunks;
};

const tokens = (value) => [...new Set(String(value || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])]
  .filter((token) => !STOP_WORDS.has(token));

const retrieveChunks = (question, chunks) => {
  const query = tokens(question);
  return chunks.map((chunk) => {
    const content = tokens(chunk.content);
    const terms = new Set(content);
    const overlap = query.reduce((sum, word) => sum + (terms.has(word) ? 1 : 0), 0);
    return { ...chunk, relevance: overlap / Math.sqrt(Math.max(1, terms.size)) };
  }).filter((chunk) => chunk.relevance > 0)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, 5);
};

const parseJson = (text) => {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(cleaned);
};

const getAi = () => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
};

const generateText = async (ai, prompt, responseMimeType) => {
  const result = await ai.models.generateContent({
    model: process.env.STUDYMATE_AI_MODEL || 'gemini-2.5-flash',
    contents: prompt,
    ...(responseMimeType ? { config: { responseMimeType } } : {}),
  });
  return String(result.text || '').trim();
};

const validateGeneratedQuestions = (value, count) => {
  if (!Array.isArray(value) || value.length !== count) throw new Error('INVALID_GENERATED_QUESTIONS');
  return value.map((question) => {
    const choices = Array.isArray(question?.choices) ? question.choices.map((item) => String(item).trim()) : [];
    const answerIndex = Number(question?.answerIndex);
    if (String(question?.question || '').trim().length < 8 || choices.length !== 4
      || choices.some((choice) => !choice) || !Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3
      || String(question?.explanation || '').trim().length < 8) throw new Error('INVALID_GENERATED_QUESTIONS');
    return {
      question: String(question.question).trim(),
      choices,
      answerIndex,
      explanation: String(question.explanation).trim(),
    };
  });
};

export default async function handler(request, response) {
  if (request.method !== 'POST') return jsonResponse(response, 405, { error: 'METHOD_NOT_ALLOWED' });
  const url = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
  const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!url || !anonKey || !token) return jsonResponse(response, 503, { error: 'SUPABASE_AUTH_NOT_CONFIGURED' });

  const supabase = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) return jsonResponse(response, 401, { error: 'AUTH_REQUIRED' });
  const userId = authData.user.id;
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const action = body.action;
  const ai = getAi();

  if (action === 'tutor') {
    if (!ai) return jsonResponse(response, 503, { error: 'AI_NOT_CONFIGURED', message: 'Set GEMINI_API_KEY on the server to enable AI Tutor.' });
    const prompt = String(body.prompt || '').trim().slice(0, 4000);
    const history = Array.isArray(body.history) ? body.history.slice(-12).map((item) => ({
      role: item?.role === 'assistant' ? 'Tutor' : 'Student',
      content: String(item?.content || '').slice(0, 4000),
    })) : [];
    if (!prompt) return jsonResponse(response, 400, { error: 'QUESTION_REQUIRED' });
    try {
      const answer = await generateText(ai,
        `You are StudyMate AI, a patient academic tutor. Explain in plain language, use numbered steps when useful, give a relevant example, and ask one brief follow-up question. Do not claim certainty beyond your knowledge. Subject: ${String(body.subject || 'General').slice(0, 100)}.\nConversation:\n${history.map((turn) => `${turn.role}: ${turn.content}`).join('\n')}\nStudent: ${prompt}\nTutor:`,
      );
      if (!answer) throw new Error('EMPTY_AI_RESPONSE');
      return jsonResponse(response, 200, { answer });
    } catch (error) {
      console.error('[learning-api] Tutor generation failed', error instanceof Error ? error.message : String(error));
      return jsonResponse(response, 502, { error: 'AI_GENERATION_FAILED' });
    }
  }

  if (action === 'quiz-generate' || action === 'aptitude-generate') {
    if (!ai) return jsonResponse(response, 503, { error: 'AI_NOT_CONFIGURED', message: 'Set GEMINI_API_KEY on the server to generate practice questions.' });
    const count = Math.max(3, Math.min(15, Number(body.count) || 8));
    const subject = String(body.subject || (action === 'aptitude-generate' ? 'Aptitude' : '')).trim().slice(0, 100);
    const topic = String(body.topic || '').trim().slice(0, 160);
    const difficulty = String(body.difficulty || 'Intermediate').slice(0, 30);
    if (!subject) return jsonResponse(response, 400, { error: 'SUBJECT_REQUIRED' });
    try {
      const prompt = `Create exactly ${count} original, accurate ${difficulty} multiple-choice practice questions for subject/category "${subject}" and topic "${topic || 'mixed topics'}". Return only a JSON array. Each item must have question (string), choices (exactly four strings), answerIndex (integer 0-3), explanation (clear solution). Avoid ambiguous questions and ensure exactly one correct answer. Do not include markdown.`;
      const questions = validateGeneratedQuestions(parseJson(await generateText(ai, prompt, 'application/json')), count);
      return jsonResponse(response, 200, { questions });
    } catch (error) {
      console.error('[learning-api] Quiz question generation failed', error instanceof Error ? error.message : String(error));
      return jsonResponse(response, 502, { error: 'QUESTION_GENERATION_FAILED', message: 'Questions could not be generated and validated. Please retry.' });
    }
  }

  if (action === 'rag-index') {
    const documentId = String(body.documentId || '');
    const { data: document, error: documentError } = await supabase.from('student_learning_documents')
      .select('id, title, original_filename, content_type, storage_bucket, storage_path')
      .eq('id', documentId).eq('user_id', userId).maybeSingle();
    if (documentError || !document) return jsonResponse(response, 404, { error: 'DOCUMENT_NOT_FOUND' });
    if (!ALLOWED_DOCUMENT_TYPES.has(document.content_type) || !document.storage_path.startsWith(`${userId}/`)
      || document.storage_bucket !== 'academic-files') return jsonResponse(response, 415, { error: 'UNSUPPORTED_DOCUMENT' });
    const { data: file, error: downloadError } = await supabase.storage.from(document.storage_bucket).download(document.storage_path);
    if (downloadError || !file) return jsonResponse(response, 502, { error: 'DOCUMENT_DOWNLOAD_FAILED' });
    if (file.size > MAX_FILE_BYTES) return jsonResponse(response, 413, { error: 'FILE_TOO_LARGE' });
    try {
      let text;
      if (document.content_type === 'text/plain') text = await file.text();
      else text = await extractTimetableTextFromSavedDocument(file, document.content_type);
      text = String(text || '').trim().slice(0, MAX_DOCUMENT_CHARS);
      if (text.length < 40) return jsonResponse(response, 422, { error: 'NO_READABLE_DOCUMENT_TEXT' });
      const chunks = splitIntoChunks(text);
      const { error: clearError } = await supabase.from('student_learning_document_chunks')
        .delete().eq('document_id', document.id).eq('user_id', userId);
      if (clearError) throw clearError;
      const rows = chunks.map((chunk, index) => ({
        document_id: document.id, user_id: userId, chunk_index: index,
        page_number: chunk.page_number, content: chunk.content,
      }));
      const { error: insertError } = await supabase.from('student_learning_document_chunks').insert(rows);
      if (insertError) throw insertError;
      const { error: updateError } = await supabase.from('student_learning_documents')
        .update({ status: 'indexed' }).eq('id', document.id).eq('user_id', userId);
      if (updateError) throw updateError;
      return jsonResponse(response, 200, { indexed: true, chunkCount: rows.length });
    } catch (error) {
      console.error('[learning-api] Document indexing failed', error instanceof Error ? error.message : String(error));
      await supabase.from('student_learning_documents').update({ status: 'failed' }).eq('id', document.id).eq('user_id', userId);
      return jsonResponse(response, 422, { error: 'DOCUMENT_INDEXING_FAILED' });
    }
  }

  if (action === 'rag-ask') {
    if (!ai) return jsonResponse(response, 503, { error: 'AI_NOT_CONFIGURED', message: 'Set GEMINI_API_KEY on the server to enable grounded document answers.' });
    const documentId = String(body.documentId || '');
    const question = String(body.question || '').trim().slice(0, 4000);
    if (!question) return jsonResponse(response, 400, { error: 'QUESTION_REQUIRED' });
    const { data: document } = await supabase.from('student_learning_documents')
      .select('id, title, status').eq('id', documentId).eq('user_id', userId).maybeSingle();
    if (!document || document.status !== 'indexed') return jsonResponse(response, 404, { error: 'INDEXED_DOCUMENT_NOT_FOUND' });
    const { data: chunks, error } = await supabase.from('student_learning_document_chunks')
      .select('chunk_index, page_number, content').eq('document_id', documentId).eq('user_id', userId);
    if (error) return jsonResponse(response, 503, { error: 'DOCUMENT_RETRIEVAL_FAILED' });
    const retrieved = retrieveChunks(question, chunks || []);
    if (!retrieved.length) return jsonResponse(response, 200, {
      answer: 'I could not find relevant passages in this document for that question. Try asking about a term or section that appears in the material.',
      sources: [],
    });
    try {
      const context = retrieved.map((chunk, index) => `[${index + 1}] ${document.title}${chunk.page_number ? `, page ${chunk.page_number}` : `, section ${chunk.chunk_index + 1}`}\n${chunk.content}`).join('\n\n');
      const answer = await generateText(ai,
        `Answer the student's question using only the source passages below. If they do not support an answer, say so plainly. Cite every factual claim with the passage number in square brackets. Do not use outside knowledge.\nSOURCES:\n${context}\n\nQUESTION: ${question}`,
      );
      return jsonResponse(response, 200, {
        answer,
        sources: retrieved.map((chunk, index) => ({ index: index + 1, title: document.title, page: chunk.page_number, section: chunk.chunk_index + 1 })),
      });
    } catch (error) {
      console.error('[learning-api] Grounded document answer failed', error instanceof Error ? error.message : String(error));
      return jsonResponse(response, 502, { error: 'RAG_ANSWER_FAILED' });
    }
  }

  return jsonResponse(response, 400, { error: 'UNKNOWN_ACTION' });
}
