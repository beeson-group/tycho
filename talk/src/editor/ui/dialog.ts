import type { App } from '../app.ts';
import { injectStyle, make } from './dom.ts';

export type DialogButton = { label: string; value: string; title?: string; primary?: boolean };
export type DialogOptions = { title: string; text?: string; body?: HTMLElement; buttons: DialogButton[]; className?: string; dismissable?: boolean; stay?: string[]; onButton?: (value: string) => void };

const CSS = `
dialog.beeson-edit-dialog { --sheet: var(--ed-panel); --sheet-line: var(--ed-menu-line); box-sizing: border-box; width: min(460px, calc(100vw - 32px)); max-height: calc(100vh - 104px); margin: 88px auto auto; padding: 20px 22px 18px; border: 1px solid var(--sheet-line); border-radius: 12px; background: var(--sheet); color: var(--ed-text); font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.32), 0 2px 8px rgba(0, 0, 0, 0.14); overflow: auto; }
dialog.beeson-edit-dialog[hidden] { display: none; }
dialog.beeson-edit-dialog::backdrop { background: rgba(0, 0, 0, 0.36); }
dialog.beeson-edit-dialog[open] { animation: beeson-sheet-in 160ms ease-out; }
dialog.beeson-edit-dialog[open]::backdrop { animation: beeson-scrim-in 160ms ease-out; }
@keyframes beeson-sheet-in { from { opacity: 0; transform: translateY(-10px); } }
@keyframes beeson-scrim-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { dialog.beeson-edit-dialog[open], dialog.beeson-edit-dialog[open]::backdrop { animation: none; } }
@media (prefers-color-scheme: dark) {
  dialog.beeson-edit-dialog { --sheet: #313133; --sheet-line: rgba(255, 255, 255, 0.16); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6), 0 0 0 0.5px rgba(0, 0, 0, 0.8); }
  dialog.beeson-edit-dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
}
dialog.beeson-edit-dialog h3 { margin: 0 0 6px; font: 600 14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; }
dialog.beeson-edit-dialog p { margin: 0 0 16px; color: var(--ed-muted); }
dialog.beeson-edit-dialog ul { margin: 0 0 16px; padding-left: 18px; max-height: 50vh; overflow-y: auto; color: var(--ed-muted); }
dialog.beeson-edit-dialog code { font: 12px/1.45 ui-monospace, Menlo, Consolas, monospace; color: var(--ed-text); word-break: break-all; }
dialog.beeson-edit-dialog .row { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
dialog.beeson-edit-dialog .row button { font: inherit; min-width: 72px; padding: 4px 14px; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--ed-control); color: var(--ed-text); cursor: default; white-space: nowrap; box-shadow: 0 0.5px 1px rgba(0, 0, 0, 0.12); }
dialog.beeson-edit-dialog .row button:hover { filter: brightness(0.97); }
dialog.beeson-edit-dialog .row button.primary { border-color: transparent; background: var(--ed-ink); color: var(--ed-on-ink); }
dialog.beeson-edit-dialog .row button:is(:disabled, [aria-disabled="true"]) { opacity: 0.4; }
dialog.beeson-edit-dialog .row button[hidden] { display: none; }
dialog.beeson-edit-dialog button:focus-visible { outline: 3px solid var(--ed-focus); outline-offset: 1px; }
dialog.beeson-edit-dialog :is(input, select, textarea):focus-visible { outline: 3px solid var(--ed-focus); outline-offset: 0; }
dialog.beeson-edit-dialog.form label { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }
dialog.beeson-edit-dialog.form input[inputmode="decimal"] { width: 7ch; font: inherit; font-variant-numeric: tabular-nums; padding: 2px 6px; border: 1px solid var(--ed-control-line, var(--ed-line)); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); }
dialog.beeson-edit-dialog .beeson-export-mode { display: flex; align-items: center; gap: 12px; margin: 0 0 16px; }
dialog.beeson-edit-dialog .beeson-export-mode[hidden] { display: none; }
dialog.beeson-edit-dialog .beeson-export-mode .label { flex: 0 0 auto; font-weight: 500; color: var(--ed-text); }
dialog.beeson-edit-dialog .beeson-export-mode .seg { display: flex; flex: 1; min-width: 0; padding: 2px; border-radius: 7px; background: var(--ed-pressed); }
dialog.beeson-edit-dialog .beeson-export-mode .seg button { position: relative; flex: 1; min-width: 0; min-height: 28px; padding: 0 10px; border: 0; border-radius: 5px; background: transparent; color: var(--ed-text); display: flex; align-items: center; justify-content: center; gap: 6px; font: 500 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; cursor: default; }
dialog.beeson-edit-dialog .beeson-export-mode .seg button[aria-checked="true"] { background: var(--ed-select); color: var(--ed-on-select); }
dialog.beeson-edit-dialog .beeson-export-mode .seg button:not(:disabled):not([aria-checked="true"]):hover { background: var(--ed-hover); }
dialog.beeson-edit-dialog .beeson-export-mode .seg button:disabled { opacity: 0.4; }
dialog.beeson-edit-dialog .command { margin: 0 0 16px; padding: 8px 10px; border-radius: 6px; background: var(--ed-pressed); }
dialog.beeson-edit-dialog .status { width: 0; min-width: 100%; height: 1.4em; margin: 0 0 16px; line-height: 1.4em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (pointer: coarse), (hover: none) {
  dialog.beeson-edit-dialog .beeson-export-mode .seg button { min-height: 36px; }
}
[data-beside] { --arrow: 50%; }
[data-beside]::before { content: ""; position: absolute; width: 12px; height: 12px; box-sizing: border-box; background: inherit; border: 0 solid; border-color: inherit; transform: rotate(45deg); pointer-events: none; }
[data-beside="below"]::before { top: -7px; left: calc(var(--arrow) - 6px); border-width: 1px 0 0 1px; }
[data-beside="above"]::before { bottom: -7px; left: calc(var(--arrow) - 6px); border-width: 0 1px 1px 0; }
[data-beside="right"]::before { left: -7px; top: calc(var(--arrow) - 6px); border-width: 0 0 1px 1px; }
[data-beside="left"]::before { right: -7px; top: calc(var(--arrow) - 6px); border-width: 1px 1px 0 0; }
`;

