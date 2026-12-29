type ResponseContext = {
  clone: () => ResponseContext;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  status?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isResponseContext(value: unknown): value is ResponseContext {
  if (!isRecord(value)) return false;
  return typeof value.clone === 'function'
    && typeof value.json === 'function'
    && typeof value.text === 'function';
}

export async function readFunctionErrorBody(error: unknown): Promise<Record<string, unknown> | null> {
  if (!isRecord(error) || !isResponseContext(error.context)) return null;
  const response = error.context;
  try {
    const body = await response.clone().text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = { error_detail: body.slice(0, 500) };
    }
    return isRecord(parsed)
      ? { ...parsed, http_status: response.status }
      : { error_detail: String(parsed).slice(0, 500), http_status: response.status };
  } catch (readError) {
    return {
      error_detail: readError instanceof Error ? readError.message : 'The function error response could not be read.',
      http_status: response.status,
    };
  }
}

export async function quizMockFailure(action: string, error: unknown, data?: unknown) {
  const body = await readFunctionErrorBody(error) || (isRecord(data) ? data : {});
  const name = isRecord(error) ? error.name : undefined;
  const context = isRecord(error) ? error.context : null;
  const status = typeof body.http_status === 'number' ? body.http_status : null;
  const headers = context instanceof Response ? context.headers : null;
  const id = headers?.get('x-request-id') || headers?.get('sb-request-id') || body.request_id;
  const requestId = typeof id === 'string' && /^[a-f0-9-]{32,40}$/i.test(id) ? id : null;
  const category = name === 'FunctionsFetchError' ? 'network_or_cors'
    : name === 'FunctionsRelayError' ? 'relay'
    : body.code === 'BOOT_ERROR' ? 'initialization'
    : body.error_category === 'development_origin' ? 'development_origin'
    : body.error_category === 'upstream_network' ? 'upstream_network'
    : status === 400 ? ('received_action' in body ? 'unsupported_action' : 'invalid_payload')
    : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden'
    : status === 404 ? (body.code === 'NOT_FOUND' ? 'function_not_found' : 'not_found')
    : body.error_category === 'provider_timeout' ? 'provider_timeout'
    : status === 429 ? 'rate_limited' : status === 504 ? 'timeout'
    : body.error_category === 'database' ? 'database'
    : status === 502 ? (action === 'generate' && body.error_category ? 'provider' : 'bad_gateway')
    : status && status >= 500 ? 'server' : 'http';
  const messages: Record<string,string> = {
    network_or_cors: 'The browser could not reach Quiz & Mock Test. Check the connection and whether this site is allowed by the quiz service.',
    development_origin: 'Open the quiz from the same local development server.',
    upstream_network: 'The development server could not reach the quiz service.',
    unsupported_action: 'This version of the quiz service does not support the requested action.',
    relay: 'The Supabase gateway could not forward the quiz request.',
    unauthorized: 'Your session is invalid or expired. Sign in again.',
    forbidden: 'You do not have permission for this quiz operation.',
    function_not_found: 'The quiz service is missing from this deployment.',
    initialization: 'The quiz service could not start.',
    rate_limited: 'Too many requests. Please wait before trying again.',
    timeout: 'The quiz service timed out. Check your history before retrying.',
    provider_timeout: 'Question generation timed out. Your existing quizzes are still available.',
    provider: 'Question generation is temporarily unavailable. Please try again later.',
    bad_gateway: 'The quiz service received an invalid upstream response.',
    database: 'Quiz history could not be read from the database.',
  };
  // Never display raw relay bodies, provider messages, database details or request payloads.
  const known = typeof body.error === 'string' && /^[A-Za-z ,&.;'-]{1,180}$/.test(body.error)
    && /^(?:Check the quiz |This (?:quiz|mock|security)|Time expired\.|Select a valid |That question |Could not generate enough |Your (?:answer|response) could not |Quiz history could not )/.test(body.error);
  const message = messages[category] || (known ? String(body.error) : 'The quiz request could not be completed. Please retry.');
  const details = [action, status && 'HTTP '+status, category, requestId && 'Request ID '+requestId].filter(Boolean);
  const stage = ['network_or_cors','development_origin','upstream_network','relay','bad_gateway','timeout'].includes(category) ? 'transport'
    : ['unauthorized','forbidden'].includes(category) ? 'authorization'
    : ['initialization','function_not_found'].includes(category) ? 'deployment'
    : category.startsWith('provider') ? 'generation' : category === 'database' ? 'storage' : 'request';
  return { stage, message: message+' ('+details.join(', ')+')', diagnostic: { action, status, category, requestId } };
}
