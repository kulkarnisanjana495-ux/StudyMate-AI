import type { TutorMode } from './aiTutorService';

export function isQuizDifficultyLocked(
  mode: TutorMode | null,
  hasStartedQuiz: boolean,
  generatingQuiz: boolean,
): boolean {
  return hasStartedQuiz || (mode === 'quiz' && generatingQuiz);
}
