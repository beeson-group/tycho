import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { devSignIn } from '../server/auth.ts';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const GITHUB = { githubClientId: 'id', githubClientSecret: 'secret', devAuth: false, deckPort: 0 };
const LANDING = /id="engraving"/;
const APP = /<div id="root">/;
const QUIET = `document.getAnimations().every(({ playState }) => playState !== 'running')`;
const until = async (evaluate, expression) => {
  for (const start = Date.now(); !(await evaluate(expression)); await new Promise((done) => setTimeout(done, 50)))
    if (Date.now() - start > 30_000) throw new Error(`timed out waiting for ${expression}`);
};
const openedDeck = async (page) => {
  const deck = await page.frame('/landing/template/');
  await until(deck, '!!window.Reveal?.isReady?.()');
  return deck;
};
const SLIDE = (n) => `document.querySelector('main').dataset.slide === '${n}'`;

async function boot(t, extra = GITHUB) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-landing-test-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, secureCookies: false, idleEvictMs: 0, ...extra });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const session = async () => (await devSignIn({ login: 'alice', isOrgMember: true }, config, running.store)).sessionCookie.split(';')[0];
  return { ...running, session };
}

async function open(t, options) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  return browser.newPage({ width: 1440, height: 900, motion: false, ...options });
}

test('a person who is not signed in gets the landing page at / and /login, and everybody else gets the app', async (t) => {
  const running = await boot(t);
  const get = (path, cookie = '') => fetch(`${running.url}${path}`, { headers: { cookie } });
  for (const path of ['/', '/login', '/login?invite=abc']) {
    const page = await get(path);
    assert.match(await page.text(), LANDING, path);
    assert.equal(page.headers.get('cache-control'), 'no-store', path);
    assert.match(await (await get(path, 'slides_session=gone')).text(), LANDING, `${path} with a session that is gone`);
    assert.match(await (await get(path, await running.session())).text(), APP, `${path} with a session`);
  }
  assert.match(await (await get('/project/abc')).text(), APP);
  const webDistDir = mkdtempSync(join(tmpdir(), 'tycho-talk-landing-test-'));
  t.after(() => rmSync(webDistDir, { recursive: true, force: true }));
  writeFileSync(join(webDistDir, 'index.html'), '<div id="root">');
  const without = await boot(t, { ...GITHUB, webDistDir });
  for (const path of ['/', '/login']) assert.match(await (await fetch(`${without.url}${path}`)).text(), APP, `${path} while the landing page is missing`);
  const local = await boot(t, { devAuth: true });
  for (const path of ['/', '/login']) assert.match(await (await fetch(`${local.url}${path}`)).text(), APP, `${path} of a server with the local sign-in`);
});

test('the files of the landing page are kept for a year, sent in the ranges that Safari asks for, and never replaced by the app', async (t) => {
  const running = await boot(t);
  const html = await (await fetch(`${running.url}/`)).text();
  const moon = `${running.url}${/\/landing\/luna-[^"]+/.exec(html)[0]}`;
  const whole = await fetch(moon);
  const bytes = Buffer.from(await whole.arrayBuffer());
  assert.match(whole.headers.get('cache-control'), /max-age=31536000, immutable/);
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  const deck = await fetch(`${running.url}/landing/template/index.html`);
  assert.equal(deck.headers.get('cache-control'), 'no-cache');
  const again = await fetch(deck.url, { headers: { 'if-none-match': deck.headers.get('etag') } });
  assert.deepEqual([again.status, await again.text()], [304, '']);
  const part = await fetch(moon, { headers: { range: 'bytes=10-19' } });
  assert.deepEqual([part.status, part.headers.get('content-range'), part.headers.get('content-encoding')], [206, `bytes 10-19/${bytes.length}`, null]);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(10, 20));
  const past = await fetch(moon, { headers: { range: `bytes=${bytes.length}-` } });
  assert.deepEqual([past.status, past.headers.get('content-range')], [416, `bytes */${bytes.length}`]);
  assert.equal((await fetch(`${running.url}/landing/gone.webp`)).status, 404);
});

