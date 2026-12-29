import { createClient } from '@supabase/supabase-js';

const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : (typeof process !== 'undefined' ? process.env : {});

export const SUPABASE_URL: string =
  (env as Record<string, string | undefined>).VITE_SUPABASE_URL || 'https://zsbtxwiumftuknheynrh.supabase.co';

export const SUPABASE_ANON_KEY: string =
  (env as Record<string, string | undefined>).VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.placeholder';

// Single browser Supabase client instance across the application lifecycle
export const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  {
    // Keep the SDK's token refresh and headers. Vite registers this route only
    // in the development server for this project, never in a production build.
    ...(import.meta.env?.DEV && import.meta.env.QUIZ_MOCK_LOOPBACK && typeof window !== 'undefined'
      && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
      ? { global: { fetch: ((input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url === SUPABASE_URL + '/functions/v1/quiz-mock' && init?.method === 'POST') {
            return fetch('/functions/v1/quiz-mock', { ...init, credentials: 'omit', redirect: 'error' });
          }
          return fetch(input, init);
        }) as typeof fetch } } : {}),
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  }
);

export function isSupabaseConfigured(): boolean {
  return true;
}

export function subscribeToConfigChanges(_listener: (configured: boolean) => void): () => void {
  return () => {};
}
