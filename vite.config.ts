import {providerSetting} from './server/pdfLearning/providers';
import {pdfLearningApiPlugin} from './vitePdfApiPlugin.ts';
import {aptitudeApiPlugin} from './viteAptitudeApiPlugin.ts';
import {quizMockDev} from './quizMockDev.ts';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

function resolveBuildPublicAppUrl(env: Record<string, string>): string {
  const candidates = [
    env.VITE_PUBLIC_APP_URL,
    env.VITE_APP_URL,
    env.APP_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_URL,
  ];
  for (const candidate of candidates) {
    const trimmed = (candidate || '').trim();
    if (!trimmed || trimmed === 'MY_APP_URL') continue;
    if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, '');
    return `https://${trimmed.replace(/\/+$/, '')}`;
  }
  return '';
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Make server-only API variables available to the local middleware without
  // defining them in the browser bundle. Vercel supplies its variables directly.
  for (const name of ['NVIDIA_API','GROQ_JSON_MODE', ...Object.keys(env).filter(providerSetting), 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    if (!process.env[name] && env[name]) process.env[name] = env[name];
  }
  const resolvedPublicAppUrl = resolveBuildPublicAppUrl(env);

  return {
    plugins: [
      react(), tailwindcss(), pdfLearningApiPlugin(), aptitudeApiPlugin(),
      mode === 'development' && env.VITE_SUPABASE_URL === 'https://zsbtxwiumftuknheynrh.supabase.co'
        && env.QUIZ_MOCK_LOCAL_DEV !== 'false' && quizMockDev(env.VITE_SUPABASE_URL),
    ],
    define: resolvedPublicAppUrl && !env.VITE_APP_URL && !env.VITE_PUBLIC_APP_URL
      ? {'import.meta.env.VITE_APP_URL': JSON.stringify(resolvedPublicAppUrl)}
      : undefined,
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
