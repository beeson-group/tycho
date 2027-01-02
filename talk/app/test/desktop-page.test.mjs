import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { menuTemplate } from '../../desktop/menu.ts';
import { launch } from '../../scripts/chrome.mjs';
import { press as pressKeys } from '../../test/helpers/editor.mjs';
import { every, MINUTES } from '../../src/session/client/history-types.ts';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS, SHOW_PLACE, SYSTEM_LABELS, TRUST_LABELS, UPDATE_LABELS } from '../web/src/desktop-labels.ts';
import { computer } from './helpers/computer.mjs';
import { deckFrame } from './helpers/deck-frame.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const TEXTS = Object.values(UPDATE_LABELS).filter((label) => typeof label === 'string');
const ALLOWED = new Set([...Object.values(LABELS), ...Object.values(SYSTEM_LABELS), ...MINUTES.map(every), ...TEXTS]);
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

async function boot(t, { launchExport, ...options } = {}) {
  const machine = computer(t, options);
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-page-')));
  const { running, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {}, ...(launchExport && { launchExport }) });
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
  return { running, open, place, machine };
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
  for (const label of [
    LABELS.location,
    LABELS.name,
    LABELS.autoBackup,
    'Every 15 min',
    LABELS.openAtLogin,
    LABELS.showInFinder,
    LABELS.copyPath,
    LABELS.moveTo,
    SYSTEM_LABELS.settingsWindow,
  ])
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
  assert.deepEqual(await page.evaluate(`fetch('/api/device').then((r) => r.json())`), { location: place, name: '2026-<title>', autoBackupMinutes: 15 });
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
    for (const label of MINUTES.map(every)) {
      await press(page, '.dialog .pick');
      await page.waitFor(`!!document.querySelector('.menu')`);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.menu [role^=menuitem]')].map((i) => i.textContent)`), MINUTES.map(every));
      const inside = `(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`;
      await page.waitFor(inside);
      await press(page, '.menu [role=menuitemcheckbox]', label);
      await page.waitFor(`document.querySelector('.dialog .pick').textContent === ${JSON.stringify(label)}`);
      assert.deepEqual(await page.evaluate(places), before, label);
    }
    assert.equal((await page.ask('/api/device', undefined, 'GET')).autoBackupMinutes, MINUTES.at(-1));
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

const PARTS = `JSON.stringify(['.beeson-edit-titlebar', '.beeson-edit-top', '.beeson-edit-canvas', '.beeson-edit-nav', '.panel.history', '.beeson-session-history', '.beeson-session-clock', '.beeson-edit-bottom'].map((at) => { const r = document.querySelector(at).getBoundingClientRect(); return [at, r.left, r.top, r.width, r.height]; }))`;
const HOLD = `{ const send = window.fetch; window.fetch = async (...args) => { const answer = await send(...args); if (String(args[0]).endsWith('/git') && !window.found) await Promise.all([new Promise((done) => (window.letGo = done)), answer.clone().json().then((a) => (window.found = a))]); return answer; }; }`;

async function historyOf(t, options) {
  const { open, machine, running } = await boot(t, options);
  const page = await open(options);
  const { project } = await page.ask('/api/projects', { title: 'Low Energy' });
  const { folder } = (await page.ask('/api/projects', undefined, 'GET')).projects[0];
  await options?.prepare?.(machine, (path, body) => page.ask(`/api/projects/${project.id}/${path}`, body), folder);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD });
  await page.goto(new URL(`/project/${project.id}`, await page.evaluate('location.href')).href);
  const inDeck = deckFrame(page, (await page.ask(`/api/projects/${project.id}`, undefined, 'GET')).deckOrigin);
  const until = async (expression, what) => {
    for (const end = Date.now() + 20_000; !(await inDeck(expression)); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, what);
  };
  await until(`!!document.querySelector('.beeson-session-clock')`, 'the button History');
  await inDeck(`document.querySelector('.beeson-session-clock').click()`);
  await until(`!!document.querySelector('.beeson-session-history .timeline h3')`, 'the versions');
  await page.waitFor(`!!window.letGo && !!window.found`);
  const places = await inDeck(PARTS);
  assert.equal(await inDeck(`document.querySelector('.beeson-session-github')`), null);
  await page.evaluate('window.letGo()');
  return { page, inDeck, until, places, machine, running, id: project.id, folder };
}

