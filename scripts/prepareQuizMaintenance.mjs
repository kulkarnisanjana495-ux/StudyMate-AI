// Offline only. Patch isolated production downloads, never the release handlers.
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

for (const [name, hash] of [
  ['quiz-mock', '46dcb931fe832191587d88b009827c50b7d85a33939d548aa864a27c5f432bf5'],
  ['live-quiz-arena', 'fd2fe47873691566d34a8477594f40665bcbc4f0ef9a7172ab75814b81268007'],
]) {
  const dir = `node_modules/.cache/maintenance-${name}`;
  const file = `supabase/functions/${name}/index.ts`;
  const target = `${dir}/${file}`;
  const original = readFileSync(target, 'utf8');
  if (createHash('sha256').update(original).digest('hex') !== hash) {
    throw Error(`Unexpected ${name} source. Check production drift or download a clean copy.`);
  }
  const release = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const block = release.match(/^    if \(Deno\.env\.get\('QUIZ_ATTEMPT_MAINTENANCE'\)[\s\S]*?^    \}\n/m)?.[0];
  if (!block?.includes('}, 503);')) throw Error('Missing maintenance guard');
  const offset = release.indexOf(block);
  const anchor = release.slice(0, offset).split('\n').slice(-4).join('\n');
  if (original.split(anchor).length !== 2) throw Error('Dispatch context changed');
  writeFileSync(target, original.replace(anchor, () => anchor + block));
  copyFileSync('supabase/config.toml', `${dir}/supabase/config.toml`);
}
