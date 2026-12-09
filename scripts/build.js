import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const modules = ['server.js', 'matching.js', 'store.js'];
for (const dir of ['lib', 'public']) {
  for (const entry of await readdir(dir)) {
    if (entry.endsWith('.js')) modules.push(resolve(dir, entry));
  }
}
for (const file of modules)
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
await import('../server.js');
const html = await readFile('public/index.html', 'utf8');
for (const [, asset] of html.matchAll(
  /(?:src|href)="\/(assets\/[^"?#]+|[^/"?#]+\.(?:js|css))/g,
)) {
  await stat(resolve('public', asset));
}
console.log('CampusClaim server, browser modules, and entry assets are valid.');
