import type { App, Platform } from '../app.ts';
import { keysOf, type Command, type Context } from '../commands.ts';
import { display } from '../keymap.ts';
import { injectStyle, make, phone } from './dom.ts';
import { icon, itemIcon } from './icons.ts';

export type MenuItem =
  | { command: string; arg?: unknown; label?: string; enabled?: boolean; checked?: boolean | null; path?: string[]; icon?: string; picture?: () => Node }
  | { label: string; items: MenuItem[] | (() => MenuItem[]); value?: string; disabled?: boolean; icon?: string }
  | { label: string; run: () => unknown; icon?: string; checked?: boolean | null; disabled?: boolean; keys?: string; danger?: boolean }
  | { note: string }
  | { search: { bars: string[] } }
  | { rule: true };

export type Placement = 'below' | 'beside' | 'point' | 'over';

export type MenuOptions = {
  anchor: DOMRect | { x: number; y: number };
  placement?: Placement;
  owner?: HTMLElement | null;
  keyboard?: boolean;
  focus?: boolean;
  asked?: boolean;
  label?: string;
  className?: string;
  columns?: number;
  onClose?: () => void;
};

export interface OpenMenu {
  readonly el: HTMLElement;
  close(): void;
}

type Row = { el: HTMLElement; item: Exclude<MenuItem, { rule: true } | { note: string } | { search: unknown }>; enabled: boolean; submenu: (() => MenuItem[]) | null; text: string; act?: () => void; inner?: HTMLElement };

const DOUBLE_CLICK_MS = 500;
const OWN_CLICK_MS = 300;

