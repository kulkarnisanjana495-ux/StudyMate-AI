import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const authPage = readFileSync(new URL('../../../src/pages/AdminSignupPage.tsx', import.meta.url), 'utf8');
const callback = readFileSync(new URL('../../../src/pages/AuthCallbackPage.tsx', import.meta.url), 'utf8');
const login = readFileSync(new URL('../../../src/pages/LoginPage.tsx', import.meta.url), 'utf8');
const setup = readFileSync(new URL('../../../src/pages/AdminSecretSelectionPage.tsx', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../../../src/App.tsx', import.meta.url), 'utf8');
const protectedRoute = readFileSync(new URL('../../../src/components/ProtectedRoute.tsx', import.meta.url), 'utf8');

test('Admin registration keeps college data on the trusted Admin account', () => {
  assert.match(authPage, /college_id/);
  assert.match(authPage, /beginAdminAccountRegistration/);
  assert.match(callback, /completeAdminAccountRegistration/);
});

test('secret setup stores the secret without making or awaiting a membership request', () => {
  assert.match(setup, /selectAdminAccountSecret\(/);
  assert.doesNotMatch(setup, /registerAdminCollege|getLiveQuizAdminApprovedColleges|signup-pending|membership approval/i);
  assert.match(setup, /navigate\('\/admin\/login'/);
});

test('successful secret authentication routes directly to the existing Admin Dashboard', () => {
  assert.match(login, /verifyAdminAccountSecret\(secretCode\.trim\(\)\)/);
  assert.match(login, /navigate\('\/live-quiz-arena\/admin', \{ replace: true \}\)/);
  assert.match(protectedRoute, /verifyAdminAccountSession\(\)/);
  assert.doesNotMatch(protectedRoute, /getLiveQuizAdminApprovedColleges|membership approval/i);
});

test('actual dashboard route does not use the setup-only route bypass', () => {
  const dashboard = routes.slice(routes.indexOf('path="/live-quiz-arena/admin"'), routes.indexOf('<Route index element={<LiveQuizArenaDashboardPage />}/>'));
  assert.match(dashboard, /ProtectedRoute portal="admin"/);
  assert.doesNotMatch(dashboard, /allowAdminSetup/);
});
