import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../api/aptitude/[action].ts';
import { createServer } from 'vite';

const actions = ['attempt','bookmarks','daily','generate','mistakes','response','reveal','submit'];
const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };

test('Aptitude accepts only defined paths and POST, ignoring action query overrides', async () => {
  for (const path of ['constructor', 'toString', '__proto__', 'generate/other', 'unknown?action=generate']) {
    assert.equal((await POST(new Request('http://localhost/api/aptitude/' + path, init))).status, 404);
  }
  const get = await POST(new Request('http://localhost/api/aptitude/daily'));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  const daily = await POST(new Request('http://localhost/api/aptitude/daily?action=attempt', init));
  assert.equal(daily.status, 401);
});

test('Local HTTP routes preserve Aptitude responses and Exam, PDF and worker paths', async () => {
  const server = await createServer({ mode: 'test', logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    await server.listen();
    const base = server.resolvedUrls!.local[0];
    for (const action of actions) {
      const url = base + 'api/aptitude/' + action;
      const original = await import('../server/aptitude/routes/' + action + '.ts');
      const expected = await original.POST(new Request(url, init));
      const actual = await fetch(url, init);
      assert.ok([400,401].includes(actual.status), action + ' ' + actual.status);
      assert.equal(actual.status, expected.status);
      assert.deepEqual(await actual.json(), await expected.json());
      assert.equal((await fetch(url)).status, 405);
    }
    for (const [path, status] of Object.entries({
      'exam-timetable':405, 'exam-timetable-delete':405, 'generate-study-plan':405,
      'refine-timetable':410, learning:405, 'pdf-learning/process':405, 'pdf-learning/answer':405,
    })) assert.equal((await fetch(base+'api/'+path)).status,status,path);
    for (const [path, type] of [['study-reminders-sw.js','javascript'],['study-icon.svg','svg'],['modules/exam-prep','html']]) {
      const result = await fetch(base+path,{headers:{accept:'text/html'}});
      assert.equal(result.status,200);
      assert.ok(result.headers.get('content-type')?.includes(type),path);
    }
  } finally { await server.close(); }
});
