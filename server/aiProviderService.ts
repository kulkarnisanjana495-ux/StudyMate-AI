import { firstGroqKey, firstNvidiaKey, firstNonEmpty } from './serverEnv.ts';

export type AiProvider = 'nvidia' | 'groq';
export type AiOperation = 'study-plan' | 'timetable-extraction';
export interface AiChatRequest { model?: string; messages: Array<{ role: string; content: string }>; [key: string]: unknown }
export interface AiProviderResult<T> { value: T; provider: AiProvider; model: string; usage?: unknown; status: number }
export type AiProviderErrorKind = 'unconfigured' | 'rate_limited' | 'invalid_response' | 'provider_error' | 'timeout' | 'network' | 'cancelled';
export class AiProviderError extends Error {
  constructor(message: string, readonly kind: AiProviderErrorKind, readonly failures: Array<{ provider: AiProvider; status?: number; kind: AiProviderErrorKind; message: string }> = [], readonly retryAfterSeconds?: number) { super(message); this.name = 'AiProviderError'; }
}

type Options<T> = {
  env: Record<string, string | undefined>;
  request: AiChatRequest;
  operation: AiOperation;
  validate: (content: string) => T;
  preferredProvider?: AiProvider;
  timeoutMs?: number;
  overallTimeoutMs?: number;
  signal?: AbortSignal;
  requestId?: string;
  generationId?: string;
  generationAttempt?: number;
  fetchImpl?: typeof fetch;
};

const OPERATION_TIMEOUT_DEFAULTS: Record<AiOperation, Record<AiProvider, number>> = {
  'study-plan': { nvidia: 25_000, groq: 25_000 },
  'timetable-extraction': { nvidia: 20_000, groq: 20_000 },
};

function operationTimeoutMs(env: Record<string, string | undefined>, operation: AiOperation, provider: AiProvider, override?: number): number {
  if (override !== undefined) return override;
  const key = `AI_${operation.toUpperCase().replaceAll('-', '_')}_${provider.toUpperCase()}_TIMEOUT_MS`;
  const configured = Number(env[key]);
  return Number.isFinite(configured) && configured >= 1000 && configured <= 25_000
    ? configured : OPERATION_TIMEOUT_DEFAULTS[operation][provider];
}

