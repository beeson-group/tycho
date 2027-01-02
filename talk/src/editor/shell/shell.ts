import type { App } from '../app.ts';
import type { Command, Context } from '../commands.ts';
import { ask, type DialogOptions } from '../ui/dialog.ts';
import { injectStyle, make, phone, PHONE, store, stored } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { fillFormat as fillPanes } from '../inspector/inspector.ts';
import { closeMenus, openContextMenu, openMenu, menuItems, type MenuItem } from '../ui/menu.ts';
import { keyClashes, sheetClashes } from './keys-sheet.ts';
import { overlay } from '../canvas/frames.ts';
import { lineAt, onCanvas, stackAt } from '../canvas/hit.ts';
import { nameOf } from '../canvas/names.ts';
import { backdropAt } from '../commands/backdrop.ts';
import { PANE_KEYS } from '../commands/view.ts';
import { tileSlide } from '../navigator/sorter.ts';
import { isPoster } from '../poster.ts';
import { clamp, COMMENTS_KEY, commentsShown, FILES_KEY, filesShown, formatShown, inSession, INSPECTOR_KEY, keptWidth, LEFT, PANES, type PaneSize, RIGHT, SOLO } from './places.ts';

const CHROME = 'html.beeson-editor .beeson-edit-header, html.beeson-editor .beeson-edit-inspector, html.beeson-editor .beeson-edit-bottom, html.beeson-editor .beeson-edit-pane, html.beeson-editor dialog.beeson-edit-dialog, html.beeson-editor .beeson-edit-menus';

const DECK_COLORS = ['bg', 'text', 'subtle', 'muted', 'line', 'violet', 'accent'];

