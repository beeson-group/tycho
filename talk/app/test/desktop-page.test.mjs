import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { menuTemplate } from '../../desktop/menu.ts';
import { launch } from '../../scripts/chrome.mjs';
import { press as pressKeys } from '../../test/helpers/editor.mjs';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS, SHOW_PLACE, SYSTEM_LABELS, UPDATE_LABELS } from '../web/src/desktop-labels.ts';
import { deckFrame } from './helpers/deck-frame.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const TEXTS = Object.values(UPDATE_LABELS).filter((label) => typeof label === 'string');
const ALLOWED = new Set([...Object.values(LABELS), ...Object.values(SYSTEM_LABELS), ...TEXTS]);
const LABELS_SHOWN = `[...new Set([...document.querySelectorAll('body, body *')].flatMap((e) => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), ...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim())]).filter(Boolean))]`;
const ITEMS = `[...document.querySelectorAll('.menu [role=menuitem], .menu [role=separator]')].map((i) => i.textContent)`;
const call = async (page, run, ...values) => {
  const { result: root } = await page.send('Runtime.evaluate', { expression: 'window' });
  const { result, exceptionDetails } = await page.send('Runtime.callFunctionOn', {
    objectId: root.objectId,
    functionDeclaration: String(run),
    arguments: values.map((value) => ({ value })),
    awaitPromise: true,
    returnByValue: true,
  });
  assert.equal(exceptionDetails, undefined);
  return result.value;
};
const press = (page, selector, text) =>
  call(page, (at, name) => [...document.querySelectorAll(at)].find((e) => name === undefined || e.textContent.trim() === name).click(), selector, text);
const command = (page, value) => call(page, (sent) => window.standIn.run(sent), value);
const STAND_IN = `(() => {
  const both = () => {
    const runs = new Set();
    return { runs, run: (value) => runs.forEach((run) => run(value)), on: (run) => (runs.add(run), () => runs.delete(run)) };
  };
  const [commands, updates] = [both(), both()];
  const at = { calls: [], login: false, run: commands.run, update: updates.run };
  window.standIn = at;
  window.tychoDesktop = {
    platform: sessionStorage.getItem('platform') ?? 'darwin',
    chooseFolder: async (from) => (at.calls.push(['choose', from]), sessionStorage.getItem('place')),
    chooseFile: async (name, from) => (at.calls.push(['file', name, from]), sessionStorage.getItem('file')),
    showInFinder: async (folder) => void at.calls.push(['show', folder]),
    openAtLogin: async () => at.login,
    setOpenAtLogin: async (on) => (at.calls.push(['login', on]), (at.login = on)),
    cacheTalk: (id) => void at.calls.push(['cache', id]),
    openTalk: (id, updateTheme) => void at.calls.push(['open', id, updateTheme]),
    talkDrawn: (id) => void at.calls.push(['drawn', id]),
    showHome: () => void at.calls.push(['home']),
    run: (entry) => void at.calls.push(['run', entry]),
    onCommand: commands.on,
    onUpdate: (run) => (run({ status: 'none' }), updates.on(run)),
    downloadUpdate: () => void at.calls.push(['download']),
    installUpdate: () => void at.calls.push(['install']),
  };
})()`;

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser.close());