const FOCUSABLE = 'button:not([disabled]):not([hidden]):not([tabindex="-1"]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]):not([hidden]), .cm-content, [tabindex]:not([tabindex="-1"])';

let returnPressesDefault = false;

export function trapTab(root: HTMLElement, ev: KeyboardEvent): void {
  const list = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0 || el === document.activeElement);
  ev.preventDefault();
  if (!list.length) return;
  const at = list.indexOf(document.activeElement as HTMLElement);
  const next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at + 1) % list.length;
  list[next].focus();
}

export class Dialog {
  readonly el = make('dialog', 'beeson-edit-dialog') as HTMLDialogElement;
  readonly heading = make('h3');
  readonly text = make('p');
  readonly row = make('div', 'row');
  readonly buttons = new Map<string, HTMLButtonElement>();
  private done: ((value: string | null) => void) | null = null;
  private back: HTMLElement | null = null;
  private readonly options: DialogOptions;

  constructor(options: DialogOptions) {
    this.options = options;
    if (options.className) this.el.classList.add(...options.className.split(' '));
    this.el.hidden = true;
    this.el.setAttribute('aria-modal', 'true');
    this.heading.id = `beeson-edit-dialog-${Math.random().toString(36).slice(2, 8)}`;
    this.el.setAttribute('aria-labelledby', this.heading.id);
    this.heading.textContent = options.title;
    this.el.append(this.heading);
    if (options.text !== undefined) {
      this.text.textContent = options.text;
      this.el.append(this.text);
    }
    if (options.body) this.el.append(options.body);
    this.setButtons(options.buttons);
    this.el.append(this.row);
    this.el.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (options.dismissable !== false) this.close(null);
    });
    this.el.addEventListener('close', () => {
      if (this.done && !this.el.open) this.close(null);
    });
    this.el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (options.dismissable !== false) this.close(null);
      } else if (ev.key === 'Tab') trapTab(this.el, ev);
      else if (ev.key === 'Enter' && !ev.isComposing && (returnPressesDefault || ev.target instanceof HTMLInputElement)) {
        const primary = this.row.querySelector<HTMLButtonElement>('button.primary:not(:disabled)');
        if (!primary && !(returnPressesDefault && ev.target instanceof HTMLButtonElement)) return;
        ev.preventDefault();
        ev.stopPropagation();
        primary?.click();
      }
      else if ((ev.key === 'Enter' || ev.key === ' ') && ev.target instanceof HTMLButtonElement) ev.stopPropagation();
    });
    document.body.append(this.el);
  }

  setButtons(buttons: DialogButton[]): void {
    this.buttons.clear();
    this.row.replaceChildren(...buttons.map((b) => {
      const el = make('button', b.primary ? 'primary' : '', b.label);
      el.type = 'button';
      el.value = b.value;
      if (b.title) el.title = b.title;
      el.addEventListener('click', () => {
        if (!this.options.stay?.includes(b.value)) this.close(b.value);
        this.options.onButton?.(b.value);
      });
      this.buttons.set(b.value, el);
      return el;
    }));
  }

  get shown(): boolean {
    return this.el.open;
  }

  open(focus?: string, back?: HTMLElement | null): Promise<string | null> {
    if (this.el.open) return new Promise((resolve) => this.chain(resolve));
    this.back = back ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    this.el.hidden = false;
    try {
      this.el.showModal();
    } catch {
      this.el.show();
    }
    const target = (focus && this.buttons.get(focus)) || this.el.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus({ preventScroll: true });
    return new Promise((resolve) => {
      this.done = resolve;
    });
  }

  private chain(resolve: (value: string | null) => void): void {
    const prev = this.done;
    this.done = (v) => {
      prev?.(v);
      resolve(v);
    };
  }

  close(value: string | null): void {
    if (!this.el.open && this.el.hidden) return;
    if (this.el.open) this.el.close();
    this.el.hidden = true;
    const done = this.done;
    this.done = null;
    const back = this.back;
    this.back = null;
    if (back?.isConnected && !back.closest('[hidden], [inert]')) back.focus({ preventScroll: true });
    done?.(value);
  }
}

