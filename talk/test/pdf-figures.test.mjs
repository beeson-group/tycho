import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pdfFigureProblems } from '../scripts/pdf-figures.mjs';
import { hashOf, renderHash, tonesOf, withHash } from '../src/pdffigure.ts';

const TONES = tonesOf(readFileSync('theme/beeson.css', 'utf8'));
const PDF = resolve('test/pages/figure.pdf');

test('the hash of a render is read back from its PNG, and it changes with the PDF, the page, the mode, and the tones', () => {
  const png = new Uint8Array(readFileSync('figures/figure-light.png'));
  assert.equal(hashOf(png), null);
  const bytes = new Uint8Array(readFileSync(PDF));
  const hash = renderHash(bytes, 1, 'dark', TONES.dark);
  const hashed = withHash(png, hash);
  assert.equal(hashOf(hashed), hash);
  const broken = hashed.slice();
  broken[8 + 25 + 8 + 'beeson-pdf'.length + 1 + hash.length] ^= 1;
  assert.equal(hashOf(broken), null);
  const body = Buffer.concat([Buffer.from('tEXtComment\0'), Buffer.alloc(1 << 20, 'x')]);
  const big = Buffer.alloc(body.length + 8);
  big.writeUInt32BE(body.length - 4, 0);
  body.copy(big, 4);
  big.writeUInt32BE(crc32(body), body.length + 4);
  assert.equal(hashOf(new Uint8Array(Buffer.concat([hashed.subarray(0, 33), big, hashed.subarray(33)]))), hash);
  const others = [renderHash(bytes.slice(1), 1, 'dark', TONES.dark), renderHash(bytes, 2, 'dark', TONES.dark), renderHash(bytes, 1, 'light', TONES.dark), renderHash(bytes, 1, null, null), renderHash(bytes, 1, 'dark', TONES.light)];
  assert.equal(new Set([hash, ...others]).size, 6);
});

