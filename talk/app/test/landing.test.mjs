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
const QUIET = `document.getAnimations().every(({ playState }) => playState !== 'running')`;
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
  const answer = async (req, res) => {
    const file = await fetch(`${running.url}${req.url}`);
    const type = file.headers.get('content-type');
    if (type.startsWith('text/css')) await new Promise((done) => setTimeout(done, 300));
    res.writeHead(file.status, { 'Content-Type': type });
    const body = Buffer.from(await file.arrayBuffer());
    const late = (link) => `<script>document.head.append(document.createRange().createContextualFragment('${link}'))</script>`;
    res.end(type.startsWith('text/html') ? body.toString().replace(/<link rel="stylesheet"[^>]*>/, late) : body);
  };
  const slow = createServer((req, res) => answer(req, res).catch(() => res.destroy()));
  await new Promise((done) => slow.listen(0, '127.0.0.1', done));
  t.after(() => slow.close());
  const page = await open(t);
  await page.goto(`http://127.0.0.1:${slow.address().port}/`);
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
      await page.evaluate(`document.querySelectorAll('nav > button')[${n}].click()`);
      await page.waitFor(`${SLIDE(n)} && ${QUIET}`);
    };
    await page.goto(`${running.url}/`);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    await choose(2);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1440, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`document.querySelector('#engraving').width === 900`);
    assert.equal(await page.evaluate(SLIDE(2)), true);

    const box = `document.querySelector('#tex textarea')`;
    await page.evaluate(`${box}.focus()`);
    await page.waitFor(`document.querySelector('#latex').hasAttribute('data-complete') && !!document.querySelector('#equation svg')`);
    for (const [tex, tag] of [
      ['x\\label{a}', 'mi'],
      ['2\\label{a}', 'mn'],
    ]) {
      await page.evaluate(`${box}.value = String.raw\`${tex}\`, ${box}.dispatchEvent(new Event('input', { bubbles: true })), true`);
      await page.waitFor(
        `document.querySelectorAll('#equation [data-mml-node=mi], #equation [data-mml-node=mn]').length === 1 && !!document.querySelector('#equation [data-mml-node=${tag}]')`,
      );
      assert.equal(await page.evaluate(`${box}.hasAttribute('aria-invalid')`), false);
    }

    await choose(5);
    const deck = `document.querySelector('iframe').contentWindow`;
    await page.waitFor(`!!${deck}?.Reveal?.isReady?.()`, 30_000);
    assert.equal(await page.evaluate(`${deck}.document.documentElement.requestFullscreen().then(() => !${deck}.document.fullscreenElement)`), true);
    await page.evaluate(`document.querySelector('iframe').focus()`);
    assert.equal(await page.evaluate(`document.activeElement.tagName`), 'IFRAME');
    await choose(0);
    assert.deepEqual(await page.evaluate(`[document.activeElement.tagName, document.querySelector('#template').inert]`), ['BODY', true]);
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

test('no displayed letter moves to another line while the coauthor and Claude type', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t, { motion: true });
  await page.goto(`${running.url}/`);
  await page.waitFor(`!!document.querySelector('.theme-switch')`);
  await page.evaluate(`(() => {
    const p = document.querySelector('#together p'),
      range = document.createRange();
    window.lines = [];
    new MutationObserver(() => {
      const row = [];
      for (const node of p.childNodes)
        if (node.nodeType === 3 || getComputedStyle(node).visibility !== 'hidden')
          for (let i = 0, text = node.firstChild ?? node; i < (text.length ?? 0); i++) {
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            if (text.data[i].trim()) row.push([text.data[i], Math.round(range.getBoundingClientRect().top)]);
          }
      lines.push(row);
    }).observe(p, { childList: true });
    document.querySelectorAll('nav button')[3].click();
  })()`);
  await page.waitFor(`document.querySelector('#lens').dataset.owner === 'claude'`, 20_000);
  const lines = await page.evaluate('lines');
  assert.ok(lines.length > 40, `${lines.length} changes`);
  assert.equal(
    lines
      .at(-1)
      .map(([letter]) => letter)
      .join(''),
    'Collaboratewithotherpeople,andagents,inrealtime.',
  );
  for (const [i, row] of lines.slice(1).entries()) {
    const before = lines[i],
      head = row.findIndex(([letter], k) => letter !== before[k]?.[0]),
      kept = head < 0 ? row.length : head;
    assert.deepEqual(row.slice(0, kept), before.slice(0, kept), row.map(([letter]) => letter).join(''));
  }
});

