import {
  LIVE_QUIZ_ARENA_ACTIONS,
  getLiveQuizDraftDiagnosticSnapshot,
  parseLiveQuizDraftInput,
  type LiveQuizDraftDiagnosticTrace,
  parseLiveQuizStudentProvisionInput,
  type LiveQuizAudience,
  type LiveQuizDraftInput,
  type LiveQuizQuestionEvaluation,
  type LiveQuizQuestionAnswerResult,
  type LiveQuizResultRelease,
  type LiveQuizStartMode,
  type StudentRequestStatus,
  type StudentCohortApprovalStatus,
  type LiveQuizStudentRequestAuditLog,
  type LiveQuizStudentAcademicRequest,
  type StudentSubmitAcademicRequestInput,
  type LiveQuizStudentProvisionInput,
  type DeleteLiveQuizResult,
  type RestoreLiveQuizResult,
  type LiveQuizAdminNotification,
  type LiveQuizReopenStatus,
  type LiveQuizReopenPermission,
  type LiveQuizReopenDecision,
  type LiveQuizFullscreenIncident,
  type LiveQuizFullscreenIncidentStatus,
  type AdminReviewFullscreenIncidentInput,
  type LiveQuizSecurityAuditLog,
  type LiveQuizFullscreenTelemetryEventType,
  type AdminSecretStatusOutput,
  type AdminChangeSecretInput,
  type AdminChangeSecretOutput,
  type AdminUpdateProfileInput,
  type AdminUpdateProfileOutput,
  parseAdminUpdateProfileInput,
  generateThreeSecretOptions,
  generateAdminSecretCode as generateAdminSecretPattern,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  normalizeAdminSecretCode,
  normalizeAdminId,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  hashAdminCode,
  generateAdminSalt,
  extractLiveQuizJoinCode,
  isValidLiveQuizJoinCode,
  normalizeLiveQuizJoinCode,
  parseExtendQuizTimeInput,
  uniqueDepartments,
  cleanDepartmentLabel,
  isDepartmentMatch,
  isYearMatch,
  isSemesterMatch,
  formatYearLabel,
  formatDivisionLabel,
  formatSemesterLabel,
  formatElapsedDuration,
  calculateDeductedFinalScore,
  parseAdminReviewFullscreenIncidentInput,
  resolveAudienceCollegeLabel,
  buildActiveAudienceFilterText,
  getDraftAudienceScope,
  buildDraftAudienceColleges,
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  validateLiveQuizCodeInput,
  shouldShowBranchField,
  type ExtendQuizTimeInput,
  type ExtendQuizTimeResult,
  type RegisteredAudienceCollege,
  type PaginatedResult,
  type PaginatedLiveQuizAlerts,
} from '../../../supabase/functions/_shared/liveQuizArenaContract';

export {
  extractLiveQuizJoinCode,
  isValidLiveQuizJoinCode,
  normalizeLiveQuizJoinCode,
  normalizeAdminId,
  generateAdminSecretPattern,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  validateCustomAdminSecret,
  validateAdminSecretCode,
  parseAdminUpdateProfileInput,
  parseExtendQuizTimeInput,
  uniqueDepartments,
  cleanDepartmentLabel,
  isDepartmentMatch,
  isYearMatch,
  isSemesterMatch,
  formatYearLabel,
  formatDivisionLabel,
  formatSemesterLabel,
  formatElapsedDuration,
  calculateDeductedFinalScore,
  parseAdminReviewFullscreenIncidentInput,
  resolveAudienceCollegeLabel,
  buildActiveAudienceFilterText,
  getDraftAudienceScope,
  buildDraftAudienceColleges,
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  validateLiveQuizCodeInput,
  shouldShowBranchField,
};
export type {
  AdminSecretStatusOutput,
  AdminChangeSecretInput,
  AdminChangeSecretOutput,
  AdminUpdateProfileInput,
  AdminUpdateProfileOutput,
  ExtendQuizTimeInput,
  ExtendQuizTimeResult,
  RegisteredAudienceCollege,
};
import {
  LIVE_QUIZ_ARENA_GENERATE_QUESTIONS_ACTION,
  type LiveQuizQuestionGenerationInput,
  type LiveQuizQuestionInput,
} from '../../../supabase/functions/_shared/liveQuizArenaQuestions';
import { supabase, SUPABASE_ANON_KEY } from '../../lib/supabase';
import { getAdminAccountStatus } from '../auth/adminAuthService';
import { getCollegeById, findCollegeByName } from '../college/collegeService';

export interface LiveQuizAdminCollege {
  id: string;
  name: string;
}

export interface LiveQuizAudienceOptions {
  departments: string[];
  years: string[];
  branches: string[];
  divisions: string[];
  semesters: string[];
}

/**
 * Resolves the actual, human-readable college name for a given college ID or context.
 * Rules:
 * 1. Checks official AISHE engineering dataset, colleges table, and user profiles.
 * 2. Never returns 'Authorized College' if a real registered name exists.
 * 3. Never confuses admin ID, auth user ID, college ID, and college name.
 */
export async function resolveCollegeName(
  collegeId?: string | null,
  userId?: string | null,
  knownName?: string | null
): Promise<string> {
  const cleanKnown = (knownName || '').trim();
  if (cleanKnown && cleanKnown !== 'Authorized College' && cleanKnown !== collegeId) {
    return cleanKnown;
  }

  const cleanId = (collegeId || '').trim();

  // 1. Resolve by college ID from the official AISHE engineering colleges catalog
  if (cleanId && cleanId !== 'default-college') {
    const fromDataset = await getCollegeById(cleanId);
    if (fromDataset?.name) {
      return fromDataset.name;
    }
  }

  // 2. Query public.colleges table
  if (cleanId && cleanId !== 'default-college') {
    try {
      const { data: collegeRow } = await supabase
        .from('colleges')
        .select('name')
        .eq('id', cleanId)
        .maybeSingle();
      if (collegeRow?.name && collegeRow.name !== 'Authorized College') {
        return collegeRow.name;
      }
    } catch {
      // ignore db errors
    }
  }

  // 3. Check public.profiles for this user
  let targetUserId = userId;
  if (!targetUserId) {
    try {
      const authState = await supabase.auth.getUser();
      targetUserId = authState.data.user?.id;
    } catch {
      // ignore
    }
  }

  if (targetUserId) {
    try {
      const { data: userProfile } = await supabase
        .from('profiles')
        .select('college_name, college_id')
        .eq('id', targetUserId)
        .maybeSingle();

      if (userProfile?.college_name && userProfile.college_name !== 'Authorized College') {
        return userProfile.college_name;
      }
      if (userProfile?.college_id && userProfile.college_id !== cleanId) {
        const fromProfId = await getCollegeById(userProfile.college_id);
        if (fromProfId?.name) return fromProfId.name;
      }
    } catch {
      // ignore
    }
  }

  // 4. Check student profiles in public.profiles for this college_id
  if (cleanId && cleanId !== 'default-college') {
    try {
      const { data: anyProfile } = await supabase
        .from('profiles')
        .select('college_name')
        .eq('college_id', cleanId)
        .not('college_name', 'is', null)
        .neq('college_name', '')
        .limit(1)
        .maybeSingle();
      if (anyProfile?.college_name && anyProfile.college_name !== 'Authorized College') {
        return anyProfile.college_name;
      }
    } catch {
      // ignore
    }
  }

  // 5. Check sessionStorage
  if (typeof window !== 'undefined') {
    const fromSession = sessionStorage.getItem('study_mate_admin_college_name');
    if (fromSession && fromSession !== 'Authorized College') {
      return fromSession;
    }
  }

  // 6. Check user metadata
  try {
    const authState = await supabase.auth.getUser();
    const meta = authState.data.user?.user_metadata || {};
    if (meta.college_name && meta.college_name !== 'Authorized College') {
      return meta.college_name;
    }
    if (meta.college_id && meta.college_id !== cleanId) {
      const fromMetaId = await getCollegeById(meta.college_id);
      if (fromMetaId?.name) return fromMetaId.name;
    }

    // 7. Match email domain if present
    const userEmail = authState.data.user?.email || (typeof window !== 'undefined' ? sessionStorage.getItem('pending_admin_email') : '') || '';
    if (userEmail.includes('@')) {
      const domain = userEmail.split('@')[1].toLowerCase();
      const token = domain.split('.')[0];
      if (token && token.length >= 3) {
        const match = findCollegeByName(token);
        if (match?.name) return match.name;
      }
    }
  } catch {
    // ignore
  }

  // 8. If cleanId is non-empty and not 'default-college', return cleanId as identifier fallback
  if (cleanId && cleanId !== 'default-college') {
    return cleanId;
  }

  // 9. Primary catalog engineering college fallback
  const primaryFallback = await getCollegeById('col_rvce_bengaluru') || await getCollegeById('col_bec_bagalkot');
  if (primaryFallback?.name) {
    return primaryFallback.name;
  }

  return 'RV College of Engineering';
}

export interface LiveQuizDraft extends LiveQuizDraftInput {
  id: string;
  created_by: string;
  status: LiveQuizStatus;
  created_at: string;
  updated_at: string;
}

export interface LiveQuizDraftSaveResult {
  quiz: LiveQuizDraft;
  diagnostics?: LiveQuizDraftDiagnosticTrace;
}

export type LiveQuizStatus = 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled' | 'archived';

export interface LiveQuizListItem {
  id: string;
  college_id: string;
  created_by: string;
  title: string;
  subject: string;
  status: LiveQuizStatus;
  created_at: string;
  updated_at: string;
  archived_at?: string | null;
  pre_archive_status?: string | null;
  attempt_count?: number;
  participant_count?: number;
  question_count?: number;
  total_marks?: number;
  average_score?: number | null;
  attempt_duration_minutes?: number;
  start_mode?: string;
  scheduled_start_at?: string;
  scheduled_end_at?: string;
}

export type {
  LiveQuizAdminNotification,
  LiveQuizReopenStatus,
  LiveQuizReopenPermission,
  LiveQuizFullscreenIncident,
  LiveQuizFullscreenIncidentStatus,
  AdminReviewFullscreenIncidentInput,
  LiveQuizSecurityAuditLog,
  PaginatedResult,
  PaginatedLiveQuizAlerts,
};

export interface LiveQuizDashboardStats {
  total_quizzes: number;
  draft_quizzes: number;
  hosted_quizzes: number;
  live_quizzes: number;
  completed_quizzes: number;
  archived_quizzes?: number;
  total_participants: number;
}

export interface LiveQuizDashboard {
  stats: LiveQuizDashboardStats;
  recent_quizzes: LiveQuizListItem[];
  completed_quizzes?: PaginatedResult<LiveQuizListItem>;
  notifications?: LiveQuizAdminNotification[];
  total_security_alerts?: number;
  unread_security_alerts?: number;
}

