import { createClient } from 'npm:@supabase/supabase-js@2';
import { liveQuizArenaResponse } from '../_shared/liveQuizArenaCors.ts';
import { isBoundAdminSessionClaims, isValidAdminProofCheckResult } from '../_shared/adminAuthSecurity.ts';
import {
  isLiveQuizUsnMatch,
  LIVE_QUIZ_ARENA_ACTIONS,
  getLiveQuizDraftDiagnosticSnapshot,
  matchesLiveQuizAudience,
  normalizeLiveQuizValue,
  parseLiveQuizDraftInput,
  parseLiveQuizStudentProvisionInput,
  type LiveQuizDraftDiagnosticEvent,
  type LiveQuizDraftDiagnosticTrace,
  type LiveQuizAudience,
  type LiveQuizDraftInput,
  type LiveQuizStudentProfile,
  type DeleteLiveQuizResult,
  type RestoreLiveQuizResult,
  normalizeAdminId,
  type AdminUpdateProfileOutput,
  parseAdminUpdateProfileInput,
  parseStudentSubmitAcademicRequestInput,
  parseAdminSetStudentCohortStatusInput,
  type StudentCohortApprovalStatus,
  parseAdminListStudentRequestAuditLogsInput,
  parseAdminSetReopenDecisionInput,
  type LiveQuizReopenDecision,
  parseAdminReviewFullscreenIncidentInput,
  formatElapsedDuration,
  calculateDeductedFinalScore,
  buildStudentIncidentNotificationMessage,
  computeMultiIncidentReopenPolicyState,
  type LiveQuizFullscreenIncident,
  type LiveQuizFullscreenIncidentStatus,
  parseStudentRequestReopenInput,
  parseExtendQuizTimeInput,
  type ExtendQuizTimeResult,
  type LiveQuizReopenStatus,
  computeAttemptReopenPolicyState,
  uniqueDepartments,
  isDepartmentMatch,
  isYearMatch,
  isSemesterMatch,
  LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES,
  validateLiveQuizCodeInput,
  globalStudentJoinRateLimiter,
  isRecord,
} from '../_shared/liveQuizArenaContract.ts';
import { parseLiveQuizQuestionSet, type LiveQuizQuestionInput } from '../_shared/liveQuizArenaQuestions.ts';
import {
  buildLiveQuizQuestionAnswerResult,
  canRevealLiveQuizQuestionFeedback,
  isLiveQuizResultReleased,
  rankLiveQuizResults,
} from '../_shared/liveQuizArenaResults.ts';

type AdminClient = ReturnType<typeof createClient>;

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    diagnostics?: LiveQuizDraftDiagnosticTrace,
  ) {
    super(message);
    this.diagnostics = diagnostics;
  }

  diagnostics?: LiveQuizDraftDiagnosticTrace;
}

function response(request: Request, body: unknown, status = 200): Response {
  const configuredOrigins = (Deno.env.get('LIVE_QUIZ_ARENA_ALLOWED_ORIGINS') || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return liveQuizArenaResponse(request, body, status, configuredOrigins);
}

function serviceClient(): AdminClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new RequestError(500, 'Live Quiz Arena backend is not configured.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function addDraftDiagnostic(
  trace: LiveQuizDraftDiagnosticTrace,
  stage: string,
  status: LiveQuizDraftDiagnosticEvent['status'],
  details: Partial<LiveQuizDraftDiagnosticEvent> = {},
): void {
  trace.events.push({
    timestamp: new Date().toISOString(),
    diagnostic_id: trace.diagnostic_id,
    request_id: trace.request_id,
    stage,
    status,
    ...details,
  });
}

function databaseError(
  operation: string,
  error: { code?: string; message?: string; details?: string; hint?: string } | null,
  message: string,
  requestId?: string,
  context?: { attempt_id?: string; quiz_id?: string },
  diagnostics?: LiveQuizDraftDiagnosticTrace,
): never {
  console.error(JSON.stringify({
    event: 'live_quiz_arena_database_failure',
    edge_function: 'live-quiz-arena',
    operation,
    failure_location: operation,
    request_id: requestId || null,
    attempt_id: context?.attempt_id || null,
    quiz_id: context?.quiz_id || null,
    error_code: error?.code || null,
    error_message: error?.message || null,
    error_details: error?.details || null,
    error_hint: error?.hint || null,
  }));
  if (diagnostics) {
    addDraftDiagnostic(diagnostics, 'Database operation failed', 'failed', {
      operation,
      error_code: error?.code,
      error_message: error?.message || message,
    });
  }
  throw new RequestError(500, message, error?.code, diagnostics);
}

const ONE_TIME_ATTEMPT_COLUMNS =
  'fullscreen_exit_count, fullscreen_reason_submitted, fullscreen_reason_submitted_at, reopen_count, permanently_submitted';

function isMissingColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42703' || Boolean(error.message && error.message.includes('does not exist'));
}

async function selectSingleAttemptWithPolicyFields(
  admin: AdminClient,
  attemptId: string,
  baseColumns: string,
  operation = 'load_attempt_policy_fields',
  failureMessage = 'The quiz attempt could not be verified.',
): Promise<Record<string, any> | null> {
  const { data, error } = await admin
    .from('live_quiz_attempts')
    .select(`${baseColumns}, ${ONE_TIME_ATTEMPT_COLUMNS}`)
    .eq('id', attemptId)
    .maybeSingle();

  if (!error) return data as Record<string, any> | null;
  if (isMissingColumnError(error)) {
    const fallback = await admin
      .from('live_quiz_attempts')
      .select(baseColumns)
      .eq('id', attemptId)
      .maybeSingle();
    if (fallback.error) databaseError(operation, fallback.error, failureMessage);
    return fallback.data as Record<string, any> | null;
  }
  databaseError(operation, error, failureMessage);
}

function pickAuthoritativePermissionPerAttempt(perms: any[]): Map<string, any> {
  const map = new Map<string, any>();
  for (const perm of perms || []) {
    const existing = map.get(perm.attempt_id);
    if (!existing) {
      map.set(perm.attempt_id, perm);
    } else if (perm.status === 'consumed' && existing.status !== 'consumed') {
      map.set(perm.attempt_id, perm);
    }
  }
  return map;
}

async function loadAuthoritativeReopenPermission(
  admin: AdminClient,
  attemptId: string,
): Promise<Record<string, any> | null> {
  try {
    const { data } = await admin
      .from('live_quiz_reopen_permissions')
      .select('*')
      .eq('attempt_id', attemptId)
      .order('created_at', { ascending: false });
    if (!data?.length) return null;
    return data.find((p) => p.status === 'consumed') || data[0];
  } catch {
    return null;
  }
}

async function loadAuditCountsForAttempt(
  admin: AdminClient,
  attemptId: string,
): Promise<{ exitCount: number; reopenCount: number }> {
  try {
    const { data } = await admin
      .from('live_quiz_security_audit_logs')
      .select('event_type')
      .eq('attempt_id', attemptId)
      .in('event_type', ['fullscreen_exit', 'student_reopened', 'student_reopened_attempt']);
    let exitCount = 0;
    let reopenCount = 0;
    for (const row of data || []) {
      if (row.event_type === 'fullscreen_exit') exitCount += 1;
      else if (row.event_type === 'student_reopened' || row.event_type === 'student_reopened_attempt') reopenCount += 1;
    }
    return { exitCount, reopenCount };
  } catch {
    return { exitCount: 0, reopenCount: 0 };
  }
}

function computeRemainingSecondsForAttempt(
  attempt: Record<string, any> | null | undefined,
  quiz: Record<string, any> | null | undefined,
  perm: Record<string, any> | null | undefined,
  nowMs = Date.now(),
): number {
  let remainingSeconds = 0;
  if (perm && typeof perm.preserved_remaining_seconds === 'number' && perm.preserved_remaining_seconds > 0) {
    remainingSeconds = perm.preserved_remaining_seconds;
  } else if (attempt?.deadline_at && attempt?.submitted_at) {
    remainingSeconds = Math.max(
      0,
      Math.floor((Date.parse(attempt.deadline_at) - Date.parse(attempt.submitted_at)) / 1000),
    );
  } else if (attempt?.started_at && quiz?.attempt_duration_minutes) {
    const refMs = attempt.submitted_at ? Date.parse(attempt.submitted_at) : nowMs;
    remainingSeconds = Math.max(
      0,
      Number(quiz.attempt_duration_minutes) * 60 - Math.floor((refMs - Date.parse(attempt.started_at)) / 1000),
    );
  } else if (attempt?.deadline_at) {
    remainingSeconds = Math.max(0, Math.floor((Date.parse(attempt.deadline_at) - nowMs) / 1000));
  }

  const quizEndMs = quiz?.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
  if (Number.isFinite(quizEndMs)) {
    const quizRemainingSeconds = Math.max(0, Math.floor((quizEndMs - nowMs) / 1000));
    remainingSeconds = Math.min(remainingSeconds, quizRemainingSeconds);
  }
  return remainingSeconds;
}

async function resolveExistingCollegeId(
  admin: AdminClient,
  preferredCollegeId: string,
): Promise<string> {
  if (!preferredCollegeId) {
    throw new RequestError(403, 'A registered college must be selected for this Admin account.');
  }
  const { data, error } = await admin.from('colleges').select('id, name').eq('id', preferredCollegeId).maybeSingle();
  if (error) databaseError('resolve_admin_college', error, 'The registered college could not be verified.');
  if (!data?.id) {
    throw new RequestError(403, 'The registered college could not be uniquely resolved. Select it from the college directory.');
  }
  return data.id;
}

async function loadAdminCollegeId(
  admin: AdminClient,
  userId: string,
  requestId?: string,
): Promise<string> {
  const { data: authResult, error: authError } = await admin.auth.admin.getUserById(userId);
  if (authError) {
    databaseError(
      'load_admin_auth_user',
      authError,
      'Administrator account could not be verified.',
      requestId,
    );
  }

  const authUser = authResult?.user;
  if (
    !authUser ||
    authUser.app_metadata?.account_role !== 'admin' ||
    !authUser.email_confirmed_at
  ) {
    throw new RequestError(403, 'A verified Admin account is required.');
  }

  const { data: signupAccount, error: signupAccountError } = await admin
    .from('admin_accounts')
    .select('registration_source, college_id, secret_selected_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (signupAccountError) {
    databaseError(
      'load_admin_account',
      signupAccountError,
      'Administrator account could not be verified.',
      requestId,
    );
  }

  if (!signupAccount) {
    throw new RequestError(403, 'No trusted administrator account is configured.');
  }

  if (!signupAccount.college_id) {
    throw new RequestError(403, 'The administrator account has no registered college ID.');
  }

  if (
    signupAccount.registration_source === 'admin_signup' &&
    !signupAccount.secret_selected_at
  ) {
    throw new RequestError(403, 'Complete account-level secret setup before opening the Admin dashboard.');
  }

  return await resolveExistingCollegeId(
    admin,
    signupAccount.college_id.trim(),
  );
}

async function requireCollegeAdmin(
  admin: AdminClient,
  userId: string,
  collegeId: string,
): Promise<string> {
  const { data: authResult, error: authError } = await admin.auth.admin.getUserById(userId);
  if (authError) databaseError('load_college_admin_auth_user', authError, 'Administrator authorization could not be verified.');
  if (!authResult?.user || authResult.user.app_metadata?.account_role !== 'admin') {
    throw new RequestError(403, 'Only an authenticated Admin account can manage this college.');
  }
  const registeredCollegeId = await loadAdminCollegeId(admin, userId);
  if (registeredCollegeId !== collegeId) {
    throw new RequestError(403, 'You are not authorized to manage quizzes for this college.');
  }
  return registeredCollegeId;
}

async function requireAdminSecretSession(admin: AdminClient, userId: string, accessToken: string) {
  const [{ data: claimsData, error: claimsError }, { data: authData, error: authError }] = await Promise.all([
    admin.auth.getClaims(accessToken),
    admin.auth.admin.getUserById(userId),
  ]);
  if (claimsError || !isBoundAdminSessionClaims(claimsData?.claims, userId)) {
    throw new RequestError(401, 'The authenticated Admin session could not be verified. Sign in again.');
  }
  if (authError) databaseError('load_admin_auth_user', authError, 'Administrator authorization could not be verified.');
  const authUser = authData?.user;
  if (!authUser || authUser.app_metadata?.account_role !== 'admin' || !authUser.email_confirmed_at) {
    throw new RequestError(403, 'A verified Admin account is required.');
  }
  const { data: proofValid, error: proofError } = await admin.rpc('has_valid_admin_secret_session_proof', {
    p_user_id: userId,
    p_session_id: claimsData.claims.session_id,
  });
  if (!isValidAdminProofCheckResult(proofValid, proofError)) {
    throw new RequestError(403, 'Administrator secret verification is missing or expired. Sign in again.');
  }
  const { data: account, error: accountError } = await admin.from('admin_accounts')
    .select('registration_source, secret_selected_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (accountError) databaseError('load_admin_account', accountError, 'Administrator account could not be verified.');
  if (!account || (account.registration_source === 'admin_signup' && !account.secret_selected_at)) {
    throw new RequestError(403, 'Complete verified Admin registration and secret setup before accessing the dashboard.');
  }
}

async function adminContext(admin: AdminClient, userId: string, collegeId?: string) {
  const { data: account, error: accountError } = await admin.from('admin_accounts')
    .select('registration_source, full_name, college_id, college_name, secret_selected_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (accountError) databaseError('load_admin_account_context', accountError, 'Administrator account could not be verified.');
  if (!account || !account.college_id || (account.registration_source === 'admin_signup' && !account.secret_selected_at)) {
    throw new RequestError(403, 'A verified administrator account with secret setup and a college association is required.');
  }
  const registeredCollegeId = await loadAdminCollegeId(admin, userId);
  if (collegeId && collegeId !== registeredCollegeId) {
    throw new RequestError(403, 'Administrators can only access their configured college.');
  }
  const { data: college, error } = await admin.from('colleges').select('id, name').eq('id', registeredCollegeId).maybeSingle();
  if (error) databaseError('load_admin_college_name', error, 'College name could not be loaded.');
  if (!college) throw new RequestError(403, 'The Admin account college is not present in the college directory.');
  return { colleges: [college], admin: { full_name: account.full_name || '' } };
}

async function dashboard(
  admin: AdminClient,
  collegeIds: string[],
  userId: string,
  page = 1,
  pageSize = 5
) {
  await autoStartDueQuizzes(admin);
  if (!collegeIds?.length) {
    return {
      stats: {
        total_quizzes: 0,
        draft_quizzes: 0,
        hosted_quizzes: 0,
        live_quizzes: 0,
        completed_quizzes: 0,
        archived_quizzes: 0,
        total_participants: 0,
      },
      recent_quizzes: [],
      completed_quizzes: {
        items: [],
        total_count: 0,
        page: 1,
        page_size: pageSize,
        total_pages: 1,
      },
      total_security_alerts: 0,
    };
  }

  const safePage = Math.max(1, page);
  const safePageSize = Math.max(1, Math.min(pageSize, 50));
  const offset = (safePage - 1) * safePageSize;

  const statuses = ['draft', 'hosted', 'live', 'completed', 'cancelled', 'archived'] as const;
  const [counts, completedQueryResult, participants, totalAlertsResult] = await Promise.all([
    Promise.all(statuses.map(async (status) => {
      const { count, error } = await admin.from('live_quizzes')
        .select('id', { count: 'exact', head: true })
        .in('college_id', collegeIds)
        .eq('created_by', userId)
        .eq('status', status);
      if (error) databaseError('count_quizzes_' + status, error, 'Quiz dashboard counts could not be loaded.');
      return [status, count || 0] as const;
    })),
    admin.from('live_quizzes')
      .select('id, college_id, created_by, title, subject, status, created_at, updated_at, question_count, total_marks, attempt_duration_minutes, start_mode, scheduled_start_at, scheduled_end_at', { count: 'exact' })
      .in('college_id', collegeIds)
      .eq('created_by', userId)
      .eq('status', 'completed')
      .is('archived_at', null)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + safePageSize - 1),
    countUniqueParticipants(admin, collegeIds, userId),
    (async () => {
      let qIds: string[] | null = null;
      if (userId) {
        const { data: ownedQuizzes, error: ownedErr } = await admin
          .from('live_quizzes')
          .select('id')
          .in('college_id', collegeIds)
          .eq('created_by', userId);
        if (ownedErr) databaseError('load_owned_quizzes_for_alerts', ownedErr, 'Quiz security alerts could not be loaded.');
        qIds = (ownedQuizzes || []).map((q: any) => q.id).filter(Boolean);
        if (!qIds.length) return { count: 0, error: null };
      }
      const query = admin
        .from('live_quiz_admin_notifications')
        .select('id', { count: 'exact', head: true })
        .in('college_id', collegeIds);
      return qIds ? await query.in('quiz_id', qIds) : await query;
    })(),
  ]);

  if (completedQueryResult.error) databaseError('load_completed_quizzes', completedQueryResult.error, 'Completed quizzes could not be loaded.');

  const countByStatus = Object.fromEntries(counts) as Record<(typeof statuses)[number], number>;
  const completedList = completedQueryResult.data || [];
  const totalCompletedCount = completedQueryResult.count || 0;
  const completedIds = completedList.map((q) => q.id);

  const attemptStats = new Map<string, { count: number; avgScore: number | null }>();
  if (completedIds.length) {
    const { data: attempts } = await admin.from('live_quiz_attempts')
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
  }

  const enrichedCompleted = completedList.map((q) => ({
    ...q,
    attempt_count: attemptStats.get(q.id)?.count || 0,
    average_score: attemptStats.get(q.id)?.avgScore ?? null,
  }));

  const totalPages = Math.max(1, Math.ceil(totalCompletedCount / safePageSize));

  return {
    stats: {
      total_quizzes: countByStatus.draft + countByStatus.hosted + countByStatus.live + countByStatus.completed,
      draft_quizzes: countByStatus.draft,
      hosted_quizzes: countByStatus.hosted,
      live_quizzes: countByStatus.live,
      completed_quizzes: countByStatus.completed,
      archived_quizzes: countByStatus.archived,
      total_participants: participants,
    },
    recent_quizzes: enrichedCompleted,
    completed_quizzes: {
      items: enrichedCompleted,
      total_count: totalCompletedCount,
      page: safePage,
      page_size: safePageSize,
      total_pages: totalPages,
    },
    total_security_alerts: totalAlertsResult.count || 0,
  };
}

async function enrichNotificationsWithReopenStatus(
  admin: AdminClient,
  rawNotifications: any[],
  currentUserId?: string
) {
  if (!rawNotifications?.length) return [];
  const attemptIds = rawNotifications.map((n) => n.attempt_id).filter(Boolean);
  if (!attemptIds.length) return rawNotifications;

  try {
    const { data: perms, error: permError } = await admin
      .from('live_quiz_reopen_permissions')
      .select('*')
      .in('attempt_id', attemptIds)
      .order('created_at', { ascending: false });

    if (permError) {
      return rawNotifications.map((notif) => ({
        ...notif,
        reopen_status: 'awaiting_review' as LiveQuizReopenStatus,
        reopen_granted: false,
        reopen_used: false,
        can_reopen: true,
      }));
    }

    const permsByAttempt = pickAuthoritativePermissionPerAttempt(perms || []);
    const quizIds = [...new Set(rawNotifications.map((n) => n.quiz_id).filter(Boolean))];

    const attemptsBaseCols = 'id, deadline_at, status, submitted_at, started_at, submission_reason';
    const [attemptsInitial, { data: quizzes }] = await Promise.all([
      admin.from('live_quiz_attempts').select(`${attemptsBaseCols}, ${ONE_TIME_ATTEMPT_COLUMNS}`).in('id', attemptIds),
      admin.from('live_quizzes').select('id, status, archived_at, scheduled_end_at, created_by, attempt_duration_minutes').in('id', quizIds),
    ]);
    let attempts = attemptsInitial.data as Record<string, any>[] | null;
    if (attemptsInitial.error && isMissingColumnError(attemptsInitial.error)) {
      const fallback = await admin.from('live_quiz_attempts').select(attemptsBaseCols).in('id', attemptIds);
      attempts = fallback.data as Record<string, any>[] | null;
    }
    const attemptsById = new Map((attempts || []).map((a) => [a.id, a]));
    const quizzesById = new Map((quizzes || []).map((q) => [q.id, q]));

    const adminIds = [...new Set((perms || []).map((p) => p.granted_by_admin_id).filter(Boolean))];
    let adminProfilesById = new Map<string, string>();
    if (adminIds.length) {
      const { data: adminProfiles } = await admin.from('profiles').select('id, name').in('id', adminIds);
      adminProfilesById = new Map((adminProfiles || []).map((p) => [p.id, p.name || 'Admin']));
    }

    const now = Date.now();
    return rawNotifications.map((notif) => {
      const perm = permsByAttempt.get(notif.attempt_id);
      const attempt = attemptsById.get(notif.attempt_id);
      const quiz = quizzesById.get(notif.quiz_id);

      const quizScheduledEndMs = quiz?.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
      const isQuizEnded = quiz?.status === 'completed' || quiz?.status === 'cancelled' || quiz?.status === 'archived' ||
        Boolean(quiz?.archived_at) ||
        (Number.isFinite(quizScheduledEndMs) && quizScheduledEndMs <= now);

      const remainingSeconds = computeRemainingSecondsForAttempt(attempt, quiz, perm, now);
      const policy = computeAttemptReopenPolicyState({
        attemptStatus: attempt?.status || notif.submission_status || 'submitted',
        submissionReason: attempt?.submission_reason || 'fullscreen_exit',
        permStatus: perm?.status || null,
        hasPermissionRecord: Boolean(perm),
        fullscreenExitCountColumn: attempt?.fullscreen_exit_count,
        fullscreenReasonSubmittedColumn: attempt?.fullscreen_reason_submitted,
        reopenCountColumn: attempt?.reopen_count,
        permanentlySubmittedColumn: attempt?.permanently_submitted,
        isQuizOver: isQuizEnded,
        remainingSeconds,
      });

      let reopenStatus: LiveQuizReopenStatus = 'awaiting_review';
      if (policy.reopen_opportunity_used || perm?.status === 'consumed') {
        reopenStatus = 'used';
      } else if (perm) {
        if (perm.status === 'rejected') {
          reopenStatus = 'rejected';
        } else if (perm.status === 'expired') {
          reopenStatus = 'expired';
        } else if (perm.status === 'granted') {
          reopenStatus = 'approved';
        } else if (perm.status === 'requested') {
          reopenStatus = 'awaiting_review';
        }
      }

      if (isQuizEnded && !policy.reopen_opportunity_used && (reopenStatus === 'awaiting_review' || perm?.status === 'requested')) {
        reopenStatus = 'expired';
      }

      const isQuizOwner = !currentUserId || !quiz?.created_by || quiz.created_by === currentUserId;
      const isSubmitted = attempt?.status === 'submitted';
      const canReopen = isSubmitted && !isQuizEnded && !policy.reopen_opportunity_used && (reopenStatus === 'awaiting_review' || perm?.status === 'rejected') && isQuizOwner && remainingSeconds > 0;
      const reopenBlockedReason = policy.reopen_opportunity_used && isSubmitted
        ? 'One-time fullscreen violation and reopening opportunity already used. Attempt is permanently finalized.'
        : isQuizEnded
          ? 'Quiz deadline has passed. Further attempts and extensions are not permitted.'
          : remainingSeconds <= 0
            ? 'This attempt has no remaining duration.'
            : null;

      return {
        ...notif,
        submission_status: attempt?.status || notif.submission_status,
        reopen_status: reopenStatus,
        reopen_granted: Boolean(perm && perm.status === 'granted' && !isQuizEnded && !policy.reopen_opportunity_used),
        reopen_used: policy.reopen_opportunity_used,
        reopen_reason: perm?.admin_reason || null,
        student_reason: perm?.student_reason || notif.student_reason || notif.reopen_student_reason || notif.reason || notif.appeal_reason || notif.explanation || null,
        reason_submitted_at: perm?.student_requested_at || perm?.requested_at || notif.reason_submitted_at ||
          notif.reopen_submitted_at || notif.submitted_at || notif.reopen_requested_at || notif.requested_at || null,
        requested_at: perm?.student_requested_at || perm?.requested_at || notif.requested_at || null,
        reopen_granted_at: perm?.granted_at || null,
        reopen_consumed_at: perm?.consumed_at || null,
        reopen_admin_name: perm?.granted_by_admin_id ? (adminProfilesById.get(perm.granted_by_admin_id) || 'Admin') : null,
        remaining_seconds: remainingSeconds,
        can_reopen: canReopen,
        reopen_blocked_reason: reopenBlockedReason,
        fullscreen_exit_count: policy.fullscreen_exit_count,
        fullscreen_reason_submitted: policy.fullscreen_reason_submitted,
        reopen_count: policy.reopen_count,
        permanently_submitted: policy.permanently_submitted,
      };
    });
  } catch {
    return rawNotifications.map((notif) => ({
      ...notif,
      reopen_status: 'awaiting_review' as LiveQuizReopenStatus,
      reopen_granted: false,
      reopen_used: false,
      can_reopen: false,
      reopen_blocked_reason: 'Notification status evaluation failed.',
      student_reason: notif.student_reason || null,
      remaining_seconds: notif.remaining_seconds || 0,
    }));
  }
}

async function expireOverdueIncidents(
  admin: AdminClient,
  opts: { quizId?: string; attemptId?: string } = {},
) {
  try {
    await admin.rpc('expire_overdue_fullscreen_incidents', {
      p_quiz_id: opts.quizId || null,
      p_attempt_id: opts.attemptId || null,
    });
  } catch {
    // Migration may not be applied in legacy test runs
  }
}

async function loadIncidentsForAttempt(
  admin: AdminClient,
  attemptId: string,
): Promise<LiveQuizFullscreenIncident[]> {
  await expireOverdueIncidents(admin, { attemptId });
  try {
    const { data, error } = await admin
      .from('live_quiz_fullscreen_incidents')
      .select('*')
      .eq('attempt_id', attemptId)
      .order('incident_number', { ascending: false });
    if (error || !Array.isArray(data)) return [];
    return data.map((row: any) => ({
      ...row,
      deduction_marks: Number(row.deduction_marks || 0),
      preserved_remaining_seconds: Number(row.preserved_remaining_seconds || 0),
      score_at_exit: nullableNumber(row.score_at_exit),
      elapsed_duration_label:
        typeof row.elapsed_seconds === 'number' ? formatElapsedDuration(row.elapsed_seconds) : null,
    }));
  } catch {
    return [];
  }
}

async function buildAttemptIncidentPolicy(
  admin: AdminClient,
  attempt: Record<string, any>,
  quiz: Record<string, any> | null,
  nowMs = Date.now(),
) {
  const incidents = await loadIncidentsForAttempt(admin, attempt.id);
  const latestIncident = incidents[0] || null;
  const quizEndMs = quiz?.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
  const isQuizOver =
    quiz?.status === 'completed' ||
    quiz?.status === 'cancelled' ||
    quiz?.status === 'archived' ||
    Boolean(quiz?.archived_at) ||
    (Number.isFinite(quizEndMs) && quizEndMs <= nowMs);

  if (latestIncident) {
    const preservedSeconds = Math.max(0, Number(latestIncident.preserved_remaining_seconds || 0));
    const attemptDeadlineMs = attempt?.deadline_at ? Date.parse(attempt.deadline_at) : NaN;
    const remainingToAttemptDeadline = Number.isFinite(attemptDeadlineMs)
      ? Math.max(0, Math.floor((attemptDeadlineMs - nowMs) / 1000))
      : preservedSeconds;
    const remainingSeconds = Math.min(preservedSeconds, remainingToAttemptDeadline);
    const deadlineExpired = Number.isFinite(attemptDeadlineMs) && remainingToAttemptDeadline <= 0;
    const policy = computeMultiIncidentReopenPolicyState({
      attemptStatus: attempt.status,
      submissionReason: attempt.submission_reason || null,
      latestIncident: { ...latestIncident, preserved_remaining_seconds: remainingSeconds },
      totalIncidentCount: incidents.length,
      reopenCountColumn: attempt.reopen_count,
      isQuizOver: isQuizOver || deadlineExpired || remainingSeconds <= 0,
      nowMs,
    });
    return {
      incidents,
      latestIncident,
      isQuizOver: isQuizOver || deadlineExpired || remainingSeconds <= 0,
      remainingSeconds,
      policy,
    };
  }

  const perm = await loadAuthoritativeReopenPermission(admin, attempt.id);
  const auditCounts =
    typeof attempt.fullscreen_exit_count === 'number'
      ? undefined
      : await loadAuditCountsForAttempt(admin, attempt.id);
  const calculatedRemainingSeconds = computeRemainingSecondsForAttempt(attempt, quiz, perm, nowMs);
  const attemptDeadlineMs = attempt?.deadline_at ? Date.parse(attempt.deadline_at) : NaN;
  const remainingToAttemptDeadline = Number.isFinite(attemptDeadlineMs)
    ? Math.max(0, Math.floor((attemptDeadlineMs - nowMs) / 1000))
    : calculatedRemainingSeconds;
  const remainingSeconds = Math.min(calculatedRemainingSeconds, remainingToAttemptDeadline);
  const deadlineExpired = Number.isFinite(attemptDeadlineMs) && remainingToAttemptDeadline <= 0;
  const attemptTimeOver = isQuizOver || deadlineExpired || remainingSeconds <= 0;
  const legacy = computeAttemptReopenPolicyState({
    attemptStatus: attempt.status,
    submissionReason: attempt.submission_reason || null,
    permStatus: (perm?.status as string) || null,
    hasPermissionRecord: Boolean(perm),
    fullscreenExitCountColumn: attempt.fullscreen_exit_count,
    fullscreenReasonSubmittedColumn: attempt.fullscreen_reason_submitted,
    reopenCountColumn: attempt.reopen_count,
    permanentlySubmittedColumn: attempt.permanently_submitted,
    isQuizOver: attemptTimeOver,
    remainingSeconds,
    auditExitCount: auditCounts?.exitCount,
    auditReopenCount: auditCounts?.reopenCount,
  });
  return {
    incidents: [] as LiveQuizFullscreenIncident[],
    latestIncident: null as LiveQuizFullscreenIncident | null,
    isQuizOver: attemptTimeOver,
    remainingSeconds,
    perm,
    policy: {
      ...legacy,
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
    },
  };
}

async function listAdminNotifications(
  admin: AdminClient,
  collegeIds: string[],
  userId?: string,
  page = 1,
  pageSize = 5,
  filters: { status?: string; quiz_id?: string; search?: string } = {},
) {
  if (!collegeIds?.length) {
    return {
      notifications: [],
      quizzes: [],
      total_count: 0,
      page: 1,
      page_size: pageSize,
      total_pages: 1,
    };
  }

  await expireOverdueIncidents(admin);

  const safePage = Math.max(1, page);
  const safePageSize = Math.max(1, Math.min(pageSize, 50));
  const offset = (safePage - 1) * safePageSize;

  let ownedQuizIds: string[] | null = null;
  if (userId) {
    const { data: ownedQuizzes, error: ownedErr } = await admin
      .from('live_quizzes')
      .select('id')
      .in('college_id', collegeIds)
      .eq('created_by', userId);
    if (ownedErr) databaseError('load_admin_owned_quizzes', ownedErr, 'Admin notifications could not be loaded.');
    ownedQuizIds = (ownedQuizzes || []).map((q: any) => q.id).filter(Boolean);
    if (!ownedQuizIds.length) {
      return {
        notifications: [],
        quizzes: [],
        total_count: 0,
        page: safePage,
        page_size: safePageSize,
        total_pages: 1,
      };
    }
  }

  let incQuery = admin
    .from('live_quiz_fullscreen_incidents')
    .select('*')
    .in('college_id', collegeIds);
  if (ownedQuizIds) {
    incQuery = incQuery.in('quiz_id', ownedQuizIds);
  }
  const { data: incidentRows, error: incError } = await incQuery
    .order('fullscreen_exited_at', { ascending: false })
    .limit(500);

  if (incError || !Array.isArray(incidentRows) || incidentRows.length === 0) {
    let notifQuery = admin.from('live_quiz_admin_notifications')
      .select('*', { count: 'exact' })
      .in('college_id', collegeIds);
    if (ownedQuizIds) {
      notifQuery = notifQuery.in('quiz_id', ownedQuizIds);
    }
    const { data, count, error } = await notifQuery
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + safePageSize - 1);

    if (error) databaseError('load_admin_notifications', error, 'Admin notifications could not be loaded.');
    const enriched = await enrichNotificationsWithReopenStatus(admin, data || [], userId);
    const totalCount = count || 0;
    const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
    return {
      notifications: enriched,
      quizzes: [],
      total_count: totalCount,
      page: safePage,
      page_size: safePageSize,
      total_pages: totalPages,
    };
  }

  const quizIds = [...new Set(incidentRows.map((row: any) => row.quiz_id).filter(Boolean))];
  const attemptIds = [...new Set(incidentRows.map((row: any) => row.attempt_id).filter(Boolean))];
  const studentIds = [...new Set(incidentRows.map((row: any) => row.student_id).filter(Boolean))];
  const adminIds = [...new Set(incidentRows.map((row: any) => row.admin_id).filter(Boolean))];

  const loadReopenPermissions = async () => {
    const selectPermissions = (includeStudentRequestedAt: boolean) =>
      admin
        .from('live_quiz_reopen_permissions')
        .select(includeStudentRequestedAt
          ? 'id, attempt_id, student_reason, status, requested_at, student_requested_at'
          : 'id, attempt_id, student_reason, status, requested_at')
        .in('attempt_id', attemptIds);
    let result = await selectPermissions(true);
    const missingNewTimestampColumn = result.error &&
      (result.error.code === '42703' || result.error.code === 'PGRST204') &&
      result.error.message.toLowerCase().includes('student_requested_at');
    if (missingNewTimestampColumn) result = await selectPermissions(false);
    return result;
  };

  const [quizzesRes, attemptsRes, participantsRes, studentProfilesRes, adminProfilesRes, notifsRes, reopenPermsRes, logsRes] =
    await Promise.all([
      admin
        .from('live_quizzes')
        .select('id, title, total_marks, status, archived_at, scheduled_end_at, created_by, attempt_duration_minutes, fullscreen_reason_deadline_seconds')
        .in('id', quizIds),
      admin
        .from('live_quiz_attempts')
        .select('id, status, deadline_at, submitted_at, started_at, submission_reason, score, original_score, penalty_marks, fullscreen_exit_count, reopen_count, permanently_submitted')
        .in('id', attemptIds),
      admin
        .from('live_quiz_participants')
        .select('id, normalized_usn')
        .in('quiz_id', quizIds),
      studentIds.length
        ? admin.from('profiles').select('id, name, usn').in('id', studentIds)
        : Promise.resolve({ data: [] }),
      adminIds.length
        ? admin.from('profiles').select('id, name').in('id', adminIds)
        : Promise.resolve({ data: [] }),
      admin
        .from('live_quiz_admin_notifications')
        .select('id, attempt_id, latest_incident_id, read_at')
        .in('attempt_id', attemptIds),
      loadReopenPermissions(),
      admin
        .from('live_quiz_security_audit_logs')
        .select('*')
        .in('attempt_id', attemptIds)
        .order('created_at', { ascending: true })
        .limit(1000),
    ]);

  const quizMap = new Map((quizzesRes.data || []).map((q: any) => [q.id, q]));
  const attemptMap = new Map((attemptsRes.data || []).map((a: any) => [a.id, a]));
  const participantMap = new Map((participantsRes.data || []).map((p: any) => [p.id, p]));
  const studentProfileMap = new Map((studentProfilesRes.data || []).map((p: any) => [p.id, p]));
  const adminProfileMap = new Map((adminProfilesRes.data || []).map((p: any) => [p.id, p.name || 'Admin']));
  const notifMap = new Map((notifsRes.data || []).map((n: any) => [n.attempt_id, n]));
  if (reopenPermsRes.error) databaseError('load_admin_reopen_permissions', reopenPermsRes.error, 'Admin fullscreen incidents could not be loaded.');
  const reopenPermMap = new Map((reopenPermsRes.data || []).map((p: any) => [p.attempt_id, p]));
  const logsByIncident = new Map<string, any[]>();
  const logsByAttempt = new Map<string, any[]>();
  for (const log of logsRes.data || []) {
    if (log.incident_id) {
      const arr = logsByIncident.get(log.incident_id) || [];
      arr.push(log);
      logsByIncident.set(log.incident_id, arr);
    }
    const attArr = logsByAttempt.get(log.attempt_id) || [];
    attArr.push(log);
    logsByAttempt.set(log.attempt_id, attArr);
  }

  const now = Date.now();
  const mappedAll = incidentRows.map((inc: any) => {
    const quiz = quizMap.get(inc.quiz_id);
    const attempt = attemptMap.get(inc.attempt_id);
    const participant = participantMap.get(inc.participant_id);
    const profile = studentProfileMap.get(inc.student_id);
    const notif = notifMap.get(inc.attempt_id);
    const reopenPerm = reopenPermMap.get(inc.attempt_id);
    const submittedReason = inc.student_reason || inc.reopen_student_reason || inc.reason || inc.appeal_reason || inc.explanation ||
      reopenPerm?.student_reason || notif?.student_reason || notif?.reopen_student_reason || notif?.reason || notif?.appeal_reason || notif?.explanation || null;
    const reasonSubmittedAt = inc.reason_submitted_at || inc.reopen_submitted_at || inc.submitted_at || inc.reopen_requested_at ||
      reopenPerm?.student_requested_at || reopenPerm?.requested_at || notif?.reason_submitted_at || notif?.reopen_submitted_at ||
      notif?.submitted_at || notif?.reopen_requested_at || notif?.requested_at || null;
    const quizEndMs = quiz?.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
    const isQuizEnded =
      quiz?.status === 'completed' ||
      quiz?.status === 'cancelled' ||
      quiz?.status === 'archived' ||
      Boolean(quiz?.archived_at) ||
      (Number.isFinite(quizEndMs) && quizEndMs <= now);
    const deadlineMs = Date.parse(inc.reason_deadline_at);
    const effectiveStatus: LiveQuizFullscreenIncidentStatus =
      inc.status === 'pending_reason' && !reasonSubmittedAt && !submittedReason && Number.isFinite(deadlineMs) && now > deadlineMs
        ? 'expired'
        : inc.status === 'pending_reason' && (reasonSubmittedAt || submittedReason)
          ? 'pending_review'
          : inc.status;

    const mappedReopenStatus: LiveQuizReopenStatus =
      effectiveStatus === 'approved'
        ? (inc.reentry_resumed_at ? 'used' : 'approved')
        : effectiveStatus === 'rejected'
          ? 'rejected'
          : effectiveStatus === 'expired'
            ? 'expired'
            : 'awaiting_review';

    const exitedMs = inc.fullscreen_exited_at ? Date.parse(inc.fullscreen_exited_at) : NaN;
    const submittedMs = reasonSubmittedAt ? Date.parse(reasonSubmittedAt) : NaN;
    const endCutoffMs = Number.isFinite(submittedMs)
      ? (Number.isFinite(quizEndMs) ? Math.min(submittedMs, quizEndMs) : submittedMs)
      : (isQuizEnded && Number.isFinite(quizEndMs) ? quizEndMs : null);
    const computedElapsedSecs = Number.isFinite(exitedMs) && endCutoffMs !== null && Number.isFinite(endCutoffMs)
      ? Math.max(0, Math.floor((endCutoffMs - exitedMs) / 1000))
      : null;
    const elapsedSecs = computedElapsedSecs !== null
      ? computedElapsedSecs
      : (typeof inc.elapsed_seconds === 'number' && !isQuizEnded ? inc.elapsed_seconds : null);
    const preservedSecs = Number(inc.preserved_remaining_seconds || 0);
    const isQuizOwner = !userId || !quiz?.created_by || quiz.created_by === userId;
    const canApproveReentry = Boolean(
      !isQuizEnded &&
      preservedSecs > 0 &&
      isQuizOwner &&
      attempt?.status === 'submitted',
    );
    const blockedReason = isQuizEnded
      ? 'Quiz deadline has passed. Further attempts and extensions are not permitted.'
      : preservedSecs <= 0
        ? 'This attempt had no remaining duration when exited.'
        : attempt?.status === 'in_progress'
          ? 'Student has already resumed the quiz for this attempt.'
          : null;

    const studentName = profile?.name?.trim() || 'Student';
    const studentUsn = usnDisplay(participant?.normalized_usn || profile?.usn || null);
    const origScore = attempt?.original_score !== undefined && attempt?.original_score !== null
      ? Number(attempt.original_score)
      : nullableNumber(inc.score_at_exit);
    const penaltyMarks = attempt?.penalty_marks !== undefined && attempt?.penalty_marks !== null
      ? Number(attempt.penalty_marks)
      : 0;
    const finalScore = origScore !== null ? calculateDeductedFinalScore(origScore, penaltyMarks) : null;

    return {
      id: notif?.id || inc.id,
      college_id: inc.college_id,
      quiz_id: inc.quiz_id,
      attempt_id: inc.attempt_id,
      participant_id: inc.participant_id,
      student_id: inc.student_id,
      student_name: studentName,
      student_usn: studentUsn,
      quiz_title: quiz?.title || 'Quiz',
      event_type: 'fullscreen_exit' as const,
      submission_status: attempt?.status || 'submitted',
      created_at: inc.fullscreen_exited_at,
      read_at: notif?.read_at || null,
      incident_id: inc.id,
      incident_number: Number(inc.incident_number || 1),
      incident_status: effectiveStatus,
      fullscreen_exited_at: inc.fullscreen_exited_at,
      reason_deadline_at: inc.reason_deadline_at,
      reason_submitted_at: reasonSubmittedAt,
      elapsed_seconds: elapsedSecs,
      elapsed_duration_label: elapsedSecs !== null ? formatElapsedDuration(elapsedSecs) : null,
      submitted_within_deadline: inc.submitted_within_deadline ?? null,
      deduction_marks: Number(inc.deduction_marks || 0),
      quiz_total_marks: Number(quiz?.total_marks || 0),
      original_score: origScore,
      penalty_marks: penaltyMarks,
      final_score: finalScore,
      reentry_approved_at: inc.reentry_approved_at || null,
      reentry_resumed_at: inc.reentry_resumed_at || null,
      reopen_status: mappedReopenStatus,
      reopen_granted: effectiveStatus === 'approved' && !inc.reentry_resumed_at && !isQuizEnded,
      reopen_used: Boolean(inc.reentry_resumed_at),
      reopen_reason: inc.admin_decision_reason || null,
      reopen_granted_at: inc.reentry_approved_at || null,
      reopen_consumed_at: inc.reentry_resumed_at || null,
      reopen_admin_name: inc.admin_id ? (adminProfileMap.get(inc.admin_id) || 'Admin') : null,
      remaining_seconds: preservedSecs,
      can_reopen: canApproveReentry,
      reopen_blocked_reason: blockedReason,
      student_reason: submittedReason,
      requested_at: reasonSubmittedAt,
      fullscreen_exit_count: Number(attempt?.fullscreen_exit_count || inc.incident_number || 1),
      fullscreen_reason_submitted: Boolean(reasonSubmittedAt || submittedReason),
      reopen_count: Number(attempt?.reopen_count || 0),
      permanently_submitted: Boolean(attempt?.permanently_submitted) || effectiveStatus === 'rejected',
      audit_logs: (logsByIncident.get(inc.id) || logsByAttempt.get(inc.attempt_id) || []),
    };
  });

  const representedNotifIds = new Set(mappedAll.map((item) => item.id).filter(Boolean));
  const representedAttemptIds = new Set(mappedAll.map((item) => item.attempt_id).filter(Boolean));
  let extraNotifsQuery = admin
    .from('live_quiz_admin_notifications')
    .select('*')
    .in('college_id', collegeIds);
  if (ownedQuizIds) {
    extraNotifsQuery = extraNotifsQuery.in('quiz_id', ownedQuizIds);
  }
  const { data: allCollegeNotifs } = await extraNotifsQuery
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(500);

  const extraNotifRows = (allCollegeNotifs || []).filter(
    (n: any) => !representedNotifIds.has(n.id) && (!n.attempt_id || !representedAttemptIds.has(n.attempt_id)),
  );

  if (extraNotifRows.length > 0) {
    const extraQuizIds = [...new Set(extraNotifRows.map((n: any) => n.quiz_id).filter(Boolean))];
    const extraAttemptIds = [...new Set(extraNotifRows.map((n: any) => n.attempt_id).filter(Boolean))];
    const extraStudentIds = [...new Set(extraNotifRows.map((n: any) => n.student_id).filter(Boolean))];
    const [extraQuizzesRes, extraAttemptsRes, extraStudentsRes] = await Promise.all([
      extraQuizIds.length
        ? admin.from('live_quizzes').select('id, title, total_marks').in('id', extraQuizIds)
        : Promise.resolve({ data: [] }),
      extraAttemptIds.length
        ? admin.from('live_quiz_attempts').select('id, status, score, original_score, penalty_marks, fullscreen_exit_count, reopen_count, permanently_submitted').in('id', extraAttemptIds)
        : Promise.resolve({ data: [] }),
      extraStudentIds.length
        ? admin.from('profiles').select('id, name, usn').in('id', extraStudentIds)
        : Promise.resolve({ data: [] }),
    ]);
    const extraQuizMap = new Map((extraQuizzesRes.data || []).map((q: any) => [q.id, q]));
    const extraAttemptMap = new Map((extraAttemptsRes.data || []).map((a: any) => [a.id, a]));
    const extraStudentMap = new Map((extraStudentsRes.data || []).map((p: any) => [p.id, p]));

    for (const n of extraNotifRows) {
      const q = extraQuizMap.get(n.quiz_id);
      const a = extraAttemptMap.get(n.attempt_id);
      const p = extraStudentMap.get(n.student_id);
      const origScore = a?.original_score ?? a?.score ?? null;
      const penaltyMarks = Number(a?.penalty_marks || 0);
      mappedAll.push({
        id: n.id,
        college_id: n.college_id,
        quiz_id: n.quiz_id,
        attempt_id: n.attempt_id,
        participant_id: n.participant_id || null,
        student_id: n.student_id || null,
        student_name: p?.name?.trim() || n.student_name || 'Student',
        student_usn: usnDisplay(p?.usn || n.student_usn || null),
        quiz_title: q?.title || n.quiz_title || 'Quiz',
        event_type: n.event_type || 'fullscreen_exit',
        submission_status: a?.status || 'submitted',
        created_at: n.created_at,
        read_at: n.read_at || null,
        incident_id: n.latest_incident_id || n.id,
        incident_number: Number(a?.fullscreen_exit_count || 1),
        incident_status: 'pending_review' as LiveQuizFullscreenIncidentStatus,
        fullscreen_exited_at: n.created_at,
        reason_deadline_at: null,
        reason_submitted_at: null,
        elapsed_seconds: null,
        elapsed_duration_label: null,
        submitted_within_deadline: null,
        deduction_marks: 0,
        quiz_total_marks: Number(q?.total_marks || 0),
        original_score: origScore !== null ? Number(origScore) : null,
        penalty_marks: penaltyMarks,
        final_score: origScore !== null ? calculateDeductedFinalScore(Number(origScore), penaltyMarks) : null,
        reentry_approved_at: null,
        reentry_resumed_at: null,
        reopen_status: 'awaiting_review' as LiveQuizReopenStatus,
        reopen_granted: false,
        reopen_used: false,
        reopen_reason: null,
        reopen_granted_at: null,
        reopen_consumed_at: null,
        reopen_admin_name: null,
        remaining_seconds: 0,
        can_reopen: false,
        reopen_blocked_reason: null,
        student_reason: n.reason || null,
        requested_at: null,
        fullscreen_exit_count: Number(a?.fullscreen_exit_count || 1),
        fullscreen_reason_submitted: false,
        reopen_count: Number(a?.reopen_count || 0),
        permanently_submitted: Boolean(a?.permanently_submitted),
        audit_logs: (logsByAttempt.get(n.attempt_id) || []),
      });
    }
  }

  const cleanStatus = filters.status?.trim().toLowerCase() || '';
  const cleanQuizId = filters.quiz_id?.trim() || '';
  const cleanSearch = filters.search?.trim().toLowerCase() || '';

  const filtered = mappedAll.filter((item) => {
    if (cleanQuizId && item.quiz_id !== cleanQuizId) return false;
    if (cleanStatus) {
      if (cleanStatus === 'pending_review' && item.incident_status !== 'pending_review') return false;
      if (cleanStatus === 'pending_reason' && !(item.incident_status === 'pending_reason' || (item.incident_status === 'expired' && !item.reason_submitted_at))) return false;
      if (cleanStatus === 'approved' && item.incident_status !== 'approved') return false;
      if (cleanStatus === 'rejected' && item.incident_status !== 'rejected') return false;
      if (cleanStatus === 'expired' && item.incident_status !== 'expired') return false;
    }
    if (cleanSearch) {
      const hay = `${item.student_name} ${item.student_usn} ${item.quiz_title} ${item.student_reason || ''}`.toLowerCase();
      if (!hay.includes(cleanSearch)) return false;
    }
    return true;
  });

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const pageOffset = (clampedPage - 1) * safePageSize;

  return {
    notifications: filtered.slice(pageOffset, pageOffset + safePageSize),
    quizzes: (quizzesRes.data || []).map((q: any) => ({ id: q.id, title: q.title })),
    total_count: totalCount,
    page: clampedPage,
    page_size: safePageSize,
    total_pages: totalPages,
  };
}

