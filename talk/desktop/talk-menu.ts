import type { MenuItem } from './menu.ts';

const ROLES = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'] as const;
const MOST = { letters: 200_000, entries: 1000, text: 200, depth: 3 };

export type Role = (typeof ROLES)[number];
type State = { enabled: boolean; checked: boolean; byRole: boolean };
type Given = Record<string, unknown>;
type Item = { id?: string; enabled: boolean; checked: boolean; submenu?: Built };
export type Built = { items: Item[] };
export type Host<Menu extends Built> = {
  build: (items: MenuItem[]) => Menu;
  run: (args: unknown[]) => void;
  edit: (role: Role, window: unknown) => void;
  focus: (window: unknown) => 'editor' | 'page' | null;
};

function textOf(value: unknown): string {
  if (typeof value !== 'string' || value.length > MOST.text) throw new Error('a text of the menu bar is missing or too long');
  return value;
}

function listOf(value: unknown): Given[] {
  if (!Array.isArray(value) || value.length > MOST.entries || value.some((e) => typeof e !== 'object' || e === null))
    throw new Error('a list of the menu bar is not known');
  return value;
}

const argsOf = ({ id, arg }: Given): unknown[] => (arg === undefined ? [textOf(id)] : [textOf(id), arg]);
const keyOf = (entry: Given): string => textOf(JSON.stringify(argsOf(entry)));
const stateOf = ({ enabled, checked, byRole }: Given): State => ({ enabled: enabled === true, checked: checked === true, byRole: byRole === true });
const itemsOf = ({ items }: Built): Item[] => items.flatMap((item) => [item, ...(item.submenu ? itemsOf(item.submenu) : [])]);

export class TalkMenu<Menu extends Built> {
  private readonly host: Host<Menu>;
  private shape = '';
  private items = new Map<string, Item>();
  private readonly states = new Map<string, State>();
  private roles = new Map<string, Role>();
  menu: Menu | null = null;

  constructor(host: Host<Menu>) {
    this.host = host;
  }

  clear(): void {
    this.shape = '';
    this.menu = null;
    this.items.clear();
  }

  take(text: unknown): boolean {
    if (typeof text !== 'string' || text.length > MOST.letters) return false;
    const before = this.menu;
    try {
      const { bar, changes } = JSON.parse(text) as Given;
      if (bar === undefined) for (const change of listOf(changes)) this.set(keyOf(change), stateOf(change));
      else this.show(listOf(bar));
    } catch {
      return false;
    }
    return this.menu !== before;
  }

  private show(bar: Given[]): void {
    const states = new Map<string, State>();
    const roles = new Map<string, Role>();
    const read = (entries: Given[], depth = 1): MenuItem[] =>
      entries.map((entry) => {
        if (entry.separator === true) return { type: 'separator' };
        const id = keyOf(entry);
        states.set(id, stateOf(entry));
        if (states.size > MOST.entries || depth > MOST.depth) throw new Error('the menu bar is too large');
        const label = textOf(entry.label);
        if (entry.submenu !== undefined) return { id, label, submenu: read(listOf(entry.submenu), depth + 1) };
        const role = ROLES.find((known) => known === entry.role);
        if (role) roles.set(id, role);
        const shown = entry.accelerator !== undefined && entry.registerAccelerator !== false;
        return {
          id,
          label,
          type: 'checkbox',
          ...(shown && { accelerator: textOf(entry.accelerator) }),
          click: (...given) => this.click(id, argsOf(entry), ...given),
        };
      });
    const items = read(bar);
    const shape = JSON.stringify([items, [...roles]]);
    if (shape !== this.shape) {
      this.menu = this.host.build(items);
      this.shape = shape;
      this.roles = roles;
      this.states.clear();
      this.items = new Map(itemsOf(this.menu).flatMap((item) => (item.id ? [[item.id, item]] : [])));
    }
    for (const [id, state] of states) this.set(id, state);
  }

  private set(id: string, state: State): void {
    const item = this.items.get(id);
    if (!item) return;
    this.states.set(id, state);
    item.enabled = state.enabled || this.roles.has(id);
    if (!item.submenu) item.checked = state.checked;
  }

  private click(id: string, args: unknown[], _item?: unknown, window?: unknown, event?: { triggeredByAccelerator?: boolean }): void {
    const state = this.states.get(id)!;
    this.set(id, state);
    const role = this.roles.get(id);
    const byShortcut = event?.triggeredByAccelerator === true;
    const focus = this.host.focus(window);
    if (role && (state.byRole || byShortcut || focus !== 'editor')) this.host.edit(role, window);
    else if (!byShortcut || focus === 'page') this.host.run(args);
  }
}