export interface LiveQuizQuestion extends LiveQuizQuestionInput {
  id: string;
  position: number;
}

export interface LiveQuizQuestionSaveResult {
  question_count: number;
  total_marks: number;
  cleanup_warning?: string;
}

export interface LiveQuizHostParticipant {
  id: string;
  name: string;
  usn: string;
  joined_at: string;
  attempt_status: LiveQuizSubmissionStatus;
  answered_count: number;
  question_count: number;
}

export interface LiveQuizTimeExtensionSummary {
  admin_id: string;
  previous_attempt_duration_minutes: number | null;
  new_attempt_duration_minutes: number | null;
  added_minutes: number;
  affected_attempt_count: number;
  created_at: string;
}

export interface LiveQuizHostState {
  quiz: {
    id: string;
    college_id: string;
    title: string;
    subject: string;
    instructions: string;
    status: LiveQuizStatus;
    join_code: string | null;
    hosted_at: string | null;
    started_at: string | null;
    join_closed_at: string | null;
    attempt_duration_minutes: number;
    scheduled_start_at: string;
    scheduled_end_at: string;
    question_count: number;
    total_marks: number;
    latest_time_extension: LiveQuizTimeExtensionSummary | null;
    audience: LiveQuizAudience;
    start_mode?: LiveQuizStartMode;
  };
  participants: LiveQuizHostParticipant[];
  active_attempt_count: number;
  earliest_active_deadline_at: string | null;
}

export interface LiveQuizAvailableItem {
  id: string;
  title: string;
  description: string;
  subject: string;
  instructions: string;
  attempt_duration_minutes: number;
  question_count: number;
  status: LiveQuizStatus;
  scheduled_start_at: string;
  scheduled_end_at: string;
  audience: LiveQuizAudience;
  already_joined: boolean;
}

export interface LiveQuizWaitingRoom {
  quiz: {
    id: string;
    title: string;
    subject: string;
    instructions: string;
    attempt_duration_minutes: number;
    question_count: number;
    status: LiveQuizStatus;
    started_at: string | null;
    scheduled_start_at: string;
    scheduled_end_at: string;
    server_now: string;
    start_mode?: LiveQuizStartMode;
  };
  attempt: {
    id?: string;
    attempt_number: number;
    status: 'in_progress' | 'submitted' | 'timed_out';
    attempts_used: number;
    submission_reason?: string | null;
    reopen_available?: boolean;
    reopen_requested?: boolean;
    reopen_remaining_seconds?: number | null;
    reopen_student_reason?: string | null;
    reopen_admin_reason?: string | null;
    reopen_status?: LiveQuizReopenStatus | string | null;
    fullscreen_exit_count?: number;
    fullscreen_reason_submitted?: boolean;
    reopen_count?: number;
    permanently_submitted?: boolean;
    reopen_opportunity_used?: boolean;
    can_submit_reopen_reason?: boolean;
    incident_id?: string | null;
    incident_number?: number | null;
    incident_status?: LiveQuizFullscreenIncidentStatus | string | null;
    fullscreen_exited_at?: string | null;
    reason_deadline_at?: string | null;
    reason_submitted_at?: string | null;
    elapsed_seconds?: number | null;
    elapsed_duration_label?: string | null;
    submitted_within_deadline?: boolean | null;
    deduction_marks?: number;
    notification_message?: string | null;
  } | null;
}

export interface LiveQuizAttemptQuestion {
  id: string;
  question_text: string;
  options: string[];
  question_image_url: string | null;
  position: number;
}

export interface LiveQuizAttemptState {
  quiz: {
    id: string;
    title: string;
    subject: string;
    status: LiveQuizStatus;
    scheduled_start_at: string;
    scheduled_end_at: string;
    fullscreen_reason_deadline_seconds?: number;
    answer_feedback_release?: 'immediate' | 'after_attempt';
  };
  attempt: {
    id: string;
    attempt_number: number;
    status: 'in_progress' | 'submitted' | 'timed_out';
    started_at: string;
    deadline_at: string;
    attempts_used: number;
    submitted_at?: string | null;
    submission_reason?: 'normal' | 'timed_out' | 'fullscreen_exit' | string | null;
    reopen_available?: boolean;
    reopen_requested?: boolean;
    reopen_status?: LiveQuizReopenStatus | string | null;
    reopen_student_reason?: string | null;
    reopen_admin_reason?: string | null;
    reopen_remaining_seconds?: number | null;
    fullscreen_exit_count?: number;
    fullscreen_reason_submitted?: boolean;
    reopen_count?: number;
    permanently_submitted?: boolean;
    reopen_opportunity_used?: boolean;
    can_submit_reopen_reason?: boolean;
    incident_id?: string | null;
    incident_number?: number | null;
    incident_status?: LiveQuizFullscreenIncidentStatus | string | null;
    fullscreen_exited_at?: string | null;
    reason_deadline_at?: string | null;
    reason_submitted_at?: string | null;
    elapsed_seconds?: number | null;
    elapsed_duration_label?: string | null;
    submitted_within_deadline?: boolean | null;
    deduction_marks?: number;
    notification_message?: string | null;
    original_score?: number | null;
    penalty_marks?: number;
    final_score?: number | null;
  };
  questions: LiveQuizAttemptQuestion[];
  answers: Record<string, number>;
  submitted_question_ids?: string[];
  evaluations?: Record<string, LiveQuizQuestionEvaluation>;
  server_now: string;
}

export interface LiveQuizSubmissionReceipt {
  submission_committed: true;
  attempt_id: string;
  status: 'submitted' | 'timed_out';
  submitted_at: string | null;
  score: number | null;
  submission_reason: string;
  server_now: string;
  payload_warning: string;
  request_id: string;
}

export type LiveQuizSubmissionResult = LiveQuizAttemptState | LiveQuizSubmissionReceipt;

export type { LiveQuizQuestionEvaluation, LiveQuizFullscreenTelemetryEventType };

export type LiveQuizSubmissionStatus = 'absent' | 'in_progress' | 'submitted' | 'timed_out';

export interface LiveQuizDeductionReasonItem {
  incident_id?: string;
  incident_number: number;
  deduction_marks: number;
  admin_decision_reason: string | null;
  admin_decision_at: string | null;
}

export interface LiveQuizResultRow {
  participant_id: string;
  attempt_id: string | null;
  rank: number | null;
  usn: string;
  name: string;
  department: string;
  year_of_study: string;
  branch: string;
  division: string;
  original_score?: number | null;
  penalty_marks?: number;
  marks_obtained: number | null;
  final_score?: number | null;
  total_marks: number;
  correct_answers: number | null;
  incorrect_answers: number | null;
  unanswered_questions: number | null;
  accuracy_percentage: number | null;
  time_taken_ms: number | null;
  answered_count: number;
  question_count: number;
  submitted_at: string | null;
  submission_status: LiveQuizSubmissionStatus;
  submission_reason?: 'normal' | 'timed_out' | 'fullscreen_exit';
  reopen_status?: 'requested' | 'granted' | 'consumed' | 'rejected' | null;
  reopen_remaining_seconds?: number | null;
  reopen_student_reason?: string | null;
  fullscreen_exit_count?: number;
  reopen_count?: number;
  permanently_submitted?: boolean;
  deduction_reasons?: LiveQuizDeductionReasonItem[];
}

export interface LiveQuizResultResponse {
  question_id: string;
  position: number;
  question_text: string;
  options: string[];
  selected_option: number | null;
  correct_option: number | null;
  explanation: string | null;
  is_correct: boolean;
}

export interface LiveQuizAdminResults {
  quiz: {
    id: string;
    title: string;
    subject: string;
    status: LiveQuizStatus;
    scheduled_start_at?: string;
    scheduled_end_at?: string;
    attempt_duration_minutes: number;
    result_release: LiveQuizResultRelease;
    results_released_at: string | null;
    active_attempt_count: number;
    earliest_active_deadline_at: string | null;
  };
  results: LiveQuizResultRow[];
  can_release: boolean;
}

export interface LiveQuizStudentResultListItem {
  quiz: {
    id: string;
    title: string;
    subject: string;
    status: LiveQuizStatus;
  };
  attempt_id?: string | null;
  submission_status: LiveQuizSubmissionStatus;
  submission_reason?: string | null;
  reopen_available?: boolean;
  reopen_requested?: boolean;
  reopen_status?: LiveQuizReopenStatus | string | null;
  reopen_student_reason?: string | null;
  reopen_remaining_seconds?: number;
  reopen_admin_reason?: string | null;
  fullscreen_exit_count?: number;
  fullscreen_reason_submitted?: boolean;
  reopen_count?: number;
  permanently_submitted?: boolean;
  reopen_opportunity_used?: boolean;
  can_submit_reopen_reason?: boolean;
  incident_id?: string | null;
  incident_number?: number | null;
  incident_status?: LiveQuizFullscreenIncidentStatus | string | null;
  fullscreen_exited_at?: string | null;
  reason_deadline_at?: string | null;
  reason_submitted_at?: string | null;
  elapsed_seconds?: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline?: boolean | null;
  deduction_marks?: number;
  notification_message?: string | null;
  released: boolean;
  result: (Omit<LiveQuizResultRow, 'participant_id' | 'attempt_id' | 'usn' | 'name' | 'department' | 'year_of_study' | 'branch' | 'division' | 'submission_status'> & {
    deduction_reasons?: LiveQuizDeductionReasonItem[];
  }) | null;
}

export interface LiveQuizStudentResultDetail {
  quiz: {
    id: string;
    title: string;
    subject: string;
    status: LiveQuizStatus;
  };
  attempt_id?: string | null;
  submission_status: LiveQuizSubmissionStatus;
  submission_reason?: string | null;
  reopen_available?: boolean;
  reopen_requested?: boolean;
  reopen_status?: LiveQuizReopenStatus | string | null;
  reopen_student_reason?: string | null;
  reopen_remaining_seconds?: number;
  reopen_admin_reason?: string | null;
  fullscreen_exit_count?: number;
  fullscreen_reason_submitted?: boolean;
  reopen_count?: number;
  permanently_submitted?: boolean;
  reopen_opportunity_used?: boolean;
  can_submit_reopen_reason?: boolean;
  incident_id?: string | null;
  incident_number?: number | null;
  incident_status?: LiveQuizFullscreenIncidentStatus | string | null;
  fullscreen_exited_at?: string | null;
  reason_deadline_at?: string | null;
  reason_submitted_at?: string | null;
  elapsed_seconds?: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline?: boolean | null;
  deduction_marks?: number;
  notification_message?: string | null;
  released: boolean;
  result: LiveQuizStudentResultListItem['result'];
  responses: LiveQuizResultResponse[];
}

