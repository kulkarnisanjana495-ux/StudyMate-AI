import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const lqa = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
const adminAuth = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../../../src/App.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../../../src/pages/LiveQuizArenaAdminLayout.tsx', import.meta.url), 'utf8');
const secretSetup = readFileSync(new URL('../../../src/pages/AdminSecretSelectionPage.tsx', import.meta.url), 'utf8');
const aiTutor = readFileSync(new URL('../ai-tutor/index.ts', import.meta.url), 'utf8');

test('dashboard authentication requires a valid session, verified Admin identity, and server secret proof', () => {
  const guard = lqa.slice(lqa.indexOf('async function requireAdminSecretSession('), lqa.indexOf('async function adminContext('));
  assert.match(guard, /admin\.auth\.getClaims\(accessToken\)/);
  assert.match(guard, /isBoundAdminSessionClaims/);
  assert.match(guard, /email_confirmed_at/);
  assert.match(guard, /account_role !== 'admin'/);
  assert.match(guard, /has_valid_admin_secret_session_proof/);
});

test('Live Quiz Arena Admin authorization reads its configured account college without membership status', () => {
  const collegeLoader = lqa.slice(lqa.indexOf('async function loadAdminCollegeId('), lqa.indexOf('async function requireCollegeAdmin('));
  const guard = lqa.slice(lqa.indexOf('async function requireCollegeAdmin('), lqa.indexOf('async function requireAdminSecretSession('));
  const context = lqa.slice(lqa.indexOf('async function adminContext('), lqa.indexOf('async function dashboard('));
  assert.match(collegeLoader, /from\('admin_accounts'\)/);
  assert.match(collegeLoader, /signupAccount\.college_id/);
  assert.match(collegeLoader, /resolveExistingCollegeId/);
  assert.doesNotMatch(collegeLoader + guard + context, /live_quiz_admin_colleges|membership\.status|approved Admin membership/i);
  assert.match(guard, /registeredCollegeId !== collegeId/);
  assert.match(context, /collegeId !== registeredCollegeId/);
});

test('protected operations use the account college scope and reject foreign quiz colleges', () => {
  const dispatcher = lqa.slice(lqa.indexOf('const isAdminAction ='), lqa.indexOf('if (action === LIVE_QUIZ_ARENA_ACTIONS.listAvailableQuizzes)'));
  const dispatcherScope = lqa.slice(lqa.indexOf('const registeredCollegeId = await loadAdminCollegeId(admin, auth.user.id)'), lqa.indexOf('if (action === LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequests)'));
  const saveDraft = lqa.slice(lqa.indexOf('async function saveDraft('), lqa.indexOf('async function deleteQuiz('));
  const queryListings = lqa.slice(lqa.indexOf('async function listQuizzes('), lqa.indexOf('async function getDraft('))
    + lqa.slice(lqa.indexOf('async function listArchivedQuizzes('), lqa.indexOf('async function deleteDraft('));
  assert.match(dispatcher, /await requireAdminSecretSession\(admin, auth\.user\.id, token\)/);
  assert.match(dispatcherScope, /const collegeIds = \[registeredCollegeId\]/);
  assert.match(saveDraft, /loadAdminCollegeId\(admin, userId/);
  assert.match(saveDraft, /input\.college_id.*verifiedCollegeId/);
  assert.match(queryListings, /\.eq\('college_id', registeredCollegeId\)/);
});

test('AI Tutor Live Quiz Arena question generation requires Admin proof and the registered college', () => {
  const handler = aiTutor.slice(
    aiTutor.indexOf('async function generateLiveQuizArenaQuestions('),
    aiTutor.indexOf('async function ', aiTutor.indexOf('async function generateLiveQuizArenaQuestions(') + 30),
  );
  assert.match(handler, /account_role !== 'admin'/);
  assert.match(handler, /has_valid_admin_secret_session_proof/);
  assert.match(handler, /from\('admin_accounts'\)[\s\S]*?select\('college_id'\)/);
  assert.match(handler, /quiz\.college_id !== account\.college_id/);
  assert.doesNotMatch(handler, /live_quiz_admin_colleges|membership\.status/);
});

test('registration finalization creates the trusted Admin account without membership RPCs', () => {
  const registration = adminAuth.slice(adminAuth.indexOf('async function completeRegistration('), adminAuth.indexOf('async function secretOptions('));
  assert.match(registration, /complete_admin_account_registration/);
  assert.match(registration, /account_role: 'admin'/);
  assert.doesNotMatch(adminAuth, /register_live_quiz_admin_membership|approve_live_quiz_admin_membership_atomic/);
  assert.doesNotMatch(secretSetup, /registerAdminCollege|signup-pending|membership approval/i);
});

test('Admin setup/login routes do not expose membership approval screens or bypass secret authentication', () => {
  assert.match(app, /path="\/live-quiz-arena\/admin"[\s\S]*?ProtectedRoute portal="admin" allowIncomplete/);
  assert.doesNotMatch(app, /signup-pending|admin-approvals|LiveQuizArenaAdminApprovalPage/);
  assert.doesNotMatch(layout, /getLiveQuizAdminApprovedColleges|pending|revoked|Admin Approvals/);
  assert.match(layout, /getLiveQuizAdminContext\(''\)/);
});
