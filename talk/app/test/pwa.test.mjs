import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { HOUSE } from '../../../web/src/runtime/house.ts';
import { balanced } from '../../src/editor/merge.ts';
import { conflictGroups, decide, install, rebaseChoice, resolvePerConflict, snapshots, wholeTags } from '../../src/session/client/conflicts.ts';
import { Client } from '../../src/session/client/client.ts';
import { Sync } from '../../src/session/client/sync.ts';
import { checksum } from '../../src/session/patch.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const ORIGIN = 'https://slides.test';

async function boot(t, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-pwa-test-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0, ...extra });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return running;
}

async function call(base, path, { method = 'GET', cookie, body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1' }),
      ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, headers: res.headers, setCookie: res.headers.getSetCookie?.() ?? [] };
}

async function signIn(base, login) {
  const res = await call(base, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember: true } });
  return res.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0];
}

test('built PWA shell, manifest icons, service worker, config, and SPA routes are served cleanly', async (t) => {
  const running = await boot(t);
  const rootHtml = await (await fetch(`${running.url}/`)).text();
  assert.match(rootHtml, /<title>tycho\.talk<\/title>/);
  assert.match(rootHtml, /manifest\.webmanifest/);

  const manifest = await (await fetch(`${running.url}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.name, 'tycho.talk');
  assert.equal(manifest.short_name, 'tycho.talk');
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('32x32'));
  for (const icon of manifest.icons) {
    const res = await fetch(`${running.url}${icon.src}`);
    assert.equal(res.status, 200, icon.src);
    assert.equal(res.headers.get('content-type'), 'image/png');
  }

  const swText = await (await fetch(`${running.url}/sw.js`)).text();
  assert.doesNotMatch(swText, /PREFETCH_PROJECT|SET_USER/);

  const config = await (await fetch(`${running.url}/api/config`)).json();
  assert.equal(config.deckOrigin, null);

  const spa = await fetch(`${running.url}/project/example-id`);
  assert.match(await spa.text(), /<div id="root"><\/div>/);
});

test('the logo and the name are the way home on every section, and the logo becomes a house on hover and on focus without moving a part', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ width, height: 800 });
    await page.goto(`${running.url}/`);
    assert.equal(await pageSignIn(page, 'claudio'), 200);
    await page.goto(`${running.url}/yours`);
    await page.waitFor(`document.querySelector('.tool h1')?.textContent === 'Yours'`);
    assert.equal(await page.evaluate('document.title'), 'tycho.talk');
    assert.equal(await page.evaluate(`document.querySelector('.brand').textContent.trim()`), 'tycho.talk');
    await page.evaluate(`document.querySelector('.brand img').decode()`);
    assert.equal(await page.evaluate(`document.querySelector('.brand .home path').getAttribute('d')`), HOUSE.d.join(' '));
    const look = () =>
      page.evaluate(`({
        seen: ['img', '.home'].map((part) => getComputedStyle(document.querySelector('.brand ' + part)).visibility),
        places: [...document.querySelectorAll('.side, .side *:not(path), .main, .tool, .tool h1')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(' '); }),
      })`);
    const at = await page.evaluate(`(() => { const r = document.querySelector('.brand').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const move = (x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await move(width - 5, 795);
    const rest = await look();
    assert.deepEqual(rest.seen, ['visible', 'hidden']);
    const house = { seen: ['hidden', 'visible'], places: rest.places };
    await move(at.x, at.y);
    const hovered = (await page.evaluate(`matchMedia('(hover: hover)').matches`)) ? house : rest;
    assert.deepEqual(await look(), hovered, `on hover at ${width} px`);
    await move(width - 5, 795);
    assert.deepEqual(await look(), rest);
    await page.evaluate(`document.querySelector('.brand').focus({ focusVisible: true })`);
    assert.deepEqual(await look(), house, `on focus at ${width} px`);
    await page.evaluate(`document.querySelector('.brand').click()`);
    await page.waitFor(`document.querySelector('.tool h1').textContent === 'All talks' && location.pathname === '/'`);
  }
});

const NAME_FONT = "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', 'URW Palladio L', Georgia, serif";
const markOf = (button, bar, doc = 'document') => `(() => {
  const doc = ${doc};
  const button = doc.querySelector('${button}');
  const logo = button.querySelector('img');
  const walk = doc.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  const text = walk.nextNode();
  const range = doc.createRange();
  range.selectNodeContents(text);
  const [at, name, row] = [logo, range, doc.querySelector('${bar}')].map((part) => part.getBoundingClientRect());
  const { fontFamily, fontSize, fontWeight, letterSpacing, color } = getComputedStyle(text.parentElement);
  const probe = doc.createElement('i');
  probe.style.fontFamily = ${JSON.stringify(NAME_FONT)};
  return {
    look: { name: text.data, font: fontFamily === probe.style.fontFamily || fontFamily, fontSize, fontWeight, letterSpacing, logo: [at.width, at.height], gap: Math.round(name.left - at.right), color },
    text: getComputedStyle(doc.querySelector('${bar}')).color,
    lines: range.getClientRects().length,
    left: at.left,
    inside: at.top >= row.top && name.top >= row.top && at.bottom <= row.top + 28 && name.bottom <= row.top + 28,
    height: row.height,
    fits: doc.documentElement.scrollWidth <= doc.documentElement.clientWidth && doc.querySelector('${bar}').scrollWidth <= doc.querySelector('${bar}').clientWidth,
  };
})()`;

test('the logo and the name are at the top left of the home page, of the bar while a talk opens, and of the editor, with one look and without a taller title bar', { timeout: 180_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const cookie = await signIn(running.url, 'claudio');
  const { data } = await call(running.url, '/api/projects', { method: 'POST', cookie, body: { title: 'Periodic orbits' } });
  for (const [width, height, scheme] of [[1280, 28, 'light'], [1280, 28, 'dark'], [800, 28, 'light'], [390, 64, 'light'], [390, 64, 'dark'], [320, 64, 'light']]) {
    const where = `at ${width} px in the ${scheme} theme`;
    const page = await browser.newPage({ width, height: 800 });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await page.goto(`${running.url}/`);
    assert.equal(await pageSignIn(page, 'claudio'), 200);
    await page.goto(`${running.url}/`);
    await page.waitFor(`document.querySelector('.brand img')?.naturalWidth > 0`);
    const home = await page.evaluate(markOf('.brand', '.side'));
    const look = { name: 'tycho.talk', font: true, fontSize: '15px', fontWeight: '400', letterSpacing: '0.3px', logo: [20, 20], gap: home.look.gap, color: home.text };
    assert.deepEqual(home.look, look, `the home page ${where}`);
    assert.deepEqual([home.lines, home.fits], [1, true], `the home page ${where}`);

    await page.goto(`${running.url}/project/gone`);
    await page.waitFor(`document.querySelector('.titlebar .back img')?.naturalWidth > 0`);
    const opening = await page.evaluate(markOf('.titlebar .back', '.titlebar'));
    assert.deepEqual(opening.look, look, `the bar of the app ${where}`);

    await page.goto(`${running.url}/project/${data.project.id}`);
    const DECK = `document.querySelector('iframe')?.contentDocument`;
    await page.waitFor(`${DECK}?.querySelector('.beeson-session-back .logo')?.naturalWidth > 0 && !!${DECK}.querySelector('.beeson-session-share:not([hidden])') && !document.querySelector('.titlebar')`, 60_000);
    const editor = await page.evaluate(markOf('.beeson-session-back', '.beeson-edit-titlebar', DECK));
    assert.deepEqual(editor.look, look, `the editor ${where}`);
    assert.deepEqual({ ...editor, look: null }, { look: null, text: home.text, lines: 1, left: opening.left, inside: true, height, fits: true }, `the editor ${where}`);

    const [rest, house, focused] = await page.evaluate(`(() => {
      const doc = ${DECK};
      const places = () => [...doc.querySelectorAll('.beeson-edit-titlebar, .beeson-edit-titlebar .lead, .beeson-session-back, .beeson-session-back .name, .beeson-edit-titlebar :is(.doc, .right, [role=menuitem])')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(' '); });
      const rest = places();
      doc.querySelector('.beeson-session-back').focus({ focusVisible: true });
      return [rest, getComputedStyle(doc.querySelector('.beeson-session-back .home')).display, places()];
    })()`);
    assert.equal(house, 'block');
    assert.deepEqual(focused, rest, `the house in place of the logo moves a part ${where}`);
    await page.close();
  }
});

test('the title bar of the editor stays one row of 28 px with the name and with several people in the session', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const { data } = await call(running.url, '/api/projects', { method: 'POST', cookie: await signIn(running.url, 'claudio'), body: { title: 'Periodic orbits' } });
  await page.goto(`${running.url}/project/${data.project.id}`);
  const DECK = `document.querySelector('iframe')?.contentDocument`;
  await page.waitFor(`!!${DECK}?.querySelector('.beeson-session-share:not([hidden])') && !!${DECK}.querySelector('.beeson-session-avatar.me') && !document.querySelector('.titlebar')`, 60_000);
  const rows = [];
  for (const [width, others] of [[800, 3], [860, 3], [900, 3], [959, 3], [960, 5], [1030, 5], [1119, 5], [1120, 5]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    rows.push(
      await page.evaluate(`(async () => {
        const doc = ${DECK};
        const row = doc.querySelector('.beeson-edit-titlebar');
        const painted = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        for (let tries = 0; tries < 50; tries++) {
          const me = doc.querySelector('.beeson-session-avatar.me');
          for (const el of doc.querySelectorAll('.other')) el.remove();
          for (let i = 0; i < ${others}; i++) {
            const other = me.cloneNode(true);
            other.classList.replace('me', 'other');
            me.after(other);
          }
          for (const wide of ['calc(100% - 1px)', '']) {
            row.style.width = wide;
            await painted();
          }
          if (me.isConnected && row.querySelectorAll('.other').length === ${others}) break;
        }
        return [${width}, row.offsetHeight, row.scrollWidth <= row.clientWidth, row.querySelectorAll('.other').length];
      })()`),
    );
  }
  assert.deepEqual(rows, [[800, 28, true, 3], [860, 28, true, 3], [900, 28, true, 3], [959, 28, true, 3], [960, 28, true, 5], [1030, 28, true, 5], [1119, 28, true, 5], [1120, 28, true, 5]]);
});

test('the sign-in card fits inside the window down to 305 px', { timeout: 60_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const width of [305, 320, 390]) {
    const page = await browser.newPage({ width, height: 700 });
    await page.goto(`${running.url}/`);
    await page.waitFor(SIGNED_OUT);
    const { left, right } = await page.evaluate(`(() => { const { left, right } = document.querySelector('.login .card').getBoundingClientRect(); return { left, right }; })()`);
    assert.ok(left >= 16 && right <= width - 16, `${left} to ${right} px at ${width} px`);
  }
});

test('a project that is gone or not shared says so, and offers only the way back to the talks', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const owner = await signIn(running.url, 'owner');
  const created = await call(running.url, '/api/projects', { method: 'POST', cookie: owner, body: { title: 'Private talk' } });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  await page.evaluate(`fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'stranger', name: 'Stranger', isOrgMember: true }) }).then((r) => r.status)`);
  await page.goto(`${running.url}/project/${encodeURIComponent(created.data.project.id)}`);
  await page.waitFor(`document.body.textContent.includes('This project does not exist, or it is not shared with you.')`);
  const buttons = await page.evaluate(`[...document.querySelectorAll('button')].map((b) => [b.getAttribute('aria-label'), b.textContent.trim(), b.querySelector('img')?.getAttribute('src')])`);
  assert.deepEqual(buttons, [['Back to the talks', 'tycho.talk', '/brand/favicon-192x192.png']]);
  assert.equal(await page.evaluate(`document.body.textContent.includes('Loading…')`), false);
  assert.equal(await page.evaluate(`!!document.querySelector('iframe')`), false);
});

const pageSignIn = (page, login) =>
  page.evaluate(`fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: '${login}', name: '${login}', isOrgMember: true }) }).then((r) => r.status)`);
const SIGNED_IN = `!!document.querySelector('.browser')`;
const SIGNED_OUT = `!!document.querySelector('.login')`;
const ITEM = (text) => `[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
async function signOut(page) {
  await page.evaluate(`document.querySelector('.me').click()`);
  await page.waitFor(`!!${ITEM('Sign out')}`);
  await page.evaluate(`${ITEM('Sign out')}.click()`);
}

test('a sign-out in one tab sends the other tabs to the sign-in page, and a sign-in brings them back', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const first = await browser.newPage({ width: 1280, height: 800 });
  const second = await browser.newPage({ width: 1280, height: 800 });
  await first.goto(`${running.url}/`);
  assert.equal(await pageSignIn(first, 'claudio'), 200);
  await first.goto(`${running.url}/`);
  await second.goto(`${running.url}/`);
  await first.waitFor(SIGNED_IN);
  await second.waitFor(SIGNED_IN);

  await signOut(first);
  await first.waitFor(SIGNED_OUT);
  await second.waitFor(SIGNED_OUT, 5000);

  assert.equal(await pageSignIn(first, 'claudio'), 200);
  await first.goto(`${running.url}/`);
  await second.waitFor(SIGNED_IN, 10000);
});

async function deckFrame(page, origin) {
  return async (expression) => {
    const { frameTree } = await page.send('Page.getFrameTree', {});
    const frame = (frameTree.childFrames ?? []).map((child) => child.frame).find((f) => f.securityOrigin === origin);
    if (!frame) return undefined;
    const { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'app-test' });
    return (await page.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true })).result.value;
  };
}

async function until(probe, what, ms = 60_000) {
  const end = Date.now() + ms;
  while (!(await probe())) {
    assert.ok(Date.now() < end, what);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const DIALOG_TITLE = `[...document.querySelectorAll('.dialog h3')].map((h) => h.textContent)`;

test('a deck on an origin of its own carries the way back, the title, and the actions of the app in the menu bar of the editor', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  assert.notEqual(deck, new URL(running.url).origin);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const id = await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Isolated' }) }).then((r) => r.json()).then((d) => d.project.id)`);
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const inDeck = await deckFrame(page, deck);
  await until(() => inDeck(`document.readyState === 'complete' && !!document.querySelector('.beeson-session-share:not([hidden])') && !!document.querySelector('.beeson-edit-titlebar .lead .beeson-session-back:not([hidden])')`), 'the Share and back buttons of the deck to appear');
  await until(() => inDeck(`document.querySelector('.beeson-edit-titlebar .file').textContent === 'Isolated'`), 'the title of the talk in the title bar', 10_000);
  assert.deepEqual(await inDeck(`(() => { const b = document.querySelector('.beeson-session-back'); const i = b.querySelector('img'); return [b.textContent.trim(), new URL(i.src).pathname.endsWith('/brand/logo.png'), i.complete && i.naturalWidth > 0]; })()`), ['tycho.talk', true, true]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('button, a')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`), []);

  const FILE_MENU = `!!document.querySelector('.beeson-edit-menu[aria-label=File] .item')`;
  await until(async () => (await inDeck(FILE_MENU)) || (await inDeck(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'File').click()`), false), 'the File menu to open', 10_000);
  const items = await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((l) => l.textContent)`);
  for (const label of ['Import Slide From…', 'Files']) assert.ok(items.includes(label), `${label} in ${items}`);
  for (const label of ['Update Theme…', 'Git and GitHub…', 'Git and GitHub']) assert.equal(items.includes(label), false, `${label} in ${items}`);
  await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === 'Files').click()`);
  await page.waitFor(`!!document.querySelector('.beeson-file-tree .row')`, 5000);
  await until(async () => (await inDeck(FILE_MENU)) || (await inDeck(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'File').click()`), false), 'the File menu to open again', 10_000);
  await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === 'Files').click()`);
  await page.waitFor(`!document.querySelector('.beeson-file-tree')`, 5000);

  await inDeck(`document.querySelector('.beeson-session-share').click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('Share')`, 5000);
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`${DIALOG_TITLE}.length === 0`, 5000);

  await inDeck(`document.querySelector('.beeson-session-back').click()`);
  await page.waitFor(`location.pathname === '/' && !!document.querySelector('.browser')`, 5000);
});

