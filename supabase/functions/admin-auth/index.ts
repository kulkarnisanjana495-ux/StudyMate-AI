import { createClient } from 'npm:@supabase/supabase-js@2';
import { liveQuizArenaResponse } from '../_shared/liveQuizArenaCors.ts';
import { isSupabaseRecoverySession } from '../_shared/adminAuthRecovery.ts';
import { canAccessAdminAccount } from '../_shared/adminAccountAuthorization.ts';
import {
  canCompleteAdminRegistration,
  findMatchingAdminCredential,
  isBoundAdminSessionClaims,
  isStudentAccount,
  isValidAdminProofCheckResult,
  isValidAdminProofExpiry,
} from '../_shared/adminAuthSecurity.ts';
import {
  ADMIN_LOCKOUT_MINUTES,
  ADMIN_MAX_FAILED_ATTEMPTS,
  generateThreeSecretOptions,
  getAdminSecretCodeHashInputs,
  hashAdminCode,
  normalizeAdminId,
  normalizeAdminSecretCode,
  generateAdminSalt,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  isRecord,
} from '../_shared/liveQuizArenaContract.ts';

type AdminClient = ReturnType<typeof serviceClient>;
type AdminAccount = {
  user_id: string;
  email: string;
  admin_id: string;
  full_name: string;
  department: string;
  college_id: string | null;
  college_name: string | null;
  secret_selected_at: string | null;
  registration_source: 'legacy_membership' | 'admin_signup';
  failed_attempts: number;
  locked_until: string | null;
};

type AdminSecretCredential = {
  id: string; user_id: string; source: 'legacy_college' | 'account';
  source_college_id: string | null; secret_code_hash: string; secret_code_salt: string; revoked_at: string | null;
};

class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly code = status >= 500 ? 'temporary_failure' : status === 401 ? 'invalid_credentials' : status === 429 ? 'rate_limited' : 'request_denied') {
    super(message);
  }
}

function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new RequestError(500, 'Admin authentication service is not configured.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function response(request: Request, body: unknown, status = 200): Response {
  const origins = (Deno.env.get('ADMIN_AUTH_ALLOWED_ORIGINS') || Deno.env.get('LIVE_QUIZ_ARENA_ALLOWED_ORIGINS') || '')
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  return liveQuizArenaResponse(request, body, status, origins);
}

async function verifiedUser(request: Request, admin: AdminClient) {
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new RequestError(401, 'Sign in to use administrator authentication.');
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new RequestError(401, 'Your session is invalid. Sign in again.');
  if (!data.user.email_confirmed_at) throw new RequestError(403, 'Please verify your email address first.', 'email_unverified');
  return data.user;
}

async function verifiedSessionIdForUser(request: Request, admin: AdminClient, expectedUserId: string): Promise<string> {
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new RequestError(401, 'Sign in to use administrator authentication.');

  const { data, error } = await admin.auth.getClaims(token);
  if (error || !isBoundAdminSessionClaims(data?.claims, expectedUserId)) {
    throw new RequestError(401, 'Your verified administrator session is invalid. Sign in again.');
  }
  return data.claims.session_id as string;
}

async function authenticatedUser(request: Request, admin: AdminClient) {
  const user = await verifiedUser(request, admin);
  if (user.app_metadata?.account_role !== 'admin') {
    if (isStudentAccount(user.app_metadata?.account_role)) {
      throw new RequestError(403, 'This account is registered as a student. Please use Student Login.', 'student_account');
    }
    throw new RequestError(403, 'A verified administrator account is required.');
  }
  return user;
}

async function loadAccount(admin: AdminClient, userId: string): Promise<AdminAccount | null> {
  const { data, error } = await admin.from('admin_accounts').select('*').eq('user_id', userId).maybeSingle();
  if (error) throw new RequestError(500, 'Administrator account could not be verified.');
  return data as AdminAccount | null;
}

