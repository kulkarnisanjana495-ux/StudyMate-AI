import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { localQuizRequest } from '../../../quizMockDev.ts';

function request(port: number, host = 'localhost', remoteAddress = '127.0.0.1') {
  return {
    method: 'POST', url: '/functions/v1/quiz-mock',
    headers: { origin: 'http://' + host + ':' + port, host: host + ':' + port, 'content-type': 'application/json' },
    socket: { remoteAddress, localPort: port } as IncomingMessage['socket'],
  };
}

test('quiz development transport follows Vite on loopback ports', () => {
  for (const port of [3000,3001,3002,5173,5174]) {
    assert.ok(localQuizRequest(request(port)));
    assert.ok(localQuizRequest(request(port,'127.0.0.1')));
    assert.ok(localQuizRequest(request(port,'[::1]','::1')));
  }
});

test('development transport rejects other origins, peers and endpoints', () => {
  const req = request(3001);
  for (const invalid of [
    request(3001,'localhost.example.com'), request(3001,'localhost','192.168.1.2'),
    { ...req, socket: request(3002).socket },
    { ...req, headers: { ...req.headers, origin: 'http://localhost:3002' } },
    { ...req, headers: { ...req.headers, 'content-type': 'application/jsonp' } },
    { ...req, method: 'GET' }, { ...req, url: req.url + '?redirect=1' },
    { ...req, url: '/functions/v1/other' },
  ]) assert.equal(localQuizRequest(invalid), false);
});
