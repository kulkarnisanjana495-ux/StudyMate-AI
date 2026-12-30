import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function userClient(request: Request): Promise<{ client: SupabaseClient; userId: string }> {
  const authorization = request.headers.get('authorization') || '';
  const match = authorization.match(/^Bearer\s+([\w.-]+)$/i);
  if (!match) throw new ApiError(401, 'Sign in to continue.');

  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new ApiError(503, 'The server Supabase configuration is missing.');

  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
  });
  const { data, error } = await client.auth.getUser(match[1]);
  if (error || !data.user) throw new ApiError(401, 'Your session is invalid or expired. Sign in again.');
  return { client, userId: data.user.id };
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) return json({ error: error.message }, error.status);
  return json({ error: 'The request could not be completed. Please retry.' }, 500);
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid');
    return body as Record<string, unknown>;
  } catch {
    throw new ApiError(400, 'Send a valid JSON request.');
  }
}
