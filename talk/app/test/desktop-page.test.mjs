import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { menuTemplate } from '../../desktop/menu.ts';
import { launch } from '../../scripts/chrome.mjs';
import { press as pressKeys } from '../../test/helpers/editor.mjs';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS, MARKS, SHOW_PLACE, SYSTEM_LABELS } from '../web/src/desktop-labels.ts';
import { deckFrame } from './helpers/deck-frame.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const ALLOWED = new Set([...Object.values(LABELS), ...Object.values(MARKS), ...Object.values(SYSTEM_LABELS)]);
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
  const at = { calls: [], login: false, runs: new Set(), run: (command) => at.runs.forEach((run) => run(command)) };
  window.standIn = at;
  window.tychoDesktop = {
    chooseFolder: async (from) => (at.calls.push(['choose', from]), sessionStorage.getItem('place')),
    showInFinder: async (folder) => void at.calls.push(['show', folder]),
    openAtLogin: async () => at.login,
    setOpenAtLogin: async (on) => (at.calls.push(['login', on]), (at.login = on)),
    cacheTalk: (id) => void at.calls.push(['cache', id]),
    openTalk: (id, updateTheme) => void at.calls.push(['open', id, updateTheme]),
    talkDrawn: (id) => void at.calls.push(['drawn', id]),
    showHome: () => void at.calls.push(['home']),
    onCommand: (run) => (at.runs.add(run), () => at.runs.delete(run)),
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

async function boot(t, account) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-page-')));
  const { running, origin, key, session, store } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {}, account });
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
  return { running, open, place, store };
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
  const { open, place } = await boot(t, account);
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
    LABELS.openAtLogin,
    LABELS.showInFinder,
    LABELS.copyPath,
    LABELS.moveTo,
    LABELS.signIn,
    MARKS.device,
    SYSTEM_LABELS.settingsWindow,
  ])
    assert.ok(shown.has(label), label);
  for (const label of ['Share', 'CLI tokens…', 'Sign Out', 'Account']) assert.ok(known.has(label) && !shown.has(label), label);
  for (const label of [...Object.values(LABELS), ...Object.values(MARKS)]) assert.ok(!known.has(label), label);
  assert.equal(basename(place).startsWith('tycho-desktop-page-'), true);
});

test('each entry of the menu bar has a role of the system or a label of the desktop labels file', () => {
  const entries = (items) => items.flatMap((item) => [item, ...entries(item.submenu ?? [])]);
  const all = entries(menuTemplate({ settings: () => {}, openFolder: () => {} }));
  for (const item of all) assert.ok(item.type === 'separator' || (item.role && !item.label) || ALLOWED.has(item.label), JSON.stringify(item));
  assert.ok(all.some((item) => item.label === LABELS.openFolder));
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
  await press(page, '.dialog button.path');
  await page.waitFor(`!document.querySelector('.dialog button.path').textContent.endsWith('/talks')`);
  assert.equal(await page.evaluate(`document.querySelector('.dialog button.path').textContent`), place);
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
  assert.deepEqual(await page.evaluate(`window.standIn.calls.at(-1)`), ['open', first, false]);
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
    await press(page, '.dialog button.path');
    await press(page, '.dialog [type=checkbox]');
    await page.waitFor(
      `document.querySelector('.dialog [type=checkbox]').checked && !document.querySelector('.dialog button.path').textContent.endsWith('/talks')`,
    );
    assert.deepEqual(await page.evaluate(places), before);
    assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
  });
}

const PROFILE = { id: 1000, login: 'ann', name: 'Ann Example', email: 'ann@example.org', avatarUrl: 'http://127.0.0.1:1/ann.png' };
const PLACES = `[...document.querySelectorAll('body *')].filter((e) => !e.closest('.menu, .avatar, .thumb img')).map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.classList[0], r.x, r.y, r.width, r.height].join(' '); })`;

for (const width of [1440, 390])
  test(`at ${width} px a sign-in and Sign Out change only the button of the account and its menu`, { timeout: 240_000 }, async (t) => {
    const account = {
      arriving: false,
      mark: () => undefined,
      signIn: () => store.setDeviceAccount('Ann', PROFILE),
      signOut: async () => store.setDeviceAccount('Ann'),
    };
    const { open, store } = await boot(t, account);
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
    const before = await page.evaluate(PLACES);
    assert.deepEqual(await page.evaluate(button), ['Settings', '']);
    assert.deepEqual(await menu(LABELS.signIn), [undefined, 'Logos…', 'Recently Deleted', '', LABELS.signIn]);
    await command(page, { name: 'home' });
    await page.waitFor(`document.querySelector('.me').innerText === 'AE'`);
    assert.deepEqual(await page.evaluate(button), ['Account', 'AE']);
    assert.deepEqual(await page.evaluate(PLACES), before);
    assert.deepEqual(await menu('Sign Out'), ['Ann Example\nann@example.org', '', 'Logos…', 'Recently Deleted', '', 'Sign Out']);
    await page.waitFor(`document.querySelector('.me').getAttribute('aria-label') === 'Settings'`);
    assert.deepEqual(await page.evaluate(PLACES), before);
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
      const { open } = await boot(t, account);
      const page = await open({ width, scheme });
      const { id } = (await page.ask('/api/projects', { title: 'Low Energy' })).project;
      const called = (name) => page.evaluate(`window.standIn.calls.filter(([name]) => name === '${name}')`);
      const show = async (next) => {
        mark = next;
        await command(page, { name: 'home' });
        await page.waitFor(`!!document.querySelector('.tile') && (document.querySelector('.tile .device-mark')?.title ?? '') === '${MARKS[next] ?? ''}'`);
      };
      await show();
      const places = PLACES.replace(`'.menu, `, `'.device-mark, .menu, `);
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
      assert.deepEqual(await called('open'), [['open', id, false]]);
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
  const { open } = await boot(t, account);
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
  assert.deepEqual((await page.evaluate(calls)).at(-1), ['open', older.id, false]);
});

test('a failed sign-in is displayed until it is dismissed or the next one begins, and nothing is moved', { timeout: 240_000 }, async (t) => {
  let asked = 0;
  const account = { arriving: false, mark: () => 'device', signIn: () => asked++, signOut: async () => {} };
  const { open } = await boot(t, account);
  for (const width of [1440, 390]) {
    const page = await open({ width });
    await page.waitFor(`!!document.querySelector('.empty')`);
    const before = await page.evaluate(PLACES);
    const places = PLACES.replace(`'.menu, `, `'.toast, .menu, `);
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
  const { open } = await boot(t, account);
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
