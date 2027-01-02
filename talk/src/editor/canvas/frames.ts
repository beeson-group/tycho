import type { App } from '../app.ts';
import { HOST } from '../app.ts';
import { injectStyle, make, touchOnly } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { lockEls } from '../commands/order.ts';
import type { Box, Guide, Handle, Spacing } from './snap.ts';
import { BY_ITSELF, CONTAINER, LINE, RESIZABLE, captionsOf, objectsOf, figureFrame, frameOf, frameRect, isTextSized, movableOf, orientedBox, pictureOf, sizedOf, toScreen } from './hit.ts';

export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];

export const view: {
  hover: Element | null;
  moving: Element[] | null;
  resizing: boolean;
  guides: Guide[];
  spacing: Spacing[];
  readout: { text: string; x: number; y: number; at: 'pointer' | 'frame' } | null;
  marquee: Box | null;
  held: HTMLElement | null;
  touch: boolean;
} = { hover: null, moving: null, resizing: false, guides: [], spacing: [], readout: null, marquee: null, held: null, touch: false };

export const xy = (x: number, y: number) => `x: ${Math.round(x)} px  y: ${Math.round(y)} px`;
export const wh = (w: number, h: number) => `w: ${Math.round(w)} px  h: ${Math.round(h)} px`;

const TOUCH = 44;
const CSS = `
.beeson-overlay { position: fixed; inset: 0; z-index: 51; pointer-events: none; }
.beeson-frame { position: fixed; pointer-events: none; box-sizing: border-box; border: 1px solid var(--ed-muted, var(--subtle, #bbb)); opacity: 0.3; }
.beeson-frame:where(.selected, .caret) { border: 1px solid #fff; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55), inset 0 0 0 1px rgba(0, 0, 0, 0.55); opacity: 1; }
.beeson-overlay [hidden] { display: none !important; }
.beeson-grip { position: fixed; width: 9px; height: 9px; margin: -5.5px 0 0 -5.5px; border-radius: 50%; border: 1px solid #444; background: #fff; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25); pointer-events: auto; touch-action: none; }
.beeson-frame.locked { opacity: 0.45; }
.beeson-grip.square { border-radius: 0; }
.beeson-grip.cut:is([data-handle=w], [data-handle=e]) { height: 26px; margin-top: -14px; border-radius: 4px; }
.beeson-grip.cut:is([data-handle=n], [data-handle=s]) { width: 26px; margin-left: -14px; border-radius: 4px; }
.beeson-grip.cut::after { content: ""; position: absolute; inset: -9px; }
.beeson-grip[data-handle=nw], .beeson-grip[data-handle=se] { cursor: nwse-resize; }
.beeson-grip[data-handle=ne], .beeson-grip[data-handle=sw] { cursor: nesw-resize; }
.beeson-grip[data-handle=n], .beeson-grip[data-handle=s] { cursor: ns-resize; }
.beeson-grip[data-handle=e], .beeson-grip[data-handle=w] { cursor: ew-resize; }
.beeson-handle, .beeson-lock { position: fixed; width: 22px; height: 22px; box-sizing: border-box; border-radius: 6px; border: 1px solid var(--ed-line, var(--line, #555)); background: var(--ed-panel, var(--bg, #000)); color: var(--ed-text, var(--text, #eee)); font: 14px/20px system-ui, sans-serif; display: grid; place-items: center; cursor: move; user-select: none; -webkit-user-select: none; pointer-events: auto; touch-action: none; }
.beeson-handle:hover, .beeson-handle:focus-visible, .beeson-lock:hover, .beeson-lock:focus-visible { border-color: var(--ed-text, var(--text, #eee)); outline: none; }
.beeson-handle svg, .beeson-lock svg { pointer-events: none; }
.beeson-overlay.touch :is(.beeson-handle, .beeson-lock) { width: ${TOUCH}px; height: ${TOUCH}px; border-radius: 12px; box-shadow: 0 1px 5px rgba(0, 0, 0, 0.13); -webkit-touch-callout: none; }
.beeson-overlay.touch .beeson-handle svg { width: 22px; height: 22px; rotate: 90deg; }
.beeson-overlay.touch .beeson-grip::after { content: ''; position: absolute; inset: -11px; }
.beeson-lock { cursor: default; touch-action: manipulation; }
.beeson-lock.closed { background: var(--ed-text, var(--text, #eee)); color: var(--ed-panel, var(--bg, #000)); }
.beeson-guide { position: fixed; background: var(--ed-guide); }
.beeson-guide.v { width: 1px; }
.beeson-guide.h { height: 1px; }
.beeson-gap { position: fixed; color: var(--ed-guide); }
.beeson-gap.h { margin-top: -3.5px; }
.beeson-gap.v { margin-left: -3.5px; }
.beeson-gap svg { display: block; overflow: visible; }
.beeson-offset { position: fixed; height: 22px; padding: 0 7px; box-sizing: border-box; border-radius: 5px; background: var(--ed-guide); color: #000; font: 600 12px/22px system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.beeson-offset.frame { transform: translateX(-100%); }
.beeson-marquee { position: fixed; box-sizing: border-box; border: 1px solid var(--deck-text); background: color-mix(in srgb, var(--deck-text) 12%, transparent); }
html.beeson-editing .reveal .beeson-movable:focus-visible { outline: 2px solid var(--deck-text); outline-offset: 6px; }
.beeson-cursor-shield { position: fixed; inset: 0; z-index: 99999; display: none; cursor: move; user-select: none; -webkit-user-select: none; }
html.beeson-dragging:not(.beeson-drawing-line) .beeson-cursor-shield { display: block; }
html.beeson-band, html.beeson-band .reveal * { cursor: move; }
html.beeson-editing .reveal .slides section img, html.beeson-editing .reveal .slides section video, html.beeson-editing .reveal .slides section .figure-box, html.beeson-editing .reveal .slides section .plate, html.beeson-editing .reveal .slides section .qr, html.beeson-editing .reveal .slides section .shape { cursor: move; }
html.beeson-editing .reveal .slides section .shape { pointer-events: auto; }
html.beeson-editing .reveal .slides section [data-locked]:is(img, video, .figure-box, .plate, .qr, .shape), html.beeson-editing .reveal .slides section [data-locked] :is(img, video, .qr) { cursor: default; }
html.beeson-playing :is(.beeson-overlay, .beeson-line-layer, .beeson-table-bars, .beeson-backdrop-cuts) { visibility: hidden !important; }
html.beeson-playing .reveal .slides, html.beeson-playing .reveal .slides * { caret-color: transparent !important; }
html.beeson-playing .reveal .beeson-movable:focus-visible { outline: none; }
`;

