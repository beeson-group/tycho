import type { App } from '../app.ts';
import type { Command, Context } from '../commands.ts';
import { ask, type DialogOptions } from '../ui/dialog.ts';
import { injectStyle, make, phone, PHONE, store } from '../ui/dom.ts';
import { fillFormat as fillPanes } from '../inspector/inspector.ts';
import { closeMenus, openContextMenu, openMenu, menuItems, type MenuItem } from '../ui/menu.ts';
import { keyClashes, sheetClashes } from './keys-sheet.ts';
import { overlay } from '../canvas/frames.ts';
import { lineAt, onCanvas, stackAt } from '../canvas/hit.ts';
import { selectIn } from '../commands/order.ts';
import { groupsOf } from '../model/groups.ts';
import { describeObject } from '../navigator/objects.ts';
import { backdropAt } from '../commands/backdrop.ts';
import { PANE_KEYS } from '../commands/view.ts';
import { tileSlide } from '../navigator/sorter.ts';
import { COMMENTS_KEY, commentsShown, formatShown, inSession, INSPECTOR_KEY, NAV_DEFAULT, NAV_MAX, NAV_MIN, NAV_WIDTH_KEY, navWidth as keptNavWidth, PANES, SOLO, STATUS_H } from './places.ts';

const CHROME = 'html.beeson-editor .beeson-edit-header, html.beeson-editor .beeson-edit-inspector, html.beeson-editor .beeson-edit-bottom, html.beeson-editor .beeson-edit-pane, html.beeson-editor dialog.beeson-edit-dialog, html.beeson-editor .beeson-edit-menus';

const DECK_COLORS = ['bg', 'text', 'subtle', 'muted', 'line', 'violet', 'accent'];

const CSS = `
html.beeson-editor { ${DECK_COLORS.map((c) => `--deck-${c}: var(--${c});`).join(' ')} }
html.beeson-editor :is(.beeson-session-history .pic, .beeson-comments-pane .picture) { ${DECK_COLORS.map((c) => `--${c}: var(--deck-${c});`).join(' ')} }
${CHROME} { --bg: var(--ed-panel); --text: var(--ed-text); --subtle: var(--ed-muted); --muted: var(--ed-muted); --line: var(--ed-line); --violet: var(--ed-select); --accent: var(--ed-guide); }
html.beeson-editor body.reveal-viewport { display: grid !important; grid-template-columns: var(--ed-nav-col) minmax(0, 1fr) var(--ed-insp-col); grid-template-rows: minmax(var(--ed-top-row), auto) minmax(0, 1fr) var(--ed-notes-row) ${STATUS_H}px; grid-template-areas: "top top top" "nav canvas insp" "nav notes insp" "status status status"; width: 100vw; height: 100vh; height: 100dvh; margin: 0; overflow: hidden; color: var(--ed-text); font: 12px/1.35 var(--ed-font); }
html.beeson-editor body > * { grid-area: canvas; }
html.beeson-editor ::placeholder { color: var(--ed-muted); opacity: 1; }
html.beeson-editor body > .beeson-edit-bottom { grid-area: status; }
html.beeson-editor body > .beeson-edit-header { grid-area: top; position: relative; z-index: 60; display: flex; flex-direction: column; background: var(--ed-bg); border-bottom: 1px solid var(--ed-line); }
html.beeson-editor body > .beeson-edit-nav { grid-area: nav; position: relative; inset: auto; width: auto; min-width: 0; min-height: 0; z-index: 50; background: var(--ed-panel); border-right: 1px solid var(--ed-line); color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor body > .beeson-edit-nav-edge { grid-area: nav; justify-self: end; position: relative; z-index: 55; width: 7px; margin-right: -4px; display: none; cursor: ew-resize; touch-action: none; }
html.beeson-editor.beeson-nav body > .beeson-edit-nav-edge { display: block; }
html.beeson-resizing, html.beeson-resizing * { cursor: ew-resize !important; user-select: none !important; }
html.beeson-editor body > .beeson-edit-nav-edge:hover, html.beeson-editor body > .beeson-edit-nav-edge:focus-visible { outline: none; background: color-mix(in srgb, var(--ed-select) 45%, transparent); }
html.beeson-editor .beeson-edit-peek { left: calc(var(--ed-nav-col) + 8px); }
html.beeson-editor body > .beeson-edit-pane { grid-area: notes; position: relative; inset: auto; height: auto; min-height: 0; z-index: 0; background: var(--ed-panel); border-top: 1px solid var(--ed-line); color: var(--ed-faint); font: 11px/1.4 var(--ed-font); padding: 6px 12px; }
html.beeson-editor body > .beeson-edit-inspector { grid-area: insp; position: relative; z-index: 54; min-width: 0; min-height: 0; display: none; flex-direction: column; background: var(--ed-panel); border-left: 1px solid var(--ed-line); color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor${PANES} body > .beeson-edit-inspector { display: flex; }
@media ${SOLO} {
  html.beeson-editor.beeson-nav${PANES} body > :is(.beeson-edit-nav, .beeson-edit-nav-edge) { display: none; }
}
@media ${PHONE} {
  html.beeson-editor body.reveal-viewport { grid-template-rows: minmax(var(--ed-top-row), auto) minmax(160px, 1fr) minmax(0, var(--ed-notes-row)) minmax(0, var(--ed-insp-row)) ${STATUS_H}px; grid-template-areas: "top top top" "nav canvas canvas" "nav notes notes" "insp insp insp" "status status status"; }
  html.beeson-editor body > .beeson-edit-inspector { border-left: 0; border-top: 1px solid var(--ed-line); }
}
.beeson-edit-inspector .tabs { display: flex; margin: 10px 12px 6px; padding: 2px; border-radius: 7px; background: var(--ed-pressed); }
.beeson-edit-inspector :is(.tabs, .title)[hidden] { display: none; }
.beeson-edit-inspector .tabs button { position: relative; flex: 1; padding: 3px 0; border: 0; border-radius: 5px; background: transparent; color: var(--ed-text); font: 500 12px/1.3 var(--ed-font); cursor: default; }
.beeson-edit-inspector .tabs button::after { content: ''; position: absolute; inset: -6px 0; }
.beeson-edit-inspector .tabs button[aria-selected="true"] { background: var(--ed-segment); box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.2); }
.beeson-edit-inspector .tabs button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
.beeson-edit-inspector .title { flex: none; display: flex; align-items: center; gap: 8px; box-sizing: border-box; height: 40px; margin-top: 2px; padding: 0 8px 0 14px; }
.beeson-edit-inspector .title button { position: relative; flex: none; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-edit-inspector .title button::after { content: ''; position: absolute; inset: -6px -4px; }
.beeson-edit-inspector .title button:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-inspector .title button:is([aria-expanded="true"], .on) { background: var(--ed-pressed); color: var(--ed-text); }
.beeson-edit-inspector .title button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-inspector .title button:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .title h2 { flex: 1; min-width: 0; margin: 0; font: 600 14px/1.3 var(--ed-font); }
.beeson-edit-inspector > .panel { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.beeson-edit-inspector > .panel[hidden] { display: none; }
html.beeson-editor .beeson-edit-inspector .beeson-edit-side { position: static; inset: auto; width: auto; flex: 1; min-height: 0; border: 0; background: transparent; color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor .beeson-edit-inspector .beeson-edit-side .row { grid-template-columns: minmax(0, 8.5em) auto minmax(0, 1fr); }
html.beeson-editor .beeson-edit-inspector .beeson-edit-side .row select { width: 100%; min-width: 0; }
`;

