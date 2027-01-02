import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { projectTex } from '../server/exports.ts';
import { blankDeckHtml } from '../server/files.ts';
import { pictured, pictureKeys } from '../server/picture.ts';
import { Thumbs } from '../server/thumbs.ts';
import { deckSlides, withCover } from '../server/verify.ts';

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

