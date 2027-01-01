import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { themeFiles } from '../app/server/themes.ts';
import { ENGINE_FOLDER } from '../src/layout.mjs';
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
  assert.ok(served.includes(`${ENGINE_FOLDER}/index.gz`), 'the engine is vendored');
  assert.deepEqual(
    served.filter((p) => !paths.includes(p) && !p.startsWith(`${ENGINE_FOLDER}/`)),
    [],
    'every path that the route /theme serves is in the archive',
  );
  assert.deepEqual(
    paths.filter((p) => p.startsWith(ENGINE_FOLDER)),
    [],
    'the engine that compiles a figure is not in the archive',
  );
  assert.ok(archive.length < 8e6, `the archive is ${archive.length} bytes`);
});

test('the theme bundle carries AGENTS.md as theme/AGENTS.md and each skill of .agents/skills/ under theme/skills/, for the launcher of a talk', (t) => {
  const { talk, paths } = unpacked(t);
  const skills = readdirSync('.agents/skills', { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative('.agents/skills', join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  assert.ok(skills.includes('c-slides/SKILL.md') && skills.includes('refine-slides/SKILL.md'), skills.join(', '));
  assert.deepEqual(paths.filter((p) => p.startsWith('theme/skills/')).sort(), skills.map((skill) => `theme/skills/${skill}`).sort());
  for (const [path, source] of [['theme/AGENTS.md', 'AGENTS.md'], ...skills.map((skill) => [`theme/skills/${skill}`, `.agents/skills/${skill}`])]) {
    assert.ok(paths.includes(path), `the archive has ${path}`);
    assert.ok(readFileSync(join(talk, path)).equals(readFileSync(source)), `${path} is a copy of ${source}`);
  }
  assert.deepEqual(
    paths.filter((p) => !/^(theme|brand|styles)\//.test(p)),
    [],
    'every entry is in theme/, brand/, or styles/, the folders that the launcher of a talk made before this bundle accepts',
  );
});

function fakeRoot(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'talk-bundle-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(resolve('scripts/bundle.mjs'), join(root, 'scripts/bundle.mjs'));
  mkdirSync(join(root, 'src'));
  cpSync(resolve('src/layout.mjs'), join(root, 'src/layout.mjs'));
  const base = {
    'package.json': '{"version": "1.2.3"}',
    LICENSE: '',
    NOTICE: '',
    AUTHORS: '',
    'AGENTS.md': '',
    '.agents/skills/c-slides/SKILL.md': '',
    'brand/logo.png': '',
    'styles/beeson-tikz.sty': '',
    'theme/beeson.js': '',
    'theme/vendor/reveal/reveal.js': '',
    'src/package.json': '',
    'scripts/check.mjs': '',
    'scripts/export-pdf.mjs': '',
    'scripts/export-pptx.mjs': '',
    'scripts/tex.mjs': '',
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

const COMMANDS = ['check', 'export-pdf', 'export-pptx', 'tex'];
const BUILD_ONLY = ['bundle.mjs', 'test.mjs', 'vendor.mjs'];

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

test('the theme bundle carries the scripts of check, pdf, pptx, and tex, and the modules of src/ that they load, without tests and without build scripts', (t) => {
  const { talk, paths } = unpacked(t);
  for (const name of COMMANDS) assert.ok(paths.includes(`theme/scripts/${name}.mjs`), `the archive has theme/scripts/${name}.mjs`);
  assert.ok(paths.includes('theme/src/package.json'), 'the modules of src/ are read as ES modules');
  const tooling = paths.filter((p) => p.startsWith('theme/scripts/') || p.startsWith('theme/src/'));
  for (const path of tooling) {
    const source = path.slice('theme/'.length);
    assert.ok(readFileSync(join(talk, path)).equals(readFileSync(source)), `${path} is a copy of ${source}`);
    assert.doesNotMatch(path, /node_modules|\.test\.|\/test\//, `${path} is not a test or a package`);
    assert.doesNotMatch(path, /^theme\/src\/.+\//, `${path} is not in a folder of src/`);
  }
  for (const name of BUILD_ONLY) assert.ok(!paths.includes(`theme/scripts/${name}`), `the archive does not have theme/scripts/${name}`);
});

test('the scripts in the bundle take the TikZ style from styles/ of the talk', async (t) => {
  const { talk } = unpacked(t);
  const { STYLE } = await import(pathToFileURL(join(talk, 'theme/scripts/figures.mjs')).href);
  assert.equal(STYLE, join(realpathSync(talk), 'styles', 'beeson-tikz.sty'));
});

test('the scripts in the bundle read the tones of the theme they are in for a deck in a folder without theme/', async (t) => {
  const { talk } = unpacked(t);
  mkdirSync(join(talk, 'drafts'));
  writeFileSync(join(talk, 'drafts', 'deck.html'), '<img data-pdf="plot.pdf" src="plot.png">');
  const { pdfFigureStatus } = await import(pathToFileURL(join(talk, 'theme/scripts/pdf-figures.mjs')).href);
  assert.deepEqual(pdfFigureStatus(join(talk, 'drafts', 'deck.html')).map((figure) => figure.state), ['no source']);
  const { talkOf } = await import(pathToFileURL(join(talk, 'theme/scripts/folder.mjs')).href);
  const drafts = realpathSync.native(join(talk, 'drafts'));
  assert.equal(talkOf(join(talk, 'drafts', 'deck.html')), drafts, 'a folder without an index.html is not the folder of a talk');
  writeFileSync(join(talk, 'index.html'), DECK);
  assert.equal(talkOf(join(talk, 'drafts', 'deck.html')), dirname(drafts));
});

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
