import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { projectTex } from '../server/exports.ts';
import { blankDeckHtml } from '../server/files.ts';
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
      keep(slide, Buffer.from(`${mode} ${text}`));
      run.slides.push(text);
    }
  };
  const talk = { id: 'p1', root, themeVersion: '1.0.0', poster: false };
  const boot = () => {
    const thumbs = new Thumbs(cache, render, (id, themeVersion) => ({ ...talk, id, themeVersion }), () => {}, { quietMs: 20, ...options });
    t.after(() => thumbs.close());
    return thumbs;
  };
  const write = (...next) => writeFileSync(join(root, 'index.html'), deckOf(...next));
  write(...slides);
  const drawn = () => runs.splice(0).map(({ mode, slides: texts }) => `${mode} ${texts.join(' ')}`);
  const until = async (done, what) => {
    for (const end = Date.now() + 5000; !done(); await new Promise((next) => setTimeout(next, 5))) assert.ok(Date.now() < end, what);
  };
  const files = () => readdirSync(cache).filter((name) => name.endsWith('.jpg')).length;
  const saved = async (thumbs, themeVersion = talk.themeVersion) => {
    thumbs.edited(talk.id, themeVersion);
    const ready = () => ['dark', 'light'].every((mode) => thumbs.slides({ ...talk, themeVersion }, mode).slides.every((slide) => !('old' in slide)));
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
  assert.deepEqual(thumbs.cover(talk), before[2]);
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
  writeFileSync(join(root, 'media', 'orbit.png'), 'a new picture');
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', null, 'dark c']);
  assert.equal(String(thumbs.picture(talk.id, 'dark', thumbs.cover(talk).old).image), 'dark a');
  thumbs = boot();
  assert.deepEqual(texts(thumbs), ['dark a', 'dark b', null, 'dark c']);
  assert.deepEqual(texts(thumbs, 'dark', { ...talk, themeVersion: '1.1.0' }), ['dark a', 'dark b', null, 'dark c']);
  await until(() => release, 'no picture was asked for');
  runs.length = 0;
  state.act = null;
  release();
  await saved(thumbs);
  assert.deepEqual(texts(thumbs), ['dark a', 'dark B', 'dark new', 'dark c']);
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

test('a save after an upgrade of the theme renders with the new theme', async (t) => {
  const { talk, boot, until, runs } = store(t, ['a']);
  const thumbs = boot();
  thumbs.edited(talk.id, '1.0.0');
  thumbs.returned(talk.id, '1.1.0');
  await until(() => !thumbs.working && runs.length === 2, 'nothing was rendered');
  assert.equal('old' in thumbs.cover({ ...talk, themeVersion: '1.1.0' }), false);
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
  const verify = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session) }, () => {}, undefined, undefined, checkMs, thumbnailMs);
  t.after(() => verify.close());
  const check = (text, version) => {
    session.authority = { text, version };
    return verify.check({ projectId: 'p', projectSlug: 'p', themeVersion: config.currentThemeVersion });
  };
  const preview = (slides, keep, html, signal) => verify.thumbnails(session.root, config.currentThemeVersion, 'dark', false, slides, keep, html, signal);
  return Object.assign(check, { verify, preview });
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
    verify.browser = { newPage, close: async () => {} };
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
