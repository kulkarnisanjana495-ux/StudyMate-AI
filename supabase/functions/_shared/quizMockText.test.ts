import assert from 'node:assert/strict';
import test from 'node:test';
import { repairQuizMockMojibake } from './quizMockText.ts';

test('repairs legacy en/em dash and curly quote mojibake', () => {
  assert.equal(repairQuizMockMojibake('Data Structure \u00e2\u20ac\u201c Searching'), 'Data Structure \u2013 Searching');
  assert.equal(repairQuizMockMojibake('Data Structure \u00e2\u20ac\u201d Searching'), 'Data Structure \u2014 Searching');
  assert.equal(repairQuizMockMojibake('\u00e2\u20ac\u2122quoted\u00e2\u20ac\u0153'), '\u2019quoted\u201c');
});

test('repairs two-byte accented and degree symbols while preserving correct UTF-8', () => {
  assert.equal(repairQuizMockMojibake('Caf\u00c3\u00a9 at 25\u00c2\u00b0C'), 'Caf\u00e9 at 25\u00b0C');
  assert.equal(repairQuizMockMojibake('Caf\u00e9 \u2013 25\u00b0C \u2014 ready'), 'Caf\u00e9 \u2013 25\u00b0C \u2014 ready');
  assert.equal(repairQuizMockMojibake('Student\u2019s \u00e2\u20ac\u0153test\u00e2\u20ac\u009d \u00e2\u20ac\u201c 25\u00c2\u00b0C'), 'Student\u2019s \u201ctest\u201d \u2013 25\u00b0C');
});
