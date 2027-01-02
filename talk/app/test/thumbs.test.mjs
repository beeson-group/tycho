import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { projectTex } from '../server/exports.ts';
import { blankDeckHtml } from '../server/files.ts';
import { pictured, pictureKeys } from '../server/picture.ts';
import { resolveTheme, themeFingerprint } from '../server/themes.ts';
import { Thumbs } from '../server/thumbs.ts';
import { CHECK_MS, deckSlides, WarmVerifier, withCover } from '../server/verify.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const HTML = '<div class="reveal"><div class="slides"><section><h2>\\(\\inside + \\outside\\)</h2></section></div></div>';

function folder(t) {
  const base = mkdtempSync(join(tmpdir(), 'slides-thumbs-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'talk');
  mkdirSync(join(root, 'media'), { recursive: true });
  writeFileSync(join(root, 'index.html'), HTML);
  writeFileSync(join(root, 'media', 'orbit.png'), 'one');
  return { base, root, cache: join(base, 'thumbs') };
}

const settle = () => new Promise((done) => setTimeout(done, 20));

test('the TeX of a thumbnail, a check, or an export reads only files inside the talk folder', (t) => {
  const { base, root } = folder(t);
  writeFileSync(join(base, 'outside.tex'), '\\newcommand{\\outside}{\\mathrm{secret}}\n');
  writeFileSync(join(root, 'preamble.tex'), '\\newcommand{\\inside}{x}\n\\input{../outside}\n');
  const text = projectTex(root, HTML);
  assert.match(text ?? '', /inside/);
  assert.doesNotMatch(text ?? '', /secret/);
});

const deckOf = (...slides) => `<div class="reveal">\n  <div class="slides">\n${slides.map((slide) => `    <section>${slide}</section>\n`).join('')}  </div>\n</div>`;

function store(t, slides, options = {}) {
  const { root, cache } = folder(t);
  const runs = [];
  const state = { act: null };
  const render = async (_talk, mode, wanted, keep, html, signal) => {
    const run = { mode, slides: [], stopped: false };
    runs.push(run);
    const { leaves } = deckSlides(html);
    for (const slide of wanted) {
      await null;
      await state.act?.(run, slide);
      if (signal.aborted) return void (run.stopped = true);
      const text = />([^<>]*)<\/section>/.exec(leaves[slide - 1])[1];
      run.slides.push(text);
      await keep(slide, Buffer.from(`${mode} ${text}`));
    }
  };
  const talk = { id: 'p1', root, themeVersion: '1.0.0', theme: 'a', poster: false };
  const boot = () => {
    const thumbs = new Thumbs(cache, render, async (id, themeVersion) => ({ ...talk, id, themeVersion, theme: themeVersion === talk.themeVersion ? talk.theme : 'b' }), () => {}, { quietMs: 20, ...options });
    t.after(() => thumbs.close());
    return thumbs;
  };
  const write = (...next) => writeFileSync(join(root, 'index.html'), deckOf(...next));
  write(...slides);
  const drawn = () => runs.splice(0).map(({ mode, slides: texts }) => `${mode} ${texts.join(' ')}`);
  const until = async (done, what) => {
    for (const end = Date.now() + 5000; !done(); await new Promise((next) => setTimeout(next, 5))) assert.ok(Date.now() < end, what);
  };
  const files = () => (existsSync(cache) ? readdirSync(cache) : []).filter((name) => name.endsWith('.jpg')).length;
  const saved = async (thumbs) => {
    thumbs.edited(talk.id, talk.themeVersion);
    const ready = () => ['dark', 'light'].every((mode) => thumbs.slides(talk, mode).slides.every((slide) => !('old' in slide)));
    await until(() => ready() && !thumbs.working, 'the pictures were not rendered after a save');
  };
  const texts = (thumbs, mode = 'dark', of = talk) => thumbs.slides(of, mode).slides.map(({ at, old }) => (old === null ? null : String(thumbs.picture(of.id, mode, old ?? at).image)));
  return { root, cache, talk, runs, state, boot, write, drawn, until, files, saved, texts };
}

test('after a save the pictures of the changed slides are rendered in both modes without a request, the cover first', async (t) => {
  const { talk, boot, write, drawn, until, files, runs, root } = store(t, ['a', 'b', 'c']);
  writeFileSync(join(root, 'index.html'), withCover(deckOf('a', 'b', 'c'), 2));
  const thumbs = boot();
  for (let i = 0; i < 5; i++) thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.working && runs.length === 2, 'no picture was rendered');
  assert.deepEqual(drawn(), ['dark b a c', 'light b a c']);
  assert.equal(files(), 6);
  write('a', 'B', 'c');
  thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.working && runs.length === 2, 'the changed slide was not rendered');
  assert.deepEqual(drawn(), ['dark B', 'light B']);
  assert.equal(files(), 6, 'the pictures of the replaced slide are left behind');
});

