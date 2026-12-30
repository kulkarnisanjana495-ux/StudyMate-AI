import { normalizeTutorAnswerFormatting } from '../../../src/services/aiTutor/answerFormatting.ts';

type GeneratedTutorAnswer = Record<string, unknown>;

export type SelectedTutorAnswer = {
  answer: string;
  insufficientEvidence: boolean;
};

export function selectTutorAnswer(
  hasPdf: boolean,
  hasEvidence: boolean,
  generated: GeneratedTutorAnswer,
): SelectedTutorAnswer {
  const insufficientEvidence = hasPdf
    ? !hasEvidence || generated.insufficient_evidence === true
    : generated.insufficient_evidence === true;
  const rawAnswer = typeof generated.answer === 'string' ? generated.answer.trim() : '';
  const generalAnswer = typeof generated.general_knowledge_answer === 'string'
    ? generated.general_knowledge_answer.trim()
    : '';

  if (hasPdf && insufficientEvidence) {
    return {
      answer: normalizeTutorAnswerFormatting(
        'The attached PDF does not provide enough evidence for a reliable answer.' +
          (generalAnswer ? '\n\nGeneral knowledge (not from your PDF):\n' + generalAnswer : ''),
      ),
      insufficientEvidence,
    };
  }

  return {
    answer: normalizeTutorAnswerFormatting(rawAnswer || (!hasPdf ? generalAnswer : '')),
    insufficientEvidence,
  };
}
