import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { menuTemplate } from '../../desktop/menu.ts';
import { launch } from '../../scripts/chrome.mjs';
import { press as pressKeys } from '../../test/helpers/editor.mjs';
import { every, MINUTES } from '../../src/session/client/history-types.ts';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS, MARKS, SHOW_PLACE, SYSTEM_LABELS, TRUST_LABELS, UPDATE_LABELS } from '../web/src/desktop-labels.ts';
import { computer, program } from './helpers/computer.mjs';
import { deckFrame } from './helpers/deck-frame.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const TEXTS = Object.values(UPDATE_LABELS).filter((label) => typeof label === 'string');
const ALLOWED = new Set([...Object.values(LABELS), ...Object.values(MARKS), ...Object.values(SYSTEM_LABELS), ...MINUTES.map(every), ...TEXTS]);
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
    openTalk: (id, part) => void at.calls.push(['open', id, part ?? null]),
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

async function boot(t, { launchExport, account, ...options } = {}) {
  const machine = computer(t, options);
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-page-')));
  const { running, origin, key, session, store } = await startDeviceServer({
    dataDir,
    repoRoot: REPO_ROOT,
    userName: 'Ann',
    github: options.github,
    account,
    log: () => {},
    ...(launchExport && { launchExport }),
  });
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
    await page.waitFor(`!!document.querySelector('.me')`, 60_000);
    const wait = page.waitFor;
    page.waitFor = (expression, ms = 60_000) => wait(expression, ms);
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
  return { running, open, place, machine, store };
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

test('the app displays only the labels of the desktop labels file beyond the labels of the web app', { timeout: 240_000 }, async (t) => {
  const account = { arriving: false, mark: () => 'device', signIn: () => {}, signOut: async () => {} };
  const { open, place } = await boot(t, { account });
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
    LABELS.signIn,
    MARKS.device,
    SYSTEM_LABELS.settingsWindow,
  ])
    assert.ok(shown.has(label), label);
  for (const label of [LABELS.browse, SYSTEM_LABELS.checkForUpdates, SYSTEM_LABELS.quit, ...TEXTS]) assert.ok(!shown.has(label), label);
  for (const label of ['Share', 'CLI tokens…', 'Sign Out', 'Account']) assert.ok(known.has(label) && !shown.has(label), label);
  for (const label of [...Object.values(LABELS), ...Object.values(MARKS)]) assert.ok(!known.has(label), label);
  assert.equal(basename(place).startsWith('tycho-desktop-page-'), true);
});

test('each entry of the menu bar has a role of the system or a label of the desktop labels file', () => {
  const entries = (items) => items.flatMap((item) => [item, ...entries(item.submenu ?? [])]);
  const all = entries(menuTemplate({ settings: () => {}, openFolder: () => {}, cloneRepository: () => {}, checkForUpdates: () => {}, reload: () => {} }));
  for (const item of all) assert.ok(item.type === 'separator' || (item.role && !item.label) || ALLOWED.has(item.label), JSON.stringify(item));
  const file = all.find((item) => item.label === SYSTEM_LABELS.file).submenu.map((item) => item.label ?? item.role ?? item.type);
  assert.deepEqual(file, [LABELS.openFolder, LABELS.cloneRepository, 'separator', 'close']);
  const packaged = entries(menuTemplate({ settings: () => {}, openFolder: () => {}, cloneRepository: () => {}, checkForUpdates: () => {} }));
  assert.ok(packaged.every((item) => !/reload|^viewMenu$/i.test(`${item.role ?? ''}${item.label ?? ''}`) && !/R$/.test(item.accelerator ?? '')));
});

