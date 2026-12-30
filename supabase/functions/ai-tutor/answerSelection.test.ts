import assert from 'node:assert/strict';
import test from 'node:test';
import { selectTutorAnswer } from './answerSelection.ts';

test('no PDF uses a non-empty normal answer', () => {
  assert.deepEqual(selectTutorAnswer(false, false, {
    answer: '  Normal answer.  ',
    general_knowledge_answer: 'Other answer.',
  }), {
    answer: 'Normal answer.',
    insufficientEvidence: false,
  });
});

test('no PDF uses general knowledge when the normal answer is empty', () => {
  assert.deepEqual(selectTutorAnswer(false, false, {
    answer: '  ',
    general_knowledge_answer: '  General-knowledge answer.  ',
    insufficient_evidence: true,
  }), {
    answer: 'General-knowledge answer.',
    insufficientEvidence: true,
  });
});

test('no PDF with both answer fields empty stays missing', () => {
  assert.deepEqual(selectTutorAnswer(false, false, {
    answer: '  ',
    general_knowledge_answer: '',
  }), {
    answer: '',
    insufficientEvidence: false,
  });
});

test('PDF with sufficient evidence uses its grounded answer', () => {
  assert.deepEqual(selectTutorAnswer(true, true, {
    answer: '  PDF-grounded answer.  ',
    general_knowledge_answer: 'Outside answer.',
    insufficient_evidence: false,
  }), {
    answer: 'PDF-grounded answer.',
    insufficientEvidence: false,
  });
});

test('PDF with insufficient evidence labels the general-knowledge fallback', () => {
  assert.deepEqual(selectTutorAnswer(true, false, {
    answer: '',
    general_knowledge_answer: '  Outside answer.  ',
    insufficient_evidence: true,
  }), {
    answer: 'The attached PDF does not provide enough evidence for a reliable answer.' +
      '\n\nGeneral knowledge (not from your PDF):\nOutside answer.',
    insufficientEvidence: true,
  });
});