const folder = (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-page-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function boot(t, given = {}) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-page-')));
  const { running, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {}, ...given });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const place = folder(t);
  const open = async ({ desktop = true, width = 1440, height = 844, scheme = 'dark' } = {}) => {
    const page = await browser.newPage({ width, height, mobile: width < 600 });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await page.send('Network.enable');
    await page.send('Network.setExtraHTTPHeaders', { headers: { 'x-tycho-app': key } });
    await page.send('Network.setCookie', { name: 'slides_session', value: session, url: origin });
    if (desktop) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STAND_IN });
    await page.goto(`${origin}/`);
    await call(page, (chosen) => sessionStorage.setItem('place', chosen), place);
    await page.waitFor(`!!document.querySelector('.me')`);
    const ask = (path, body, method = 'POST') =>
      call(
        page,
        (at, verb, sent) =>
          fetch(at, { method: verb, headers: { 'x-slides-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(sent) }).then((r) => r.json()),
        path,
        method,
        body,
      );
    return Object.assign(page, { ask });
  };
  return { running, open, place };
}

const labelsOf = async (page, title) => {
  const seen = new Set();
  const look = async () => (await page.evaluate(LABELS_SHOWN)).forEach((text) => seen.add(text));
  await look();
  await press(page, '.tile .more');
  await page.waitFor(`!!document.querySelector('.menu')`);
  await look();
  await press(page, '.tile .more');
  await press(page, '.me');
  await page.waitFor(`!!document.querySelector('.menu')`);
  await look();
  await press(page, '.me');
  if (await page.evaluate(`!!window.standIn`)) {
    await page.evaluate(`window.standIn.run({ name: 'settings' })`);
    await page.waitFor(`document.querySelector('.dialog input.field')?.value !== '' && !document.querySelector('.dialog [type=checkbox]').disabled`);
    await look();
  }
  return seen;
};

test('the app displays only the labels of the desktop labels file beyond the labels of the web app', { timeout: 60_000 }, async (t) => {
  const { open, place } = await boot(t);
  const web = await open({ desktop: false });
  await web.ask('/api/projects', { title: 'Generals' });
  await web.goto(web.url ?? (await web.evaluate('location.href')));
  await web.waitFor(`!!document.querySelector('.tile')`);
  const known = await labelsOf(web);
  const app = await open();
  await app.waitFor(`!!document.querySelector('.tile')`);
  const { location, name } = await app.evaluate(`fetch('/api/device').then((r) => r.json())`);
  const shown = await labelsOf(app);
  const own = [...shown].filter((text) => !known.has(text) && text !== location && text !== name);
  const words = own.filter((text) => text !== 'Done');
  assert.deepEqual(
    words.filter((text) => !ALLOWED.has(text)),
    [],
  );
  for (const label of [LABELS.location, LABELS.name, LABELS.openAtLogin, LABELS.showInFinder, LABELS.copyPath, LABELS.moveTo, SYSTEM_LABELS.settingsWindow])
    assert.ok(shown.has(label), label);
  for (const label of [LABELS.browse, SYSTEM_LABELS.checkForUpdates, SYSTEM_LABELS.quit, ...TEXTS]) assert.ok(!shown.has(label), label);
  for (const label of ['Share', 'CLI tokens…', 'Sign Out', 'Account']) assert.ok(known.has(label) && !shown.has(label), label);
  for (const label of Object.values(LABELS)) assert.ok(!known.has(label), label);
  assert.equal(basename(place).startsWith('tycho-desktop-page-'), true);
});

test('each entry of the menu bar has a role of the system or a label of the desktop labels file', () => {
  const entries = (items) => items.flatMap((item) => [item, ...entries(item.submenu ?? [])]);
  const all = entries(menuTemplate({ settings: () => {}, openFolder: () => {}, checkForUpdates: () => {}, reload: () => {} }));
  for (const item of all) assert.ok(item.type === 'separator' || (item.role && !item.label) || ALLOWED.has(item.label), JSON.stringify(item));
  assert.ok(all.some((item) => item.label === LABELS.openFolder));
  const packaged = entries(menuTemplate({ settings: () => {}, openFolder: () => {}, checkForUpdates: () => {} }));
  assert.ok(packaged.every((item) => !/reload|^viewMenu$/i.test(`${item.role ?? ''}${item.label ?? ''}`) && !/R$/.test(item.accelerator ?? '')));
});

test('the "…" menu has the folder of the talk before Delete, Move To… moves it, and Delete asks a second time', { timeout: 60_000 }, async (t) => {
  const { open, place } = await boot(t);
  const page = await open();
  await page.ask('/api/projects', { title: 'Low Energy' });
  await page.goto(await page.evaluate('location.href'));
  await page.waitFor(`!!document.querySelector('.tile')`);
  const choose = async (label) => {
    await press(page, '.tile .more');
    await page.waitFor(`!!document.querySelector('.menu')`);
    const items = await page.evaluate(ITEMS);
    await press(page, '.menu [role=menuitem]', label);
    return items;
  };
  const [{ folder: at }] = (await page.evaluate(`fetch('/api/projects').then((r) => r.json())`)).projects;
  assert.deepEqual(await choose(LABELS.showInFinder), [
    'Rename',
    'Set Cover…',
    'Duplicate',
    '',
    LABELS.showInFinder,
    LABELS.copyPath,
    LABELS.moveTo,
    '',
    'Delete',
  ]);
  await page.waitFor(`window.standIn.calls.some(([name]) => name === 'show')`);
  await page.evaluate(
    `Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void window.standIn.calls.push(['copy', text]) } })`,
  );
  await choose(LABELS.copyPath);
  await choose(LABELS.moveTo);
  const moved = join(place, 'talk-low-energy');
  for (const end = Date.now() + 5000; ; await new Promise((done) => setTimeout(done, 50))) {
    const [{ folder: now }] = (await page.evaluate(`fetch('/api/projects').then((r) => r.json())`)).projects;
    if (now === moved) break;
    assert.ok(Date.now() < end, now);
  }
  assert.deepEqual(await page.evaluate(`window.standIn.calls.filter(([name]) => name !== 'cache')`), [
    ['show', at],
    ['copy', at],
    ['choose', at],
  ]);
  await choose('Delete');
  assert.equal(await page.evaluate(`document.activeElement.textContent`), 'Cancel');
  assert.deepEqual(await page.evaluate(`fetch('/api/projects').then((r) => r.json()).then((d) => d.projects.map((p) => p.title))`), ['Low Energy']);
  assert.equal(await page.evaluate(`document.querySelectorAll('.tile').length`), 1);
  await press(page, '.menu [role=menuitem]', 'Cancel');
  assert.equal(await page.evaluate(`document.activeElement.textContent`), 'Delete');
});

test('Settings are saved, and Open Folder… opens the talk of the folder', { timeout: 60_000 }, async (t) => {
  const { open, place } = await boot(t);
  const page = await open();
  await page.evaluate(`window.standIn.run({ name: 'settings' })`);
  await page.waitFor(`document.querySelector('.dialog input.field')?.value === 'talk-<title>'`);
  assert.equal(await page.evaluate(`document.querySelector('.dialog [type=checkbox]').checked`), false);
  await press(page, '.dialog button', LABELS.choose);
  await page.waitFor(`!document.querySelector('.dialog .path').textContent.endsWith('/talks')`);
  assert.equal(await page.evaluate(`document.querySelector('.dialog .path').textContent`), place);
  assert.equal(await page.evaluate(`document.querySelectorAll('.dialog [title]').length`), 0);
  await press(page, '.dialog [type=checkbox]');
  await page.waitFor(`document.querySelector('.dialog [type=checkbox]').checked`);
  await page.evaluate(`document.querySelector('.dialog input.field').select()`);
  await page.send('Input.insertText', { text: '2026-<title>' });
  await press(page, '.dialog button', 'Done');
  await page.waitFor(`fetch('/api/device').then((r) => r.json()).then((d) => d.name === '2026-<title>')`);
  assert.deepEqual(await page.evaluate(`fetch('/api/device').then((r) => r.json())`), { location: place, name: '2026-<title>' });
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['login', true]);

  mkdirSync(join(place, 'empty'));
  await command(page, { name: 'open', folder: join(place, 'empty') });
  await page.waitFor(`/not a talk/.test(document.querySelector('.toast.error')?.textContent)`);
  writeFileSync(
    join(place, 'empty', 'index.html'),
    '<!doctype html><title>Opened</title><div class="reveal"><div class="slides"><section><h2>One</h2></section></div></div>',
  );
  await command(page, { name: 'open', folder: join(place, 'empty') });
  await page.waitFor(`window.standIn.calls.at(-1)[0] === 'open'`);
  const { projects } = await page.evaluate(`fetch('/api/projects').then((r) => r.json())`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', projects.find((p) => p.title === 'Opened').id, false]);
});

test('the home page names the talk that was opened last, and is brought up to date when it is displayed again', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  await page.waitFor(`window.standIn.calls.some(([name, id]) => name === 'cache' && id === null)`);
  const first = (await page.ask('/api/projects', { title: 'First' })).project.id;
  const second = (await page.ask('/api/projects', { title: 'Second' })).project.id;
  await page.evaluate(`window.standIn.run({ name: 'home' })`);
  await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['cache', second]);
  await page.evaluate(`document.querySelector('[aria-label="Open First"]').click()`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', first, false]);
  assert.equal(await page.evaluate(`location.pathname`), '/');
  await page.evaluate(`window.standIn.run({ name: 'home' })`);
  await page.waitFor(`window.standIn.calls.at(-1)[0] === 'cache'`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['cache', first]);
});