const inMainWorld = (inDeck, code) => inDeck(`(() => { const s = document.createElement('script'); s.textContent = ${JSON.stringify(code)}; document.head.append(s); s.remove(); })()`);

test('an editor open past the life of its project cookie is given a new cookie by the app, and its requests still pass', { timeout: 120_000 }, async (t) => {
  const ttl = 3000;
  const running = await boot(t, { deckPort: 0, projectCookieTtlMs: ttl });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const id = await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Long day' }) }).then((r) => r.json()).then((d) => d.project.id)`);
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const inDeck = await deckFrame(page, deck);
  await until(() => inDeck(`document.readyState === 'complete' && !!document.querySelector('.beeson-edit-titlebar .lead .beeson-session-back:not([hidden])')`), 'the editor to join its session');
  await inMainWorld(inDeck, `{ const mark = () => { if (BeesonSession.client().connection === 'online') document.documentElement.dataset.joined = '1'; }; BeesonSession.client().on('state', mark); mark(); }`);
  await until(() => inDeck(`document.documentElement.dataset.joined === '1'`), 'the session to be online');
  await new Promise((done) => setTimeout(done, ttl + 1000));
  await inMainWorld(inDeck, `{ const c = BeesonSession.client(); c.transport.events(c.token, c.since, 0).then(() => (document.documentElement.dataset.after = 'ok'), (e) => (document.documentElement.dataset.after = String(e.status))); }`);
  await until(async () => !!(await inDeck(`document.documentElement.dataset.after`)), 'a request of the session after the cookie expired', 20_000);
  assert.equal(await inDeck(`document.documentElement.dataset.after`), 'ok');
});