test('the objects of the slide designed around you are pulled off the orbit, changed, and deleted, and nothing else moves', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  await Promise.all(
    [
      [1440, 900, 1],
      [390, 844, 2],
    ].map(async ([width, height, rows]) => {
      const at = `at ${width} by ${height}`;
      const page = await open(t, { width, height });
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page.goto(`${running.url}/`);
      await page.waitFor(`!!document.querySelector('.theme-switch')`);
      await page.evaluate('document.fonts.ready.then(() => true)');
      await page.evaluate(`document.querySelectorAll('nav > button')[4].click()`);
      await page.waitFor(`${SLIDE(4)} && document.querySelector('#you').hasAttribute('data-complete') && ${QUIET}`);
      await page.evaluate(`window.ink = (q) => { const range = document.createRange(); range.selectNodeContents(document.querySelector(q)); return range; }`);
      assert.equal(
        await page.evaluate(`new Set([...ink('#you h2').getClientRects()].map(({ y }) => Math.round(y))).size`),
        rows,
        `the title has ${rows} rows ${at}`,
      );
      assert.equal(await page.evaluate(`document.querySelector('#deserve p').textContent`), 'You deserve better presentation software.');
      const rest = () =>
        page.evaluate(
          `['#you h2', '#deserve p', '#edge', '#cue', '#number', '#prev', '#next', '.mark', ...[1, 2, 3, 4, 5, 6].map((n) => 'nav > button:nth-child(' + n + ')')].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [q, r.x, r.y, r.width, r.height].map((v) => Math.round(v) || v); }).concat([...document.querySelectorAll('.leaf')].map((leaf) => [leaf.dataset.path, leaf.offsetLeft, leaf.offsetTop]))`,
        );
      const placed = await rest();
      if (rows === 1)
        await page.waitFor(`(() => {
          const stamp = document.querySelector('.mini canvas'), { data } = stamp.getContext('2d').getImageData(0, 0, stamp.width, stamp.height);
          for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 40 && data[i + 2] > data[i + 1] + 60 && data[i] > data[i + 1] + 20) return false;
          return [...document.querySelectorAll('.mini .body')].filter((el) => getComputedStyle(el).visibility === 'visible').length === 5;
        })()`);
      const body = (label) => `document.querySelector('#bodies > .body[aria-label="${label}"]')`;
      assert.equal(await page.evaluate(`getComputedStyle(${body('Text')}).visibility`), 'hidden', `the text was taken off the orbit ${at}`);
      assert.deepEqual(
        await page.evaluate(
          `[...document.querySelectorAll('#bodies > .body')].map((el) => getComputedStyle(el)).filter(({ visibility }) => visibility === 'visible').map(({ willChange, filter, transform }) => [willChange, filter, new DOMMatrix(transform).b !== 0].join())`,
        ),
        Array(5).fill('auto,none,true'),
        `Firefox rounds an icon to whole pixels when it is a layer of its own or is not rotated ${at}`,
      );
      await page.evaluate(`(() => {
        const { left, top, width, height } = document.querySelector('#areas canvas').getBoundingClientRect(), sky = document.querySelector('#sky');
        for (const type of ['pointerdown', 'pointerup', 'click']) sky.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: left + width / 2, clientY: top + height / 2 }));
      })()`);
      assert.equal(await page.evaluate(`document.querySelectorAll('#objects .object').length`), 0, `the diagram is not an object ${at}`);
      const object = (kind) => `document.querySelector('#objects .object[data-kind=${kind}]')`;
      for (const [label, kind] of [
        ['Formula', 'formula'],
        ['Shape', 'shape'],
        ['QR Code', 'qr'],
      ]) {
        await page.evaluate(`${body(label)}.click()`);
        await page.waitFor(
          `${object(kind)}?.classList.contains('selected') && (!!${object(kind)}.querySelector('svg') || '${kind}' === 'shape') && getComputedStyle(${body(label)}).visibility === 'hidden'`,
        );
        const over = await page.evaluate(`(() => {
          const a = ${object(kind)}.getBoundingClientRect(), frame = document.querySelector('#edge').getBoundingClientRect();
          const meets = (b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          return [a.left >= frame.left && a.right <= frame.right && a.top >= frame.top && a.bottom <= frame.bottom, meets(ink('#you h2').getBoundingClientRect()), meets(ink('#deserve p').getBoundingClientRect())];
        })()`);
        assert.deepEqual(over, [true, false, false], `the ${label} is on the page and beside the text ${at}`);
        assert.deepEqual(await rest(), placed, `${label} ${at}`);
      }
      const field = `document.querySelector('#panel textarea')`;
      const press = async (target) => {
        const [x, y] = await page.evaluate(`(() => { const r = ${target}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      };
      await press(object('shape'));
      await press(object('shape'));
      await page.send('Input.insertText', { text: 'Initial guess' });
      assert.equal(await page.evaluate(`${object('shape')}.innerText.trim()`), 'Initial guess', `a shape takes text after a double-click ${at}`);
      await page.evaluate(`document.querySelector('#panel .pick').click()`);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#panel .item')].map((item) => item.textContent)`), [
        'Rounded Rectangle',
        'Block Arrow',
        'Double Block Arrow',
        'Brace',
      ]);
      await page.evaluate(`document.querySelector('#panel [data-shape=arrow-both]').click()`);
      assert.equal(await page.evaluate(`!!${object('shape')}.querySelector('svg path')`), true);
      assert.deepEqual(await rest(), placed, `a text and another shape move nothing ${at}`);
      await page.evaluate(`${object('qr')}.focus()`);
      await page.waitFor(`!!${field}`);
      const write = (text) => page.evaluate(`${field}.value = String.raw\`${text}\`, ${field}.dispatchEvent(new Event('input', { bubbles: true })), true`);
      const note = `document.querySelector('#panel .note').textContent`;
      const drawn = (kind) => page.evaluate(`${object(kind)}.querySelector('svg').outerHTML`);
      const code = await drawn('qr');
      const size = await page.evaluate(`document.querySelector('#panel .note').getBoundingClientRect().width`);
      await write('https://tycho.talk');
      assert.equal(await page.evaluate(note), '18 of 84 bytes');
      assert.notEqual(await drawn('qr'), code, `the code is drawn again ${at}`);
      await write('x'.repeat(85));
      assert.deepEqual(await page.evaluate(`[${note}, ${field}.getAttribute('aria-invalid'), ${object('qr')}.querySelector('.qr').dataset.qr]`), [
        '85 of 84 bytes',
        'true',
        'https://tycho.talk',
      ]);
      assert.equal(await page.evaluate(`document.querySelector('#panel .note').getBoundingClientRect().width`), size);
      await page
        .evaluate(
          `${object('formula')}.focus(), ${object('formula')}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 1, clientY: 1 }))`,
        )
        .catch(() => {});
      await page.waitFor(`${field}?.classList.contains('tex')`);
      await write('x');
      await page.waitFor(`${object('formula')}.querySelectorAll('[data-mml-node=mi]').length === 1`);
      await write('\\unknowncmd{x}');
      await page.waitFor(`${field}.getAttribute('aria-invalid') === 'true'`);
      assert.equal(await page.evaluate(`${object('formula')}.querySelectorAll('[data-mml-node=mi]').length`), 1);
      assert.deepEqual(await rest(), placed, `an edit moves nothing ${at}`);
      await page.evaluate(`${object('formula')}.focus(), dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))`);
      await page.waitFor(`!${object('formula')} && getComputedStyle(${body('Formula')}).visibility !== 'hidden'`);
      await page.evaluate(`${body('Table')}.click()`);
      await page.waitFor(`${object('table')}?.classList.contains('selected') && ${QUIET}`);
      await press(`document.querySelector('#panel [aria-label=Delete]')`);
      await page.waitFor(`!${object('table')} && getComputedStyle(${body('Table')}).visibility !== 'hidden'`);
      assert.equal(await page.evaluate(`document.querySelector('#panel').getClientRects().length`), 0, `the bar leaves with its object ${at}`);
      await page.evaluate(`document.querySelector('#prev').click()`);
      await page.waitFor(`${SLIDE(3)} && ${QUIET}`);
      await page.evaluate(`document.querySelector('#next').click()`);
      await page.waitFor(`${SLIDE(4)} && ${QUIET}`);
      assert.deepEqual(
        await page.evaluate(`[...document.querySelectorAll('#objects .object[data-kind]')].map((el) => el.dataset.kind)`),
        ['shape', 'qr'],
        `the objects stay ${at}`,
      );
      assert.deepEqual(await rest(), placed);
      assert.deepEqual(page.errors, []);
    }),
  );
});