for (const width of [1440, 390]) {
  test(`at ${width} px nothing in the Settings window is moved when a setting changes`, { timeout: 60_000 }, async (t) => {
    const { open } = await boot(t);
    const page = await open({ width });
    await page.evaluate(`window.standIn.run({ name: 'settings' })`);
    await page.waitFor(`document.querySelector('.dialog input.field')?.value === 'talk-<title>'`);
    const places = `[...document.querySelectorAll('.dialog, .dialog > *, .dialog button, .dialog input')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y, r.width, r.height].join(' '); })`;
    const before = await page.evaluate(places);
    await press(page, '.dialog button', LABELS.choose);
    await press(page, '.dialog [type=checkbox]');
    await page.waitFor(`document.querySelector('.dialog [type=checkbox]').checked && !document.querySelector('.dialog .path').textContent.endsWith('/talks')`);
    assert.deepEqual(await page.evaluate(places), before);
    assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
  });
}

const OFFER = {
  version: '1.2.0',
  date: new Date(Date.now() - 3.5 * 3_600_000).toISOString(),
  titles: [...Array.from({ length: 12 }, (_, i) => `fix(talk): change ${i + 1}`), 'feat(talk)!: one list of talks', 'fix(talk, web): <b>covers</b> are kept'],
};
const STATES = [
  ['newer', { status: 'newer', ...OFFER }, UPDATE_LABELS.newer],
  ['start of the download', { status: 'downloading', ...OFFER, fraction: 0 }, 'Downloading update (0%)'],
  ['download', { status: 'downloading', ...OFFER, fraction: 0.409 }, 'Downloading update (40%)'],
  ['end of the download', { status: 'downloading', ...OFFER, fraction: 1 }, 'Downloading update (100%)'],
  ['failed', { status: 'failed', ...OFFER }, 'Download failed for 1.2.0. Click to retry.'],
  ['ready', { status: 'ready', ...OFFER }, UPDATE_LABELS.ready],
  ['install failed', { status: 'installFailed', ...OFFER }, 'Install failed for 1.2.0. Click to retry.'],
];
const PLACES = (selector) =>
  `[...document.querySelectorAll('${selector}')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); })`;
