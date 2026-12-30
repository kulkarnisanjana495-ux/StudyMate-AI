import {providerSetting} from './server/pdfLearning/providers.ts';
import {pdfLearningApiPlugin} from './vitePdfApiPlugin.ts';
import {aptitudeApiPlugin} from './viteAptitudeApiPlugin.ts';
import {quizMockDev} from './quizMockDev.ts';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv, type ViteDevServer } from 'vite';

import { handleExamTimetableRequest } from './src/services/ai/examTimetableService.js';
import { handleExamTimetableDeletionRequest } from './src/services/ai/examTimetableDeletionService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Always load environment files from the folder containing vite.config.ts.
const projectRoot = __dirname;

const getRuntimeEnv = (mode: string, viteEnv: Record<string, string>) => {
  const fileEnv = loadEnv(mode, projectRoot, '');
  const merged = {
    ...fileEnv,
    ...viteEnv,
    ...process.env,
  } as Record<string, string>;
  // Empty shell variables should not mask a usable value from an env file.
  for (const key of ['GROQ_API_KEY_02', 'GROQ_API_KEY', 'GROQ_STUDY_PLAN_MODEL']) {
    if (!merged[key]?.trim()) merged[key] = [process.env[key], viteEnv[key], fileEnv[key]].find((v) => v?.trim()) || '';
  }
  return merged;
};

