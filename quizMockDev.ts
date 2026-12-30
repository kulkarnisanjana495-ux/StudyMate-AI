import type { Plugin } from 'vite';
import type { IncomingMessage } from 'node:http';

const route = '/functions/v1/quiz-mock';
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function localQuizRequest(req: Pick<IncomingMessage, 'headers'|'socket'|'method'|'url'>) {
  if (req.url !== route || req.method !== 'POST' || !loopback.has(req.socket.remoteAddress || '')) return false;
  const { origin, host } = req.headers;
  if (!origin || !host || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return false;
  try {
    const url = new URL(origin);
    return url.origin === origin && url.host === host && Number(url.port) === req.socket.localPort
      && ['http:', 'https:'].includes(url.protocol) && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  } catch { return false; }
}

// Same-origin development transport only. No service credential, dynamic upstream,
// cookies, redirects or access from the LAN even when Vite binds 0.0.0.0.
export function quizMockDev(project: string): Plugin {
  const target = new URL(route, project);
  if (target.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(target.hostname) || target.port || target.username || target.password) {
    throw new Error('Invalid quiz project URL');
  }
  return {
    name: 'quiz-mock-loopback',
    apply: 'serve',
    config: () => ({ define: { 'import.meta.env.QUIZ_MOCK_LOOPBACK': 'true' } }),
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url?.split('?')[0] !== route) return next();
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Content-Type','application/json');
        const fail = (status:number, category:string) => {
          res.statusCode = status;
          res.end(JSON.stringify({ error_category:category }));
        };
        if (!localQuizRequest(req)) return fail(403,'development_origin');
        const headers = new Headers({'Content-Type':'application/json'});
        for (const key of ['apikey','authorization','x-client-info']) {
          const value = req.headers[key];
          if (typeof value === 'string') headers.set(key,value);
        }
        const signal = AbortSignal.timeout(105000);
        try {
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 65536) return fail(413,'payload');
            chunks.push(chunk);
          }
          const upstream = await fetch(target, {
            method:'POST', headers, body:Buffer.concat(chunks).toString('utf8'), signal, redirect:'error',
          });
          const text = await upstream.text();
          for (const key of ['x-request-id','sb-request-id','x-relay-error','retry-after']) {
            const value = upstream.headers.get(key);
            if (value) res.setHeader(key,value);
          }
          res.statusCode = upstream.status;
          res.end(text);
        } catch {
          fail(signal.aborted ? 504 : 502, signal.aborted ? 'timeout' : 'upstream_network');
        }
      });
    },
  };
}
