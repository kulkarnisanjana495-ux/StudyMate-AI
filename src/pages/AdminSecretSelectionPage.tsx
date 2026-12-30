import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  KeyRound,
  ShieldCheck,
  CheckCircle2,
  Copy,
  Check,
  AlertTriangle,
  ArrowRight,
  Lock,
  Building,
  Loader2,
  Eye,
  EyeOff,
  Sparkles,
  Layers,
  Wand2,
  CheckCircle,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { BackButton } from '../components/BackButton';
import { Button } from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import { Modal } from '../components/ui/Modal';
import { saveAdminLocalMapping } from '../services/liveQuizArena/liveQuizArenaService';
import {
  completeAdminAccountRegistration,
  getAdminAccountSecretOptions,
  selectAdminAccountSecret,
} from '../services/auth/adminAuthService';
import {
  normalizeAdminId,
  validateCustomAdminSecret,
} from '../../supabase/functions/_shared/liveQuizArenaContract';

const DEPARTMENT_CHOICES = [
  { value: 'SEC', label: 'Neutral Security / Administration (SEC)' },
  { value: 'CSE', label: 'Computer Science & Engineering (CSE)' },
  { value: 'ISE', label: 'Information Science & Engineering (ISE)' },
  { value: 'ECE', label: 'Electronics & Communication (ECE)' },
  { value: 'EEE', label: 'Electrical & Electronics (EEE)' },
  { value: 'ME', label: 'Mechanical Engineering (ME)' },
  { value: 'CE', label: 'Civil Engineering (CE)' },
  { value: 'AIML', label: 'Artificial Intelligence & ML (AIML)' },
  { value: 'CSD', label: 'Computer Science & Design (CSD)' },
  { value: 'IT', label: 'Information Technology (IT)' },
  { value: 'BT', label: 'Biotechnology (BT)' },
];

const PATTERN_METADATA = [
  {
    badge: 'Option 1',
    title: 'Name + Admin ID',
    desc: 'Deterministic key derived from your name initials and Admin ID (e.g. RMC-BEC024)',
  },
  {
    badge: 'Option 2',
    title: 'Name + Department/College',
    desc: 'Deterministic key derived from your name initials and department/college (e.g. RMC-CSE)',
  },
  {
    badge: 'Option 3',
    title: 'Admin ID + Department/College',
    desc: 'Deterministic key derived from your Admin ID and department/college (e.g. BEC024-CSE)',
  },
];

