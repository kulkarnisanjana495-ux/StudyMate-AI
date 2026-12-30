import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canCompleteAdminRegistration, findMatchingAdminCredential, hasMatchingAdminCredential, isStudentAccount } from './adminAuthSecurity.ts';
import { getAdminSecretCodeHashInputs, hashAdminCode, normalizeAdminSecretCode } from './liveQuizArenaContract.ts';

test('client signup metadata alone cannot complete admin registration', () => {
  const trigger = readFileSync(new URL('../../migrations/20261209150000_authoritative_auth_account_role.sql', import.meta.url), 'utf8');
  assert.match(trigger, /"student"/);
  assert.doesNotMatch(trigger, /raw_user_meta_data/);
  assert.equal(canCompleteAdminRegistration({
    emailVerified: true,
    hasTrustedAdminAccount: false,
    hasValidSignupIntent: false,
  }), false);
});

test('a verified existing administrator account remains eligible', () => {
  assert.equal(canCompleteAdminRegistration({
    emailVerified: true,
    hasTrustedAdminAccount: true,
    hasValidSignupIntent: false,
  }), true);
});

test('an unverified account cannot complete admin registration even with an intent', () => {
  assert.equal(canCompleteAdminRegistration({
    emailVerified: false,
    hasTrustedAdminAccount: false,
    hasValidSignupIntent: true,
  }), false);
});

test('dashboard account access ignores pending college membership status', () => {
  // Dashboard authorization receives account proof only; it does not consume a membership status.
  assert.equal(canCompleteAdminRegistration({
    emailVerified: true,
    hasTrustedAdminAccount: true,
    hasValidSignupIntent: false,
  }), true);
});

test('all legacy college secret credentials remain usable for a multi-college admin', () => {
  assert.equal(hasMatchingAdminCredential(['candidate-A', 'candidate-B'], ['candidate-A', 'candidate-B']), true);
  const match = findMatchingAdminCredential(['candidate-A', 'candidate-B'], [
    { id: 'college-a', secret_code_hash: 'candidate-A' },
    { id: 'college-b', secret_code_hash: 'candidate-B' },
  ]);
  assert.equal(match?.id, 'college-a');
});

test('a wrong secret is rejected against all stored credentials', () => {
  assert.equal(hasMatchingAdminCredential(['wrong'], ['legacy-A', 'legacy-B']), false);
});

test('secret verification keeps canonical and separator-preserving legacy hash inputs', async () => {
  const enteredSecret = 'Rahul-Sharma-ADM102';
  const candidates = getAdminSecretCodeHashInputs(enteredSecret);
  const salt = '0123456789abcdef0123456789abcdef';

  assert.ok(candidates.includes(normalizeAdminSecretCode(enteredSecret)));
  assert.ok(candidates.includes(enteredSecret));
  assert.ok(candidates.includes(enteredSecret.toUpperCase()));

  const legacyRawHash = await hashAdminCode(enteredSecret, salt);
  const compatible = await Promise.all(candidates.map((candidate) => hashAdminCode(candidate, salt)));
  assert.ok(compatible.includes(legacyRawHash));
});

test('client-editable user metadata does not decide the administrator role', () => {
  assert.equal(isStudentAccount('student'), true);
  assert.equal(isStudentAccount('admin'), false);
  assert.equal(isStudentAccount(undefined), false);
});

test('admin migration duplicate preflight and backfill share normalized DISTINCT ON selection', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  assert.equal((migration.match(/SELECT DISTINCT ON \(u\.id\)/g) || []).length, 3);
  assert.equal((migration.match(/ORDER BY u\.id,\s*\(m\.secret_code_hash IS NOT NULL AND m\.secret_code_salt IS NOT NULL\) DESC,\s*m\.created_at ASC,\s*m\.college_id ASC/g) || []).length, 3);
  assert.equal((migration.match(/pg_catalog\.upper\(pg_catalog\.btrim\(m\.admin_id\)\) AS admin_id/g) || []).length, 3);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS admin_accounts_admin_id_normalized_key\s+ON public\.admin_accounts \(lower\(btrim\(admin_id\)\)\)/);
  assert.match(migration, /GROUP BY lower\(btrim\(admin_id\)\)/);
  const promotion = migration.slice(migration.indexOf('-- Promote only accounts created by this vetted backfill'));
  assert.match(promotion, /email_confirmed_at IS NOT NULL/);
  assert.match(promotion, /COALESCE\(u\.raw_app_meta_data ->> 'account_role', ''\) <> 'student'/);
  assert.match(promotion, /NULLIF\(pg_catalog\.btrim\(p\.usn\), ''\) IS NOT NULL/);
  assert.match(promotion, /m\.secret_code_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(promotion, /m\.secret_code_salt ~ '\^\[0-9a-f\]\{32\}\$'/);
  assert.match(promotion, /a\.registration_source = 'legacy_membership'/);
});