test('the code stays in place while the lens moves over it, in one text size and in boxes that do not overlap', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.goto(`${running.url}/`);
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.evaluate(`document.querySelectorAll('nav > button')[3].click()`);
  await page.waitFor(`document.querySelector('#lens').dataset.owner === 'you'`);
  for (const [width, height] of [
    [1440, 900],
    [1502, 923],
    [1024, 768],
    [820, 1180],
    [390, 844],
  ]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.5, mobile: false });
    const seen = await page.evaluate(`new Promise((done) => {
      const all = (query) => [...document.querySelectorAll(query)],
        rect = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; },
        boxes = new Set(), rims = new Set();
      let n = 0;
      const step = () => {
        dispatchEvent(new PointerEvent('pointermove', { clientX: innerWidth / 3 + 1.37 * n, clientY: innerHeight / 2 + 0.61 * n, pointerType: 'mouse' }));
        if (n > 1) boxes.add(JSON.stringify(all('.code, .code textarea, .code pre').map(rect))), rims.add(JSON.stringify(rect(document.querySelector('.rim'))));
        if (n++ < 20) return requestAnimationFrame(step);
        const moved = all('.code, .code *').filter((el) => el.closest('.code') && getComputedStyle(el).transform !== 'none' && !el.matches('textarea')).length;
        done({ boxes: boxes.size, rims: rims.size, moved, sizes: [...new Set(all('.code textarea').map((el) => getComputedStyle(el).fontSize + '/' + el.closest('.source').style.lineHeight))], outlines: all('.outline').map(rect) });
      };
      step();
    })`);
    const at = `${width} by ${height}`;
    assert.ok(seen.rims > 10, `the lens moves at ${at}`);
    assert.deepEqual([seen.boxes, seen.moved, seen.sizes.length], [1, 0, 1], at);
    for (const [i, a] of seen.outlines.entries())
      for (const b of seen.outlines.slice(i + 1)) assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], `${a} overlaps ${b} at ${at}`);
  }
  const logos = await page.evaluate(
    `[...document.querySelectorAll('.flag img')].map((el) => { const { backgroundColor, borderRadius } = getComputedStyle(el); return backgroundColor + ' ' + borderRadius; })`,
  );
  assert.deepEqual(logos, ['rgb(0, 0, 0) 50%', 'rgb(0, 0, 0) 50%', 'rgb(0, 0, 0) 50%']);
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

