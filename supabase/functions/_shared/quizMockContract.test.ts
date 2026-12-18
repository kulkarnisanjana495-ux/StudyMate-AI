import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuizMockViolationRequest, QUIZ_MOCK_ACTIONS, QUIZ_MOCK_ACTION_CONTRACT, validateQuizMockActionRequest } from './quizMockContract.ts';

test('the shared quiz action contract contains the frontend/backend operations and responses', () => {
  assert.deepEqual(Object.values(QUIZ_MOCK_ACTIONS), [
    'generate', 'history', 'get_session', 'start_mock', 'save_practice_response', 'save_mock_state', 'record_violation', 'delete_session', 'submit',
  ]);
  assert.deepEqual(QUIZ_MOCK_ACTION_CONTRACT.get_session.response, ['session', 'questions', 'responses', 'answer_keys', 'result']);
  assert.deepEqual(QUIZ_MOCK_ACTION_CONTRACT.record_violation.response, ['violation_count', 'max_violations', 'remaining_attempts', 'recorded']);
  assert.deepEqual(QUIZ_MOCK_ACTION_CONTRACT.history.response, ['sessions']);
});

test('every supported action validates with its required payload fields', () => {
  for (const [action, contract] of Object.entries(QUIZ_MOCK_ACTION_CONTRACT)) {
    const payload = Object.fromEntries(contract.required.map((field) => [field, null]));
    assert.deepEqual(validateQuizMockActionRequest({ action, ...payload }), { ok: true, action });
  }
});

test('Save & Next practice payload and mock answer-state payload match the dispatcher contract', () => {
  assert.deepEqual(validateQuizMockActionRequest({
    action: 'save_practice_response',
    session_id: 'session-id',
    question_id: 'question-id',
    selected_answer: 0,
    time_spent_delta_seconds: 12,
  }), { ok: true, action: 'save_practice_response' });
  assert.deepEqual(validateQuizMockActionRequest({
    action: 'save_mock_state',
    session_id: 'session-id',
    question_id: 'question-id',
    selected_answer: null,
    marked_for_review: true,
    time_spent_delta_seconds: 12,
  }), { ok: true, action: 'save_mock_state' });
  assert.deepEqual(validateQuizMockActionRequest({
    action: 'record_violation',
    session_id: 'session-id',
    event_id: 'event-id',
    violation_type: 'tab_switch',
    question_number: 1,
  }), { ok: true, action: 'record_violation' });
});

test('unsupported and malformed actions return a 400-ready validation result', () => {
  assert.deepEqual(validateQuizMockActionRequest({ action: 'mystery', session_id: 'id' }), { ok: false, reason: 'unknown_action', receivedAction: 'mystery' });
  assert.deepEqual(validateQuizMockActionRequest({}), { ok: false, reason: 'unknown_action', receivedAction: '(missing or non-string)' });
  assert.deepEqual(validateQuizMockActionRequest({ action: 'get_session' }), { ok: false, reason: 'missing_fields', missing: ['session_id'] });
});

test('unknown action diagnostic is bounded', () => {
  const result = validateQuizMockActionRequest({ action: 'x'.repeat(200) });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.receivedAction?.length, 80);
});

test('record_violation validates a unique event ID and a question in the active session', () => {
  const valid = {
    event_id: 'd1b3d43c-63d1-4f4a-9b57-10ed2220145d',
    violation_type: 'fullscreen_exit',
    question_number: 4,
  };
  assert.deepEqual(parseQuizMockViolationRequest(valid, 10), valid);
  assert.equal(parseQuizMockViolationRequest({ ...valid, event_id: 'not-a-uuid' }, 10), null);
  assert.equal(parseQuizMockViolationRequest({ ...valid, violation_type: 'copy' }, 10), null);
  assert.equal(parseQuizMockViolationRequest({ ...valid, question_number: '4' }, 10), null);
  assert.equal(parseQuizMockViolationRequest({ ...valid, question_number: 11 }, 10), null);
});
