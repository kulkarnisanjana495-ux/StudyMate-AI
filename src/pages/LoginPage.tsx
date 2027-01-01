import { studentMismatch } from '../services/auth/adminAuthService';
import { returnTo, resumeStudent } from '../services/auth/returnTo';
import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Mail, Lock, Eye, EyeOff, LogIn, GraduationCap, RefreshCw } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { signInWithEmail, resendVerificationEmail, formatAuthError } from '../services/auth/authService';
import {
  consumePendingInactivityNotice,
  INACTIVITY_LOGOUT_MESSAGE,
} from '../services/auth/inactivityManager';
import { isProfileComplete } from '../types/profile';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Alert } from '../components/ui/Alert';
import { OAuthButtons } from '../components/OAuthButtons';
import { BackButton } from '../components/BackButton';
import {
  resolveAdminIdentifier,
  saveAdminLocalMapping,
} from '../services/liveQuizArena/liveQuizArenaService';
import {
  completeAdminAccountRegistration,
  getAdminAccountSecretOptions,
  getAdminAccountStatus,
  verifyAdminAccountSecret,
} from '../services/auth/adminAuthService';
import { normalizeAdminId } from '../../supabase/functions/_shared/liveQuizArenaContract';

interface LoginPageProps {
  portal?: 'student' | 'admin';
}