function makeRequestId(): string {
  return globalThis.crypto?.randomUUID?.() || `ai-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function configuredProviders(env: Record<string, string | undefined>, operation: AiOperation, preferred?: AiProvider): Array<{ provider: AiProvider; key: string; model: string }> {
  const groqKey = firstGroqKey(env);
  const nvidiaKey = firstNvidiaKey(env);
  const nvidiaModel = firstNonEmpty(env.NVIDIA_MODEL);
  const groqModel = firstNonEmpty(operation === 'timetable-extraction' ? env.GROQ_REFINEMENT_MODEL : undefined, env.GROQ_STUDY_PLAN_MODEL);
  const byName = {
    nvidia: nvidiaKey && nvidiaModel ? { provider: 'nvidia' as const, key: nvidiaKey, model: nvidiaModel } : undefined,
    groq: groqKey && groqModel ? { provider: 'groq' as const, key: groqKey, model: groqModel } : undefined,
  };
  const configuredOrder = (env.AI_PROVIDER_ORDER || 'nvidia,groq').split(',').map((item) => item.trim().toLowerCase()).filter((item): item is AiProvider => item === 'nvidia' || item === 'groq');
  const order = preferred ? [preferred, ...configuredOrder.filter((provider) => provider !== preferred)] : configuredOrder;
  return [...new Set(order)].map((provider) => byName[provider]).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
}

function parseProviderError(value: unknown): { message: string; type?: string; param?: string; code?: string } {
  if (!value || typeof value !== 'object') return { message: '' };
  const object = value as { error?: unknown; message?: unknown };
  const nested = object.error && typeof object.error === 'object' ? object.error as Record<string, unknown> : undefined;
  const message = typeof object.error === 'string' ? object.error : typeof nested?.message === 'string' ? nested.message : typeof object.message === 'string' ? object.message : '';
  return { message, type: typeof nested?.type === 'string' ? nested.type : undefined, param: typeof nested?.param === 'string' ? nested.param : undefined, code: typeof nested?.code === 'string' ? nested.code : undefined };
}

function providerRequest(provider: AiProvider, model: string, request: AiChatRequest): Record<string, unknown> {
  const { json_schema: _schema, ...otherFormat } = (request.response_format || {}) as Record<string, unknown>;
  const shared = { ...request, model };
  if (provider === 'groq') return shared;
  const nvidiaRequest = { ...shared } as Record<string, unknown>;
  if ('max_completion_tokens' in nvidiaRequest) {
    nvidiaRequest.max_tokens = nvidiaRequest.max_completion_tokens;
    delete nvidiaRequest.max_completion_tokens;
  }
  if (request.response_format && (request.response_format as { type?: string }).type === 'json_schema') {
    nvidiaRequest.response_format = { type: 'json_object' };
  } else if (Object.keys(otherFormat).length) {
    nvidiaRequest.response_format = { ...otherFormat };
  }
  nvidiaRequest.chat_template_kwargs = { enable_thinking: false };
  return nvidiaRequest;
}

function kindForStatus(status: number): AiProviderErrorKind {
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_error';
  if (status === 408) return 'timeout';
  return 'provider_error';
}

export async function callAiWithFailover<T>(options: Options<T>): Promise<AiProviderResult<T>> {
  const providers = configuredProviders(options.env, options.operation, options.preferredProvider);
  if (!providers.length) throw new AiProviderError('No configured AI provider is available. Configure NVIDIA_API_KEY and NVIDIA_MODEL, or a Groq API key and GROQ_STUDY_PLAN_MODEL.', 'unconfigured');
  const failures: AiProviderError['failures'] = [];
  let longestRetryAfter = 0;
  const overallDeadline = options.overallTimeoutMs !== undefined
    ? Date.now() + Math.max(1, Math.min(55_000, options.overallTimeoutMs))
    : Number.POSITIVE_INFINITY;
  const fetcher = options.fetchImpl || fetch;
  for (const entry of providers) {
    const startedAt = Date.now();
    const requestStartedAt = new Date(startedAt).toISOString();
    const requestId = options.requestId || makeRequestId();
    const endpoint = entry.provider === 'nvidia' ? 'https://integrate.api.nvidia.com/v1/chat/completions' : 'https://api.groq.com/openai/v1/chat/completions';
    if (options.signal?.aborted) {
      failures.push({ provider: entry.provider, kind: 'cancelled', message: 'Study-plan generation was cancelled.' });
      throw new AiProviderError('Study-plan generation was cancelled.', 'cancelled', failures);
    }
    const remainingOverallMs = overallDeadline - Date.now();
    if (remainingOverallMs <= 0) {
      failures.push({ provider: entry.provider, kind: 'timeout', message: 'The overall provider request budget expired before this provider could be called.' });
      break;
    }
    const timeoutMs = Math.max(1, Math.min(operationTimeoutMs(options.env, options.operation, entry.provider, options.timeoutMs), remainingOverallMs));
    const controller = new AbortController();
    let timedOut = false;
    const abortFromCaller = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException(`${entry.provider} request timed out`, 'TimeoutError'));
    }, timeoutMs);
    if (entry.provider === 'groq' && failures.length > 0) {
      console.info('[ai-provider]', { requestId, generationId: options.generationId, stage: 'GROQ_FALLBACK', failedProvider: failures.at(-1)?.provider, operation: options.operation });
    }
    console.info('[ai-provider]', { requestId, generationId: options.generationId, generationAttempt: options.generationAttempt, stage: `${entry.provider.toUpperCase()}_REQUEST`, operation: options.operation, provider: entry.provider, requestStartedAt, timeoutMs });
    try {
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${entry.key}` },
        body: JSON.stringify(providerRequest(entry.provider, entry.model, options.request)),
        signal: controller.signal,
      });
      const responseReceivedAt = new Date().toISOString();
      if (!response.ok) {
        let details: ReturnType<typeof parseProviderError> = { message: '' };
        try { details = parseProviderError(await response.json()); } catch (error) {
          if (timedOut || options.signal?.aborted) throw error;
          /* response body may not be JSON */
        }
        const kind = kindForStatus(response.status);
        const retryAfter = Number(response.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > longestRetryAfter) longestRetryAfter = retryAfter;
        const detailText = [details.message, details.param ? `parameter ${details.param}` : '', details.code ? `code ${details.code}` : ''].filter(Boolean).join('; ');
        const message = detailText ? `${entry.provider} returned HTTP ${response.status}: ${detailText.slice(0, 280)}` : `${entry.provider} returned HTTP ${response.status}.`;
        failures.push({ provider: entry.provider, status: response.status, kind, message });
        console.error('[ai-provider]', { requestId, generationId: options.generationId, stage: entry.provider === 'nvidia' ? 'NVIDIA_RESPONSE' : 'GROQ_RESPONSE', provider: entry.provider, operation: options.operation, responseReceivedAt, status: response.status, timeoutMs, durationMs: Date.now() - startedAt, fallbackActivated: failures.length > 1, type: details.type, param: details.param, code: details.code });
        continue;
      }
      let payload: { choices?: Array<{ message?: { content?: unknown } }>; usage?: unknown };
      try { payload = await response.json() as typeof payload; }
      catch (error) {
        if (timedOut || options.signal?.aborted) throw error;
        failures.push({ provider: entry.provider, status: response.status, kind: 'invalid_response', message: `${entry.provider} returned malformed JSON.` });
        console.warn('[ai-provider]', { requestId, generationId: options.generationId, stage: 'MALFORMED_PROVIDER_RESPONSE', provider: entry.provider, operation: options.operation, status: response.status });
        continue;
      }
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        failures.push({ provider: entry.provider, status: response.status, kind: 'invalid_response', message: `${entry.provider} returned no message content.` });
        continue;
      }
      try {
        const value = options.validate(content);
        console.info('[ai-provider]', { requestId, generationId: options.generationId, stage: 'FINAL_VALIDATION', provider: entry.provider, operation: options.operation, responseReceivedAt, status: response.status, durationMs: Date.now() - startedAt, fallbackActivated: failures.length > 0, validationPassed: true, usage: payload.usage });
        return { value, provider: entry.provider, model: entry.model, usage: payload.usage, status: response.status };
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 300) : 'Provider output failed validation.';
        failures.push({ provider: entry.provider, status: response.status, kind: 'invalid_response', message });
        console.warn('[ai-provider]', { requestId, generationId: options.generationId, stage: 'PROVIDER_VALIDATION_FAILED', provider: entry.provider, operation: options.operation, status: response.status });
      }
    } catch (error) {
      if (options.signal?.aborted) {
        failures.push({ provider: entry.provider, kind: 'cancelled', message: 'Study-plan generation was cancelled.' });
        console.info('[ai-provider]', { requestId, generationId: options.generationId, stage: 'CANCELLED', provider: entry.provider, operation: options.operation });
        throw new AiProviderError('Study-plan generation was cancelled.', 'cancelled', failures);
      }
      const isTimeout = timedOut || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
      const kind = isTimeout ? 'timeout' : 'network';
      const message = `${entry.provider} request ${isTimeout ? 'timed out' : 'failed due to a network error'}.`;
      failures.push({ provider: entry.provider, kind, message });
      console.error('[ai-provider]', { requestId, generationId: options.generationId, stage: isTimeout ? `${entry.provider.toUpperCase()}_TIMEOUT` : `${entry.provider.toUpperCase()}_NETWORK_ERROR`, provider: entry.provider, operation: options.operation, requestStartedAt, timeoutMs, aborted: controller.signal.aborted, durationMs: Date.now() - startedAt, fallbackActivated: failures.length > 1 });
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener('abort', abortFromCaller);
    }
  }
  const allLimited = failures.length > 0 && failures.every((failure) => failure.kind === 'rate_limited');
  const summary = failures.map(({ message }) => message).join(' ');
  throw new AiProviderError(allLimited ? `All configured AI providers are rate limited. ${summary}` : `No configured AI provider returned a valid response. ${summary}`, allLimited ? 'rate_limited' : failures.some((failure) => failure.kind === 'invalid_response') ? 'invalid_response' : failures.at(-1)?.kind || 'provider_error', failures, longestRetryAfter || undefined);
}