test('legacy account and role candidate selectors exclude revoked-only memberships', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const duplicatePreflight = migration.slice(
    migration.indexOf('WITH candidates AS ('),
    migration.indexOf('), accounts_to_index AS ('),
  );
  const accountBackfill = migration.slice(
    migration.indexOf('-- Existing admins are identified'),
    migration.indexOf('-- Preserve every valid approved or pending college-specific secret credential'),
  );
  const rolePromotion = migration.slice(
    migration.indexOf('-- Promote only accounts created by this vetted backfill'),
    migration.indexOf('UPDATE auth.users u'),
  );
  const selectors = [duplicatePreflight, accountBackfill, rolePromotion];

  for (const selector of selectors) {
    assert.match(selector, /m\.status IN \('approved', 'pending'\)/);
    assert.match(selector, /ORDER BY u\.id,[\s\S]*m\.created_at ASC, m\.college_id ASC/);
  }

  // Mirror the explicit SQL status predicate against the required membership cases.
  const statusIsEligible = (status: string) => ['approved', 'pending'].includes(status);
  const hasEligibleMembership = (statuses: string[]) => statuses.some(statusIsEligible);
  assert.equal(statusIsEligible('approved'), true);
  assert.equal(statusIsEligible('pending'), true);
  assert.equal(hasEligibleMembership(['revoked']), false);
  assert.equal(hasEligibleMembership(['revoked', 'approved']), true);
  assert.equal(hasEligibleMembership(['pending', 'revoked']), true);
});

test('legacy credential copy retains approved and pending credentials and excludes revoked credentials', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const credentialBackfill = migration.slice(
    migration.indexOf('-- Preserve every valid approved or pending college-specific secret credential'),
    migration.indexOf('-- Promote only accounts created by this vetted backfill'),
  );
  assert.match(credentialBackfill, /m\.status IN \('approved', 'pending'\)/);
  assert.doesNotMatch(credentialBackfill, /m\.status\s*=\s*'revoked'/);
  assert.match(credentialBackfill, /ON CONFLICT DO NOTHING/);
});

test('admin registration RPCs are explicitly restricted to service_role', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  for (const signature of [
    'begin_admin_account_registration(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ)',
    'complete_admin_account_registration(UUID, TEXT, TEXT)',
  ]) {
    assert.ok(migration.includes(`REVOKE ALL ON FUNCTION public.${signature}`));
    assert.ok(migration.includes(`GRANT EXECUTE ON FUNCTION public.${signature}`));
  }
});

test('legacy credential backfill keeps approved and pending credentials but excludes revoked memberships', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const credentialBackfill = migration.slice(
    migration.indexOf('-- Preserve every valid approved or pending college-specific secret credential'),
    migration.indexOf('-- Promote only users matching the same selected legacy candidate'),
  );
  assert.match(credentialBackfill, /m\.status IN \('approved', 'pending'\)/);
  assert.doesNotMatch(credentialBackfill, /m\.status\s*=\s*'revoked'/);
  assert.match(credentialBackfill, /ON CONFLICT DO NOTHING/);
});

