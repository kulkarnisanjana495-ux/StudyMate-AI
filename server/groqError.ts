export type GroqErrorDetails = { message: string; type?: string; param?: string; code?: string };

export async function readGroqError(response: Response): Promise<GroqErrorDetails> {
  let payload: any = {};
  try { payload = await response.json(); } catch { /* non-JSON provider response */ }
  const error = payload?.error ?? payload;
  const message = typeof error?.message === 'string' ? error.message : `Groq request failed with HTTP ${response.status}.`;
  return {
    message: message.replace(/[\r\n\t]+/g, ' ').slice(0, 400),
    ...(typeof error?.type === 'string' ? { type: error.type.slice(0, 100) } : {}),
    ...(typeof error?.param === 'string' ? { param: error.param.slice(0, 100) } : {}),
    ...(typeof error?.code === 'string' ? { code: error.code.slice(0, 100) } : {}),
  };
}

export function formatGroqError(details: GroqErrorDetails, status: number): string {
  const location = [details.param && `parameter ${details.param}`, details.code && `code ${details.code}`].filter(Boolean).join(', ');
  return `${details.message}${location ? ` (${location})` : ''} (HTTP ${status}).`;
}