const CSS = `
.beeson-edit-menu { position: fixed; z-index: 90; box-sizing: border-box; min-width: 220px; max-width: 420px; max-height: calc(100vh - 16px); overflow-y: auto; padding: 5px; border: 1px solid var(--ed-menu-line); border-radius: 8px; background: var(--ed-menu); color: var(--ed-text); font: 13px/1.25 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 10px 32px rgba(0, 0, 0, 0.22), 0 1px 3px rgba(0, 0, 0, 0.12); -webkit-backdrop-filter: blur(24px) saturate(1.6); backdrop-filter: blur(24px) saturate(1.6); outline: none; user-select: none; -webkit-user-select: none; }
.beeson-edit-menu .item { display: grid; grid-template-columns: 18px 1fr auto 14px; align-items: center; column-gap: 4px; min-height: 24px; padding: 0 8px 0 4px; border-radius: 4px; cursor: default; white-space: nowrap; }
.beeson-edit-menu .item .check { display: flex; justify-content: center; }
.beeson-edit-menu .item .label { overflow: hidden; text-overflow: ellipsis; }
.beeson-edit-menu .item .label > .beeson-icon { margin: -2px 8px -2px 0; vertical-align: -1.5px; }
.beeson-edit-menu .item .keys { padding-left: 24px; color: var(--ed-muted); font-variant-numeric: tabular-nums; letter-spacing: 0.04em; }
.beeson-edit-menu .item .arrow { display: flex; justify-content: flex-end; color: var(--ed-muted); }
.beeson-edit-menu .item[aria-expanded="true"]:has(+ .inner) .arrow svg { transform: rotate(90deg); }
.beeson-edit-menu .inner { margin-left: 14px; border-left: 1px solid var(--ed-menu-line); padding-left: 4px; }
.beeson-edit-menu .item.hi { background: var(--ed-highlight); color: var(--ed-text); }
.beeson-edit-menu .item.hi .keys, .beeson-edit-menu .item.hi .arrow { color: inherit; }
.beeson-edit-menu .item.danger { color: var(--ed-error); }
.beeson-edit-menu .item[aria-disabled="true"] { color: var(--ed-faint); }
.beeson-edit-menu .item[aria-disabled="true"] .keys { color: var(--ed-faint); }
.beeson-edit-menu .twice { box-sizing: border-box; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; padding: 1px 3px; }
.beeson-edit-menu .twice > * { display: flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 0; border: 1px solid var(--ed-control-line); border-radius: 4px; background: var(--ed-control); cursor: default; white-space: nowrap; }
.beeson-edit-menu .twice > .cancel:hover { background: linear-gradient(var(--ed-hover), var(--ed-hover)), var(--ed-control); }
.beeson-edit-menu .twice > .danger { border-color: transparent; background: var(--ed-error); color: #fff; font-weight: 600; }
.beeson-edit-menu .twice > .danger:hover { background: color-mix(in srgb, var(--ed-error) 85%, var(--ed-panel)); }
.beeson-edit-menu .twice > .hi { outline: 2px solid var(--ed-focus); }
.beeson-edit-menu .rule { height: 1px; margin: 5px 8px; background: var(--ed-menu-line); }
.beeson-edit-menu .empty { padding: 3px 12px; color: var(--ed-faint); }
.beeson-edit-menu .note { max-width: 300px; padding: 3px 8px 2px 26px; color: var(--ed-faint); font-size: 12px; white-space: normal; }
.beeson-edit-menu .results .note { width: 0; min-width: 100%; max-width: none; box-sizing: border-box; }
.beeson-edit-menu .item .label .path { margin-left: 8px; color: var(--ed-muted); font-size: 12px; }
.beeson-edit-menu .item.hi .label .path { color: inherit; opacity: 0.8; }
.beeson-edit-menu .search { position: sticky; top: -5px; z-index: 1; display: flex; align-items: center; gap: 8px; margin: -5px -5px 4px; padding: 6px 6px 2px; background: linear-gradient(var(--ed-menu), var(--ed-menu)), var(--ed-panel); }
.beeson-edit-menu:has(> .search) { scroll-padding-top: 52px; }
.beeson-edit-menu .search .field { position: relative; flex: 1; display: flex; align-items: center; }
.beeson-edit-menu .search svg { position: absolute; left: 8px; color: var(--ed-muted); pointer-events: none; }
.beeson-edit-menu .search input { flex: 1; min-width: 0; height: 30px; box-sizing: border-box; padding: 0 8px 0 28px; border: 1px solid transparent; border-radius: 7px; background: var(--ed-hover); color: var(--ed-text); font: inherit; outline: none; }
.beeson-edit-menu .search input:focus { border-color: var(--ed-control-line); }
.beeson-edit-menu .search input::placeholder { color: var(--ed-muted); }
.beeson-edit-menu .search input::-webkit-search-cancel-button { display: none; }
.beeson-edit-menu .heading { padding: 4px 8px 2px; color: var(--ed-muted); font-size: 11px; font-weight: 600; }
.beeson-edit-menu.pictures { display: grid; gap: 2px; min-width: 0; padding: 6px; }
.beeson-edit-menu.pictures .item { display: grid; grid-template-columns: auto; place-items: center; min-width: 40px; height: 36px; box-sizing: border-box; padding: 0 4px; border-radius: 8px; }
.beeson-edit-menu.pictures .item[aria-checked="true"] { background: var(--ed-pressed); }
@media (hover: none) {
  .beeson-edit-menu { min-width: 260px; font-size: 15px; }
  .beeson-edit-menu .item { min-height: 42px; }
  .beeson-edit-menu .item .keys { visibility: hidden; width: 0; padding: 0; }
  .beeson-edit-menu .search input { height: 42px; padding-left: 30px; font-size: 16px; }
  .beeson-edit-menu.pictures { min-width: 0; }
  .beeson-edit-menu.pictures .item { min-width: 44px; height: 44px; }
}
`;

const layer = (): HTMLElement => {
  let el = document.querySelector<HTMLElement>('.beeson-edit-menus');
  if (!el) {
    el = make('div', 'beeson-edit-menus');
    document.body.append(el);
  }
  return el;
};

const stack: Menu[] = [];
let uid = 0;
let platform: Platform = 'other';

export function commandKeys(c: Command, on: Platform = platform): string {
  const k = keysOf(c, on)[0];
  return k ? display(k, on) : '';
}

function canRun(app: App, commands: Command[]): boolean {
  const plain = (c: Command) => !c.checked || c.checked(app) === null;
  const groups = new Set(commands.filter(plain).map((c) => c.menu?.group));
  const counted = groups.size ? commands.filter((c) => groups.has(c.menu?.group)) : commands;
  return counted.some((c) => app.commands.enabled(c.id));
}

const LIVE = new Map<string, (app: App) => MenuItem[]>();
export const liveSubmenu = (bar: string, submenu: string, items: (app: App) => MenuItem[]) => void LIVE.set(`${bar} > ${submenu}`, items);

