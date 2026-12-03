import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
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
  assert.match(rootHtml, /Beeson Slides/);
  assert.match(rootHtml, /manifest\.webmanifest/);

  const manifest = await (await fetch(`${running.url}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, 'standalone');
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('32x32'));
  for (const icon of manifest.icons) {
    const res = await fetch(`${running.url}${icon.src}`);
    assert.equal(res.status, 200, icon.src);
    assert.equal(res.headers.get('content-type'), 'image/png');
  }

  const swText = await (await fetch(`${running.url}/sw.js`)).text();
  assert.match(swText, /PREFETCH_PROJECT/);

  const config = await (await fetch(`${running.url}/api/config`)).json();
  assert.equal(config.deckOrigin, null);

  const spa = await fetch(`${running.url}/project/example-id`);
  assert.match(await spa.text(), /<div id="root"><\/div>/);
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
  assert.deepEqual(buttons, [['Back to the talks', '', '/brand/favicon-192x192.png']]);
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
const USER_CACHES = `caches.keys().then((keys) => keys.filter((k) => k.startsWith('beeson-slides-user-')).length)`;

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
  assert.equal(await inDeck(`document.querySelector('.beeson-edit-titlebar .file').textContent`), 'Isolated');
  assert.deepEqual(await inDeck(`(() => { const b = document.querySelector('.beeson-session-back'); const i = b.querySelector('img'); return [b.textContent.trim(), new URL(i.src).pathname.endsWith('/brand/logo.png'), i.complete && i.naturalWidth > 0]; })()`), ['', true, true]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('button, a')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`), []);

  const FILE_MENU = `!!document.querySelector('.beeson-edit-menu[aria-label=File] .item')`;
  await until(async () => (await inDeck(FILE_MENU)) || (await inDeck(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'File').click()`), false), 'the File menu to open', 10_000);
  const items = await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((l) => l.textContent)`);
  for (const label of ['Copy Slide From…', 'Files…', 'Git and GitHub…']) assert.ok(items.includes(label), `${label} in ${items}`);
  assert.equal(items.includes('Update Theme…'), false);
  assert.equal(items.includes('Keep Offline'), false);
  await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === 'Files…').click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('Files')`, 5000);
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`${DIALOG_TITLE}.length === 0`, 5000);

  await inDeck(`document.querySelector('.beeson-session-share').click()`);
  await page.waitFor(`${DIALOG_TITLE}.includes('Share')`, 5000);
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`${DIALOG_TITLE}.length === 0`, 5000);

  await inDeck(`document.querySelector('.beeson-session-back').click()`);
  await page.waitFor(`location.pathname === '/' && !!document.querySelector('.browser')`, 5000);
  await page.waitFor(`!!document.querySelector('.tile .more')`, 5000);
  await page.evaluate(`document.querySelector('.tile .more').click()`);
  await page.waitFor(`!!document.querySelector('.menu [role^=menuitem]')`, 5000);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.menu [role^=menuitem]')].some((b) => b.textContent === 'Keep offline')`), false);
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

