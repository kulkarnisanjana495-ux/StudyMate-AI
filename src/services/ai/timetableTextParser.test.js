import assert from 'node:assert/strict';
import { test } from 'vitest';
import { parseTimetableText } from './timetableTextParser.js';

test('parses examination subject/date without emitting time or department details', () => {
  const [row] = parseTimetableText([
    '=== TABLE ===',
    'Exam Date | Subject | Exam Time | Department',
    '2026-12-14 | Computer Networks | 10:30 AM - 12:00 PM | Computer Science',
  ].join('\n'));

  assert.deepEqual({ subject: row.subject, date: row.date }, {
    subject: 'Computer Networks',
    date: '2026-12-14',
  });
  assert.equal('time' in row, false);
  assert.equal('branch' in row, false);
  assert.equal('department' in row, false);
});