async function loadSecretCredentials(admin: AdminClient, userId: string): Promise<AdminSecretCredential[]> {
  const { data, error } = await admin.from('admin_account_secret_credentials')
    .select('id, user_id, source, source_college_id, secret_code_hash, secret_code_salt, revoked_at')
    .eq('user_id', userId).is('revoked_at', null);
  if (error) throw new RequestError(500, 'Administrator secret credentials could not be verified.');
  return (data || []) as AdminSecretCredential[];
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function generateCandidateHashesForCredential(
  secret: string,
  credential: AdminSecretCredential,
): Promise<string[]> {
  const baseInputs = getAdminSecretCodeHashInputs(secret);
  const hashes = await Promise.all(
    baseInputs.map((hashInput) => hashAdminCode(hashInput, credential.secret_code_salt)),
  );

  if (credential.source === 'legacy_college') {
    const trimmed = secret.trim();
    const normalized = normalizeAdminSecretCode(trimmed);
    const legacyInputs = [...new Set([
      ...baseInputs,
      trimmed.toLowerCase(),
      normalized.toLowerCase(),
    ].filter(Boolean))];

    const salt = credential.secret_code_salt;
    const legacyPayloads = legacyInputs.flatMap((val) => [
      `${val}:${salt}`,
      `${salt}:${val}`,
      `${val}${salt}`,
      `${salt}${val}`,
    ]);
    const legacyHashes = await Promise.all(legacyPayloads.map((payload) => sha256Hex(payload)));
    hashes.push(...legacyHashes);
  }

  return [...new Set(hashes)];
}

async function recordAdminSecretAttempt(
  admin: AdminClient,
  userId: string,
  matchedCredential: Pick<AdminSecretCredential, 'id' | 'secret_code_hash'> | null,
) {
  const { data, error } = await admin.rpc('verify_admin_account_secret_attempt', {
    p_user_id: userId,
    p_credential_id: matchedCredential?.id ?? null,
    p_candidate_hash: matchedCredential?.secret_code_hash ?? null,
    p_max_attempts: ADMIN_MAX_FAILED_ATTEMPTS,
    p_lockout_minutes: ADMIN_LOCKOUT_MINUTES,
  });
  if (error) throw new RequestError(500, 'Administrator sign-in could not be completed.');
  const state = Array.isArray(data) ? data[0] : null;
  if (!isRecord(state) || typeof state.processed !== 'boolean'
    || typeof state.is_locked !== 'boolean' || typeof state.credential_valid !== 'boolean') {
    throw new RequestError(500, 'Administrator sign-in state could not be verified.');
  }
  return { processed: state.processed, isLocked: state.is_locked, credentialValid: state.credential_valid };
}

const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function generateEightCharRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let c = 0; c < count; c++) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    let raw = '';
    for (let i = 0; i < 8; i++) {
      raw += RECOVERY_CODE_ALPHABET[bytes[i] % RECOVERY_CODE_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

async function replaceRecoveryCodesForUser(admin: AdminClient, userId: string): Promise<string[]> {
  const plainCodes = generateEightCharRecoveryCodes(8);
  const rows = await Promise.all(
    plainCodes.map(async (formatted) => {
      const normalized = normalizeRecoveryCode(formatted);
      const salt = await generateAdminSalt();
      const codeHash = await hashAdminCode(normalized, salt);
      return {
        user_id: userId,
        code_hash: codeHash,
        code_salt: salt,
      };
    }),
  );

  const { error: delError } = await admin
    .from('admin_secret_recovery_codes')
    .delete()
    .eq('user_id', userId);
  if (delError) throw new RequestError(500, 'Recovery codes could not be initialized.');

  const { error: insError } = await admin
    .from('admin_secret_recovery_codes')
    .insert(rows);
  if (insError) throw new RequestError(500, 'Recovery codes could not be saved.');

  return plainCodes;
}

async function hashRegistrationToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function beginRegistration(admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'Admin Signup details are required.');
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const adminId = normalizeAdminId(typeof input.admin_id === 'string' ? input.admin_id : '');
  const fullName = typeof input.full_name === 'string' ? input.full_name.trim() : '';
  const department = typeof input.department === 'string' ? input.department.trim() : '';
  const collegeId = typeof input.college_id === 'string' ? input.college_id.trim() : '';
  const requestedCollegeName = typeof input.college_name === 'string' ? input.college_name.trim() : '';
  if (!email || !adminId || !fullName || !department || !collegeId || !requestedCollegeName) {
    throw new RequestError(400, 'Admin Signup details are incomplete. Select a registered college from the directory.');
  }
  const { data: college, error: collegeError } = await admin.from('colleges')
    .select('id, name, city, state')
    .eq('id', collegeId)
    .maybeSingle();
  if (collegeError) throw new RequestError(500, 'The selected college could not be verified.');
  if (!college || !college.name.trim() || !college.city.trim() || !college.state.trim()
    || college.name.trim().toLowerCase() !== requestedCollegeName.toLowerCase()) {
    throw new RequestError(400, 'The selected college does not match the registered college directory.');
  }
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const registrationToken = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const tokenHash = await hashRegistrationToken(registrationToken);
  const { error } = await admin.rpc('begin_admin_account_registration', {
    p_email: email, p_token_hash: tokenHash, p_admin_id: adminId,
    p_full_name: fullName, p_department: department,
    p_college_id: college.id,
    p_college_name: college.name,
    p_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  if (error) {
    if (error.code === '23505') throw new RequestError(409, 'Email or Admin ID is already registered or signup is pending.');
    throw new RequestError(500, 'Admin Signup could not be started.');
  }
  return { registration_token: registrationToken };
}

async function requireAccount(request: Request, admin: AdminClient) {
  const user = await authenticatedUser(request, admin);
  const account = await loadAccount(admin, user.id);
  if (!account || !canAccessAdminAccount({
    emailVerified: Boolean(user.email_confirmed_at),
    isStudent: isStudentAccount(user.app_metadata?.account_role),
    hasAdminAccountRecord: Boolean(account),
  })) throw new RequestError(403, 'This account is not registered through Admin Signup.');
  return { user, account };
}

async function completeRegistration(request: Request, admin: AdminClient, signupToken?: unknown) {
  const user = await verifiedUser(request, admin);
  let account = await loadAccount(admin, user.id);
  const token = typeof signupToken === 'string' && signupToken ? signupToken : typeof user.user_metadata?.admin_registration_token === 'string'
    ? user.user_metadata.admin_registration_token : '';
  const hasValidSignupIntent = /^[0-9a-f]{64}$/i.test(token);
  // New OAuth signups also begin with the default student role. A token
  // must still be verified against the server-issued, pre-signup intent.
  if (!account && !token && isStudentAccount(user.app_metadata?.account_role)) {
    throw new RequestError(403, 'This account is registered as a student. Please use Student Login.', 'student_account');
  }
  if (!canCompleteAdminRegistration({
    emailVerified: Boolean(user.email_confirmed_at),
    hasTrustedAdminAccount: Boolean(account),
    hasValidSignupIntent,
  })) throw new RequestError(403, 'Start administrator registration again.', 'intent_missing');
  if (!account) {
    // Supabase Auth supplies these identities. Client profile metadata and
    // callback parameters cannot establish ownership of the provider email.
    const provider = user.app_metadata?.provider;
    if (provider === 'google' || provider === 'github') {
      const verified = user.identities?.some(identity =>
        identity.provider === provider &&
        identity.identity_data?.email_verified === true &&
        String(identity.identity_data?.email || '').trim().toLowerCase() === user.email?.trim().toLowerCase());
      if (!verified) throw new RequestError(403, 'The provider did not confirm the administrator email.', 'provider_email_unverified');
    }
    const tokenHash = await hashRegistrationToken(token);
    const {data:intent,error:intentError} = await admin.from('admin_registration_intents')
      .select('created_at,expires_at,consumed_at').eq('email',user.email!.trim().toLowerCase())
      .eq('token_hash',tokenHash).maybeSingle();
    if (intentError) throw new RequestError(503,'Administrator registration is temporarily unavailable.');
    if (!intent || intent.consumed_at || Date.parse(intent.created_at)>Date.parse(user.created_at)) {
      throw new RequestError(403,'Start administrator registration again.', 'intent_missing');
    }
    if (Date.parse(intent.expires_at)<=Date.now()) throw new RequestError(403,'Registration expired. Start administrator signup again.', 'intent_expired');
    const { data, error } = await admin.rpc('complete_admin_account_registration', {
      p_user_id: user.id, p_email: user.email || '', p_token_hash: tokenHash,
    });
    if (error || !data) {
      if (error?.code === '23505') throw new RequestError(409, 'The administrator account or Admin ID already exists.');
      if (error && error.code !== '42501') throw new RequestError(503, 'Administrator registration is temporarily unavailable.');
      throw new RequestError(403, 'Start administrator registration again.', 'intent_missing');
    }
    account = data as AdminAccount;
  }
  if (user.app_metadata?.account_role !== 'admin' || Boolean(user.user_metadata?.admin_registration_token)) {
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { ...user.app_metadata, account_role: 'admin', admin_portal_access: true },
      user_metadata: { ...user.user_metadata, role: 'admin', admin_registration_token: null },
    });
    if (error) throw new RequestError(500, 'Administrator account authorization could not be finalized.');
  }
  const credentials = await loadSecretCredentials(admin, user.id);
  return {
    registered: true as const,
    secret_configured: credentials.length > 0,
    registration_source: account.registration_source,
    college_id: account.college_id,
  };
}

async function secretOptions(request: Request, admin: AdminClient, departmentInput?: unknown) {
  const { account } = await requireAccount(request, admin);
  const credentials = await loadSecretCredentials(admin, account.user_id);
  if (credentials.length) {
    return {
      options: [], already_configured: true, college_id: account.college_id || '',
      college_name: account.college_name || '', department: account.department,
      registration_source: account.registration_source,
    };
  }
  const requestedDepartment = typeof departmentInput === 'string' ? departmentInput.trim() : '';
  const department = requestedDepartment || account.department;
  return {
    options: generateThreeSecretOptions(account.full_name, account.admin_id, department, account.college_name || account.college_id || ''),
    already_configured: false,
    college_id: account.college_id || '',
    college_name: account.college_name || '',
    department,
    registration_source: account.registration_source,
  };
}

async function accountStatus(request: Request, admin: AdminClient) {
  const { account } = await requireAccount(request, admin);
  const credentials = await loadSecretCredentials(admin, account.user_id);
  return {
    configured: credentials.length > 0,
    masked_code: credentials.length ? '••••••••' : '',
    last_changed_at: account.secret_selected_at,
    college_id: account.college_id || '',
    college_name: account.college_name || '',
    full_name: account.full_name,
    department: account.department,
    admin_id: account.admin_id,
    identity_complete: Boolean(account.full_name && account.department && account.admin_id),
  };
}

async function storeSecret(admin: AdminClient, account: AdminAccount, hash: string, salt: string, first: boolean) {
  const { error } = await admin.rpc('store_admin_account_secret', {
    p_user: account.user_id, p_hash: hash, p_salt: salt, p_first: first, p_expected: account.secret_selected_at,
  });
  if (error) throw new RequestError(409, 'Secret update failed. Check your account status and sign in again.');
}

async function changeSecret(request: Request, admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'Secret key details are required.');
  const { user, account } = await requireAccount(request, admin);
  const newSecret = typeof input.new_secret === 'string' ? input.new_secret.trim() : '';
  const isCustom = input.is_custom === true;
  if (!newSecret) throw new RequestError(400, 'A new secret code is required.');

  if (isCustom) {
    const validation = validateCustomAdminSecret(newSecret);
    if (!validation.valid) {
      throw new RequestError(400, validation.message || 'The custom secret code format is invalid.');
    }
  } else if (!validateAdminSecretCode(newSecret)) {
    throw new RequestError(400, 'The secret code format is invalid.');
  }

  const currentSecret = typeof input.current_secret_code === 'string' ? input.current_secret_code.trim() : '';
  const creds = await loadSecretCredentials(admin, user.id);
  const sessionId = await verifiedSessionIdForUser(request, admin, user.id);
  const {data: valid, error: proofError} = await admin.rpc('has_valid_admin_secret_session_proof', {
    p_user_id: user.id, p_session_id: sessionId,
  });
  if (!isValidAdminProofCheckResult(valid, proofError)) throw new RequestError(403,'Verify your administrator secret first.');
  if (currentSecret) {
    const hashes = await Promise.all(creds.map(cred => generateCandidateHashesForCredential(currentSecret,cred)));
    const matched = findMatchingAdminCredential(hashes.flat(),creds);
    const attempt = await recordAdminSecretAttempt(admin,user.id,matched);
    if (attempt.isLocked) throw new RequestError(423,'Administrator account temporarily locked.');
    if (!attempt.credentialValid) throw new RequestError(401,'Current secret code is incorrect.');
  } else {
    if (!user.email || typeof input.password !== 'string' || !input.password) throw new RequestError(400,'Enter your current password.');
    const check = createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error} = await check.auth.signInWithPassword({email:user.email,password:input.password});
    if (error || data.user?.id!==user.id) throw new RequestError(401,'Invalid password.');
    await check.auth.signOut({scope:'local'});
  }

  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalizeAdminSecretCode(newSecret), salt);
  await storeSecret(admin, account, secretHash, salt, false);
  return {
    success: true as const,
    message: 'Administrator secret key updated.',
  };
}

