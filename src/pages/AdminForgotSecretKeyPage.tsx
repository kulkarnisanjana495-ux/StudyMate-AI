import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, Copy, Download, Eye, EyeOff, ShieldCheck , KeyRound } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { BackButton } from '../components/BackButton';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { supabase } from '../lib/supabase';
import { recoverAdminSecretWithPassword } from '../services/auth/adminAuthService';
import { recoverSecretKeyWithCode } from '../services/auth/adminSecretRecoveryService';

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  visible: boolean;
  onToggle: () => void;
  placeholder: string;
  minLength?: number;
  maxLength?: number;
  autoComplete?: string;
}

const SecretField: React.FC<SecretFieldProps> = ({
  id,
  label,
  value,
  onChange,
  visible,
  onToggle,
  placeholder,
  minLength = 8,
  maxLength = 64,
  autoComplete = 'new-password',
}) => (
  <div>
    <label htmlFor={id} className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
      {label} <span className="text-rose-500">*</span>
    </label>
    <div className="relative">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required
        minLength={minLength}
        maxLength={maxLength}
        autoComplete={autoComplete}
        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-3.5 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
      />
      <button
        type="button"
        onClick={onToggle}
        className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
        aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
        title={visible ? 'Hide' : 'Show'}
      >
        {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  </div>
);
export const AdminForgotSecretKeyPage: React.FC = () => {
  const [session, setSession] = useState<unknown>(null);
  useEffect(() => { supabase.auth.getSession().then(({ data }) => setSession(data.session)); }, []);
  const [noEmailMethod, setNoEmailMethod] = useState<'code' | 'password'>('code');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [showRecoveryCode, setShowRecoveryCode] = useState(false);
  const [newSecret, setNewSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [showNewSecret, setShowNewSecret] = useState(false);
  const [showConfirmSecret, setShowConfirmSecret] = useState(false);

  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [pwNewSecret, setPwNewSecret] = useState('');
  const [pwConfirmSecret, setPwConfirmSecret] = useState('');
  const [showPwNewSecret, setShowPwNewSecret] = useState(false);
  const [showPwConfirmSecret, setShowPwConfirmSecret] = useState(false);

  const [codeResetSuccess, setCodeResetSuccess] = useState<string | null>(null);
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const handleCopyRecoveryCodes = async () => {
    if (!issuedRecoveryCodes.length) return;
    const text = issuedRecoveryCodes.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCodes(true);
      window.setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      setError('Could not copy recovery codes automatically. Select and copy them manually.');
    }
  };

  const handleDownloadRecoveryCodes = () => {
    if (!issuedRecoveryCodes.length) return;
    const contentText = [
      'StudyMate AI - Admin Single-Use Recovery Codes',
      `Generated: ${new Date().toISOString()}`,
      '',
      ...issuedRecoveryCodes.map((code, idx) => `${idx + 1}. ${code}`),
      '',
      'Each code can be used once to recover your Admin Secret Key.',
    ].join('\n');
    const blob = new Blob([contentText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'studymate-admin-recovery-codes.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const handleCodeRecoverySubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    setError(null);
    setCodeResetSuccess(null);
    setIssuedRecoveryCodes([]);

    if (!session && !loginEmail.trim()) {
      setError('Enter your admin email address to use an 8-character recovery code.');
      return;
    }

    setLoading(true);
    try {
      const { remainingCodes } = await recoverSecretKeyWithCode(recoveryCode, newSecret, confirmSecret, session ? undefined : loginEmail.trim());
      setRecoveryCode('');
      setNewSecret('');
      setConfirmSecret('');
      setCodeResetSuccess(
        `Secret key updated! ${remainingCodes} of 8 single-use recovery code${remainingCodes === 1 ? '' : 's'} remaining.`,
      );
    } catch (codeErr: unknown) {
      setError(
        codeErr instanceof Error
          ? codeErr.message
          : 'Could not reset secret key using recovery code.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSignInReset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    setError(null);
    setCodeResetSuccess(null);
    setIssuedRecoveryCodes([]);

    setLoading(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: loginEmail.trim(),
        password: loginPassword,
      });
      if (signInError) {
        throw new Error(signInError.message);
      }

      const res = await recoverAdminSecretWithPassword({
        newSecret: pwNewSecret,
        confirmSecret: pwConfirmSecret,
      });
      setLoginPassword('');
      setPwNewSecret('');
      setPwConfirmSecret('');
      setIssuedRecoveryCodes(res.recovery_codes || []);
      setCodeResetSuccess('Secret key updated without sending any email. Save your 8 new single-use recovery codes below.');
    } catch (pwErr: unknown) {
      setError(pwErr instanceof Error ? pwErr.message : 'Could not reset secret key.');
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
            Recover Admin Secret Key
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Reset your admin secret key using an 8-character single-use recovery code or your account password.
          </p>
        </div>

        {error && (
          <div className="mb-4">
            <Alert variant="error" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          </div>
        )}

        {codeResetSuccess && (
          <div className="mb-4">
            <Alert variant="success">{codeResetSuccess}</Alert>
          </div>
        )}

        
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs">
              <span className="text-slate-600 dark:text-slate-300 font-medium">
                {noEmailMethod === 'code'
                  ? "Don't have your 8 recovery codes?"
                  : 'Have an 8-character recovery code?'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setNoEmailMethod((prev) => (prev === 'code' ? 'password' : 'code'));
                  setError(null);
                }}
                className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer shrink-0"
              >
                {noEmailMethod === 'code' ? 'Use Account Password Instead' : 'Use Recovery Code Instead'}
              </button>
            </div>

          {noEmailMethod === 'code' ? (
            <form onSubmit={handleCodeRecoverySubmit} className="space-y-4">
              {!session && (
                <Input
                  label="Admin Email"
                  type="email"
                  placeholder="admin@college.edu"
                  value={loginEmail}
                  onChange={(event) => setLoginEmail(event.target.value)}
                  required
                />
              )}
              <div>
                <label
                  htmlFor="code-recovery-code"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  8-Character Recovery Code
                </label>
                <div className="relative">
                  <input
                    id="code-recovery-code"
                    type={showRecoveryCode ? 'text' : 'password'}
                    placeholder="XXXX-XXXX"
                    value={recoveryCode}
                    onChange={(event) => setRecoveryCode(event.target.value.toUpperCase())}
                    required
                    maxLength={9}
                    autoComplete="off"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 pr-10 font-mono text-sm text-slate-900 dark:text-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRecoveryCode((prev) => !prev)}
                    aria-label={showRecoveryCode ? 'Hide 8-character recovery code' : 'Show 8-character recovery code'}
                    title={showRecoveryCode ? 'Hide recovery code' : 'Show recovery code'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    {showRecoveryCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <SecretField
                id="code-new-secret-key"
                label="New Admin Secret Key"
                value={newSecret}
                onChange={setNewSecret}
                visible={showNewSecret}
                onToggle={() => setShowNewSecret((v) => !v)}
                placeholder="At least 8 characters (letters + numbers)"
              />
              <SecretField
                id="code-confirm-secret-key"
                label="Confirm New Admin Secret Key"
                value={confirmSecret}
                onChange={setConfirmSecret}
                visible={showConfirmSecret}
                onToggle={() => setShowConfirmSecret((v) => !v)}
                placeholder="Re-enter new secret key"
              />
              <Button
                type="submit"
                variant="primary"
                className="w-full mt-2"
                size="lg"
                isLoading={loading}
                leftIcon={<ShieldCheck className="w-4 h-4" />}
              >
                {loading ? 'Verifying recovery code...' : 'Reset Secret Key with Code'}
              </Button>
            </form>
          ) : (
            <form onSubmit={handlePasswordSignInReset} className="space-y-4">
              <Input
                label="Admin Email"
                type="email"
                placeholder="admin@college.edu"
                value={loginEmail}
                onChange={(event) => setLoginEmail(event.target.value)}
                required
              />
              <SecretField
                id="pw-login-password"
                label="Account Password"
                value={loginPassword}
                onChange={setLoginPassword}
                visible={showLoginPassword}
                onToggle={() => setShowLoginPassword((v) => !v)}
                placeholder="Enter your account password"
                minLength={1}
                maxLength={128}
                autoComplete="current-password"
              />
              <SecretField
                id="pw-new-secret-key"
                label="New Admin Secret Key"
                value={pwNewSecret}
                onChange={setPwNewSecret}
                visible={showPwNewSecret}
                onToggle={() => setShowPwNewSecret((v) => !v)}
                placeholder="At least 8 characters (letters + numbers)"
              />
              <SecretField
                id="pw-confirm-secret-key"
                label="Confirm New Admin Secret Key"
                value={pwConfirmSecret}
                onChange={setPwConfirmSecret}
                visible={showPwConfirmSecret}
                onToggle={() => setShowPwConfirmSecret((v) => !v)}
                placeholder="Re-enter new secret key"
              />
              <Button
                type="submit"
                variant="primary"
                className="w-full mt-2"
                size="lg"
                isLoading={loading}
                leftIcon={<ShieldCheck className="w-4 h-4" />}
              >
                {loading ? 'Resetting secret key...' : 'Reset Secret Key (No Email)'}
              </Button>
            </form>
          )
          
          }
          </div>
        

        {issuedRecoveryCodes.length > 0 && (
          <div className="mt-4 rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
                New 8-Character Single-Use Recovery Codes:
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyRecoveryCodes}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {copiedCodes ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedCodes ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadRecoveryCodes}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {issuedRecoveryCodes.map((c) => (
                <div
                  key={c}
                  className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-1 text-center font-mono text-xs font-bold select-all"
                >
                  {c}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="text-center pt-4">
          <Link
            to="/admin/login"
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400"
          >
            <ArrowLeft className="w-3 h-3" />
            Back to Admin Login
          </Link>
        </div>
      </div>
    </div>
  );
};