const localTimetableApi = (env: Record<string, string>) => ({
  name: 'local-exam-timetable-api',

  configureServer(server: ViteDevServer) {
    server.middlewares.use('/api/learning', async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const { default: handle } = await server.ssrLoadModule('/api/learning.js');
        await handle({ method: req.method, headers: req.headers, body }, {
          status(code: number) {
            res.statusCode = code;
            return { json(payload: unknown) {
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(payload));
            }};
          },
        });
      } catch (error) {
        res.statusCode = error instanceof SyntaxError ? 400 : 500;
        res.end(JSON.stringify({ error: 'Learning request failed' }));
      }
    });

    // Load environment variables again when the development server starts.
    const runtimeEnv = getRuntimeEnv(server.config.mode, env);

    const groqKey =
      runtimeEnv.GROQ_API_KEY_02?.trim() ||
      runtimeEnv.GROQ_API_KEY?.trim();

    console.info('[local-api] Project root:', projectRoot);
    console.info('[local-api] Groq key configured:', Boolean(groqKey));

    // -------------------------------------------------------
    // DELETE EXAM TIMETABLE
    // -------------------------------------------------------
    server.middlewares.use('/api/exam-timetable-delete', (request, response) => {
      if (request.method !== 'DELETE') {
        response.statusCode = 405;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
        return;
      }

      const suppliedRequestId = String(request.headers['x-request-id'] || '');
      const requestId = /^[a-zA-Z0-9-]{1,100}$/.test(suppliedRequestId)
        ? suppliedRequestId
        : crypto.randomUUID();

      response.setHeader('X-Request-ID', requestId);

      const chunks: Uint8Array[] = [];

      request.on('data', (chunk: Uint8Array) => {
        chunks.push(chunk);
      });

      request.on('end', async () => {
        try {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const body = rawBody ? JSON.parse(rawBody) : {};

          const result = await handleExamTimetableDeletionRequest({
            body,
            authorization: request.headers.authorization,
            env: runtimeEnv,
            requestId,
          });

          response.statusCode = result.status;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ ...result.body, requestId }));
        } catch (error) {
          console.error('[exam-timetable] Local Delete API failed', {
            requestId,
            name: error instanceof Error ? error.name : undefined,
            message: error instanceof Error ? error.message : String(error),
          });

          response.statusCode = 500;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            error: 'TIMETABLE_DELETE_FAILED',
            requestId,
          }));
        }
      });
    });

    // -------------------------------------------------------
    // REFINE TIMETABLE
    // -------------------------------------------------------
    server.middlewares.use('/api/refine-timetable', (_request, response) => {
      response.statusCode = 410;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ error: 'Timetable refinement has been retired.' }));
    });

    // -------------------------------------------------------
    // GENERATE STUDY PLAN
    // -------------------------------------------------------
    server.middlewares.use('/api/generate-study-plan', async (request, response) => {
      if (request.method !== 'POST') {
        response.statusCode = 405;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }

      const requestController = new AbortController();
      const abortRequest = () => requestController.abort(new DOMException('Client cancelled request', 'AbortError'));
      const closeResponse = () => {
        if (!response.writableEnded) abortRequest();
      };
      request.once('aborted', abortRequest);
      response.once('close', closeResponse);
      try {
        const chunks: Buffer[] = [];

        for await (const chunk of request) {
          chunks.push(
            Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
          );
        }

        const rawBody = Buffer.concat(chunks).toString('utf8');
        const parsedBody = rawBody ? JSON.parse(rawBody) : {};

        const mod = await server.ssrLoadModule('/api/generate-study-plan.ts');

        const handler = mod.default as (
          req: {
            method?: string;
            body?: unknown;
            signal?: AbortSignal;
          },
          res: {
            status: (code: number) => {
              json: (payload: unknown) => void;
            };
          },
        ) => Promise<void> | void;

        let statusCode = 200;

        await handler(
          {
            method: request.method,
            body: parsedBody,
            signal: requestController.signal,
          },
          {
            status(code: number) {
              statusCode = code;

              return {
                json(payload: unknown) {
                  response.statusCode = statusCode;
                  response.setHeader('Content-Type', 'application/json');
                  response.end(JSON.stringify(payload));
                },
              };
            },
          },
        );
      } catch (error) {
        console.error('[generate-study-plan] Local API failed:', error);

        if (!response.headersSent) {
          response.statusCode = 500;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            error: error instanceof Error
              ? error.message
              : 'Study-plan generation request failed.',
          }));
        }
      } finally {
        request.off('aborted', abortRequest);
        response.off('close', closeResponse);
      }
    });

    // -------------------------------------------------------
    // ANALYZE EXAM TIMETABLE
    // -------------------------------------------------------
    server.middlewares.use('/api/exam-timetable', (request, response) => {
      if (request.method !== 'POST') {
        response.statusCode = 405;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
        return;
      }

      const requestId = String(
        request.headers['x-request-id'] || 'untracked',
      ).slice(0, 100);

      response.setHeader('X-Exam-Timetable-Handler', 'exam-timetable-v2');
      response.setHeader('X-Request-ID', requestId);

      const chunks: Uint8Array[] = [];
      let size = 0;
      let tooLarge = false;

      request.on('data', (chunk: Uint8Array) => {
        size += chunk.length;

        if (size > 3_000_000) {
          tooLarge = true;
          return;
        }

        if (!tooLarge) {
          chunks.push(chunk);
        }
      });

      request.on('end', async () => {
        if (tooLarge) {
          response.statusCode = 413;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            error: 'FILE_TOO_LARGE',
            requestId,
          }));
          return;
        }

        try {
          const contentType = String(
            request.headers['content-type'] || '',
          );

          const mimeType = String(
            request.headers['x-timetable-mime-type'] || '',
          );

          const action = String(
            request.headers['x-exam-timetable-action'] || 'analyze',
          );

          const documentId = String(
            request.headers['x-timetable-document-id'] || '',
          );

          const storageReference = {
            bucket: String(
              request.headers['x-timetable-storage-bucket'] || '',
            ),
            path: String(
              request.headers['x-timetable-storage-path'] || '',
            ),
          };

          const isLegacyWordDocument =
            mimeType === 'application/msword';

          if (
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId) ||
            storageReference.bucket !== 'exam-timetables' ||
            !storageReference.path
          ) {
            response.statusCode = 400;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({
              error: 'INVALID_ANALYSIS_REQUEST',
              requestId,
            }));
            return;
          }

          if (
            isLegacyWordDocument
              ? !contentType.toLowerCase().startsWith('application/json')
              : !contentType.toLowerCase().startsWith('text/plain')
          ) {
            response.statusCode = 415;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({
              error: 'INVALID_ANALYSIS_REQUEST',
              requestId,
            }));
            return;
          }

          const rawBody = Buffer.concat(chunks).toString('utf8');

          let body: Record<string, unknown>;

          if (isLegacyWordDocument) {
            try {
              const parsed: unknown = JSON.parse(rawBody);

              if (
                !parsed ||
                typeof parsed !== 'object' ||
                Array.isArray(parsed)
              ) {
                throw new Error('Invalid document reference.');
              }

              body = parsed as Record<string, unknown>;

              const reference = body.storageReference as
                | { bucket?: string; path?: string }
                | undefined;

              if (
                reference?.bucket !== storageReference.bucket ||
                reference?.path !== storageReference.path
              ) {
                throw new Error(
                  'The saved document reference did not match its request headers.',
                );
              }
            } catch {
              response.statusCode = 400;
              response.setHeader('Content-Type', 'application/json');
              response.end(JSON.stringify({
                error: 'INVALID_ANALYSIS_REQUEST',
                requestId,
              }));
              return;
            }
          } else {
            body = { extractedText: rawBody };
          }

          const result = await handleExamTimetableRequest({
            body: {
              ...body,
              action,
              mimeType,
              documentId,
              storageReference,
            },
            authorization: request.headers.authorization,
            env: runtimeEnv,
            isLocalDevelopment: true,
            requestId,
          });

          response.statusCode = result.status;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            ...result.body,
            requestId,
          }));
        } catch (error) {
          console.error('[exam-timetable] Local API failed', {
            requestId,
            operation: 'handle_analysis',
            contentType: request.headers['content-type'],
            mimeType: request.headers['x-timetable-mime-type'],
            payloadBytes: size,
            name: error instanceof Error ? error.name : undefined,
            message: error instanceof Error ? error.message : String(error),
            code: (error as { code?: string })?.code,
            status: (error as { status?: number })?.status,
          });

          response.statusCode = 500;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            error: 'ANALYSIS_FAILED',
            requestId,
          }));
        }
      });
    });
  },
});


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
  const env = getRuntimeEnv(mode, {});
  // Make server-only API variables available to the local middleware without
  // defining them in the browser bundle. Vercel supplies its variables directly.
  for (const name of ['STUDYMATE_AI_MODEL','NVIDIA_API','GROQ_JSON_MODE', ...Object.keys(env).filter(providerSetting), 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    if (!process.env[name] && env[name]) process.env[name] = env[name];
  }
  const resolvedPublicAppUrl = resolveBuildPublicAppUrl(env);

  return {
    plugins: [
      react(), tailwindcss(), localTimetableApi(env), pdfLearningApiPlugin(), aptitudeApiPlugin(),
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
