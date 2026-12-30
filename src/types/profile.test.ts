import assert from 'node:assert/strict';
import test from 'node:test';
import { isProfileComplete, isValidProfileUserId } from './profile.ts';
import {
  YEAR_OPTIONS,
  getSemestersForYear,
  isSemesterValidForYear,
  normalizeSemester,
} from '../constants/academic.ts';

test('public profile routes accept UUID user IDs', () => {
  assert.equal(isValidProfileUserId('123e4567-e89b-12d3-a456-426614174000'), true);
  assert.equal(isValidProfileUserId('ABCDEFAB-CDEF-ABCD-EFAB-CDEFABCDEFAB'), true);
});

test('public profile routes reject malformed IDs', () => {
  assert.equal(isValidProfileUserId(''), false);
  assert.equal(isValidProfileUserId('not-a-user-id'), false);
  assert.equal(isValidProfileUserId('123e4567e89b12d3a456426614174000'), false);
});

test('isProfileComplete enforces all mandatory student academic credentials', () => {
  // Missing or undefined profile
  assert.equal(isProfileComplete(null), false);
  assert.equal(isProfileComplete(undefined), false);

  // Missing or whitespace name
  assert.equal(isProfileComplete({ name: '', college_name: 'BEC', year_of_study: '1st Year (Engineering)', semester: 'Semester 1' }), false);
  assert.equal(isProfileComplete({ name: '   ', college_name: 'BEC', year_of_study: '1st Year (Engineering)', semester: 'Semester 1' }), false);

  // Missing college (both college_name and college_id null/empty)
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: null, college_id: null, year_of_study: '1st Year (Engineering)', semester: 'Semester 1' }), false);
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: '  ', college_id: '', year_of_study: '1st Year (Engineering)', semester: 'Semester 1' }), false);

  // Missing year of study
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: 'BEC', year_of_study: null, semester: 'Semester 1' }), false);
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: 'BEC', year_of_study: '  ', semester: 'Semester 1' }), false);

  // Missing semester
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: 'BEC', year_of_study: '1st Year (Engineering)', semester: null }), false);
  assert.equal(isProfileComplete({ name: 'Rahul Sharma', college_name: 'BEC', year_of_study: '1st Year (Engineering)', semester: '' }), false);

  // Complete with college_name
  assert.equal(isProfileComplete({
    name: 'Rahul Sharma',
    college_name: 'Basaveshwar Engineering College',
    year_of_study: '1st Year (Engineering)',
    semester: 'Semester 1',
  }), true);

  // Complete with college_id
  assert.equal(isProfileComplete({
    name: 'Priya Patel',
    college_id: 'COL-001',
    college_name: null,
    year_of_study: '3rd Year (Engineering)',
    semester: 'Semester 5',
  }), true);

  // Avatar URL is optional - complete whether avatar is null, empty, or present
  assert.equal(isProfileComplete({
    name: 'Rahul Sharma',
    college_name: 'BEC',
    year_of_study: '2nd Year (Engineering)',
    semester: 'Semester 3',
    avatar_url: null,
  }), true);
  assert.equal(isProfileComplete({
    name: 'Rahul Sharma',
    college_name: 'BEC',
    year_of_study: '2nd Year (Engineering)',
    semester: 'Semester 3',
    avatar_url: 'user123/profile.jpg',
  }), true);
});

test('academic year options and dynamic semester mappings match engineering cohorts', () => {
  assert.deepEqual(YEAR_OPTIONS, [
    '1st Year (Engineering)',
    '2nd Year (Engineering)',
    '3rd Year (Engineering)',
    '4th Year (Engineering)',
  ]);

  // Dynamic semester options by year
  assert.deepEqual(getSemestersForYear('1st Year (Engineering)'), ['Semester 1', 'Semester 2']);
  assert.deepEqual(getSemestersForYear('2nd Year (Engineering)'), ['Semester 3', 'Semester 4']);
  assert.deepEqual(getSemestersForYear('3rd Year (Engineering)'), ['Semester 5', 'Semester 6']);
  assert.deepEqual(getSemestersForYear('4th Year (Engineering)'), ['Semester 7', 'Semester 8']);

  // Empty year returns empty list
  assert.deepEqual(getSemestersForYear(''), []);
  assert.deepEqual(getSemestersForYear(null), []);

  // Semester validity for selected year
  assert.equal(isSemesterValidForYear('1st Year (Engineering)', 'Semester 1'), true);
  assert.equal(isSemesterValidForYear('1st Year (Engineering)', 'Semester 2'), true);
  assert.equal(isSemesterValidForYear('1st Year (Engineering)', 'Semester 3'), false);
  assert.equal(isSemesterValidForYear('4th Year (Engineering)', 'Semester 8'), true);
  assert.equal(isSemesterValidForYear('4th Year (Engineering)', 'Semester 1'), false);
});