const CSS = `
html.beeson-editor { ${DECK_COLORS.map((c) => `--deck-${c}: var(--${c});`).join(' ')} }
html.beeson-editor :is(.beeson-session-history .pic, .beeson-comments-pane .picture) { ${DECK_COLORS.map((c) => `--${c}: var(--deck-${c});`).join(' ')} }
${CHROME} { --bg: var(--ed-panel); --text: var(--ed-text); --subtle: var(--ed-muted); --muted: var(--ed-muted); --line: var(--ed-line); --violet: var(--ed-select); --accent: var(--ed-guide); }
html.beeson-editor body.reveal-viewport { display: grid !important; grid-template-columns: var(--ed-files-col) minmax(0, 1fr) var(--ed-insp-col); grid-template-rows: var(--ed-top-row) minmax(0, 1fr) var(--ed-notes-row) var(--ed-nav-row) var(--ed-status-row); grid-template-areas: "top top top" "files canvas insp" "files notes insp" "files nav insp" "status status status"; width: 100vw; height: 100vh; height: 100dvh; margin: 0; overflow: hidden; color: var(--ed-text); font: 12px/1.35 var(--ed-font); }
html.beeson-editor body > * { grid-area: canvas; }
html.beeson-editor ::placeholder { color: var(--ed-muted); opacity: 1; }
html.beeson-editor body > .beeson-edit-bottom { grid-area: status; }
html.beeson-editor body > .beeson-edit-header { grid-area: top; position: relative; z-index: 60; background: var(--ed-bg); border-bottom: 1px solid var(--ed-line); }
html.beeson-editor body > .beeson-edit-nav { grid-area: nav; position: relative; inset: auto; width: auto; min-width: 0; min-height: 0; z-index: 50; background: var(--ed-panel); border-top: 1px solid var(--ed-line); color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor body > .beeson-edit-files { grid-area: files; position: relative; z-index: 50; min-width: 0; display: none; background: var(--ed-panel); border-right: 1px solid var(--ed-line); }
html.beeson-editor.beeson-files body > .beeson-edit-files { display: block; }
html.beeson-editor body > .beeson-edit-edge { position: relative; z-index: 55; width: 9px; display: none; cursor: ew-resize; touch-action: none; outline: none; }
html.beeson-editor body > .beeson-edit-edge.left { grid-area: files; justify-self: end; margin-right: -8px; }
html.beeson-editor body > .beeson-edit-edge.right { grid-area: insp; justify-self: start; margin-left: -8px; }
html.beeson-editor.beeson-files body > .beeson-edit-edge.left, html.beeson-editor${PANES} body > .beeson-edit-edge.right { display: block; }
html.beeson-editor body > .beeson-edit-edge::after { content: ''; position: absolute; top: 0; bottom: 0; width: 2px; background: var(--ed-muted); opacity: 0; transition: opacity 0.12s; }
html.beeson-editor body > .beeson-edit-edge.left::after { left: 0; }
html.beeson-editor body > .beeson-edit-edge.right::after { right: 0; }
html.beeson-editor body > .beeson-edit-edge:is(:hover, :focus-visible, .dragging)::after { opacity: 1; }
html.beeson-editor.beeson-resizing body > .beeson-edit-edge.dragging { display: block; }
html.beeson-resizing .beeson-cursor-shield { display: block; cursor: ew-resize; }
html.beeson-editor body > .beeson-edit-pane { grid-area: notes; position: relative; inset: auto; height: auto; min-height: 0; z-index: 0; background: var(--ed-panel); border-top: 1px solid var(--ed-line); color: var(--ed-faint); font: 11px/1.4 var(--ed-font); padding: 6px 12px; }
html.beeson-editor body > .beeson-edit-inspector { grid-area: insp; position: relative; z-index: 54; min-width: 0; min-height: 0; display: none; flex-direction: column; background: var(--ed-panel); border-left: 1px solid var(--ed-line); color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor${PANES} body > .beeson-edit-inspector { display: flex; }
html.beeson-editor${PANES} .beeson-session-unread, .beeson-edit-bottom .beeson-session-unread[hidden] { display: inline-flex; visibility: hidden; }
@media ${SOLO} {
  html.beeson-editor.beeson-files${PANES} body > :is(.beeson-edit-files, .beeson-edit-edge.left) { display: none; }
}
@media ${PHONE} {
  html.beeson-editor body.reveal-viewport { grid-template-columns: minmax(0, 1fr); grid-template-rows: var(--ed-top-row) minmax(160px, 1fr) minmax(0, var(--ed-notes-row)) var(--ed-nav-row) minmax(0, var(--ed-insp-row)) var(--ed-status-row); grid-template-areas: "top" "canvas" "notes" "nav" "insp" "status"; }
  html.beeson-editor:is(.beeson-files, :root) body > :is(.beeson-edit-files, .beeson-edit-edge) { display: none; }
  html.beeson-editor body > .beeson-edit-inspector { border-left: 0; border-top: 1px solid var(--ed-line); }
}
.beeson-edit-inspector .tabs { flex: none; display: flex; align-items: center; gap: 4px; box-sizing: border-box; height: 44px; padding: 0 8px; }
.beeson-edit-inspector .tabs [role="tablist"] { flex: 1; min-width: 0; display: flex; gap: 2px; }
.beeson-edit-inspector .tabs .tools { display: contents; }
.beeson-edit-inspector .tabs .tools[hidden], .beeson-edit-inspector .tabs button[hidden] { display: none; }
.beeson-edit-inspector .tabs button { position: relative; flex: none; display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-edit-inspector .tabs [role="tab"] { width: 38px; }
.beeson-edit-inspector .tabs button::after { content: ''; position: absolute; inset: -6px -1px; }
.beeson-edit-inspector .tabs button:not(:disabled):hover { background: var(--ed-hover); color: var(--ed-text); }
.beeson-edit-inspector .tabs button:is([aria-selected="true"], [aria-expanded="true"], .on) { background: var(--ed-pressed); color: var(--ed-text); }
.beeson-edit-inspector .tabs button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-inspector .tabs button:disabled { color: var(--ed-faint); }
.beeson-edit-inspector > h2 { flex: none; margin: 0; padding: 4px 16px 6px; font: 600 14px/20px var(--ed-font); }
.beeson-edit-inspector > .panel { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.beeson-edit-inspector > .panel[hidden] { display: none; }
html.beeson-editor .beeson-edit-inspector .beeson-edit-side { position: static; inset: auto; width: auto; flex: 1; min-height: 0; border: 0; background: transparent; color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
`;

declare global {
  interface Window {
    BeesonEditorShell?: unknown;
  }
}

export type SidePanel = { button: HTMLButtonElement; panel: HTMLElement; tools: HTMLElement; shown(): boolean; set(on: boolean): void; onShown(fn: () => void): void };
export const sidePanels: { comments: SidePanel | null; history: SidePanel | null; files: Dock | null } = { comments: null, history: null, files: null };

export type Dock = { el: HTMLElement; shown(): boolean; set(on: boolean): void; enable(on: boolean): void; onChange(fn: () => void): void };