export async function ask(options: DialogOptions, focus?: string): Promise<string | null> {
  const d = new Dialog(options);
  try {
    return await d.open(focus);
  } finally {
    d.el.remove();
  }
}

export const host = (): HTMLElement => document.querySelector<HTMLElement>('dialog.beeson-edit-dialog[open]') ?? document.body;

export type ExportMode = 'dark' | 'light';
export type ModePicker = {
  el: HTMLElement;
  get(): ExportMode;
  set(mode: ExportMode): void;
  setDisabled(disabled: boolean): void;
};

export const currentMode = (): ExportMode => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

const SVG = 'http://www.w3.org/2000/svg';
const modeGlyph = (mode: ExportMode): SVGSVGElement => {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M10 3.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z');
  path.setAttribute('fill', mode === 'dark' ? 'currentColor' : 'none');
  if (mode === 'light') {
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
  }
  svg.append(path);
  return svg;
};

export function modePicker(initial: ExportMode = currentMode(), onChange?: (mode: ExportMode) => void): ModePicker {
  let value: ExportMode = initial;
  const el = make('div', 'beeson-export-mode');
  const label = make('span', 'label', 'Mode');
  label.id = `beeson-export-mode-${Math.random().toString(36).slice(2, 8)}`;
  const seg = make('div', 'seg');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-labelledby', label.id);
  const options: { mode: ExportMode; text: string; button: HTMLButtonElement }[] = [
    { mode: 'dark', text: 'Dark', button: make('button') },
    { mode: 'light', text: 'Light', button: make('button') },
  ];
  const sync = () => {
    for (const o of options) {
      const on = o.mode === value;
      o.button.setAttribute('aria-checked', String(on));
      o.button.tabIndex = on ? 0 : -1;
    }
  };
  const choose = (mode: ExportMode, moveFocus = false) => {
    const changed = mode !== value;
    value = mode;
    sync();
    if (moveFocus) options.find((o) => o.mode === mode)?.button.focus();
    if (changed) onChange?.(mode);
  };
  for (const o of options) {
    o.button.type = 'button';
    o.button.setAttribute('role', 'radio');
    o.button.dataset.mode = o.mode;
    o.button.append(modeGlyph(o.mode), make('span', '', o.text));
    o.button.addEventListener('click', () => choose(o.mode));
    seg.append(o.button);
  }
  seg.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) return;
    if (options.some((o) => o.button.disabled)) return;
    ev.preventDefault();
    choose(value === 'dark' ? 'light' : 'dark', true);
  });
  sync();
  el.append(label, seg);
  return {
    el,
    get: () => value,
    set: (mode) => {
      value = mode;
      sync();
    },
    setDisabled: (disabled) => {
      for (const o of options) o.button.disabled = disabled;
    },
  };
}