async function selectSecret(request: Request, admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'Secret selection details are required.');
  const { account } = await requireAccount(request, admin);
  const selectedSecret = typeof input.selected_secret === 'string' ? input.selected_secret.trim() : '';
  const isCustom = input.is_custom === true;
  if (!selectedSecret) throw new RequestError(400, 'A secret key must be selected.');
  if (isCustom) {
    const validation = validateCustomAdminSecret(selectedSecret);
    if (!validation.valid) throw new RequestError(400, validation.message || 'The custom secret key is invalid.');
  } else {
    if (!validateAdminSecretCode(selectedSecret)) throw new RequestError(400, 'The selected secret key format is invalid.');
    const selectionDepartment = typeof input.department === 'string' && input.department.trim()
      ? input.department.trim() : account.department;
    const allowed = generateThreeSecretOptions(account.full_name, account.admin_id, selectionDepartment, account.college_name || account.college_id || '')
      .map(normalizeAdminSecretCode);
    if (!allowed.includes(normalizeAdminSecretCode(selectedSecret))) {
      throw new RequestError(400, 'Select one of the secret key combinations generated for this account.');
    }
  }
  const existingCredentials = await loadSecretCredentials(admin, account.user_id);
  if (existingCredentials.length) {
    throw new RequestError(409, 'An administrator secret key is already configured. Use secret-key recovery to replace it.');
  }

  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalizeAdminSecretCode(selectedSecret), salt);
  await storeSecret(admin, account, secretHash, salt, true);
  const { data: authData } = await admin.auth.admin.getUserById(account.user_id);
  if (authData.user) {
    await admin.auth.admin.updateUserById(account.user_id, {
      user_metadata: {
        ...authData.user.user_metadata, secret_setup_completed: true,
        secret_selected_at: new Date().toISOString(), secret_code_hash: null, secret_code_salt: null,
      },
    });
  }
  const recoveryCodes = await replaceRecoveryCodesForUser(admin, account.user_id);
  return {
    success: true as const,
    message: 'Administrator secret key configured.',
    recovery_codes: recoveryCodes,
  };
}

