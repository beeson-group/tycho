import { Menu, type MenuItem } from 'electron';
import assert from 'node:assert/strict';
import type { Desktop } from '../../app.ts';
import { deckFrame, editorOf, inDeck, inFront, inPage, makeTalk, picture, until } from '../stand-in.ts';

const HOME = ['tycho.talk', 'File', 'Edit', 'Window'];
const TALK = ['tycho.talk', 'File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Play', 'Window', 'Help'];
const SHORTCUT = { triggeredByAccelerator: true };
const FIND = `document.querySelector('.beeson-find input')`;
type Entry = { id: string; arg?: unknown; label: string; role?: string; byRole?: boolean; enabled: boolean; checked: boolean | null; submenu?: (Entry | { separator: true })[] };

const names = () => Menu.getApplicationMenu()!.items.map((item, i) => (i ? item.label : 'tycho.talk'));
const items = (list = Menu.getApplicationMenu()!.items): MenuItem[] => list.flatMap((item) => [item, ...items(item.submenu?.items ?? [])]);
const find = (label: string) => items().find((item) => item.label === label)!;
const inMenu = (label: string) => until(() => items().some((item) => item.label === label), `${label} in the menu bar`);
const flat = (list: NonNullable<Entry['submenu']>): Entry[] => list.flatMap((e) => ('separator' in e ? [] : [e, ...flat(e.submenu ?? [])]));
const count = (desktop: Desktop, selector: string) => inDeck<number>(desktop.window, `document.querySelectorAll('${selector}').length`);
const SLIDES = '.reveal .slides > section';
const without = <T>({ window }: Desktop, code: string) => deckFrame(window)!.executeJavaScript(code) as Promise<T>;

const bar = ({ window }: Desktop) => inDeck<Entry[]>(window, `BeesonEditor.menuBar.read()`);
const agrees = async (desktop: Desktop) => {
  let other: string[] = [];
  await until(
    async () => {
      const shown = new Map(items().map((item) => [item.id, item]));
      other = flat(await bar(desktop)).flatMap((e) => {
        if (e.submenu) return [];
        const item = shown.get(JSON.stringify(e.arg === undefined ? [e.id] : [e.id, e.arg]));
        const same = item?.label === e.label && item.enabled === (e.enabled || !!e.byRole) && item.checked === !!e.checked;
        return same ? [] : [`${JSON.stringify(e)} is ${item?.label}, ${item?.enabled}, ${item?.checked}`];
      });
      return !other.length;
    },
    'the state of each entry',
    10_000,
  ).catch((error) => assert.fail([error.message, ...other].join('\n')));
};
const open = async (desktop: Desktop, title: string) => {
  const id = await makeTalk(desktop.home, title);
  desktop.cached.open(id);
  await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(id), title);
  await editorOf(desktop.window);
  await until(() => inDeck(desktop.window, `BeesonEditor.status().texts > 0`), 'the texts of the talk');
  return id;
};
const key = async ({ window }: Desktop, keyCode: string, ...modifiers: ('meta' | 'control' | 'shift')[]) => {
  await inDeck(window, `window.released = false, addEventListener('keyup', () => void (window.released = true), { once: true, capture: true })`);
  for (const type of ['keyDown', 'keyUp'] as const) window.webContents.sendInputEvent({ type, keyCode, modifiers });
  await until(() => inDeck(window, `window.released`), `the key ${keyCode}`);
};

