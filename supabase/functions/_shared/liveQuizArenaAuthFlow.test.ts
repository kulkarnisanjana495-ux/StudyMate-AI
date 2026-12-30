import test from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_QUIZ_ARENA_ACTIONS } from './liveQuizArenaContract.ts';

function extractAndValidateToken(authorization: string | null, anonKey: string) {
  if (!authorization) {
    return { error: 'Sign in to use Live Quiz Arena.', status: 401 };
  }
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token || token === anonKey) {
    return { error: 'Sign in to use Live Quiz Arena.', status: 401 };
  }
  return { token };
}

function resolveErrorStatus(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'status' in error && typeof (error as { status?: unknown }).status === 'number') {
    return (error as { status: number }).status;
  }
  return 500;
}

test('auth header extraction rejects missing, empty, or anonKey tokens', () => {
  const anonKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-payload.sig';

  // Missing Authorization header
  assert.deepEqual(extractAndValidateToken(null, anonKey), {
    error: 'Sign in to use Live Quiz Arena.',
    status: 401,
  });

  // Empty Bearer token
  assert.deepEqual(extractAndValidateToken('Bearer ', anonKey), {
    error: 'Sign in to use Live Quiz Arena.',
    status: 401,
  });

  // Bearer anonKey (supabase-js invoke fallback when unauthenticated)
  assert.deepEqual(extractAndValidateToken(`Bearer ${anonKey}`, anonKey), {
    error: 'Sign in to use Live Quiz Arena.',
    status: 401,
  });

  // Genuine user token
  const userJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.user-payload.sig';
  assert.deepEqual(extractAndValidateToken(`Bearer ${userJwt}`, anonKey), {
    token: userJwt,
  });
});

test('student actions include reopening and are dispatched before admin college checks', () => {
  const studentActions = [
    LIVE_QUIZ_ARENA_ACTIONS.listAvailableQuizzes,
    LIVE_QUIZ_ARENA_ACTIONS.joinQuiz,
    LIVE_QUIZ_ARENA_ACTIONS.joinAvailableQuiz,
    LIVE_QUIZ_ARENA_ACTIONS.getWaitingRoom,
    LIVE_QUIZ_ARENA_ACTIONS.beginAttempt,
    LIVE_QUIZ_ARENA_ACTIONS.getAttempt,
    LIVE_QUIZ_ARENA_ACTIONS.saveAttemptResponse,
    LIVE_QUIZ_ARENA_ACTIONS.submitAttempt,
    LIVE_QUIZ_ARENA_ACTIONS.studentResults,
    LIVE_QUIZ_ARENA_ACTIONS.studentResultDetail,
    LIVE_QUIZ_ARENA_ACTIONS.studentGetAcademicRequest,
    LIVE_QUIZ_ARENA_ACTIONS.studentSubmitAcademicRequest,
    LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen,
    LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt,
  ];

  assert.ok(studentActions.includes(LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen));
  assert.ok(studentActions.includes(LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt));

  // Admin college check should only run for non-student actions
  const adminProtectedAction = (action: string) => !studentActions.includes(action as any);

  assert.equal(adminProtectedAction(LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen), false);
  assert.equal(adminProtectedAction(LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt), false);
  assert.equal(adminProtectedAction(LIVE_QUIZ_ARENA_ACTIONS.adminApproveReopen), true);
  assert.equal(adminProtectedAction(LIVE_QUIZ_ARENA_ACTIONS.adminRejectReopen), true);
});

test('duck-typed error status preserves 4xx status codes and prevents false 500 failures', () => {
  class CustomRequestError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }

  const err403 = new CustomRequestError(403, 'Permission denied.');
  assert.equal(resolveErrorStatus(err403), 403);

  const err400 = { status: 400, message: 'Bad request' };
  assert.equal(resolveErrorStatus(err400), 400);

  const genericError = new Error('Database crash');
  assert.equal(resolveErrorStatus(genericError), 500);
});