async function verifySecret(request: Request, admin: AdminClient, input: unknown) {
  const { user, account } = await requireAccount(request, admin);
  const sessionId = await verifiedSessionIdForUser(request, admin, user.id);
  const secret = isRecord(input) && typeof input.secret_code === 'string' ? input.secret_code.trim() : '';
  if (!secret) throw new RequestError(400, 'Administrator secret key is required.');
  const credentials = await loadSecretCredentials(admin, user.id);
  if (!credentials.length) {
    throw new RequestError(403, 'Administrator secret key has not been configured. Complete secret-key setup first.');
  }
  const now = Date.now();
  if (account.locked_until && Date.parse(account.locked_until) > now) {
    throw new RequestError(423, 'This administrator account is temporarily locked after failed secret-key attempts.');
  }
  const candidateLists = await Promise.all(
    credentials.map((credential) => generateCandidateHashesForCredential(secret, credential)),
  );
  const candidates = candidateLists.flat();
  const matchedCredential = findMatchingAdminCredential(candidates, credentials);
  // The RPC locks the account and rechecks this exact credential ID/hash is still
  // active before it accepts the secret or updates the shared attempt counter.
  const attempt = await recordAdminSecretAttempt(admin, user.id, matchedCredential);
  if (!attempt.processed || attempt.isLocked) {
    throw new RequestError(423, 'This administrator account is temporarily locked after failed secret-key attempts.');
  }
  if (!attempt.credentialValid) {
    throw new RequestError(403, 'Invalid administrator secret key.', 'invalid_secret');
  }

  if (!matchedCredential) {
    throw new RequestError(500, 'The matched administrator credential could not be verified.');
  }
  const { data: proofExpiry, error: proofError } = await admin.rpc('record_admin_secret_session_proof', {
    p_user_id: user.id,
    p_session_id: sessionId,
    p_credential_id: matchedCredential.id,
    p_candidate_hash: matchedCredential.secret_code_hash,
  });
  if (proofError || !isValidAdminProofExpiry(proofExpiry)) {
    throw new RequestError(500, 'Administrator session verification could not be recorded. Please sign in again.');
  }
  return { verified: true as const };
}