export const AdminSecretSelectionPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const [collegeId, setCollegeId] = useState<string>('');
  const [collegeName, setCollegeName] = useState<string>('');
  const [department, setDepartment] = useState<string>('SEC');

  // Generated selection vs Custom selection (Mutually Exclusive)
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [isCustomMode, setIsCustomMode] = useState(false);
  const [customSecret, setCustomSecret] = useState('');
  const [confirmCustomSecret, setConfirmCustomSecret] = useState('');
  const [showCustomSecret, setShowCustomSecret] = useState(false);
  const [showConfirmCustomSecret, setShowConfirmCustomSecret] = useState(false);

  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isAlreadyConfigured, setIsAlreadyConfigured] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [savedRecoveryCodes, setSavedRecoveryCodes] = useState(false);
  const [copiedAllCodes, setCopiedAllCodes] = useState(false);

  useEffect(() => {
    let isCancelled = false;

    async function loadOptions() {
      // Must be authenticated
      if (!user) {
        navigate('/admin/login', { replace: true });
        return;
      }

      // Check role separation: reject student accounts
      const isRegisteredAdmin = user.app_metadata?.account_role === 'admin';

      if (!isRegisteredAdmin) {
        navigate('/dashboard', { replace: true });
        return;
      }

      // Email must be confirmed before secret code combinations can be generated or viewed
      if (!user.email_confirmed_at) {
        navigate(`/auth/verify-email?email=${encodeURIComponent(user.email || '')}&admin=true`, {
          replace: true,
        });
        return;
      }

      try {
        setLoading(true);
        setError(null);
        let result;
        try {
          result = await getAdminAccountSecretOptions();
        } catch {
          // If the user navigated here right after email confirmation without visiting AuthCallbackPage,
          // finalize the verified admin registration intent idempotently and retry loading options.
          try {
            await completeAdminAccountRegistration();
            result = await getAdminAccountSecretOptions();
          } catch (registrationError) {
            console.error('[admin-auth] registration finalization failed', {
              stage: 'secret_setup',
              errorName: registrationError instanceof Error ? registrationError.name : 'UnknownError',
            });
            throw registrationError instanceof Error
              ? registrationError
              : new Error('Administrator registration could not be completed. Please retry or contact support.');
          }
        }

        if (isCancelled) return;
        setCollegeId(result.college_id || '');
        setCollegeName(result.college_name && result.college_name !== 'Authorized College' ? result.college_name : '');
        setDepartment(result.department || '');

        if (result.already_configured) {
          setIsAlreadyConfigured(true);
          return;
        }

        if (result.options && result.options.length === 3) {
          setOptions(result.options);
          setCollegeId(result.college_id || '');
          setCollegeName(result.college_name && result.college_name !== 'Authorized College' ? result.college_name : '');
          if (result.department) {
            setDepartment(result.department);
          }
        } else {
          setError('Failed to generate exactly three secret code combinations. Please refresh.');
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load secret code options. Please ensure your email is verified.'
          );
        }
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    void loadOptions();

    return () => {
      isCancelled = true;
    };
  }, [user, navigate]);

  const handleDepartmentChange = async (newDept: string) => {
    setDepartment(newDept);
    setSelectedCode(null);
    try {
      setRegenerating(true);
      setError(null);
      const res = await getAdminAccountSecretOptions(newDept);
      if (res.options && res.options.length === 3) {
        setOptions(res.options);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate options with selected department.');
    } finally {
      setRegenerating(false);
    }
  };

  const handleSelectGenerated = (option: string) => {
    setSelectedCode(option);
    setIsCustomMode(false);
    setError(null);
  };

  const handleActivateCustomMode = () => {
    setIsCustomMode(true);
    setSelectedCode(null);
    setError(null);
  };

  const handleCopy = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => {
      setCopiedCode(null);
    }, 2500);
  };

  // Custom secret validation checks
  const customValidation = validateCustomAdminSecret(customSecret);
  const hasMinLength = customSecret.length >= 8;
  const hasLettersAndNumbers = /[A-Za-z]/.test(customSecret) && /[0-9]/.test(customSecret);
  const hasLettersNumbersHyphensOnly = customSecret.length > 0 && /^[A-Za-z0-9-_]+$/.test(customSecret);
  const hasNoSpaces = !/\s/.test(customSecret);
  const secretsMatch = customSecret.length > 0 && customSecret === confirmCustomSecret;
  const isCustomValid = isCustomMode && customValidation.valid && secretsMatch;

  const handleOpenConfirmation = () => {
    setError(null);
    if (isCustomMode) {
      if (!hasMinLength) {
        setError('Custom secret must be at least 8 characters long.');
        return;
      }
      if (!hasLettersAndNumbers) {
        setError('Custom secret must contain both letters and numbers.');
        return;
      }
      if (!hasNoSpaces) {
        setError('Custom secret cannot contain spaces.');
        return;
      }
      if (!customValidation.valid) {
        setError(customValidation.message || 'Custom secret code is invalid.');
        return;
      }
      if (!secretsMatch) {
        setError('The custom secret and confirmation secret do not match.');
        return;
      }
    } else {
      if (!selectedCode) {
        setError('Please select one of the three generated secret combinations or create your own secret.');
        return;
      }
    }

    setAcknowledged(false);
    setIsConfirmModalOpen(true);
  };

  const chosenSecret = isCustomMode ? customSecret.trim() : (selectedCode || '');

  const handleContinueToLogin = async () => {
    setSaving(true);
    setError(null);
    try {
      navigate('/admin/login', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The administrator sign-in page could not be opened.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSave = async () => {
    if (!chosenSecret) return;
    if (!acknowledged) {
      setError('Please acknowledge that you have securely saved your secret code.');
      return;
    }

    let secretSaved = false;
    try {
      setSaving(true);
      setError(null);

      const saveRes = await selectAdminAccountSecret(chosenSecret, { isCustom: isCustomMode, department });
      secretSaved = true;

      const resolvedAdminId = normalizeAdminId(
        user?.user_metadata?.admin_id ||
        sessionStorage.getItem('pending_admin_id') ||
        ''
      );
      const resolvedCollegeId = (
        collegeId ||
        (typeof user?.user_metadata?.college_id === 'string' ? user.user_metadata.college_id : '') ||
        sessionStorage.getItem('pending_admin_college_id') ||
        ''
      ).trim();
      const resolvedCollegeName = (
        collegeName ||
        (typeof user?.user_metadata?.college_name === 'string' ? user.user_metadata.college_name : '') ||
        sessionStorage.getItem('pending_admin_college_name') ||
        ''
      ).trim();

      const resolvedEmail = (user?.email || sessionStorage.getItem('pending_admin_email') || '').trim().toLowerCase();

      setIsConfirmModalOpen(false);

      // Preserve local admin ID and email mappings so Admin ID resolves seamlessly on Admin Login
      try {
        sessionStorage.removeItem('pending_admin_invitation');
        if (resolvedAdminId && resolvedEmail) {
          saveAdminLocalMapping({
            adminId: resolvedAdminId,
            email: resolvedEmail,
            fullName: user?.user_metadata?.full_name,
            collegeId: resolvedCollegeId || undefined,
            collegeName: resolvedCollegeName || undefined,
          });
          sessionStorage.setItem('pending_admin_id', resolvedAdminId);
          sessionStorage.setItem('pending_admin_email', resolvedEmail);
          sessionStorage.setItem('last_known_admin_id', resolvedAdminId);
          sessionStorage.setItem('last_known_admin_email', resolvedEmail);
        }
      } catch {
        // ignore storage error
      }

      if (Array.isArray(saveRes.recovery_codes) && saveRes.recovery_codes.length > 0) {
        setRecoveryCodes(saveRes.recovery_codes);
        setSavedRecoveryCodes(false);
        setSuccessMessage('Secret key saved. Save your 8 single-use recovery codes below before continuing.');
      } else {
        setSuccessMessage('Secret code successfully configured! Sign in using this code to open the Admin Dashboard.');
        setTimeout(() => {
          navigate('/admin/login', { replace: true });
        }, 2500);
      }
    } catch (err: unknown) {
      if (secretSaved) setIsAlreadyConfigured(true);
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to save secret code selection. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  if (isAlreadyConfigured) {
    return (
      <div className="max-w-md mx-auto py-12 px-4 sm:px-0">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/50 mx-auto flex items-center justify-center text-amber-600 dark:text-amber-400 border border-amber-300 dark:border-amber-700">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Secret Code Already Configured
          </h2>
          <div className="p-4 bg-amber-50 dark:bg-amber-950/30 rounded-2xl border border-amber-200 dark:border-amber-800/50 text-left">
            <p className="text-sm text-amber-900 dark:text-amber-200 leading-relaxed font-medium">
              Your secret code has already been configured. Enter your previously selected secret code to sign in. If you have forgotten it, use the secure secret recovery process.
            </p>
          </div>
          {error && <Alert variant="error" onDismiss={() => setError(null)}>{error}</Alert>}
          <Button
            type="button"
            variant="primary"
            className="w-full"
            isLoading={saving}
            disabled={saving}
            onClick={() => void handleContinueToLogin()}
            rightIcon={<ArrowRight className="w-4 h-4" />}
          >
            Continue to Admin Login
          </Button>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-4">
        <Loader2 className="w-8 h-8 animate-spin mx-auto text-indigo-600" />
        <h2 className="text-lg font-bold text-slate-800 dark:text-slate-200">
          Generating Your Administrator Secret Combinations…
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Verifying email confirmation and generating cryptographically secure combinations.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto py-8 sm:py-12 space-y-6 px-4 sm:px-0">
      <div className="flex items-center justify-start">
        <BackButton fallback="/admin/login" label="Back to Admin Login" />
      </div>

      {/* Progress Steps */}
      <div className="grid grid-cols-3 gap-2 pb-2 text-center text-xs font-semibold">
        <div className="flex flex-col items-center gap-1 text-emerald-600 dark:text-emerald-400">
          <div className="w-7 h-7 rounded-full bg-emerald-100 dark:bg-emerald-950 flex items-center justify-center border border-emerald-300 dark:border-emerald-700">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <span>1. Email Verified</span>
        </div>
        <div className="flex flex-col items-center gap-1 text-indigo-600 dark:text-indigo-400">
          <div className="w-7 h-7 rounded-full bg-indigo-600 text-white flex items-center justify-center ring-4 ring-indigo-100 dark:ring-indigo-950">
            <KeyRound className="w-4 h-4" />
          </div>
          <span className="font-bold">2. Select Secret</span>
        </div>
        <div className="flex flex-col items-center gap-1 text-slate-400 dark:text-slate-600">
          <div className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center border border-slate-200 dark:border-slate-700">
            <Lock className="w-4 h-4" />
          </div>
          <span>3. Admin Login</span>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
        {/* Header */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 text-xs font-bold uppercase tracking-wider">
            <ShieldCheck className="w-4 h-4" />
            <span>Admin Authentication Setup</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
            Select Your Admin Secret Key
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
            Choose one of the three automatically generated secret-key combinations or create your own custom secret key.
          </p>
          {collegeName && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-medium">
              <Building className="w-3.5 h-3.5 text-indigo-500" />
              <span>Affiliated College: <strong>{collegeName}</strong></span>
            </div>
          )}
        </div>

        {error && (
          <Alert variant="error" onDismiss={() => setError(null)}>
            {error}
          </Alert>
        )}

        {successMessage && (
          <Alert variant="success">
            {successMessage}
          </Alert>
        )}

        {/* Warning Alert */}
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 rounded-2xl p-4 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
          <div className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>CRITICAL SECURITY REQUIREMENT</span>
          </div>
          <p className="leading-relaxed">
            You must provide this secret code along with your password on every admin login.
            To protect your institution, secret codes are stored as salted cryptographic hashes.
            <strong> The plaintext secret can never be retrieved or emailed to you if lost.</strong>
          </p>
        </div>

        {/* Department Customization (Optional) */}
        <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="dept-select" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-500" />
              <span>Department Abbreviation for Combinations:</span>
            </label>
            {regenerating && (
              <span className="text-[11px] text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin" /> Regenerating…
              </span>
            )}
          </div>
          <select
            id="dept-select"
            value={department}
            disabled={regenerating}
            onChange={(e) => void handleDepartmentChange(e.target.value)}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {DEPARTMENT_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Selecting your department updates the combination patterns dynamically.
          </p>
        </div>

        {/* The Three Generated Combinations */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Identity-Based Secret Combinations:
            </label>
            <span className="text-[11px] text-slate-400 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" /> Derived from Identity
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {options.map((option, index) => {
              const isSelected = !isCustomMode && selectedCode === option;
              const isCopied = copiedCode === option;
              const meta = PATTERN_METADATA[index] || {
                badge: `Key Option ${index + 1}`,
                desc: 'Cryptographically generated combination',
              };

              return (
                <div
                  key={option}
                  onClick={() => handleSelectGenerated(option)}
                  className={`relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer ${
                    isSelected
                      ? 'border-indigo-600 bg-indigo-50/60 dark:bg-indigo-950/40 dark:border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                        isSelected
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                      }`}
                    >
                      {isSelected && <div className="w-2 h-2 rounded-full bg-white" />}
                    </div>

                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                          {meta.badge}
                        </span>
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                          {meta.title}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:inline">
                          — {meta.desc}
                        </span>
                      </div>
                      <span className="font-mono text-lg sm:text-xl font-bold tracking-widest text-slate-900 dark:text-slate-100 select-all block">
                        {option}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCopy(option);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                      title="Copy to clipboard"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-600">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* OR Divider */}
        <div className="relative py-2">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-200 dark:border-slate-800" />
          </div>
          <div className="relative flex justify-center text-xs uppercase font-bold tracking-wider">
            <span className="bg-white dark:bg-slate-900 px-3 text-slate-400 dark:text-slate-500">
              Or Choose Option 4
            </span>
          </div>
        </div>

        {/* Custom Secret Option Card */}
        <div
          onClick={handleActivateCustomMode}
          className={`relative p-5 sm:p-6 rounded-2xl border-2 transition-all cursor-pointer space-y-4 ${
            isCustomMode
              ? 'border-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/30 dark:border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
              : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                  isCustomMode
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                }`}
              >
                {isCustomMode && <div className="w-2 h-2 rounded-full bg-white" />}
              </div>

              <div>
                <div className="flex items-center gap-2">
                  <Wand2 className="w-4 h-4 text-indigo-500" />
                  <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white">
                    Custom Secret Key
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Prefer a custom secret key? Create your own secret key with letters, numbers, hyphens (-), and underscores (_).
                </p>
              </div>
            </div>

            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Option 4
            </span>
          </div>

          {/* Custom secret inputs (only active when custom mode selected) */}
          {isCustomMode && (
            <div
              className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-700/60"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Custom Secret Input */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Custom Secret Key *
                </label>
                <div className="relative">
                  <input
                    type={showCustomSecret ? 'text' : 'password'}
                    value={customSecret}
                    onChange={(e) => setCustomSecret(e.target.value)}
                    placeholder="Enter custom secret key"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCustomSecret(!showCustomSecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    title={showCustomSecret ? 'Hide secret' : 'Show secret'}
                  >
                    {showCustomSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Confirm Custom Secret Input */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Confirm Custom Secret Key *
                </label>
                <div className="relative">
                  <input
                    type={showConfirmCustomSecret ? 'text' : 'password'}
                    value={confirmCustomSecret}
                    onChange={(e) => setConfirmCustomSecret(e.target.value)}
                    placeholder="Re-enter custom secret key"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmCustomSecret(!showConfirmCustomSecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    title={showConfirmCustomSecret ? 'Hide secret' : 'Show secret'}
                  >
                    {showConfirmCustomSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Security Requirements Checklist */}
              <div className="p-3 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
                <span className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  Secret Key Requirements:
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    {hasMinLength ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                    <span className={hasMinLength ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                      At least 8 characters
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {hasLettersAndNumbers ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                    <span className={hasLettersAndNumbers ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                      Contains letters & numbers
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {hasLettersNumbersHyphensOnly ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                    <span className={hasLettersNumbersHyphensOnly ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                      Letters, numbers, hyphens (-), and underscores (_) only
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {hasNoSpaces ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                    <span className={hasNoSpaces ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                      No spaces
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {secretsMatch ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                    <span className={secretsMatch ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                      Keys match
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Action Button */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
          <Button
            type="button"
            variant="primary"
            size="lg"
            className="w-full"
            disabled={
              saving ||
              (isCustomMode ? !isCustomValid : !selectedCode)
            }
            onClick={handleOpenConfirmation}
            rightIcon={<ArrowRight className="w-4 h-4" />}
          >
            {isCustomMode
              ? (isCustomValid ? 'Confirm My Custom Secret Key' : 'Complete Custom Secret Requirements')
              : (selectedCode ? `Confirm Selected Key (${selectedCode})` : 'Select a Secret Key to Continue')}
          </Button>
          <p className="text-center text-[11px] text-slate-400 dark:text-slate-500 mt-2">
            Selection is strictly one-time. The selected key will be the SAME credential used every time you log in.
          </p>
        </div>
      </div>

      {/* 8 Single-Use Recovery Codes Card */}
      {recoveryCodes.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border-2 border-indigo-200 dark:border-indigo-800 rounded-3xl p-6 sm:p-8 shadow-sm space-y-4">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
              <KeyRound className="w-4 h-4" />
              Single-Use Recovery Codes (No Email Needed)
            </span>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
              Save Your 8 Recovery Codes
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Each 8-character code works once to recover/reset your secret key if you ever forget it. Store them safely now — they will not be shown again.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {recoveryCodes.map((code) => (
              <div
                key={code}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3 py-2.5 text-center font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-white select-all"
              >
                {code}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(recoveryCodes.join('\n'));
                setCopiedAllCodes(true);
                setTimeout(() => setCopiedAllCodes(false), 2500);
              }}
              leftIcon={copiedAllCodes ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            >
              {copiedAllCodes ? 'Copied All 8 Codes' : 'Copy All Codes'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const blob = new Blob(
                  [`Admin Single-Use Recovery Codes\n\n${recoveryCodes.join('\n')}\n`],
                  { type: 'text/plain;charset=utf-8' },
                );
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

          <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={savedRecoveryCodes}
              onChange={(e) => setSavedRecoveryCodes(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300">
              I have copied or downloaded these 8 single-use recovery codes and understand each can only be used once.
            </span>
          </label>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            size="lg"
            disabled={!savedRecoveryCodes}
            onClick={() => navigate('/admin/login', { replace: true })}
            rightIcon={<ArrowRight className="w-4 h-4" />}
          >
            Continue to Admin Login
          </Button>
        </div>
      )}

      {/* Confirmation Modal */}
      <Modal
        isOpen={isConfirmModalOpen}
        onClose={() => {
          if (!saving) setIsConfirmModalOpen(false);
        }}
        title="Confirm Your Admin Secret Key"
      >
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-center space-y-1">
            <span className="text-xs uppercase font-bold tracking-wider text-indigo-600 dark:text-indigo-400 block">
              {isCustomMode ? 'Your Custom Secret Key' : 'Your Chosen Secret Key'}
            </span>
            <div className="font-mono text-2xl font-extrabold text-slate-900 dark:text-white tracking-widest py-1 select-all break-all">
              {chosenSecret}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Save this key in a secure location right now.
            </p>
          </div>

          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            <strong>Important:</strong> The selected key will be the <strong>SAME credential</strong> used every time you log in (whether logging in with your Admin ID or your registered Gmail). Plaintext is never stored and cannot be retrieved if lost.
          </div>

          <label className="flex items-start gap-2.5 p-2 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300 leading-tight">
              I confirm that I have written down or securely stored this secret key in my password
              manager, and understand that it is required for every admin login.
            </span>
          </label>

          <div className="flex gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={saving}
              onClick={() => setIsConfirmModalOpen(false)}
            >
              Back
            </Button>
            <Button
              type="button"
              variant="primary"
              className="flex-1"
              isLoading={saving}
              disabled={!acknowledged || saving}
              onClick={handleConfirmSave}
            >
              Save & Proceed to Login
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
