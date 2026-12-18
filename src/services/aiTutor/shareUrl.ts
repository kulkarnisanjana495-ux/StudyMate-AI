const PLACEHOLDER_VALUES = new Set(['MY_APP_URL', 'YOUR_APP_URL', 'undefined', 'null']);

export interface ShareUrlResolutionContext {
  env?: Record<string, string | boolean | undefined>;
  windowOrigin?: string | null;
  isProduction?: boolean;
}

export function isLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower.endsWith('.local')
  );
}

export function isLocalOriginUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return isLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizePublicOriginUrl(
  rawUrl: unknown,
  options?: { upgradeNonLocalToHttps?: boolean },
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed) || /^<.*>$/.test(trimmed)) return null;

  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;

    if (
      options?.upgradeNonLocalToHttps &&
      parsed.protocol === 'http:' &&
      !isLocalHostname(parsed.hostname)
    ) {
      parsed.protocol = 'https:';
    }
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function resolveShareBaseUrl(context?: ShareUrlResolutionContext): string {
  const metaEnv = (
    context?.env ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env as Record<string, string | boolean | undefined>)
      : {})
  );

  const isProd =
    context?.isProduction ??
    (metaEnv.PROD === true || metaEnv.PROD === 'true' || metaEnv.MODE === 'production');

  const envCandidates = [
    metaEnv.VITE_PUBLIC_APP_URL,
    metaEnv.VITE_APP_URL,
    metaEnv.VITE_SITE_URL,
    metaEnv.VITE_DEPLOYED_APP_URL,
    metaEnv.APP_URL,
    metaEnv.VERCEL_PROJECT_PRODUCTION_URL,
    metaEnv.VERCEL_URL,
  ];

  let configuredOrigin: string | null = null;
  for (const candidate of envCandidates) {
    const normalized = normalizePublicOriginUrl(candidate, { upgradeNonLocalToHttps: isProd });
    if (normalized) {
      configuredOrigin = normalized;
      break;
    }
  }

  const rawWindowOrigin =
    context?.windowOrigin !== undefined
      ? context.windowOrigin
      : typeof window !== 'undefined'
        ? window.location.origin
        : null;

  const normalizedWindowOrigin = normalizePublicOriginUrl(rawWindowOrigin, {
    upgradeNonLocalToHttps: isProd,
  });

  if (isProd) {
    // In production, never emit localhost if a non-local configured domain or HTTPS runtime origin is available.
    if (configuredOrigin && !isLocalOriginUrl(configuredOrigin)) {
      return configuredOrigin;
    }
    if (normalizedWindowOrigin && !isLocalOriginUrl(normalizedWindowOrigin)) {
      return normalizedWindowOrigin;
    }
    return configuredOrigin || normalizedWindowOrigin || '';
  }

  // In local development: use explicitly configured public domain if provided, else localhost for local testing.
  return configuredOrigin || normalizedWindowOrigin || '';
}

export function buildAiTutorShareUrl(
  shareToken: string,
  context?: ShareUrlResolutionContext,
): string {
  const token = shareToken.trim();
  if (!token) return '';
  const baseUrl = resolveShareBaseUrl(context);
  const path = `/ai-tutor/share/${encodeURIComponent(token)}`;
  return baseUrl ? `${baseUrl}${path}` : path;
}
