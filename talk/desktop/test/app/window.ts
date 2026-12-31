import { app, BrowserWindow, Menu, type MenuItem } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../../../app/web/src/desktop.ts';
import type { Desktop } from '../../app.ts';
import { answers, calls, editorOf, inDeck, inFront, inPage, makeTalk, picture, place, press, sleep, system, until, updates, type Page } from '../stand-in.ts';

const IS_MAC = process.platform === 'darwin';
const [HOME_START, EDITOR_START, END] = IS_MAC ? [100, 80, 0] : [0, 0, 140];
const NARROWEST = 480 + EDITOR_START + END;
const OFFER = {
  version: '1.2.0',
  date: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  titles: ['fix(talk): talks open faster', 'feat(talk): one list of talks'],
};
const EDITOR_CONTROLS = `[...document.querySelectorAll('.beeson-edit-titlebar button')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.top < 28).map((r) => [Math.floor(r.left), Math.floor(r.right)])`;
const FREE_PART = `(() => { const { left, width } = getComputedStyle(document.body, '::before'); return [Math.ceil(parseFloat(left)), Math.floor(parseFloat(left) + parseFloat(width))]; })()`;
const regionOf = (page: Page, selector: string, part = '') =>
  inPage<string>(
    page,
    `(() => { const e = document.querySelector('${selector}'); return e && getComputedStyle(e, '${part}').getPropertyValue('app-region'); })()`,
  );
const placesOf = (page: Page) =>
  inPage<string[]>(
    page,
    `[...document.querySelectorAll('.tool, .tool *, .content, .tile, .me, .me *')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y, r.width, r.height].join(' '); })`,
  );
const items = (list = Menu.getApplicationMenu()!.items): MenuItem[] => list.flatMap((item) => [item, ...items(item.submenu?.items ?? [])]);
const click = (label: string) =>
  items()
    .find((item) => item.label === label)!
    .click();
const toast = (page: Page, text: string) => until(() => inPage(page, `document.querySelector('.toast span')?.textContent === '${text}'`), text);
const resize = async ({ window }: Desktop, page: Page, width: number) => {
  window.setContentSize(width, 860);
  await until(() => inPage(page, `innerWidth === ${width}`), `a width of ${width}`);
};
const openTalk = async (desktop: Desktop, title: string, template?: string) => {
  const id = await makeTalk(desktop.home, title, template);
  desktop.cached.open(id);
  await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(id), title);
  return id;
};
const drop = async ({ webContents: { debugger: tools } }: Page, data: object) => {
  if (!tools.isAttached()) tools.attach('1.3');
  for (const type of ['dragEnter', 'dragOver', 'drop'])
    await tools.sendCommand('Input.dispatchDragEvent', { type, x: 400, y: 400, data: { items: [], dragOperationsMask: 1, ...data } });
};