export interface ProvisionedStudentProfile {
  id: string;
  college_id: string;
  college_name: string;
  usn: string;
  department: string;
  year_of_study: string;
  branch: string;
  division: string;
  semester: string;
}

async function functionErrorMessage(data: unknown, error: unknown, fallback: string): Promise<string> {
  if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') return data.error;
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;
  if (context instanceof Response) {
    try {
      const body: unknown = await context.clone().json();
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') return body.error;
    } catch {
      return error instanceof Error ? error.message : fallback;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

async function invokeArena<T>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const isPublicAction =
    action === LIVE_QUIZ_ARENA_ACTIONS.adminResolveIdentifier ||
    action === LIVE_QUIZ_ARENA_ACTIONS.adminCheckIdAvailable;

  const { data: sessionData, error: sessionReadError } = await supabase.auth.getSession();
  let session = sessionData?.session ?? null;

  if (!isPublicAction) {
    if (sessionReadError || !session?.access_token) {
      try {
        const { data: refreshed } = await supabase.auth.refreshSession();
        if (refreshed?.session?.access_token) {
          session = refreshed.session;
        }
      } catch {
        // Handled below
      }
    } else {
      const expiresAt = session.expires_at ?? 0;
      const now = Math.floor(Date.now() / 1000);
      if (expiresAt > 0 && expiresAt - now < 60) {
        try {
          const { data: refreshed } = await supabase.auth.refreshSession();
          if (refreshed?.session?.access_token) {
            session = refreshed.session;
          }
        } catch {
          // Fall back to existing token if refresh fails transiently
        }
      }
    }

    if (!session?.access_token) {
      throw new Error('Your session has expired or you are signed out. Please sign in again.');
    }
  }

  const headers: Record<string, string> = {
    apikey: SUPABASE_ANON_KEY,
  };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  const { data, error } = await supabase.functions.invoke('live-quiz-arena', {
    body: { action, ...fields },
    headers,
  });
  if (import.meta.env.DEV && action === LIVE_QUIZ_ARENA_ACTIONS.saveDraft) {
    const responseContext = error && typeof error === 'object' && 'context' in error
      ? (error as { context?: unknown }).context
      : null;
    console.debug('[LiveQuizArena] Save Draft Edge response', {
      status: responseContext instanceof Response ? responseContext.status : error ? null : 200,
      transportError: error instanceof Error ? error.message : null,
      applicationError: typeof data?.error === 'string' ? data.error : null,
      responseKeys: data && typeof data === 'object' ? Object.keys(data) : [],
    });
  }
  if (!error && !data?.error) return data as T;

  let responseError: Record<string, unknown> = {};
  let responseStatus: number | null = null;
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;
  if (context instanceof Response) {
    responseStatus = context.status;
    try {
      const body: unknown = await context.clone().json();
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        responseError = body as Record<string, unknown>;
      }
    } catch {
      responseError = {};
    }
  }

  const isAdminAuthAction = [
    LIVE_QUIZ_ARENA_ACTIONS.adminChangeSecret,
    LIVE_QUIZ_ARENA_ACTIONS.adminVerifySecretKeyRecovery,
    LIVE_QUIZ_ARENA_ACTIONS.adminResetSecretKeyRecovery,
    LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretStatus,
    LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretOptions,
    LIVE_QUIZ_ARENA_ACTIONS.adminSelectSecret,
    LIVE_QUIZ_ARENA_ACTIONS.adminUpdateProfile,
    LIVE_QUIZ_ARENA_ACTIONS.adminResolveIdentifier,
    LIVE_QUIZ_ARENA_ACTIONS.adminCheckIdAvailable,
  ].includes(action as any);

  const defaultFallbackMessage = isAdminAuthAction
    ? 'Administrator authentication request failed.'
    : 'Live Quiz Arena request failed.';

  const errorName = error && typeof error === 'object' && 'name' in error
    ? String((error as { name?: unknown }).name || '')
    : '';
  const rawSdkMessage = error instanceof Error ? error.message : '';
  const backendErrorMessage =
    (typeof data?.error === 'string' && data.error) ||
    (typeof responseError.error === 'string' && responseError.error) ||
    '';

  let friendlyErrorMessage = backendErrorMessage;
  if (!friendlyErrorMessage) {
    if (
      errorName === 'FunctionsFetchError' ||
      rawSdkMessage.toLowerCase().includes('failed to send a request to the edge function')
    ) {
      friendlyErrorMessage = isPublicAction
        ? 'Unable to connect to the Live Quiz Arena service. Please check your network connection and try again.'
        : 'Unable to reach the Live Quiz Arena service. Please check your network connection or try signing in again.';
    } else if (errorName === 'FunctionsRelayError') {
      friendlyErrorMessage = 'The Live Quiz Arena service is temporarily unavailable. Please try again in a moment.';
    } else if (responseStatus === 401) {
      friendlyErrorMessage = 'Your session has expired. Please sign in again.';
    } else if (responseStatus !== null && responseStatus >= 500) {
      friendlyErrorMessage = 'The Live Quiz Arena server could not complete your request right now. Please try again safely.';
    } else {
      friendlyErrorMessage = rawSdkMessage || defaultFallbackMessage;
    }
  }

  const responseRequestId =
    (typeof data?.request_id === 'string' && data.request_id) ||
    (typeof responseError.request_id === 'string' && responseError.request_id) ||
    '';
  const errorMessage = responseRequestId
    ? `${friendlyErrorMessage} (Ref: ${responseRequestId.slice(0, 8)})`
    : friendlyErrorMessage;
  const arenaError = new Error(errorMessage);
  const responseDiagnostics = data?.diagnostics ?? responseError.diagnostics;
  if (
    responseDiagnostics &&
    typeof responseDiagnostics === 'object' &&
    'events' in responseDiagnostics &&
    Array.isArray((responseDiagnostics as { events?: unknown }).events)
  ) {
    (arenaError as Error & { diagnostics?: LiveQuizDraftDiagnosticTrace }).diagnostics =
      responseDiagnostics as LiveQuizDraftDiagnosticTrace;
  }
  if (responseRequestId) {
    (arenaError as any).requestId = responseRequestId;
  }
  if (responseStatus !== null) {
    (arenaError as any).status = responseStatus;
  }
  throw arenaError;
}

export async function getLiveQuizAdminContext(secretCode: string, collegeId?: string): Promise<{
  colleges: LiveQuizAdminCollege[];
  admin?: { full_name: string };
}> {
  void secretCode; // Secret verification is completed by admin-auth before dashboard access.
  return await invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminContext, {
    ...(collegeId ? { college_id: collegeId } : {}),
  });
}

const ADMIN_LOCAL_REGISTRY_KEY = 'study_mate_admin_registry';

export interface AdminLocalIdentity {
  adminId: string;
  email: string;
  fullName?: string;
  collegeName?: string;
  collegeId?: string;
  updated_at?: string;
}

export function saveAdminLocalMapping(identity: {
  adminId?: string | null;
  email?: string | null;
  fullName?: string | null;
  collegeName?: string | null;
  collegeId?: string | null;
}): void {
  if (typeof window === 'undefined') return;
  const cleanId = (identity.adminId || '').trim();
  const cleanEmail = (identity.email || '').trim().toLowerCase();
  if (!cleanEmail) return;

  const normId = cleanId ? normalizeAdminId(cleanId) : '';

  try {
    const raw = localStorage.getItem(ADMIN_LOCAL_REGISTRY_KEY);
    let registry: Record<string, AdminLocalIdentity> = {};
    if (raw) {
      try {
        registry = JSON.parse(raw);
      } catch {
        registry = {};
      }
    }

    const entry: AdminLocalIdentity = {
      adminId: normId,
      email: cleanEmail,
      fullName: identity.fullName || '',
      collegeName: identity.collegeName || '',
      collegeId: identity.collegeId || '',
      updated_at: new Date().toISOString(),
    };

    if (identity.collegeName) {
      try {
        sessionStorage.setItem('study_mate_admin_college_name', identity.collegeName.trim());
        sessionStorage.setItem('pending_admin_college_name', identity.collegeName.trim());
      } catch {
        // ignore storage error
      }
    }
    if (identity.collegeId) {
      try {
        sessionStorage.setItem('study_mate_admin_college_id', identity.collegeId.trim());
        sessionStorage.setItem('pending_admin_college_id', identity.collegeId.trim());
      } catch {
        // ignore storage error
      }
    }

    if (normId) {
      registry[normId] = entry;
      localStorage.setItem(`study_mate_admin_id_${normId}`, cleanEmail);
      try {
        sessionStorage.setItem('pending_admin_id', normId);
        sessionStorage.setItem('last_known_admin_id', normId);
      } catch {
        // ignore sessionStorage error
      }
    }

    registry[cleanEmail] = entry;
    if (normId) {
      localStorage.setItem(`study_mate_admin_email_${cleanEmail}`, normId);
    }
    try {
      sessionStorage.setItem('pending_admin_email', cleanEmail);
      sessionStorage.setItem('last_known_admin_email', cleanEmail);
    } catch {
      // ignore sessionStorage error
    }

    localStorage.setItem(ADMIN_LOCAL_REGISTRY_KEY, JSON.stringify(registry));
  } catch (_e) {
    // Non-blocking storage error
  }
}

