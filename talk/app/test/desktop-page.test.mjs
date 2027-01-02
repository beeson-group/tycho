import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { launch } from '../../scripts/chrome.mjs';
import { startDeviceServer } from '../server/device-server.ts';
import { LABELS } from '../web/src/desktop-labels.ts';
import { computer } from './helpers/computer.mjs';
import { atEnd, folder as folderOf } from './helpers/device.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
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

const folder = (t) => folderOf(t, 'tycho-desktop-page-');

async function boot(t, { launchExport, account, ...options } = {}) {
  const machine = computer(t, options);
  const dataDir = folder(t);
  const place = folder(t);
  const { running, origin, key, session, store } = await startDeviceServer({
    dataDir,
    repoRoot: REPO_ROOT,
    userName: 'Ann',
    github: options.github,
    account,
    log: () => {},
    ...(launchExport && { launchExport }),
  });
  atEnd(t, () => running.close());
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

const update = (page, value) => call(page, (sent) => window.standIn.update(sent), value);
const key = async (page, name) => {
  for (const type of ['rawKeyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Escape: 27 }[name] });
};
