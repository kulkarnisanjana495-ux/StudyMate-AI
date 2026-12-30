export const LIVE_QUIZ_ARENA_ACTIONS = {
  adminContext: 'admin_context',
  dashboard: 'admin_dashboard',
  listQuizzes: 'list_quizzes',
  audienceOptions: 'audience_options',
  getDraft: 'get_draft',
  saveDraft: 'save_draft',
  deleteDraft: 'delete_draft',
  deleteQuiz: 'delete_quiz',
  getQuestions: 'get_admin_questions',
  saveQuestions: 'save_questions',
  hostQuiz: 'host_quiz',
  rehostQuiz: 'rehost_quiz',
  getHostQuiz: 'get_host_quiz',
  startQuiz: 'start_quiz',
  closeQuiz: 'close_quiz',
  closeQuizJoins: 'close_quiz_joins',
  endQuiz: 'end_quiz',
  cancelQuiz: 'cancel_quiz',
  listAvailableQuizzes: 'list_available_quizzes',
  joinAvailableQuiz: 'join_available_quiz',
  joinQuiz: 'join_quiz',
  getWaitingRoom: 'get_waiting_room',
  beginAttempt: 'begin_attempt',
  getAttempt: 'get_attempt',
  saveAttemptResponse: 'save_attempt_response',
  submitQuestionAnswer: 'submit_question_answer',
  submitAttempt: 'submit_attempt',
  recordFullscreenEvent: 'record_fullscreen_event',
  adminFullscreenEventHistory: 'admin_fullscreen_event_history',
  adminResults: 'admin_results',
  adminResultResponses: 'admin_result_responses',
  releaseResults: 'release_results',
  studentResults: 'student_results',
  studentResultDetail: 'student_result_detail',
  provisionStudentProfile: 'provision_student_profile',
  adminGetSecretOptions: 'admin_get_secret_options',
  adminSelectSecret: 'admin_select_secret',
  adminResolveIdentifier: 'admin_resolve_identifier',
  adminCheckIdAvailable: 'admin_check_id_available',
  studentGetAcademicRequest: 'student_get_academic_request',
  studentSubmitAcademicRequest: 'student_submit_academic_request',
  adminListStudentRequests: 'admin_list_student_requests',
  adminApproveStudentRequest: 'admin_approve_student_request',
  adminRejectStudentRequest: 'admin_reject_student_request',
  adminResetStudentRequestPending: 'admin_reset_student_request_pending',
  adminSetStudentCohortStatus: 'admin_set_student_cohort_status',
  adminListStudentRequestAuditLogs: 'admin_list_student_request_audit_logs',
  adminNotifications: 'admin_notifications',
  adminApproveReopen: 'admin_approve_reopen',
  adminRejectReopen: 'admin_reject_reopen',
  adminResetReopenPending: 'admin_reset_reopen_pending',
  adminSetReopenDecision: 'admin_set_reopen_decision',
  adminReviewFullscreenIncident: 'admin_review_fullscreen_incident',
  listAttemptFullscreenIncidents: 'list_attempt_fullscreen_incidents',
  studentRequestReopen: 'student_request_reopen',
  studentCheckReopen: 'student_check_reopen',
  studentReopenAttempt: 'student_reopen_attempt',
  securityAuditLogs: 'security_audit_logs',
  archiveQuiz: 'archive_quiz',
  restoreQuiz: 'restore_quiz',
  listArchivedQuizzes: 'list_archived_quizzes',
  adminGetSecretStatus: 'admin_get_secret_status',
  adminChangeSecret: 'admin_change_secret',
  adminVerifySecretKeyRecovery: 'admin_verify_secret_key_recovery',
  adminResetSecretKeyRecovery: 'admin_reset_secret_key_recovery',
  adminUpdateProfile: 'admin_update_profile',
  extendQuizTime: 'extend_quiz_time',
  listRegisteredColleges: 'list_registered_colleges',
} as const;

export interface LiveQuizQuestionEvaluation {
  question_id: string;
  selected_option: number;
  is_correct: boolean;
  correct_option: number;
  correct_answer: string;
  explanation: string;
  marks_awarded: number;
  total_score?: number;
  already_submitted?: boolean;
  submitted_at: string;
}

export type LiveQuizAnswerFeedbackRelease = 'immediate' | 'after_attempt';

export type LiveQuizQuestionAnswerResult =
  | { status: 'timed_out' }
  | {
      feedback_released: false;
      question_id: string;
      selected_option: number;
      already_submitted?: boolean;
      submitted_at: string;
    }
  | (LiveQuizQuestionEvaluation & { feedback_released: true });

export interface RegisteredAudienceCollege {
  id: string;
  name: string;
  student_count?: number;
}

export interface DeleteLiveQuizResult {
  deleted: boolean;
  archived?: boolean;
  quiz_id?: string;
  message: string;
  cleanup_warning?: string;
  attempt_count?: number;
}

export interface RestoreLiveQuizResult {
  restored: boolean;
  quiz_id: string;
  status: string;
  message: string;
}

export type LiveQuizResultRelease = 'after_submission' | 'after_quiz' | 'manual';

export interface LiveQuizAudience {
  colleges?: string[];
  departments: string[];
  years: string[];
  branches: string[];
  divisions: string[];
  semesters: string[];
}

export interface LiveQuizStudentProfile {
  college_id: string | null;
  usn: string | null;
  department: string | null;
  year_of_study: string | null;
  branch: string | null;
  division: string | null;
  semester: string | null;
  academic_verified?: boolean | null;
}

export interface LiveQuizStudentProvisionInput extends LiveQuizStudentProfile {
  user_id: string;
  college_id: string;
  usn: string;
  department: string;
  year_of_study: string;
  branch: string;
  division: string;
  semester: string;
}

export type LiveQuizStartMode = 'manual' | 'auto';

export interface LiveQuizDraftInput {
  id?: string;
  college_id: string;
  title: string;
  description: string;
  subject: string;
  instructions: string;
  audience: LiveQuizAudience;
  attempt_duration_minutes: number;
  scheduled_start_at: string;
  scheduled_end_at: string;
  total_marks: number;
  question_count: number;
  marks_per_question: number;
  negative_marking: boolean;
  negative_marks: number;
  result_release: LiveQuizResultRelease;
  answer_feedback_release?: LiveQuizAnswerFeedbackRelease;
  shuffle_options: boolean;
  start_mode?: LiveQuizStartMode;
  fullscreen_reason_deadline_seconds?: number;
}

export interface LiveQuizDraftValidationIssue {
  field: string;
  actual_value: unknown;
  actual_type: string;
  expected: string;
}

export type LiveQuizDraftDiagnosticStatus = 'started' | 'passed' | 'failed';

export interface LiveQuizDraftDiagnosticEvent {
  timestamp: string;
  diagnostic_id?: string;
  request_id?: string;
  stage: string;
  status: LiveQuizDraftDiagnosticStatus;
  message?: string;
  error_message?: string;
  field?: string;
  actual_value?: unknown;
  actual_type?: string;
  expected?: string;
  operation?: string;
  error_code?: string;
}

export interface LiveQuizDraftDiagnosticTrace {
  diagnostic_id?: string;
  request_id?: string;
  events: LiveQuizDraftDiagnosticEvent[];
}

export type DraftParseResult =
  | { ok: true; value: LiveQuizDraftInput }
  | { ok: false; error: string; issue?: LiveQuizDraftValidationIssue };

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const audienceFields = ['departments', 'years', 'branches', 'divisions', 'semesters'] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function draftFieldFailure(
  field: string,
  value: unknown,
  expected: string,
  error: string,
): DraftParseResult {
  return {
    ok: false,
    error,
    issue: {
      field,
      actual_value: value === undefined ? null : value,
      actual_type: value === undefined ? 'undefined' : value === null ? 'null' : typeof value,
      expected,
    },
  };
}

export function getLiveQuizDraftDiagnosticSnapshot(value: unknown) {
  const draft = isRecord(value) ? value : {};
  const describe = (field: string) => {
    const fieldValue = draft[field];
    return {
      value: fieldValue ?? null,
      type: fieldValue === null ? 'null' : typeof fieldValue,
    };
  };

  return {
    attempt_duration_minutes: describe('attempt_duration_minutes'),
    scheduled_start_at: describe('scheduled_start_at'),
    scheduled_end_at: describe('scheduled_end_at'),
    total_marks: describe('total_marks'),
    question_count: describe('question_count'),
    marks_per_question: describe('marks_per_question'),
    negative_marking: describe('negative_marking'),
    negative_marks: describe('negative_marks'),
    fullscreen_reason_deadline_seconds: describe('fullscreen_reason_deadline_seconds'),
  };
}

function boundedText(value: unknown, maximum: number, required = false): string | null {
  if (typeof value !== 'string') return required ? null : '';
  const text = value.trim();
  if ((required && !text) || text.length > maximum) return null;
  return text;
}

function finiteNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function dateTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function hasAtMostTwoDecimalPlaces(value: number): boolean {
  return Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
}

function parseAudience(value: unknown): LiveQuizAudience | null {
  if (!isRecord(value)) return null;
  const audience = {} as LiveQuizAudience;
  for (const field of audienceFields) {
    const raw = value[field];
    if (!Array.isArray(raw) || raw.length > 100) return null;
    const entries: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') return null;
      const clean = item.trim();
      if (!clean || clean.length > 120 || entries.some((entry) => normalizeLiveQuizValue(entry) === normalizeLiveQuizValue(clean))) return null;
      entries.push(clean);
    }
    audience[field] = entries;
  }
  if (value.colleges !== undefined) {
    if (!Array.isArray(value.colleges) || value.colleges.length > 100) return null;
    const collegeEntries: string[] = [];
    for (const item of value.colleges) {
      if (typeof item !== 'string') return null;
      const clean = item.trim();
      if (!clean || clean.length > 128) return null;
      if (!collegeEntries.some((entry) => normalizeLiveQuizValue(entry) === normalizeLiveQuizValue(clean))) {
        collegeEntries.push(clean);
      }
    }
    audience.colleges = collegeEntries;
  } else {
    audience.colleges = [];
  }
  return audience;
}

