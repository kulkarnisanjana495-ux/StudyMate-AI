import assert from 'node:assert/strict';
import test from 'node:test';
import { canAccessAdminAccount } from './adminAccountAuthorization.ts';

test('a verified registered admin can authenticate without any college membership input', () => {
  assert.equal(canAccessAdminAccount({
    emailVerified: true,
    isStudent: false,
    hasAdminAccountRecord: true,
  }), true);
});

test('an unverified account cannot authenticate as an admin', () => {
  assert.equal(canAccessAdminAccount({
    emailVerified: false,
    isStudent: false,
    hasAdminAccountRecord: true,
  }), false);
});

test('student accounts cannot authenticate as admins even if a record is present', () => {
  assert.equal(canAccessAdminAccount({
    emailVerified: true,
    isStudent: true,
    hasAdminAccountRecord: true,
  }), false);
});

test('an authenticated account without an admin registration record is rejected', () => {
  assert.equal(canAccessAdminAccount({
    emailVerified: true,
    isStudent: false,
    hasAdminAccountRecord: false,
  }), false);
});