const previews = new Map<string, () => void>();
export const previewPlays = (): boolean => previews.size > 0;
export const stopPreviews = (): void => { for (const stop of [...previews.values()]) stop(); };
export function setPreview(app: App, kind: string, on: boolean, stop: () => void = () => {}): void {
  const was = previewPlays();
  if (on) previews.set(kind, stop);
  else previews.delete(kind);
  if (was === previewPlays()) return;
  document.documentElement.classList.toggle('beeson-playing', previewPlays());
  app.invalidate('selection');
}

const touchAdjustmentTarget = (d: HTMLElement): void => d.addEventListener('click', () => {});

const div = (className: string, parent: HTMLElement): HTMLDivElement => {
  const d = document.createElement('div');
  d.className = className;
  d.hidden = true;
  parent.append(d);
  return d;
};

const place = (d: HTMLElement, b: Box) => {
  d.hidden = false;
  Object.assign(d.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });
};

const grow = (b: Box, by: number): Box => ({ left: b.left - by, top: b.top - by, width: b.width + 2 * by, height: b.height + 2 * by });

export const growOf = (el: Element): number => (el.matches(RESIZABLE) || el.matches(CONTAINER) || el.matches('.backdrop') ? 0 : 6);

const angleOf = (el: Element): number => parseFloat(getComputedStyle(el).rotate) || 0;

const INSET = 8;

export function orientOf(el: Element, scale: number): { box: Box; deg: number } {
  if (captionsOf(el).length) {
    const whole = figureFrame(el);
    return { box: grow(whole.deg ? whole.box : frameRect(el), INSET), deg: whole.deg };
  }
  const pic = pictureOf(el);
  const deg = angleOf(el) + (pic === el ? 0 : angleOf(pic)) + (el.matches(RESIZABLE) && el.parentElement?.closest(CONTAINER) ? angleOf(el.parentElement.closest(CONTAINER) as Element) : 0);
  return deg ? { box: orientedBox(pic, scale, deg), deg } : { box: frameRect(el), deg: 0 };
}

function turned(box: Box, deg: number, x: number, y: number): { x: number; y: number } {
  if (!deg) return { x, y };
  const a = (deg * Math.PI) / 180;
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  return { x: cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), y: cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a) };
}