const update = (page, value) => call(page, (sent) => window.standIn.update(sent), value);
const mouse = (page, x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
const key = async (page, name) => {
  for (const type of ['rawKeyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Escape: 27 }[name] });
};

for (const [width, scheme] of [
  [1440, 'dark'],
  [1440, 'light'],
  [560, 'dark'],
])
  test(`the update icon has one place and one size in each state, and moves no other part (${width} px, ${scheme})`, { timeout: 60_000 }, async (t) => {
    const { open } = await boot(t);
    const page = await open({ width, scheme });
    await page.ask('/api/projects', { title: 'Low Energy' });
    await page.goto(await page.evaluate('location.href'));
    await page.waitFor(`!!document.querySelector('.tile')`);
    const others = PLACES('.tool, .tool *, .content, .tile, .cap, .cap *, .me, .me *');
    const before = await page.evaluate(others);
    assert.equal(await page.evaluate(`document.querySelectorAll('.update').length`), 0);
    const height = await page.evaluate('innerHeight');
    for (const [name, state, label] of STATES) {
      await update(page, state);
      await page.waitFor(`document.querySelector('.update > button')?.getAttribute('aria-label') === '${label}'`);
      assert.deepEqual(await page.evaluate(PLACES('.update, .update > button')), Array(2).fill(`58 ${height - 52} 32 32`), name);
      assert.deepEqual(await page.evaluate(others), before, name);
      await mouse(page, 74, height - 36);
      await page.waitFor(`document.querySelector('.notes h3')?.textContent === '${label}'`);
      assert.deepEqual(await page.evaluate(others), before, name);
      const [card] = (await page.evaluate(PLACES('.notes'))).map((place) => place.split(' ').map(Number));
      assert.deepEqual([card[0], card[1] + card[3], card[2]], [20, height - 62, 340], name);
      assert.equal(await page.evaluate(`document.querySelector('.version').textContent`), '1.2.0 · 3h ago');
      const listed = await page.evaluate(`[...document.querySelectorAll('.notes li')].map((e) => e.textContent)`);
      assert.deepEqual(listed, ['<b>covers</b> are kept', 'One list of talks', ...[12, 11, 10, 9, 8, 7].map((n) => `Change ${n}`)]);
      assert.equal(await page.evaluate(`document.querySelector('.notes a').textContent`), '6 more changes on GitHub');
      await mouse(page, 40, height - 80);
      assert.equal(await page.evaluate(`!!document.querySelector('.notes')`), true, 'the card stays while the pointer is on it');
      await mouse(page, width - 20, 200);
      await page.waitFor(`!document.querySelector('.notes')`);
    }
    await update(page, { status: 'none' });
    await page.waitFor(`!document.querySelector('.update')`);
    assert.deepEqual(await page.evaluate(others), before);
  });

const hold = async (page, selector, during) => {
  const [x, y] = await page.evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const button = (type) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await mouse(page, x, y);
  await button('mousePressed');
  await during();
  await button('mouseReleased');
};

test('a click on the update icon is not lost when its picture changes before the button of the mouse is released', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  const shows = async (k) => {
    await update(page, STATES[k][1]);
    await page.waitFor(`document.querySelector('.update > button')?.getAttribute('aria-label') === '${STATES[k][2]}'`);
  };
  await shows(2);
  await hold(page, '.update > button > .icon', () => shows(5));
  assert.equal(await page.evaluate(`!!document.querySelector('.dialog')`), true);
});

test('a click on the update icon downloads, retries, and asks before the installation, which is started once', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  const done = () => page.evaluate(`window.standIn.calls.filter(([name]) => name === 'download' || name === 'install').map(([name]) => name)`);
  const click = () => press(page, '.update > button');
  const show = async (k) => {
    await update(page, STATES[k][1]);
    await page.waitFor(`document.querySelector('.update > button')?.getAttribute('aria-label') === '${STATES[k][2]}'`);
    await click();
  };
  await show(0);
  assert.deepEqual(await done(), ['download']);
  await show(2);
  assert.deepEqual(await done(), ['download']);
  await show(4);
  assert.deepEqual(await done(), ['download', 'download']);
  const question = `document.querySelector('.dialog h3')?.textContent === 'Install update 1.2.0 and restart tycho.talk?'`;
  await show(5);
  await page.waitFor(question);
  await press(page, '.dialog button', UPDATE_LABELS.cancel);
  await page.waitFor(`!document.querySelector('.dialog')`);
  await click();
  await page.waitFor(question);
  await press(page, '.dialog button', UPDATE_LABELS.confirm);
  await page.waitFor(`!document.querySelector('.dialog')`);
  await click();
  assert.equal(await page.evaluate(`!!document.querySelector('.dialog')`), false);
  assert.deepEqual(await done(), ['download', 'download', 'install']);
  await show(6);
  await page.waitFor(question);
  await press(page, '.dialog button', UPDATE_LABELS.confirm);
  await page.waitFor(`!document.querySelector('.dialog')`);
  assert.deepEqual(await done(), ['download', 'download', 'install', 'install']);
  await show(4);
  await show(5);
  await page.waitFor(question);
});

test('the card of an update is opened by the keyboard, and closed by Escape', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  await update(page, STATES[0][1]);
  await page.waitFor(`!!document.querySelector('.update')`);
  await page.evaluate(`document.querySelector('.me').focus()`);
  await key(page, 'Tab');
  await page.waitFor(`document.activeElement.matches('.update > button') && !!document.querySelector('.notes')`);
  await key(page, 'Tab');
  assert.equal(await page.evaluate(`document.activeElement.href`), 'https://github.com/beeson-group/tycho/releases/tag/talk-v1.2.0');
  assert.equal(await page.evaluate(`!!document.querySelector('.notes')`), true);
  await key(page, 'Escape');
  await page.waitFor(`!document.querySelector('.notes')`);
});

