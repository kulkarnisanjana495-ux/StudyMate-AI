import assert from 'node:assert/strict';
import { test } from 'vitest';
import { getTimetableDocumentSubjects, isExcludedTimetableSubject, partitionTimetableCards } from './timetableDocumentDisplay.js';

test('shows unique extracted subjects and codes for the individual document', () => {
  const firstTimetable = getTimetableDocumentSubjects([
    { subject: 'Algorithms', subject_code: 'BCSA201C' },
    { subject: 'Algorithms', subject_code: '' },
    { subject: '' },
    { subject: 'Examination Timetable' },
  ], [{ subject: 'Another timetable subject', subject_code: 'BCSA999C' }]);
  const secondTimetable = getTimetableDocumentSubjects([
    { subject: 'Database Systems', subject_code: 'BCSA302C' },
  ], []);

  assert.deepEqual(firstTimetable, [{ subject: 'Algorithms', subjectCode: 'BCSA201C' }]);
  assert.deepEqual(secondTimetable, [{ subject: 'Database Systems', subjectCode: 'BCSA302C' }]);
});

test('uses confirmed entries when extraction rows are empty and separates pending cleanup cards', () => {
  const subjects = getTimetableDocumentSubjects([], [
    { subject: 'Web Technologies', subjectCode: 'BCSA303C' },
    { subject: 'Web Technologies', subjectCode: '' },
  ]);
  const result = partitionTimetableCards([
    { id: 'one', deletionRequestedAt: null },
    { id: 'two', deletionRequestedAt: '2026-11-22T00:00:00Z' },
  ]);

  assert.deepEqual(subjects, [{ subject: 'Web Technologies', subjectCode: 'BCSA303C' }]);
  assert.deepEqual(result.uploaded.map((card) => card.id), ['one']);
  assert.deepEqual(result.pendingCleanup.map((card) => card.id), ['two']);
});

test('excludes Yoga, Sports, Physical Education and environmental studies subjects without broad false positives', () => {
  const excluded = [
    'Yoga', 'YOGA-III', 'Yoga & Sports', 'Sports-II', 'Physical Education',
    'Environmental Studies', 'EVS', 'Environmental Science',
  ];
  excluded.forEach((subject) => assert.equal(isExcludedTimetableSubject(subject), true, subject));
  ['Environmental Engineering', 'Transport Networks', 'Biology', 'Sportsmanship Law'].forEach((subject) => {
    assert.equal(isExcludedTimetableSubject(subject), false, subject);
  });
  assert.deepEqual(getTimetableDocumentSubjects([
    { subject: 'Yoga-III' },
    { subject: 'Sports' },
    { subject: 'Environmental Studies' },
    { subject: 'Computer Networks' },
    { subject: 'Environmental Engineering' },
  ], []), [
    { subject: 'Computer Networks', subjectCode: '' },
    { subject: 'Environmental Engineering', subjectCode: '' },
  ]);
});