test('npm run tex renders a hand-written PDF figure, and npm run check reports it once it is stale', { timeout: 300000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'beeson-pdf-'));
  try {
    mkdirSync(join(dir, 'figures'));
    copyFileSync(PDF, join(dir, 'figures', 'plot.pdf'));
    const deck = join(dir, 'index.html');
    const figure = (page) => `<section><figure class="figure-box">
  <img class="for-dark" src="figures/plot-dark.png" data-pdf="figures/plot.pdf"${page ? ` data-page="${page}"` : ''} alt="A plot">
  <img class="for-light" src="figures/plot-light.png" data-pdf="figures/plot.pdf"${page ? ` data-page="${page}"` : ''} alt="A plot">
  <img src="figures/plot.png" data-pdf="figures/plot.pdf" alt="A plot in its own colors">
  <img src="figures/gone.png" data-pdf="figures/gone.pdf" alt="">
</figure></section>\n`;
    writeFileSync(deck, figure(null));
    assert.deepEqual(pdfFigureProblems(deck), [
      'figures/plot-dark.png is missing, run npm run tex',
      'figures/plot-light.png is missing, run npm run tex',
      'figures/plot.png is missing, run npm run tex',
      'figures/gone.pdf is not found, for the PDF figure figures/gone.png of index.html',
    ]);
    const tex = () => spawnSync(process.execPath, [resolve('scripts/tex.mjs'), deck], { encoding: 'utf8' });
    const run = tex();
    assert.match(run.stdout, /figures\/plot-dark\.png: page 1 of figures\/plot\.pdf, dark/, run.stderr);
    assert.match(run.stdout, /figures\/plot\.png: page 1 of figures\/plot\.pdf, in its own colors/);
    assert.match(run.stdout, /figures\/gone\.pdf is not found/);
    assert.deepEqual(pdfFigureProblems(deck), ['figures/gone.pdf is not found, for the PDF figure figures/gone.png of index.html']);
    const light = readFileSync(join(dir, 'figures', 'plot-light.png'));

    assert.doesNotMatch(tex().stdout, /plot-light\.png: page/);
    assert.deepEqual(readFileSync(join(dir, 'figures', 'plot-light.png')), light);

    writeFileSync(deck, figure(2));
    assert.deepEqual(pdfFigureProblems(deck).slice(0, 2), [
      'figures/plot-dark.png is not the render of page 2 of figures/plot.pdf, run npm run tex',
      'figures/plot-light.png is not the render of page 2 of figures/plot.pdf, run npm run tex',
    ]);
    writeFileSync(join(dir, 'figures', 'plot.pdf'), Buffer.concat([readFileSync(PDF), Buffer.from('\n%\n')]));
    assert.equal(pdfFigureProblems(deck).length, 4);
    tex();
    assert.deepEqual(pdfFigureProblems(deck), ['figures/gone.pdf is not found, for the PDF figure figures/gone.png of index.html']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PDF figures are read and written only in the talk folder, and each other one is reported by its name', { timeout: 300000 }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'beeson-pdf-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const talk = join(root, 'talk');
  for (const dir of ['figures', '.kept']) mkdirSync(join(talk, dir), { recursive: true });
  mkdirSync(join(root, 'shared'));
  for (const file of ['letter.pdf', 'shared/letter.pdf', 'talk/figures/plot.pdf', 'talk/.kept/plot.pdf']) copyFileSync(PDF, join(root, file));
  for (const file of ['notes.txt', 'notes.png', 'shared/notes.png', 'talk/project.json', 'talk/.kept/notes.png', 'talk/figures/photo.png']) writeFileSync(join(root, file), 'a note\n');
  const link = (to, from, type) => {
    try {
      symlinkSync(to, join(talk, from), type);
      return true;
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') return false;
      throw error;
    }
  };
  link(join(root, 'shared'), 'linked', 'junction');
  link(join(talk, 'figures'), 'inner', 'junction');
  const files = link(join(root, 'letter.pdf'), 'figures/letter.pdf') && link(join(root, 'notes.png'), 'figures/notes.png') && link(join(root, 'new.png'), 'figures/new.png');
  const outside = [
    ['../letter.pdf', 'figures/a.png', '../letter.pdf'],
    ['figures/../../letter.pdf', 'figures/b.png', 'figures/../../letter.pdf'],
    ['linked/letter.pdf', 'figures/c.png', 'linked/letter.pdf'],
    ['figures/plot.pdf', '../notes.png', '../notes.png'],
    ['figures/plot.pdf', 'linked/notes.png', 'linked/notes.png'],
    ['figures/plot.pdf', 'linked/new.png', 'linked/new.png'],
    ['.kept/plot.pdf', 'figures/d.png', '.kept/plot.pdf'],
    ['figures/plot.pdf', '.kept/notes.png', '.kept/notes.png'],
    ...(files ? [['figures/letter.pdf', 'figures/e.png', 'figures/letter.pdf'], ['figures/plot.pdf', 'figures/notes.png', 'figures/notes.png'], ['figures/plot.pdf', 'figures/new.png', 'figures/new.png']] : []),
  ];
  const absolute = [[join(root, 'letter.pdf'), 'figures/f.png'], ['figures/plot.pdf', join(root, 'notes.png')]];
  const invalid = [['figures/plot.pdf', '../notes.txt'], ['figures/plot.pdf', 'project.json']];
  const named = [['figures/plot.pdf', 'C:\\\\talks\\\\notes.png'], ['figures/plot.pdf', `data:image/png;base64,${'A'.repeat(5000)}`]];
  const kept = [['figures/plot.pdf', 'figures/photo.png']];
  const figure = ([pdf, src]) => `<img data-pdf="${pdf}" src="${src}" alt="">\n`;
  const deck = join(talk, 'index.html');
  writeFileSync(deck, [...outside, ...absolute, ...invalid, ...named, ...kept, ['inner/plot.pdf', 'inner/plot.png']].map(figure).join(''));
  const run = spawnSync(process.execPath, [resolve('scripts/tex.mjs'), deck], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  for (const file of ['notes.txt', 'notes.png', 'shared/notes.png', 'talk/project.json', 'talk/.kept/notes.png', 'talk/figures/photo.png']) assert.equal(readFileSync(join(root, file), 'utf8'), 'a note\n', file);
  for (const file of ['new.png', 'shared/new.png', ...['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `talk/figures/${name}.png`)]) assert.equal(existsSync(join(root, file)), false, file);
  for (const [, , named] of outside) assert.ok(run.stdout.includes(`${named} is outside the talk folder or hidden, hence this PDF figure of index.html is not rendered`), `${named}\n${run.stdout}`);
  for (const [pdf, src] of absolute) assert.ok(run.stdout.includes(pdf.startsWith(root) ? pdf : src), run.stdout);
  for (const [, src] of invalid) assert.ok(run.stdout.includes(`${src} is not a PNG file, hence this PDF figure of index.html is not rendered`), run.stdout);
  for (const [, src] of named) assert.ok(run.stdout.includes(`index.html: a PDF figure without data-pdf or without a src next to the deck, for figures/plot.pdf and ${src.slice(0, 100)}\n`), run.stdout);
  assert.ok(run.stdout.includes('figures/photo.png is not an image of a PDF figure, hence it is kept. To replace it with page 1 of figures/plot.pdf, delete it and run npm run tex\n'), run.stdout);
  assert.match(run.stdout, /^inner\/plot\.png: page 1 of inner\/plot\.pdf, in its own colors$/m);
  assert.equal(pdfFigureProblems(deck).length, outside.length + absolute.length + invalid.length + named.length + kept.length);
});