test('the History panel of the desktop app connects a talk, commits as the person, and moves no other part', { timeout: 90_000 }, async (t) => {
  const { page, inDeck, until, places, machine, folder: dir } = await historyOf(t);
  const remote = machine.remote('ann/low-energy');
  await until(`!!document.querySelector('.beeson-session-github')`, 'the button GitHub');
  assert.equal(await inDeck(PARTS), places, 'a part was moved by the button GitHub');
  await inDeck(`document.querySelector('.beeson-session-github').click()`);
  await page.waitFor(`!!document.querySelector('.connect-dialog input')`);
  await call(
    page,
    (repo) => {
      const input = document.querySelector('.connect-dialog input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, repo);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    'ann/low-energy',
  );
  await page.waitFor(`document.querySelector('.connect-dialog .btn.primary').disabled === false`);
  await press(page, '.connect-dialog .btn.primary');
  await page.waitFor(`!document.querySelector('.connect-dialog')`, 20_000);
  const go = `document.querySelector('.beeson-session-history button.go')`;
  await until(`${go}?.textContent === 'Commit and Sync' && !${go}.disabled`, 'Commit and Sync');
  await inDeck(`document.querySelector('.beeson-session-github').click()`);
  await until(
    `[...document.querySelectorAll('.beeson-edit-menu .item')].some((e) => e.textContent.includes('Auto-Backup') && e.textContent.includes('Every 15 min'))`,
    'Auto-Backup',
  );
  await inDeck(`document.querySelector('.beeson-session-github').click()`);
  await inDeck(`${go}.click()`);
  await until(`${go}.disabled && !${go}.hasAttribute('aria-busy') && document.querySelectorAll('.beeson-session-history .change').length === 0`, 'the commit');
  assert.equal(machine.git(remote, 'log', '--format=%an <%ae>', 'main'), 'Ann Lee <ann@example.com>');
  assert.equal(machine.git(dir, 'status', '--porcelain'), '');
});

for (const [width, scheme] of [
  [1440, 'light'],
  [1440, 'dark'],
  [390, 'light'],
])
  test(`at ${width} px in the ${scheme} theme, GitHub asks for trust in a folder whose repository the app did not make, and moves no other part`, { timeout: 90_000 }, async (t) => {
    const theirs = async (machine, _ask, dir) => {
      machine.git(dir, 'init', '-q', '-b', 'main');
      machine.git(dir, 'add', '-A');
      machine.git(dir, 'commit', '-qm', 'Theirs');
      machine.git(dir, 'remote', 'add', 'origin', 'https://github.com/ann/low-energy.git');
      machine.git(machine.remote('ann/low-energy'), 'fetch', '-q', dir, 'main:main');
      machine.forget();
    };
    const { page, inDeck, until, places, machine, folder: dir } = await historyOf(t, { width, scheme, prepare: theirs });
    const go = `document.querySelector('.beeson-session-history button.go')`;
    const logo = `document.querySelector('.beeson-session-github')`;
    const dialog = `document.querySelector('.dialog')`;
    const ask = async () => {
      await inDeck(`${logo}.click()`);
      await page.waitFor(`!!${dialog}`);
    };
    await until(`!!${logo}`, 'the button GitHub');
    await ask();
    const parts = await page.evaluate(`[...${dialog}.querySelectorAll('h3, p, button')].map((e) => e.textContent)`);
    assert.deepEqual(parts, [TRUST_LABELS.title, dir, TRUST_LABELS.cancel, TRUST_LABELS.trust]);
    assert.equal(await page.evaluate(`${dialog}.getAttribute('aria-label')`), TRUST_LABELS.title);
    assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth && ${dialog}.scrollWidth <= ${dialog}.clientWidth`), true);
    await press(page, '.dialog button', TRUST_LABELS.cancel);
    await page.waitFor(`!${dialog}`);
    await inDeck(BACK);
    assert.equal(await inDeck(`${go}.textContent`), 'Tag Version');
    assert.deepEqual(machine.calls().filter(({ args }) => args[0] !== '--version'), []);
    assert.equal(await inDeck(PARTS), places);
    await ask();
    await press(page, '.dialog button', TRUST_LABELS.trust);
    await until(`${go}.textContent.endsWith('Sync')`, 'the repository of the folder');
    assert.equal(await page.evaluate(`!!${dialog}`), false);
    assert.equal(await inDeck(PARTS), places);
  });

const PANEL_PARTS = PARTS.replace(
  "'.beeson-edit-bottom'",
  `'.beeson-edit-bottom', ...['.change', 'input.message', 'button.go', '.line', '.scroll'].map((at) => '.beeson-session-history ' + at)`,
);
const SHOWN = `(() => { const at = (q) => document.querySelector('.beeson-session-history ' + q); const line = at('.line'); return [at('button.go').textContent, at('button.go').disabled, at('input.message').disabled, line.textContent, line.classList.contains('error'), line.scrollWidth > line.clientWidth]; })()`;
const BACK = `window.dispatchEvent(new Event('focus'))`;
const prepare = async (machine, ask) => {
  machine.remote('ann/low-energy');
  await ask('git/link', { repo: 'ann/low-energy' });
  assert.equal((await ask('git/commit', { message: 'First', sync: true })).pushed, true);
};

test(
  'while Auto-Backup waits, the History panel says why, Commit and Sync is off except with staged changes, and no other part is moved',
  { timeout: 90_000 },
  async (t) => {
    const { inDeck, until, machine, folder: dir } = await historyOf(t, { prepare });
    const git = (...args) => machine.git(dir, ...args);
    const shows = (label, off, line) =>
      until(`JSON.stringify(${SHOWN}) === ${JSON.stringify(JSON.stringify([label, off, off, line, false, false]))}`, `${label}, ${line}`);
    const back = () => inDeck(BACK);
    await shows('Commit and Sync', true, '');
    git('commit', '-q', '--allow-empty', '-m', 'Second');
    git('push', '-q', 'origin', 'main');
    writeFileSync(join(dir, 'notes.txt'), 'one\n');
    await back();
    await shows('Commit and Sync', false, '');
    const places = await inDeck(PANEL_PARTS);
    const tip = git('rev-parse', 'HEAD');
    const head = (name) => [() => writeFileSync(join(dir, '.git', name), `${tip}\n`), () => rmSync(join(dir, '.git', name))];
    const states = {
      'Staged changes': [() => git('add', 'notes.txt'), () => git('reset', '-q')],
      'Merge in progress': head('MERGE_HEAD'),
      'Rebase in progress': [() => machine.fails(dir, 'rebase', '-q', '--exec', 'false', 'HEAD~1'), () => git('rebase', '--abort')],
      'Cherry-pick in progress': head('CHERRY_PICK_HEAD'),
      'Revert in progress': head('REVERT_HEAD'),
      'Bisect in progress': [() => git('bisect', 'start'), () => git('bisect', 'reset')],
      'Detached HEAD': [() => git('checkout', '-q', '--detach'), () => git('switch', '-q', 'main')],
    };
    for (const [line, [start, end]] of Object.entries(states)) {
      start();
      await back();
      await shows('Commit and Sync', line !== 'Staged changes', line);
      assert.equal(await inDeck(PANEL_PARTS), places, line);
      end();
      await back();
      await shows('Commit and Sync', false, '');
      assert.equal(await inDeck(PANEL_PARTS), places, line);
    }
  },
);

test('the error of a backup is displayed in one line, Commit and Sync stays on, and no other part is moved', { timeout: 90_000 }, async (t) => {
  const { inDeck, until, machine, running, id, folder: dir } = await historyOf(t, { prepare });
  const inside = join(dir, 'a folder with a long name');
  mkdirSync(inside);
  writeFileSync(join(inside, 'a.txt'), 'a\n');
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    ['commit', '-qm', 'Inside'],
  ])
    machine.git(inside, ...args);
  await inDeck(BACK);
  const rows = `document.querySelectorAll('.beeson-session-history .change').length`;
  await until(`${rows} === 1 && !document.querySelector('.beeson-session-history button.go').disabled`, 'the change');
  const places = await inDeck(PANEL_PARTS);
  await running.gitAutoBackup.tick(Date.now() + 60 * 60_000);
  await inDeck(BACK);
  const error = 'git add failed: warning: adding embedded git repository: a folder with a long name';
  await until(`JSON.stringify(${SHOWN}) === ${JSON.stringify(JSON.stringify(['Commit and Sync', false, false, error, true, true]))}`, 'the error');
  assert.equal(await inDeck(`document.querySelector('.beeson-session-history .line').title`), error);
  assert.equal(await inDeck(PANEL_PARTS), places);
  rmSync(join(inside, '.git'), { recursive: true });
  assert.deepEqual(await running.gitAutoBackup.tick(Date.now() + 120 * 60_000), [id]);
  await inDeck(BACK);
  await until(`${rows} === 0 && document.querySelector('.beeson-session-history .line').textContent === ''`, 'no error');
});

test('the branches are off while a choice would leave commits on no branch', { timeout: 90_000 }, async (t) => {
  const { inDeck, until, machine, folder: dir } = await historyOf(t, { prepare });
  const git = (...args) => machine.git(dir, ...args);
  git('push', '-q', 'origin', 'main:next');
  git('checkout', '-q', '--detach');
  const item = (label) => `[...document.querySelectorAll('.beeson-edit-menu > .item')].find((e) => e.querySelector('.label').textContent === '${label}')`;
  const line = `document.querySelector('.beeson-session-history .line').textContent`;
  const off = async () => {
    await inDeck(BACK);
    await until(`${line} === 'Detached HEAD'`, 'the line');
    await inDeck(`document.querySelector('.beeson-session-github').click()`);
    await until(`!!${item('Branch')}`, 'the menu');
    await new Promise((done) => setTimeout(done, 300));
    await inDeck(`${item('Branch')}.click()`);
    await until(`!!${item('next')}`, 'the branches');
    const found = await inDeck(
      `['main', 'next'].map((name) => [...document.querySelectorAll('.beeson-edit-menu > .item')].find((e) => e.querySelector('.label').textContent === name).getAttribute('aria-disabled') === 'true')`,
    );
    await inDeck(`document.querySelector('.beeson-session-github').click()`);
    await until(`!document.querySelector('.beeson-edit-menu')`, 'no menu');
    return found;
  };
  assert.deepEqual(await off(), [false, false]);
  git('commit', '-q', '--allow-empty', '-m', 'Loose');
  await inDeck(BACK);
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(await off(), [true, true]);
});

for (const [width, scheme] of [
  [1440, 'dark'],
  [390, 'light'],
])
  test(
    `a file that two devices changed is asked for in the History panel, and no other part is moved (${width} px, ${scheme})`,
    { timeout: 90_000 },
    async (t) => {
      const { inDeck, until, machine, running, folder: dir } = await historyOf(t, { prepare, width, scheme });
      const peer = join(machine.root, 'peer');
      machine.git(machine.root, 'clone', '-q', join(machine.remotes, 'ann', 'low-energy.git'), peer);
      for (const [at, who] of [
        [peer, 'Ben'],
        [dir, 'Ann'],
      ])
        for (const name of ['a.txt', 'b.txt']) writeFileSync(join(at, name), `of ${who}\n`);
      machine.git(peer, 'add', '-A');
      machine.git(peer, '-c', 'user.name=Ben', '-c', 'user.email=ben@example.com', 'commit', '-qm', 'Of Ben');
      machine.git(peer, 'push', '-q', 'origin', 'main');
      await inDeck(BACK);
      const rows = `[...document.querySelectorAll('.beeson-session-history .change')].map((e) => [e.querySelector('.name').textContent, e.querySelector('.kind').textContent].join(' ')).join()`;
      await until(`${rows} === 'a.txt A,b.txt A'`, 'the changes');
      const places = await inDeck(PANEL_PARTS);
      await running.gitAutoBackup.tick(Date.now() + 60 * 60_000);
      await inDeck(BACK);
      const resolve = (n) =>
        until(`JSON.stringify(${SHOWN}) === ${JSON.stringify(JSON.stringify(['Resolve', false, false, n, false, false]))}`, `Resolve, ${n}`);
      await resolve('2 conflicts');
      assert.deepEqual([await inDeck(rows), await inDeck(PANEL_PARTS)], ['a.txt C,b.txt C', places]);
      const ends = `['.list', '.kind'].map((at) => document.querySelector('.beeson-session-history ' + at).getBoundingClientRect().right)`;
      const [list, kind] = await inDeck(ends);
      assert.ok(kind <= list, 'the letter of a file is inside the panel');
      const args = { sha: machine.git(peer, 'rev-parse', 'HEAD').trim(), path: 'a.txt' };
      await inDeck(`addEventListener('message', ({ data }) => data?.id === -1 && (window.versions = JSON.stringify(data.value)))`);
      await inDeck(`parent.postMessage({ type: 'slides:git', id: -1, op: 'file', args: ${JSON.stringify(args)} }, '*')`);
      const versions = { current: { size: 7, text: 'of Ann\n' }, github: { size: 7, text: 'of Ben\n' } };
      await until(`window.versions === ${JSON.stringify(JSON.stringify(versions))}`, 'the two versions of the file');
      const dialog = `document.querySelector('dialog.beeson-edit-dialog[open]')`;
      const go = `document.querySelector('.beeson-session-history button.go').click()`;
      const answer = (label) => inDeck(`[...${dialog}.querySelectorAll('button')].find((b) => b.textContent === '${label}').click()`);
      const asks = async (path) => {
        await until(`${dialog}?.querySelector('h3').textContent === '${path} was changed twice'`, path);
        assert.match(await inDeck(`${dialog}.querySelector('p').textContent`), /^GitHub: Ben, \d+:\d\d [AP]M$/);
        assert.deepEqual(await inDeck(`[...${dialog}.querySelectorAll('button')].map((b) => b.textContent)`), ['Later', 'Use GitHub', 'Use Current']);
      };
      await inDeck(go);
      await asks('a.txt');
      assert.equal(await inDeck(PANEL_PARTS), places);
      await answer('Later');
      await until(`!${dialog}`, 'no question');
      await resolve('2 conflicts');
      assert.equal(await inDeck(PANEL_PARTS), places);
      await inDeck(go);
      await asks('a.txt');
      await answer('Use GitHub');
      await asks('b.txt');
      await answer('Use Current');
      await until(
        `${rows} === '' && JSON.stringify(${SHOWN}) === ${JSON.stringify(JSON.stringify(['Commit and Sync', true, true, '', false, false]))}`,
        'the end',
      );
      const pushed = (name) => machine.git(join(machine.remotes, 'ann', 'low-energy.git'), 'show', `main:${name}`);
      assert.deepEqual([pushed('a.txt'), pushed('b.txt')], ['of Ben', 'of Ann']);
    },
  );

test('a slide and a file that two devices changed are both resolved before the merge, in any order', { timeout: 90_000 }, async (t) => {
  const { inDeck, until, machine, running, folder: dir } = await historyOf(t, { prepare });
  const peer = join(machine.root, 'peer');
  const bare = join(machine.remotes, 'ann', 'low-energy.git');
  machine.git(machine.root, 'clone', '-q', bare, peer);
  for (const [at, who] of [
    [peer, 'Ben'],
    [dir, 'Ann'],
  ]) {
    writeFileSync(join(at, 'a.txt'), `of ${who}\n`);
    const deck = readFileSync(join(at, 'index.html'), 'utf8');
    writeFileSync(join(at, 'index.html'), deck.replace(/(<h[12][^>]*>)[^<]*/, `$1Title of ${who}`));
  }
  machine.git(peer, 'add', '-A');
  machine.git(peer, '-c', 'user.name=Ben', '-c', 'user.email=ben@example.com', 'commit', '-qm', 'Of Ben');
  machine.git(peer, 'push', '-q', 'origin', 'main');
  const kinds = `[...document.querySelectorAll('.beeson-session-history .change .kind')].map((e) => e.textContent || 'picked').join()`;
  await until(`document.querySelector('.reveal .slides').textContent.includes('Title of Ann')`, 'the deck of Ann');
  await inDeck(BACK);
  await until(`${kinds}.length === 3`, 'the changes');
  await running.gitAutoBackup.tick(Date.now() + 60 * 60_000);
  await inDeck(BACK);
  const button = `document.querySelector('.beeson-session-history button.go')`;
  const shows = (label, line) =>
    until(`${button}.textContent === '${label}' && document.querySelector('.beeson-session-history .line').textContent === '${line}'`, `${label}, ${line}`);
  const dialog = `document.querySelector('dialog.beeson-edit-dialog[open]')`;
  const github = `[...document.querySelectorAll('.beeson-session-compare .side')].find((e) => e.textContent.includes('GitHub'))?.querySelector('button')`;
  const answer = (label) => inDeck(`[...${dialog}.querySelectorAll('button')].find((b) => b.textContent === '${label}').click()`);
  await shows('Resolve', '2 conflicts');
  await inDeck(`${button}.click()`);
  const sub = `document.querySelector('.beeson-session-compare .info .sub').textContent`;
  await until(`${github}?.closest('.side').dataset.pick === 'free' && ${sub} === '1 of 1 slide'`, 'the two versions of the slide');
  await inDeck(`${github}.click()`);
  await shows('Resolve', '1 conflict');
  assert.equal(await inDeck(`!!${dialog}`), false);
  await inDeck(`${button}.click()`);
  await until(`${dialog}?.querySelector('h3').textContent === 'a.txt was changed twice'`, 'the file');
  await answer('Use GitHub');
  await shows('Commit and Sync', '');
  await until(`${button}.disabled && ${kinds} === ''`, 'the end');
  assert.equal(machine.git(bare, 'show', 'main:a.txt'), 'of Ben');
  assert.match(machine.git(bare, 'show', 'main:index.html'), /Title of Ben/);
  assert.equal(machine.git(bare, 'log', '-1', '--format=%s %p', 'main').split(' ').length, 'Merge origin/main into main a b'.split(' ').length);
});

test('without a git the History panel of the desktop app has the versions only', { timeout: 60_000 }, async (t) => {
  const { page, inDeck, places } = await historyOf(t, { git: false });
  assert.deepEqual(await page.evaluate(`new Promise((done) => setTimeout(() => done(window.found), 300))`), { git: false });
  assert.equal(await inDeck(`document.querySelector('.beeson-session-github')`), null);
  assert.equal(await inDeck(PARTS), places);
});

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
