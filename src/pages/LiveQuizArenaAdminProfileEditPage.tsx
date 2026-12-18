import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  User,
  ShieldCheck,
  Building,
  KeyRound,
  Save,
  X,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  ArrowLeft,
  Loader2,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useLiveQuizArenaAdmin } from './LiveQuizArenaAdminLayout';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import { DepartmentSelector } from '../components/DepartmentSelector';
import { findDepartmentCatalogMatch } from '../constants/departments';
import {
  getAdminSecretStatus,
  updateAdminProfile,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  normalizeAdminId,
} from '../services/liveQuizArena/liveQuizArenaService';
import { fetchProfile } from '../services/profile/profileService';

export const LiveQuizArenaAdminProfileEditPage: React.FC = () => {
  const { user, profile } = useAuth();
  const { colleges } = useLiveQuizArenaAdmin();
  const navigate = useNavigate();

  const primaryCollege = colleges[0];

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [departmentValue, setDepartmentValue] = useState('');
  const [isCustomDepartment, setIsCustomDepartment] = useState(false);
  const [adminId, setAdminId] = useState('');

  // Load existing profile and secret status
  useEffect(() => {
    let isCancelled = false;

    async function loadCurrentDetails() {
      if (!user) return;
      try {
        setLoading(true);
        setError(null);

        // Fetch from status and profiles table in parallel
        const [status, userProf] = await Promise.all([
          getAdminSecretStatus(primaryCollege?.id).catch(() => null),
          fetchProfile(user.id).catch(() => null),
        ]);

        if (isCancelled) return;

        const currentName = status?.full_name || userProf?.name || user.user_metadata?.full_name || '';
        const currentDept = status?.department || userProf?.department || user.user_metadata?.department || '';
        const currentAdminId = status?.admin_id || user.user_metadata?.admin_id || '';

        setFullName(currentName);
        setAdminId(currentAdminId);

        // Match department to standard catalog or keep custom department
        const matchedCatalog = findDepartmentCatalogMatch(currentDept);
        if (matchedCatalog) {
          setDepartmentValue(matchedCatalog.name);
          setIsCustomDepartment(false);
        } else if (currentDept.trim()) {
          setDepartmentValue(currentDept.trim());
          setIsCustomDepartment(true);
        } else {
          setDepartmentValue('');
          setIsCustomDepartment(false);
        }
      } catch (err) {
        if (!isCancelled) {
          setError(err instanceof Error ? err.message : 'Could not load current admin details.');
        }
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    void loadCurrentDetails();

    return () => {
      isCancelled = true;
    };
  }, [user, primaryCollege?.id]);

  const effectiveDepartment = departmentValue.trim();

  // Tokens for live derivation preview
  const nameToken = extractAdminNameToken(fullName);
  const deptToken = extractAdminDeptToken(effectiveDepartment);
  const idToken = extractAdminIdToken(adminId);

  let previewSecret = '';
  let previewError = '';
  if (fullName.trim() && effectiveDepartment.trim() && adminId.trim()) {
    try {
      previewSecret = generateIdentityBasedAdminSecret(
        fullName.trim(),
        effectiveDepartment.trim(),
        adminId.trim()
      );
    } catch (e) {
      previewError = e instanceof Error ? e.message : 'Invalid parameters';
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanName = fullName.trim();
    const cleanDept = effectiveDepartment.trim();
    const cleanAdminId = adminId.trim();

    if (!cleanName) {
      setError('Please enter your full name.');
      return;
    }
    if (cleanName.length < 2) {
      setError('Full name must be at least 2 characters long.');
      return;
    }

    if (!cleanDept) {
      setError('Please select or specify your department.');
      return;
    }
    if (cleanDept.length < 2) {
      setError('Department must be at least 2 characters long.');
      return;
    }

    if (!cleanAdminId) {
      setError('Please enter your administrator ID.');
      return;
    }
    if (cleanAdminId.length < 3) {
      setError('Administrator ID must be at least 3 characters long.');
      return;
    }

    if (!/^[A-Za-z0-9\-_/]+$/.test(cleanAdminId)) {
      setError('Administrator ID may only contain letters, numbers, hyphens, and slashes.');
      return;
    }

    try {
      setSaving(true);
      await updateAdminProfile({
        full_name: cleanName,
        department: cleanDept,
        admin_id: cleanAdminId,
        college_id: primaryCollege?.id,
      });

      // Navigate back to Admin Profile with updated query param
      navigate('/live-quiz-arena/admin/profile?updated=true', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update administrator profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    navigate('/live-quiz-arena/admin/profile');
  };

  return (
    <section className="max-w-2xl space-y-6 pb-12">
      {/* Top Navigation */}
      <div>
        <button
          type="button"
          onClick={handleCancel}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Profile & Security</span>
        </button>
      </div>

      {/* Header */}
      <header>
        <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400">
          <ShieldCheck className="h-5 w-5" />
          <span className="text-xs font-bold uppercase tracking-wider">Identity Settings</span>
        </div>
        <h1 className="mt-1 text-2xl font-black text-slate-900 dark:text-white sm:text-3xl">
          Edit Administrator Profile
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Update your verified identity credentials. These three fields deterministically construct your Live Quiz Arena Secret Code.
        </p>
      </header>

      {error && (
        <Alert variant="error" title="Profile Error">
          {error}
        </Alert>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900 flex items-center justify-center gap-3 text-slate-500 dark:text-slate-400 text-sm">
          <Loader2 className="h-5 w-5 animate-spin text-violet-600 dark:text-violet-400" />
          <span>Loading current profile details...</span>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-6 space-y-5">
            {/* Institution Affiliation (Read-only) */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Authorized College
              </label>
              <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                <Building className="h-4 w-4 text-violet-500 shrink-0" />
                <span className="font-semibold">{primaryCollege?.name || 'Authorized College'}</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Institutional affiliation is determined by your approved college membership.
              </p>
            </div>

            {/* 1. Full Name */}
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="admin-full-name"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300"
                >
                  1. Administrator Full Name <span className="text-red-500">*</span>
                </label>
                {nameToken && (
                  <span className="font-mono text-xs font-bold text-violet-600 dark:text-violet-400">
                    Initials: {nameToken}
                  </span>
                )}
              </div>
              <input
                id="admin-full-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Rashmi Madhvacharya Chimmalagi"
                required
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Academic titles like Dr. or Prof. will be safely recognized and stripped when generating initials.
              </p>
            </div>

            {/* 2. Department */}
            <div>
              {deptToken && (
                <div className="mb-1 flex justify-end">
                  <span className="font-mono text-xs font-bold text-violet-600 dark:text-violet-400">
                    Code: {deptToken}
                  </span>
                </div>
              )}
              <DepartmentSelector
                label="2. Department"
                required
                value={departmentValue}
                isCustomSelected={isCustomDepartment}
                onChange={(nextDepartment, isCustom) => {
                  setDepartmentValue(nextDepartment);
                  setIsCustomDepartment(isCustom);
                }}
                placeholder="Search or select your department"
                customPlaceholder="Enter your department name"
                helperText="Search all supported departments or select Other / Custom Department."
              />
            </div>

            {/* 3. Admin ID */}
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="admin-id"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300"
                >
                  3. Administrator ID <span className="text-red-500">*</span>
                </label>
                {idToken && (
                  <span className="font-mono text-xs font-bold text-violet-600 dark:text-violet-400">
                    Normalized: {idToken}
                  </span>
                )}
              </div>
              <input
                id="admin-id"
                type="text"
                value={adminId}
                onChange={(e) => setAdminId(e.target.value)}
                placeholder="e.g. BEC-CSE-024"
                required
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-mono text-slate-900 placeholder-slate-400 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Institutional administrator identifier assigned by your college (e.g. BEC-CSE-024).
              </p>
            </div>
          </div>

          {/* Live Preview Card */}
          <div className="rounded-2xl border border-violet-200 bg-violet-50/50 p-5 dark:border-violet-900/60 dark:bg-violet-950/20 space-y-3">
            <div className="flex items-center gap-2 text-violet-700 dark:text-violet-300">
              <Sparkles className="h-4 w-4" />
              <span className="text-xs font-bold uppercase tracking-wider">
                Live Derived Secret Code Preview
              </span>
            </div>

            {previewSecret ? (
              <div className="space-y-2">
                <div className="rounded-xl border border-violet-200 bg-white p-3.5 text-center font-mono text-base font-black tracking-wider text-violet-700 shadow-xs dark:border-violet-900 dark:bg-slate-900 dark:text-violet-300">
                  {previewSecret}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="rounded bg-violet-100 px-2 py-0.5 font-mono text-violet-800 dark:bg-violet-900/40 dark:text-violet-300">
                    Initials: {nameToken}
                  </span>
                  <span>+</span>
                  <span className="rounded bg-violet-100 px-2 py-0.5 font-mono text-violet-800 dark:bg-violet-900/40 dark:text-violet-300">
                    Dept: {deptToken}
                  </span>
                  <span>+</span>
                  <span className="rounded bg-violet-100 px-2 py-0.5 font-mono text-violet-800 dark:bg-violet-900/40 dark:text-violet-300">
                    Admin ID: {idToken}
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white/60 p-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
                {previewError || 'Enter your Full Name, Department, and Administrator ID to see your deterministic secret code preview.'}
              </div>
            )}
          </div>

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleCancel}
              disabled={saving}
              className="text-xs font-semibold px-4 py-2"
            >
              <X className="h-3.5 w-3.5 mr-1.5" />
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={saving}
              className="bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold px-5 py-2 shadow-xs"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  Saving Changes...
                </>
              ) : (
                <>
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
};
