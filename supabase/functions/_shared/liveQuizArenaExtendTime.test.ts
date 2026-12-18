import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  parseExtendQuizTimeInput,
  type ExtendQuizTimeResult,
} from './liveQuizArenaContract.ts';

interface AdminUser {
  id: string;
  role: 'admin' | 'student';
  college_id: string;
  is_approved: boolean;
}

interface Quiz {
  id: string;
  college_id: string;
  created_by: string;
  status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';
  scheduled_end_at: string;
  attempt_duration_minutes: number;
  archived_at: string | null;
}

interface Attempt {
  id: string;
  quiz_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  deadline_at: string;
  submitted_at: string | null;
}

interface ExtensionAudit {
  id: string;
  quiz_id: string;
  admin_id: string;
  previous_attempt_duration_minutes: number;
  new_attempt_duration_minutes: number;
  added_minutes: number;
  affected_attempt_count: number;
  attempt_deadline_changes: Array<{
    attempt_id: string;
    previous_deadline_at: string;
    new_deadline_at: string;
  }>;
  request_token: string | null;
  created_at: string;
}

class ExtensionSimulation {
  quizzes = new Map<string, Quiz>();
  attempts = new Map<string, Attempt>();
  extensions: ExtensionAudit[] = [];

  extend(
    admin: AdminUser,
    quizId: string,
    minutes: number,
    nowIso: string,
    requestToken?: string,
  ): { ok: true; value: ExtendQuizTimeResult } | { ok: false; status: number } {
    if (admin.role !== 'admin' || !admin.is_approved) return { ok: false, status: 403 };
    const quiz = this.quizzes.get(quizId);
    if (!quiz) return { ok: false, status: 404 };
    if (quiz.college_id !== admin.college_id) return { ok: false, status: 403 };
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) return { ok: false, status: 400 };
    if (quiz.archived_at || quiz.status === 'archived' || quiz.status === 'cancelled') {
      return { ok: false, status: 409 };
    }
    if (quiz.status !== 'live' && quiz.status !== 'completed') return { ok: false, status: 409 };

    const now = Date.parse(nowIso);
    const existing = requestToken
      ? this.extensions.find((entry) => entry.quiz_id === quizId && entry.request_token === requestToken)
      : undefined;
    if (existing) {
      return {
        ok: true,
        value: {
          success: true,
          quiz_id: quizId,
          previous_attempt_duration_minutes: existing.previous_attempt_duration_minutes,
          new_attempt_duration_minutes: existing.new_attempt_duration_minutes,
          added_minutes: existing.added_minutes,
          affected_attempt_count: existing.affected_attempt_count,
          created_at: existing.created_at,
          is_idempotent_duplicate: true,
          message: `Quiz duration successfully extended by ${existing.added_minutes} minutes.`,
        },
      };
    }
    if (quiz.attempt_duration_minutes + minutes > 300) return { ok: false, status: 400 };

    const eligibleAttempts = [...this.attempts.values()].filter((attempt) =>
      attempt.quiz_id === quizId
      && attempt.status === 'in_progress'
      && Date.parse(attempt.deadline_at) > now
    );
    if (
      (quiz.status === 'completed' || Date.parse(quiz.scheduled_end_at) <= now)
      && eligibleAttempts.length === 0
    ) {
      return { ok: false, status: 409 };
    }

    const previousDuration = quiz.attempt_duration_minutes;
    quiz.attempt_duration_minutes += minutes;
    const deadlineChanges = eligibleAttempts.map((attempt) => {
      const previousDeadline = attempt.deadline_at;
      attempt.deadline_at = new Date(Date.parse(previousDeadline) + minutes * 60_000).toISOString();
      return {
        attempt_id: attempt.id,
        previous_deadline_at: previousDeadline,
        new_deadline_at: attempt.deadline_at,
      };
    });
    const audit: ExtensionAudit = {
      id: `extension-${this.extensions.length + 1}`,
      quiz_id: quizId,
      admin_id: admin.id,
      previous_attempt_duration_minutes: previousDuration,
      new_attempt_duration_minutes: quiz.attempt_duration_minutes,
      added_minutes: minutes,
      affected_attempt_count: deadlineChanges.length,
      attempt_deadline_changes: deadlineChanges,
      request_token: requestToken || null,
      created_at: nowIso,
    };
    this.extensions.push(audit);