test('a picture is kept while the slides are moved, inserted, or deleted, or another cover is chosen', async (t) => {
  const { talk, boot, write, drawn, saved, root, texts } = store(t, ['a', 'b', 'c']);
  const thumbs = boot();
  await saved(thumbs);
  drawn();
  const before = thumbs.slides(talk, 'dark').slides;
  writeFileSync(join(root, 'index.html'), withCover(deckOf('a', 'b', 'c'), 3));
  assert.deepEqual(thumbs.slides(talk, 'dark'), { cover: 3, slides: before });
  assert.deepEqual(thumbs.cover(talk), { at: before[2].at });
  write('c', 'a', 'b');
  assert.deepEqual(texts(thumbs), ['dark c', 'dark a', 'dark b']);
  await saved(thumbs);
  assert.deepEqual(drawn(), []);
  write('c', 'new', 'a', 'b');
  await saved(thumbs);
  assert.deepEqual(drawn().sort(), ['dark new', 'light new']);
  write('c', 'b');
  await saved(thumbs);
  assert.deepEqual(drawn(), []);
  const image = '<img src="figures/pasted.png">';
  mkdirSync(join(root, 'figures'));
  for (const pasted of ['one', 'another one']) {
    writeFileSync(join(root, 'figures', 'pasted.png'), pasted);
    write('c', `${image}b`);
    await saved(thumbs);
    assert.deepEqual(drawn().sort(), ['dark b', 'light b'], 'an image on one slide renews the pictures of the others');
  }
});

test('the old picture of a slide is displayed until its new one exists, also after a change of a file, of the theme, and a restart', async (t) => {
  const { talk, boot, write, saved, state, texts, root, until, runs } = store(t, ['a', 'b', 'c']);
  let thumbs = boot();
  await saved(thumbs);
  let release;
  state.act = () => new Promise((done) => (release = done));
  write('a', 'B', 'new', 'c');
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', null, 'dark c']);
  assert.deepEqual(texts(thumbs, 'light'), ['light a', 'light b', null, 'light c']);
  writeFileSync(join(root, 'talk.css'), 'h2 { color: red; }');
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', null, 'dark c']);
  assert.equal(String(thumbs.picture(talk.id, 'dark', thumbs.cover(talk).old).image), 'dark a');
  thumbs = boot();
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', null, 'dark c']);
  assert.deepEqual(texts(thumbs, 'dark', { ...talk, themeVersion: '1.1.0', theme: 'b' }), ['dark a', 'dark b', null, 'dark c']);
  await until(() => release, 'no picture was asked for');
  runs.length = 0;
  state.act = null;
  release();
  await saved(thumbs);
  assert.deepEqual(texts(thumbs), ['dark a', 'dark B', 'dark new', 'dark c']);
});