export function parseLiveQuizDraftInput(value: unknown): DraftParseResult {
  if (!isRecord(value)) {
    return draftFieldFailure('quiz', value, 'A quiz draft object.', 'A valid quiz draft is required.');
  }

  const id = value.id === undefined ? undefined : value.id;
  if (id !== undefined && (typeof id !== 'string' || !uuidPattern.test(id))) {
    return draftFieldFailure('id', value.id, 'A UUID.', 'The quiz ID is invalid.');
  }

  const collegeId = boundedText(value.college_id, 128, true);
  if (!collegeId) {
    return draftFieldFailure('college_id', value.college_id, 'A non-empty college ID up to 128 characters.', 'A verified college is required.');
  }
  const title = boundedText(value.title, 160, true);
  if (!title) {
    return draftFieldFailure('title', value.title, 'A non-empty title up to 160 characters.', 'Quiz title is required and must be at most 160 characters.');
  }
  const description = boundedText(value.description, 1200);
  if (description === null) {
    return draftFieldFailure('description', value.description, 'Text up to 1200 characters.', 'Description must be at most 1200 characters.');
  }
  const subject = boundedText(value.subject, 120, true);
  if (!subject) {
    return draftFieldFailure('subject', value.subject, 'A non-empty subject up to 120 characters.', 'Topic / Subject is required and must be at most 120 characters.');
  }
  const instructions = boundedText(value.instructions, 1200);
  if (instructions === null) {
    return draftFieldFailure('instructions', value.instructions, 'Text up to 1200 characters.', 'Instructions must be at most 1200 characters.');
  }
  const audience = parseAudience(value.audience);
  if (!audience) {
    return draftFieldFailure(
      'audience',
      value.audience,
      'An audience object with valid, unique string arrays containing at most 100 entries per field.',
      'Audience selections are invalid. Check for empty, duplicate, or unsupported values.',
    );
  }

  if (typeof value.negative_marking !== 'boolean') {
    return draftFieldFailure('negative_marking', value.negative_marking, 'A boolean value.', 'Negative marking must be enabled or disabled.');
  }

  const attemptDurationMinutes = finiteNumber(value.attempt_duration_minutes);
  if (attemptDurationMinutes === null || !Number.isInteger(attemptDurationMinutes) || attemptDurationMinutes < 1 || attemptDurationMinutes > 300) {
    return draftFieldFailure('attempt_duration_minutes', value.attempt_duration_minutes, 'A whole number from 1 through 300.', 'Attempt duration must be a whole number between 1 and 300 minutes.');
  }

  const scheduledStartAt = dateTime(value.scheduled_start_at);
  if (scheduledStartAt === null) {
    return draftFieldFailure('scheduled_start_at', value.scheduled_start_at, 'A valid date and time.', 'Scheduled start must be a valid date and time.');
  }

  const scheduledEndAt = dateTime(value.scheduled_end_at);
  if (scheduledEndAt === null) {
    return draftFieldFailure('scheduled_end_at', value.scheduled_end_at, 'A valid date and time.', 'Scheduled end must be a valid date and time.');
  }
  if (Date.parse(scheduledEndAt) <= Date.parse(scheduledStartAt)) {
    return draftFieldFailure('scheduled_end_at', value.scheduled_end_at, 'A date and time later than scheduled_start_at.', 'Scheduled end must be later than scheduled start.');
  }

  const totalMarks = finiteNumber(value.total_marks);
  if (totalMarks === null || totalMarks <= 0 || !hasAtMostTwoDecimalPlaces(totalMarks)) {
    return draftFieldFailure('total_marks', value.total_marks, 'A positive number with at most 2 decimal places.', 'Total marks must be positive and have at most 2 decimal places.');
  }

  const questionCount = finiteNumber(value.question_count);
  if (questionCount === null || !Number.isInteger(questionCount) || questionCount < 1 || questionCount > 200) {
    return draftFieldFailure('question_count', value.question_count, 'A whole number from 1 through 200.', 'Question count must be a whole number between 1 and 200.');
  }

  const marksPerQuestion = finiteNumber(value.marks_per_question);
  if (marksPerQuestion === null || marksPerQuestion <= 0 || !hasAtMostTwoDecimalPlaces(marksPerQuestion)) {
    return draftFieldFailure('marks_per_question', value.marks_per_question, 'A positive number with at most 2 decimal places.', 'Marks per question must be positive and have at most 2 decimal places.');
  }

  const negativeMarks = finiteNumber(value.negative_marks);
  if (negativeMarks === null || negativeMarks < 0 || !hasAtMostTwoDecimalPlaces(negativeMarks)) {
    return draftFieldFailure('negative_marks', value.negative_marks, 'A non-negative number with at most 2 decimal places.', 'Negative marks must be non-negative and have at most 2 decimal places.');
  }
  if (value.negative_marking && negativeMarks > marksPerQuestion) {
    return draftFieldFailure('negative_marks', value.negative_marks, 'A value no greater than marks_per_question.', 'Negative marks cannot exceed marks per question.');
  }
  if (!value.negative_marking && negativeMarks !== 0) {
    return draftFieldFailure('negative_marks', value.negative_marks, '0 when negative marking is disabled.', 'Negative marks must be 0 when negative marking is disabled.');
  }

  if (
    !['after_submission', 'after_quiz', 'manual'].includes(String(value.result_release)) ||
    (value.answer_feedback_release !== undefined &&
      !['immediate', 'after_attempt'].includes(String(value.answer_feedback_release))) ||
    typeof value.shuffle_options !== 'boolean' ||
    (value.start_mode !== undefined && !['manual', 'auto'].includes(String(value.start_mode)))
  ) {
    const field = !['after_submission', 'after_quiz', 'manual'].includes(String(value.result_release))
      ? 'result_release'
      : value.answer_feedback_release !== undefined && !['immediate', 'after_attempt'].includes(String(value.answer_feedback_release))
        ? 'answer_feedback_release'
        : typeof value.shuffle_options !== 'boolean'
          ? 'shuffle_options'
          : 'start_mode';
    return draftFieldFailure(field, value[field], 'A supported quiz configuration value.', 'One or more quiz configuration values are invalid.');
  }

  let fullscreenReasonDeadlineSeconds: number | undefined;
  if (value.fullscreen_reason_deadline_seconds !== undefined && value.fullscreen_reason_deadline_seconds !== null) {
    const deadlineNum = finiteNumber(value.fullscreen_reason_deadline_seconds);
    if (deadlineNum === null || !Number.isInteger(deadlineNum) || deadlineNum < 30 || deadlineNum > 3600) {
    return draftFieldFailure(
      'fullscreen_reason_deadline_seconds',
      value.fullscreen_reason_deadline_seconds,
      'A whole number from 30 through 3600.',
      'Fullscreen reason submission deadline must be a whole number of seconds between 30 and 3600.',
    );
    }
    fullscreenReasonDeadlineSeconds = deadlineNum;
  }

  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      college_id: collegeId,
      title,
      description,
      subject,
      instructions,
      audience,
      attempt_duration_minutes: attemptDurationMinutes,
      scheduled_start_at: scheduledStartAt,
      scheduled_end_at: scheduledEndAt,
      total_marks: Math.round(totalMarks * 100) / 100,
      question_count: questionCount,
      marks_per_question: Math.round(marksPerQuestion * 100) / 100,
      negative_marking: value.negative_marking,
      negative_marks: Math.round(negativeMarks * 100) / 100,
      result_release: value.result_release as LiveQuizResultRelease,
      answer_feedback_release: value.answer_feedback_release === 'immediate' ? 'immediate' : 'after_attempt',
      shuffle_options: value.shuffle_options,
      start_mode: (value.start_mode === 'auto' ? 'auto' : 'manual') as LiveQuizStartMode,
      ...(fullscreenReasonDeadlineSeconds !== undefined
        ? { fullscreen_reason_deadline_seconds: fullscreenReasonDeadlineSeconds }
        : {}),
    },
  };
}

export function normalizeLiveQuizValue(value: string | null | undefined): string {
  return value?.trim().toLowerCase() || '';
}

export function isCollegeAudienceMatch(
  profileCollegeId: string | null | undefined,
  hostingCollegeId: string,
  audienceColleges?: string[] | null,
): boolean {
  const normProfile = (profileCollegeId || '').trim();
  if (!normProfile) return false;

  if (Array.isArray(audienceColleges) && audienceColleges.length > 0) {
    if (audienceColleges.some((c) => ['all', 'ALL', '*'].includes(c.trim()))) {
      return true;
    }
    return audienceColleges.some((c) => normalizeLiveQuizValue(c) === normalizeLiveQuizValue(normProfile));
  }

  if (hostingCollegeId === 'all' || hostingCollegeId === 'ALL' || hostingCollegeId === '*') {
    return true;
  }

  return normalizeLiveQuizValue(normProfile) === normalizeLiveQuizValue(hostingCollegeId);
}

export function matchesLiveQuizAudience(
  profile: LiveQuizStudentProfile | null | undefined,
  collegeId: string,
  audience: LiveQuizAudience,
): boolean {
  if (!profile) return false;

  const collegeMatches = isCollegeAudienceMatch(profile.college_id, collegeId, audience.colleges);
  if (!collegeMatches) return false;

  const effectiveDept = profile.department?.trim() || profile.branch?.trim() || '';
  if (
    !profile.usn?.trim() ||
    !effectiveDept ||
    !profile.year_of_study?.trim() ||
    !profile.division?.trim() ||
    !profile.semester?.trim()
  ) {
    return false;
  }

  const effectiveBranch = profile.branch ? profile.branch.trim() : (audience.branches.length > 0 ? null : effectiveDept);

  const values: Record<'departments' | 'years' | 'branches' | 'divisions' | 'semesters', string | null> = {
    departments: effectiveDept,
    years: profile.year_of_study,
    branches: effectiveBranch,
    divisions: profile.division,
    semesters: profile.semester,
  };
  return audienceFields.every((field) => {
    const selections = audience[field];
    if (!selections || selections.length === 0) return true;
    return selections.some((selection) => {
      if (field === 'departments' || field === 'branches') {
        return isDepartmentMatch(selection, values[field]);
      }
      if (field === 'years') {
        return isYearMatch(selection, values[field]);
      }
      if (field === 'semesters') {
        return isSemesterMatch(selection, values[field]);
      }
      return normalizeLiveQuizValue(selection) === normalizeLiveQuizValue(values[field]);
    });
  });
}

export function normalizeLiveQuizUsn(value: string | null | undefined): string {
  return value?.trim().toLowerCase() || '';
}

export function isLiveQuizUsnMatch(profileUsn: string | null | undefined, enteredUsn: string): boolean {
  const saved = normalizeLiveQuizUsn(profileUsn);
  return Boolean(saved && saved === normalizeLiveQuizUsn(enteredUsn));
}

const joinCodePattern = /^[A-HJ-NP-Z2-9]{12}$/;

export function normalizeLiveQuizJoinCode(value: string): string {
  return value.trim().toUpperCase();
}

export function isValidLiveQuizJoinCode(value: string): boolean {
  return joinCodePattern.test(normalizeLiveQuizJoinCode(value));
}

/**
 * Safely extracts a 12-character Live Quiz Arena join code from any scanned QR code payload,
 * which may be a full URL (with ?code=XYZ), a JSON payload, a query parameter string,
 * or a raw join code. Returns the normalized 12-character join code if valid, or null if invalid.
 */
export function extractLiveQuizJoinCode(decodedText: string): string | null {
  if (!decodedText || typeof decodedText !== 'string') return null;
  const trimmed = decodedText.trim();
  if (!trimmed) return null;

  // 1. Full URL check (e.g. https://.../live-quiz-arena?code=ABC123XYZ456 or http://localhost:5173/...)
  try {
    const url = new URL(trimmed);
    const codeParam = url.searchParams.get('code') || url.searchParams.get('joinCode') || url.searchParams.get('join_code');
    if (codeParam && isValidLiveQuizJoinCode(codeParam)) {
      return normalizeLiveQuizJoinCode(codeParam);
    }

    // Check path segments (e.g. /quizzes/ABC123XYZ456 or /join/ABC123XYZ456)
    const segments = url.pathname.split('/').filter(Boolean);
    for (const segment of segments) {
      if (isValidLiveQuizJoinCode(segment)) {
        return normalizeLiveQuizJoinCode(segment);
      }
    }
  } catch {
    // Not a full standard URL
  }

  // 2. Query string or partial URL (e.g. /live-quiz-arena?code=ABC123XYZ456 or ?code=ABC123XYZ456)
  const queryMatch = trimmed.match(/[?&](?:code|joinCode|join_code)=([A-Za-z0-9-]+)/i);
  if (queryMatch) {
    const matched = queryMatch[1];
    if (isValidLiveQuizJoinCode(matched)) {
      return normalizeLiveQuizJoinCode(matched);
    }
  }

  // 3. JSON payload (e.g. {"code": "ABC123XYZ456"})
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      const code = (parsed as Record<string, unknown>).code ||
                   (parsed as Record<string, unknown>).joinCode ||
                   (parsed as Record<string, unknown>).join_code;
      if (typeof code === 'string' && isValidLiveQuizJoinCode(code)) {
        return normalizeLiveQuizJoinCode(code);
      }
    }
  } catch {
    // Not JSON
  }

  // 4. Raw join code (e.g. ABC123XYZ456)
  if (isValidLiveQuizJoinCode(trimmed)) {
    return normalizeLiveQuizJoinCode(trimmed);
  }

  return null;
}

