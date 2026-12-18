import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Clock3, Plus } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { LiveQuizExtendTimeModal } from '../components/liveQuizArena/LiveQuizExtendTimeModal';
import { sortLiveQuizResults, type LiveQuizResultSort } from '../services/liveQuizArena/liveQuizArenaResultSorting';
import {
  getLiveQuizAdminResults,
  getLiveQuizAdminResultResponses,
  releaseLiveQuizResults,
  adminApproveReopen,
  adminRejectReopen,
  adminResetReopenPending,
  type LiveQuizAdminResults,
  type LiveQuizResultResponse,
  type LiveQuizResultRow,
  type ExtendQuizTimeResult,
} from '../services/liveQuizArena/liveQuizArenaService';

function formatTime(milliseconds: number | null): string {
  if (milliseconds === null || milliseconds === undefined) return '—';
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatMarks(value: number | null): string {
  return value === null ? '—' : Number(value.toFixed(2)).toString();
}

export const LiveQuizArenaResultsPage: React.FC = () => {
  const { quizId = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<LiveQuizAdminResults | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [year, setYear] = useState('');
  const [branch, setBranch] = useState('');
  const [division, setDivision] = useState('');
  const [sort, setSort] = useState<LiveQuizResultSort>('rank');
  const [selectedParticipant, setSelectedParticipant] = useState('');
  const [responses, setResponses] = useState<LiveQuizResultResponse[]>([]);
  const [responsesLoading, setResponsesLoading] = useState(false);
  const [responsesError, setResponsesError] = useState('');

  // Reopen Approval state
  const [selectedRowForReopen, setSelectedRowForReopen] = useState<LiveQuizResultRow | null>(null);
  const [reopenReason, setReopenReason] = useState('Accidental fullscreen exit appeal approved');
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState('');

  // Reopen Rejection state
  const [selectedRowForReject, setSelectedRowForReject] = useState<LiveQuizResultRow | null>(null);
  const [rejectReason, setRejectReason] = useState('Violation of examination integrity policy');
  const [rejecting, setRejecting] = useState(false);
  const [rejectError, setRejectError] = useState('');

  // Reopen Move to Pending state
  const [selectedRowForPending, setSelectedRowForPending] = useState<LiveQuizResultRow | null>(null);
  const [pendingReason, setPendingReason] = useState('Moving to pending review');
  const [movingToPending, setMovingToPending] = useState(false);
  const [pendingError, setPendingError] = useState('');

  const [showExtendTimeModal, setShowExtendTimeModal] = useState(false);

  const isQuizEnded = Boolean(
    data?.quiz && (
      data.quiz.status === 'completed' ||
      data.quiz.status === 'cancelled' ||
      data.quiz.status === 'archived' ||
      (typeof data.quiz.scheduled_end_at === 'string' && Date.parse(data.quiz.scheduled_end_at) <= Date.now())
    )
  );
  const hasUnexpiredActiveAttempt = Boolean(
    data?.quiz.earliest_active_deadline_at
    && Date.parse(data.quiz.earliest_active_deadline_at) > Date.now(),
  );
  const canExtendTime = Boolean(
    data?.quiz && (
      (data.quiz.status === 'live'
        && (Date.parse(data.quiz.scheduled_end_at || '') > Date.now() || hasUnexpiredActiveAttempt))
      || (data.quiz.status === 'completed'
        && data.quiz.active_attempt_count > 0
        && hasUnexpiredActiveAttempt)
    ),
  );

  const handleConfirmApproveReopen = async () => {
    if (!selectedRowForReopen?.attempt_id || reopening) return;
    if (isQuizEnded) {
      setReopenError('The quiz has ended. No further attempts, reapprovals or extensions are permitted.');
      return;
    }
    setReopening(true);
    setReopenError('');
    try {
      await adminApproveReopen(selectedRowForReopen.attempt_id, reopenReason.trim() || 'Accidental fullscreen exit appeal approved');
      setNotice(`Fullscreen explanation accepted for ${selectedRowForReopen.name} (${selectedRowForReopen.usn}). Their attempt remains submitted.`);
      setSelectedRowForReopen(null);
      await refresh();
    } catch (err) {
      setReopenError(err instanceof Error ? err.message : 'Failed to approve reopening.');
    } finally {
      setReopening(false);
    }
  };

  const handleConfirmRejectReopen = async () => {
    if (!selectedRowForReject?.attempt_id || rejecting) return;
    setRejecting(true);
    setRejectError('');
    try {
      await adminRejectReopen(selectedRowForReject.attempt_id, rejectReason.trim() || undefined);
      setNotice(`Reopening declined for ${selectedRowForReject.name} (${selectedRowForReject.usn}).`);
      setSelectedRowForReject(null);
      await refresh();
    } catch (err) {
      setRejectError(err instanceof Error ? err.message : 'Failed to decline reopening.');
    } finally {
      setRejecting(false);
    }
  };

  const handleConfirmMoveToPending = async () => {
    if (!selectedRowForPending?.attempt_id || movingToPending) return;
    setMovingToPending(true);
    setPendingError('');
    try {
      await adminResetReopenPending(selectedRowForPending.attempt_id, pendingReason.trim() || undefined);
      setNotice(`Request for ${selectedRowForPending.name} (${selectedRowForPending.usn}) moved back to pending review.`);
      setSelectedRowForPending(null);
      await refresh();
    } catch (err) {
      setPendingError(err instanceof Error ? err.message : 'Failed to move request to pending.');
    } finally {
      setMovingToPending(false);
    }
  };

  const refresh = useCallback(async () => {
    if (!quizId) {
      setError('A quiz ID is required.');
      setLoading(false);
      return;
    }
    setError('');
    try {
      setData(await getLiveQuizAdminResults(quizId));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Quiz results could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [quizId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!data || (data.quiz.status !== 'live' && data.quiz.active_attempt_count === 0)) return;
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [data?.quiz.active_attempt_count, data?.quiz.status, refresh]);

  const filteredResults = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sortLiveQuizResults(
      (data?.results || []).filter((row) =>
        (!query || row.usn.toLowerCase().includes(query) || row.name.toLowerCase().includes(query)) &&
        (!department || row.department === department) &&
        (!year || row.year_of_study === year) &&
        (!branch || row.branch === branch) &&
        (!division || row.division === division)
      ),
      sort,
    );
  }, [branch, data?.results, department, division, search, sort, year]);

  const distinct = (field: 'department' | 'year_of_study' | 'branch' | 'division') =>
    [...new Set((data?.results || []).map((row) => row[field]).filter(Boolean))].sort();

  const openResponses = async (participantId: string) => {
    setSelectedParticipant(participantId);
    setResponses([]);
    setResponsesError('');
    setResponsesLoading(true);
    try {
      const result = await getLiveQuizAdminResultResponses(quizId, participantId);
      setResponses(result.responses);
    } catch (responseError) {
      setResponsesError(responseError instanceof Error ? responseError.message : 'Student responses could not be loaded.');
    } finally {
      setResponsesLoading(false);
    }
  };

  const release = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await releaseLiveQuizResults(quizId);
      setNotice('Results and answer explanations have been released to students.');
      await refresh();
    } catch (releaseError) {
      setError(releaseError instanceof Error ? releaseError.message : 'Results could not be released.');
    } finally {
      setBusy(false);
    }
  };

  const runExport = async (format: 'excel' | 'pdf', order: 'rank' | 'usn') => {
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      const { exportLiveQuizResultsExcel, exportLiveQuizResultsPdf } = await import('../services/liveQuizArena/liveQuizArenaExports');
      if (format === 'excel') {
        await exportLiveQuizResultsExcel(data.quiz.title, data.results, order);
      } else {
        exportLiveQuizResultsPdf(data.quiz.title, data.results, order);
      }
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'The report could not be exported.');
    } finally {
      setBusy(false);
    }
  };

  const selectClass = 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200';
  const responseModalOpen = Boolean(selectedParticipant);
  const selectedRow = data?.results.find((row) => row.participant_id === selectedParticipant);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-400">Live Quiz Arena</p>
          <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">Quiz results</h1>
          {data && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{data.quiz.title} · {data.quiz.subject}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {canExtendTime && (
            <Button
              type="button"
              size="sm"
              title="Extend active quiz time for all participating students"
              onClick={() => setShowExtendTimeModal(true)}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
              leftIcon={(
                <span className="relative inline-flex">
                  <Clock3 className="h-4 w-4" />
                  <Plus className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-indigo-600 text-white" />
                </span>
              )}
            >
              Extend for All
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => navigate(`/live-quiz-arena/admin/quizzes/${quizId}/host`)}>Hosting</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => navigate('/live-quiz-arena/admin/quizzes')}>Quizzes</Button>
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>Refresh</Button>
        </div>
      </header>

      {error && <Alert variant="error" title="Results">{error}</Alert>}
      {notice && <Alert variant="success" title="Results updated">{notice}</Alert>}
      {isQuizEnded && !hasUnexpiredActiveAttempt && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
          Notice: Quiz deadline has passed. Further attempts and extensions are not permitted.
        </div>
      )}

      {data && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-slate-600 dark:text-slate-300">
              <p>Release policy: <strong className="capitalize">{data.quiz.result_release.replaceAll('_', ' ')}</strong></p>
              <p className="mt-1">Participants: <strong>{data.results.length}</strong> · Active attempts: <strong>{data.quiz.active_attempt_count}</strong></p>
              {data.quiz.active_attempt_count > 0 && <p className="mt-1 text-xs">Progress refreshes automatically while attempts remain active.</p>}
            </div>
            {data.can_release ? (
              <Button type="button" isLoading={busy} onClick={() => void release()}>Release results</Button>
            ) : data.quiz.results_released_at ? (
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Released {new Date(data.quiz.results_released_at).toLocaleString()}</span>
            ) : data.quiz.result_release === 'manual' ? (
              <span className="text-xs text-slate-500 dark:text-slate-400">Close the quiz and wait for active attempts before release.</span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runExport('excel', 'rank')}>Excel · rank order</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runExport('excel', 'usn')}>Excel · USN order</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runExport('pdf', 'rank')}>PDF · rank order</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runExport('pdf', 'usn')}>PDF · USN order</Button>
          </div>
        </section>
      )}

      <section className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search USN or name"
          aria-label="Search by USN or student name"
          className={`${selectClass} xl:col-span-2`}
        />
        <select aria-label="Filter by department" className={selectClass} value={department} onChange={(event) => setDepartment(event.target.value)}>
          <option value="">All departments</option>
          {distinct('department').map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select aria-label="Filter by year" className={selectClass} value={year} onChange={(event) => setYear(event.target.value)}>
          <option value="">All years</option>
          {distinct('year_of_study').map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select aria-label="Filter by branch" className={selectClass} value={branch} onChange={(event) => setBranch(event.target.value)}>
          <option value="">All branches</option>
          {distinct('branch').map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select aria-label="Filter by division" className={selectClass} value={division} onChange={(event) => setDivision(event.target.value)}>
          <option value="">All divisions</option>
          {distinct('division').map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 xl:col-span-2">
          Sort by
          <select className={selectClass} value={sort} onChange={(event) => setSort(event.target.value as LiveQuizResultSort)}>
            <option value="rank">Rank</option>
            <option value="usn">USN ascending</option>
            <option value="marks">Marks</option>
          </select>
        </label>
      </section>

      {loading ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading results…</p>
      ) : (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="min-w-[1400px] w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950/60 dark:text-slate-400">
                <tr>
                  {['Rank', 'USN', 'Student', 'Department', 'Year', 'Branch', 'Division', 'Progress', 'Orig Score', 'Deduction', 'Final Marks', 'Total', 'Accuracy', 'Time', 'Submission', 'Actions'].map((heading) => (
                    <th key={heading} className="px-3 py-3 font-semibold">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredResults.map((row) => (
                  <tr key={row.participant_id} className="text-slate-700 dark:text-slate-200">
                    <td className="px-3 py-3 font-bold">{row.rank ?? '—'}</td>
                    <td className="px-3 py-3 font-mono">{row.usn}</td>
                    <td className="px-3 py-3 font-semibold">{row.name}</td>
                    <td className="px-3 py-3">{row.department || '—'}</td>
                    <td className="px-3 py-3">{row.year_of_study || '—'}</td>
                    <td className="px-3 py-3">{row.branch || '—'}</td>
                    <td className="px-3 py-3">{row.division || '—'}</td>
                    <td className="px-3 py-3">{row.answered_count}/{row.question_count}</td>
                    <td className="px-3 py-3">{formatMarks(row.original_score ?? row.marks_obtained)}</td>
                    <td className="px-3 py-3">
                      {(row.penalty_marks ?? 0) > 0 ? (
                        <span
                          title={(row.deduction_reasons || []).map((d) => `Incident #${d.incident_number}: -${d.deduction_marks}${d.admin_decision_reason ? ` (${d.admin_decision_reason})` : ''}`).join('\n')}
                          className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                        >
                          -{formatMarks(row.penalty_marks ?? 0)}
                        </span>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-bold">{formatMarks(row.marks_obtained)}</td>
                    <td className="px-3 py-3">{formatMarks(row.total_marks)}</td>
                    <td className="px-3 py-3">{row.accuracy_percentage === null ? '—' : `${row.accuracy_percentage}%`}</td>
                    <td className="px-3 py-3">{formatTime(row.time_taken_ms)}</td>
                    <td className="px-3 py-3">
                      {row.submission_reason === 'fullscreen_exit' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                          ⚠️ Fullscreen exit
                        </span>
                      ) : row.submission_status === 'timed_out' || row.submission_reason === 'timed_out' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          ⏱️ Timed out
                        </span>
                      ) : row.submission_status === 'submitted' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          ✓ Submitted
                        </span>
                      ) : (
                        <span className="capitalize text-slate-500 dark:text-slate-400">{row.submission_status.replace('_', ' ')}</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {row.attempt_id ? (
                          <Button type="button" size="sm" variant="outline" onClick={() => void openResponses(row.participant_id)}>View</Button>
                        ) : <span className="text-slate-400">—</span>}

                        {row.attempt_id && row.submission_reason === 'fullscreen_exit' && (
                          row.reopen_status === 'granted' ? (
                            <>
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                                ✓ Explanation Accepted
                              </span>
                              <Button type="button" size="sm" variant="outline" onClick={() => navigate('/live-quiz-arena/admin/alerts')}>
                                Review Explanation
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-300 dark:border-amber-800 dark:hover:bg-amber-950/40 text-xs"
                                onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                              >
                                Move to Pending
                              </Button>
                            </>
                          ) : row.reopen_status === 'rejected' ? (
                            <>
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                                ✕ Not Approved
                              </span>
                              {!isQuizEnded ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                                  onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                                >
                                  Review Explanation
                                </Button>
                              ) : (
                                <span className="text-xs text-rose-500 dark:text-rose-400 italic" title="The quiz deadline has passed.">
                                  Deadline passed
                                </span>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-300 dark:border-amber-800 dark:hover:bg-amber-950/40 text-xs"
                                onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                              >
                                Move to Pending
                              </Button>
                            </>
                          ) : row.reopen_status === 'consumed' || row.submission_status === 'in_progress' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                              {row.submission_status === 'in_progress'
                                ? 'Attempt In Progress'
                                : 'Attempt Finalized'}
                            </span>
                          ) : isQuizEnded ? (
                            <>
                              <span className="text-xs text-rose-500 dark:text-rose-400 italic">
                                Quiz deadline has passed.
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-rose-600 border-rose-200 hover:bg-rose-50 dark:text-rose-400 dark:border-rose-800 dark:hover:bg-rose-950/40 text-xs"
                                onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                              >
                                Decline
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
                                onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                              >
                                Review Explanation
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-rose-600 border-rose-200 hover:bg-rose-50 dark:text-rose-400 dark:border-rose-800 dark:hover:bg-rose-950/40 text-xs"
                                onClick={() => navigate('/live-quiz-arena/admin/alerts')}
                              >
                                Decline
                              </Button>
                            </>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!filteredResults.length && (
                  <tr><td colSpan={14} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">No participants match these filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Modal
        isOpen={responseModalOpen}
        onClose={() => setSelectedParticipant('')}
        title={`Responses · ${selectedRow?.usn || ''}`}
        description={selectedRow?.name || 'Student response details'}
        maxWidth="xl"
      >
        {responsesLoading ? (
          <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">Loading responses…</p>
        ) : responsesError ? (
          <Alert variant="error" title="Response details">{responsesError}</Alert>
        ) : responses.length ? (
          <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            {responses.map((response, index) => (
              <article key={response.question_id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Question {index + 1}. {response.question_text}</h3>
                <ol className="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                  {response.options.map((option, optionIndex) => (
                    <li key={`${response.question_id}-${optionIndex}`} className={`${optionIndex === response.correct_option ? 'font-bold text-emerald-700 dark:text-emerald-300' : ''} ${optionIndex === response.selected_option && optionIndex !== response.correct_option ? 'font-bold text-rose-700 dark:text-rose-300' : ''}`}>
                      {String.fromCharCode(65 + optionIndex)}. {option}
                      {optionIndex === response.correct_option ? ' · Correct' : ''}
                      {optionIndex === response.selected_option ? ' · Student answer' : ''}
                    </li>
                  ))}
                  {response.selected_option === null && <li className="italic text-slate-400 dark:text-slate-500">Unanswered</li>}
                </ol>
                {response.explanation && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Explanation: {response.explanation}</p>}
              </article>
            ))}
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">No saved responses are available.</p>
        )}
      </Modal>

      {/* Allow One More Chance Confirmation Modal */}
      <Modal
        isOpen={Boolean(selectedRowForReopen)}
        onClose={() => !reopening && setSelectedRowForReopen(null)}
        title="Allow One More Chance"
        description={`Grant permission to resume the exam for ${selectedRowForReopen?.name || 'Student'} (${selectedRowForReopen?.usn || ''})`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900/60 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 space-y-2">
            <p className="font-bold text-sm">⚠️ Important Security & Reattempt Policy</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>This action grants <strong>exactly one continuation opportunity</strong> for this student.</li>
              <li>The student's previously saved answers and score will be completely preserved.</li>
              <li>The student will resume with their remaining permitted time from when fullscreen was exited.</li>
              <li>Any subsequent fullscreen exit will permanently finalize and submit the attempt without another reopening opportunity.</li>
            </ul>
          </div>

          {selectedRowForReopen?.reopen_student_reason && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs dark:border-amber-900/60 dark:bg-amber-950/30">
              <p className="font-semibold text-amber-900 dark:text-amber-200 text-[11px] mb-1">Student's Appeal / Reason:</p>
              <p className="text-amber-800 dark:text-amber-300 italic">"{selectedRowForReopen.reopen_student_reason}"</p>
            </div>
          )}

          {isQuizEnded && (
            <Alert variant="warning" title="Quiz deadline passed">
              The quiz has ended. No further attempts, reapprovals or extensions are permitted.
            </Alert>
          )}

          {reopenError  && (
            <Alert variant="error" title="Could not grant chance">
              {reopenError}
            </Alert>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Admin Approval Note / Reason
            </label>
            <input
              type="text"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="e.g. Accidental fullscreen exit appeal approved"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={reopening}
              onClick={() => setSelectedRowForReopen(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-amber-600 hover:bg-amber-700 text-white"
              isLoading={reopening}
              disabled={isQuizEnded}
              onClick={() => void handleConfirmApproveReopen()}
            >
              Confirm & Allow Chance
            </Button>
          </div>
        </div>
      </Modal>

      {/* Decline Reopening Confirmation Modal */}
      <Modal
        isOpen={Boolean(selectedRowForReject)}
        onClose={() => !rejecting && setSelectedRowForReject(null)}
        title="Decline Reopening"
        description={`Decline or revoke permission to resume the exam for ${selectedRowForReject?.name || 'Student'} (${selectedRowForReject?.usn || ''})`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Confirm that no additional chance will be granted to {selectedRowForReject?.name}. If the attempt was previously approved or active, it will be marked as submitted.
          </p>

          {selectedRowForReject?.reopen_student_reason && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-3.5 text-xs dark:border-rose-900/60 dark:bg-rose-950/30">
              <p className="font-semibold text-rose-900 dark:text-rose-200 text-[11px] mb-1">Student's Appeal / Reason:</p>
              <p className="text-rose-800 dark:text-rose-300 italic">"{selectedRowForReject.reopen_student_reason}"</p>
            </div>
          )}

          {rejectError && (
            <Alert variant="error" title="Action failed">
              {rejectError}
            </Alert>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Admin Decline Note / Reason
            </label>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Violation of examination integrity policy"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={rejecting}
              onClick={() => setSelectedRowForReject(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-rose-600 hover:bg-rose-700 text-white"
              isLoading={rejecting}
              onClick={() => void handleConfirmRejectReopen()}
            >
              Confirm Decline
            </Button>
          </div>
        </div>
      </Modal>

      {/* Move to Pending Confirmation Modal */}
      <Modal
        isOpen={Boolean(selectedRowForPending)}
        onClose={() => !movingToPending && setSelectedRowForPending(null)}
        title="Move Request to Pending"
        description={`Return request to pending review for ${selectedRowForPending?.name || 'Student'} (${selectedRowForPending?.usn || ''})`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            This will return the student's appeal to pending review status. The student will not be able to resume until an explicit approval is granted.
          </p>

          {pendingError && (
            <Alert variant="error" title="Action failed">
              {pendingError}
            </Alert>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Admin Note / Reason
            </label>
            <input
              type="text"
              value={pendingReason}
              onChange={(e) => setPendingReason(e.target.value)}
              placeholder="e.g. Re-evaluating student explanation with department head"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={movingToPending}
              onClick={() => setSelectedRowForPending(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-amber-600 hover:bg-amber-700 text-white"
              isLoading={movingToPending}
              onClick={() => void handleConfirmMoveToPending()}
            >
              Move to Pending
            </Button>
          </div>
        </div>
      </Modal>

      {data?.quiz && (
        <LiveQuizExtendTimeModal
          isOpen={showExtendTimeModal}
          onClose={() => setShowExtendTimeModal(false)}
          quizId={data.quiz.id}
          quizTitle={data.quiz.title}
          attemptDurationMinutes={data.quiz.attempt_duration_minutes}
          scheduledEndAt={data.quiz.scheduled_end_at || ''}
          earliestActiveDeadlineAt={data.quiz.earliest_active_deadline_at}
          activeAttemptCount={data.quiz.active_attempt_count}
          onSuccess={(result) => {
            setNotice(`Quiz duration increased by ${result.added_minutes} minutes. ${result.affected_attempt_count} active student timers were updated.`);
            void refresh();
          }}
        />
      )}
    </div>
  );
};