export function getAdminEmailFromLocalRegistry(adminId: string): string | null {
  if (typeof window === 'undefined') return null;
  const normId = normalizeAdminId(adminId);
  if (!normId) return null;

  try {
    // 1. Direct key check
    const direct = localStorage.getItem(`study_mate_admin_id_${normId}`);
    if (direct && direct.includes('@')) return direct.trim().toLowerCase();

    // 2. Registry object check
    const raw = localStorage.getItem(ADMIN_LOCAL_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, AdminLocalIdentity> = JSON.parse(raw);
      if (registry[normId]?.email) {
        return registry[normId].email.trim().toLowerCase();
      }
      for (const item of Object.values(registry)) {
        if (item.adminId && normalizeAdminId(item.adminId) === normId && item.email) {
          return item.email.trim().toLowerCase();
        }
      }
    }

    // 3. SessionStorage pending or last known
    const pendingId = sessionStorage.getItem('pending_admin_id') || sessionStorage.getItem('last_known_admin_id');
    const pendingEmail = sessionStorage.getItem('pending_admin_email') || sessionStorage.getItem('last_known_admin_email');
    if (pendingId && pendingEmail && normalizeAdminId(pendingId) === normId && pendingEmail.includes('@')) {
      return pendingEmail.trim().toLowerCase();
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function getAdminIdFromLocalRegistry(email: string): string | null {
  if (typeof window === 'undefined') return null;
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) return null;

  try {
    // 1. Direct key check
    const direct = localStorage.getItem(`study_mate_admin_email_${cleanEmail}`);
    if (direct) return normalizeAdminId(direct);

    // 2. Registry object check
    const raw = localStorage.getItem(ADMIN_LOCAL_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, AdminLocalIdentity> = JSON.parse(raw);
      if (registry[cleanEmail]?.adminId) {
        return normalizeAdminId(registry[cleanEmail].adminId);
      }
      for (const item of Object.values(registry)) {
        if (item.email && item.email.trim().toLowerCase() === cleanEmail && item.adminId) {
          return normalizeAdminId(item.adminId);
        }
      }
    }

    // 3. SessionStorage check
    const pendingId = sessionStorage.getItem('pending_admin_id') || sessionStorage.getItem('last_known_admin_id');
    const pendingEmail = sessionStorage.getItem('pending_admin_email') || sessionStorage.getItem('last_known_admin_email');
    if (pendingId && pendingEmail && pendingEmail.trim().toLowerCase() === cleanEmail) {
      return normalizeAdminId(pendingId);
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export async function resolveAdminIdentifier(identifier: string): Promise<string> {
  const clean = (identifier || '').trim();
  if (!clean) throw new Error('Admin ID or College Gmail is required.');
  const normalized = normalizeAdminId(clean);

  // 1. Try server Edge Function if deployed
  try {
    const res = await invokeArena<{ email: string }>(LIVE_QUIZ_ARENA_ACTIONS.adminResolveIdentifier, {
      identifier: clean.includes('@') ? clean.toLowerCase() : normalized,
    });
    if (res?.email) {
      const resolvedEmail = res.email.trim().toLowerCase();
      if (!clean.includes('@')) {
        saveAdminLocalMapping({ adminId: normalized, email: resolvedEmail });
      }
      return resolvedEmail;
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('registered as a student') || msg.includes('Student Login')) {
      throw err;
    }
    // Fallback if edge function is pending or unreachable
  }

  if (clean.includes('@')) return clean.toLowerCase();

  // 2. Check local persistent admin registry in localStorage
  const fromRegistry = getAdminEmailFromLocalRegistry(normalized);
  if (fromRegistry) {
    return fromRegistry;
  }

  // 3. Check sessionStorage pending registration
  if (typeof window !== 'undefined') {
    const pendingId = sessionStorage.getItem('pending_admin_id') || sessionStorage.getItem('last_known_admin_id');
    const pendingEmail = sessionStorage.getItem('pending_admin_email') || sessionStorage.getItem('last_known_admin_email');
    if (pendingId && pendingEmail && normalizeAdminId(pendingId) === normalized) {
      const email = pendingEmail.trim().toLowerCase();
      saveAdminLocalMapping({ adminId: normalized, email });
      return email;
    }
  }

  // 4. Check active Supabase session / user
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const sessionUser = session?.user;
    if (sessionUser && sessionUser.email) {
      const meta = sessionUser.user_metadata || {};
      const metaAdminId = meta.admin_id ? normalizeAdminId(meta.admin_id) : '';

      if (metaAdminId === normalized) {
        saveAdminLocalMapping({ adminId: normalized, email: sessionUser.email, fullName: meta.full_name });
        return sessionUser.email.trim().toLowerCase();
      }

      // Self-heal: If user has completed secret setup or role is admin, but admin_id was stripped/omitted in user_metadata
      if (meta.secret_setup_completed === true || meta.role === 'admin' || meta.secret_code_hash) {
        try {
          await supabase.auth.updateUser({
            data: {
              ...meta,
              role: 'admin',
              admin_id: normalized,
            },
          });
        } catch {
          // ignore non-blocking background update error
        }
        saveAdminLocalMapping({ adminId: normalized, email: sessionUser.email, fullName: meta.full_name });
        return sessionUser.email.trim().toLowerCase();
      }
    }
  } catch {
    // Continue fallback
  }

  // 5. Check cached Supabase auth tokens in localStorage
  if (typeof window !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('auth-token'))) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            const user = parsed?.user || parsed?.currentSession?.user;
            if (user?.email) {
              const meta = user.user_metadata || {};
              const userAdminId = meta.admin_id ? normalizeAdminId(meta.admin_id) : '';
              if (userAdminId === normalized) {
                const email = user.email.trim().toLowerCase();
                saveAdminLocalMapping({ adminId: normalized, email, fullName: meta.full_name });
                return email;
              }
              // If this is an admin account and no other admin id is registered
              if (meta.secret_setup_completed === true || meta.role === 'admin') {
                const email = user.email.trim().toLowerCase();
                saveAdminLocalMapping({ adminId: normalized, email, fullName: meta.full_name });
                return email;
              }
            }
          }
        }
      }
    } catch {
      // Continue fallback
    }
  }

  throw new Error(`Could not find an administrator account for Admin ID "${clean}". Please enter your registered college Gmail.`);
}

export async function checkAdminIdAvailability(adminId: string): Promise<boolean> {
  const clean = (adminId || '').trim();
  if (!clean || clean.length < 3) return false;
  const normalized = normalizeAdminId(clean);

  try {
    const res = await invokeArena<{ available: boolean }>(LIVE_QUIZ_ARENA_ACTIONS.adminCheckIdAvailable, {
      admin_id: normalized,
    });
    return res.available;
  } catch {
    // If edge function is not deployed yet, check local registry
    const existing = getAdminEmailFromLocalRegistry(normalized);
    if (existing) {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user && user.email?.toLowerCase() === existing.toLowerCase()) {
          return true;
        }
      } catch {
        // ignore
      }
      return false;
    }
    return true;
  }
}

export async function getAdminSecretStatus(_collegeId?: string): Promise<AdminSecretStatusOutput> {
  const status = await getAdminAccountStatus();
  return {
    configured: status.configured,
    masked_code: status.masked_code,
    last_changed_at: status.last_changed_at,
    college_id: status.college_id,
    college_name: status.college_name,
    full_name: status.full_name,
    department: status.department,
    admin_id: status.admin_id,
    identity_complete: status.identity_complete,
  };
}
export async function changeAdminSecretCode(input: AdminChangeSecretInput): Promise<AdminChangeSecretOutput> {
  const cleanNew = (input.new_secret || '').trim();
  if (!cleanNew) {
    throw new Error('A new secret code is required.');
  }

  if (input.is_custom) {
    const validation = validateCustomAdminSecret(cleanNew);
    if (!validation.valid) {
      throw new Error(validation.message || 'The custom secret code format is invalid.');
    }
  } else {
    if (!validateAdminSecretCode(cleanNew)) {
      throw new Error('The secret code format is invalid.');
    }
  }

  const { data, error } = await supabase.functions.invoke('admin-auth', {
    body: {
      action: 'change_secret',
      college_id: input.college_id,
      password: input.password,
      current_secret_code: input.current_secret_code,
      new_secret: cleanNew,
      is_custom: input.is_custom,
    },
  });
  if (error || !data || typeof data !== 'object' || typeof (data as { error?: unknown }).error === 'string') {
    const msg =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : error instanceof Error
          ? error.message
          : 'Could not update administrator secret key.';
    throw new Error(msg);
  }
  return data as AdminChangeSecretOutput;
}

export async function verifyAdminSecretKeyRecoverySession(): Promise<void> {
  await invokeArena<{ valid: true }>(LIVE_QUIZ_ARENA_ACTIONS.adminVerifySecretKeyRecovery, {});
}

export async function resetAdminSecretKeyFromRecovery(
  newSecret: string,
  confirmSecret: string,
): Promise<void> {
  const result = await invokeArena<{ success: boolean; message?: string }>(
    LIVE_QUIZ_ARENA_ACTIONS.adminResetSecretKeyRecovery,
    {
      new_secret: newSecret,
      confirm_secret: confirmSecret,
    },
  );
  if (!result.success) {
    throw new Error(result.message || 'The secret key could not be reset.');
  }
}

async function getAuthorizedAdminCollegeIds(): Promise<string[]> {
  const context = await getLiveQuizAdminContext('');
  const collegeIds = (context.colleges || []).map((college) => college.id).filter(Boolean);
  if (!collegeIds.length) throw new Error('A configured administrator college is required.');
  return collegeIds;
}

