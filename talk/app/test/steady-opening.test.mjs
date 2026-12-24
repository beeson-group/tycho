import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launch } from '../../scripts/chrome.mjs';
import { sessionUrl, TALK, talk } from '../../test/helpers/client.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const SLOWDOWN = 6;
const FRAMES_AFTER = 20;
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, mobile: true } };

const RECORDER = `if (window === top) {
  const frames = (window.__frames = []);
  const APP = { '.titlebar .back img': () => 'back', '.titlebar strong': () => 'title' };
  const DECK = {
    '.beeson-session-back .logo': () => 'back',
    '.beeson-edit-titlebar .file': () => 'title',
    '.beeson-edit-titlebar .file:empty + .state': () => 'state without a title',
    '.beeson-edit-menubar [role=menuitem]': (el) => 'menu ' + el.textContent,
    '.beeson-edit-titlebar .right > *': (el) => 'title bar, ' + el.className.replace('beeson-session-', '').split(' ')[0],
    '.beeson-edit-top': () => 'toolbar',
    '.beeson-edit-top .tb': (el) => 'toolbar, ' + (el.dataset.command ?? 'more'),
    '.beeson-edit-nav': () => 'thumbnail column',
    '.beeson-edit-nav .row:first-of-type .frame': () => 'first thumbnail',
    '.beeson-edit-nav .foot button': () => 'add slide',
    '.beeson-session-switch button': (el) => el.textContent,
    '.reveal:not(.beeson-peek)': () => 'slide',
    '.reveal:not(.beeson-peek) .slides > .present': () => 'slide content',
    '.reveal:not(.beeson-peek) .slide-number': () => 'slide number',
    '.reveal:not(.beeson-peek) .progress': () => 'progress bar',
    '.theme-switch': () => 'theme switch',
    '.beeson-edit-inspector': () => 'inspector',
    '.beeson-edit-inspector > .tabs > button': (el) => 'inspector, ' + el.textContent,
    '.beeson-edit-bottom': () => 'status row',
    '.beeson-edit-bottom button, .beeson-edit-bottom .count, .beeson-edit-bottom .slider': (el) => 'status row, ' + (el.getAttribute('aria-label') || (el.matches('.count, .slider') ? el.className : el.textContent)),
  };
  const collect = (doc, parts, at, cover, into) => {
    for (const [selector, name] of Object.entries(parts)) {
      for (const el of doc.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        const box = [r.left + at.left, r.top + at.top, r.right + at.left, r.bottom + at.top];
        if (!r.width || !r.height || box[3] <= cover || box[0] >= innerWidth || box[1] >= innerHeight) continue;
        if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) into[name(el)] ??= box.map((v) => Math.round(v * 100) / 100);
      }
    }
  };
  const sample = () => {
    const parts = {};
    const frame = document.querySelector('iframe');
    const deck = frame?.contentDocument;
    const ground = deck?.querySelector('.reveal') ? [deck.documentElement, deck.body].map((el) => getComputedStyle(el).backgroundColor).filter((color) => color !== 'rgba(0, 0, 0, 0)') : [];
    if (!frame) collect(document, { ...APP, ...DECK }, { left: 0, top: 0 }, 0, parts);
    else {
      const bar = document.querySelector('.titlebar.over')?.getBoundingClientRect().bottom ?? 0;
      collect(document, APP, { left: 0, top: 0 }, 0, parts);
      if (frame.contentDocument) collect(frame.contentDocument, DECK, frame.getBoundingClientRect(), bar, parts);
    }
    frames.push({ at: Math.round(performance.now()), parts, ground });
  };
  const tick = () => {
    requestAnimationFrame(tick);
    const deck = document.querySelector('iframe')?.contentWindow;
    const realm = deck?.document?.body ? deck : window;
    if (!realm.document.documentElement) return;
    const observer = new realm.ResizeObserver(() => (observer.disconnect(), sample()));
    observer.observe(realm.document.documentElement);
  };
  requestAnimationFrame(tick);
}`;

const USABLE = `(async () => {
  const deck = document.querySelector('iframe')?.contentWindow ?? window;
  if (!(await deck.BeesonEditor?.ready.then(() => true))) return false;
  if (deck !== window && (deck.BeesonSession?.client?.()?.connection !== 'online' || document.querySelector('.titlebar.over'))) return false;
  return deck.document.querySelector('.beeson-edit-nav .row') !== null;
})()`;