test('the result of Check for Updates… is displayed in a message', { timeout: 60_000 }, async (t) => {
  const { open, place } = await boot(t);
  const page = await open();
  await page.evaluate(
    `(() => { window.toasts = []; new MutationObserver(() => window.toasts.push(document.querySelector('.toast span')?.textContent)).observe(document.body, { childList: true, characterData: true, subtree: true }); })()`,
  );
  await command(page, { name: 'open', folder: place });
  await page.waitFor(`!!document.querySelector('.toast.error')`);
  for (const [found, text] of [
    [{ status: 'none' }, UPDATE_LABELS.none],
    [null, UPDATE_LABELS.offline],
    [STATES[0][1], UPDATE_LABELS.newer],
  ]) {
    await command(page, { name: 'checked', update: found });
    await page.waitFor(`window.toasts.includes('${text}')`);
  }
});

test('without a menu bar, the menu at the cog has its entries, and the folder is chosen with Browse…', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  await page.evaluate(`sessionStorage.setItem('platform', 'win32')`);
  await page.goto(await page.evaluate('location.href'));
  await page.waitFor(`!!document.querySelector('.me')`);
  const entries = {
    [LABELS.openFolder]: 'openFolder',
    [SYSTEM_LABELS.settings]: 'settings',
    [SYSTEM_LABELS.checkForUpdates]: 'checkForUpdates',
    [SYSTEM_LABELS.quit]: 'quit',
  };
  for (const [label, entry] of Object.entries(entries)) {
    await press(page, '.me');
    await page.waitFor(`!!document.querySelector('.menu')`);
    assert.deepEqual(await page.evaluate(ITEMS), [
      'Logos…',
      '',
      LABELS.openFolder,
      SYSTEM_LABELS.settings,
      SYSTEM_LABELS.checkForUpdates,
      '',
      SYSTEM_LABELS.quit,
    ]);
    await press(page, '.menu [role=menuitem]', label);
    assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['run', entry]);
  }
  await command(page, { name: 'settings' });
  await page.waitFor(`[...document.querySelectorAll('.dialog button')].some((e) => e.textContent === '${LABELS.browse}' && !e.disabled)`);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.dialog button')].some((e) => e.textContent === '${LABELS.choose}')`), false);
});

