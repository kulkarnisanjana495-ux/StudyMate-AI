const ALLOWED_HEADERS = 'authorization, x-client-info, apikey, content-type';
const ALLOWED_METHODS = 'POST, OPTIONS';
// Accept canonical browser origins only. URL parsing alone normalizes numeric
// IP aliases, credentials and paths that must not expand the allowlist.
function allowedOrigin(origin: string, configured: string[], localDev: boolean): boolean {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) return false;
    if (configured.some(value => value.trim().replace(/\/$/, '') === origin)) return true;
    return localDev && Number(url.port) > 0 &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

export function getQuizMockCorsHeaders(request: Request, configuredOrigins: string[] = [], localDev = false): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Expose-Headers': 'x-request-id, sb-request-id',
    'Vary': 'Origin',
  });
  const origin = request.headers.get('Origin');
  if (origin && allowedOrigin(origin, configuredOrigins, localDev)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

export function quizMockJsonResponse(
  request: Request,
  body: unknown,
  status = 200,
  configuredOrigins: string[] = [],
  localDev = false,
): Response {
  const headers = getQuizMockCorsHeaders(request, configuredOrigins, localDev);
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers });
}

export function quizMockPreflightResponse(request: Request, configuredOrigins: string[] = [], localDev = false): Response {
  return new Response(null, { status: 204, headers: getQuizMockCorsHeaders(request, configuredOrigins, localDev) });
}
