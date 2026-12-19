import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { callAptitudeRpc, getRecentAptitudeQuestionHistory, isUuid } from '../../server/aptitude/api.ts';
import {
  AptitudeGenerationError,
  generateAptitudeQuestions,
  isDuplicateQuestion,
  selectAptitudeQuestions,
  type AptitudeQuestionCandidate,
  type Difficulty,
  type GeneratedQuestion,
  type GenerationConfig,
} from '../../server/aptitude/questionGeneration.ts';
import { APTITUDE_TOPIC_BY_ID } from '../../src/data/aptitudeSyllabus.ts';

export const maxDuration = 180;
const TOPIC_PRACTICE_QUESTION_COUNT = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isUuidArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isUuid);
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'easy' || value === 'medium' || value === 'hard' || value === 'mixed';
}

function readCandidates(value: unknown, topicIds: string[], difficulty: Difficulty, isRetry: boolean): AptitudeQuestionCandidate[] {
  if (!Array.isArray(value)) throw new ApiError(503, 'Supabase returned an invalid question bank response.');
  return value.map((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || !isUuid(item.id) ||
        typeof item.topicId !== 'string' || !topicIds.includes(item.topicId) ||
        typeof item.categoryId !== 'string' || typeof item.difficulty !== 'string' ||
        !['easy', 'medium', 'hard'].includes(item.difficulty) ||
        (!isRetry && difficulty !== 'mixed' && item.difficulty !== difficulty) ||
        typeof item.question !== 'string' || !item.question.trim() ||
        !Array.isArray(item.options) || item.options.length !== 4 ||
        item.options.some((option) => typeof option !== 'string' || !option.trim()) ||
        typeof item.hint !== 'string') {
      throw new ApiError(503, 'Supabase returned a question outside the selected topics or difficulty.');
    }
    const topic = APTITUDE_TOPIC_BY_ID.get(item.topicId);
    if (!topic || topic.categoryId !== item.categoryId) {
      throw new ApiError(503, 'Supabase returned a question with an invalid topic/category mapping.');
    }
    return {
      id: item.id,
      topicId: item.topicId,
      categoryId: item.categoryId,
      difficulty: item.difficulty as AptitudeQuestionCandidate['difficulty'],
      question: item.question,
      options: item.options as AptitudeQuestionCandidate['options'],
      hint: item.hint,
    };
  });
}

function validateAttempt(value: unknown, request: GenerationConfig, retryQuestionIds?: string[]): Record<string, unknown> {
  if (!isRecord(value) || typeof value.id !== 'string' || !isUuid(value.id) ||
      !Array.isArray(value.questions) || value.questions.length !== request.questionCount ||
      value.questionCount !== request.questionCount || value.difficulty !== request.difficulty ||
      !isStringArray(value.topicIds) || value.topicIds.length !== request.topicIds.length ||
      value.topicIds.some((id) => !request.topicIds.includes(id)) ||
      !['in_progress', 'submitted'].includes(String(value.status))) {
    throw new ApiError(503, 'Supabase did not persist the complete requested question set. No incomplete attempt was returned.');
  }
  const questions = value.questions;
  const ids = new Set<string>();
  const stems: string[] = [];
  for (const item of questions) {
    if (!isRecord(item) || typeof item.id !== 'string' || !isUuid(item.id) ||
        typeof item.topicId !== 'string' || !request.topicIds.includes(item.topicId) ||
        typeof item.categoryId !== 'string' ||
        typeof item.difficulty !== 'string' || !['easy', 'medium', 'hard'].includes(item.difficulty) ||
        (request.difficulty !== 'mixed' && !retryQuestionIds && item.difficulty !== request.difficulty) ||
        typeof item.question !== 'string' || ids.has(item.id)) {
      throw new ApiError(503, 'Supabase returned questions outside the request or an incomplete question set.');
    }
    const topic = APTITUDE_TOPIC_BY_ID.get(item.topicId);
    if (!topic || topic.categoryId !== item.categoryId || isDuplicateQuestion(item.question, stems)) {
      throw new ApiError(503, 'Supabase returned duplicate questions or an invalid topic/category mapping.');
    }
    ids.add(item.id);
    stems.push(item.question);
  }
  if (retryQuestionIds && (
    retryQuestionIds.length !== questions.length ||
    retryQuestionIds.some((id) => !ids.has(id))
  )) {
    throw new ApiError(503, 'Supabase did not return the exact requested retry questions.');
  }
  return value;
}

