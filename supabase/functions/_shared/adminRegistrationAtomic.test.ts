import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const adminAuth = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
const liveQuizArena = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
const signupPage = readFileSync(new URL('../../../src/pages/AdminSignupPage.tsx', import.meta.url), 'utf8');
const secretPage = readFileSync(new URL('../../../src/pages/AdminSecretSelectionPage.tsx', import.meta.url), 'utf8');
const adminAccountsMigration = readFileSync(new URL('../../migrations/20261209160000_admin_accounts_authentication.sql', import.meta.url), 'utf8');

test('new Admin registration binds the selected college on the trusted account registration intent', () => {
  const beginRegistration = adminAuth.slice(
    adminAuth.indexOf('async function beginRegistration('),
    adminAuth.indexOf('async function requireAccount('),
  );
  assert.match(beginRegistration, /from\('colleges'\)/);
  assert.match(beginRegistration, /p_college_id: college\.id/);
  assert.match(beginRegistration, /begin_admin_account_registration/);
  assert.match(signupPage, /beginAdminAccountRegistration/);
});

test('verified Admin registration completion and secret selection never request college membership approval', () => {
  const completeRegistration = adminAuth.slice(
    adminAuth.indexOf('async function completeRegistration('),
    adminAuth.indexOf('async function secretOptions('),
  );
  const selectSecret = adminAuth.slice(
    adminAuth.indexOf('async function selectSecret('),
    adminAuth.indexOf('async function verifySecret('),
  );
  assert.match(completeRegistration, /complete_admin_account_registration/);
  assert.match(selectSecret, /storeSecret\(admin, account, secretHash, salt, true\)/);
  assert.match(adminAuth, /rpc\('store_admin_account_secret'/);
  const ownership = readFileSync(new URL('../../migrations/20261229120000_email_and_arena_ownership.sql', import.meta.url), 'utf8');
  assert.match(ownership, /INSERT INTO public\.admin_account_secret_credentials/);
  assert.match(ownership, /UPDATE public\.admin_auth_session_proofs SET revoked_at/);
  assert.doesNotMatch(adminAuth, /register_live_quiz_admin_membership|approve_live_quiz_admin_membership_atomic/);
  assert.doesNotMatch(secretPage, /registerAdminCollege|signup-pending|membership approval/i);
});

test('legacy membership registration and approval actions are unavailable in Live Quiz Arena', () => {
  assert.doesNotMatch(liveQuizArena, /live_quiz_admin_colleges|register_live_quiz_admin_membership|approve_live_quiz_admin_membership_atomic/);
  assert.match(liveQuizArena, /'admin_register'[\s\S]*?'admin_approve'[\s\S]*?'admin_revoke'/);
  assert.doesNotMatch(liveQuizArena, /async function adminRegister\(|async function adminApprove\(|async function adminRevoke\(/);
});

test('result release verifies the Auth account college and quiz college before its privileged RPC', () => {
  const release = liveQuizArena.slice(
    liveQuizArena.indexOf('async function releaseQuizResults('),
    liveQuizArena.indexOf('async function getStudentQuizResults('),
  );
  assert.match(release, /loadAdminCollegeId\(admin, userId\)/);
  assert.match(release, /from\('live_quizzes'\)[\s\S]*?select\('id, college_id, created_by'\)[\s\S]*?eq\('id', quizId\)/);
  assert.match(release, /if \(!quiz\) throw new RequestError\(404/);
  assert.match(release, /quiz\.created_by !== userId[\s\S]*?throw new RequestError\(403[\s\S]*?admin\.rpc/);
  assert.match(release, /quiz\.college_id !== registeredCollegeId[\s\S]*?throw new RequestError\(403/);
  assert.ok(release.indexOf('quiz.college_id !== registeredCollegeId') < release.indexOf("admin.rpc('release_live_quiz_results'"));
  assert.match(release, /p_user_id: userId/);
});

test('registration intent is deliberately pre-auth but completion is one-time and email-verified', () => {
  const beginRegistration = adminAuth.slice(
    adminAuth.indexOf('async function beginRegistration('),
    adminAuth.indexOf('async function requireAccount('),
  );
  const completeRegistration = adminAuth.slice(
    adminAuth.indexOf('async function completeRegistration('),
    adminAuth.indexOf('async function secretOptions('),
  );
  const beginIntentRpc = adminAccountsMigration.slice(
    adminAccountsMigration.indexOf('CREATE OR REPLACE FUNCTION public.begin_admin_account_registration('),
    adminAccountsMigration.indexOf('-- Consume a matching intent'),
  );
  const completeIntentRpc = adminAccountsMigration.slice(
    adminAccountsMigration.indexOf('CREATE OR REPLACE FUNCTION public.complete_admin_account_registration('),
    adminAccountsMigration.indexOf('CREATE OR REPLACE FUNCTION public.reset_admin_account_secret_from_auth_recovery('),
  );

  assert.doesNotMatch(beginRegistration, /verifiedUser\(|requireAccount\(|authenticatedUser\(/);
  assert.match(beginRegistration, /getRandomValues\(new Uint8Array\(32\)\)/);
  assert.match(beginRegistration, /hashRegistrationToken\(registrationToken\)/);
  assert.match(beginRegistration, /Date\.now\(\) \+ 30 \* 60_000/);
  assert.match(beginIntentRpc, /p_token_hash !~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(beginIntentRpc, /ON CONFLICT \(email\) DO UPDATE[\s\S]*?consumed_at IS NOT NULL[\s\S]*?expires_at <=/);
  assert.match(completeRegistration, /verifiedUser\(request, admin\)/);
  assert.match(completeIntentRpc, /v_confirmed_at IS NULL/);
  assert.match(completeIntentRpc, /token_hash = p_token_hash[\s\S]*?consumed_at IS NULL[\s\S]*?expires_at >/);
  assert.match(completeIntentRpc, /SET consumed_at = pg_catalog\.clock_timestamp\(\)/);
});
