import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { BackButton } from '../components/BackButton';
import { useAuth } from '../hooks/useAuth';
import {
  resetAdminSecretKey,
  verifyAdminSecretKeyRecoverySession,
} from '../services/auth/adminSecretRecoveryService';
import { validateCustomAdminSecret } from '../../supabase/functions/_shared/liveQuizArenaContract';

export const AdminResetSecretKeyPage: React.FC = () => {
  const navigate = useNavigate();
  const { loading: authLoading, session, clearPasswordRecoveryFlag } = useAuth();
  const verificationStarted = useRef(false);
  const [verifying, setVerifying] = useState(true);
  const [verified, setVerified] = useState(false);
  const [newSecret, setNewSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [showNewSecret, setShowNewSecret] = useState(false);
  const [showConfirmSecret, setShowConfirmSecret] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading || verificationStarted.current) return;
    verificationStarted.current = true;

    if (!session) {
      setError('This recovery link is invalid, expired, or has already been used. Request a new link to continue.');
      setVerifying(false);
      return;
    }

    void verifyAdminSecretKeyRecoverySession()
      .then(() => setVerified(true))
      .catch((verificationError: unknown) => {
        setError(
          verificationError instanceof Error
            ? verificationError.message
            : 'This recovery link could not be verified. Please request a new one.',
        );
      })
      .finally(() => setVerifying(false));
  }, [authLoading, session]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading || !verified) return;
    setError(null);

    const validation = validateCustomAdminSecret(newSecret);
    if (!validation.valid) {
      setError(validation.message || 'Enter a valid secret key.');
      return;
    }
    if (newSecret !== confirmSecret) {
      setError('The secret keys do not match.');
      return;
    }

    setLoading(true);
    try {
      await resetAdminSecretKey(newSecret, confirmSecret);
      setNewSecret('');
      setConfirmSecret('');
      clearPasswordRecoveryFlag();
      setVerified(false);
      setSuccess(true);
    } catch (resetError: unknown) {
      setError(
        resetError instanceof Error
          ? resetError.message
          : 'The secret key could not be changed. Please request a new recovery link.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-md mx-auto py-8 sm:py-12">
      <div className="mb-4 flex items-center justify-start">
        <BackButton fallback="/admin/login" label="Back to Admin Login" />
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm">
        <div className="text-center space-y-2 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 mx-auto flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <KeyRound className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Reset Admin Secret Key
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
              Choose a new key for your administrator account. College quiz permissions remain governed separately.
          </p>
        </div>

        {verifying && (
          <div className="mb-4 text-center text-sm text-indigo-600 dark:text-indigo-400" role="status">
            Verifying your Supabase recovery session...
          </div>
        )}

        {error && (
          <div className="mb-4">
            <Alert variant="error" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          </div>
        )}

        {success ? (
          <div className="space-y-5 text-center">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800 text-left">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-semibold text-sm">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Your admin account secret key was changed successfully.</span>
              </div>
              <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">
                The new key is active for administrator account sign-in. Your account password and college permissions were not changed.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              className="w-full"
              size="lg"
              onClick={() => navigate('/admin/login')}
              rightIcon={<ArrowRight className="w-4 h-4" />}
            >
              Return to Admin Login
            </Button>
          </div>
        ) : !verifying && !verified ? (
          <div className="space-y-5 text-center">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Recovery links are single-use and expire according to your Supabase Auth settings.
            </p>
            <Link
              to="/admin/forgot-secret-key"
              className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Request another recovery link
            </Link>
          </div>
        ) : verified ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <SecretInput
              id="new-admin-secret-key"
              label="New Secret Key"
              value={newSecret}
              onChange={setNewSecret}
              visible={showNewSecret}
              onToggleVisibility={() => setShowNewSecret((visible) => !visible)}
              placeholder="At least 8 characters"
            />
            <SecretInput
              id="confirm-admin-secret-key"
              label="Confirm New Secret Key"
              value={confirmSecret}
              onChange={setConfirmSecret}
              visible={showConfirmSecret}
              onToggleVisibility={() => setShowConfirmSecret((visible) => !visible)}
              placeholder="Enter the new secret key again"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Use 8–64 characters with letters, numbers, hyphens, or underscores. Include at least one letter and one number.
            </p>
            <Button
              type="submit"
              variant="primary"
              className="w-full mt-2"
              size="lg"
              isLoading={loading}
              leftIcon={<ShieldCheck className="w-4 h-4" />}
            >
              {loading ? 'Updating secret key...' : 'Set New Secret Key'}
            </Button>
          </form>
        ) : null}
      </div>
    </div>
  );
};

interface SecretInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  visible: boolean;
  onToggleVisibility: () => void;
  placeholder: string;
}

const SecretInput: React.FC<SecretInputProps> = ({
  id,
  label,
  value,
  onChange,
  visible,
  onToggleVisibility,
  placeholder,
}) => (
  <div>
    <label htmlFor={id} className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
      {label} <span className="text-rose-500">*</span>
    </label>
    <div className="relative">
      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
        <Lock className="w-4 h-4" />
      </div>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required
        minLength={8}
        maxLength={64}
        autoComplete="new-password"
        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
      />
      <button
        type="button"
        onClick={onToggleVisibility}
        className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
        aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
      >
        {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  </div>
);