const outline = (b: Box, deg: number): Box => {
  const ps = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => turned(b, deg, b.left + u * b.width, b.top + v * b.height));
  const left = Math.min(...ps.map((q) => q.x)), top = Math.min(...ps.map((q) => q.y));
  return { left, top, width: Math.max(...ps.map((q) => q.x)) - left, height: Math.max(...ps.map((q) => q.y)) - top };
};

const joined = (a: Box, b: Box): Box => {
  const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top);
  return { left, top, width: Math.max(a.left + a.width, b.left + b.width) - left, height: Math.max(a.top + a.height, b.top + b.height) - top };
};

const HANDLE = 22;
const HANDLE_GAP = 10;
const TOUCH_GAP = 6;
const ROW_BAR = 24;
const ROW = 23;

export class Frames {
  readonly layer: HTMLDivElement;
  readonly shield = make('div', 'beeson-cursor-shield');
  readonly hoverFrame: HTMLDivElement;
  readonly handle: HTMLDivElement;
  readonly grips: Record<Handle, HTMLDivElement>;
  private readonly gripSets: Record<Handle, HTMLDivElement>[] = [];
  private members: (Element | null)[] = [];
  private readonly frames: HTMLDivElement[] = [];
  private readonly caret: HTMLDivElement;
  private readonly guides: HTMLDivElement[] = [];
  private readonly gaps: HTMLDivElement[] = [];
  readonly readout: HTMLDivElement;
  private readonly marquee: HTMLDivElement;
  private readonly locks: HTMLDivElement[] = [];
  private lockTargets: Element[][] = [];
  private columns = new Map<Element, Box>();
  private under = false;
  private readonly app: App;

  constructor(app: App) {
    injectStyle('frames', CSS);
    this.app = app;
    this.layer = document.createElement('div');
    this.layer.className = 'beeson-overlay';
    this.hoverFrame = div('beeson-frame', this.layer);
    this.frames.push(div('beeson-frame selected', this.layer));
    this.caret = div('beeson-frame caret', this.layer);
    this.guides.push(div('beeson-guide v', this.layer), div('beeson-guide h', this.layer));
    this.marquee = div('beeson-marquee', this.layer);
    this.grips = this.gripSet();
    this.handle = div('beeson-handle', this.layer);
    this.handle.append(icon('grip', 16));
    this.handle.title = 'Drag to move, double-click to put back, or nudge with the arrow keys';
    this.handle.tabIndex = 0;
    this.handle.setAttribute('role', 'button');
    this.handle.setAttribute('aria-label', 'Move the text element. Nudge it with the arrow keys, and put it back with Enter');
    this.readout = div('beeson-offset', this.layer);
  }

