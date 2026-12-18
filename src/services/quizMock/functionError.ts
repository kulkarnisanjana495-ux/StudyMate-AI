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