test('a deck on an origin of its own reads the files of another project opened before, from which a paste carries them', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const create = (title) => page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: ${JSON.stringify(title)} }) }).then((r) => r.json()).then((d) => d.project.id)`);
  const [from, into] = [await create('Copied from'), await create('Pasted into')];
  assert.equal(await page.evaluate(`fetch('/api/projects/${from}/files/figures/carried.png', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: new Uint8Array([137, 80, 78, 71]) }).then((r) => r.status)`), 200);
  const visit = async (id) => {
    await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
    const inDeck = await deckFrame(page, deck);
    await until(() => inDeck(`document.readyState === 'complete' && location.pathname.startsWith('/p/${id}/')`), 'the deck to open');
    return inDeck;
  };
  await visit(from);
  const inDeck = await visit(into);
  await inDeck(`void fetch('/p/${from}/figures/carried.png').then((r) => (document.documentElement.dataset.carried = r.status))`);
  await until(() => inDeck(`!!document.documentElement.dataset.carried`), 'the file of the other project to be read');
  assert.equal(await inDeck(`document.documentElement.dataset.carried`), '200');
});

test('a talk on an older theme, whose editor has no menu of the app, offers the update of its theme in the frame of the app', { timeout: 120_000 }, async (t) => {
  const themes = mkdtempSync(join(tmpdir(), 'slides-pwa-themes-'));
  t.after(() => rmSync(themes, { recursive: true, force: true }));
  mkdirSync(join(themes, '0.1.0', 'theme'), { recursive: true });
  const running = await boot(t, { deckPort: 0, themesDir: themes });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const send = (path, method = 'GET', body) => page.evaluate(`fetch(${JSON.stringify(path)}, { method: '${method}', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''} }).then((r) => r.json())`);
  const { project } = await send('/api/projects', 'POST', { title: 'Old talk' });
  const current = project.themeVersion;
  await send(`/api/projects/${project.id}/theme-upgrade`, 'POST', { targetVersion: '0.1.0' });
  assert.equal((await send(`/api/projects/${project.id}`)).project.themeVersion, '0.1.0');

  await page.goto(`${running.url}/project/${encodeURIComponent(project.id)}`);
  const UPDATE = `[...document.querySelectorAll('.titlebar button')].find((b) => b.textContent.trim() === 'Update theme…')`;
  await page.waitFor(`!!${UPDATE} && !!document.querySelector('iframe')`, 10_000);
  assert.equal(await page.evaluate(`document.querySelector('iframe').getBoundingClientRect().top - document.querySelector('.titlebar').getBoundingClientRect().bottom`), 0, 'the bar covers the menus of the older editor');
  assert.equal(await page.evaluate(`document.documentElement.scrollWidth > document.documentElement.clientWidth`), false);
  await page.evaluate(`${UPDATE}.click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('Update theme')`, 5000);
  assert.match(await page.evaluate(`document.querySelector('.dialog').textContent`), new RegExp(`theme ${current.replace(/\./g, '\\.')}`));
  await page.evaluate(`[...document.querySelectorAll('.dialog button')].find((b) => b.textContent.trim() === 'Update').click()`);
  await page.waitFor(`${DIALOG_TITLE}.length === 0`, 30_000);
  assert.equal((await send(`/api/projects/${project.id}`)).project.themeVersion, current);
  const inDeck = await deckFrame(page, deck);
  await until(() => inDeck(`!!document.querySelector('.beeson-edit-titlebar .lead .beeson-session-back:not([hidden])')`), 'the editor of the current theme to load');
  await page.waitFor(`!document.querySelector('.titlebar')`, 5000);
});

test('a menu of the app highlights one item, the one under the pointer or the one chosen with the keys', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Lit' }) })`);
  await page.goto(`${running.url}/`);
  await page.waitFor(`!!document.querySelector('.tile .more')`, 5000);
  const center = (sel) => page.evaluate(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const mouse = (type, { x, y }) => page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  const lit = `[...document.querySelectorAll('.menu [role^=menuitem]')].filter((b) => getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)').map((b) => b.textContent.trim())`;
  const more = await center(`document.querySelector('.tile .more')`);
  await mouse('mouseMoved', more);
  await mouse('mousePressed', more);
  await mouse('mouseReleased', more);
  await page.waitFor(`!!document.querySelector('.menu [role^=menuitem]')`);
  assert.deepEqual(await page.evaluate(lit), []);
  const second = await center(`document.querySelectorAll('.menu [role^=menuitem]')[1]`);
  await mouse('mouseMoved', second);
  const name = await page.evaluate(`document.querySelectorAll('.menu [role^=menuitem]')[1].textContent.trim()`);
  await page.waitFor(`JSON.stringify(${lit}) === ${JSON.stringify(JSON.stringify([name]))}`, 2000);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  const third = await page.evaluate(`document.querySelectorAll('.menu [role^=menuitem]:not([aria-disabled=true])')[2]?.textContent.trim()`);
  assert.deepEqual(await page.evaluate(lit), [third]);
});

