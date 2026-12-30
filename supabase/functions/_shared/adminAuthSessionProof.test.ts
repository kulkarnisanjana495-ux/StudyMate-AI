import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ADMIN_AUTH_SESSION_PROOF_TTL_MS,
  isBoundAdminSessionClaims,
  isValidAdminProofCheckResult,
  isValidAdminProofExpiry,
  isValidAdminSessionId,
} from './adminAuthSecurity.ts';

const migration = readFileSync(new URL('../../migrations/20261209180000_admin_auth_session_proofs.sql', import.meta.url), 'utf8');
const handler = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');

test('verified session claims bind a valid session UUID to the Auth user ID', () => {
  const sessionId = '746c756e-2fc3-4e45-a7a1-983f129a5a6b';
  assert.equal(isValidAdminSessionId(sessionId), true);
  assert.equal(isBoundAdminSessionClaims({ sub: 'auth-user-a', session_id: sessionId }, 'auth-user-a'), true);
  assert.equal(isBoundAdminSessionClaims({ sub: 'auth-user-b', session_id: sessionId }, 'auth-user-a'), false);
  assert.equal(isBoundAdminSessionClaims({ sub: 'auth-user-a', session_id: 'browser-value' }, 'auth-user-a'), false);
  assert.match(handler, /admin\.auth\.getClaims\(token\)/);
  assert.match(handler, /verifiedSessionIdForUser\(request, admin, user\.id\)/);
});

test('proof issuance follows successful attempt validation and uses its exact matched credential', () => {
  const verification = handler.slice(handler.indexOf('async function verifySecret'), handler.indexOf('async function adminSecretRecoveryContext'));
  assert.ok(verification.indexOf('if (!attempt.processed || attempt.isLocked)') < verification.indexOf("admin.rpc('record_admin_secret_session_proof'"));
  assert.ok(verification.indexOf('if (!attempt.credentialValid)') < verification.indexOf("admin.rpc('record_admin_secret_session_proof'"));
  assert.match(verification, /p_credential_id:\s*matchedCredential\.id/);
  assert.match(verification, /p_candidate_hash:\s*matchedCredential\.secret_code_hash/);
  assert.match(migration, /credential\.id = p_credential_id[\s\S]*credential\.user_id = p_user_id[\s\S]*credential\.revoked_at IS NULL[\s\S]*FOR UPDATE/);
  assert.match(migration, /v_stored_hash IS DISTINCT FROM p_candidate_hash/);
});

test('proof expiry is short-lived and malformed or expired issuance responses fail closed', () => {
  const now = 1_900_000_000_000;
  const extension = readFileSync(new URL('../../migrations/20261212100000_extend_admin_secret_session_proof_ttl.sql', import.meta.url), 'utf8');
  assert.match(extension, /INTERVAL '2 hours'/);
  assert.equal(ADMIN_AUTH_SESSION_PROOF_TTL_MS, 2 * 60 * 60 * 1000);
  assert.equal(isValidAdminProofExpiry(new Date(now + 60_000).toISOString(), now), true);
  assert.equal(isValidAdminProofExpiry(new Date(now - 1).toISOString(), now), false);
  assert.equal(isValidAdminProofExpiry('not-a-date', now), false);
  assert.equal(isValidAdminProofExpiry(new Date(now + ADMIN_AUTH_SESSION_PROOF_TTL_MS + 60_000).toISOString(), now), false);
  assert.match(handler, /if \(proofError \|\| !isValidAdminProofExpiry\(proofExpiry\)\)/);
});

test('proof validation requires an exact successful RPC result for the same user and session', () => {
  assert.equal(isValidAdminProofCheckResult(true, null), true);
  assert.equal(isValidAdminProofCheckResult(false, null), false);
  assert.equal(isValidAdminProofCheckResult(true, new Error('rpc failed')), false);
  assert.equal(isValidAdminProofCheckResult({ valid: true }, null), false);
  assert.match(handler, /admin\.rpc\('has_valid_admin_secret_session_proof'/);
  assert.match(handler, /if \(!isValidAdminProofCheckResult\(proofValid, proofError\)\)/);
  assert.match(migration, /proof\.session_id = p_session_id[\s\S]*proof\.user_id = p_user_id[\s\S]*proof\.revoked_at IS NULL[\s\S]*proof\.expires_at > v_now/);
});

test('logout or recovery invalidates proof by checking the live Auth session and revoking stored proofs', () => {
  assert.match(migration, /FROM auth\.sessions AS session[\s\S]*session\.id = p_session_id[\s\S]*session\.user_id = p_user_id/);
  assert.equal((migration.match(/UPDATE public\.admin_auth_session_proofs AS proof/g) || []).length, 2);
});

test('both recovery RPC contracts and their integer row counts are preserved', () => {
  assert.match(migration, /FUNCTION public\.reset_admin_secret_key_from_auth_recovery\([\s\S]*?p_user_id UUID,[\s\S]*?p_recovery_sent_at TIMESTAMPTZ,[\s\S]*?p_secret_code_hash TEXT,[\s\S]*?p_secret_code_salt TEXT[\s\S]*?\)\s*RETURNS INTEGER/);
  assert.match(migration, /FUNCTION public\.reset_admin_account_secret_from_auth_recovery\([\s\S]*?p_user_id UUID,[\s\S]*?p_recovery_sent_at TIMESTAMPTZ,[\s\S]*?p_secret_code_hash TEXT,[\s\S]*?p_secret_code_salt TEXT[\s\S]*?\)\s*RETURNS INTEGER/);
  const legacyRecovery = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_secret_key_from_auth_recovery'), migration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'));
  assert.match(legacyRecovery, /GET DIAGNOSTICS v_updated_rows = ROW_COUNT;[\s\S]*UPDATE public\.admin_auth_session_proofs[\s\S]*RETURN v_updated_rows;/);
  const accountRecovery = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'));
  assert.match(accountRecovery, /GET DIAGNOSTICS v_updated_rows = ROW_COUNT;[\s\S]*UPDATE public\.admin_auth_session_proofs[\s\S]*RETURN v_updated_rows;/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.reset_admin_secret_key_from_auth_recovery\([\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.reset_admin_secret_key_from_auth_recovery\([\s\S]*?TO service_role/);
});

test('proof RPCs and proof table are unavailable to browser roles', () => {
  assert.match(migration, /REVOKE ALL ON public\.admin_auth_session_proofs\s+FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.record_admin_secret_session_proof\([\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.has_valid_admin_secret_session_proof\([\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /TO service_role/);
  assert.equal((migration.match(/SECURITY DEFINER/g) || []).length, 4);
  assert.equal((migration.match(/SET search_path = ''/g) || []).length, 4);
});

test('existing account-level lockout remains before proof issuance', () => {
  const verification = handler.slice(handler.indexOf('async function verifySecret'), handler.indexOf('async function adminSecretRecoveryContext'));
  assert.match(verification, /recordAdminSecretAttempt\(admin, user\.id, matchedCredential\)/);
  assert.match(verification, /if \(!attempt\.processed \|\| attempt\.isLocked\)/);
  assert.match(verification, /if \(!attempt\.credentialValid\)/);
  assert.ok(verification.indexOf('if (!attempt.credentialValid)') < verification.indexOf("admin.rpc('record_admin_secret_session_proof'"));
  assert.match(handler, /p_max_attempts: ADMIN_MAX_FAILED_ATTEMPTS/);
  assert.match(handler, /p_lockout_minutes: ADMIN_LOCKOUT_MINUTES/);
});
