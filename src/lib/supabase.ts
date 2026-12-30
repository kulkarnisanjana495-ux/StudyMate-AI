import { createClient } from '@supabase/supabase-js';

const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : (typeof process !== 'undefined' ? process.env : {});
const configuredSupabaseUrl = (env as Record<string, string | undefined>).VITE_SUPABASE_URL?.trim();
const configuredAnonKey = (env as Record<string, string | undefined>).VITE_SUPABASE_ANON_KEY?.trim();

export const SUPABASE_URL: string =
  configuredSupabaseUrl || 'https://zsbtxwiumftuknheynrh.supabase.co';

export const SUPABASE_ANON_KEY: string =
  configuredAnonKey || 'missing-supabase-anon-key';

// Single browser Supabase client instance across the application lifecycle
export const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  {
    global: {
      // Only planner writes need the student's IANA zone for the server-side date guard.
      fetch(input,init){
        const target = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (import.meta.env?.DEV && import.meta.env.QUIZ_MOCK_LOOPBACK && typeof window !== 'undefined'
          && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
          && target === SUPABASE_URL + '/functions/v1/quiz-mock' && method === 'POST') {
          return fetch('/functions/v1/quiz-mock', { ...init, credentials: 'omit', redirect: 'error' });
        }
        const path = new URL(target, SUPABASE_URL).pathname;
        if(target.startsWith(SUPABASE_URL + '/') && ['POST','PATCH','PUT'].includes(method) &&
          /\/rest\/v1\/(exam_timetable_exams|exam_study_plans|exam_study_tasks|study_reminder_preferences)$/.test(path)){
          const headers=new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
          headers.append('Prefer','timezone='+Intl.DateTimeFormat().resolvedOptions().timeZone);
          return fetch(input,{...init,headers});
        }
        return fetch(input,init);
      }
    },
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  }
);

export function isSupabaseConfigured(): boolean {
  return Boolean(configuredAnonKey && !configuredAnonKey.toLowerCase().includes('placeholder'));
}

export function subscribeToConfigChanges(_listener: (configured: boolean) => void): () => void {
  return () => {};
}
