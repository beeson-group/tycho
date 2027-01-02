import { Menu, type MenuItem } from 'electron';
import assert from 'node:assert/strict';
import type { Desktop } from '../../app.ts';
import { deckFrame, editorOf, inDeck, inFront, makeTalk, until } from '../stand-in.ts';

const HOME = ['tycho.talk', 'File', 'Edit', 'Window'];
type Entry = { id: string; arg?: unknown; label: string; role?: string; byRole?: boolean; enabled: boolean; checked: boolean | null; submenu?: (Entry | { separator: true })[] };

const names = () => Menu.getApplicationMenu()!.items.map((item, i) => (i ? item.label : 'tycho.talk'));
const items = (list = Menu.getApplicationMenu()!.items): MenuItem[] => list.flatMap((item) => [item, ...items(item.submenu?.items ?? [])]);
const find = (label: string) => items().find((item) => item.label === label)!;
const inMenu = (label: string) => until(() => items().some((item) => item.label === label), `${label} in the menu bar`);
const flat = (list: NonNullable<Entry['submenu']>): Entry[] => list.flatMap((e) => ('separator' in e ? [] : [e, ...flat(e.submenu ?? [])]));
const without = <T>({ window }: Desktop, code: string) => deckFrame(window)!.executeJavaScript(code) as Promise<T>;

const bar = ({ window }: Desktop) => inDeck<Entry[]>(window, `BeesonEditor.menuBar.read()`);
const open = async (desktop: Desktop, title: string) => {
  const id = await makeTalk(desktop.home, title);
  desktop.cached.open(id);
  await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(id), title);
  await editorOf(desktop.window);
  await until(() => inDeck(desktop.window, `BeesonEditor.status().texts > 0`), 'the texts of the talk');
  return id;
};

const inTheMenuBar: [string, (desktop: Desktop) => Promise<void>][] = [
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
];

export const checks = process.platform === 'darwin' ? inTheMenuBar : inTheWindow;