test(
  'the template and the Earth are loaded on the first slide while nothing moves there, and never on a slide with a moving diagram',
  { timeout: 90_000 },
  async (t) => {
    const running = await boot(t);
    const page = await open(t);
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const fetched = `performance.getEntriesByType('resource').flatMap((r) => /earth-(day|relief)/.exec(r.name)?.[0] ?? []).sort().join()`;
    const loaded = `[${fetched}, document.querySelector('iframe').hasAttribute('src'), 'MathJax' in window]`;
    const choose = (n) => page.evaluate(`document.querySelectorAll('nav > button')[${n}].click()`);
    const settle = () => page.evaluate(`new Promise((done) => setTimeout(done, 1500))`);
    const leave = `const leave = () => (document.querySelector('.theme-switch') ? document.querySelectorAll('nav > button')[1].click() : requestAnimationFrame(leave)); leave()`;
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: leave });
    await page.goto(`${running.url}/`);
    await page.waitFor(SLIDE(1));
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    for (const n of [1, 3]) {
      await choose(n);
      await settle();
      assert.deepEqual(await page.evaluate(loaded), ['', false, false], `slide ${n + 1}`);
    }
    await page.goto('about:blank');
    await page.goto(`${running.url}/`);
    await page.waitFor(`JSON.stringify(${loaded}) === '["earth-day,earth-relief",true,true]'`, 30_000);
    await settle();
    const { left, top } = await page.evaluate(`document.querySelector('#engraving').getBoundingClientRect().toJSON()`);
    const clip = { x: left + 1030, y: top + 340, width: 60, height: 40, scale: 1 };
    const moon = await page.screenshot(clip);
    await choose(3);
    await page.waitFor(`document.querySelector('#areas').dataset.orbit === 'earth'`);
    await settle();
    await choose(0);
    await settle();
    const earth = await page.screenshot(clip);
    assert.equal(Buffer.compare(Buffer.from(moon), Buffer.from(earth)) === 0, false);
    assert.deepEqual(page.errors, []);
  },
);

