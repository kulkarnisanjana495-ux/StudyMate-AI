import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Clock, RotateCcw, Search, ShieldCheck, X } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../hooks/useAuth';
import { useLiveQuizArenaAdmin } from './LiveQuizArenaAdminLayout';
import {
  approveStudentAcademicRequest,
  getAdminStudentRequests,
  rejectStudentAcademicRequest,
  setStudentCohortStatus,
  type LiveQuizStudentAcademicRequest,
  type StudentCohortApprovalStatus,
  type StudentRequestStatus,
} from '../services/liveQuizArena/liveQuizArenaService';

export const LiveQuizArenaStudentApprovalPage: React.FC = () => {
  const { colleges } = useLiveQuizArenaAdmin();
  const { user } = useAuth();
  const currentAdminId = user?.id || '';
  const [selectedCollegeId, setSelectedCollegeId] = useState<string>(colleges[0]?.id || '');
  const [requests, setRequests] = useState<LiveQuizStudentAcademicRequest[]>([]);
  const [statusFilter, setStatusFilter] = useState<StudentRequestStatus | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [actionInProgressId, setActionInProgressId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Reject modal state
  const [rejectingRequest, setRejectingRequest] = useState<LiveQuizStudentAcademicRequest | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');

  // Move-to-Pending modal state
  const [pendingModalRequest, setPendingModalRequest] = useState<LiveQuizStudentAcademicRequest | null>(null);
  const [pendingReason, setPendingReason] = useState('');

  // Audit history modal state
  const [historyModalRequest, setHistoryModalRequest] = useState<LiveQuizStudentAcademicRequest | null>(null);
  type LiveQuizStudentRequestAuditLog = Record<string, unknown>;
  const [auditLogs, setAuditLogs] = useState<LiveQuizStudentRequestAuditLog[]>([]);
  const [loadingsetLoadingHistory] = useState(false);

  const loadRequests = useCallback(async () => {
    if (!selectedCollegeId) return;
    setLoading(true);
    setError('');
    try {
      const data = await getAdminStudentRequests(
        selectedCollegeId,
        statusFilter === 'all' ? undefined : statusFilter
      );
      setRequests(data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Student academic requests could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [selectedCollegeId, statusFilter]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const handleApprove = async (request: LiveQuizStudentAcademicRequest) => {
    setActionInProgressId(request.id);
    setError('');
    setNotice('');
    try {
      await approveStudentAcademicRequest(request.id, selectedCollegeId);
      setNotice(`Approved USN ${request.usn} for ${request.full_name}. Academic profile verified.`);
      await loadRequests();
    } catch (approveError) {
      setError(approveError instanceof Error ? approveError.message : 'Could not approve student request.');
    } finally {
      setActionInProgressId(null);
    }
  };

  const handleRejectConfirm = async () => {
    if (!rejectingRequest) return;
    setActionInProgressId(rejectingRequest.id);
    setError('');
    setNotice('');
    try {
      await rejectStudentAcademicRequest(rejectingRequest.id, selectedCollegeId, rejectionReason);
      setNotice(`Rejected request for USN ${rejectingRequest.usn}. Status updated.`);
      setRejectingRequest(null);
      setRejectionReason('');
      await loadRequests();
    } catch (rejectError) {
      setError(rejectError instanceof Error ? rejectError.message : 'Could not reject student request.');
    } finally {
      setActionInProgressId(null);
    }
  };

  const handleMoveToPendingConfirm = async () => {
    if (!pendingModalRequest) return;
    setActionInProgressId(pendingModalRequest.id);
    setError('');
    setNotice('');
    try {
      await setStudentCohortStatus(
        pendingModalRequest.id,
        selectedCollegeId,
        'pending',
        pendingReason.trim() || undefined
      );
      setNotice(`Moved USN ${pendingModalRequest.usn} (${pendingModalRequest.full_name}) to Pending. Verification revoked until next approval.`);
      setPendingModalRequest(null);
      setPendingReason('');
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move student request to pending.');
    } finally {
      setActionInProgressId(null);
    }
  };

  const filteredRequests = useMemo(() => {
    const adminScoped = requests.filter((r) => {
      if (r.status === 'approved') {
        return Boolean(currentAdminId) && r.reviewed_by === currentAdminId;
      }
      return true;
    });

    if (!searchQuery.trim()) return adminScoped;
    const query = searchQuery.trim().toLowerCase();
    return adminScoped.filter((r) =>
      r.full_name.toLowerCase().includes(query) ||
      r.usn.toLowerCase().includes(query) ||
      r.email.toLowerCase().includes(query) ||
      r.department.toLowerCase().includes(query) ||
      r.branch.toLowerCase().includes(query)
    );
  }, [requests, searchQuery, currentAdminId]);

  const pendingCount = useMemo(() => {
    return requests.filter((r) => r.status === 'pending').length;
  }, [requests]);

  const selectedCollegeName = colleges.find((c) => c.id === selectedCollegeId)?.name || 'Selected College';

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Student Cohort Approvals</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Verify student identity details (USN, department, branch, division) for {selectedCollegeName}.
          </p>
        </div>
        {colleges.length > 1 && (
          <select
            value={selectedCollegeId}
            onChange={(e) => setSelectedCollegeId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {colleges.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </header>

      {error && <Alert variant="error" title="Cohort approval error">{error}</Alert>}
      {notice && <Alert variant="success" title="Success">{notice}</Alert>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Status Tabs */}
        <div className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setStatusFilter('pending')}
            className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
              statusFilter === 'pending'
                ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-900 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            Pending
            {pendingCount > 0 && (
              <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 text-[10px] text-white">
                {pendingCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('approved')}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
              statusFilter === 'approved'
                ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-900 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Approved
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('rejected')}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
              statusFilter === 'rejected'
                ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-900 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Rejected
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
              statusFilter === 'all'
                ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-900 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            All Requests
          </button>
        </div>

        {/* Search */}
        <div className="relative min-w-[260px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Search USN, name, department..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Loading student requests…
        </div>
      ) : filteredRequests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
          No student academic requests found for {statusFilter === 'all' ? 'the selected college' : `status "${statusFilter}"`}.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">Student</th>
                <th className="px-4 py-3 font-semibold">USN</th>
                <th className="px-4 py-3 font-semibold">Department & Branch</th>
                <th className="px-4 py-3 font-semibold">Year & Division</th>
                <th className="px-4 py-3 font-semibold">Semester</th>
                <th className="px-4 py-3 font-semibold">Submitted (IST)</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRequests.map((req) => (
                <tr key={req.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <p className="font-bold text-slate-900 dark:text-white">{req.full_name}</p>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">{req.email}</p>
                  </td>
                  <td className="px-4 py-3 font-mono font-bold text-indigo-600 dark:text-indigo-400">
                    {req.usn}
                  </td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-800 dark:text-slate-200">{req.department}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Branch: {req.branch}</p>
                  </td>
                  <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                    <p>{req.year_of_study}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Sec/Div: {req.division}</p>
                  </td>
                  <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                    {req.semester}
                  </td>
                  <td className="px-4 py-3 text-[11px] text-slate-500 dark:text-slate-400">
                    {new Date(req.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        req.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : req.status === 'rejected'
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                      }`}
                    >
                      {req.status}
                    </span>
                    {req.rejection_reason && (
                      <p className="mt-1 text-[10px] text-rose-600 dark:text-rose-400">
                        {req.rejection_reason}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {req.status === 'pending' && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={actionInProgressId === req.id}
                            isLoading={actionInProgressId === req.id}
                            leftIcon={<Check className="h-3.5 w-3.5" />}
                            onClick={() => void handleApprove(req)}
                          >
                            Approve
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={actionInProgressId === req.id}
                            leftIcon={<X className="h-3.5 w-3.5 text-rose-500" />}
                            onClick={() => {
                              setRejectingRequest(req);
                              setRejectionReason('');
                            }}
                          >
                            Reject
                          </Button>
                        </>
                      )}

                      {req.status === 'approved' && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-300 dark:border-amber-700 dark:hover:bg-amber-950/40"
                            disabled={actionInProgressId === req.id}
                            isLoading={actionInProgressId === req.id}
                            leftIcon={<Clock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                            onClick={() => {
                              setPendingModalRequest(req);
                              setPendingReason('');
                            }}
                          >
                            Move to Pending
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={actionInProgressId === req.id}
                            leftIcon={<X className="h-3.5 w-3.5 text-rose-500" />}
                            onClick={() => {
                              setRejectingRequest(req);
                              setRejectionReason('');
                            }}
                          >
                            Reject
                          </Button>
                        </>
                      )}

                      {req.status === 'rejected' && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={actionInProgressId === req.id}
                            isLoading={actionInProgressId === req.id}
                            leftIcon={<Check className="h-3.5 w-3.5" />}
                            onClick={() => void handleApprove(req)}
                          >
                            Approve
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-300 dark:border-amber-700 dark:hover:bg-amber-950/40"
                            disabled={actionInProgressId === req.id}
                            leftIcon={<Clock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                            onClick={() => {
                              setPendingModalRequest(req);
                              setPendingReason('');
                            }}
                          >
                            Move to Pending
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Reject Modal */}
      {rejectingRequest && (
        <Modal
          isOpen={Boolean(rejectingRequest)}
          title={`Reject Academic Request — ${rejectingRequest.full_name} (${rejectingRequest.usn})`}
          onClose={() => setRejectingRequest(null)}
        >
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Please provide a reason for rejecting this academic request. The student will be notified and given the option to correct and resubmit their details.
            </p>
            <textarea
              rows={3}
              placeholder="e.g., USN does not match official college register or incorrect department entered."
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-900 outline-none focus:border-rose-500 focus:ring-2 focus:ring-rose-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setRejectingRequest(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                isLoading={actionInProgressId === rejectingRequest.id}
                onClick={() => void handleRejectConfirm()}
              >
                Confirm Rejection
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Move to Pending Modal */}
      {pendingModalRequest && (
        <Modal
          isOpen={Boolean(pendingModalRequest)}
          title={`Move to Pending — ${pendingModalRequest.full_name} (${pendingModalRequest.usn})`}
          onClose={() => setPendingModalRequest(null)}
        >
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Moving this student back to <strong>Pending</strong> will revoke their verified designation and require explicit re-approval before they can join live quizzes. All submitted cohort details (USN, department, division, year) will be safely preserved.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Reason / Note (Optional)
              </label>
              <textarea
                rows={3}
                placeholder="e.g., Need to verify semester marks or USN transfer with registrar."
                value={pendingReason}
                onChange={(e) => setPendingReason(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-900 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPendingModalRequest(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs"
                isLoading={actionInProgressId === pendingModalRequest.id}
                onClick={() => void handleMoveToPendingConfirm()}
              >
                Confirm Move to Pending
              </Button>
            </div>
          </div>
        </Modal>
      )}

    </div>
  );
};