  private button(className: string, act: () => void): HTMLDivElement {
    const b = div(className, this.layer);
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.addEventListener('pointerdown', (ev) => ev.preventDefault());
    b.addEventListener('click', act);
    b.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      ev.stopPropagation();
      act();
    });
    return b;
  }

  private padlock(): HTMLDivElement {
    const n = this.locks.length;
    const b = this.button('beeson-lock', () => {
      const els = this.lockTargets[n];
      if (!els?.length) return;
      lockEls(this.app, els, !els.every((el) => el.hasAttribute('data-locked'))).catch((e) => this.app.fail(e));
    });
    this.locks.push(b);
    return b;
  }

  columnOf(el: Element): Box | null {
    return this.columns.get(el) ?? null;
  }

  private gripSet(): Record<Handle, HTMLDivElement> {
    const n = this.gripSets.length;
    const set = Object.fromEntries(HANDLES.map((h) => {
      const g = div('beeson-grip', this.layer);
      touchAdjustmentTarget(g);
      g.classList.toggle('square', this.app.platform === 'mac');
      g.dataset.handle = h;
      g.dataset.member = String(n);
      return [h, g];
    })) as Record<Handle, HTMLDivElement>;
    this.gripSets.push(set);
    return set;
  }

  memberOf(grip: Element): Element | null {
    return this.members[Number((grip as HTMLElement).dataset.member)] ?? null;
  }

  current(): Element | null {
    const active = document.activeElement instanceof Element ? document.activeElement : null;
    const editing = active?.closest(HOST) ?? null;
    return view.moving?.[0] ?? view.hover ?? movableOf(this.app, editing) ?? this.app.selection.only();
  }

  handled(): Element | null {
    return this.current() ?? (view.touch ? objectsOf(this.app, this.app.selection.elements()).find((el) => !el.hasAttribute('data-locked')) ?? null : null);
  }

  private beside(r: Box, el: Element): { left: number; top: number } {
    const v = this.app.stage.viewport;
    const up = r.top - TOUCH_GAP - TOUCH - (el.localName === 'table' ? ROW_BAR : 0), down = r.top + r.height + TOUCH_GAP;
    if (!view.moving) this.under = up < v.top && down + TOUCH <= v.bottom;
    const within = (at: number, from: number, to: number) => Math.max(from, Math.min(at, to - TOUCH));
    return { left: within(r.left + (r.width - TOUCH) / 2, v.left + TOUCH_GAP, v.right - TOUCH_GAP), top: within(this.under ? down : up, v.top + TOUCH_GAP, v.bottom - TOUCH_GAP) };
  }

  gripsOf(el: Element | null): 'live' | 'locked' | null {
    if (!el || !(this.app.selection.elements().includes(el) || el === this.caretElement())) return null;
    if (el.hasAttribute('data-locked')) return 'locked';
    return sizedOf(el).length || el.matches('.backdrop') ? 'live' : null;
  }

  private handles(el: Element): boolean {
    return !el.matches(LINE) && !(el.matches(BY_ITSELF) && !el.matches('tycho-viewer')) && !((sizedOf(el).length || el.matches('.backdrop')) && !isTextSized(el));
  }

  caretElement(): Element | null {
    if (this.app.selection.elements().length) return null;
    const active = document.activeElement instanceof Element ? document.activeElement : null;
    const el = movableOf(this.app, active?.closest(HOST) ?? null);
    return el && sizedOf(el).length ? el : null;
  }

  draw(): void {
    const app = this.app;
    const v = app.stage?.viewport;
    this.layer.classList.toggle('touch', view.touch);
    if (v) this.layer.style.clipPath = `inset(${v.top}px ${innerWidth - v.right}px ${innerHeight - v.bottom}px ${v.left}px)`;
    if (view.hover && !view.hover.isConnected) view.hover = null;
    const selected = app.selection.elements().filter((el) => el.isConnected);
    const words = document.activeElement?.closest('.reveal .slides section .shape [contenteditable="true"]')?.closest('.shape');
    if (!selected.length && words) selected.push(words);
    const caret = selected.length ? null : this.caretElement();
    if (caret) selected.push(caret);
    const scale = frameOf(app).scale;
    const orients = selected.map((el) => {
      const o = orientOf(el, scale);
      return { ...o, box: grow(o.box, growOf(el)) };
    });
    const boxes = orients.map((o) => o.box);
    while (this.frames.length < boxes.length) this.frames.push(div('beeson-frame selected', this.layer));
    this.frames.forEach((f, i) => {
      if (!boxes[i]) {
        f.hidden = true;
        return;
      }
      place(f, boxes[i]);
      f.style.rotate = orients[i].deg ? `${orients[i].deg}deg` : '';
      f.classList.toggle('locked', objectsOf(app, [selected[i]]).every((el) => el.hasAttribute('data-locked')));
    });
    const held = view.moving ? view.held : null;
    const host = app.hostOf(document.activeElement);
    const typed = host?.closest('.reveal .slides') && !host.closest('aside.notes') && !host.matches('td, th') && !selected.some((el) => el.contains(host)) ? host : null;
    this.caret.hidden = !typed;
    if (typed) place(this.caret, grow(typed.getBoundingClientRect(), 6));

    const gripped: { el: Element; grips: 'live' | 'locked'; box: Box; deg: number }[] = [];
    const still = !(view.moving && !view.resizing);
    if (still) selected.forEach((el, i) => {
      const grips = this.gripsOf(el);
      if (grips) gripped.push({ el, grips, box: boxes[i], deg: orients[i].deg });
    });
    while (this.gripSets.length < gripped.length) this.gripSet();
    this.members = this.gripSets.map((_, n) => gripped[n]?.el ?? null);
    this.gripSets.forEach((set, n) => {
      const m = gripped[n];
      const level = !!m && isTextSized(m.el);
      for (const h of HANDLES) {
        const g = set[h];
        if (!m || (level && (h === 'n' || h === 's'))) {
          g.hidden = true;
          continue;
        }
        const b = m.box, deg = m.deg;
        const at = turned(b, deg, h.includes('w') ? b.left : h.includes('e') ? b.left + b.width : b.left + b.width / 2, h.includes('n') ? b.top : h.includes('s') ? b.top + b.height : b.top + b.height / 2);
        g.hidden = m.grips === 'locked';
        const cursor = deg ? CURSORS[Math.round((((HANDLES.indexOf(h) * 45 + 225 + deg) % 360) + 360) % 360 / 45) % 4] : '';
        Object.assign(g.style, { left: `${at.x}px`, top: `${at.y}px`, ...(held ? {} : { cursor }) });
      }
    });

    const columns = view.moving ? [] : selected.map((el, i) => ({ el, at: outline(boxes[i], orients[i].deg), handled: this.handles(el) }));
    while (this.locks.length < columns.length) this.padlock();
    this.lockTargets = columns.map((f) => objectsOf(app, [f.el]));
    this.columns = new Map();
    const buttons: Box[] = [];
    this.locks.forEach((b, n) => {
      const f = columns[n];
      const closed = !!f && this.lockTargets[n].every((el) => el.hasAttribute('data-locked'));
      b.hidden = !f || (view.touch && !closed);
      if (!f || b.hidden) return;
      if (b.dataset.closed !== String(closed)) {
        b.dataset.closed = String(closed);
        b.classList.toggle('closed', closed);
        b.title = closed ? 'Unlock' : 'Lock';
        b.setAttribute('aria-label', b.title);
        b.replaceChildren(icon(closed ? 'lock' : 'unlock', 16));
      }
      if (view.touch) {
        const { left, top } = this.beside(f.at, f.el);
        Object.assign(b.style, { left: `${left}px`, top: `${top}px` });
        return;
      }
      const bar = f.el.localName === 'table' ? ROW_BAR : 0;
      const at = { left: f.at.left - HANDLE_GAP - HANDLE - bar, top: f.at.top + (f.handled ? ROW : 0), width: HANDLE, height: HANDLE };
      Object.assign(b.style, { left: `${at.left}px`, top: `${at.top}px` });
      buttons.push(at);
      this.columns.set(f.el, { left: at.left, top: f.at.top, width: HANDLE, height: at.top + HANDLE - f.at.top });
    });

    if (!view.moving && app.stage) {
      const points = gripped.flatMap((m) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => turned(m.box, m.deg, m.box.left + u * m.box.width, m.box.top + v * m.box.height)));
      for (const b of buttons) points.push({ x: b.left, y: b.top }, { x: b.left + b.width, y: b.top + b.height });
      const inSlide = points.map((p) => app.stage.toSlide(p));
      app.stage.setReach(inSlide.length ? { left: Math.min(...inSlide.map((p) => p.x)), top: Math.min(...inSlide.map((p) => p.y)), right: Math.max(...inSlide.map((p) => p.x)), bottom: Math.max(...inSlide.map((p) => p.y)) } : null);
    }
    const hot = this.handled();
    const framed = hot && selected.includes(hot);
    this.hoverFrame.hidden = !hot || !!framed || !!view.moving;
    if (hot && !framed && !view.moving) place(this.hoverFrame, grow(frameRect(hot), 6));
    this.handle.hidden = !hot || hot.hasAttribute('data-locked')
      || (view.touch ? hot.matches(`${LINE}, .backdrop`) || !selected.some((el) => el === hot || el.contains(hot)) : (hot.matches(BY_ITSELF) && !hot.matches('tycho-viewer')) || (!!this.gripsOf(hot) && !isTextSized(hot)));
    if (!this.handle.hidden && view.touch && hot) {
      const { left, top } = this.beside(orients.map((o) => outline(o.box, o.deg)).reduce(joined), hot);
      Object.assign(this.handle.style, { left: `${left}px`, top: `${top}px` });
    } else if (!this.handle.hidden && hot) {
      const o = orientOf(hot, scale);
      const r = outline(grow(o.box, 6), o.deg);
      const bar = hot.localName === 'table' ? ROW_BAR : 0;
      Object.assign(this.handle.style, { left: `${r.left - HANDLE_GAP - HANDLE - bar}px`, top: `${r.top}px` });
    }
    this.drawGuides();
    if (view.marquee) place(this.marquee, view.marquee);
    else this.marquee.hidden = true;
    const out = view.readout;
    this.readout.hidden = !out;
    if (out) {
      this.readout.textContent = out.text;
      this.readout.classList.toggle('frame', out.at === 'frame');
      Object.assign(this.readout.style, { left: `${out.x}px`, top: `${out.y}px` });
      const v = this.app.stage.viewport, r = this.readout.getBoundingClientRect();
      const pointer = out.at === 'pointer';
      let dx = pointer && r.right > v.right ? -(r.width + 28) : 0, dy = pointer && r.bottom > v.bottom ? -(r.height + 36) : 0;
      dx += Math.max(v.left - (r.left + dx), Math.min(0, v.right - (r.right + dx)));
      dy += Math.max(v.top - (r.top + dy), Math.min(0, v.bottom - (r.bottom + dy)));
      if (dx || dy) Object.assign(this.readout.style, { left: `${out.x + dx}px`, top: `${out.y + dy}px` });
    }
  }

  private drawGuides(): void {
    const f = frameOf(this.app);
    const lines = { v: view.guides.filter((g) => g.axis === 'x'), h: view.guides.filter((g) => g.axis === 'y') };
    const used = { v: 0, h: 0 };
    const take = (cls: 'v' | 'h') => {
      const pool = this.guides.filter((d) => d.classList.contains(cls));
      const d = pool[used[cls]++] ?? div(`beeson-guide ${cls}`, this.layer);
      if (!this.guides.includes(d)) this.guides.push(d);
      return d;
    };
    for (const g of lines.v) place(take('v'), { ...toScreen(f, { left: g.at, top: g.from, width: 0, height: g.to - g.from }), width: 1 });
    for (const g of lines.h) place(take('h'), { ...toScreen(f, { left: g.from, top: g.at, width: g.to - g.from, height: 0 }), height: 1 });
    for (const cls of ['v', 'h'] as const) this.guides.filter((d) => d.classList.contains(cls)).slice(used[cls]).forEach((d) => (d.hidden = true));
    let n = 0;
    for (const s of view.spacing) {
      for (const gap of s.gaps) {
        const d = this.gaps[n] ?? div('beeson-gap', this.layer);
        if (!this.gaps.includes(d)) this.gaps.push(d);
        n++;
        d.className = `beeson-gap ${s.axis === 'x' ? 'h' : 'v'}`;
        const b = s.axis === 'x' ? toScreen(f, { left: gap.from, top: gap.at, width: gap.to - gap.from, height: 0 }) : toScreen(f, { left: gap.at, top: gap.from, width: 0, height: gap.to - gap.from });
        place(d, s.axis === 'x' ? { ...b, height: 7 } : { ...b, width: 7 });
        const len = Math.round(s.axis === 'x' ? b.width : b.height);
        const key = `${s.axis}${len}`;
        if (d.dataset.mark !== key) {
          d.dataset.mark = key;
          const h = Math.round(Math.min(6, len / 3) * 10) / 10;
          const pt = (u: number, v: number) => (s.axis === 'x' ? `${u},${v}` : `${v},${u}`);
          const [w, ht] = s.axis === 'x' ? [len, 7] : [7, len];
          d.innerHTML = `<svg width="${w}" height="${ht}" aria-hidden="true"><path d="M${pt(0, 3.5)}L${pt(len, 3.5)}" stroke="currentColor"/><path d="M${pt(0, 3.5)}L${pt(h, 0.5)}L${pt(h, 6.5)}ZM${pt(len, 3.5)}L${pt(len - h, 0.5)}L${pt(len - h, 6.5)}Z" fill="currentColor"/></svg>`;
        }
      }
    }
    this.gaps.slice(n).forEach((d) => (d.hidden = true));
  }
}

let installed: Frames | null = null;

export function overlay(): Frames {
  if (!installed) throw new Error('the frames are not installed');
  return installed;
}

export function install(app: App): void {
  const frames = new Frames(app);
  installed = frames;
  document.body.append(frames.layer, frames.shield);
  app.selection.listen(() => {
    if (!view.moving) view.readout = null;
    frames.draw();
  });
  app.onRefresh(['content', 'selection', 'slide', 'structure', 'layout', 'live'], () => frames.draw());
  app.listen('resize', () => frames.draw());
  let pressed: Element | null = null;
  view.touch = touchOnly();
  window.addEventListener('pointerdown', (ev) => {
    pressed = ev.target instanceof Element ? ev.target : null;
    view.touch = ev.pointerType === 'touch';
    if (view.touch && !(pressed && frames.handle.contains(pressed))) view.hover = null;
  }, true);
  window.addEventListener('dblclick', (ev) => {
    if (ev.target !== frames.shield.parentElement) return;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    let el = pressed;
    while (el && !el.contains(under)) el = el.parentElement;
    if (el !== ev.target) el?.dispatchEvent(new MouseEvent('dblclick', ev));
  }, true);
}