function validateAttemptMode(
  value: Record<string, unknown>,
  practiceMode: string,
  durationSeconds: number,
): void {
  if (value.mode !== 'practice' || value.practiceMode !== practiceMode ||
      value.testType !== 'custom' || value.durationSeconds !== durationSeconds) {
    throw new ApiError(409, 'This request id was already used for a different aptitude attempt.');
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    const topicIds = body.topicIds;
    const difficulty = body.difficulty;
    const questionCount = body.questionCount;
    const practiceMode = body.practiceMode;
    const requestId = body.requestId;
    const durationSeconds = body.durationSeconds;
    const retryQuestionIds = body.questionIds;
    if (!isStringArray(topicIds) || !topicIds.length || topicIds.length > APTITUDE_TOPIC_BY_ID.size ||
        topicIds.some((id) => typeof id !== 'string' || !APTITUDE_TOPIC_BY_ID.has(id)) ||
        new Set(topicIds).size !== topicIds.length) {
      throw new ApiError(400, 'Choose one or more valid aptitude topics.');
    }
    if (!isDifficulty(difficulty)) throw new ApiError(400, 'Choose a valid difficulty.');
    if (body.mode !== undefined && body.mode !== 'practice') throw new ApiError(400, 'Only topic practice attempts can be started.');
    if (!['learning', 'practice', 'timed'].includes(String(practiceMode))) throw new ApiError(400, 'Choose a valid practice mode.');
    if (!Number.isInteger(questionCount) || Number(questionCount) < 1 || Number(questionCount) > 60) throw new ApiError(400, 'Choose between 1 and 60 questions.');
    if (!Number.isInteger(durationSeconds) || Number(durationSeconds) < 0 || Number(durationSeconds) > 10800) throw new ApiError(400, 'Choose a valid test duration.');
    if (!isUuid(requestId)) throw new ApiError(400, 'A valid request id is required.');
    if (retryQuestionIds !== undefined && (!isUuidArray(retryQuestionIds) || !retryQuestionIds.length ||
        retryQuestionIds.length !== questionCount ||
        new Set(retryQuestionIds).size !== retryQuestionIds.length)) {
      throw new ApiError(400, 'Choose a valid retry question set.');
    }
    const retryIds = retryQuestionIds as string[] | undefined;

    const generationConfig: GenerationConfig = {
      topicIds,
      difficulty,
      questionCount: Number(questionCount),
    };
    const lookup = await callAptitudeRpc(request, 'get_aptitude_question_candidates', {
      p_request_id: requestId,
      p_topic_ids: generationConfig.topicIds,
      p_difficulty: generationConfig.difficulty,
      p_question_count: generationConfig.questionCount,
      p_retry_question_ids: retryIds || null,
    }, 'load matching aptitude questions');
    if (!isRecord(lookup)) throw new ApiError(503, 'Supabase returned an invalid question bank response.');
    if (lookup.attempt) {
      const existingAttempt = validateAttempt(lookup.attempt, generationConfig, retryIds);
      validateAttemptMode(existingAttempt, String(practiceMode), Number(durationSeconds));
      return json(existingAttempt);
    }

    const isFreshTopicPractice = retryIds === undefined;
    if (isFreshTopicPractice && generationConfig.questionCount !== TOPIC_PRACTICE_QUESTION_COUNT) {
      throw new ApiError(400, `Topic practice always contains ${TOPIC_PRACTICE_QUESTION_COUNT} questions.`);
    }

    const allCandidates = readCandidates(lookup.questions, generationConfig.topicIds, generationConfig.difficulty, retryIds !== undefined);
    const recentHistory = isFreshTopicPractice
      ? await getRecentAptitudeQuestionHistory(request, generationConfig.topicIds)
      : [];
    const recentIds = new Set(recentHistory.map((question) => question.id));
    const recentStems = recentHistory.map((question) => question.question);
    const candidates = isFreshTopicPractice
      ? allCandidates.filter((question) =>
        !recentIds.has(question.id) && !isDuplicateQuestion(question.question, recentStems),
      )
      : allCandidates;
    const selection = selectAptitudeQuestions(
      generationConfig,
      candidates,
      retryIds,
    );
    let generatedQuestions: GeneratedQuestion[] = [];
    if (selection.generationPlan.length) {
      const generated = await generateAptitudeQuestions({
        ...generationConfig,
        questionCount: selection.generationPlan.length,
        plan: selection.generationPlan,
        avoidQuestions: [
          ...recentStems,
          ...selection.bankQuestions.map((question) => question.question),
        ],
        recentlyAttemptedQuestions: recentStems,
      });
      generatedQuestions = generated.questions;
    }

    const generatedById = new Map(generatedQuestions.map((question) => [question.id, question]));
    let nextGenerated = 0;
    const questionIds = selection.slots.map((slot) => {
      if (slot.questionId) return slot.questionId;
      const generated = generatedQuestions[nextGenerated++];
      if (!generated || generated.topicId !== slot.topicId ||
          generated.categoryId !== slot.categoryId || generated.difficulty !== slot.difficulty) {
        throw new ApiError(503, 'The question generator did not fill every planned topic and difficulty. No attempt was started.');
      }
      return generated.id;
    });
    if (questionIds.length !== generationConfig.questionCount ||
        new Set(questionIds).size !== generationConfig.questionCount ||
        nextGenerated !== generatedQuestions.length) {
      throw new ApiError(503, 'The question generator did not return exactly the requested number of questions. No attempt was started.');
    }
    const generatedPayload = questionIds
      .map((id) => generatedById.get(id))
      .filter((question): question is GeneratedQuestion => Boolean(question));
    if (generatedPayload.length !== generatedQuestions.length) {
      throw new ApiError(503, 'The question generator did not provide all generated question details. No attempt was started.');
    }
    const result = await callAptitudeRpc(request, 'start_aptitude_attempt_with_questions', {
      p_request_id: requestId,
      p_mode: 'practice',
      p_practice_mode: practiceMode,
      p_test_type: 'custom',
      p_topic_ids: generationConfig.topicIds,
      p_difficulty: generationConfig.difficulty,
      p_question_count: generationConfig.questionCount,
      p_duration_seconds: durationSeconds,
      p_question_ids: questionIds,
      p_generated_questions: generatedPayload,
      p_retry_question_ids: retryIds || null,
    }, 'start the aptitude attempt');
    const attempt = validateAttempt(result, generationConfig, retryIds);
    validateAttemptMode(attempt, String(practiceMode), Number(durationSeconds));
    return json(attempt);
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    if (error instanceof AptitudeGenerationError) return json({ error: error.message }, error.status);
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    console.error('[aptitude] Could not start complete question set', { errorName });
    return json({ error: 'Could not generate and save the complete requested question set. No incomplete attempt was saved. Please retry.' }, 503);
  }
}