export function menuItems(app: App, bar: string, submenu?: string): MenuItem[] {
  const live = LIVE.get(`${bar} > ${submenu}`);
  if (live) return live(app);
  const placed = app.commands.list().filter((c) => c.menu?.bar === bar && (submenu === undefined || c.menu.submenu === submenu)).sort((a, b) => a.menu!.order - b.menu!.order);
  const face = (id: string) => (bar === 'Insert' ? { icon: itemIcon(id) } : {});
  const groups = new Map<string, MenuItem[]>();
  const seen = new Set<string>();
  for (const c of placed) {
    const name = c.menu!.submenu;
    let group = c.menu!.group;
    let item: MenuItem = { command: c.id, ...face(c.id) };
    if (name !== undefined && name !== submenu) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (bar === 'Format') group = 'objects';
      const members = placed.filter((m) => m.menu!.submenu === name);
      if (members.length > 1 || LIVE.has(`${bar} > ${name}`)) item = { label: name, items: () => menuItems(app, bar, name), disabled: !canRun(app, members), ...face(`${bar} > ${name}`) };
    }
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return [...groups.values()].flatMap((items, i) => (i ? [{ rule: true as const }, ...items] : items));
}

export type MenuEntry = { command: string; label: string; path: string[] };

export function menuEntries(app: App, bars: string[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  const seen = new Set<string>();
  const walk = (items: MenuItem[], path: string[]) => {
    for (const it of items) {
      if ('command' in it && !seen.has(it.command)) {
        seen.add(it.command);
        out.push({ command: it.command, label: it.label ?? app.commands.label(it.command), path });
      } else if ('items' in it) walk(typeof it.items === 'function' ? it.items() : it.items, [...path, it.label]);
    }
  };
  for (const bar of bars) walk(menuItems(app, bar), [bar]);
  return out;
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/…/g, '').toLowerCase();

export function searchEntries(entries: MenuEntry[], query: string): MenuEntry[] {
  const q = plain(query).trim();
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (label: string) => (label.startsWith(q) ? 0 : label.split(/[\s,(]+/).some((w) => w.startsWith(words[0])) ? 1 : 2);
  return entries
    .map((e, i) => ({ e, i, label: plain(e.label) }))
    .filter((x) => words.every((w) => x.label.includes(w)))
    .sort((a, b) => rank(a.label) - rank(b.label) || a.i - b.i)
    .map((x) => x.e);
}

const CLIPBOARD = ['edit.cut', 'edit.copy', 'edit.paste'];

const SECTIONS = ['edit', 'kind', 'arrange', 'steps'] as const;
const sectionOf = (c: Command): (typeof SECTIONS)[number] =>
  c.menu?.bar === 'Edit' ? 'edit' : c.menu?.bar === 'Arrange' || c.id.startsWith('arrange.') ? 'arrange' : c.id.startsWith('steps.') ? 'steps' : 'kind';

export function contextItems(app: App, kind: Context, target: Element | null): MenuItem[] {
  const out: MenuItem[] = [];
  let last: string | null = null;
  const lead = (kind === 'text' ? [...CLIPBOARD, 'edit.pasteAndMatchStyle'] : kind === 'element' ? CLIPBOARD : kind === 'canvas' ? ['edit.paste'] : []).filter((id) => app.commands.get(id));
  for (const id of lead) out.push({ command: id, arg: { kind, target } });
  if (lead.length) last = kind === 'element' ? 'edit' : 'Edit/clipboard';
  let rest = app.commands.forContext(kind).filter((x) => !lead.includes(x.id));
  if (kind === 'element') {
    if (target?.matches('figure') && target.querySelector('img, video')) rest = rest.filter((c) => c.id !== 'selection.editText');
    const rank = (c: Command) => SECTIONS.indexOf(sectionOf(c)) + (c.id === 'selection.editText' ? 0.5 : 0);
    const home = (c: Command) => (c.menu ? `${c.menu.bar}/${c.menu.submenu ?? c.menu.group}` : c.id);
    const live = new Set(rest.filter((c) => sectionOf(c) === 'kind' && app.commands.applies(c.id)).map(home));
    rest = rest.filter((c) => sectionOf(c) !== 'kind' || live.has(home(c))).sort((a, b) => rank(a) - rank(b));
  }
  for (const c of rest) {
    const group = kind === 'element' ? sectionOf(c) : `${c.menu?.bar ?? ''}/${c.menu?.group ?? ''}`;
    if (last !== null && group !== last) out.push({ rule: true });
    last = group;
    const arranged = kind === 'element' && sectionOf(c) === 'arrange';
    const sub = kind === 'text' || arranged ? c.menu?.submenu : undefined;
    const prev = out.at(-1);
    const item: MenuItem = { command: c.id, arg: { kind, target } };
    if (sub && prev && 'items' in prev && prev.label === sub && Array.isArray(prev.items)) {
      const before = prev.items.at(-1);
      if (arranged && before && 'command' in before && app.commands.get(before.command)?.menu?.group !== c.menu?.group) prev.items.push({ rule: true });
      prev.items.push(item);
    } else out.push(sub ? { label: sub, items: [item] } : item);
  }
  for (const m of out) {
    if ('items' in m && Array.isArray(m.items)) m.disabled = !canRun(app, m.items.flatMap((i) => ('command' in i ? app.commands.get(i.command) ?? [] : [])));
  }
  if (kind === 'text' && out.length) out.push({ rule: true }, { note: browserNote(app) });
  return out;
}

function browserNote(app: App): string {
  const spelling = !!app.commands.get('edit.spelling') && app.commands.state('edit.spelling').checked;
  if (!spelling) return 'Right-click again for the menu of your browser';
  return app.platform === 'mac' ? 'Right-click again for spelling guesses and Look Up' : 'Right-click again for spelling guesses';
}

class Menu {
  readonly el = make('div', 'beeson-edit-menu');
  private rows: Row[] = [];
  private hi = -1;
  private child: Menu | null = null;
  private childTimer = 0;
  readonly parent: Menu | null;
  private readonly app: App;
  readonly options: MenuOptions;
  private readonly restore: Element | null;
  private readonly opened = performance.now();
  opening = pressing;
  private typed = '';
  anchorRow: HTMLElement | null = null;
  private typedAt = 0;
  private ids = 0;
  private cancel: Row | null = null;
  private search: { input: HTMLInputElement; results: HTMLElement; rows: Row[]; bars: string[] } | null = null;

  constructor(app: App, items: MenuItem[], options: MenuOptions, parent: Menu | null) {
    this.app = app;
    this.options = options;
    this.parent = parent;
    this.restore = document.activeElement;
    this.el.id = `beeson-edit-menu-${++uid}`;
    this.el.setAttribute('role', 'menu');
    this.el.tabIndex = -1;
    if (options.label) this.el.setAttribute('aria-label', options.label);
    if (options.className) this.el.classList.add(...options.className.split(' '));
    if (options.columns) {
      this.el.classList.add('pictures');
      this.el.style.gridTemplateColumns = `repeat(${options.columns}, auto)`;
    }
    this.build(items);
    const field = (ev: Event) => ev.target instanceof Element && !!ev.target.closest('.search input');
    this.el.addEventListener('pointerdown', (ev) => field(ev) || ev.preventDefault());
    this.el.addEventListener('mousedown', (ev) => field(ev) || ev.preventDefault());
    this.el.addEventListener('contextmenu', (ev) => ev.preventDefault());
    this.el.addEventListener('pointerleave', () => this.rest());
    layer().append(this.el);
    this.place();
    if (options.owner) options.owner.setAttribute('aria-expanded', 'true');
    if (!document.hasFocus()) window.focus();
    if (options.keyboard) {
      this.highlight(this.next(-1, 1));
      this.el.focus({ preventScroll: true });
    } else if (options.focus) this.el.focus({ preventScroll: true });
  }

  private build(given: MenuItem[], into = this.el, at = this.rows.length): void {
    const items = given.flatMap((it): MenuItem[] => ('danger' in it && it.danger ? [{ rule: true }, it] : [it]));
    const clean = items.filter((it, i) => !('rule' in it) || (i > 0 && i < items.length - 1 && !('rule' in items[i - 1])));
    if (!clean.length) {
      into.append(make('div', 'empty', 'No items'));
      return;
    }
    for (const item of clean) {
      if ('rule' in item) {
        const rule = make('div', 'rule');
        rule.setAttribute('role', 'separator');
        into.append(rule);
      } else if ('note' in item) into.append(make('div', 'note', item.note));
      else if ('search' in item) this.buildSearch(item.search.bars);
      else {
        const row = this.attach(this.row(item));
        this.rows.splice(at++, 0, row);
        into.append(row.el);
      }
    }
  }

  private attach(row: Row): Row {
    const at = () => this.rows.indexOf(row);
    row.el.addEventListener('pointermove', () => {
      if (this.hi !== at()) this.highlight(at(), true);
    });
    row.el.addEventListener('pointerleave', () => {
      if (!this.child && this.hi === at()) this.highlight(-1);
    });
    row.el.addEventListener('click', (ev) => this.activate(at(), ev.detail > 0));
    if (row.act) return row;
    row.el.addEventListener('pointerup', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button === 0 && performance.now() - this.opened > 250 && !(row.submenu && phone())) this.activate(at(), true);
    });
    return row;
  }

  private buildSearch(bars: string[]): void {
    const box = make('div', 'search');
    const field = make('span', 'field');
    const input = make('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'Search';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', 'Search the menus');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', this.el.id);
    input.setAttribute('aria-expanded', 'false');
    field.append(icon('search', 14), input);
    box.append(field);
    const results = make('div', 'results');
    results.setAttribute('role', 'group');
    results.setAttribute('aria-label', 'Menu Items');
    this.el.append(box, results);
    this.search = { input, results, rows: [], bars };
    input.addEventListener('input', () => this.find());
  }

  private find(): void {
    const s = this.search;
    if (!s) return;
    this.highlight(-1);
    this.closeChild();
    this.rows = this.rows.filter((r) => !s.rows.includes(r));
    s.results.replaceChildren();
    const found = searchEntries(menuEntries(this.app, s.bars), s.input.value);
    s.rows = found.map((e) => this.attach(this.row({ command: e.command, path: e.path })));
    if (s.input.value.trim()) {
      s.results.append(make('div', 'heading', 'Menu Items'));
      if (!s.rows.length) s.results.append(make('div', 'note', 'The search does not match any menu item'));
      for (const r of s.rows) s.results.append(r.el);
      const rule = make('div', 'rule');
      rule.setAttribute('role', 'separator');
      s.results.append(rule);
    }
    this.rows = [...s.rows, ...this.rows];
    s.input.setAttribute('aria-expanded', String(s.rows.length > 0));
    const first = s.rows.findIndex((r) => r.enabled);
    if (first >= 0) this.highlight(first);
    this.place();
  }

  private row(item: Row['item']): Row {
    const el = make('div', 'item');
    el.id = `${this.el.id}-${++this.ids}`;
    let label = '';
    let keys = '';
    let checked: boolean | null = null;
    let enabled = true;
    let why: string | undefined;
    let submenu: Row['submenu'] = null;
    if ('command' in item) {
      const c = this.app.commands.get(item.command);
      label = item.label ?? this.app.commands.label(item.command);
      enabled = item.enabled ?? (!!c && this.app.commands.enabled(item.command));
      if (c && !enabled) why = this.app.commands.state(item.command).why;
      checked = item.checked !== undefined ? item.checked : c?.checked?.(this.app) ?? null;
      keys = this.app.commands.shortcuts(item.command, item.arg)[0] ?? '';
      el.dataset.command = item.command;
    } else if ('items' in item) {
      label = item.label;
      enabled = !item.disabled;
      const items = item.items;
      submenu = typeof items === 'function' ? items : () => items;
      keys = item.value ?? '';
    } else {
      label = item.label;
      enabled = !item.disabled;
      checked = item.checked ?? null;
      keys = item.keys ?? '';
    }
    el.setAttribute('role', checked === null ? 'menuitem' : 'menuitemcheckbox');
    if (checked !== null) el.setAttribute('aria-checked', String(checked));
    if (!enabled) {
      el.setAttribute('aria-disabled', 'true');
      if (why) el.title = why;
    }
    if (submenu) el.setAttribute('aria-haspopup', 'menu');
    if (this.options.columns) {
      el.title = label;
      el.setAttribute('aria-label', label);
      el.append('picture' in item && item.picture ? item.picture() : label);
      return { el, item, enabled, submenu, text: label.toLowerCase() };
    }
    const check = make('span', 'check');
    if (checked) check.append(icon('check', 14));
    const arrow = make('span', 'arrow');
    if (submenu) arrow.append(icon('chevron-right', 12));
    const name = make('span', 'label', label);
    if ('path' in item && item.path?.length) name.append(make('span', 'path', item.path.join(' ▸ ')));
    if ('icon' in item && item.icon) name.prepend(icon(item.icon, 16));
    el.append(check, name, make('span', 'keys', keys), arrow);
    const row: Row = { el, item, enabled, submenu, text: label.toLowerCase() };
    if ('danger' in item && item.danger) {
      el.classList.add('danger');
      row.act = () => this.ask(row);
    }
    return row;
  }

  ask(row = this.rows.find((r) => r.act && r.enabled)): void {
    if (!row) return;
    const time = performance.now();
    const box = make('div', 'twice');
    box.setAttribute('role', 'group');
    box.style.height = `${row.el.getBoundingClientRect().height}px`;
    this.el.style.width = `${this.el.getBoundingClientRect().width}px`;
    const button = (className: string, label: string, press: (ev: MouseEvent) => void): Row => {
      const el = make('div', className, label);
      el.id = `${this.el.id}-${++this.ids}`;
      el.setAttribute('role', 'menuitem');
      el.addEventListener('click', press);
      box.append(el);
      return { el, item: row.item, enabled: true, submenu: null, text: label.toLowerCase() };
    };
    const back = () => {
      box.replaceWith(row.el);
      this.cancel = null;
      this.swap(cancel, 2, row);
    };
    const cancel: Row = { ...button('cancel', 'Cancel', back), act: back };
    const red = button('danger', row.el.querySelector('.label')?.textContent ?? '', (ev) => (ev.detail && ev.timeStamp - time < DOUBLE_CLICK_MS ? back() : this.activate(this.rows.indexOf(red))));
    box.addEventListener('pointermove', () => ![cancel, red].includes(this.rows[this.hi]) && this.rest());
    row.el.replaceWith(box);
    this.cancel = cancel;
    this.swap(row, 1, cancel, red);
    this.el.focus({ preventScroll: true });
  }

  private rest(): void {
    if (this.cancel) this.highlight(this.rows.indexOf(this.cancel));
  }

  private swap(from: Row, count: number, ...to: Row[]): void {
    const at = this.rows.indexOf(from);
    this.highlight(-1);
    this.rows.splice(at, count, ...to);
    this.highlight(at);
  }

  private place(): void {
    const a = this.options.anchor;
    const box = 'width' in a ? a : new DOMRect(a.x, a.y, 0, 0);
    const pad = 4;
    this.el.style.maxHeight = '';
    const w = this.el.offsetWidth;
    let h = this.el.offsetHeight;
    let x = box.left;
    let y = box.bottom;
    switch (this.options.placement ?? 'below') {
      case 'beside':
        x = box.right - 2;
        y = box.top - 6;
        if (x + w > innerWidth - pad) x = box.left - w + 2;
        break;
      case 'point':
        x = box.left;
        y = box.top;
        if (x + w > innerWidth - pad) x = Math.max(pad, x - w);
        if (y + h > innerHeight - pad) y = Math.max(pad, y - h);
        break;
      case 'over': {
        const on = this.rows.find((r) => r.el.getAttribute('aria-checked') === 'true');
        x = box.left - 22;
        y = box.top - (on ? on.el.offsetTop : 5);
        break;
      }
      default:
        x = box.left;
        y = box.bottom + 2;
        if (y + h > innerHeight - pad) {
          const under = innerHeight - pad - y;
          const over = box.top - 2 - pad;
          h = Math.min(h, Math.max(under, over));
          this.el.style.maxHeight = `${h}px`;
          if (h > under) y = box.top - h - 2;
        }
    }
    x = Math.max(pad, Math.min(x, innerWidth - w - pad));
    y = Math.max(pad, Math.min(y, innerHeight - h - pad));
    this.el.style.left = `${Math.round(x)}px`;
    this.el.style.top = `${Math.round(y)}px`;
  }

  highlight(i: number, fromPointer = false): void {
    this.rows[this.hi]?.el.classList.remove('hi');
    this.hi = i;
    const row = this.rows[i];
    window.clearTimeout(this.childTimer);
    if (!row) {
      this.el.removeAttribute('aria-activedescendant');
      this.search?.input.removeAttribute('aria-activedescendant');
      return;
    }
    row.el.classList.add('hi');
    this.el.setAttribute('aria-activedescendant', row.el.id);
    this.search?.input.setAttribute('aria-activedescendant', row.el.id);
    row.el.scrollIntoView({ block: 'nearest' });
    if (this.child && this.child.anchorRow !== row.el) this.closeChild();
    if (fromPointer && row.submenu && row.enabled && !this.child && !phone()) this.childTimer = window.setTimeout(() => this.openChild(false), 120);
  }

  private openChild(keyboard: boolean): void {
    const row = this.rows[this.hi];
    if (!row?.submenu || !row.enabled) return;
    if (phone()) return this.unfold(row);
    if (this.child) this.closeChild();
    const child = new Menu(this.app, row.submenu(), { anchor: row.el.getBoundingClientRect(), placement: 'beside', label: row.text }, this);
    child.anchorRow = row.el;
    row.el.setAttribute('aria-expanded', 'true');
    this.child = child;
    stack.push(child);
    if (keyboard) child.highlight(child.next(-1, 1));
  }

  private unfold(row: Row): void {
    const open = !row.inner;
    for (const other of this.rows.filter((r) => r.inner && (r === row || !r.inner.contains(row.el)))) {
      const inner = other.inner!;
      this.rows = this.rows.filter((r) => !inner.contains(r.el));
      inner.remove();
      delete other.inner;
      other.el.setAttribute('aria-expanded', 'false');
    }
    if (open) {
      const inner = make('div', 'inner');
      inner.setAttribute('role', 'group');
      row.el.after(inner);
      row.el.setAttribute('aria-expanded', 'true');
      row.inner = inner;
      this.build(row.submenu!(), inner, this.rows.indexOf(row) + 1);
    }
    this.hi = this.rows.indexOf(row);
    this.el.style.maxHeight = `${innerHeight - this.el.getBoundingClientRect().top - 8}px`;
    row.inner?.scrollIntoView({ block: 'nearest' });
    row.el.scrollIntoView({ block: 'nearest' });
  }

  closeChild(): void {
    if (!this.child) return;
    this.child.anchorRow?.removeAttribute('aria-expanded');
    this.child.destroy();
    this.child = null;
  }

  destroy(): void {
    this.closeChild();
    window.clearTimeout(this.childTimer);
    this.el.remove();
    const at = stack.indexOf(this);
    if (at >= 0) stack.splice(at, 1);
    if (!this.parent) {
      this.options.owner?.setAttribute('aria-expanded', 'false');
      this.options.onClose?.();
    }
  }

  closeAll(): void {
    const root = this.root();
    root.destroy();
    const back = root.options.keyboard && root.options.owner ? root.options.owner : root.restore;
    if (back instanceof HTMLElement && back.isConnected && document.activeElement !== back && (root.options.keyboard || document.activeElement === root.el || !document.activeElement || document.activeElement === document.body)) back.focus({ preventScroll: true });
  }

  root(): Menu {
    let m: Menu = this;
    while (m.parent) m = m.parent;
    return m;
  }

  private activate(i: number, pointer = false): void {
    const row = this.rows[i];
    if (!row || !row.enabled || !stack.includes(this)) return;
    if (row.submenu) {
      this.highlight(i);
      if (!pointer || phone() || this.child?.anchorRow !== row.el) this.openChild(!pointer);
      return;
    }
    if (row.act) return row.act();
    const app = this.app;
    app.menuItem = row.el.getBoundingClientRect();
    setTimeout(() => (app.menuItem = null), 0);
    this.closeAll();
    const item = row.item;
    const fail = (e: unknown) => this.app.fail(e);
    if ('command' in item) void this.app.commands.run(item.command, item.arg).catch(fail);
    else if ('run' in item) Promise.resolve().then(item.run).catch(fail);
  }

  next(from: number, step: 1 | -1): number {
    const n = this.rows.length;
    for (let k = 1; k <= n; k++) {
      const i = (((from + step * k) % n) + n) % n;
      if (this.rows[i].enabled) return i;
    }
    return -1;
  }

  private across(step: number): number {
    for (let i = this.hi + step; i >= 0 && i < this.rows.length; i += step) if (this.rows[i].enabled) return i;
    return this.hi;
  }

  key(ev: KeyboardEvent): boolean | 'field' {
    const row = this.rows[this.hi];
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.options.columns!, ArrowDown: this.options.columns! } as Record<string, number>)[ev.key];
    if (this.options.columns && step) {
      this.highlight(this.hi < 0 ? this.next(-1, 1) : this.across(step));
      return true;
    }
    if (this.search && document.activeElement === this.search.input) {
      const empty = !this.search.input.value;
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        if (!empty) return 'field';
      } else if (ev.key === 'Home' || ev.key === 'End' || ev.key === ' ') return 'field';
      else if (ev.key.length === 1 || ['Backspace', 'Delete'].includes(ev.key)) return 'field';
    }
    switch (ev.key) {
      case 'ArrowDown':
        this.highlight(this.next(this.hi, 1));
        return true;
      case 'ArrowUp':
        this.highlight(this.next(this.hi < 0 ? 0 : this.hi, -1));
        return true;
      case 'Home':
        this.highlight(this.next(-1, 1));
        return true;
      case 'End':
        this.highlight(this.next(0, -1));
        return true;
      case 'ArrowRight':
        if (this.cancel) this.highlight(this.next(this.hi, 1));
        else if (row?.submenu && row.enabled) this.openChild(true);
        return true;
      case 'ArrowLeft':
        if (this.cancel) this.highlight(this.next(this.hi, -1));
        else if (this.parent) {
          this.parent.closeChild();
          this.parent.el.focus({ preventScroll: true });
        }
        return true;
      case 'Enter':
      case ' ':
        if (this.hi >= 0) this.activate(this.hi);
        else if (ev.key === 'Enter') this.closeAll();
        return true;
      case 'Escape':
        if (this.cancel) this.cancel.act!();
        else if (this.parent) this.parent.closeChild();
        else this.closeAll();
        return true;
      case 'Tab':
        this.closeAll();
        return true;
      default:
        if (ev.key.length === 1 && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
          if (this.search) {
            this.search.input.focus({ preventScroll: true });
            return 'field';
          }
          const now = performance.now();
          this.typed = now - this.typedAt < 700 ? this.typed + ev.key.toLowerCase() : ev.key.toLowerCase();
          this.typedAt = now;
          const start = this.typed.length > 1 ? Math.max(this.hi, 0) : this.hi + 1;
          const n = this.rows.length;
          for (let k = 0; k < n; k++) {
            const i = (start + k) % n;
            if (this.rows[i].enabled && this.rows[i].text.startsWith(this.typed)) {
              this.highlight(i);
              break;
            }
          }
          return true;
        }
        if (ev.metaKey || ev.ctrlKey) {
          this.closeAll();
          return false;
        }
        return true;
    }
  }
}