async function countUniqueParticipants(admin: AdminClient, collegeIds: string[], userId: string): Promise<number> {
  const { data: quizzes, error: quizError } = await admin
    .from('live_quizzes')
    .select('id')
    .in('college_id', collegeIds)
    .eq('created_by', userId);
  if (quizError) databaseError('load_quizzes_for_participants', quizError, 'Participant totals could not be loaded.');
  if (!quizzes?.length) return 0;

  const quizIds = quizzes.map((q) => q.id);
  const students = new Set<string>();
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin.from('live_quiz_participants')
      .select('user_id')
      .in('quiz_id', quizIds)
      .range(offset, offset + pageSize - 1);
    if (error) databaseError('count_participants', error, 'Participant totals could not be loaded.');
    for (const row of data || []) students.add(row.user_id);
    if (!data || data.length < pageSize) break;
  }
  return students.size;
}

function unique(values: Array<string | null | undefined>): string[] {
  const normalized = new Map<string, string>();
  for (const value of values) {
    const displayValue = value?.trim() || '';
    const key = normalizeLiveQuizValue(displayValue);
    if (key && !normalized.has(key)) normalized.set(key, displayValue);
  }
  return [...normalized.values()].sort((left, right) => left.localeCompare(right));
}

interface ProfileAudienceRow extends LiveQuizStudentProfile {
  id: string;
}

interface StudentProfileRow extends LiveQuizStudentProfile {
  id: string;
  name: string | null;
  college_name: string | null;
}

async function resolveCollegeNameById(admin: AdminClient, collegeId: string): Promise<string> {
  const cleanId = collegeId.trim();
  if (!cleanId) return '';
  if (cleanId === 'col_bec_bagalkot') return 'Basaveshwar Engineering College';

  try {
    const { data: collegeRow } = await admin
      .from('colleges')
      .select('name')
      .eq('id', cleanId)
      .maybeSingle();
    if (collegeRow?.name && collegeRow.name !== 'Authorized College') {
      return collegeRow.name;
    }
  } catch {
    // ignore
  }

  try {
    const { data: memRow } = await admin
      .from('live_quiz_admin_memberships')
      .select('college_name')
      .eq('college_id', cleanId)
      .maybeSingle();
    if (memRow?.college_name && memRow.college_name !== 'Authorized College') {
      return memRow.college_name;
    }
  } catch {
    // ignore
  }

  return '';
}

async function resolveCollegeIdByName(admin: AdminClient, collegeName: string): Promise<string> {
  const cleanName = collegeName.trim();
  if (!cleanName) return '';
  if (cleanName.toLowerCase().includes('basaveshwar') || cleanName.toLowerCase().includes('bec')) {
    return 'col_bec_bagalkot';
  }

  try {
    const { data: collegeRow } = await admin
      .from('colleges')
      .select('id')
      .ilike('name', `%${cleanName}%`)
      .limit(1)
      .maybeSingle();
    if (collegeRow?.id) {
      return collegeRow.id;
    }
  } catch {
    // ignore
  }

  try {
    const { data: memRow } = await admin
      .from('live_quiz_admin_memberships')
      .select('college_id')
      .ilike('college_name', `%${cleanName}%`)
      .limit(1)
      .maybeSingle();
    if (memRow?.college_id) {
      return memRow.college_id;
    }
  } catch {
    // ignore
  }

  return '';
}

async function loadAudienceData(admin: AdminClient, collegeId: string): Promise<ProfileAudienceRow[]> {
  const profiles: ProfileAudienceRow[] = [];
  const seenIds = new Set<string>();

  if (collegeId === 'all' || !collegeId) {
    try {
      const { data: catalogRows } = await admin
        .from('live_quiz_audience_catalog')
        .select('id, college_id, department, year_of_study, branch, division, semester')
        .limit(2000);
      if (catalogRows) {
        for (const row of catalogRows) {
          if (!seenIds.has(row.id)) {
            seenIds.add(row.id);
            profiles.push({
              id: row.id,
              college_id: row.college_id || 'all',
              usn: 'CATALOG',
              department: row.department || row.branch || '',
              year_of_study: row.year_of_study || '',
              branch: row.branch || row.department || '',
              division: row.division || '',
              semester: row.semester || '',
            });
          }
        }
      }
    } catch {
      // ignore
    }

    try {
      const { data: profRows } = await admin
        .from('profiles')
        .select('id, college_id, usn, department, year_of_study, branch, division, semester')
        .limit(2000);
      if (profRows) {
        for (const row of profRows) {
          if (!seenIds.has(row.id)) {
            seenIds.add(row.id);
            profiles.push({
              id: row.id,
              college_id: row.college_id || 'all',
              usn: row.usn || row.id,
              department: row.department || row.branch || '',
              year_of_study: row.year_of_study || '',
              branch: row.branch || row.department || '',
              division: row.division || '',
              semester: row.semester || '',
            });
          }
        }
      }
    } catch {
      // ignore
    }

    try {
      const { data: reqRows } = await admin
        .from('live_quiz_student_requests')
        .select('id, college_id, department, year_of_study, branch, division, semester')
        .limit(2000);
      if (reqRows) {
        for (const row of reqRows) {
          if (!seenIds.has(row.id)) {
            seenIds.add(row.id);
            profiles.push({
              id: row.id,
              college_id: row.college_id || 'all',
              usn: 'REQUEST',
              department: row.department || row.branch || '',
              year_of_study: row.year_of_study || '',
              branch: row.branch || row.department || '',
              division: row.division || '',
              semester: row.semester || '',
            });
          }
        }
      }
    } catch {
      // ignore
    }

    const standardDepts = [
      'Computer Science and Engineering (CSE)',
      'Information Science and Engineering (ISE)',
      'Artificial Intelligence and Machine Learning (AIML)',
      'Artificial Intelligence and Data Science (AIDS)',
      'Electronics and Communication Engineering (ECE)',
      'Electrical and Electronics Engineering (EEE)',
      'Mechanical Engineering (ME)',
      'Civil Engineering (CE)',
      'Chemical Engineering (CH)',
      'Biotechnology (BT)',
      'Computer Science and Business Systems (CSBS)',
    ];
    for (const dept of standardDepts) {
      const fakeId = `std_${dept}`;
      if (!seenIds.has(fakeId)) {
        seenIds.add(fakeId);
        profiles.push({
          id: fakeId,
          college_id: 'all',
          usn: 'STANDARD',
          department: dept,
          year_of_study: '1st Year',
          branch: dept,
          division: 'A',
          semester: 'Semester 1',
        });
      }
    }
    return profiles;
  }

  const collegeName = await resolveCollegeNameById(admin, collegeId);

  // 1. Query live_quiz_audience_catalog table
  try {
    const { data: catalogRows, error: catalogError } = await admin
      .from('live_quiz_audience_catalog')
      .select('id, college_id, department, year_of_study, branch, division, semester')
      .eq('college_id', collegeId);
    if (!catalogError && catalogRows && catalogRows.length > 0) {
      for (const row of catalogRows) {
        if (!seenIds.has(row.id)) {
          seenIds.add(row.id);
          profiles.push({
            id: row.id,
            college_id: row.college_id || collegeId,
            usn: 'CATALOG',
            department: row.department || row.branch || '',
            year_of_study: row.year_of_study || '',
            branch: row.branch || row.department || '',
            division: row.division || '',
            semester: row.semester || '',
          });
        }
      }
    }
  } catch {
    // catalog table may not exist or query error, proceed to profiles
  }

  // 2. Query profiles table by college_id
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let batch: ProfileAudienceRow[] = [];
    const { data, error } = await admin.from('profiles')
      .select('id, college_id, usn, department, year_of_study, branch, division, semester')
      .eq('college_id', collegeId)
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (!error && data) {
      batch = (data as any[]).map((row) => ({
        id: row.id,
        college_id: row.college_id || collegeId,
        usn: row.usn || row.id,
        department: row.department || row.branch || '',
        year_of_study: row.year_of_study || '',
        branch: row.branch || row.department || '',
        division: row.division || '',
        semester: row.semester || '',
      }));
    } else if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
      const { data: fallbackData } = await admin.from('profiles')
        .select('id, college_id, year_of_study, semester')
        .eq('college_id', collegeId)
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (fallbackData) {
        batch = fallbackData.map((row: any) => ({
          id: row.id,
          college_id: row.college_id || collegeId,
          usn: row.id,
          department: '',
          year_of_study: row.year_of_study || '',
          branch: '',
          division: '',
          semester: row.semester || '',
        }));
      }
    } else if (error) {
      databaseError('load_profile_audience_options', error, 'Academic audience values could not be loaded.');
    }

    for (const row of batch) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        profiles.push(row);
      }
    }
    if (!batch || batch.length < pageSize) break;
  }

  // 3. Query profiles table by college_name if resolved
  if (collegeName && collegeName !== collegeId && collegeName !== 'Authorized College') {
    try {
      for (let offset = 0; ; offset += pageSize) {
        let nameBatch: ProfileAudienceRow[] = [];
        const { data, error } = await admin.from('profiles')
          .select('id, college_id, college_name, usn, department, year_of_study, branch, division, semester')
          .eq('college_name', collegeName)
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);

        if (!error && data) {
          nameBatch = (data as any[]).map((row) => ({
            id: row.id,
            college_id: row.college_id || collegeId,
            usn: row.usn || row.id,
            department: row.department || row.branch || '',
            year_of_study: row.year_of_study || '',
            branch: row.branch || row.department || '',
            division: row.division || '',
            semester: row.semester || '',
          }));
        } else if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
          const { data: fallbackData } = await admin.from('profiles')
            .select('id, college_name, year_of_study, semester')
            .eq('college_name', collegeName)
            .order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
          if (fallbackData) {
            nameBatch = fallbackData.map((row: any) => ({
              id: row.id,
              college_id: collegeId,
              usn: row.id,
              department: '',
              year_of_study: row.year_of_study || '',
              branch: '',
              division: '',
              semester: row.semester || '',
            }));
          }
        }

        for (const row of nameBatch) {
          if (!seenIds.has(row.id)) {
            seenIds.add(row.id);
            profiles.push(row);
          }
        }
        if (!nameBatch || nameBatch.length < pageSize) break;
      }
    } catch {
      // ignore
    }
  }

  // 4. Query live_quiz_student_requests table by college_id
  try {
    const { data: requestRows, error: reqError } = await admin
      .from('live_quiz_student_requests')
      .select('id, college_id, department, year_of_study, branch, division, semester')
      .eq('college_id', collegeId);
    if (!reqError && requestRows && requestRows.length > 0) {
      for (const row of requestRows) {
        if (!seenIds.has(row.id)) {
          seenIds.add(row.id);
          profiles.push({
            id: row.id,
            college_id: row.college_id || collegeId,
            usn: 'REQUEST',
            department: row.department || row.branch || '',
            year_of_study: row.year_of_study || '',
            branch: row.branch || row.department || '',
            division: row.division || '',
            semester: row.semester || '',
          });
        }
      }
    }
  } catch {
    // ignore
  }

  return profiles;
}

function buildAudienceOptions(profiles: ProfileAudienceRow[]) {
  return {
    departments: uniqueDepartments(profiles.map((row) => row.department || row.branch)),
    years: unique(profiles.map((row) => row.year_of_study)),
    branches: unique(profiles.map((row) => row.branch || row.department)),
    divisions: unique(profiles.map((row) => row.division)),
    semesters: unique(profiles.map((row) => row.semester)),
  };
}

async function audienceOptions(admin: AdminClient, collegeId: string) {
  return buildAudienceOptions(await loadAudienceData(admin, collegeId));
}

async function listRegisteredColleges(admin: AdminClient) {
  try {
    const { data, error } = await admin.rpc('get_registered_audience_colleges');
    if (!error && data && Array.isArray(data)) {
      return {
        colleges: data.map((c: any) => ({
          id: String(c.id),
          name: String(c.name),
          student_count: Number(c.student_count || 0),
        })),
      };
    }
  } catch {
    // Fall back to direct query
  }

  try {
    const { data: requestColleges } = await admin
      .from('live_quiz_student_requests')
      .select('college_id')
      .not('college_id', 'is', null);

    const { data: profileColleges } = await admin
      .from('profiles')
      .select('college_id, college_name')
      .or('college_id.not.is.null,college_name.not.is.null');

    const { data: allColleges } = await admin
      .from('colleges')
      .select('id, name');

    const collegeMap = new Map<string, string>();
    for (const c of allColleges || []) {
      if (c.id && c.name) {
        collegeMap.set(c.id.toLowerCase().trim(), c.name.trim());
      }
    }

    const discovered = new Map<string, { id: string; name: string }>();

    for (const r of requestColleges || []) {
      const cid = (r.college_id || '').trim();
      if (!cid) continue;
      const canonicalName = collegeMap.get(cid.toLowerCase()) || cid;
      discovered.set(cid.toLowerCase(), { id: cid, name: canonicalName });
    }

    for (const p of profileColleges || []) {
      const cid = (p.college_id || '').trim();
      const cname = (p.college_name || '').trim();
      if (cid) {
        const canonicalName = collegeMap.get(cid.toLowerCase()) || cname || cid;
        discovered.set(cid.toLowerCase(), { id: cid, name: canonicalName });
      } else if (cname) {
        let matchedId = '';
        for (const [colId, colName] of collegeMap.entries()) {
          if (colName.toLowerCase() === cname.toLowerCase()) {
            matchedId = colId;
            break;
          }
        }
        if (matchedId) {
          discovered.set(matchedId, { id: matchedId, name: collegeMap.get(matchedId) || cname });
        }
      }
    }

    const colleges = Array.from(discovered.values()).sort((a, b) => a.name.localeCompare(b.name));
    return { colleges };
  } catch (err: unknown) {
    const formattedErr = err instanceof Error ? { message: err.message } : record(err);
    databaseError('list_registered_colleges', formattedErr, 'Registered colleges could not be loaded.');
  }
}

async function validateAudience(
  admin: AdminClient,
  collegeId: string,
  audience: LiveQuizAudience,
): Promise<void> {
  if (!collegeId || collegeId === 'all') {
    throw new RequestError(400, 'A specific college ID is required for audience validation.');
  }
  const profiles = await loadAudienceData(admin, collegeId);
  if (profiles.length === 0) {
    return;
  }
  const options = buildAudienceOptions(profiles);
  const allowed: Record<keyof LiveQuizAudience, string[]> = options;
  for (const field of Object.keys(allowed) as Array<keyof LiveQuizAudience>) {
    if (allowed[field].length > 0) {
      if (field === 'departments' || field === 'branches') {
        const hasInvalid = audience[field].some(
          (val) => !allowed[field].some((allowedVal) => isDepartmentMatch(val, allowedVal))
        );
        if (hasInvalid) {
          throw new RequestError(400, `One or more ${field} values are not available for the selected college.`);
        }
      } else if (field === 'years') {
        const hasInvalidYear = audience.years.some(
          (yr) => !allowed.years.some((allowedYr) => isYearMatch(yr, allowedYr))
        );
        if (hasInvalidYear) {
          throw new RequestError(400, `One or more years are not available for the selected college.`);
        }
      } else if (field === 'semesters') {
        const hasInvalidSem = audience.semesters.some(
          (sem) => !allowed.semesters.some((allowedSem) => isSemesterMatch(sem, allowedSem))
        );
        if (hasInvalidSem) {
          throw new RequestError(400, `One or more semesters are not available for the selected college.`);
        }
      } else {
        const availableValues = new Set(allowed[field].map(normalizeLiveQuizValue));
        if (audience[field].some((value) => !availableValues.has(normalizeLiveQuizValue(value)))) {
          throw new RequestError(400, `One or more ${field} values are not available for the selected college.`);
        }
      }
    }
  }
}

function quizColumns(input: LiveQuizDraftInput) {
  return {
    college_id: input.college_id,
    title: input.title,
    description: input.description,
    subject: input.subject,
    instructions: input.instructions,
    audience_colleges: input.audience.colleges || [],
    audience_departments: input.audience.departments,
    audience_years: input.audience.years,
    audience_branches: input.audience.branches,
    audience_divisions: input.audience.divisions,
    audience_semesters: input.audience.semesters,
    attempt_duration_minutes: input.attempt_duration_minutes,
    scheduled_start_at: input.scheduled_start_at,
    scheduled_end_at: input.scheduled_end_at,
    total_marks: input.total_marks,
    question_count: input.question_count,
    marks_per_question: input.marks_per_question,
    negative_marking: input.negative_marking,
    negative_marks: input.negative_marks,
    result_release: input.result_release,
    answer_feedback_release: input.answer_feedback_release || 'after_attempt',
    shuffle_questions: true,
    shuffle_options: input.shuffle_options,
    attempt_limit: 1,
    start_mode: input.start_mode || 'manual',
    fullscreen_reason_deadline_seconds: Math.max(
      30,
      Math.min(3600, Math.floor(Number(input.fullscreen_reason_deadline_seconds || 300))),
    ),
  };
}

function audienceFromRow(row: Record<string, unknown>): LiveQuizAudience {
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  return {
    colleges: strings(row.audience_colleges),
    departments: strings(row.audience_departments),
    years: strings(row.audience_years),
    branches: strings(row.audience_branches),
    divisions: strings(row.audience_divisions),
    semesters: strings(row.audience_semesters),
  };
}

async function autoStartDueQuizzes(admin: AdminClient): Promise<number> {
  let startedCount = 0;
  try {
    const { data, error } = await admin.rpc('auto_start_scheduled_live_quizzes');
    if (!error && typeof data === 'number') {
      startedCount = data;
      return startedCount;
    }
  } catch {
    // Fall back to direct query below
  }

  try {
    const nowIso = new Date().toISOString();
    const { data: dueQuizzes, error: dueError } = await admin
      .from('live_quizzes')
      .select('id, started_at')
      .eq('status', 'hosted')
      .lte('scheduled_start_at', nowIso)
      .gt('scheduled_end_at', nowIso)
      .is('archived_at', null);

    if (!dueError && dueQuizzes && dueQuizzes.length > 0) {
      for (const quiz of dueQuizzes) {
        const { error: updateError } = await admin
          .from('live_quizzes')
          .update({
            status: 'live',
            started_at: quiz.started_at || nowIso,
            updated_at: nowIso,
          })
          .eq('id', quiz.id)
          .eq('status', 'hosted');
        if (!updateError) startedCount++;
      }
    }
  } catch (err) {
    console.error('autoStartDueQuizzes direct update failed:', err);
  }
  return startedCount;
}

async function listQuizzes(admin: AdminClient, userId: string, collegeId: string | null) {
  await autoStartDueQuizzes(admin);
  const registeredCollegeId = await loadAdminCollegeId(admin, userId);
  if (collegeId && collegeId !== registeredCollegeId) {
    throw new RequestError(403, 'You are not authorized to manage quizzes for this college.');
  }
  const quizzes: Array<Record<string, unknown>> = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin.from('live_quizzes')
      .select('id, college_id, created_by, title, subject, status, created_at, updated_at, archived_at, pre_archive_status')
      .eq('college_id', registeredCollegeId)
      .eq('created_by', userId)
      .neq('status', 'archived')
      .is('archived_at', null)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) databaseError('list_quizzes', error, 'Quizzes could not be loaded.');
    quizzes.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  const quizIds = quizzes.map((q) => q.id as string);
  const attemptCounts = new Map<string, number>();
  if (quizIds.length) {
    const { data: attempts } = await admin.from('live_quiz_attempts')
      .select('quiz_id')
      .in('quiz_id', quizIds);
    (attempts || []).forEach((a) => {
      attemptCounts.set(a.quiz_id, (attemptCounts.get(a.quiz_id) || 0) + 1);
    });
  }

  return {
    quizzes: quizzes.map((q) => ({
      ...q,
      attempt_count: attemptCounts.get(q.id as string) || 0,
    })),
  };
}

async function getDraft(admin: AdminClient, userId: string, quizId: string) {
  const { data, error } = await admin.from('live_quizzes').select('*').eq('id', quizId).maybeSingle();
  if (error) databaseError('load_draft', error, 'The quiz draft could not be loaded.');
  if (!data) throw new RequestError(404, 'The quiz draft was not found.', 'draft_not_found');
  await requireCollegeAdmin(admin, userId, data.college_id);
  if (data.created_by !== userId) throw new RequestError(403, 'You are not authorized to view another administratorÃ¢â‚¬â„¢s quiz draft.');
  if (data.status !== 'draft') throw new RequestError(409, 'Only draft quizzes can be edited.');
  return {
    quiz: {
      ...data,
      audience: audienceFromRow(data),
    },
  };
}