export async function getLiveQuizDashboard(page = 1, pageSize = 5): Promise<LiveQuizDashboard> {
  const safePage = Math.max(1, page);
  const safePageSize = Math.max(1, Math.min(pageSize, 50));
  try {
    const res = await invokeArena<LiveQuizDashboard>(LIVE_QUIZ_ARENA_ACTIONS.dashboard, {
      page: safePage,
      page_size: safePageSize,
    });
    if (res && res.completed_quizzes) {
      return res;
    }
    // If remote edge function returned unpaginated legacy structure, patch it
    const completedList = (res.recent_quizzes || []).filter((q) => q.status === 'completed');
    const totalCount = res.stats?.completed_quizzes ?? completedList.length;
    return {
      ...res,
      recent_quizzes: completedList.slice(0, safePageSize),
      completed_quizzes: {
        items: completedList.slice(0, safePageSize),
        total_count: totalCount,
        page: safePage,
        page_size: safePageSize,
        total_pages: Math.max(1, Math.ceil(totalCount / safePageSize)),
      },
      total_security_alerts: res.total_security_alerts ?? (res.notifications?.length || 0),
    };
  } catch (_error: unknown) {
    // Client-side fallback if edge function is unreachable or deployment is pending
    const collegeIds = await getAuthorizedAdminCollegeIds();
    const offset = (safePage - 1) * safePageSize;

    const statuses = ['draft', 'hosted', 'live', 'completed', 'cancelled'] as const;
    const [counts, completedQueryResult, participantsCount, alertsCountResult] = await Promise.all([
      Promise.all(statuses.map(async (status) => {
        const { count, error } = await supabase
          .from('live_quizzes')
          .select('id', { count: 'exact', head: true })
          .in('college_id', collegeIds)
          .eq('status', status);
        if (error) {
          return [status, 0] as const;
        }
        return [status, count || 0] as const;
      })),
      supabase
        .from('live_quizzes')
        .select('id, college_id, created_by, title, subject, status, created_at, updated_at, question_count, total_marks, attempt_duration_minutes, start_mode, scheduled_start_at, scheduled_end_at', { count: 'exact' })
        .in('college_id', collegeIds)
        .eq('status', 'completed')
        .is('archived_at', null)
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + safePageSize - 1),
      (async () => {
        try {
          const { data: quizzes } = await supabase
            .from('live_quizzes')
            .select('id')
            .in('college_id', collegeIds);
          if (!quizzes?.length) return 0;
          const quizIds = quizzes.map((q) => q.id);
          const { data: parts } = await supabase
            .from('live_quiz_participants')
            .select('user_id')
            .in('quiz_id', quizIds);
          return new Set((parts || []).map((p) => p.user_id)).size;
        } catch {
          return 0;
        }
      })(),
      supabase
        .from('live_quiz_admin_notifications')
        .select('id', { count: 'exact', head: true })
        .in('college_id', collegeIds),
    ]);

    const countByStatus = Object.fromEntries(counts) as Record<(typeof statuses)[number], number>;
    const completedList = (completedQueryResult.data || []) as LiveQuizListItem[];
    const totalCompleted = completedQueryResult.count || 0;
    const completedIds = completedList.map((q) => q.id);

    // Fetch attempt stats
    const attemptStats = new Map<string, { count: number; avgScore: number | null }>();
    if (completedIds.length) {
      try {
        const { data: attempts } = await supabase
          .from('live_quiz_attempts')
          .select('quiz_id, total_score')
          .in('quiz_id', completedIds);
        const grouped = new Map<string, number[]>();
        (attempts || []).forEach((a) => {
          const scores = grouped.get(a.quiz_id) || [];
          if (typeof a.total_score === 'number') scores.push(a.total_score);
          grouped.set(a.quiz_id, scores);
        });
        completedIds.forEach((id) => {
          const scores = grouped.get(id) || [];
          const avg = scores.length > 0 ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null;
          attemptStats.set(id, { count: scores.length, avgScore: avg });
        });
      } catch {
        // ignore
      }
    }

    const enrichedCompleted = completedList.map((q) => ({
      ...q,
      attempt_count: attemptStats.get(q.id)?.count || 0,
      average_score: attemptStats.get(q.id)?.avgScore ?? null,
    }));

    const totalPages = Math.max(1, Math.ceil(totalCompleted / safePageSize));

    return {
      stats: {
        total_quizzes: statuses.reduce((sum, s) => sum + (countByStatus[s] || 0), 0),
        draft_quizzes: countByStatus.draft || 0,
        hosted_quizzes: countByStatus.hosted || 0,
        live_quizzes: countByStatus.live || 0,
        completed_quizzes: countByStatus.completed || 0,
        total_participants: participantsCount,
      },
      recent_quizzes: enrichedCompleted,
      completed_quizzes: {
        items: enrichedCompleted,
        total_count: totalCompleted,
        page: safePage,
        page_size: safePageSize,
        total_pages: totalPages,
      },
      total_security_alerts: alertsCountResult.count || 0,
    };
  }
}

export async function listLiveQuizzes(collegeId?: string): Promise<LiveQuizListItem[]> {
  try {
    const result = await invokeArena<{ quizzes: LiveQuizListItem[] }>(
      LIVE_QUIZ_ARENA_ACTIONS.listQuizzes,
      collegeId ? { college_id: collegeId } : {},
    );
    return result.quizzes;
  } catch (_error: unknown) {
    const collegeIds = collegeId ? [collegeId] : await getAuthorizedAdminCollegeIds();
    const { data, error } = await supabase
      .from('live_quizzes')
      .select('id, college_id, created_by, title, subject, status, created_at, updated_at')
      .in('college_id', collegeIds)
      .order('updated_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []) as LiveQuizListItem[];
  }
}

export async function getLiveQuizAudienceOptions(collegeId: string): Promise<LiveQuizAudienceOptions> {
  const cleanId = (collegeId || '').trim();
  if (!cleanId) {
    return {
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    };
  }

  try {
    const res = await invokeArena<LiveQuizAudienceOptions>(LIVE_QUIZ_ARENA_ACTIONS.audienceOptions, { college_id: cleanId });
    if (res && (
      (res.departments && res.departments.length > 0) ||
      (res.years && res.years.length > 0) ||
      (res.branches && res.branches.length > 0) ||
      (res.divisions && res.divisions.length > 0) ||
      (res.semesters && res.semesters.length > 0)
    )) {
      return {
        ...res,
        departments: uniqueDepartments(res.departments || []),
      };
    }
  } catch (_error: unknown) {
    // Continue to database records
  }

  const collegeIds = await getAuthorizedAdminCollegeIds();
  if (collegeIds.length === 0) {
    throw new Error('You are not authorized to view audience options.');
  }

  const collegeName = await resolveCollegeName(cleanId);

  // 1. Query live_quiz_audience_catalog table
  let catalogRows: any[] = [];
  try {
    const { data } = await supabase
      .from('live_quiz_audience_catalog')
      .select('department, year_of_study, branch, division, semester')
      .eq('college_id', cleanId);
    if (data && data.length > 0) {
      catalogRows = data;
    }
  } catch {
    // ignore
  }

  // 2. Query public.profiles table by college_id
  let profilesRows: any[] = [];
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('department, year_of_study, branch, division, semester')
      .eq('college_id', cleanId);

    if (!error && data) {
      profilesRows.push(...data);
    } else if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
      const { data: fallbackData } = await supabase
        .from('profiles')
        .select('year_of_study, semester')
        .eq('college_id', cleanId);
      if (fallbackData) {
        profilesRows.push(...fallbackData);
      }
    }
  } catch {
    // ignore
  }

  // 3. If collegeName is known, also match profiles where college_name = collegeName
  if (collegeName && collegeName !== cleanId && collegeName !== 'Authorized College') {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('department, year_of_study, branch, division, semester')
        .eq('college_name', collegeName);

      if (!error && data) {
        profilesRows.push(...data);
      } else if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
        const { data: fallbackData } = await supabase
          .from('profiles')
          .select('year_of_study, semester')
          .eq('college_name', collegeName);
        if (fallbackData) {
          profilesRows.push(...fallbackData);
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. Query live_quiz_student_requests table by college_id
  let requestRows: any[] = [];
  try {
    const { data } = await supabase
      .from('live_quiz_student_requests')
      .select('department, year_of_study, branch, division, semester')
      .eq('college_id', cleanId);
    if (data && data.length > 0) {
      requestRows = data;
    }
  } catch {
    // ignore
  }

  const uniqueVals = (vals: Array<string | null | undefined>) =>
    [...new Set((vals || []).map((v) => (v || '').trim()).filter(Boolean))].sort();

  return {
    departments: uniqueDepartments([
      ...catalogRows.map((c) => c.department || c.branch),
      ...profilesRows.map((p) => p.department || p.branch),
      ...requestRows.map((r) => r.department || r.branch),
    ]),
    years: uniqueVals([
      ...catalogRows.map((c) => c.year_of_study),
      ...profilesRows.map((p) => p.year_of_study),
      ...requestRows.map((r) => r.year_of_study),
    ]),
    branches: uniqueVals([
      ...catalogRows.map((c) => c.branch || c.department),
      ...profilesRows.map((p) => p.branch || p.department),
      ...requestRows.map((r) => r.branch || r.department),
    ]),
    divisions: uniqueVals([
      ...catalogRows.map((c) => c.division),
      ...profilesRows.map((p) => p.division),
      ...requestRows.map((r) => r.division),
    ]),
    semesters: uniqueVals([
      ...catalogRows.map((c) => c.semester),
      ...profilesRows.map((p) => p.semester),
      ...requestRows.map((r) => r.semester),
    ]),
  };
}

export async function getRegisteredAudienceColleges(): Promise<RegisteredAudienceCollege[]> {
  try {
    const res = await invokeArena<{ colleges: RegisteredAudienceCollege[] }>(
      LIVE_QUIZ_ARENA_ACTIONS.listRegisteredColleges,
      {}
    );
    if (res?.colleges && Array.isArray(res.colleges)) {
      return res.colleges;
    }
  } catch {
    // Continue to direct RPC fallback
  }

  try {
    const { data, error } = await supabase.rpc('get_registered_audience_colleges');
    if (!error && Array.isArray(data)) {
      return data.map((c: any) => ({
        id: String(c.id),
        name: String(c.name),
        student_count: Number(c.student_count || 0),
      }));
    }
  } catch {
    // Continue to direct query fallback
  }

  try {
    const { data: collegesData } = await supabase
      .from('colleges')
      .select('id, name')
      .order('name', { ascending: true });
    if (collegesData && collegesData.length > 0) {
      return collegesData.map((c: any) => ({
        id: String(c.id),
        name: String(c.name),
      }));
    }
  } catch {
    // ignore
  }

  return [];
}

function draftRowToModel(row: Record<string, any>): LiveQuizDraft {
  const strings = (val: unknown) =>
    Array.isArray(val) ? val.filter((item): item is string => typeof item === 'string') : [];
  return {
    id: row.id,
    college_id: row.college_id,
    created_by: row.created_by,
    title: row.title,
    description: row.description || '',
    subject: row.subject,
    instructions: row.instructions || '',
    audience: {
      colleges: strings(row.audience_colleges),
      departments: strings(row.audience_departments),
      years: strings(row.audience_years),
      branches: strings(row.audience_branches),
      divisions: strings(row.audience_divisions),
      semesters: strings(row.audience_semesters),
    },
    attempt_duration_minutes: row.attempt_duration_minutes,
    scheduled_start_at: row.scheduled_start_at,
    scheduled_end_at: row.scheduled_end_at,
    total_marks: Number(row.total_marks),
    question_count: Number(row.question_count),
    marks_per_question: Number(row.marks_per_question),
    negative_marking: Boolean(row.negative_marking),
    negative_marks: Number(row.negative_marks || 0),
    result_release: row.result_release,
    shuffle_options: Boolean(row.shuffle_options),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getLiveQuizDraft(quizId: string): Promise<LiveQuizDraft> {
  const result = await invokeArena<{ quiz: LiveQuizDraft }>(LIVE_QUIZ_ARENA_ACTIONS.getDraft, { quiz_id: quizId });
  return result.quiz;
}

export async function saveLiveQuizDraft(
  draft: LiveQuizDraftInput,
  diagnosticId?: string,
): Promise<LiveQuizDraftSaveResult> {
  const parsed = parseLiveQuizDraftInput(draft);
  if (!parsed.ok) throw new Error(parsed.error);
  if (import.meta.env.DEV) {
    console.debug('[LiveQuizArena] Save Draft payload before Edge request', getLiveQuizDraftDiagnosticSnapshot(parsed.value));
  }
  return invokeArena<LiveQuizDraftSaveResult>(
    LIVE_QUIZ_ARENA_ACTIONS.saveDraft,
    { quiz: parsed.value, ...(diagnosticId ? { diagnostic_id: diagnosticId } : {}) },
  );
}

export type { DeleteLiveQuizResult, RestoreLiveQuizResult };

export async function deleteLiveQuiz(quizId: string, permanent = false): Promise<DeleteLiveQuizResult> {
  return invokeArena<DeleteLiveQuizResult>(
    LIVE_QUIZ_ARENA_ACTIONS.deleteQuiz,
    { quiz_id: quizId, permanent },
  );
}

export async function archiveLiveQuiz(quizId: string): Promise<DeleteLiveQuizResult> {
  return invokeArena<DeleteLiveQuizResult>(
    LIVE_QUIZ_ARENA_ACTIONS.archiveQuiz,
    { quiz_id: quizId },
  );
}

export async function restoreLiveQuiz(quizId: string): Promise<RestoreLiveQuizResult> {
  return invokeArena<RestoreLiveQuizResult>(
    LIVE_QUIZ_ARENA_ACTIONS.restoreQuiz,
    { quiz_id: quizId },
  );
}

export async function listArchivedLiveQuizzes(collegeId?: string): Promise<LiveQuizListItem[]> {
  const result = await invokeArena<{ quizzes: LiveQuizListItem[] }>(
    LIVE_QUIZ_ARENA_ACTIONS.listArchivedQuizzes,
    { college_id: collegeId },
  );
  return result.quizzes || [];
}

export async function permanentlyDeleteLiveQuiz(quizId: string): Promise<DeleteLiveQuizResult> {
  return deleteLiveQuiz(quizId, true);
}

export async function deleteLiveQuizDraft(quizId: string): Promise<string | undefined> {
  const result = await deleteLiveQuiz(quizId);
  return result.cleanup_warning;
}

export async function getLiveQuizQuestions(quizId: string): Promise<LiveQuizQuestion[]> {
  try {
    const result = await invokeArena<{ questions: LiveQuizQuestion[] }>(
      LIVE_QUIZ_ARENA_ACTIONS.getQuestions,
      { quiz_id: quizId },
    );
    return result.questions;
  } catch (_error: unknown) {
    await getAuthorizedAdminCollegeIds();
    const { data: questions, error } = await supabase
      .from('live_quiz_questions')
      .select('*')
      .eq('quiz_id', quizId)
      .order('position', { ascending: true });
    if (error) throw new Error(error.message);
    if (!questions || !questions.length) return [];

    const { data: answerKeys } = await supabase
      .from('live_quiz_answer_keys')
      .select('question_id, correct_option, explanation')
      .eq('quiz_id', quizId);

    const keysMap = new Map((answerKeys || []).map((k) => [k.question_id, k]));
    return questions.map((q) => {
      const k = keysMap.get(q.id);
      return {
        ...q,
        correct_option: k?.correct_option ?? 0,
        explanation: k?.explanation || '',
      } as LiveQuizQuestion;
    });
  }
}

export async function saveLiveQuizQuestions(
  quizId: string,
  questions: LiveQuizQuestionInput[],
): Promise<LiveQuizQuestionSaveResult> {
  return invokeArena<LiveQuizQuestionSaveResult>(
    LIVE_QUIZ_ARENA_ACTIONS.saveQuestions,
    { quiz_id: quizId, questions },
  );
}

export async function generateLiveQuizQuestions(
  input: LiveQuizQuestionGenerationInput,
): Promise<LiveQuizQuestionInput[]> {
  const { data, error } = await supabase.functions.invoke('ai-tutor', {
    body: { action: LIVE_QUIZ_ARENA_GENERATE_QUESTIONS_ACTION, ...input },
  });
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(data, error, 'AI Tutor could not generate questions.'));
  }
  if (!Array.isArray(data?.questions)) throw new Error('AI Tutor returned an invalid question response.');
  return data.questions as LiveQuizQuestionInput[];
}

export interface RehostLiveQuizInput {
  quiz_id: string;
  mode?: 'merge' | 'new';
  attempt_duration_minutes: number;
  scheduled_start_at: string;
  scheduled_end_at: string;
  start_mode?: 'manual' | 'auto';
  audience: {
    colleges?: string[];
    departments: string[];
    years: string[];
    branches?: string[];
    divisions: string[];
    semesters: string[];
  };
}

export async function rehostLiveQuiz(
  input: RehostLiveQuizInput,
): Promise<{ quiz: LiveQuizListItem; join_code: string; mode?: 'merge' | 'new' }> {
  return invokeArena<{ quiz: LiveQuizListItem; join_code: string }>(
    LIVE_QUIZ_ARENA_ACTIONS.rehostQuiz,
    { ...input },
  );
}
export async function hostLiveQuiz(quizId: string): Promise<{ quiz: LiveQuizHostState['quiz']; join_code: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.hostQuiz, { quiz_id: quizId });
}