async function adminSecretRecoveryContext(request: Request, admin: AdminClient) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new RequestError(401, 'A valid Supabase email recovery session is required.');
  const { data: claimsData, error: claimsError } = await admin.auth.getClaims(token);
  const userId = typeof claimsData?.claims?.sub === 'string' ? claimsData.claims.sub : '';
  if (claimsError || !claimsData || !userId) throw new RequestError(401, 'Your Supabase recovery session is invalid. Request a new link.');
  const { data: userData, error: userError } = await admin.auth.admin.getUserById(userId);
  if (userError || !userData.user || !userData.user.email_confirmed_at) {
    throw new RequestError(401, 'The administrator email recovery account could not be verified.');
  }
  if (userData.user.app_metadata?.account_role !== 'admin') {
    throw new RequestError(403, 'Only a verified administrator account can reset administrator secret keys.');
  }
  const recoverySentAt = userData.user.recovery_sent_at;
  if (!recoverySentAt || !isSupabaseRecoverySession(claimsData.claims, recoverySentAt)) {
    throw new RequestError(403, 'A valid Supabase email recovery session is required.');
  }
  const account = await loadAccount(admin, userId);
  if (!account) throw new RequestError(403, 'This account is not registered through Admin Signup.');
  if (account.secret_selected_at && Date.parse(account.secret_selected_at) >= Date.parse(recoverySentAt)) {
    throw new RequestError(409, 'This recovery link has already been used. Request a new link.');
  }
  return { userId, account, recoverySentAt };
}