test('in a browser the page has no part of the desktop app', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open({ desktop: false });
  const parts = `document.querySelectorAll('.update, .notes, .cog').length`;
  assert.equal(await page.evaluate(parts), 0);
  assert.equal(await page.evaluate(`document.querySelector('.brand').getBoundingClientRect().left`), 20);
  assert.deepEqual(await page.evaluate(`['html', 'body', '.tool'].map((at) => getComputedStyle(document.querySelector(at)).getPropertyValue('app-region'))`), [
    'none',
    'none',
    'none',
  ]);
  assert.deepEqual(await page.evaluate(`['html', 'body'].map((at) => getComputedStyle(document.querySelector(at), '::before').content)`), ['none', 'none']);
});

for (const [desktop, screens] of [
  [true, 2],
  [true, 1],
  [false, 2],
])
  test(
    `Present ${desktop ? 'in the desktop app' : 'in a browser'} with ${screens} screens opens ${desktop && screens === 2 ? 'Presenter View and the show in a window' : 'the show over the editor'}`,
    { timeout: 60_000 },
    async (t) => {
      const { open } = await boot(t);
      const page = await open({ desktop });
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `Object.defineProperty(Screen.prototype, 'isExtended', { get: () => ${screens === 2} }); Element.prototype.requestFullscreen = async () => {};`,
      });
      const { id } = (await page.ask('/api/projects', { title: 'Two Screens' })).project;
      await page.goto(new URL(`/project/${id}`, await page.evaluate('location.href')).href);
      const { deckOrigin } = await page.ask(`/api/projects/${id}`, undefined, 'GET');
      const inDeck = deckFrame(page, deckOrigin);
      const until = async (expression) => {
        for (const end = Date.now() + 15_000; !(await inDeck(expression)); await new Promise((done) => setTimeout(done, 50)))
          assert.ok(Date.now() < end, expression);
      };
      await until(`!!document.querySelector('.beeson-edit-top') && !!document.querySelector('.reveal .slides section.present')`);
      if (desktop) await until(`document.querySelector('.beeson-session-share')?.checkVisibility() === false`);
      await inDeck(`document.querySelector('.reveal').focus(), window.focus()`);
      await page.evaluate(`document.querySelector('iframe').focus()`);
      await pressKeys(page, 'Mod+Enter');
      const beside = desktop && screens === 2;
      await until(beside ? `!!document.querySelector('dialog.beeson-edit-presenter[open]')` : `!!document.querySelector('.beeson-edit-show iframe')`);
      assert.equal(await inDeck(`!!document.querySelector('.beeson-edit-show')`), !beside);
      assert.equal(await inDeck(`!!document.querySelector('dialog.beeson-edit-presenter[open]')`), beside);
      if (beside) {
        assert.equal(await inDeck(`document.querySelector('.beeson-edit-presenter .open-show').title`), `Open the show in a ${SHOW_PLACE} of its own`);
        const texts = `[...document.querySelectorAll('.beeson-edit-presenter, .beeson-edit-presenter *')].map((e) => [e.title, e.getAttribute('aria-label'), e.textContent].join(' ')).join(' ')`;
        assert.doesNotMatch(await inDeck(texts), /\btab\b/);
      }
      await page.close();
    },
  );