test(
  'on a phone a dragged word stays where it was when the height changes on another slide, and the formula is above the orbit',
  { timeout: 60_000 },
  async (t) => {
    const running = await boot(t);
    const page = await open(t);
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const size = (height) => page.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 1, mobile: true });
    const choose = async (n) => {
      await page.evaluate(`document.querySelectorAll('nav > button')[${n}].click()`);
      await page.waitFor(SLIDE(n));
    };
    const word = `document.querySelector('#word').style.transform`;
    await size(664);
    await page.goto(`${running.url}/`);
    await page.waitFor(`!!document.querySelector('.theme-switch')`);
    await page.evaluate(`{
    const word = document.querySelector('#word');
    word.setPointerCapture = () => {};
    const { top, height } = word.getBoundingClientRect();
    const fire = (type, y) => word.dispatchEvent(new PointerEvent(type, { clientX: 150, clientY: top + height / 2 + y, pointerType: 'touch', isPrimary: true, bubbles: true }));
    fire('pointerdown', 0);
    fire('pointermove', 200);
    fire('lostpointercapture', 200);
  }`);
    const dragged = await page.evaluate(word);
    assert.match(dragged, /translate\(0px, 200px\)/);
    for (const slide of [1, 0]) {
      await choose(slide);
      for (const height of [745, 664]) {
        await size(height);
        await page.waitFor(`document.querySelector('#engraving').height === ${height}`);
        assert.equal(await page.evaluate(word), dragged, `slide ${slide + 1}, ${height} px`);
      }
    }
    await choose(2);
    await page.waitFor(`document.querySelector('#latex').hasAttribute('data-complete')`);
    const [line, law, tex] = await page.evaluate(`['#latex p', '#law', '#tex'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON())`);
    assert.ok(Math.abs(line.top - law.top) < 2 && law.right <= line.right, 'the law is in one line');
    assert.ok(tex.bottom < 332, 'the formula is in the upper half of the slide');
  },
);

test('the maps of the Earth are asked for again on the first slide after one of them could not be loaded', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const source = `{
    const load = window.fetch;
    window.offline = true;
    window.refused = 0;
    window.fetch = (url, ...rest) => (offline && /earth-(day|relief)/.test(url) ? Promise.reject(new TypeError('offline ' + ++refused)) : load(url, ...rest));
  }`;
  const choose = (n) => page.evaluate(`document.querySelectorAll('nav > button')[${n}].click()`);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  await page.goto(`${running.url}/`);
  const loaded = `performance.getEntriesByType('resource').some((r) => r.name.includes('earth-relief'))`;
  await page.waitFor(`refused === 3 && 'MathJax' in window`, 30_000);
  await page.evaluate('offline = false');
  await page.evaluate(`new Promise((done) => setTimeout(done, 1500))`);
  assert.equal(await page.evaluate(loaded), false);
  await choose(1);
  await choose(0);
  await page.waitFor(loaded, 15_000);
});

