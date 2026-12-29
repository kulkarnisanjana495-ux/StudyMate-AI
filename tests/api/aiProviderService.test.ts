import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiProviderError, callAiWithFailover } from '../../server/aiProviderService';

const env = { NVIDIA_API_KEY: 'nvidia-secret', NVIDIA_MODEL: 'nvidia/model', GROQ_API_KEY: 'groq-secret', GROQ_STUDY_PLAN_MODEL: 'groq/model' };
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 10 } }), { status: 200 });

afterEach(() => vi.restoreAllMocks());

describe('shared AI provider failover', () => {
  it('uses NVIDIA first and adapts the request without exposing credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok('{"ok":true}'));
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const result = await callAiWithFailover({ env, operation: 'study-plan', request: { max_completion_tokens: 100, response_format: { type: 'json_schema', json_schema: { schema: {} } }, messages: [{ role: 'user', content: 'test' }] }, validate: JSON.parse, fetchImpl: fetchMock });
    const [url, init] = fetchMock.mock.calls[0];
    const payload = JSON.parse(String(init?.body));
    expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer nvidia-secret' });
    expect(payload).toMatchObject({ model: 'nvidia/model', max_tokens: 100, response_format: { type: 'json_object' }, chat_template_kwargs: { enable_thinking: false } });
    expect(payload.max_completion_tokens).toBeUndefined();
    expect(result.provider).toBe('nvidia');
    expect(JSON.stringify(info.mock.calls)).not.toContain('nvidia-secret');
  });

  it('falls back to Groq immediately after NVIDIA rate limiting', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '17' } })).mockResolvedValueOnce(ok('{"tasks":[]}'));
    const result = await callAiWithFailover({ env, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.groq.com/openai/v1/chat/completions');
  });

  it('falls back to Groq after an NVIDIA timeout using a fresh, independent signal', async () => {
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn().mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })).mockImplementationOnce((_url, init) => {
      signals.push(init.signal as AbortSignal);
      return Promise.resolve(ok('{"ok":true}'));
    });
    const result = await callAiWithFailover({ env, operation: 'study-plan', timeoutMs: 5, request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
  });

  it('returns timeout failure only after both independent provider timeouts', async () => {
    const fetchMock = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init.signal as AbortSignal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(callAiWithFailover({ env, operation: 'study-plan', timeoutMs: 5, request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock })).rejects.toMatchObject({ kind: 'timeout' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to Groq after a network connection failure', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(ok('{"ok":true}'));
    const result = await callAiWithFailover({ env, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops immediately on intentional caller cancellation instead of calling Groq', async () => {
    const caller = new AbortController();
    const fetchMock = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init.signal as AbortSignal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const pending = callAiWithFailover({ env, operation: 'study-plan', signal: caller.signal, request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    caller.abort(new DOMException('User cancelled', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back when the primary provider returns invalid generated output', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ok('{"tasks":[]}')).mockResolvedValueOnce(ok('{"tasks":[{"examId":"e1"}]}'));
    const result = await callAiWithFailover({ env, operation: 'study-plan', request: { messages: [] }, validate: (raw) => { const value = JSON.parse(raw); if (!value.tasks?.length) throw new Error('Missing eligible subject: examId=e1'); return value; }, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back when the primary provider returns malformed JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ok('not-json')).mockResolvedValueOnce(ok('{"ok":true}'));
    const result = await callAiWithFailover({ env, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports an accurate combined rate-limit state and Retry-After', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '15' } })).mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '21' } }));
    await expect(callAiWithFailover({ env, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 21 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses the configured provider order and the only configured provider', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok('{"ok":1}'));
    const result = await callAiWithFailover({ env: { ...env, AI_PROVIDER_ORDER: 'groq,nvidia' }, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock });
    expect(result.provider).toBe('groq');
    const onlyGroq = await callAiWithFailover({ env: { GROQ_API_KEY: env.GROQ_API_KEY, GROQ_STUDY_PLAN_MODEL: env.GROQ_STUDY_PLAN_MODEL }, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: vi.fn().mockResolvedValue(ok('{}')) });
    expect(onlyGroq.provider).toBe('groq');
  });

  it('reports missing provider configuration without making a request', async () => {
    const fetchMock = vi.fn();
    await expect(callAiWithFailover({ env: {}, operation: 'study-plan', request: { messages: [] }, validate: JSON.parse, fetchImpl: fetchMock })).rejects.toBeInstanceOf(AiProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