const FULL_DISK = 'ENOSPC: no space left on device, write';
const DISK_FULL = 'There is not enough disk space.';
async function exportsPage(t, options) {
  const ends = [];
  let over = false;
  const launchExport = () => new Promise((_done, fail) => (over ? fail(new Error('the test is over')) : ends.push(() => fail(new Error(FULL_DISK)))));
  t.after(() => {
    over = true;
    for (const end of ends) end();
  });
  const { open, place } = await boot(t, { launchExport });
  const page = await open(options);
  const { id } = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
  await page.goto(new URL(`/project/${id}`, await page.evaluate('location.href')).href);
  const { deckOrigin } = await page.ask(`/api/projects/${id}`, undefined, 'GET');
  const inDeck = deckFrame(page, deckOrigin);
  const until = async (expression) => {
    for (const end = Date.now() + 15_000; !(await inDeck(expression)); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, expression);
  };
  await until(`!!document.querySelector('.beeson-edit-top') && !!document.querySelector('.reveal .slides section.present')`);
  await until(`document.querySelector('.beeson-session-share')?.checkVisibility() !== true`);
  await page.waitFor(`!document.querySelector('.titlebar')`);
  const ask = async (format) => {
    const button = `[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((e) => e.textContent.trim() === 'File')`;
    await inDeck(`${button}.click()`);
    const entry = (name) => `[...document.querySelectorAll('.beeson-edit-menus [role^=menuitem]')].find((e) => e.textContent.trim().startsWith('${name}'))`;
    await until(`!!${entry('Export To')}`);
    await inDeck(`${entry('Export To')}.click()`);
    await until(`!!${entry(format)}`);
    await inDeck(`${entry(format)}.click()`);
    await until(`!!document.querySelector('dialog.export-own[open]')`);
  };
  const choose = (name) => inDeck(`document.querySelector('dialog.export-own button[value=${name}]').click()`);
  const files = () => page.evaluate(`window.standIn.calls.filter(([name]) => name === 'file').map(([, ...given]) => given)`);
  return { page, place, id, ends, inDeck, until, ask, choose, files };
}

test('Export To asks for the mode and the place without other words, and a canceled Save dialog starts nothing', { timeout: 60_000 }, async (t) => {
  const { page, place, id, inDeck, ask, choose, files } = await exportsPage(t);
  const texts = `(() => { const d = document.querySelector('dialog.export-own'); return [d, ...d.querySelectorAll('*')].flatMap((e) => [e.title, e.ariaLabel, ...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim())]).filter(Boolean); })()`;
  const jobs = async () => (await page.ask(`/api/projects/${id}/exports`, undefined, 'GET')).jobs;
  for (const [entry, title, file] of [
    ['PDF', 'Export to PDF', 'Low Energy.pdf'],
    ['PowerPoint', 'Export to PowerPoint', 'Low Energy.pptx'],
  ]) {
    await ask(entry);
    assert.deepEqual(await inDeck(texts), [title, 'Mode', 'Dark', 'Light', 'Export', 'Cancel']);
    await choose('cancel');
    await ask(entry);
    await choose('export');
    await page.waitFor(`window.standIn.calls.at(-1)[0] === 'file' && window.standIn.calls.at(-1)[1] === ${JSON.stringify(file)}`);
  }
  assert.equal((await files()).length, 2);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(await jobs(), []);
  assert.equal(await page.evaluate(`document.querySelectorAll('.toast, .exports').length`), 0);

  const file = join(place, 'mine.pdf');
  await page.evaluate(`sessionStorage.setItem('file', ${JSON.stringify(file)})`);
  await ask('PDF');
  await inDeck(`document.querySelector('dialog.export-own [data-mode=light]').click()`);
  await choose('export');
  await page.waitFor(`document.querySelector('.exports')?.textContent.startsWith('PDF, light')`);
  assert.deepEqual((await files()).at(-1), ['Low Energy.pdf', null]);
  await ask('PDF');
  await choose('export');
  await page.waitFor(`window.standIn.calls.filter(([name]) => name === 'file').length === 4`);
  assert.deepEqual((await files()).at(-1), ['Low Energy.pdf', file]);
});