test('the Earth of the diagram has no line through its center when the canvas is painted on the processor', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t, { scale: 1.25 });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const source = `{
    const open = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) { return open.call(this, kind, kind === '2d' ? { ...options, willReadFrequently: true } : options); };
  }`;
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  await page.goto(`${running.url}/`);
  await page.evaluate(`document.querySelectorAll('nav > button')[3].click()`);
  await page.waitFor(`document.querySelector('#areas').dataset.orbit === 'earth' && document.querySelector('#lens').dataset.owner === 'you'`);
  const look = () =>
    page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const canvas = document.querySelector('#areas canvas');
      const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const at = (x, y, channel) => data[4 * (y * width + x) + channel];
      const tint = (x, y) => at(x, y, 0) - at(x, y, 1);
      const found = [];
      for (let y = 1, rows = 0; y < height - 1; y++) {
        let start = 0, from = 0, length = 0;
        for (let x = 0; x < width; x++) {
          if (at(x, y - 1, 3) < 255 || at(x, y, 3) < 255 || at(x, y + 1, 3) < 255) start = x + 1;
          else if (x + 1 - start > length) [from, length] = [start, x + 1 - start];
        }
        if (length < 60) continue;
        let sum = 0;
        for (let x = from; x < from + length; x++) sum += tint(x, y) - (tint(x, y - 1) + tint(x, y + 1)) / 2;
        if (!rows++ || Math.abs(sum / length) > 12) found.push(rows === 1 ? 'the Earth' : y);
      }
      done(found);
    })))`);
  while (!(await look()).length);
  for (let height = 900; height < 908; height++) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height, deviceScaleFactor: 1.25, mobile: false });
    assert.deepEqual(await look(), ['the Earth'], `${height} px`);
  }
});

test('the globe of the first slide is turned by a drag, and the theme icon is as strong as the GitHub icon', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.goto(`${running.url}/`);
  const mouse = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
  const ball = async () => Buffer.from(await page.screenshot({ x: 1030, y: 340, width: 60, height: 40, scale: 1 })).toString('base64');
  const changed = async (from) => {
    for (;;) {
      const now = await ball();
      if (now !== from) return now;
    }
  };
  const turn = async (dx, dy) => {
    const from = await ball();
    await mouse('mousePressed', 1060, 380);
    for (let i = 1; i <= 5; i++) await mouse('mouseMoved', 1060 + (dx * i) / 5, 380 + (dy * i) / 5);
    await mouse('mouseReleased', 1060 + dx, 380 + dy);
    return changed(from);
  };
  const cursor = async (x, y) => (await mouse('mouseMoved', x, y), page.evaluate(`document.querySelector('#sky').style.cursor`));
  const choose = (n) => page.evaluate(`document.querySelectorAll('nav > button')[${n}].click()`);
  const strength = (q) => page.evaluate(`(({ color, opacity }) => [color, opacity])(getComputedStyle(document.querySelector('${q}')))`);
  assert.deepEqual(await strength('.theme-switch'), await strength('.github'));
  while ((await cursor(1060, 380)) !== 'grab');
  assert.equal(await cursor(700, 800), '');
  const moon = await ball();
  await turn(90, 0);
  await turn(0, 90);
  await choose(3);
  await page.waitFor(`document.querySelector('#areas').dataset.orbit === 'earth'`);
  await choose(0);
  await changed(moon);
  while ((await cursor(1060, 380)) !== 'grab');
  await page.waitFor(`/earth-relief/.test(performance.getEntriesByType('resource').map((r) => r.name).join())`);
  await page.evaluate(`new Promise((done) => setTimeout(done, 1500))`);
  await turn(90, 0);
  await turn(0, 90);
  assert.equal(await page.evaluate(SLIDE(0)), true);
  assert.deepEqual(page.errors, []);
});

test('the areas fan out each time the first slide becomes the diagram, and the template waits for its slide', { timeout: 90_000 }, async (t) => {
  const running = await boot(t);
  const page = await open(t);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await page.goto(`${running.url}/`);
  const deck = `document.querySelector('iframe').contentWindow`;
  await page.waitFor(`!!${deck}?.Reveal?.isReady?.()`, 30_000);
  const fan = () =>
    page.evaluate(`new Promise((done) => {
      const buttons = document.querySelectorAll('nav > button'), areas = document.querySelector('#areas'), pen = areas.querySelector('canvas').getContext('2d');
      const filled = [], start = performance.now();
      buttons[1].click();
      const look = () => {
        if (Number(areas.style.opacity) > 0) filled.push(pen.getImageData(923, 472, 1, 1).data[3] > 0);
        filled.at(-1) || performance.now() - start > 15_000 ? done([filled[0], filled.at(-1)]) : requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    })`);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await fan(), [false, true], `passage ${i + 1}`);
    await page.evaluate(`document.querySelectorAll('nav > button')[0].click()`);
    await page.evaluate(`new Promise((done) => setTimeout(done, 1300))`);
  }
  await page.evaluate(`document.querySelectorAll('nav > button')[3].click()`);
  await page.evaluate(`new Promise((done) => setTimeout(done, 500))`);
  await page.evaluate(`{
    window.drawn = 0;
    window.starts = 0;
    const view = ${deck}, count = () => { drawn++; view.requestAnimationFrame(count); }, [backdrop] = view.Beeson.backdrops, { start } = backdrop;
    backdrop.start = () => { starts++; start.call(backdrop); };
    view.requestAnimationFrame(count);
  }`);
  const choose = (n) => page.evaluate(`document.querySelectorAll('nav > button')[${n}].click(), new Promise((done) => setTimeout(done, 1000))`);
  const hidden = async () => {
    await page.evaluate('window.drawn = 0');
    assert.deepEqual(await page.evaluate(`new Promise((done) => setTimeout(() => done([${deck}.innerWidth > 600, drawn > 1]), 600))`), [true, false]);
  };
  await hidden();
  assert.equal(await page.evaluate('starts'), 0);
  for (let i = 0; i < 2; i++) {
    await choose(5);
    await page.waitFor('drawn > 10');
    assert.equal(await page.evaluate('starts'), 1);
    await choose(3);
    await hidden();
  }
  assert.deepEqual(page.errors, []);
});
