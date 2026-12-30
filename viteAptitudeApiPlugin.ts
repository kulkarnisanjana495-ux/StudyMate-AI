import type { Plugin } from 'vite';

export function aptitudeApiPlugin(): Plugin {
  return {
    name: 'studymate-aptitude-api',
    configureServer(server) {
      const handlers = Promise.all([
        import('./api/aptitude/generate.ts'),
        import('./api/aptitude/attempt.ts'),
        import('./api/aptitude/response.ts'),
        import('./api/aptitude/reveal.ts'),
        import('./api/aptitude/submit.ts'),
        import('./api/aptitude/mistakes.ts'),
        import('./api/aptitude/bookmarks.ts'),
        import('./api/aptitude/daily.ts'),
      ]).then(([start, attempt, response, reveal, submit, mistakes, bookmarks, daily]) => new Map([
        ['/api/aptitude/generate', start.POST], ['/api/aptitude/attempt', attempt.POST],
        ['/api/aptitude/response', response.POST], ['/api/aptitude/reveal', reveal.POST],
        ['/api/aptitude/submit', submit.POST], ['/api/aptitude/mistakes', mistakes.POST],
        ['/api/aptitude/bookmarks', bookmarks.POST], ['/api/aptitude/daily', daily.POST],
      ]));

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
            const route = (await handlers).get(pathname);
            if (!route) { outgoing.statusCode = 404; outgoing.end('Not found'); return; }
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