export type Side = 'below' | 'above' | 'right' | 'left';

export type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Bounds = { left?: number; top?: number; width: number; height: number };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
const meets = (a: { left: number; top: number; right: number; bottom: number }, b: Box) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

export function besidePlace(t: Box, w: number, h: number, view: Bounds, sides: Side[] = ['below', 'above', 'right', 'left'], gap = 10, margin = 8, avoid: Box[] = [], at: Box = t): { x: number; y: number; side: Side | null; arrow: number } {
  const x0 = view.left ?? 0;
  const y0 = view.top ?? 0;
  const x1 = x0 + view.width;
  const y1 = y0 + view.height;
  const room: Record<Side, number> = {
    below: y1 - margin - (t.bottom + gap) - h,
    above: t.top - gap - h - margin - y0,
    right: x1 - margin - (t.right + gap) - w,
    left: t.left - gap - w - margin - x0,
  };
  const across = (side: Side) => side === 'below' || side === 'above';
  const place = (side: Side, cross: number, far = false) => {
    let x = cross;
    let y = cross;
    if (across(side)) y = side === 'below' ? (far ? y1 - margin - h : t.bottom + gap) : far ? y0 + margin : t.top - gap - h;
    else x = side === 'right' ? (far ? x1 - margin - w : t.right + gap) : far ? x0 + margin : t.left - gap - w;
    x = clamp(x, x0 + margin, x1 - w - margin);
    y = clamp(y, y0 + margin, y1 - h - margin);
    const arrow = across(side) ? clamp(at.left + at.width / 2 - x, 18, w - 18) : clamp(at.top + at.height / 2 - y, 18, h - 18);
    return { x, y, arrow };
  };
  const crosses = (side: Side): number[] => {
    const a = across(side);
    const size = a ? w : h;
    const [lo, hi] = a ? [t.left, t.right] : [t.top, t.bottom];
    const out = [a ? at.left + at.width / 2 - w / 2 : at.top + at.height / 2 - h / 2, lo, hi - size];
    for (const b of avoid) out.push(a ? b.left - gap - size : b.top - gap - size, a ? b.right + gap : b.bottom + gap);
    return out.filter((c) => c < hi && c + size > lo);
  };
  const covers = (p: { x: number; y: number }) => avoid.reduce((sum, b) => {
    const dx = Math.min(p.x + w, b.right) - Math.max(p.x, b.left);
    const dy = Math.min(p.y + h, b.bottom) - Math.max(p.y, b.top);
    return dx > 0.5 && dy > 0.5 ? sum + dx * dy : sum;
  }, 0);
  const fits = sides.filter((s) => room[s] >= 0);
  let best: { x: number; y: number; arrow: number; side: Side; cost: number } | null = null;
  for (const side of fits) {
    for (const far of [false, true]) {
      for (const cross of crosses(side)) {
        const p = place(side, cross, far);
        const cost = covers(p);
        if (!cost) return { ...p, side };
        if (!best || cost < best.cost) best = { ...p, side, cost };
      }
    }
  }
  if (best) return { x: best.x, y: best.y, arrow: best.arrow, side: best.side };
  const side = sides.reduce((a, b) => (room[b] > room[a] ? b : a));
  return { ...place(side, crosses(side)[0] ?? (across(side) ? at.left + at.width / 2 - w / 2 : at.top + at.height / 2 - h / 2)), side: null };
}

