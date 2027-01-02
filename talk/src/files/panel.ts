import { placeable } from '../layout.mjs';
import { glyph } from './glyphs.ts';
import { contentOf, droppedOf, type Dropped } from './dropped.ts';
import { dropped, droppedFolder, iconOf, made, moved, renamed, treeOf, type Outcome, type TreeNode } from './tree.ts';

export type Point = { x: number; y: number };
export type MenuEntry = { label: string; onSelect: () => void; danger?: boolean } | null;
export type Listing = { files: { path: string; size: number }[]; folders: string[] };
export type Shown = Listing & { canEdit: boolean; canInsert: boolean; sheet: boolean; warning?: string };

type DroppedItem = { name: string; files: { file: File; path: string }[]; empty: string[] };

export type FilesHost = {
  framed: boolean;
  write(path: string, body: Blob, fresh: boolean): Promise<unknown>;
  makeFolder(path: string): Promise<unknown>;
  rename(path: string, to: string, folder: boolean): Promise<unknown>;
  remove(path: string, folder: boolean): Promise<unknown>;
  changed(): Promise<unknown>;
  save(path: string, folder: boolean): Promise<unknown> | void;
  open(path: string): void;
  close(): void;
  insert(path: string, at: Point | null): Promise<unknown>;
  hint(path: string, at: Point | null): void;
  menu(anchor: HTMLElement, items: MenuEntry[], label: string, asked?: boolean): void;
  ask(question: string, act: string): Promise<boolean>;
};

export type FilesPanel = { el: HTMLElement; update(shown: Partial<Shown>): void; destroy(): void };

type Draft = { folder: string; kind: 'file' | 'folder' } | { node: TreeNode; kind: 'rename' };
type Item = { el: HTMLElement; row: HTMLElement; twist: HTMLElement; icon: SVGSVGElement; name: HTMLElement; more: HTMLButtonElement; node: TreeNode };
type Press = { node: TreeNode; id: number; x: number; y: number; top: number; touch: boolean; timer: number; on: boolean; scrolled: boolean };

const DRAG_START = 4;
const HOLD_MS = 450;
const NOTE_MS = 4000;
const DOUBLE_CLICK_MS = 500;
const FAILED = 'That did not work';
const KEYS = 'ArrowDown ArrowUp Home End ArrowRight ArrowLeft Enter Escape F2 Delete Backspace';
const TINTS = ['blue', 'green', 'lavender', 'orange', 'pink', 'purple', 'red', 'slate', 'teal', 'yellow'];