    return {
      ok: true,
      value: {
        success: true,
        quiz_id: quizId,
        previous_attempt_duration_minutes: previousDuration,
        new_attempt_duration_minutes: quiz.attempt_duration_minutes,
        added_minutes: minutes,
        affected_attempt_count: deadlineChanges.length,
        created_at: nowIso,
        is_idempotent_duplicate: false,
        message: `Quiz duration successfully extended by ${minutes} minutes.`,
      },
    };
  }

  finalizeExpired(nowIso: string): number {
    const now = Date.parse(nowIso);
    let finalized = 0;
    for (const attempt of this.attempts.values()) {
      if (attempt.status === 'in_progress' && Date.parse(attempt.deadline_at) <= now) {
        attempt.status = 'timed_out';
        attempt.submitted_at = nowIso;
        finalized++;
      }
    }
    return finalized;
  }
}

function createFixture(status: Quiz['status'] = 'live') {
  const engine = new ExtensionSimulation();
  const admin: AdminUser = { id: 'admin-1', role: 'admin', college_id: 'college-1', is_approved: true };
  engine.quizzes.set('quiz-1', {
    id: 'quiz-1',
    college_id: 'college-1',
    created_by: admin.id,
    status,
    scheduled_end_at: '2026-11-24T11:00:00.000Z',
    attempt_duration_minutes: 20,
    archived_at: null,
  });
  return { engine, admin };
}

test('extend-time input rejects malformed minutes and quiz IDs', () => {
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.extendQuizTime, 'extend_quiz_time');
  assert.equal(parseExtendQuizTimeInput({
    quiz_id: '11111111-2222-3333-4444-555555555555',
    extension_minutes: 10,
  }).ok, true);
  assert.equal(parseExtendQuizTimeInput({
    quiz_id: 'not-a-uuid',
    extension_minutes: 10,
  }).ok, false);
  assert.equal(parseExtendQuizTimeInput({
    quiz_id: '11111111-2222-3333-4444-555555555555',
    extension_minutes: 5.5,
  }).ok, false);
});

test('extension adds the same time to all live attempts without changing the schedule', () => {
  const { engine, admin } = createFixture();
  const schedule = engine.quizzes.get('quiz-1')!.scheduled_end_at;
  for (const [id, status, deadline] of [
    ['attempt-1', 'in_progress', '2026-11-24T11:10:00.000Z'],
    ['attempt-2', 'in_progress', '2026-11-24T11:15:00.000Z'],
    ['attempt-submitted', 'submitted', '2026-11-24T11:10:00.000Z'],
    ['attempt-expired', 'in_progress', '2026-11-24T10:49:00.000Z'],
  ] as const) {
    engine.attempts.set(id, {
      id,
      quiz_id: 'quiz-1',
      status,
      deadline_at: deadline,
      submitted_at: status === 'submitted' ? '2026-11-24T10:45:00.000Z' : null,
    });
  }

  const result = engine.extend(admin, 'quiz-1', 10, '2026-11-24T10:50:00.000Z');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.previous_attempt_duration_minutes, 20);
  assert.equal(result.value.new_attempt_duration_minutes, 30);
  assert.equal(result.value.affected_attempt_count, 2);
  assert.equal(engine.quizzes.get('quiz-1')!.scheduled_end_at, schedule);
  assert.equal(engine.attempts.get('attempt-1')!.deadline_at, '2026-11-24T11:20:00.000Z');
  assert.equal(engine.attempts.get('attempt-2')!.deadline_at, '2026-11-24T11:25:00.000Z');
  assert.equal(engine.attempts.get('attempt-submitted')!.deadline_at, '2026-11-24T11:10:00.000Z');
  assert.equal(engine.attempts.get('attempt-expired')!.deadline_at, '2026-11-24T10:49:00.000Z');
  assert.equal(engine.extensions[0].admin_id, admin.id);
  assert.equal(engine.extensions[0].attempt_deadline_changes.length, 2);
});