const theorem = (words, kind = 'theorem') => `<h2>${words}</h2><p class="theorem" data-kind="${kind}">${words}</p>`;
const plot = (last) => `<script type="application/json" id="run">${JSON.stringify({
  panels: [{ id: 'p', x: { range: [0, 1] }, y: { range: [0, 1] } }],
  marks: [{ id: 'm', panel: 'p', kind: 'points' }],
  tabs: [{ name: 'a', values: [0, 1], data: { m: [[0.5, last], [0.5, last]] } }],
})}</script>`;
const SLIDES = {
  words: '<section><h2>Words</h2><p>Only words</p></section>',
  first: `<section>${theorem('First')}</section>`,
  chapter: '<section class="section"><h2>Chapter one</h2></section>',
  second: `<section>${theorem('Second', 'lemma')}</section>`,
  outline: '<section><h2>Outline</h2><ol class="outline" data-auto></ol></section>',
  script: `<section><h2>Data</h2>${plot(1)}</section>`,
  plot: '<section><h2>Plot</h2><div class="plot figure-box" data-plot="run"></div></section>',
  figure: '<section><h2>Figure</h2><img src="figures/a%20b.svg" alt="" width="400" height="300"></section>',
  gradient: '<section><h2>Gradient</h2><svg width="400" height="200"><rect width="400" height="200" fill="url(#shade)"></rect></svg></section>',
  formula: '<section><h2>Formula</h2><p>\\(\\mine\\)</p></section>',
  closing: '<section class="closing"><h2>Thanks</h2></section>',
  appendix: '<section class="section"><h2>Proofs</h2></section>',
  last: '<section><h2>Last</h2><p>In the appendix</p></section>',
};
const SHADE = '<section><h2>Shade</h2><svg width="1" height="1"><linearGradient id="shade"><stop stop-color="red"/></linearGradient></svg></section>';
const NEW = '<section><h2>New</h2></section>';
const figure = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/></svg>`;
const deckWith = (slides) => blankDeckHtml('Keys').replace(/(<div class="slides">)[^]*?(<\/section>\s*<\/div>)/, (_, open) => `${open}\n${Object.values(slides).join('\n')}\n</div>`);
const CHANGES = {
  'a theorem inserted before the others': [({ words, ...rest }) => ({ words, new: `<section>${theorem('New')}</section>`, ...rest }), ['new', 'first', 'second']],
  'a theorem deleted': [({ first, ...rest }) => rest, ['second']],
  'a theorem moved to the front': [({ second, ...rest }) => ({ second, ...rest }), ['first', 'second']],
  'a chapter with another name': [(all) => ({ ...all, chapter: all.chapter.replace('one', 'two') }), ['chapter', 'second', 'outline', 'script', 'plot', 'figure', 'gradient', 'formula']],
  'a slide moved into a chapter': [({ words, ...rest }) => { const { last, ...others } = rest; return { ...others, words, last }; }, ['words']],
  'a chapter inserted into the appendix': [({ appendix, ...rest }) => { const { last, ...others } = rest; return { ...others, more: '<section class="section"><h2>More</h2></section>', appendix, last }; }, ['more', 'appendix', 'last', 'outline']],
  'a script of a plot on another slide': [(all) => ({ ...all, script: all.script.replace(plot(1), plot(0.2)) }), ['script', 'plot']],
  'a gradient defined on another slide': [(all) => ({ ...all, figure: SHADE }), ['figure', 'gradient']],
  'a gradient defined on a slide far away': [({ words, ...rest }) => ({ words: SHADE, ...rest }), ['words', 'gradient']],
  'a macro defined on another slide': [(all) => ({ ...all, words: '<section><h2>Words</h2><p>\\(\\def\\mine{y}\\mine\\)</p></section>' }), 'all'],
  'a style on another slide': [(all) => ({ ...all, words: '<section><style>.slides h2 { color: red !important; }</style><h2>Words</h2></section>' }), 'all'],
  'the words of a slide': [(all) => ({ ...all, last: all.last.replace('In the', 'Still in the') }), ['last']],
  'a new slide': [({ last, ...rest }) => ({ ...rest, new: NEW, last }), ['new']],
  'the first slide deleted': [({ words, ...rest }) => rest, []],
};

function keys(t) {
  const { root } = folder(t);
  mkdirSync(join(root, 'figures'));
  writeFileSync(join(root, 'figures', 'a b.svg'), figure('green'));
  writeFileSync(join(root, 'preamble.tex'), '\\newtheorem{theorem}{Theorem}\n\\newtheorem{lemma}[theorem]{Lemma}\n\\newcommand{\\mine}{x}\n');
  const talk = { root, theme: 'a', poster: false };
  const keysOf = (html, more = {}) => pictureKeys(pictured(html), { ...talk, ...more });
  return { root, keysOf };
}

test('the key of a picture covers what its slide shows of the other slides, and no slide besides these is rendered again', (t) => {
  const { root, keysOf } = keys(t);
  const before = keysOf(deckWith(SLIDES));
  const kept = new Set(before);
  assert.equal(kept.size, Object.keys(SLIDES).length);
  for (const [what, [change, stale]] of Object.entries(CHANGES)) {
    const slides = change(SLIDES);
    const names = Object.keys(slides);
    const now = keysOf(deckWith(slides));
    assert.deepEqual(names.filter((_, i) => !kept.has(now[i])).sort(), (stale === 'all' ? names : stale).toSorted(), what);
  }
  const stale = (html, more) => keysOf(html, more).filter((key) => !kept.has(key)).length;
  const deck = deckWith(SLIDES);
  assert.equal(stale(withCover(deck, 3)), 0, 'the chosen cover');
  assert.equal(stale(deck.replace('</head>', '<style>h2 { color: red; }</style></head>')), kept.size, 'the document around the slides');
  assert.equal(stale(deck, { theme: 'b' }), kept.size, 'the theme');
  assert.equal(stale(deck, { poster: true }), kept.size, 'the kind of the talk');
  const file = (name, content) => (mkdirSync(dirname(join(root, name)), { recursive: true }), writeFileSync(join(root, name), content));
  const place = Object.keys(SLIDES).indexOf('figure');
  file('figures/new.png', 'new');
  assert.deepEqual(keysOf(deck), before, 'an image that no slide names');
  file('figures/a b.svg', figure('blue'));
  assert.deepEqual(keysOf(deck).flatMap((key, i) => (kept.has(key) ? [] : [i])), [place], 'an image that one slide names');
  file('talk.css', '.slides { background: url("figures/a%20b.svg"); }');
  const styled = keysOf(deck);
  file('figures/a b.svg', figure('yellow'));
  assert.ok(keysOf(deck).every((key, i) => key !== styled[i]), 'an image that a style sheet of the talk names');
  file('talk.css', '');
  file('talk.js', "document.body.style.background = 'url(figures/n' + 'ew.png)'");
  const scripted = keysOf(deck);
  file('figures/new.png', 'newer');
  assert.ok(keysOf(deck).every((key, i) => key !== scripted[i]), 'an image whose name is built by a script');
});

test('the content of a theme is in its fingerprint, and the times of its files are not', async (t) => {
  const themes = await Promise.all(
    [['h2 {}', 1], ['h2 {}', 2], ['h1 {}', 1]].map(async ([css, seconds]) => {
      const base = mkdtempSync(join(tmpdir(), 'slides-theme-'));
      t.after(() => rmSync(base, { recursive: true, force: true }));
      mkdirSync(join(base, 'theme'));
      writeFileSync(join(base, 'theme', 'beeson.css'), css);
      utimesSync(join(base, 'theme', 'beeson.css'), seconds, seconds);
      return themeFingerprint({ theme: join(base, 'theme'), brand: join(base, 'brand') });
    }),
  );
  assert.equal(themes[0], themes[1]);
  assert.notEqual(themes[0], themes[2]);
});

test('one key never stands for two pictures, however the slides of a deck are changed', { timeout: 240_000 }, async (t) => {
  const { preview, root } = verifier(t);
  const { root: files, keysOf } = keys(t);
  cpSync(files, root, { recursive: true });
  rmSync(join(root, 'tex.js'));
  const pictures = new Map();
  const seen = new Map();
  const shown = {
    'a theorem inserted before the others': 'second',
    'a chapter with another name': 'outline',
    'a slide moved into a chapter': 'words',
    'a chapter inserted into the appendix': 'last',
    'a script of a plot on another slide': 'plot',
    'a gradient defined on another slide': 'gradient',
    'a gradient defined on a slide far away': 'words',
    'a macro defined on another slide': 'formula',
    'a style on another slide': 'last',
  };
  for (const what of ['the deck', ...Object.keys(shown)]) {
    const slides = CHANGES[what]?.[0](SLIDES) ?? SLIDES;
    const names = Object.keys(slides);
    const html = deckWith(slides);
    const at = keysOf(html);
    await preview(names.map((_, i) => i + 1), (slide, image) => {
      const key = at[slide - 1];
      const picture = image.toString('base64');
      assert.ok((pictures.get(key) ?? picture) === picture, `${what}: the picture of the slide ${names[slide - 1]} changes, and its key does not`);
      pictures.set(key, picture);
      seen.set(`${what} ${names[slide - 1]}`, picture);
    }, html);
  }
  for (const [what, slide] of Object.entries(shown)) assert.ok(seen.get(`${what} ${slide}`) !== seen.get(`the deck ${slide}`), `${what} does not change the slide ${slide}, hence nothing is tested`);
});

test('a home page is served its cover before the slides of another talk, and the stopped run goes on where it was', async (t) => {
  const { talk, boot, state, runs, until } = store(t, ['a', 'b', 'c'], { quietMs: 60_000 });
  const other = store(t, ['x', 'y']).talk;
  const thumbs = boot();
  const order = [];
  state.act = (run, slide) => {
    order.push(`${run.mode} ${slide}`);
    if (order.length === 2) assert.equal(thumbs.coverPicture({ ...other, id: 'p2' }, 'light', '0'), null);
  };
  thumbs.slides(talk, 'dark');
  await until(() => !thumbs.working && runs.length === 3, 'the stopped run did not go on');
  assert.deepEqual(runs.map(({ mode, slides, stopped }) => [mode, slides, stopped]), [
    ['dark', ['a'], true],
    ['light', ['x'], false],
    ['dark', ['b', 'c'], false],
  ]);
});

test('a cover that a page still asks for is rendered before the covers that no page asks for any more', async (t) => {
  const { boot, state, runs, until } = store(t, ['a'], { quietMs: 60_000, askedMs: 200 });
  const [first, left, asked, late] = ['first', 'left', 'asked', 'late'].map((name) => ({ ...store(t, [name]).talk, id: name }));
  const thumbs = boot();
  state.act = async (run) => {
    if (runs.length > 1) return;
    await new Promise((done) => setTimeout(done, 300));
    for (const talk of [late, asked]) thumbs.coverPicture(talk, 'dark', '');
  };
  for (const talk of [first, left, asked]) thumbs.coverPicture(talk, talk === left ? 'light' : 'dark', '');
  await until(() => !thumbs.working && runs.length === 4, 'the covers were not rendered');
  assert.deepEqual(runs.map(({ slides }) => slides[0]), ['first', 'asked', 'late', 'left']);
});

test('an edit stops the pictures that are rendered after a save, and they are rendered once the edits pause', async (t) => {
  const { talk, boot, state, write, until, runs, drawn } = store(t, ['a', 'b']);
  const thumbs = boot();
  state.act = (run, slide) => {
    if (runs.length > 1 || slide !== 2) return;
    write('a', 'B');
    thumbs.edited(talk.id, talk.themeVersion);
  };
  thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.working && runs.length === 3, 'the pictures were not rendered after the edit');
  assert.deepEqual(drawn(), ['dark a', 'dark B', 'light a B']);
});

test('a changed file stops the pictures that are rendered after a save, and a file that no slide shows does not', async (t) => {
  const { talk, root, boot, state, until, runs, drawn } = store(t, ['a', 'b']);
  const thumbs = boot();
  const stopped = () => thumbs.running.stop.signal.aborted;
  state.act = async (run, slide) => {
    if (runs.length > 1) return;
    writeFileSync(join(root, slide === 1 ? 'media/unused.png' : 'talk.css'), 'h2 { color: red; }');
    thumbs.returned(talk.id, talk.themeVersion);
    if (slide === 2) return until(stopped, 'the pictures of the old style sheet are not stopped');
    await until(() => thumbs.queue.has('p1-dark'), 'the new file was not seen');
    assert.equal(stopped(), false, 'a file that no slide shows stops the pictures');
  };
  thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.working && runs.length === 3, 'the pictures were not rendered after the change');
  assert.deepEqual(drawn().sort(), ['dark a', 'dark a b', 'light a b']);
});

test('pictures after a save wait while the server is busy, and a picture that a person waits for does not', async (t) => {
  const state = { busy: true, asks: 0 };
  const busy = () => (state.asks++, state.busy);
  const { talk, boot, until, runs, state: draw } = store(t, ['a', 'b'], { busy, patienceMs: 60_000 });
  const thumbs = boot();
  const waits = async () => {
    const from = state.asks;
    await until(() => state.asks > from + 2, 'the pictures do not wait');
  };
  thumbs.edited(talk.id, talk.themeVersion);
  await waits();
  assert.equal(runs.length, 0, 'a picture was rendered while the server was busy');
  thumbs.slides(talk, 'dark');
  await until(() => runs[0]?.slides.length === 2, 'the slides of Set Cover wait');
  await waits();
  assert.equal(runs.length, 1, 'a picture was rendered while the server was busy');
  draw.act = (run, slide) => {
    if (slide === 1) state.busy = true;
  };
  state.busy = false;
  await until(() => runs[1]?.slides.length === 1, 'the pictures wait although the server is not busy');
  await waits();
  assert.deepEqual(runs[1].slides, ['a'], 'a picture was rendered while the server was busy');
  thumbs.coverPicture({ ...talk, themeVersion: '1.1.0', theme: 'b' }, 'dark', '');
  await until(() => runs[2]?.slides.length === 1, 'the cover of the home page waits');
  draw.act = null;
  state.busy = false;
  await until(() => !thumbs.working, 'the rest was not rendered');
});

test('pictures after a save that are not displayed yet are stopped by a request, and they are rendered once the server is idle', async (t) => {
  const { talk, boot, until, runs, state, drawn, files } = store(t, ['a', 'b'], { busy: () => loading, patienceMs: 60_000 });
  const thumbs = boot();
  let loading = false;
  state.act = async (run) => {
    if (runs.length > 1 || run.slides.length) return;
    loading = true;
    await until(() => thumbs.running.stop.signal.aborted, 'the loading pictures are not stopped');
    setTimeout(() => (loading = false));
  };
  thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.working && files() === 4, 'the pictures were not rendered once the server was idle');
  assert.deepEqual(drawn().sort(), ['dark ', 'dark a b', 'light a b']);
});

test('on a server that is always busy the pictures after a save are rendered one by one', async (t) => {
  const { talk, boot, until, files } = store(t, ['a', 'b'], { busy: () => true, patienceMs: 1 });
  boot().edited(talk.id, talk.themeVersion);
  await until(() => files() === 4, 'the pictures wait without an end');
});

test('no picture is rendered for a request that arrives after the pictures are closed', async (t) => {
  const { talk, boot, runs, state, until } = store(t, ['a', 'b']);
  const thumbs = boot();
  state.act = (run, slide) => slide === 2 && thumbs.close();
  thumbs.slides(talk, 'dark');
  await until(() => !thumbs.working, 'the running pictures are not stopped');
  assert.deepEqual(runs.map(({ slides, stopped }) => [slides, stopped]), [[['a'], true]]);
  assert.equal(thumbs.coverPicture(talk, 'light', ''), null);
  thumbs.slides(talk, 'light');
  thumbs.edited(talk.id, talk.themeVersion);
  assert.deepEqual([thumbs.queue.size, thumbs.quiet.size, thumbs.working, runs.length], [0, 0, false, 1]);
});

test('a talk without a deck is not asked for its pictures again', async (t) => {
  const { talk, root, boot, until } = store(t, ['a']);
  rmSync(join(root, 'index.html'));
  const thumbs = boot();
  assert.equal(thumbs.cover(talk), null);
  assert.equal(thumbs.quiet.size, 0);
  thumbs.edited(talk.id, talk.themeVersion);
  await until(() => !thumbs.quiet.size && !thumbs.queue.size && !thumbs.working && thumbs.media.size + thumbs.decks.size === 0, 'the pictures of a talk without a deck are asked for again');
});

test('a save after an upgrade of the theme renders with the new theme', async (t) => {
  const { talk, boot, until, runs } = store(t, ['a']);
  const thumbs = boot();
  thumbs.edited(talk.id, '1.0.0');
  thumbs.returned(talk.id, '1.1.0');
  await until(() => !thumbs.working && runs.length === 2, 'nothing was rendered');
  assert.equal('old' in thumbs.cover({ ...talk, themeVersion: '1.1.0', theme: 'b' }), false);
  assert.equal(thumbs.cover(talk).old !== undefined, true);
});

test('a slide that cannot be rendered is tried again after the retry delay, and the other slides are not held up by it', async (t) => {
  const { talk, boot, state, until, runs, drawn, texts } = store(t, ['a', 'b', 'c'], { quietMs: 60_000, retryMs: 60_000 });
  const thumbs = boot();
  let broken = true;
  state.act = (_run, slide) => {
    if (broken && slide === 2) throw new Error('the slide was not displayed');
  };
  thumbs.slides(talk, 'dark');
  await until(() => !thumbs.working && runs.length === 2, 'the other slides were not rendered');
  assert.deepEqual(drawn(), ['dark a', 'dark c']);
  thumbs.slides(talk, 'dark');
  await until(() => !thumbs.working, 'the queue is not empty');
  assert.deepEqual(drawn(), [], 'a failed picture is rendered again at once');
  broken = false;
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 60_000);
  assert.deepEqual(texts(thumbs), ['dark a', null, 'dark c']);
  await until(() => !thumbs.working && runs.length > 0, 'the failed picture was not tried again');
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', 'dark c']);
});

test('a picture is read by its key alone, and a key names no other file', async (t) => {
  const { talk, root, boot, saved } = store(t, ['a', 'b']);
  const thumbs = boot();
  await saved(thumbs);
  const [{ at }] = thumbs.slides(talk, 'dark').slides;
  rmSync(root, { recursive: true });
  assert.equal(String(thumbs.picture(talk.id, 'dark', at).image), 'dark a');
  assert.equal(thumbs.picture('p2', 'dark', at), null);
  for (const key of ['', '1', '../talk/index.html', `${at}/`, `${at.slice(0, -3)}../`]) assert.equal(thumbs.picture(talk.id, 'dark', key), null, key);
  assert.equal(thumbs.slides(talk, 'dark'), null);
  assert.equal(thumbs.cover(talk), null);
});

test('the pictures of an earlier version and of a deleted talk are removed', async (t) => {
  const { talk, cache, boot, saved, files } = store(t, ['a', 'b']);
  mkdirSync(cache);
  for (const name of ['p1-dark.jpg', 'p1-dark.jpg.stamp', 'p1-light-2.jpg', 'p2-dark.jpg']) writeFileSync(join(cache, name), '');
  const thumbs = boot();
  await saved(thumbs);
  assert.equal(files(), 5);
  thumbs.remove(talk.id);
  assert.deepEqual(readdirSync(cache), ['p2-dark.jpg']);
});

test('the slides of a deck are found in linear time, however many tags are left open or closed without an opening', () => {
  const deck = `<div class="slides"><section>${'<a>'.repeat(50_000)}${'</b>'.repeat(50_000)}</section><section>two</section></div>`;
  const started = performance.now();
  const { coords } = deckSlides(deck);
  assert.ok(performance.now() - started < 5000, `${Math.round(performance.now() - started)} ms`);
  assert.deepEqual(coords, [
    [0, 0],
    [1, 0],
  ]);
  assert.deepEqual(
    deckSlides('<div class="slides"><section><p>a</section><section><section><b>x</section><section>y</section></section><section>z</div>').coords,
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [2, 0],
    ],
  );
});

function verifier(t, checkMs, thumbnailMs) {
  const base = mkdtempSync(join(tmpdir(), 'slides-verify-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const config = loadConfig(
    {},
    {
      host: '127.0.0.1',
      port: 0,
      dataDir: join(base, 'data'),
      repoRoot: REPO_ROOT,
      devAuth: true,
      secureCookies: false,
      warmChromeTabs: 1,
      warmChromeIdleMs: 0,
    },
  );
  const session = { root: join(base, 'talk'), authority: { text: '', version: '' } };
  mkdirSync(session.root);
  writeFileSync(join(session.root, 'tex.js'), '');
  const verify = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session), themeIn: (_dir, version) => resolveTheme(config, version) }, () => {}, undefined, undefined, checkMs, thumbnailMs);
  t.after(() => verify.close());
  const check = (text, version) => {
    session.authority = { text, version };
    return verify.check({ projectId: 'p', projectSlug: 'p', themeVersion: config.currentThemeVersion });
  };
  const preview = (slides, keep, html, signal) => verify.thumbnails(session.root, config.currentThemeVersion, 'dark', false, slides, keep, html, signal);
  return Object.assign(check, { verify, preview, root: session.root });
}

test('a check stops the pictures that are rendered, and they go on after it', async (t) => {
  const check = verifier(t);
  const blank = blankDeckHtml('Verify');
  const stop = new AbortController();
  const kept = [];
  let first;
  const started = new Promise((done) => (first = done));
  const previews = check.preview(Array.from({ length: 10_000 }, (_, i) => (i % 2) + 1), (slide) => first(kept.push(slide)), blank, stop.signal);
  await started;
  const checking = check(blank, 'blank');
  await new Promise((done) => setImmediate(done));
  const before = kept.length;
  const result = await checking;
  assert.deepEqual(result.slidesChecked, [1, 2]);
  assert.equal(kept.length, before, 'pictures were rendered during the check');
  await new Promise((done) => (first = done));
  assert.equal(kept[before], (before % 2) + 1, 'a slide was left out or rendered twice');
  stop.abort();
  await previews;
});

test('pictures are rendered by a Chrome of the lowest priority, and a check by one of the usual priority', async (t) => {
  const check = verifier(t);
  await check.preview([1], () => {}, blankDeckHtml('Verify'));
  const chromes = () =>
    execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
      .split('\n')
      .map((row) => row.trim().split(/\s+/).map(Number))
      .filter(([pid, parent]) => parent === process.pid && pid !== process.pid)
      .flatMap(([pid]) => {
        try {
          return getPriority(pid);
        } catch {
          return [];
        }
      })
      .sort((a, b) => a - b);
  assert.deepEqual(chromes(), [19]);
  await check(blankDeckHtml('Verify'), 'blank');
  assert.deepEqual(chromes(), [getPriority(), 19]);
});

test('nothing on a slide is animated while its picture is taken', async (t) => {
  const { preview } = verifier(t);
  const pictures = [];
  const moving = '<style>@media (prefers-reduced-motion: no-preference) { .slides h1, .slides h2 { visibility: hidden; } }</style>';
  for (const html of [blankDeckHtml('Verify'), blankDeckHtml('Verify').replace('</head>', `${moving}</head>`)]) {
    await preview([2], (_slide, picture) => pictures.push(picture.toString('base64')), html);
  }
  assert.equal(pictures[0], pictures[1]);
});

test('a picture that is stopped or late frees its page, also in a browser that leaves the calls of a closed page unanswered', async (t) => {
  for (const late of [false, true]) {
    const { verify, preview } = verifier(t, undefined, late ? 50 : undefined);
    const never = () => new Promise(() => {});
    const seen = { open: 0, closed: 0 };
    let loading;
    const loads = new Promise((done) => (loading = done));
    const goto = () => (loading(), never());
    const newPage = async () => (seen.open++, { errors: [], send: async () => ({}), goto, evaluate: never, waitFor: never, screenshot: never, close: async () => void seen.closed++ });
    verify.previewing.browser = { newPage, close: async () => {} };
    const stop = new AbortController();
    const running = preview([1], () => assert.fail('a picture was kept'), blankDeckHtml('Verify'), stop.signal);
    await loads;
    if (late) await assert.rejects(running, /the thumbnail was not displayed within \d+ s, hence it was stopped/);
    else {
      stop.abort();
      await running;
    }
    assert.equal(seen.open, 1);
    assert.ok(seen.closed > 0, 'the page is left open');
    assert.equal(verify.active, 0);
  }
});

test('a deck that shows more slides than its source has sections is not checked, and the result names both counts', async (t) => {
  const check = verifier(t);
  const more = blankDeckHtml('Verify').replace(
    '<script src="theme/vendor/reveal/reveal.js">',
    `<script>document.querySelector('.slides').append(...Array.from({ length: 5000 }, () => document.createElement('section')))</script>\n<script src="theme/vendor/reveal/reveal.js">`,
  );
  const result = await check(more, 'more');
  assert.deepEqual(result.problems, [
    { slide: 1, kind: 'slides', text: 'reveal.js shows 5002 slides, and the source of the deck has 2 sections, hence the deck was not checked' },
  ]);
  assert.deepEqual(result.slidesChecked, []);
});

test('an export is stopped after 90 minutes and a check after 30 minutes, which is about 3 times what the largest talk needs', () => {
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(tmpdir(), 'slides-deadlines'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false });
  assert.equal(config.exportTimeoutMs, 90 * 60_000);
  assert.equal(CHECK_MS, 30 * 60_000);
});

test('a check that does not finish by its deadline fails with a clear message, and the next check runs', async (t) => {
  const check = verifier(t, 3000);
  const blank = blankDeckHtml('Verify');
  const stuck = blank.replace('<script>Beeson.start({});</script>', '');
  assert.notEqual(stuck, blank);
  const started = Date.now();
  await assert.rejects(check(stuck, 'stuck'), /the check did not finish within 3 s, hence it was stopped/);
  assert.ok(Date.now() - started < 60_000);
  const result = await check(blank, 'blank');
  assert.equal(result.totalSlides, 2);
  assert.deepEqual(
    result.problems.filter((problem) => problem.kind === 'slides'),
    [],
  );
});
