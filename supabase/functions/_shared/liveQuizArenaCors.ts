const DEVELOPMENT_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:4173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:4173',
];

const ALLOWED_HEADERS =
  'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage, x-region';

export function getLiveQuizArenaCorsHeaders(request: Request, configuredOrigins: string[] = []): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  });
  const origin = request.headers.get('Origin');
  const cleanConfiguredOrigins = configuredOrigins
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (cleanConfiguredOrigins.length > 0) {
    const allowedOrigins = new Set([...DEVELOPMENT_ORIGINS, ...cleanConfiguredOrigins]);
    if (origin) {
      const cleanOrigin = origin.trim().replace(/\/$/, '');
      if (allowedOrigins.has(cleanOrigin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cleanOrigin)) {
        headers.set('Access-Control-Allow-Origin', origin);
      }
    }
    return headers;
  }

  // When LIVE_QUIZ_ARENA_ALLOWED_ORIGINS is not restricted in secrets, allow valid browser
  // origins so deployed web apps and preview hosts can invoke the Edge Function without
  // failing preflight (authentication still relies strictly on Bearer JWT validation).
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
  } else {
    headers.set('Access-Control-Allow-Origin', '*');
  }
  return headers;
}

export function liveQuizArenaResponse(
  request: Request,
  body: unknown,
  status = 200,
  configuredOrigins: string[] = [],
): Response {
  const headers = getLiveQuizArenaCorsHeaders(request, configuredOrigins);
  headers.set('Content-Type', 'application/json');
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}