export async function getLiveQuizHostState(quizId: string): Promise<LiveQuizHostState> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.getHostQuiz, { quiz_id: quizId });
}

export async function startLiveQuiz(quizId: string): Promise<{ quiz: { id: string; status: 'live'; started_at: string } }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.startQuiz, { quiz_id: quizId });
}

export async function closeLiveQuiz(quizId: string): Promise<void> {
  await invokeArena(LIVE_QUIZ_ARENA_ACTIONS.closeQuiz, { quiz_id: quizId });
}

export async function closeLiveQuizJoins(
  quizId: string,
): Promise<{ quiz: { id: string; join_closed_at: string } }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.closeQuizJoins, { quiz_id: quizId });
}

export async function endLiveQuiz(
  quizId: string,
): Promise<{ quiz: { id: string; status: 'completed'; ended_at: string } }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.endQuiz, { quiz_id: quizId });
}

export async function cancelLiveQuiz(quizId: string): Promise<{ quiz: { id: string; status: 'cancelled'; cancelled_at: string } }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.cancelQuiz, { quiz_id: quizId });
}

export async function extendLiveQuizTime(
  quizId: string,
  extensionMinutes: number,
  requestToken?: string,
): Promise<ExtendQuizTimeResult> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.extendQuizTime, {
    quiz_id: quizId,
    extension_minutes: extensionMinutes,
    request_token: requestToken || undefined,
  });
}

export async function listAvailableLiveQuizzes(): Promise<{ profile_ready: boolean; academic_verified?: boolean; quizzes: LiveQuizAvailableItem[] }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.listAvailableQuizzes);
}

export async function joinLiveQuiz(joinCode: string, usn?: string): Promise<{ quiz_id: string; already_joined: boolean }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.joinQuiz, { join_code: joinCode, usn });
}

export async function joinAvailableLiveQuiz(quizId: string, usn?: string, joinCode?: string): Promise<{ quiz_id: string; already_joined: boolean }> {
  if (!joinCode || !joinCode.trim()) {
    throw new Error('A valid Live Quiz Code is required to join any quiz. Bypassing code verification is not permitted.');
  }
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.joinQuiz, { join_code: joinCode.trim(), usn, quiz_id: quizId });
}

export async function getLiveQuizWaitingRoom(quizId: string): Promise<LiveQuizWaitingRoom> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.getWaitingRoom, { quiz_id: quizId });
}

export async function beginLiveQuizAttempt(quizId: string): Promise<LiveQuizAttemptState> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.beginAttempt, { quiz_id: quizId });
}

export async function getLiveQuizAttempt(quizId: string): Promise<LiveQuizAttemptState> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.getAttempt, { quiz_id: quizId });
}

export async function saveLiveQuizAttemptResponse(
  attemptId: string,
  questionId: string,
  selectedOption: number | null,
): Promise<{ status: string; saved_at: string | null }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.saveAttemptResponse, {
    attempt_id: attemptId,
    question_id: questionId,
    selected_option: selectedOption,
  });
}

export async function submitLiveQuizQuestionAnswer(
  attemptId: string,
  questionId: string,
  selectedOption: number,
): Promise<LiveQuizQuestionAnswerResult> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.submitQuestionAnswer, {
    attempt_id: attemptId,
    question_id: questionId,
    selected_option: selectedOption,
  });
}

export async function submitLiveQuizAttempt(
  attemptId: string,
  reason: 'normal' | 'fullscreen_exit' = 'normal',
  diagnosticId?: string,
): Promise<LiveQuizSubmissionResult> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.submitAttempt, {
    attempt_id: attemptId,
    reason,
    ...(diagnosticId ? { diagnostic_id: diagnosticId } : {}),
  });
}

export async function recordLiveQuizFullscreenEvent(
  attemptId: string,
  eventType: LiveQuizFullscreenTelemetryEventType,
  details: {
    client_occurred_at: string;
    visibility_state?: string;
    fullscreen_active?: boolean;
    submission_reason?: string;
    failure_reason?: string;
    error_code?: string;
    diagnostic_id?: string;
  },
): Promise<{ recorded: true; server_timestamp: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.recordFullscreenEvent, {
    attempt_id: attemptId,
    event_type: eventType,
    details,
  });
}

export async function getLiveQuizFullscreenEventHistory(): Promise<{ events: LiveQuizSecurityAuditLog[] }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminFullscreenEventHistory);
}

function normalizeFullscreenIncidentNotification(notif: LiveQuizAdminNotification): LiveQuizAdminNotification {
  const reason = [notif.student_reason, notif.reopen_student_reason, notif.reason, notif.appeal_reason, notif.explanation]
    .find((value) => typeof value === 'string' && value.trim().length > 0)?.trim() || null;
  const status = String(notif.incident_status || notif.status || notif.reopen_status || '').toLowerCase();
  const isSubmitted = Boolean(reason) || ['pending_review', 'requested', 'reason_submitted'].includes(status);
  const submittedAt = notif.reason_submitted_at || notif.reopen_submitted_at || notif.submitted_at ||
    notif.reopen_requested_at || notif.requested_at || (isSubmitted ? notif.updated_at : null) || null;
  return {
    ...notif,
    student_reason: reason,
    reason_submitted_at: submittedAt,
    requested_at: notif.requested_at || submittedAt,
    incident_status: isSubmitted && (!notif.incident_status || notif.incident_status === 'pending_reason') ? 'pending_review' : notif.incident_status,
    fullscreen_reason_submitted: Boolean(notif.fullscreen_reason_submitted || isSubmitted),
  };
}