export const LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES = {
  missingCode: 'Enter the 12-character Live Quiz Code provided by your administrator.',
  invalidCode: 'The Live Quiz Code you entered is incorrect. Please check and try again.',
  quizUnavailable: 'This quiz is not currently available for participation.',
  outsideAudience: 'You are not eligible to join this quiz based on its audience restrictions.',
  alreadySubmitted: 'You have already submitted this quiz.',
  rateLimited: 'Too many incorrect attempts. Please try again later.',
  codeRequiredToJoin: 'A valid Live Quiz Code is required to join any quiz. Bypassing code verification is not permitted.',
  codeRequiredToBegin: 'A valid Live Quiz Code is required to join this quiz before starting an attempt.',
} as const;

export function validateLiveQuizCodeInput(value: unknown):
  | { ok: true; value: string }
  | { ok: false; error: string } {
  if (typeof value !== 'string') {
    return { ok: false, error: LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode };
  }
  const clean = normalizeLiveQuizJoinCode(value).replace(/[-\s]/g, '');
  if (!isValidLiveQuizJoinCode(clean)) {
    return { ok: false, error: LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode };
  }
  return { ok: true, value: clean };
}

export class StudentJoinRateLimiter {
  private attempts = new Map<string, { count: number; firstAttempt: number; lockedUntil: number }>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;

  constructor(maxAttempts = 5, windowMinutes = 15, lockoutMinutes = 15) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMinutes * 60 * 1000;
    this.lockoutMs = lockoutMinutes * 60 * 1000;
  }

  check(userId: string, now = Date.now()): { allowed: boolean; retryAfterSeconds?: number } {
    const record = this.attempts.get(userId);
    if (!record) return { allowed: true };
    if (record.lockedUntil > now) {
      const remaining = Math.ceil((record.lockedUntil - now) / 1000);
      return { allowed: false, retryAfterSeconds: remaining };
    }
    if (now - record.firstAttempt > this.windowMs) {
      this.attempts.delete(userId);
      return { allowed: true };
    }
    return { allowed: true };
  }

  recordFailure(userId: string, now = Date.now()): { locked: boolean; count: number } {
    let record = this.attempts.get(userId);
    if (!record || now - record.firstAttempt > this.windowMs) {
      record = { count: 1, firstAttempt: now, lockedUntil: 0 };
    } else {
      record.count += 1;
    }
    if (record.count >= this.maxAttempts) {
      record.lockedUntil = now + this.lockoutMs;
    }
    this.attempts.set(userId, record);
    return { locked: record.lockedUntil > now, count: record.count };
  }

  reset(userId: string): void {
    this.attempts.delete(userId);
  }
}

export const globalStudentJoinRateLimiter = new StudentJoinRateLimiter(5, 15, 15);

export type ProvisionParseResult =
  | { ok: true; value: LiveQuizStudentProvisionInput }
  | { ok: false; error: string };

export function parseLiveQuizStudentProvisionInput(value: unknown): ProvisionParseResult {
  if (!isRecord(value)) return { ok: false, error: 'Student academic details are required.' };
  const userId = boundedText(value.user_id, 64, true);
  const collegeId = boundedText(value.college_id, 128, true);
  const usn = boundedText(value.usn, 100, true);
  const department = boundedText(value.department, 120, true);
  const year = boundedText(value.year_of_study, 80, true);
  const branch = boundedText(value.branch, 120, true);
  const division = boundedText(value.division, 80, true);
  const semester = boundedText(value.semester, 80, true);

  if (
    !userId ||
    !uuidPattern.test(userId) ||
    !collegeId ||
    !usn ||
    !department ||
    !year ||
    !branch ||
    !division ||
    !semester
  ) {
    return { ok: false, error: 'Enter a valid student account ID and all required academic fields.' };
  }

  return {
    ok: true,
    value: {
      user_id: userId,
      college_id: collegeId,
      usn,
      department,
      year_of_study: year,
      branch,
      division,
      semester,
    },
  };
}

export const ADMIN_SECRET_CODE_LENGTH = 12;
export const ADMIN_MAX_FAILED_ATTEMPTS = 5;
export const ADMIN_LOCKOUT_MINUTES = 30;
export const ADMIN_RATE_LIMIT_WINDOW_MINUTES = 15;

