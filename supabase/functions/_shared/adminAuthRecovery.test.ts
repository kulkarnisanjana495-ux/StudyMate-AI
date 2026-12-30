import assert from 'node:assert/strict';
import test from 'node:test';
import { isSupabaseRecoverySession } from './adminAuthRecovery.ts';

const recoverySentAt = '2026-12-08T12:00:00.000Z';
const recoverySentAtSeconds = Date.parse(recoverySentAt) / 1000;

test('requires a recovery-specific AMR and a session issued after the request', () => {
  assert.equal(
    isSupabaseRecoverySession(
      { iat: recoverySentAtSeconds + 1, amr: [{ method: 'password', timestamp: recoverySentAtSeconds + 1 }] },
      recoverySentAt,
    ),
    false,
  );
  assert.equal(
    isSupabaseRecoverySession(
      { iat: recoverySentAtSeconds + 2, amr: [{ method: 'otp', timestamp: recoverySentAtSeconds - 1 }] },
      recoverySentAt,
    ),
    false,
  );
});

test('accepts timestamped Supabase recovery and OTP sessions issued after the latest email request', () => {
  assert.equal(
    isSupabaseRecoverySession(
      { iat: recoverySentAtSeconds + 2, amr: [{ method: 'recovery', timestamp: recoverySentAtSeconds + 1 }] },
      recoverySentAt,
    ),
    true,
  );
});

test('rejects missing recovery timestamps and malformed claims', () => {
  assert.equal(isSupabaseRecoverySession({ iat: recoverySentAtSeconds + 1, amr: ['otp'] }, null), false);
  assert.equal(isSupabaseRecoverySession({ amr: ['otp'] }, recoverySentAt), false);
  assert.equal(isSupabaseRecoverySession({ iat: recoverySentAtSeconds + 1, amr: 'otp' }, recoverySentAt), false);
  assert.equal(
    isSupabaseRecoverySession(
      { iat: recoverySentAtSeconds + 2, amr: ['otp'] },
      recoverySentAt,
    ),
    false,
  );
  assert.equal(
    isSupabaseRecoverySession(
      { iat: recoverySentAtSeconds + 1, amr: [{ method: 'recovery' }] },
      recoverySentAt,
    ),
    false,
  );
});
