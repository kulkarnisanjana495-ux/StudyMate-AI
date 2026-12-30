export type QuizQuestionDraft = {
  position: number;
  question_type: 'mcq' | 'true_false';
  question_text: string;
  options: string[];
  topic: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  marks: number;
  correct_answer: number;
  explanation: string;
};

export function sanitizeQuizQuestions(rows: Array<Record<string, unknown>>) {
  return rows.map(({ id, position, question_type, question_text, options, topic, difficulty, marks }) => ({
    id, position, question_type, question_text, options, topic, difficulty, marks,
  }));
}

export function canRevealQuizAnswers(status: string): boolean {
  return status === 'submitted' || status === 'timed_out';
}

export function sanitizeQuizMockResponse(row: Record<string, unknown>) {
  const { id, session_id, question_id, user_id, selected_answer, visited, marked_for_review, time_spent_seconds, updated_at } = row;
  return { id, session_id, question_id, user_id, selected_answer, visited, marked_for_review, time_spent_seconds, updated_at };
}

export function buildSubmittedQuizAnswerReview(input: {
  questions: Array<{ id: string; marks: number }>;
  responses: Array<{ question_id: string; selected_answer: number | null }>;
  answerKeys: Array<{ question_id: string; correct_answer: number; explanation: string }>;
  negativeMarksPerWrong: number;
}) {
  const questions = new Map(input.questions.map((question) => [question.id, question]));
  const responses = new Map(input.responses.map((response) => [response.question_id, response]));
  return input.answerKeys.map((key) => {
    const question = questions.get(key.question_id);
    const response = responses.get(key.question_id);
    const selected = response?.selected_answer ?? null;
    const isCorrect = selected !== null && selected === key.correct_answer;
    return {
      ...key,
      is_correct: isCorrect,
      marks_awarded: selected === null ? 0 : isCorrect ? Number(question?.marks || 0) : -Math.max(0, input.negativeMarksPerWrong),
    };
  });
}

export type QuizScoringQuestion = Pick<QuizQuestionDraft, 'position' | 'topic' | 'difficulty' | 'marks'>;
export type QuizScoringResponse = { question_position: number; selected_answer: number | null; time_spent_seconds?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const QUESTION_STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did',
  'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how', 'can', 'could', 'would', 'should',
  'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'about', 'as', 'into', 'than', 'then', 'and', 'or',
  'given', 'consider', 'suppose', 'assume', 'following', 'select', 'choose', 'identify', 'determine', 'calculate',
  'find', 'locate', 'number', 'many', 'please', 'use', 'using', 'based', 'correct', 'option', 'options', 'define', 'describe', 'state', 'name', 'list',
]);