const secretCodeCharset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export async function hashAdminCode(code: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(`${code}:${salt}`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function generateAdminSalt(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

export interface AdminGetSecretOptionsOutput {
  options: string[];
  college_id: string;
  college_name: string;
  already_configured?: boolean;
  department?: string;
}

export interface AdminSelectSecretInput {
  selected_secret: string;
  college_id?: string;
  is_custom?: boolean;
}

export interface AdminSelectSecretOutput {
  success: true;
  message: string;
}

export interface AdminSecretStatusOutput {
  configured: boolean;
  masked_code: string;
  last_changed_at: string | null;
  college_id: string;
  college_name: string;
  full_name?: string;
  department?: string;
  admin_id?: string;
  identity_complete?: boolean;
}

export interface AdminChangeSecretInput {
  college_id?: string;
  password?: string;
  current_secret_code?: string;
  new_secret: string;
  is_custom?: boolean;
}

export interface AdminChangeSecretOutput {
  success: boolean;
  message: string;
  last_changed_at: string;
  secret_code?: string;
}

export interface AdminUpdateProfileInput {
  full_name: string;
  department: string;
  admin_id: string;
  college_id?: string;
}

export interface AdminUpdateProfileOutput {
  success: true;
  message: string;
  full_name: string;
  department: string;
  admin_id: string;
  identity_complete: boolean;
}

export function parseAdminUpdateProfileInput(value: unknown):
  | { ok: true; value: AdminUpdateProfileInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'Profile details are required.' };
  const rawFullName = typeof value.full_name === 'string' ? value.full_name : (typeof value.fullName === 'string' ? value.fullName : '');
  const fullName = rawFullName.trim();
  const department = typeof value.department === 'string' ? value.department.trim() : '';
  const rawAdminId = typeof value.admin_id === 'string' ? value.admin_id : (typeof value.adminId === 'string' ? value.adminId : '');
  const adminId = rawAdminId.trim();
  const rawCollegeId = typeof value.college_id === 'string' ? value.college_id : (typeof value.collegeId === 'string' ? value.collegeId : '');
  const collegeId = rawCollegeId.trim() || undefined;

  if (!fullName) return { ok: false, error: 'Full name is required.' };
  if (fullName.length < 2 || fullName.length > 100) {
    return { ok: false, error: 'Full name must be between 2 and 100 characters.' };
  }

  if (!department) return { ok: false, error: 'Department is required.' };
  if (department.length < 2 || department.length > 100) {
    return { ok: false, error: 'Department must be between 2 and 100 characters.' };
  }

  if (!adminId) return { ok: false, error: 'Admin ID is required.' };
  if (adminId.length < 3 || adminId.length > 50) {
    return { ok: false, error: 'Admin ID must be between 3 and 50 characters.' };
  }

  // Reject invalid characters in Admin ID
  if (!/^[A-Za-z0-9\-_/]+$/.test(adminId)) {
    return { ok: false, error: 'Admin ID may only contain letters, numbers, hyphens, and slashes.' };
  }

  return {
    ok: true,
    value: {
      full_name: fullName,
      department: department,
      admin_id: normalizeAdminId(adminId),
      college_id: collegeId,
    },
  };
}

export const DEPARTMENT_SHORTCUTS: Record<string, string> = {
  'Computer Science': 'CSE',
  'Computer Science and Engineering': 'CSE',
  'Computer Science & Engineering': 'CSE',
  'Computer Science and Engineering (CSE)': 'CSE',
  'CS & E': 'CSE',
  'Information Science': 'ISE',
  'Information Science and Engineering': 'ISE',
  'Information Science & Engineering': 'ISE',
  'Information Science and Engineering (ISE)': 'ISE',
  'IS & E': 'ISE',
  'Electronics and Communication': 'ECE',
  'Electronics and Communication Engineering': 'ECE',
  'Electronics & Communication': 'ECE',
  'Electronics & Communication Engineering': 'ECE',
  'Electronics and Communication Engineering (ECE)': 'ECE',
  'Electrical and Electronics': 'EEE',
  'Electrical and Electronics Engineering': 'EEE',
  'Electrical & Electronics': 'EEE',
  'Electrical & Electronics Engineering': 'EEE',
  'Electrical and Electronics Engineering (EEE)': 'EEE',
  'Mechanical': 'ME',
  'Mechanical Engineering': 'ME',
  'Mechanical Engineering (ME)': 'ME',
  'Civil': 'CE',
  'Civil Engineering': 'CE',
  'Civil Engineering (CE)': 'CE',
  'Artificial Intelligence': 'AIML',
  'Artificial Intelligence and Machine Learning': 'AIML',
  'Artificial Intelligence & Machine Learning': 'AIML',
  'Artificial Intelligence and Machine Learning (AIML)': 'AIML',
  'Artificial Intelligence and Machine Learning (AI & ML)': 'AIML',
  'AI & ML': 'AIML',
  'AI/ML': 'AIML',
  'AI and ML': 'AIML',
  'AI-ML': 'AIML',
  'Artificial Intelligence and Data Science': 'AIDS',
  'Artificial Intelligence & Data Science': 'AIDS',
  'Artificial Intelligence and Data Science (AIDS)': 'AIDS',
  'Artificial Intelligence and Data Science (AI & DS)': 'AIDS',
  'AI & DS': 'AIDS',
  'AI/DS': 'AIDS',
  'AI and DS': 'AIDS',
  'Computer Science and Design': 'CSD',
  'Computer Science and Design (CSD)': 'CSD',
  'Biotechnology': 'BT',
  'Biotechnology (BT)': 'BT',
  'Chemical Engineering': 'CHE',
  'Chemical Engineering (CHE)': 'CHE',
  'Aeronautical Engineering': 'AE',
  'Aeronautical Engineering (AE)': 'AE',
  'Aerospace Engineering': 'ASE',
  'Aerospace Engineering (ASE)': 'ASE',
  'Automobile Engineering': 'AU',
  'Automobile Engineering (AU)': 'AU',
  'Data Science': 'DS',
  'Data Science (DS)': 'DS',
  'Cyber Security': 'CYS',
  'Cyber Security (CYS)': 'CYS',
  'Electronics and Instrumentation Engineering': 'EIE',
  'Electronics and Instrumentation Engineering (EIE)': 'EIE',
  'Industrial Engineering and Management': 'IEM',
  'Industrial Engineering and Management (IEM)': 'IEM',
  'Robotics and Automation': 'ROB',
  'Robotics and Automation (ROB)': 'ROB',
  'Computer Science and Business Systems': 'CSBS',
  'Computer Science and Business Systems (CSBS)': 'CSBS',
  'Computer Science and Engineering (Cyber Security)': 'CSE-CS',
  'Computer Science and Engineering (Internet of Things)': 'CSE-IOT',
  'Industrial Engineering': 'IE',
  'Biomedical Engineering': 'BME',
  'Instrumentation and Control Engineering': 'ICE',
  'Environmental Engineering': 'ENV',
  'Mining Engineering': 'MIN',
  'Petroleum Engineering': 'PET',
  'Agricultural Engineering': 'AGR',
  'Textile Engineering': 'TEX',
  'Food Technology': 'FT',
  'Electronics Engineering': 'EE',
  'Metallurgical Engineering': 'MET',
  'Mechatronics Engineering': 'MCT',
};

export function getDepartmentShortcut(department?: string | null): string {
  if (!department) return 'SEC';
  const trimmed = department.trim();
  if (!trimmed) return 'SEC';

  const knownShortcuts = new Set(Object.values(DEPARTMENT_SHORTCUTS));
  knownShortcuts.add('SEC');
  knownShortcuts.add('ADM');
  const upper = trimmed.toUpperCase();
  if (knownShortcuts.has(upper)) return upper;

  // Check exact case-insensitive match first so full specialized names (e.g. Cyber Security, IoT, Industrial Engineering)
  // are never shadowed by shorter prefixes.
  for (const [fullName, abbr] of Object.entries(DEPARTMENT_SHORTCUTS)) {
    if (fullName.toLowerCase() === trimmed.toLowerCase()) return abbr;
  }

  // Exact normalized '&' vs 'and' match before falling back to compact or prefix matching
  const normalizedMatch = trimmed.toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  for (const [fullName, abbr] of Object.entries(DEPARTMENT_SHORTCUTS)) {
    const normFull = fullName.toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
    if (normFull === normalizedMatch) {
      return abbr;
    }
  }

  // Check compact uppercase without punctuation (e.g. "AI & ML" -> "AIML", "CS & E" -> "CSE")
  const compact = upper.replace(/[^A-Z]/g, '');
  if (compact && knownShortcuts.has(compact)) return compact;

  // Handle '&' and case variations with word-boundary or parenthesized prefix
  for (const [fullName, abbr] of Object.entries(DEPARTMENT_SHORTCUTS)) {
    const normFull = fullName.toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
    if (
      normalizedMatch.startsWith(normFull + ' ') ||
      normalizedMatch.startsWith(normFull + '(') ||
      normFull.startsWith(normalizedMatch + ' ') ||
      normFull.startsWith(normalizedMatch + '(')
    ) {
      return abbr;
    }
  }

  // Do not invent shortcuts: fallback to neutral SEC
  return 'SEC';
}

export const CANONICAL_DEPARTMENT_LABELS: Record<string, string> = {
  CSE: 'Computer Science and Engineering (CSE)',
  ISE: 'Information Science and Engineering (ISE)',
  ECE: 'Electronics and Communication Engineering (ECE)',
  EEE: 'Electrical and Electronics Engineering (EEE)',
  ME: 'Mechanical Engineering (ME)',
  CE: 'Civil Engineering (CE)',
  AIML: 'Artificial Intelligence and Machine Learning (AI & ML)',
  AIDS: 'Artificial Intelligence and Data Science (AI & DS)',
  CSD: 'Computer Science and Design (CSD)',
  'CSE-CS': 'Computer Science and Engineering (Cyber Security)',
  'CSE-IOT': 'Computer Science and Engineering (Internet of Things)',
  BT: 'Biotechnology (BT)',
  CHE: 'Chemical Engineering',
  AE: 'Aeronautical Engineering (AE)',
  ASE: 'Aerospace Engineering (ASE)',
  AU: 'Automobile Engineering (AU)',
  BME: 'Biomedical Engineering',
  DS: 'Data Science (DS)',
  CYS: 'Cyber Security (CYS)',
  EIE: 'Electronics and Instrumentation Engineering (EIE)',
  IEM: 'Industrial Engineering and Management (IEM)',
  IE: 'Industrial Engineering',
  ICE: 'Instrumentation and Control Engineering',
  ENV: 'Environmental Engineering',
  MIN: 'Mining Engineering',
  PET: 'Petroleum Engineering',
  AGR: 'Agricultural Engineering',
  TEX: 'Textile Engineering',
  FT: 'Food Technology',
  EE: 'Electronics Engineering',
  MET: 'Metallurgical Engineering',
  MCT: 'Mechatronics Engineering',
  ROB: 'Robotics and Automation (ROB)',
  CSBS: 'Computer Science and Business Systems (CSBS)',
};

/**
 * Normalizes, repairs accidental duplications (e.g. "Computer Science and EngineeringComputer Science and Engineering (CSE)"),
 * and resolves standard departments to canonical display format while leaving custom/dynamic departments intact.
 */
export function cleanDepartmentLabel(department?: string | null): string {
  if (!department) return '';
  let str = department.trim();
  if (!str) return '';

  // 1. Detect and repair duplicate concatenation (e.g. "Computer Science and EngineeringComputer Science and Engineering (CSE)")
  // Direct repetition of string:
  const duplicateRepeat = str.match(/^(.{4,})\1(\s*\(.*\))?$/i);
  if (duplicateRepeat) {
    str = (duplicateRepeat[1] + (duplicateRepeat[2] || '')).trim();
  }

  // Repetition of base name before a parenthesized code (e.g. "XYZXYZ (CSE)"):
  const parenIdx = str.lastIndexOf('(');
  if (parenIdx > 0 && str.endsWith(')')) {
    const beforeParen = str.slice(0, parenIdx).trim();
    const parenContent = str.slice(parenIdx);
    const half = Math.floor(beforeParen.length / 2);
    for (let len = 4; len <= half; len++) {
      const p1 = beforeParen.slice(0, beforeParen.length - len).trim();
      const p2 = beforeParen.slice(beforeParen.length - len).trim();
      if (p1.toLowerCase() === p2.toLowerCase()) {
        str = `${p2} ${parenContent}`.trim();
        break;
      }
    }
  }

  // 2. Map known departments to canonical standardized label
  const shortcut = getDepartmentShortcut(str);
  if (shortcut && shortcut !== 'SEC' && CANONICAL_DEPARTMENT_LABELS[shortcut]) {
    return CANONICAL_DEPARTMENT_LABELS[shortcut];
  }

  // 3. For custom / dynamic departments (e.g. "Marine Engineering"):
  // Clean extra spaces and return dynamic name intact
  return str.replace(/\s+/g, ' ');
}

/**
 * Checks whether two department representations refer to the same academic department.
 * Matches exact strings, normalized strings, canonical labels, base names (ignoring parenthetical code), and shortcuts.
 */
export function isDepartmentMatch(deptA?: string | null, deptB?: string | null): boolean {
  if (!deptA || !deptB) return false;
  const a = deptA.trim();
  const b = deptB.trim();
  if (!a || !b) return false;

  // Exact case-insensitive match
  if (a.toLowerCase() === b.toLowerCase()) return true;

  // Normalized value match
  if (normalizeLiveQuizValue(a) === normalizeLiveQuizValue(b)) return true;

  // Canonical label match
  const cleanA = cleanDepartmentLabel(a).toLowerCase();
  const cleanB = cleanDepartmentLabel(b).toLowerCase();
  if (cleanA && cleanB && cleanA === cleanB) return true;

  // Known shortcut match: reject immediately if both map to distinct canonical departments
  const scA = getDepartmentShortcut(a);
  const scB = getDepartmentShortcut(b);
  if (scA !== 'SEC' && scB !== 'SEC') {
    return scA === scB;
  }

  // Base name match (stripping any parenthetical code)
  const baseA = a.replace(/\s*\([^)]*\)$/, '').trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  const baseB = b.replace(/\s*\([^)]*\)$/, '').trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  if (baseA && baseB && (baseA === baseB || baseA.startsWith(baseB) || baseB.startsWith(baseA))) {
    return true;
  }

  return false;
}

/**
 * Takes a list of raw department strings, cleans duplicate prefixes, canonicalizes known departments,
 * preserves custom departments, and deduplicates using stable academic identifiers.
 */
export function uniqueDepartments(departments: Array<string | null | undefined>): string[] {
  const map = new Map<string, string>();
  for (const raw of departments) {
    if (!raw) continue;
    const cleaned = cleanDepartmentLabel(raw);
    if (!cleaned) continue;

    const shortcut = getDepartmentShortcut(cleaned);
    const key = shortcut !== 'SEC' ? shortcut : normalizeLiveQuizValue(cleaned);
    if (!map.has(key)) {
      map.set(key, cleaned);
    }
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

export function isYearMatch(yearA: string | null | undefined, yearB: string | null | undefined): boolean {
  if (!yearA || !yearB) return false;
  const a = yearA.trim().toLowerCase();
  const b = yearB.trim().toLowerCase();
  if (a === b) return true;
  const numA = a.match(/\d+/)?.[0];
  const numB = b.match(/\d+/)?.[0];
  if (numA && numB && numA === numB) return true;
  return false;
}

export function isSemesterMatch(semA: string | null | undefined, semB: string | null | undefined): boolean {
  if (!semA || !semB) return false;
  const a = semA.trim().toLowerCase();
  const b = semB.trim().toLowerCase();
  if (a === b) return true;
  const numA = a.match(/\d+/)?.[0];
  const numB = b.match(/\d+/)?.[0];
  if (numA && numB && numA === numB) return true;
  return false;
}

export function formatYearLabel(yr: string | null | undefined): string {
  if (!yr) return 'All Years';
  const trimmed = yr.trim();
  if (!trimmed) return 'All Years';
  if (trimmed === '1') return '1st Year';
  if (trimmed === '2') return '2nd Year';
  if (trimmed === '3') return '3rd Year';
  if (trimmed === '4') return '4th Year';
  return trimmed;
}

export function formatDivisionLabel(div: string | null | undefined): string {
  if (!div) return 'All Divisions';
  const trimmed = div.trim();
  if (!trimmed) return 'All Divisions';
  if (/^division\s+/i.test(trimmed)) {
    return trimmed;
  }
  return `Division ${trimmed}`;
}

export function formatSemesterLabel(sem: string | null | undefined): string {
  if (!sem) return 'All Semesters';
  const trimmed = sem.trim();
  if (!trimmed) return 'All Semesters';
  return trimmed;
}

export function resolveAudienceCollegeLabel(
  audienceScope: string | null | undefined,
  registeredColleges: readonly { id: string; name: string }[] = [],
  adminColleges: readonly { id: string; name: string }[] = [],
): string {
  if (!audienceScope || audienceScope === 'all') {
    return 'All Registered Colleges';
  }
  const matched = registeredColleges.find((c) => c.id === audienceScope)
    || adminColleges.find((c) => c.id === audienceScope);
  return matched?.name || 'Selected College';
}

export function buildActiveAudienceFilterText(
  audienceScope: string | null | undefined,
  registeredColleges: readonly { id: string; name: string }[],
  adminColleges: readonly { id: string; name: string }[] = [],
  departments: readonly string[] = [],
  years: readonly string[] = [],
  divisions: readonly string[] = [],
  semesters: readonly string[] = [],
): string {
  return [
    resolveAudienceCollegeLabel(audienceScope, registeredColleges, adminColleges),
    departments.length ? departments.join(', ') : 'All Departments',
    years.length ? formatYearLabel(years[0]) : 'All Years',
    divisions.length ? formatDivisionLabel(divisions[0]) : 'All Divisions',
    semesters.length ? formatSemesterLabel(semesters[0]) : 'All Semesters',
  ].join(' · ');
}

export function getDraftAudienceScope(audienceColleges?: string[] | null, defaultCollegeId = ''): string {
  const collegesList = audienceColleges || [];
  const isAll = collegesList.length === 0 || collegesList.some((c) => ['all', 'ALL', '*'].includes(c.trim()));
  return isAll ? 'all' : (collegesList[0] || defaultCollegeId);
}

export function buildDraftAudienceColleges(audienceScope: string | null | undefined, defaultCollegeId = ''): string[] {
  const isAll = !audienceScope || audienceScope === 'all';
  return isAll ? ['all'] : [audienceScope || defaultCollegeId];
}

export function shouldShowBranchField(
  departments: Array<string | null | undefined>,
  branches: Array<string | null | undefined>
): boolean {
  const cleanBranches = (branches || []).map((b) => (b || '').trim()).filter(Boolean);
  if (cleanBranches.length === 0) return false;

  const cleanDepartments = (departments || []).map((d) => (d || '').trim()).filter(Boolean);
  if (cleanDepartments.length === 0) return true;

  // If every non-empty branch matches a department in cleanDepartments,
  // then the branch filter is completely redundant with department.
  const allBranchesRedundant = cleanBranches.every((branch) => {
    return cleanDepartments.some((dept) => isDepartmentMatch(dept, branch));
  });

  return !allBranchesRedundant;
}

export function generateCryptoSecretComponent(length = 2): string {
  const charset = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => charset[b % charset.length]).join('');
  }
  let res = '';
  for (let i = 0; i < length; i++) {
    res += charset[Math.floor(Math.random() * charset.length)];
  }
  return res;
}

