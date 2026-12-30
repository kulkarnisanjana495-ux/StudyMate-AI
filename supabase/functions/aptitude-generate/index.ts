import process from 'node:process';
import { handleStart } from '../../../server/aptitude/routes/generate.ts';

// Supply Node compatibility on Edge runtimes without a global process.
if (!('process' in globalThis)) Object.defineProperty(globalThis, 'process', { value: process });

Deno.serve(request => request.method === 'POST'
  ? handleStart(request, false)
  : new Response(null, { status: 405, headers: { Allow: 'POST' } }));
