import { supabase, SUPABASE_URL } from '../../lib/supabase';

type AdminAuthResponse<T> = T & { error?: string };

async function invokeAdminAuth<T>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const functionUrl = `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/admin-auth`;
  const { data, error } = await supabase.functions.invoke('admin-auth', { body: { action, ...fields } });
  if (error || !data || typeof data !== 'object' || typeof data.error === 'string') {
    const context = error && typeof error === 'object' && 'context' in error
      ? (error as { context?: unknown }).context
      : null;
    let responseStatus: number | null = null;
    let responseBody: unknown = null;
    let responseRequestId: string | null = null;
    if (context instanceof Response) {
      responseStatus = context.status;
      responseRequestId = context.headers.get('x-request-id') || context.headers.get('sb-request-id');
      try {
        const text = await context.clone().text();
        try { responseBody = JSON.parse(text); } catch { responseBody = text || null; }
        if (!responseRequestId && responseBody && typeof responseBody === 'object' && 'request_id' in responseBody) {
          responseRequestId = String((responseBody as { request_id: unknown }).request_id);
        }
      } catch { /* A network failure has no readable response body. */ }
    }
    const fetchCause = context instanceof Error ? context.message : null;
    const responseMessage = responseBody && typeof responseBody === 'object' && 'error' in responseBody
      ? String((responseBody as { error: unknown }).error)
      : null;
    const message = typeof data === 'object' && data && typeof data.error === 'string'
      ? data.error
      : responseMessage || (error instanceof Error ? error.message : 'Administrator authentication request failed.');
    console.error('[admin-auth] Edge Function request failed', {
      functionUrl,
      action,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      httpStatus: responseStatus,
      requestId: responseRequestId,
      responseBody,
      fetchCause,
    });
    const diagnostic = responseStatus === null
      ? `Request to ${functionUrl} did not receive an HTTP response${fetchCause ? ` (${fetchCause})` : ''}.`
      : `Request to ${functionUrl} returned HTTP ${responseStatus}${responseRequestId ? ` (request ${responseRequestId})` : ''}.`;
    throw new Error(`${message} ${diagnostic}`);
  }
  return data as T;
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