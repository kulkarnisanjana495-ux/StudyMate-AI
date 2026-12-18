import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, ArrowLeft, CheckCircle2, ShieldCheck, Mail } from 'lucide-react';
import { sendPasswordResetEmail } from '../services/auth/authService';
import { resolveAdminIdentifier } from '../services/liveQuizArena/liveQuizArenaService';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Alert } from '../components/ui/Alert';
import { BackButton } from '../components/BackButton';

export const AdminForgotPasswordPage: React.FC = () => {
  const [identifier, setIdentifier] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [sentEmail, setSentEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const clean = identifier.trim();
    if (!clean) {
      setError('Please provide your registered Admin ID or Email address.');
      return;
    }

    try {
      setLoading(true);
      // Resolve Admin ID to registered email if necessary
      const email = await resolveAdminIdentifier(clean);
      setSentEmail(email);

      // Send password reset email preserving admin portal context
      await sendPasswordResetEmail(email, { portal: 'admin' });
      setSubmitted(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to send admin password recovery email.';
      setError(msg);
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
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 mx-auto flex items-center justify-center text-indigo-600 dark:text-indigo-400 shadow-xs">
            <KeyRound className="w-6 h-6" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
            Admin Password Recovery
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Enter your registered Admin ID or College Email to receive a password reset link.
          </p>
          <p className="text-[11px] text-amber-700 dark:text-amber-400/90 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl p-2.5 text-left">
            <strong>Security Notice:</strong> Password recovery only updates your login password. It does not alter or reveal your administrator secret key. Use the separate{' '}
            <Link to="/admin/forgot-secret-key" className="font-semibold underline">
              secret key recovery process
            </Link>{' '}
            if you have forgotten it.
          </p>
        </div>

        {error && (
          <div className="mb-4">
            <Alert variant="error" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          </div>
        )}

        {submitted ? (
          <div className="space-y-4 text-center">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800 text-left space-y-2">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-semibold text-sm">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Recovery link sent</span>
              </div>
              <p className="text-xs text-emerald-700 dark:text-emerald-400">
                A password reset link has been dispatched for account <strong className="font-semibold">{sentEmail || identifier}</strong>.
                Click the link in your email to create a new password and return to Admin Login.
              </p>
            </div>

            <Button
              variant="outline"
              className="w-full"
              onClick={() => {
                setSubmitted(false);
                setIdentifier('');
              }}
            >
              Reset another account
            </Button>

            <div className="pt-2">
              <Link
                to="/admin/login"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Admin Login
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Admin ID or Email"
              type="text"
              placeholder="e.g. ADM01 or admin@college.edu"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              leftIcon={<Mail className="w-4 h-4" />}
              required
              autoComplete="username"
            />

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-2"
              size="lg"
              isLoading={loading}
              leftIcon={<ShieldCheck className="w-4 h-4" />}
            >
              {loading ? 'Sending recovery email...' : 'Send Recovery Link'}
            </Button>

            <div className="text-center pt-2">
              <Link
                to="/admin/login"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400"
              >
                <ArrowLeft className="w-3 h-3" />
                Back to Admin Login
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