test('Keep Offline in the File menu says when the talk is saved for offline use', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  const id = await page.evaluate(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: 'Carried' }) }).then((r) => r.json()).then((d) => d.project.id)`);
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const inDeck = await deckFrame(page, new URL(running.url).origin);
  await until(() => inDeck(`document.readyState === 'complete' && !!document.querySelector('.beeson-session-share:not([hidden])')`), 'the Share button of the deck to appear');
  const FILE_MENU = `!!document.querySelector('.beeson-edit-menu[aria-label=File] .item')`;
  await until(async () => (await inDeck(FILE_MENU)) || (await inDeck(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'File').click()`), false), 'the File menu to open', 10_000);
  await inDeck(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === 'Keep Offline').click()`);
  await page.waitFor(`!!document.querySelector('.toast') && !document.querySelector('.toast').textContent.startsWith('Saving')`, 60_000);
  assert.equal(await page.evaluate(`document.querySelector('.toast')?.textContent`), 'Carried is kept offline');
});

test('the sign-in page shows lab members only the GitHub sign-in, and the invitation only to people with an invite link', { timeout: 120_000 }, async (t) => {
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
  await first.evaluate(`fetch('/api/auth/me').then((r) => r.json()).then(({ user }) => new BroadcastChannel('beeson-slides-account').postMessage(user.id))`);
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(await second.evaluate(`sessionStorage.getItem('loads')`), '1');
  await second.evaluate('window.releaseMe()');
  await second.waitFor(SIGNED_IN);
});

test('a boot that finds no signed-in account clears the offline caches of the last one', { timeout: 120_000 }, async (t) => {
  const running = await boot(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  assert.equal(await pageSignIn(page, 'claudio'), 200);
  await page.goto(`${running.url}/`);
  await page.waitFor(SIGNED_IN);
  await page.waitFor(`${USER_CACHES}.then((n) => n > 0)`);

  assert.equal(await page.evaluate(`fetch('/api/auth/logout', { method: 'POST', headers: { 'x-slides-app': '1' } }).then((r) => r.status)`), 200);
  await page.goto(`${running.url}/`);
  await page.waitFor(SIGNED_OUT);
  await page.waitFor(`${USER_CACHES}.then((n) => n === 0)`, 10000);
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
    message: async (data) => {
      const answers = [];
      await dispatch('message', { data, origin: ORIGIN, ports: [{ postMessage: (v) => answers.push(v) }] });
      return JSON.parse(JSON.stringify(answers[0]));
    },
    get: (path) => dispatch('fetch', { request: new Request(`${ORIGIN}${path}`) }),
  };
}

test('the service worker keeps public shell and config apart from account caches, and clears them on sign-out', async () => {
  const sw = serviceWorker({
    '/': { body: '<html></html>', headers: { 'Content-Type': 'text/html' } },
    '/index.html': { body: '<html></html>', headers: { 'Content-Type': 'text/html' } },
    '/manifest.webmanifest': { body: '{}' },
    '/api/config': { body: '{"deckOrigin":null}' },
    '/api/projects': { body: '{"projects":[1]}' },
    '/api/auth/me': { body: '{"user":{"id":"u"}}' },
  });
  sw.store.set('beeson-slides-projects-v1', new FakeCache());
  sw.store.set('someone-elses-cache', new FakeCache());
  await sw.dispatch('install');
  await sw.dispatch('activate');
  assert.deepEqual([...sw.store.keys()].sort(), ['beeson-slides-shell-v2', 'someone-elses-cache']);
  assert.ok(await sw.store.get('beeson-slides-shell-v2').match('/api/config'));

  delete sw.routes['/api/config'];
  const offlineConfig = await sw.get('/api/config');
  assert.equal(await offlineConfig.response.text(), '{"deckOrigin":null}');

  assert.equal((await sw.get('/api/auth/me')).responded, false);
  assert.equal((await sw.get('/s/token/index.html')).responded, false);
  assert.equal((await sw.get('/p/x/.session/events')).responded, false);

  assert.deepEqual(await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' }), { ok: true });
  await sw.get('/api/projects');
  const first = sw.store.get('beeson-slides-user-aaaaaaaaaaaaaaaa-v2');
  assert.ok(await first.match('/api/projects'));

  delete sw.routes['/api/projects'];
  assert.equal(await (await sw.get('/api/projects')).response.text(), '{"projects":[1]}');

  sw.routes['/api/projects'] = { status: 401, body: '{}' };
  await sw.get('/api/projects');
  assert.equal(await first.match('/api/projects'), undefined);

  await sw.message({ type: 'SET_USER', key: 'bbbbbbbbbbbbbbbb' });
  assert.ok(!sw.store.has('beeson-slides-user-aaaaaaaaaaaaaaaa-v2'));
  assert.ok(sw.store.has('beeson-slides-user-bbbbbbbbbbbbbbbb-v2'));
  await sw.message({ type: 'CLEAR_USER_CACHES' });
  assert.deepEqual([...sw.store.keys()].filter((k) => k.startsWith('beeson-slides-user-')), []);
});

test('offline prefetch takes only paths of its project, skips no-store answers, answers after caching, and keeps four projects', async () => {
  const routes = {};
  for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) {
    routes[`/p/${id}/theme/beeson.css`] = { body: 'css' };
    routes[`/p/${id}/index.html`] = { body: 'deck', headers: { 'Cache-Control': 'no-store' } };
  }
  routes['/p/p2/theme/beeson.css'] = { body: 'css' };
  const sw = serviceWorker(routes);
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  const cache = sw.store.get('beeson-slides-user-aaaaaaaaaaaaaaaa-v2');

  const answer = await sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/theme/beeson.css', '/p/p1/index.html', 'https://evil.test/p/p1/x.js', '//evil.test/x', '/p/p2/theme/beeson.css', '/api/admin/users'] });
  assert.deepEqual(answer, { ok: true, count: 1 });
  assert.ok(await cache.match('/p/p1/theme/beeson.css'));
  assert.equal(await cache.match('/p/p1/index.html'), undefined);
  assert.ok(!sw.fetched.some((u) => u.includes('evil') || u.includes('/p/p2/') || u.includes('/api/admin')));

  const broken = await sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/missing.png'] });
  assert.equal(broken.ok, false);

  for (const id of ['p2', 'p3', 'p4', 'p5']) await sw.message({ type: 'PREFETCH_PROJECT', projectId: id, urls: [`/p/${id}/theme/beeson.css`] });
  assert.equal(await cache.match('/p/p1/theme/beeson.css'), undefined);
  assert.ok(await cache.match('/p/p5/theme/beeson.css'));

  delete sw.routes['/p/p5/theme/beeson.css'];
  assert.equal(await (await sw.get('/p/p5/theme/beeson.css')).response.text(), 'css');
  await sw.message({ type: 'CLEAR_PROJECT', projectId: 'p5' });
  assert.equal(await cache.match('/p/p5/theme/beeson.css'), undefined);

  sw.routes['/p/p5/theme/beeson.css'] = { body: 'css' };
  sw.routes['/p/p5/figures/cr3bp.js'] = { body: 'js' };
  await sw.get('/p/p5/theme/beeson.css');
  await sw.get('/p/p5/figures/cr3bp.js');
  assert.ok(await cache.match('/p/p5/figures/cr3bp.js'));
  sw.routes['/p/p5/theme/beeson.css'] = { status: 403, body: '{}' };
  await sw.get('/p/p5/theme/beeson.css');
  assert.equal(await cache.match('/p/p5/theme/beeson.css'), undefined);
  assert.equal(await cache.match('/p/p5/figures/cr3bp.js'), undefined);
});

test('an asset answered before a denial of its project is not cached after the denial', async () => {
  let release;
  const routes = { '/p/p1/theme/beeson.css': { body: 'css' }, '/p/p1/slow.js': { body: 'js', gate: new Promise((r) => (release = r)) } };
  const sw = serviceWorker(routes);
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  const cache = sw.store.get('beeson-slides-user-aaaaaaaaaaaaaaaa-v2');
  await sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/theme/beeson.css'] });

  const pending = sw.get('/p/p1/slow.js');
  await new Promise((r) => setTimeout(r, 0));
  sw.routes['/p/p1/theme/beeson.css'] = { status: 403, body: '{}' };
  await sw.get('/p/p1/theme/beeson.css');
  release();
  assert.equal(await (await pending).response.text(), 'js');
  assert.equal(await cache.match('/p/p1/slow.js'), undefined);

  delete sw.routes['/p/p1/slow.js'];
  assert.ok((await sw.get('/p/p1/slow.js')).response instanceof Error);
});

test('an asset answered before the cache of its project is cleared is not cached after the clear, and does not replace the asset saved after it', async () => {
  const sw = serviceWorker({ '/p/p1/theme/editor.js': { body: 'old theme' } });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const hold = () => {
    let release;
    sw.routes['/p/p1/theme/editor.js'] = { body: 'old theme', gate: new Promise((r) => (release = r)) };
    const pending = sw.get('/p/p1/theme/editor.js');
    return async () => {
      release();
      assert.equal(await (await pending).response.text(), 'old theme');
    };
  };
  const saveNew = async () => {
    sw.routes['/p/p1/theme/editor.js'] = { body: 'new theme' };
    assert.equal((await sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/theme/editor.js'] })).ok, true);
  };
  const cached = async () => (await sw.store.get('beeson-slides-user-aaaaaaaaaaaaaaaa-v2').match('/p/p1/theme/editor.js'))?.text();
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  await sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/theme/editor.js'] });

  let release = hold();
  await tick();
  assert.deepEqual(await sw.message({ type: 'CLEAR_PROJECT', projectId: 'p1' }), { ok: true });
  await release();
  assert.equal(await cached(), undefined);

  release = hold();
  await tick();
  await sw.message({ type: 'CLEAR_PROJECT', projectId: 'p1' });
  await saveNew();
  await release();
  assert.equal(await cached(), 'new theme');

  await sw.message({ type: 'CLEAR_USER_CACHES' });
  release = hold();
  await tick();
  await sw.message({ type: 'EVICT_PROJECT', projectId: 'p1' });
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  await saveNew();
  await release();
  assert.equal(await cached(), 'new theme');
});

test('a denial or a 404 of the metadata of a project, and a denial met by a prefetch, evict its saved files and its place in the saved list', async () => {
  const noStore = { 'Cache-Control': 'no-store' };
  const sw = serviceWorker({ '/p/p1/media/secret.png': { body: 'secret' } });
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  const cache = sw.store.get('beeson-slides-user-aaaaaaaaaaaaaaaa-v2');
  const saved = async () => (await cache.match('/__beeson-saved-projects')).json();
  const save = (...files) => sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: files.map((f) => `/p/p1/media/${f}`) });

  for (const status of [403, 404]) {
    assert.deepEqual(await save('secret.png'), { ok: true, count: 1 });
    sw.routes['/api/projects/p1'] = { status, body: '{}', headers: noStore };
    assert.equal((await sw.get('/api/projects/p1')).response.status, status);
    assert.equal(await cache.match('/p/p1/media/secret.png'), undefined, `after a ${status}`);
    assert.deepEqual(await saved(), []);
  }

  sw.routes['/p/p1/media/b.png'] = { status: 403, body: '{}', headers: noStore };
  assert.equal((await save('secret.png', 'b.png')).ok, false);
  assert.equal(await cache.match('/p/p1/media/secret.png'), undefined);
  assert.deepEqual(await saved(), []);
  assert.equal((await save('b.png')).ok, false);

  sw.routes['/p/p1/media/gone.png'] = { status: 404, body: '{}', headers: noStore };
  assert.equal((await save('secret.png', 'gone.png')).ok, false);
});

test('a prefetch skips a 404 of a theme file that the pinned release does not ship, and fails on a 5xx or a network error of it', async () => {
  const noStore = { 'Cache-Control': 'no-store' };
  const sw = serviceWorker({ '/p/p1/theme/editor.js': { body: 'js' }, '/p/p1/theme/session.js': { status: 404, body: '{}', headers: noStore } });
  await sw.message({ type: 'SET_USER', key: 'aaaaaaaaaaaaaaaa' });
  const save = () => sw.message({ type: 'PREFETCH_PROJECT', projectId: 'p1', urls: ['/p/p1/theme/editor.js', '/p/p1/theme/session.js'] });

  assert.deepEqual(await save(), { ok: true, count: 1 });
  sw.routes['/p/p1/theme/session.js'] = { status: 503, body: '{}', headers: noStore };
  assert.equal((await save()).ok, false);
  delete sw.routes['/p/p1/theme/session.js'];
  assert.equal((await save()).ok, false);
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
  assert.equal((await call(base, `/api/projects/${id}/files/media/a.txt`, { method: 'PUT', cookie, body: 'original\n' })).status, 200);
  const read = await call(base, `/api/projects/${id}/files/media/a.txt`, { cookie });

  const realMkdir = fsp.mkdir;
  let release;
  let reached;
  const atWrite = new Promise((r) => (reached = r));
  let hold = new Promise((r) => (release = r));
  fsp.mkdir = async (...args) => {
    if (hold && String(args[0]).endsWith('media')) {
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

  const put = call(base, `/api/projects/${id}/files/media/a.txt`, { method: 'PUT', cookie, body: 'edited\n', headers: { 'if-match': read.data.version } });
  await atWrite;
  const moving = call(base, `/api/projects/${id}/files-rename`, { method: 'POST', cookie, body: { from: 'media/a.txt', to: 'media/b.txt' } });
  await Promise.race([moving, new Promise((r) => setTimeout(r, 300))]);
  release();
  const [wrote, moved] = await Promise.all([put, moving]);
  assert.equal(moved.status, 200);
  const paths = (await call(base, `/api/projects/${id}/files`, { cookie })).data.files.map((f) => f.path);
  assert.ok(!paths.includes('media/a.txt'), `PUT ${wrote.status} recreated media/a.txt`);
  const after = await call(base, `/api/projects/${id}/files/media/b.txt`, { cookie });
  assert.equal(after.data.text, wrote.status === 200 ? 'edited\n' : 'original\n');
});

test('a lost event stream rejoins while a canceled decision holds a full deck', async (t) => {
  const saved = { location: globalThis.location, window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.location = { href: 'https://slides.test/p/x/index.html?edit&session' };
  globalThis.window = { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout };
  globalThis.document ??= fakeDocument();
  const client = new Client({ app: { slides: () => ({}) }, port: { onChange() {}, onSave() {}, onReload() {} } });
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