test(
  'the sign-in of the landing page keeps an invitation, displays an error as text, and follows a sign-in in another tab',
  { timeout: 120_000 },
  async (t) => {
    const running = await boot(t);
    const page = await open(t, { width: 390, height: 844 });
    const login = `new URL(document.querySelector('#login').href)`;
    const message = `document.querySelector('#message').value`;
    await page.goto(`${running.url}/`);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    assert.deepEqual(await page.evaluate(`[${login}.pathname, ${login}.search, ${message}]`), ['/api/auth/github', '', '']);
    await page.goto(`${running.url}/login?invite=a%26b`);
    await page.waitFor(`${message} !== ''`);
    assert.deepEqual(await page.evaluate(`[${login}.pathname, ${login}.searchParams.get('invite'), ${message}]`), [
      '/api/auth/github',
      'a&b',
      'You are invited. Sign in with GitHub to accept.',
    ]);
    const refused = 'membership in the group organization or an invite is required';
    for (const error of [refused, '<img src=x>']) {
      await page.goto(`${running.url}/login?error=${encodeURIComponent(error)}`);
      await page.waitFor(`${message} !== ''`);
      assert.deepEqual(await page.evaluate(`[${message}, document.querySelectorAll('#message *').length, document.documentElement.scrollWidth]`), [
        error,
        0,
        390,
      ]);
    }
    await page.evaluate(`document.cookie = ${JSON.stringify(`${await running.session()}; path=/`)}`);
    await page.evaluate(`new BroadcastChannel('tycho-talk-account').postMessage('alice')`);
    await page.waitFor(`!!document.querySelector('.browser')`);
  },
);

test('every slide of the landing page works, its diagram stays as it was left, and nothing moves when its values change', { timeout: 180_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.goto(`${running.url}/`);
  await page.waitFor(`!!document.querySelector('.theme-switch')`);
  await page.evaluate('document.fonts.ready.then(() => true)');
  const next = async (n) => {
    await page.evaluate(`document.querySelector('#next').click()`);
    await page.waitFor(`${SLIDE(n)} && ${QUIET}`);
  };
  const places = (...queries) =>
    page.evaluate(
      `${JSON.stringify(queries)}.map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })`,
    );
  const mouse = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });

  const mode = await page.evaluate('document.documentElement.dataset.theme');
  const cover = ['#login', '.mark', '#next', '#number', '.theme-switch', '#present'];
  const before = await places(...cover);
  await page.evaluate(`document.querySelector('.theme-switch').click()`);
  await page.waitFor(`document.documentElement.dataset.theme !== '${mode}' && !document.getAnimations().length`);
  assert.deepEqual(await places(...cover), before);

  const [[x, y, width, height]] = await places('#word');
  const from = [x + width / 2, y + height / 2];
  await page.evaluate(`navigator.vibrate = (ms) => (window.vibrated = (window.vibrated ?? 0) + ms) > 0`);
  await mouse('mousePressed', ...from);
  await mouse('mouseMoved', from[0] + 90, from[1] + 70);
  assert.deepEqual(await places('#word'), [[x + 90, y + 70, width, height]]);
  await mouse('mouseMoved', from[0] + 6, from[1] - 5);
  await mouse('mouseReleased', from[0] + 6, from[1] - 5);
  assert.deepEqual(await places('#word', ...cover), [[x, y, width, height], ...before]);
  assert.equal(await page.evaluate('window.vibrated'), 10);

  await next(1);
  const controls = ['#play', '#ecc', '#next', '#sources h2', '#html p'];
  const placed = await places(...controls);
  const diagram = `(() => { const { orbit, eccentricity, view } = document.querySelector('#areas').dataset; return [orbit, Number(eccentricity), view]; })()`;
  for (const value of [0, 0.0167, 0.07, 0.75, 0.3]) {
    await page.evaluate(
      `(() => { const slider = document.querySelector('#ecc'); slider.value = ${value}; slider.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
    assert.deepEqual(await page.evaluate(diagram), ['moon', value, '2d']);
    assert.deepEqual(await places(...controls), placed);
  }
  await page.evaluate(`document.querySelector('#play').click()`);
  assert.deepEqual(await places(...controls), placed);

  await next(2);
  await page.waitFor(`!!document.querySelector('#equation svg')`);
  const box = `document.querySelector('#tex textarea')`;
  const write = (tex) => page.evaluate(`${box}.value = String.raw\`${tex}\`, ${box}.dispatchEvent(new Event('input', { bubbles: true })), true`);
  const text = ['#sources h2', '#law', '#tex', '#next'];
  const still = await places(...text);
  await write('A_1 = A_2');
  await page.waitFor(`!!document.querySelector('#equation [data-mml-node=msub]')`);
  assert.deepEqual(await places(...text), still);
  await write('\\unknowncmd{x}');
  await page.waitFor(`${box}.getAttribute('aria-invalid') === 'true'`);
  assert.deepEqual(await places(...text), still);
  await write('x');
  await page.waitFor(`!${box}.hasAttribute('aria-invalid')`);

  const labels = () =>
    page.evaluate(
      `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done([...document.querySelectorAll('#areas i')].map((label) => label.style.transform)))))`,
    );
  const spin = async () => {
    await mouse('mousePressed', 1150, 300);
    for (const x of [1100, 900, 700]) await mouse('mouseMoved', x, 340);
    await mouse('mouseReleased', 700, 340);
    return labels();
  };
  const flat = await labels();
  assert.deepEqual(await spin(), flat, 'a flat diagram does not turn');

  await next(3);
  await page.waitFor(`document.querySelector('#lens').dataset.owner === 'you'`);
  assert.deepEqual(await page.evaluate(diagram), ['earth', 0.3, '3d']);
  const solid = await labels();
  assert.notDeepEqual(solid, flat);
  assert.deepEqual(await spin(), solid, 'the diagram does not turn under the lens');
  const title = `[...document.querySelectorAll('#lens textarea')].find((area) => area.value.startsWith('<h2>'))`;
  const agents = ['#agents h2', '#together', '#next'];
  const there = await places(...agents);
  await page.evaluate(`${title}.value = ${title}.value.replace('agents', 'you'), ${title}.dispatchEvent(new Event('input', { bubbles: true })), true`);
  assert.match(await page.evaluate(`document.querySelector('#agents h2').textContent`), /you$/);
  assert.deepEqual(await places(...agents), there);
  await page.evaluate(`document.querySelector('#prev').click()`);
  await page.waitFor(`${SLIDE(2)} && ${QUIET}`);
  assert.deepEqual(await page.evaluate(diagram), ['earth', 0.3, '3d']);
  await spin();
  const prev = async (n) => {
    await page.evaluate(`document.querySelector('#prev').click()`);
    await page.waitFor(`${SLIDE(n)} && ${QUIET}`);
  };
  await prev(1);
  const turned = await labels();
  assert.notDeepEqual(turned, solid, 'a drag turns the view');
  await prev(0);
  await next(1);
  assert.deepEqual(await labels(), turned, 'the view is kept');
  await next(2);
  await next(3);
  assert.deepEqual(await labels(), turned, 'the view is kept under the lens');

  await next(4);
  await next(5);
  const deck = await openedDeck(page);
  await page.waitFor(`!document.querySelector('#forward').disabled`, 30_000);
  assert.equal(await page.evaluate(`document.querySelector('#back').disabled`), true);
  await page.evaluate(`document.querySelector('#forward').click()`);
  await page.waitFor(`!document.querySelector('#back').disabled`);
  await page.evaluate(`document.querySelector('.theme-switch').click()`);
  await until(deck, `document.documentElement.dataset.theme === '${mode}'`);
  const count = await deck('Reveal.getTotalSlides()');
  await deck(`document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 69, key: 'e', bubbles: true }))`);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(await deck(`location.search.includes('edit')`), false);
  assert.ok(count > 5, `${count} slides`);
  for (let n = 0; n < count; n++) {
    await deck(`Reveal.slide(${n})`);
    await page.evaluate(`new Promise((done) => setTimeout(done, 200))`);
  }
  const lost = `performance.getEntriesByType('resource').filter((r) => r.responseStatus >= 400 || !r.name.startsWith(location.origin)).map((r) => r.name)`;
  for (const evaluate of [page.evaluate, deck]) assert.deepEqual(await evaluate(lost), []);
  assert.deepEqual(page.errors, []);
});