async function resetSecretFromRecovery(request: Request, admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'New secret key details are required.');
  const secret = typeof input.new_secret === 'string' ? input.new_secret : '';
  const confirm = typeof input.confirm_secret === 'string' ? input.confirm_secret : '';
  if (secret !== confirm) throw new RequestError(400, 'The secret keys do not match.');
  const validation = validateCustomAdminSecret(secret);
  if (!validation.valid) throw new RequestError(400, validation.message || 'The new secret key is invalid.');
  const context = await adminSecretRecoveryContext(request, admin);
  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalizeAdminSecretCode(secret), salt);
  const { data, error } = await admin.rpc('reset_admin_account_secret_from_auth_recovery', {
    p_user_id: context.userId,
    p_recovery_sent_at: context.recoverySentAt,
    p_secret_code_hash: secretHash,
    p_secret_code_salt: salt,
  });
  if (error) throw new RequestError(500, 'The administrator secret key could not be reset.');
  if (typeof data !== 'number' || data < 1) throw new RequestError(409, 'This recovery link has expired or has already been used. Request a new link.');
  await replaceRecoveryCodesForUser(admin, context.userId);
  return { success: true as const };
}

async function recoverSecretWithCode(request: Request, admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'Recovery details are required.');
  let user: { id: string; email?: string } | null = null;
  let account: AdminAccount | null = null;
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ') && authHeader.slice(7).trim()) {
    try {
      const resolved = await requireAccount(request, admin);
      user = resolved.user;
      account = resolved.account;
    } catch {
      user = null;
    }
  }
  if (!user || !account) {
    const emailInput = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!emailInput) {
      throw new RequestError(401, 'Enter your admin email address or sign in to use a recovery code.');
    }
    const { data: acctRow, error: acctErr } = await admin
      .from('admin_accounts')
      .select('*')
      .ilike('email', emailInput)
      .maybeSingle();
    if (acctErr || !acctRow) {
      throw new RequestError(404, 'No administrator account was found for that email address.');
    }
    account = acctRow as AdminAccount;
    user = { id: account.user_id, email: account.email };
  }
  if (account.locked_until && Date.parse(account.locked_until)>Date.now()) throw new RequestError(423,'Administrator account temporarily locked.');
  const rawCode = typeof input.recovery_code === 'string' ? input.recovery_code : '';
  const newSecret = typeof input.new_secret === 'string' ? input.new_secret : '';
  const confirmSecret = typeof input.confirm_secret === 'string' ? input.confirm_secret : '';
  const normalizedCode = normalizeRecoveryCode(rawCode);

  if (normalizedCode.length !== 8) {
    throw new RequestError(400, 'Enter a valid 8-character recovery code.');
  }
  if (newSecret !== confirmSecret) {
    throw new RequestError(400, 'The secret keys do not match.');
  }
  const validation = validateCustomAdminSecret(newSecret);
  if (!validation.valid) {
    throw new RequestError(400, validation.message || 'The new secret key is invalid.');
  }

  const { data: unusedCodes, error: fetchError } = await admin
    .from('admin_secret_recovery_codes')
    .select('id, code_hash, code_salt')
    .eq('user_id', user.id)
    .is('used_at', null);
  if (fetchError) {
    throw new RequestError(500, 'Recovery codes could not be verified.');
  }

  let matchedCodeId: string | null = null;
  for (const row of (unusedCodes || []) as Array<{ id: string; code_hash: string; code_salt: string }>) {
    const candidate = await hashAdminCode(normalizedCode, row.code_salt);
    if (candidate === row.code_hash) {
      matchedCodeId = row.id;
      break;
    }
  }

  if (!matchedCodeId) {
    throw new RequestError(403, 'Invalid or already used 8-character recovery code.');
  }

  const { data: remainingCount, error: consumeError } = await admin.rpc(
    'consume_admin_secret_recovery_code',
    { p_user_id: user.id, p_code_id: matchedCodeId },
  );
  if (consumeError || typeof remainingCount !== 'number') {
    throw new RequestError(409, 'This recovery code has already been used.');
  }

  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalizeAdminSecretCode(newSecret), salt);

  await storeSecret(admin, account, secretHash, salt, false);
  return {
    success: true as const,
    remaining_codes: remainingCount,
  };
}

