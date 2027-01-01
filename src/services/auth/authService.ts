import { supabase, isSupabaseConfigured } from '../../lib/supabase';
import type { User, Session } from '../../types/auth';
import { normalizeAdminId } from '../../../supabase/functions/_shared/liveQuizArenaContract';

export interface SignUpParams {
  email: string;
  password: string;
  fullName: string;
  portal?: 'student' | 'admin';
  invitationCode?: string;
  adminId?: string;
  collegeId?: string;
  collegeName?: string;
  department?: string;
  adminRegistrationToken?: string;
}

export interface SignInParams {
  email: string;
  password: string;
}

export function formatAuthError(error: unknown): string {
  if (!error) return 'An unexpected error occurred. Please try again.';

  const message = typeof error === 'string'
    ? error
    : (error as { message?: string; error_description?: string })?.message ||
      (error as { message?: string; error_description?: string })?.error_description ||
      'Email verification could not be completed. Please request a new verification email.';

  if (!message || message === 'null' || message === 'undefined') {
    return 'Authentication could not be completed. Please try again.';
  }

  const lower = message.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'Invalid email or password. Please double-check your credentials.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please verify your email address before signing in.';
  }
  if (lower.includes('already registered') || lower.includes('user already exists')) {
    return 'An account with this email address already exists. Please log in instead.';
  }
  if (lower.includes('rate limit') || lower.includes('over_email_send_rate_limit')) {
    return 'Too many attempts. Please wait a few moments before trying again.';
  }
  if (lower.includes('password should be at least')) {
    return 'Password must be at least 6 characters long.';
  }
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('failed to fetch')) {
    return 'Network connection issue. Please check your internet connection.';
  }
  if (lower.includes('auth api not found') || lower.includes('invalid api key')) {
    return 'The sign-in service is temporarily unavailable. Please try again later.';
  }
  if (lower.includes('otp_expired') || lower.includes('expired') || lower.includes('invalid or has expired')) {
    return 'This verification link has expired or has already been used. Please request a new verification email.';
  }

  return message;
}

export class AuthRequestError extends Error {
  readonly code: string | undefined;
  readonly status: number | undefined;

  constructor(message: string, source: unknown) {
    super(message);
    this.name = 'AuthRequestError';
    const details = typeof source === 'object' && source !== null
      ? source as { code?: unknown; status?: unknown }
      : {};
    this.code = typeof details.code === 'string' ? details.code : undefined;
    this.status = typeof details.status === 'number' ? details.status : undefined;
  }
}

export async function signUpWithEmail({ email, password, fullName, portal = 'student', invitationCode, adminId, collegeId, collegeName, department, adminRegistrationToken }: SignUpParams): Promise<{
  user: User | null;
  session: Session | null;
  requiresVerification: boolean;
}> {
  const isAdmin = portal === 'admin';
  const emailRedirectTo = isAdmin
    ? `${window.location.origin}/auth/callback?admin=true`
    : `${window.location.origin}/auth/callback`;

  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: {
        full_name: fullName.trim(),
        // Auth signup metadata is untrusted; the DB trigger assigns student by default.
        // Admin promotion occurs only after the server validates its one-time intent.
        role: isAdmin ? 'admin_signup_pending' : 'student',
        ...(isAdmin && adminRegistrationToken ? { admin_registration_token: adminRegistrationToken } : {}),
        ...(isAdmin && adminId ? { admin_id: normalizeAdminId(adminId) } : {}),
        ...(isAdmin && invitationCode ? { invitation_code: invitationCode.trim() } : {}),
        ...(collegeId ? { college_id: collegeId.trim() } : {}),
        ...(collegeName ? { college_name: collegeName.trim() } : {}),
        ...(department ? { department: department.trim() } : {}),
      },
      emailRedirectTo,
    },
  });

  if (error) {
    throw new Error(formatAuthError(error));
  }

  // When email confirmation is enabled:
  // data.user may exist, data.session may be null.
  // Do NOT attempt to access data.session.user when data.session is null.
  // Do NOT attempt to access user.id unless user actually exists.
  const user = data?.user ?? null;
  const session = data?.session ?? null;

  const requiresVerification = Boolean(
    user && (!session || !user.email_confirmed_at)
  );

  return {
    user,
    session,
    requiresVerification,
  };
}

export async function signInWithEmail({ email, password }: SignInParams): Promise<{
  user: User;
  session: Session;
}> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
    throw new Error(formatAuthError(error));
  }

  if (!data?.user || !data?.session) {
    throw new Error('Please verify your email address before signing in.');
  }

  return {
    user: data.user,
    session: data.session,
  };
}

function authCallbackUrl(next?: string): string {
  const callbackUrl = new URL('/auth/callback', window.location.origin);
  // A navigation hint only. Registration and role checks remain server-side.
  if (next === '/live-quiz-arena/admin') {
    sessionStorage.setItem('admin_oauth_return', '1');
    callbackUrl.searchParams.set('next', next);
  } else {
    sessionStorage.removeItem('admin_oauth_return');
  }
  return callbackUrl.toString();
}

export async function signInWithGoogle(next?: string): Promise<{ data: any; error: any }> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: authCallbackUrl(next),
    },
  });

  if (error) {
    console.error('Google OAuth error:', error);
    throw new Error(formatAuthError(error));
  }

  return { data, error };
}

export async function signInWithGithub(next?: string): Promise<{ data: any; error: any }> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'github',
    options: {
      redirectTo: authCallbackUrl(next),
    },
  });

  if (error) {
    console.error('GitHub OAuth error:', error);
    throw new Error(formatAuthError(error));
  }

  return { data, error };
}

export async function signInWithOAuth(provider: 'google' | 'github'): Promise<{ data: any; error: any }> {
  if (provider === 'google') {
    return signInWithGoogle();
  }
  return signInWithGithub();
}

export async function signOut(scope: 'local' | 'global' = 'local'): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope });
  if (error) {
    throw new Error(formatAuthError(error));
  }
}

export async function sendPasswordResetEmail(
  email: string,
  options?: { portal?: 'student' | 'admin'; redirectTo?: string }
): Promise<void> {
  const isAdmin = options?.portal === 'admin';
  const defaultRedirect = isAdmin
    ? `${window.location.origin}/admin/reset-password`
    : `${window.location.origin}/reset-password`;
  const redirectTo = options?.redirectTo || defaultRedirect;

  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo,
  });

  if (error) {
    throw new AuthRequestError(formatAuthError(error), error);
  }
}

export async function updatePassword(newPassword: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({
    password: newPassword,
  });

  if (error) {
    throw new Error(formatAuthError(error));
  }
}

export async function resendVerificationEmail(
  email: string,
  options?: { emailRedirectTo?: string }
): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: {
      emailRedirectTo: options?.emailRedirectTo || `${window.location.origin}/auth/callback`,
    },
  });

  if (error) {
    throw new Error(formatAuthError(error));
  }
}

export async function getCurrentUser(): Promise<User | null> {
  try {
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return null;
    return user;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<Session | null> {
  try {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error || !session) return null;
    return session;
  } catch {
    return null;
  }
}
