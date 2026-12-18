export const QUIZ_MOCK_ACTIONS = {
  generate: 'generate',
  history: 'history',
  getSession: 'get_session',
  startMock: 'start_mock',
  savePracticeResponse: 'save_practice_response',
  saveMockResponse: 'save_mock_state',
  recordViolation: 'record_violation',
  deleteSession: 'delete_session',
  submit: 'submit',
} as const;

export type QuizMockAction = typeof QUIZ_MOCK_ACTIONS[keyof typeof QUIZ_MOCK_ACTIONS];

export const QUIZ_MOCK_ACTION_CONTRACT = {
  [QUIZ_MOCK_ACTIONS.generate]: {
    required: ['session_type', 'subject', 'topic', 'concept', 'additional_instructions', 'difficulty', 'question_count', 'question_type', 'duration_minutes', 'marks_per_question', 'negative_marking', 'negative_marks'],
    response: ['session', 'questions'],
  },
  [QUIZ_MOCK_ACTIONS.history]: { required: [], response: ['sessions'] },
  [QUIZ_MOCK_ACTIONS.getSession]: { required: ['session_id'], response: ['session', 'questions', 'responses', 'answer_keys', 'result'] },
  [QUIZ_MOCK_ACTIONS.startMock]: { required: ['session_id'], response: ['session', 'questions', 'responses'] },
  [QUIZ_MOCK_ACTIONS.savePracticeResponse]: { required: ['session_id', 'question_id', 'selected_answer'], response: ['response'] },
  [QUIZ_MOCK_ACTIONS.saveMockResponse]: { required: ['session_id', 'question_id', 'selected_answer', 'marked_for_review', 'time_spent_delta_seconds'], response: ['response'] },
  [QUIZ_MOCK_ACTIONS.recordViolation]: { required: ['session_id', 'event_id', 'violation_type', 'question_number'], response: ['violation_count', 'max_violations', 'remaining_attempts', 'recorded'] },
  [QUIZ_MOCK_ACTIONS.deleteSession]: { required: ['session_id'], response: ['deleted', 'session_id'] },
  [QUIZ_MOCK_ACTIONS.submit]: { required: ['session_id'], response: ['result'] },
} as const;

export type QuizMockActionValidation =
  | { ok: true; action: QuizMockAction }
  | { ok: false; reason: 'unknown_action' | 'missing_fields'; missing?: string[]; receivedAction?: string };

export function validateQuizMockActionRequest(body: Record<string, unknown>): QuizMockActionValidation {
  const action = body.action;
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(QUIZ_MOCK_ACTION_CONTRACT, action)) {
    return {
      ok: false,
      reason: 'unknown_action',
      receivedAction: typeof action === 'string' ? action.slice(0, 80) : '(missing or non-string)',
    };
  }
  const contract = QUIZ_MOCK_ACTION_CONTRACT[action as QuizMockAction];
  const missing = contract.required.filter((field) => !Object.prototype.hasOwnProperty.call(body, field));
  return missing.length
    ? { ok: false, reason: 'missing_fields', missing }
    : { ok: true, action: action as QuizMockAction };
}

export type QuizMockViolationType = 'tab_switch' | 'fullscreen_exit';

export function parseQuizMockViolationRequest(
  body: Record<string, unknown>,
  questionCount: number,
): { event_id: string; violation_type: QuizMockViolationType; question_number: number } | null {
  const eventId = body.event_id;
  const violationType = body.violation_type;
  const questionNumber = body.question_number;
  const isUuid = typeof eventId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId);
  if (!isUuid ||
      (violationType !== 'tab_switch' && violationType !== 'fullscreen_exit') ||
      typeof questionNumber !== 'number' ||
      !Number.isSafeInteger(questionNumber) ||
      questionNumber < 1 ||
      questionNumber > questionCount) {
    return null;
  }
  return {
    event_id: eventId,
    violation_type: violationType,
    question_number: questionNumber,
  };
}
