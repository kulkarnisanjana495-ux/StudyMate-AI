export interface GeminiAnswerPayload {
  supported: boolean;
  answer: string;
}

export type GeminiResponseFailureReason = 'empty_response' | 'malformed_json' | 'unexpected_shape';

export class InvalidGeminiResponseError extends Error {
  constructor(public readonly reason: GeminiResponseFailureReason) {
    super(`Gemini returned ${reason.replaceAll('_', ' ')}.`);
    this.name = 'InvalidGeminiResponseError';
  }
}

/** Parse and validate the model's JSON text without trying to repair invalid output. */
export function parseGeminiAnswer(responseText: string | undefined): GeminiAnswerPayload {
  if (!responseText?.trim()) throw new InvalidGeminiResponseError('empty_response');

  let decoded: unknown;
  try {
    decoded = JSON.parse(responseText);
  } catch {
    throw new InvalidGeminiResponseError('malformed_json');
  }

  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new InvalidGeminiResponseError('unexpected_shape');
  }

  const value = decoded as Record<string, unknown>;
  if (
    Object.keys(value).length !== 2
    || typeof value.supported !== 'boolean'
    || typeof value.answer !== 'string'
    || !value.answer.trim()
  ) {
    throw new InvalidGeminiResponseError('unexpected_shape');
  }

  return { supported: value.supported, answer: value.answer.trim() };
}
