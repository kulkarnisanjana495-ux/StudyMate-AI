import assert from 'node:assert/strict';
import test from 'node:test';
import { isQuizDifficultyLocked } from './quizDifficulty.ts';

test('difficulty is selectable before a quiz starts', () => {
  assert.equal(isQuizDifficultyLocked('quiz', false, false), false);
});

test('difficulty locks while a quiz is generating or being attempted', () => {
  assert.equal(isQuizDifficultyLocked('quiz', false, true), true);
  assert.equal(isQuizDifficultyLocked('quiz', true, false), true);
});

test('difficulty unlocks when the submitted quiz is cleared to create another', () => {
  assert.equal(isQuizDifficultyLocked('quiz', false, false), false);
});

test('explanation mode remains unaffected when no quiz is open', () => {
  assert.equal(isQuizDifficultyLocked('explanation', false, true), false);
});

test('an open quiz retains its difficulty if the student switches modes', () => {
  assert.equal(isQuizDifficultyLocked('explanation', true, false), true);
});