const boxOf = (r: { left: number; top: number; right: number; bottom: number }): Box => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.right - r.left, height: r.bottom - r.top });

const TEXT = 'h1, h2, h3, h4, p, ul, ol, dl, table, pre, blockquote, div.math, figcaption, .caption, .foot';

export function inkBoxes(el: Element): Box[] {
  const out: Box[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n instanceof Element ? (n.localName === 'mjx-container' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) : (n as Text).data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      const ink = n.firstElementChild ?? n;
      for (const r of ink.getClientRects()) if (r.width && r.height) out.push(boxOf(r));
      continue;
    }
    if (n.parentElement?.closest('mjx-container')) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width && r.height) out.push(boxOf(r));
  }
  return out;
}

export function slideInk(slide: Element | null): Box[] {
  if (!slide) return [];
  return [...slide.querySelectorAll(TEXT)].filter((el) => !el.parentElement?.closest(TEXT) && !el.closest('aside.notes')).flatMap(inkBoxes);
}

export function canvasView(app: App, t: Box): Bounds {
  const v = app.stage?.viewport;
  const within = v && t.left >= v.left && t.right <= v.right && t.top >= v.top && t.bottom <= v.bottom;
  return within ? v : { left: 0, top: 0, width: innerWidth, height: innerHeight };
}

export type Beside = { sides?: Side[]; gap?: number; view?: () => Bounds; avoid?: () => Box[]; at?: () => Box };

export function placeBeside(pop: HTMLElement, target: Box | DOMRectReadOnly, options: Beside = {}): Side | null {
  const t = boxOf(target);
  const view = options.view?.() ?? { width: innerWidth, height: innerHeight };
  const p = besidePlace(t, pop.offsetWidth, pop.offsetHeight, view, options.sides, options.gap ?? 12, 8, options.avoid?.() ?? [], options.at?.() ?? t);
  pop.style.left = `${Math.round(p.x)}px`;
  pop.style.top = `${Math.round(p.y)}px`;
  if (p.side) {
    pop.dataset.beside = p.side;
    pop.style.setProperty('--arrow', `${Math.round(p.arrow)}px`);
  } else delete pop.dataset.beside;
  return p.side;
}

export function popoverBeside(app: App, pop: HTMLElement, target: Element, options: { sides?: Side[]; at?: Box } = {}): () => void {
  const t = boxOf(target.getBoundingClientRect());
  const avoid = slideInk(app.current());
  const view = canvasView(app, t);
  return keepBeside(pop, () => t, { sides: options.sides, view: () => view, avoid: () => avoid, at: options.at ? () => options.at! : undefined });
}

export function keepBeside(pop: HTMLElement, target: () => Box | DOMRectReadOnly, options: Beside = {}): () => void {
  const place = () => {
    if (pop.isConnected) placeBeside(pop, target(), options);
  };
  place();
  const watch = new ResizeObserver(place);
  watch.observe(pop);
  return () => watch.disconnect();
}

export function install(app: App): void {
  injectStyle('dialog', CSS);
  returnPressesDefault = app.platform === 'mac';
}