test('the sign-in page shows group members only the GitHub sign-in, and the invitation only to people with an invite link', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { githubClientId: 'id', githubClientSecret: 'secret', devAuth: false, deckPort: 0 });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844 });
  await page.goto(`${running.url}/`);
  await page.waitFor(SIGNED_OUT);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('button, a, input')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`), ['Sign in with GitHub']);
  assert.doesNotMatch(await page.evaluate('document.body.innerText'), /invit|organi[sz]ation|member/i);
  await page.goto(`${running.url}/?invite=abc123`);
  await page.waitFor(SIGNED_OUT);
  assert.match(await page.evaluate('document.body.innerText'), /invited/i);
  assert.doesNotMatch(await page.evaluate('document.body.innerText'), /abc123/);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('input')].filter((i) => i.getClientRects().length).length`), 0);
});

test('a new talk starts from Blank or Template, with Your Title as the placeholder of its title', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  await page.goto(`${running.url}/`);
  await page.waitFor(SIGNED_IN);
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'New talk').click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('New talk')`, 5000);
  assert.equal(await page.evaluate(`document.querySelector('.dialog input[name=title]').placeholder`), 'Your Title');
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.dialog [role=radiogroup]')].map((g) => [...g.querySelectorAll('[role=radio]')].map((r) => r.textContent.trim()))`), [['Blank', 'Template'], ['Talk', 'Poster']]);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.dialog select')].length`), 0);
});

test('no view scrolls sideways at a phone width, and the actions on a talk are kept in its menu', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { adminLogins: ['claudio'] });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  for (const title of ['Periodic Orbits in the Circular Restricted Three-Body Problem', 'Lab meeting']) {
    await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: ${JSON.stringify(title)} }) })`);
  }
  const WIDE = `document.documentElement.scrollWidth > document.documentElement.clientWidth`;
  await page.goto(`${running.url}/`);
  await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
  assert.equal(await page.evaluate(WIDE), false);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.tile button, .tile a')].some((b) => b.getClientRects().length && b.textContent.trim() === 'Delete')`), false);
  await page.waitFor(`!!document.querySelector('.tile .more')`, 5000);
  await page.evaluate(`document.querySelector('.tile .more').click()`);
  await page.waitFor(`!!${ITEM('Delete…')}`, 5000);
  await page.goto(`${running.url}/admin`);
  await page.waitFor(`!!document.querySelector('.admin')`);
  assert.equal(await page.evaluate(WIDE), false);
});

test('every view offers CLI tokens, New talk names its choices, the admin tables fit a phone, and a tile shows the first slide of its talk (#329)', { timeout: 180_000 }, async (t) => {
  const running = await boot(t, { adminLogins: ['claudio'] });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Demo', template: 'demo' }) })`);
  await page.goto(`${running.url}/`);
  await page.waitFor(`(() => { const i = document.querySelector('.thumb img'); return !!i && i.complete && i.naturalWidth > 0 && !!i.getClientRects().length; })()`, 120_000);
  assert.equal(await page.evaluate(`!!document.querySelector('.thumb strong')?.getClientRects().length`), false, 'the title is drawn over the slide');
  const thumbMode = () => page.evaluate(`new URL(document.querySelector('.thumb img').src).searchParams.get('mode')`);
  for (const scheme of ['light', 'dark']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await page.waitFor(`new URL(document.querySelector('.thumb img').src).searchParams.get('mode') === ${JSON.stringify(scheme)}`, 5000).catch(() => {});
    assert.equal(await thumbMode(), scheme, `the tile does not follow the system to ${scheme} mode`);
  }

  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'New talk').click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('New talk')`, 5000);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.dialog .choices > span')].filter((s) => s.getClientRects().length).map((s) => s.textContent)`), ['Start from', 'Kind']);
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`${DIALOG_TITLE}.length === 0`, 5000);

  await page.goto(`${running.url}/admin`);
  await page.waitFor(`!!document.querySelector('.admin')`);
  await page.evaluate(`document.querySelector('.me').click()`);
  await page.waitFor(`!!${ITEM('CLI tokens…')}`, 5000);
  await page.evaluate(`${ITEM('CLI tokens…')}.click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('CLI tokens')`, 5000);
  await page.evaluate(`document.querySelector('input[aria-label="Token name"]').focus()`);
  await page.send('Input.insertText', { text: 'Desk' });
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
  await page.waitFor(`!!document.querySelector('input[aria-label="New token"]')?.value`, 5000);

  const phone = await browser.newPage({ width: 390, height: 844 });
  await phone.goto(`${running.url}/admin`);
  await phone.waitFor(`document.querySelectorAll('.admin .table td').length > 0`);
  assert.deepEqual(await phone.evaluate(`[...document.querySelectorAll('.admin .table')].filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.scrollWidth + ' > ' + t.clientWidth)`), [], 'an admin table scrolls sideways on a phone');
  assert.match(await phone.evaluate(`getComputedStyle(document.querySelector('.admin .table td[data-label]'), '::before').content`), /Theme/);
});

test('the message of a taken token name moves no other part of the CLI tokens dialog, on a desktop and on a phone', { timeout: 180_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const BOXES = `(() => {
    const box = (e) => { const r = e.getBoundingClientRect(); return [e.textContent.trim(), r.x, r.y, r.width, r.height].join(' '); };
    const buttons = [...document.querySelectorAll('.dialog button')].filter((b) => ['Create', 'Done'].includes(b.textContent.trim()));
    return [...document.querySelectorAll('.dialog .list > div')].concat(buttons).map(box);
  })()`;
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ]) {
    const page = await browser.newPage({ width, height });
    await page.goto(`${running.url}/`);
    assert.equal(await pageSignIn(page, `places${width}`), 200);
    for (const name of ['Laptop', 'Desk']) {
      await page.evaluate(`fetch('/api/auth/cli-tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ name: ${JSON.stringify(name)} }) }).then((r) => r.status)`);
    }
    await page.goto(`${running.url}/`);
    await page.waitFor(SIGNED_IN);
    await page.evaluate(`document.querySelector('.me').click()`);
    await page.waitFor(`!!${ITEM('CLI tokens…')}`, 5000);
    await page.evaluate(`${ITEM('CLI tokens…')}.click()`);
    await page.waitFor(`document.querySelectorAll('.dialog .list > div').length === 2`, 10_000);
    await page.evaluate(`document.querySelector('input[aria-label="Token name"]').focus()`);
    await page.send('Input.insertText', { text: ' laptop ' });
    const before = await page.evaluate(BOXES);
    assert.equal(before.length, 4, `${width} px`);
    await page.evaluate(`[...document.querySelectorAll('.dialog button')].find((b) => b.textContent.trim() === 'Create').click()`);
    await page.waitFor(`document.querySelector('.dialog .result.error')?.textContent.includes('One of your CLI tokens already has this name. Choose another name.')`, 10_000);
    assert.deepEqual(await page.evaluate(BOXES), before, `${width} px`);
  }
});

