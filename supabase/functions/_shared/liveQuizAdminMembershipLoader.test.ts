import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { transform } from 'esbuild';

const edgeSource = readFileSync(new URL('../live-quiz-arena/index.ts', import.meta.url), 'utf8');
const collegeLoaderSource = edgeSource.slice(
  edgeSource.indexOf('async function loadAdminCollegeId('),
  edgeSource.indexOf('async function requireCollegeAdmin('),
);
const collegeGuardSource = edgeSource.slice(
  edgeSource.indexOf('async function requireCollegeAdmin('),
  edgeSource.indexOf('async function requireAdminSecretSession('),
);
const sessionGuardSource = edgeSource.slice(
  edgeSource.indexOf('async function requireAdminSecretSession('),
  edgeSource.indexOf('async function adminContext('),
);
const contextSource = edgeSource.slice(
  edgeSource.indexOf('async function adminContext('),
  edgeSource.indexOf('async function dashboard('),
);
const transformed = await transform(
  `${collegeLoaderSource}\n${collegeGuardSource}\n${sessionGuardSource}\n${contextSource}\nglobalThis.loadAdminCollegeId = loadAdminCollegeId; globalThis.requireCollegeAdmin = requireCollegeAdmin; globalThis.requireAdminSecretSession = requireAdminSecretSession; globalThis.adminContext = adminContext;`,
  { loader: 'ts', target: 'node22' },
);

class TestRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface Fixture {
  userId: string;
  collegeId: string | null;
  collegeName: string;
  registrationSource: 'admin_signup' | 'legacy_membership';
  secretSelectedAt: string | null;
  emailConfirmedAt: string | null;
  role: 'admin' | 'student';
  sessionValid: boolean;
  proofValid: boolean;
  legacyMembershipStatus?: 'pending' | 'approved' | 'revoked' | null;
}

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  return {
    userId: 'ADMIN001',
    collegeId: 'bec-id',
    collegeName: 'Basaveshwar Engineering College',
    registrationSource: 'admin_signup',
    secretSelectedAt: '2026-12-10T12:00:00.000Z',
    emailConfirmedAt: '2026-12-10T11:00:00.000Z',
    role: 'admin',
    sessionValid: true,
    proofValid: true,
    ...overrides,
  };
}

function makeAdminClient(data: Fixture) {
  const accessedTables: string[] = [];
  const client = {
    accessedTables,
    auth: {
      async getClaims() {
        return data.sessionValid
          ? { data: { claims: { sub: data.userId, session_id: 'session-1' } }, error: null }
          : { data: null, error: new Error('expired session') };
      },
      admin: {
        async getUserById() {
          return { data: { user: {
            id: data.userId,
            email_confirmed_at: data.emailConfirmedAt,
            app_metadata: { account_role: data.role },
          } }, error: null };
        },
      },
    },
    async rpc(name: string) {
      if (name === 'has_valid_admin_secret_session_proof') return { data: data.proofValid, error: null };
      throw new Error(`unexpected RPC ${name}`);
    },
    from(table: string) {
      accessedTables.push(table);
      const filters: Record<string, string> = {};
      const query = {
        select() { return query; },
        eq(field: string, value: string) { filters[field] = value; return query; },
        async maybeSingle() {
          if (table === 'admin_accounts' && filters.user_id === data.userId) {
            return { data: {
              user_id: data.userId,
              registration_source: data.registrationSource,
              full_name: data.userId,
              college_id: data.collegeId,
              college_name: data.collegeName,
              secret_selected_at: data.secretSelectedAt,
            }, error: null };
          }
          if (table === 'colleges' && filters.id === data.collegeId && data.collegeId !== 'missing-id') {
            return { data: { id: data.collegeId, name: data.collegeName }, error: null };
          }
          return { data: null, error: null };
        },
      };
      return query;
    },
  };
  return client;
}

function extractFunctions() {
  const sandbox: Record<string, unknown> = {
    RequestError: TestRequestError,
    databaseError(_stage: string, error: unknown, message: string) { throw error ?? new Error(message); },
    resolveExistingCollegeId(_admin: unknown, collegeId: string) {
      return collegeId;
    },
    isBoundAdminSessionClaims(claims: any, userId: string) {
      return claims?.sub === userId && typeof claims.session_id === 'string';
    },
    isValidAdminProofCheckResult(data: unknown, error: unknown) { return !error && data === true; },
  };
  runInNewContext(transformed.code, sandbox);
  return sandbox as Record<string, (...args: any[]) => Promise<any>>;
}