async function saveDraft(
  admin: AdminClient,
  userId: string,
  input: LiveQuizDraftInput,
  requestId: string,
  diagnostics: LiveQuizDraftDiagnosticTrace,
) {
  const verifiedCollegeId = await loadAdminCollegeId(admin, userId, requestId);

  if (input.college_id && normalizeLiveQuizValue(input.college_id) !== normalizeLiveQuizValue(verifiedCollegeId)) {
    throw new RequestError(403, 'Administrators can only create and manage quizzes for their own verified college.');
  }

  const audienceColleges = input.audience?.colleges || [];
  const attemptsAllColleges = audienceColleges.some((c) => ['all', 'ALL', '*'].includes(c.trim()));
  const attemptsForeignColleges = audienceColleges.some(
    (c) => c.trim() && normalizeLiveQuizValue(c) !== normalizeLiveQuizValue(verifiedCollegeId)
  );

  if (attemptsAllColleges || attemptsForeignColleges) {
    throw new RequestError(
      400,
      'Quizzes cannot be created for All Colleges or other institutions. Audience must be restricted to your verified college.'
    );
  }

  input.college_id = verifiedCollegeId;
  input.audience.colleges = [verifiedCollegeId];

  await validateAudience(admin, verifiedCollegeId, input.audience);

  addDraftDiagnostic(diagnostics, 'Database operation started', 'started', {
    operation: input.id ? 'read_or_update_draft' : 'create_draft',
    message: 'Draft existence and saved-question constraints will be checked before writing.',
  });

  if (input.id) {
    const { data: existing, error: readError } = await admin.from('live_quizzes')
      .select('id, college_id, created_by, status')
      .eq('id', input.id)
      .maybeSingle();
    if (readError) databaseError('read_draft_before_update', readError, 'The quiz draft could not be verified.', requestId, { quiz_id: input.id }, diagnostics);
    if (existing) {
      if (normalizeLiveQuizValue(existing.college_id) !== normalizeLiveQuizValue(verifiedCollegeId)) {
        throw new RequestError(403, 'You are not authorized to edit quizzes belonging to another college.');
      }
      if (existing.created_by !== userId) {
        throw new RequestError(403, 'You are not authorized to edit another administratorÃ¢â‚¬â„¢s quiz draft.');
      }
      if (existing.status !== 'draft') throw new RequestError(409, 'Only draft quizzes can be edited.');
      if (existing.college_id !== verifiedCollegeId) {
        throw new RequestError(400, 'A draft cannot be moved to a different college.');
      }
      const { data: existingQuestions, error: questionsError } = await admin.from('live_quiz_questions')
        .select('marks')
        .eq('quiz_id', input.id);
      if (questionsError) databaseError('check_questions_before_draft_update', questionsError, 'Existing question marks could not be verified.', requestId, { quiz_id: input.id }, diagnostics);
      const questionCount = existingQuestions?.length || 0;
      const questionMarks = Math.round((existingQuestions || []).reduce((sum, question) => sum + Number(question.marks), 0) * 100) / 100;
      if (questionCount > input.question_count || questionMarks > input.total_marks ||
        (questionCount === input.question_count && questionMarks !== input.total_marks)) {
        throw new RequestError(400, 'Quiz settings cannot be changed while they conflict with the saved question count or marks.');
      }
      const { data, error } = await admin.from('live_quizzes')
        .update({ ...quizColumns(input), updated_at: new Date().toISOString() })
        .eq('id', input.id)
        .eq('status', 'draft')
        .select('*')
        .maybeSingle();
      if (error?.code === '23514') {
        addDraftDiagnostic(diagnostics, 'Database operation failed', 'failed', {
          operation: 'update_draft',
          error_code: error.code,
          error_message: error.message,
        });
        throw new RequestError(
          400,
          'Quiz settings cannot be changed while they conflict with the saved question count or marks.',
          error.code,
          diagnostics,
        );
      }
      if (error) databaseError('update_draft', error, 'The quiz draft could not be saved.', requestId, { quiz_id: input.id }, diagnostics);
      if (!data) throw new RequestError(409, 'The quiz is no longer an editable draft.');
      addDraftDiagnostic(diagnostics, 'Database operation succeeded', 'passed', {
        operation: 'update_draft',
        message: 'The existing draft row was updated; question rows were not modified.',
      });
      return { quiz: { ...data, audience: audienceFromRow(data) } };
    }
    addDraftDiagnostic(diagnostics, 'Database operation failed', 'failed', {
      operation: 'update_draft',
      error_code: 'draft_not_found',
      error_message: 'The quiz draft was not found.',
    });
    throw new RequestError(
      404,
      'The quiz draft was not found.',
      'draft_not_found',
      diagnostics,
    );
  }

  const { data, error } = await admin.from('live_quizzes')
    .insert({ ...(input.id ? { id: input.id } : {}), ...quizColumns(input), created_by: userId, status: 'draft' })
    .select('*')
    .maybeSingle();
  if (error?.code === '23505' && input.id) {
    const { data: concurrentDraft, error: resolveError } = await admin.from('live_quizzes')
      .select('*')
      .eq('id', input.id)
      .maybeSingle();
    if (resolveError) {
      databaseError('resolve_repeated_draft_create', resolveError, 'The repeated draft request could not be verified.', requestId, { quiz_id: input.id }, diagnostics);
    }
    if (
      concurrentDraft?.created_by === userId &&
      concurrentDraft.status === 'draft' &&
      normalizeLiveQuizValue(concurrentDraft.college_id) === normalizeLiveQuizValue(verifiedCollegeId)
    ) {
      addDraftDiagnostic(diagnostics, 'Database operation succeeded', 'passed', {
        operation: 'resolve_repeated_draft_create',
        message: 'A prior request created this draft; the existing row was returned without creating a duplicate.',
      });
      return { quiz: { ...concurrentDraft, audience: audienceFromRow(concurrentDraft) } };
    }
  }
  if (error) databaseError('create_draft', error, 'The quiz draft could not be saved.', requestId, { quiz_id: input.id }, diagnostics);
  if (!data) throw new RequestError(500, 'The database did not return the saved draft.');
  addDraftDiagnostic(diagnostics, 'Database operation succeeded', 'passed', {
    operation: 'create_draft',
    message: 'One draft row was created; question rows are saved separately in the question-authoring workflow.',
  });
  return { quiz: { ...data, audience: audienceFromRow(data) } };
}

