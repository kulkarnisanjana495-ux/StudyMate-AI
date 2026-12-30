import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Pagination } from '../components/ui/Pagination';
import {
  adminReviewFullscreenIncident,
  calculateDeductedFinalScore,
  formatElapsedDuration,
  getLiveQuizAdminNotifications,
  type LiveQuizAdminNotification,
} from '../services/liveQuizArena/liveQuizArenaService';

function formatRemainingTime(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || seconds <= 0) return '0m';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
}

function formatAlertTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Not submitted';
  try {
    const d = new Date(iso);
    return `${d.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })} at ${d.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'Asia/Kolkata',
    })} IST`;
  } catch {
    return iso;
  }
}


function getSubmittedReason(notif: LiveQuizAdminNotification): string | null {
  return [notif.student_reason, notif.reopen_student_reason, notif.reason, notif.appeal_reason, notif.explanation]
    .find((value) => typeof value === 'string' && value.trim().length > 0)?.trim() || null;
}

function getReasonSubmittedAt(notif: LiveQuizAdminNotification): string | null {
  return notif.reason_submitted_at || notif.reopen_submitted_at || notif.submitted_at || notif.reopen_requested_at || notif.requested_at ||
    (isReasonSubmitted(notif) ? notif.updated_at || null : null);
}

function isReasonSubmitted(notif: LiveQuizAdminNotification): boolean {
  const status = String(notif.incident_status || notif.status || notif.reopen_status || '').toLowerCase();
  return Boolean(getSubmittedReason(notif)) || Boolean(notif.reason_submitted_at || notif.reopen_submitted_at || notif.submitted_at || notif.reopen_requested_at || notif.requested_at) ||
    ['pending_review', 'requested', 'reason_submitted'].includes(status);
}

function getIncidentElapsedSeconds(notif: LiveQuizAdminNotification, now = Date.now()): number | null {
  const exitAt = Date.parse(notif.fullscreen_exited_at || notif.fullscreen_exit_at || notif.exit_at || notif.created_at);
  const submittedAt = getReasonSubmittedAt(notif);
  const quizEndRaw = (notif as any).quiz_scheduled_end_at || (notif as any).scheduled_end_at || (notif as any).quiz_ended_at || null;
  const quizEndMs = quizEndRaw ? Date.parse(String(quizEndRaw)) : NaN;
  const quizEnded =
    Boolean((notif as any).is_quiz_ended) ||
    ['completed', 'cancelled', 'archived'].includes(String((notif as any).quiz_status || '').toLowerCase()) ||
    Boolean((notif as any).quiz_archived_at) ||
    (Number.isFinite(quizEndMs) && quizEndMs <= now);

  if (Number.isFinite(exitAt) && submittedAt) {
    const submittedMs = Date.parse(submittedAt);
    if (Number.isFinite(submittedMs)) {
      const cappedMs = quizEnded && Number.isFinite(quizEndMs) ? Math.min(submittedMs, quizEndMs) : submittedMs;
      return Math.max(0, Math.floor((cappedMs - exitAt) / 1000));
    }
  }
  if (typeof notif.elapsed_seconds === 'number' && Number.isFinite(notif.elapsed_seconds)) {
    return notif.elapsed_seconds;
  }
  if (!Number.isFinite(exitAt)) return null;
  const endClock = quizEnded
    ? (Number.isFinite(quizEndMs) ? Math.min(now, quizEndMs) : exitAt)
    : now;
  return Math.max(0, Math.floor((endClock - exitAt) / 1000));
}

type DeductionChoice = '0' | '5' | '10' | 'custom';