const inTheMenuBar: [string, (desktop: Desktop) => Promise<void>][] = [
  [
    'the menus of the talk in front are in the menu bar of macOS and not in the window, and the home page has its own',
    async (desktop) => {
      const { window, cached } = desktop;
      cached.home();
      assert.deepEqual(names(), HOME);
      await open(desktop, 'Menus');
      await inMenu('New Slide');
      assert.deepEqual(names(), TALK);
      assert.equal(await count(desktop, '.beeson-edit-menubar'), 0);
      await agrees(desktop);
      await picture(window, 'menu-bar');
      const file = items().find((item) => item.label === 'File')!.submenu!.items;
      assert.deepEqual([file[0]!.label, file[1]!.label, file.at(-1)!.role], ['Open Folder…', 'Clone Repository…', 'close']);
      const keysOf = (own: boolean) =>
        items().flatMap((item) => (item.accelerator && !!item.id !== own ? [String(item.accelerator).replace('CommandOrControl', 'Command')] : []));
      const taken = new Set(keysOf(true));
      assert.ok(taken.has('Command+,'));
      assert.deepEqual(
        keysOf(false).filter((keys) => taken.has(keys)),
        [],
      );

      const hidden = await makeTalk(desktop.home, 'Hidden Menus');
      await inPage(desktop.home, `localStorage.setItem('tycho-talk-last-talk', '${hidden}')`);
      cached.home();
      assert.deepEqual(names(), HOME);
      cached.shortOfMemory(false);
      await until(() => window.webContents.getURL().endsWith(hidden), 'the cached talk');
      await editorOf(window);
      const told = `new Promise((done) => document.addEventListener('beeson:menu-bar', () => done(true), { once: true }))`;
      await Promise.all([inDeck(window, told), inDeck(window, `window.dispatchEvent(new Event('focus'))`)]);
      assert.deepEqual(names(), HOME);
      cached.open(hidden);
      await until(() => inFront(desktop) === 'talk', 'the cached talk in front');
      await inMenu('New Slide');
      assert.deepEqual(names(), TALK);
      cached.home();
      assert.deepEqual(names(), HOME);
    },
  ],
  [
    'an entry of the menu bar and each shortcut act once, on the canvas and in a text field',
    async (desktop) => {
      const { window } = desktop;
      const page = window.webContents;
      await open(desktop, 'Shortcuts');
      await inMenu('New Slide');
      const byMouse = (label: string) => find(label).click({}, window, page);
      const byShortcut = (label: string) => find(label).click(SHORTCUT, window, page);
      const slides = (n: number) => until(async () => (await count(desktop, SLIDES)) === n, `${n} slides`);
      const before = await count(desktop, SLIDES);
      const focused = (frame: unknown, name: string) => until(() => page.focusedFrame === frame, `the focus in ${name}`);
      await focused(deckFrame(window), 'the editor');
      await page.executeJavaScript(`document.activeElement.blur()`);
      await focused(page.mainFrame, 'the page around the editor');
      byShortcut('New Slide');
      await slides(before + 1);
      await inDeck(window, `window.focus()`);
      await focused(deckFrame(window), 'the editor');
      await key(desktop, 'Z', 'meta');
      await slides(before);
      byMouse('New Slide');
      await slides(before + 1);
      await key(desktop, 'M', 'control');
      byShortcut('New Slide');
      await slides(before + 2);
      await key(desktop, 'Z', 'meta');
      await slides(before + 1);
      await until(() => items().some((item) => /^Redo ./.test(item.label)), 'Redo');
      byMouse(items().find((item) => /^Undo/.test(item.label))!.label);
      await slides(before);
      assert.equal(find('Slide in Dark Mode').accelerator ?? null, null);
      const dark = () => inDeck<boolean>(window, `BeesonEditor.state('view.slideDark').checked`);
      const first = await dark();
      await key(desktop, 'D');
      byShortcut('Slide in Dark Mode');
      await until(async () => (await dark()) !== first, 'the other mode of the slide');
      await agrees(desktop);

      const pasted = () => inDeck<number>(window, `window.pasted`);
      await inDeck(window, `window.pasted = 0, addEventListener('paste', (e) => { window.pasted++; e.preventDefault(); e.stopImmediatePropagation(); }, true)`);
      const copied: string[] = [];
      for (const role of ['cut', 'copy'] as const) page[role] = () => void copied.push(role);
      const clipboard = async (pastes: number) => {
        copied.length = 0;
        for (const label of ['Cut', 'Copy', 'Paste']) {
          await key(desktop, { Cut: 'X', Copy: 'C', Paste: 'V' }[label]!, 'meta');
          byShortcut(label);
          byMouse(label);
        }
        await until(async () => (await pasted()) === pastes, `${pastes} pastes`);
        assert.deepEqual(copied, ['cut', 'cut', 'copy', 'copy']);
      };
      await clipboard(2);

      await key(desktop, 'F', 'meta');
      await until(() => inDeck(window, `document.activeElement === ${FIND}`), 'the field of Find');
      const text = () => inDeck<string>(window, `${FIND}.value`);
      const undone = async (undo: () => void) => {
        await page.insertText('orbit');
        await until(async () => (await text()) === 'orbit', 'the text');
        undo();
        await until(async () => (await text()) === '', 'the text to be undone');
        assert.equal(await count(desktop, SLIDES), before);
      };
      const undo = () => items().find((item) => /^Undo/.test(item.label))!.label;
      await undone(() => byShortcut(undo()));
      await until(async () => flat(await bar(desktop)).some((e) => (e as { byRole?: boolean }).byRole && e.id === 'edit.undo'), 'Undo of the system');
      await new Promise((done) => setTimeout(done, 1000));
      await undone(() => byMouse(undo()));
      await clipboard(4);
      for (const role of ['cut', 'copy'] as const) delete (page as Partial<typeof page>)[role];
      assert.equal(await count(desktop, SLIDES), before);
      desktop.cached.home();
    },
  ],
  [
    'an entry of the menu bar and its shortcut do nothing in the talk while a dialog is open over it, and a field of the dialog takes Paste',
    async (desktop) => {
      const { window } = desktop;
      const page = window.webContents;
      await open(desktop, 'Dialogs');
      await inMenu('New Slide');
      const before = await count(desktop, SLIDES);
      await inDeck(window, `window.entries = [], ((run) => (BeesonEditor.menuBar.run = (...given) => (window.entries.push(given[0]), run(...given))))(BeesonEditor.menuBar.run), true`);
      const entries = () => inDeck<string[]>(window, `window.entries`);
      const choose = (label: string) => {
        for (const event of [SHORTCUT, {}]) find(label).click(event, window, page);
      };
      find('Settings…').click();
      await until(() => inPage(window, `!!document.activeElement.closest('[role=dialog]')`), 'the focus in the dialog');
      for (const label of ['New Slide', 'Duplicate']) choose(label);
      await until(() => inPage(window, `!document.querySelector('#device-name').disabled`), 'the field of the dialog');
      await inPage(window, `document.querySelector('#device-name').focus(), document.addEventListener('paste', (e) => void (window.pasted = true, e.preventDefault()), { once: true }), true`);
      find('Paste').click(SHORTCUT, window, page);
      await until(() => inPage(window, `window.pasted`), 'Paste in the field');
      await new Promise((done) => setTimeout(done, 500));
      assert.deepEqual([await entries(), await count(desktop, SLIDES)], [[], before]);
      for (const type of ['keyDown', 'keyUp'] as const) page.sendInputEvent({ type, keyCode: 'Escape' });
      await until(() => inPage(window, `!document.querySelector('[role=dialog]')`), 'the end of the dialog');
      await until(() => page.focusedFrame === deckFrame(window), 'the focus in the editor after the dialog');
      find('New Slide').click({}, window, page);
      await until(async () => (await count(desktop, SLIDES)) === before + 1, 'the new slide after the dialog');
      desktop.cached.home();
    },
  ],
  [
    'an entry is run as a gesture of the user, and a talk cannot bring an entry that quits the app or runs text as code',
    async (desktop) => {
      const { window } = desktop;
      await open(desktop, 'Gestures');
      await inMenu('New Slide');
      await without(
        desktop,
        `BeesonEditorShell.define({ id: 'test.gesture', label: 'Gesture', menu: { bar: 'Help', group: 'test', order: 99 }, run: () => void (window.gesture = navigator.userActivation.isActive) }), true`,
      );
      await without(desktop, `window.dispatchEvent(new Event('focus'))`);
      await inMenu('Gesture');
      await until(() => without(desktop, `!navigator.userActivation.isActive`), 'the end of the last gesture');
      const menu = Menu.getApplicationMenu();
      const gesture = find('Gesture');
      gesture.click({}, window, window.webContents);
      await until(() => without(desktop, `window.gesture !== undefined`), 'the entry');
      assert.equal(await without(desktop, `window.gesture`), true);
      assert.deepEqual([Menu.getApplicationMenu() === menu, gesture.checked], [true, false]);
      const code = `'); window.hacked = true; ('`;
      const fake = [{ id: 'Fake', label: 'Fake', enabled: true, submenu: [{ id: code, arg: code, label: 'Leave', role: 'quit', enabled: true }] }];
      await without(desktop, `window.ran = [], BeesonEditor.menuBar.run = (...given) => void window.ran.push(given), true`);
      const told = `document.dispatchEvent(new CustomEvent('beeson:menu-bar', { detail: ${JSON.stringify({ bar: fake })} }))`;
      await until(async () => (await without(desktop, told), !!find('Leave')), 'Leave in the menu bar');
      assert.ok(!find('Leave').role);
      find('Leave').click({}, window, window.webContents);
      await until(() => without(desktop, `window.ran.length > 0`), 'the entry of the talk');
      assert.deepEqual(
        await without(desktop, `[window.ran, window.hacked]`),
        [[[code, code]], undefined].map((e) => e ?? null),
      );
      desktop.cached.home();
      assert.deepEqual(names(), HOME);
    },
  ],
];

const inTheWindow: typeof inTheMenuBar = [
  [
    'the menus of a talk are in its window where the system has no menu bar',
    async (desktop) => {
      await open(desktop, 'Menus');
      assert.equal(await count(desktop, '.beeson-edit-menubar [role=menuitem]'), 9);
      assert.equal(await inDeck(desktop.window, `typeof window.BeesonEditorHost`), 'undefined');
      desktop.cached.home();
    },
  ],
];

export const checks = process.platform === 'darwin' ? inTheMenuBar : inTheWindow;