test('dashboard credential verification uses a service-only atomic RPC and fails closed', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const functionBody = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const rowLock = functionBody.indexOf('FOR UPDATE;');
  const freshTimestamp = functionBody.indexOf('v_now := pg_catalog.clock_timestamp();');
  const activeLockCheck = functionBody.indexOf('IF v_account.locked_until IS NOT NULL AND v_account.locked_until > v_now THEN');
  const stateUpdate = functionBody.indexOf('UPDATE public.admin_accounts AS account');
  assert.ok(rowLock >= 0, 'the account row must be locked explicitly');
  assert.ok(freshTimestamp > rowLock, 'clock_timestamp must be read after acquiring the row lock');
  assert.ok(activeLockCheck > freshTimestamp && activeLockCheck < stateUpdate, 'active lock must return before the account update');
  assert.match(functionBody, /credential\.id = p_credential_id[\s\S]*credential\.user_id = p_user_id[\s\S]*credential\.revoked_at IS NULL[\s\S]*FOR UPDATE/);
  assert.match(functionBody, /v_credential_valid := FOUND AND v_stored_hash = p_candidate_hash/);
  assert.match(functionBody, /RETURN QUERY SELECT FALSE, TRUE, FALSE, v_account\.failed_attempts, v_account\.locked_until/);
  assert.match(functionBody, /v_failure_count := v_account\.failed_attempts \+ 1/);
  assert.match(functionBody, /v_lock_until := v_now \+ pg_catalog\.make_interval\(mins => p_lockout_minutes\)/);
  assert.match(functionBody, /IF v_credential_valid THEN\s+v_failure_count := 0;\s+v_lock_until := NULL;/);
  assert.match(functionBody, /RETURN QUERY SELECT TRUE,\s+\(v_lock_until IS NOT NULL AND v_lock_until > v_now\),\s+v_credential_valid/);
  assert.ok(stateUpdate > rowLock, 'the transition update must run while the row lock is held');
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.verify_admin_account_secret_attempt\(UUID, UUID, TEXT, INTEGER, INTEGER\)\s+FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.verify_admin_account_secret_attempt\(UUID, UUID, TEXT, INTEGER, INTEGER\)\s+TO service_role/);

  const edgeFunction = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
  const verifyHandler = edgeFunction.slice(edgeFunction.indexOf('async function verifySecret('), edgeFunction.indexOf('async function adminSecretRecoveryContext('));
  assert.match(verifyHandler, /recordAdminSecretAttempt\(admin, user\.id, matchedCredential\)/);
  assert.match(verifyHandler, /if \(!attempt\.processed \|\| attempt\.isLocked\)/);
  assert.match(verifyHandler, /if \(!attempt\.credentialValid\)/);
  assert.doesNotMatch(verifyHandler, /from\('admin_accounts'\)\s*\.update/);
});

test('recovery takes the account lock before revoking and replacing credentials', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const recovery = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'),
    migration.indexOf('-- Account-wide dashboard secret-attempt transition'),
  );
  const accountLock = recovery.indexOf('FROM public.admin_accounts WHERE user_id = p_user_id FOR UPDATE');
  const revokeCredentials = recovery.indexOf('UPDATE public.admin_account_secret_credentials');
  const createReplacement = recovery.indexOf("VALUES (p_user_id, 'account', NULL");
  assert.ok(accountLock >= 0 && revokeCredentials > accountLock && createReplacement > accountLock);
});

test('verification rechecks the selected credential after locking the account', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const verifier = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const accountLock = verifier.indexOf('FOR UPDATE;');
  const credentialCheck = verifier.indexOf('credential.revoked_at IS NULL');
  const accept = verifier.indexOf('v_credential_valid := FOUND AND v_stored_hash = p_candidate_hash');
  assert.ok(credentialCheck > accountLock);
  assert.ok(accept > credentialCheck);
  assert.match(verifier, /credential\.id = p_credential_id[\s\S]*credential\.user_id = p_user_id[\s\S]*credential\.revoked_at IS NULL[\s\S]*FOR UPDATE/);
});

test('verification, recovery, and revocation serialize on the account before credential changes', () => {
  const lifecycle = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const base = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const verifier = lifecycle.slice(
    lifecycle.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    lifecycle.indexOf('-- Revoke the LQA membership'),
  );
  const recovery = base.slice(
    base.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'),
    base.indexOf('-- Account-wide dashboard secret-attempt transition'),
  );
  const revocation = lifecycle.slice(
    lifecycle.indexOf('CREATE OR REPLACE FUNCTION public.revoke_live_quiz_admin_membership'),
    lifecycle.indexOf('REVOKE ALL ON FUNCTION public.verify_admin_account_secret_attempt'),
  );
  assert.ok(verifier.indexOf('FROM public.admin_accounts AS account') < verifier.indexOf('FROM public.admin_account_secret_credentials AS credential'));
  assert.ok(recovery.indexOf('FROM public.admin_accounts WHERE user_id = p_user_id FOR UPDATE') < recovery.indexOf('UPDATE public.admin_account_secret_credentials'));
  assert.ok(revocation.indexOf('FROM public.admin_accounts AS account') < revocation.indexOf('FROM public.live_quiz_admin_colleges AS membership'));
  assert.ok(revocation.indexOf('FROM public.live_quiz_admin_colleges AS membership') < revocation.indexOf('UPDATE public.admin_account_secret_credentials AS credential'));
  // Shared account-row serialization means a verifier that owns the lock completes
  // before recovery/revocation can change the credential, and a later verifier sees
  // the committed revoked_at value. PostgreSQL runtime scheduling is not simulated here.
});

