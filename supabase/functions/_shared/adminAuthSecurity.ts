export function canCompleteAdminRegistration(input: {
  emailVerified: boolean;
  hasTrustedAdminAccount: boolean;
  hasValidSignupIntent: boolean;
}): boolean {
  return input.emailVerified && (input.hasTrustedAdminAccount || input.hasValidSignupIntent);
}

// Only server-controlled app_metadata is authoritative for account type. Auth user
// metadata is client-editable and must neither grant nor deny administrator access.
export function isStudentAccount(accountRole: unknown): boolean {
  return accountRole === 'student';
}

export function hasMatchingAdminCredential(
  candidateHashes: readonly string[],
  storedHashes: readonly string[],
): boolean {
  return candidateHashes.some((candidate) => storedHashes.includes(candidate));
}

export function findMatchingAdminCredential<T extends { id: string; secret_code_hash: string }>(
  candidateHashes: readonly string[],
  credentials: readonly T[],
): T | null {
  return credentials.find((credential) => candidateHashes.includes(credential.secret_code_hash)) || null;
}

export const ADMIN_AUTH_SESSION_PROOF_TTL_MS = 2 * 60 * 60 * 1000;

export function isValidAdminSessionId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isBoundAdminSessionClaims(claims: unknown, expectedUserId: string): claims is Record<string, unknown> {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return false;
  const values = claims as Record<string, unknown>;
  return values.sub === expectedUserId && isValidAdminSessionId(values.session_id);
}

export function isValidAdminProofExpiry(value: unknown, now = Date.now()): value is string {
  if (typeof value !== 'string') return false;
  const expiry = Date.parse(value);
  return Number.isFinite(expiry)
    && expiry > now
    && expiry <= now + ADMIN_AUTH_SESSION_PROOF_TTL_MS + 30_000;
}

export function isValidAdminProofCheckResult(value: unknown, error: unknown): value is true {
  return error == null && value === true;
}