export const CSS = `
.beeson-file-tree { --tint-blue: #1f6fe0; --tint-green: #1f7a45; --tint-lavender: #5057d6; --tint-orange: #c4520f; --tint-pink: #c2307c; --tint-purple: #7a3bd0; --tint-red: #c62828; --tint-slate: #5b6a86; --tint-teal: #0f7c84; --tint-yellow: #946200; position: fixed; display: flex; flex-direction: column; background: var(--ed-panel); color: var(--ed-text); font: 12px/1.35 var(--ed-font); text-align: left; }
@media (prefers-color-scheme: dark) { .beeson-file-tree { --tint-blue: #8cb6f8; --tint-green: #8fd9a3; --tint-lavender: #aab2fb; --tint-orange: #f5ab82; --tint-pink: #f2a0cc; --tint-purple: #c3a6f5; --tint-red: #f38b96; --tint-slate: #a9b6cf; --tint-teal: #86d8cf; --tint-yellow: #f0cf7a; } }
.beeson-file-tree[hidden] { display: none; }
.beeson-file-tree, .beeson-file-tree * { box-sizing: border-box; }
.beeson-file-tree .frame-cover { position: fixed; inset: 0; z-index: -1; }
.beeson-file-tree.sheet { inset: 0; padding-bottom: env(safe-area-inset-bottom); }
.beeson-file-tree header { display: flex; flex: none; align-items: center; height: 44px; padding: 0 6px 0 14px; border-bottom: 1px solid var(--ed-line); font-size: 15px; }
.beeson-file-tree header strong { flex: 1; font-weight: bold; }
.beeson-file-tree .tools { display: flex; flex: none; gap: 2px; padding: 4px 6px; }
.beeson-file-tree button.icon { display: grid; place-items: center; flex: none; width: 26px; height: 24px; margin: 0; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--ed-muted); font: inherit; cursor: default; }
.beeson-file-tree.sheet button.icon { width: 36px; height: 36px; }
.beeson-file-tree button.icon:hover { background: var(--ed-hover); color: var(--ed-text); }
.beeson-file-tree :is(button.icon, .row):focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-file-tree .rows { flex: 1; min-height: 0; overflow: auto; padding: 2px 6px 12px; border-radius: 6px; overscroll-behavior: contain; }
.beeson-file-tree .rows.over { box-shadow: inset 0 0 0 2px var(--ed-select); }
.beeson-file-tree .row { display: flex; align-items: center; gap: 4px; height: 26px; padding-right: 2px; border-radius: 5px; color: var(--ed-text); white-space: nowrap; cursor: default; touch-action: none; -webkit-user-select: none; user-select: none; }
.beeson-file-tree.sheet .row { height: 40px; font-size: 15px; }
.beeson-file-tree .row > svg { flex: none; color: var(--ed-muted); }
.beeson-file-tree .row .base { stroke: var(--ed-muted); }
${TINTS.map((tint) => `.beeson-file-tree .row .tint-${tint} { color: var(--tint-${tint}); }`).join('\n')}
.beeson-file-tree .row:hover { background: var(--ed-hover); }
.beeson-file-tree .row[aria-selected="true"] { background: var(--ed-highlight); }
.beeson-file-tree .row.over { background: color-mix(in srgb, var(--ed-select) 22%, transparent); box-shadow: inset 0 0 0 1px var(--ed-select); }
.beeson-file-tree .row.dragged { opacity: 0.45; }
.beeson-file-tree .twist { display: grid; place-items: center; flex: none; width: 14px; color: var(--ed-muted); }
.beeson-file-tree .row[aria-expanded="true"] .twist svg { transform: rotate(90deg); }
.beeson-file-tree .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.beeson-file-tree .row .more { visibility: hidden; font-size: 16px; line-height: 1; }
.beeson-file-tree :is(.row:hover, .row[aria-selected="true"], .row:focus-within) .more { visibility: visible; }
@media (any-pointer: coarse) { .beeson-file-tree .row .more { visibility: visible; } }
.beeson-file-tree .name-field { display: block; height: 26px; padding: 0 6px; border: 1px solid var(--ed-focus); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); font: inherit; }
.beeson-file-tree .name-field:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
.beeson-file-tree.sheet .name-field { height: 40px; font-size: 16px; }
.beeson-file-tree .note { position: absolute; right: 8px; bottom: 8px; left: 8px; margin: 0; padding: 8px 10px; border-radius: 7px; background: var(--ed-ink); color: var(--ed-on-ink); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25); overflow-wrap: anywhere; }
.beeson-file-tree .note.error { background: var(--ed-error); }
.beeson-file-tree .warning { flex: none; margin: 0; padding: 6px 10px; border-top: 1px solid var(--ed-line); color: var(--ed-muted); }
`;

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const holder = (node: TreeNode) => (node.folder ? node.path : parentOf(node.path));
const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : FAILED);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function iconButton(name: string, label: string, run: () => void): HTMLButtonElement {
  const b = make('button', 'icon');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(glyph(name));
  b.addEventListener('click', run);
  return b;
}

const attr = (el: Element, name: string, value: string | null) => {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
};