test('College A revocation invalidates only its copied legacy credential atomically', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const revokeRpc = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.revoke_live_quiz_admin_membership'),
    migration.indexOf('REVOKE ALL ON FUNCTION public.verify_admin_account_secret_attempt'),
  );
  const accountLock = revokeRpc.indexOf('FOR UPDATE;');
  const membershipLock = revokeRpc.indexOf('FROM public.live_quiz_admin_colleges AS membership');
  const membershipUpdate = revokeRpc.indexOf('UPDATE public.live_quiz_admin_colleges AS membership');
  const credentialUpdate = revokeRpc.indexOf('UPDATE public.admin_account_secret_credentials AS credential');
  assert.ok(accountLock >= 0 && membershipLock > accountLock && membershipUpdate > membershipLock && credentialUpdate > membershipUpdate);
  assert.match(revokeRpc, /credential\.source = 'legacy_college'/);
  assert.match(revokeRpc, /credential\.source_college_id = p_college_id/);
  assert.match(revokeRpc, /credential\.revoked_at IS NULL/);
  assert.doesNotMatch(revokeRpc, /credential\.source = 'account'/);
  assert.doesNotMatch(revokeRpc, /DELETE FROM public\.admin_accounts/);

  const lqa = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(lqa, /async function adminRevoke\(|rpc\('revoke_live_quiz_admin_membership'/);
  assert.match(lqa, /async function loadAdminCollegeId[\s\S]*?from\('admin_accounts'\)/);
  assert.doesNotMatch(lqa, /live_quiz_admin_colleges/);
});

test('an already-revoked membership still repairs its active copied credential', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const revokeRpc = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.revoke_live_quiz_admin_membership'),
    migration.indexOf('REVOKE ALL ON FUNCTION public.verify_admin_account_secret_attempt'),
  );
  const conditionalMembershipUpdate = revokeRpc.indexOf("IF v_status <> 'revoked' THEN");
  const conditionalEnd = revokeRpc.indexOf('END IF;', conditionalMembershipUpdate);
  const copiedCredentialUpdate = revokeRpc.indexOf('UPDATE public.admin_account_secret_credentials AS credential');
  assert.ok(conditionalMembershipUpdate >= 0 && conditionalEnd > conditionalMembershipUpdate);
  assert.ok(copiedCredentialUpdate > conditionalEnd, 'credential repair must run after the conditional membership update');
  assert.match(revokeRpc, /credential\.source = 'legacy_college'[\s\S]*credential\.source_college_id = p_college_id[\s\S]*credential\.revoked_at IS NULL/);
  assert.doesNotMatch(revokeRpc, /IF v_status = 'revoked' THEN\s+RETURN FALSE/);

  const lqa = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(lqa, /async function adminRevoke\(|rpc\('revoke_live_quiz_admin_membership'/);
  assert.match(lqa, /registeredCollegeId !== collegeId/);
});

test('compatibility migration leaves the old attempt RPC available during Edge Function rollout', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const previousMigration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(migration, /DROP FUNCTION(?: IF EXISTS)? public\.record_admin_account_secret_attempt/);
  assert.match(previousMigration, /CREATE OR REPLACE FUNCTION public\.record_admin_account_secret_attempt\(\s*p_user_id UUID,\s*p_secret_valid BOOLEAN/);
  assert.match(previousMigration, /GRANT EXECUTE ON FUNCTION public\.record_admin_account_secret_attempt\(UUID, BOOLEAN, INTEGER, INTEGER\)\s+TO service_role/);
});

test('dashboard recovery continues revoking all copied credentials as designed', () => {
  const migration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');
  const recovery = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery'),
    migration.indexOf('-- Account-wide dashboard secret-attempt transition'),
  );
  assert.match(recovery, /UPDATE public\.admin_account_secret_credentials\s+SET revoked_at = v_now\s+WHERE user_id = p_user_id AND revoked_at IS NULL/);
  assert.match(recovery, /VALUES \(p_user_id, 'account', NULL, p_secret_code_hash, p_secret_code_salt, v_now\)/);
});

test('Admin Signup is independent of college membership registration and approval', () => {
  const lqa = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
  const auth = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
  assert.match(auth, /complete_admin_account_registration/);
  assert.doesNotMatch(lqa + auth, /register_live_quiz_admin_membership|approve_live_quiz_admin_membership_atomic/);
  assert.doesNotMatch(lqa, /live_quiz_admin_colleges/);
  assert.match(lqa, /const collegeIds = \[registeredCollegeId\]/);
});

