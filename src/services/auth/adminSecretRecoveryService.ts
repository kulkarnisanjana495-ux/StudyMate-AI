import { AuthRequestError, sendPasswordResetEmail } from './authService';
import {
  recoverAdminSecretWithCode as submitRecoveryCodeReset,
  resetAdminAccountSecretFromRecovery as submitSecretKeyReset,
  verifyAdminSecretRecoverySession as verifyRecoverySession,
} from './adminAuthService';

export type AdminSecretRecoveryErrorCategory =
  | 'rate-limit'
  | 'redirect-configuration'
  | 'network'
  | 'service'
  | 'request';

export interface AdminSecretRecoveryError {
  category: AdminSecretRecoveryErrorCategory;
  message: string;
}

export function classifyAdminSecretRecoveryError(error: unknown): AdminSecretRecoveryError {
  const details = typeof error === 'object' && error !== null
    ? error as { code?: unknown; status?: unknown; message?: unknown }
    : {};
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : '';
  const message = typeof details.message === 'string' ? details.message : '';
  const lowerMessage = message.toLowerCase();
  const status = typeof details.status === 'number' ? details.status : undefined;

  if (
    status === 429 ||
    code.includes('rate_limit') ||
    lowerMessage.includes('rate limit') ||
    lowerMessage.includes('too many requests') ||
    lowerMessage.includes('too many attempts')
  ) {
    return {
      category: 'rate-limit',
      message: 'Supabase Auth has temporarily rate-limited recovery emails. Please wait before trying again.',
    };
  }

  if (
    code === 'redirect_to_not_allowed' ||
    (lowerMessage.includes('redirect') &&
      (lowerMessage.includes('not allowed') || lowerMessage.includes('allowlist')))
  ) {
    return {
      category: 'redirect-configuration',
      message: 'Supabase Auth rejected this recovery redirect. Add this app URL to Authentication > URL Configuration > Redirect URLs.',
    };
  }

  if (
    error instanceof TypeError ||
    lowerMessage.includes('failed to fetch') ||
    lowerMessage.includes('network')
  ) {
    return {
      category: 'network',
      message: 'Could not reach Supabase Auth. Check your connection and try again.',
    };
  }

  if (status !== undefined && status >= 500) {
    return {
      category: 'service',
      message: 'Supabase Auth is temporarily unavailable. Please try again later.',
    };
  }

  return {
    category: 'request',
    message: 'We could not process the recovery request. Please try again later.',
  };
}

export async function requestAdminSecretKeyRecovery(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Enter a valid email address.');
  }

  await sendPasswordResetEmail(cleanEmail, {
    portal: 'admin',
    redirectTo: new URL('/reset-admin-secret-key', window.location.origin).toString(),
  });
}

export async function verifyAdminSecretKeyRecoverySession(): Promise<void> {
  await verifyRecoverySession();
}

export async function resetAdminSecretKey(
  newSecret: string,
  confirmSecret: string,
): Promise<void> {
  await submitSecretKeyReset(newSecret, confirmSecret);
}

export async function recoverSecretKeyWithCode(
  recoveryCode: string,
  newSecret: string,
  confirmSecret: string,
  email?: string,
): Promise<{ remainingCodes: number }> {
  const res = await submitRecoveryCodeReset({ recoveryCode, newSecret, confirmSecret, email });
  return { remainingCodes: res.remaining_codes };
}