test('the HTML under the lens is read while it is typed, and nothing but words, text styles, and labels is taken from it', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.goto(`${running.url}/`);
  await page.evaluate(`document.querySelectorAll('nav > button')[3].click()`);
  await page.waitFor(`document.querySelector('#lens').dataset.owner === 'you'`);
  const write = (label, text, shown) =>
    page.evaluate(`(() => {
      const box = document.querySelector('textarea[aria-label="${label}"]');
      box.value = ${JSON.stringify(text)};
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return ${shown};
    })()`);
  const title = `document.querySelector('#agents h2').innerHTML`;
  for (const [text, shown] of [
    ['<h2>One<br>two</h2>', 'One<br>two'],
    ['<H2>One <em>two <b>three</em> four</h2> five', 'One <em>two <b>three</b></em> four'],
    ['<h2>a < b &amp; c &lt; d', 'a &lt; b &amp; c &lt; d'],
    ['<h2><img src=x onerror="lost = 1"><script>lost = 1</script><sup onclick="lost = 1">2</sup></h2>', 'lost = 1<sup>2</sup>'],
    ['<h3>gone</h3>', 'lost = 1<sup>2</sup>'],
  ])
    assert.equal(await write('HTML of the title', text, title), shown, text);
  const labels = `[...document.querySelectorAll('#areas i')].map((label) => label.className + ' ' + label.innerHTML).join()`;
  const figure = '<figure data-orbit="moon" data-view="2d" data-eccentricity="0.3"><i class="violet">B<sub>1</sub></i><p>x</p><i class="orange">C</i></figure>';
  assert.equal(await write('HTML of the diagram', figure, labels), 'violet B<sub>1</sub>,orange C');
  assert.equal(await page.evaluate(`document.querySelector('#areas').dataset.orbit + document.querySelector('#areas').dataset.eccentricity`), 'moon0.3');
  assert.equal(await page.evaluate(`typeof lost`), 'undefined');
  assert.deepEqual(page.errors, []);
});

