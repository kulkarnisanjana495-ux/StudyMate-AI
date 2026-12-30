import assert from 'node:assert/strict';
import { test } from 'vitest';
import { extractTimetableRowsFromText } from './timetableRowParser.js';

test('extracts multiple timetable entries from Word table cells and shared slot headers', () => {
  const text = [
    '=== PARAGRAPH ===',
    'Computer Science and Engineering',
    '=== TABLE ===',
    'Date / Time | 10:30 AM - 12:00 PM | 2:30 PM - 4:00 PM',
    '14-12-2026 | Finite Automata & Formal Languages (BCSA501C) | Open Elective Course-I',
    '15-12-2026 | Web Technologies (BCSA503C) | Quantitative Aptitude and Professional Skills (BUHS522C)',
  ].join('\n');

  assert.deepEqual(extractTimetableRowsFromText(text), [
    {
      subject: 'Finite Automata & Formal Languages',
      subjectCode: 'BCSA501C',
      date: '2026-12-14',
      examTime: '10:30 AM - 12:00 PM',
      confidence: { subject: 0.9, date: 0.95 },
    },
    {
      subject: 'Open Elective Course-I',
      subjectCode: '',
      date: '2026-12-14',
      examTime: '2:30 PM - 4:00 PM',
      confidence: { subject: 0.9, date: 0.95 },
    },
    {
      subject: 'Web Technologies',
      subjectCode: 'BCSA503C',
      date: '2026-12-15',
      examTime: '10:30 AM - 12:00 PM',
      confidence: { subject: 0.9, date: 0.95 },
    },
    {
      subject: 'Quantitative Aptitude and Professional Skills',
      subjectCode: 'BUHS522C',
      date: '2026-12-15',
      examTime: '2:30 PM - 4:00 PM',
      confidence: { subject: 0.9, date: 0.95 },
    },
  ]);
});

test('retains exam timing without inventing missing dates', () => {
  const rows = extractTimetableRowsFromText([
    '=== TABLE ===',
    'Subject | Exam Date | Start Time | End Time',
    'Finite Automata & Formal Languages | 14-12-2026 | 10:30 AM | 12:00 PM',
    'Open Elective Course-I | | |',
  ].join('\n'));

  assert.equal(rows.length, 1);
  assert.deepEqual({ subject: rows[0].subject, date: rows[0].date }, {
    subject: 'Finite Automata & Formal Languages',
    date: '2026-12-14',
  });
  assert.equal('startTime' in rows[0], false);
  assert.equal('endTime' in rows[0], false);
  assert.equal('time' in rows[0], false);
  assert.equal(rows[0].examTime, '10:30 AM - 12:00 PM');
  assert.equal('branch' in rows[0], false);
});

test('accepts only a subject and exam date as examination details', () => {
  const [row] = extractTimetableRowsFromText([
    '=== TABLE ===',
    'Subject | Exam Date',
    'Finite Automata & Formal Languages | 14-12-2026',
  ].join('\n'));

  assert.equal(row.subject, 'Finite Automata & Formal Languages');
  assert.equal(row.date, '2026-12-14');
  assert.deepEqual(Object.keys(row).sort(), ['confidence', 'date', 'subject', 'subjectCode'].sort());
  assert.equal(row.validationIssues, undefined);
});

test('retains exam timing metadata and ignores department columns while retaining subject and date', () => {
  const [row] = extractTimetableRowsFromText([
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
});

test('extracts subject and date while ignoring time cells without headers', () => {
  const [row] = extractTimetableRowsFromText(
    '14-12-2026 | 10:30 AM | 12:00 PM | Finite Automata & Formal Languages (BCSA501C)',
  );
  assert.deepEqual({ subject: row.subject, date: row.date }, {
    subject: 'Finite Automata & Formal Languages',
    date: '2026-12-14',
  });
});

test('merges duplicate OCR and embedded-text rows for the same subject and date', () => {
  const rows = extractTimetableRowsFromText([
    '14-12-2026 | 10:30 AM - 12:00 PM | Finite Automata & Formal Languages',
    '14-12-2026 | 10:30 AM - 12:00 PM | Finite Automata & Formal Languages (BCSA501C)',
  ].join('\n'));

  assert.equal(rows.length, 1);
  assert.equal(rows[0].subjectCode, 'BCSA501C');
  assert.equal('time' in rows[0], false);
});

test('extracts subject/date when PDF headers associate subjects with timed slots', () => {
  const rows = extractTimetableRowsFromText([
    'Date | 10:30 AM - 12:00 PM | 2:30 PM - 4:00 PM',
    '14-12-2026 | Finite Automata & Formal Languages (BCSA501C) | Open Elective Course-I',
  ].join('\n'));

  assert.deepEqual(rows.map(({ subject, date }) => ({ subject, date })), [
    { subject: 'Finite Automata & Formal Languages', date: '2026-12-14' },
    { subject: 'Open Elective Course-I', date: '2026-12-14' },
  ]);
});

test('carries a date only through an explicitly empty date cell in the same table column', () => {
  const rows = extractTimetableRowsFromText([
    '=== TABLE ===',
    'Exam Date | Subject | Start Time | End Time',
    '2026-12-14 | Mathematics | 10:00 | 11:00',
    ' | Physics | 13:00 | 14:00',
  ].join('\n'));

  assert.deepEqual(rows.map(({ subject, date }) => ({ subject, date })), [
    { subject: 'Mathematics', date: '2026-12-14' },
    { subject: 'Physics', date: '2026-12-14' },
  ]);
});

test('keeps incomplete structured rows for student correction instead of discarding them', () => {
  const [row] = extractTimetableRowsFromText([
    '=== TABLE ===',
    'Subject | Exam Date | Start Time | End Time',
    'Signals and Systems | | 10:00 | 11:30',
  ].join('\n'));

  assert.equal(row.subject, 'Signals and Systems');
  assert.equal(row.date, '');
  assert.deepEqual(row.validationIssues, ['missing_or_invalid_exam_date']);
  assert.equal(row.confidence.date, 0);
});

test('returns a structured row with a missing subject so the student can correct or remove it', () => {
  const [row] = extractTimetableRowsFromText([
    '=== TABLE ===',
    'Exam Date | Subject | Start Time | End Time',
    '2026-12-14 | | 10:00 | 11:00',
  ].join('\n'));

  assert.equal(row.subject, '');
  assert.equal(row.date, '2026-12-14');
  assert.deepEqual(row.validationIssues, ['missing_subject']);
  assert.equal(row.confidence.subject, 0);
});

test('supports ordinal and month-first date formats while ignoring Unicode-separated times', () => {
  const rows = extractTimetableRowsFromText([
    '=== TABLE ===',
    '14th December, 2026 | 10:30 AM \u2013 12:00 PM | Networks',
    'December 15, 2026 | 10:30\u201312:00 | Databases',
  ].join('\n'));

  assert.deepEqual(rows.map(({ subject, date }) => ({ subject, date })), [
    { subject: 'Networks', date: '2026-12-14' },
    { subject: 'Databases', date: '2026-12-15' },
  ]);
});

test('treats the same subject and date as one examination regardless of time', () => {
  const rows = extractTimetableRowsFromText([
    '14-12-2026 | 10:00 AM - 11:00 AM | Mathematics (MATH101)',
    '14-12-2026 | 2:00 PM - 3:00 PM | Mathematics (MATH101)',
  ].join('\n'));

  assert.equal(rows.length, 1);
});
