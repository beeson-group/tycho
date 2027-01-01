import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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

async function delayed(t, running, kind, edit = (html) => html) {
  const slow = createServer(async (req, res) => {
    const file = await fetch(`${running.url}${req.url}`);
    const type = file.headers.get('content-type');
    if (type.startsWith(kind)) await new Promise((done) => setTimeout(done, 300));
    res.writeHead(file.status, { 'Content-Type': type });
    const body = Buffer.from(await file.arrayBuffer());
    res.end(type.startsWith('text/html') ? edit(body.toString()) : body);
  });
  await new Promise((done) => slow.listen(0, '127.0.0.1', done));
  t.after(() => slow.close());
  return `http://127.0.0.1:${slow.address().port}/`;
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

test('the app goes to the landing page when nobody is signed in, and not when the server fails', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.goto(`${running.url}/project/abc`);
  await page.waitFor(`location.pathname === '/login' && !!document.querySelector('.theme-switch')`);

  const cookie = await running.session();
  await page.evaluate(`document.cookie = ${JSON.stringify(`${cookie}; path=/`)}`);
  await page.evaluate(`new BroadcastChannel('tycho-talk-account').postMessage('alice')`);
  await page.waitFor(`location.pathname === '/project/abc' && !!document.querySelector('#root')`);
  t.mock.method(running.store, 'whoami', () => Promise.reject(new Error('the store is away')));
  for (const path of ['/', '/login']) {
    await page.goto(`${running.url}${path}`);
    await page.waitFor(`!!document.querySelector('.login .btn')`);
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(await page.evaluate('location.pathname'), path);
  }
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

test('the address of the template deck cannot change its options, and its speaker view and editor are left out', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.goto(`${running.url}/landing/template/index.html?url=%6a%61vascript:alert(1)//&edit&theme=light`);
  await page.waitFor(`!!window.Reveal?.isReady?.()`);
  assert.deepEqual(await page.evaluate(`[location.search, Reveal.getConfig().url ?? null, typeof RevealNotes]`), ['?theme=dark', null, 'undefined']);
  for (const path of ['theme/editor.js', 'theme/vendor/reveal/notes.js'])
    assert.equal((await fetch(`${running.url}/landing/template/${path}`)).status, 404, path);
});

test('the landing page starts on its first slide when its stylesheet arrives after its script', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const address = await delayed(t, running, 'text/css', (html) => {
    const late = (link) => `<script>document.head.append(document.createRange().createContextualFragment('${link}'))</script>`;
    return html.replace(/<link rel="stylesheet"[^>]*>/, late);
  });
  const page = await open(t);
  await page.goto(address);
  await page.waitFor(`document.querySelector('#scroll i').getBoundingClientRect().height > 0`);
  const start = `[document.querySelector('main').dataset.slide, document.querySelector('#number').value, document.querySelector('#engraving').width]`;
  await page.waitFor(`${start}[0] !== undefined`);
  assert.deepEqual(await page.evaluate(start), ['0', '01', 1440]);
  assert.deepEqual(page.errors, []);
});

test(
  'the landing page stays on its slide when the window is turned, and its template deck is quiet and without the keyboard while hidden',
  { timeout: 120_000 },
  async (t) => {
    const running = await boot(t);
    const page = await open(t);
    const choose = async (n) => {
      await page.evaluate(`document.querySelectorAll('nav button')[${n}].click()`);
      await page.waitFor(`${SLIDE(n)} && !document.getAnimations().length`);
    };
    await page.goto(`${running.url}/`);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    await choose(2);
    const turn = `(() => {
    for (const step of document.querySelectorAll('#scroll i')) step.style.height = '500px';
    scrollTo({ top: 0, behavior: 'instant' });
    dispatchEvent(new Event('resize'));
    return [scrollY, document.querySelector('main').dataset.slide];
  })()`;
    assert.deepEqual(await page.evaluate(turn), [1000, '2']);
    await page.evaluate(`document.querySelectorAll('#scroll i').forEach((step) => step.removeAttribute('style')), dispatchEvent(new Event('resize'))`);

    await choose(1);
    await page.waitFor(`!!document.querySelector('#math svg')`);
    const box = `document.querySelector('#latex')`;
    for (const [tex, tag] of [
      ['x\\label{a}', 'mi'],
      ['2\\label{a}', 'mn'],
    ]) {
      await page.evaluate(`${box}.value = String.raw\`${tex}\`, ${box}.dispatchEvent(new Event('input')), true`);
      await page.waitFor(
        `document.querySelectorAll('#math [data-mml-node=mi], #math [data-mml-node=mn]').length === 1 && !!document.querySelector('#math [data-mml-node=${tag}]')`,
      );
      assert.equal(await page.evaluate(`${box}.hasAttribute('aria-invalid')`), false);
    }

    await choose(3);
    const deck = `document.querySelector('iframe').contentWindow`;
    await page.waitFor(`!!${deck}?.Reveal?.isReady?.()`, 30_000);
    assert.equal(await page.evaluate(`${deck}.document.documentElement.requestFullscreen().then(() => !${deck}.document.fullscreenElement)`), true);
    await page.evaluate(`document.querySelector('iframe').focus()`);
    assert.equal(await page.evaluate(`document.activeElement.tagName`), 'IFRAME');
    await choose(0);
    assert.deepEqual(await page.evaluate(`[document.activeElement.tagName, getComputedStyle(document.querySelector('iframe')).display]`), ['BODY', 'none']);
  },
);

