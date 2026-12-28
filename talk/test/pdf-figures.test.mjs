import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { deckPdfFigures, pdfFigureProblems, renderPdfFigures } from '../scripts/pdf-figures.mjs';
import { assertLinear, UNCLOSED } from './helpers/growth.mjs';
import { hashOf, mapColors, renderHash, tonesOf, withHash } from '../src/pdffigure.ts';

const TONES = tonesOf(readFileSync('theme/beeson.css', 'utf8'));
const PDF = resolve('test/pages/figure.pdf');

test('black is mapped to the text and white to the background of each mode, and the hue is kept in the dark mode', () => {
  const pixels = () => new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 128, 0, 0, 255, 255]);
  const light = pixels();
  mapColors(light, 'light', TONES.light);
  assert.deepEqual([...light.slice(0, 8)], [0x14, 0x14, 0x13, 255, 0xfa, 0xf8, 0xf3, 128]);
  const dark = pixels();
  mapColors(dark, 'dark', TONES.dark);
  assert.deepEqual([...dark.slice(0, 8)], [0xf2, 0xf2, 0xef, 255, 0x05, 0x05, 0x05, 128]);
  const [r, g, b] = dark.slice(8, 11);
  assert.ok(b > r && b > g, `${r} ${g} ${b}`);
  const more = () => new Uint8ClampedArray([255, 0, 0, 255, 128, 128, 128, 255]);
  const darkMore = more();
  mapColors(darkMore, 'dark', TONES.dark);
  assert.deepEqual([...darkMore], [242, 141, 139, 255, 123, 123, 122, 255]);
  const lightMore = more();
  mapColors(lightMore, 'light', TONES.light);
  assert.deepEqual([...lightMore], [250, 20, 19, 255, 135, 134, 131, 255]);
  const own = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 128, 255, 0, 0, 255]);
  mapColors(own, null, null);
  assert.deepEqual([...own], [0, 0, 0, 255, 255, 255, 255, 255, 127, 127, 127, 255, 255, 0, 0, 255]);
});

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

test('the PDF figures of a deck are the images with data-pdf, with the mode of their class', () => {
  const html = `<!-- <img src="a.png" data-pdf="x.pdf"> -->
<img class="for-dark fragment" src="a-dark.png" data-pdf="a.pdf" alt="">
<img class='for-light' src="a-light.png" data-pdf="a.pdf" data-page="3">
<img src="b.png" data-pdf="b.pdf" data-page="0">
<img src="c.png">`;
  assert.deepEqual(deckPdfFigures(html), [
    { pdf: 'a.pdf', page: 1, mode: 'dark', src: 'a-dark.png' },
    { pdf: 'a.pdf', page: 3, mode: 'light', src: 'a-light.png' },
    { pdf: 'b.pdf', page: 1, mode: null, src: 'b.png' },
  ]);
});

test('the PDF figures of a deck are read in linear time when comments, scripts, or tags are not closed', () => {
  const kept = '<img src="a.png" data-pdf="a.pdf">';
  for (const tail of UNCLOSED) {
    assertLinear((text) => assert.deepEqual(deckPdfFigures(text), [{ pdf: 'a.pdf', page: 1, mode: null, src: 'a.png' }]), tail, kept);
  }
  assert.deepEqual(deckPdfFigures(`<img alt="a > b" src='c.png' data-pdf=c.pdf><img src="d.png" data-pdf="d.pdf"`), [{ pdf: 'c.pdf', page: 1, mode: null, src: 'c.png' }]);
});

test('a deck without PDF figures is not checked for them, even with tones that are not #rrggbb', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'beeson-pdf-'));
  try {
    mkdirSync(join(dir, 'theme'));
    writeFileSync(join(dir, 'theme', 'beeson.css'), 'html[data-theme="dark"] { --bg: #000; --text: rgb(255 255 255); }');
    const deck = join(dir, 'index.html');
    writeFileSync(deck, '<section><img src="a.png" alt=""></section>');
    assert.deepEqual(pdfFigureProblems(deck), []);
    await renderPdfFigures(deck);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