async function generateRecoveryCodesForCurrentAdmin(request: Request, admin: AdminClient, input: unknown) {
  const { user, account } = await requireAccount(request, admin);
  const currentSecret = isRecord(input) && typeof input.current_secret === 'string' ? input.current_secret.trim() : '';
  if (!currentSecret) {
    throw new RequestError(400, 'Enter your current administrator secret key to generate recovery codes.');
  }
  const credentials = await loadSecretCredentials(admin, user.id);
  if (!credentials.length) {
    throw new RequestError(403, 'Configure an administrator secret key first.');
  }
  const candidateLists = await Promise.all(
    credentials.map((credential) => generateCandidateHashesForCredential(currentSecret, credential)),
  );
  const matchedCredential = findMatchingAdminCredential(candidateLists.flat(), credentials);
  const attempt = await recordAdminSecretAttempt(admin, user.id, matchedCredential);
  if (!attempt.processed || attempt.isLocked) {
    throw new RequestError(423, 'This administrator account is temporarily locked after failed attempts.');
  }
  if (!attempt.credentialValid || !matchedCredential) {
    throw new RequestError(403, 'Current administrator secret key is incorrect.');
  }
  const recoveryCodes = await replaceRecoveryCodesForUser(admin, account.user_id);
  return { success: true as const, recovery_codes: recoveryCodes };
}

