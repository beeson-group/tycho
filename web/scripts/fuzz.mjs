import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from './chrome.mjs';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(web, '..');
const bombadil = '@antithesishq/bombadil@0.8.1';
const durations = process.argv.slice(2).filter((arg) => /^\d+[smh]?$/.test(arg));
const named = process.argv.slice(2).filter((arg) => !durations.includes(arg));
const limit = durations[0] ?? '60s';
const observerPages = [
  'observer/_build/catalog/index.html',
  'observer/_build/o/index.html#p15hh57n9yv9yfjb9k1y17bx05b9ab22@2026.12/earth-moon/halo/L1/N',
  'observer/_build/solar-system-ephemeris/index.html',
  'observer/_build/maps/index.html',
];
const pages = (named.length > 0 ? named : ['web/dev/index.html']).flatMap((page) => (page === 'observer' ? observerPages : [page]));
const specs = {
  'web/dev/index.html': 'fuzz-spec-dev.mjs',
  'observer/_build/solar-system-ephemeris/index.html': 'fuzz-spec-solar-system-ephemeris.mjs',
};
const viewports = [
  ['desktop', 1280, 800],
  ['phone', 390, 844],
];
const missing = pages.filter((page) => !existsSync(join(root, page.split('#')[0])));
if (missing.length > 0) throw new Error(`the pages ${missing.join(', ')} are missing. Build tycho.observer with uv run python observer/build.py --fetch.`);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.tys': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const scratch = mkdtempSync(join(tmpdir(), 'tycho-fuzz-'));
const env = { ...process.env };
const shell = process.platform === 'win32';

const darwin = process.platform === 'darwin';
const clones = darwin ? join(dirname(spawnSync('getconf', ['DARWIN_USER_TEMP_DIR']).stdout.toString().trim()), 'X') : null;
const countClones = () =>
  clones && existsSync(clones)
    ? readdirSync(clones)
        .filter((name) => name.includes('code_sign_clone'))
        .reduce((sum, name) => sum + readdirSync(join(clones, name)).length, 0)
    : 0;

if (darwin && !env.CHROME) {
  const chrome = findChrome();
  if (chrome === null) throw new Error('Chrome was not found. Set CHROME_PATH to its executable.');
  const wrapper = join(scratch, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${chrome}" --disable-features=MacAppCodeSignClone "$@"\n`);
  chmodSync(wrapper, 0o755);
  env.CHROME = wrapper;
}

const dev = pages.includes('web/dev/index.html');
if (dev && spawnSync('npm', ['--prefix', web, 'run', 'build:dev'], { stdio: 'inherit', shell }).status !== 0) process.exit(1);

const server = createServer(async (request, response) => {
  try {
    const asked = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    const path = normalize(join(root, asked.endsWith('/') ? `${asked}index.html` : asked));
    if (!path.startsWith(root + sep)) throw new Error();
    const body = await readFile(path);
    response.writeHead(200, { 'Content-Type': types[extname(path).toLowerCase()] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

const before = countClones();
const failed = [];
for (const [index, page] of pages.entries()) {
  const spec = join(web, 'scripts', specs[page.split('#')[0]] ?? 'fuzz-spec.mjs');
  for (const [name, width, height] of viewports) {
    console.log(`\nbombadil, ${page}, ${name} at ${width}x${height}, for ${limit}`);
    const args = ['--yes', bombadil, 'browser', 'test', `${origin}/${page}`, spec];
    args.push('--headless', '--exit-on-violation', '--time-limit', limit, '--width', String(width), '--height', String(height));
    args.push('--output-path', join(scratch, `${index}-${name}.bin`));
    const code = await new Promise((done) => spawn('npx', args, { stdio: 'inherit', env, shell }).on('exit', done));
    if (code !== 0) failed.push(`${page} (${name})`);
  }
}
server.close();
const leaked = countClones() - before;

if (failed.length === 0) rmSync(scratch, { recursive: true, force: true });
else console.log(`\ntraces in ${scratch}`);
if (darwin) console.log(`code-sign clones of Chrome: ${before} before, ${before + leaked} after`);
if (leaked > 0) console.error(`${leaked} code-sign clones of Chrome were left in ${clones}`);
if (failed.length > 0) console.error(`properties violated at: ${failed.join(', ')}`);
process.exit(failed.length > 0 || leaked > 0 ? 1 : 0);
