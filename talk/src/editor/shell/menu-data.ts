import { ALL, type App } from '../app.ts';
import { isPoster } from '../poster.ts';
import { isPlain } from '../commands.ts';
import { accelerator } from '../keymap.ts';
import { menuItems, type MenuItem } from '../ui/menu.ts';

export const MENUS = ['File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Play', 'Help'];
export const shownMenus = (): string[] => (isPoster() ? MENUS.filter((name) => name !== 'Slide' && name !== 'Play') : MENUS);

const SETTLED_MS = 250;
const TYPING_MS = 500;
const TOLD_MS = 150;

const ROLES = {
  'edit.undo': 'undo', 'edit.redo': 'redo', 'edit.cut': 'cut', 'edit.copy': 'copy', 'edit.paste': 'paste', 'selection.all': 'selectAll',
} as const;

type State = { enabled: boolean; checked: boolean | null; byRole?: boolean };
export type BarChange = State & { id: string; arg?: unknown };
export type BarEntry = BarChange & {
  label: string;
  accelerator?: string;
  registerAccelerator?: false;
  role?: (typeof ROLES)[keyof typeof ROLES];
  submenu?: (BarEntry | { separator: true })[];
};
export type BarDetail = { bar: BarEntry[] } | { changes: BarChange[] };

declare global {
  interface Window {
    BeesonEditorHost?: { menuBar?: boolean };
  }
}

export const hostBar = (): boolean => !!window.BeesonEditorHost?.menuBar;

const covered = (): boolean => !!document.querySelector('dialog:modal, html.beeson-history');

function entriesOf(app: App, items: MenuItem[], path: string, usable: boolean): NonNullable<BarEntry['submenu']> {
  const c = app.commands;
  return items.map((item) => {
    if ('items' in item) {
      const id = `${path} > ${item.label}`;
      const inner = typeof item.items === 'function' ? item.items() : item.items;
      return { id, label: item.label, enabled: usable && !item.disabled, checked: null, submenu: entriesOf(app, inner, id, usable) };
    }
    if (!('command' in item)) return { separator: true };
    const id = item.command;
    const key = c.keysFor(c.get(id), item.arg)[0];
    const role = ROLES[id as keyof typeof ROLES];
    return {
      id,
      ...(item.arg !== undefined && { arg: item.arg }),
      label: item.label ?? c.label(id),
      ...(key && { accelerator: accelerator(key, app.platform) }),
      ...(key && (isPlain(key) || c.get(id)!.in?.every((region) => region === 'navigator')) && { registerAccelerator: false }),
      ...(role && { role, byRole: !document.hasFocus() || !c.bound(id, app.region()) }),
      enabled: usable && c.enabled(id),
      checked: c.get(id)?.checked?.(app) ?? null,
    };
  });
}

function menuOf(app: App, name: string, usable: boolean): BarEntry & { submenu: NonNullable<BarEntry['submenu']> } {
  const submenu = entriesOf(app, menuItems(app, name), name, usable);
  return { id: name, label: name, enabled: submenu.length > 0, checked: null, submenu };
}

export function menuBar(app: App): BarEntry[] {
  const usable = !covered();
  return shownMenus().map((name) => menuOf(app, name, usable));
}

export async function runEntry(app: App, id: string, arg?: unknown): Promise<void> {
  if (!covered()) await app.commands.run(id, arg).catch((e) => app.fail(e));
}

const flat = (entries: NonNullable<BarEntry['submenu']>): BarEntry[] => entries.flatMap((e) => ('separator' in e ? [] : [e, ...flat(e.submenu ?? [])]));
const fixed = (bar: BarEntry[]): string => JSON.stringify(bar, (key, value) => (['enabled', 'checked', 'byRole'].includes(key) ? undefined : value));

const changeOf = ({ id, arg, enabled, checked, byRole }: BarEntry): BarChange =>
  ({ id, ...(arg !== undefined && { arg }), enabled, checked, ...(byRole !== undefined && { byRole }) });

export function install(app: App): void {
  if (!hostBar()) return;
  let told: { fixed: string; entries: BarEntry[] } | null = null;
  let typed = -Infinity;
  let toldAt = -Infinity;
  let due = false;
  const tell = (detail: BarDetail) => {
    toldAt = performance.now();
    document.dispatchEvent(new CustomEvent('beeson:menu-bar', { detail }));
  };
  const look = () => {
    const wait = Math.max(typed + TYPING_MS, toldAt + TOLD_MS) - performance.now();
    if (wait > 0) return void setTimeout(look, wait);
    due = false;
    const bar = menuBar(app);
    const now = { fixed: fixed(bar), entries: flat(bar) };
    const before = told;
    told = now;
    if (before?.fixed !== now.fixed) return void tell({ bar });
    const changes = now.entries.filter((e, i) => (['enabled', 'checked', 'byRole'] as const).some((key) => e[key] !== before.entries[i][key]));
    if (changes.length) tell({ changes: changes.map(changeOf) });
  };
  const soon = () => {
    if (!due) setTimeout(look, SETTLED_MS);
    due = true;
  };
  window.addEventListener('keydown', () => {
    if (!covered()) typed = performance.now();
  }, true);
  window.addEventListener('focus', () => {
    told = null;
    soon();
  });
  window.addEventListener('blur', soon);
  document.addEventListener('close', look, true);
  for (const type of ['focusin', 'focusout', 'beeson:theme']) document.addEventListener(type, soon);
  for (const event of ['report', 'history', 'command', 'session', 'sheet'] as const) app.listen(event, soon);
  app.onRefresh(ALL, soon);
  soon();
}
