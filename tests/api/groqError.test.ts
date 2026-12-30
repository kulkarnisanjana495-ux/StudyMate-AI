import { describe, expect, it } from 'vitest';
import { formatGroqError, readGroqError } from '../../server/groqError';

describe('Groq request error parsing', () => {
  it('extracts and sanitizes Groq HTTP 400 message, type, parameter and code', async () => {
    const response = new Response(JSON.stringify({ error: { message: 'Unsupported value for response_format', type: 'invalid_request_error', param: 'response_format', code: 'unsupported_value' } }), { status: 400 });
    const details = await readGroqError(response);
    expect(details).toEqual({ message: 'Unsupported value for response_format', type: 'invalid_request_error', param: 'response_format', code: 'unsupported_value' });
    expect(formatGroqError(details, 400)).toContain('parameter response_format');
  });

  it('handles a non-JSON Groq error response', async () => {
    expect(await readGroqError(new Response('bad gateway', { status: 400 }))).toMatchObject({ message: 'Groq request failed with HTTP 400.' });
  });
});
