import {providerSetting} from './server/pdfLearning/providers';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {pdfLearningApiPlugin} from './vitePdfApiPlugin.ts';
import {aptitudeApiPlugin} from './viteAptitudeApiPlugin.ts';

export default defineConfig(({mode}) => {
  // Make server-only API variables available to the local middleware without
  // defining them in the browser bundle. Vercel supplies its variables directly.
  const localEnv = loadEnv(mode, process.cwd(), '');
  for (const name of ['NVIDIA_API','GROQ_JSON_MODE', ...Object.keys(localEnv).filter(providerSetting), 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    if (!process.env[name] && localEnv[name]) process.env[name] = localEnv[name];
  }
  return {
    plugins: [react(), tailwindcss(), pdfLearningApiPlugin(), aptitudeApiPlugin()],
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
