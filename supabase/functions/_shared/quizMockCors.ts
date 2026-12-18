const ALLOWED_HEADERS = 'authorization, x-client-info, apikey, content-type';
const ALLOWED_METHODS = 'POST, OPTIONS';
const DEVELOPMENT_ORIGINS = ['http://localhost:3000'];

export function getQuizMockCorsHeaders(request: Request, configuredOrigins: string[] = []): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Vary': 'Origin',
  });
  const origin = request.headers.get('Origin');
  const allowed = new Set([...DEVELOPMENT_ORIGINS, ...configuredOrigins]
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean));
  if (origin && allowed.has(origin.replace(/\/$/, ''))) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

export function quizMockJsonResponse(
  request: Request,
  body: unknown,
  status = 200,
  configuredOrigins: string[] = [],
): Response {
  const headers = getQuizMockCorsHeaders(request, configuredOrigins);
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers });
}

export function quizMockPreflightResponse(request: Request, configuredOrigins: string[] = []): Response {
  return new Response(null, { status: 204, headers: getQuizMockCorsHeaders(request, configuredOrigins) });
}