export function filesPanel(host: FilesHost, open: Set<string>): FilesPanel {
  if (!document.getElementById('beeson-file-tree')) {
    const style = make('style');
    style.id = 'beeson-file-tree';
    style.textContent = CSS;
    document.head.append(style);
  }
  let shown: Shown = { files: [], folders: [], canEdit: false, canInsert: false, sheet: false };
  let tree: TreeNode[] = [];
  let known = new Set<string>();
  let rows: { node: TreeNode; depth: number }[] = [];
  let selected: string | null = null;
  let draft: Draft | null = null;
  let press: Press | null = null;
  let over: string | null = null;
  let pressed = false;
  let noteTimer = 0;
  let said = 0;
  const items = new Map<string, Item>();

  const el = make('aside', 'beeson-file-tree');
  el.setAttribute('aria-label', 'File Tree');
  el.dataset.ownKeys = KEYS;
  const cover = make('div', 'frame-cover');
  const header = make('header');
  header.append(make('strong', '', 'File Tree'), iconButton('close', 'Close', () => host.close()));
  const picker = make('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  const tools = make('div', 'tools');
  tools.append(iconButton('newFile', 'New file', () => startDraft('file')), iconButton('newFolder', 'New folder', () => startDraft('folder')), iconButton('upload', 'Upload', () => picker.click()), picker);
  const list = make('div', 'rows');
  list.setAttribute('role', 'tree');
  list.setAttribute('aria-label', 'File Tree');
  const warning = make('p', 'warning');
  const note = make('p', 'note');
  el.append(list);

  const say = (text: string | null, error = false) => {
    clearTimeout(noteTimer);
    said++;
    if (text === null) return note.remove();
    note.className = error ? 'note error' : 'note';
    note.setAttribute('role', error ? 'alert' : 'status');
    note.textContent = text;
    el.append(note);
    if (!error) noteTimer = window.setTimeout(() => note.remove(), NOTE_MS);
  };

  const rowAt = (path: string | null) => (path === null ? null : (items.get(path)?.row ?? null));
  const expand = (path: string, on = true) => {
    if (on) for (let p = path; p; p = parentOf(p)) open.add(p);
    else open.delete(path);
  };
  const select = (path: string) => {
    selected = path;
    render();
  };

  const newItem = (node: TreeNode): Item => {
    const item: Item = { el: make('div', 'item'), row: make('div', 'row'), twist: make('span', 'twist'), icon: glyph(iconOf(node.path, node.folder)), name: make('span', 'name', node.name), more: make('button', 'icon more', '⋯'), node };
    item.row.setAttribute('role', 'treeitem');
    item.row.dataset.path = node.path;
    item.row.dataset.folder = node.folder ? '1' : '0';
    if (node.folder) item.twist.append(glyph('chevron'));
    else item.twist.classList.add('none');
    item.more.type = 'button';
    item.more.setAttribute('aria-label', `More for ${node.name}`);
    item.row.append(item.twist, item.icon, item.name, item.more);
    item.el.append(item.row);
    return item;
  };

  let field: { draft: Draft; el: HTMLInputElement; box: HTMLElement } | null = null;
  const fieldFor = (d: Draft): HTMLElement => {
    if (field?.draft === d) return field.box;
    const input = make('input', 'name-field');
    input.value = d.kind === 'rename' ? d.node.name : '';
    input.setAttribute('aria-label', 'Name');
    input.addEventListener('keydown', (ev) => {
      if (ev.isComposing || (ev.key !== 'Enter' && ev.key !== 'Escape')) return;
      ev.preventDefault();
      ev.stopPropagation();
      commit(d, ev.key === 'Enter' ? input.value : null, true);
    });
    input.addEventListener('blur', () => commit(d, input.value));
    let box: HTMLElement = input;
    if (d.kind !== 'rename') {
      box = make('div', 'draft-row');
      box.append(input);
    }
    field = { draft: d, el: input, box };
    return box;
  };

  const place = (parent: Element, wanted: Element[]) => {
    const keep = new Set(wanted);
    for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
    wanted.forEach((child, i) => {
      if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null);
    });
  };

  const render = () => {
    rows = [];
    const wanted: Element[] = [];
    const live = new Set<string>();
    const draftIn = (folder: string, depth: number) => {
      if (!draft || draft.kind === 'rename' || draft.folder !== folder) return null;
      const box = fieldFor(draft);
      indent(field!.el, depth);
      return box;
    };
    const indent = (input: HTMLElement, depth: number) => {
      input.style.marginLeft = `${depth * 14 + 22}px`;
      input.style.width = `calc(100% - ${depth * 14 + 26}px)`;
    };
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const node of nodes) {
        const at = rows.push({ node, depth }) - 1;
        live.add(node.path);
        let item = items.get(node.path);
        if (!item || item.node.folder !== node.folder) items.set(node.path, (item = newItem(node)));
        item.node = node;
        const unfolded = node.folder && open.has(node.path);
        const { row } = item;
        row.style.paddingLeft = `${depth * 14 + 4}px`;
        attr(row, 'aria-level', String(depth + 1));
        attr(row, 'aria-expanded', node.folder ? String(unfolded) : null);
        attr(row, 'aria-selected', String(selected === node.path));
        attr(row, 'title', node.folder ? null : `${node.path}, ${Math.max(1, Math.round(node.size / 1024))} KB`);
        row.dataset.at = String(at);
        const inside: Element[] = [row];
        if (draft?.kind === 'rename' && draft.node.path === node.path) {
          inside[0] = fieldFor(draft);
          indent(inside[0] as HTMLElement, depth);
        }
        const below = unfolded ? draftIn(node.path, depth + 1) : null;
        if (below) inside.push(below);
        place(item.el, inside);
        wanted.push(item.el);
        if (unfolded) walk(node.children, depth + 1);
      }
    };
    const top = draftIn('', 0);
    if (top) wanted.push(top);
    walk(tree, 0);
    place(list, wanted);
    for (const path of [...items.keys()]) if (!live.has(path)) items.delete(path);
    const stop = selected !== null && live.has(selected) ? selected : (rows[0]?.node.path ?? null);
    for (const [path, { row }] of items) row.tabIndex = path === stop ? 0 : -1;
    if (draft && field && field.draft === draft && document.activeElement !== field.el) {
      field.el.focus();
      const dot = field.el.value.lastIndexOf('.');
      field.el.setSelectionRange(0, dot > 0 ? dot : field.el.value.length);
    }
    if (!draft) field = null;
    if (press && !live.has(press.node.path)) cancel();
    else mark();
  };

  let marked: Element[] = [];
  const mark = () => {
    for (const m of marked) m.classList.remove('over', 'dragged');
    marked = [];
    const add = (target: Element | null, name: string) => {
      if (!target) return;
      target.classList.add(name);
      marked.push(target);
    };
    if (over === '') add(list, 'over');
    else if (over !== null) add(rowAt(over), 'over');
    if (press?.on) add(rowAt(press.node.path), 'dragged');
    const covered = host.framed && !!press?.on && !shown.sheet && onSlide(press.node);
    if (covered && !cover.isConnected) el.prepend(cover);
    else if (!covered) cover.remove();
  };

  const act = async (work: () => Promise<string | null>, after?: () => void) => {
    const before = said;
    try {
      const text = await work();
      await host.changed();
      render();
      after?.();
      const error = note.isConnected && note.classList.contains('error');
      if (error ? said === before : text) say(text);
    } catch (e) {
      say(messageOf(e), true);
    }
  };
  const refused = (o: Outcome): o is { error: string } => {
    if (o.error !== undefined) say(o.error, true);
    return o.error !== undefined;
  };
  const taken = (path: string) => {
    if (known.has(path)) say(`${path} exists`, true);
    return known.has(path);
  };
  const focusRow = (path: string | null) => {
    const at = document.activeElement;
    if (at === document.body || at === null || (!draft && list.contains(at))) (rowAt(path) ?? list.querySelector<HTMLElement>('[tabindex="0"]'))?.focus({ preventScroll: true });
  };

  const move = (node: TreeNode, folder: string) => {
    const o = moved(node.path, folder, node.folder);
    if (refused(o) || o.path === node.path || taken(o.path)) return;
    void act(async () => {
      await host.rename(node.path, o.path, node.folder);
      expand(folder);
      selected = o.path;
      return null;
    });
  };

  const commit = (d: Draft, name: string | null, byKey = false) => {
    if (draft !== d) return;
    draft = null;
    render();
    const back = () => {
      if (byKey) focusRow(selected);
    };
    back();
    if (name === null || (d.kind === 'rename' && name.trim() === d.node.name)) return;
    const o = d.kind === 'rename' ? renamed(d.node.path, name, d.node.folder) : made(d.folder, name, d.kind === 'folder');
    if (refused(o) || taken(o.path)) return;
    void act(async () => {
      if (d.kind === 'rename') await host.rename(d.node.path, o.path, d.node.folder);
      else {
        await (d.kind === 'folder' ? host.makeFolder(o.path) : host.write(o.path, new Blob([]), true));
        expand(parentOf(o.path));
      }
      selected = o.path;
      return null;
    }, back);
  };

  const remove = (node: TreeNode) => {
    const at = rows.findIndex((r) => r.node.path === node.path);
    void act(
      async () => {
        await host.remove(node.path, node.folder);
        return `Deleted ${node.path}`;
      },
      () => focusRow(rows[Math.min(at, rows.length - 1)]?.node.path ?? null),
    );
  };

  const replaces = async (name: string): Promise<boolean> => {
    const since = performance.now();
    const yes = await host.ask(`Replace "${name}"?`, 'Replace');
    return yes && performance.now() - since < DOUBLE_CLICK_MS ? replaces(name) : yes;
  };

  const itemsOf = async (from: Dropped, target: string | null) => {
    const problems = new Set<string>();
    const pathOf = (o: Outcome): string | null => {
      if (o.error !== undefined) problems.add(o.error);
      return o.path ?? null;
    };
    const placed = (files: File[], into: string | null) =>
      files.flatMap((file) => {
        const path = pathOf(dropped(file.name, into));
        return path === null ? [] : [{ file, path }];
      });
    const walk = async (folder: FileSystemDirectoryEntry, into: string | null, item: DroppedItem): Promise<DroppedItem> => {
      const path = pathOf(droppedFolder(folder.name, into));
      if (path === null) return item;
      const { files, folders } = await contentOf(folder);
      if (!files.length && !folders.length) item.empty.push(path);
      item.files.push(...placed(files, path));
      for (const inner of folders) await walk(inner, path, item);
      return item;
    };
    const items: DroppedItem[] = [];
    for (const folder of from.folders) items.push(await walk(folder, target, { name: folder.name, files: [], empty: [] }));
    items.push(...placed(from.files, target).map((one) => ({ name: one.file.name, files: [one], empty: [] })));
    return { items, problems: [...problems] };
  };

  const upload = async (from: Dropped, folder: string | null) => {
    if (!shown.canEdit || !(from.files.length || from.folders.length)) return;
    const { items, problems } = await itemsOf(from, folder);
    const sent = new Map<string, { file: File; fresh: boolean }>();
    const empty: string[] = [];
    for (const item of items) {
      const there = new Set(shown.files.map((f) => f.path));
      if (item.files.some(({ path }) => there.has(path) || sent.has(path)) && !(await replaces(item.name))) continue;
      for (const { file, path } of item.files) sent.set(path, { file, fresh: !there.has(path) });
      empty.push(...item.empty.filter((path) => !known.has(path)));
    }
    if (!sent.size && !empty.length) {
      if (problems.length) say(problems.join('. '), true);
      return;
    }
    const what = sent.size > 1 ? `${sent.size} files` : [...sent.keys(), ...empty][0];
    say(`Uploading ${what}…`);
    void act(async () => {
      const waiting = empty.map((path) => ({ path, send: () => host.makeFolder(path) }));
      for (const [path, { file, fresh }] of sent) waiting.push({ path, send: () => host.write(path, file, fresh) });
      const errors: unknown[] = [];
      const worker = async () => {
        while (waiting.length && !errors.length) {
          const { path, send } = waiting.shift()!;
          try {
            await send();
            expand(folder ?? parentOf(path));
          } catch (e) {
            errors.push(e);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, waiting.length) }, worker));
      const failed = [...problems, ...errors.slice(0, 1).map(messageOf)];
      if (!failed.length) return `Uploaded ${what}`;
      say(failed.join('. '), true);
      return null;
    });
  };

  const target = () => {
    const node = rows.find((r) => r.node.path === selected)?.node;
    return node ? holder(node) : '';
  };
  const draftIn = (folder: string, kind: 'file' | 'folder') => {
    if (folder) expand(folder);
    draft = { folder, kind };
    render();
  };
  const startDraft = (kind: 'file' | 'folder') => draftIn(target(), kind);
  const startRename = (node: TreeNode) => {
    draft = { node, kind: 'rename' };
    render();
  };

  const save = (node: TreeNode) => {
    const saving = host.save(node.path, node.folder);
    if (!saving) return;
    const what = node.folder ? `${node.name}.zip` : node.name;
    say(`Downloading ${what}…`);
    saving.then(
      () => say(`Downloaded ${what}`),
      (e: unknown) => say(messageOf(e), true),
    );
  };

  const insert = (node: TreeNode, at: Point | null) => {
    select(node.path);
    host.insert(node.path, at).catch((e: unknown) => say(messageOf(e), true));
  };
  const onSlide = (node: TreeNode) => shown.canInsert && !node.folder && !!placeable(node.path);
  const slideDrag = (p: Press) => !shown.sheet && !p.touch && onSlide(p.node);
  const movable = (node: TreeNode) => shown.canEdit && !node.fixed;
  const offTree = (x: number, y: number) => {
    const r = el.getBoundingClientRect();
    return x < r.left || x >= r.right || y < r.top || y >= r.bottom;
  };

  const menuItems = (node: TreeNode): MenuEntry[] => {
    const out: MenuEntry[] = [];
    if (shown.canEdit && node.folder) out.push({ label: 'New file', onSelect: () => draftIn(node.path, 'file') }, { label: 'New folder', onSelect: () => draftIn(node.path, 'folder') }, null);
    if (onSlide(node)) out.push({ label: 'Insert on Slide', onSelect: () => insert(node, null) }, null);
    out.push({ label: node.folder ? 'Download as zip' : 'Download', onSelect: () => save(node) });
    if (movable(node)) out.push(null, { label: 'Rename', onSelect: () => startRename(node) }, { label: 'Delete', onSelect: () => remove(node), danger: true });
    return out;
  };

  const activate = (node: TreeNode) => {
    if (node.folder) expand(node.path, !open.has(node.path));
    select(node.path);
    if (!node.folder) host.open(node.path);
  };

  const dropAt = (x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-path]');
    return row && list.contains(row) ? (row.dataset.folder === '1' ? row.dataset.path! : parentOf(row.dataset.path!)) : null;
  };

  const nodeOf = (target: EventTarget | null) => {
    const row = (target as Element | null)?.closest?.<HTMLElement>('.row');
    return row ? (items.get(row.dataset.path!)?.node ?? null) : null;
  };

  const down = (ev: PointerEvent) => {
    pressed = true;
    const node = nodeOf(ev.target);
    if (!node || ev.button !== 0 || (ev.target as Element).closest('button, input')) return;
    const touch = ev.pointerType === 'touch';
    const p: Press = { node, id: ev.pointerId, x: ev.clientX, y: ev.clientY, top: list.scrollTop, touch, timer: 0, on: false, scrolled: false };
    if (touch && movable(node))
      p.timer = window.setTimeout(() => {
        p.on = true;
        mark();
      }, HOLD_MS);
    if (press) clearTimeout(press.timer);
    press = p;
    rowAt(node.path)?.setPointerCapture(ev.pointerId);
  };
  const moveTo = (ev: PointerEvent) => {
    const p = press;
    if (!p || p.id !== ev.pointerId) return;
    if (!p.on) {
      const dy = ev.clientY - p.y;
      if (Math.hypot(ev.clientX - p.x, dy) < DRAG_START) return;
      if (p.touch) {
        clearTimeout(p.timer);
        p.scrolled = true;
        list.scrollTop = p.top - dy;
        return;
      }
      if (!movable(p.node) && !slideDrag(p)) return;
      p.on = true;
    }
    over = movable(p.node) ? dropAt(ev.clientX, ev.clientY) : null;
    mark();
    if (slideDrag(p)) host.hint(p.node.path, offTree(ev.clientX, ev.clientY) ? { x: ev.clientX, y: ev.clientY } : null);
  };
  const letGo = (p: Press) => {
    clearTimeout(p.timer);
    press = null;
    over = null;
    mark();
    if (p.on && slideDrag(p)) host.hint(p.node.path, null);
  };
  const up = (ev: PointerEvent) => {
    const p = press;
    if (!p || p.id !== ev.pointerId) return;
    const at = { x: ev.clientX, y: ev.clientY };
    const folder = p.on && movable(p.node) ? dropAt(at.x, at.y) : null;
    if (p.on || p.scrolled) pressed = false;
    letGo(p);
    if (p.on && slideDrag(p) && offTree(at.x, at.y)) insert(p.node, at);
    else if (folder !== null) move(p.node, folder);
  };
  const cancel = () => {
    pressed = false;
    if (press) letGo(press);
  };
  list.addEventListener('pointerdown', down);
  for (const from of [list, cover]) {
    from.addEventListener('pointermove', moveTo);
    from.addEventListener('pointerup', up);
    from.addEventListener('pointercancel', cancel);
  }

  list.addEventListener('click', (ev) => {
    const node = nodeOf(ev.target);
    const own = pressed || !ev.detail;
    pressed = false;
    if (!node || !own) return;
    const more = (ev.target as Element).closest<HTMLElement>('.more');
    if (more) {
      select(node.path);
      host.menu(more, menuItems(node), node.name);
    } else activate(node);
  });

  list.addEventListener('keydown', (ev) => {
    const row = ev.target as HTMLElement;
    const node = row.classList.contains('row') ? nodeOf(row) : null;
    if (!node || ev.isComposing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const at = Number(row.dataset.at);
    const go = (i: number) => {
      const to = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!to) return;
      select(to.node.path);
      rowAt(to.node.path)?.focus();
    };
    const fold = (on: boolean) => {
      expand(node.path, on);
      render();
    };
    const handled: Record<string, () => void> = {
      ArrowDown: () => go(at + 1),
      ArrowUp: () => go(at - 1),
      Home: () => go(0),
      End: () => go(rows.length - 1),
      ArrowRight: () => node.folder && fold(true),
      ArrowLeft: () => (node.folder && open.has(node.path) ? fold(false) : go(rows.findIndex((r) => r.node.path === parentOf(node.path)))),
      Enter: () => activate(node),
      F2: () => movable(node) && startRename(node),
      Delete: () => movable(node) && host.menu(row.querySelector<HTMLElement>('.more')!, menuItems(node), node.name, true),
    };
    if (!Object.hasOwn(handled, ev.key)) return;
    ev.preventDefault();
    handled[ev.key]();
  });

  const fromDesktop = (ev: DragEvent) => !!ev.dataTransfer?.types.includes('Files');
  el.addEventListener('dragover', (ev) => {
    if (!fromDesktop(ev)) return;
    ev.preventDefault();
    ev.dataTransfer!.dropEffect = shown.canEdit ? 'copy' : 'none';
    if (!shown.canEdit) return;
    over = dropAt(ev.clientX, ev.clientY) ?? '';
    mark();
  });
  el.addEventListener('dragleave', () => {
    over = null;
    mark();
  });
  el.addEventListener('drop', (ev) => {
    if (!fromDesktop(ev)) return;
    ev.preventDefault();
    const folder = dropAt(ev.clientX, ev.clientY);
    over = null;
    mark();
    void upload(droppedOf(ev.dataTransfer!), folder || null).catch((e: unknown) => say(messageOf(e), true));
  });
  picker.addEventListener('change', () => {
    const chosen = [...(picker.files ?? [])];
    picker.value = '';
    void upload({ files: chosen, folders: [] }, target() || null);
  });
  note.addEventListener('click', () => say(null));

  return {
    el,
    update(next) {
      shown = { ...shown, ...next };
      if (next.files || next.folders) {
        tree = treeOf(shown.files, shown.folders);
        known = new Set([...shown.files.map((f) => f.path), ...shown.folders]);
      }
      el.classList.toggle('sheet', shown.sheet);
      warning.textContent = shown.warning ?? '';
      place(el, [press && cover.isConnected && cover, shown.sheet && header, shown.canEdit && tools, list, shown.warning && warning, note.isConnected && note].filter((part): part is HTMLElement => !!part));
      render();
    },
    destroy() {
      draft = null;
      cancel();
      clearTimeout(noteTimer);
      el.remove();
    },
  };
}