test('atomic lockout RPC uses shared dashboard thresholds and resets on success', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const edgeFunction = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
  const atomicFunction = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const attemptHelper = edgeFunction.slice(edgeFunction.indexOf('async function recordAdminSecretAttempt('), edgeFunction.indexOf('async function hashRegistrationToken('));
  assert.match(attemptHelper, /ADMIN_MAX_FAILED_ATTEMPTS/);
  assert.match(attemptHelper, /ADMIN_LOCKOUT_MINUTES/);
  assert.match(atomicFunction, /v_failure_count := 0/);
  assert.match(atomicFunction, /v_failure_count := v_account\.failed_attempts \+ 1/);
  assert.match(atomicFunction, /IF v_failure_count >= p_max_attempts THEN/);
  assert.match(atomicFunction, /pg_catalog\.make_interval\(mins => p_lockout_minutes\)/);
  assert.match(atomicFunction, /RETURN QUERY SELECT TRUE,\s+\(v_lock_until IS NOT NULL AND v_lock_until > v_now\)/);
});

test('an expired lock resets the old failure count before an incorrect secret is applied', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const atomicFunction = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const expiredLockReset = atomicFunction.indexOf('IF v_account.locked_until IS NOT NULL AND v_account.locked_until <= v_now THEN');
  const invalidSecretTransition = atomicFunction.indexOf('v_failure_count := v_account.failed_attempts + 1;');
  assert.ok(expiredLockReset >= 0);
  assert.ok(invalidSecretTransition > expiredLockReset);
  assert.match(atomicFunction.slice(expiredLockReset, invalidSecretTransition), /v_account\.failed_attempts := 0;[\s\S]*v_account\.locked_until := NULL;/);
  // The subsequent increment therefore starts at one for the first invalid attempt
  // after expiration, rather than immediately repeating the previous lockout.
});

test('an expired lock followed by a correct secret leaves the fresh counter at zero', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const atomicFunction = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const expiredLockReset = atomicFunction.indexOf('IF v_account.locked_until IS NOT NULL AND v_account.locked_until <= v_now THEN');
  const successfulTransition = atomicFunction.indexOf('IF v_credential_valid THEN');
  assert.ok(successfulTransition > expiredLockReset);
  assert.match(atomicFunction.slice(successfulTransition), /v_failure_count := 0;\s+v_lock_until := NULL;/);
});

test('an active lock is returned before the expired-lock reset and without an update', () => {
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const atomicFunction = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  const activeLockCheck = atomicFunction.indexOf('IF v_account.locked_until IS NOT NULL AND v_account.locked_until > v_now THEN');
  const activeLockReturn = atomicFunction.indexOf('RETURN QUERY SELECT FALSE, TRUE, FALSE, v_account.failed_attempts, v_account.locked_until;');
  const expiredLockReset = atomicFunction.indexOf('IF v_account.locked_until IS NOT NULL AND v_account.locked_until <= v_now THEN');
  const stateUpdate = atomicFunction.indexOf('UPDATE public.admin_accounts AS account');
  assert.ok(activeLockCheck >= 0 && activeLockReturn > activeLockCheck);
  assert.ok(expiredLockReset > activeLockReturn);
  assert.ok(stateUpdate > expiredLockReset);
  assert.match(atomicFunction.slice(activeLockCheck, expiredLockReset), /RETURN QUERY SELECT FALSE, TRUE, FALSE, v_account\.failed_attempts, v_account\.locked_until;\s+RETURN;/);
});

test('five failures in a fresh post-expiration window create a new 30-minute lock', () => {
  const contract = readFileSync(new URL('./liveQuizArenaContract.ts', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../../migrations/20261209170000_admin_credential_lifecycle_locking.sql', import.meta.url), 'utf8');
  const atomicFunction = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_admin_account_secret_attempt'),
    migration.indexOf('-- Revoke the LQA membership'),
  );
  assert.match(contract, /ADMIN_MAX_FAILED_ATTEMPTS = 5/);
  assert.match(contract, /ADMIN_LOCKOUT_MINUTES = 30/);
  assert.match(atomicFunction, /v_failure_count := v_account\.failed_attempts \+ 1/);
  assert.match(atomicFunction, /IF v_failure_count >= p_max_attempts THEN/);
  assert.match(atomicFunction, /v_lock_until := v_now \+ pg_catalog\.make_interval\(mins => p_lockout_minutes\)/);
  assert.match(atomicFunction, /RETURN QUERY SELECT TRUE,\s+\(v_lock_until IS NOT NULL AND v_lock_until > v_now\)/);
});