export const LoginPage: React.FC<LoginPageProps> = ({ portal = 'student' }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, profile, signOut, loading: restoring } = useAuth();
  const isAdminLogin = portal === 'admin';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Administrator secret is verified independently of college quiz membership.
  const [secretCode, setSecretCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showSecretCode, setShowSecretCode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    isAdminLogin && location.state?.adminError==='student_account' ? studentMismatch : null);
  const [inactivityNotice, setInactivityNotice] = useState<string | null>(() => {
    const params = new URLSearchParams(location.search);
    const routeState = location.state as { reason?: string; inactivityMessage?: string } | null;
    if (params.get('reason') === 'inactivity' || routeState?.reason === 'inactivity') {
      return routeState?.inactivityMessage || INACTIVITY_LOGOUT_MESSAGE;
    }
    return null;
  });
  const [isUnverified, setIsUnverified] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  // Surface inactivity logout message cleanly when redirected after timeout
  React.useEffect(() => {
    const params = new URLSearchParams(location.search);
    const routeState = location.state as { reason?: string; inactivityMessage?: string } | null;
    const storedNotice = consumePendingInactivityNotice();
    if (
      params.get('reason') === 'inactivity' ||
      routeState?.reason === 'inactivity' ||
      Boolean(storedNotice)
    ) {
      setInactivityNotice(
        routeState?.inactivityMessage || storedNotice || INACTIVITY_LOGOUT_MESSAGE,
      );
    }
  }, [location.search, location.state]);

  // If already authenticated, redirect or enforce strict portal separation
  React.useEffect(() => {
    if (restoring || !user) {
      return;
    }
    const isEmailUnconfirmed = !user.email_confirmed_at;
    if (!isEmailUnconfirmed) {
      if (isAdminLogin) {
        // Finalize a pending signup through the server before checking the newly issued role.
        if (user.app_metadata?.account_role !== 'admin' && (user.user_metadata?.admin_registration_token || (sessionStorage.getItem('admin_oauth_intent') && user.email && sessionStorage.getItem('pending_admin_email')?.trim().toLowerCase() === user.email.toLowerCase()))) {
          navigate('/auth/callback?admin=true', { replace: true });
          return;
        }
        // Reject authenticated student trying to access admin login
        if (user.app_metadata?.account_role !== 'admin') {
          signOut().then(() => {
            setError('This account is registered as a student. Please use Student Login.');
          });
          return;
        }
        // Do NOT automatically bypass secret code authentication for already-signed-in admins.
        // An admin must explicitly authenticate with their secret code.
        return;
      }

      // In Student Login portal: reject authenticated administrator
      const isRegisteredAdmin = user.app_metadata?.account_role === 'admin';

      if (isRegisteredAdmin) {
        signOut().then(() => {
          setError('This account is registered as an administrator. Please use Admin Login.');
        });
        return;
      }

      if (profile && !isProfileComplete(profile)) {
        navigate('/complete-profile', { replace: true });
      } else {
        resumeStudent(navigate);
      }
    }
  }, [restoring, user, profile, navigate, location, isAdminLogin, signOut]);

  const authenticatedAdmin = isAdminLogin && user?.app_metadata?.account_role === 'admin' && !!user.email_confirmed_at;
  // Resume interrupted first-time setup only after the account RPC confirms it.
  React.useEffect(() => {
    if (!authenticatedAdmin || restoring) return;
    let active = true;
    void getAdminAccountStatus().then(status => {
      if (active && status.configured === false) navigate('/admin/secret-key-setup', { replace: true });
    }).catch(() => { /* Keep manual verification available on transient errors. */ });
    return () => { active = false; };
  }, [authenticatedAdmin, restoring, user?.id, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsUnverified(false);
    setResendMessage(null);

    if (authenticatedAdmin) {
      setLoading(true);
      try {
        await verifyAdminAccountSecret(secretCode.trim());
        navigate(returnTo('admin'), {replace:true});
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Secret verification failed.');
      } finally { setLoading(false); }
      return;
    }
    if (!email.trim()) {
      setError(isAdminLogin ? 'Please enter your Admin ID or registered email.' : 'Please enter your email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    try {
      setLoading(true);
      const cleanInput = email.trim();
      const targetEmail = isAdminLogin && !cleanInput.includes('@')
        ? await resolveAdminIdentifier(cleanInput)
        : cleanInput;

      const { user: loggedInUser, session: loggedInSession } = await signInWithEmail({
        email: targetEmail,
        password,
      });

      // If user exists but email is not confirmed
      if (loggedInUser && !loggedInUser.email_confirmed_at) {
        setIsUnverified(true);
        setError('Please verify your email address before signing in.');
        return;
      }

      if (loggedInSession && loggedInUser) {
        if (isAdminLogin) {
          if (loggedInUser.app_metadata?.account_role !== 'admin' && loggedInUser.user_metadata?.admin_registration_token) {
            navigate('/auth/callback?admin=true', { replace: true });
            return;
          }
          if (loggedInUser.app_metadata?.account_role !== 'admin') {
            await signOut();
            setError('This account is registered as a student. Please use Student Login.');
            return;
          }
          const meta = loggedInUser.user_metadata || {};
          try {
            await verifyAdminAccountSecret(secretCode.trim());
          } catch (accessError) {
            await signOut();
            throw accessError;
          }
          const resolvedAdminId = typeof meta.admin_id === 'string' ? normalizeAdminId(meta.admin_id) : '';
          if (resolvedAdminId && loggedInUser.email) {
            saveAdminLocalMapping({
              adminId: resolvedAdminId,
              email: loggedInUser.email,
              fullName: meta.full_name,
              collegeId: typeof meta.college_id === 'string' ? meta.college_id : undefined,
              collegeName: typeof meta.college_name === 'string' ? meta.college_name : undefined,
            });
          }
          navigate(returnTo('admin'), { replace: true });
          return;
        }

        // Student login: strictly reject admin accounts from signing in via student portal
        const isRegisteredAdmin = loggedInUser.app_metadata?.account_role === 'admin';

        if (isRegisteredAdmin) {
          await signOut();
          setError('This account is registered as an administrator. Please use Admin Login.');
          return;
        }

        // The auth effect navigates once the current profile is ready.
      }
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const lower = rawMessage.toLowerCase();

      if (
        lower.includes('email not confirmed') || lower.includes('verify your email')
      ) {
        setIsUnverified(true);
        setError('Please verify your email address before signing in.');
      } else if (rawMessage.includes('registered as a student') || rawMessage.includes('registered as an administrator')) {
        setError(rawMessage);
      } else {
        setError(formatAuthError(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleNeedSecretClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    setError(null);

    // If an authenticated session is already present
    if (user) {
      if (user.app_metadata?.account_role !== 'admin') {
        await signOut();
        setError('This account is registered as a student. Please use Student Login.');
        return;
      }
      if (!user.email_confirmed_at) {
        navigate(`/auth/verify-email?email=${encodeURIComponent(user.email || '')}&admin=true`);
        return;
      }
      try {
        setLoading(true);
        await completeAdminAccountRegistration();
        const optionsResult = await getAdminAccountSecretOptions();
        if (optionsResult.already_configured) {
          setError(
            'Your secret code has already been configured. Enter your previously selected secret code to sign in. If you have forgotten it, use the secure secret recovery process.'
          );
          return;
        }
        navigate('/admin/secret-key-setup');
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Could not check secret setup status.');
      } finally {
        setLoading(false);
      }
      return;
    }

    // Authenticate the registered email before resuming secret-key setup.
    if (!email.trim() || !password) {
      setError('Enter your registered admin email and password first to resume secret-key setup.');
      return;
    }

    try {
      setLoading(true);
      const cleanInput = email.trim();
      const targetEmail = cleanInput;
      const { user: authedUser } = await signInWithEmail({ email: targetEmail, password });
      if (!authedUser?.email_confirmed_at) {
        navigate(`/auth/verify-email?email=${encodeURIComponent(targetEmail)}&admin=true`);
        return;
      }
      await completeAdminAccountRegistration();
      const optionsResult = await getAdminAccountSecretOptions();
      if (optionsResult.already_configured) {
        await signOut();
        setError(
          'Your secret code has already been configured. Enter your previously selected secret code to sign in. If you have forgotten it, use the secure secret recovery process.'
        );
        return;
      }
      navigate('/admin/secret-key-setup');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not authenticate administrator account.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (!email.trim()) {
      setError('Please enter your email to resend verification.');
      return;
    }

    try {
      setResending(true);
      await resendVerificationEmail(email.trim());
      setResendMessage(`Verification email sent to ${email.trim()}. Please check your inbox.`);
    } catch (err: unknown) {
      setError(formatAuthError(err));
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="max-w-md mx-auto py-8 sm:py-12">
      <div className="mb-4 flex items-center justify-start">
        <BackButton fallback="/" ariaLabel="Back to home" label="Back" onClick={() => navigate('/', { replace: true })} />
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm">
        {/* Header */}
        <div className="text-center space-y-2 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-indigo-600 mx-auto flex items-center justify-center text-white shadow-md shadow-indigo-600/20">
            <GraduationCap className="w-6 h-6" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
            {isAdminLogin ? 'Admin Portal Login' : 'Welcome back'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {isAdminLogin
              ? 'Sign in with your verified administrator account and secret key.'
              : 'Sign in to access your StudyMate AI coursework and exam notes.'}
          </p>
        </div>

        {inactivityNotice && (
          <div className="mb-4" data-testid="inactivity-logout-notice">
            <Alert variant="warning" onDismiss={() => setInactivityNotice(null)}>
              {inactivityNotice}
            </Alert>
          </div>
        )}

        {error && (
          <div className="mb-4">
            <Alert variant="error" onDismiss={() => setError(null)}>
              <div role="alert">{error}</div>
              {isAdminLogin && error===studentMismatch && <Link className="underline font-semibold" to="/login">Go to Student Login</Link>}
              {isUnverified && (
                <div className="mt-2 pt-2 border-t border-rose-200/60 dark:border-rose-800/60 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={resending}
                    className="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-300 underline hover:no-underline cursor-pointer text-xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
                    <span>{resending ? 'Sending verification...' : 'Resend verification email'}</span>
                  </button>
                  <Link
                    to={`/auth/verify-email?email=${encodeURIComponent(email.trim())}${isAdminLogin ? '&admin=true' : ''}`}
                    className="text-xs font-semibold text-rose-700 dark:text-rose-300 underline hover:no-underline"
                  >
                    View instructions &rarr;
                  </Link>
                </div>
              )}
            </Alert>
          </div>
        )}

        {resendMessage && (
          <div className="mb-4">
            <Alert variant="success" onDismiss={() => setResendMessage(null)}>
              {resendMessage}
            </Alert>
          </div>
        )}

        {/* OAuth for both portals */}
        {!authenticatedAdmin && (
          <div className="mb-6">
            <OAuthButtons next={isAdminLogin ? "/live-quiz-arena/admin" : undefined}
              onError={(err) => setError(err)}
            />
            <div className="my-5 border-t border-slate-200 dark:border-slate-800" />
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {authenticatedAdmin ? <p>Email Verified &middot; {user?.email}</p> : <>
          <Input
            label={isAdminLogin ? 'Admin ID or Registered Email' : 'Email'}
            type={isAdminLogin ? 'text' : 'email'}
            placeholder={isAdminLogin ? 'Enter your Admin ID or registered email' : 'Enter your email address'}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            leftIcon={<Mail className="w-4 h-4" />}
            required
            autoComplete={isAdminLogin ? 'username' : 'email'}
          />

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Password <span className="text-rose-500">*</span>
              </label>
              <Link
                to={isAdminLogin ? '/admin/forgot-password' : '/forgot-password'}
                className="text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 font-medium"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          </>}
          {/* Secret Code (admin only) */}
          {isAdminLogin && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Administrator Secret Key
                </label>
                <button
                  type="button"
                  onClick={handleNeedSecretClick}
                  className="text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 font-medium cursor-pointer"
                >
                  Need to select secret?
                </button>
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  type={showSecretCode ? 'text' : 'password'}
                  placeholder="Enter your administrator secret key"
                  value={secretCode}
                  onChange={(e) => setSecretCode(e.target.value)}
                  required={isAdminLogin}
                  autoComplete="one-time-code"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
                />
                <button
                  type="button"
                  onClick={() => setShowSecretCode((visible) => !visible)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  aria-label={showSecretCode ? 'Hide secret key' : 'Show secret key'}
                  aria-pressed={showSecretCode}
                >
                  {showSecretCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="mt-1.5 text-right">
                <Link
                  to="/admin/forgot-secret-key"
                  className="text-xs text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 font-medium"
                >
                  Forgot Secret Key?
                </Link>
              </div>
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            className="w-full mt-2"
            size="lg"
            isLoading={loading}
            leftIcon={<LogIn className="w-4 h-4" />}
          >
            {loading ? 'Signing in...' : isAdminLogin ? 'Admin Sign In' : 'Sign In with Email'}
          </Button>
        </form>

        {/* Footer */}
        <div className="mt-6 text-center text-xs text-slate-500 dark:text-slate-400">
          {isAdminLogin ? (
            <div className="space-y-2">
              <p>Use your verified administrator account and secret key to sign in.</p>
              <p><Link to="/admin/signup" className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">Register Here</Link></p>
              <p><Link to="/admin/forgot-password" className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">Forgot Password</Link></p>
              {user && (
                <button
                  type="button"
                  onClick={async () => {
                    await signOut();
                    setError(null);
                  }}
                  className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                >
                  Sign out and use another account
                </button>
              )}
              <p><Link to="/login" className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">Student Portal Login</Link></p>
            </div>
          ) : (
            <>
              Don't have an account?{' '}
              <Link
                to="/signup"
                className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
              >
                Sign up now
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