export async function placesOf(page, url, remembered = {}, script = '') {
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { for (const kept of [localStorage, sessionStorage]) Object.assign(kept, ${JSON.stringify(remembered)}); } catch {}` });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER });
  await page.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN });
  await page.goto(url);
  await page.waitFor(USABLE, 60_000);
  const seen = await page.evaluate('window.__frames.length');
  await page.waitFor(`window.__frames.length > ${seen + FRAMES_AFTER}`, 60_000);
  return page.evaluate('window.__frames');
}

export function movements(frames) {
  const parts = new Map();
  for (const { at, parts: shown } of frames) {
    for (const [name, box] of Object.entries(shown)) {
      const part = parts.get(name) ?? { first: box, at, moved: 0, places: [[at, box]] };
      parts.set(name, part);
      part.moved = Math.max(part.moved, ...box.map((v, i) => Math.abs(v - part.first[i])));
      if (box.some((v, i) => v !== part.places.at(-1)[1][i])) part.places.push([at, box]);
    }
  }
  return parts;
}

function steady(frames, expected) {
  const parts = movements(frames);
  for (const name of expected) assert.ok(parts.has(name), `${name} was not shown, only ${[...parts.keys()].join(', ')}`);
  const moved = [...parts].filter(([, part]) => part.moved > 1).map(([name, { moved, places }]) => `${name} moved by ${moved.toFixed(1)} px: ${places.map(([at, box]) => `${JSON.stringify(box)} at ${at} ms`).join(', ')}`);
  assert.deepEqual(moved, []);
  const grounds = new Set(frames.flatMap(({ ground }) => ground));
  assert.ok(grounds.size <= 1, `the ground behind the slide is painted in more than one color: ${[...grounds].join(', ')}`);
  const last = frames.at(-1).parts;
  assert.deepEqual([...parts.keys()].filter((name) => !last[name]), [], 'a part was shown and then taken away');
  return last;
}

const undo = [];
after(async () => {
  for (const step of undo.reverse()) await step();
});
const folder = mkdtempSync(join(tmpdir(), 'tycho-talk-steady-'));
undo.push(() => rmSync(folder, { recursive: true, force: true }));
const browser = await launch({ offline: false });
undo.push(() => browser.close());

async function appUrls() {
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: ROOT, dataDir: join(folder, 'data'), devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {} });
  undo.push(() => running.close());
  const call = async (path, body, cookie) => {
    const answer = await fetch(`${running.url}${path}`, { method: 'POST', headers: { origin: running.url, 'x-slides-app': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    return { data: await answer.json(), cookie: answer.headers.getSetCookie().find((c) => c.startsWith('slides_session='))?.split(';')[0] };
  };
  const { cookie } = await call('/api/auth/dev-login', { login: 'ann', name: 'Ann', isOrgMember: true });
  const made = async (title, text) => {
    const { project } = (await call('/api/projects', { title }, cookie)).data;
    writeFileSync(join(running.pool.projectDir(project.id), 'index.html'), text);
    return `${running.url}/project/${project.id}`;
  };
  const page = await browser.newPage({ width: 16, height: 16 });
  await page.send('Network.setCookie', { name: 'slides_session', value: cookie.slice(cookie.indexOf('=') + 1), url: running.url });
  await page.close();
  return [await made('Periodic orbits', TALK), await made('Broken', TALK.replaceAll('theme/beeson.js', 'theme/missing.js'))];
}

function offlineUrl() {
  for (const dir of ['theme', 'brand']) symlinkSync(join(ROOT, dir), join(folder, dir), 'junction');
  writeFileSync(join(folder, 'index.html'), TALK);
  return `${pathToFileURL(join(folder, 'index.html')).href}?edit`;
}

const [steadyUrl, broken] = await appUrls();
const PLACES = { 'the app': steadyUrl, 'the offline editor': offlineUrl(), 'the edit command': sessionUrl((await talk({ after: (fn) => undo.push(fn) })).edit) };
const ALWAYS = ['menu File', 'toolbar', 'slide', 'status row'];
const DESKTOP = [...ALWAYS, 'title', 'thumbnail column', 'first thumbnail', 'inspector'];

async function opened(size, url, expected, remembered, script) {
  const page = await browser.newPage(SIZES[size]);
  try {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: size === 'phone' ? 'light' : 'dark' }] });
    const last = steady(await placesOf(page, url, remembered, script), expected);
    const scheme = await page.evaluate(`getComputedStyle((document.querySelector('iframe')?.contentDocument ?? document).documentElement).colorScheme`);
    assert.equal(scheme, size === 'phone' ? 'light' : 'dark', 'the controls of the editor do not follow the color scheme of the system');
    return last;
  } finally {
    await page.evaluate('localStorage.clear()').catch(() => {});
    await page.close();
  }
}

for (const [where, url] of Object.entries(PLACES)) {
  for (const size of Object.keys(SIZES)) {
    test(`no part moves while a talk is opened with ${where} on a ${size}`, { timeout: 120_000 }, () => opened(size, url, size === 'desktop' ? DESKTOP : ALWAYS));
  }
}

test('no part moves while a talk is opened with a wide thumbnail column and the inspector closed', { timeout: 120_000 }, async () => {
  const last = await opened('desktop', PLACES['the app'], [...ALWAYS, 'title', 'Slides', 'Files', 'first thumbnail'], { 'beeson-nav-w': '300', 'beeson-inspector': '0' });
  assert.deepEqual([last['thumbnail column'][2], last.inspector], [300, undefined]);
});

test('no part moves while a talk is opened with the Comments tab open on a phone', { timeout: 120_000 }, async () => {
  const last = await opened('phone', PLACES['the app'], [...ALWAYS, 'inspector'], { 'beeson-session-comments-pane': '1' });
  assert.ok(last.inspector[1] > last.slide[3], 'the Comments tab is not under the slide');
});

test('no part moves while a talk is opened in a frame that gets its width after the first script', { timeout: 120_000 }, () =>
  opened('desktop', PLACES['the app'], DESKTOP, {}, `if (window === top) new MutationObserver(() => {
    const frame = document.querySelector('iframe');
    if (!frame || frame.dataset.held) return;
    frame.dataset.held = '1';
    frame.style.width = '0';
    const wait = () => (frame.contentWindow.BeesonPlaces ? (frame.style.width = '') : setTimeout(wait));
    wait();
  }).observe(document, { childList: true, subtree: true });`));

test('a talk whose editor does not start keeps its title in the bar of the app', { timeout: 120_000 }, async () => {
  const page = await browser.newPage(SIZES.desktop);
  try {
    await page.goto(broken);
    await page.waitFor(`document.querySelector('.titlebar strong')?.textContent === 'Broken'`, 20_000);
  } finally {
    await page.close();
  }
});

test('a deck whose size is given in percent opens in the editor', { timeout: 120_000 }, async () => {
  writeFileSync(join(folder, 'percent.html'), TALK.replace('Beeson.start({', "Beeson.start({ width: '100%', height: '100%',"));
  const page = await browser.newPage(SIZES.desktop);
  try {
    await page.goto(PLACES['the offline editor'].replace('index.html', 'percent.html'));
    await page.waitFor(USABLE, 60_000);
    assert.deepEqual(page.errors, []);
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.reveal')).visibility`), 'visible');
  } finally {
    await page.close();
  }
});

test('the editor starts when the places of its parts cannot be loaded', { timeout: 120_000 }, async () => {
  const page = await browser.newPage(SIZES.desktop);
  try {
    await page.send('Network.enable', {});
    await page.send('Network.setBlockedURLs', { urls: ['*/theme/editor-places.js'] });
    await page.goto(PLACES['the edit command']);
    await page.waitFor(USABLE, 60_000);
    assert.equal(await page.evaluate('typeof window.BeesonPlaces'), 'undefined');
    assert.deepEqual(page.errors.filter((e) => !e.includes('editor-places.js')), []);
    assert.deepEqual(await page.evaluate(`(({ x, y }) => [x, y])(document.querySelector('.reveal').getBoundingClientRect())`), [234, 228]);
  } finally {
    await page.close();
  }
});
