import { app, BrowserWindow, ipcMain, Menu, type MenuItem } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../../../app/web/src/desktop.ts';
import type { Desktop } from '../../app.ts';
import { answers, calls, editorOf, inDeck, inFront, inPage, makeTalk, picture, place, press, system, until, updates, type Page } from '../stand-in.ts';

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
const toastAfter = async (page: Page, run: () => unknown, text: string) => {
  await inPage(
    page,
    `(() => { const shown = (window.toasts = []); new MutationObserver(() => shown.push(document.querySelector('.toast span')?.textContent ?? '')).observe(document.body, { childList: true, characterData: true, subtree: true }); })()`,
  );
  await run();
  await until(() => inPage(page, `window.toasts.some((shown) => shown.includes('${text}'))`), text);
};
const again = async (page: Page, load: () => void, ready: string) => {
  await inPage(page, `window.kept = true`);
  load();
  await until(() => inPage(page, `window.kept !== true && document.readyState === 'complete' && ${ready}`), 'the page again');
};
const resize = async ({ window }: Desktop, page: Page, width: number) => {
  await inPage(page, `window.resized = innerWidth, addEventListener('resize', () => void (window.resized = innerWidth))`);
  window.setContentSize(width, 860);
  await until(() => inPage(page, `window.resized === ${width}`), `a width of ${width}`);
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
      cached.open('missing');
      assert.deepEqual(await until(() => inPage(window, bar), 'the row above a talk that is not displayed'), [EDITOR_START || 6, 'drag', 'no-drag']);
      cached.home();
      await openTalk(desktop, 'One Row');
      await editorOf(window);
      if (IS_MAC) assert.deepEqual(window.getWindowButtonPosition(), { x: 10, y: 7 });
      await until(() => inDeck(window, `!!document.querySelector('.beeson-session-back')`), 'the logo in the editor');
      assert.equal(await inDeck(window, `document.querySelector('.beeson-session-back').getBoundingClientRect().left`), EDITOR_START || 6);
      for (const width of [1280, 1120, 900, 800, 640, NARROWEST]) {
        await resize(desktop, window, width);
        let row = '';
        await until(async () => {
          const [from, to] = await inPage<[number, number]>(window, FREE_PART);
          const controls = await inDeck<[number, number][]>(window, EDITOR_CONTROLS);
          row = `dragged from ${from} to ${to}, with controls at ${controls.join(' ')}`;
          return (
            controls.length > 0 &&
            (width < 800 || to - from > 100) &&
            to <= width - END &&
            controls.every(([left, right]) => (right <= from || left >= to) && left >= EDITOR_START && right <= width - END)
          );
        }, `a free part beside the controls and the buttons of the window at ${width} px`).catch((error) => assert.fail(`${error.message}: ${row}`));
        await picture(window, `editor-${width}`);
      }
      await resize(desktop, window, 1280);
      const free = () => inPage<[number, number]>(window, FREE_PART).then(([from, to]) => to - from);
      await until(async () => (await free()) > 100, 'the free part');
      if (!IS_MAC) {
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
      }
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
      const opened: string[] = [];
      const listen = (_event: unknown, folder: string) => void opened.push(folder);
      ipcMain.on('open-folder', listen);
      for (const data of [
        { files: [file] },
        { files: [join(dropped, 'index.html')] },
        { files: [place, file] },
        { items: [{ mimeType: 'text/uri-list', data: 'https://example.org/' }] },
        { items: [{ mimeType: 'text/plain', data: 'text' }] },
      ])
        await drop(home, data);
      await drop(home, { files: [dropped] });
      await until(() => inFront(desktop) === 'talk', 'the dropped talk in front');
      assert.deepEqual([opened, home.webContents.getURL(), calls.length], [[dropped], at, outside]);
      ipcMain.off('open-folder', listen);
      const talk = window.webContents.getURL();
      cached.home();
      await toastAfter(home, () => drop(home, { files: [place] }), 'not a talk');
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
      const loaded = `!!document.querySelector('.tile') && [...document.images].every((image) => image.complete)`;
      await makeTalk(home, 'Kept in Place');
      await again(home, () => home.webContents.reload(), loaded);
      assert.equal(await inPage(home, `!!${icon}`), false);
      const before = await placesOf(home);
      await shown({ status: 'newer', ...OFFER }, 'Update ready to download');
      assert.deepEqual(await placesOf(home), before);
      await again(home, () => home.webContents.reload(), `!!${icon}`);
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
      assert.equal(await inPage(home, `!!document.querySelector('.dialog')`), false);
      await shown({ status: 'installFailed', ...OFFER }, 'Install failed for 1.2.0. Click to retry.');
      await press(home, '.update > button');
      await press(home, '.dialog button', 'Confirm');
      await until(() => calls.length > count + 3, 'the installation again');
      assert.deepEqual(calls.slice(count), [['download'], ['download'], ['install'], ['install']]);
      updates.changed({ status: 'none' });
      await until(() => inPage(home, `!${icon}`), 'the end of the update');
    },
  ],
  [
    'Check for Updates… tells the result on the page in front, also after a link to the web was opened',
    async (desktop) => {
      const { window, home, cached } = desktop;
      cached.home();
      const about = Menu.getApplicationMenu()!.items[0]!.submenu!.items;
      assert.equal(about[1]!.label, 'Check for Updates…');
      updates.found = { status: 'none' };
      await toastAfter(home, () => click('Check for Updates…'), 'No update');
      const links = calls.length;
      await inPage(home, `location.assign('https://example.org/away')`);
      await until(() => calls.length > links, 'the link');
      updates.found = null;
      await toastAfter(home, () => click('Check for Updates…'), 'Offline');
      updates.found = { status: 'none' };
      await openTalk(desktop, 'Checked');
      await toastAfter(window, () => click('Check for Updates…'), 'No update');
      updates.found = { status: 'newer', ...OFFER };
      await toastAfter(window, () => click('Check for Updates…'), 'Update ready to download');
      updates.changed({ status: 'none' });
      updates.found = { status: 'none' };
      cached.home();
    },
  ],
  [
    'in the packaged app nothing loads the window again, and a development build has Reload',
    async (desktop) => {
      const { window, home, cached } = desktop;
      assert.equal(app.isPackaged, process.env.TYCHO_DESKTOP_TEST_PACKAGED === 'true');
      const reloads = items().filter((item) => /reload/i.test(`${item.role} ${item.label}`) || /\+(R|F5)$|^F5$/i.test(String(item.accelerator ?? '')));
      assert.deepEqual(
        reloads.map((item) => item.label),
        app.isPackaged ? [] : ['Reload'],
      );
      await openTalk(desktop, 'Reloaded');
      await editorOf(window);
      const pages = [
        [window, () => cached.inFront],
        [home, () => !cached.inFront],
      ] as const;
      for (const [page, inFrontNow] of pages) {
        if (!inFrontNow()) cached.home();
        let loads = 0;
        const load = ({ isMainFrame, isSameDocument }: { isMainFrame: boolean; isSameDocument: boolean }) => void (isMainFrame && !isSameDocument && loads++);
        page.webContents.on('did-start-navigation', load);
        await inPage(page, `window.kept = true`);
        const { framesInSubtree: frames } = page.webContents.mainFrame;
        await Promise.all(
          frames.map((frame) =>
            frame.executeJavaScript(`window.released = [], addEventListener('keyup', ({ code }) => void window.released.push(code), true)`),
          ),
        );
        for (const modifiers of [['meta'], ['control'], ['meta', 'shift'], ['control', 'shift'], []] as ('meta' | 'control' | 'shift')[][])
          for (const type of ['keyDown', 'keyUp'] as const) page.webContents.sendInputEvent({ type, keyCode: modifiers.length ? 'R' : 'F5', modifiers });
        const released = () => Promise.all(frames.map((frame) => frame.executeJavaScript(`window.released.join(' ')`)));
        await until(async () => (await released()).includes('KeyR KeyR KeyR KeyR F5'), 'the keys in the page');
        page.webContents.off('did-start-navigation', load);
        assert.deepEqual([loads, await inPage(page, `window.kept`)], [0, true]);
        if (!app.isPackaged) await again(page, () => click('Reload'), 'true');
      }
      assert.ok(BrowserWindow.getAllWindows().every((w) => !w.isVisible()));
      assert.equal(answers.second, null);
      assert.equal(system.visible, false);
    },
  ],
];