const edge = extractFunctions();

test('ADMIN001 pending membership does not block verified, secret-authenticated Admin dashboard access', async () => {
  const client = makeAdminClient(fixture({ legacyMembershipStatus: 'pending' }));
  await edge.requireAdminSecretSession(client, 'ADMIN001', 'valid-access-token');
  assert.equal(JSON.stringify(await edge.adminContext(client, 'ADMIN001')), JSON.stringify({
    colleges: [{ id: 'bec-id', name: 'Basaveshwar Engineering College' }],
    admin: { full_name: 'ADMIN001' },
  }));
  assert.ok(!client.accessedTables.includes('live_quiz_admin_colleges'));
});

test('RASHMI_001 keeps registered RVCE college access without consulting membership approval', async () => {
  const data = fixture({ userId: 'RASHMI_001', collegeId: 'rvce-id', collegeName: 'RV College of Engineering' });
  const client = makeAdminClient(data);
  data.legacyMembershipStatus = 'approved';
  await edge.requireAdminSecretSession(client, data.userId, 'valid-access-token');
  await edge.requireCollegeAdmin(client, data.userId, 'rvce-id');
  assert.equal(await edge.loadAdminCollegeId(client, data.userId), 'rvce-id');
  assert.ok(!client.accessedTables.includes('live_quiz_admin_colleges'));
});

test('revoked membership and older proofs do not override current valid account college authentication', async () => {
  const data = fixture({ proofValid: true, legacyMembershipStatus: 'revoked' });
  const client = makeAdminClient(data);
  await edge.requireAdminSecretSession(client, data.userId, 'older-but-valid-token');
  await edge.requireCollegeAdmin(client, data.userId, 'bec-id');
  assert.ok(!client.accessedTables.includes('live_quiz_admin_colleges'));
});

test('student accounts are denied even with a session and a true proof result', async () => {
  const data = fixture({ role: 'student' });
  const client = makeAdminClient(data);
  await assert.rejects(edge.requireAdminSecretSession(client, data.userId, 'token'), /verified Admin account/i);
});

test('unverified administrator accounts are denied', async () => {
  const data = fixture({ emailConfirmedAt: null });
  const client = makeAdminClient(data);
  await assert.rejects(edge.requireAdminSecretSession(client, data.userId, 'token'), /verified Admin account/i);
});

test('incorrect secret or expired session proof is denied', async () => {
  const badSecretClient = makeAdminClient(fixture({ proofValid: false }));
  await assert.rejects(edge.requireAdminSecretSession(badSecretClient, 'ADMIN001', 'token'), /missing or expired/i);

  const expiredSessionClient = makeAdminClient(fixture({ sessionValid: false }));
  await assert.rejects(edge.requireAdminSecretSession(expiredSessionClient, 'ADMIN001', 'expired-token'), /session could not be verified/i);
});

test('missing registered college ID and unknown college directory entry are denied', async () => {
  const missing = makeAdminClient(fixture({ collegeId: null }));
  await assert.rejects(edge.loadAdminCollegeId(missing, 'ADMIN001'), /no registered college ID/i);

  const missingCollege = makeAdminClient(fixture({ collegeId: 'missing-id' }));
  await assert.rejects(edge.adminContext(missingCollege, 'ADMIN001'), /not present in the college directory/i);
});

test('a college admin cannot manage quizzes for a different registered college', async () => {
  const client = makeAdminClient(fixture());
  await assert.rejects(edge.requireCollegeAdmin(client, 'ADMIN001', 'rvce-id'), /not authorized to manage quizzes/i);
});

test('new registration and secret setup do not invoke membership registration or approval RPCs', () => {
  const registrationSource = readFileSync(new URL('../admin-auth/index.ts', import.meta.url), 'utf8');
  const secretPage = readFileSync(new URL('../../../src/pages/AdminSecretSelectionPage.tsx', import.meta.url), 'utf8');
  assert.match(registrationSource, /async function completeRegistration[\s\S]*?complete_admin_account_registration/);
  assert.doesNotMatch(registrationSource, /register_live_quiz_admin_membership|approve_live_quiz_admin_membership_atomic/);
  assert.doesNotMatch(secretPage, /registerAdminCollege|signup-pending|membership request/i);
});
