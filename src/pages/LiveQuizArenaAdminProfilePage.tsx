import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  User,
  ShieldCheck,
  KeyRound,
  RefreshCw,
  Eye,
  EyeOff,
  Copy,
  Check,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Building,
  Sparkles,
  Edit,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { generateAdminRecoveryCodes } from '../services/auth/adminAuthService';
import { useLiveQuizArenaAdmin } from './LiveQuizArenaAdminLayout';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import { Modal } from '../components/ui/Modal';
import {
  getAdminSecretStatus,
  changeAdminSecretCode,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  validateCustomAdminSecret,
  type AdminSecretStatusOutput,
} from '../services/liveQuizArena/liveQuizArenaService';

export const LiveQuizArenaAdminProfilePage: React.FC = () => {
  const { user, profile } = useAuth();
  const { colleges } = useLiveQuizArenaAdmin();

  // Secret status state
  const [secretStatus, setSecretStatus] = useState<AdminSecretStatusOutput | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');

  // Eye explanation modal
  const [showEyeExplanation, setShowEyeExplanation] = useState(false);

  // Change secret modal state
  const [isChangeModalOpen, setIsChangeModalOpen] = useState(false);
  const [authMethod, setAuthMethod] = useState<'password' | 'current_secret'>('password');
  const [verifyPassword, setVerifyPassword] = useState('');
  const [verifyCurrentSecret, setVerifyCurrentSecret] = useState('');
  const [showVerifyCredential, setShowVerifyCredential] = useState(false);

  // Generation vs Custom state
  const [isCustomMode, setIsCustomMode] = useState(false);
  const [generatedCode, setGeneratedCode] = useState('');
  const [customSecret, setCustomSecret] = useState('');
  const [confirmCustomSecret, setConfirmCustomSecret] = useState('');
  const [showCustomSecret, setShowCustomSecret] = useState(false);
  const [showConfirmCustomSecret, setShowConfirmCustomSecret] = useState(false);

  // Submitting state
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  // Success reveal phase state
  const [newPlaintextCode, setNewPlaintextCode] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [savedAcknowledged, setSavedAcknowledged] = useState(false);

  // Recovery codes state for existing admins
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState(false);
  const [recoveryVerifySecret, setRecoveryVerifySecret] = useState('');
  const [showRecoverySecret, setShowRecoverySecret] = useState(false);
  const [recoverySubmitting, setRecoverySubmitting] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  const [generatedRecoveryCodes, setGeneratedRecoveryCodes] = useState<string[]>([]);
  const [copiedRecoveryBatch, setCopiedRecoveryBatch] = useState(false);
  const [savedRecoveryBatchAck, setSavedRecoveryBatchAck] = useState(false);

  // College prefix helper
  const primaryCollege = colleges[0];

  // Admin identity fields resolved from verified status/profile/auth
  const fullName = (secretStatus?.full_name || profile?.name || user?.user_metadata?.full_name || '').trim();
  const department = (secretStatus?.department || profile?.department || user?.user_metadata?.department || '').trim();
  const adminId = (secretStatus?.admin_id || user?.user_metadata?.admin_id || '').trim();
  const isIdentityComplete = Boolean(fullName && department && adminId);

  const loadStatus = useCallback(async () => {
    try {
      setLoadingStatus(true);
      setStatusError('');
      const status = await getAdminSecretStatus(primaryCollege?.id);
      setSecretStatus(status);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not load secret code status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [primaryCollege?.id]);

  const [searchParams] = useSearchParams();

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (searchParams.get('updated') === 'true') {
      setProfileSuccess(
        'Administrator profile details updated successfully! Your verified identity credentials have been refreshed.'
      );
    }
  }, [searchParams]);

  // Generate identity-based code when modal opens or regenerated
  const initGeneratedCode = useCallback(() => {
    if (fullName && department && adminId) {
      try {
        const code = generateIdentityBasedAdminSecret(fullName, department, adminId);
        setGeneratedCode(code);
      } catch {
        setGeneratedCode('');
      }
    } else {
      setGeneratedCode('');
    }
  }, [fullName, department, adminId]);

  const handleOpenChangeModal = () => {
    setShowEyeExplanation(false);
    setAuthMethod('password');
    setVerifyPassword('');
    setVerifyCurrentSecret('');
    setShowVerifyCredential(false);
    setIsCustomMode(false);
    setCustomSecret('');
    setConfirmCustomSecret('');
    setShowCustomSecret(false);
    setShowConfirmCustomSecret(false);
    setModalError('');
    setNewPlaintextCode(null);
    setCodeCopied(false);
    setSavedAcknowledged(false);
    initGeneratedCode();
    setIsChangeModalOpen(true);
  };

  const handleRegenerateCode = () => {
    initGeneratedCode();
  };

  const handleCopyNewCode = () => {
    if (!newPlaintextCode) return;
    navigator.clipboard.writeText(newPlaintextCode);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 2500);
  };

  const handleCloseChangeModal = () => {
    // Clear sensitive plaintext code completely
    setNewPlaintextCode(null);
    setVerifyPassword('');
    setVerifyCurrentSecret('');
    setCustomSecret('');
    setConfirmCustomSecret('');
    setIsChangeModalOpen(false);
    void loadStatus();
  };

  // Custom validation checks
  const customValidation = validateCustomAdminSecret(customSecret);
  const hasMinLength = customSecret.length >= 8;
  const hasLettersAndNumbers = /[A-Za-z]/.test(customSecret) && /[0-9]/.test(customSecret);
  const hasLettersNumbersHyphensOnly = customSecret.length > 0 && /^[A-Za-z0-9-]+$/.test(customSecret);
  const hasNoSpaces = !/\s/.test(customSecret);
  const secretsMatch = customSecret.length > 0 && customSecret === confirmCustomSecret;

  const handleSubmitChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setModalError('');

    // Check verification credential
    if (authMethod === 'password' && !verifyPassword) {
      setModalError('Please enter your account password to verify your identity.');
      return;
    }
    if (authMethod === 'current_secret' && !verifyCurrentSecret.trim()) {
      setModalError('Please enter your current secret code to verify your identity.');
      return;
    }

    // Determine target code
    const targetCode = isCustomMode ? customSecret.trim() : generatedCode.trim();

    if (!isCustomMode && !isIdentityComplete) {
      setModalError(
        'Administrator Full Name, Department, and Admin ID must all be registered in your profile before an identity-based secret code can be generated. Please complete your profile details.'
      );
      return;
    }

    if (!targetCode) {
      setModalError(
        isCustomMode
          ? 'Please enter a custom secret code.'
          : 'Please generate an identity-based secret code.'
      );
      return;
    }

    if (isCustomMode) {
      if (!hasMinLength) {
        setModalError('Custom secret code must be at least 8 characters long.');
        return;
      }
      if (!hasLettersAndNumbers) {
        setModalError('Custom secret code must contain both letters and numbers.');
        return;
      }
      if (!hasNoSpaces) {
        setModalError('Custom secret code cannot contain spaces.');
        return;
      }
      if (!customValidation.valid) {
        setModalError(customValidation.message || 'Custom secret code is invalid.');
        return;
      }
      if (!secretsMatch) {
        setModalError('The custom secret code and confirmation do not match.');
        return;
      }
    }

    try {
      setSubmitting(true);
      const res = await changeAdminSecretCode({
        college_id: primaryCollege?.id,
        password: authMethod === 'password' ? verifyPassword : undefined,
        current_secret_code: authMethod === 'current_secret' ? verifyCurrentSecret.trim() : undefined,
        new_secret: targetCode,
        is_custom: isCustomMode,
      });

      // Show success reveal screen with the plaintext code shown once
      setNewPlaintextCode(res.secret_code || targetCode);
      setProfileSuccess(res.message || 'Secret code updated successfully!');
      // Clear password inputs immediately
      setVerifyPassword('');
      setVerifyCurrentSecret('');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to update secret code.');
    } finally {
      setSubmitting(false);
    }
  };

  const formatLastChanged = (isoString?: string | null) => {
    if (!isoString) return 'Not recorded';
    try {
      const date = new Date(isoString);
      return (
        date.toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }) +
        ' at ' +
        date.toLocaleTimeString(undefined, {
          hour: 'numeric',
          minute: '2-digit',
        })
      );
    } catch {
      return isoString;
    }
  };

  return (
    <section className="max-w-3xl space-y-6 pb-12">
      {/* Header */}
      <header>
        <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400">
          <ShieldCheck className="h-5 w-5" />
          <span className="text-xs font-bold uppercase tracking-wider">Admin Security Settings</span>
        </div>
        <h1 className="mt-1 text-2xl font-black text-slate-900 dark:text-white sm:text-3xl">
          Admin Profile & Security
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Account identity, authorized college privileges, and secret code management.
        </p>
      </header>

      {profileSuccess && (
        <Alert variant="success" title="Security Update">
          {profileSuccess}
        </Alert>
      )}

      {/* 1. Account Details Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-300">
              <User className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {profile?.name || user?.user_metadata?.full_name || user?.email}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">{user?.email}</p>
            </div>
          </div>
          <Link
            to="/live-quiz-arena/admin/profile/edit"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition shrink-0"
          >
            <Edit className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
            <span>Edit Profile Details</span>
          </Link>
        </div>

        <dl className="mt-6 grid gap-4 border-t border-slate-100 pt-5 text-sm dark:border-slate-800 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Authorized Colleges
            </dt>
            <dd className="mt-1 flex items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
              <Building className="h-4 w-4 text-violet-500 shrink-0" />
              <span>{colleges.map((c) => c.name).join(', ') || 'Not specified'}</span>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Administrator ID
            </dt>
            <dd className="mt-1 font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
              {adminId || 'Configured via College Registration'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Department
            </dt>
            <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
              {department || (
                <span className="text-amber-600 dark:text-amber-400 text-xs">
                  Not registered (Complete profile)
                </span>
              )}
            </dd>
          </div>
        </dl>
      </div>

      {/* 2. Secret Code & Security Section (NEW) */}
      <div className="rounded-2xl border border-violet-200/90 bg-white p-5 shadow-xs dark:border-violet-900/60 dark:bg-slate-900 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-300">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Secret Code & Security</h2>
                {secretStatus?.configured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800">
                    <CheckCircle2 className="h-3 w-3" />
                    Configured
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800">
                    <AlertTriangle className="h-3 w-3" />
                    Not Configured
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Your Secret Code acts as a required second-factor authentication key for all Live Quiz Arena administrative actions.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="primary"
            className="flex items-center gap-2 shrink-0 bg-violet-600 hover:bg-violet-700 text-white font-semibold text-xs shadow-xs"
            onClick={handleOpenChangeModal}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Change Secret Code</span>
          </Button>
        </div>

        {statusError && (
          <div className="mt-4">
            <Alert variant="error" title="Status Error">
              {statusError}
            </Alert>
          </div>
        )}

        {/* Identity Credentials for Secret Code Generation */}
        <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              Verified Identity for Secret Code Generation
            </span>
            <div className="flex items-center gap-2">
              <Link
                to="/live-quiz-arena/admin/profile/edit"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition"
              >
                <Edit className="h-3 w-3 text-violet-500" />
                <span>Edit Details</span>
              </Link>
              {isIdentityComplete ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800">
                  <Check className="h-3 w-3" /> Identity Verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800">
                  <AlertTriangle className="h-3 w-3" /> Incomplete Profile
                </span>
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-lg bg-white p-3 border border-slate-200 dark:border-slate-800 dark:bg-slate-900 space-y-1">
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider">1. Full Name</span>
              <strong className="text-slate-900 dark:text-white block truncate text-xs" title={fullName || 'Missing'}>
                {fullName || <span className="text-amber-600 dark:text-amber-400 font-normal">Not Registered</span>}
              </strong>
              {fullName && (
                <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-semibold block">
                  Initials: {extractAdminNameToken(fullName)}
                </span>
              )}
            </div>

            <div className="rounded-lg bg-white p-3 border border-slate-200 dark:border-slate-800 dark:bg-slate-900 space-y-1">
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider">2. Department</span>
              <strong className="text-slate-900 dark:text-white block truncate text-xs" title={department || 'Missing'}>
                {department || <span className="text-amber-600 dark:text-amber-400 font-normal">Not Registered</span>}
              </strong>
              {department && (
                <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-semibold block">
                  Code: {extractAdminDeptToken(department)}
                </span>
              )}
            </div>

            <div className="rounded-lg bg-white p-3 border border-slate-200 dark:border-slate-800 dark:bg-slate-900 space-y-1">
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider">3. Admin ID</span>
              <strong className="text-slate-900 dark:text-white block font-mono truncate text-xs" title={adminId || 'Missing'}>
                {adminId || <span className="text-amber-600 dark:text-amber-400 font-normal">Not Registered</span>}
              </strong>
              {adminId && (
                <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-semibold block">
                  Normalized: {extractAdminIdToken(adminId)}
                </span>
              )}
            </div>
          </div>

          {!isIdentityComplete && (
            <div className="rounded-lg bg-amber-50 p-3 border border-amber-200 text-xs text-amber-800 dark:bg-amber-950/40 dark:border-amber-900/60 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Administrator Full Name, Department, and Admin ID must all be registered in your profile before an identity-based secret code can be generated.
                </span>
              </div>
              <Link
                to="/live-quiz-arena/admin/profile/edit"
                className="shrink-0 text-xs font-bold text-amber-900 underline hover:text-amber-700 dark:text-amber-300"
              >
                Complete Profile &rarr;
              </Link>
            </div>
          )}
        </div>

        {/* Display Row */}
        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                Secret Code Key
              </span>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="font-mono text-base font-black tracking-widest text-slate-900 dark:text-white">
                  ••••••••
                </span>
                <button
                  type="button"
                  onClick={() => setShowEyeExplanation(true)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300 transition"
                  title="View Secret Code Info"
                  aria-label="View Secret Code Info"
                >
                  <Eye className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="text-left sm:text-right">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                Last Changed
              </span>
              <p className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
                {loadingStatus ? 'Loading...' : formatLastChanged(secretStatus?.last_changed_at)}
              </p>
            </div>
          </div>
        </div>

        <p className="mt-3.5 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          <span>
            Protected with salted SHA-256 cryptographic hashing. Secret codes cannot be viewed or retrieved in plaintext.
          </span>
        </p>
      </div>

      {/* 3. Eye Explanation Modal */}
      <Modal
        isOpen={showEyeExplanation}
        onClose={() => setShowEyeExplanation(false)}
        title="Secret Code Protected"
      >
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl bg-violet-50 p-3.5 text-violet-800 dark:bg-violet-950/40 dark:text-violet-200">
            <Lock className="h-6 w-6 shrink-0 text-violet-600 dark:text-violet-400" />
            <p className="text-xs leading-relaxed">
              For security, your Secret Code is stored as a one-way salted cryptographic hash (SHA-256) in the database.
              It cannot be reversed or retrieved as plaintext.
            </p>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            If you have forgotten your code or need to rotate credentials, you can securely change it now by verifying your administrator identity.
          </p>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setShowEyeExplanation(false)}>
              Close
            </Button>
            <Button
              type="button"
              variant="primary"
              className="bg-violet-600 hover:bg-violet-700 text-white"
              onClick={handleOpenChangeModal}
            >
              Change Secret Code
            </Button>
          </div>
        </div>
      </Modal>

      {/* 4. Change / Regenerate Secret Code Modal */}
      <Modal
        isOpen={isChangeModalOpen}
        onClose={handleCloseChangeModal}
        title={newPlaintextCode ? 'Secret Code Successfully Updated' : 'Change Secret Code'}
      >
        {newPlaintextCode ? (
          /* SUCCESS / ONE-TIME PLAINTEXT DISPLAY PHASE */
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
              <h3 className="text-sm font-bold">New Secret Code Created</h3>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              Here is your new administrator Secret Code. Please copy and store it securely right now.
            </p>

            {/* Secret Code Display Box */}
            <div className="rounded-2xl border-2 border-violet-500/30 bg-violet-50/70 p-4 text-center dark:border-violet-900/60 dark:bg-violet-950/30">
              <span className="block font-mono text-lg font-black tracking-wider text-violet-950 select-all dark:text-violet-100">
                {newPlaintextCode}
              </span>
            </div>

            <Button
              type="button"
              variant="outline"
              onClick={handleCopyNewCode}
              className="w-full flex items-center justify-center gap-2 text-xs font-bold border-violet-300 text-violet-700 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40"
            >
              {codeCopied ? <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-4 w-4" />}
              <span>{codeCopied ? 'Copied to Clipboard!' : 'Copy Secret Code'}</span>
            </Button>

            {/* One-Time Notice Alert */}
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                <p className="leading-relaxed">
                  <strong>Important:</strong> Save this code securely right now. It is stored as an irreversible hash on the server.
                  This plaintext code will <strong>never be shown again</strong> once you close this dialog.
                </p>
              </div>
            </div>

            {/* Acknowledgment Checkbox */}
            <label className="flex items-center gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={savedAcknowledged}
                onChange={(e) => setSavedAcknowledged(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 accent-violet-600 text-violet-600 focus:ring-violet-500"
              />
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                I have securely copied and saved my new secret code.
              </span>
            </label>

            <div className="flex justify-end pt-2">
              <Button
                type="button"
                variant="primary"
                disabled={!savedAcknowledged}
                onClick={handleCloseChangeModal}
                className="bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs"
              >
                I'm Done / Close
              </Button>
            </div>
          </div>
        ) : (
          /* CONFIGURATION & IDENTITY VERIFICATION FORM */
          <form onSubmit={handleSubmitChange} className="space-y-4">
            {modalError && (
              <Alert variant="error" title="Update Failed">
                {modalError}
              </Alert>
            )}

            {/* Step 1: Identity Verification */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/40 space-y-3">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
                  Step 1: Verify Identity
                </h4>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Confirm your administrator identity to rotate your secret credentials.
              </p>

              {/* Verification Method Toggle */}
              <div className="flex items-center gap-4 text-xs font-medium text-slate-700 dark:text-slate-300">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="authMethod"
                    value="password"
                    checked={authMethod === 'password'}
                    onChange={() => setAuthMethod('password')}
                    className="text-violet-600 focus:ring-violet-500"
                  />
                  <span>Account Password</span>
                </label>
                {secretStatus?.configured && (
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="authMethod"
                      value="current_secret"
                      checked={authMethod === 'current_secret'}
                      onChange={() => setAuthMethod('current_secret')}
                      className="text-violet-600 focus:ring-violet-500"
                    />
                    <span>Current Secret Code</span>
                  </label>
                )}
              </div>

              {/* Password / Current Code Input */}
              <div className="relative">
                <input
                  type={showVerifyCredential ? 'text' : 'password'}
                  value={authMethod === 'password' ? verifyPassword : verifyCurrentSecret}
                  onChange={(e) =>
                    authMethod === 'password'
                      ? setVerifyPassword(e.target.value)
                      : setVerifyCurrentSecret(e.target.value)
                  }
                  placeholder={
                    authMethod === 'password'
                      ? 'Enter your administrator password'
                      : 'Enter your current secret code'
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-9 text-xs text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowVerifyCredential(!showVerifyCredential)}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  {showVerifyCredential ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {/* Step 2: New Secret Code Options */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
                  Step 2: Choose New Secret Code
                </h4>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setIsCustomMode(false)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      !isCustomMode
                        ? 'bg-violet-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    Identity-Based Code
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCustomMode(true)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      isCustomMode
                        ? 'bg-violet-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    Custom Key
                  </button>
                </div>
              </div>

              {!isCustomMode ? (
                /* Identity-Based Mode */
                <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 dark:border-violet-900/60 dark:bg-violet-950/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-violet-900 dark:text-violet-200 flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                      Deterministic Identity-Based Secret Code
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!isIdentityComplete}
                      onClick={handleRegenerateCode}
                      className="flex items-center gap-1.5 text-xs font-semibold text-violet-700 border-violet-300 hover:bg-violet-100 dark:text-violet-300 dark:border-violet-800 dark:hover:bg-violet-950/50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Generate Identity-Based Code
                    </Button>
                  </div>

                  {isIdentityComplete ? (
                    <>
                      {/* Identity Details Pill Overview */}
                      <div className="grid grid-cols-3 gap-2 text-[11px] bg-white/70 p-2.5 rounded-lg border border-violet-100 dark:bg-slate-900/70 dark:border-violet-950">
                        <div>
                          <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Name</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate block">{fullName}</span>
                          <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-semibold">({extractAdminNameToken(fullName)})</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Department</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate block">{department}</span>
                          <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-semibold">({extractAdminDeptToken(department)})</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Admin ID</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate block font-mono">{adminId}</span>
                        </div>
                      </div>

                      {/* Code Display Box */}
                      <div className="rounded-lg bg-white p-3 text-center border-2 border-violet-400/50 dark:border-violet-800 dark:bg-slate-900 shadow-xs">
                        <span className="font-mono text-base font-black tracking-wider text-violet-950 dark:text-violet-100 select-all">
                          {generatedCode || 'Click "Generate Identity-Based Code"'}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        Constructed deterministically from your verified profile credentials: <strong>Full Name ({extractAdminNameToken(fullName)})</strong> + <strong>Department ({extractAdminDeptToken(department)})</strong> + <strong>Admin ID ({extractAdminIdToken(adminId)})</strong>.
                      </p>
                    </>
                  ) : (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 dark:bg-amber-950/40 dark:border-amber-900/60 dark:text-amber-200 space-y-2">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                        <p className="leading-relaxed">
                          Administrator Full Name, Department, and Admin ID must all be registered in your profile before an identity-based secret code can be generated.
                        </p>
                      </div>
                      <Link
                        to="/live-quiz-arena/admin/profile/edit"
                        onClick={() => setIsChangeModalOpen(false)}
                        className="inline-flex items-center gap-1 font-bold text-amber-900 dark:text-amber-300 underline"
                      >
                        Complete Profile Details &rarr;
                      </Link>
                    </div>
                  )}
                </div>
              ) : (
                /* Custom Mode */
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-950/30">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      New Secret Code
                    </label>
                    <div className="relative mt-1">
                      <input
                        type={showCustomSecret ? 'text' : 'password'}
                        value={customSecret}
                        onChange={(e) => setCustomSecret(e.target.value)}
                        placeholder="e.g. SecureAdmin-2024"
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-9 text-xs text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCustomSecret(!showCustomSecret)}
                        className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {showCustomSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Confirm New Secret Code
                    </label>
                    <div className="relative mt-1">
                      <input
                        type={showConfirmCustomSecret ? 'text' : 'password'}
                        value={confirmCustomSecret}
                        onChange={(e) => setConfirmCustomSecret(e.target.value)}
                        placeholder="Re-enter your secret code"
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-9 text-xs text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmCustomSecret(!showConfirmCustomSecret)}
                        className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {showConfirmCustomSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Requirements List */}
                  <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px]">
                    <div className={`flex items-center gap-1 ${hasMinLength ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                      <Check className="h-3 w-3" />
                      <span>At least 8 chars</span>
                    </div>
                    <div className={`flex items-center gap-1 ${hasLettersAndNumbers ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                      <Check className="h-3 w-3" />
                      <span>Letters & numbers</span>
                    </div>
                    <div className={`flex items-center gap-1 ${hasNoSpaces && hasLettersNumbersHyphensOnly ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                      <Check className="h-3 w-3" />
                      <span>No spaces</span>
                    </div>
                    <div className={`flex items-center gap-1 ${secretsMatch ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                      <Check className="h-3 w-3" />
                      <span>Codes match</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="outline" onClick={handleCloseChangeModal} disabled={submitting}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                isLoading={submitting}
                disabled={submitting || (!isCustomMode && !isIdentityComplete)}
                className="bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs"
              >
                Update Secret Code
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* 5. Single-Use Recovery Codes Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              8-Character Single-Use Recovery Codes
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Generate or refresh 8 single-use recovery codes so you can reset a forgotten secret key without relying on email links.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="shrink-0 text-xs font-semibold"
            onClick={() => {
              setRecoveryError('');
              setRecoveryVerifySecret('');
              setShowRecoverySecret(false);
              setGeneratedRecoveryCodes([]);
              setSavedRecoveryBatchAck(false);
              setIsRecoveryModalOpen(true);
            }}
          >
            Generate Recovery Codes
          </Button>
        </div>
      </div>

      {/* Recovery Codes Modal */}
      <Modal
        isOpen={isRecoveryModalOpen}
        onClose={() => {
          if (!recoverySubmitting) setIsRecoveryModalOpen(false);
        }}
        title="8-Character Single-Use Recovery Codes"
      >
        {generatedRecoveryCodes.length > 0 ? (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Save these 8 single-use codes now. Each code works once to reset a forgotten secret key.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {generatedRecoveryCodes.map((code) => (
                <div
                  key={code}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-center font-mono text-xs font-bold tracking-wider text-slate-900 dark:text-white select-all"
                >
                  {code}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(generatedRecoveryCodes.join('\n'));
                  setCopiedRecoveryBatch(true);
                  setTimeout(() => setCopiedRecoveryBatch(false), 2500);
                }}
                leftIcon={copiedRecoveryBatch ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              >
                {copiedRecoveryBatch ? 'Copied All 8 Codes' : 'Copy All Codes'}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const header = 'Admin Single-Use Recovery Codes';
                  const body = generatedRecoveryCodes.join('\n');
                  const blob = new Blob([header + '\n\n' + body + '\n'], { type: 'text/plain;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = 'admin-secret-recovery-codes.txt';
                  link.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Download .txt
              </Button>
            </div>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={savedRecoveryBatchAck}
                onChange={(e) => setSavedRecoveryBatchAck(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-violet-600"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                I have saved these 8 single-use recovery codes securely.
              </span>
            </label>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="primary"
                disabled={!savedRecoveryBatchAck}
                onClick={() => setIsRecoveryModalOpen(false)}
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (recoverySubmitting) return;
              setRecoveryError('');
              setRecoverySubmitting(true);
              try {
                const res = await generateAdminRecoveryCodes(recoveryVerifySecret);
                setRecoveryVerifySecret('');
                setGeneratedRecoveryCodes(res.recovery_codes || []);
              } catch (err) {
                setRecoveryError(
                  err instanceof Error ? err.message : 'Could not generate recovery codes.',
                );
              } finally {
                setRecoverySubmitting(false);
              }
            }}
            className="space-y-4"
          >
            {recoveryError && (
              <Alert variant="error" onDismiss={() => setRecoveryError('')}>
                {recoveryError}
              </Alert>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Current Secret Code *
              </label>
              <div className="relative">
                <input
                type={showRecoverySecret ? 'text' : 'password'}
                value={recoveryVerifySecret}
                onChange={(e) => setRecoveryVerifySecret(e.target.value)}
                placeholder="Enter your current secret code"
                required
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white pr-10"
              />
                <button
                  type="button"
                  onClick={() => setShowRecoverySecret((prev) => !prev)}
                  aria-label={showRecoverySecret ? 'Hide current secret code' : 'Show current secret code'}
                  title={showRecoverySecret ? 'Hide current secret code' : 'Show current secret code'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 transition-colors cursor-pointer"
                >
                  {showRecoverySecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={recoverySubmitting}
                onClick={() => setIsRecoveryModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" isLoading={recoverySubmitting}>
                Generate 8 Codes
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
};