test('the download is the file for the computer of the person, and phones and tablets get only the sign-in', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  const agent = (platform, architecture) => ({
    userAgent: 'Mozilla/5.0',
    platform,
    userAgentMetadata: { platform, platformVersion: '', architecture, model: '', mobile: false },
  });
  const shown = `[...document.querySelectorAll('.actions a')].filter((a) => a.getClientRects().length).map((a) => [a.textContent.trim(), a.href.replace(/.*\\/(?=tycho-talk-|api)/, '')])`;
  const signIn = ['Sign in with GitHub', 'api/auth/github'];
  for (const [name, override, file] of [
    ['a Mac with Apple silicon', agent('MacIntel', 'arm'), ['Download for macOS', 'tycho-talk-mac-arm64.zip']],
    ['a Mac with an Intel processor', agent('MacIntel', 'x86'), ['Download for macOS', 'tycho-talk-mac-x64.zip']],
    ['a Mac whose processor is not told', agent('MacIntel', ''), ['Download for macOS', 'tycho-talk-mac-universal.zip']],
    ['a Windows computer', agent('Win32', 'x86'), ['Download for Windows', 'tycho-talk-windows-x64.exe']],
    ['a Linux computer', agent('Linux x86_64', 'x86')],
    ['an iPhone', { ...agent('iPhone', ''), userAgent: 'Mozilla/5.0 (iPhone)' }],
    ['an Android phone', { ...agent('Linux armv8l', 'arm'), userAgent: 'Mozilla/5.0 (Linux; Android 16)' }],
  ]) {
    await page.send('Emulation.setUserAgentOverride', override);
    await page.goto(`${running.url}/`);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    await page.evaluate('new Promise((done) => setTimeout(done, 50))');
    assert.deepEqual(await page.evaluate(shown), file ? [file, signIn] : [signIn], name);
  }
  await page.send('Emulation.setUserAgentOverride', agent('MacIntel', ''));
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page.goto(`${running.url}/`);
  await page.waitFor(`!!document.querySelector('.theme-switch')`);
  assert.deepEqual(await page.evaluate(shown), [signIn], 'an iPad');
});

test('the download works and stays in place while the script of the landing page is still loading', { timeout: 120_000 }, async (t) => {
  const state = `[!!document.querySelector('.theme-switch'), [...document.querySelectorAll('.actions a')].filter((a) => a.getClientRects().length).map((a) => [a.textContent.trim(), a.href, a.getBoundingClientRect().x, a.getBoundingClientRect().width])]`;
  const look = `<script>(function look() { if (document.querySelector('#login')?.getBoundingClientRect().height > 30) window.early = ${state}; else requestAnimationFrame(look); })()</script></head>`;
  const address = await delayed(t, await boot(t), 'text/javascript', (html) => html.replace('</head>', () => look));
  const page = await open(t);
  for (const [platform, file] of [
    ['MacIntel', 'mac-universal.zip'],
    ['Win32', 'windows-x64.exe'],
  ]) {
    await page.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0', platform });
    await page.goto(address);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    const [early, late] = await page.evaluate(`[window.early, ${state}]`);
    assert.equal(early[0], false, 'the page was displayed before its script had loaded');
    assert.ok(early[1][0][1].endsWith(`/tycho-talk-${file}`), `${platform}: ${early[1][0]}`);
    assert.deepEqual(early[1], late[1], platform);
  }
});