for (const [width, scheme] of [
  [1440, 'dark'],
  [1440, 'light'],
  [560, 'dark'],
])
  test(`an export is displayed in the free part of the status bar, and no part is moved (${width} px, ${scheme})`, { timeout: 60_000 }, async (t) => {
    const { page, place, ends, inDeck, ask, choose } = await exportsPage(t, { width, scheme });
    const around = async () => [
      await page.evaluate(PLACES('iframe, .workspace')),
      await inDeck(PLACES('.beeson-edit-top *, .beeson-edit-bottom, .beeson-edit-bottom *, .reveal, .reveal .slides, .beeson-edit-pane, .beeson-edit-inspector')),
    ];
    const rows = () => page.evaluate(`[...document.querySelectorAll('.exports > *')].map((e) => e.textContent)`);
    const at = async (text) => (await page.evaluate(PLACES('.exports > *')))[(await rows()).indexOf(text)];
    const shows = (...texts) => page.waitFor(`JSON.stringify([...document.querySelectorAll('.exports > *')].map((e) => e.textContent)) === ${JSON.stringify(JSON.stringify(texts))}`);
    const start = async (entry, name) => {
      await page.evaluate(`sessionStorage.setItem('file', ${JSON.stringify(join(place, name))})`);
      await ask(entry);
      await choose('export');
    };
    const before = await around();

    await start('PowerPoint', 'one.pptx');
    await shows('PPTX, darkBuilding', '');
    assert.deepEqual(await around(), before);
    const first = await at('PPTX, darkBuilding');
    await start('PDF', 'two.pdf');
    await shows('PPTX, darkBuilding', 'PDF, darkWaiting');
    assert.deepEqual(await around(), before);
    assert.equal(await at('PPTX, darkBuilding'), first);
    const second = await at('PDF, darkWaiting');

    const bar = await inDeck(`(() => { const r = document.querySelector('.beeson-edit-bottom').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`);
    const parts = await inDeck(`[...document.querySelectorAll('.beeson-edit-bottom :is(button, .count)')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; })`);
    const edges = await page.evaluate(`[...document.querySelectorAll('.exports > *, .exports .row > *')].map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, cut: e.scrollWidth > Math.ceil(r.width) }; })`);
    for (const { left, right, top, bottom, cut } of edges) {
      assert.ok(top >= bar.top && bottom <= bar.bottom && !cut, JSON.stringify({ top, bottom, bar, cut }));
      for (const [from, to] of parts) assert.ok(right <= from || left >= to, `a row from ${left} to ${right} covers a part from ${from} to ${to}`);
    }
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.exports')).pointerEvents`), 'none');

    ends.shift()();
    await shows('', 'PDF, darkBuilding');
    assert.equal(await at('PDF, darkBuilding'), second);
    await page.waitFor(`document.querySelector('.toast.error span')?.textContent === ${JSON.stringify(DISK_FULL)}`);
    assert.deepEqual(await around(), before);
    await press(page, '.toast button', 'Dismiss');
    ends.shift()();
    await page.waitFor(`!document.querySelector('.exports') && !!document.querySelector('.toast.error')`);
    assert.deepEqual(await around(), before);
  });

test('an export that failed while another talk was open is told once, when its talk is opened again', { timeout: 60_000 }, async (t) => {
  const { page, place, ends, ask, choose } = await exportsPage(t);
  await page.evaluate(`sessionStorage.setItem('file', ${JSON.stringify(join(place, 'one.pdf'))})`);
  await ask('PDF');
  await choose('export');
  await page.waitFor(`document.querySelector('.exports')?.textContent === 'PDF, darkBuilding'`);
  const talk = await page.evaluate('location.href');
  const other = (await page.ask('/api/projects', { title: 'Other' })).project.id;
  await page.goto(new URL(`/project/${other}`, talk).href);
  await page.waitFor(`!!document.querySelector('iframe')`);
  ends.shift()();
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(await page.evaluate(`document.querySelectorAll('.toast, .exports').length`), 0);
  await page.goto(talk);
  await page.waitFor(`document.querySelector('.toast.error span')?.textContent === ${JSON.stringify(DISK_FULL)}`);
  await page.goto(talk);
  await page.waitFor(`!!document.querySelector('iframe')`);
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(await page.evaluate(`document.querySelectorAll('.toast, .exports').length`), 0);
});