test('the "…" menu has the folder of the talk before Delete, Move To… moves it, and Delete asks a second time', { timeout: 240_000 }, async (t) => {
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

test('Settings are saved, and Open Folder… opens the talk of the folder', { timeout: 240_000 }, async (t) => {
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
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', projects.find((p) => p.title === 'Opened').id, null]);
});

test('the home page names the talk that was opened last, and is brought up to date when it is displayed again', { timeout: 240_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  await page.waitFor(`window.standIn.calls.some(([name, id]) => name === 'cache' && id === null)`);
  const first = (await page.ask('/api/projects', { title: 'First' })).project.id;
  const second = (await page.ask('/api/projects', { title: 'Second' })).project.id;
  await page.evaluate(`window.standIn.run({ name: 'home' })`);
  await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['cache', second]);
  await page.evaluate(`document.querySelector('[aria-label="Open First"]').click()`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', first, null]);
  assert.equal(await page.evaluate(`location.pathname`), '/');
  await page.evaluate(`window.standIn.run({ name: 'home' })`);
  await page.waitFor(`window.standIn.calls.at(-1)[0] === 'cache'`);
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['cache', first]);
});

for (const width of [1440, 390]) {
  test(`at ${width} px nothing in the Settings window is moved when a setting changes`, { timeout: 240_000 }, async (t) => {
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

const PROFILE = { id: 1000, login: 'ann', name: 'Ann Example', email: 'ann@example.org', avatarUrl: 'http://127.0.0.1:1/ann.png' };
const ALL_PLACES = `[...document.querySelectorAll('body *')].filter((e) => !e.closest('.menu, .avatar, .thumb img')).map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.classList[0], r.x, r.y, r.width, r.height].join(' '); })`;

for (const width of [1440, 390])
  test(`at ${width} px a sign-in and Sign Out change only the button of the account and its menu`, { timeout: 240_000 }, async (t) => {
    const account = {
      arriving: false,
      mark: () => undefined,
      signIn: () => store.setDeviceAccount('Ann', PROFILE),
      signOut: async () => store.setDeviceAccount('Ann'),
    };
    const { open, store } = await boot(t, { account });
    const page = await open({ width });
    const [{ project }] = [await page.ask('/api/projects', { title: 'Gone' }), await page.ask('/api/projects', { title: 'Low Energy' })];
    await page.ask(`/api/projects/${project.id}`, undefined, 'DELETE');
    await command(page, { name: 'home' });
    await page.waitFor(`document.querySelectorAll('.tile').length === 1`);
    const menu = async (label) => {
      await press(page, '.me');
      await page.waitFor(`!!document.querySelector('.menu')`);
      const shown = [await page.evaluate(`document.querySelector('.menu .head')?.innerText`), ...(await page.evaluate(ITEMS))];
      await press(page, '.menu [role=menuitem]', label);
      await page.waitFor(`!document.querySelector('.menu')`);
      return shown;
    };
    const button = `[document.querySelector('.me').getAttribute('aria-label'), document.querySelector('.me').innerText]`;
    const before = await page.evaluate(ALL_PLACES);
    assert.deepEqual(await page.evaluate(button), ['Settings', '']);
    assert.deepEqual(await menu(LABELS.signIn), [undefined, 'Logos…', 'Recently Deleted', '', LABELS.signIn]);
    await command(page, { name: 'home' });
    await page.waitFor(`document.querySelector('.me').innerText === 'AE'`);
    assert.deepEqual(await page.evaluate(button), ['Account', 'AE']);
    assert.deepEqual(await page.evaluate(ALL_PLACES), before);
    assert.deepEqual(await menu('Sign Out'), ['Ann Example\nann@example.org', '', 'Logos…', 'Recently Deleted', '', 'Sign Out']);
    await page.waitFor(`document.querySelector('.me').getAttribute('aria-label') === 'Settings'`);
    assert.deepEqual(await page.evaluate(ALL_PLACES), before);
    assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
  });

const COLOR = (name) =>
  `(() => { const e = document.createElement('i'); e.style.color = 'var(--${name})'; document.body.append(e); const { color } = getComputedStyle(e); e.remove(); return color; })()`;
const CARD = `(() => {
  const [card, mark, icon] = ['.tile', '.tile .device-mark', '.tile .device-mark .icon'].map((at) => document.querySelector(at));
  const range = document.createRange();
  range.selectNodeContents(card.querySelector('.meta').lastChild);
  const [title, time, box] = [card.querySelector('.title'), range, icon ?? range].map((e) => e.getBoundingClientRect());
  return {
    tooltip: mark?.title ?? '',
    label: icon?.getAttribute('aria-label') ?? '',
    color: icon ? getComputedStyle(icon).color : '',
    isBeforeTime: !icon || box.right <= time.left && Math.abs(box.top + box.bottom - time.top - time.bottom) <= 2,
    isBelowTitle: Math.abs(box.left - title.left) < 0.5 && box.top >= title.bottom,
    shift: Math.round(time.left - title.left),
    time: [time.top, time.width, time.height].map(Math.round).join(' '),
  };
})()`;

for (const width of [1440, 390])
  for (const scheme of ['light', 'dark'])
    test(`at ${width} px in the ${scheme} theme the mark of the device changes on a card, and no other part is moved`, { timeout: 240_000 }, async (t) => {
      const account = { arriving: false, mark: () => mark, signIn: () => {}, signOut: async () => {} };
      let mark;
      const { open } = await boot(t, { account });
      const page = await open({ width, scheme });
      const { id } = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
      const called = (name) => page.evaluate(`window.standIn.calls.filter(([name]) => name === '${name}')`);
      const show = async (next) => {
        mark = next;
        await command(page, { name: 'home' });
        await page.waitFor(`!!document.querySelector('.tile') && (document.querySelector('.tile .device-mark')?.title ?? '') === '${MARKS[next] ?? ''}'`);
      };
      await show();
      const places = ALL_PLACES.replace(`'.menu, `, `'.device-mark, .menu, `);
      const [before, { time }] = [await page.evaluate(places), await page.evaluate(CARD)];
      const [gray, orange] = [await page.evaluate(COLOR('muted')), await page.evaluate(COLOR('guide'))];
      assert.notEqual(gray, orange);
      for (const [next, color] of [
        ['device', gray],
        ['full', orange],
        ['update', orange],
        [undefined, ''],
        ['device', gray],
      ]) {
        await show(next);
        const words = MARKS[next] ?? '';
        assert.deepEqual(await page.evaluate(CARD), { tooltip: words, label: words, color, isBeforeTime: true, isBelowTitle: true, shift: next ? 20 : 0, time }, next);
        assert.deepEqual(await page.evaluate(places), before, next);
        assert.equal(await page.evaluate(`document.querySelector('.tile .meta').textContent`), 'just now');
      }
      assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
      const x = await page.evaluate(`document.querySelector('.device-mark').getBoundingClientRect().x`);
      await page.evaluate(
        `window.fetch = ((fetch) => (path, init) => (String(path).endsWith('/duplicate') ? new Promise(() => {}) : fetch(path, init)))(window.fetch)`,
      );
      await press(page, '.device-mark');
      assert.deepEqual(await called('open'), [['open', id, null]]);
      await press(page, '.tile .more');
      await page.waitFor(`!!document.querySelector('.menu')`);
      await press(page, '.menu [role=menuitem]', 'Duplicate');
      await page.waitFor(`document.querySelector('.tile .meta').textContent === 'Duplicating…'`);
      assert.deepEqual(await page.evaluate(places.replace(`.device-mark`, `.device-mark, .result`)), before);
      assert.equal(await page.evaluate(`document.querySelector('.device-mark').getBoundingClientRect().x`), x);
    });

test('a talk that a newer version of the app wrote is not opened, neither from its card nor from its folder', { timeout: 240_000 }, async (t) => {
  const newer = new Set();
  const account = { arriving: false, mark: (id) => (newer.has(id) ? 'update' : undefined), signIn: () => {}, signOut: async () => {} };
  const { open } = await boot(t, { account });
  const page = await open();
  for (const title of ['Older', 'Newer']) await page.ask('/api/projects', { title });
  const { projects } = await page.evaluate(`fetch('/api/projects').then((r) => r.json())`);
  const [older, last] = ['Older', 'Newer'].map((title) => projects.find((p) => p.title === title));
  newer.add(last.id);
  await command(page, { name: 'home' });
  await page.waitFor(`!!document.querySelector('[data-mark=update]')`);
  const calls = `window.standIn.calls.filter(([name]) => name !== 'show')`;
  assert.deepEqual((await page.evaluate(calls)).at(-1), ['cache', older.id]);
  const { length } = await page.evaluate(calls);
  assert.equal(await page.evaluate(`document.querySelector('[aria-label="Open Newer"]').ariaDisabled`), 'true');
  await page.evaluate(`document.querySelector('[aria-label="Open Newer"]').click()`);
  await press(page, '[data-mark=update]');
  await page.evaluate(`[...document.querySelectorAll('.tile')].find((e) => e.textContent.includes('Newer')).querySelector('.more').click()`);
  await page.waitFor(`!!document.querySelector('.menu')`);
  assert.deepEqual(await page.evaluate(ITEMS), ['Duplicate', '', LABELS.showInFinder, LABELS.copyPath, LABELS.moveTo, '', 'Delete']);
  await command(page, { name: 'open', folder: last.folder });
  await page.waitFor(`${calls}.length > ${length}`);
  assert.deepEqual((await page.evaluate(calls)).slice(length), [['home']]);
  await command(page, { name: 'open', folder: older.folder });
  await page.waitFor(`${calls}.at(-1)[0] === 'open'`);
  assert.deepEqual((await page.evaluate(calls)).at(-1), ['open', older.id, null]);
});

test('a failed sign-in is displayed until it is dismissed or the next one begins, and nothing is moved', { timeout: 240_000 }, async (t) => {
  let asked = 0;
  const account = { arriving: false, mark: () => 'device', signIn: () => asked++, signOut: async () => {} };
  const { open } = await boot(t, { account });
  for (const width of [1440, 390]) {
    const page = await open({ width });
    await page.waitFor(`!!document.querySelector('.empty')`);
    const before = await page.evaluate(ALL_PLACES);
    const places = ALL_PLACES.replace(`'.menu, `, `'.toast, .menu, `);
    const fails = async () => {
      await command(page, { name: 'signInFailed' });
      await page.waitFor(`document.querySelector('.toast.error[role=alert] span')?.textContent === '${LABELS.signInFailed}'`);
      assert.deepEqual(await page.evaluate(places), before);
    };
    await fails();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.toast button')].map((e) => e.textContent)`), ['Dismiss']);
    await press(page, '.toast button', 'Dismiss');
    await page.waitFor(`!document.querySelector('.toast')`);
    await fails();
    const count = asked;
    await press(page, '.me');
    await press(page, '.menu [role=menuitem]', LABELS.signIn);
    await page.waitFor(`!document.querySelector('.toast')`);
    for (const end = Date.now() + 120_000; asked === count; await new Promise((done) => setTimeout(done, 10))) assert.ok(Date.now() < end, 'the next sign-in');
  }
});

test('the page does not say that there are no talks while the talks of the account arrive', { timeout: 240_000 }, async (t) => {
  const account = { arriving: true, mark: () => undefined, signIn: () => {}, signOut: async () => {} };
  const { open } = await boot(t, { account });
  const page = await open();
  await page.waitFor(`window.standIn.calls.some(([name]) => name === 'cache')`);
  const empty = `!!document.querySelector('.empty')`;
  await command(page, { name: 'home' });
  await page.waitFor(`window.standIn.calls.filter(([name]) => name === 'cache').length === 2`);
  assert.equal(await page.evaluate(empty), false);
  account.arriving = false;
  await command(page, { name: 'home' });
  await page.waitFor(empty);
});

const editorOf = async (page, id, ready) => {
  await page.goto(new URL(`/project/${id}`, await page.evaluate('location.href')).href);
  const { deckOrigin } = await page.ask(`/api/projects/${id}`, undefined, 'GET');
  const inDeck = deckFrame(page, deckOrigin);
  const until = async (expression) => {
    for (const end = Date.now() + 120_000; !(await inDeck(expression)); await new Promise((done) => setTimeout(done, 50)))
      assert.ok(Date.now() < end, expression);
  };
  await until(ready);
  return { inDeck, until };
};

for (const width of [1440, 390])
  for (const scheme of ['light', 'dark'])
    test(
      `at ${width} px in the ${scheme} theme the editor displays Saved, and no other part is moved when this label changes`,
      { timeout: 240_000 },
      async (t) => {
        const { open } = await boot(t);
        const page = await open({ width, scheme });
        const { id } = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
        const label = `document.querySelector('.beeson-edit-titlebar .state')`;
        const { inDeck, until } = await editorOf(page, id, `${label}?.textContent === 'Saved' && document.fonts.status === 'loaded'`);
        const isShown = width > 900;
        assert.equal(await inDeck(`${label}.checkVisibility()`), isShown);
        for (const text of ['Saving…', 'Saved', 'Compiling a figure with a long name.tex', 'Saved'])
          assert.deepEqual(
            await inDeck(`(() => {
              const parts = [...document.querySelectorAll('body *')].filter((e) => !e.matches('.beeson-edit-titlebar .state'));
              const places = () => parts.map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.classList[0], r.x, r.y, r.width, r.height].join(' '); });
              const before = places();
              const script = document.createElement('script');
              script.textContent = "window.BeesonSession.client().port.setStatus('${text}', null)";
              document.head.append(script);
              script.remove();
              const after = places();
              return { text: ${label}.textContent, count: Math.min(100, parts.length), moved: after.filter((place, i) => place !== before[i]) };
            })()`),
            { text, count: 100, moved: [] },
          );
        await page.close();
      },
    );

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
  const [x, y] = await page.evaluate(`(() => {
    const r = document.querySelector('${selector}').getBoundingClientRect();
    const points = Array.from({ length: 400 }, (_, i) => [r.x + ((i % 20) + 0.5) * r.width / 20, r.y + (Math.floor(i / 20) + 0.5) * r.height / 20]);
    return points.find(([x, y]) => document.elementFromPoint(x, y).closest('${selector} path')) ?? [r.x + r.width / 2, r.y + r.height / 2];
  })()`);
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

const CLONE = `document.querySelector('.connect-dialog')`;
const CLONE_PARTS = `JSON.stringify([${CLONE}, ...${CLONE}.querySelectorAll('h3, h3 .icon, .account, .search, .search .icon, input, .repositories, .end, .end > *')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.left, r.top, r.width, r.height]; }))`;
const CLONE_ROWS = `[...${CLONE}.querySelectorAll('[role=option]')].map((e) => [...e.querySelectorAll('span')].map((s) => s.textContent))`;
const CLONE_BUTTONS = `[...${CLONE}.querySelectorAll('.end > *')].map((e) => [e.textContent, e.disabled, e.ariaBusy])`;
const search = (page, text) =>
  call(
    page,
    (value) => {
      const input = document.querySelector('.connect-dialog input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    text,
  );

function published(machine, repo) {
  const remote = machine.remote(repo);
  const made = join(machine.root, 'made', repo);
  mkdirSync(made, { recursive: true });
  writeFileSync(
    join(made, 'index.html'),
    '<!doctype html><title>Orbits</title><div class="reveal"><div class="slides"><section><h2>One</h2></section></div></div>',
  );
  machine.git(made, 'init', '-q', '-b', 'main');
  machine.git(made, 'add', '-A');
  machine.git(made, 'commit', '-q', '-m', 'First');
  machine.git(made, 'push', '-q', remote, 'main');
  return remote;
}

for (const [width, scheme] of [
  [1440, 'light'],
  [390, 'dark'],
])
  test(
    `at ${width} px, Clone Repository… clones into the chosen place and opens the talk, and no part of its window is moved`,
    { timeout: 90_000 },
    async (t) => {
      const { open, place, machine } = await boot(t);
      published(machine, 'ann/orbits');
      const page = await open({ width, scheme });
      const { location } = await page.evaluate(`fetch('/api/device').then((r) => r.json())`);
      await command(page, { name: 'clone' });
      await page.waitFor(`${CLONE}?.querySelector('.repositories').ariaBusy === 'false'`);
      assert.equal(await page.evaluate(`${CLONE}.querySelector('h3').textContent`), LABELS.cloneWindow);
      assert.deepEqual(
        await page.evaluate(
          `[${CLONE}.querySelector('.account').textContent, ${CLONE}.querySelector('input').placeholder, ${CLONE}.querySelectorAll('[title]').length]`,
        ),
        ['', 'Search', 0],
      );
      assert.deepEqual(await page.evaluate(CLONE_BUTTONS), [
        ['Cancel', false, null],
        [LABELS.clone, true, null],
      ]);
      const parts = await page.evaluate(CLONE_PARTS);
      assert.equal(
        await page.evaluate(
          `(() => { const r = ${CLONE}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`,
        ),
        true,
      );
      const rows = {
        'ann/orbits': 'ann/orbits',
        'https://github.com/ann/orbits': 'ann/orbits',
        'https://github.com/ann/orbits.git': 'ann/orbits',
        'git@github.com:ann/missing.git': 'ann/missing',
      };
      for (const [typed, repo] of Object.entries(rows)) {
        await search(page, '');
        await page.waitFor(`${CLONE_ROWS}.length === 0`);
        await search(page, typed);
        await page.waitFor(`${CLONE_ROWS}[0]?.[0] === '${repo}' && !${CLONE}.querySelector('.primary').disabled`);
        assert.equal(await page.evaluate(CLONE_PARTS), parts, typed);
      }

      await page.evaluate(`sessionStorage.removeItem('place')`);
      await press(page, '.connect-dialog .primary');
      await page.waitFor(`window.standIn.calls.at(-1)?.[0] === 'choose' && !${CLONE}.querySelector('.primary').ariaBusy`);
      assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['choose', location]);
      assert.equal(await page.evaluate(`document.querySelectorAll('.toast').length`), 0);
      await call(page, (chosen) => sessionStorage.setItem('place', chosen), place);
      await press(page, '.connect-dialog .primary');
      await page.waitFor(`/ann\\/missing/.test(document.querySelector('.toast.error')?.textContent) && !${CLONE}.querySelector('.primary').ariaBusy`, 20_000);
      assert.equal(await page.evaluate(CLONE_PARTS), parts, 'a part of the window was moved by an error');
      assert.deepEqual(readdirSync(place), []);

      await search(page, 'ann/orbits');
      await page.waitFor(`${CLONE_ROWS}[0]?.[0] === 'ann/orbits' && !${CLONE}.querySelector('.primary').disabled`);
      const going = join(machine.root, 'going');
      machine.justBefore('clone', `touch '${going}'`, `while [ -e '${going}' ]; do /bin/sleep 0.05; done`);
      await press(page, '.connect-dialog .primary');
      await page.waitFor(`${CLONE}.querySelector('.primary').ariaBusy === 'true' && !document.querySelector('.toast.error')`);
      for (const end = Date.now() + 20_000; !existsSync(going) && Date.now() < end;) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(await page.evaluate(CLONE_BUTTONS), [
        ['Cancel', false, null],
        [LABELS.clone, false, 'true'],
      ]);
      assert.equal(await page.evaluate(CLONE_PARTS), parts, 'a part of the window was moved while the repository is cloned');
      rmSync(going);
      await page.waitFor(`window.standIn.calls.at(-1)[0] === 'open' && !${CLONE}`, 20_000);
      const [talk] = (await page.ask('/api/projects', undefined, 'GET')).projects;
      assert.deepEqual([await page.evaluate(`window.standIn.calls.at(-1)`), talk.folder], [['open', talk.id, null], join(place, 'orbits')]);
      await page.close();
    },
  );

test('Cancel ends a clone, and the repositories of the person are listed after a sign-in', { timeout: 90_000 }, async (t) => {
  const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const repositories = [
    { full_name: 'ann/orbits', pushed_at: ago(2), private: true, permissions: { push: true } },
    { full_name: 'group/halos', pushed_at: ago(100), private: false, permissions: { push: false } },
  ];
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) =>
    String(url).startsWith('https://api.github.com/user/repos?') ? Response.json(repositories) : real(url, init),
  );
  const { open, place, machine } = await boot(t, { github: async () => ({ login: 'ann', name: 'Ann Lee', email: 'ann@example.com', token: 'none' }) });
  published(machine, 'ann/orbits');
  const page = await open();
  await command(page, { name: 'clone' });
  await page.waitFor(`!!${CLONE}`);
  const parts = await page.evaluate(CLONE_PARTS);
  await page.waitFor(`${CLONE_ROWS}.length === 2`);
  assert.deepEqual(await page.evaluate(CLONE_ROWS), [
    ['orbits', 'Private', '2 hours ago'],
    ['group/halos', 'Public', '4 days ago'],
  ]);
  assert.deepEqual(await page.evaluate(`[${CLONE}.querySelector('.account > :last-child').textContent, ${CLONE}.querySelector('input').placeholder]`), [
    'ann',
    'Search in ann',
  ]);
  assert.equal(await page.evaluate(CLONE_PARTS), parts, 'a part of the window was moved when the list was loaded');
  await press(page, '.connect-dialog [role=option]');
  const going = join(machine.root, 'going');
  machine.justBefore('clone', `touch '${going}'`, `while [ -e '${going}' ]; do /bin/sleep 0.05; done`);
  await page.waitFor(`!${CLONE}.querySelector('.primary').disabled`);
  await press(page, '.connect-dialog .primary');
  for (const end = Date.now() + 20_000; !existsSync(going) && Date.now() < end;) await new Promise((done) => setTimeout(done, 50));
  await command(page, { name: 'settings' });
  assert.equal(await page.evaluate(`document.querySelectorAll('.dialog').length === 1 && !!${CLONE}`), true);
  assert.deepEqual(readdirSync(place), ['orbits']);
  await press(page, '.connect-dialog button', 'Cancel');
  await page.waitFor(`!${CLONE}`);
  rmSync(going);
  for (const end = Date.now() + 20_000; readdirSync(place).length && Date.now() < end;) await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(readdirSync(place), []);
  assert.deepEqual(
    await page.evaluate(`[document.querySelectorAll('.toast').length, window.standIn.calls.filter(([name]) => name === 'open').length]`),
    [0, 0],
  );
  assert.deepEqual((await page.ask('/api/projects', undefined, 'GET')).projects, []);

  await page.evaluate(`window.tychoDesktop.chooseFolder = () => new Promise((done) => (window.chosen = done))`);
  await command(page, { name: 'clone' });
  await page.waitFor(`!!${CLONE}?.querySelector('[role=option]')`);
  await press(page, '.connect-dialog [role=option]');
  await page.waitFor(`!${CLONE}.querySelector('.primary').disabled`);
  await press(page, '.connect-dialog .primary');
  await page.waitFor('!!window.chosen');
  await press(page, '.connect-dialog button', 'Cancel');
  await call(page, (folder) => window.chosen(folder), place);
  await wait(500);
  assert.deepEqual([await page.evaluate(`!!${CLONE}`), readdirSync(place)], [false, []]);
});

test('without a menu bar, the menu at the cog has its entries, and the folder is chosen with Browse…', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  await page.evaluate(`sessionStorage.setItem('platform', 'win32')`);
  await page.goto(await page.evaluate('location.href'));
  await page.waitFor(`!!document.querySelector('.me')`);
  const entries = {
    [LABELS.openFolder]: 'openFolder',
    [LABELS.cloneRepository]: 'cloneRepository',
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
      LABELS.cloneRepository,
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
    { timeout: 240_000 },
    async (t) => {
      const { open } = await boot(t);
      const page = await open({ desktop });
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `Object.defineProperty(Screen.prototype, 'isExtended', { get: () => ${screens === 2} }); Element.prototype.requestFullscreen = async () => {};`,
      });
      const { id } = (await page.ask('/api/projects', { title: 'Two Screens' })).project;
      const ready = `!!document.querySelector('.beeson-edit-top') && !!document.querySelector('.reveal .slides section.present')`;
      const { inDeck, until } = await editorOf(page, id, ready);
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

const MARK = `document.querySelector('.cap .mark')`;
const SAVED = `[${MARK}?.title, ${MARK}?.getAttribute('aria-label'), ${MARK}?.querySelectorAll('path[fill]').length]`;
const CARDS = `JSON.stringify([...document.querySelectorAll('.tool, .tool *, .content, .me, .me *, .tile, .tile *:not(.mark *)')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y, r.width, r.height]; }))`;
const TIMES = `[...document.querySelectorAll('.tile')].map((e) => { const range = document.createRange(); range.selectNode(e.querySelector('.meta').lastChild); const [time, name] = [range, e.querySelector('.title')].map((at) => at.getBoundingClientRect()); return [time.x - name.x, time.height, time.y - name.y]; })`;
const HELD = `{ const send = window.fetch; window.fetch = async (...args) => { if (String(args[0]).startsWith('/api/device/saved')) await new Promise((done) => (window.letGo = done)); return send(...args); }; }`;
const ON_THE_CLOCK = `{ const [send, later] = [window.fetch, window.setTimeout]; window.asked = 0; window.fetch = (...args) => { if (String(args[0]).startsWith('/api/device/saved')) window.asked++; return send(...args); }; window.setTimeout = (run, ms, ...more) => later(run, ms === 60_000 ? 50 : ms, ...more); }`;
const COVERS = `[...document.querySelectorAll('.tile')].filter((e) => e.querySelector('.thumb img')?.complete).length === 2`;
const markedOf = async (t, options, source) => {
  const { open, machine, running } = await boot(t);
  const page = await open(options);
  await page.ask('/api/projects', { title: 'Group Meeting' });
  const talk = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
  const home = await page.evaluate('location.href');
  await page.goto(home);
  await page.waitFor(COVERS);
  const without = [await page.evaluate(CARDS), await page.evaluate(TIMES), await page.evaluate(`!!${MARK}`)];
  await prepare(machine, (path, body) => page.ask(`/api/projects/${talk.id}/${path}`, body));
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  await page.goto(home);
  await page.waitFor(`!!${MARK} && ${COVERS}`);
  const { folder: dir } = (await page.ask('/api/projects', undefined, 'GET')).projects.find((p) => p.id === talk.id);
  const changed = () => running.gitAutoBackup.changed(talk.id);
  const write = (text) => {
    writeFileSync(join(dir, 'notes.txt'), text);
    changed();
  };
  return { page, machine, talk, dir, without, changed, write, backup: (hours) => running.gitAutoBackup.tick(Date.now() + hours * 60 * 60_000) };
};

for (const [width, scheme] of [
  [1440, 'dark'],
  [1440, 'light'],
  [390, 'dark'],
  [390, 'light'],
])
  test(`the GitHub mark of a card has one place in each state and moves no other part (${width} px, ${scheme})`, { timeout: 90_000 }, async (t) => {
    const { page, machine, talk, without, write, backup } = await markedOf(t, { width, scheme }, HELD);
    const shows = (text, paths) => page.waitFor(`JSON.stringify(${SAVED}) === ${JSON.stringify(JSON.stringify([text, text, paths]))}`);
    const dot = `(() => { const at = getComputedStyle(${MARK}, '::after'); return at.content === 'none' ? null : [at.width, at.height].join(' '); })()`;
    const again = async () => {
      await page.evaluate(`window.letGo = null`);
      await command(page, { name: 'home' });
      await page.waitFor(`!!window.letGo`);
      await page.evaluate(`window.letGo()`);
    };
    await shows('GitHub', 1);
    const [cards, times, marks] = [await page.evaluate(CARDS), await page.evaluate(TIMES), await page.evaluate(`document.querySelectorAll('.mark').length`)];
    const plain = JSON.parse(cards).filter(([name]) => name !== 'mark');
    assert.deepEqual([JSON.stringify(plain), without[2], marks], [without[0], false, 1]);
    assert.deepEqual([without[1].map(([x]) => x), times], [[0, 0], times.map(([, ...rest], i) => [i ? 0 : 20, ...rest])]);
    assert.deepEqual(
      times.map((time) => time.slice(1)),
      without[1].map((time) => time.slice(1)),
    );
    const stays = async (what) =>
      assert.deepEqual([await page.evaluate(CARDS).then((now) => now.replace(/"mark [a-z]+"/, '"mark"')), await page.evaluate(TIMES)], [cards, times], what);
    await page.evaluate(`window.letGo()`);
    await shows('Saved to GitHub', 1);
    assert.equal(await page.evaluate(dot), null);
    await stays('saved');
    write('one\n');
    await again();
    await page.waitFor(`${MARK}.className === 'mark unsaved'`);
    await shows('Not saved to GitHub', 1);
    assert.equal(await page.evaluate(dot), '7px 7px');
    await stays('unsaved');
    await backup(0);
    write('two\n');
    await again();
    await shows('Saving…', 1);
    assert.equal(await page.evaluate(dot), '7px 7px');
    await stays('waiting');
    const hook = program(join(machine.remotes, 'ann', 'low-energy.git', 'hooks', 'pre-receive'), 'exit 1');
    await backup(1);
    await again();
    await shows('Could not save to GitHub', 0);
    assert.equal(await page.evaluate(dot), null);
    await stays('failed');
    rmSync(hook);
    await backup(2);
    await again();
    await shows('Saved to GitHub', 1);
    await stays('saved again');
    assert.equal(
      await page.evaluate(
        `(() => { const r = ${MARK}.querySelector('.icon').getBoundingClientRect(); return ${MARK}.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) && [r.width, r.height].join(' '); })()`,
      ),
      '14 14',
    );
    await press(page, '.cap .mark');
    assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', talk.id, 'history']);
  });

for (const width of [1440, 390])
  test(`at ${width} px the GitHub mark keeps its place beside the mark of the device, and only the time makes room`, { timeout: 120_000 }, async (t) => {
    const account = { arriving: false, mark: () => mark, signIn: () => {}, signOut: async () => {} };
    let mark;
    const { open, machine } = await boot(t, { account });
    const page = await open({ width });
    const { id } = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
    await prepare(machine, (path, body) => page.ask(`/api/projects/${id}/${path}`, body));
    const show = async (next) => {
      mark = next;
      await command(page, { name: 'home' });
      await page.waitFor(`document.querySelector('.cap .mark')?.title === '${LABELS.saved}' && (document.querySelector('.device-mark')?.title ?? '') === '${MARKS[next] ?? ''}'`);
    };
    const others = ALL_PLACES.replace(`'.menu, `, `'.device-mark, .menu, `);
    const edges = `(() => { const range = document.createRange(); range.selectNode(document.querySelector('.cap .meta').lastChild); return [...['.cap .mark .icon', '.device-mark .icon'].map((at) => document.querySelector(at)), range].map((e) => { const r = e?.getBoundingClientRect(); return r && [r.left, r.right, r.top + r.bottom].map(Math.round); }); })()`;
    await show();
    const [before, [gitHub, , alone]] = [await page.evaluate(others), await page.evaluate(edges)];
    assert.equal(alone[0] - gitHub[1], 6);
    for (const next of ['device', 'full', undefined, 'device']) {
      await show(next);
      const [first, second, time] = await page.evaluate(edges);
      assert.deepEqual([first, time[0] - alone[0], second && second[0] - first[1]], [gitHub, next ? 20 : 0, next && 6].map((x) => x ?? null), next);
      if (second) assert.ok(time[0] - second[1] === 6 && Math.abs(second[2] - first[2]) <= 2, JSON.stringify([first, second, time]));
      assert.deepEqual(await page.evaluate(others), before, next);
    }
  });

test('a click on the GitHub mark is not lost when its picture changes before the button of the mouse is released', { timeout: 60_000 }, async (t) => {
  const { page, machine, talk, changed, write, backup } = await markedOf(t, {}, ON_THE_CLOCK);
  const shows = (state) => page.waitFor(`${MARK}.className === 'mark ${state}'`);
  await shows('saved');
  write('one\n');
  await command(page, { name: 'home' });
  await shows('unsaved');
  program(join(machine.remotes, 'ann', 'low-energy.git', 'hooks', 'pre-receive'), 'exit 1');
  await hold(page, '.cap .mark .icon', async () => {
    await backup(1);
    changed();
    await shows('failed');
  });
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', talk.id, 'history']);
});

test(
  'a mark that is not saved is asked for again about once a minute until it is, while the page is visible, and a saved one is not',
  { timeout: 60_000 },
  async (t) => {
    const { page, machine, dir, changed, write } = await markedOf(t, {}, ON_THE_CLOCK);
    await page.waitFor(`${MARK}.title === 'Saved to GitHub'`);
    await wait(300);
    assert.equal(await page.evaluate('window.asked'), 1);
    write('one\n');
    await command(page, { name: 'home' });
    await page.waitFor(`${MARK}.className === 'mark unsaved' && window.asked > 4`);
    await page.evaluate(`Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })`);
    await wait(200);
    const hidden = await page.evaluate('window.asked');
    await wait(300);
    assert.equal(await page.evaluate('window.asked'), hidden);
    await page.evaluate('delete document.visibilityState');
    await page.waitFor(`window.asked > ${hidden}`);
    for (const args of [
      ['add', '-A'],
      ['commit', '-qm', 'By hand'],
      ['push', '-q', '-u', 'origin', 'HEAD'],
    ])
      machine.git(dir, ...args);
    changed();
    await page.waitFor(`${MARK}.title === 'Saved to GitHub'`);
    const asked = await page.evaluate('window.asked');
    await wait(300);
    assert.equal(await page.evaluate('window.asked'), asked);
  },
);

test('the states of all cards are asked for with one request, and the last known ones are displayed with the list', { timeout: 60_000 }, async (t) => {
  const { open, machine, running } = await boot(t);
  const page = await open();
  for (const name of ['halo', 'lunar', 'solar', 'transfer']) {
    const { project } = await page.ask('/api/projects', { title: name });
    machine.remote(`ann/${name}`);
    await page.ask(`/api/projects/${project.id}/git/link`, { repo: `ann/${name}` });
    if (name === 'halo') await page.ask(`/api/projects/${project.id}/git/commit`, { message: 'First', sync: true });
  }
  const marks = `JSON.stringify([...document.querySelectorAll('.mark')].map((e) => e.className).sort())`;
  const all = JSON.stringify(['mark saved', ...Array(3).fill('mark unsaved')]);
  const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: ON_THE_CLOCK.replace('60_000 ? 50', '60_000 ? 60_000') });
  await page.goto(await page.evaluate('location.href'));
  await page.waitFor(`${marks} === ${JSON.stringify(all)}`);
  assert.equal(await page.evaluate('window.asked'), 1);
  await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: HELD });
  await page.goto(await page.evaluate('location.href'));
  await page.waitFor(`!!window.letGo && ${marks} === ${JSON.stringify(all)}`);
});

test('a talk is opened with its History panel by the mark, also when it is already loaded', { timeout: 60_000 }, async (t) => {
  const { open } = await boot(t);
  const page = await open();
  const { project } = await page.ask('/api/projects', { title: 'Low Energy' });
  const at = new URL(`/project/${project.id}`, await page.evaluate('location.href')).href;
  const { deckOrigin } = await page.ask(`/api/projects/${project.id}`, undefined, 'GET');
  const inDeck = deckFrame(page, deckOrigin);
  const pressed = `document.querySelector('.beeson-session-clock')?.getAttribute('aria-pressed')`;
  const until = async (value) => {
    for (const end = Date.now() + 20_000; (await inDeck(pressed)) !== value; await wait(50)) assert.ok(Date.now() < end, `History, ${value}`);
  };
  await page.goto(`${at}?history`);
  await until('true');
  await inDeck(`document.querySelector('.beeson-session-clock').click()`);
  await until('false');
  await page.goto(at);
  await until('false');
  await wait(500);
  assert.equal(await inDeck(pressed), 'false');
  for (let i = 0; i < 2; i++) {
    await command(page, { name: 'history' });
    await until('true');
    await wait(200);
    assert.equal(await inDeck(pressed), 'true');
  }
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