function normalizeQuestionToken(token: string): string {
  if (token.length > 5 && token.endsWith('ies')) return token.slice(0, -3) + 'y';
  if (token.length > 6 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 5 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export function normalizeQuestionText(text: string): string {
  const raw = text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tokens = raw.split(/\s+/).filter(Boolean).map(normalizeQuestionToken).filter((token) => !QUESTION_STOP_WORDS.has(token));
  return (tokens.length ? tokens.join(' ') : raw).trim();
}

export function normalizeQuizScope(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function setSimilarity(left: string[], right: string[], coefficient: 'jaccard' | 'dice'): number {
  const a = new Set(left);
  const b = new Set(right);
  const intersection = [...a].filter((value) => b.has(value)).length;
  if (!a.size || !b.size) return 0;
  return coefficient === 'jaccard' ? intersection / new Set([...a, ...b]).size : (2 * intersection) / (a.size + b.size);
}

function characterNgrams(text: string, n = 3): string[] {
  const compact = text.replace(/\s+/g, ' ');
  if (compact.length < n) return compact ? [compact] : [];
  return Array.from({ length: compact.length - n + 1 }, (_, index) => compact.slice(index, index + n));
}

export function questionSimilarity(leftText: string, rightText: string): number {
  const left = normalizeQuestionText(leftText);
  const right = normalizeQuestionText(rightText);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftTokens = left.split(' ');
  const rightTokens = right.split(' ');
  // Avoid treating short, generic prompts as duplicates unless they normalize exactly.
  if (Math.min(leftTokens.length, rightTokens.length) < 3) return 0;
  return Math.max(
    setSimilarity(leftTokens, rightTokens, 'jaccard'),
    setSimilarity(leftTokens, rightTokens, 'dice'),
    setSimilarity(characterNgrams(left), characterNgrams(right), 'dice'),
  );
}

export type DuplicateQuestionMatch = { index: number; matchingQuestion: string; similarity: number };

export function findDuplicateQuestionIndices(questionTexts: string[], previousQuestionTexts: string[] = []): DuplicateQuestionMatch[] {
  const seen: string[] = [];
  const duplicates: DuplicateQuestionMatch[] = [];
  questionTexts.forEach((question, index) => {
    let best: DuplicateQuestionMatch | null = null;
    for (const candidate of [...previousQuestionTexts, ...seen]) {
      const similarity = questionSimilarity(question, candidate);
      const exact = normalizeQuestionText(question) === normalizeQuestionText(candidate);
      const nearDuplicate = exact || similarity >= 0.9 || setSimilarity(normalizeQuestionText(question).split(' '), normalizeQuestionText(candidate).split(' '), 'jaccard') >= 0.78;
      if (nearDuplicate && (!best || similarity > best.similarity)) best = { index, matchingQuestion: candidate, similarity };
    }
    if (best) duplicates.push(best);
    seen.push(question);
  });
  return duplicates;
}

export function normalizeGeneratedQuizQuestions(
  input: unknown,
  expectedCount: number,
  selectedType: 'mcq' | 'true_false' | 'mixed',
  topic: string,
  difficulty: 'beginner' | 'intermediate' | 'advanced',
  marksPerQuestion: number,
): QuizQuestionDraft[] | null {
  if (!Array.isArray(input) || input.length !== expectedCount) return null;
  const normalized: QuizQuestionDraft[] = [];
  for (const [position, candidate] of input.entries()) {
    if (!isRecord(candidate)) return null;
    const questionText = typeof candidate.question_text === 'string'
      ? candidate.question_text.trim()
      : typeof candidate.question === 'string' ? candidate.question.trim() : '';
    const questionType = candidate.question_type === 'true_false' || candidate.type === 'true_false'
      ? 'true_false' : candidate.question_type === 'mcq' || candidate.type === 'mcq' ? 'mcq' : null;
    const options = candidate.options;
    const explanation = typeof candidate.explanation === 'string' ? candidate.explanation.trim() : '';
    const correctAnswer = candidate.correct_answer ?? candidate.correct_index;
    const chosenTopic = typeof candidate.topic === 'string' && candidate.topic.trim()
      ? candidate.topic.trim().slice(0, 200) : topic;
    const generatedDifficulty = typeof candidate.difficulty === 'string' ? candidate.difficulty.toLowerCase() : difficulty;
    if (generatedDifficulty !== difficulty) return null;
    if (!questionType || selectedType !== 'mixed' && questionType !== selectedType) return null;
    if (!questionText || questionText.length > 1200 || !explanation || explanation.length > 2500) return null;
    if (!Array.isArray(options) || options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 500)) return null;
    const cleanOptions = options.map((option) => (option as string).trim());
    if (questionType === 'mcq' && cleanOptions.length !== 4) return null;
    if (questionType === 'true_false' && (cleanOptions.length !== 2 ||
        cleanOptions[0].toLowerCase() !== 'true' || cleanOptions[1].toLowerCase() !== 'false')) return null;
    if (new Set(cleanOptions.map((option) => option.toLowerCase())).size !== cleanOptions.length) return null;
    if (!Number.isInteger(correctAnswer) || (correctAnswer as number) < 0 || (correctAnswer as number) >= cleanOptions.length) return null;
    normalized.push({
      position, question_type: questionType, question_text: questionText, options: cleanOptions,
      topic: chosenTopic, difficulty, marks: marksPerQuestion, correct_answer: correctAnswer as number, explanation,
    });
  }
  if (selectedType === 'mixed' && expectedCount > 1 &&
      (!normalized.some((question) => question.question_type === 'mcq') ||
       !normalized.some((question) => question.question_type === 'true_false'))) return null;
  return normalized;
}

export function validateGeneratedQuizQuestions(
  input: unknown,
  expectedCount: number,
  selectedType: 'mcq' | 'true_false' | 'mixed',
  topic: string,
  difficulty: 'beginner' | 'intermediate' | 'advanced',
  marksPerQuestion: number,
): QuizQuestionDraft[] | null {
  const normalized = normalizeGeneratedQuizQuestions(input, expectedCount, selectedType, topic, difficulty, marksPerQuestion);
  if (!normalized || findDuplicateQuestionIndices(normalized.map((question) => question.question_text)).length) return null;
  return normalized;
}

export async function generateUniqueQuestionSet<T extends { question_text: string }>(input: {
  questionCount: number;
  previousQuestionTexts: string[];
  generate: (excludedQuestionTexts: string[], attempt: number) => Promise<T[]>;
  maxAttempts?: number;
}): Promise<T[]> {
  const maxAttempts = Math.max(1, input.maxAttempts ?? 3);
  const excluded = input.previousQuestionTexts.slice(0, 40);
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const generated = await input.generate([...excluded], attempt);
    if (generated.length !== input.questionCount) throw new Error('provider_invalid_response');
    const duplicates = findDuplicateQuestionIndices(generated.map((question) => question.question_text), input.previousQuestionTexts);
    if (duplicates.length === 0) return generated;
    const rejected = duplicates.map((duplicate) => generated[duplicate.index].question_text);
    for (const question of rejected) {
      if (!excluded.some((existing) => existing.trim().toLocaleLowerCase() === question.trim().toLocaleLowerCase())) excluded.push(question);
    }
    if (excluded.length > 60) excluded.splice(40, excluded.length - 60);
  }
  throw new Error('insufficient_unique_questions');
}

export function quizDifficultyGuidance(difficulty: 'beginner' | 'intermediate' | 'advanced'): string {
  if (difficulty === 'beginner') return 'Test foundational recall and straightforward recognition with simple wording.';
  if (difficulty === 'intermediate') return 'Test application and multi-step reasoning in familiar contexts.';
  return 'Test analysis, edge cases, trade-offs, or less-obvious applications; do not merely make wording obscure.';
}

export type QuizComputedResult = {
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
};

export function calculateQuizResult(input: {
  questions: QuizScoringQuestion[];
  responses: QuizScoringResponse[];
  answerKeys: number[];
  negativeMarksPerWrong: number;
  timeTakenSeconds: number;
}): QuizComputedResult {
  const responseByPosition = new Map(input.responses.map((response) => [response.question_position, response]));
  const result: QuizComputedResult = {
    total_questions: input.questions.length,
    attempted: 0,
    correct: 0,
    incorrect: 0,
    unanswered: 0,
    total_marks: 0,
    marks_obtained: 0,
    negative_marks: 0,
    percentage: 0,
    accuracy: 0,
    time_taken_seconds: Math.max(0, Math.floor(input.timeTakenSeconds)),
    topic_performance: [],
    difficulty_performance: [],
  };
  const byTopic = new Map<string, { topic: string; total: number; correct: number; incorrect: number; unanswered: number }>();
  const byDifficulty = new Map<string, { difficulty: string; total: number; correct: number; incorrect: number; unanswered: number }>();

  input.questions.forEach((question, index) => {
    result.total_marks += question.marks;
    const response = responseByPosition.get(question.position);
    const topic = byTopic.get(question.topic) || { topic: question.topic, total: 0, correct: 0, incorrect: 0, unanswered: 0 };
    const difficulty = byDifficulty.get(question.difficulty) || { difficulty: question.difficulty, total: 0, correct: 0, incorrect: 0, unanswered: 0 };
    topic.total += 1;
    difficulty.total += 1;
    if (!response || response.selected_answer === null) {
      result.unanswered += 1;
      topic.unanswered += 1;
      difficulty.unanswered += 1;
    } else {
      result.attempted += 1;
      if (response.selected_answer === input.answerKeys[index]) {
        result.correct += 1;
        result.marks_obtained += question.marks;
        topic.correct += 1;
        difficulty.correct += 1;
      } else {
        result.incorrect += 1;
        result.negative_marks += input.negativeMarksPerWrong;
        result.marks_obtained -= input.negativeMarksPerWrong;
        topic.incorrect += 1;
        difficulty.incorrect += 1;
      }
    }
    byTopic.set(question.topic, topic);
    byDifficulty.set(question.difficulty, difficulty);
  });
  result.percentage = result.total_marks > 0
    ? Math.round(Math.max(0, Math.min(100, result.marks_obtained / result.total_marks * 100)) * 100) / 100 : 0;
  result.accuracy = result.attempted > 0 ? Math.round(result.correct / result.attempted * 10000) / 100 : 0;
  result.marks_obtained = Math.round(result.marks_obtained * 100) / 100;
  result.total_marks = Math.round(result.total_marks * 100) / 100;
  result.negative_marks = Math.round(result.negative_marks * 100) / 100;
  result.topic_performance = [...byTopic.values()];
  result.difficulty_performance = [...byDifficulty.values()];
  return result;
}
