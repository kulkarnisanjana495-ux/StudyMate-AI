import { globSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const planner = process.argv[2] === 'vitest';
const files = globSync('{src,supabase/functions,tests}/**/*.test.{ts,tsx,js,jsx}').filter(file =>
  /from\s+['"]vitest['"]/.test(readFileSync(file, 'utf8')) === planner
).map(file => file.replaceAll('\\', '/'));
if (!files.length) throw new Error('No matching tests');
const args = planner ? ['node_modules/vitest/vitest.mjs', 'run'] : ['--import', 'tsx', '--test'];
const result = spawnSync(process.execPath, [...args, ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
