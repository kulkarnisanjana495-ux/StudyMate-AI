import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoSubmitQuizMock } from './quizMockSecurity.ts';

test('enforces the configured limit on the first count at or beyond the threshold', () => {
  assert.equal(shouldAutoSubmitQuizMock(1, 3), false);
  assert.equal(shouldAutoSubmitQuizMock(2, 3), false);
  assert.equal(shouldAutoSubmitQuizMock(3, 3), true);
  assert.equal(shouldAutoSubmitQuizMock(4, 3), true);
});
