import { resizeBox, type Handle } from '../../../src/editor/canvas/snap.ts';
import { mountQr } from '../../../src/qr.ts';
import { mountShapes } from '../../../src/shapes.ts';
import type { Kind } from './bodies.ts';
import figureDark from './family-7-apoapsis-rotating-dark.svg';
import figureLight from './family-7-apoapsis-rotating-light.svg';
import type { Box } from './editor.ts';
import { clamp, kepler } from './kepler.ts';
import { Panel } from './panel.ts';

type Spot = { x: number; y: number };
type Thing = Spot & { el: HTMLElement; kind: Kind | 'diagram'; scale: number; home: (() => Spot) | null; share: Spot };
type Snap = (...pairs: [number[], number[]][]) => { by: number; line: number | null };
type Hosts = {
  snapped: Snap;
  frame: () => Box;
  parts: () => DOMRect[];
  focus: () => Spot;
  eccentricity: () => number;
  defaultTex: string;
  formula: (text: string) => Promise<HTMLElement>;
  spare: (ev: PointerEvent) => boolean;
  changed: (done: boolean) => void;
  edited: () => void;
  removed: (kind: Kind) => void;
  diagram: { box: () => Box; move: (x: number, y: number) => void; grow: (scale: number) => number };
};

const DEFAULT = 'https://github.com/beeson-group/tycho/commit/b555f90ad';
const KEPLER_ROWS = [60, 120, 180];
const CORNERS: Handle[] = ['nw', 'ne', 'sw', 'se'];
const ALL_HANDLES: Handle[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se'];
const MIN_SHAPE = 24;
const degrees = (angle: number) => ((angle * 180) / Math.PI).toFixed(2).padStart(6, '0');

let mediaCache: HTMLImageElement[] | null = null;
let mediaReady: Promise<void> | null = null;
let mediaRatio = 6 / 5;

export function preloadMedia(): Promise<void> {
  if (!mediaReady) {
    mediaCache = [figureDark, figureLight].map((src) => {
      const img = new Image();
      img.src = src;
      return img;
    });
    mediaReady = Promise.all(
      mediaCache.map((img) =>
        img
          .decode()
          .then(() => {
            if (img.naturalWidth && img.naturalHeight) mediaRatio = img.naturalWidth / img.naturalHeight;
          })
          .catch(() => {}),
      ),
    ).then(() => {});
  }
  return mediaReady;
}

const grips = (handles: Handle[] = CORNERS) =>
  handles.map((handle) => {
    const b = document.createElement('b');
    b.dataset.handle = handle;
    return b;
  });

export class Objects {
  private readonly things: Thing[] = [];
  private readonly host: HTMLElement;
  private readonly guides: HTMLElement[];
  private readonly with: Hosts;
  private readonly diagram: Thing;
  private readonly panel: Panel;
  private chosen: Thing | null = null;
  private moving = false;

  constructor(host: HTMLElement, guides: HTMLElement[], panel: HTMLElement, hosts: Hosts) {
    this.host = host;
    this.panel = new Panel(panel, hosts.edited, () => this.chosen?.el.focus({ preventScroll: true }), hosts.formula);
    this.guides = guides;
    this.with = hosts;
    addEventListener(
      'pointerdown',
      (ev) => {
        if (!(ev.target instanceof Element && ev.target.closest('.object, #panel')) && !this.with.spare(ev)) this.select(null);
      },
      true,
    );
    addEventListener('keydown', (ev) => {
      const { chosen } = this;
      if ((ev.key !== 'Delete' && ev.key !== 'Backspace') || !chosen || chosen === this.diagram || ev.target instanceof HTMLTextAreaElement) return;
      ev.preventDefault();
      this.remove(chosen);
    });
    const el = document.createElement('div');
    el.className = 'object diagram';
    el.tabIndex = -1;
    el.setAttribute('aria-label', 'Diagram');
    el.append(...Array.from({ length: 4 }, () => document.createElement('u')), ...grips());
    host.append(el);
    this.diagram = { el, kind: 'diagram', x: 0, y: 0, scale: 1, home: null, share: { x: 0, y: 0 } };
    this.things.push(this.diagram);
    this.listen(this.diagram);
  }

  layout() {
    const { x, y, w, h } = this.with.frame();
    Object.assign(this.guides[0].style, { top: `${y}px`, height: `${h}px` });
    Object.assign(this.guides[1].style, { left: `${x}px`, width: `${w}px` });
    for (const thing of this.things) {
      if (thing === this.diagram) continue;
      if (thing.kind === 'shape') {
        const content = thing.el.querySelector<HTMLElement>('.content')!;
        if (content.style.width) content.style.width = `${Math.min(parseFloat(content.style.width), Math.max(MIN_SHAPE, w - 16))}px`;
        if (content.style.height) content.style.height = `${Math.min(parseFloat(content.style.height), Math.max(MIN_SHAPE, h - 16))}px`;
        mountShapes(content);
      }
      Object.assign(thing, thing.home?.() ?? { x: x + thing.share.x * w, y: y + thing.share.y * h });
      this.seat(thing);
    }
    this.surround();
  }

  surround() {
    const { el } = this.diagram,
      { x, y, w, h } = this.with.diagram.box();
    Object.assign(this.diagram, { x: x + w / 2, y: y + h / 2 });
    Object.assign(el.style, { width: `${w}px`, height: `${h}px`, transform: `translate(${x}px, ${y}px)` });
  }

  hold() {
    this.select(this.diagram);
  }

  get boxes() {
    return this.things.filter((thing) => thing !== this.diagram).map(({ el }) => el.getBoundingClientRect());
  }

  add(kind: Kind, x: number, y: number, calm: boolean, home: Thing['home'] = null) {
    const el = document.createElement('div'),
      content = document.createElement('div');
    el.className = 'object';
    el.dataset.kind = kind;
    el.tabIndex = 0;
    content.className = 'content';
    el.append(content, ...grips(kind === 'shape' ? ALL_HANDLES : CORNERS));
    this.fill(kind, content);
    this.host.append(el);
    const thing: Thing = { el, kind, x, y, scale: 1, home, share: { x: 0, y: 0 } };
    this.things.push(thing);
    this.listen(thing);
    this.seat(thing);
    if (!calm || !home) this.select(thing);
    if (!calm)
      content.animate(
        [
          { opacity: 0, transform: 'scale(0.35)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 420, easing: 'cubic-bezier(0.2, 1.25, 0.35, 1)' },
      );
    if (kind === 'text' && matchMedia('(pointer: fine)').matches) this.write(thing, true);
    this.with.changed(true);
    return el;
  }

  private fill(kind: Kind, content: HTMLElement) {
    if (kind === 'text') {
      content.textContent = 'You';
      content.contentEditable = 'plaintext-only';
      content.spellcheck = false;
      content.setAttribute('role', 'textbox');
      content.setAttribute('aria-label', 'Text');
    } else if (kind === 'formula') {
      const initial = this.with.defaultTex;
      content.dataset.tex = initial;
      void this.with.formula(initial).then((node) => {
        if (!content.isConnected || content.dataset.tex !== initial) return;
        content.replaceChildren(node);
        const thing = this.things.find((each) => each.el.contains(content));
        if (thing) this.seat(thing);
        this.with.changed(true);
      });
    } else if (kind === 'media') {
      void preloadMedia();
      for (const [cls, src] of [
        ['for-dark', figureDark],
        ['for-light', figureLight],
      ] as const) {
        const img = document.createElement('img');
        img.className = cls;
        img.src = src;
        img.alt = 'Orbit family';
        img.draggable = false;
        content.append(img);
      }
    } else if (kind === 'qr') {
      const code = document.createElement('div');
      code.className = 'qr';
      code.dataset.qr = DEFAULT;
      content.append(code);
      requestAnimationFrame(() => {
        mountQr(content);
        this.with.changed(true);
      });
    } else if (kind === 'shape') {
      content.classList.add('shape', 'rounded');
      mountShapes(content);
    } else if (kind === 'table') {
      const table = document.createElement('table'),
        e = this.with.eccentricity(),
        row = (tag: 'th' | 'td', cells: string[]) => {
          const tr = table.insertRow();
          for (const cell of cells) tr.append(Object.assign(document.createElement(tag), { textContent: cell }));
        };
      row('th', ['M', 'E', 'θ']);
      for (const M of KEPLER_ROWS) {
        const at = kepler((M * Math.PI) / 180, e),
          axis = at[0] / kepler(0, e)[0],
          cosine = clamp(axis * (1 - e) + e, -1, 1);
        row(
          'td',
          [M * (Math.PI / 180), Math.acos(cosine), Math.atan2(at[1], at[0])].map((angle) => `${degrees(Math.abs(angle))}°`),
        );
      }
      content.append(table);
    }
  }

  select(thing: Thing | null) {
    this.chosen = thing;
    for (const each of this.things) each.el.classList.toggle('selected', each === thing);
    this.beside();
    if (!thing) (this.host.querySelector(':focus') as HTMLElement | null)?.blur();
  }

  private beside() {
    const { chosen } = this;
    if (this.moving || (chosen?.kind !== 'shape' && chosen?.kind !== 'qr' && chosen?.kind !== 'formula')) return this.panel.close();
    const { el, x, y } = chosen,
      a = el.offsetWidth / 2,
      b = el.offsetHeight / 2;
    this.panel.open(el.querySelector('.content')!, { x: x - a, y: y - b, w: 2 * a, h: 2 * b }, this.with.frame());
  }

  private write(thing: Thing, all: boolean) {
    const text = thing.el.querySelector<HTMLElement>('.content')!;
    text.focus({ preventScroll: true });
    if (all) getSelection()?.selectAllChildren(text);
  }

  private remove(thing: Thing) {
    this.things.splice(this.things.indexOf(thing), 1);
    if (thing === this.chosen) this.select(null);
    thing.el.remove();
    this.with.changed(true);
    if (thing.kind !== 'diagram') this.with.removed(thing.kind);
  }

  private seat(thing: Thing) {
    if (thing === this.diagram) {
      this.with.diagram.move(thing.x - thing.el.offsetWidth / 2, thing.y - thing.el.offsetHeight / 2);
      this.surround();
      return;
    }
    const { el } = thing,
      { x, y, w, h } = this.with.frame(),
      wide = el.offsetWidth / 2 + 8,
      tall = el.offsetHeight / 2 + 8;
    thing.x = clamp(thing.x, x + Math.min(wide, w / 2), x + Math.max(w - wide, w / 2));
    thing.y = clamp(thing.y, y + Math.min(tall, h / 2), y + Math.max(h - tall, h / 2));
    thing.share = { x: (thing.x - x) / w, y: (thing.y - y) / h };
    el.style.transform = `translate(${thing.x}px, ${thing.y}px) translate(-50%, -50%)`;
    if (thing === this.chosen) this.beside();
  }

  private snap(thing: Thing) {
    const a = thing.el.offsetWidth / 2,
      b = thing.el.offsetHeight / 2,
      { x, y } = thing,
      frame = this.with.frame(),
      focus = thing === this.diagram ? { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 } : this.with.focus(),
      boxes = [...this.with.parts(), ...this.things.filter((each) => each !== thing).map(({ el }) => el.getBoundingClientRect())],
      across = this.with.snapped(
        [[x - a, x + a], boxes.flatMap(({ left, right }) => [left, right])],
        [[x], [frame.x + frame.w / 2, focus.x, ...boxes.map(({ left, right }) => (left + right) / 2)]],
      ),
      down = this.with.snapped(
        [[y - b, y + b], boxes.flatMap(({ top, bottom }) => [top, bottom])],
        [[y], [frame.y + frame.h / 2, focus.y, ...boxes.map(({ top, bottom }) => (top + bottom) / 2)]],
      );
    thing.x += across.by;
    thing.y += down.by;
    this.guides[0].hidden = across.line === null;
    this.guides[1].hidden = down.line === null;
    if (across.line !== null) this.guides[0].style.transform = `translateX(${across.line}px)`;
    if (down.line !== null) this.guides[1].style.transform = `translateY(${down.line}px)`;
  }

  private size(thing: Thing, scale: number) {
    if (thing === this.diagram) {
      thing.scale = this.with.diagram.grow(Math.abs(scale - 1) < 0.03 ? 1 : scale);
      this.surround();
      return;
    }
    const frame = this.with.frame(),
      before = { w: thing.el.offsetWidth / thing.scale, h: thing.el.offsetHeight / thing.scale },
      room = Math.min((frame.w - 24) / before.w, (frame.h - 24) / before.h, 3);
    thing.scale = clamp(Math.abs(scale - 1) < 0.03 ? 1 : scale, 0.5, room);
    thing.el.style.setProperty('--scale', String(thing.scale));
  }

  private resizeShape(thing: Thing, box: { left: number; top: number; width: number; height: number }) {
    const f = this.with.frame(),
      minX = f.x + 8,
      maxX = f.x + f.w - 8,
      minY = f.y + 8,
      maxY = f.y + f.h - 8;
    let { left, top, width, height } = box;
    if (left < minX) {
      width = Math.max(MIN_SHAPE, width - (minX - left));
      left = minX;
    }
    if (left + width > maxX) width = Math.max(MIN_SHAPE, maxX - left);
    if (top < minY) {
      height = Math.max(MIN_SHAPE, height - (minY - top));
      top = minY;
    }
    if (top + height > maxY) height = Math.max(MIN_SHAPE, maxY - top);
    const w = Math.round(width),
      h = Math.round(height),
      content = thing.el.querySelector<HTMLElement>('.content')!;
    content.style.width = `${w}px`;
    content.style.height = `${h}px`;
    mountShapes(content);
    thing.x = left + w / 2;
    thing.y = top + h / 2;
  }

  private listen(thing: Thing) {
    const { el, kind } = thing,
      text = kind === 'text' ? el.querySelector<HTMLElement>('.content')! : null;
    let drag:
      | (Spot & {
          px: number;
          py: number;
          scale: number;
          grip: Handle | null;
          reach: number;
          box: { left: number; top: number; width: number; height: number };
          moved: boolean;
        })
      | null = null;
    el.onpointerdown = (ev) => {
      ev.stopPropagation();
      this.select(thing);
      if (text && document.activeElement === text && text.contains(ev.target as Node)) return;
      const grip = (ev.target as Element).localName === 'b' ? ((ev.target as HTMLElement).dataset.handle as Handle) : null;
      if (!text?.contains(ev.target as Node)) el.focus({ preventScroll: true });
      ev.preventDefault();
      drag = {
        x: thing.x,
        y: thing.y,
        px: ev.clientX,
        py: ev.clientY,
        scale: thing.scale,
        grip,
        reach: Math.hypot(ev.clientX - thing.x, ev.clientY - thing.y),
        box: { left: thing.x - el.offsetWidth / 2, top: thing.y - el.offsetHeight / 2, width: el.offsetWidth, height: el.offsetHeight },
        moved: false,
      };
      el.setPointerCapture(ev.pointerId);
    };
    el.onpointermove = (ev) => {
      if (!drag) return;
      const mx = ev.clientX - drag.px,
        my = ev.clientY - drag.py;
      drag.moved ||= Math.hypot(mx, my) > 3;
      if (!drag.moved) return;
      this.moving = true;
      if (drag.grip && kind === 'shape') {
        const corner = drag.grip.length === 2,
          keep = corner && ev.shiftKey,
          aspect = keep ? drag.box.width / drag.box.height : null;
        this.resizeShape(thing, resizeBox(drag.box, drag.grip, mx, my, { aspect, center: ev.altKey, free: !keep }));
      } else if (drag.grip) this.size(thing, (drag.scale * Math.hypot(ev.clientX - thing.x, ev.clientY - thing.y)) / drag.reach);
      else {
        thing.home = null;
        thing.x = drag.x + mx;
        thing.y = drag.y + my;
        if (!ev.metaKey && !ev.ctrlKey) this.snap(thing);
      }
      if (!drag.grip || thing !== this.diagram) this.seat(thing);
      this.with.changed(false);
    };
    el.onlostpointercapture = () => {
      if (text && drag && !drag.moved) this.write(thing, false);
      this.moving = false;
      if (drag?.moved) {
        this.beside();
        this.with.changed(true);
      }
      drag = null;
      for (const guide of this.guides) guide.hidden = true;
    };
    el.onkeydown = (ev) => {
      if (text && document.activeElement === text) {
        if (ev.key !== 'Escape') return ev.stopPropagation();
        text.blur();
        return;
      }
      if (ev.key === 'Enter' || (ev.key === 'Tab' && !ev.shiftKey)) {
        if (this.panel.focus()) ev.preventDefault();
        return;
      }
      const by = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[ev.key];
      if (by) {
        thing.x += by[0];
        thing.y += by[1];
      } else if ('+=-'.includes(ev.key)) {
        if (kind === 'shape') {
          const k = ev.key === '-' ? 0.95 : 1.05,
            w = Math.max(MIN_SHAPE, el.offsetWidth * k),
            h = Math.max(MIN_SHAPE, el.offsetHeight * k);
          this.resizeShape(thing, { left: thing.x - w / 2, top: thing.y - h / 2, width: w, height: h });
        } else this.size(thing, thing.scale + (ev.key === '-' ? -0.05 : 0.05));
      } else return;
      ev.preventDefault();
      thing.home = null;
      this.seat(thing);
      this.with.changed(true);
    };
    el.onfocus = () => this.select(thing);
    if (text)
      text.onblur = () => {
        getSelection()?.removeAllRanges();
        if (!text.textContent?.trim() && this.things.includes(thing)) this.remove(thing);
        else this.with.changed(true);
      };
  }

  room(kind: Kind, near: Spot, taken: DOMRect[], ring: DOMRect): Spot {
    const probe = document.createElement('div'),
      content = document.createElement('div');
    probe.className = 'object';
    probe.dataset.kind = kind;
    probe.style.visibility = 'hidden';
    content.className = 'content';
    probe.append(content);
    if (kind === 'shape') content.classList.add('shape', 'rounded');
    else if (kind === 'media') content.style.aspectRatio = String(mediaRatio);
    else if (kind === 'qr') content.append(Object.assign(document.createElement('div'), { className: 'qr' }));
    else if (kind === 'text' || kind === 'table') this.fill(kind, content);
    this.host.append(probe);
    const wide = Math.max(probe.offsetWidth, 60) + 28,
      tall = Math.max(probe.offsetHeight, 40) + 24;
    probe.remove();
    const boxes = [...taken, ...this.boxes],
      shared = (x: number, y: number, box: DOMRect) =>
        Math.max(0, Math.min(x + wide / 2, box.right) - Math.max(x - wide / 2, box.left)) *
        Math.max(0, Math.min(y + tall / 2, box.bottom) - Math.max(y - tall / 2, box.top));
    const { x: left, y: top, w, h } = this.with.frame(),
      pad = 14;
    let best = { ...near, cost: Infinity };
    for (let i = 0; i <= 24; i++)
      for (let j = 0; j <= 20; j++) {
        const x = left + pad + wide / 2 + ((w - 2 * pad - wide) * i) / 24,
          y = top + pad + tall / 2 + ((h - 2 * pad - tall) * j) / 20,
          hard = boxes.reduce((sum, box) => sum + shared(x, y, box), 0),
          cost = 40 * hard + 3 * shared(x, y, ring) + 40 * Math.hypot(x - near.x, y - near.y);
        if (cost < best.cost) best = { x, y, cost };
      }
    return best;
  }
}