async function recoverSecretWithPassword(request: Request, admin: AdminClient, input: unknown) {
  if (!isRecord(input)) throw new RequestError(400, 'Reset details are required.');
  const { user, account } = await requireAccount(request, admin);
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i,'').trim();
  const {data: claims} = await admin.auth.getClaims(token);
  if (!claims || claims.claims.sub!==user.id || !Array.isArray(claims.claims.amr) ||
      !claims.claims.amr.some(entry => typeof entry !== 'string' && entry.method==='password' && entry.timestamp > Date.now()/1000-300)) {
    throw new RequestError(403,'Sign in again with your account password to reset your secret.');
  }
  if (account.locked_until && Date.parse(account.locked_until)>Date.now()) throw new RequestError(423,'Administrator account temporarily locked.');
  const newSecret = typeof input.new_secret === 'string' ? input.new_secret : '';
  const confirmSecret = typeof input.confirm_secret === 'string' ? input.confirm_secret : '';

  if (newSecret !== confirmSecret) {
    throw new RequestError(400, 'The secret keys do not match.');
  }
  const validation = validateCustomAdminSecret(newSecret);
  if (!validation.valid) {
    throw new RequestError(400, validation.message || 'The new secret key is invalid.');
  }

  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalizeAdminSecretCode(newSecret), salt);
  await storeSecret(admin, account, secretHash, salt, false);
  const recoveryCodes = await replaceRecoveryCodesForUser(admin, account.user_id);
  return {
    success: true as const,
    recovery_codes: recoveryCodes,
  };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return response(request, {}, 204);
  if (request.method !== 'POST') return response(request, { error: 'Method not allowed.' }, 405);
  try {
    const admin = serviceClient();
    const authorization = request.headers.get('Authorization') || '';
    const body = await request.json();
    const isPublicCodeRecovery = isRecord(body) && body.action === 'recover_secret_with_code' && typeof body.email === 'string' && body.email.trim().length > 0;
    if (!authorization && !isPublicCodeRecovery) throw new RequestError(401, 'Sign in to use administrator authentication.');
    if (!isRecord(body) || typeof body.action !== 'string') throw new RequestError(400, 'An admin-auth action is required.');
    if (body.action === 'begin_registration') return response(request, await beginRegistration(admin, body));
    if (body.action === 'complete_registration') return response(request, await completeRegistration(request, admin, body.registration_token));
    if (body.action === 'verify_session') {
      const { user } = await requireAccount(request, admin);
      const sessionId = await verifiedSessionIdForUser(request, admin, user.id);
      const { data: proofValid, error: proofError } = await admin.rpc('has_valid_admin_secret_session_proof', {
        p_user_id: user.id,
        p_session_id: sessionId,
      });
      if (!isValidAdminProofCheckResult(proofValid, proofError)) {
        throw new RequestError(403, 'Administrator secret verification is missing or expired. Sign in again.');
      }
      return response(request, { authorized: true as const, user_id: user.id });
    }
    if (body.action === 'get_secret_options') return response(request, await secretOptions(request, admin, body.department));
    if (body.action === 'get_account_status') return response(request, await accountStatus(request, admin));
    if (body.action === 'select_secret') return response(request, await selectSecret(request, admin, body));
    if (body.action === 'change_secret') return response(request, await changeSecret(request, admin, body));
    if (body.action === 'verify_secret') return response(request, await verifySecret(request, admin, body));
    if (body.action === 'verify_secret_recovery') {
      await adminSecretRecoveryContext(request, admin);
      return response(request, { valid: true as const });
    }
    if (body.action === 'reset_secret_recovery') return response(request, await resetSecretFromRecovery(request, admin, body));
    if (body.action === 'recover_secret_with_code') return response(request, await recoverSecretWithCode(request, admin, body));
    if (body.action === 'generate_recovery_codes') return response(request, await generateRecoveryCodesForCurrentAdmin(request, admin, body));
    if (body.action === 'recover_secret_with_password') return response(request, await recoverSecretWithPassword(request, admin, body));
    throw new RequestError(400, 'Unknown admin-auth action.');
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 500;
    const message = error instanceof RequestError && status < 500 ? error.message : 'Administrator authentication is temporarily unavailable.';
    const code = error instanceof RequestError ? error.code : 'temporary_failure';
    if (status >= 500) console.error('[admin-auth] request failed', {status,code});
    return response(request, { error: message, code }, status);
  }
});