export function normalizeAdminSecretCode(code: string): string {
  return (code || '').trim().replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

// Current credentials use the canonical form. Also try the trimmed original and
// its uppercase separator-preserving form for legacy credentials written before
// all secret creation paths normalized their input.
export function getAdminSecretCodeHashInputs(code: string): string[] {
  const trimmed = (code || '').trim();
  return [...new Set([
    normalizeAdminSecretCode(trimmed),
    trimmed.toUpperCase(),
    trimmed,
  ].filter(Boolean))];
}

export function normalizeAdminId(id: string): string {
  return (id || '').trim().toUpperCase();
}

export function formatAdminSecretCode(code: string): string {
  const clean = normalizeAdminSecretCode(code);
  if (clean.length !== ADMIN_SECRET_CODE_LENGTH) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
}

function sanitizeSecretPart(value?: string, maxLen = 16): string {
  return (value || '')
    .trim()
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, maxLen);
}

export function validateAdminSecretCode(code: string): boolean {
  if (!code || typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (!trimmed) return false;

  // Whitespace is strictly rejected within secret codes
  if (/\s/.test(trimmed)) return false;

  // Allowed characters: uppercase letters (A-Z), lowercase letters (a-z), numbers (0-9), hyphen (-), and underscore (_)
  if (!/^[A-Za-z0-9-_]+$/.test(trimmed)) return false;

  // Normalized clean alphanumeric representation
  const clean = normalizeAdminSecretCode(trimmed);
  if (clean.length < 4 || clean.length > 64) return false;

  // Reject consecutive separators (e.g. "--", "__", "-_", "_-")
  if (/[-_]{2,}/.test(trimmed)) return false;

  // Reject leading or trailing separators (e.g. "-CODE", "CODE-", "_CODE", "CODE_")
  if (/^[-_]|[-_]$/.test(trimmed)) return false;

  // If code contains hyphens or underscores, ensure every segment is between 1 and 30 chars
  const segments = trimmed.split(/[-_]/);
  if (segments.some((seg) => seg.length === 0 || seg.length > 30)) return false;

  return true;
}

const COMMON_SECRETS_BLACKLIST = new Set([
  'PASSWORD',
  'PASSWORD123',
  'ADMIN123',
  'ADMINISTRATOR',
  'ADMINADMIN',
  'STUDYMATE',
  'STUDYMATE123',
  '12345678',
  '123456789',
  '1234567890',
  'QWERTY123',
  'SECRET123',
  'COLLEGE123',
  'WELCOME123',
  'LETMEIN123',
  'CHANGEME',
]);

export function validateCustomAdminSecret(secret: string): {
  valid: boolean;
  ok: boolean;
  message?: string;
  error?: string;
} {
  if (!secret || typeof secret !== 'string') {
    const err = 'Custom secret code is required.';
    return { valid: false, ok: false, message: err, error: err };
  }
  const trimmed = secret.trim();
  if (trimmed.length < 8) {
    const err = 'Custom secret code must be at least 8 characters long.';
    return { valid: false, ok: false, message: err, error: err };
  }
  if (trimmed.length > 64) {
    const err = 'Custom secret code must not exceed 64 characters.';
    return { valid: false, ok: false, message: err, error: err };
  }
  if (/\s/.test(trimmed)) {
    const err = 'Custom secret code must not contain spaces.';
    return { valid: false, ok: false, message: err, error: err };
  }
  if (!validateAdminSecretCode(trimmed)) {
    const err = 'Custom secret contains invalid characters. Use letters, numbers, hyphens (-), and underscores (_) only.';
    return { valid: false, ok: false, message: err, error: err };
  }

  // Must contain both letters and digits
  const hasLetter = /[a-zA-Z]/.test(trimmed);
  const hasDigit = /[0-9]/.test(trimmed);
  if (!hasLetter || !hasDigit) {
    const err = 'Custom secret code must contain both letters and numbers for adequate strength.';
    return { valid: false, ok: false, message: err, error: err };
  }

  const clean = normalizeAdminSecretCode(trimmed);
  if (clean.length < 8) {
    const err = 'Custom secret code must contain at least 8 alphanumeric characters.';
    return { valid: false, ok: false, message: err, error: err };
  }

  if (COMMON_SECRETS_BLACKLIST.has(clean)) {
    const err = 'This secret code is too common or easily guessed. Please choose a more complex secret.';
    return { valid: false, ok: false, message: err, error: err };
  }

  if (/^(.)\1+$/.test(clean)) {
    const err = 'Custom secret code cannot consist of the same repeated character.';
    return { valid: false, ok: false, message: err, error: err };
  }

  if (
    '0123456789012345'.includes(clean) ||
    '9876543210987654'.includes(clean) ||
    /012345|123456|234567|345678|456789|567890|987654|876543|765432|654321/i.test(clean) ||
    /abcdef|bcdefg|cdefgh|qwerty|asdfgh/i.test(clean)
  ) {
    const err = 'Custom secret code cannot contain predictable or numerical sequences.';
    return { valid: false, ok: false, message: err, error: err };
  }

  return { valid: true, ok: true };
}

export function extractAdminNameToken(fullName: string): string {
  if (!fullName || typeof fullName !== 'string') return '';
  const clean = fullName.trim();
  if (!clean) return '';

  // Remove common academic/professional titles (Dr., Prof., etc.)
  const titleRegex = /^(dr|prof|mr|mrs|ms|shri|smt)\.?\s+/i;
  const stripped = clean.replace(titleRegex, '').trim();

  // Split into words by whitespace, dots, or hyphens
  const words = stripped.split(/[\s.\-_]+/).filter((w) => /[a-zA-Z0-9]/.test(w));
  if (words.length === 0) return '';

  if (words.length >= 2) {
    // If multi-word, use uppercase initials of all significant words
    const initials = words
      .map((w) => w.replace(/[^a-zA-Z0-9]/g, '')[0])
      .filter(Boolean)
      .join('')
      .toUpperCase();
    if (initials.length >= 2) return initials;
  }

  // Single word: use uppercase clean word up to 8 characters
  return words[0].replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
}

export function extractAdminDeptToken(department: string): string {
  if (!department || typeof department !== 'string') return '';
  const clean = department.trim();
  if (!clean) return '';

  return getDepartmentShortcut(clean);
}

export function extractAdminIdToken(adminId: string): string {
  if (!adminId || typeof adminId !== 'string') return '';
  const clean = adminId.trim().toUpperCase();
  if (!clean) return '';

  const formatted = clean
    .replace(/[\s_]+/g, '-')
    .replace(/[^A-Z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');

  return formatted;
}

export function generateIdentityBasedAdminSecret(
  fullName: string,
  department: string,
  adminId: string
): string {
  const nameToken = extractAdminNameToken(fullName);
  const deptToken = extractAdminDeptToken(department);
  const idToken = extractAdminIdToken(adminId);

  if (!nameToken) {
    throw new Error('Admin full name is required to generate an identity-based secret code.');
  }
  if (!deptToken) {
    throw new Error('Admin department is required to generate an identity-based secret code.');
  }
  if (!idToken) {
    throw new Error('Admin ID is required to generate an identity-based secret code.');
  }

  // Consistent, readable format: <NAME_TOKEN>-<DEPT_TOKEN>-<ADMIN_ID_TOKEN>
  // If idToken already starts with the deptToken (e.g. CSE-024), avoid immediate double DEPT
  if (idToken.startsWith(`${deptToken}-`)) {
    return `${nameToken}-${idToken}`;
  }

  return `${nameToken}-${deptToken}-${idToken}`;
}

export function generateAdminSecretCode(prefix = 'BEC'): string {
  // Retained for backwards compatibility if needed, but deterministic
  return `${prefix}-ADMIN-SEC-001`;
}

export function generateThreeSecretOptions(
  name?: string,
  adminId?: string,
  department?: string,
  collegeNameOrId?: string
): string[] {
  const cleanName = (name || '').trim();
  const cleanDept = (department || '').trim();
  const cleanId = (adminId || '').trim();

  const nameToken = extractAdminNameToken(cleanName) || 'ADMIN';
  const deptToken = extractAdminDeptToken(cleanDept) || 'SEC';
  const idToken = extractAdminIdToken(cleanId) || '001';

  // Extract clean compact ID if idToken has embedded department (e.g. BEC-CSE-024 -> BEC024)
  let compactId = idToken;
  if (deptToken && deptToken !== 'SEC') {
    if (compactId.includes(`-${deptToken}-`)) {
      compactId = compactId.replace(new RegExp(`-${deptToken}-`, 'g'), '');
    } else if (compactId.endsWith(`-${deptToken}`)) {
      compactId = compactId.slice(0, -(deptToken.length + 1));
    }
  }

  // Determine Department or College token for Options 2 & 3
  let deptOrCollegeToken = deptToken;
  if (deptToken === 'SEC' && collegeNameOrId) {
    const cleanCol = collegeNameOrId.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanCol.includes('BEC')) {
      deptOrCollegeToken = 'BEC';
    } else {
      const match = cleanCol.replace(/^COL/, '');
      deptOrCollegeToken = match.slice(0, 4) || 'SEC';
    }
  }

  // Option 1: Name + Admin ID (e.g. RMC-BEC024)
  let opt1 = `${nameToken}-${compactId}`;
  if (!validateAdminSecretCode(opt1)) {
    opt1 = `${nameToken}-${idToken}`;
  }

  // Option 2: Name + Department/College (e.g. RMC-CSE)
  let opt2 = `${nameToken}-${deptOrCollegeToken}`;
  if (normalizeAdminSecretCode(opt2).length < 5) {
    const titleRegex = /^(dr|prof|mr|mrs|ms|shri|smt)\.?\s+/i;
    const stripped = cleanName.replace(titleRegex, '').trim();
    const firstName = stripped.split(/[\s.\-_]+/)[0]?.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (firstName && firstName.length >= 3) {
      opt2 = `${firstName}-${deptOrCollegeToken}`;
    }
  }

  // Option 3: Admin ID + Department/College (e.g. BEC024-CSE)
  let opt3 = `${compactId}-${deptOrCollegeToken}`;
  if (!validateAdminSecretCode(opt3)) {
    opt3 = `${idToken}-${deptOrCollegeToken}`;
  }

  const uniqueOptions = new Set<string>();
  if (validateAdminSecretCode(opt1)) uniqueOptions.add(opt1);
  if (validateAdminSecretCode(opt2)) uniqueOptions.add(opt2);
  if (validateAdminSecretCode(opt3)) uniqueOptions.add(opt3);

  // Fallbacks to guarantee exactly 3 distinct valid options in any scenario
  if (uniqueOptions.size < 3) {
    const alt1 = `${nameToken}-${deptToken}-${compactId}`;
    if (validateAdminSecretCode(alt1)) uniqueOptions.add(alt1);
  }
  if (uniqueOptions.size < 3) {
    const alt2 = `${nameToken}-BEC-${compactId}`;
    if (validateAdminSecretCode(alt2)) uniqueOptions.add(alt2);
  }
  if (uniqueOptions.size < 3) {
    const alt3 = `${compactId}-BEC-${deptToken}`;
    if (validateAdminSecretCode(alt3)) uniqueOptions.add(alt3);
  }
  if (uniqueOptions.size < 3) {
    const alt4 = `${nameToken}-ADMIN-${compactId}`;
    if (validateAdminSecretCode(alt4)) uniqueOptions.add(alt4);
  }

  return Array.from(uniqueOptions).slice(0, 3);
}

/* ========================================================================
   Student Academic Request Types and Validators
   ======================================================================== */

export type StudentRequestStatus = 'pending' | 'approved' | 'rejected';

export interface LiveQuizStudentAcademicRequest {
  id: string;
  user_id: string;
  college_id: string;
  full_name: string;
  email: string;
  usn: string;
  department: string;
  year_of_study: string;
  branch: string;
  division: string;
  semester: string;
  status: StudentRequestStatus;
  rejection_reason?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudentSubmitAcademicRequestInput {
  host_admin_id?: string;
  college_id: string;
  college_name?: string;
  full_name?: string;
  usn: string;
  department: string;
  year_of_study: string;
  branch: string;
  division: string;
  semester: string;
}

function extractAcademicYearIndex(year: string): number | null {
  const match = year.match(/\b([1-4])(?:st|nd|rd|th)?\b/i) || year.match(/(\d+)/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return parsed >= 1 && parsed <= 4 ? parsed : null;
}

function extractSemesterIndex(semester: string): number | null {
  const match = semester.match(/\b([1-8])(?:st|nd|rd|th)?\b/i) || semester.match(/(\d+)/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return parsed >= 1 && parsed <= 8 ? parsed : null;
}

export function isAcademicYearSemesterCompatible(yearOfStudy: string, semester: string): boolean {
  const yearNum = extractAcademicYearIndex(yearOfStudy);
  const semNum = extractSemesterIndex(semester);
  if (yearNum === null || semNum === null) return true;
  return semNum === yearNum * 2 - 1 || semNum === yearNum * 2;
}

export function parseStudentSubmitAcademicRequestInput(value: unknown):
  | { ok: true; value: StudentSubmitAcademicRequestInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid academic request payload is required.' };

  const collegeId = boundedText(value.college_id, 128, true);
  const collegeName = boundedText(value.college_name, 200, true);
  const rawProvidedName = value.full_name !== undefined ? value.full_name : value.name;
  const fullName = rawProvidedName !== undefined ? boundedText(rawProvidedName, 120, true) : null;
  const usn = boundedText(value.usn, 32, true);
  const department = boundedText(value.department, 120, true);
  const yearOfStudy = boundedText(value.year_of_study, 40, true);
  const rawBranch = boundedText(value.branch, 80, true);
  const branch = rawBranch || department;
  const division = boundedText(value.division, 20, true);
  const semester = boundedText(value.semester, 40, true);

  if (rawProvidedName !== undefined && rawProvidedName !== null && !fullName) {
    return { ok: false, error: 'Full name cannot be blank.' };
  }
  if (!collegeId) {
    return { ok: false, error: 'Please select a valid college before submitting academic details.' };
  }
  if (!usn || usn.length < 3 || !/^[A-Za-z0-9][A-Za-z0-9\-\/ ]{1,30}[A-Za-z0-9]$/.test(usn)) {
    return { ok: false, error: 'Please enter a valid USN (at least 3 alphanumeric characters).' };
  }
  if (!department) {
    return { ok: false, error: 'Please select or enter your department.' };
  }
  if (!yearOfStudy) {
    return { ok: false, error: 'Please select your Year of Study.' };
  }
  if (!semester) {
    return { ok: false, error: 'Please select your Semester.' };
  }
  if (!isAcademicYearSemesterCompatible(yearOfStudy, semester)) {
    return { ok: false, error: 'Selected semester does not match the selected Year of Study.' };
  }
  if (!division || !branch) {
    return { ok: false, error: 'Please enter your division or section (e.g. A, B).' };
  }

  return {
    ok: true,
    value: {
      college_id: collegeId,
      ...(collegeName ? { college_name: collegeName } : {}),
      ...(fullName ? { full_name: fullName } : {}),
      usn: usn.toUpperCase(),
      department,
      year_of_study: yearOfStudy,
      branch,
      division: division.toUpperCase(),
      semester,
    },
  };
}

export interface AdminApproveStudentRequestInput {
  request_id: string;
  college_id: string;
}

export function parseAdminApproveStudentRequestInput(value: unknown):
  | { ok: true; value: AdminApproveStudentRequestInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid approval payload is required.' };
  const requestId = boundedText(value.request_id, 64, true);
  const collegeId = boundedText(value.college_id, 128, true);
  if (!requestId || !uuidPattern.test(requestId) || !collegeId) {
    return { ok: false, error: 'A valid request ID and college ID are required.' };
  }
  return { ok: true, value: { request_id: requestId, college_id: collegeId } };
}

export interface AdminRejectStudentRequestInput {
  request_id: string;
  college_id: string;
  rejection_reason?: string;
}

export function parseAdminRejectStudentRequestInput(value: unknown):
  | { ok: true; value: AdminRejectStudentRequestInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid rejection payload is required.' };
  const requestId = boundedText(value.request_id, 64, true);
  const collegeId = boundedText(value.college_id, 128, true);
  const reason = boundedText(value.rejection_reason, 500);
  if (!requestId || !uuidPattern.test(requestId) || !collegeId) {
    return { ok: false, error: 'A valid request ID and college ID are required.' };
  }
  return { ok: true, value: { request_id: requestId, college_id: collegeId, rejection_reason: reason || undefined } };
}

export type StudentCohortApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface AdminSetStudentCohortStatusInput {
  request_id: string;
  college_id: string;
  status: StudentCohortApprovalStatus;
  reason?: string;
}

export function parseAdminSetStudentCohortStatusInput(value: unknown):
  | { ok: true; value: AdminSetStudentCohortStatusInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid cohort status payload is required.' };
  const requestId = boundedText(value.request_id, 64, true);
  const collegeId = boundedText(value.college_id, 128, true);
  const statusRaw = boundedText(value.status, 20, true)?.toLowerCase();
  const reason = boundedText(value.reason, 500);

  if (!requestId || !uuidPattern.test(requestId) || !collegeId) {
    return { ok: false, error: 'A valid request ID and college ID are required.' };
  }
  if (!statusRaw || !['pending', 'approved', 'rejected'].includes(statusRaw)) {
    return { ok: false, error: 'Status must be pending, approved, or rejected.' };
  }
  return {
    ok: true,
    value: {
      request_id: requestId,
      college_id: collegeId,
      status: statusRaw as StudentCohortApprovalStatus,
      reason: reason || undefined,
    },
  };
}

export interface LiveQuizStudentRequestAuditLog {
  id: string;
  request_id: string;
  user_id: string;
  college_id: string;
  admin_id: string | null;
  previous_status: string;
  new_status: string;
  reason: string | null;
  created_at: string;
}

export interface AdminListStudentRequestAuditLogsInput {
  request_id: string;
  college_id: string;
}

export function parseAdminListStudentRequestAuditLogsInput(value: unknown):
  | { ok: true; value: AdminListStudentRequestAuditLogsInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid request ID and college ID are required.' };
  const requestId = boundedText(value.request_id, 64, true);
  const collegeId = boundedText(value.college_id, 128, true);
  if (!requestId || !uuidPattern.test(requestId) || !collegeId) {
    return { ok: false, error: 'A valid request ID and college ID are required.' };
  }
  return { ok: true, value: { request_id: requestId, college_id: collegeId } };
}

export type LiveQuizFullscreenIncidentStatus =
  | 'pending_reason'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'expired';

export interface LiveQuizFullscreenIncident {
  id: string;
  college_id: string;
  quiz_id: string;
  quiz_title?: string;
  attempt_id: string;
  participant_id: string;
  student_id: string;
  student_name?: string;
  student_usn?: string;
  incident_number: number;
  fullscreen_exited_at: string;
  reason_deadline_at: string;
  reason_submitted_at: string | null;
  elapsed_seconds: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline: boolean | null;
  student_reason: string | null;
  status: LiveQuizFullscreenIncidentStatus;
  admin_decision: 'approved' | 'rejected' | null;
  admin_id: string | null;
  admin_name?: string | null;
  admin_decision_reason: string | null;
  admin_decision_at: string | null;
  deduction_marks: number;
  reentry_approved_at: string | null;
  reentry_resumed_at: string | null;
  preserved_remaining_seconds: number;
  score_at_exit: number | null;
  quiz_total_marks?: number;
  original_score?: number | null;
  penalty_marks?: number;
  final_score?: number | null;
  created_at?: string;
  updated_at?: string;
}

export function formatElapsedDuration(totalSeconds: number | null | undefined): string {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '-';
  }
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

export function calculateDeductedFinalScore(originalScore: number, penaltyMarks: number): number {
  const safeOriginal = Number.isFinite(originalScore) ? Math.max(0, originalScore) : 0;
  const safePenalty = Number.isFinite(penaltyMarks) ? Math.max(0, penaltyMarks) : 0;
  return Math.round(Math.max(0, safeOriginal - safePenalty) * 100) / 100;
}

export interface AdminReviewFullscreenIncidentInput {
  incident_id: string;
  decision: 'approved' | 'rejected';
  reason?: string;
  deduction_marks: number;
  confirm_change?: boolean;
}

export function parseAdminReviewFullscreenIncidentInput(value: unknown):
  | { ok: true; value: AdminReviewFullscreenIncidentInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid incident review payload is required.' };
  const incidentId = boundedText(value.incident_id, 64, true);
  if (!incidentId || !uuidPattern.test(incidentId)) {
    return { ok: false, error: 'A valid incident ID is required.' };
  }
  const rawDecision = typeof value.decision === 'string' ? value.decision.toLowerCase().trim() : '';
  if (rawDecision !== 'approved' && rawDecision !== 'rejected') {
    return { ok: false, error: 'Decision must be approved or rejected.' };
  }
  const reason = boundedText(value.reason, 500);
  let deductionMarks = 0;
  if (rawDecision === 'approved' && value.deduction_marks !== undefined && value.deduction_marks !== null) {
    const num = finiteNumber(value.deduction_marks);
    if (num === null || num < 0 || !hasAtMostTwoDecimalPlaces(num)) {
      return {
        ok: false,
        error: 'Deduction marks must be zero or a positive number with at most 2 decimal places.',
      };
    }
    deductionMarks = Math.round(num * 100) / 100;
  }
  return {
    ok: true,
    value: {
      incident_id: incidentId.toLowerCase(),
      decision: rawDecision,
      reason: reason || undefined,
      deduction_marks: deductionMarks,
      confirm_change: value.confirm_change === true,
    },
  };
}

export type LiveQuizReopenStatus =
  | 'awaiting_review'
  | 'approved'
  | 'used'
  | 'expired'
  | 'rejected';

export interface LiveQuizAdminNotification {
  id: string;
  college_id: string;
  quiz_id: string;
  attempt_id: string;
  participant_id: string;
  student_id: string;
  student_name: string;
  student_usn: string;
  quiz_title: string;
  event_type: 'fullscreen_exit';
  submission_status: string;
  created_at: string;
  read_at: string | null;
  incident_id?: string | null;
  incident_number?: number;
  incident_status?: LiveQuizFullscreenIncidentStatus | string;
  status?: string;
  fullscreen_exited_at?: string | null;
  fullscreen_exit_at?: string | null;
  exit_at?: string | null;
  reason_deadline_at?: string | null;
  reason_submitted_at?: string | null;
  reopen_submitted_at?: string | null;
  submitted_at?: string | null;
  reopen_requested_at?: string | null;
  updated_at?: string | null;
  reopen_student_reason?: string | null;
  reason?: string | null;
  appeal_reason?: string | null;
  explanation?: string | null;
  elapsed_seconds?: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline?: boolean | null;
  deduction_marks?: number;
  quiz_total_marks?: number;
  original_score?: number | null;
  penalty_marks?: number;
  final_score?: number | null;
  reentry_approved_at?: string | null;
  reentry_resumed_at?: string | null;
  reopen_status?: LiveQuizReopenStatus | string;
  reopen_granted?: boolean;
  reopen_used?: boolean;
  reopen_reason?: string | null;
  reopen_granted_at?: string | null;
  reopen_consumed_at?: string | null;
  reopen_admin_name?: string | null;
  remaining_seconds?: number | null;
  can_reopen?: boolean;
  reopen_blocked_reason?: string | null;
  student_reason?: string | null;
  requested_at?: string | null;
  fullscreen_exit_count?: number;
  fullscreen_reason_submitted?: boolean;
  reopen_count?: number;
  permanently_submitted?: boolean;
  audit_logs?: LiveQuizSecurityAuditLog[];
}

export interface LiveQuizReopenPermission {
  id: string;
  attempt_id: string;
  quiz_id: string;
  participant_id: string;
  student_id: string;
  college_id: string;
  granted_by_admin_id: string;
  admin_name?: string;
  admin_reason?: string | null;
  status: 'granted' | 'consumed' | 'rejected' | 'expired';
  granted_at: string;
  consumed_at?: string | null;
  initial_submitted_at: string;
  initial_score: number | null;
  initial_submission_reason: string;
  remaining_seconds?: number;
  is_expired?: boolean;
}

export interface AdminApproveReopenInput {
  attempt_id: string;
  reason?: string;
}

export interface AdminRejectReopenInput {
  attempt_id: string;
  reason?: string;
}

export interface StudentReopenAttemptInput {
  attempt_id: string;
}

export function parseAdminApproveReopenInput(value: unknown):
  | { ok: true; value: AdminApproveReopenInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid approval payload is required.' };
  const attemptId = boundedText(value.attempt_id, 64, true);
  if (!attemptId || !uuidPattern.test(attemptId)) {
    return { ok: false, error: 'A valid attempt ID is required.' };
  }
  const reason = boundedText(value.reason, 500);
  return { ok: true, value: { attempt_id: attemptId.toLowerCase(), reason: reason || undefined } };
}

export function parseAdminRejectReopenInput(value: unknown):
  | { ok: true; value: AdminRejectReopenInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid rejection payload is required.' };
  const attemptId = boundedText(value.attempt_id, 64, true);
  if (!attemptId || !uuidPattern.test(attemptId)) {
    return { ok: false, error: 'A valid attempt ID is required.' };
  }
  const reason = boundedText(value.reason, 500);
  return { ok: true, value: { attempt_id: attemptId.toLowerCase(), reason: reason || undefined } };
}

export type LiveQuizReopenDecision = 'approved' | 'rejected' | 'pending';

export interface AdminSetReopenDecisionInput {
  attempt_id: string;
  decision: LiveQuizReopenDecision;
  reason?: string;
}

export function parseAdminSetReopenDecisionInput(value: unknown):
  | { ok: true; value: AdminSetReopenDecisionInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid decision payload is required.' };
  const attemptId = boundedText(value.attempt_id, 64, true);
  if (!attemptId || !uuidPattern.test(attemptId)) {
    return { ok: false, error: 'A valid attempt ID is required.' };
  }
  const rawDecision = typeof value.decision === 'string' ? value.decision.toLowerCase().trim() : '';
  let decision: LiveQuizReopenDecision;
  if (rawDecision === 'approved' || rawDecision === 'granted') {
    decision = 'approved';
  } else if (rawDecision === 'rejected') {
    decision = 'rejected';
  } else if (rawDecision === 'pending' || rawDecision === 'requested') {
    decision = 'pending';
  } else {
    return { ok: false, error: 'Decision must be approved, rejected, or pending.' };
  }
  const reason = boundedText(value.reason, 500);
  return {
    ok: true,
    value: {
      attempt_id: attemptId.toLowerCase(),
      decision,
      reason: reason || undefined,
    },
  };
}

export function parseStudentReopenAttemptInput(value: unknown):
  | { ok: true; value: StudentReopenAttemptInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid reopening payload is required.' };
  const attemptId = boundedText(value.attempt_id, 64, true);
  if (!attemptId || !uuidPattern.test(attemptId)) {
    return { ok: false, error: 'A valid attempt ID is required.' };
  }
  return { ok: true, value: { attempt_id: attemptId.toLowerCase() } };
}

export interface StudentRequestReopenInput {
  attempt_id: string;
  reason: string;
}

export function parseStudentRequestReopenInput(value: unknown):
  | { ok: true; value: StudentRequestReopenInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid request payload is required.' };
  const attemptId = boundedText(value.attempt_id, 64, true);
  if (!attemptId || !uuidPattern.test(attemptId)) {
    return { ok: false, error: 'A valid attempt ID is required.' };
  }
  const reason = boundedText(value.reason, 1000);
  if (!reason || reason.trim().length < 3) {
    return { ok: false, error: 'Please provide a genuine reason for requesting reopening.' };
  }
  return { ok: true, value: { attempt_id: attemptId.toLowerCase(), reason: reason.trim() } };
}

export interface LiveQuizSecurityAuditLog {
  id: string;
  college_id: string;
  quiz_id: string;
  attempt_id: string;
  participant_id: string;
  student_id: string;
  actor_id: string | null;
  actor_role: 'admin' | 'student' | 'system';
  event_type:
    | 'fullscreen_exit'
    | 'auto_submitted'
    | 'admin_approved_reopening'
    | 'admin_reapproved_reopening'
    | 'admin_rejected_reopening'
    | 'admin_moved_reopening_to_pending'
    | 'admin_reopen_rejected_post_deadline'
    | 'student_requested_reopen'
    | 'student_reopened'
    | 'student_reopened_attempt'
    | 'session_completed'
    | 'session_timed_out'
    | string;
  details: Record<string, unknown>;
  created_at: string;
}

export type LiveQuizFullscreenTelemetryEventType =
  | 'fullscreen_entered'
  | 'fullscreen_exit_detected'
  | 'visibility_changed'
  | 'automatic_submission_started'
  | 'automatic_submission_confirmed'
  | 'automatic_submission_failed'
  | 'automatic_submission_confirmation_uncertain';

export interface ComputeAttemptReopenPolicyInput {
  attemptStatus: string;
  submissionReason?: string | null;
  permStatus?: string | null;
  hasPermissionRecord: boolean;
  fullscreenExitCountColumn?: number | null;
  fullscreenReasonSubmittedColumn?: boolean | null;
  reopenCountColumn?: number | null;
  permanentlySubmittedColumn?: boolean | null;
  isQuizOver: boolean;
  remainingSeconds: number;
  auditExitCount?: number;
  auditReopenCount?: number;
}

export interface AttemptReopenPolicyState {
  fullscreen_exit_count: number;
  reopen_count: number;
  fullscreen_reason_submitted: boolean;
  reopen_opportunity_used: boolean;
  permanently_submitted: boolean;
  reopen_status: string | null;
  reopen_available: boolean;
  reopen_requested: boolean;
  can_submit_reopen_reason: boolean;
}

/**
 * Computes the authoritative one-time fullscreen violation & reopening state
 * for an attempt, combining attempt columns with permission/audit records.
 */
export function computeAttemptReopenPolicyState(
  input: ComputeAttemptReopenPolicyInput,
): AttemptReopenPolicyState {
  const permStatus = input.permStatus || null;
  const fullscreenExitCount = Math.max(
    typeof input.fullscreenExitCountColumn === 'number' ? input.fullscreenExitCountColumn : 0,
    typeof input.auditExitCount === 'number' ? input.auditExitCount : 0,
    input.submissionReason === 'fullscreen_exit' ? 1 : 0,
    permStatus === 'consumed' ? 1 : 0,
  );
  const reopenCount = Math.max(
    typeof input.reopenCountColumn === 'number' ? input.reopenCountColumn : 0,
    typeof input.auditReopenCount === 'number' ? input.auditReopenCount : 0,
    permStatus === 'consumed' ? 1 : 0,
  );
  const fullscreenReasonSubmitted = Boolean(input.fullscreenReasonSubmittedColumn) || input.hasPermissionRecord;
  const reopenOpportunityUsed =
    reopenCount >= 1 ||
    fullscreenExitCount >= 2 ||
    permStatus === 'consumed';

  const isSubmitted = input.attemptStatus === 'submitted';
  const permanentlySubmitted =
    input.attemptStatus === 'timed_out' ||
    (isSubmitted && (
      reopenOpportunityUsed ||
      permStatus === 'rejected' ||
      (input.submissionReason !== null && input.submissionReason !== undefined && input.submissionReason !== 'fullscreen_exit') ||
      (Boolean(input.permanentlySubmittedColumn) && permStatus !== 'granted' && permStatus !== 'requested')
    ));

  let effectiveReopenStatus = permStatus;
  if (reopenOpportunityUsed) {
    effectiveReopenStatus = 'consumed';
  } else if (input.isQuizOver && (effectiveReopenStatus === 'requested' || effectiveReopenStatus === 'granted')) {
    effectiveReopenStatus = 'expired';
  }

  const reopenAvailable = Boolean(
    isSubmitted &&
    !input.isQuizOver &&
    !reopenOpportunityUsed &&
    !permanentlySubmitted &&
    effectiveReopenStatus === 'granted' &&
    input.remainingSeconds > 0,
  );

  const reopenRequested = Boolean(
    isSubmitted &&
    !input.isQuizOver &&
    !reopenOpportunityUsed &&
    !permanentlySubmitted &&
    effectiveReopenStatus === 'requested',
  );

  const canSubmitReopenReason = Boolean(
    isSubmitted &&
    input.submissionReason === 'fullscreen_exit' &&
    !input.isQuizOver &&
    input.remainingSeconds > 0 &&
    !reopenOpportunityUsed &&
    !permanentlySubmitted &&
    !fullscreenReasonSubmitted &&
    !input.hasPermissionRecord,
  );

  return {
    fullscreen_exit_count: fullscreenExitCount,
    reopen_count: reopenCount,
    fullscreen_reason_submitted: fullscreenReasonSubmitted,
    reopen_opportunity_used: reopenOpportunityUsed,
    permanently_submitted: permanentlySubmitted,
    reopen_status: effectiveReopenStatus,
    reopen_available: reopenAvailable,
    reopen_requested: reopenRequested,
    can_submit_reopen_reason: canSubmitReopenReason,
  };
}

export function buildStudentIncidentNotificationMessage(input: {
  incidentStatus?: string | null;
  reasonSubmittedAt?: string | null;
  submittedWithinDeadline?: boolean | null;
  deductionMarks?: number;
}): string | null {
  const status = input.incidentStatus;
  if (!status) return null;
  const deduction = typeof input.deductionMarks === 'number' && Number.isFinite(input.deductionMarks)
    ? Math.max(0, input.deductionMarks)
    : 0;
  if (status === 'pending_review') {
    return 'Your reason has been submitted and is waiting for admin review.';
  }
  if (status === 'approved') {
    return deduction > 0
      ? `Re-entry approved. ${deduction} mark${deduction === 1 ? '' : 's'} have been deducted as a fullscreen violation penalty.`
      : 'Re-entry approved. Click below to resume your quiz in fullscreen mode.';
  }
  if (status === 'rejected') {
    return 'Your re-entry request has been rejected by the administrator.';
  }
  if (status === 'expired') {
    return 'Your reason submission deadline has expired. Your incident is marked for administrator review.';
  }
  return null;
}

export interface ComputeMultiIncidentReopenPolicyInput {
  attemptStatus: string;
  submissionReason?: string | null;
  latestIncident?: {
    id: string;
    incident_number: number;
    status: LiveQuizFullscreenIncidentStatus | string;
    fullscreen_exited_at: string;
    reason_deadline_at: string;
    reason_submitted_at: string | null;
    elapsed_seconds: number | null;
    submitted_within_deadline: boolean | null;
    student_reason: string | null;
    admin_decision: 'approved' | 'rejected' | null;
    admin_decision_reason: string | null;
    admin_decision_at: string | null;
    deduction_marks: number;
    reentry_resumed_at: string | null;
    preserved_remaining_seconds: number;
  } | null;
  totalIncidentCount?: number;
  reopenCountColumn?: number | null;
  isQuizOver: boolean;
  nowMs?: number;
}

export interface MultiIncidentReopenPolicyState extends AttemptReopenPolicyState {
  incident_id: string | null;
  incident_number: number | null;
  incident_status: string | null;
  fullscreen_exited_at: string | null;
  reason_deadline_at: string | null;
  reason_submitted_at: string | null;
  elapsed_seconds: number | null;
  elapsed_duration_label: string | null;
  submitted_within_deadline: boolean | null;
  deduction_marks: number;
  reason_deadline_expired: boolean;
  notification_message: string | null;
}

/**
 * Authoritative multi-incident state resolver supporting multiple exits per attempt:
 * - Each fullscreen exit creates an independent incident workflow.
 * - While pending_reason & within reason_deadline_at -> student can submit reason once for that incident.
 * - While pending_review -> waiting for admin review.
 * - While approved & reentry_resumed_at === null & quiz not over -> student can resume in fullscreen.
 * - Rejected or quiz ended -> permanently submitted / locked.
 */
export function computeMultiIncidentReopenPolicyState(
  input: ComputeMultiIncidentReopenPolicyInput,
): MultiIncidentReopenPolicyState {
  const nowMs = input.nowMs ?? Date.now();
  const inc = input.latestIncident || null;
  const isSubmitted = input.attemptStatus === 'submitted';
  const exitCount = Math.max(input.totalIncidentCount ?? 0, inc?.incident_number ?? 0, input.submissionReason === 'fullscreen_exit' ? 1 : 0);
  const reopenCount = typeof input.reopenCountColumn === 'number' ? input.reopenCountColumn : 0;

  if (!inc) {
    const legacyFallback = computeAttemptReopenPolicyState({
      attemptStatus: input.attemptStatus,
      submissionReason: input.submissionReason,
      permStatus: null,
      hasPermissionRecord: false,
      fullscreenExitCountColumn: exitCount,
      fullscreenReasonSubmittedColumn: false,
      reopenCountColumn: reopenCount,
      isQuizOver: input.isQuizOver,
      remainingSeconds: 0,
    });
    return {
      ...legacyFallback,
      incident_id: null,
      incident_number: null,
      incident_status: null,
      fullscreen_exited_at: null,
      reason_deadline_at: null,
      reason_submitted_at: null,
      elapsed_seconds: null,
      elapsed_duration_label: null,
      submitted_within_deadline: null,
      deduction_marks: 0,
      reason_deadline_expired: false,
      notification_message: null,
    };
  }

  const deadlineMs = Date.parse(inc.reason_deadline_at);
  const deadlinePassed = Number.isFinite(deadlineMs) && nowMs > deadlineMs;
  const effectiveIncidentStatus =
    inc.status === 'pending_reason' && !inc.reason_submitted_at && deadlinePassed
      ? 'expired'
      : input.isQuizOver && (inc.status === 'pending_reason' || inc.status === 'pending_review')
        ? 'expired'
        : inc.status;

  const remainingSeconds = Math.max(0, inc.preserved_remaining_seconds ?? 0);
  const canSubmitReason = Boolean(
    isSubmitted &&
    input.submissionReason === 'fullscreen_exit' &&
    !input.isQuizOver &&
    remainingSeconds > 0 &&
    inc.reason_submitted_at === null &&
    effectiveIncidentStatus === 'pending_reason' &&
    !deadlinePassed,
  );
  const reopenAvailable = Boolean(
    isSubmitted &&
    !input.isQuizOver &&
    remainingSeconds > 0 &&
    effectiveIncidentStatus === 'approved' &&
    inc.reentry_resumed_at === null,
  );
  const reopenRequested = Boolean(
    isSubmitted &&
    !input.isQuizOver &&
    effectiveIncidentStatus === 'pending_review',
  );
  const permanentlySubmitted = Boolean(
    input.attemptStatus === 'timed_out' ||
    (isSubmitted && (
      input.submissionReason !== 'fullscreen_exit' ||
      effectiveIncidentStatus === 'rejected' ||
      (effectiveIncidentStatus === 'approved' && inc.reentry_resumed_at !== null) ||
      input.isQuizOver
    )),
  );

  const mappedLegacyStatus =
    effectiveIncidentStatus === 'pending_review'
      ? 'requested'
      : effectiveIncidentStatus === 'approved'
        ? (inc.reentry_resumed_at ? 'consumed' : 'granted')
        : effectiveIncidentStatus === 'rejected'
          ? 'rejected'
          : effectiveIncidentStatus === 'expired'
            ? 'expired'
            : null;

  return {
    incident_id: inc.id,
    incident_number: inc.incident_number,
    incident_status: effectiveIncidentStatus,
    fullscreen_exited_at: inc.fullscreen_exited_at,
    reason_deadline_at: inc.reason_deadline_at,
    reason_submitted_at: inc.reason_submitted_at,
    elapsed_seconds: inc.elapsed_seconds,
    elapsed_duration_label: inc.elapsed_seconds !== null ? formatElapsedDuration(inc.elapsed_seconds) : null,
    submitted_within_deadline: inc.submitted_within_deadline,
    deduction_marks: inc.deduction_marks ?? 0,
    reason_deadline_expired: effectiveIncidentStatus === 'expired' || deadlinePassed,
    notification_message: buildStudentIncidentNotificationMessage({
      incidentStatus: effectiveIncidentStatus,
      reasonSubmittedAt: inc.reason_submitted_at,
      submittedWithinDeadline: inc.submitted_within_deadline,
      deductionMarks: inc.deduction_marks,
    }),
    fullscreen_exit_count: exitCount,
    reopen_count: reopenCount,
    fullscreen_reason_submitted: Boolean(inc.reason_submitted_at),
    reopen_opportunity_used: Boolean(effectiveIncidentStatus === 'approved' && inc.reentry_resumed_at),
    permanently_submitted: permanentlySubmitted,
    reopen_status: mappedLegacyStatus,
    reopen_available: reopenAvailable,
    reopen_requested: reopenRequested,
    can_submit_reopen_reason: canSubmitReason,
  };
}

export interface ExtendQuizTimeInput {
  quiz_id: string;
  extension_minutes: number;
  request_token?: string;
}

export interface ExtendQuizTimeResult {
  success: boolean;
  quiz_id: string;
  previous_attempt_duration_minutes: number | null;
  new_attempt_duration_minutes: number;
  added_minutes: number;
  affected_attempt_count: number;
  created_at: string;
  is_idempotent_duplicate?: boolean;
  message: string;
}

export function parseExtendQuizTimeInput(value: unknown):
  | { ok: true; value: ExtendQuizTimeInput }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'A valid extend time payload is required.' };
  const quizId = boundedText(value.quiz_id, 64, true);
  if (!quizId || !uuidPattern.test(quizId)) {
    return { ok: false, error: 'A valid quiz ID is required.' };
  }
  const extensionMinutes = Number(value.extension_minutes);
  if (!Number.isInteger(extensionMinutes) || extensionMinutes < 1 || extensionMinutes > 120) {
    return { ok: false, error: 'Extension minutes must be an integer between 1 and 120.' };
  }
  const requestToken = boundedText(value.request_token, 128);
  return {
    ok: true,
    value: {
      quiz_id: quizId.toLowerCase(),
      extension_minutes: extensionMinutes,
      request_token: requestToken || undefined,
    },
  };
}

export interface PaginatedResult<T> {
  items: T[];
  total_count: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface PaginatedLiveQuizAlerts {
  notifications: LiveQuizAdminNotification[];
  total_count: number;
  page: number;
  page_size: number;
  total_pages: number;
}
