import type { Plugin } from 'vite';

export function pdfLearningApiPlugin(): Plugin {
  return {
    name: 'studymate-pdf-learning-api',
    configureServer(server) {
      const handlers = Promise.all([
        import('./api/pdf-learning/process.ts'),
        import('./api/pdf-learning/answer.ts'),
      ]).then(([processModule, answerModule]) => new Map([
        ['/api/pdf-learning/process', processModule.POST],
        ['/api/pdf-learning/answer', answerModule.POST],
      ]));

      server.middlewares.use((incoming, outgoing, next) => {
        const pathname = new URL(incoming.url || '/', 'http://localhost').pathname;
        if (!pathname.startsWith('/api/pdf-learning/')) return next();
        if (incoming.method !== 'POST') {
          outgoing.statusCode = 405;
          outgoing.setHeader('Allow', 'POST');
          outgoing.end('Method not allowed');
          return;
        }

        void (async () => {
          try {
            const route = (await handlers).get(pathname);
            if (!route) {
              outgoing.statusCode = 404;
              outgoing.end('Not found');
              return;
            }
            const bodyParts: Buffer[] = [];
            for await (const part of incoming) bodyParts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
              if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
              else if (value !== undefined) headers.set(name, value);
            }
            const request = new Request(new URL(incoming.url || '/', `http://${incoming.headers.host || 'localhost'}`), {
              method: incoming.method,
              headers,
              body: Buffer.concat(bodyParts),
            });
            const response = await route(request);
            outgoing.statusCode = response.status;
            response.headers.forEach((value, name) => outgoing.setHeader(name, value));
            outgoing.end(Buffer.from(await response.arrayBuffer()));
          } catch {
            outgoing.statusCode = 500;
            outgoing.setHeader('Content-Type', 'application/json');
            outgoing.end(JSON.stringify({ error: 'The local PDF API could not complete the request.' }));
          }
        })();
      });
    },
  };
}