type Pane = 'format' | 'steps' | 'comments' | 'history';
type View = { name: string; button: HTMLButtonElement; panel: HTMLElement; tools: HTMLElement; onShown: (() => void)[] };
const VIEWS: Record<Pane, { name: string; glyph: string; side: boolean }> = {
  format: { name: 'Format', glyph: 'format', side: false },
  steps: { name: 'Steps', glyph: 'steps', side: false },
  comments: { name: 'Comments', glyph: 'comment', side: true },
  history: { name: 'History', glyph: 'clock', side: true },
};

const PAST_MIN = 36;
const KEY_STEP = 10;

export function install(app: App): void {
  injectStyle('shell', CSS);
  const html = document.documentElement;

  const header = make('header', 'beeson-edit-header beeson-edit-region');
  const inspector = make('div', 'beeson-edit-inspector beeson-edit-region');
  inspector.setAttribute('role', 'complementary');
  inspector.setAttribute('aria-label', 'Inspector');
  const bar = make('div', 'tabs');
  const tabs = make('div');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Inspector');
  const heading = make('h2');
  const viewOf = (id: Pane): View => {
    const { name, glyph, side } = VIEWS[id];
    const button = make('button');
    button.type = 'button';
    button.id = `beeson-edit-tab-${id}`;
    button.title = name;
    button.hidden = (side && !inSession()) || (id === 'steps' && isPoster());
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-controls', `beeson-edit-panel-${id}`);
    button.append(icon(glyph));
    const panel = make('div', `panel ${id}`);
    panel.id = `beeson-edit-panel-${id}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    return { name, button, panel, tools: make('div', 'tools'), onShown: [] };
  };
  const views: Record<Pane, View> = { format: viewOf('format'), steps: viewOf('steps'), comments: viewOf('comments'), history: viewOf('history') };
  const all = Object.values(views);
  const buttons = all.map((v) => v.button);
  tabs.append(...buttons);
  bar.append(tabs, ...all.map((v) => v.tools));
  inspector.append(bar, heading, ...all.map((v) => v.panel));

  const fail = (e: unknown) => app.fail(e);
  const narrow = () => matchMedia(SOLO).matches;
  let pane: Exclude<Pane, 'steps'> | null = null;
  let tab: Pane | null = null;
  let last: Pane = 'format';
  let started = false;

  const tree = make('div', 'beeson-edit-files beeson-edit-region');
  const onTree: (() => void)[] = [];
  let treeOn = filesShown();
  const treeShown = () => treeOn && !(narrow() && !phone() && tab);

  const dockButton = (side: 'left' | 'right', label: string, run: () => void) => {
    const b = make('button', `dock ${side}`);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', run);
    let open: boolean | null = null;
    const show = (on: boolean) => {
      if (open === on) return;
      open = on;
      b.setAttribute('aria-expanded', String(on));
      b.replaceChildren(icon(`${side}-pane${on ? '-close' : ''}`, 18));
    };
    show(false);
    return { el: b, show };
  };
  const treeButton = dockButton('left', 'File Tree', () => setTree(!treeShown()));
  const syncTabs = () => {
    for (const [id, command] of [['format', 'shell.format'], ['steps', 'view.steps']] as const) {
      const { name, button } = views[id];
      const s = app.commands.get(command) ? app.commands.state(command) : null;
      button.disabled = !!s && !s.enabled;
      button.title = s?.why ?? name;
    }
  };
  const reopen = () => {
    syncTabs();
    const usable = (['format', 'steps', 'comments', 'history'] as const).filter((id) => !views[id].button.disabled && !views[id].button.hidden);
    show(usable.includes(last) ? last : (usable[0] ?? null));
  };
  const paneButton = dockButton('right', 'Inspector', () => (tab ? collapse() : reopen()));

  function setTree(on: boolean): void {
    if (on === treeOn && on === treeShown()) return;
    if (on && tab && narrow() && !phone()) {
      const kept = stored(INSPECTOR_KEY);
      collapse();
      if (kept !== null) store(INSPECTOR_KEY, kept);
    }
    treeOn = on;
    if (!phone()) store(FILES_KEY, on ? '1' : '0');
    html.classList.toggle('beeson-files', on);
    syncTree();
    app.relayout();
  }
  function syncTree(): void {
    treeButton.show(treeShown());
    for (const fn of onTree) fn();
  }

  const resizer = (side: 'left' | 'right', size: PaneSize, label: string, dock: HTMLElement, open: () => boolean, set: (on: boolean) => void) => {
    const edge = make('div', `beeson-edit-edge ${side} beeson-edit-region`);
    const way = side === 'left' ? 1 : -1;
    edge.tabIndex = 0;
    edge.setAttribute('role', 'separator');
    edge.setAttribute('aria-orientation', 'vertical');
    edge.setAttribute('aria-label', label);
    edge.setAttribute('aria-valuemin', String(size.min));
    edge.setAttribute('aria-valuemax', String(size.max));
    let width = keptWidth(size);
    edge.setAttribute('aria-valuenow', String(width));
    const setWidth = (to: number, keep = true) => {
      const put = (w: number) => {
        width = w;
        html.style.setProperty(size.name, `${w}px`);
      };
      put(Math.round(clamp(to, size.min, size.max)));
      const drawn = Math.round(dock.getBoundingClientRect().width);
      if (drawn > 0 && drawn < width) put(Math.max(size.min, drawn));
      edge.setAttribute('aria-valuenow', String(width));
      if (keep) store(size.key, String(width));
      app.relayout();
    };
    edge.addEventListener('keydown', (ev) => {
      const to = { ArrowLeft: width - way * KEY_STEP, ArrowRight: width + way * KEY_STEP, Home: size.min, End: size.max, Enter: -1 }[ev.key];
      if (to === undefined) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (to < 0 || (width === size.min && to < width && ev.key !== 'Home')) {
        set(false);
        (side === 'left' ? treeButton : paneButton).el.focus({ preventScroll: true });
      } else setWidth(to);
    });
    edge.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const from = ev.clientX;
      const start = dock.getBoundingClientRect().width;
      const kept = width;
      const off = new AbortController();
      edge.classList.add('dragging');
      edge.setPointerCapture(ev.pointerId);
      const move = (e: PointerEvent) => {
        html.classList.add('beeson-resizing');
        const to = start + way * (e.clientX - from);
        const on = to > size.min - PAST_MIN;
        if (on !== open()) set(on);
        if (on) setWidth(to, false);
      };
      const end = () => {
        off.abort();
        html.classList.remove('beeson-resizing');
        edge.classList.remove('dragging');
        setWidth(open() ? width : kept);
      };
      window.addEventListener('pointermove', move, { signal: off.signal });
      for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, end, { signal: off.signal });
    });
    edge.addEventListener('dblclick', () => setWidth(size.start));
    return edge;
  };
  const edges = [
    resizer('left', LEFT, 'File Tree', tree, treeShown, setTree),
    resizer('right', RIGHT, 'Inspector', inspector, () => !!tab, (on) => (on ? reopen() : collapse())),
  ];

  const show = (next: Pane | null) => {
    pane = next === 'steps' ? null : next;
    if (app.steps.shown !== (next === 'steps')) app.steps.toggle();
    syncInspector();
    app.stage.place();
  };
  const collapse = () => {
    if (tab) last = tab;
    show(null);
  };
  function syncInspector(): void {
    const was = tab;
    if (app.steps.shown) pane = null;
    tab = app.steps.shown ? 'steps' : pane;
    if (tab) last = tab;
    html.classList.toggle('beeson-format', tab === 'format');
    html.classList.toggle('beeson-comments', tab === 'comments');
    html.classList.toggle('beeson-history-panel', tab === 'history');
    for (const [id, v] of Object.entries(views)) {
      const on = tab === id;
      v.button.setAttribute('aria-selected', String(on));
      v.button.tabIndex = on ? 0 : -1;
      v.panel.hidden = v.tools.hidden = !on;
      if (on) heading.textContent = v.name;
    }
    if (tab === 'format') fillFormat();
    paneButton.show(!!tab);
    if (was === tab) return;
    try {
      sessionStorage.setItem(COMMENTS_KEY, tab === 'comments' ? '1' : '0');
    } catch {}
    if (started && !app.readOnly && !phone()) store(INSPECTOR_KEY, tab ? '1' : '0');
    for (const id of [was, tab]) if (id) for (const fn of views[id].onShown) fn();
    syncTree();
  }
  for (const id of ['format', 'steps'] as const) views[id].button.addEventListener('click', () => tab === id || show(id));
  tabs.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    ev.stopPropagation();
    const usable = buttons.filter((b) => !b.disabled && !b.hidden);
    const next = usable.at((usable.indexOf(document.activeElement as HTMLButtonElement) + (ev.key === 'ArrowRight' ? 1 : -1)) % usable.length)!;
    next.click();
    next.focus();
  });
  for (const id of ['comments', 'history'] as const) {
    const { button, panel, tools, onShown } = views[id];
    sidePanels[id] = { button, panel, tools, shown: () => tab === id, set: (on) => (on ? show(id) : tab === id && collapse()), onShown: (fn) => void onShown.push(fn) };
  }
  sidePanels.files = {
    el: tree,
    shown: treeShown,
    set: setTree,
    enable: (on) => {
      treeButton.el.classList.toggle('waiting', !on);
      const was = treeOn;
      treeOn = on && (treeOn || filesShown());
      if (was === treeOn) return;
      html.classList.toggle('beeson-files', treeOn);
      syncTree();
      app.relayout();
    },
    onChange: (fn) => void onTree.push(fn),
  };

  function fillFormat(): void {
    fillPanes(app, views.format.panel);
  }

  app.commands.define({
    id: 'shell.format',
    label: 'Format',
    checked: () => tab === 'format',
    ...PANE_KEYS(1),
    run: () => (tab === 'format' ? collapse() : show('format')),
    menu: { bar: 'View', group: 'panes', order: 11 },
  });

  if (inSession())
    app.commands.define({
      id: 'insert.comment',
      label: 'Comment',
      enabled: () => false,
      run: () => {},
    });

  queueMicrotask(() => {
    arrange();
    app.invalidate();
  });

  function arrange(): void {
    const reveal = document.querySelector('.reveal:not(.beeson-peek)');
    if (!reveal) return;
    views.steps.panel.append(app.steps.pane);
    const canvas = document.querySelector('.beeson-edit-canvas');
    reveal.before(...[header, tree, edges[0], canvas].filter((el): el is Element => !!el));
    const after = [document.querySelector('.beeson-edit-pane'), document.querySelector('.beeson-edit-resize'), app.nav.pane, edges[1], inspector, document.querySelector('.beeson-edit-bottom')];
    reveal.after(...after.filter((el): el is Element => !!el));
    const peek = document.querySelector('.beeson-edit-peek');
    if (peek) document.body.append(peek);
    if (!app.steps.shown && (commentsShown() || formatShown())) show(commentsShown() ? 'comments' : 'format');
    syncInspector();
    syncTree();
    started = true;
  }

  const bottom = document.querySelector('.beeson-edit-bottom');
  if (inSession()) {
    treeButton.el.classList.add('waiting');
    bottom?.prepend(treeButton.el);
    const unread = make('button', 'beeson-session-unread');
    unread.type = 'button';
    unread.hidden = true;
    bottom?.querySelector('.gap')?.after(unread);
  }
  bottom?.append(paneButton.el);
  document.body.append(header, tree, inspector, ...edges);
  app.listen('resize', () => app.stage.live || syncInspector());
  matchMedia(SOLO).addEventListener('change', syncTree);
  app.listen('report', () => {
    if (tab === 'comments' && !app.session && !inSession() && !sidePanels.comments!.panel.hasChildNodes()) show(formatShown() ? 'format' : null);
    syncTabs();
    if (tab && views[tab].button.disabled) show(null);
  });
  app.onRefresh(['selection', 'content', 'structure', 'slide', 'live'], () => tab === 'format' && fillFormat());
  new MutationObserver(() => tab === 'format' && fillFormat()).observe(html, { attributes: true, attributeFilter: ['data-theme'] });

  function placeOf(target: Element | null): { kind: Context; target: Element | null } | null {
    if (!target || target.closest('[inert], .beeson-edit-menu, dialog, input, textarea, select, aside.notes')) return null;
    const row = target.closest('.beeson-edit-nav .row');
    if (row) {
      const rows = [...document.querySelectorAll('.beeson-edit-nav .row')];
      const slide = app.slides().querySelectorAll(':scope > section')[rows.indexOf(row)] ?? null;
      if (slide && !app.selection.has(slide)) app.selection.set('slides', [slide]);
      return { kind: 'slide', target: slide };
    }
    if (target.closest('.beeson-edit-nav')) return { kind: 'navigator', target: null };
    const tile = target.closest('.beeson-edit-sorter .tile');
    if (tile) return { kind: 'slide', target: tileSlide.get(tile) ?? null };
    if (target.closest('.beeson-edit-canvas')) return { kind: 'canvas', target: app.current() };
    const handle = target.closest('.beeson-handle') ? overlay().current() : target.closest('.beeson-grip') ? (app.selection.elements()[0] ?? null) : null;
    if (!handle && !target.closest('.reveal:not(.beeson-peek)')) return null;
    const el = handle ?? app.move.movableOf(target);
    const host = app.hostOf(target);
    if (host && !(el && app.selection.kind === 'elements' && app.selection.has(el))) return { kind: 'text', target: host };
    if (el) {
      if (!app.selection.has(el)) app.selection.set('elements', [el]);
      return { kind: 'element', target: el };
    }
    return { kind: 'canvas', target: app.current() };
  }

  const picks = (x: number, y: number): MenuItem[] => {
    const stack = stackAt(app, x, y);
    const pick = (el: Element) => {
      (app.hostOf(document.activeElement) as HTMLElement | null)?.blur();
      app.selection.set('elements', [el]);
    };
    return stack.length > 1 ? [{ label: 'Select', items: stack.map((el) => ({ label: nameOf(el), checked: app.selection.elements().includes(el), run: () => pick(el) })) }] : [];
  };

  const lineOf = (ev: MouseEvent) => (app.state === 'loaded' && ev.target instanceof Element && onCanvas(ev.target, app, { x: ev.clientX, y: ev.clientY }) && !document.documentElement.classList.contains('beeson-drawing-line') ? lineAt(app, ev.clientX, ev.clientY) : null);
  window.addEventListener('mousedown', (ev) => {
    if ((ev.button === 2 || (ev.ctrlKey && app.platform === 'mac')) && lineOf(ev)) ev.preventDefault();
  }, true);
  window.addEventListener('contextmenu', (ev) => {
    const svg = lineOf(ev);
    if (!svg || ev.altKey) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!app.selection.has(svg)) app.selection.set('elements', [svg]);
    openContextMenu(app, 'element', svg, { x: ev.clientX, y: ev.clientY }, picks(ev.clientX, ev.clientY));
  }, true);
  window.addEventListener('contextmenu', (ev) => {
    if (!(ev.target instanceof Element) || !onCanvas(ev.target, app, { x: ev.clientX, y: ev.clientY })) return;
    const el = backdropAt(app, ev.target);
    if (!el || app.hostOf(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!app.selection.has(el)) app.selection.set('elements', [el]);
    const here: MenuItem = { command: 'backdrop.addLabel', arg: { el, x: ev.clientX, y: ev.clientY }, label: 'Add Label Here' };
    openContextMenu(app, 'element', el, { x: ev.clientX, y: ev.clientY }, [here, ...picks(ev.clientX, ev.clientY)]);
  }, true);
  document.addEventListener('contextmenu', (ev) => {
    const place = placeOf(ev.target instanceof Element ? ev.target : null);
    if (!place) return;
    const more = place.kind === 'canvas' || place.kind === 'element' || place.kind === 'text' ? picks(ev.clientX, ev.clientY) : [];
    if (openContextMenu(app, place.kind, place.target, { x: ev.clientX, y: ev.clientY }, more)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  });
  window.addEventListener('keydown', (ev) => {
    if (!(ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey))) return;
    if (document.activeElement?.closest('.beeson-edit-titlebar')) return;
    const sel = app.selection.only();
    const at = sel ?? (document.activeElement instanceof Element && document.activeElement !== document.body ? document.activeElement : app.current());
    const place = placeOf(at);
    if (!place || !at) return;
    const r = at.getBoundingClientRect();
    const v = app.stage.viewport;
    const x = Math.min(Math.max(r.left + 8, v.left), v.right);
    const y = Math.min(Math.max(r.top + Math.min(r.height, 24), v.top), v.bottom);
    if (openContextMenu(app, place.kind, place.target, { x, y })) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);

  window.BeesonEditorShell = {
    define: (c: Command) => {
      app.commands.define(c);
      app.invalidate();
      app.flush();
    },
    stage: app.stage,
    openMenu: (items: MenuItem[], at: { x: number; y: number }) => openMenu(app, items, { anchor: at, placement: 'point' }),
    menuItems: (bar: string, submenu?: string) => menuItems(app, bar, submenu),
    context: (kind: Context, x: number, y: number) => !!openContextMenu(app, kind, null, { x, y }),
    closeMenus,
    keyClashes: (shared?: boolean) => keyClashes(app, shared),
    sheetClashes: () => sheetClashes(app),
    ask: (options: DialogOptions, focus?: string) => ask(options, focus),
  };
}
