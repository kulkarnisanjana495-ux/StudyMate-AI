import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthRequestError } from './authService';
import { classifyAdminSecretRecoveryError } from './adminSecretRecoveryService';

test('identifies Supabase Auth email and request rate limits', () => {
  assert.equal(
    classifyAdminSecretRecoveryError(
      new AuthRequestError('Email rate limit exceeded', {
        code: 'over_email_send_rate_limit',
        status: 429,
      }),
    ).category,
    'rate-limit',
  );
  assert.equal(
    classifyAdminSecretRecoveryError({ message: 'Too many requests', status: 429 }).category,
    'rate-limit',
  );
});

test('identifies redirect configuration, network, and service errors', () => {
  assert.equal(
    classifyAdminSecretRecoveryError({
      message: 'Redirect URL is not allowed',
      code: 'redirect_to_not_allowed',
      status: 400,
    }).category,
    'redirect-configuration',
  );
  assert.equal(classifyAdminSecretRecoveryError(new TypeError('Failed to fetch')).category, 'network');
  assert.equal(
    classifyAdminSecretRecoveryError({ message: 'Auth service unavailable', status: 503 }).category,
    'service',
  );
});

test('returns a generic request error for unclassified failures', () => {
  const result = classifyAdminSecretRecoveryError({ message: 'Unexpected response', status: 400 });
  assert.equal(result.category, 'request');
  assert.doesNotMatch(result.message, /admin|registered|email address/i);
});
