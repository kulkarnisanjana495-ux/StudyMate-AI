import type { Plugin } from 'vite';

export function aptitudeApiPlugin(): Plugin {
  return {
    name: 'studymate-aptitude-api',
    configureServer(server) {
      const handlers = import('./api/aptitude/[action].ts');

      server.middlewares.use((incoming, outgoing, next) => {
        const pathname = new URL(incoming.url || '/', 'http://localhost').pathname;
        if (!pathname.startsWith('/api/aptitude/')) return next();
        if (incoming.method !== 'POST') {
          outgoing.statusCode = 405;
          outgoing.setHeader('Allow', 'POST');
          outgoing.end('Method not allowed');
          return;
        }
        void (async () => {
          try {
            const { POST: route } = await handlers;
            const parts: Buffer[] = [];
            for await (const part of incoming) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
              if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
              else if (value !== undefined) headers.set(name, value);
            }
            const request = new Request(new URL(incoming.url || '/', `http://${incoming.headers.host || 'localhost'}`), {
              method: 'POST', headers, body: Buffer.concat(parts),
            });
            const response = await route(request);
            outgoing.statusCode = response.status;
            response.headers.forEach((value, name) => outgoing.setHeader(name, value));
            outgoing.end(Buffer.from(await response.arrayBuffer()));
          } catch {
            outgoing.statusCode = 500;
            outgoing.setHeader('Content-Type', 'application/json');
            outgoing.end(JSON.stringify({ error: 'The local Aptitude API could not complete the request.' }));
          }
        })();
      });
    },
  };
}
