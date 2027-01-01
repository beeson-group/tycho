import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { menuTemplate } from '../../desktop/menu.ts';
import { launch } from '../../scripts/chrome.mjs';
import { press as pressKeys } from '../../test/helpers/editor.mjs';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS, SHOW_PLACE, SYSTEM_LABELS } from '../web/src/desktop-labels.ts';
import { deckFrame } from './helpers/deck-frame.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const ALLOWED = new Set([...Object.values(LABELS), ...Object.values(SYSTEM_LABELS)]);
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
    await page.waitFor(`!!document.querySelector('.me')`, 5000);
    const wait = page.waitFor;
    page.waitFor = (expression, ms = 5000) => wait(expression, ms);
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
  for (const label of ['Share', 'CLI tokens…', 'Sign Out', 'Account']) assert.ok(known.has(label) && !shown.has(label), label);
  for (const label of Object.values(LABELS)) assert.ok(!known.has(label), label);
  assert.equal(basename(place).startsWith('tycho-desktop-page-'), true);
});

test('each entry of the menu bar has a role of the system or a label of the desktop labels file', () => {
  const entries = (items) => items.flatMap((item) => [item, ...entries(item.submenu ?? [])]);
  const all = entries(menuTemplate({ settings: () => {}, openFolder: () => {} }));
  for (const item of all) assert.ok(item.type === 'separator' || (item.role && !item.label) || ALLOWED.has(item.label), JSON.stringify(item));
  assert.ok(all.some((item) => item.label === LABELS.openFolder));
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
  assert.deepEqual(await choose(LABELS.showInFinder), ['Rename', 'Set Cover…', 'Duplicate', '', LABELS.showInFinder, LABELS.copyPath, LABELS.moveTo, '', 'Delete']);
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
const PLACES = `[...document.querySelectorAll('body *')].filter((e) => !e.closest('.menu, .avatar')).map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.classList[0], r.x, r.y, r.width, r.height].join(' '); })`;

for (const width of [1440, 390])
  test(`at ${width} px a sign-in and Sign Out change only the button of the account and its menu`, { timeout: 60_000 }, async (t) => {
    const account = { arriving: false, signIn: () => store.setDeviceAccount('Ann', PROFILE), signOut: async () => store.setDeviceAccount('Ann') };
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

test('the page does not say that there are no talks while the talks of the account arrive', { timeout: 60_000 }, async (t) => {
  const account = { arriving: true, signIn: () => {}, signOut: async () => {} };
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
