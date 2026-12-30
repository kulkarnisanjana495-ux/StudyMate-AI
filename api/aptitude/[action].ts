import { POST as attempt } from '../../server/aptitude/routes/attempt.ts';
import { POST as bookmarks } from '../../server/aptitude/routes/bookmarks.ts';
import { POST as daily } from '../../server/aptitude/routes/daily.ts';
import { POST as generate } from '../../server/aptitude/routes/generate.ts';
import { POST as mistakes } from '../../server/aptitude/routes/mistakes.ts';
import { POST as response } from '../../server/aptitude/routes/response.ts';
import { POST as reveal } from '../../server/aptitude/routes/reveal.ts';
import { POST as submit } from '../../server/aptitude/routes/submit.ts';

export const maxDuration = 180;

const routes = new Map<string, (request: Request) => Promise<Response>>([
  ['/api/aptitude/attempt', attempt],
  ['/api/aptitude/bookmarks', bookmarks],
  ['/api/aptitude/daily', daily],
  ['/api/aptitude/generate', generate],
  ['/api/aptitude/mistakes', mistakes],
  ['/api/aptitude/response', response],
  ['/api/aptitude/reveal', reveal],
  ['/api/aptitude/submit', submit],
]);

export async function POST(request: Request): Promise<Response> {
  const handler = routes.get(new URL(request.url).pathname);
  if (!handler) return new Response('Not found', { status: 404 });
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  return handler(request);
}