export function openMenu(app: App, items: MenuItem[], options: MenuOptions): OpenMenu {
  closeMenus();
  const menu = new Menu(app, items, options, null);
  stack.push(menu);
  if (options.asked) menu.ask();
  return { el: menu.el, close: () => (stack.includes(menu) ? menu.closeAll() : undefined) };
}

export function closeMenus(): void {
  stack[0]?.closeAll();
}

export const menuOpen = (): boolean => stack.length > 0;

let menuKey = false;
let pressing = false;
let released = 0;
let textMenu = false;

export function openContextMenu(app: App, kind: Context, target: Element | null, at: { x: number; y: number }, more: MenuItem[] = []): OpenMenu | null {
  const items = contextItems(app, kind, target);
  if (!items.length) return null;
  if (more.length) {
    const last = items.at(-1);
    const note = last && 'note' in last ? items.splice(-2) : [];
    items.push({ rule: true }, ...more, ...note);
  }
  const keyboard = menuKey;
  menuKey = false;
  return openMenu(app, items, { anchor: at, placement: 'point', label: `${kind} menu`, className: `context ${kind}`, keyboard, focus: true });
}

export function install(app: App): void {
  injectStyle('menu', CSS);
  platform = app.platform;
  app.commands.intercept((ev) => {
    menuKey = ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey);
    return false;
  });
  app.commands.intercept((ev) => {
    if (!stack.length) return false;
    const handled = stack[stack.length - 1].key(ev);
    if (handled === true) ev.preventDefault();
    return !!handled;
  });
  window.addEventListener('pointerdown', (ev) => {
    pressing = ev.button === 0;
    for (const menu of stack) menu.opening = false;
    menuKey = false;
    const kinds = stack[0]?.options.className?.split(' ') ?? [];
    textMenu = kinds.includes('context') && (kinds.includes('text') || kinds.includes('cell'));
  }, true);
  window.addEventListener('contextmenu', (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    const again = textMenu && !!t?.closest('[contenteditable="true"]');
    textMenu = false;
    if (!t || t.closest('.beeson-edit-menu') || !(again || ev.altKey)) return;
    closeMenus();
    ev.stopImmediatePropagation();
  }, true);
  window.addEventListener('pointerdown', (ev) => {
    if (!stack.length) return;
    const t = ev.target instanceof Node ? ev.target : null;
    if (t && stack.some((m) => m.el.contains(t))) {
      ev.stopPropagation();
      return;
    }
    const owner = stack[0].options.owner;
    if (owner && t && owner.contains(t)) return;
    closeMenus();
  }, true);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, (ev) => {
    pressing = false;
    released = type === 'pointerup' ? ev.timeStamp : 0;
  }, true);
  window.addEventListener('click', (ev) => {
    const t = ev.target instanceof Node ? ev.target : null;
    const under = ev.detail > 0 && ev.timeStamp - released < OWN_CLICK_MS && stack.some((m) => m.opening && m.el.contains(t));
    for (const menu of stack) menu.opening = false;
    if (under) ev.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', () => closeMenus());
  window.addEventListener('resize', () => closeMenus());
}