export const checks: [string, (desktop: Desktop) => Promise<void>][] = [
  [
    'the window has one row at its top, whose free parts drag the window and whose controls can be clicked',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const start = (page: Page, selector: string) => inPage<number>(page, `document.querySelector('${selector}').getBoundingClientRect().left`);
      const end = (page: Page, selector: string) => inPage<number>(page, `innerWidth - document.querySelector('${selector}').getBoundingClientRect().right`);
      cached.home();
      await until(() => inPage(home, `!!document.querySelector('.tool > .btn')`), 'the home page');
      for (const width of [1280, NARROWEST]) {
        await resize(desktop, home, width);
        assert.ok((await start(home, '.brand')) >= HOME_START);
        assert.ok((await end(home, '.tool > .btn')) >= END);
        assert.equal(await inPage(home, `parseFloat(getComputedStyle(document.documentElement, '::before').width)`), width);
        assert.equal(await inPage(home, `document.documentElement.scrollWidth`), width);
      }
      assert.equal(await regionOf(home, 'html', '::before'), 'drag');
      for (const control of ['.brand', '.tool > .btn']) assert.equal(await regionOf(home, control), 'no-drag');
      await press(home, '.me');
      await until(async () => (await regionOf(home, 'html', '::before')) === 'no-drag', 'the row below an open menu');
      await press(home, '.me');
      if (IS_MAC) assert.deepEqual(window.getWindowButtonPosition(), { x: 20, y: 19 });

      await resize(desktop, home, 1280);
      const bar = `(() => { const e = document.querySelector('.titlebar .back'); return e && [e.getBoundingClientRect().left, getComputedStyle(e.parentElement).getPropertyValue('app-region'), getComputedStyle(e).getPropertyValue('app-region')]; })()`;
      const id = await makeTalk(home, 'One Row');
      const loading = until(
        async () => (window.webContents.getURL().endsWith(id) ? inPage<[number, string, string] | null>(window, bar) : null),
        'the row of a talk that is loading',
      );
      cached.open(id);
      assert.deepEqual(await loading, [EDITOR_START || 6, 'drag', 'no-drag']);
      await until(() => inFront(desktop) === 'talk', 'the talk in front');
      await editorOf(window);
      if (IS_MAC) assert.deepEqual(window.getWindowButtonPosition(), { x: 10, y: 7 });
      await until(() => inDeck(window, `!!document.querySelector('.beeson-session-back')`), 'the logo in the editor');
      assert.equal(await inDeck(window, `document.querySelector('.beeson-session-back').getBoundingClientRect().left`), EDITOR_START || 6);
      for (const width of [1280, 1120, 900, 800, 640, NARROWEST]) {
        await resize(desktop, window, width);
        await sleep(400);
        const [from, to] = await inPage<[number, number]>(window, FREE_PART);
        const controls = await inDeck<[number, number][]>(window, EDITOR_CONTROLS);
        if (width >= 800) assert.ok(to - from > 100, `at ${width} px the window is dragged by ${from} to ${to}`);
        assert.ok(
          to <= width - END && controls.every(([left, right]) => right <= from || left >= to),
          `at ${width} px ${from} to ${to} covers a control of ${controls}`,
        );
        assert.ok(
          controls.every(([left, right]) => left >= EDITOR_START && right <= width - END),
          `at ${width} px a control of ${controls} is below the buttons of the window`,
        );
        await picture(window, `editor-${width}`);
      }
      await resize(desktop, window, 1280);
      const free = () => inPage<[number, number]>(window, FREE_PART).then(([from, to]) => to - from);
      await until(async () => (await free()) > 100, 'the free part');
      await inDeck(
        window,
        `document.querySelector('.beeson-edit-menubar button').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })), true`,
      );
      await until(async () => (await free()) === 0, 'no free part while a menu is open');
      await inDeck(
        window,
        `document.querySelector('.beeson-edit-menubar button').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })), true`,
      );
      await until(async () => (await free()) > 100, 'the free part after the menu was closed');
      cached.home();
    },
  ],
  [
    'a folder that is dropped on the list of talks is opened, and everything else that is dropped is refused',
    async (desktop) => {
      const { window, home, cached } = desktop;
      cached.home();
      const dropped = join(place, 'dropped');
      mkdirSync(dropped);
      cpSync(join(import.meta.dirname, '..', '..', '..', 'index.html'), join(dropped, 'index.html'));
      const file = join(place, 'notes.txt');
      writeFileSync(file, 'text');
      const at = home.webContents.getURL();
      const outside = calls.length;
      for (const data of [
        { files: [file] },
        { files: [join(dropped, 'index.html')] },
        { files: [dropped, file] },
        { items: [{ mimeType: 'text/uri-list', data: 'https://example.org/' }] },
        { items: [{ mimeType: 'text/plain', data: 'text' }] },
      ])
        await drop(home, data);
      await sleep(500);
      assert.deepEqual([home.webContents.getURL(), calls.length, inFront(desktop)], [at, outside, 'home']);
      assert.equal(await inPage(home, `!!document.querySelector('.toast')`), false);
      await drop(home, { files: [dropped] });
      await until(() => inFront(desktop) === 'talk', 'the dropped talk in front');
      const talk = window.webContents.getURL();
      cached.home();
      await drop(home, { files: [place] });
      await until(() => inPage(home, `/not a talk/.test(document.querySelector('.toast.error')?.textContent)`), 'the refusal of a folder without a talk');
      await press(home, '.toast button', 'Dismiss');
      if (app.isPackaged && IS_MAC) {
        const types = execFileSync(
          '/usr/bin/plutil',
          ['-extract', 'CFBundleDocumentTypes', 'json', '-o', '-', join(process.resourcesPath, '..', 'Info.plist')],
          { encoding: 'utf8' },
        );
        assert.deepEqual(
          JSON.parse(types).flatMap((type: { LSItemContentTypes: string[] }) => type.LSItemContentTypes),
          ['public.folder'],
        );
      }
      cached.open(await makeTalk(home, 'In Front'));
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL() !== talk, 'another talk in front');
      app.emit('open-file', { preventDefault: () => {} }, dropped);
      await until(() => window.webContents.getURL() === talk, 'the talk that was dropped on the icon in the Dock');
      cached.home();
    },
  ],
  [
    'an update is downloaded and installed from its icon beside the cog, and nothing else is moved',
    async (desktop) => {
      const { home, cached } = desktop;
      cached.home();
      const icon = `document.querySelector('.update > button')`;
      const shown = (update: Update, label: string) => {
        updates.changed(update);
        return until(() => inPage(home, `${icon}?.getAttribute('aria-label') === '${label}'`), label);
      };
      await until(() => inPage(home, `!!document.querySelector('.me')`), 'the home page');
      assert.equal(await inPage(home, `!!${icon}`), false);
      await sleep(300);
      const before = await placesOf(home);
      await shown({ status: 'newer', ...OFFER }, 'Update ready to download');
      assert.deepEqual(await placesOf(home), before);
      home.webContents.reload();
      await until(() => inPage(home, `!!${icon} && performance.now() < 5000`), 'the icon after the page was loaded again');
      const count = calls.length;
      await press(home, '.update > button');
      await until(() => calls.length > count, 'the download');
      await shown({ status: 'downloading', ...OFFER, fraction: 0.4 }, 'Downloading update (40%)');
      await press(home, '.update > button');
      await shown({ status: 'failed', ...OFFER }, 'Download failed for 1.2.0. Click to retry.');
      await press(home, '.update > button');
      await until(() => calls.length > count + 1, 'the download again');
      await shown({ status: 'ready', ...OFFER }, 'Update ready to install');
      await press(home, '.update > button');
      await until(() => inPage(home, `document.querySelector('.dialog h3')?.textContent === 'Install update 1.2.0 and restart tycho.talk?'`), 'the question');
      await press(home, '.dialog button', 'Confirm');
      await until(() => calls.length > count + 2, 'the installation');
      assert.equal(await inPage(home, `!!document.querySelector('.dialog')`), false);
      await press(home, '.update > button');
      await sleep(200);
      assert.equal(await inPage(home, `!!document.querySelector('.dialog')`), false);
      assert.deepEqual(calls.slice(count), [['download'], ['download'], ['install']]);
      updates.changed({ status: 'none' });
      await until(() => inPage(home, `!${icon}`), 'the end of the update');
    },
  ],
  [
    'Check for Updates… tells the result on the page in front',
    async (desktop) => {
      const { window, home, cached } = desktop;
      cached.home();
      const about = Menu.getApplicationMenu()!.items[0]!.submenu!.items;
      assert.equal(about[1]!.label, 'Check for Updates…');
      updates.found = { status: 'none' };
      click('Check for Updates…');
      await toast(home, 'No update');
      await openTalk(desktop, 'Checked');
      updates.found = null;
      click('Check for Updates…');
      await toast(window, 'Offline');
      updates.found = { status: 'newer', ...OFFER };
      click('Check for Updates…');
      await toast(window, 'Update ready to download');
      updates.changed({ status: 'none' });
      updates.found = { status: 'none' };
      cached.home();
    },
  ],
  [
    'in the packaged app nothing loads the window again, and a development build has Reload',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const reloads = items().filter((item) => /reload/i.test(`${item.role} ${item.label}`) || /\+(R|F5)$|^F5$/i.test(String(item.accelerator ?? '')));
      assert.deepEqual(
        reloads.map((item) => item.label),
        app.isPackaged ? [] : ['Reload'],
      );
      await openTalk(desktop, 'Reloaded');
      const pages = [
        [window, () => cached.inFront],
        [home, () => !cached.inFront],
      ] as const;
      for (const [page, inFrontNow] of pages) {
        if (!inFrontNow()) cached.home();
        await inPage(page, `window.kept = true`);
        for (const modifiers of [['meta'], ['control'], ['meta', 'shift'], ['control', 'shift'], []] as ('meta' | 'control' | 'shift')[][])
          for (const type of ['keyDown', 'keyUp'] as const) page.webContents.sendInputEvent({ type, keyCode: modifiers.length ? 'R' : 'F5', modifiers });
        await sleep(500);
        assert.equal(await inPage(page, `window.kept`), true);
        if (app.isPackaged) continue;
        click('Reload');
        await until(() => inPage(page, `window.kept !== true && document.readyState === 'complete'`), 'the page again');
      }
      assert.ok(BrowserWindow.getAllWindows().every((w) => !w.isVisible()));
      assert.equal(answers.second, null);
      assert.equal(system.visible, false);
    },
  ],
];
