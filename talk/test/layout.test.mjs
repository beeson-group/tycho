import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOLDERS, ROLE_FOLDERS, ROOT_FILES, SRC_FOLDERS, folderOf, folderRefusal, inLayout, isWritten, outsideLayout, placeable } from '../src/layout.mjs';

test('the root files, the five folders, and the folders of src are fixed', () => {
  assert.deepEqual(ROOT_FILES, ['index.html', 'preamble.tex', 'references.bib']);
  assert.deepEqual(FOLDERS, ['figures', 'videos', 'tikz', 'data', 'src']);
  assert.deepEqual(SRC_FOLDERS, ['demos', 'backdrops', 'tycho', 'vendor']);
});

test('a writer that knows the role of a file finds its folder', () => {
  assert.deepEqual(ROLE_FOLDERS, {
    image: 'figures',
    logo: 'figures/logos',
    pdf: 'figures',
    video: 'videos',
    poster: 'videos',
    tikz: 'tikz',
    table: 'data',
    backdrop: 'src/backdrops',
    scene: 'src/tycho',
    demo: 'src/demos',
    vendor: 'src/vendor',
    font: 'src/vendor',
  });
});

test('an upload without a target goes to the folder of its type', () => {
  const cases = {
    'index.html': '',
    'preamble.tex': '',
    'references.bib': '',
    'halo.png': 'figures',
    'a.jpg': 'figures',
    'a.jpeg': 'figures',
    'a.gif': 'figures',
    'a.webp': 'figures',
    'a.avif': 'figures',
    'a.svg': 'figures',
    'a.bmp': 'figures',
    'map.pdf': 'figures',
    'LOGO.PNG': 'figures',
    'a.mp4': 'videos',
    'a.m4v': 'videos',
    'a.webm': 'videos',
    'Clip.MOV': 'videos',
    'a.ogv': 'videos',
    'cr3bp.tex': 'tikz',
    'beamer.sty': 'tikz',
    'a.csv': 'data',
    'a.tsv': 'data',
    'a.dat': 'data',
    'a.txt': 'data',
    'a.json': 'data',
    'a.npy': 'data',
    'a.npz': 'data',
    'a.h5': 'data',
    'a.mat': 'data',
    'a.woff': 'src/vendor',
    'a.woff2': 'src/vendor',
    'a.ttf': 'src/vendor',
    'a.otf': 'src/vendor',
    'halo.html': 'src/tycho',
    'a.js': 'src',
    'a.mjs': 'src',
    'a.ts': 'src',
    'halo.py': 'src',
    'a.ipynb': 'src',
    'a.jl': 'src',
    'a.m': 'src',
    'a.sh': 'src',
    'README.md': null,
    'a.zip': null,
    Makefile: null,
    '.gitignore': null,
  };
  for (const [name, folder] of Object.entries(cases)) assert.equal(folderOf(name), folder, name);
});

test('a path is in the layout when it is a root file or a file below one of the five folders', () => {
  for (const path of [
    'index.html',
    'preamble.tex',
    'references.bib',
    'figures/x.png',
    'figures/logos/x.png',
    'videos/a.mp4',
    'tikz/cr3bp.tex',
    'data/a.csv',
    'src/demos/a.js',
    'src/figures/isu/run.py',
    'src/vendor/tycho/LICENSE',
  ]) {
    assert.equal(inLayout(path), true, path);
  }
  for (const path of [
    'README.md',
    'talk.css',
    'Figures/x.png',
    'media/x.png',
    'demo/x.png',
    'figures',
    'src',
    'figures/',
    'src/demos/a/b.js',
    'figures/../index.html',
    './figures/x.png',
    'figures//x.png',
    '/figures/x.png',
    'figures\\x.png',
    'index.html/x',
    '',
  ]) {
    assert.equal(inLayout(path), false, path);
  }
});

test('a file written from a source is told apart from one a person made', () => {
  for (const path of ['tex.js', 'project.json', 'tikz/cr3bp.js', 'theme/beeson.js', 'brand/logo.svg', 'styles/a.css', 'check/steps-dark-01.png']) {
    assert.equal(isWritten(path), true, path);
  }
  for (const path of ['tikz/parts/x.js', 'tikz/cr3bp.tex', 'figures/x.js', 'src/tex.js', 'index.html', 'themes/a.css', 'theme']) {
    assert.equal(isWritten(path), false, path);
  }
});

test('the message for a path outside the layout names the five folders', () => {
  assert.equal(outsideLayout('media/x.png'), 'media/x.png is not in figures/, videos/, tikz/, data/, or src/');
});

test('a folder can be made, renamed, or deleted below the five folders and the folders of src, and never inside src/demos', () => {
  for (const path of ['figures/logos', 'figures/logos/dark', 'src/figures', 'src/vendor/tycho', 'data/runs']) assert.equal(folderRefusal(path), null, path);
  assert.equal(folderRefusal('figures'), 'figures/ is fixed');
  assert.equal(folderRefusal('src'), 'src/ is fixed');
  assert.equal(folderRefusal('src/demos'), 'src/demos/ is fixed');
  assert.equal(folderRefusal('src/vendor'), 'src/vendor/ is fixed');
  assert.equal(folderRefusal('media'), outsideLayout('media'));
  assert.equal(folderRefusal('media/a'), outsideLayout('media/a'));
  assert.equal(folderRefusal('src/demos/a'), 'A demo is one file in src/demos/');
  for (const path of ['', 'figures/', 'figures//a', 'figures/../a', './figures/a', 'figures\\a']) assert.equal(folderRefusal(path), outsideLayout(path), path);
});

test('a file goes onto a slide by its folder and its type', () => {
  const kinds = Object.fromEntries(
    [
      'figures/a.png',
      'figures/logos/b.svg',
      'figures/plot.pdf',
      'figures/notes.txt',
      'videos/clip.mp4',
      'videos/clip.png',
      'tikz/ring.tex',
      'tikz/ring.js',
      'tikz/old/ring.tex',
      'src/backdrops/orbits.js',
      'src/backdrops/orbits.py',
      'src/tycho/halo.html',
      'src/tycho/halo.py',
      'data/a.png',
      'index.html',
    ].map((path) => [path, placeable(path)]),
  );
  assert.deepEqual(kinds, {
    'figures/a.png': 'image',
    'figures/logos/b.svg': 'image',
    'figures/plot.pdf': 'pdf',
    'figures/notes.txt': null,
    'videos/clip.mp4': 'video',
    'videos/clip.png': null,
    'tikz/ring.tex': 'tikz',
    'tikz/ring.js': null,
    'tikz/old/ring.tex': null,
    'src/backdrops/orbits.js': 'backdrop',
    'src/backdrops/orbits.py': null,
    'src/tycho/halo.html': 'scene',
    'src/tycho/halo.py': null,
    'data/a.png': null,
    'index.html': null,
  });
});
