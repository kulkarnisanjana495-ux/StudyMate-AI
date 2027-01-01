import { supabase } from '../../lib/supabase';

export const studentMismatch = 'This account is registered as a student. Please use Student Login.';
export class AdminAuthError extends Error {
  constructor(readonly code:string, message:string) { super(message); }
}

async function invokeAdminAuth<T>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const {data,error} = await supabase.functions.invoke('admin-auth',{body:{action,...fields}})
    .catch(()=>{throw new AdminAuthError('network_failure','Check your connection and try again.');});
  if (!error && data && typeof data==='object' && !data.error) return data as T;
  const response = error?.context instanceof Response ? error.context : null;
  const body = response ? await response.clone().json().catch(()=>null) : data;
  if (error && !response) throw new AdminAuthError('network_failure','Check your connection and try again.');
  if (!body || response?.status>=500) throw new AdminAuthError('temporary_failure','Administrator authentication is temporarily unavailable.');
  const message = typeof body.error==='string' ? body.error : '';
  const code = body.code || (message===studentMismatch ? 'student_account' : 'request_denied');
  const messages:Record<string,string> = {
    student_account:studentMismatch,
    intent_missing:'Start administrator signup before continuing.',
    intent_expired:'Your registration expired. Start administrator signup again.',
    email_unverified:'Please verify your email address before signing in.',
    provider_email_unverified:'Your provider did not verify this email. Use a verified provider account.',
    invalid_secret:'Invalid administrator secret key.',
    invalid_credentials:'Your credentials are invalid or expired. Sign in again.',
  };
  const safe = action!=='complete_registration' && message && message.length<300 && !/https?:|\bHTTP\b|\b[45]\d\d\b|\n|stack trace|server-issued/i.test(message);
  throw new AdminAuthError(code, Object.hasOwn(messages,code) ? messages[code] :
    safe ? message : 'Administrator authentication could not be completed. Please try again.');
}

export interface AdminAccountSecretOptions {
  options: string[];
  already_configured: boolean;
  college_id: string;
  college_name: string;
  department: string;
  registration_source: 'legacy_membership' | 'admin_signup';
}

export interface AdminAccountStatus {
  configured: boolean;
  masked_code: string;
  last_changed_at: string | null;
  college_id: string;
  college_name: string;
  full_name: string;
  department: string;
  admin_id: string;
  identity_complete: boolean;
}

export async function beginAdminAccountRegistration(input: {
  email: string;
  admin_id: string;
  full_name: string;
  department: string;
  college_id?: string;
  college_name?: string;
  invitation_code?: string;
}): Promise<{ registration_token: string }> {
  return invokeAdminAuth('begin_registration', input);
}
export async function completeAdminAccountRegistration(registrationToken?: string): Promise<{
  registered: true;
  secret_configured: boolean;
  registration_source: 'legacy_membership' | 'admin_signup';
  college_id: string | null;
}> {
  const result = await invokeAdminAuth<{registered: true; secret_configured: boolean; registration_source: 'legacy_membership' | 'admin_signup'; college_id: string | null}>('complete_registration', {registration_token: registrationToken});
  const {data, error} = await supabase.auth.refreshSession();
  if (error || data.user?.app_metadata?.account_role !== 'admin') throw new Error('Please sign in again to refresh administrator access.');
  return result;
}

export async function verifyAdminAccountSession(): Promise<{ authorized: true; user_id: string }> {
  return invokeAdminAuth('verify_session');
}

export async function getAdminAccountSecretOptions(department?: string): Promise<AdminAccountSecretOptions> {
  return invokeAdminAuth('get_secret_options', department ? { department } : {});
}

export async function getAdminAccountStatus(): Promise<AdminAccountStatus> {
  return invokeAdminAuth('get_account_status');
}

export async function selectAdminAccountSecret(
  selectedSecret: string,
  options: { isCustom?: boolean; department?: string } = {},
): Promise<{ success: true; message: string; recovery_codes?: string[] }> {
  return invokeAdminAuth('select_secret', {
    selected_secret: selectedSecret,
    is_custom: options.isCustom === true,
    ...(options.department ? { department: options.department } : {}),
  });
}

export async function verifyAdminAccountSecret(secretCode: string): Promise<{ verified: true }> {
  return invokeAdminAuth('verify_secret', { secret_code: secretCode });
}

export async function verifyAdminSecretRecoverySession(): Promise<{ valid: true }> {
  return invokeAdminAuth('verify_secret_recovery');
}

export async function resetAdminAccountSecretFromRecovery(
  newSecret: string,
  confirmSecret: string,
): Promise<{ success: true }> {
  return invokeAdminAuth('reset_secret_recovery', {
    new_secret: newSecret,
    confirm_secret: confirmSecret,
  });
}

export async function recoverAdminSecretWithCode(input: {
  recoveryCode: string;
  newSecret: string;
  confirmSecret: string;
  email?: string;
}): Promise<{ success: true; remaining_codes: number }> {
  return invokeAdminAuth('recover_secret_with_code', {
    recovery_code: input.recoveryCode,
    new_secret: input.newSecret,
    confirm_secret: input.confirmSecret,
    ...(input.email && input.email.trim() ? { email: input.email.trim() } : {}),
  });
}
export async function generateAdminRecoveryCodes(
  currentSecret: string,
): Promise<{ success: true; recovery_codes: string[] }> {
  return invokeAdminAuth('generate_recovery_codes', {
    current_secret: currentSecret,
  });
}
export async function recoverAdminSecretWithPassword(input: {
  newSecret: string;
  confirmSecret: string;
}): Promise<{ success: true; recovery_codes: string[] }> {
  return invokeAdminAuth('recover_secret_with_password', {
    new_secret: input.newSecret,
    confirm_secret: input.confirmSecret,
  });
}