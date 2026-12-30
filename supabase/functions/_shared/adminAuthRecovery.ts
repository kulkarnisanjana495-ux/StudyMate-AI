interface RecoverySessionClaims {
  iat?: unknown;
  amr?: unknown;
}

const RECOVERY_AMR_METHODS = new Set(['otp', 'recovery']);

export function isSupabaseRecoverySession(
  claims: RecoverySessionClaims,
  recoverySentAt: string | null | undefined,
): boolean {
  if (!recoverySentAt) return false;

  const recoverySentAtMs = Date.parse(recoverySentAt);
  const issuedAt = typeof claims.iat === 'number' ? claims.iat : Number.NaN;
  if (!Number.isFinite(recoverySentAtMs) || !Number.isFinite(issuedAt)) return false;

  const recoverySentAtSeconds = Math.floor(recoverySentAtMs / 1000);
  if (issuedAt < recoverySentAtSeconds || !Array.isArray(claims.amr)) return false;

  return claims.amr.some((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const method = 'method' in entry ? entry.method : null;
    if (typeof method !== 'string' || !RECOVERY_AMR_METHODS.has(method)) return false;

    const timestamp = 'timestamp' in entry ? entry.timestamp : undefined;
    return typeof timestamp === 'number' &&
      Number.isFinite(timestamp) &&
      timestamp >= recoverySentAtSeconds &&
      timestamp <= issuedAt;
  });
}