export async function getLiveQuizAdminNotifications(
  page = 1,
  pageSize = 5,
  filters?: { status?: string; quiz_id?: string; search?: string }
): Promise<PaginatedLiveQuizAlerts & { quizzes?: Array<{ id: string; title: string }> }> {
  const safePage = Math.max(1, page);
  const safePageSize = Math.max(1, Math.min(pageSize, 50));
  try {
    const res = await invokeArena<PaginatedLiveQuizAlerts & { quizzes?: Array<{ id: string; title: string }> }>(
      LIVE_QUIZ_ARENA_ACTIONS.adminNotifications,
      {
        page: safePage,
        page_size: safePageSize,
        ...(filters?.status ? { status: filters.status } : {}),
        ...(filters?.quiz_id ? { quiz_id: filters.quiz_id } : {}),
        ...(filters?.search ? { search: filters.search } : {}),
      },
    );
    if (res && typeof res.total_count === 'number') {
      return { ...res, notifications: (res.notifications || []).map(normalizeFullscreenIncidentNotification) };
    }
    const list = res?.notifications || [];
    return {
      notifications: list.slice(0, safePageSize).map(normalizeFullscreenIncidentNotification),
      total_count: list.length,
      page: safePage,
      page_size: safePageSize,
      total_pages: Math.max(1, Math.ceil(list.length / safePageSize)),
    };
  } catch (_error: unknown) {
    const collegeIds = await getAuthorizedAdminCollegeIds();
    const offset = (safePage - 1) * safePageSize;
    const { data, count, error } = await supabase
      .from('live_quiz_admin_notifications')
      .select('*', { count: 'exact' })
      .in('college_id', collegeIds)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + safePageSize - 1);

    if (error) {
      throw new Error(error.message || 'Admin notifications could not be loaded.');
    }

    const totalCount = count || 0;
    const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
    const rawList = (data || []) as LiveQuizAdminNotification[];

    // Enrich with permissions
    const attemptIds = rawList.map((n) => n.attempt_id).filter(Boolean);
    const permsMap = new Map<string, any>();
    if (attemptIds.length) {
      try {
        const { data: perms } = await supabase
          .from('live_quiz_reopen_permissions')
          .select('*')
          .in('attempt_id', attemptIds)
          .order('created_at', { ascending: false });
        (perms || []).forEach((p) => {
          const existing = permsMap.get(p.attempt_id);
          if (!existing || (p.status === 'consumed' && existing.status !== 'consumed')) {
            permsMap.set(p.attempt_id, p);
          }
        });
      } catch {
        // ignore
      }
    }

    const enriched = rawList.map((notif) => {
      const perm = permsMap.get(notif.attempt_id);
      let reopenStatus: LiveQuizReopenStatus = 'awaiting_review';
      if (perm) {
        if (perm.status === 'granted') reopenStatus = 'approved';
        else if (perm.status === 'consumed') reopenStatus = 'used';
        else if (perm.status === 'rejected') reopenStatus = 'rejected';
        else if (perm.status === 'expired') reopenStatus = 'expired';
      }
      return {
        ...notif,
        reopen_status: reopenStatus,
        reopen_granted: Boolean(perm && perm.status === 'granted'),
        reopen_used: Boolean(perm && perm.status === 'consumed'),
        reopen_reason: perm?.admin_reason || null,
        student_reason: perm?.student_reason || notif.student_reason || notif.reopen_student_reason || notif.reason || notif.appeal_reason || notif.explanation || null,
        reason_submitted_at: perm?.student_requested_at || perm?.requested_at || notif.reason_submitted_at ||
          notif.reopen_submitted_at || notif.submitted_at || notif.reopen_requested_at || notif.requested_at || null,
        requested_at: perm?.student_requested_at || perm?.requested_at || notif.requested_at || null,
        reopen_granted_at: perm?.granted_at || null,
        reopen_consumed_at: perm?.consumed_at || null,
        can_reopen: reopenStatus === 'awaiting_review' || reopenStatus === 'approved',
      };
    });

    return {
      notifications: enriched.map(normalizeFullscreenIncidentNotification),
      total_count: totalCount,
      page: safePage,
      page_size: safePageSize,
      total_pages: totalPages,
    };
  }
}

export async function adminApproveReopen(
  attemptId: string,
  reason?: string,
  deductionMarks?: number,
  incidentId?: string,
  confirmChange?: boolean
): Promise<{ success: boolean; permission: LiveQuizReopenPermission; message: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminApproveReopen, {
    attempt_id: attemptId,
    reason: reason || undefined,
    ...(deductionMarks !== undefined ? { deduction_marks: deductionMarks } : {}),
    ...(incidentId ? { incident_id: incidentId } : {}),
    ...(confirmChange !== undefined ? { confirm_change: confirmChange } : {}),
  });
}

export async function adminRejectReopen(
  attemptId: string,
  reason?: string,
  incidentId?: string,
  confirmChange?: boolean
): Promise<{ success: boolean; message: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminRejectReopen, {
    attempt_id: attemptId,
    reason: reason || undefined,
    ...(incidentId ? { incident_id: incidentId } : {}),
    ...(confirmChange !== undefined ? { confirm_change: confirmChange } : {}),
  });
}

export async function adminSetReopenDecision(
  attemptId: string,
  decision: LiveQuizReopenDecision,
  reason?: string,
  deductionMarks?: number,
  incidentId?: string,
  confirmChange?: boolean
): Promise<{ success: boolean; permission?: LiveQuizReopenPermission; status: string; message: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminSetReopenDecision, {
    attempt_id: attemptId,
    decision,
    reason: reason || undefined,
    ...(deductionMarks !== undefined ? { deduction_marks: deductionMarks } : {}),
    ...(incidentId ? { incident_id: incidentId } : {}),
    ...(confirmChange !== undefined ? { confirm_change: confirmChange } : {}),
  });
}

export async function adminReviewFullscreenIncident(
  input: AdminReviewFullscreenIncidentInput
): Promise<{
  success: boolean;
  incident_id: string;
  status: 'approved' | 'rejected';
  deduction_marks: number;
  original_score: number | null;
  penalty_marks: number | null;
  final_score: number | null;
  message: string;
}> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminReviewFullscreenIncident, { ...input });
}

export async function listAttemptFullscreenIncidents(
  attemptId: string
): Promise<{
  attempt_id: string;
  original_score: number | null;
  penalty_marks: number;
  final_score: number | null;
  incidents: LiveQuizFullscreenIncident[];
  audit_logs: LiveQuizSecurityAuditLog[];
}> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.listAttemptFullscreenIncidents, { attempt_id: attemptId });
}

export async function adminResetReopenPending(
  attemptId: string,
  reason?: string
): Promise<{ success: boolean; permission?: LiveQuizReopenPermission; status: string; message: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminResetReopenPending, {
    attempt_id: attemptId,
    reason: reason || undefined,
  });
}

export async function studentCheckReopen(
  attemptId: string
): Promise<{
  eligible: boolean;
  status: string;
  message?: string;
  quiz_id?: string;
  quiz_title?: string;
  remaining_seconds?: number;
  admin_reason?: string | null;
  reopen_admin_reason?: string | null;
  granted_at?: string;
  fullscreen_exit_count?: number;
  fullscreen_reason_submitted?: boolean;
  reopen_count?: number;
  permanently_submitted?: boolean;
  reopen_opportunity_used?: boolean;
  can_submit_reopen_reason?: boolean;
  incident_id?: string | null;
  incident_number?: number | null;
  incident_status?: LiveQuizFullscreenIncidentStatus | string | null;
  reopen_available?: boolean;
  fullscreen_exited_at?: string | null;
  reason_deadline_at?: string | null;
  reason_submitted_at?: string | null;
  elapsed_seconds?: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline?: boolean | null;
  deduction_marks?: number;
  notification_message?: string | null;
  server_now?: string;
}> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen, { attempt_id: attemptId });
}

export async function studentReopenAttempt(attemptId: string): Promise<{ success: boolean; status: string; deadline_at?: string | null; remaining_seconds?: number }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt, {
    attempt_id: attemptId,
  });
}

export async function studentRequestReopen(
  attemptId: string,
  reason: string,
  incidentId?: string
): Promise<{
  success: boolean;
  permission_id?: string | null;
  incident_id?: string | null;
  status: string;
  incident_status?: LiveQuizFullscreenIncidentStatus | string;
  student_reason?: string | null;
  reason_submitted_at?: string | null;
  elapsed_seconds?: number | null;
  elapsed_duration_label?: string | null;
  submitted_within_deadline?: boolean;
  reason_deadline_at?: string | null;
  message: string;
}> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.studentRequestReopen, {
    attempt_id: attemptId,
    reason,
    ...(incidentId ? { incident_id: incidentId } : {}),
  });
}

export async function getLiveQuizSecurityAuditLogs(
  quizId: string,
  attemptId?: string
): Promise<{ audit_logs: LiveQuizSecurityAuditLog[] }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.securityAuditLogs, {
    quiz_id: quizId,
    attempt_id: attemptId || undefined,
  });
}

export async function getLiveQuizAdminResults(quizId: string): Promise<LiveQuizAdminResults> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminResults, { quiz_id: quizId });
}

export async function getLiveQuizAdminResultResponses(
  quizId: string,
  participantId: string,
): Promise<{ responses: LiveQuizResultResponse[] }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.adminResultResponses, {
    quiz_id: quizId,
    participant_id: participantId,
  });
}

export async function releaseLiveQuizResults(quizId: string): Promise<{ released_at: string }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.releaseResults, { quiz_id: quizId });
}

export async function getLiveQuizStudentResults(): Promise<{ results: LiveQuizStudentResultListItem[] }> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.studentResults);
}

export async function getLiveQuizStudentResultDetail(
  quizId: string,
): Promise<LiveQuizStudentResultDetail> {
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.studentResultDetail, { quiz_id: quizId });
}

export async function provisionLiveQuizStudentProfile(
  input: LiveQuizStudentProvisionInput,
): Promise<{ profile: ProvisionedStudentProfile }> {
  const parsed = parseLiveQuizStudentProvisionInput(input);
  if (!parsed.ok) throw new Error(parsed.error);
  return invokeArena(LIVE_QUIZ_ARENA_ACTIONS.provisionStudentProfile, { student: parsed.value });
}

export function subscribeToLiveQuizParticipants(
  quizId: string,
  onChange: () => void,
  onStatus: (status: string) => void,
) {
  return supabase.channel(`live-quiz-host-${quizId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quiz_participants',
      filter: `quiz_id=eq.${quizId}`,
    }, onChange)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quiz_attempts',
      filter: `quiz_id=eq.${quizId}`,
    }, onChange)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quizzes',
      filter: `id=eq.${quizId}`,
    }, onChange)
    .subscribe(onStatus);
}

export function subscribeToLiveQuizRoomState(
  quizId: string,
  onChange: () => void,
  onStatus: (status: string) => void,
) {
  return supabase.channel(`live-quiz-room-${quizId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quiz_room_state',
      filter: `quiz_id=eq.${quizId}`,
    }, onChange)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quizzes',
      filter: `id=eq.${quizId}`,
    }, onChange)
    .subscribe(onStatus);
}

export function subscribeToLiveQuizzes(
  onChange: () => void,
  onStatus?: (status: string) => void,
) {
  return supabase.channel('live-quizzes-realtime')
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'live_quizzes',
    }, onChange)
    .subscribe(onStatus);
}