test('idempotent retry does not extend durations or deadlines twice', () => {
  const { engine, admin } = createFixture();
  engine.attempts.set('attempt-1', {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    status: 'in_progress',
    deadline_at: '2026-11-24T11:10:00.000Z',
    submitted_at: null,
  });
  const token = 'retry-token';
  const first = engine.extend(admin, 'quiz-1', 5, '2026-11-24T10:50:00.000Z', token);
  const retry = engine.extend(admin, 'quiz-1', 5, '2026-11-24T10:50:02.000Z', token);
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  if (first.ok && retry.ok) {
    assert.equal(first.value.is_idempotent_duplicate, false);
    assert.equal(retry.value.is_idempotent_duplicate, true);
  }
  assert.equal(engine.quizzes.get('quiz-1')!.attempt_duration_minutes, 25);
  assert.equal(engine.attempts.get('attempt-1')!.deadline_at, '2026-11-24T11:15:00.000Z');
  assert.equal(engine.extensions.length, 1);
});

test('completed quiz may extend only while an attempt is still in progress', () => {
  const { engine, admin } = createFixture('completed');
  engine.attempts.set('attempt-1', {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    status: 'in_progress',
    deadline_at: '2026-11-24T11:10:00.000Z',
    submitted_at: null,
  });
  const now = '2026-11-24T11:05:00.000Z';
  const result = engine.extend(admin, 'quiz-1', 10, now);
  assert.equal(result.ok, true);
  assert.equal(engine.attempts.get('attempt-1')!.deadline_at, '2026-11-24T11:20:00.000Z');

  engine.attempts.get('attempt-1')!.status = 'submitted';
  assert.equal(engine.extend(admin, 'quiz-1', 5, now).ok, false);
});

test('automatic finalization honors the extended attempt deadline', () => {
  const { engine, admin } = createFixture();
  engine.attempts.set('attempt-1', {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    status: 'in_progress',
    deadline_at: '2026-11-24T11:00:00.000Z',
    submitted_at: null,
  });
  engine.extend(admin, 'quiz-1', 10, '2026-11-24T10:58:00.000Z');
  assert.equal(engine.finalizeExpired('2026-11-24T11:01:00.000Z'), 0);
  assert.equal(engine.attempts.get('attempt-1')!.status, 'in_progress');
  assert.equal(engine.finalizeExpired('2026-11-24T11:11:00.000Z'), 1);
  assert.equal(engine.attempts.get('attempt-1')!.status, 'timed_out');
});

test('expired or finalized quizzes cannot be extended without an active attempt', () => {
  const { engine, admin } = createFixture('completed');
  engine.attempts.set('attempt-1', {
    id: 'attempt-1',
    quiz_id: 'quiz-1',
    status: 'timed_out',
    deadline_at: '2026-11-24T10:40:00.000Z',
    submitted_at: '2026-11-24T10:40:00.000Z',
  });
  assert.equal(engine.extend(admin, 'quiz-1', 10, '2026-11-24T11:05:00.000Z').ok, false);
});

test('extension cannot exceed the database maximum attempt duration', () => {
  const { engine, admin } = createFixture();
  engine.quizzes.get('quiz-1')!.attempt_duration_minutes = 295;
  assert.equal(engine.extend(admin, 'quiz-1', 6, '2026-11-24T10:50:00.000Z').ok, false);
  assert.equal(engine.extend(admin, 'quiz-1', 5, '2026-11-24T10:50:00.000Z').ok, true);
});
