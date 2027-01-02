import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { themeFiles } from '../app/server/themes.ts';
import { SMALL, sizeArgs } from './helpers/small.mjs';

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

test('the theme bundle contains theme/, brand/, and styles/ with the TikZ style that the route /theme serves, and the licenses, and two builds give identical bytes', async (t) => {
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
  assert.deepEqual(
    paths.filter((p) => /tikz-wasm|\.(?:gz|wasm)$/.test(p)),
    [],
    'the engine that compiles a figure is not in a talk',
  );
  assert.ok(archive.length < 8e6, `the archive is ${archive.length} bytes`);
});


function unpacked(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'talk-bundle-tooling-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  bundle(resolve('.'), join(tmp, 'dist'));
  const talk = join(tmp, 'talk');
  const entries = untar(readFileSync(join(tmp, 'dist', ASSET)), talk);
  return {
    talk,
    paths: entries.filter((e) => e.type === '0').map((e) => e.path),
  };
}

test('a talk in the folder of another talk has only the files of its own folder', async (t) => {
  const { talk } = unpacked(t);
  const { placeOf, talkOf } = await import(pathToFileURL(join(talk, 'theme/scripts/folder.mjs')).href);
  for (const dir of ['first/figures', 'second/figures']) mkdirSync(join(talk, dir), { recursive: true });
  for (const file of ['index.html', 'first/index.html']) writeFileSync(join(talk, file), DECK);
  for (const file of ['first/figures/a.svg', 'second/figures/b.svg']) writeFileSync(join(talk, file), '<svg/>');
  symlinkSync(join(talk, 'theme'), join(talk, 'first', 'theme'), 'junction');
  const deck = join(talk, 'first', 'index.html');
  const first = realpathSync.native(dirname(deck));
  assert.equal(talkOf(deck), first);
  assert.equal(placeOf(deck, 'figures/a.svg'), join(first, 'figures', 'a.svg'));
  assert.equal(placeOf(deck, '../second/figures/b.svg'), null);
});

const DECK = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<title>Thin talk</title>
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/vendor/fonts/stix-two-text.css">
<link rel="stylesheet" href="theme/beeson.css">
<script src="tex.js"></script>
<script src="theme/mathjax-config.js"></script>
<script src="theme/vendor/mathjax/tex-svg.js"></script>
</head>
<body>
<div class="reveal">
  <div class="slides">
    <section>
      <h2>A thin talk</h2>
      <p>The state \\(\\vb{x}\\) is propagated<cite data-key="koon2000"></cite>.</p>
      <p class="fragment" data-fragment-index="1">The second step.</p>
    </section>
  </div>
</div>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/vendor/reveal/notes.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>
`;

function runIn(dir, script, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: dir });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('close', (status) => done({ status, output }));
  });
}

test(
  'tex, check, pdf, and pptx run from the unpacked theme bundle in a talk folder outside the checkout, without node_modules',
  { timeout: 900000 },
  async (t) => {
    const { talk } = unpacked(t);
    writeFileSync(join(talk, 'index.html'), DECK);
    writeFileSync(join(talk, 'preamble.tex'), '\\newcommand{\\vb}[1]{\\boldsymbol{#1}}\n');
    cpSync(resolve('test/pages/tex/references.bib'), join(talk, 'references.bib'));

    const tex = await runIn(talk, 'theme/scripts/tex.mjs', []);
    assert.equal(tex.status, 0, tex.output);
    assert.match(readFileSync(join(talk, 'tex.js'), 'utf8'), /koon2000/);

    const check = await runIn(talk, 'theme/scripts/check.mjs', ['--themes', 'dark']);
    assert.equal(check.status, 0, check.output);
    assert.ok(
      readdirSync(join(talk, 'check')).some((name) => name.endsWith('.png')),
      check.output,
    );

    const pdf = await runIn(talk, 'theme/scripts/export-pdf.mjs', []);
    assert.equal(pdf.status, 0, pdf.output);
    assert.equal(readFileSync(join(talk, 'slides.pdf')).subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(pdf.output, /2 pages for 2 steps/);

    const pptx = await runIn(talk, 'theme/scripts/export-pptx.mjs', ['--still', ...sizeArgs(SMALL)]);
    assert.equal(pptx.status, 0, pptx.output);
    assert.equal(readFileSync(join(talk, 'slides.pptx')).subarray(0, 2).toString('latin1'), 'PK');
  },
);
