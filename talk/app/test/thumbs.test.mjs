import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { projectTex } from '../server/exports.ts';
import { blankDeckHtml } from '../server/files.ts';
import { resolveTheme } from '../server/themes.ts';
import { CHECK_MS, deckSlides, Thumbs, WarmVerifier } from '../server/verify.ts';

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

test('a thumbnail is rendered again once a file of its talk changes, not only its index.html', async (t) => {
  const { root, cache } = folder(t);
  let drawn = 0;
  const thumbs = new Thumbs(cache, async () => Buffer.from(`image ${++drawn}`));
  assert.equal(thumbs.get('p1', root, '1.0.0', 'dark'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'dark').image), 'image 1');
  writeFileSync(join(root, 'media', 'orbit.png'), 'a new picture');
  assert.equal(thumbs.get('p1', root, '1.0.0', 'dark'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'dark').image), 'image 2');
});

test('the revision of a thumbnail is that of the files on disk, also after a request that came before an edit was written', async (t) => {
  const { root, cache } = folder(t);
  const thumbs = new Thumbs(cache, async () => Buffer.from('image'));
  thumbs.get('p1', root, '1.0.0', 'dark');
  await settle();
  const { rev } = thumbs.get('p1', root, '1.0.0', 'dark');
  assert.equal(thumbs.revOf(root, '1.0.0'), rev);
  assert.notEqual(thumbs.revOf(root, '1.1.0'), rev);
  writeFileSync(join(root, 'index.html'), HTML.replace('inside', 'edited'));
  const written = thumbs.revOf(root, '1.0.0');
  assert.notEqual(written, rev);
  thumbs.get('p1', root, '1.0.0', 'dark');
  await settle();
  assert.equal(thumbs.get('p1', root, '1.0.0', 'dark').rev, written);
  rmSync(join(root, 'index.html'));
  assert.equal(thumbs.revOf(root, '1.0.0'), null);
});

test('a thumbnail that failed is tried again after the retry delay, not refused for the life of the server', async (t) => {
  const { root, cache } = folder(t);
  let calls = 0;
  const thumbs = new Thumbs(cache, async () => {
    if (++calls === 1) throw new Error('Chrome did not start');
    return Buffer.from('image');
  }, () => {}, 50);
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  await settle();
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  assert.equal(calls, 1, 'a failed thumbnail is drawn again at once');
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'light').image), 'image');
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

function verifier(t, checkMs) {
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
  const verify = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session), themeIn: (_dir, version) => resolveTheme(config, version) }, () => {}, undefined, undefined, checkMs);
  t.after(() => verify.close());
  const check = (text, version) => {
    session.authority = { text, version };
    return verify.check({ projectId: 'p', projectSlug: 'p', themeVersion: config.currentThemeVersion });
  };
  return check;
}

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
