import type { App } from '../app.ts';
import { hasText } from '../canvas/hit.ts';
import { install as installAlign } from '../commands/align.ts';
import { install as installFigure, paneImageOf, paneVideoOf, qrOf, viewerOf } from '../commands/figure.ts';
import { make } from '../ui/dom.ts';
import { arrangePane, openArrange } from './arrange.ts';
import { group, installStyle, runner, type Control, type Run } from './controls.ts';
import { imagePane, qrPane, videoPane, viewerPane } from './media.ts';
import { commands as slideCommands, slidePane } from './slide.ts';
import { isPoster } from '../poster.ts';
import { commands as sizeCommands } from './paper.ts';
import { tablePane } from './table.ts';
import { textPane } from './text.ts';
import { formulaPane, formulaView } from './formula.ts';
import { codePane } from './code.ts';
import { surfacePane, surfaceOf } from './surface.ts';
import { backdropPane } from './backdrop.ts';
import { selectedBackdrop } from '../commands/backdrop.ts';
import { linePane } from './line.ts';
import { selectedLines } from '../commands/line.ts';
import { shapePane } from './shape.ts';
import { selectedShapes } from '../commands/shape.ts';
import { lockedSelection } from '../commands/order.ts';
import { citationOf, citationPane, tikzPane } from '../tex/install.ts';

export type PaneKind = 'slide' | 'table' | 'text' | 'citation' | 'image' | 'video' | 'qr' | 'viewer' | 'formula' | 'code' | 'surface' | 'line' | 'shape' | 'backdrop' | 'tikz' | 'arrange';
const isCode = (el: Element | undefined) => !!el?.closest('pre')?.querySelector(':scope > code');
const TEXT_ELEMENT = 'h1, h2, h3, p, ul, ol, div.foot';

function viewOf(app: App): { panes: PaneKind[]; items: readonly Element[] } {
  const sel = app.selection;
  const cite = citationOf(app);
  if (cite) return { panes: ['text', 'citation', 'arrange'], items: [sel.items[0], cite] };
  const formula = formulaView(app);
  if (formula) return formula;
  if (sel.kind === 'text') return { panes: sel.items[0]?.matches('td, th') ? ['text', 'table', 'arrange'] : isCode(sel.items[0]) ? ['code', 'arrange'] : ['text', 'arrange'], items: sel.items };
  const els = sel.elements();
  if (!els.length) return { panes: ['slide'], items: [app.current()].filter((s): s is Element => !!s) };
  if (selectedLines(app).length === els.length) return { panes: ['line', 'arrange'], items: els };
  if (selectedShapes(app).length) return { panes: els.some(hasText) ? ['shape', 'text', 'arrange'] : ['shape', 'arrange'], items: els };
  if (els.length > 1) return { panes: els.every((el) => el.matches(TEXT_ELEMENT) && hasText(el)) ? ['text', 'arrange'] : ['arrange'], items: els };
  const el = els[0];
  if (el.localName === 'table') return { panes: ['table', 'arrange'], items: els };
  if (selectedBackdrop(app) === el) return { panes: ['backdrop'], items: els };
  if (el.matches('.tikz')) return { panes: ['tikz', 'arrange'], items: els };
  const img = paneImageOf(app), video = paneVideoOf(app), qr = qrOf(app);
  if (img) return { panes: ['image', 'arrange'], items: [el, img] };
  if (video) return { panes: ['video', 'arrange'], items: [el, video] };
  if (qr) return { panes: ['qr', 'arrange'], items: [el, qr] };
  if (el.localName === 'pre' && isCode(el)) return { panes: ['code', 'arrange'], items: els };
  const surface = surfaceOf(app);
  if (surface) return { panes: ['surface', 'arrange'], items: [el, surface] };
  if (viewerOf(app) && !isPoster()) return { panes: ['viewer', 'arrange'], items: els };
  if (hasText(el)) return { panes: ['text', 'arrange'], items: els };
  return { panes: ['arrange'], items: els };
}

let shown: { key: string; items: readonly Element[]; panel: HTMLElement; root: HTMLElement; parts: Control[] } | null = null;

function paneOf(app: App, kind: PaneKind, run: Run, alone: boolean, sync: () => void): Control[] {
  switch (kind) {
    case 'slide': return slidePane(app, run);
    case 'table': return tablePane(app, run);
    case 'text': return textPane(app, run);
    case 'citation': return citationPane(app);
    case 'image': return imagePane(app, run);
    case 'video': return videoPane(app, run);
    case 'qr': return qrPane(app, run);
    case 'viewer': return viewerPane(app, run);
    case 'formula': return formulaPane(app, run);
    case 'code': return codePane(app, run);
    case 'surface': return surfacePane(app, run);
    case 'line': return linePane(app, run);
    case 'shape': return shapePane(app, run);
    case 'backdrop': return backdropPane(app, run);
    case 'tikz': return tikzPane(app);
    case 'arrange': return arrangePane(app, run, alone, sync);
  }
}

export function fillFormat(app: App, panel: HTMLElement): void {
  const { panes, items } = viewOf(app);
  const key = panes.join(',');
  const same = shown && shown.panel === panel && shown.key === key && panel.contains(shown.root) &&
    shown.items.length === items.length && shown.items.every((el, i) => el === items[i]);
  if (same && shown) {
    for (const p of shown.parts) p.sync();
    return;
  }
  for (const p of shown?.parts ?? []) p.flush?.();
  const root = make('div', 'ed-panes');
  const sync = () => {
    if (shown?.root === root) for (const p of shown.parts) p.sync();
  };
  const run = runner(app, () => {
    app.flush();
    sync();
  });
  const parts = panes.map((kind) => {
    const el = make('div');
    el.dataset.pane = kind;
    return group(el, paneOf(app, kind, run, panes.length === 1, sync));
  });
  root.append(...parts.map((p) => p.el));
  panel.replaceChildren(root);
  const lock: Control = { el: root, sync: () => lockFields(app, root) };
  shown = { key, items, panel, root, parts: [...parts, lock] };
  lock.sync();
}

function lockFields(app: App, root: HTMLElement): void {
  const on = lockedSelection(app);
  for (const el of root.querySelectorAll<HTMLInputElement>('input:not([data-command]), textarea, select, button:not([data-command], .ed-fold)')) {
    if (on && !el.disabled) {
      el.disabled = true;
      el.dataset.lockedOff = '';
    } else if (!on && el.dataset.lockedOff !== undefined) {
      el.disabled = false;
      delete el.dataset.lockedOff;
    }
  }
}

export function showFormat(app: App, kind: PaneKind): void {
  if (kind === 'arrange') openArrange();
  if (!app.commands.state('shell.format').checked) void app.commands.run('shell.format');
  const panel = document.getElementById('beeson-edit-panel-format');
  if (!panel || panel.hidden) return;
  fillFormat(app, panel);
  panel.querySelector(`[data-pane="${kind}"]`)?.scrollIntoView({ block: 'nearest' });
}

export function install(app: App): void {
  installStyle();
  installAlign(app);
  installFigure(app);
  for (const c of [...slideCommands(), ...sizeCommands()]) app.commands.define(c);
  let pending = false;
  document.addEventListener('selectionchange', () => {
    if (pending || !shown?.root.isConnected) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (shown?.root.isConnected) for (const p of shown.parts) p.sync();
    });
  });
}