test('every slide of the landing page works, and nothing moves when its values change', { timeout: 180_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.goto(`${running.url}/`);
  await page.waitFor(`!!document.querySelector('.theme-switch')`);
  await page.evaluate('document.fonts.ready.then(() => true)');
  const next = async (n) => {
    await page.evaluate(`document.querySelector('#next').click()`);
    await page.waitFor(`${SLIDE(n)} && !document.getAnimations().length`);
  };
  const places = (...queries) =>
    page.evaluate(
      `${JSON.stringify(queries)}.map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })`,
    );

  const mode = await page.evaluate('document.documentElement.dataset.theme');
  const cover = ['#login', '.mark', '#next', '#number', '.theme-switch'];
  const before = await places(...cover);
  await page.evaluate(`document.querySelector('.theme-switch').click()`);
  await page.waitFor(`document.documentElement.dataset.theme !== '${mode}'`);
  assert.deepEqual(await places(...cover), before);

  await next(1);
  await page.waitFor(`!!document.querySelector('#math svg') && document.querySelector('#sentence').textContent === 'Equal areas in equal times.'`);
  const write = (tex) =>
    page.evaluate(`(() => { const box = document.querySelector('#latex'); box.value = String.raw\`${tex}\`; box.dispatchEvent(new Event('input')); })()`);
  const text = ['h2', '#claim', '#source'];
  const still = await places(...text);
  await write('A_1 = A_2');
  await page.waitFor(`!!document.querySelector('#math [data-mml-node=msub]')`);
  assert.deepEqual(await places(...text), still);
  await write('\\unknowncmd{x}');
  await page.waitFor(`document.querySelector('#latex').getAttribute('aria-invalid') === 'true'`);
  await page.evaluate(`document.querySelector('#reset').click()`);
  await page.waitFor(`!document.querySelector('#latex').hasAttribute('aria-invalid')`);

  await next(2);
  const controls = ['#play', '#ecc', '#val', '#next', 'h2'];
  const placed = await places(...controls);
  for (const value of [0, 7, 75]) {
    await page.evaluate(`(() => { const slider = document.querySelector('#ecc'); slider.value = ${value}; slider.dispatchEvent(new Event('input')); })()`);
    assert.equal(await page.evaluate(`document.querySelector('#val').value`), (value / 100).toFixed(2));
    assert.deepEqual(await places(...controls), placed);
  }
  await page.evaluate(`document.querySelector('#play').click()`);
  assert.deepEqual(await places(...controls), placed);

  await next(3);
  const deck = `document.querySelector('iframe').contentWindow`;
  await page.waitFor(`!!${deck}?.Reveal?.isReady?.() && !document.querySelector('#forward').disabled`, 30_000);
  assert.equal(await page.evaluate(`document.querySelector('#back').disabled`), true);
  await page.evaluate(`document.querySelector('#forward').click()`);
  await page.waitFor(`!document.querySelector('#back').disabled`);
  await page.evaluate(`document.querySelector('.theme-switch').click()`);
  await page.waitFor(`${deck}.document.documentElement.dataset.theme === '${mode}'`);
  const count = await page.evaluate(`${deck}.Reveal.getTotalSlides()`);
  await page.evaluate(`${deck}.document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 69, key: 'e', bubbles: true }))`);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(await page.evaluate(`${deck}.location.search.includes('edit')`), false);
  assert.ok(count > 5, `${count} slides`);
  for (let n = 0; n < count; n++) {
    await page.evaluate(`${deck}.Reveal.slide(${n})`);
    await page.evaluate(`new Promise((done) => setTimeout(done, 200))`);
  }
  const lost = `[window, ${deck}].flatMap((w) => w.performance.getEntriesByType('resource')).filter((r) => r.responseStatus >= 400 || !r.name.startsWith(location.origin)).map((r) => r.name)`;
  assert.deepEqual(await page.evaluate(lost), []);
  assert.deepEqual(page.errors, []);
});
