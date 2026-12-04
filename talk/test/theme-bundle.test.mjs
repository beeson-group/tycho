import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { themeFiles } from '../app/server/themes.ts';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const ASSET = `tycho-talk-theme-${version}.tar.gz`;

function untar(archive, into) {
  const tar = gunzipSync(archive);
  const entries = [];
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => header.toString('latin1', start, start + length).replace(/\0.*$/s, '');
    assert.equal(header.toString('latin1', 257, 265), 'ustar\x0000', 'every header is a plain ustar header');
    const sum = header.reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
    assert.equal(parseInt(field(148, 8), 8), sum, 'the checksum of a header is right');
    const prefix = field(345, 155);
    const path = Buffer.from((prefix ? prefix + '/' : '') + field(0, 100), 'latin1').toString('utf8');
    const type = field(156, 1);
    const size = parseInt(field(124, 12), 8);
    assert.ok(type === '0' || type === '5', `${path} is a regular file or a directory, not of the type ${JSON.stringify(type)}`);
    entries.push({ path, type, mtime: parseInt(field(136, 12), 8) });
    at += 512;
    if (type === '5') mkdirSync(join(into, path), { recursive: true });
    else {
      mkdirSync(dirname(join(into, path)), { recursive: true });
      writeFileSync(join(into, path), tar.subarray(at, at + size));
    }
    at += Math.ceil(size / 512) * 512;
  }
  return entries;
}

const bundle = (root, out) => execFileSync(process.execPath, [join(root, 'scripts/bundle.mjs'), out], { encoding: 'utf8' });

test('the theme bundle holds theme/, brand/, and styles/ with the TikZ style that the route /theme serves, the reference, and the licenses, and two builds give identical bytes', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'talk-bundle-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  bundle(resolve('.'), join(tmp, 'a'));
  bundle(resolve('.'), join(tmp, 'b'));
  assert.deepEqual(readdirSync(join(tmp, 'a')), [ASSET]);
  const archive = readFileSync(join(tmp, 'a', ASSET));
  assert.ok(archive.equals(readFileSync(join(tmp, 'b', ASSET))), 'two builds of one checkout give identical bytes');

  const out = join(tmp, 'x');
  const entries = untar(archive, out);
  const paths = entries.map((e) => e.path);
  assert.deepEqual(paths, [...paths].sort(), 'the entries are sorted by path');
  assert.equal(new Set(entries.map((e) => e.mtime)).size, 1, 'every entry has one modification time');
  assert.deepEqual(readdirSync(out).sort(), ['brand', 'styles', 'theme']);
  assert.deepEqual(readdirSync(join(out, 'styles')).sort(), ['beeson-dark.mplstyle', 'beeson-light.mplstyle', 'beeson-tikz.sty']);
  for (const path of ['theme/beeson.js', 'theme/edit.mjs', 'theme/vendor/reveal/reveal.js', 'theme/LICENSE', 'theme/NOTICE', 'theme/AUTHORS']) {
    assert.ok(paths.includes(path), `the archive has ${path}`);
  }
  for (const [path, source] of [
    ['theme/REFERENCE.md', 'REFERENCE.md'],
    ['styles/beeson-tikz.sty', 'styles/beeson-tikz.sty'],
    ['theme/beeson.js', 'theme/beeson.js'],
    ['theme/LICENSE', 'LICENSE'],
    ['brand/logo.png', 'brand/logo.png'],
  ]) {
    assert.ok(readFileSync(join(out, path)).equals(readFileSync(source)), `${path} is a copy of ${source}`);
  }

  const served = [...(await themeFiles({ theme: resolve('theme'), brand: resolve('brand') })).keys()];
  served.push('styles/beeson-tikz.sty');
  assert.deepEqual(
    served.filter((p) => !paths.includes(p)),
    [],
    'every path that the route /theme serves is in the archive',
  );
});

function fakeRoot(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'talk-bundle-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(resolve('scripts/bundle.mjs'), join(root, 'scripts/bundle.mjs'));
  const base = {
    'package.json': '{"version": "1.2.3"}',
    'REFERENCE.md': '',
    LICENSE: '',
    NOTICE: '',
    AUTHORS: '',
    'brand/logo.png': '',
    'styles/beeson-tikz.sty': '',
    'theme/beeson.js': '',
    'theme/vendor/reveal/reveal.js': '',
  };
  for (const [path, text] of Object.entries({ ...base, ...files })) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const run = (root) => spawnSync(process.execPath, [join(root, 'scripts/bundle.mjs'), join(root, 'out')], { encoding: 'utf8' });

test('the theme bundle is not written before npm run vendor and npm run build', (t) => {
  for (const missing of ['theme/beeson.js', 'theme/vendor/reveal/reveal.js']) {
    const result = run(fakeRoot(t, { [missing]: null }));
    assert.notEqual(result.status, 0, `the bundle is written without ${missing}`);
    assert.match(result.stderr, /npm run vendor.*npm run build/, result.stderr);
  }
});

test('a path longer than 100 bytes is split into the ustar prefix, and a path that does not fit fails the build', (t) => {
  const long = `theme/${'d'.repeat(80)}/${'e'.repeat(40)}/${'f'.repeat(90)}.js`;
  const root = fakeRoot(t, { [long]: 'long' });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  const out = join(root, 'x');
  const entries = untar(readFileSync(join(root, 'out', 'tycho-talk-theme-1.2.3.tar.gz')), out);
  assert.ok(entries.some((e) => e.path === long));
  assert.equal(readFileSync(join(out, long), 'utf8'), 'long');

  const failing = run(fakeRoot(t, { [`theme/${'n'.repeat(120)}.js`]: '' }));
  assert.notEqual(failing.status, 0);
  assert.match(failing.stderr, /does not fit/, failing.stderr);
});
