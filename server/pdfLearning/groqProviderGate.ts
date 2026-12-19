export class GroqProviderGate {
  private cooldownUntil = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly now: () => number = Date.now) {}

  remainingCooldownMs(): number {
    return Math.max(0, this.cooldownUntil - this.now());
  }

  async request<T extends { status: number }>(
    operation: (onResponse: (response: T) => void) => Promise<T>,
    cooldownDuration: (response: T) => number,
  ): Promise<T | null> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>((resolve) => { release = resolve; });
    await previous;

    try {
      if (this.remainingCooldownMs() > 0) return null;
      const recordRateLimit = (response: T) => {
        if (response.status !== 429) return;
        this.cooldownUntil = this.now() + cooldownDuration(response);
      };
      const response = await operation(recordRateLimit);
      recordRateLimit(response);
      return response;
    } finally {
      release();
    }
  }
}

export const groqProviderGate = new GroqProviderGate();

type GroqRateLimitType = 'tokens' | 'requests' | 'unknown';

function resetDurationMs(value: string): number | null {
  const normalized = value.trim().replace(/\s+/g, '');
  const parts = Array.from(normalized.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/gi));
  if (!parts.length || parts.map((part) => part[0]).join('').toLowerCase() !== normalized.toLowerCase()) return null;
  return Math.ceil(parts.reduce((total, part) => {
    const amount = Number(part[1]);
    const unit = part[2].toLowerCase();
    return total + amount * (unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000);
  }, 0));
}

export function groqCooldownDurationMs(
  response: Pick<Response, 'headers'>,
  now = Date.now(),
  rateLimitType: GroqRateLimitType = 'unknown',
): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs) && /[a-z]{3},/i.test(retryAfter)) return Math.max(0, dateMs - now);
  }

  const tokenReset = response.headers.get('x-ratelimit-reset-tokens');
  const requestReset = response.headers.get('x-ratelimit-reset-requests');
  const generalReset = response.headers.get('x-ratelimit-reset');
  const preferredResets = rateLimitType === 'tokens'
    ? [tokenReset, generalReset, requestReset]
    : rateLimitType === 'requests'
      ? [requestReset, generalReset, tokenReset]
      : [generalReset, requestReset, tokenReset];
  if (rateLimitType === 'unknown') {
    const resetDurations = [generalReset, requestReset, tokenReset]
      .filter((value): value is string => Boolean(value))
      .map((value) => resetDurationMs(value))
      .filter((duration): duration is number => duration !== null);
    if (resetDurations.length) return Math.max(...resetDurations);
  } else {
    for (const value of preferredResets) {
      if (!value) continue;
      const duration = resetDurationMs(value);
      if (duration !== null) return duration;
    }
  }
  const resetValues = [generalReset, requestReset, tokenReset].filter((value): value is string => Boolean(value));
  for (const value of resetValues) {
    const dateMs = Date.parse(value);
    if (Number.isFinite(dateMs) && /[a-z]{3},/i.test(value)) return Math.max(0, dateMs - now);
  }
  return 30_000;
}

export const GROQ_TEMPORARILY_UNAVAILABLE_MESSAGE =
  'AI answer generation is temporarily unavailable. Your question has not been lost. Please try again shortly.';