test('the Git pane of the cloud menu and its diff say only what is true, each of its buttons says how it went, the Share dialog follows an accepted invite, and Remove asks first (#329)', { timeout: 180_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const id = await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Shared', template: 'demo' }) }).then((r) => r.json()).then((d) => d.project.id)`);
  const owner = await signIn(running.url, 'claudio');
  const ada = await signIn(running.url, 'ada');
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const FRAME = `document.querySelector('iframe')?.contentWindow`;
  await page.waitFor(`!!${FRAME}?.document?.querySelector('.beeson-edit-menubar')`, 60_000);
  const ask = (message) => page.evaluate(`${FRAME}.eval(${JSON.stringify(`parent.postMessage(${JSON.stringify(message)}, '*')`)}), true`);
  const TEXT = `document.querySelector('.dialog')?.innerText ?? ''`;

  const IN = (code) => page.evaluate(`${FRAME}.eval(${JSON.stringify(code)})`);
  const PANE = `document.querySelector('.beeson-session-git:not([hidden])')`;
  const PANE_TEXT = `(${PANE}?.innerText ?? '')`;
  const press = (label) => IN(`[...${PANE}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const openGit = async () => {
    const GIT_ITEM = `[...document.querySelectorAll('.beeson-edit-menu .item .label')].some((l) => l.textContent === 'Git and GitHub')`;
    await page.waitFor(`${FRAME}.eval(${JSON.stringify(`${GIT_ITEM} || void document.querySelector('.beeson-session-state')?.click()`)})`, 15_000);
    await IN(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === 'Git and GitHub').click()`);
    await page.waitFor(`!!${FRAME}.eval(${JSON.stringify(PANE)})`, 10_000);
  };
  const inPane = (re) => page.waitFor(`${re}.test(${FRAME}.eval(${JSON.stringify(PANE_TEXT)}))`, 10_000);

  await ask({ type: 'slides:command', id: 'git' });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(await page.evaluate(`${DIALOG_TITLE}.includes('Git and GitHub')`), false, 'the Git drawer of the app still opens');
  await openGit();
  assert.equal(await IN(`${PANE}.closest('body') === document.body && getComputedStyle(${PANE}).gridArea.startsWith('insp')`), true, 'the Git pane is not in the right column');
  await inPane('/No commits yet/');
  assert.doesNotMatch(await IN(PANE_TEXT), /nothing to commit/);
  await page.evaluate(`document.querySelector('iframe').focus()`);
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor(`!${FRAME}.eval(${JSON.stringify(PANE)})`, 5000);

  assert.equal((await call(running.url, `/api/projects/${encodeURIComponent(id)}/git/commit`, { method: 'POST', cookie: owner, body: { message: 'First' } })).status, 200);
  const dir = running.pool.projectDir(id);
  for (const file of ['project.json', 'tex.js']) await fsp.appendFile(join(dir, file), '\n');
  await fsp.writeFile(join(dir, 'notes.txt'), 'notes\n');
  await openGit();
  await inPane('/1 changed file/');
  assert.deepEqual(await IN(`[...${PANE}.querySelectorAll('.changes .mono')].map((e) => e.textContent)`), ['notes.txt']);
  await press('Show diff');
  await page.waitFor(`!!${FRAME}.document.querySelector('.beeson-session-git pre')?.textContent`, 10_000);
  assert.doesNotMatch(await IN(`${PANE}.querySelector('pre').textContent`), /project\.json|tex\.js/);
  await IN(`(() => { const i = ${PANE}.querySelector('input[aria-label="Commit message"]'); i.value = 'Second'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await IN(`(() => { const b = [...${PANE}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Commit'); b.click(); return b.getAttribute('aria-busy'); })()`), 'true', 'Commit does not show that it is working');
  await page.waitFor(`/Committed Second/.test(${FRAME}.eval(${JSON.stringify(PANE_TEXT)}))`, 10_000);
  await inPane('/Second/');
  await IN(`(() => { const i = ${PANE}.querySelector('input[aria-label="Commit message"]'); i.value = 'Third'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await press('Commit');
  await page.waitFor(`${FRAME}.eval(${JSON.stringify(`[...${PANE}.querySelectorAll('.result')].map((r) => r.textContent).join()`)}).includes('Nothing to commit')`, 10_000);
  assert.equal(await IN(`${PANE}.querySelector('input[aria-label="Commit message"]').value`), 'Third', 'a commit with nothing to commit cleared the message');
  await press('Close');
  await page.waitFor(`!${FRAME}.eval(${JSON.stringify(PANE)})`, 5000);

  assert.equal((await call(running.url, `/api/projects/${encodeURIComponent(id)}/shares`, { method: 'POST', cookie: owner, body: { login: 'ada', role: 'editor' } })).status, 200);
  await ask({ type: 'slides:share' });
  await page.waitFor(`/@ada\\s+Invited/.test(${TEXT})`, 10_000);
  assert.equal((await call(running.url, `/api/projects/${encodeURIComponent(id)}/invite/respond`, { method: 'POST', cookie: ada, body: { action: 'accept' } })).status, 200);
  await page.waitFor(`/@ada\\s+Editor/.test(${TEXT})`, 10_000);

  await page.evaluate(`(() => { window.confirm = (text) => { window.__asked = text; return false; }; return true; })()`);
  await page.evaluate(`[...document.querySelectorAll('.dialog button')].find((b) => b.textContent.trim() === 'Remove').click()`);
  assert.match(await page.evaluate('window.__asked ?? ""'), /ada/);
  await new Promise((done) => setTimeout(done, 500));
  assert.match(await page.evaluate(TEXT), /@ada\s+Editor/, 'the collaborator was removed without a yes');
});

test('a tab that is still loading is not reloaded when another tab announces its account', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const first = await browser.newPage({ width: 1280, height: 800 });
  const second = await browser.newPage({ width: 1280, height: 800 });
  await first.goto(`${running.url}/`);
  assert.equal(await pageSignIn(first, 'claudio'), 200);
  await first.goto(`${running.url}/`);
  await first.waitFor(SIGNED_IN);

  await second.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `{
      sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads')) + 1));
      const ask = window.fetch;
      let release;
      const held = new Promise((done) => (release = done));
      window.releaseMe = release;
      window.fetch = (input, init) => {
        if (String(input) !== '/api/auth/me') return ask.call(window, input, init);
        window.meAsked = true;
        return held.then(() => ask.call(window, input, init));
      };
    }`,
  });
  await second.goto(`${running.url}/`);
  await second.waitFor('window.meAsked === true');
  await first.evaluate(`fetch('/api/auth/me').then((r) => r.json()).then(({ user }) => new BroadcastChannel('tycho-talk-account').postMessage(user.id))`);
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(await second.evaluate(`sessionStorage.getItem('loads')`), '1');
  await second.evaluate('window.releaseMe()');
  await second.waitFor(SIGNED_IN);
});

test('file reads carry a version, and writes with a stale version are refused instead of overwriting', async (t) => {
  const running = await boot(t);
  const base = running.url;
  const cookie = await signIn(base, 'claudio');
  const created = await call(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Versions', kind: 'talk' } });
  const id = created.data.project.id;

  const first = await call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: '\\newcommand{\\a}{1}\n' });
  assert.equal(first.status, 200);
  const read = await call(base, `/api/projects/${id}/files/preamble.tex`, { cookie });
  assert.ok(read.data.version);
  const other = await call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: '\\newcommand{\\b}{2}\n' });
  assert.equal(other.status, 200);
  const stale = await call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: 'mine', headers: { 'if-match': read.data.version } });
  assert.equal(stale.status, 412);
  assert.match((await call(base, `/api/projects/${id}/files/preamble.tex`, { cookie })).data.text, /\\b/);

  const deck = await call(base, `/api/projects/${id}/files/index.html`, { cookie });
  assert.ok(deck.data.version);
  const edited = deck.data.text.replace('</section>', '<p>First</p></section>');
  const ok = await call(base, `/api/projects/${id}/files/index.html`, { method: 'PUT', cookie, body: edited, headers: { 'if-match': deck.data.version } });
  assert.equal(ok.status, 200);
  const late = await call(base, `/api/projects/${id}/files/index.html`, { method: 'PUT', cookie, body: deck.data.text, headers: { 'if-match': deck.data.version } });
  assert.equal(late.status, 412);
  assert.match((await call(base, `/api/projects/${id}/files/index.html`, { cookie })).data.text, /<p>First<\/p>/);

  const ticket = await call(base, `/api/projects/${id}/ticket`, { method: 'POST', cookie });
  assert.equal(ticket.status, 200);
  assert.match(ticket.data.launchUrl, new RegExp(`/p/${id}/\\.auth\\?ticket=`));
});

const fakeClient = { shell: { slidesAt: () => [1] } };

test('per-conflict three-way merge supports mine, theirs, and both independently while auto-merging clean edits', () => {
  const base = '<section>\n<h2>First</h2>\n<p>Alpha</p>\n<p>Beta</p>\n<p>Gamma</p>\n</section>';
  const mine = '<section>\n<h2>Mine</h2>\n<p>One</p>\n<p>Beta</p>\n<p>Gamma-ours</p>\n</section>';
  const theirs = '<section>\n<h2>Theirs</h2>\n<p>Two</p>\n<p>Beta-clean</p>\n<p>Gamma</p>\n</section>';
  const groups = conflictGroups(fakeClient, base, mine, theirs);
  assert.equal(groups.length, 2);
  const mixed = resolvePerConflict(base, mine, theirs, groups, ['theirs', 'both']);
  assert.ok(mixed.includes('<h2>Theirs</h2>'));
  assert.ok(mixed.includes('Two') && mixed.includes('One'));
  assert.ok(mixed.includes('<p>Beta-clean</p>'));
  assert.ok(mixed.includes('<p>Gamma-ours</p>'));
  assert.ok(balanced(mixed));
});

test('keep both widens to the enclosing element instead of producing unbalanced markup', () => {
  const base = '<div class="slides">\n<section>\n<p><em>Alpha</em></p>\n</section>\n</div>';
  const mine = '<div class="slides">\n<section>\n<p>Alpha <em>Beta</em></p>\n</section>\n</div>';
  const theirs = '<div class="slides">\n<section>\n<p><strong>Alpha</strong> <em>Beta</em></p>\n</section>\n</div>';
  const groups = conflictGroups(fakeClient, base, mine, theirs);
  assert.equal(groups.length, 1);
  assert.ok(groups[0].both);
  const out = resolvePerConflict(base, mine, theirs, groups, ['both']);
  assert.ok(balanced(out), out);
  assert.ok(out.includes('<p><strong>Alpha</strong> <em>Beta</em>\nAlpha <em>Beta</em></p>'), out);
  assert.ok(out.startsWith('<div class="slides">\n<section>\n') && out.endsWith('\n</section>\n</div>'));
});

test('keep both is refused and falls back to mine where no balanced region exists', () => {
  assert.ok(wholeTags('<p class="a>b">One</p>'));
  assert.ok(!wholeTags('p class="m">M'));
  const base = '<p>Alpha\n';
  const mine = '<p>Beta\n';
  const theirs = '<p>Gamma\n';
  const groups = conflictGroups(fakeClient, base, mine, theirs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].both, null);
  assert.equal(resolvePerConflict(base, mine, theirs, groups, ['both']), mine);

  const at = '<div><p>A</p></div>'.indexOf('p>A');
  const ours = { start: at, end: at + 3, text: 'p class="m">M' };
  const other = { start: at, end: at + 3, text: 'p class="t">T' };
  const split = [{ start: at, end: at + 3, ours: [ours], theirs: [other], slide: 1, mineText: '', theirsText: '', removed: false }];
  const b = '<div><p>A</p></div>';
  assert.equal(resolvePerConflict(b, b.slice(0, at) + ours.text + b.slice(at + 3), b.slice(0, at) + other.text + b.slice(at + 3), split, ['both']), '<div><p class="m">M</p></div>');
});

function dialogClient(answers, log = []) {
  globalThis.document ??= fakeDocument();
  return {
    managed: true,
    ended: false,
    on: () => () => {},
    shell: {
      slidesAt: () => [1],
      onSlides: () => '',
      download: () => {},
      dialog: (options) => {
        log.push(options);
        return { el: { remove() {} }, close() {}, open: async () => answers.shift() ?? 'ours' };
      },
    },
  };
}

function fakeDocument() {
  const element = () => ({ className: '', textContent: '', title: '', disabled: false, type: '', id: '', append() {}, setAttribute() {}, addEventListener() {} });
  return { createElement: element, getElementById: () => null, head: { append() {} } };
}

test('the draft is set aside before the choices apply, and a failed snapshot applies nothing', async (t) => {
  const saved = snapshots.setAside;
  t.after(() => (snapshots.setAside = saved));
  const base = '<h2>Base</h2>\n<p>x</p>';
  const draft = '<h2>Draft</h2>\n<p>x</p>';
  const theirs = '<h2>Server</h2>\n<p>x</p>';
  const order = [];
  snapshots.setAside = async (text) => {
    order.push(`aside:${text}`);
    await new Promise((done) => setTimeout(done, 20));
    order.push('saved');
    return { id: 'a' };
  };
  const out = await decide(dialogClient(['theirs']), base, draft, theirs, () => theirs);
  order.push('applied');
  assert.deepEqual(order, [`aside:${draft}`, 'saved', 'applied']);
  assert.equal(out.choice.side, 'theirs');
  assert.equal(out.text, theirs);

  snapshots.setAside = async () => {
    throw new Error('offline');
  };
  assert.equal(await decide(dialogClient(['theirs', 'close']), base, draft, theirs, () => theirs), null);
});

test('an edit that arrives while the dialog is open and overlaps a choice prompts again instead of being dropped', async (t) => {
  const saved = snapshots.setAside;
  t.after(() => (snapshots.setAside = saved));
  snapshots.setAside = async () => ({ id: 'a' });
  const base = '<h2>Base</h2>\n<p>x</p>';
  const draft = '<h2>Draft</h2>\n<p>x</p>';
  const shown = '<h2>Server</h2>\n<p>x</p>';
  const later = '<h2>Later</h2>\n<p>x</p>';
  const dialogs = [];
  const out = await decide(dialogClient(['ours', 'theirs'], dialogs), base, draft, shown, () => later);
  assert.equal(dialogs.length, 2);
  assert.equal(out.text, later);

  const clean = '<h2>Server</h2>\n<p>y</p>';
  const once = [];
  const merged = await decide(dialogClient(['ours'], once), base, draft, shown, () => clean);
  assert.equal(once.length, 1);
  assert.equal(merged.text, '<h2>Draft</h2>\n<p>y</p>');
  assert.equal(merged.again, true);

  assert.deepEqual(rebaseChoice(shown, draft, later), { text: draft, clashes: 1 });
  assert.equal(rebaseChoice(shown, draft, clean).clashes, 0);
});

class FakeCache {
  constructor() {
    this.map = new Map();
  }
  key(r) {
    return new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;
  }
  async match(r) {
    const hit = this.map.get(this.key(r));
    return hit ? hit.clone() : undefined;
  }
  async put(r, res) {
    this.map.set(this.key(r), res);
  }
  async delete(r) {
    return this.map.delete(this.key(r));
  }
  async keys() {
    return [...this.map.keys()].map((u) => new Request(u));
  }
}

class BasicResponse extends Response {
  get type() {
    return 'basic';
  }
  clone() {
    const copy = super.clone();
    Object.defineProperty(copy, 'type', { value: 'basic' });
    return copy;
  }
}

function serviceWorker(routes) {
  const store = new Map();
  const handlers = {};
  const fetched = [];
  const caches = {
    open: async (name) => {
      if (!store.has(name)) store.set(name, new FakeCache());
      return store.get(name);
    },
    keys: async () => [...store.keys()],
    delete: async (name) => store.delete(name),
  };
  const fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, ORIGIN);
    fetched.push(url.pathname + url.search);
    const route = routes[url.pathname + url.search] ?? routes[url.pathname];
    if (!route) throw new TypeError('network down');
    if (route instanceof Error) throw route;
    if (route.gate) await route.gate;
    return new BasicResponse(route.body ?? 'ok', { status: route.status ?? 200, headers: route.headers ?? {} });
  };
  const self = { location: { origin: ORIGIN }, addEventListener: (type, fn) => (handlers[type] = fn), skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const context = vm.createContext({ self, caches, fetch, Response, Request, URL, Headers, console, setTimeout });
  vm.runInContext(readFileSync(join(REPO_ROOT, 'app', 'web', 'public', 'sw.js'), 'utf8'), context);
  async function dispatch(type, extra = {}) {
    const waits = [];
    let responded = null;
    const event = { ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => (responded = p) };
    handlers[type](event);
    const response = responded ? await responded.catch((e) => e) : null;
    await Promise.all(waits);
    return { response, responded: !!responded };
  }
  return {
    store,
    fetched,
    routes,
    dispatch,
    get: (path) => dispatch('fetch', { request: new Request(`${ORIGIN}${path}`) }),
  };
}

test('the service worker keeps the public shell and the config, removes the account caches of an older worker, and caches nothing of an account', async () => {
  const sw = serviceWorker({
    '/': { body: '<html></html>', headers: { 'Content-Type': 'text/html' } },
    '/index.html': { body: '<html></html>', headers: { 'Content-Type': 'text/html' } },
    '/manifest.webmanifest': { body: '{}' },
    '/api/config': { body: '{"deckOrigin":null}' },
    '/api/projects': { body: '{"projects":[1]}' },
    '/api/projects/p1': { body: '{}' },
    '/p/p1/theme/beeson.css': { body: 'css' },
  });
  sw.store.set('tycho-talk-projects-v1', new FakeCache());
  sw.store.set('tycho-talk-user-aaaaaaaaaaaaaaaa-v2', new FakeCache());
  sw.store.set('beeson-slides-shell-v2', new FakeCache());
  sw.store.set('beeson-slides-user-aaaaaaaaaaaaaaaa-v2', new FakeCache());
  sw.store.set('someone-elses-cache', new FakeCache());
  await sw.dispatch('install');
  await sw.dispatch('activate');
  assert.deepEqual([...sw.store.keys()].sort(), ['someone-elses-cache', 'tycho-talk-shell-v2']);
  assert.ok(await sw.store.get('tycho-talk-shell-v2').match('/api/config'));

  delete sw.routes['/api/config'];
  const offlineConfig = await sw.get('/api/config');
  assert.equal(await offlineConfig.response.text(), '{"deckOrigin":null}');

  for (const path of ['/api/auth/me', '/api/projects', '/api/projects/p1', '/p/p1/theme/beeson.css', '/s/token/index.html', '/p/x/.session/events']) assert.equal((await sw.get(path)).responded, false, path);
  assert.deepEqual([...sw.store.keys()].sort(), ['someone-elses-cache', 'tycho-talk-shell-v2']);
});

test('keep both of sibling slides on one line stays in the edited heading, and an element with an id disables it', () => {
  const siblings = '<section><h2>original</h2></section><section><h2>two</h2></section>';
  const mine = siblings.replace('original', 'origami');
  const theirs = siblings.replace('original', 'origins');
  const sGroups = conflictGroups(fakeClient, siblings, mine, theirs);
  assert.equal(sGroups.length, 1);
  assert.equal(siblings.slice(sGroups[0].both.start, sGroups[0].both.end), '<h2>original</h2>');
  assert.equal(resolvePerConflict(siblings, mine, theirs, sGroups, ['both']), '<section><h2>origins</h2>\n<h2>origami</h2></section><section><h2>two</h2></section>');

  const ids = '<li id="item-1">original</li>';
  const iGroups = conflictGroups(fakeClient, ids, '<li id="item-1">origami</li>', '<li id="item-1">origins</li>');
  assert.equal(iGroups.length, 1);
  assert.equal(iGroups[0].both, null);
});

test('keep both of a word in one of two paragraphs on a line duplicates only the edited paragraph', () => {
  const base = '<section>\n<p>original</p><p>Untouched</p>\n</section>';
  const mine = base.replace('original', 'origami');
  const theirs = base.replace('original', 'origins');
  const groups = conflictGroups(fakeClient, base, mine, theirs);
  assert.equal(groups.length, 1);
  const out = resolvePerConflict(base, mine, theirs, groups, ['both']);
  assert.equal(out.split('Untouched').length, 2, out);
  assert.ok(out.startsWith('<section>\n') && out.endsWith('<p>Untouched</p>\n</section>'), out);
  assert.ok(out.includes('origins') && out.includes('origami'), out);
  assert.ok(balanced(out), out);
});

test('keep both is refused where it would copy an untouched block or media element of the edited element, and kept where it copies inline markup', () => {
  const nested = '<section>\n<ul>\n  <li>Point original\n    <ul>\n      <li>Untouched sub-point</li>\n    </ul>\n  </li>\n</ul>\n</section>';
  const column = '<section>\n<div class="col">original <p>Untouched</p></div>\n</section>';
  const video = '<section>\n<div class="col">Point original\n  <video src="media/Untouched.mp4" data-autoplay muted></video>\n</div>\n</section>';
  const viewer = '<section>\n<div class="col">Point original\n  <tycho-viewer src="media/Untouched.json"></tycho-viewer>\n</div>\n</section>';
  const svg = '<section>\n<ul>\n<li>Point original <svg viewBox="0 0 10 10"><title>Untouched</title><path d="M0 0L10 10"/></svg></li>\n</ul>\n</section>';
  const image = '<section>\n<div class="col">Point original\n  <img src="media/Untouched.png">\n</div>\n</section>';
  for (const base of [nested, column, video, viewer, svg, image]) {
    const mine = base.replace('original', 'origami');
    const theirs = base.replace('original', 'origins');
    const groups = conflictGroups(fakeClient, base, mine, theirs);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].both, null, base);
    assert.equal(resolvePerConflict(base, mine, theirs, groups, ['both']).split('Untouched').length, 2);
  }

  const bold = '<section>\n<p>original and <strong>Untouched</strong> bold</p>\n</section>';
  const groups = conflictGroups(fakeClient, bold, bold.replace('original', 'origami'), bold.replace('original', 'origins'));
  assert.equal(groups.length, 1);
  assert.equal(bold.slice(groups[0].both.start, groups[0].both.end), '<p>original and <strong>Untouched</strong> bold</p>');
});

test('install hook reads a replaced inbox, keeps rebased picks, and returns null when setAside fails', async (t) => {
  const saved = snapshots.setAside;
  t.after(() => (snapshots.setAside = saved));
  snapshots.setAside = async () => ({ id: 'a' });
  const listeners = {};
  const rewrites = [];
  const sync = new Sync('alice', '<h2>Original</h2>\n<p>Body</p>', 'e.1');
  sync.edit('<h2>Draft</h2>\n<p>Body</p>');
  const op1 = {
    v: 'e.2',
    client: 'bob',
    seq: 1,
    author: 'bob',
    time: 1,
    patches: [{ start: 4, end: 12, text: 'Other1' }],
    sum: checksum('<h2>Other1</h2>\n<p>Body</p>'),
  };
  let inbox = [op1];
  const dialogs = [];
  let onOpen = null;
  const mock = {
    managed: true,
    ended: false,
    connection: 'offline',
    lostAt: 0,
    hooks: {},
    acked: () => false,
    on: (ev, fn) => {
      (listeners[ev] ??= []).push(fn);
      return () => {};
    },
    rewrite: (fn) => rewrites.push(fn),
    shell: {
      slidesAt: () => [1],
      onSlides: () => '',
      download: () => {},
      dialog: (options) => {
        dialogs.push(options);
        return {
          el: { remove() {} },
          close() {},
          open: async () => {
            if (onOpen) onOpen();
            return 'ours';
          },
        };
      },
    },
  };
  install(mock);
  for (const fn of listeners.state) fn();
  mock.connection = 'online';
  for (const fn of listeners.state) fn();

  let opened = 0;
  onOpen = () => {
    opened++;
    if (opened === 1) {
      inbox = [
        op1,
        {
          v: 'e.3',
          client: 'bob',
          seq: 2,
          author: 'bob',
          time: 2,
          patches: [{ start: 4, end: 10, text: 'Other2' }],
          sum: checksum('<h2>Other2</h2>\n<p>Body</p>'),
        },
      ];
    }
  };
  const win = await mock.hooks.side(sync, null, inbox, () => null, () => inbox);
  assert.equal(dialogs.length, 2);
  assert.equal(win, 'theirs');
  sync.settle(null, inbox, win);
  for (const fn of rewrites.splice(0)) sync.edit(fn(sync.mine));
  assert.equal(sync.mine, '<h2>Draft</h2>\n<p>Body</p>');
  assert.equal(sync.base, '<h2>Other2</h2>\n<p>Body</p>');
  assert.equal(sync.version, 'e.3');

  snapshots.setAside = async () => {
    throw new Error('offline');
  };
  for (const fn of listeners.state) {
    mock.connection = 'offline';
    fn();
  }
  mock.connection = 'online';
  for (const fn of listeners.state) fn();
  onOpen = null;
  const canceled = await dialogClientHook(mock, sync, [
    {
      v: 'e.4',
      client: 'bob',
      seq: 3,
      author: 'bob',
      time: 3,
      patches: [{ start: 4, end: 10, text: 'Other3' }],
      sum: checksum('<h2>Other3</h2>\n<p>Body</p>'),
    },
  ]);
  assert.equal(canceled, null);
  assert.equal(sync.mine, '<h2>Draft</h2>\n<p>Body</p>');
  assert.equal(sync.base, '<h2>Other2</h2>\n<p>Body</p>');
});

function dialogClientHook(mock, sync, ops) {
  mock.shell.dialog = (options) => ({
    el: { remove() {} },
    close() {},
    open: async () => (options.buttons.some((b) => b.value === 'theirs') ? 'theirs' : 'close'),
  });
  return mock.hooks.side(sync, null, ops, () => null, () => ops);
}

test('concurrent raw file writes with the same If-Match serialize so only one wins', async (t) => {
  const running = await boot(t);
  const base = running.url;
  const cookie = await signIn(base, 'claudio');
  const created = await call(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Race', kind: 'talk' } });
  const id = created.data.project.id;

  const first = await call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: '\\newcommand{\\x}{0}\n' });
  assert.equal(first.status, 200);
  const read = await call(base, `/api/projects/${id}/files/preamble.tex`, { cookie });
  const [a, b] = await Promise.all([
    call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: '\\newcommand{\\x}{1}\n', headers: { 'if-match': read.data.version } }),
    call(base, `/api/projects/${id}/files/preamble.tex`, { method: 'PUT', cookie, body: '\\newcommand{\\x}{2}\n', headers: { 'if-match': read.data.version } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 412]);
});

test('a conditional write paused before its write is not undone by a rename of its file', async (t) => {
  const running = await boot(t);
  const base = running.url;
  const cookie = await signIn(base, 'claudio');
  const created = await call(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Rename race', kind: 'talk' } });
  const id = created.data.project.id;
  assert.equal((await call(base, `/api/projects/${id}/files/data/a.txt`, { method: 'PUT', cookie, body: 'original\n' })).status, 200);
  const read = await call(base, `/api/projects/${id}/files/data/a.txt`, { cookie });

  const realMkdir = fsp.mkdir;
  let release;
  let reached;
  const atWrite = new Promise((r) => (reached = r));
  let hold = new Promise((r) => (release = r));
  fsp.mkdir = async (...args) => {
    if (hold && String(args[0]).endsWith('data')) {
      const waiting = hold;
      hold = null;
      reached();
      await waiting;
    }
    return realMkdir(...args);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fsp.mkdir = realMkdir;
    syncBuiltinESMExports();
  });

  const put = call(base, `/api/projects/${id}/files/data/a.txt`, { method: 'PUT', cookie, body: 'edited\n', headers: { 'if-match': read.data.version } });
  await atWrite;
  const moving = call(base, `/api/projects/${id}/files-rename`, { method: 'POST', cookie, body: { from: 'data/a.txt', to: 'data/b.txt' } });
  await Promise.race([moving, new Promise((r) => setTimeout(r, 300))]);
  release();
  const [wrote, moved] = await Promise.all([put, moving]);
  assert.equal(moved.status, 200);
  const paths = (await call(base, `/api/projects/${id}/files`, { cookie })).data.files.map((f) => f.path);
  assert.ok(!paths.includes('data/a.txt'), `PUT ${wrote.status} recreated data/a.txt`);
  const after = await call(base, `/api/projects/${id}/files/data/b.txt`, { cookie });
  assert.equal(after.data.text, wrote.status === 200 ? 'edited\n' : 'original\n');
});

test('a lost event stream rejoins while a canceled decision has a full deck pending', async (t) => {
  const saved = { location: globalThis.location, window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.location = { href: 'https://slides.test/p/x/index.html?edit&session' };
  globalThis.window = { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout };
  globalThis.document ??= fakeDocument();
  const client = new Client({ app: { slides: () => ({}) }, port: { onChange() {}, onSave() {}, onShow() {}, onReload() {} } });
  const hellos = [];
  client.transport.hello = async (request) => {
    hellos.push(request);
    return { client: 'c1', token: 't', person: 'p', name: 'Alice', color: 0, host: false, people: [], known: [], tex: 0, applied: 0, ops: [], text: '<h2>Newest</h2>', v: 'e.9' };
  };
  client.hooks.side = () => Promise.resolve(null);
  client.token = 't';
  client['sync'] = new Sync('c1', '<h2>Original</h2>', 'e.1');
  client['sync'].edit('<h2>Draft</h2>');
  client['since'] = 'e.1';
  client['fresh'] = { text: '<h2>Other</h2>', v: 'e.5' };
  await client['take']({ ops: null, v: 'e.5', people: [], presence: [], tex: 0 });
  await client['joining'];
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hellos.length, 1);
  assert.equal(hellos[0].v, undefined);
  assert.equal(client.version, 'e.9');
  assert.equal(client['sync'].mine, '<h2>Draft</h2>');
});