export function subscribeToLiveQuizAttempt(
  attemptId: string,
  onChange: (payload: any) => void,
  onStatus?: (status: string) => void,
) {
  return supabase.channel(`live-quiz-attempt-${attemptId}`)
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'live_quiz_attempts',
      filter: `id=eq.${attemptId}`,
    }, onChange)
    .subscribe(onStatus);
}

export async function uploadLiveQuizQuestionImage(quizId: string, file: File): Promise<string> {
  const allowedTypes: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  };
  const extension = allowedTypes[file.type];
  if (!extension) throw new Error('Choose a JPG, PNG, or WebP image.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Question images must be 5 MB or smaller.');
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Sign in before uploading a question image.');
  const path = `${quizId}/${auth.user.id}/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from('live-quiz-images').upload(path, file, {
    contentType: file.type,
    upsert: false,
  });
  if (error) throw new Error(`Question image upload failed: ${error.message}`);
  return path;
}

export async function getLiveQuizQuestionImageUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from('live-quiz-images').createSignedUrl(path, 60 * 60);
  if (error || !data?.signedUrl) throw new Error(error?.message || 'Question image preview could not be created.');
  return data.signedUrl;
}

export async function removeLiveQuizQuestionImages(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const { error } = await supabase.storage.from('live-quiz-images').remove(paths);
  if (error) throw new Error(`Question images could not be removed: ${error.message}`);
}

export async function updateAdminProfile(input: AdminUpdateProfileInput): Promise<AdminUpdateProfileOutput> {
  return invokeArena<AdminUpdateProfileOutput>(LIVE_QUIZ_ARENA_ACTIONS.adminUpdateProfile, input as unknown as Record<string, unknown>);
}

export interface StudentAcademicRequestData {
  request: LiveQuizStudentAcademicRequest | null;
  colleges: Array<{ id: string; name: string; aishe_code?: string; code?: string }>;
}

export async function getStudentAcademicRequest(): Promise<StudentAcademicRequestData> {
  try {
    const result = await invokeArena<{
      request: LiveQuizStudentAcademicRequest | null;
      colleges?: Array<{ id: string; name: string; aishe_code?: string }>;
    }>(
      LIVE_QUIZ_ARENA_ACTIONS.studentGetAcademicRequest,
      {}
    );
    return {
      request: result.request || null,
      colleges: result.colleges || [],
    };
  } catch (_err) {
    const { data: sessionData } = await supabase.auth.getSession();
    const sessionUser = sessionData?.session?.user;
    if (!sessionUser) return { request: null, colleges: [] };

    const { data: req } = await supabase
      .from('live_quiz_student_requests')
      .select('*')
      .eq('user_id', sessionUser.id)
      .order('updated_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const { data: colleges } = await supabase
      .from('colleges')
      .select('id, name, aishe_code')
      .order('name');

    return {
      request: (req as LiveQuizStudentAcademicRequest) || null,
      colleges: colleges || [],
    };
  }
}

export async function submitStudentAcademicRequest(
  input: StudentSubmitAcademicRequestInput
): Promise<LiveQuizStudentAcademicRequest> {
  const result = await invokeArena<{ request: LiveQuizStudentAcademicRequest }>(
    LIVE_QUIZ_ARENA_ACTIONS.studentSubmitAcademicRequest,
    input as unknown as Record<string, unknown>
  );
  return result.request;
}

export async function getAdminStudentRequests(
  collegeId: string,
  status?: StudentRequestStatus
): Promise<LiveQuizStudentAcademicRequest[]> {
  try {
    const result = await invokeArena<{ requests: LiveQuizStudentAcademicRequest[] }>(
      LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequests,
      { college_id: collegeId, ...(status ? { status } : {}) }
    );
    return result.requests;
  } catch (_err) {
    let query = supabase
      .from('live_quiz_student_requests')
      .select('*')
      .eq('college_id', collegeId);
    if (status) {
      query = query.eq('status', status);
    }
    const { data, error } = await query.order('created_at', { ascending: false });
    if (!error && data) {
      return data as LiveQuizStudentAcademicRequest[];
    }
    return [];
  }
}

export async function approveStudentAcademicRequest(
  requestId: string,
  collegeId: string
): Promise<LiveQuizStudentAcademicRequest> {
  const result = await setStudentCohortStatus(requestId, collegeId, 'approved');
  return result.request;
}

export async function rejectStudentAcademicRequest(
  requestId: string,
  collegeId: string,
  rejectionReason?: string
): Promise<LiveQuizStudentAcademicRequest> {
  const result = await setStudentCohortStatus(requestId, collegeId, 'rejected', rejectionReason);
  return result.request;
}

export async function setStudentCohortStatus(
  requestId: string,
  collegeId: string,
  status: StudentCohortApprovalStatus,
  reason?: string
): Promise<{ success: boolean; status: StudentCohortApprovalStatus; request: LiveQuizStudentAcademicRequest }> {
  // 1. Try canonical edge function invocation
  try {
    return await invokeArena<{ success: boolean; status: StudentCohortApprovalStatus; request: LiveQuizStudentAcademicRequest }>(
      LIVE_QUIZ_ARENA_ACTIONS.adminSetStudentCohortStatus,
      { request_id: requestId, college_id: collegeId, status, reason }
    );
  } catch (invokeError: unknown) {
    const errorMsg = invokeError instanceof Error ? invokeError.message : String(invokeError);
    const isUnknownAction =
      errorMsg.includes('Unknown Live Quiz Arena action') ||
      errorMsg.includes('admin_set_student_cohort_status') ||
      errorMsg.includes('received_action');

    // 2. If it was unknown action on remote edge function and status is approved/rejected, try legacy actions
    if (isUnknownAction && status === 'approved') {
      try {
        const legacyRes = await invokeArena<{ approved: true; request: LiveQuizStudentAcademicRequest }>(
          LIVE_QUIZ_ARENA_ACTIONS.adminApproveStudentRequest,
          { request_id: requestId, college_id: collegeId }
        );
        if (legacyRes?.request) {
          return {
            success: true,
            status: 'approved',
            request: legacyRes.request,
          };
        }
      } catch {
        // Continue to RPC / database fallback
      }
    } else if (isUnknownAction && status === 'rejected') {
      try {
        const legacyRes = await invokeArena<{ rejected: true; request: LiveQuizStudentAcademicRequest }>(
          LIVE_QUIZ_ARENA_ACTIONS.adminRejectStudentRequest,
          { request_id: requestId, college_id: collegeId, rejection_reason: reason }
        );
        if (legacyRes?.request) {
          return {
            success: true,
            status: 'rejected',
            request: legacyRes.request,
          };
        }
      } catch {
        // Continue to RPC / database fallback
      }
    }

    // 3. Try stored procedure RPC (set_student_cohort_approval_status)
    const { data: sessionData } = await supabase.auth.getSession();
    const currentUser = sessionData?.session?.user;
    if (currentUser) {
      try {
        const { data: rpcData, error: rpcError } = await supabase.rpc('set_student_cohort_approval_status', {
          p_request_id: requestId,
          p_college_id: collegeId,
          p_admin_id: currentUser.id,
          p_target_status: status,
          p_reason: reason || null,
        });

        if (!rpcError && rpcData) {
          const updatedReq = Array.isArray(rpcData) ? rpcData[0] : rpcData;
          return {
            success: true,
            status,
            request: updatedReq as LiveQuizStudentAcademicRequest,
          };
        }
      } catch {
        // Fall through to direct table queries
      }

      // 4. Direct Supabase DB update fallback
      try {
        const { data: existingReq, error: reqErr } = await supabase
          .from('live_quiz_student_requests')
          .select('*')
          .eq('id', requestId)
          .eq('college_id', collegeId)
          .single();

        if (reqErr || !existingReq) {
          throw new Error('Student academic request could not be found.');
        }

        const nowIso = new Date().toISOString();
        const updatePayload: Record<string, unknown> = {
          status,
          rejection_reason: status === 'rejected' ? (reason || 'Rejected by college administrator.') : null,
          reviewed_by: currentUser.id,
          reviewed_at: nowIso,
          updated_at: nowIso,
        };

        const { data: updatedReq, error: updateErr } = await supabase
          .from('live_quiz_student_requests')
          .update(updatePayload)
          .eq('id', requestId)
          .select('*')
          .single();

        if (updateErr) {
          throw updateErr;
        }

        // Synchronize profiles table
        try {
          await supabase
            .from('profiles')
            .update({
              academic_verified: status === 'approved',
              updated_at: nowIso,
            })
            .eq('id', existingReq.user_id);
        } catch {
          // non-blocking
        }

        // Record audit trail
        try {
          await supabase.from('live_quiz_student_request_audit_logs').insert({
            request_id: existingReq.id,
            user_id: existingReq.user_id,
            college_id: existingReq.college_id,
            admin_id: currentUser.id,
            previous_status: existingReq.status,
            new_status: status,
            reason: reason || null,
            created_at: nowIso,
          });
        } catch {
          // non-blocking
        }

        return {
          success: true,
          status,
          request: updatedReq as LiveQuizStudentAcademicRequest,
        };
      } catch (dbErr: unknown) {
        if (!isUnknownAction) {
          throw invokeError;
        }
        throw dbErr;
      }
    }

    throw invokeError;
  }
}

export async function resetStudentRequestPending(
  requestId: string,
  collegeId: string,
  reason?: string
): Promise<LiveQuizStudentAcademicRequest> {
  const result = await setStudentCohortStatus(requestId, collegeId, 'pending', reason);
  return result.request;
}

export async function getStudentRequestAuditLogs(
  requestId: string,
  collegeId: string
): Promise<{ audit_logs: LiveQuizStudentRequestAuditLog[] }> {
  try {
    return await invokeArena<{ audit_logs: LiveQuizStudentRequestAuditLog[] }>(
      LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequestAuditLogs,
      { request_id: requestId, college_id: collegeId }
    );
  } catch (_err) {
    try {
      const { data, error } = await supabase
        .from('live_quiz_student_request_audit_logs')
        .select('*')
        .eq('request_id', requestId)
        .eq('college_id', collegeId)
        .order('created_at', { ascending: false });

      if (!error && data) {
        return { audit_logs: data as LiveQuizStudentRequestAuditLog[] };
      }
    } catch {
      // Table or network error
    }
    return { audit_logs: [] };
  }
}


export type {
  LiveQuizAudience,
  LiveQuizDraftInput,
  LiveQuizResultRelease,
  LiveQuizStartMode,
  StudentRequestStatus,
  StudentCohortApprovalStatus,
  LiveQuizStudentRequestAuditLog,
  LiveQuizStudentAcademicRequest,
  StudentSubmitAcademicRequestInput,
};