async function deleteQuiz(
  admin: AdminClient,
  userId: string,
  quizId: string,
  permanent = false,
): Promise<DeleteLiveQuizResult> {
  const { data: quiz, error: readError } = await admin.from('live_quizzes')
    .select('id, college_id, created_by, status, title')
    .eq('id', quizId)
    .maybeSingle();
  if (readError) databaseError('read_quiz_before_delete', readError, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, String(quiz.college_id));

  const [{ count: participantCount, error: pError }, { count: attemptCount, error: aError }] = await Promise.all([
    admin.from('live_quiz_participants').select('id', { count: 'exact', head: true }).eq('quiz_id', quizId),
    admin.from('live_quiz_attempts').select('id', { count: 'exact', head: true }).eq('quiz_id', quizId),
  ]);
  if (pError) databaseError('check_participants_before_delete', pError, 'Quiz participant history could not be verified.');
  if (aError) databaseError('check_attempts_before_delete', aError, 'Quiz attempt history could not be verified.');

  const hasHistoricalRecords = ((participantCount || 0) > 0) || ((attemptCount || 0) > 0);

  if (!permanent && hasHistoricalRecords) {
    await admin.from('live_quiz_attempts')
      .update({
        status: 'timed_out',
        submitted_at: new Date().toISOString(),
      })
      .eq('quiz_id', quizId)
      .eq('status', 'in_progress');

    const now = new Date().toISOString();
    const { error: archiveError } = await admin.from('live_quizzes')
      .update({
        status: 'archived',
        pre_archive_status: quiz.status === 'archived' ? 'completed' : quiz.status,
        archived_at: now,
        archived_by: userId,
        join_code: null,
        updated_at: now,
      })
      .eq('id', quizId);
    if (archiveError) databaseError('archive_quiz', archiveError, 'The quiz could not be archived.');

    return {
      deleted: false,
      archived: true,
      quiz_id: quizId,
      attempt_count: attemptCount || 0,
      message: `Quiz "${quiz.title}" has student attempt/participant history. It was safely deactivated and archived to preserve academic audit records.`,
    };
  }

  const { data: questions, error: questionsError } = await admin.from('live_quiz_questions')
    .select('question_image_path')
    .eq('quiz_id', quizId);
  if (questionsError) databaseError('load_quiz_images_before_delete', questionsError, 'Question images could not be verified before deletion.');

  const { error: rpcDeleteErr } = await admin.rpc('permanently_delete_live_quiz', {
    p_quiz_id: quizId,
  });
  if (rpcDeleteErr) {
    databaseError('delete_quiz', rpcDeleteErr, rpcDeleteErr.message || 'The quiz could not be permanently deleted from the database.');
  }

  let cleanup_warning: string | undefined;
  const imagePaths = [...new Set((questions || [])
    .map((question) => question.question_image_path)
    .filter((path): path is string => typeof path === 'string' && path.length > 0))];
  if (imagePaths.length) {
    const { error: storageError } = await admin.storage.from('live-quiz-images').remove(imagePaths);
    if (storageError) {
      cleanup_warning = 'The quiz and student attempt records were permanently deleted from the database, but one or more question images could not be removed from storage.';
    }
  }

  return {
    deleted: true,
    archived: false,
    quiz_id: quizId,
    attempt_count: attemptCount || 0,
    message: `Quiz "${quiz.title}" and all associated student attempts and marks (${attemptCount || 0}) were permanently deleted from the database.`,
    cleanup_warning,
  };
}
async function archiveQuiz(admin: AdminClient, userId: string, quizId: string): Promise<DeleteLiveQuizResult> {
  const { data: quiz, error: readError } = await admin.from('live_quizzes')
    .select('id, college_id, created_by, status, title')
    .eq('id', quizId)
    .maybeSingle();
  if (readError) databaseError('read_quiz_before_archive', readError, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, quiz.college_id);
  if (quiz.created_by !== userId) {
    throw new RequestError(403, 'You are not authorized to archive another administratorÃ¢â‚¬â„¢s quiz.');
  }
  if (quiz.status === 'archived') {
    throw new RequestError(400, 'This quiz is already archived.');
  }

  await admin.from('live_quiz_attempts')
    .update({
      status: 'timed_out',
      submitted_at: new Date().toISOString(),
    })
    .eq('quiz_id', quizId)
    .eq('status', 'in_progress');

  const { count: attemptCount } = await admin.from('live_quiz_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('quiz_id', quizId);

  const now = new Date().toISOString();
  const { error: archiveError } = await admin.from('live_quizzes')
    .update({
      status: 'archived',
      pre_archive_status: quiz.status,
      archived_at: now,
      archived_by: userId,
      join_code: null,
      updated_at: now,
    })
    .eq('id', quizId);
  if (archiveError) databaseError('archive_quiz', archiveError, 'The quiz could not be archived.');

  return {
    deleted: false,
    archived: true,
    quiz_id: quizId,
    attempt_count: attemptCount || 0,
    message: `Quiz "${quiz.title}" was safely archived. All student attempts, submitted answers, and scores are preserved.`,
  };
}

async function restoreQuiz(admin: AdminClient, userId: string, quizId: string): Promise<RestoreLiveQuizResult> {
  const { data: quiz, error: readError } = await admin.from('live_quizzes')
    .select('id, college_id, created_by, status, pre_archive_status, scheduled_end_at, title, archived_at')
    .eq('id', quizId)
    .maybeSingle();
  if (readError) databaseError('read_quiz_before_restore', readError, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, quiz.college_id);
  if (quiz.created_by !== userId) {
    throw new RequestError(403, 'You are not authorized to restore another administratorÃ¢â‚¬â„¢s quiz.');
  }
  if (quiz.status !== 'archived' && !quiz.archived_at) {
    throw new RequestError(400, 'This quiz is not currently archived.');
  }

  let targetStatus = quiz.pre_archive_status || 'completed';
  if (targetStatus === 'draft') {
    // remains draft
  } else if (targetStatus === 'hosted' || targetStatus === 'live') {
    if (quiz.scheduled_end_at && Date.parse(quiz.scheduled_end_at) <= Date.now()) {
      targetStatus = 'completed';
    }
  }

  const now = new Date().toISOString();
  const { error: restoreError } = await admin.from('live_quizzes')
    .update({
      status: targetStatus,
      archived_at: null,
      archived_by: null,
      pre_archive_status: null,
      updated_at: now,
    })
    .eq('id', quizId);
  if (restoreError) databaseError('restore_quiz', restoreError, 'The quiz could not be restored.');

  return {
    restored: true,
    quiz_id: quizId,
    status: targetStatus,
    message: `Quiz "${quiz.title}" has been successfully restored to "${targetStatus}". Student attempts and scores remain intact.`,
  };
}

async function listArchivedQuizzes(admin: AdminClient, userId: string, collegeId: string | null) {
  const registeredCollegeId = await loadAdminCollegeId(admin, userId);
  if (collegeId && collegeId !== registeredCollegeId) {
    throw new RequestError(403, 'You are not authorized to manage quizzes for this college.');
  }

  const { data: quizzes, error } = await admin.from('live_quizzes')
    .select('id, college_id, created_by, title, subject, status, created_at, updated_at, archived_at, pre_archive_status')
    .eq('college_id', registeredCollegeId)
    .eq('created_by', userId)
    .or('status.eq.archived,archived_at.not.is.null')
    .order('archived_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false });
  if (error) databaseError('list_archived_quizzes', error, 'Archived quizzes could not be loaded.');

  const quizList = quizzes || [];
  const quizIds = quizList.map((q) => q.id);

  const attemptCounts = new Map<string, number>();
  const participantCounts = new Map<string, number>();
  if (quizIds.length) {
    const [{ data: attempts }, { data: participants }] = await Promise.all([
      admin.from('live_quiz_attempts').select('quiz_id').in('quiz_id', quizIds),
      admin.from('live_quiz_participants').select('quiz_id').in('quiz_id', quizIds),
    ]);
    (attempts || []).forEach((a) => {
      attemptCounts.set(a.quiz_id, (attemptCounts.get(a.quiz_id) || 0) + 1);
    });
    (participants || []).forEach((p) => {
      participantCounts.set(p.quiz_id, (participantCounts.get(p.quiz_id) || 0) + 1);
    });
  }

  return {
    quizzes: quizList.map((q) => ({
      ...q,
      attempt_count: attemptCounts.get(q.id) || 0,
      participant_count: participantCounts.get(q.id) || 0,
    })),
  };
}

async function loadEditableQuiz(admin: AdminClient, userId: string, quizId: string) {
  const { data: quiz, error } = await admin.from('live_quizzes')
    .select('id, college_id, created_by, status, question_count, total_marks, negative_marking, negative_marks, marks_per_question')
    .eq('id', quizId)
    .maybeSingle();
  if (error) databaseError('load_quiz_for_question_management', error, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, quiz.college_id);
  if (quiz.created_by !== userId) throw new RequestError(403, 'You are not authorized to manage questions for another administratorÃ¢â‚¬â„¢s quiz.');
  if (quiz.status !== 'draft') throw new RequestError(409, 'Only draft quizzes can be edited.');
  return quiz;
}

async function getAdminQuestions(admin: AdminClient, userId: string, quizId: string) {
  await loadEditableQuiz(admin, userId, quizId);
  const { data: questions, error: questionsError } = await admin.from('live_quiz_questions')
    .select('id, position, question_text, options, marks, negative_marks, difficulty, question_image_path')
    .eq('quiz_id', quizId)
    .order('position', { ascending: true });
  if (questionsError) databaseError('load_admin_questions', questionsError, 'Quiz questions could not be loaded.');
  const ids = (questions || []).map((question) => question.id);
  let answerKeys: Array<{ question_id: string; correct_option: number; explanation: string }> = [];
  if (ids.length) {
    const { data, error } = await admin.from('live_quiz_answer_keys')
      .select('question_id, correct_option, explanation')
      .eq('quiz_id', quizId)
      .in('question_id', ids);
    if (error) databaseError('load_admin_answer_keys', error, 'Question answer keys could not be loaded.');
    answerKeys = data || [];
  }
  const keysByQuestion = new Map(answerKeys.map((key) => [key.question_id, key]));
  return {
    questions: (questions || []).map((question) => {
      const key = keysByQuestion.get(question.id);
      if (!key) throw new RequestError(500, 'An answer key is missing for a saved question.');
      return { ...question, correct_option: key.correct_option, explanation: key.explanation };
    }),
  };
}

async function saveQuestions(
  admin: AdminClient,
  userId: string,
  quizId: string,
  rawQuestions: unknown,
) {
  const quiz = await loadEditableQuiz(admin, userId, quizId);
  const parsed = parseLiveQuizQuestionSet(rawQuestions, {
    question_count: quiz.question_count,
    total_marks: Number(quiz.total_marks),
    negative_marking: quiz.negative_marking,
  });
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const questions = parsed.questions as LiveQuizQuestionInput[];
  for (const question of questions) {
    const imagePath = question.question_image_path;
    if (imagePath && (
      imagePath.split('/').length !== 3 ||
      imagePath.split('/')[0] !== quizId ||
      !imagePath.split('/')[1] ||
      !imagePath.split('/')[2]
    )) {
      throw new RequestError(400, 'A question image must belong to this quiz.');
    }
  }

  const { data: previousImages, error: previousImagesError } = await admin.from('live_quiz_questions')
    .select('question_image_path')
    .eq('quiz_id', quizId);
  if (previousImagesError) databaseError('load_previous_question_images', previousImagesError, 'Existing question images could not be verified.');

  const { error: saveError } = await admin.rpc('save_live_quiz_question_set', {
    p_quiz_id: quizId,
    p_user_id: userId,
    p_questions: questions,
  });
  if (saveError) {
    if (saveError.code === '42501') throw new RequestError(403, 'You are not authorized to manage this quiz.');
    if (saveError.code === 'P0002') throw new RequestError(404, 'The quiz was not found.');
    if (saveError.code === '55000') throw new RequestError(409, 'Only draft quizzes can be edited.');
    if (saveError.code === '22023') {
      const messages: Record<string, string> = {
        invalid_question_set: 'A valid question set is required.',
        question_count_exceeded: 'The question count exceeds the quiz configuration.',
        invalid_question: 'A question contains invalid text, difficulty, or explanation.',
        invalid_question_options: 'Each question must have four distinct, non-empty options.',
        invalid_question_marks_or_answer: 'A question has invalid marks or an answer key.',
        invalid_question_image: 'A question image is invalid or does not belong to this quiz.',
        invalid_question_id: 'A question ID is invalid.',
        duplicate_question_id: 'Question IDs must be unique and belong to this quiz.',
        question_marks_inconsistent: 'Question marks must match the configured total when all questions are added.',
      };
      const message = messages[saveError.message] || 'The question set does not match the quiz configuration.';
      throw new RequestError(400, message);
    }
    databaseError('save_question_set', saveError, 'The question set could not be saved.');
  }

  const retainedImages = new Set(questions
    .map((question) => question.question_image_path)
    .filter((path): path is string => Boolean(path)));
  const imagesToRemove = [...new Set((previousImages || [])
    .map((question) => question.question_image_path)
    .filter((path): path is string => Boolean(path) && !retainedImages.has(path)))];
  let cleanupWarning: string | undefined;
  if (imagesToRemove.length) {
    const { error: storageError } = await admin.storage.from('live-quiz-images').remove(imagesToRemove);
    if (storageError) {
      console.error(JSON.stringify({
        event: 'live_quiz_arena_image_cleanup_failed',
        operation: 'save_questions',
        error_code: storageError.name || 'storage_error',
      }));
      cleanupWarning = 'Questions were saved, but one or more replaced images could not be removed.';
    }
  }
  return {
    question_count: parsed.questions.length,
    total_marks: parsed.current_marks,
    ...(cleanupWarning ? { cleanup_warning: cleanupWarning } : {}),
  };
}

const joinCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const emptyAudience: LiveQuizAudience = {
  departments: [],
  years: [],
  branches: [],
  divisions: [],
  semesters: [],
};

function isCompleteArenaProfile(
  profile: StudentProfileRow | null,
): profile is StudentProfileRow & { college_id: string } {
  return Boolean(profile?.college_id && matchesLiveQuizAudience(profile, profile.college_id, emptyAudience));
}

function generateJoinCode(): string {
  const randomBytes = crypto.getRandomValues(new Uint8Array(12));
  return [...randomBytes].map((value) => joinCodeAlphabet[value & 31]).join('');
}

async function loadQuizForAdmin(admin: AdminClient, userId: string, quizId: string) {
  const { data: quiz, error } = await admin.from('live_quizzes')
    .select('*')
    .eq('id', quizId)
    .maybeSingle();
  if (error) databaseError('load_quiz_for_hosting', error, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, quiz.college_id);
  if (quiz.created_by !== userId) throw new RequestError(403, 'You are not authorized to manage another administratorÃ¢â‚¬â„¢s quiz.');
  return quiz;
}

async function assertNoDepartmentQuizCollision(
  admin: AdminClient,
  collegeId: string,
  candidateStartMs: number,
  candidateEndMs: number,
  candidateDepartments: string[],
  ignoreQuizId?: string,
) {
  if (!collegeId || !Number.isFinite(candidateStartMs) || !Number.isFinite(candidateEndMs) || candidateEndMs <= candidateStartMs) {
    return;
  }
  const { data: candidates, error } = await admin
    .from('live_quizzes')
    .select('id, title, status, scheduled_start_at, scheduled_end_at, audience_departments')
    .eq('college_id', collegeId)
    .in('status', ['draft', 'hosted', 'live']);
  if (error) databaseError('check_quiz_schedule_collision', error, 'Quiz schedule conflicts could not be verified.');

  const normList = (list: unknown): string[] =>
    Array.isArray(list)
      ? list.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean)
      : [];

  const candDepts = normList(candidateDepartments);
  const candAllDepts = candDepts.length === 0 || candDepts.includes('all') || candDepts.includes('all departments');

  for (const other of candidates || []) {
    if (!other || (ignoreQuizId && String(other.id) === String(ignoreQuizId))) continue;
    const otherStart = other.scheduled_start_at ? Date.parse(String(other.scheduled_start_at)) : NaN;
    const otherEnd = other.scheduled_end_at ? Date.parse(String(other.scheduled_end_at)) : NaN;
    if (!Number.isFinite(otherStart) || !Number.isFinite(otherEnd) || otherEnd <= otherStart) continue;
    if (!(candidateStartMs < otherEnd && candidateEndMs > otherStart)) continue;

    const otherDepts = normList(other.audience_departments);
    const otherAllDepts = otherDepts.length === 0 || otherDepts.includes('all') || otherDepts.includes('all departments');
    const deptOverlaps = candAllDepts || otherAllDepts || candDepts.some((d) => otherDepts.includes(d));
    if (deptOverlaps) {
      const overlappingDepts = (candAllDepts || otherAllDepts)
        ? (candAllDepts && otherAllDepts
            ? ['All departments']
            : candAllDepts
              ? (otherDepts.length ? otherDepts : ['All departments'])
              : (candDepts.length ? candDepts : ['All departments']))
        : candDepts.filter((d) => otherDepts.includes(d));
      const deptLabel = overlappingDepts.join(', ');
      const fmtTime = (ms: number) =>
        Number.isFinite(ms)
          ? new Date(ms).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
          : 'scheduled window';
      const windowLabel = `${fmtTime(otherStart)} – ${fmtTime(otherEnd)}`;
      const statusLabel = String(other.status || 'active');
      throw new RequestError(
        409,
        `Cannot schedule or host during ${fmtTime(candidateStartMs)} – ${fmtTime(candidateEndMs)}: conflicts with "${String(other.title || 'Untitled Quiz')}" (${statusLabel}) for department(s): ${deptLabel} (${windowLabel}). Choose a non-overlapping time or department, or complete/archive the conflicting quiz.`,
      );
    }
  }
}

async function validateHostableQuiz(admin: AdminClient, quiz: Record<string, unknown>) {
  if (!['draft', 'completed', 'cancelled', 'archived'].includes(String(quiz.status || ''))) throw new RequestError(409, 'Only draft, completed, cancelled, or archived quizzes can be hosted.');

  const expectedQuestionCount = Number(quiz.question_count);
  const { data: questions, error: questionsError } = await admin.from('live_quiz_questions')
    .select('id, marks')
    .eq('quiz_id', String(quiz.id))
    .order('position', { ascending: true });
  if (questionsError) databaseError('validate_questions_before_hosting', questionsError, 'Quiz questions could not be verified.');

  const { data: answerKeys, error: keysError } = await admin.from('live_quiz_answer_keys')
    .select('question_id')
    .eq('quiz_id', String(quiz.id));
  if (keysError) databaseError('validate_answer_keys_before_hosting', keysError, 'Quiz answer keys could not be verified.');

  const questionRows = questions || [];
  const savedMarks = Math.round(questionRows.reduce((total, question) => total + Number(question.marks), 0) * 100) / 100;
  if (
    questionRows.length !== expectedQuestionCount ||
    (answerKeys || []).length !== expectedQuestionCount ||
    savedMarks !== Number(quiz.total_marks)
  ) {
    throw new RequestError(400, 'Add a valid answer key for every configured question and make sure question marks match the quiz total.');
  }

  const audience = audienceFromRow(quiz);
  await validateAudience(admin, String(quiz.college_id), audience);
  const scheduledStart = Date.parse(String(quiz.scheduled_start_at));
  const scheduledEnd = Date.parse(String(quiz.scheduled_end_at));
  if (!Number.isFinite(scheduledStart) || !Number.isFinite(scheduledEnd) || scheduledEnd <= scheduledStart) {
    throw new RequestError(400, 'The scheduled quiz window is invalid.');
  }
  if (scheduledEnd <= Date.now()) {
    throw new RequestError(400, 'The scheduled end time must be in the future before hosting.');
  }
}

async function hostQuiz(admin: AdminClient, userId: string, quizId: string) {
  const quiz = await loadQuizForAdmin(admin, userId, quizId);
  if ((quiz.status === 'hosted' || quiz.status === 'live') && typeof quiz.join_code === 'string') {
    const hostState = await getHostQuiz(admin, userId, quizId);
    return { quiz: hostState.quiz, join_code: quiz.join_code };
  }
  await validateHostableQuiz(admin, quiz);

  const hostStartMs = quiz.scheduled_start_at ? Date.parse(String(quiz.scheduled_start_at)) : NaN;
  const hostEndMs = quiz.scheduled_end_at ? Date.parse(String(quiz.scheduled_end_at)) : NaN;
  if (Number.isFinite(hostStartMs) && Number.isFinite(hostEndMs)) {
    if (hostEndMs <= hostStartMs || hostEndMs <= Date.now()) {
      throw new RequestError(400, 'Scheduled end time must be in the future before hosting.');
    }
    const hostDepts = Array.isArray((quiz as any).target_departments)
      ? (quiz as any).target_departments
      : Array.isArray((quiz as any).audience?.departments)
        ? (quiz as any).audience.departments
        : [];
    await assertNoDepartmentQuizCollision(
      admin,
      String(quiz.college_id),
      hostStartMs,
      hostEndMs,
      hostDepts,
      String(quiz.id),
    );
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const joinCode = generateJoinCode();
    const { data, error } = await admin.rpc('host_live_quiz', {
      p_quiz_id: quizId,
      p_user_id: userId,
      p_join_code: joinCode,
    });
    if (error?.code === '23505') continue;
    if (error?.message.includes('quiz_not_draft')) {
      const currentQuiz = await loadQuizForAdmin(admin, userId, quizId);
      if ((currentQuiz.status === 'hosted' || currentQuiz.status === 'live') && typeof currentQuiz.join_code === 'string') {
        const hostState = await getHostQuiz(admin, userId, quizId);
        return { quiz: hostState.quiz, join_code: currentQuiz.join_code };
      }
      throw new RequestError(409, 'The quiz is no longer a draft and cannot be hosted.');
    }
    if (error?.message.includes('schedule_ended')) throw new RequestError(409, 'The scheduled availability window has ended.');
    if (error?.message.includes('quiz_questions_incomplete')) throw new RequestError(400, 'Add a valid answer key for every configured question and make sure question marks match the quiz total.');
    if (error?.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    if (error) databaseError('host_quiz', error, 'The quiz could not be hosted.');
    if (!rpcRow(data)) throw new RequestError(409, 'The quiz could not be hosted.');
    const hostState = await getHostQuiz(admin, userId, quizId);
    return { quiz: hostState.quiz, join_code: joinCode };
  }

  throw new RequestError(503, 'A unique join code could not be generated. Please retry hosting.');
}

async function rehostQuiz(admin: AdminClient, userId: string, rawBody: unknown) {
  const body = record(rawBody) || {};
  const quizId = typeof body.quiz_id === 'string' ? body.quiz_id.trim() : '';
  if (!quizId || !uuidPattern.test(quizId)) {
    throw new RequestError(400, 'A valid quiz ID is required to rehost.');
  }

  const mode = body.mode === 'new' ? 'new' : 'merge';
  const { data: rawQuiz, error: rawQuizErr } = await admin
    .from('live_quizzes')
    .select('*')
    .eq('id', quizId)
    .maybeSingle();
  if (rawQuizErr) databaseError('load_quiz_for_rehost', rawQuizErr, 'The quiz could not be verified.');
  if (!rawQuiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, String(rawQuiz.college_id));
  const quiz = rawQuiz;

  const durationRaw = Number(body.attempt_duration_minutes ?? quiz.attempt_duration_minutes ?? 30);
  if (!Number.isInteger(durationRaw) || durationRaw < 1 || durationRaw > 300) {
    throw new RequestError(400, 'Attempt duration must be a whole number between 1 and 300 minutes.');
  }

  const startMs = Date.parse(String(body.scheduled_start_at || ''));
  const endMs = Date.parse(String(body.scheduled_end_at || ''));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new RequestError(400, 'Scheduled end time must be later than scheduled start time.');
  }
  if (startMs < Date.now() - 30_000) {
    throw new RequestError(400, 'Scheduled start time cannot be in the past before rehosting.');
  }
  if (endMs <= Date.now()) {
    throw new RequestError(400, 'Scheduled end time must be in the future before rehosting.');
  }

  const cleanList = (val: unknown): string[] =>
    Array.isArray(val)
      ? Array.from(new Set(val.map((item) => String(item || '').trim()).filter(Boolean)))
      : [];

  const rawAud = record(body.audience);
  const nextAudience: LiveQuizAudience = rawAud
    ? {
        colleges: [String(quiz.college_id)],
        departments: cleanList(rawAud.departments),
        years: cleanList(rawAud.years),
        branches: cleanList(rawAud.branches),
        divisions: cleanList(rawAud.divisions),
        semesters: cleanList(rawAud.semesters),
      }
    : audienceFromRow(quiz);

  await validateAudience(admin, String(quiz.college_id), nextAudience);
  await assertNoDepartmentQuizCollision(
    admin,
    String(quiz.college_id),
    startMs,
    endMs,
    nextAudience.departments,
    mode === 'merge' ? String(quiz.id) : undefined,
  );

  const scheduledStartIso = new Date(startMs).toISOString();
  const scheduledEndIso = new Date(endMs).toISOString();
  const baseTitle = String(quiz.title || 'Quiz').trim();
  const rehostedTitle = /\(rehosted\)/i.test(baseTitle)
    ? baseTitle
    : `${baseTitle} (Rehosted)`.slice(0, 160);

  if (mode === 'merge') {
    const { data: updatedRows, error: updateError } = await admin
      .from('live_quizzes')
      .update({
        title: rehostedTitle,
        status: 'hosted',
        attempt_duration_minutes: durationRaw,
        scheduled_start_at: scheduledStartIso,
        scheduled_end_at: scheduledEndIso,
        audience_departments: nextAudience.departments,
        audience_years: nextAudience.years,
        audience_branches: nextAudience.branches,
        audience_divisions: nextAudience.divisions,
        audience_semesters: nextAudience.semesters,
        archived_at: null,
        archived_by: null,
        pre_archive_status: null,
      })
      .eq('id', quizId)
      .select('id');

    if (updateError) {
      databaseError('rehost_quiz_merge', updateError, 'The quiz could not be rehosted in place.');
    }
    if (!updatedRows || updatedRows.length === 0) {
      throw new RequestError(404, 'The quiz could not be found for rehosting.');
    }

    const hostState = await getHostQuiz(admin, userId, quizId);
    const quizRecord = record(hostState.quiz) || {};
    return {
      quiz: hostState.quiz,
      join_code: typeof quizRecord.join_code === 'string' ? quizRecord.join_code : '',
      mode: 'merge',
    };
  }

  const [{ data: sourceQuestions, error: qErr }, { data: sourceKeys, error: kErr }] = await Promise.all([
    admin
      .from('live_quiz_questions')
      .select('id, position, question_text, options, marks, negative_marks, difficulty, question_image_path')
      .eq('quiz_id', quizId)
      .order('position', { ascending: true }),
    admin
      .from('live_quiz_answer_keys')
      .select('question_id, correct_option, explanation')
      .eq('quiz_id', quizId),
  ]);

  if (qErr) databaseError('rehost_load_questions', qErr, 'Source quiz questions could not be loaded.');
  if (kErr) databaseError('rehost_load_keys', kErr, 'Source quiz answer keys could not be loaded.');
  if (!sourceQuestions || sourceQuestions.length === 0) {
    throw new RequestError(400, 'This quiz has no saved questions to rehost.');
  }

  const keyByQuestionId = new Map((sourceKeys || []).map((k) => [String(k.question_id), k]));
  const totalMarks =
    Number(quiz.total_marks) > 0
      ? Number(quiz.total_marks)
      : sourceQuestions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
  const qCount = sourceQuestions.length;
  const marksPerQ =
    Number(quiz.marks_per_question) > 0
      ? Number(quiz.marks_per_question)
      : Math.max(0.01, Number((totalMarks / qCount).toFixed(2)));

  const { data: createdQuiz, error: insertError } = await admin
    .from('live_quizzes')
    .insert({
      college_id: quiz.college_id,
      created_by: userId,
      title: rehostedTitle,
      description: String(quiz.description ?? ''),
      subject: String(quiz.subject ?? 'General'),
      instructions: String(quiz.instructions ?? ''),
      audience_departments: nextAudience.departments,
      audience_years: nextAudience.years,
      audience_branches: nextAudience.branches,
      audience_divisions: nextAudience.divisions,
      audience_semesters: nextAudience.semesters,
      attempt_duration_minutes: durationRaw,
      scheduled_start_at: scheduledStartIso,
      scheduled_end_at: scheduledEndIso,
      total_marks: totalMarks,
      question_count: qCount,
      marks_per_question: marksPerQ,
      negative_marking: Boolean(quiz.negative_marking),
      negative_marks: Number(quiz.negative_marks ?? 0),
      result_release: String(quiz.result_release || 'after_submission'),
      shuffle_questions: Boolean(quiz.shuffle_questions ?? true),
      shuffle_options: Boolean(quiz.shuffle_options ?? false),
      attempt_limit: 1,
      status: 'draft',
    })
    .select('id')
    .single();

  if (insertError || !createdQuiz?.id) {
    databaseError('rehost_create_session', insertError, 'A new quiz session could not be created.');
  }

  const newQuizId = String(createdQuiz.id);

  try {
    const questionRowsToInsert = sourceQuestions.map((q, idx) => ({
      quiz_id: newQuizId,
      position: typeof q.position === 'number' ? q.position : idx,
      question_text: q.question_text,
      options: q.options,
      marks: q.marks,
      negative_marks: q.negative_marks ?? 0,
      difficulty: q.difficulty,
      question_image_path: q.question_image_path ?? null,
    }));

    const { data: insertedQuestions, error: qInsertErr } = await admin
      .from('live_quiz_questions')
      .insert(questionRowsToInsert)
      .select('id, position')
      .order('position', { ascending: true });

    if (qInsertErr || !insertedQuestions || insertedQuestions.length !== sourceQuestions.length) {
      databaseError('rehost_copy_questions', qInsertErr, 'Questions could not be copied to the new session.');
    }

    const insertedByPos = new Map(insertedQuestions.map((iq) => [Number(iq.position), String(iq.id)]));
    const keyRowsToInsert = sourceQuestions.map((sq, idx) => {
      const pos = typeof sq.position === 'number' ? sq.position : idx;
      const newQId = insertedByPos.get(pos) || String(insertedQuestions[idx].id);
      const oldKey = keyByQuestionId.get(String(sq.id));
      return {
        quiz_id: newQuizId,
        question_id: newQId,
        correct_option: typeof oldKey?.correct_option === 'number' ? oldKey.correct_option : 0,
        explanation: String(oldKey?.explanation ?? ''),
      };
    });

    const { error: kInsertErr } = await admin
      .from('live_quiz_answer_keys')
      .insert(keyRowsToInsert);

    if (kInsertErr) {
      databaseError('rehost_copy_keys', kInsertErr, 'Answer keys could not be copied to the new session.');
    }

    const hosted = await hostQuiz(admin, userId, newQuizId);
    return {
      quiz: hosted.quiz,
      join_code: hosted.join_code,
      mode: 'new',
    };
  } catch (copyOrHostErr) {
    await admin.from('live_quiz_answer_keys').delete().eq('quiz_id', newQuizId);
    await admin.from('live_quiz_questions').delete().eq('quiz_id', newQuizId);
    await admin.from('live_quizzes').delete().eq('id', newQuizId);
    throw copyOrHostErr;
  }
}
async function getHostQuiz(admin: AdminClient, userId: string, quizId: string) {
  await autoStartDueQuizzes(admin);
  await loadQuizForAdmin(admin, userId, quizId);
  await finalizeExpiredAttempts(admin, quizId);
  const quiz = await loadQuizForAdmin(admin, userId, quizId);
  const rows = await loadArenaPages(
    (from, to) => admin.from('live_quiz_participants')
      .select('id, user_id, joined_at')
      .eq('quiz_id', quizId)
      .order('joined_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
    'load_host_quiz_participants',
    'Quiz participants could not be loaded.',
  );
  const attempts = rows.length
    ? await loadArenaPages(
      (from, to) => admin.from('live_quiz_attempts')
        .select('id, participant_id, status, deadline_at')
        .eq('quiz_id', quizId)
        .order('participant_id')
        .range(from, to),
      'load_host_attempts',
      'Student attempt progress could not be loaded.',
    )
    : [];
  const attemptIds = attempts.map((attempt) => attempt.id);
  const responseRows: Array<{ attempt_id: string; selected_option: number | null }> = [];
  for (let offset = 0; offset < attemptIds.length; offset += 100) {
    const ids = attemptIds.slice(offset, offset + 100);
    responseRows.push(...await loadArenaPages(
      (from, to) => admin.from('live_quiz_attempt_responses')
        .select('attempt_id, selected_option')
        .in('attempt_id', ids)
        .range(from, to),
      'load_host_attempt_responses',
      'Student answer progress could not be loaded.',
    ));
  }
  const attemptsByParticipant = new Map(attempts.map((attempt) => [attempt.participant_id, attempt]));
  const answeredByAttempt = new Map<string, number>();
  for (const response of responseRows) {
    if (Number.isInteger(response.selected_option)) {
      answeredByAttempt.set(response.attempt_id, (answeredByAttempt.get(response.attempt_id) || 0) + 1);
    }
  }
  const { count: activeAttemptCount, error: activeAttemptError } = await admin.from('live_quiz_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('quiz_id', quizId)
    .eq('status', 'in_progress');
  if (activeAttemptError) databaseError('count_active_attempts', activeAttemptError, 'Active attempts could not be counted.');
  const activeDeadlines = attempts
    .filter((attempt) => attempt.status === 'in_progress'
      && typeof attempt.deadline_at === 'string'
      && Date.parse(attempt.deadline_at) > Date.now())
    .map((attempt) => attempt.deadline_at as string)
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  const { data: latestTimeExtension, error: latestExtensionError } = await admin
    .from('live_quiz_time_extensions')
    .select('admin_id, previous_attempt_duration_minutes, new_attempt_duration_minutes, added_minutes, affected_attempt_count, created_at')
    .eq('quiz_id', quizId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestExtensionError) {
    databaseError('load_latest_quiz_time_extension', latestExtensionError, 'The latest quiz duration extension could not be loaded.');
  }
  const profilesById = new Map<string, { name: string | null; usn: string | null }>();
  const userIds = [...new Set(rows.map((participant) => participant.user_id))];
  for (let offset = 0; offset < userIds.length; offset += 1000) {
    let { data, error } = await admin.from('profiles')
      .select('id, name, usn')
      .in('id', userIds.slice(offset, offset + 1000));
    if (error && (error.code === '42703' || error.message.includes('usn'))) {
      const fallback = await admin.from('profiles')
        .select('id, name')
        .in('id', userIds.slice(offset, offset + 1000));
      data = (fallback.data || []).map((p) => ({ ...p, usn: null }));
      error = fallback.error;
    }
    if (error) databaseError('load_participant_profiles', error, 'Participant identities could not be verified.');
    for (const profile of data || []) profilesById.set(profile.id, { name: profile.name, usn: profile.usn });
  }

  return {
    quiz: {
      id: quiz.id,
      college_id: quiz.college_id,
      title: quiz.title,
      subject: quiz.subject,
      instructions: quiz.instructions,
      status: quiz.status,
      join_code: quiz.join_code,
      hosted_at: quiz.hosted_at,
      started_at: quiz.started_at,
      join_closed_at: quiz.join_closed_at,
      attempt_duration_minutes: quiz.attempt_duration_minutes,
      scheduled_start_at: quiz.scheduled_start_at,
      scheduled_end_at: quiz.scheduled_end_at,
      question_count: quiz.question_count,
      total_marks: quiz.total_marks,
      latest_time_extension: latestTimeExtension
        ? {
          admin_id: latestTimeExtension.admin_id,
          previous_attempt_duration_minutes: latestTimeExtension.previous_attempt_duration_minutes,
          new_attempt_duration_minutes: latestTimeExtension.new_attempt_duration_minutes,
          added_minutes: latestTimeExtension.added_minutes,
          affected_attempt_count: latestTimeExtension.affected_attempt_count,
          created_at: latestTimeExtension.created_at,
        }
        : null,
      start_mode: quiz.start_mode || 'manual',
      audience: audienceFromRow(quiz),
    },
    participants: rows.map((participant) => {
      const attempt = attemptsByParticipant.get(participant.id);
      return {
        id: participant.id,
        name: profilesById.get(participant.user_id)?.name || 'Student',
        usn: profilesById.get(participant.user_id)?.usn || 'USN unavailable',
        joined_at: participant.joined_at,
        attempt_status: attempt?.status || 'absent',
        answered_count: attempt ? answeredByAttempt.get(attempt.id) || 0 : 0,
        question_count: Number(quiz.question_count),
      };
    }),
    active_attempt_count: activeAttemptCount || 0,
    earliest_active_deadline_at: activeDeadlines[0] || null,
  };
}

async function startQuiz(admin: AdminClient, userId: string, quizId: string) {
  const quiz = await loadQuizForAdmin(admin, userId, quizId);

  if (quiz.status === 'archived' || quiz.archived_at) {
    throw new RequestError(404, 'This quiz has been archived and cannot be started.');
  }
  if (quiz.status === 'completed') {
    throw new RequestError(409, 'This quiz has already ended.');
  }
  if (quiz.status === 'cancelled') {
    throw new RequestError(409, 'This quiz has been cancelled.');
  }
  if (quiz.status === 'draft') {
    throw new RequestError(409, 'This quiz is still a draft. Please host the quiz before starting.');
  }
  if (quiz.status !== 'hosted' && quiz.status !== 'live') {
    throw new RequestError(409, 'Only a hosted quiz can be started.');
  }

  if (Date.parse(String(quiz.scheduled_end_at)) <= Date.now()) {
    throw new RequestError(409, 'The scheduled availability window for this quiz has already ended.');
  }

  if (quiz.status === 'live' && quiz.started_at) {
    return { quiz: { id: quiz.id, status: 'live', started_at: quiz.started_at } };
  }

  const { data, error } = await admin.rpc('start_live_quiz', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });

  if (error) {
    if (error.message.includes('schedule_ended')) {
      throw new RequestError(409, 'The scheduled availability window has ended.');
    }
    if (error.message.includes('quiz_not_hosted')) {
      const { data: refreshed } = await admin.from('live_quizzes')
        .select('id, status, started_at')
        .eq('id', quizId)
        .maybeSingle();
      if (refreshed?.status === 'live') {
        return { quiz: { id: refreshed.id, status: 'live', started_at: refreshed.started_at || new Date().toISOString() } };
      }
      throw new RequestError(409, 'The quiz is no longer waiting to start.');
    }
    if (error.message.includes('quiz_questions_incomplete')) {
      throw new RequestError(400, 'The quiz questions or answer keys are incomplete.');
    }
    databaseError('start_quiz', error, 'The quiz could not be started.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new RequestError(409, 'The quiz could not be started.');

  const actualStartedAt = (row.started_at as string) || new Date().toISOString();

  if (quiz.scheduled_start_at && Date.parse(String(quiz.scheduled_start_at)) > Date.parse(actualStartedAt)) {
    const { error: scheduleSyncError } = await admin.from('live_quizzes')
      .update({ scheduled_start_at: actualStartedAt })
      .eq('id', quizId);
    if (scheduleSyncError) {
      databaseError('sync_early_start_schedule', scheduleSyncError, 'The quiz start timestamp could not be updated.');
    }
  }

  return { quiz: { id: row.quiz_id, status: row.status, started_at: actualStartedAt } };
}

async function closeQuizJoins(admin: AdminClient, userId: string, quizId: string) {
  const { data, error } = await admin.rpc('close_live_quiz_joins', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('quiz_not_join_closable')) throw new RequestError(409, 'New participants can no longer be managed for this quiz.');
    if (error.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    databaseError('close_quiz_joins', error, 'The quiz could not be closed to new participants.');
  }
  const row = rpcRow(data);
  if (!row || typeof row.join_closed_at !== 'string') {
    throw new RequestError(409, 'The backend did not confirm that new participants were blocked.');
  }
  return { quiz: { id: quizId, join_closed_at: row.join_closed_at } };
}

async function endQuiz(admin: AdminClient, userId: string, quizId: string) {
  const { data, error } = await admin.rpc('end_live_quiz', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('quiz_not_endable')) throw new RequestError(409, 'Only a live quiz or a completed quiz with active attempts can be ended.');
    if (error.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    databaseError('end_quiz', error, 'The quiz could not be ended.');
  }
  const row = rpcRow(data);
  if (!row || row.status !== 'completed') throw new RequestError(409, 'The backend did not confirm that the quiz ended.');
  return { quiz: { id: quizId, status: row.status, ended_at: row.ended_at } };
}

async function closeQuiz(admin: AdminClient, userId: string, quizId: string) {
  const { data, error } = await admin.rpc('close_live_quiz', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('quiz_not_closable')) throw new RequestError(409, 'This quiz can no longer be closed.');
    if (error.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    databaseError('close_quiz', error, 'The quiz could not be closed.');
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new RequestError(409, 'The quiz could not be closed.');
  return { quiz: { id: row.quiz_id, status: row.status } };
}

async function cancelQuiz(admin: AdminClient, userId: string, quizId: string) {
  const { data, error } = await admin.rpc('cancel_live_quiz', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('quiz_not_cancellable')) throw new RequestError(409, 'This quiz can no longer be cancelled.');
    if (error.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    databaseError('cancel_quiz', error, 'The quiz could not be cancelled.');
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new RequestError(409, 'The quiz could not be cancelled.');
  return { quiz: { id: row.quiz_id, status: row.status, cancelled_at: new Date().toISOString() } };
}

async function extendQuizTime(
  admin: AdminClient,
  userId: string,
  rawBody: unknown,
): Promise<ExtendQuizTimeResult> {
  const parsed = parseExtendQuizTimeInput(rawBody);
  if (!parsed.ok) {
    throw new RequestError(400, parsed.error);
  }
  const { quiz_id: quizId, extension_minutes: addedMinutes, request_token: requestToken } = parsed.value;
  const quiz = await loadQuizForAdmin(admin, userId, quizId);

  if (quiz.status === 'archived' || quiz.archived_at) {
    throw new RequestError(409, 'This quiz has been archived and cannot be extended.');
  }
  if (quiz.status === 'cancelled') {
    throw new RequestError(409, 'This quiz has been cancelled.');
  }
  if (quiz.status !== 'live' && quiz.status !== 'completed') {
    throw new RequestError(409, 'Only active live quizzes can have their time extended.');
  }

  const { data, error } = await admin.rpc('extend_live_quiz_time', {
    p_quiz_id: quizId,
    p_admin_id: userId,
    p_added_minutes: addedMinutes,
    p_request_token: requestToken || null,
  });
  if (error) {
    if (error.message.includes('quiz_archived')) throw new RequestError(409, 'This quiz has been archived and cannot be extended.');
    if (error.message.includes('quiz_already_ended') || error.message.includes('quiz_deadline_passed') || error.message.includes('QUIZ_DEADLINE_PASSED')) {
      throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
    }
    if (error.message.includes('quiz_not_active')) throw new RequestError(409, 'Only active live quizzes can have their time extended.');
    if (error.message.includes('admin_not_authorized')) throw new RequestError(403, 'You are not authorized to extend time for this quiz.');
    if (error.message.includes('invalid_extension_minutes')) throw new RequestError(400, 'Extension minutes must be between 1 and 120.');
    if (error.message.includes('invalid_extension_duration')) throw new RequestError(400, 'The extension would exceed the 300-minute maximum quiz duration.');
    databaseError('extend_live_quiz_time', error, 'The active quiz duration could not be extended.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new RequestError(500, 'The duration extension returned no result.');

  return {
    success: true,
    quiz_id: row.quiz_id,
    previous_attempt_duration_minutes: row.previous_attempt_duration_minutes === null
      ? null
      : Number(row.previous_attempt_duration_minutes),
    new_attempt_duration_minutes: Number(row.new_attempt_duration_minutes),
    added_minutes: Number(row.added_minutes),
    affected_attempt_count: Number(row.affected_attempt_count),
    created_at: row.created_at,
    is_idempotent_duplicate: Boolean(row.is_idempotent_duplicate),
    message: `Quiz duration successfully extended by ${row.added_minutes} minutes.`,
  };
}

async function getStudentProfile(admin: AdminClient, userId: string): Promise<StudentProfileRow | null> {
  let { data, error } = await admin.from('profiles')
    .select('id, name, college_id, college_name, usn, department, year_of_study, branch, division, semester, academic_verified')
    .eq('id', userId)
    .maybeSingle();
  if (error && (error.code === '42703' || error.message.includes('academic_verified') || error.message.includes('usn'))) {
    const fallback = await admin.from('profiles')
      .select('id, name, college_name, year_of_study, semester')
      .eq('id', userId)
      .maybeSingle();
    data = fallback.data as StudentProfileRow | null;
    error = fallback.error;
  }
  if (error) databaseError('load_student_profile', error, 'Your academic profile could not be verified.');
  const profile = data as StudentProfileRow | null;
  if (profile) {
    if (!profile.college_id && profile.college_name) {
      const resolvedId = await resolveCollegeIdByName(admin, profile.college_name);
      if (resolvedId) profile.college_id = resolvedId;
    }
    if (!profile.usn || !profile.department || !profile.division || !profile.college_id || profile.academic_verified === undefined) {
      try {
        const { data: req } = await admin.from('live_quiz_student_requests')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (req) {
          if (!profile.college_id && req.college_id) profile.college_id = req.college_id;
          if (!profile.usn && req.usn) profile.usn = req.usn;
          if (!profile.department && req.department) profile.department = req.department;
          if (!profile.year_of_study && req.year_of_study) profile.year_of_study = req.year_of_study;
          if (!profile.branch && req.branch) profile.branch = req.branch;
          if (!profile.division && req.division) profile.division = req.division;
          if (!profile.semester && req.semester) profile.semester = req.semester;
          profile.academic_verified = req.status === 'approved';
        }
      } catch {
        // ignore
      }
    }
    if (!profile.department && profile.branch) {
      profile.department = profile.branch;
    }
    if (!profile.branch && profile.department) {
      profile.branch = profile.department;
    }
  }
  return profile;
}

async function listAvailableQuizzes(admin: AdminClient, userId: string) {
  await autoStartDueQuizzes(admin);
  const profile = await getStudentProfile(admin, userId);
  const profileReady = isCompleteArenaProfile(profile);

  const quizColumns = 'id, college_id, title, description, subject, instructions, attempt_duration_minutes, question_count, status, scheduled_start_at, scheduled_end_at, hosted_at, audience_colleges, audience_departments, audience_years, audience_branches, audience_divisions, audience_semesters, start_mode';
  const joinedParticipants = await loadArenaPages(
    (from, to) => admin.from('live_quiz_participants')
      .select('quiz_id')
      .eq('user_id', userId)
      .order('quiz_id')
      .range(from, to),
    'load_student_joined_quizzes',
    'Your existing quiz participation could not be loaded.',
  );
  const joinedIds = [...new Set(joinedParticipants.map((participant) => participant.quiz_id))];
  if (!profileReady && !joinedIds.length) {
    return {
      profile_ready: false,
      academic_verified: profile?.academic_verified === true,
      quizzes: [],
    };
  }

  const joinedQuizzes: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < joinedIds.length; offset += 100) {
    joinedQuizzes.push(...await loadArenaPages(
      (from, to) => admin.from('live_quizzes')
        .select(quizColumns)
        .in('id', joinedIds.slice(offset, offset + 100))
        .neq('status', 'draft')
        .neq('status', 'archived')
        .is('archived_at', null)
        .order('hosted_at', { ascending: false })
        .range(from, to),
      'load_student_joined_quiz_details',
      'Your existing quiz details could not be loaded.',
    ));
  }
  const joinableQuizzes = profileReady
    ? await loadArenaPages(
      (from, to) => admin.from('live_quizzes')
        .select(quizColumns)
        .in('status', ['hosted', 'live'])
        .is('join_closed_at', null)
        .is('archived_at', null)
        .gt('scheduled_end_at', new Date().toISOString())
        .order('hosted_at', { ascending: false })
        .range(from, to),
      'list_available_quizzes',
      'Available quizzes could not be loaded.',
    )
    : [];

  const joinedIdsSet = new Set(joinedIds);
  const quizzesById = new Map<string, Record<string, unknown>>();
  for (const quiz of joinedQuizzes) {
    if (typeof quiz.id === 'string') quizzesById.set(quiz.id, quiz);
  }
  const now = Date.now();
  for (const quiz of joinableQuizzes) {
    if (
      typeof quiz.id === 'string' &&
      Date.parse(String(quiz.scheduled_end_at)) > now &&
      profileReady &&
      profile &&
      normalizeLiveQuizValue(profile.college_id) === normalizeLiveQuizValue(String(quiz.college_id || '')) &&
      matchesLiveQuizAudience(profile, String(quiz.college_id || ''), audienceFromRow(quiz))
    ) {
      quizzesById.set(quiz.id, quiz);
    }
  }

  return {
    profile_ready: profileReady,
    academic_verified: profile?.academic_verified === true,
    quizzes: [...quizzesById.values()]
      .filter((quiz) => typeof quiz.id === 'string')
      .map((quiz) => ({
        id: String(quiz.id),
        title: String(quiz.title),
        description: String(quiz.description || ''),
        subject: String(quiz.subject),
        instructions: String(quiz.instructions || ''),
        attempt_duration_minutes: Number(quiz.attempt_duration_minutes),
        question_count: Number(quiz.question_count),
        status: quiz.status,
        scheduled_start_at: String(quiz.scheduled_start_at),
        scheduled_end_at: String(quiz.scheduled_end_at),
        audience: audienceFromRow(quiz),
        already_joined: joinedIdsSet.has(String(quiz.id)),
      })),
  };
}

async function joinQuiz(admin: AdminClient, userId: string, rawCode: unknown, rawUsn: unknown, requestId?: string) {
  await autoStartDueQuizzes(admin);

  const rateLimitStatus = globalStudentJoinRateLimiter.check(userId);
  if (!rateLimitStatus.allowed) {
    throw new RequestError(429, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.rateLimited);
  }

  const parsedCode = validateLiveQuizCodeInput(rawCode);
  if (!parsedCode.ok) {
    globalStudentJoinRateLimiter.recordFailure(userId);
    throw new RequestError(400, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
  }
  const joinCode = parsedCode.value;

  const profile = await getStudentProfile(admin, userId);
  if (!profile || !profile.usn?.trim()) {
    throw new RequestError(403, 'Your academic profile is incomplete. An assigned USN is required to join quizzes.');
  }
  if (profile.academic_verified !== true) {
    throw new RequestError(403, 'Your academic profile verification is pending approval from your college administrator. Once approved, you will be able to join live quizzes.');
  }

  const effectiveUsn = typeof rawUsn === 'string' && rawUsn.trim()
    ? rawUsn.trim()
    : profile.usn.trim();

  if (!isLiveQuizUsnMatch(profile.usn, effectiveUsn)) {
    throw new RequestError(403, 'The entered USN does not match your trusted student profile.');
  }

  const { data: activeQuiz, error: activeQuizError } = await admin.from('live_quizzes')
    .select('id, college_id, status, scheduled_start_at, scheduled_end_at, join_closed_at, archived_at, audience_colleges, audience_departments, audience_years, audience_branches, audience_divisions, audience_semesters')
    .eq('join_code', joinCode)
    .maybeSingle();

  if (activeQuizError) databaseError('find_quiz_by_join_code', activeQuizError, 'The quiz code could not be verified.', requestId);
  if (!activeQuiz || activeQuiz.status === 'archived' || activeQuiz.archived_at) {
    globalStudentJoinRateLimiter.recordFailure(userId);
    throw new RequestError(404, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
  }

  const nowMs = Date.now();
  const quizEndMs = activeQuiz.scheduled_end_at ? Date.parse(activeQuiz.scheduled_end_at) : NaN;
  if (
    !['hosted', 'live'].includes(activeQuiz.status) ||
    activeQuiz.join_closed_at !== null ||
    (Number.isFinite(quizEndMs) && quizEndMs <= nowMs)
  ) {
    throw new RequestError(400, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.quizUnavailable);
  }

  if (normalizeLiveQuizValue(profile.college_id) !== normalizeLiveQuizValue(activeQuiz.college_id)) {
    throw new RequestError(403, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
  }

  if (!matchesLiveQuizAudience(profile, activeQuiz.college_id, audienceFromRow(activeQuiz))) {
    throw new RequestError(403, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
  }

  const { data: existingParticipant, error: existingParticipantError } = await admin.from('live_quiz_participants')
    .select('id')
    .eq('quiz_id', activeQuiz.id)
    .eq('user_id', userId)
    .maybeSingle();
  if (existingParticipantError) databaseError('verify_existing_quiz_join', existingParticipantError, 'Your existing quiz participation could not be verified.', requestId);

  if (existingParticipant) {
    const { data: latestAttempt } = await admin.from('live_quiz_attempts')
      .select('id, status, submitted_at')
      .eq('participant_id', existingParticipant.id)
      .order('attempt_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestAttempt && (latestAttempt.status === 'submitted' || latestAttempt.status === 'completed' || latestAttempt.status === 'timed_out')) {
      const attemptPolicyRow = await selectSingleAttemptWithPolicyFields(
        admin,
        latestAttempt.id,
        'id, status, submission_reason',
      );
      const { policy, isQuizOver } = await buildAttemptIncidentPolicy(
        admin,
        attemptPolicyRow || latestAttempt,
        activeQuiz,
        nowMs,
      );

      if (!policy.reopen_available || isQuizOver) {
        throw new RequestError(409, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.alreadySubmitted);
      }
    }

    globalStudentJoinRateLimiter.reset(userId);
    return { quiz_id: activeQuiz.id, already_joined: true };
  }

  const { data, error } = await admin.rpc('join_live_quiz_session', {
    p_user_id: userId,
    p_join_code: joinCode,
    p_entered_usn: effectiveUsn,
  });

  if (error) {
    if (error.message.includes('quiz_archived')) {
      globalStudentJoinRateLimiter.recordFailure(userId);
      throw new RequestError(404, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.invalidCode);
    }
    if (error.message.includes('quiz_not_available')) {
      throw new RequestError(400, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.quizUnavailable);
    }
    if (error.message.includes('profile_pending_verification')) {
      throw new RequestError(403, 'Your academic profile verification is pending approval from your college administrator. Once approved, you will be able to join live quizzes.');
    }
    if (error.message.includes('audience_ineligible') || error.message.includes('profile_incomplete_or_ineligible')) {
      throw new RequestError(403, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.outsideAudience);
    }
    if (error.message.includes('usn_not_verified')) {
      throw new RequestError(403, 'The entered USN does not match your trusted student profile.');
    }
    if (error.message.includes('invalid_join_request')) {
      throw new RequestError(400, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.missingCode);
    }
    if (error.code === '23505' || error.message.includes('usn_already_registered')) {
      throw new RequestError(409, 'This USN is already registered for the quiz under another account.');
    }
    databaseError('join_quiz', error, 'The quiz join could not be confirmed.', requestId);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.quiz_id !== 'string' || typeof row.participant_id !== 'string') {
    throw new RequestError(500, 'The backend did not confirm the quiz join.');
  }
  globalStudentJoinRateLimiter.reset(userId);
  return { quiz_id: row.quiz_id, already_joined: row.already_joined === true };
}

async function joinAvailableQuiz(admin: AdminClient, userId: string, _rawQuizId: unknown, rawUsn: unknown, rawCode?: unknown, requestId?: string) {
  if (!rawCode || typeof rawCode !== 'string' || !rawCode.trim()) {
    throw new RequestError(400, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.codeRequiredToJoin);
  }
  return joinQuiz(admin, userId, rawCode, rawUsn, requestId);
}

async function getWaitingRoom(admin: AdminClient, userId: string, quizId: string) {
  const { data: participant, error: participantError } = await admin.from('live_quiz_participants')
    .select('id')
    .eq('quiz_id', quizId)
    .eq('user_id', userId)
    .maybeSingle();
  if (participantError) databaseError('verify_waiting_room_membership', participantError, 'Your quiz participation could not be verified.');
  if (!participant) throw new RequestError(403, 'You have not joined this quiz.');
  await autoStartDueQuizzes(admin);
  await finalizeExpiredAttempts(admin, quizId);

  const { data: quiz, error } = await admin.from('live_quizzes')
    .select('id, title, subject, instructions, attempt_duration_minutes, question_count, status, started_at, scheduled_start_at, scheduled_end_at, start_mode, archived_at, fullscreen_reason_deadline_seconds')
    .eq('id', quizId)
    .maybeSingle();
  if (error) databaseError('load_waiting_room', error, 'The quiz waiting room could not be loaded.');
  if (!quiz || quiz.status === 'archived' || quiz.archived_at) throw new RequestError(404, 'This quiz has been archived and is not available.');

  const waitingBaseCols = 'id, attempt_number, status, deadline_at, submitted_at, started_at, submission_reason';
  let latestAttempt: Record<string, any> | null = null;
  {
    const { data: attData, error: attemptError } = await admin.from('live_quiz_attempts')
      .select(`${waitingBaseCols}, ${ONE_TIME_ATTEMPT_COLUMNS}`)
      .eq('participant_id', participant.id)
      .order('attempt_number', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!attemptError) {
      latestAttempt = attData as Record<string, any> | null;
    } else if (isMissingColumnError(attemptError)) {
      const fallback = await admin.from('live_quiz_attempts')
        .select(waitingBaseCols)
        .eq('participant_id', participant.id)
        .order('attempt_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (fallback.error) databaseError('load_waiting_room_attempt', fallback.error, 'Your saved attempt could not be loaded.');
      latestAttempt = fallback.data as Record<string, any> | null;
    } else {
      databaseError('load_waiting_room_attempt', attemptError, 'Your saved attempt could not be loaded.');
    }
  }

  let waitingData: Awaited<ReturnType<typeof buildAttemptIncidentPolicy>> | null = null;
  if (latestAttempt) {
    waitingData = await buildAttemptIncidentPolicy(admin, latestAttempt, quiz);
  }
  const waitingPolicy = waitingData?.policy;
  const latestInc = waitingData?.latestIncident;

  return {
    quiz: {
      ...quiz,
      fullscreen_reason_deadline_seconds: quiz.fullscreen_reason_deadline_seconds ?? 300,
      server_now: new Date().toISOString(),
    },
    attempt: latestAttempt && waitingPolicy
      ? {
          id: latestAttempt.id,
          attempt_number: latestAttempt.attempt_number,
          status: latestAttempt.status,
          attempts_used: latestAttempt.attempt_number,
          submission_reason: latestAttempt.submission_reason || null,
          reopen_available: false,
          reopen_requested: waitingPolicy.reopen_requested,
          reopen_status: waitingPolicy.reopen_status,
          reopen_student_reason: latestInc?.student_reason || (waitingData?.perm?.student_reason as string) || null,
          reopen_remaining_seconds: waitingData?.remainingSeconds || 0,
          reopen_admin_reason: latestInc?.admin_decision_reason || (waitingData?.perm?.admin_reason as string) || null,
          fullscreen_exit_count: waitingPolicy.fullscreen_exit_count,
          fullscreen_reason_submitted: waitingPolicy.fullscreen_reason_submitted,
          reopen_count: waitingPolicy.reopen_count,
          permanently_submitted: waitingPolicy.permanently_submitted,
          reopen_opportunity_used: waitingPolicy.reopen_opportunity_used,
          can_submit_reopen_reason: waitingPolicy.can_submit_reopen_reason,
          incident_id: waitingPolicy.incident_id,
          incident_number: waitingPolicy.incident_number,
          incident_status: waitingPolicy.incident_status,
          fullscreen_exited_at: waitingPolicy.fullscreen_exited_at,
          reason_deadline_at: waitingPolicy.reason_deadline_at,
          reason_submitted_at: waitingPolicy.reason_submitted_at,
          elapsed_seconds: waitingPolicy.elapsed_seconds,
          elapsed_duration_label: waitingPolicy.elapsed_duration_label,
          submitted_within_deadline: waitingPolicy.submitted_within_deadline,
          deduction_marks: waitingPolicy.deduction_marks,
          notification_message: waitingPolicy.notification_message,
        }
      : null,
  };
}

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function rpcRow(value: unknown): Record<string, unknown> | null {
  return record(Array.isArray(value) ? value[0] : value);
}

function requestAttemptId(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new RequestError(400, 'A valid quiz attempt ID is required.');
  }
  return value;
}

async function finalizeExpiredAttempts(admin: AdminClient, quizId: string): Promise<void> {
  const { error } = await admin.rpc('finalize_expired_live_quiz_attempts', { p_quiz_id: quizId });
  if (error) databaseError('finalize_expired_attempts', error, 'Expired quiz attempts could not be finalized.');
}

async function loadAttemptPayload(
  admin: AdminClient,
  userId: string,
  attemptId: string,
) {
  const attempt = await selectSingleAttemptWithPolicyFields(
    admin,
    attemptId,
    'id, quiz_id, participant_id, attempt_number, status, question_order, option_order, started_at, deadline_at, submitted_at, submission_reason, score, original_score, penalty_marks',
    'load_quiz_attempt',
    'The quiz attempt could not be loaded.',
  );
  if (!attempt) throw new RequestError(404, 'The quiz attempt was not found.');

  const { data: participant, error: participantError } = await admin.from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .eq('quiz_id', attempt.quiz_id)
    .maybeSingle();
  if (participantError) databaseError('verify_attempt_owner', participantError, 'Quiz attempt ownership could not be verified.');
  if (!participant || participant.user_id !== userId) {
    throw new RequestError(403, 'You are not authorized to access this quiz attempt.');
  }

  const { data: quiz, error: quizError } = await admin.from('live_quizzes')
    .select('id, title, subject, status, question_count, attempt_duration_minutes, scheduled_start_at, scheduled_end_at, archived_at, result_release, results_released_at, answer_feedback_release, fullscreen_reason_deadline_seconds')
    .eq('id', attempt.quiz_id)
    .maybeSingle();
  if (quizError) databaseError('load_attempt_quiz', quizError, 'Quiz details could not be loaded.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');

  const questionOrder = Array.isArray(attempt.question_order)
    ? attempt.question_order.filter((id): id is string => typeof id === 'string')
    : [];
  if (
    questionOrder.length === 0 ||
    new Set(questionOrder).size !== questionOrder.length ||
    (typeof quiz.question_count === 'number' && quiz.question_count > 0 && questionOrder.length !== quiz.question_count)
  ) {
    throw new RequestError(500, 'The saved question order is invalid.');
  }

  const { data: questionRows, error: questionsError } = await admin.from('live_quiz_questions')
    .select('id, question_text, options, question_image_path')
    .eq('quiz_id', attempt.quiz_id)
    .in('id', questionOrder);
  if (questionsError) databaseError('load_attempt_questions', questionsError, 'Quiz questions could not be loaded.');
  const questionsById = new Map((questionRows || []).map((question) => [question.id, question]));
  const optionOrder = record(attempt.option_order) || {};
  const questions = await Promise.all(questionOrder.map(async (questionId, position) => {
    const question = questionsById.get(questionId);
    const optionIndexes = optionOrder[questionId];
    if (
      !question ||
      !Array.isArray(question.options) ||
      question.options.length !== 4 ||
      !Array.isArray(optionIndexes) ||
      optionIndexes.length !== 4 ||
      new Set(optionIndexes).size !== 4 ||
      optionIndexes.some((index) => !Number.isInteger(index) || index < 0 || index > 3)
    ) {
      throw new RequestError(500, 'A saved question or option order is invalid.');
    }

    let imageUrl: string | null = null;
    if (typeof question.question_image_path === 'string' && question.question_image_path) {
      const { data, error } = await admin.storage.from('live-quiz-images')
        .createSignedUrl(question.question_image_path, 6 * 60 * 60);
      if (error || !data?.signedUrl) {
        console.error(JSON.stringify({
          event: 'live_quiz_arena_database_failure',
          operation: 'sign_attempt_question_image',
          error_code: error?.name || 'storage_error',
        }));
        throw new RequestError(500, 'A quiz question image could not be loaded.');
      }
      imageUrl = data.signedUrl;
    }

    return {
      id: question.id,
      question_text: question.question_text,
      options: optionIndexes.map((index) => question.options[index]),
      question_image_url: imageUrl,
      position,
    };
  }));

  const { data: savedResponses, error: responsesError } = await admin.from('live_quiz_attempt_responses')
    .select('question_id, selected_option, is_correct, marks_awarded, evaluated_at')
    .eq('attempt_id', attempt.id)
    .eq('quiz_id', attempt.quiz_id);
  if (responsesError) databaseError('load_attempt_responses', responsesError, 'Saved quiz answers could not be loaded.');

  const answers: Record<string, number> = {};
  const evaluatedQuestionIds: string[] = [];
  for (const saved of savedResponses || []) {
    if (Number.isInteger(saved.selected_option)) {
      const optionIndexes = Array.isArray(optionOrder[saved.question_id]) ? optionOrder[saved.question_id] : [0, 1, 2, 3];
      const displayIndex = optionIndexes.indexOf(saved.selected_option);
      answers[saved.question_id] = displayIndex !== -1 ? displayIndex : saved.selected_option;
    }
    if (saved.evaluated_at !== null || saved.is_correct !== null) {
      evaluatedQuestionIds.push(saved.question_id);
    }
  }

  if (
    !['immediate', 'after_attempt'].includes(quiz.answer_feedback_release) ||
    !['after_submission', 'after_quiz', 'manual'].includes(quiz.result_release)
  ) {
    throw new RequestError(500, 'The question feedback policy could not be verified.');
  }

  let resultsReleased = false;
  if (quiz.answer_feedback_release === 'after_attempt' && attempt.status !== 'in_progress') {
    const { data: resultRow, error: resultError } = await admin.from('live_quiz_results')
      .select('id')
      .eq('attempt_id', attempt.id)
      .maybeSingle();
    if (resultError) databaseError('load_attempt_result_release', resultError, 'Attempt result release could not be verified.');

    let activeAttemptCount = 0;
    if (quiz.result_release === 'after_quiz') {
      const { count, error: activeAttemptsError } = await admin.from('live_quiz_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('quiz_id', attempt.quiz_id)
        .eq('status', 'in_progress');
      if (activeAttemptsError) databaseError('count_active_attempts_for_feedback', activeAttemptsError, 'Attempt result release could not be verified.');
      activeAttemptCount = count || 0;
    }

    resultsReleased = isLiveQuizResultReleased({
      policy: quiz.result_release,
      quizStatus: quiz.status,
      activeAttempts: activeAttemptCount,
      releasedAt: quiz.results_released_at,
      hasResult: Boolean(resultRow),
    });
  }

  const revealQuestionFeedback = canRevealLiveQuizQuestionFeedback({
    policy: quiz.answer_feedback_release,
    attemptStatus: attempt.status,
    resultsReleased,
  });
  const evaluations: Record<string, any> = {};
  if (revealQuestionFeedback && evaluatedQuestionIds.length > 0) {
    const { data: answerKeys, error: keysError } = await admin.from('live_quiz_answer_keys')
      .select('question_id, correct_option, explanation')
      .eq('quiz_id', attempt.quiz_id)
      .in('question_id', evaluatedQuestionIds);
    if (keysError) databaseError('load_attempt_answer_keys', keysError, 'Question feedback could not be loaded.');
    const keysById = new Map((answerKeys || []).map((k) => [k.question_id, k]));
    for (const saved of savedResponses || []) {
      const key = keysById.get(saved.question_id);
      if (!key) continue;
      const optionIndexes = Array.isArray(optionOrder[saved.question_id]) ? optionOrder[saved.question_id] : [0, 1, 2, 3];
      const displayCorrect = optionIndexes.indexOf(key.correct_option);
      const displaySelected = optionIndexes.indexOf(saved.selected_option);
      const qObj = questionsById.get(saved.question_id);
      evaluations[saved.question_id] = {
        question_id: saved.question_id,
        selected_option: displaySelected !== -1 ? displaySelected : saved.selected_option,
        is_correct: Boolean(saved.is_correct),
        correct_option: displayCorrect !== -1 ? displayCorrect : key.correct_option,
        correct_answer: Array.isArray(qObj?.options) ? qObj.options[key.correct_option] || '' : '',
        explanation: key.explanation || '',
        marks_awarded: Number(saved.marks_awarded) || 0,
        submitted_at: saved.evaluated_at || new Date().toISOString(),
      };
    }
  }

  const nowMs = Date.now();
  const incidentData = await buildAttemptIncidentPolicy(admin, attempt, quiz, nowMs);
  const policy = incidentData.policy;
  const remainingSecs = incidentData.remainingSeconds;
  const latestInc = incidentData.latestIncident;

  return {
    quiz: {
      id: quiz.id,
      title: quiz.title,
      subject: quiz.subject,
      status: quiz.status,
      scheduled_start_at: quiz.scheduled_start_at,
      scheduled_end_at: quiz.scheduled_end_at,
      fullscreen_reason_deadline_seconds: quiz.fullscreen_reason_deadline_seconds ?? 300,
      answer_feedback_release: quiz.answer_feedback_release,
    },
    attempt: {
      id: attempt.id,
      attempt_number: attempt.attempt_number,
      status: attempt.status,
      started_at: attempt.started_at,
      deadline_at: attempt.deadline_at,
      submitted_at: attempt.submitted_at || null,
      submission_reason: attempt.submission_reason || null,
      attempts_used: attempt.attempt_number,
      reopen_available: false,
      reopen_requested: policy.reopen_requested,
      reopen_status: policy.reopen_status,
      reopen_student_reason: latestInc?.student_reason || (incidentData.perm?.student_reason as string) || null,
      reopen_admin_reason: latestInc?.admin_decision_reason || (incidentData.perm?.admin_reason as string) || null,
      reopen_remaining_seconds: remainingSecs,
      fullscreen_exit_count: policy.fullscreen_exit_count,
      fullscreen_reason_submitted: policy.fullscreen_reason_submitted,
      reopen_count: policy.reopen_count,
      permanently_submitted: policy.permanently_submitted,
      reopen_opportunity_used: policy.reopen_opportunity_used,
      can_submit_reopen_reason: policy.can_submit_reopen_reason,
      incident_id: policy.incident_id,
      incident_number: policy.incident_number,
      incident_status: policy.incident_status,
      fullscreen_exited_at: policy.fullscreen_exited_at,
      reason_deadline_at: policy.reason_deadline_at,
      reason_submitted_at: policy.reason_submitted_at,
      elapsed_seconds: policy.elapsed_seconds,
      elapsed_duration_label: policy.elapsed_duration_label,
      submitted_within_deadline: policy.submitted_within_deadline,
      deduction_marks: policy.deduction_marks,
      notification_message: policy.notification_message,
      original_score: revealQuestionFeedback && attempt.original_score !== undefined && attempt.original_score !== null
        ? Number(attempt.original_score)
        : null,
      penalty_marks: revealQuestionFeedback && attempt.penalty_marks !== undefined && attempt.penalty_marks !== null
        ? Number(attempt.penalty_marks)
        : 0,
      final_score: revealQuestionFeedback ? nullableNumber(attempt.score) : null,
    },
    questions,
    answers,
    submitted_question_ids: evaluatedQuestionIds,
    evaluations,
    server_now: new Date().toISOString(),
  };
}

async function beginAttempt(admin: AdminClient, userId: string, rawQuizId: unknown, requestId?: string) {
  if (typeof rawQuizId !== 'string' || !uuidPattern.test(rawQuizId)) {
    throw new RequestError(400, 'A valid quiz ID is required.');
  }
  await autoStartDueQuizzes(admin);
  let { data, error } = await admin.rpc('start_live_quiz_attempt', {
    p_quiz_id: rawQuizId,
    p_user_id: userId,
  });

  if (error && (error.message.includes('schedule_not_started') || error.message.includes('quiz_not_live'))) {
    const { data: currentQuiz } = await admin.from('live_quizzes')
      .select('status, started_at, scheduled_start_at, scheduled_end_at')
      .eq('id', rawQuizId)
      .maybeSingle();
    if (currentQuiz) {
      const nowIso = new Date().toISOString();
      if (currentQuiz.status === 'live') {
        const liveStart = currentQuiz.started_at || nowIso;
        await admin.from('live_quizzes')
          .update({ scheduled_start_at: liveStart })
          .eq('id', rawQuizId);
        const retry = await admin.rpc('start_live_quiz_attempt', {
          p_quiz_id: rawQuizId,
          p_user_id: userId,
        });
        data = retry.data;
        error = retry.error;
      } else if (
        currentQuiz.status === 'hosted' &&
        currentQuiz.scheduled_start_at &&
        currentQuiz.scheduled_start_at <= nowIso &&
        currentQuiz.scheduled_end_at > nowIso
      ) {
        await admin.from('live_quizzes')
          .update({
            status: 'live',
            started_at: currentQuiz.started_at || nowIso,
            updated_at: nowIso,
          })
          .eq('id', rawQuizId)
          .eq('status', 'hosted');
        const retry = await admin.rpc('start_live_quiz_attempt', {
          p_quiz_id: rawQuizId,
          p_user_id: userId,
        });
        data = retry.data;
        error = retry.error;
      }
    }
  }

  if (error) {
    if (error.message.includes('quiz_archived')) throw new RequestError(404, 'This quiz has been archived and is not available.');
    if (error.message.includes('participant_not_registered')) throw new RequestError(403, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.codeRequiredToBegin);
    if (error.message.includes('schedule_not_started')) throw new RequestError(409, 'This quiz has not started yet. Attempts can only begin during the scheduled start window.');
    if (error.message.includes('schedule_ended')) throw new RequestError(409, 'The scheduled availability window for this quiz has ended.');
    if (error.message.includes('attempt_unavailable')) throw new RequestError(409, 'Attempts can only start during the scheduled availability window.');
    if (error.message.includes('attempt_limit_reached') || error.message.includes('attempt_already_submitted')) throw new RequestError(409, LIVE_QUIZ_MANDATORY_CODE_ERROR_MESSAGES.alreadySubmitted);
    if (error.message.includes('quiz_not_live')) throw new RequestError(409, 'The admin has not opened this quiz.');
    if (error.message.includes('no_questions_available')) throw new RequestError(409, 'No questions are available for this quiz yet.');
    if (error.message.includes('quiz_not_found')) throw new RequestError(404, 'The requested quiz was not found.');
    if (error.message.includes('invalid_attempt_request')) throw new RequestError(400, 'Invalid quiz attempt request.');

    const { data: participant } = await admin.from('live_quiz_participants')
      .select('id')
      .eq('quiz_id', rawQuizId)
      .eq('user_id', userId)
      .maybeSingle();

    if (participant?.id) {
      const { data: existingAttempt } = await admin.from('live_quiz_attempts')
        .select('id')
        .eq('participant_id', participant.id)
        .eq('status', 'in_progress')
        .maybeSingle();

      if (existingAttempt?.id) {
        return loadAttemptPayload(admin, userId, existingAttempt.id);
      }
    }

    databaseError('begin_attempt', error, 'A quiz attempt could not be started.', requestId);
  }
  const row = rpcRow(data);
  if (!row || typeof row.attempt_id !== 'string') {
    throw new RequestError(500, 'The server did not confirm the quiz attempt.');
  }
  return loadAttemptPayload(admin, userId, row.attempt_id);
}

async function getAttempt(admin: AdminClient, userId: string, rawQuizId: unknown) {
  if (typeof rawQuizId !== 'string' || !uuidPattern.test(rawQuizId)) {
    throw new RequestError(400, 'A valid quiz ID is required.');
  }
  const { data: participant, error: participantError } = await admin.from('live_quiz_participants')
    .select('id')
    .eq('quiz_id', rawQuizId)
    .eq('user_id', userId)
    .maybeSingle();
  if (participantError) databaseError('load_attempt_participant', participantError, 'Quiz participation could not be verified.');
  if (!participant) throw new RequestError(403, 'Join this quiz before opening an attempt.');
  await finalizeExpiredAttempts(admin, rawQuizId);

  const { data: attempt, error } = await admin.from('live_quiz_attempts')
    .select('id')
    .eq('participant_id', participant.id)
    .order('attempt_number', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) databaseError('load_latest_attempt', error, 'The quiz attempt could not be loaded.');
  if (!attempt) throw new RequestError(404, 'No attempt has been started for this quiz.');
  return loadAttemptPayload(admin, userId, attempt.id);
}

async function saveAttemptResponse(
  admin: AdminClient,
  userId: string,
  rawAttemptId: unknown,
  rawQuestionId: unknown,
  rawSelectedOption: unknown,
) {
  const attemptId = requestAttemptId(rawAttemptId);
  if (typeof rawQuestionId !== 'string' || !uuidPattern.test(rawQuestionId)) {
    throw new RequestError(400, 'A valid question ID is required.');
  }
  if (rawSelectedOption !== null &&
      (typeof rawSelectedOption !== 'number' || !Number.isInteger(rawSelectedOption) || rawSelectedOption < 0 || rawSelectedOption > 3)) {
    throw new RequestError(400, 'Select one of the available answer options.');
  }

  let effectiveOption: number | null = null;
  if (rawSelectedOption !== null) {
    const { data: attemptRow, error: attemptOrderError } = await admin.from('live_quiz_attempts')
      .select('option_order')
      .eq('id', attemptId)
      .maybeSingle();
    if (attemptOrderError) databaseError('load_attempt_option_order', attemptOrderError, 'The quiz attempt options could not be verified.');
    const optionOrder = record(attemptRow?.option_order) || {};
    const optionIndexes = Array.isArray(optionOrder[rawQuestionId]) ? optionOrder[rawQuestionId] : [0, 1, 2, 3];
    effectiveOption = typeof optionIndexes[rawSelectedOption] === 'number' ? optionIndexes[rawSelectedOption] : rawSelectedOption;
  }

  const { data, error } = await admin.rpc('save_live_quiz_attempt_response', {
    p_attempt_id: attemptId,
    p_user_id: userId,
    p_question_id: rawQuestionId,
    p_selected_option: effectiveOption,
  });
  if (error) {
    if (error.message.includes('attempt_not_found')) throw new RequestError(404, 'The quiz attempt was not found.');
    if (error.message.includes('participant_not_authorized') || error.message.includes('attempt_not_owned')) {
      throw new RequestError(403, 'You are not authorized to change this quiz attempt.');
    }
    if (error.message.includes('question_not_found') || error.message.includes('question_not_in_attempt')) {
      throw new RequestError(400, 'That question is not part of this quiz.');
    }
    if (error.message.includes('quiz_cancelled')) throw new RequestError(409, 'This quiz was cancelled and answers can no longer be changed.');
    if (error.message.includes('attempt_closed') || error.message.includes('quiz_deadline_passed') || error.message.includes('quiz_already_ended')) {
      throw new RequestError(409, 'This quiz attempt is closed.');
    }
    databaseError('save_attempt_response', error, 'The quiz answer could not be saved.');
  }
  const row = rpcRow(data);
  if (!row) throw new RequestError(500, 'The server did not confirm the saved answer.');
  return { status: typeof row.status === 'string' ? row.status : 'in_progress', saved_at: typeof row.saved_at === 'string' ? row.saved_at : null };
}

async function submitQuestionAnswer(
  admin: AdminClient,
  userId: string,
  rawAttemptId: unknown,
  rawQuestionId: unknown,
  rawSelectedOption: unknown,
) {
  const attemptId = requestAttemptId(rawAttemptId);
  if (typeof rawQuestionId !== 'string' || !uuidPattern.test(rawQuestionId)) {
    throw new RequestError(400, 'A valid question ID is required.');
  }
  if (typeof rawSelectedOption !== 'number' || !Number.isInteger(rawSelectedOption) || rawSelectedOption < 0 || rawSelectedOption > 3) {
    throw new RequestError(400, 'Select one of the available answer options.');
  }

  const { data: attemptRow, error: attemptOrderError } = await admin.from('live_quiz_attempts')
    .select('option_order, quiz_id, status')
    .eq('id', attemptId)
    .maybeSingle();
  if (attemptOrderError) databaseError('load_attempt_option_order', attemptOrderError, 'The quiz attempt options could not be verified.');
  if (!attemptRow) throw new RequestError(404, 'The quiz attempt was not found.');
  if (attemptRow.status !== 'in_progress') throw new RequestError(409, 'This quiz attempt is closed.');

  const { data: quiz, error: quizError } = await admin.from('live_quizzes')
    .select('answer_feedback_release')
    .eq('id', attemptRow.quiz_id)
    .maybeSingle();
  if (quizError) databaseError('load_question_feedback_policy', quizError, 'Question feedback policy could not be verified.');
  if (!quiz || !['immediate', 'after_attempt'].includes(quiz.answer_feedback_release)) {
    throw new RequestError(500, 'The question feedback policy could not be verified.');
  }

  const optionOrder = record(attemptRow?.option_order) || {};
  const optionIndexes = Array.isArray(optionOrder[rawQuestionId]) ? optionOrder[rawQuestionId] : [0, 1, 2, 3];
  const canonicalSelectedOption = typeof optionIndexes[rawSelectedOption] === 'number' ? optionIndexes[rawSelectedOption] : rawSelectedOption;

  const { data, error } = await admin.rpc('submit_live_quiz_question_response', {
    p_attempt_id: attemptId,
    p_user_id: userId,
    p_question_id: rawQuestionId,
    p_selected_option: canonicalSelectedOption,
  });

  if (error) {
    if (error.message.includes('attempt_not_found')) throw new RequestError(404, 'The quiz attempt was not found.');
    if (error.message.includes('participant_not_authorized') || error.message.includes('attempt_not_owned')) {
      throw new RequestError(403, 'You are not authorized to change this quiz attempt.');
    }
    if (error.message.includes('question_not_found') || error.message.includes('question_not_in_attempt')) {
      throw new RequestError(400, 'That question is not part of this quiz.');
    }
    if (error.message.includes('quiz_cancelled')) throw new RequestError(409, 'This quiz was cancelled.');
    if (error.message.includes('attempt_closed') || error.message.includes('quiz_deadline_passed') || error.message.includes('quiz_already_ended')) {
      throw new RequestError(409, 'This quiz attempt is closed.');
    }
    databaseError('submit_question_answer', error, 'Failed to evaluate quiz answer.');
  }

  const row = rpcRow(data);
  if (!row) throw new RequestError(500, 'The server did not return evaluation results.');

  if (row.evaluated_at === null) return { status: 'timed_out' as const };
  if (typeof row.evaluated_at !== 'string') {
    throw new RequestError(500, 'The server returned malformed answer evaluation results.');
  }

  // Correct answers and marks are never returned from individual answer confirmation;
  // they are released only through the attempt/result release policy.
  return buildLiveQuizQuestionAnswerResult({
    feedbackReleased: false,
    questionId: rawQuestionId,
    selectedOption: rawSelectedOption,
    submittedAt: row.evaluated_at,
    alreadySubmitted: Boolean(row.already_submitted),
  });
}

async function submitAttempt(
  admin: AdminClient,
  userId: string,
  rawAttemptId: unknown,
  rawReason: unknown,
  requestId: string,
  rawDiagnosticId?: unknown,
) {
  const attemptId = requestAttemptId(rawAttemptId);
  const reason = rawReason === 'fullscreen_exit' ? 'fullscreen_exit' : 'normal';
  console.info(JSON.stringify({
    event: 'live_quiz_submission_started',
    operation: 'submit_attempt',
    request_id: requestId,
    diagnostic_id: typeof rawDiagnosticId === 'string' ? rawDiagnosticId : null,
    attempt_id: attemptId,
    submission_reason: reason,
  }));
  const { data: submissionData, error } = await admin.rpc('submit_live_quiz_attempt', {
    p_attempt_id: attemptId,
    p_user_id: userId,
    p_submission_reason: reason,
  });
  if (error) {
    console.error(JSON.stringify({
      event: 'live_quiz_submission_rpc_failed',
      operation: 'submit_attempt',
      request_id: requestId,
      diagnostic_id: typeof rawDiagnosticId === 'string' ? rawDiagnosticId : null,
      attempt_id: attemptId,
      error_code: error.code || null,
      error_message: error.message || null,
      error_details: error.details || null,
    }));
    if (reason === 'fullscreen_exit') {
      try {
        await persistFullscreenAuditEvent(admin, userId, attemptId, 'automatic_submission_failed', {
          client_occurred_at: new Date().toISOString(),
          submission_reason: reason,
          error_code: error.code || '',
          failure_reason: error.message || 'Fullscreen submission RPC failed.',
          diagnostic_id: typeof rawDiagnosticId === 'string' && uuidPattern.test(rawDiagnosticId)
            ? rawDiagnosticId
            : undefined,
        }, requestId);
      } catch (auditError) {
        console.error(JSON.stringify({
          event: 'fullscreen_submission_failure_audit_failed',
          request_id: requestId,
          attempt_id: attemptId,
          error_message: auditError instanceof Error ? auditError.message : 'Fullscreen failure could not be recorded.',
        }));
      }
    }
    if (error.message.includes('attempt_not_found')) throw new RequestError(404, 'The quiz attempt was not found.');
    if (error.message.includes('participant_not_authorized') || error.message.includes('attempt_not_owned')) {
      throw new RequestError(403, 'You are not authorized to submit this quiz attempt.');
    }
    if (error.message.includes('quiz_cancelled')) throw new RequestError(409, 'This quiz was cancelled.');
    if (error.code === '42702' || error.message.includes('ambiguous')) {
      throw new RequestError(
        500,
        'The quiz attempt could not be submitted because the submission transaction encountered a database ambiguity.',
        '42702',
      );
    }
    if (error.code === '23514') {
      throw new RequestError(409, 'The quiz attempt could not be finalized because an attempt status constraint rejected the submission.', '23514');
    }
    if (error.code === '23505') {
      throw new RequestError(409, 'The quiz attempt or fullscreen incident could not be finalized because a duplicate record was detected.', '23505');
    }
    if (error.code === '23503') {
      throw new RequestError(409, 'The quiz attempt could not be finalized because a required quiz or student record is missing.', '23503');
    }
    if (error.code === 'PGRST202') {
      throw new RequestError(500, 'The quiz submission database operation is unavailable because its RPC function is not deployed in the current database.', 'PGRST202');
    }
    databaseError('submit_attempt', error, 'The quiz attempt could not be submitted.', requestId, {
      attempt_id: attemptId,
    });
  }
  console.info(JSON.stringify({
    event: 'live_quiz_submission_rpc_succeeded',
    operation: 'submit_attempt',
    request_id: requestId,
    diagnostic_id: typeof rawDiagnosticId === 'string' ? rawDiagnosticId : null,
    attempt_id: attemptId,
  }));
  try {
    return await loadAttemptPayload(admin, userId, attemptId);
  } catch (payloadError) {
    const submission = rpcRow(submissionData);
    if (
      submission &&
      (submission.status === 'submitted' || submission.status === 'timed_out') &&
      (typeof submission.submitted_at === 'string' || submission.submitted_at === null)
    ) {
      const payloadWarning = 'The submission committed, but the full attempt details could not be loaded.';
      console.error(JSON.stringify({
        event: 'live_quiz_submission_committed_payload_load_failed',
        edge_function: 'live-quiz-arena',
        operation: 'load_attempt_payload_after_submit',
        request_id: requestId,
        attempt_id: attemptId,
        error_message: payloadError instanceof Error ? payloadError.message : payloadWarning,
      }));
      return {
        submission_committed: true as const,
        attempt_id: attemptId,
        status: submission.status,
        submitted_at: submission.submitted_at,
        score: typeof submission.score === 'number' ? submission.score : Number.isFinite(Number(submission.score))
          ? Number(submission.score)
          : null,
        submission_reason: typeof submission.submission_reason === 'string'
          ? submission.submission_reason
          : reason,
        server_now: new Date().toISOString(),
        payload_warning: payloadWarning,
        request_id: requestId,
      };
    }
    throw payloadError;
  }
}

const fullscreenTelemetryEventTypes = new Set([
  'fullscreen_entered',
  'fullscreen_exit_detected',
  'visibility_changed',
  'automatic_submission_started',
  'automatic_submission_confirmed',
  'automatic_submission_failed',
  'automatic_submission_confirmation_uncertain',
]);

async function persistFullscreenAuditEvent(
  admin: AdminClient,
  userId: string,
  rawAttemptId: unknown,
  rawEventType: unknown,
  rawDetails: unknown,
  requestId: string,
) {
  const attemptId = requestAttemptId(rawAttemptId);
  if (typeof rawEventType !== 'string' || !fullscreenTelemetryEventTypes.has(rawEventType)) {
    throw new RequestError(400, 'A supported fullscreen event type is required.');
  }
  const { data: attempt, error: attemptError } = await admin.from('live_quiz_attempts')
    .select('id, quiz_id, participant_id')
    .eq('id', attemptId)
    .maybeSingle();
  if (attemptError) databaseError(
    'load_attempt_for_fullscreen_event',
    attemptError,
    'The fullscreen event could not be associated with an attempt.',
    requestId,
    { attempt_id: attemptId },
  );
  if (!attempt) throw new RequestError(404, 'The quiz attempt was not found.');

  const { data: participant, error: participantError } = await admin.from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .maybeSingle();
  if (participantError) databaseError(
    'load_participant_for_fullscreen_event',
    participantError,
    'The fullscreen event owner could not be verified.',
    requestId,
    { attempt_id: attemptId, quiz_id: attempt.quiz_id },
  );
  if (!participant || participant.user_id !== userId) {
    throw new RequestError(403, 'You are not authorized to record events for this quiz attempt.');
  }

  const { data: quiz, error: quizError } = await admin.from('live_quizzes')
    .select('college_id')
    .eq('id', attempt.quiz_id)
    .maybeSingle();
  if (quizError) databaseError(
    'load_quiz_for_fullscreen_event',
    quizError,
    'The fullscreen event quiz could not be verified.',
    requestId,
    { attempt_id: attemptId, quiz_id: attempt.quiz_id },
  );
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');

  const details = record(rawDetails) || {};
  const clientTimestamp = typeof details.client_occurred_at === 'string' &&
    Number.isFinite(Date.parse(details.client_occurred_at))
    ? new Date(details.client_occurred_at).toISOString()
    : null;
  const visibilityState = typeof details.visibility_state === 'string'
    ? details.visibility_state.slice(0, 20)
    : null;
  const safeFailureReason = typeof details.failure_reason === 'string'
    ? details.failure_reason.replace(/[\r\n\t]+/g, ' ').slice(0, 500)
    : null;
  const safeErrorCode = typeof details.error_code === 'string'
    ? details.error_code.slice(0, 20)
    : null;
  const diagnosticId = typeof details.diagnostic_id === 'string' && uuidPattern.test(details.diagnostic_id)
    ? details.diagnostic_id
    : null;
  const { data: auditRow, error: auditError } = await admin.from('live_quiz_security_audit_logs')
    .insert({
      college_id: quiz.college_id,
      quiz_id: attempt.quiz_id,
      attempt_id: attemptId,
      participant_id: participant.id,
      student_id: userId,
      actor_id: userId,
      actor_role: 'student',
      event_type: rawEventType,
      details: {
        client_occurred_at: clientTimestamp,
        visibility_state: visibilityState,
        fullscreen_active: typeof details.fullscreen_active === 'boolean' ? details.fullscreen_active : null,
        submission_reason: typeof details.submission_reason === 'string' ? details.submission_reason.slice(0, 40) : null,
        failure_reason: safeFailureReason,
        error_code: safeErrorCode,
        diagnostic_id: diagnosticId,
        request_id: requestId,
      },
    })
    .select('id, created_at')
    .single();
  if (auditError) databaseError(
    'record_fullscreen_audit_event',
    auditError,
    'The fullscreen event could not be recorded.',
    requestId,
    { attempt_id: attemptId, quiz_id: attempt.quiz_id },
  );
  return { recorded: true as const, server_timestamp: auditRow.created_at };
}

type ArenaPageError = { code?: string; message?: string };

async function loadArenaPages<T>(
  loadPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: ArenaPageError | null }>,
  operation: string,
  failureMessage: string,
): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await loadPage(from, from + pageSize - 1);
    if (error) databaseError(operation, error, failureMessage);
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

function nullableNumber(value: unknown): number | null {
  const number = Number(value);
  return value === null || value === undefined || !Number.isFinite(number) ? null : number;
}

function usnDisplay(value: string | null): string {
  return value?.trim().toUpperCase() || 'USN unavailable';
}

async function loadAttemptResponses(admin: AdminClient, attemptId: string) {
  const { data: attempt, error: attemptError } = await admin.from('live_quiz_attempts')
    .select('id, quiz_id, question_order, option_order')
    .eq('id', attemptId)
    .maybeSingle();
  if (attemptError) databaseError('load_result_attempt', attemptError, 'Attempt details could not be loaded.');
  if (!attempt) throw new RequestError(404, 'The quiz attempt was not found.');

  const questionIds = Array.isArray(attempt.question_order)
    ? attempt.question_order.filter((id): id is string => typeof id === 'string')
    : [];
  const [questionResult, keyResult, responseResult] = await Promise.all([
    admin.from('live_quiz_questions')
      .select('id, question_text, options')
      .eq('quiz_id', attempt.quiz_id)
      .in('id', questionIds),
    admin.from('live_quiz_answer_keys')
      .select('question_id, correct_option, explanation')
      .eq('quiz_id', attempt.quiz_id),
    admin.from('live_quiz_attempt_responses')
      .select('question_id, selected_option')
      .eq('attempt_id', attemptId)
      .eq('quiz_id', attempt.quiz_id),
  ]);
  if (questionResult.error) databaseError('load_result_questions', questionResult.error, 'Quiz questions could not be loaded.');
  if (keyResult.error) databaseError('load_result_answer_keys', keyResult.error, 'Quiz answer keys could not be loaded.');
  if (responseResult.error) databaseError('load_result_responses', responseResult.error, 'Student responses could not be loaded.');

  const questionById = new Map((questionResult.data || []).map((question) => [question.id, question]));
  const keyByQuestion = new Map((keyResult.data || []).map((key) => [key.question_id, key]));
  const responseByQuestion = new Map((responseResult.data || []).map((response) => [response.question_id, response]));
  const savedOptionOrder = record(attempt.option_order) || {};

  return questionIds.map((questionId, position) => {
    const question = questionById.get(questionId);
    const key = keyByQuestion.get(questionId);
    const response = responseByQuestion.get(questionId);
    const order = savedOptionOrder[questionId];
    if (
      !question ||
      !key ||
      !Array.isArray(question.options) ||
      !Array.isArray(order) ||
      order.length !== 4 ||
      new Set(order).size !== 4 ||
      order.some((index) => typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 3)
    ) {
      throw new RequestError(500, 'Saved quiz response details are inconsistent.');
    }

    const selectedOriginalOption = Number.isInteger(response?.selected_option)
      ? Number(response.selected_option)
      : null;
    const originalCorrectOption = Number(key.correct_option);
    const isCorrect = selectedOriginalOption !== null && selectedOriginalOption === originalCorrectOption;

    const displayOptions = order.map((index) => question.options[Number(index)]);
    const correctDisplayIndex = order.findIndex((index) => Number(index) === originalCorrectOption);
    const selectedDisplayIndex = selectedOriginalOption === null
      ? null
      : order.findIndex((index) => Number(index) === selectedOriginalOption);

    return {
      question_id: questionId,
      position,
      question_text: question.question_text,
      options: displayOptions,
      selected_option: selectedDisplayIndex !== -1 ? selectedDisplayIndex : null,
      correct_option: correctDisplayIndex !== -1 ? correctDisplayIndex : 0,
      explanation: key.explanation,
      is_correct: isCorrect,
    };
  });
}

async function getAdminQuizResults(admin: AdminClient, userId: string, quizId: string) {
  await loadQuizForAdmin(admin, userId, quizId);
  await finalizeExpiredAttempts(admin, quizId);
  const quiz = await loadQuizForAdmin(admin, userId, quizId);

  const participants = await loadArenaPages(
    (from, to) => admin.from('live_quiz_participants')
      .select('id, user_id, normalized_usn')
      .eq('quiz_id', quizId)
      .order('id')
      .range(from, to),
    'load_result_participants',
    'Quiz participants could not be loaded.',
  );
  const adminResultAttemptBaseCols = 'id, participant_id, status, submission_reason';
  const [attempts, results, activeAttemptCountResult, reopenPermissions, incidentsList] = await Promise.all([
    loadArenaPages(
      async (from, to) => {
        const res = await admin.from('live_quiz_attempts')
          .select(`${adminResultAttemptBaseCols}, ${ONE_TIME_ATTEMPT_COLUMNS}, original_score, penalty_marks`)
          .eq('quiz_id', quizId)
          .order('participant_id')
          .range(from, to);
        if (res.error && isMissingColumnError(res.error)) {
          return admin.from('live_quiz_attempts')
            .select(adminResultAttemptBaseCols)
            .eq('quiz_id', quizId)
            .order('participant_id')
            .range(from, to);
        }
        return res;
      },
      'load_result_attempts',
      'Quiz attempts could not be loaded.',
    ),
    loadArenaPages(
      async (from, to) => {
        const res = await admin.from('live_quiz_results')
          .select('participant_id, attempt_id, submission_status, submission_reason, correct_answers, incorrect_answers, unanswered_questions, original_score, penalty_marks, marks_obtained, total_marks, accuracy_percentage, time_taken_ms, submitted_at')
          .eq('quiz_id', quizId)
          .order('participant_id')
          .range(from, to);
        if (res.error && isMissingColumnError(res.error)) {
          return admin.from('live_quiz_results')
            .select('participant_id, attempt_id, submission_status, submission_reason, correct_answers, incorrect_answers, unanswered_questions, marks_obtained, total_marks, accuracy_percentage, time_taken_ms, submitted_at')
            .eq('quiz_id', quizId)
            .order('participant_id')
            .range(from, to);
        }
        return res;
      },
      'load_persisted_results',
      'Quiz results could not be loaded.',
    ),
    admin.from('live_quiz_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('quiz_id', quizId)
      .eq('status', 'in_progress'),
    loadArenaPages(
      (from, to) => admin.from('live_quiz_reopen_permissions')
        .select('id, attempt_id, status, preserved_remaining_seconds, student_reason, admin_reason, granted_at, created_at')
        .eq('quiz_id', quizId)
        .order('created_at', { ascending: false })
        .range(from, to),
      'load_result_reopen_permissions',
      'Reopen permissions could not be loaded.',
    ).catch(() => []),
    loadArenaPages(
      (from, to) => admin.from('live_quiz_fullscreen_incidents')
        .select('*')
        .eq('quiz_id', quizId)
        .order('incident_number', { ascending: false })
        .range(from, to),
      'load_result_fullscreen_incidents',
      'Fullscreen incidents could not be loaded.',
    ).catch(() => []),
  ]);
  if (activeAttemptCountResult.error) {
    databaseError('count_active_result_attempts', activeAttemptCountResult.error, 'Active attempts could not be counted.');
  }
  const { data: earliestActiveAttempt, error: earliestDeadlineError } = await admin.from('live_quiz_attempts')
    .select('deadline_at')
    .eq('quiz_id', quizId)
    .eq('status', 'in_progress')
    .gt('deadline_at', new Date().toISOString())
    .order('deadline_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (earliestDeadlineError) {
    databaseError('load_earliest_active_deadline', earliestDeadlineError, 'Active attempt deadlines could not be loaded.');
  }

  const activePermissionsByAttempt = pickAuthoritativePermissionPerAttempt(reopenPermissions || []);
  const incidentsByAttempt = new Map<string, any[]>();
  for (const inc of incidentsList || []) {
    const arr = incidentsByAttempt.get(inc.attempt_id) || [];
    arr.push(inc);
    incidentsByAttempt.set(inc.attempt_id, arr);
  }

  const attemptIds = attempts.map((attempt) => attempt.id);
  const responsesByAttempt = new Map<string, number>();
  for (let offset = 0; offset < attemptIds.length; offset += 100) {
    const ids = attemptIds.slice(offset, offset + 100);
    const responses = await loadArenaPages(
      (from, to) => admin.from('live_quiz_attempt_responses')
        .select('attempt_id, selected_option')
        .in('attempt_id', ids)
        .range(from, to),
      'load_result_progress',
      'Student answer progress could not be loaded.',
    );
    for (const response of responses) {
      if (Number.isInteger(response.selected_option)) {
        responsesByAttempt.set(response.attempt_id, (responsesByAttempt.get(response.attempt_id) || 0) + 1);
      }
    }
  }

  const userIds = [...new Set(participants.map((participant) => participant.user_id))];
  const profiles: Array<{
    id: string;
    name: string | null;
    usn: string | null;
    department: string | null;
    year_of_study: string | null;
    branch: string | null;
    division: string | null;
  }> = [];
  for (let offset = 0; offset < userIds.length; offset += 100) {
    let { data, error } = await admin.from('profiles')
      .select('id, name, usn, department, year_of_study, branch, division')
      .in('id', userIds.slice(offset, offset + 100));
    if (error && (error.code === '42703' || error.message.includes('usn'))) {
      const fallback = await admin.from('profiles')
        .select('id, name, year_of_study')
        .in('id', userIds.slice(offset, offset + 100));
      data = (fallback.data || []).map((p) => ({
        ...p,
        usn: null,
        department: null,
        branch: null,
        division: null,
      }));
      error = fallback.error;
    }
    if (error) databaseError('load_result_profiles', error, 'Student profiles could not be loaded.');
    profiles.push(...(data || []));
  }

  const attemptsByParticipant = new Map(attempts.map((attempt) => [attempt.participant_id, attempt]));
  const resultsByParticipant = new Map(results.map((result) => [result.participant_id, result]));
  const profilesByUser = new Map(profiles.map((profile) => [profile.id, profile]));
  const totalMarks = Number(quiz.total_marks);
  const rows = participants.map((participant) => {
    const attempt = attemptsByParticipant.get(participant.id);
    const result = resultsByParticipant.get(participant.id);
    const profile = profilesByUser.get(participant.user_id);
    const questionCount = Number(quiz.question_count);
    const reopenPerm = attempt ? activePermissionsByAttempt.get(attempt.id) : null;
    const attemptIncidents = attempt ? (incidentsByAttempt.get(attempt.id) || []) : [];
    const latestInc = attemptIncidents[0] || null;
    const reopenCount = typeof attempt?.reopen_count === 'number'
      ? attempt.reopen_count
      : (reopenPerm?.status === 'consumed' ? 1 : 0);
    const exitCount = Math.max(
      attemptIncidents.length,
      typeof attempt?.fullscreen_exit_count === 'number'
        ? attempt.fullscreen_exit_count
        : (attempt?.submission_reason === 'fullscreen_exit' ? 1 : 0),
    );
    const effectivePermStatus = latestInc
      ? (latestInc.status === 'approved'
          ? (latestInc.reentry_resumed_at ? 'consumed' : 'granted')
          : latestInc.status === 'pending_review'
            ? 'requested'
            : latestInc.status === 'rejected'
              ? 'rejected'
              : null)
      : (reopenCount >= 1 || exitCount >= 2 || reopenPerm?.status === 'consumed')
        ? 'consumed'
        : ((reopenPerm?.status as 'requested' | 'granted' | 'consumed' | 'rejected' | null) || null);
    const penaltyMarks = attemptIncidents.length > 0
      ? Math.round(attemptIncidents.filter((inc) => inc.status === 'approved').reduce((sum, inc) => sum + Number(inc.deduction_marks || 0), 0) * 100) / 100
      : (result?.penalty_marks !== undefined && result?.penalty_marks !== null ? Number(result.penalty_marks) : 0);
    const rawFinalMarks = nullableNumber(result?.marks_obtained);
    const rawOriginalMarks = result?.original_score !== undefined && result?.original_score !== null
      ? Number(result.original_score)
      : (attempt?.original_score !== undefined && attempt?.original_score !== null
          ? Number(attempt.original_score)
          : rawFinalMarks);
    const deductionReasons = attemptIncidents
      .filter((inc) => inc.status === 'approved' && Number(inc.deduction_marks || 0) > 0)
      .map((inc) => ({
        incident_id: inc.id,
        incident_number: Number(inc.incident_number || 1),
        deduction_marks: Number(inc.deduction_marks || 0),
        admin_decision_reason: inc.admin_decision_reason || null,
        admin_decision_at: inc.admin_decision_at || null,
      }));

    return {
      participant_id: participant.id,
      attempt_id: result?.attempt_id || attempt?.id || null,
      rank: null as number | null,
      usn: usnDisplay(participant.normalized_usn || profile?.usn || null),
      name: profile?.name?.trim() || 'Student',
      department: profile?.department || '',
      year_of_study: profile?.year_of_study || '',
      branch: profile?.branch || '',
      division: profile?.division || '',
      original_score: rawOriginalMarks,
      penalty_marks: penaltyMarks,
      marks_obtained: rawFinalMarks,
      final_score: rawFinalMarks,
      total_marks: result ? Number(result.total_marks) : totalMarks,
      correct_answers: result ? Number(result.correct_answers) : null,
      incorrect_answers: result ? Number(result.incorrect_answers) : null,
      unanswered_questions: result ? Number(result.unanswered_questions) : null,
      accuracy_percentage: nullableNumber(result?.accuracy_percentage),
      time_taken_ms: nullableNumber(result?.time_taken_ms),
      answered_count: attempt ? responsesByAttempt.get(attempt.id) || 0 : 0,
      question_count: questionCount,
      submitted_at: result?.submitted_at || null,
      submission_status: result?.submission_status || attempt?.status || 'absent',
      submission_reason: result?.submission_reason || (attempt as any)?.submission_reason || (attempt?.status === 'timed_out' ? 'timed_out' : 'normal'),
      reopen_status: effectivePermStatus,
      reopen_remaining_seconds: latestInc ? Number(latestInc.preserved_remaining_seconds || 0) : nullableNumber(reopenPerm?.preserved_remaining_seconds),
      reopen_student_reason: latestInc?.student_reason || (reopenPerm?.student_reason as string | null) || null,
      fullscreen_exit_count: exitCount,
      reopen_count: reopenCount,
      permanently_submitted: Boolean(attempt?.permanently_submitted) || effectivePermStatus === 'rejected',
      deduction_reasons: deductionReasons,
    };
  });
  const rankedRows = rankLiveQuizResults(rows);
  const activeAttemptCount = activeAttemptCountResult.count || 0;
  const resultsReleasedAt = typeof quiz.results_released_at === 'string'
    ? quiz.results_released_at
    : null;
  return {
    quiz: {
      id: quiz.id,
      title: quiz.title,
      subject: quiz.subject,
      status: quiz.status,
      attempt_duration_minutes: Number(quiz.attempt_duration_minutes),
      scheduled_start_at: quiz.scheduled_start_at,
      scheduled_end_at: quiz.scheduled_end_at,
      result_release: quiz.result_release,
      results_released_at: resultsReleasedAt,
      active_attempt_count: activeAttemptCount,
      earliest_active_deadline_at: earliestActiveAttempt?.deadline_at || null,
    },
    results: rankedRows,
    can_release: quiz.result_release === 'manual' &&
      (quiz.status === 'completed' || quiz.status === 'cancelled') &&
      activeAttemptCount === 0 &&
      !resultsReleasedAt,
  };
}

async function getAdminResultResponses(
  admin: AdminClient,
  userId: string,
  quizId: string,
  rawParticipantId: unknown,
) {
  if (typeof rawParticipantId !== 'string' || !uuidPattern.test(rawParticipantId)) {
    throw new RequestError(400, 'A valid participant ID is required.');
  }
  await loadQuizForAdmin(admin, userId, quizId);
  const { data: attempt, error } = await admin.from('live_quiz_attempts')
    .select('id')
    .eq('quiz_id', quizId)
    .eq('participant_id', rawParticipantId)
    .maybeSingle();
  if (error) databaseError('load_admin_result_attempt', error, 'The student attempt could not be loaded.');
  if (!attempt) return { responses: [] };
  return { responses: await loadAttemptResponses(admin, attempt.id) };
}

async function releaseQuizResults(admin: AdminClient, userId: string, quizId: string) {
  const registeredCollegeId = await loadAdminCollegeId(admin, userId);
  const { data: quiz, error: quizError } = await admin.from('live_quizzes')
    .select('id, college_id')
    .eq('id', quizId)
    .maybeSingle();
  if (quizError) databaseError('load_quiz_before_result_release', quizError, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  if (quiz.college_id !== registeredCollegeId) {
    throw new RequestError(403, 'You are not authorized to release results for another college.');
  }

  const { data, error } = await admin.rpc('release_live_quiz_results', {
    p_quiz_id: quizId,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('college_admin_required')) throw new RequestError(403, 'You are not authorized to manage this quiz.');
    if (error.message.includes('manual_release_not_configured')) throw new RequestError(409, 'This quiz is not configured for manual result release.');
    if (error.message.includes('quiz_attempts_still_active')) throw new RequestError(409, 'Complete or cancel the quiz and wait for every active attempt to finish before releasing results.');
    if (error.message.includes('quiz_not_found')) throw new RequestError(404, 'The quiz was not found.');
    databaseError('release_quiz_results', error, 'Quiz results could not be released.');
  }
  const row = rpcRow(data);
  if (!row || typeof row.released_at !== 'string') {
    throw new RequestError(500, 'The server did not confirm the result release.');
  }
  return { released_at: row.released_at };
}

async function getStudentQuizResults(admin: AdminClient, userId: string) {
  const ownParticipants = await loadArenaPages(
    (from, to) => admin.from('live_quiz_participants')
      .select('id, quiz_id, normalized_usn')
      .eq('user_id', userId)
      .order('quiz_id')
      .range(from, to),
    'load_own_quiz_participants',
    'Your quiz participation could not be loaded.',
  );
  if (!ownParticipants.length) return { results: [] };

  const quizIds = [...new Set(ownParticipants.map((participant) => participant.quiz_id))];
  const chunkQueries = async <T>(
    ids: string[],
    load: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: ArenaPageError | null }>,
    operation: string,
    failureMessage: string,
  ): Promise<T[]> => {
    const rows: T[] = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const { data, error } = await load(ids.slice(offset, offset + 100));
      if (error) databaseError(operation, error, failureMessage);
      rows.push(...(data || []));
    }
    return rows;
  };
  const chunkPagedQueries = async <T>(
    ids: string[],
    loadPage: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: ArenaPageError | null }>,
    operation: string,
    failureMessage: string,
  ): Promise<T[]> => {
    const rows: T[] = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      rows.push(...await loadArenaPages(
        (from, to) => loadPage(ids.slice(offset, offset + 100), from, to),
        operation,
        failureMessage,
      ));
    }
    return rows;
  };

  const quizzes = await chunkQueries(quizIds, (ids) =>
    admin.from('live_quizzes')
      .select('id, title, subject, status, scheduled_end_at, attempt_duration_minutes, archived_at, result_release, results_released_at')
      .in('id', ids),
  'load_student_result_quizzes', 'Your quiz details could not be loaded.');
  const allParticipants = await chunkPagedQueries(quizIds, (ids, from, to) =>
    admin.from('live_quiz_participants')
      .select('id, quiz_id, normalized_usn')
      .in('quiz_id', ids)
      .range(from, to),
  'load_result_ranking_participants', 'Quiz ranking data could not be loaded.');
  const results = await chunkPagedQueries<Record<string, any>>(quizIds, async (ids, from, to) => {
    const res = await admin.from('live_quiz_results')
      .select('quiz_id, participant_id, attempt_id, submission_status, submission_reason, correct_answers, incorrect_answers, unanswered_questions, original_score, penalty_marks, marks_obtained, total_marks, accuracy_percentage, time_taken_ms, submitted_at')
      .in('quiz_id', ids)
      .range(from, to);
    if (res.error && isMissingColumnError(res.error)) {
      return admin.from('live_quiz_results')
        .select('quiz_id, participant_id, attempt_id, submission_status, submission_reason, correct_answers, incorrect_answers, unanswered_questions, marks_obtained, total_marks, accuracy_percentage, time_taken_ms, submitted_at')
        .in('quiz_id', ids)
        .range(from, to);
    }
    return res;
  }, 'load_student_result_rows', 'Quiz result data could not be loaded.');
  const activeAttempts = await chunkPagedQueries(quizIds, (ids, from, to) =>
    admin.from('live_quiz_attempts')
      .select('quiz_id, participant_id, status')
      .in('quiz_id', ids)
      .eq('status', 'in_progress')
      .range(from, to),
  'load_result_release_state', 'Quiz release status could not be verified.');
  const ownParticipantIds = ownParticipants.map((participant) => participant.id);
  const ownAttemptBaseCols = 'id, quiz_id, participant_id, status, started_at, deadline_at, submitted_at, submission_reason';
  const ownAttempts = await chunkPagedQueries<Record<string, any>>(ownParticipantIds, async (ids, from, to) => {
    const res = await admin.from('live_quiz_attempts')
      .select(`${ownAttemptBaseCols}, ${ONE_TIME_ATTEMPT_COLUMNS}`)
      .in('participant_id', ids)
      .range(from, to);
    if (res.error && isMissingColumnError(res.error)) {
      return admin.from('live_quiz_attempts')
        .select(ownAttemptBaseCols)
        .in('participant_id', ids)
        .range(from, to);
    }
    return res;
  }, 'load_own_attempt_statuses', 'Your attempt status could not be loaded.');

  const quizById = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
  const activeCountByQuiz = new Map<string, number>();
  for (const attempt of activeAttempts) {
    activeCountByQuiz.set(attempt.quiz_id, (activeCountByQuiz.get(attempt.quiz_id) || 0) + 1);
  }
  const attemptByParticipant = new Map(ownAttempts.map((attempt) => [attempt.participant_id, attempt]));
  const ownParticipantIdsSet = new Set(ownParticipantIds);
  const resultByParticipant = new Map(
    results.filter((result) => ownParticipantIdsSet.has(result.participant_id))
      .map((result) => [result.participant_id, result]),
  );
  const participantsById = new Map(allParticipants.map((participant) => [participant.id, participant]));
  const ranksByQuiz = new Map<string, Map<string, number>>();
  for (const quizId of quizIds) {
    const quizResults = results.filter((result) => result.quiz_id === quizId);
    const ranked = rankLiveQuizResults(quizResults.map((result) => ({
      participant_id: result.participant_id,
      submission_status: result.submission_status,
      marks_obtained: Number(result.marks_obtained),
      time_taken_ms: Number(result.time_taken_ms),
      submitted_at: result.submitted_at,
      usn: participantsById.get(result.participant_id)?.normalized_usn || '',
    })));
    ranksByQuiz.set(quizId, new Map(
      ranked.flatMap((result) => result.rank === null ? [] : [[result.participant_id, result.rank] as const]),
    ));
  }

  const attemptIds = ownAttempts.map((a) => a.id).filter(Boolean);
  let permsByAttempt = new Map<string, any>();
  const incidentsByAttempt = new Map<string, LiveQuizFullscreenIncident[]>();
  if (attemptIds.length) {
    try {
      await expireOverdueIncidents(admin);
      const [{ data: perms }, { data: incRows }] = await Promise.all([
        admin
          .from('live_quiz_reopen_permissions')
          .select('*')
          .in('attempt_id', attemptIds)
          .order('created_at', { ascending: false }),
        admin
          .from('live_quiz_fullscreen_incidents')
          .select('*')
          .in('attempt_id', attemptIds)
          .order('incident_number', { ascending: false }),
      ]);

      permsByAttempt = pickAuthoritativePermissionPerAttempt(perms || []);
      for (const inc of incRows || []) {
        const list = incidentsByAttempt.get(inc.attempt_id) || [];
        list.push({
          ...inc,
          deduction_marks: Number(inc.deduction_marks || 0),
          preserved_remaining_seconds: Number(inc.preserved_remaining_seconds || 0),
          score_at_exit: nullableNumber(inc.score_at_exit),
          elapsed_duration_label:
            typeof inc.elapsed_seconds === 'number' ? formatElapsedDuration(inc.elapsed_seconds) : null,
        });
        incidentsByAttempt.set(inc.attempt_id, list);
      }
    } catch {
      // Table may not yet be created
    }
  }

  const now = Date.now();
  return {
    results: ownParticipants.map((participant) => {
      const quiz = quizById.get(participant.quiz_id);
      if (!quiz) throw new RequestError(500, 'A joined quiz could not be resolved.');
      const result = resultByParticipant.get(participant.id);
      const activeAttemptsForQuiz = activeCountByQuiz.get(participant.quiz_id) || 0;
      const released = isLiveQuizResultReleased({
        policy: quiz.result_release,
        quizStatus: quiz.status,
        activeAttempts: activeAttemptsForQuiz,
        releasedAt: quiz.results_released_at,
        hasResult: Boolean(result),
      });
      const attempt = attemptByParticipant.get(participant.id);
      const rank = ranksByQuiz.get(participant.quiz_id)?.get(participant.id) ?? null;

      const perm = attempt ? permsByAttempt.get(attempt.id) : null;
      const attemptIncidents = attempt ? (incidentsByAttempt.get(attempt.id) || []) : [];
      const latestInc = attemptIncidents[0] || null;
      const quizEndMs = quiz.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
      const isQuizOver = quiz.status === 'completed' || quiz.status === 'cancelled' || quiz.status === 'archived' ||
        Boolean(quiz.archived_at) ||
        (Number.isFinite(quizEndMs) && quizEndMs <= now);
      const policy = latestInc
        ? computeMultiIncidentReopenPolicyState({
            attemptStatus: attempt?.status || result?.submission_status || 'absent',
            submissionReason: result?.submission_reason || attempt?.submission_reason || null,
            latestIncident: latestInc,
            totalIncidentCount: attemptIncidents.length,
            reopenCountColumn: attempt?.reopen_count,
            isQuizOver,
            nowMs: now,
          })
        : (() => {
            const reopenRemainingSeconds = attempt ? computeRemainingSecondsForAttempt(attempt, quiz, perm, now) : 0;
            const legacy = computeAttemptReopenPolicyState({
              attemptStatus: attempt?.status || result?.submission_status || 'absent',
              submissionReason: result?.submission_reason || attempt?.submission_reason || null,
              permStatus: perm?.status || null,
              hasPermissionRecord: Boolean(perm),
              fullscreenExitCountColumn: attempt?.fullscreen_exit_count,
              fullscreenReasonSubmittedColumn: attempt?.fullscreen_reason_submitted,
              reopenCountColumn: attempt?.reopen_count,
              permanentlySubmittedColumn: attempt?.permanently_submitted,
              isQuizOver,
              remainingSeconds: reopenRemainingSeconds,
            });
            return {
              ...legacy,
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
          })();
      const reopenRemainingSeconds = latestInc
        ? Math.max(0, latestInc.preserved_remaining_seconds || 0)
        : (attempt ? computeRemainingSecondsForAttempt(attempt, quiz, perm, now) : 0);

      const penaltyMarks = attemptIncidents.length > 0
        ? Math.round(attemptIncidents.filter((i) => i.status === 'approved').reduce((sum, i) => sum + Number(i.deduction_marks || 0), 0) * 100) / 100
        : (result?.penalty_marks !== undefined && result?.penalty_marks !== null ? Number(result.penalty_marks) : 0);
      const finalMarks = result ? Number(result.marks_obtained) : 0;
      const originalMarks = result
        ? (result.original_score !== undefined && result.original_score !== null ? Number(result.original_score) : finalMarks)
        : 0;
      const deductionReasons = attemptIncidents
        .filter((i) => i.status === 'approved' && Number(i.deduction_marks || 0) > 0)
        .map((i) => ({
          incident_id: i.id,
          incident_number: i.incident_number,
          deduction_marks: i.deduction_marks,
          admin_decision_reason: i.admin_decision_reason || null,
          admin_decision_at: i.admin_decision_at || null,
        }));

      return {
        quiz: { id: quiz.id, title: quiz.title, subject: quiz.subject, status: quiz.status },
        attempt_id: attempt?.id || result?.attempt_id || null,
        submission_status: result?.submission_status || attempt?.status || 'absent',
        submission_reason: result?.submission_reason || attempt?.submission_reason || null,
        reopen_available: false,
        reopen_requested: policy.reopen_requested,
        reopen_status: policy.reopen_status,
        reopen_student_reason: latestInc?.student_reason || perm?.student_reason || null,
        reopen_remaining_seconds: reopenRemainingSeconds,
        reopen_admin_reason: latestInc?.admin_decision_reason || perm?.admin_reason || null,
        fullscreen_exit_count: policy.fullscreen_exit_count,
        fullscreen_reason_submitted: policy.fullscreen_reason_submitted,
        reopen_count: policy.reopen_count,
        permanently_submitted: policy.permanently_submitted,
        reopen_opportunity_used: policy.reopen_opportunity_used,
        can_submit_reopen_reason: policy.can_submit_reopen_reason,
        incident_id: policy.incident_id,
        incident_number: policy.incident_number,
        incident_status: policy.incident_status,
        fullscreen_exited_at: policy.fullscreen_exited_at,
        reason_deadline_at: policy.reason_deadline_at,
        reason_submitted_at: policy.reason_submitted_at,
        elapsed_seconds: policy.elapsed_seconds,
        elapsed_duration_label: policy.elapsed_duration_label,
        submitted_within_deadline: policy.submitted_within_deadline,
        deduction_marks: policy.deduction_marks,
        notification_message: policy.notification_message,
        released,
        result: released && result ? {
          rank,
          original_score: originalMarks,
          penalty_marks: penaltyMarks,
          marks_obtained: finalMarks,
          final_score: finalMarks,
          total_marks: Number(result.total_marks),
          correct_answers: Number(result.correct_answers),
          incorrect_answers: Number(result.incorrect_answers),
          unanswered_questions: Number(result.unanswered_questions),
          accuracy_percentage: Number(result.accuracy_percentage),
          time_taken_ms: Number(result.time_taken_ms),
          submitted_at: result.submitted_at,
          deduction_reasons: deductionReasons,
        } : null,
      };
    }),
  };
}

async function getStudentResultDetail(admin: AdminClient, userId: string, rawQuizId: unknown) {
  if (typeof rawQuizId !== 'string' || !uuidPattern.test(rawQuizId)) {
    throw new RequestError(400, 'A valid quiz ID is required.');
  }
  const resultList = await getStudentQuizResults(admin, userId);
  const ownResult = resultList.results.find((item) => item.quiz.id === rawQuizId);
  if (!ownResult) throw new RequestError(404, 'No quiz result is associated with this student account.');

  const detail = {
    ...ownResult,
    responses: [] as Awaited<ReturnType<typeof loadAttemptResponses>>,
  };
  if (!ownResult.released || !ownResult.result) return detail;

  const { data: participant, error: participantError } = await admin.from('live_quiz_participants')
    .select('id')
    .eq('quiz_id', rawQuizId)
    .eq('user_id', userId)
    .maybeSingle();
  if (participantError) databaseError('verify_student_result_owner', participantError, 'Your result ownership could not be verified.');
  if (!participant) throw new RequestError(404, 'No quiz result is associated with this student account.');
  const { data: attempt, error: attemptError } = await admin.from('live_quiz_attempts')
    .select('id')
    .eq('quiz_id', rawQuizId)
    .eq('participant_id', participant.id)
    .maybeSingle();
  if (attemptError) databaseError('load_student_result_attempt', attemptError, 'Your attempt could not be loaded.');
  if (attempt) detail.responses = await loadAttemptResponses(admin, attempt.id);
  return detail;
}

async function provisionStudentProfile(admin: AdminClient, userId: string, input: unknown) {
  const parsed = parseLiveQuizStudentProvisionInput(input);
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const details = parsed.value;
  await requireCollegeAdmin(admin, userId, details.college_id);

  const { data: targetAuthUser } = await admin.auth.admin.getUserById(details.user_id);
  if (targetAuthUser?.user?.app_metadata?.account_role === 'admin' || targetAuthUser?.user?.user_metadata?.role === 'admin' || Boolean(targetAuthUser?.user?.user_metadata?.admin_id)) {
    throw new RequestError(400, 'Cannot provision a student profile for an administrator account.');
  }
  if (targetAuthUser?.user && targetAuthUser.user.app_metadata?.account_role !== 'student') {
    await admin.auth.admin.updateUserById(details.user_id, {
      app_metadata: {
        ...targetAuthUser.user.app_metadata,
        account_role: 'student',
      },
    });
  }
  if (false) {
  }

  const { data: college, error: collegeError } = await admin.from('colleges')
    .select('id, name')
    .eq('id', details.college_id)
    .maybeSingle();
  if (collegeError) databaseError('load_provisioning_college', collegeError, 'The selected college could not be verified.');
  if (!college) throw new RequestError(400, 'The selected college is not available.');

  const { data: existing, error: profileError } = await admin.from('profiles')
    .select('id, name, email, college_id, college_name, avatar_url')
    .eq('id', details.user_id)
    .maybeSingle();
  if (profileError) databaseError('load_profile_before_provisioning', profileError, 'The student profile could not be verified.');

  if (existing?.college_id && existing.college_id !== details.college_id) {
    await requireCollegeAdmin(admin, userId, existing.college_id);
  }
  if (
    !existing?.college_id &&
    existing?.college_name?.trim() &&
    normalizeLiveQuizValue(existing.college_name) !== normalizeLiveQuizValue(college.name)
  ) {
    throw new RequestError(403, 'The existing college association does not match the authorized college.');
  }

  const academicFields = {
    college_id: details.college_id,
    college_name: college.name,
    usn: details.usn,
    department: details.department,
    year_of_study: details.year_of_study,
    branch: details.branch,
    division: details.division,
    semester: details.semester,
    academic_verified: true,
    updated_at: new Date().toISOString(),
  };

  let savedProfile: Record<string, unknown> | null = null;
  if (existing) {
    const { data, error } = await admin.from('profiles')
      .update(academicFields)
      .eq('id', details.user_id)
      .select('id, college_id, college_name, usn, department, year_of_study, branch, division, semester, academic_verified')
      .single();
    if (error?.code === '23505') throw new RequestError(409, 'That USN is already assigned to a student at this college.');
    if (error) databaseError('update_student_academic_profile', error, 'Student academic details could not be provisioned.');
    savedProfile = data;
  } else {
    const { data: authData, error: authError } = await admin.auth.admin.getUserById(details.user_id);
    if (authError || !authData.user) throw new RequestError(404, 'The authenticated student account was not found.');
    const metadata = record(authData.user.user_metadata) || {};
    const studentName = typeof metadata.full_name === 'string'
      ? metadata.full_name
      : typeof metadata.name === 'string'
        ? metadata.name
        : authData.user.email?.split('@')[0] || null;
    const { data, error } = await admin.from('profiles')
      .insert({
        id: details.user_id,
        name: studentName,
        email: authData.user.email || null,
        ...academicFields,
      })
      .select('id, college_id, college_name, usn, department, year_of_study, branch, division, semester')
      .single();
    if (error?.code === '23505') throw new RequestError(409, 'That USN is already assigned to a student at this college.');
    if (error?.code === '23503') throw new RequestError(404, 'The authenticated student account was not found.');
    if (error) databaseError('create_student_academic_profile', error, 'Student academic details could not be provisioned.');
    savedProfile = data;
  }

  return { profile: savedProfile };
}

/* ========================================================================
   Student Academic Request & Admin Approval Handlers
   ======================================================================== */

async function studentGetAcademicRequest(admin: AdminClient, userId: string) {
  const [requestRes, collegesRes] = await Promise.all([
    admin.from('live_quiz_student_requests')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from('colleges')
      .select('id, name, aishe_code')
      .order('name'),
  ]);
  if (requestRes.error) databaseError('student_get_academic_request', requestRes.error, 'Your academic request could not be loaded.');
  return {
    request: requestRes.data || null,
    colleges: collegesRes.data || [],
  };
}

async function studentSubmitAcademicRequest(admin: AdminClient, userId: string, body: unknown) {
  const mergedBody: Record<string, unknown> = (body !== null && typeof body === 'object' && !Array.isArray(body))
    ? { ...(body as Record<string, unknown>) }
    : {};

  const { data: userProfile, error: loadProfileError } = await admin
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();
  if (loadProfileError) {
    databaseError('load_student_profile_for_academic_request', loadProfileError, 'Your existing student profile could not be loaded.');
  }

  if (userProfile) {
    if (!mergedBody.college_id && userProfile.college_id) mergedBody.college_id = userProfile.college_id;
    if (!mergedBody.college_name && userProfile.college_name) mergedBody.college_name = userProfile.college_name;
    if (!mergedBody.year_of_study && userProfile.year_of_study) mergedBody.year_of_study = userProfile.year_of_study;
    if (!mergedBody.semester && userProfile.semester) mergedBody.semester = userProfile.semester;
    if (!mergedBody.division && userProfile.division) mergedBody.division = userProfile.division;
    if (!mergedBody.full_name && !mergedBody.name && userProfile.name) mergedBody.full_name = userProfile.name;
  }

  const parsed = parseStudentSubmitAcademicRequestInput(mergedBody);
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const input = parsed.value;

  const { data: targetAuthUser, error: authError } = await admin.auth.admin.getUserById(userId);
  if (authError || !targetAuthUser?.user) throw new RequestError(404, 'User account not found.');
  if (targetAuthUser.user.app_metadata?.account_role === 'admin' || targetAuthUser.user.user_metadata?.role === 'admin' || Boolean(targetAuthUser.user.user_metadata?.admin_id)) {
    throw new RequestError(403, 'Administrators cannot submit student academic requests.');
  }

  const { data: existingRequests, error: existingReqError } = await admin
    .from('live_quiz_student_requests')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });
  if (existingReqError) {
    databaseError('load_existing_academic_request', existingReqError, 'Your existing academic verification request could not be checked.');
  }

  const approvedRequest = (existingRequests || []).find((r: Record<string, any>) => r.status === 'approved') || null;
  const isAlreadyVerified = Boolean(userProfile?.academic_verified === true || approvedRequest);
  if (isAlreadyVerified) {
    const lockedCollegeId = String(userProfile?.college_id || approvedRequest?.college_id || '').trim();
    const lockedUsn = String(userProfile?.usn || approvedRequest?.usn || '').trim().toUpperCase();
    const lockedDept = String(userProfile?.department || approvedRequest?.department || '').trim();
    const lockedDivision = String(userProfile?.division || approvedRequest?.division || '').trim().toUpperCase();
    const lockedYear = String(userProfile?.year_of_study || approvedRequest?.year_of_study || '').trim();
    const lockedSemester = String(userProfile?.semester || approvedRequest?.semester || '').trim();

    if (
      (lockedCollegeId && input.college_id !== lockedCollegeId) ||
      (lockedUsn && input.usn !== lockedUsn) ||
      (lockedDept && normalizeLiveQuizValue(input.department) !== normalizeLiveQuizValue(lockedDept)) ||
      (lockedDivision && input.division !== lockedDivision) ||
      (lockedYear && normalizeLiveQuizValue(input.year_of_study) !== normalizeLiveQuizValue(lockedYear)) ||
      (lockedSemester && normalizeLiveQuizValue(input.semester) !== normalizeLiveQuizValue(lockedSemester))
    ) {
      throw new RequestError(
        403,
        'Your academic profile is already verified by your college administrator and cannot be modified directly. Contact your administrator if corrections are needed.',
      );
    }
    if (approvedRequest) {
      return { request: approvedRequest, profile: userProfile };
    }
  }

  const { data: college, error: collegeError } = await admin.from('colleges')
    .select('id, name')
    .eq('id', input.college_id)
    .maybeSingle();
  if (collegeError) databaseError('verify_request_college', collegeError, 'Selected college could not be verified.');
  if (!college) throw new RequestError(400, 'The selected college is not registered in the college directory.');

  const resolvedCollegeId = college.id;

  const { data: duplicateProfile } = await admin.from('profiles')
    .select('id, usn')
    .eq('college_id', resolvedCollegeId)
    .ilike('usn', input.usn)
    .neq('id', userId)
    .limit(1)
    .maybeSingle();
  if (duplicateProfile) {
    throw new RequestError(409, 'This USN is already registered to another student at your college.');
  }

  const meta = targetAuthUser.user.user_metadata || {};
  const studentName = (
    input.full_name ||
    (typeof userProfile?.name === 'string' ? userProfile.name.trim() : '') ||
    (typeof meta.full_name === 'string' ? meta.full_name.trim() : '') ||
    (typeof meta.name === 'string' ? meta.name.trim() : '') ||
    targetAuthUser.user.email?.split('@')[0] ||
    'Student'
  );
  const studentEmail = (
    (targetAuthUser.user.email || '').trim() ||
    (typeof userProfile?.email === 'string' ? userProfile.email.trim() : '') ||
    `${userId}@studymate.local`
  );
  const nowIso = new Date().toISOString();

  const staleRequestIds = (existingRequests || [])
    .filter((r: Record<string, any>) => r.college_id !== resolvedCollegeId && r.status !== 'approved')
    .map((r: Record<string, any>) => r.id);
  if (staleRequestIds.length > 0) {
    await admin.from('live_quiz_student_requests').delete().in('id', staleRequestIds);
  }

  const { data, error } = await admin.from('live_quiz_student_requests')
    .upsert({
      user_id: userId,
      college_id: resolvedCollegeId,
      full_name: studentName,
      email: studentEmail,
      usn: input.usn,
      department: input.department,
      year_of_study: input.year_of_study,
      branch: input.branch,
      division: input.division,
      semester: input.semester,
      status: 'pending',
      rejection_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      updated_at: nowIso,
    }, { onConflict: 'user_id, college_id' })
    .select('*')
    .single();

  if (error) databaseError('submit_student_academic_request', error, 'Your academic request could not be saved.');

  const { data: savedProfile, error: profileSaveError } = await admin.from('profiles')
    .upsert({
      id: userId,
      name: studentName,
      email: targetAuthUser.user.email || userProfile?.email || null,
      college_id: resolvedCollegeId,
      college_name: college.name,
      usn: input.usn,
      department: input.department,
      year_of_study: input.year_of_study,
      branch: input.branch,
      division: input.division,
      semester: input.semester,
      academic_verified: false,
      updated_at: nowIso,
    }, { onConflict: 'id' })
    .select('*')
    .single();

  if (profileSaveError) {
    if (profileSaveError.code === '23505') {
      throw new RequestError(409, 'This USN is already registered to another student at your college.');
    }
    databaseError('save_student_academic_profile', profileSaveError, 'Your academic details could not be saved to your profile.');
  }

  return { request: data, profile: savedProfile };
}

async function adminListStudentRequests(admin: AdminClient, userId: string, body: Record<string, unknown>) {
  const collegeId = typeof body.college_id === 'string' ? body.college_id : '';
  if (!collegeId) throw new RequestError(400, 'A college ID is required.');
  await requireCollegeAdmin(admin, userId, collegeId);

  let query = admin.from('live_quiz_student_requests')
    .select('*')
    .eq('college_id', collegeId)
    .order('created_at', { ascending: false });

  if (typeof body.status === 'string' && ['pending', 'approved', 'rejected'].includes(body.status)) {
    query = query.eq('status', body.status);
  }

  const { data, error } = await query;
  if (error) databaseError('admin_list_student_requests', error, 'Student requests could not be loaded.');
  return { requests: data || [] };
}

async function adminSetStudentCohortStatus(
  admin: AdminClient,
  userId: string,
  body: unknown,
  defaultStatus?: StudentCohortApprovalStatus,
) {
  const mergedBody = (body !== null && typeof body === 'object' && !Array.isArray(body))
    ? { ...(body as Record<string, unknown>) }
    : {};

  if (!mergedBody.status && defaultStatus) {
    mergedBody.status = defaultStatus;
  }
  if (!mergedBody.rejection_reason && typeof mergedBody.reason === 'string') {
    mergedBody.rejection_reason = mergedBody.reason;
  } else if (!mergedBody.reason && typeof mergedBody.rejection_reason === 'string') {
    mergedBody.reason = mergedBody.rejection_reason;
  }

  const parsed = parseAdminSetStudentCohortStatusInput(mergedBody);
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const { request_id, college_id, status: targetStatus, reason } = parsed.value;
  await requireCollegeAdmin(admin, userId, college_id);

  try {
    const { data: rpcData, error: rpcError } = await admin.rpc('set_student_cohort_approval_status', {
      p_request_id: request_id,
      p_college_id: college_id,
      p_admin_id: userId,
      p_target_status: targetStatus,
      p_reason: reason || null,
    });

    if (!rpcError && rpcData) {
      const updatedReq = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      return {
        success: true,
        approved: targetStatus === 'approved',
        rejected: targetStatus === 'rejected',
        pending: targetStatus === 'pending',
        status: targetStatus,
        request: updatedReq,
      };
    }
  } catch {
    // Fall back to direct database queries if migration is pending
  }

  const { data: request, error: reqError } = await admin.from('live_quiz_student_requests')
    .select('*')
    .eq('id', request_id)
    .eq('college_id', college_id)
    .maybeSingle();
  if (reqError) databaseError('load_student_request', reqError, 'Student request could not be loaded.');
  if (!request) throw new RequestError(404, 'The academic request was not found.');

  const prevStatus = request.status;
  const nowIso = new Date().toISOString();

  if (targetStatus === 'approved') {
    await provisionStudentProfile(admin, userId, {
      user_id: request.user_id,
      college_id: request.college_id,
      usn: request.usn,
      department: request.department,
      year_of_study: request.year_of_study,
      branch: request.branch,
      division: request.division,
      semester: request.semester,
    });

    const { data: updated, error: updateError } = await admin.from('live_quiz_student_requests')
      .update({
        status: 'approved',
        rejection_reason: null,
        reviewed_by: userId,
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', request_id)
      .select('*')
      .single();
    if (updateError) databaseError('update_student_request_status', updateError, 'Request status could not be updated.');

    try {
      await admin.from('live_quiz_student_request_audit_logs').insert({
        request_id: request.id,
        user_id: request.user_id,
        college_id: request.college_id,
        admin_id: userId,
        previous_status: prevStatus,
        new_status: 'approved',
        reason: reason || null,
        created_at: nowIso,
      });
    } catch {
      // non-blocking if table is being migrated
    }

    return {
      success: true,
      approved: true,
      rejected: false,
      pending: false,
      status: 'approved',
      request: updated,
    };
  }

  if (targetStatus === 'rejected') {
    const { data: updated, error: updateError } = await admin.from('live_quiz_student_requests')
      .update({
        status: 'rejected',
        rejection_reason: reason || 'Rejected by college administrator.',
        reviewed_by: userId,
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', request_id)
      .select('*')
      .single();
    if (updateError) databaseError('update_student_request_status', updateError, 'Request status could not be updated.');

    try {
      await admin.from('profiles').update({
        academic_verified: false,
        updated_at: nowIso,
      }).eq('id', request.user_id);
    } catch {
      // ignore
    }

    try {
      await admin.from('live_quiz_student_request_audit_logs').insert({
        request_id: request.id,
        user_id: request.user_id,
        college_id: request.college_id,
        admin_id: userId,
        previous_status: prevStatus,
        new_status: 'rejected',
        reason: reason || 'Rejected by college administrator.',
        created_at: nowIso,
      });
    } catch {
      // non-blocking
    }

    return {
      success: true,
      approved: false,
      rejected: true,
      pending: false,
      status: 'rejected',
      request: updated,
    };
  }

  const { data: updated, error: updateError } = await admin.from('live_quiz_student_requests')
    .update({
      status: 'pending',
      rejection_reason: null,
      reviewed_by: userId,
      reviewed_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', request_id)
    .select('*')
    .single();
  if (updateError) databaseError('update_student_request_status', updateError, 'Request status could not be updated.');

  try {
    await admin.from('profiles').update({
      academic_verified: false,
      updated_at: nowIso,
    }).eq('id', request.user_id);
  } catch {
    // ignore
  }

  try {
    await admin.from('live_quiz_student_request_audit_logs').insert({
      request_id: request.id,
      user_id: request.user_id,
      college_id: request.college_id,
      admin_id: userId,
      previous_status: prevStatus,
      new_status: 'pending',
      reason: reason || 'Moved to pending review by administrator.',
      created_at: nowIso,
    });
  } catch {
    // non-blocking
  }

  return {
    success: true,
    approved: false,
    rejected: false,
    pending: true,
    status: 'pending',
    request: updated,
  };
}

async function adminApproveStudentRequest(admin: AdminClient, userId: string, body: unknown) {
  return adminSetStudentCohortStatus(admin, userId, body, 'approved');
}

async function adminRejectStudentRequest(admin: AdminClient, userId: string, body: unknown) {
  return adminSetStudentCohortStatus(admin, userId, body, 'rejected');
}

async function adminListStudentRequestAuditLogs(admin: AdminClient, userId: string, body: unknown) {
  const parsed = parseAdminListStudentRequestAuditLogsInput(body);
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const { request_id, college_id } = parsed.value;
  await requireCollegeAdmin(admin, userId, college_id);

  const { data, error } = await admin.from('live_quiz_student_request_audit_logs')
    .select('*')
    .eq('request_id', request_id)
    .order('created_at', { ascending: false });

  if (error) {
    return { audit_logs: [] };
  }
  return { audit_logs: data || [] };
}

/* ========================================================================
   Fullscreen Exit Reopening and Security Audit Helpers
   ======================================================================== */

async function loadQuizForCollegeAdmin(admin: AdminClient, userId: string, quizId: string) {
  const { data: quiz, error } = await admin.from('live_quizzes')
    .select('*')
    .eq('id', quizId)
    .maybeSingle();
  if (error) databaseError('load_quiz_for_college_admin', error, 'The quiz could not be verified.');
  if (!quiz) throw new RequestError(404, 'The quiz was not found.');
  await requireCollegeAdmin(admin, userId, quiz.college_id);
  return quiz;
}

async function adminReviewFullscreenIncident(
  admin: AdminClient,
  userId: string,
  rawBody: unknown,
) {
  const parsed = parseAdminReviewFullscreenIncidentInput(rawBody);
  if (!parsed.ok) throw new RequestError(400, parsed.error);
  const { incident_id: incidentId, decision, reason, deduction_marks: deductionMarks, confirm_change: confirmChange } = parsed.value;

  await expireOverdueIncidents(admin);

  const { data: incident, error: incErr } = await admin
    .from('live_quiz_fullscreen_incidents')
    .select('*')
    .eq('id', incidentId)
    .maybeSingle();
  if (incErr) databaseError('load_incident_for_review', incErr, 'The fullscreen incident could not be loaded.');
  if (!incident) throw new RequestError(404, 'Fullscreen violation incident not found.');

  const quiz = await loadQuizForCollegeAdmin(admin, userId, incident.quiz_id);
  const quizTotalMarks = Number(quiz.total_marks || 0);
  const quizEndMs = quiz?.scheduled_end_at ? Date.parse(String(quiz.scheduled_end_at)) : NaN;
  const isQuizFinalTimeOver =
    quiz?.status === 'completed' ||
    quiz?.status === 'cancelled' ||
    Boolean(quiz?.archived_at) ||
    (Number.isFinite(quizEndMs) && quizEndMs <= Date.now());
  if ((decision === 'approved' || decision === 'rejected') && isQuizFinalTimeOver) {
    throw new RequestError(409, 'This quiz has ended. Fullscreen exit re-entry requests can no longer be approved or rejected.');
  }
  if (decision === 'approved' && deductionMarks > quizTotalMarks) {
    throw new RequestError(400, `Deduction marks (${deductionMarks}) cannot exceed the quiz total marks (${quizTotalMarks}).`);
  }
  if (decision === 'approved') {
    const { data: permRow } = await admin
      .from('live_quiz_reopen_permissions')
      .select('student_reason, requested_at, student_requested_at')
      .eq('attempt_id', incident.attempt_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const incidentReason = String(
      incident.student_reason ||
      incident.reopen_student_reason ||
      incident.reason ||
      incident.appeal_reason ||
      permRow?.student_reason ||
      '',
    ).trim();
    const hasReasonSubmitted = Boolean(
      incidentReason ||
      incident.reason_submitted_at ||
      incident.fullscreen_reason_submitted_at ||
      permRow?.student_requested_at ||
      permRow?.requested_at,
    );
    if (!hasReasonSubmitted) {
      throw new RequestError(409, 'Student has not submitted a fullscreen exit reason; re-approval is not allowed.');
    }
  }

  const { data, error } = await admin.rpc('review_live_quiz_fullscreen_incident', {
    p_incident_id: incidentId,
    p_admin_id: userId,
    p_decision: decision,
    p_reason: reason || null,
    p_deduction_marks: decision === 'approved' ? deductionMarks : 0,
    p_confirm_change: Boolean(confirmChange),
  });

  if (error) {
    if (error.message.includes('admin_not_authorized')) {
      throw new RequestError(403, 'You are not authorized to review incidents for this college.');
    }
    if (error.message.includes('decision_change_confirmation_required')) {
      throw new RequestError(409, 'This incident has already been reviewed. Confirm the decision change before updating it.');
    }
    if (error.message.includes('QUIZ_DEADLINE_PASSED')) {
      throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
    }
    if (error.message.includes('deduction_exceeds_total_marks')) {
      throw new RequestError(400, `Deduction marks (${deductionMarks}) cannot exceed total quiz marks (${quizTotalMarks}).`);
    }
    if (error.message.includes('incident_not_found')) {
      throw new RequestError(404, 'Fullscreen violation incident not found.');
    }
    databaseError('review_live_quiz_fullscreen_incident', error, 'Fullscreen violation review could not be saved.');
  }

  const row = rpcRow(data);
  return {
    success: true,
    review: row,
    incident_id: incidentId,
    status: decision,
    deduction_marks: row?.deduction_marks ?? (decision === 'approved' ? deductionMarks : 0),
    original_score: row?.original_score ?? null,
    penalty_marks: row?.penalty_marks ?? null,
    final_score: row?.final_score ?? null,
    message:
      decision === 'approved'
        ? deductionMarks > 0
          ? `Fullscreen explanation accepted with ${deductionMarks} mark${deductionMarks === 1 ? '' : 's'} deducted. The student will resume automatically if individual quiz time remains.`
          : 'Fullscreen explanation accepted. The student will resume automatically if individual quiz time remains.'
        : 'The fullscreen exit explanation has been rejected. The attempt remains submitted.',
  };
}

async function listAttemptFullscreenIncidents(
  admin: AdminClient,
  userId: string,
  rawAttemptId: unknown,
) {
  const attemptId = requestAttemptId(rawAttemptId);
  const { data: attempt, error: attemptErr } = await admin
    .from('live_quiz_attempts')
    .select('id, quiz_id, participant_id, original_score, penalty_marks, score')
    .eq('id', attemptId)
    .maybeSingle();
  if (attemptErr) databaseError('load_attempt_incidents', attemptErr, 'Attempt incidents could not be loaded.');
  if (!attempt) throw new RequestError(404, 'The quiz attempt was not found.');

  const { data: participant } = await admin
    .from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .maybeSingle();
  const isOwner = participant?.user_id === userId;
  if (!isOwner) {
    await loadQuizForCollegeAdmin(admin, userId, attempt.quiz_id);
  }

  const [incidents, logsRes] = await Promise.all([
    loadIncidentsForAttempt(admin, attemptId),
    admin
      .from('live_quiz_security_audit_logs')
      .select('*')
      .eq('attempt_id', attemptId)
      .order('created_at', { ascending: true })
      .limit(200),
  ]);

  return {
    attempt_id: attemptId,
    original_score: nullableNumber(attempt.original_score),
    penalty_marks: Number(attempt.penalty_marks || 0),
    final_score: nullableNumber(attempt.score),
    incidents,
    audit_logs: logsRes.data || [],
  };
}

async function adminSetReopenDecision(
  admin: AdminClient,
  userId: string,
  body: Record<string, unknown>,
  defaultDecision?: LiveQuizReopenDecision,
) {
  const normalizedBody = {
    ...body,
    decision: body.decision ?? defaultDecision ?? 'approved',
  };
  if (typeof body.incident_id === 'string' && uuidPattern.test(body.incident_id) && normalizedBody.decision !== 'pending') {
    return adminReviewFullscreenIncident(admin, userId, {
      ...normalizedBody,
      incident_id: body.incident_id,
    });
  }
  const parsed = parseAdminSetReopenDecisionInput(normalizedBody);
  if (!parsed.ok) throw new RequestError(400, parsed.error);

  const { attempt_id: attemptId, decision, reason } = parsed.value;

  const attempt = await selectSingleAttemptWithPolicyFields(
    admin,
    attemptId,
    'id, quiz_id, participant_id, status, submission_reason, deadline_at, submitted_at, started_at, score',
    'load_attempt_for_reopen_decision',
    'The quiz attempt could not be verified.',
  );
  if (!attempt) throw new RequestError(404, 'The quiz attempt was not found.');

  const quiz = await loadQuizForCollegeAdmin(admin, userId, attempt.quiz_id);

  if (decision === 'approved' || decision === 'rejected') {
    const incidents = await loadIncidentsForAttempt(admin, attempt.id);
    if (incidents.length > 0) {
      return adminReviewFullscreenIncident(admin, userId, {
        incident_id: incidents[0].id,
        decision,
        reason,
        deduction_marks: body.deduction_marks ?? 0,
        confirm_change: body.confirm_change === true,
      });
    }
  }

  if (decision === 'approved') {
    throw new RequestError(409, 'Quiz attempts are final. Fullscreen explanations must be reviewed through the incident review workflow.');
  }

  const existingPermPreCheck = await loadAuthoritativeReopenPermission(admin, attempt.id);
  const preCheckUsed =
    (typeof attempt.reopen_count === 'number' && attempt.reopen_count >= 1) ||
    (typeof attempt.fullscreen_exit_count === 'number' && attempt.fullscreen_exit_count >= 2) ||
    existingPermPreCheck?.status === 'consumed';
  if (preCheckUsed) {
    throw new RequestError(
      409,
      'The one-time fullscreen violation and reopening opportunity for this attempt has already been used. Further reopening is not permitted.',
    );
  }

  const submissionCheckNow = Date.now();
  if (Number.isFinite(attemptDeadlineMs) && attemptDeadlineMs <= submissionCheckNow) {
    throw new RequestError(409, 'Your individual quiz attempt deadline has expired. The fullscreen exit reason can no longer be submitted.', 'ATTEMPT_DEADLINE_PASSED');
  }
  if (targetInc) {
    const reasonDeadlineMs = Date.parse(targetInc.reason_deadline_at);
    if (Number.isFinite(reasonDeadlineMs) && reasonDeadlineMs <= submissionCheckNow) {
      throw new RequestError(409, 'The fullscreen exit reason submission window has expired.');
    }
  }

  let rpcSuccess = false;
  let rpcRowData: any = null;
  try {
    const { data, error } = await admin.rpc('set_live_quiz_reopen_decision', {
      p_attempt_id: attemptId,
      p_admin_id: userId,
      p_target_status: decision,
      p_reason: reason || null,
    });
    if (error) {
      if (error.message.includes('one_time_reopen_already_used') || error.message.includes('reopen_permission_already_used')) {
        throw new RequestError(
          409,
          'The one-time fullscreen violation and reopening opportunity for this attempt has already been used. Further reopening is not permitted.',
        );
      }
      if (error.message.includes('QUIZ_DEADLINE_PASSED') || error.message.includes('The quiz has ended')) {
        throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
      }
      if (error.code === '23505' || error.message.includes('reopen_already_processed')) {
        throw new RequestError(409, 'An additional chance has already been processed for this attempt.');
      }
      if (error.message.includes('attempt_not_fullscreen_exit')) {
        throw new RequestError(400, 'Reopening is only permitted for attempts auto-submitted due to fullscreen exit.');
      }
      if (error.message.includes('attempt_not_submitted')) {
        throw new RequestError(400, 'Reopening can only be approved for a submitted attempt.');
      }
      if (error.message.includes('admin_not_authorized')) {
        throw new RequestError(403, 'You are not authorized to manage quiz attempts for this college.');
      }
      if (error.message.includes('attempt_has_no_remaining_time')) {
        throw new RequestError(400, 'This attempt had no remaining time when auto-submitted and cannot be reopened.');
      }
      console.warn('set_live_quiz_reopen_decision RPC returned error, proceeding with direct database fallback:', error);
    } else if (data) {
      rpcSuccess = true;
      rpcRowData = rpcRow(data);
    }
  } catch (err) {
    if (err instanceof RequestError) throw err;
    console.warn('set_live_quiz_reopen_decision RPC threw exception, proceeding with direct database fallback:', err);
  }

  if (rpcSuccess && rpcRowData) {
    return {
      success: true,
      permission: rpcRowData,
      status: rpcRowData.new_status,
      message: decision === 'rejected'
        ? 'The student reapproval request has been rejected.'
        : 'The student request has been moved to pending review.',
    };
  }

  const nowIso = new Date().toISOString();
  const cleanReason = reason?.trim() || null;

  const existingPerm = await loadAuthoritativeReopenPermission(admin, attempt.id);
  if (existingPerm?.status === 'consumed') {
    throw new RequestError(
      409,
      'The one-time fullscreen violation and reopening opportunity for this attempt has already been used. Further reopening is not permitted.',
    );
  }

  const prevStatus = existingPerm?.status || 'none';

  if (decision === 'rejected') {
    if (attempt.status === 'in_progress') {
      await admin.from('live_quiz_attempts').update({
        status: 'submitted',
        submitted_at: nowIso,
        submission_reason: 'fullscreen_exit',
        permanently_submitted: true,
      }).eq('id', attempt.id);
    } else {
      const { error: submissionFlagError } = await admin.from('live_quiz_attempts')
        .update({ permanently_submitted: true })
        .eq('id', attempt.id);
      if (submissionFlagError) {
        databaseError('set_permanent_submission_flag', submissionFlagError, 'The attempt submission state could not be updated.');
      }
    }

    let targetPermId: string;
    if (existingPerm) {
      await admin
        .from('live_quiz_reopen_permissions')
        .update({
          status: 'rejected',
          granted_by_admin_id: userId,
          admin_reason: cleanReason,
          updated_at: nowIso,
        })
        .eq('id', existingPerm.id);
      targetPermId = existingPerm.id;
    } else {
      const { data: participant } = await admin
        .from('live_quiz_participants')
        .select('id, user_id')
        .eq('id', attempt.participant_id)
        .maybeSingle();

      const { data: insertedPerm } = await admin.from('live_quiz_reopen_permissions').insert({
        attempt_id: attempt.id,
        quiz_id: quiz.id,
        participant_id: attempt.participant_id,
        student_id: participant?.user_id,
        college_id: quiz.college_id,
        granted_by_admin_id: userId,
        admin_reason: cleanReason,
        status: 'rejected',
        granted_at: nowIso,
        initial_submitted_at: attempt.submitted_at || nowIso,
        initial_submission_reason: attempt.submission_reason || 'fullscreen_exit',
      }).select('id').single();
      targetPermId = insertedPerm?.id || crypto.randomUUID();
    }

    const { error: rejectionAuditError } = await admin.from('live_quiz_security_audit_logs').insert({
      college_id: quiz.college_id,
      quiz_id: quiz.id,
      attempt_id: attempt.id,
      participant_id: attempt.participant_id,
      actor_id: userId,
      actor_role: 'admin',
      event_type: 'admin_rejected_reopening',
      details: {
        permission_id: targetPermId,
        previous_status: prevStatus,
        new_status: 'rejected',
        reason: cleanReason,
      },
      created_at: nowIso,
    });
    if (rejectionAuditError) {
      databaseError('audit_admin_rejected_reopening', rejectionAuditError, 'The rejected reopening decision could not be recorded.');
    }

    return {
      success: true,
      permission: {
        permission_id: targetPermId,
        attempt_id: attempt.id,
        quiz_id: quiz.id,
        status: 'rejected',
      },
      status: 'rejected',
      message: 'The student reapproval request has been rejected.',
    };
  }

  // decision === 'pending'
  if (attempt.status === 'in_progress') {
    await admin.from('live_quiz_attempts').update({
      status: 'submitted',
      submitted_at: nowIso,
      submission_reason: 'fullscreen_exit',
    }).eq('id', attempt.id);
  }

  let targetPermId: string;
  if (existingPerm) {
    await admin
      .from('live_quiz_reopen_permissions')
      .update({
        status: 'requested',
        granted_by_admin_id: userId,
        admin_reason: cleanReason,
        updated_at: nowIso,
      })
      .eq('id', existingPerm.id);
    targetPermId = existingPerm.id;
  } else {
    const { data: participant } = await admin
      .from('live_quiz_participants')
      .select('id, user_id')
      .eq('id', attempt.participant_id)
      .maybeSingle();

    const { data: insertedPerm } = await admin.from('live_quiz_reopen_permissions').insert({
      attempt_id: attempt.id,
      quiz_id: quiz.id,
      participant_id: attempt.participant_id,
      student_id: participant?.user_id,
      college_id: quiz.college_id,
      granted_by_admin_id: userId,
      admin_reason: cleanReason,
      status: 'requested',
      granted_at: nowIso,
      initial_submitted_at: attempt.submitted_at || nowIso,
      initial_submission_reason: attempt.submission_reason || 'fullscreen_exit',
    }).select('id').single();
    targetPermId = insertedPerm?.id || crypto.randomUUID();
  }

  const { error: pendingAuditError } = await admin.from('live_quiz_security_audit_logs').insert({
    college_id: quiz.college_id,
    quiz_id: quiz.id,
    attempt_id: attempt.id,
    participant_id: attempt.participant_id,
    actor_id: userId,
    actor_role: 'admin',
    event_type: 'admin_moved_reopening_to_pending',
    details: {
      permission_id: targetPermId,
      previous_status: prevStatus,
      new_status: 'requested',
      reason: cleanReason,
    },
    created_at: nowIso,
  });
  if (pendingAuditError) {
    databaseError('audit_admin_pending_reopening', pendingAuditError, 'The pending reopening decision could not be recorded.');
  }

  return {
    success: true,
    permission: {
      permission_id: targetPermId,
      attempt_id: attempt.id,
      quiz_id: quiz.id,
      status: 'requested',
    },
    status: 'requested',
    message: 'The student request has been moved to pending review.',
  };
}

async function adminApproveReopen(admin: AdminClient, userId: string, body: Record<string, unknown>) {
  return adminSetReopenDecision(admin, userId, body, 'approved');
}

async function adminRejectReopen(admin: AdminClient, userId: string, body: Record<string, unknown>) {
  return adminSetReopenDecision(admin, userId, body, 'rejected');
}

async function studentCheckReopen(admin: AdminClient, userId: string, rawAttemptId: unknown) {
  if (typeof rawAttemptId !== 'string' || !uuidPattern.test(rawAttemptId)) {
    throw new RequestError(400, 'A valid attempt ID is required.');
  }

  const attempt = await selectSingleAttemptWithPolicyFields(
    admin,
    rawAttemptId,
    'id, quiz_id, participant_id, status, started_at, deadline_at, submitted_at, submission_reason',
    'load_student_attempt_check',
    'Quiz attempt could not be verified.',
  );
  if (!attempt) throw new RequestError(404, 'Quiz attempt not found.');

  const { data: participant } = await admin
    .from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .maybeSingle();
  if (!participant || participant.user_id !== userId) {
    throw new RequestError(403, 'You are not authorized to access this attempt.');
  }

  const { data: quiz } = await admin
    .from('live_quizzes')
    .select('id, title, scheduled_end_at, attempt_duration_minutes, status, archived_at')
    .eq('id', attempt.quiz_id)
    .maybeSingle();

  const nowMs = Date.now();
  const { latestIncident, isQuizOver, remainingSeconds, perm, policy } =
    await buildAttemptIncidentPolicy(admin, attempt, quiz, nowMs);

  if (policy.incident_status === 'approved' || policy.reopen_status === 'granted') {
    const resumable = !isQuizOver && remainingSeconds > 0 && !latestIncident?.reentry_resumed_at;
    const adminReason = latestIncident?.admin_decision_reason || (perm?.admin_reason as string) || null;
    const deduction = Number(latestIncident?.deduction_marks || 0);
    const message = resumable
      ? `${deduction > 0 ? `Re-entry approved with ${deduction} mark${deduction === 1 ? '' : 's'} deducted.` : 'Re-entry approved.'} Your quiz is resuming now.${adminReason ? ` Admin note: ${adminReason}` : ''}`
      : `The approved re-entry can no longer resume because your individual quiz time has expired.${adminReason ? ` Admin note: ${adminReason}` : ''}`;
    if (!resumable && latestIncident && !latestIncident.reentry_resumed_at) {
      const nowIso = new Date(nowMs).toISOString();
      await admin.from('live_quiz_fullscreen_incidents').update({ status: 'expired', updated_at: nowIso }).eq('id', latestIncident.id);
      await admin.from('live_quiz_reopen_permissions').update({ status: 'expired', updated_at: nowIso }).eq('attempt_id', attempt.id).eq('status', 'granted');
    }
    return {
      ...policy,
      eligible: resumable,
      status: resumable ? 'approved' : 'expired',
      incident_status: resumable ? 'approved' : 'expired',
      reopen_status: resumable ? 'granted' : 'expired',
      reopen_available: resumable,
      permanently_submitted: !resumable,
      quiz_id: attempt.quiz_id,
      quiz_title: quiz?.title || 'Quiz',
      remaining_seconds: remainingSeconds,
      admin_reason: adminReason,
      granted_at: latestIncident?.reentry_approved_at || perm?.granted_at,
      notification_message: message,
      message,
      server_now: new Date(nowMs).toISOString(),
    };
  }

  if (!policy.reopen_available) {
    if (perm && perm.status === 'granted' && (isQuizOver || remainingSeconds <= 0) && !latestIncident) {
      await admin.from('live_quiz_reopen_permissions').update({ status: 'expired' }).eq('id', perm.id);
    }

    const status = policy.reopen_status || 'none';
    const adminReason = latestIncident?.admin_decision_reason || (perm?.admin_reason as string) || null;
    const statusMessage = policy.notification_message || (
      policy.reopen_opportunity_used
        ? 'This fullscreen violation reopening opportunity has already been used.'
        : status === 'requested'
          ? 'Your reason has been submitted and is waiting for admin review.'
          : status === 'rejected'
            ? 'Your re-entry request has been rejected by the administrator.'
            : status === 'expired'
              ? 'Your reason submission deadline has expired. Your incident is marked for administrator review.'
              : 'No reopening permission has been granted.'
    );
    const message = `${statusMessage}${adminReason ? ` Admin note: ${adminReason}` : ''}`;
    return {
      eligible: false,
      status,
      fullscreen_exit_count: policy.fullscreen_exit_count,
      fullscreen_reason_submitted: policy.fullscreen_reason_submitted,
      reopen_count: policy.reopen_count,
      permanently_submitted: policy.permanently_submitted,
      reopen_opportunity_used: policy.reopen_opportunity_used,
      can_submit_reopen_reason: policy.can_submit_reopen_reason,
      incident_id: policy.incident_id,
      incident_number: policy.incident_number,
      incident_status: policy.incident_status,
      fullscreen_exited_at: policy.fullscreen_exited_at,
      reason_deadline_at: policy.reason_deadline_at,
      reason_submitted_at: policy.reason_submitted_at,
      elapsed_seconds: policy.elapsed_seconds,
      elapsed_duration_label: policy.elapsed_duration_label,
      submitted_within_deadline: policy.submitted_within_deadline,
      deduction_marks: policy.deduction_marks,
      admin_reason: adminReason,
      server_now: new Date(nowMs).toISOString(),
      notification_message: message,
      message,
    };
  }

  return {
    eligible: true,
    status: 'granted',
    quiz_id: attempt.quiz_id,
    quiz_title: quiz?.title || 'Quiz',
    remaining_seconds: remainingSeconds,
    admin_reason: latestIncident?.admin_decision_reason || (perm?.admin_reason as string) || null,
    granted_at: latestIncident?.reentry_approved_at || perm?.granted_at,
    fullscreen_exit_count: policy.fullscreen_exit_count,
    fullscreen_reason_submitted: policy.fullscreen_reason_submitted,
    reopen_count: policy.reopen_count,
    permanently_submitted: policy.permanently_submitted,
    reopen_opportunity_used: policy.reopen_opportunity_used,
    can_submit_reopen_reason: policy.can_submit_reopen_reason,
    incident_id: policy.incident_id,
    incident_number: policy.incident_number,
    incident_status: policy.incident_status,
    fullscreen_exited_at: policy.fullscreen_exited_at,
    reason_deadline_at: policy.reason_deadline_at,
    reason_submitted_at: policy.reason_submitted_at,
    elapsed_seconds: policy.elapsed_seconds,
    elapsed_duration_label: policy.elapsed_duration_label,
    submitted_within_deadline: policy.submitted_within_deadline,
    deduction_marks: policy.deduction_marks,
    notification_message: policy.notification_message,
    server_now: new Date(nowMs).toISOString(),
  };
}

async function studentReopenAttempt(admin: AdminClient, userId: string, rawAttemptId: unknown) {
  if (typeof rawAttemptId !== 'string' || !uuidPattern.test(rawAttemptId)) {
    throw new RequestError(400, 'A valid attempt ID is required.');
  }
  const attempt = await selectSingleAttemptWithPolicyFields(
    admin,
    rawAttemptId,
    'id, quiz_id, participant_id, status, submission_reason, deadline_at',
    'load_student_attempt_reopen',
    'The quiz attempt could not be verified.',
  );
  if (!attempt) throw new RequestError(404, 'Quiz attempt not found.');
  const { data: participant } = await admin
    .from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .maybeSingle();
  if (!participant || participant.user_id !== userId) {
    throw new RequestError(403, 'You are not authorized to resume this attempt.');
  }
  const individualDeadlineMs = attempt.deadline_at ? Date.parse(attempt.deadline_at) : NaN;
  if (attempt.status !== 'in_progress' && Number.isFinite(individualDeadlineMs) && individualDeadlineMs <= Date.now()) {
    throw new RequestError(409, 'The individual quiz attempt deadline has expired.');
  }

  const { data, error } = await admin.rpc('reopen_live_quiz_attempt', {
    p_attempt_id: attempt.id,
    p_user_id: userId,
  });
  if (error) {
    if (error.message.includes('not_authorized')) throw new RequestError(403, 'You are not authorized to resume this attempt.');
    if (error.message.includes('reopen_permission_rejected')) throw new RequestError(409, 'The administrator rejected this fullscreen exit appeal.');
    if (error.message.includes('reopen_permission_pending')) throw new RequestError(409, 'The fullscreen exit appeal is still awaiting administrator review.');
    if (error.message.includes('reopening_expired') || error.message.includes('quiz_already_ended')) throw new RequestError(409, 'The individual quiz attempt deadline has expired.');
    if (error.message.includes('reopen_permission_not_valid')) throw new RequestError(409, 'This fullscreen exit appeal has not been approved.');
    databaseError('reopen_live_quiz_attempt', error, 'The approved quiz attempt could not be resumed.');
  }
  const row = rpcRow(data);
  if (!row || row.status !== 'in_progress') {
    return {
      success: false,
      status: row?.status || 'expired',
      deadline_at: row?.deadline_at || null,
      remaining_seconds: Number(row?.remaining_seconds || 0),
    };
  }
  return {
    success: true,
    attempt_id: row.attempt_id || attempt.id,
    status: 'in_progress',
    deadline_at: row.deadline_at,
    remaining_seconds: Number(row.remaining_seconds || 0),
  };
}

async function studentRequestReopen(admin: AdminClient, userId: string, rawInput: unknown) {
  const parsed = parseStudentRequestReopenInput(rawInput);
  if (!parsed.ok) {
    throw new RequestError(400, parsed.error);
  }
  const { attempt_id: attemptId, reason } = parsed.value;

  const attempt = await selectSingleAttemptWithPolicyFields(
    admin,
    attemptId,
    'id, quiz_id, participant_id, status, deadline_at, submitted_at, started_at, score, submission_reason',
    'load_student_attempt_request_reopen',
    'Quiz attempt could not be verified.',
  );
  if (!attempt) throw new RequestError(404, 'Quiz attempt not found.');

  const { data: participant } = await admin
    .from('live_quiz_participants')
    .select('id, user_id')
    .eq('id', attempt.participant_id)
    .maybeSingle();
  if (!participant || participant.user_id !== userId) {
    throw new RequestError(403, 'You are not authorized to request reopening for this attempt.');
  }

  const { data: quiz } = await admin
    .from('live_quizzes')
    .select('id, college_id, status, attempt_duration_minutes, scheduled_end_at, archived_at')
    .eq('id', attempt.quiz_id)
    .maybeSingle();

  const nowMs = Date.now();
  const quizEndMs = quiz?.scheduled_end_at ? Date.parse(quiz.scheduled_end_at) : NaN;
  const isQuizOver = quiz?.status === 'completed' || quiz?.status === 'cancelled' || quiz?.status === 'archived' ||
    Boolean(quiz?.archived_at) ||
    (Number.isFinite(quizEndMs) && quizEndMs <= nowMs);

  if (isQuizOver) {
    throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
  }
  const attemptDeadlineMs = attempt.deadline_at ? Date.parse(attempt.deadline_at) : NaN;
  if (Number.isFinite(attemptDeadlineMs) && attemptDeadlineMs <= nowMs) {
    throw new RequestError(409, 'Your individual quiz attempt deadline has expired. The fullscreen exit reason can no longer be submitted.', 'ATTEMPT_DEADLINE_PASSED');
  }

  if (attempt.status !== 'submitted') {
    throw new RequestError(400, 'Reopening can only be requested for submitted attempts.');
  }
  if (attempt.submission_reason && attempt.submission_reason !== 'fullscreen_exit') {
    throw new RequestError(400, 'Reopening can only be requested for attempts submitted due to fullscreen exit.');
  }

  const incidents = await loadIncidentsForAttempt(admin, attemptId);
  const requestedIncidentId =
    isRecord(rawInput) && typeof rawInput.incident_id === 'string' && uuidPattern.test(rawInput.incident_id)
      ? rawInput.incident_id
      : incidents[0]?.id || null;
  const targetInc = incidents.find((i) => i.id === requestedIncidentId) || incidents[0] || null;

  if (targetInc) {
    const reasonDeadlineMs = Date.parse(targetInc.reason_deadline_at);
    if (targetInc.status === 'expired' || (Number.isFinite(reasonDeadlineMs) && reasonDeadlineMs <= nowMs)) {
      throw new RequestError(409, 'The fullscreen exit reason submission window has expired.');
    }
    if (targetInc.reason_submitted_at) {
      throw new RequestError(409, 'You have already submitted an explanation for this fullscreen exit incident.');
    }
    if (targetInc.status === 'approved') {
      throw new RequestError(409, 'Your re-entry request has already been approved for this incident.');
    }
    if (targetInc.status === 'rejected') {
      throw new RequestError(409, 'Your re-entry request was rejected by the administrator.');
    }
  } else {
    const existingPerm = await loadAuthoritativeReopenPermission(admin, attemptId);
    if (
      Boolean(attempt.permanently_submitted) ||
      (typeof attempt.reopen_count === 'number' && attempt.reopen_count >= 1) ||
      (typeof attempt.fullscreen_exit_count === 'number' && attempt.fullscreen_exit_count >= 2) ||
      existingPerm?.status === 'consumed'
    ) {
      throw new RequestError(
        409,
        'Your quiz has been permanently submitted because your one-time fullscreen violation opportunity has already been used.',
      );
    }
    if (Boolean(attempt.fullscreen_reason_submitted) || existingPerm?.status === 'requested') {
      throw new RequestError(
        409,
        'You have already submitted a fullscreen exit reason for this quiz attempt. Only one explanation is permitted per attempt.',
      );
    }
    if (existingPerm?.status === 'granted') {
      throw new RequestError(
        409,
        'Your one-time reopening request has already been approved for this attempt.',
      );
    }
    if (existingPerm?.status === 'rejected') {
      throw new RequestError(
        409,
        'Your one-time reopening request was declined by the administrator. No additional appeals are permitted.',
      );
    }
    if (existingPerm?.status === 'expired') {
      throw new RequestError(
        409,
        'Your reopening opportunity has expired. No additional appeals are permitted.',
      );
    }
  }

  let rpcSuccess = false;
  let rpcRowData: any = null;
  try {
    const { data, error } = await admin.rpc('request_live_quiz_reopening', {
      p_attempt_id: attemptId,
      p_student_id: userId,
      p_reason: reason,
      p_incident_id: requestedIncidentId,
    });

    if (error) {
      if (error.message.includes('one_time_reopen_already_used') || error.message.includes('reopen_permission_already_used')) {
        throw new RequestError(
          409,
          'Your quiz has been permanently submitted because this fullscreen violation opportunity has already been used.',
        );
      } else if (
        error.code === '23505' ||
        error.message.includes('reason_already_submitted') ||
        error.message.includes('reopen_request_pending') ||
        error.message.includes('reopen_already_pending')
      ) {
        throw new RequestError(
          409,
          'You have already submitted an explanation for this fullscreen exit incident.',
        );
      } else if (error.message.includes('reopen_already_granted')) {
        throw new RequestError(409, 'Your re-entry request has already been approved for this incident.');
      } else if (error.message.includes('reopen_already_rejected')) {
        throw new RequestError(409, 'Your re-entry request was rejected by the administrator.');
      } else if (error.message.includes('reopening_expired') || error.message.includes('quiz_deadline_passed') || error.message.includes('quiz_already_ended') || error.message.includes('QUIZ_DEADLINE_PASSED')) {
        throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
      } else if (error.message.includes('attempt_not_submitted')) {
        throw new RequestError(400, 'Reopening can only be requested for submitted attempts.');
      } else if (error.message.includes('attempt_not_fullscreen_exit')) {
        throw new RequestError(400, 'Reopening can only be requested for attempts submitted due to fullscreen exit.');
      } else if (error.message.includes('attempt_has_no_remaining_time')) {
        throw new RequestError(400, 'This attempt had no remaining time when auto-submitted and cannot be reopened.');
      } else if (error.message.includes('incident_not_found')) {
        throw new RequestError(404, 'No active fullscreen incident found for this attempt.');
      } else {
        console.warn('request_live_quiz_reopening RPC returned error, proceeding with direct database fallback:', error);
      }
    } else if (data) {
      rpcSuccess = true;
      rpcRowData = Array.isArray(data) ? data[0] : data;
    }
  } catch (err) {
    if (err instanceof RequestError) throw err;
    console.warn('request_live_quiz_reopening RPC threw exception, proceeding with direct database fallback:', err);
  }

  if (rpcSuccess && rpcRowData) {
    const withinDeadline = rpcRowData.submitted_within_deadline !== false;
    const elapsedSecs = typeof rpcRowData.elapsed_seconds === 'number' ? rpcRowData.elapsed_seconds : null;
    const incStatus = rpcRowData.status === 'expired' || !withinDeadline ? 'expired' : 'pending_review';
    return {
      success: true,
      permission_id: rpcRowData.permission_id || null,
      incident_id: rpcRowData.incident_id || requestedIncidentId,
      status: rpcRowData.status || 'requested',
      incident_status: incStatus,
      student_reason: reason,
      reason_submitted_at: rpcRowData.requested_at || null,
      elapsed_seconds: elapsedSecs,
      elapsed_duration_label: elapsedSecs !== null ? formatElapsedDuration(elapsedSecs) : null,
      submitted_within_deadline: withinDeadline,
      reason_deadline_at: rpcRowData.reason_deadline_at || targetInc?.reason_deadline_at || null,
      message: buildStudentIncidentNotificationMessage({
        incidentStatus: incStatus,
        reasonSubmittedAt: rpcRowData.requested_at || new Date().toISOString(),
        submittedWithinDeadline: withinDeadline,
      }) || 'Your reason has been submitted and is waiting for admin review.',
    };
  }

  const fallbackNow = Date.now();
  if (Number.isFinite(attemptDeadlineMs) && attemptDeadlineMs <= fallbackNow) {
    throw new RequestError(409, 'Your individual quiz attempt deadline has expired. The fullscreen exit reason can no longer be submitted.', 'ATTEMPT_DEADLINE_PASSED');
  }
  if (targetInc) {
    const reasonDeadlineMs = Date.parse(targetInc.reason_deadline_at);
    if (Number.isFinite(reasonDeadlineMs) && reasonDeadlineMs <= fallbackNow) {
      throw new RequestError(409, 'The fullscreen exit reason submission window has expired.');
    }
  }

  const fallbackPermCheck = await loadAuthoritativeReopenPermission(admin, attemptId);
  if (fallbackPermCheck) {
    throw new RequestError(
      409,
      'You have already used your one-time fullscreen exit explanation opportunity for this attempt.',
    );
  }

  if (isQuizOver) {
    throw new RequestError(409, 'The quiz has ended. No further attempts, reapprovals or extensions are permitted.', 'QUIZ_DEADLINE_PASSED');
  }

  const nowIso = new Date().toISOString();
  const remainingSecs = computeRemainingSecondsForAttempt(attempt, quiz, null, nowMs);

  if (remainingSecs <= 0) {
    throw new RequestError(400, 'This attempt had no remaining time when auto-submitted and cannot be reopened.');
  }

  const { data: insertedPerm, error: insertError } = await admin
    .from('live_quiz_reopen_permissions')
    .insert({
      attempt_id: attempt.id,
      quiz_id: attempt.quiz_id,
      participant_id: attempt.participant_id,
      student_id: userId,
      college_id: quiz?.college_id,
      student_reason: reason,
      status: 'requested',
      requested_at: nowIso,
      granted_at: nowIso,
      initial_submitted_at: attempt.submitted_at || nowIso,
      initial_score: attempt.score,
      initial_submission_reason: attempt.submission_reason || 'fullscreen_exit',
      preserved_remaining_seconds: remainingSecs,
    })
    .select('id')
    .single();

  if (insertError) {
    if (insertError.code === '23505') {
      throw new RequestError(
        409,
        'You have already submitted a fullscreen exit reason for this quiz attempt. Only one explanation is permitted per attempt.',
      );
    }
    databaseError('insert_student_request_reopen', insertError, 'The quiz attempt reopening could not be requested.');
  }

  const { error: requestFlagError } = await admin
    .from('live_quiz_attempts')
    .update({
      fullscreen_reason_submitted: true,
      fullscreen_reason_submitted_at: nowIso,
    })
    .eq('id', attempt.id);
  if (requestFlagError) {
    databaseError('mark_fullscreen_reason_submitted', requestFlagError, 'The attempt request could not be recorded.');
  }

  if (targetInc) {
    const reasonDeadlineMs = Date.parse(targetInc.reason_deadline_at);
    const submittedWithinDeadline = !Number.isFinite(reasonDeadlineMs) || Date.parse(nowIso) <= reasonDeadlineMs;
    const incidentStatus = submittedWithinDeadline ? 'pending_review' : 'expired';
    const { error: incidentUpdateError } = await admin
      .from('live_quiz_fullscreen_incidents')
      .update({
        student_reason: reason,
        reason_submitted_at: nowIso,
        elapsed_seconds: Math.max(0, Math.floor((Date.parse(nowIso) - Date.parse(targetInc.fullscreen_exited_at)) / 1000)),
        submitted_within_deadline: submittedWithinDeadline,
        status: incidentStatus,
        updated_at: nowIso,
      })
      .eq('id', targetInc.id);
    if (incidentUpdateError) {
      databaseError('update_fullscreen_incident_reason', incidentUpdateError, 'The fullscreen exit reason could not be attached to its incident.');
    }
  }

  const { error: studentRequestAuditError } = await admin.from('live_quiz_security_audit_logs').insert({
    college_id: quiz?.college_id,
    quiz_id: attempt.quiz_id,
    attempt_id: attempt.id,
    participant_id: attempt.participant_id,
    student_id: userId,
    actor_id: userId,
    actor_role: 'student',
    event_type: 'student_requested_reopen',
    details: {
      permission_id: insertedPerm.id,
      student_reason: reason,
      preserved_remaining_seconds: remainingSecs,
    },
    created_at: nowIso,
  });
  if (studentRequestAuditError) {
    databaseError('audit_student_requested_reopen', studentRequestAuditError, 'The student reopening request could not be audited.');
  }

  return {
    success: true,
    permission_id: insertedPerm.id,
    status: 'requested',
    incident_id: targetInc?.id || requestedIncidentId,
    incident_status: targetInc && Date.parse(nowIso) > Date.parse(targetInc.reason_deadline_at) ? 'expired' : 'pending_review',
    student_reason: reason,
    reason_submitted_at: nowIso,
    message: 'Your request to reopen the quiz has been submitted to the administrator.',
  };
}

async function listSecurityAuditLogs(admin: AdminClient, userId: string, quizId: string, attemptId?: unknown) {
  await loadQuizForAdmin(admin, userId, quizId);
  let query = admin
    .from('live_quiz_security_audit_logs')
    .select('*')
    .eq('quiz_id', quizId)
    .order('created_at', { ascending: true });
  if (typeof attemptId === 'string' && uuidPattern.test(attemptId)) {
    query = query.eq('attempt_id', attemptId);
  }
  const { data, error } = await query.limit(200);
  if (error) databaseError('load_security_audit_logs', error, 'Security audit logs could not be loaded.');
  return { audit_logs: data || [] };
}

async function listAdminFullscreenEventHistory(admin: AdminClient, collegeIds: string[]) {
  if (!collegeIds.length) return { events: [] };
  const { data, error } = await admin.from('live_quiz_security_audit_logs')
    .select('*')
    .in('college_id', collegeIds)
    .in('event_type', [
      'fullscreen_entered',
      'fullscreen_exit_detected',
      'visibility_changed',
      'automatic_submission_started',
      'automatic_submission_confirmed',
      'automatic_submission_failed',
      'automatic_submission_confirmation_uncertain',
      'fullscreen_exit',
      'auto_submitted',
      'session_timed_out',
    ])
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) databaseError('load_admin_fullscreen_event_history', error, 'Fullscreen event history could not be loaded.');
  return { events: data || [] };
}

/* ========================================================================
   Admin account profile helpers
   ======================================================================== */

async function adminUpdateProfile(
  admin: AdminClient,
  callerId: string,
  rawInput: unknown
): Promise<AdminUpdateProfileOutput> {
  const { data: authUser, error: authError } = await admin.auth.admin.getUserById(callerId);
  if (authError || !authUser.user) throw new RequestError(401, 'Authenticated user not found.');
  if (authUser.user.app_metadata?.account_role === 'student' || authUser.user.user_metadata?.role === 'student') {
    throw new RequestError(403, 'This account is registered as a student. Please use Student Login.');
  }

  const parsed = parseAdminUpdateProfileInput(rawInput);
  if (!parsed.ok) {
    throw new RequestError(400, parsed.error);
  }
  const { full_name, department, admin_id, college_id } = parsed.value;

  const { data: account, error: accountError } = await admin.from('admin_accounts')
    .select('college_id')
    .eq('user_id', callerId)
    .maybeSingle();
  if (accountError) databaseError('load_admin_account', accountError, 'Administrator account could not be verified.');
  if (!account?.college_id) throw new RequestError(403, 'The administrator account has no registered college association.');
  if (college_id && college_id !== account.college_id) {
    throw new RequestError(403, 'The registered college association cannot be changed from Admin Profile.');
  }

  const { data: duplicate } = await admin
    .from('admin_accounts')
    .select('user_id')
    .ilike('admin_id', admin_id)
    .neq('user_id', callerId)
    .maybeSingle();

  if (duplicate) {
    throw new RequestError(409, `Admin ID "${admin_id}" is already assigned to another administrator.`);
  }

  const { error: profileError } = await admin
    .from('profiles')
    .update({
      name: full_name,
      department: department,
      updated_at: new Date().toISOString(),
    })
    .eq('id', callerId);

  if (profileError) {
    databaseError('update_admin_profile', profileError, 'Admin profile details could not be saved.');
  }

  const { error: accountUpdateError } = await admin.from('admin_accounts')
    .update({ admin_id, full_name, department, updated_at: new Date().toISOString() })
    .eq('user_id', callerId);
  if (accountUpdateError) databaseError('update_admin_account_profile', accountUpdateError, 'Administrator profile details could not be saved.');

  await admin.auth.admin.updateUserById(callerId, {
    user_metadata: {
      ...authUser.user.user_metadata,
      full_name: full_name,
      department: department,
      admin_id: admin_id,
    },
  });

  return {
    success: true,
    message: 'Administrator profile updated successfully.',
    full_name,
    department,
    admin_id,
    identity_complete: true,
  };
}

async function adminResolveIdentifier(admin: AdminClient, identifier: string): Promise<{ email: string; admin_id?: string }> {
  const clean = (identifier || '').trim();
  if (!clean) throw new RequestError(400, 'Identifier is required.');
  if (clean.includes('@')) {
    const cleanEmail = clean.toLowerCase();
    const { data: profileByEmail } = await admin.from('profiles')
      .select('id, usn')
      .ilike('email', cleanEmail)
      .maybeSingle();
    if (profileByEmail?.id) {
      const { data: account } = await admin.from('admin_accounts')
        .select('user_id')
        .eq('user_id', profileByEmail.id)
        .maybeSingle();
      if (!account) {
        throw new RequestError(403, 'This account is registered as a student. Please use Student Login.');
      }
    }
    return { email: cleanEmail };
  }
  const normalized = normalizeAdminId(clean);

  const { data: studentMatch } = await admin.from('profiles')
    .select('id, usn')
    .ilike('usn', clean)
    .maybeSingle();

  if (studentMatch) {
    throw new RequestError(403, 'This account is registered as a student. Please use Student Login.');
  }

  const { data: account } = await admin.from('admin_accounts')
    .select('user_id, admin_id')
    .ilike('admin_id', normalized)
    .maybeSingle();

  const targetUserId = account?.user_id;
  if (!targetUserId) {
    throw new RequestError(404, `No administrator account found with Admin ID "${clean}".`);
  }

  const { data: authUser, error: authError } = await admin.auth.admin.getUserById(targetUserId);
  if (authError || !authUser?.user?.email) {
    throw new RequestError(404, `Administrator account email could not be resolved for Admin ID "${clean}".`);
  }
  if (authUser.user.app_metadata?.account_role === 'student' || authUser.user.user_metadata?.role === 'student') {
    throw new RequestError(403, 'This account is registered as a student. Please use Student Login.');
  }
  return { email: authUser.user.email.toLowerCase(), admin_id: account?.admin_id || normalized };
}

async function adminCheckIdAvailable(admin: AdminClient, adminId: string): Promise<{ available: boolean }> {
  const clean = (adminId || '').trim();
  if (!clean || clean.length < 3) return { available: false };
  const normalized = normalizeAdminId(clean);

  const { data: existing } = await admin.from('admin_accounts')
    .select('user_id')
    .ilike('admin_id', normalized)
    .maybeSingle();
  if (existing) return { available: false };

  return { available: true };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return response(request, {}, 204);
  if (request.method !== 'POST') return response(request, { error: 'Method not allowed.' }, 405);

  const requestId = crypto.randomUUID();
  let currentAction: string | null = null;
  let currentUserId: string | null = null;
  try {
    let requestBody: unknown;
    try {
      requestBody = await request.json();
    } catch {
      return response(request, { error: 'Request body must be valid JSON.' }, 400);
    }
    const body = record(requestBody);
    if (!body || typeof body.action !== 'string') {
      return response(request, { error: 'A valid Live Quiz Arena action is required.' }, 400);
    }
    const admin = serviceClient();
    const action = body.action;
    currentAction = action;

    // Public / unauthenticated actions:
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminResolveIdentifier) {
      const identifier = typeof body.identifier === 'string' ? body.identifier : '';
      return response(request, await adminResolveIdentifier(admin, identifier));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminCheckIdAvailable) {
      const adminId = typeof body.admin_id === 'string' ? body.admin_id : '';
      return response(request, await adminCheckIdAvailable(admin, adminId));
    }

    const authorization = request.headers.get('Authorization');
    if (!authorization) return response(request, { error: 'Sign in to use Live Quiz Arena.' }, 401);

    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const token = authorization.replace(/^Bearer\s+/i, '').trim();
    if (!token || (anonKey && token === anonKey)) {
      return response(request, { error: 'Sign in to use Live Quiz Arena.' }, 401);
    }

    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth?.user) return response(request, { error: 'Your session is invalid. Sign in again.' }, 401);
    currentUserId = auth.user.id;

    const accountRole = auth.user.app_metadata?.account_role;
    const isStudentAction = [
      LIVE_QUIZ_ARENA_ACTIONS.listAvailableQuizzes,
      LIVE_QUIZ_ARENA_ACTIONS.joinQuiz,
      LIVE_QUIZ_ARENA_ACTIONS.joinAvailableQuiz,
      LIVE_QUIZ_ARENA_ACTIONS.getWaitingRoom,
      LIVE_QUIZ_ARENA_ACTIONS.beginAttempt,
      LIVE_QUIZ_ARENA_ACTIONS.getAttempt,
      LIVE_QUIZ_ARENA_ACTIONS.saveAttemptResponse,
      LIVE_QUIZ_ARENA_ACTIONS.submitQuestionAnswer,
      LIVE_QUIZ_ARENA_ACTIONS.submitAttempt,
      LIVE_QUIZ_ARENA_ACTIONS.recordFullscreenEvent,
      LIVE_QUIZ_ARENA_ACTIONS.studentResults,
      LIVE_QUIZ_ARENA_ACTIONS.studentResultDetail,
      LIVE_QUIZ_ARENA_ACTIONS.studentGetAcademicRequest,
      LIVE_QUIZ_ARENA_ACTIONS.studentSubmitAcademicRequest,
      LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen,
      LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt,
      LIVE_QUIZ_ARENA_ACTIONS.studentRequestReopen,
    ].includes(action as any);

    if (isStudentAction && accountRole === 'admin') {
      throw new RequestError(403, 'This account is registered as an administrator. Please use Admin Login.');
    }
    if (isStudentAction && accountRole !== 'student') {
      throw new RequestError(403, 'A registered student account is required for this operation.');
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.recordFullscreenEvent) {
      return response(request, await persistFullscreenAuditEvent(
        admin,
        auth.user.id,
        body.attempt_id,
        body.event_type,
        body.details,
        requestId,
      ));
    }

    // Shared action accessible by both attempt-owning students and college admins
    if (action === LIVE_QUIZ_ARENA_ACTIONS.listAttemptFullscreenIncidents) {
      if (accountRole === 'admin') {
        await requireAdminSecretSession(admin, auth.user.id, token);
        await loadAdminCollegeId(admin, auth.user.id, requestId);
      } else if (accountRole !== 'student') {
        throw new RequestError(403, 'A verified account is required for this operation.');
      }
      return response(
        request,
        await listAttemptFullscreenIncidents(admin, auth.user.id, body.attempt_id),
      );
    }

    const isAdminAction = !isStudentAction && action !== LIVE_QUIZ_ARENA_ACTIONS.provisionStudentProfile;
    if (isAdminAction && accountRole !== 'admin') {
      throw new RequestError(403, 'A verified Admin account is required for this operation.');
    }
    const retiredMembershipActions = new Set([
      'admin_invite',
      'admin_register',
      'admin_approve',
      'admin_revoke',
      'admin_list_pending',
      'admin_generate_secret',
      'admin_get_secret_options',
      'admin_select_secret',
      'admin_get_secret_status',
      'admin_change_secret',
      'admin_verify_secret',
      'admin_verify_secret_key_recovery',
      'admin_reset_secret_key_recovery',
    ]);
    if (retiredMembershipActions.has(action)) {
      throw new RequestError(404, 'This legacy Admin membership workflow is no longer supported.');
    }
    if (isAdminAction) {
      await requireAdminSecretSession(admin, auth.user.id, token);
    }

    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminContext) {
      const collegeId = typeof body.college_id === 'string' ? body.college_id : undefined;
      return response(request, await adminContext(admin, auth.user.id, collegeId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminUpdateProfile) {
      return response(request, await adminUpdateProfile(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.listAvailableQuizzes) {
      return response(request, await listAvailableQuizzes(admin, auth.user.id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.joinQuiz) {
      return response(request, await joinQuiz(admin, auth.user.id, body.join_code || body.quiz_code || body.live_quiz_code, body.usn, requestId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.joinAvailableQuiz) {
      return response(request, await joinAvailableQuiz(admin, auth.user.id, body.quiz_id, body.usn, body.join_code, requestId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.getWaitingRoom) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await getWaitingRoom(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.beginAttempt) {
      return response(request, await beginAttempt(admin, auth.user.id, body.quiz_id, requestId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.getAttempt) {
      return response(request, await getAttempt(admin, auth.user.id, body.quiz_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.saveAttemptResponse) {
      return response(request, await saveAttemptResponse(
        admin,
        auth.user.id,
        body.attempt_id,
        body.question_id,
        body.selected_option,
      ));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.submitQuestionAnswer) {
      return response(request, await submitQuestionAnswer(
        admin,
        auth.user.id,
        body.attempt_id,
        body.question_id,
        body.selected_option,
      ));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.submitAttempt) {
      return response(request, await submitAttempt(admin, auth.user.id, body.attempt_id, body.reason, requestId, body.diagnostic_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentResults) {
      return response(request, await getStudentQuizResults(admin, auth.user.id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentResultDetail) {
      return response(request, await getStudentResultDetail(admin, auth.user.id, body.quiz_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentGetAcademicRequest) {
      return response(request, await studentGetAcademicRequest(admin, auth.user.id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentSubmitAcademicRequest) {
      return response(request, await studentSubmitAcademicRequest(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.provisionStudentProfile) {
      return response(request, await provisionStudentProfile(admin, auth.user.id, body.student));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentCheckReopen) {
      return response(request, await studentCheckReopen(admin, auth.user.id, body.attempt_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentReopenAttempt) {
      return response(request, await studentReopenAttempt(admin, auth.user.id, body.attempt_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.studentRequestReopen) {
      return response(request, await studentRequestReopen(admin, auth.user.id, body));
    }

    const registeredCollegeId = await loadAdminCollegeId(admin, auth.user.id);
    const collegeIds = [registeredCollegeId];

    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequests) {
      return response(request, await adminListStudentRequests(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminApproveStudentRequest) {
      return response(request, await adminApproveStudentRequest(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminRejectStudentRequest) {
      return response(request, await adminRejectStudentRequest(admin, auth.user.id, body));
    }
    if (
      action === LIVE_QUIZ_ARENA_ACTIONS.adminResetStudentRequestPending ||
      action === 'admin_reset_student_request_pending' ||
      action === 'reset_student_request_pending'
    ) {
      return response(request, await adminSetStudentCohortStatus(admin, auth.user.id, body, 'pending'));
    }
    if (
      action === LIVE_QUIZ_ARENA_ACTIONS.adminSetStudentCohortStatus ||
      action === 'admin_set_student_cohort_status' ||
      action === 'set_student_cohort_status'
    ) {
      return response(request, await adminSetStudentCohortStatus(admin, auth.user.id, body));
    }
    if (
      action === LIVE_QUIZ_ARENA_ACTIONS.adminListStudentRequestAuditLogs ||
      action === 'admin_list_student_request_audit_logs' ||
      action === 'list_student_request_audit_logs'
    ) {
      return response(request, await adminListStudentRequestAuditLogs(admin, auth.user.id, body));
    }

    if (action === LIVE_QUIZ_ARENA_ACTIONS.dashboard) {
      const page = typeof body?.page === 'number' && body.page > 0 ? Math.floor(body.page) : 1;
      const pageSize = typeof body?.page_size === 'number' && body.page_size > 0 ? Math.min(Math.floor(body.page_size), 50) : 5;
      return response(request, await dashboard(admin, collegeIds, auth.user.id, page, pageSize));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.listQuizzes) {
      const collegeId = typeof body.college_id === 'string' ? body.college_id : null;
      return response(request, await listQuizzes(admin, auth.user.id, collegeId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.listArchivedQuizzes) {
      const collegeId = typeof body.college_id === 'string' ? body.college_id : null;
      return response(request, await listArchivedQuizzes(admin, auth.user.id, collegeId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.listRegisteredColleges) {
      return response(request, await listRegisteredColleges(admin));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.audienceOptions) {
      const adminCollegeId = await loadAdminCollegeId(admin, auth.user.id);
      const requestedCollegeId = typeof body.college_id === 'string' ? body.college_id.trim() : '';
      if (requestedCollegeId && normalizeLiveQuizValue(requestedCollegeId) !== normalizeLiveQuizValue(adminCollegeId)) {
        throw new RequestError(403, 'Administrators can only view audience options for their own verified college.');
      }
      return response(request, await audienceOptions(admin, adminCollegeId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.getDraft) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await getDraft(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.saveDraft) {
      const diagnostics: LiveQuizDraftDiagnosticTrace = {
        diagnostic_id: typeof body.diagnostic_id === 'string' && uuidPattern.test(body.diagnostic_id)
          ? body.diagnostic_id
          : undefined,
        request_id: requestId,
        events: [],
      };
      addDraftDiagnostic(diagnostics, 'Backend validation started', 'started');
      if (Deno.env.get('LIVE_QUIZ_ARENA_DEBUG_DRAFT') === 'true') {
        console.debug(JSON.stringify({
          event: 'live_quiz_draft_validation_input',
          request_id: requestId,
          diagnostic_id: diagnostics.diagnostic_id || null,
          fields: getLiveQuizDraftDiagnosticSnapshot(body.quiz),
        }));
      }
      const parsed = parseLiveQuizDraftInput(body.quiz);
      if (!parsed.ok) {
        addDraftDiagnostic(diagnostics, 'Backend validation failed', 'failed', {
          error_message: parsed.error,
          ...(parsed.issue ? {
            field: parsed.issue.field,
            actual_value: parsed.issue.actual_value,
            actual_type: parsed.issue.actual_type,
            expected: parsed.issue.expected,
          } : {}),
        });
        console.error(JSON.stringify({
          event: 'live_quiz_arena_validation_failure',
          edge_function: 'live-quiz-arena',
          operation: 'save_draft',
          request_id: requestId,
          diagnostic_id: diagnostics.diagnostic_id || null,
          error_message: parsed.error,
          issue: parsed.issue || null,
        }));
        throw new RequestError(400, parsed.error, undefined, diagnostics);
      }
      addDraftDiagnostic(diagnostics, 'Backend validation passed', 'passed');
      try {
        const saved = await saveDraft(admin, auth.user.id, parsed.value, requestId, diagnostics);
        return response(request, { ...saved, diagnostics });
      } catch (saveError) {
        if (saveError instanceof RequestError && !saveError.diagnostics) {
          addDraftDiagnostic(diagnostics, 'Backend authorization or consistency check failed', 'failed', {
            error_message: saveError.message,
            message: 'Backend authorization or draft consistency checks rejected this save.',
          });
          saveError.diagnostics = diagnostics;
        }
        throw saveError;
      }
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.deleteDraft || action === LIVE_QUIZ_ARENA_ACTIONS.deleteQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      const permanent = body.permanent === true;
      return response(request, await deleteQuiz(admin, auth.user.id, quizId, permanent));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.archiveQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await archiveQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.restoreQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await restoreQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.getQuestions) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await getAdminQuestions(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.saveQuestions) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await saveQuestions(admin, auth.user.id, quizId, body.questions));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.hostQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await hostQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.rehostQuiz) {
      return response(request, await rehostQuiz(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.getHostQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await getHostQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.startQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await startQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.closeQuizJoins) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await closeQuizJoins(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.endQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await endQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.closeQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await closeQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.cancelQuiz) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!quizId) throw new RequestError(400, 'A quiz ID is required.');
      return response(request, await cancelQuiz(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminResults) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!uuidPattern.test(quizId)) throw new RequestError(400, 'A valid quiz ID is required.');
      return response(request, await getAdminQuizResults(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminResultResponses) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!uuidPattern.test(quizId)) throw new RequestError(400, 'A valid quiz ID is required.');
      return response(request, await getAdminResultResponses(admin, auth.user.id, quizId, body.participant_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.releaseResults) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!uuidPattern.test(quizId)) throw new RequestError(400, 'A valid quiz ID is required.');
      return response(request, await releaseQuizResults(admin, auth.user.id, quizId));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminNotifications) {
      const page = typeof body?.page === 'number' && body.page > 0 ? Math.floor(body.page) : 1;
      const pageSize = typeof body?.page_size === 'number' && body.page_size > 0 ? Math.min(Math.floor(body.page_size), 50) : 5;
      return response(request, await listAdminNotifications(admin, collegeIds, auth.user.id, page, pageSize, {
        status: typeof body?.status === 'string' ? body.status : undefined,
        quiz_id: typeof body?.quiz_id === 'string' ? body.quiz_id : undefined,
        search: typeof body?.search === 'string' ? body.search : undefined,
      }));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminFullscreenEventHistory) {
      return response(request, await listAdminFullscreenEventHistory(admin, collegeIds));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminReviewFullscreenIncident) {
      return response(request, await adminReviewFullscreenIncident(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminApproveReopen) {
      return response(request, await adminApproveReopen(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminRejectReopen) {
      return response(request, await adminRejectReopen(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminSetReopenDecision) {
      return response(request, await adminSetReopenDecision(admin, auth.user.id, body));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.adminResetReopenPending) {
      return response(request, await adminSetReopenDecision(admin, auth.user.id, body, 'pending'));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.securityAuditLogs) {
      const quizId = typeof body.quiz_id === 'string' ? body.quiz_id : '';
      if (!uuidPattern.test(quizId)) throw new RequestError(400, 'A valid quiz ID is required.');
      return response(request, await listSecurityAuditLogs(admin, auth.user.id, quizId, body.attempt_id));
    }
    if (action === LIVE_QUIZ_ARENA_ACTIONS.extendQuizTime) {
      return response(request, await extendQuizTime(admin, auth.user.id, body));
    }

    return response(request, { error: 'Unknown Live Quiz Arena action.', received_action: action }, 400);
  } catch (error) {
    const rawStatus = (error && typeof error === 'object')
      ? ('status' in error && typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : ('statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
              ? (error as { statusCode: number }).statusCode
              : null))
      : null;
    const errorStatus = rawStatus && rawStatus >= 400 && rawStatus < 600 ? rawStatus : null;

    const errorCode = (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string')
      ? (error as { code: string }).code
      : undefined;

    if (errorStatus) {
      const message = error instanceof Error ? error.message : 'Request failed.';
      return response(request, {
        error: message,
        request_id: requestId,
        ...(errorCode ? { error_code: errorCode, code: errorCode } : {}),
        ...(error instanceof RequestError && error.diagnostics
          ? { diagnostics: error.diagnostics }
          : {}),
      }, errorStatus);
    }
    const isAdminAuthAction = currentAction && [
      LIVE_QUIZ_ARENA_ACTIONS.adminChangeSecret,
      LIVE_QUIZ_ARENA_ACTIONS.adminVerifySecret,
      LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretStatus,
      LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretOptions,
      LIVE_QUIZ_ARENA_ACTIONS.adminSelectSecret,
      LIVE_QUIZ_ARENA_ACTIONS.adminVerifySecretKeyRecovery,
      LIVE_QUIZ_ARENA_ACTIONS.adminResetSecretKeyRecovery,
      LIVE_QUIZ_ARENA_ACTIONS.adminUpdateProfile,
      LIVE_QUIZ_ARENA_ACTIONS.adminResolveIdentifier,
      LIVE_QUIZ_ARENA_ACTIONS.adminCheckIdAvailable,
    ].includes(currentAction as any);

    const errorMessage = error instanceof Error ? error.message : 'Unknown failure';

    console.error(JSON.stringify({
      event: isAdminAuthAction ? 'admin_auth_request_failed' : 'live_quiz_arena_request_failed',
      request_id: requestId,
      action: currentAction,
      user_id: currentUserId,
      error: errorMessage,
      stack: error instanceof Error ? error.stack : undefined,
    }));

    const defaultFallback = isAdminAuthAction
      ? 'Administrator authentication request failed. Please retry.'
      : 'Live Quiz Arena request failed. Please retry.';
    const responseError = (error instanceof Error && error.message)
      ? error.message
      : defaultFallback;

    return response(request, {
      error: responseError,
      request_id: requestId,
      ...(error instanceof RequestError && error.diagnostics
        ? { diagnostics: error.diagnostics }
        : {}),
    }, 500);
  }
});
