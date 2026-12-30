// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { clearDestination, rememberDestination, returnTo, validDestination } from './returnTo';

it('keeps separate tab destinations through the callback until access succeeds', () => {
  const path = '/modules/pdf-learning/study?document=123#page-4';
  const admin = '/live-quiz-arena/admin/quizzes/123/questions';
  rememberDestination('student', path);
  rememberDestination('admin', admin);
  expect(returnTo('student')).toBe(path);
  expect(returnTo('admin')).toBe(admin);
  expect(validDestination(admin, 'student')).toBe(false);
  expect(validDestination(path, 'admin')).toBe(false);
  clearDestination('student');
  clearDestination('admin');
  expect(returnTo('student')).toBe('/dashboard');
  expect(returnTo('admin')).toBe('/live-quiz-arena/admin');
});

it.each(['https://example.org', '//example.org', '/%2fhost', '/modules/../admin', '/login', '/profile#/pdf-share/token', '/dashboard\\evil'])('blocks %s', url => {
  expect(validDestination(url, 'student')).toBe(false);
  expect(validDestination(url, 'admin')).toBe(false);
});
