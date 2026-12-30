import { edgeMetrics, remainingBudget } from './startTiming.ts';
import { ApiError } from '../pdfLearning/auth.ts';

// Edge secrets are scoped to Supabase. Forward only a validated start request,
// never a prompt, an answer key, a provider credential or a caller-selected host.
export async function startOnEdge(request: Request, input: Record<string, unknown>): Promise<unknown> {
  const base = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const apikey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  const authorization = request.headers.get('authorization');
  if (!authorization) throw new ApiError(401, 'Sign in again to continue.');
  if (!base || !apikey) throw new ApiError(503, 'Missing Supabase configuration.');
  const url = new URL('/functions/v1/aptitude-generate', base);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new ApiError(503, 'Invalid Supabase configuration.');
  }
  const budget=Math.min(32_000,remainingBudget());
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(Math.max(1,budget+8_000)),
    headers: { authorization, apikey, 'x-aptitude-budget-ms':String(budget), 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (response.status === 404) return undefined;
  if (response.status === 401) throw new ApiError(401, 'Sign in again to continue.');
  if (!response.ok) throw new ApiError(response.status === 429 ? 429 : 503,
    'The question service could not complete this set. Please retry.');
  edgeMetrics(response);
  return response.json();
}