export const LiveQuizArenaSecurityAlertsPage: React.FC = () => {
  const [alerts, setAlerts] = useState<LiveQuizAdminNotification[]>([]);
  const [quizzesFilterOptions, setQuizzesFilterOptions] = useState<Array<{ id: string; title: string }>>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [quizFilter, setQuizFilter] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const pageSize = 5;

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');

  // Approve modal state with marks deduction & confirmation summary
  const [selectedNotifForApprove, setSelectedNotifForApprove] = useState<LiveQuizAdminNotification | null>(null);
  const [deductionChoice, setDeductionChoice] = useState<DeductionChoice>('0');
  const [customDeductionInput, setCustomDeductionInput] = useState('');
  const [approveReason, setApproveReason] = useState('');
  const [confirmApproveStep, setConfirmApproveStep] = useState(false);
  const [confirmDecisionChange, setConfirmDecisionChange] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState('');

  // Reject modal state
  const [selectedNotifForReject, setSelectedNotifForReject] = useState<LiveQuizAdminNotification | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmRejectChange, setConfirmRejectChange] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectError, setRejectError] = useState('');

  // Incident Detail & Decision History modal state
  const [selectedNotifForDetail, setSelectedNotifForDetail] = useState<LiveQuizAdminNotification | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [elapsedClock, setElapsedClock] = useState(Date.now());

  useEffect(() => {
    if (!alerts.some((alert) => !alert.reason_submitted_at && (alert.fullscreen_exited_at || alert.created_at))) return;
    const timer = window.setInterval(() => setElapsedClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [alerts]);

  const loadAlerts = useCallback(
    async (targetPage: number, showSpinner = false) => {
      if (showSpinner) setLoading(true);
      setError('');
      try {
        const data = await getLiveQuizAdminNotifications(targetPage, pageSize, {
          status: statusFilter || undefined,
          quiz_id: quizFilter && quizFilter !== 'ALL' ? quizFilter : undefined,
          search: studentSearch.trim() || undefined,
        });
        setAlerts(data.notifications || []);
        if (Array.isArray(data.quizzes) && data.quizzes.length > 0) {
          setQuizzesFilterOptions(data.quizzes);
        }
        setCurrentPage(data.page || targetPage);
        setTotalPages(data.total_pages || 1);
        setTotalCount(data.total_count || 0);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Fullscreen violations could not be loaded.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pageSize, quizFilter, statusFilter, studentSearch],
  );

  useEffect(() => {
    void loadAlerts(1, true);
  }, [loadAlerts]);


  const handlePageChange = (newPage: number) => {
    if (newPage === currentPage || loading) return;
    setActionSuccess('');
    void loadAlerts(newPage, true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRefresh = () => {
    setRefreshing(true);
    setActionSuccess('');
    void loadAlerts(currentPage, false);
  };

  const resolveSelectedDeduction = (notif: LiveQuizAdminNotification): { valid: true; value: number } | { valid: false; error: string } => {
    const raw =
      deductionChoice === 'custom'
        ? Number(customDeductionInput.trim())
        : Number(deductionChoice);
    if (!Number.isFinite(raw) || raw < 0) {
      return { valid: false, error: 'Marks deduction cannot be negative.' };
    }
    const maxMarks = typeof notif.quiz_total_marks === 'number' && notif.quiz_total_marks > 0 ? notif.quiz_total_marks : 1000;
    if (raw > maxMarks) {
      return { valid: false, error: `Marks deduction (${raw}) cannot exceed total quiz marks (${maxMarks}).` };
    }
    if (Math.round(raw * 100) !== raw * 100) {
      return { valid: false, error: 'Deduction marks can have at most 2 decimal places.' };
    }
    return { valid: true, value: Math.round(raw * 100) / 100 };
  };

  const openApproveModal = (notif: LiveQuizAdminNotification) => {
    if (!isReasonSubmitted(notif)) {
      setError('Student has not submitted a fullscreen exit reason — re-approval is not allowed.');
      return;
    }
    if (isQuizTimeOverForNotif(notif)) {
      setError('This quiz has ended. Fullscreen exit re-entry requests can no longer be approved.');
      return;
    }
    setSelectedNotifForApprove(notif);
    const existingDed = typeof notif.deduction_marks === 'number' ? notif.deduction_marks : 0;
    if (existingDed === 0) {
      setDeductionChoice('0');
      setCustomDeductionInput('');
    } else if (existingDed === 5) {
      setDeductionChoice('5');
      setCustomDeductionInput('');
    } else if (existingDed === 10) {
      setDeductionChoice('10');
      setCustomDeductionInput('');
    } else {
      setDeductionChoice('custom');
      setCustomDeductionInput(String(existingDed));
    }
    setApproveReason(notif.reopen_reason || '');
    setConfirmApproveStep(false);
    setConfirmDecisionChange(false);
    setApproveError('');
  };

  const handleProceedApproveSummary = () => {
    if (!selectedNotifForApprove) return;
    if (!isReasonSubmitted(selectedNotifForApprove)) {
      setApproveError('Student has not submitted a reason; re-approval is disabled.');
      return;
    }
    const ded = resolveSelectedDeduction(selectedNotifForApprove);
    if (!ded.valid) {
      setApproveError(ded.error);
      return;
    }
    setApproveError('');
    setConfirmApproveStep(true);
  };

  const handleApproveReopen = async () => {
    if (!selectedNotifForApprove || approving) return;
    const ded = resolveSelectedDeduction(selectedNotifForApprove);
    if (!ded.valid) {
      setApproveError(ded.error);
      return;
    }
    const alreadyReviewed = selectedNotifForApprove.incident_status === 'approved' || selectedNotifForApprove.incident_status === 'rejected';
    if (alreadyReviewed && !confirmDecisionChange) {
      setApproveError('Please confirm that you want to update the existing review decision.');
      return;
    }
    setApproving(true);
    setApproveError('');
    try {
      const incidentId = selectedNotifForApprove.incident_id || selectedNotifForApprove.id;
      const res = await adminReviewFullscreenIncident({
        incident_id: incidentId,
        decision: 'approved',
        deduction_marks: ded.value,
        reason: approveReason.trim() || undefined,
        confirm_change: alreadyReviewed ? true : undefined,
      });
      setActionSuccess(res.message);
      setSelectedNotifForApprove(null);
      setApproveReason('');
      setConfirmApproveStep(false);
      await loadAlerts(currentPage, false);
    } catch (err) {
      setApproveError(err instanceof Error ? err.message : 'Approval could not be recorded.');
    } finally {
      setApproving(false);
    }
  };

  const handleRejectReopen = async () => {
    if (!selectedNotifForReject || rejecting) return;
    if (isQuizTimeOverForNotif(selectedNotifForReject)) {
      setRejectError('This quiz has ended. Fullscreen exit re-entry requests can no longer be rejected.');
      return;
    }
    const alreadyReviewed = selectedNotifForReject.incident_status === 'approved' || selectedNotifForReject.incident_status === 'rejected';
    if (alreadyReviewed && !confirmRejectChange) {
      setRejectError('Confirm that you want to change the previous review decision to Rejected.');
      return;
    }
    setRejecting(true);
    setRejectError('');
    try {
      const incidentId = selectedNotifForReject.incident_id || selectedNotifForReject.id;
      const res = await adminReviewFullscreenIncident({
        incident_id: incidentId,
        decision: 'rejected',
        deduction_marks: 0,
        reason: rejectReason.trim() || undefined,
        confirm_change: alreadyReviewed ? true : undefined,
      });
      setActionSuccess(res.message);
      setSelectedNotifForReject(null);
      setRejectReason('');
      setConfirmRejectChange(false);
      await loadAlerts(currentPage, false);
    } catch (err) {
      setRejectError(err instanceof Error ? err.message : 'Rejection could not be recorded.');
    } finally {
      setRejecting(false);
    }
  };

  const isQuizTimeOverForNotif = (notif: LiveQuizAdminNotification): boolean => {
    const rec = notif as unknown as Record<string, unknown>;
    const statusVal = String(rec.quiz_status || rec.status || '').toLowerCase();
    if (statusVal === 'completed' || statusVal === 'cancelled' || statusVal === 'archived') {
      return true;
    }
    if (Boolean(rec.archived_at) || Boolean(rec.is_quiz_ended) || Boolean(rec.quiz_ended)) {
      return true;
    }
    const endCandidates = [
      rec.scheduled_end_at,
      rec.quiz_scheduled_end_at,
      rec.quiz_end_at,
      rec.ends_at,
    ];
    for (const rawEnd of endCandidates) {
      if (typeof rawEnd === 'string' && rawEnd.trim()) {
        const parsedMs = Date.parse(rawEnd);
        if (Number.isFinite(parsedMs) && parsedMs <= Date.now()) {
          return true;
        }
      }
    }
    return false;
  };
  const statusBadge = (notif: LiveQuizAdminNotification) => {
    const rawStatus = String(notif.incident_status || notif.status || notif.reopen_status || '').toLowerCase();
    const incStatus = ['requested', 'reason_submitted'].includes(rawStatus) ? 'pending_review' : rawStatus;
    if (incStatus === 'pending_reason') {
      return <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">Pending Reason</span>;
    }
    if (incStatus === 'pending_review' || notif.reopen_status === 'awaiting_review') {
      return <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">Pending Review</span>;
    }
    if (incStatus === 'approved' || notif.reopen_status === 'approved' || notif.reopen_status === 'used') {
      return (
        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
          {notif.reentry_resumed_at ? 'Approved - Resumed' : 'Approved'}
        </span>
      );
    }
    if (incStatus === 'rejected' || notif.reopen_status === 'rejected') {
      return <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">Rejected</span>;
    }
    return <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-semibold text-orange-800 dark:bg-orange-950/60 dark:text-orange-300">Expired</span>;
  };

  const availableQuizzes = Array.from(
    new Map(
      [
        ...quizzesFilterOptions.map((q) => [String(q.id), String(q.title)] as const),
        ...alerts
          .filter((item) => Boolean(item.quiz_title))
          .map((item) => [String(item.quiz_id || item.quiz_title), String(item.quiz_title)] as const),
      ].filter(([id, title]) => Boolean(id && title)),
    ).entries(),
  ).map(([id, title]) => ({ id, title }));

  const filteredAlerts =
    !quizFilter || quizFilter === 'ALL'
      ? alerts
      : alerts.filter(
          (item) => String(item.quiz_id || item.quiz_title) === quizFilter || item.quiz_title === quizFilter,
        );
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <Link
            to="/live-quiz-arena/admin"
            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Admin Dashboard
          </Link>
          <div className="flex items-center gap-3 mt-1.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                Fullscreen Violations
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Review fullscreen exit incidents, reason timing, re-entry approvals, marks deductions, and audit history.
              </p>
            </div>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || refreshing}
          onClick={handleRefresh}
          leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      {actionSuccess && (
        <Alert variant="success" title="Action Recorded">
          {actionSuccess}
        </Alert>
      )}

      {error && (
        <Alert variant="error" title="Error Loading Fullscreen Violations">
          {error}
        </Alert>
      )}

      <section className="overflow-hidden rounded-2xl border border-rose-200/80 bg-white shadow-xs dark:border-rose-950/60 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-100 bg-rose-50/60 px-5 py-4 dark:border-rose-950/40 dark:bg-rose-950/20">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            <span className="font-bold text-sm text-slate-900 dark:text-white">
              Fullscreen Exit Incidents
            </span>
            <span className="rounded-full bg-rose-200/70 px-2.5 py-0.5 text-xs font-semibold text-rose-900 dark:bg-rose-950 dark:text-rose-300">
              {filteredAlerts.length} {filteredAlerts.length === 1 ? 'incident' : 'incidents'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <span>Quiz:</span>
              <select
                value={quizFilter}
                onChange={(e) => setQuizFilter(e.target.value)}
                aria-label="Filter fullscreen violations by quiz"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 shadow-2xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="">All Quizzes</option>
                {availableQuizzes.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {loading ? (
          <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
            <RefreshCw className="mx-auto mb-3 h-6 w-6 animate-spin text-slate-400" />
            Loading fullscreen violations...</div>
        ) : filteredAlerts.length > 0 ? (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredAlerts.map((notif) => {
              const elapsedSeconds = getIncidentElapsedSeconds(notif, elapsedClock);
              const elapsedLabel = elapsedSeconds === null
                ? '-'
                : `${isReasonSubmitted(notif) ? '' : 'Elapsed since exit: '}${formatElapsedDuration(elapsedSeconds)}`;
              const alreadyReviewed =
                notif.incident_status === 'approved' || notif.incident_status === 'rejected';
              return (
                <div
                  key={notif.incident_id || notif.id}
                  className="p-5 flex flex-col gap-4 text-xs sm:text-sm hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-2 flex-1 min-w-[280px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-base text-slate-900 dark:text-white">
                          {notif.student_name}
                        </span>
                        <span className="font-mono text-xs px-2 py-0.5 rounded-md bg-slate-100 font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {notif.student_usn}
                        </span>
                        {notif.incident_number && (
                          <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            Incident {notif.incident_number}
                          </span>
                        )}
                        {statusBadge(notif)}
                        {(notif.deduction_marks ?? 0) > 0 && (
                          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                            -{notif.deduction_marks} Marks Deducted
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Quiz:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {notif.quiz_title}
                        </strong>
                        {typeof notif.quiz_total_marks === 'number' && notif.quiz_total_marks > 0
                          ? ` (${notif.quiz_total_marks} Total Marks)`
                          : ''}
                      </p>

                      <div className="grid gap-x-6 gap-y-1.5 text-xs text-slate-500 dark:text-slate-400 sm:grid-cols-2 lg:grid-cols-3">
                        <span>
                          Fullscreen Exit Time:{' '}
                          <strong className="text-slate-700 dark:text-slate-200">
                            {formatAlertTimestamp(notif.fullscreen_exited_at || notif.fullscreen_exit_at || notif.exit_at || notif.created_at)}
                          </strong>
                        </span>
                        <span>
                          Reason Submitted Time:{' '}
                          <strong className="text-slate-700 dark:text-slate-200">
                            {getReasonSubmittedAt(notif)
                              ? formatAlertTimestamp(getReasonSubmittedAt(notif))
                              : isReasonSubmitted(notif) ? 'Submitted' : 'Not submitted'}
                          </strong>
                        </span>
                        <span>
                          Time Taken:{' '}
                          <strong className="text-indigo-600 dark:text-indigo-400">
                            {elapsedLabel}
                          </strong>
                          {notif.submitted_within_deadline === false && (
                            <span className="ml-1.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                              (After deadline)
                            </span>
                          )}
                        </span>
                        {typeof notif.remaining_seconds === 'number' && notif.remaining_seconds > 0 && (
                          <span>
                            Quiz Time Preserved:{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                              {formatRemainingTime(notif.remaining_seconds)}
                            </strong>
                          </span>
                        )}
                        {notif.reopen_admin_name && (
                          <span>
                            Reviewed by:{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                              {notif.reopen_admin_name}
                            </strong>
                          </span>
                        )}
                      </div>

                      <div className="rounded-xl bg-amber-50/90 p-3 text-xs border border-amber-200/80 dark:bg-amber-950/40 dark:border-amber-900/60">
                        <p className="font-semibold text-amber-900 dark:text-amber-200 mb-0.5">
                          Submitted Reason:
                        </p>
                        <p className="text-amber-800 dark:text-amber-300 italic">
                          {getSubmittedReason(notif) ? `"${getSubmittedReason(notif)}"` : isReasonSubmitted(notif) ? 'Reason submitted; text unavailable' : 'Not submitted yet'}
                        </p>
                      </div>

                      {notif.reopen_reason && (
                        <p className="text-xs italic text-slate-600 dark:text-slate-400">
                          Admin note: "{notif.reopen_reason}"
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
                      {!notif.reopen_blocked_reason && !isQuizTimeOverForNotif(notif) && notif.incident_status !== 'approved' && (() => {
                        const reasonSubmitted = isReasonSubmitted(notif);
                        return (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            className="bg-emerald-600 hover:bg-emerald-700 text-white"
                            disabled={!reasonSubmitted}
                            title={!reasonSubmitted ? 'Student has not submitted a reason; re-approval is not allowed' : undefined}
                            onClick={() => openApproveModal(notif)}
                          >
                            {!reasonSubmitted ? 'Reason Required to Re-approve' : (alreadyReviewed ? 'Re-Approve Re-entry' : 'Approve Re-entry')}
                          </Button>
                        );
                      })()}
                      {notif.incident_status === 'approved' && !notif.reopen_blocked_reason && !isQuizTimeOverForNotif(notif) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openApproveModal(notif)}
                        >
                          Edit Deduction
                        </Button>
                      )}
                      {notif.incident_status !== 'rejected' && !isQuizTimeOverForNotif(notif) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="text-rose-700 border-rose-300 hover:bg-rose-50 dark:text-rose-300 dark:border-rose-800 dark:hover:bg-rose-950/40"
                          onClick={() => {
                            setSelectedNotifForReject(notif);
                            setRejectReason('');
                            setConfirmRejectChange(false);
                            setRejectError('');
                          }}
                        >
                          Reject
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setSelectedNotifForDetail(notif)}
                        leftIcon={<Eye className="h-3.5 w-3.5" />}
                      >
                        Details
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-16 text-center text-slate-500 dark:text-slate-400">
            <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-emerald-500" />
            <h3 className="font-semibold text-slate-800 dark:text-slate-200">
              No Fullscreen Violations Found
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              No fullscreen exit incidents match your current filter selection.
            </p>
          </div>
        )}

        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalCount={totalCount}
          pageSize={pageSize}
          onPageChange={handlePageChange}
          itemLabel="fullscreen violations"
          disabled={loading || refreshing}
        />
      </section>
      {/* Approve Modal with Marks Deduction & Confirmation Summary */}
      {selectedNotifForApprove && (() => {
        const dedCheck = resolveSelectedDeduction(selectedNotifForApprove);
        const totalMarks = selectedNotifForApprove.quiz_total_marks ?? 0;
        const alreadyReviewed = selectedNotifForApprove.incident_status === 'approved' || selectedNotifForApprove.incident_status === 'rejected';
        const dedVal = dedCheck.valid ? dedCheck.value : 0;
        const remainingMaxAfterDeduction = Math.max(0, Math.round((totalMarks - dedVal) * 100) / 100);
        const origScore = selectedNotifForApprove.original_score ?? null;
        const existingOtherPenalties = Math.max(
          0,
          (selectedNotifForApprove.penalty_marks ?? 0) -
            (selectedNotifForApprove.incident_status === 'approved' ? (selectedNotifForApprove.deduction_marks ?? 0) : 0),
        );
        const projectedScore = origScore !== null
          ? calculateDeductedFinalScore(origScore, existingOtherPenalties + dedVal)
          : null;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-xs">
            <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    {confirmApproveStep ? 'Confirm Marks Deduction & Re-entry' : 'Approve Re-entry & Configure Deduction'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Incident {selectedNotifForApprove.incident_number || 1} · {selectedNotifForApprove.student_name}
                  </p>
                </div>
              </div>

              {approveError && (
                <div className="mt-4">
                  <Alert variant="error" title="Validation / Approval Error">{approveError}</Alert>
                </div>
              )}

              {!confirmApproveStep ? (
                <div className="mt-4 space-y-4 text-xs">
                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/60 space-y-1">
                    <p>Student: <strong>{selectedNotifForApprove.student_name}</strong> (<code>{selectedNotifForApprove.student_usn}</code>)</p>
                    <p>Quiz: <strong>{selectedNotifForApprove.quiz_title}</strong> ({totalMarks} total marks)</p>
                    <p>Time Taken to Submit Reason: <strong>{getReasonSubmittedAt(selectedNotifForApprove) ? formatElapsedDuration(getIncidentElapsedSeconds(selectedNotifForApprove, elapsedClock) ?? 0) : `Elapsed since exit: ${formatElapsedDuration(getIncidentElapsedSeconds(selectedNotifForApprove, elapsedClock) ?? 0)}`}</strong></p>
                  </div>

                  <div>
                    <p className="font-semibold text-slate-700 dark:text-slate-200 mb-2">Marks Deduction Penalty</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(['0', '5', '10', 'custom'] as DeductionChoice[]).map((choice) => (
                        <button
                          key={choice}
                          type="button"
                          onClick={() => {
                            setDeductionChoice(choice);
                            setApproveError('');
                          }}
                          className={`rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer ${
                            deductionChoice === choice
                              ? 'border-indigo-600 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-200'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {choice === 'custom' ? 'Custom Marks' : `${choice} Marks`}
                        </button>
                      ))}
                    </div>
                    {deductionChoice === 'custom' && (
                      <div className="mt-2">
                        <label htmlFor="custom-deduction-marks" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Custom deduction (0 to {totalMarks})
                        </label>
                        <input
                          id="custom-deduction-marks"
                          type="number"
                          min="0"
                          max={totalMarks}
                          step="0.5"
                          value={customDeductionInput}
                          onChange={(e) => {
                            setCustomDeductionInput(e.target.value);
                            setApproveError('');
                          }}
                          placeholder="e.g. 3 or 7.5"
                          className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label htmlFor="approve-reason" className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Approval / Deduction Reason (Optional)
                    </label>
                    <input
                      id="approve-reason"
                      type="text"
                      placeholder="e.g. Verified accidental exit; 5-mark penalty applied"
                      value={approveReason}
                      onChange={(e) => setApproveReason(e.target.value)}
                      maxLength={300}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>

                  <div className="flex justify-end gap-3 pt-2">
                    <Button type="button" variant="outline" onClick={() => setSelectedNotifForApprove(null)}>
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      onClick={handleProceedApproveSummary}
                    >
                      Review Confirmation Summary
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-4 text-xs">
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 space-y-2 dark:border-indigo-900/60 dark:bg-indigo-950/30">
                    <p className="font-bold text-indigo-950 dark:text-indigo-100 text-sm">Mandatory Deduction & Re-entry Confirmation</p>
                    <div className="grid grid-cols-2 gap-2 text-slate-700 dark:text-slate-200">
                      <span>Student:</span>
                      <strong>{selectedNotifForApprove.student_name} ({selectedNotifForApprove.student_usn})</strong>
                      <span>Quiz:</span>
                      <strong>{selectedNotifForApprove.quiz_title}</strong>
                      <span>Original total marks:</span>
                      <strong>{totalMarks}</strong>
                      <span>Admin deduction:</span>
                      <strong className="text-rose-600 dark:text-rose-400">{dedVal} marks</strong>
                      <span>Final maximum marks:</span>
                      <strong className="text-emerald-700 dark:text-emerald-300">{remainingMaxAfterDeduction}</strong>
                      {projectedScore !== null && (
                        <>
                          <span>Projected student score after deduction:</span>
                          <strong>{projectedScore} (from {origScore})</strong>
                        </>
                      )}
                    </div>
                  </div>

                  {alreadyReviewed && (
                    <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmDecisionChange}
                        onChange={(e) => setConfirmDecisionChange(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-amber-600"
                      />
                      <span>
                        Confirm decision change: updating an existing review decision will recalculate the student's penalty marks and write an audit record.
                      </span>
                    </label>
                  )}

                  <div className="flex justify-end gap-3 pt-2">
                    <Button type="button" variant="outline" disabled={approving} onClick={() => setConfirmApproveStep(false)}>
                      Back
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      disabled={approving}
                      onClick={() => void handleApproveReopen()}
                    >
                      {approving ? 'Confirming…' : 'Confirm Approve & Apply Deduction'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Reject Modal */}
      {selectedNotifForReject && (() => {
        const alreadyReviewed = selectedNotifForReject.incident_status === 'approved' || selectedNotifForReject.incident_status === 'rejected';
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-xs">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                  <XCircle className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Reject Re-entry Request</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedNotifForReject.student_name} · {selectedNotifForReject.quiz_title}
                  </p>
                </div>
              </div>

              {rejectError && (
                <div className="mt-3">
                  <Alert variant="error" title="Action failed">{rejectError}</Alert>
                </div>
              )}

              <div className="mt-4 space-y-3 text-xs">
                <label htmlFor="reject-reason" className="block font-semibold text-slate-700 dark:text-slate-300">
                  Rejection Reason (Optional)
                </label>
                <input
                  id="reject-reason"
                  type="text"
                  placeholder="e.g. Unexplained fullscreen exit"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  maxLength={300}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                {alreadyReviewed && (
                  <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmRejectChange}
                      onChange={(e) => setConfirmRejectChange(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-amber-600"
                    />
                    <span>Confirm changing previous review decision to Rejected.</span>
                  </label>
                )}
              </div>

              <div className="mt-6 flex justify-end gap-3">
                <Button type="button" variant="outline" disabled={rejecting} onClick={() => setSelectedNotifForReject(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="bg-rose-600 hover:bg-rose-700 text-white"
                  disabled={rejecting}
                  onClick={() => void handleRejectReopen()}
                >
                  {rejecting ? 'Rejecting…' : 'Confirm Reject'}
                </Button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Incident Detail Modal */}
      {selectedNotifForDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Incident {selectedNotifForDetail.incident_number || 1} Details
                </h3>
                <p className="text-slate-500 dark:text-slate-400">
                  {selectedNotifForDetail.student_name} ({selectedNotifForDetail.student_usn})
                </p>
              </div>
              {statusBadge(selectedNotifForDetail)}
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-slate-700 dark:text-slate-200">
              <span>Quiz:</span><strong>{selectedNotifForDetail.quiz_title}</strong>
              <span>Fullscreen Exit Time:</span><strong>{formatAlertTimestamp(selectedNotifForDetail.fullscreen_exited_at || selectedNotifForDetail.fullscreen_exit_at || selectedNotifForDetail.exit_at || selectedNotifForDetail.created_at)}</strong>
              <span>Reason Deadline:</span><strong>{formatAlertTimestamp(selectedNotifForDetail.reason_deadline_at)}</strong>
              <span>Reason Submitted Time:</span><strong>{getReasonSubmittedAt(selectedNotifForDetail) ? formatAlertTimestamp(getReasonSubmittedAt(selectedNotifForDetail)) : isReasonSubmitted(selectedNotifForDetail) ? 'Submitted' : 'Not submitted'}</strong>
              <span>Time Taken:</span><strong>{(() => { const seconds = getIncidentElapsedSeconds(selectedNotifForDetail, elapsedClock); return seconds === null ? '-' : `${isReasonSubmitted(selectedNotifForDetail) ? '' : 'Elapsed since exit: '}${formatElapsedDuration(seconds)}`; })()}</strong>
              <span>Original Score:</span><strong>{selectedNotifForDetail.original_score ?? '—'}</strong>
              <span>Incident Deduction:</span><strong>{selectedNotifForDetail.deduction_marks ?? 0}</strong>
              <span>Cumulative Penalty / Final Score:</span><strong>{selectedNotifForDetail.penalty_marks ?? 0} / {selectedNotifForDetail.final_score ?? '—'}</strong>
            </div>
            <div className="rounded-xl bg-amber-50 p-3 border border-amber-200 dark:bg-amber-950/40 dark:border-amber-900">
              <p className="font-semibold text-amber-900 dark:text-amber-200">Student Reason:</p>
              <p className="mt-1 italic text-amber-800 dark:text-amber-300">
                {getSubmittedReason(selectedNotifForDetail) || (isReasonSubmitted(selectedNotifForDetail) ? 'Reason submitted; text unavailable.' : 'No reason submitted.')}
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setSelectedNotifForDetail(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Decision & Security History Modal */}
    </div>
  );
};