declare global {
  interface Window {
    BeesonEditorShell?: unknown;
  }
}

export type SidePanel = { panel: HTMLElement; title: HTMLElement; shown(): boolean; set(on: boolean): void; onShown(fn: () => void): void };
export const sidePanels: { comments: SidePanel | null; history: SidePanel | null } = { comments: null, history: null };

type Tab = 'format' | 'steps';
type Side = 'comments' | 'history';

export function install(app: App): void {
  injectStyle('shell', CSS);
  const html = document.documentElement;

  const header = make('header', 'beeson-edit-header beeson-edit-region');
  const inspector = make('div', 'beeson-edit-inspector beeson-edit-region');
  inspector.setAttribute('role', 'complementary');
  inspector.setAttribute('aria-label', 'Inspector');
  const tabs = make('div', 'tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Inspector');
  const formatTab = make('button', '', 'Format');
  const stepsTab = make('button', '', 'Steps');
  const formatPanel = make('div', 'panel format');
  const stepsPanel = make('div', 'panel steps');
  const ids: Tab[] = ['format', 'steps'];
  const buttons = [formatTab, stepsTab];
  const panels = [formatPanel, stepsPanel];
  for (const [tab, panel, id] of ids.map((id, i) => [buttons[i], panels[i], id] as const)) {
    tab.type = 'button';
    tab.id = `beeson-edit-tab-${id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `beeson-edit-panel-${id}`);
    panel.id = `beeson-edit-panel-${id}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
  }
  tabs.append(...buttons);
  const sides = (['comments', 'history'] as const).map((id) => {
    const title = make('div', 'title');
    const h = make('h2', '', id === 'history' ? 'History' : 'Comments');
    h.id = `beeson-edit-title-${id}`;
    title.append(h);
    const panel = make('div', `panel ${id}`);
    panel.id = `beeson-edit-panel-${id}`;
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-labelledby', h.id);
    return { id, title, panel, onShown: [] as (() => void)[] };
  });
  inspector.append(tabs, ...sides.map((side) => side.title), ...panels, ...sides.map((side) => side.panel));

  const edge = make('div', 'beeson-edit-nav-edge beeson-edit-region');
  edge.tabIndex = 0;
  edge.title = 'Drag to change the width of the navigator, double-click to reset it, or focus it and press the left and right arrows';
  edge.setAttribute('role', 'separator');
  edge.setAttribute('aria-orientation', 'vertical');
  edge.setAttribute('aria-label', 'Width of the navigator');
  edge.setAttribute('aria-valuemin', String(NAV_MIN));
  edge.setAttribute('aria-valuemax', String(NAV_MAX));
  let navWidth = keptNavWidth();
  const setNavWidth = (w: number, keep = true) => {
    navWidth = Math.round(Math.min(NAV_MAX, Math.max(NAV_MIN, w)));
    html.style.setProperty('--ed-nav-w', `${navWidth}px`);
    const drawn = Math.round(document.querySelector('.beeson-edit-nav')?.getBoundingClientRect().width ?? 0);
    if (drawn > 0 && drawn < navWidth - 1) {
      navWidth = Math.max(NAV_MIN, drawn);
      html.style.setProperty('--ed-nav-w', `${navWidth}px`);
    }
    edge.setAttribute('aria-valuenow', String(navWidth));
    if (keep) store(NAV_WIDTH_KEY, String(navWidth));
    app.relayout();
  };
  edge.setAttribute('aria-valuenow', String(navWidth));
  edge.addEventListener('keydown', (ev) => {
    const step = ev.key === 'ArrowLeft' ? -10 : ev.key === 'ArrowRight' ? 10 : 0;
    if (!step) return;
    ev.preventDefault();
    ev.stopPropagation();
    setNavWidth(navWidth + step);
  });
  edge.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const startX = ev.clientX;
    const start = navWidth;
    edge.setPointerCapture(ev.pointerId);
    html.classList.add('beeson-resizing');
    const onMove = (e: PointerEvent) => setNavWidth(start + e.clientX - startX, false);
    const onUp = () => {
      html.classList.remove('beeson-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      store(NAV_WIDTH_KEY, String(navWidth));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  edge.addEventListener('dblclick', () => setNavWidth(NAV_DEFAULT));

  let pane: 'format' | Side | null = null;
  let stepsBefore = false;
  let started = false;
  let shownTab: Tab | Side | null = null;
  let yielded: string | null = null;
  let forNav = false;
  const navToggle = app.nav.toggle.bind(app.nav);
  app.nav.toggle = () => {
    forNav = true;
    try {
      navToggle();
    } finally {
      forNav = false;
    }
  };
  const narrow = () => matchMedia(SOLO).matches;
  const commandOf = (tab: Tab | Side | null) => (tab === 'steps' ? 'view.steps' : tab === 'comments' ? 'view.comments' : tab === 'history' ? 'file.history' : 'shell.format');
  const setPane = (to: 'format' | Side, on: boolean) => {
    if (on) pane = to;
    else if (pane === to) pane = null;
    if (on && app.steps.shown) app.steps.toggle();
    syncInspector();
    app.relayout();
  };
  const setFormat = (on: boolean) => setPane('format', on);
  function syncInspector(): void {
    const steps = app.steps.shown;
    if (steps && !stepsBefore) pane = null;
    stepsBefore = steps;
    html.classList.toggle('beeson-format', pane === 'format');
    html.classList.toggle('beeson-comments', pane === 'comments');
    html.classList.toggle('beeson-history-panel', pane === 'history');
    const tab = steps ? 'steps' : pane;
    ids.forEach((id, i) => {
      buttons[i].setAttribute('aria-selected', String(tab === id));
      buttons[i].tabIndex = tab === id ? 0 : -1;
      panels[i].hidden = tab !== id;
    });
    tabs.hidden = tab === 'comments' || tab === 'history';
    for (const side of sides) side.title.hidden = side.panel.hidden = tab !== side.id;
    if (tab === 'format') fillFormat();
    const was = shownTab;
    shownTab = tab;
    if (was !== tab) {
      try {
        sessionStorage.setItem(COMMENTS_KEY, tab === 'comments' ? '1' : '0');
      } catch {}
      for (const side of sides) if (was === side.id || tab === side.id) for (const fn of side.onShown) fn();
    }
    let reopen: string | null = null;
    if (tab) yielded = null;
    else if (was && forNav && app.nav.shown && narrow()) yielded = commandOf(was);
    else if (yielded && (!app.nav.shown || !narrow())) {
      reopen = yielded;
      yielded = null;
    }
    if (started && !app.readOnly && !phone() && (was !== tab || reopen)) store(INSPECTOR_KEY, tab || yielded || reopen ? '1' : '0');
    if (reopen) void app.commands.run(reopen).catch(fail);
  }
  const fail = (e: unknown) => app.fail(e);
  formatTab.addEventListener('click', () => {
    if (pane !== 'format') setFormat(true);
  });
  stepsTab.addEventListener('click', () => {
    if (!app.steps.shown) void app.commands.run('view.steps').catch(fail);
  });
  tabs.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    ev.stopPropagation();
    const next = buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + 1) % buttons.length];
    next.click();
    next.focus();
  });
  for (const { id, panel, title, onShown } of sides)
    sidePanels[id] = { panel, title, shown: () => shownTab === id, set: (on) => setPane(id, on), onShown: (fn) => void onShown.push(fn) };

  function fillFormat(): void {
    fillPanes(app, formatPanel);
  }

  app.commands.define({
    id: 'shell.format',
    label: 'Format',
    checked: () => pane === 'format',
    ...PANE_KEYS(1),
    run: () => setFormat(pane !== 'format'),
    menu: { bar: 'View', group: 'panes', order: 11 },
    toolbar: { group: 'inspector', order: 60, icon: 'format' },
  });

  if (inSession())
    app.commands.define({
      id: 'insert.comment',
      label: 'Comment',
      enabled: () => false,
      run: () => {},
    });

  const slideOnly = () => !app.nav.seen;
  let reopen: string | null = null;
  app.commands.define({
    id: 'view.slideOnly',
    label: 'Slide Only',
    menu: { bar: 'View', group: 'panes', order: 10.2 },
    checked: slideOnly,
    run: async () => {
      if (!slideOnly() && app.commands.get('view.lightTable') && app.commands.state('view.lightTable').checked) await app.commands.run('view.lightTable');
      const back = reopen;
      reopen = null;
      if (back && !slideOnly() && !pane && !app.steps.shown) {
        await app.commands.run(back);
        if (app.nav.seen) app.nav.toggle();
        app.relayout();
        return;
      }
      if (app.nav.shown && !app.nav.seen) reopen = commandOf(app.steps.shown ? 'steps' : pane);
      app.nav.toggle();
      if (app.nav.shown && !app.nav.seen) app.nav.toggle();
      app.relayout();
    },
  });

  queueMicrotask(() => {
    arrange();
    app.invalidate();
  });

  function arrange(): void {
    const reveal = document.querySelector('.reveal:not(.beeson-peek)');
    if (!reveal) return;
    const top = document.querySelector('.beeson-edit-top');
    if (top && top.parentElement !== header) header.append(top);
    stepsPanel.append(app.steps.pane);
    const canvas = document.querySelector('.beeson-edit-canvas');
    reveal.before(...[header, app.nav.pane, edge, canvas].filter((el): el is Element => !!el));
    const after = [document.querySelector('.beeson-edit-pane'), document.querySelector('.beeson-edit-resize'), inspector, document.querySelector('.beeson-edit-bottom')];
    reveal.after(...after.filter((el): el is Element => !!el));
    const peek = document.querySelector('.beeson-edit-peek');
    if (peek) document.body.append(peek);
    if (!app.steps.shown && (commentsShown() || formatShown())) setPane(commentsShown() ? 'comments' : 'format', true);
    syncInspector();
    started = true;
  }

  document.body.append(header, inspector, edge);
  app.listen('resize', () => app.stage.live || syncInspector());
  app.listen('report', () => {
    if (pane === 'comments' && !app.session && !inSession() && !sidePanels.comments!.panel.hasChildNodes()) setPane(formatShown() ? 'format' : 'comments', formatShown());
    ids.forEach((id, i) => {
      const s = app.commands.get(commandOf(id)) ? app.commands.state(commandOf(id)) : null;
      buttons[i].disabled = !!s && !s.enabled;
      buttons[i].title = s?.why ?? '';
    });
    if (pane === 'format' && formatTab.disabled) setFormat(false);
    if (app.steps.shown && stepsTab.disabled) app.steps.toggle();
  });
  app.onRefresh(['selection', 'content', 'structure', 'slide'], () => pane === 'format' && fillFormat());
  new MutationObserver(() => pane === 'format' && fillFormat()).observe(html, { attributes: true, attributeFilter: ['data-theme'] });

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
    const handle = target.closest('.beeson-handle') ? overlay().current() : target.closest('.beeson-grip, .beeson-rotor') ? (app.selection.elements()[0] ?? null) : null;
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
      selectIn(app, groupsOf(el), [el]);
    };
    return stack.length > 1 ? [{ label: 'Select', items: stack.map((el) => ({ label: describeObject(el).name, checked: app.selection.elements().includes(el), run: () => pick(el) })) }] : [];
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
