import type { App } from '../app.ts';
import { injectStyle, make } from '../ui/dom.ts';
import { boxOf, clamp, fitMargin, fitScale as fitOf, hundredth, MARGIN, MIN_ZOOM } from './places.ts';

export type Stage = {
  readonly scale: number;
  readonly origin: { x: number; y: number };
  readonly zoom: number | null;
  readonly zooming: boolean;
  readonly live: boolean;
  readonly viewport: DOMRect;
  readonly el: HTMLElement;
  toSlide(p: { x: number; y: number }): { x: number; y: number };
  toScreen(p: { x: number; y: number }): { x: number; y: number };
  setZoom(zoom: number | null, about?: { x: number; y: number }): void;
  zoomIn(): void;
  zoomOut(): void;
  fitScale(): number;
  place(): void;
  setReach(box: { left: number; top: number; right: number; bottom: number } | null): void;
  edgeScroll(ev: { clientX: number; clientY: number } | null, again?: () => void): void;
};

declare module '../app.ts' {
  interface App {
    stage: Stage;
  }
}

export const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const GRIP = 16;
const TAP = 10;
const MAX_ZOOM = 4;

const BOX = ['--ed-slide-x', '--ed-slide-y', '--ed-slide-w', '--ed-slide-h', '--ed-slide-shown', '--ed-clip'];
const CELL = '--ed-cell-clip';
const SCALE = '--slide-scale';
const PLACED: [string, string[]][] = [['.reveal:not(.beeson-peek), .beeson-presence', [...BOX, SCALE]], ['.beeson-badges, .beeson-presence-cell', [CELL]]];
const CSS = `
${[...BOX, CELL].map((p) => `@property ${p} { syntax: '*'; inherits: false; }`).join('\n')}
html.beeson-editor .beeson-edit-canvas { grid-area: canvas; position: relative; min-width: 0; min-height: 0; overflow: hidden; background: var(--ed-canvas); color-scheme: inherit; }
html.beeson-editor .beeson-edit-canvas.zoomed { overflow: scroll; }
html.beeson-editor :is(.beeson-edit-canvas, .reveal:not(.beeson-peek)) { touch-action: none; }
html.beeson-editor, html.beeson-editor body { overscroll-behavior: none; }
html.beeson-editor .beeson-edit-canvas > .spacer { width: 1px; height: 1px; pointer-events: none; }
html.beeson-editor .beeson-badges { clip-path: var(--ed-cell-clip, none) !important; }
html.beeson-editor body { ${SCALE}: 1 !important; }
html.beeson-editing .reveal .slides section :is(.fragment, .r-stack > *) { visibility: visible !important; opacity: 1 !important; transition: none !important; }
html.beeson-editing .reveal .slides section :is(.fragment, .r-stack > *).beeson-off { visibility: hidden !important; }
html.beeson-editing .reveal .slides section > .refs[data-generated] { pointer-events: none; }
`;

export function install(app: App): void {
  injectStyle('canvas', CSS);
  const el = make('div', 'beeson-edit-canvas beeson-edit-region');
  el.setAttribute('aria-hidden', 'true');
  const spacer = make('div', 'spacer');
  el.append(spacer);
  document.body.append(el);

  let zoom: number | null = null;
  let configured = false;
  let placing = false;
  let held = 0;
  let owed = false;
  let placed = { x: -1, y: -1 };
  let live = false;
  let stale: number | null = null;
  let box = { x: 0, y: 0, w: 0, h: 0 };
  let size = { w: 1920, h: 1080 };
  let reach = { left: 0, top: 0, right: 0, bottom: 0 };
  let added = { x: 0, y: 0 };
  const vars: Record<string, string> = {};
  let parts: [HTMLElement, string[]][] = [];
  const put = () => {
    for (const [part, names] of parts) {
      for (const name of names) if (vars[name] && part.style.getPropertyValue(name) !== vars[name]) part.style.setProperty(name, vars[name]);
    }
  };
  const find = () => {
    parts = PLACED.flatMap(([at, names]) => [...document.querySelectorAll<HTMLElement>(at)].map((part): [HTMLElement, string[]] => [part, names]));
    put();
  };
  const write = (next: Record<string, string>) => {
    Object.assign(vars, next);
    put();
  };
  new MutationObserver(find).observe(document.body, { childList: true });
  find();

  const reveal = () => document.querySelector<HTMLElement>('.reveal:not(.beeson-peek)');
  const viewport = (): DOMRect => {
    const r = el.getBoundingClientRect();
    return new DOMRect(r.left + el.clientLeft, r.top + el.clientTop, el.clientWidth, el.clientHeight);
  };
  const fitScale = (): number => fitOf(viewport(), size);
  const scale = (): number => stale ?? app.deck()?.getScale() ?? (box.w / size.w || 1);
  const origin = (): { x: number; y: number } => {
    const r = app.slides().getBoundingClientRect();
    return { x: r.left, y: r.top };
  };

  const readSize = () => {
    const config = (app.deck() as unknown as { getConfig?: () => { width?: number; height?: number } } | undefined)?.getConfig?.();
    if (typeof config?.width === 'number' && typeof config.height === 'number') size = { w: config.width, h: config.height };
  };
  document.addEventListener('beeson:paper', () => {
    readSize();
    place();
    app.invalidate('structure');
  });

  function configure(): void {
    const d = app.deck();
    if (configured || !d?.isReady()) return;
    configured = true;
    readSize();
    d.configure({ margin: 0, minScale: MIN_ZOOM / 4, maxScale: MAX_ZOOM, scrollActivationWidth: 0 });
  }

  function place(): void {
    if (placing) return;
    placing = true;
    try {
      configure();
      const s = zoom ?? fitScale();
      const zoomed = zoom !== null && zoom > fitScale();
      el.classList.toggle('zoomed', zoomed);
      reveal()?.toggleAttribute('data-prevent-swipe', zoomed);
      const v = viewport();
      const w = Math.ceil(size.w * s);
      const h = Math.ceil(size.h * s);
      const p = zoom === null ? fitMargin(v, size) : MARGIN;
      const baseW = Math.max(v.width, w + 2 * p);
      const baseH = Math.max(v.height, h + 2 * p);
      const more = (over: number, has: number) => (over > 0 && zoom === null ? Math.max(0, Math.ceil(over * s + GRIP - has)) : 0);
      const add = { left: more(reach.left, (baseW - w) / 2), right: more(reach.right, (baseW - w) / 2), top: more(reach.top, (baseH - h) / 2), bottom: more(reach.bottom, (baseH - h) / 2) };
      const contentW = baseW + add.left + add.right;
      const contentH = baseH + add.top + add.bottom;
      const sx = el.scrollLeft, sy = el.scrollTop;
      spacer.style.width = `${contentW}px`;
      spacer.style.height = `${contentH}px`;
      el.scrollLeft = sx + add.left - added.x;
      el.scrollTop = sy + add.top - added.y;
      added = { x: add.left, y: add.top };
      const x = v.left + add.left + (baseW - w) / 2 - el.scrollLeft;
      const y = v.top + add.top + (baseH - h) / 2 - el.scrollTop;
      const resized = w !== box.w || h !== box.h;
      box = { x, y, w, h };
      write(boxOf(x, y, w, h));
      const d = app.deck();
      if ((resized || stale !== null) && d?.isReady()) {
        if (live && s <= 2 * d.getScale()) scaleSlides(s);
        else {
          stale = null;
          d.layout();
        }
      }
      writeRoom(v);
      placed = { x: el.scrollLeft, y: el.scrollTop };
      app.invalidate('layout');
      if (held) owed = true;
      else app.emit('resize');
    } finally {
      placing = false;
    }
  }

  function scaleSlides(s: number): void {
    stale = s;
    const one = s === 1;
    Object.assign((app.slides() as HTMLElement).style, { left: one ? '' : '50%', top: one ? '' : '50%', bottom: one ? '' : 'auto', right: one ? '' : 'auto', transform: one ? '' : `translate(-50%, -50%) scale(${s})` });
  }

  function writeRoom(v: DOMRect): void {
    const notes = document.documentElement.classList.contains('beeson-notes') ? document.querySelector('.beeson-edit-pane')?.getBoundingClientRect() : null;
    const bottom = notes && notes.height ? notes.bottom : v.bottom;
    write({
      [SCALE]: `${app.deck()?.getScale() ?? 1}`,
      [CELL]: `inset(${v.top}px ${innerWidth - v.right}px ${innerHeight - v.bottom}px ${v.left}px)`,
      '--ed-clip': `inset(${v.top - box.y}px ${box.x + box.w - v.right}px ${box.y + box.h - bottom}px ${v.left - box.x}px)`,
    });
  }

  function holding(fn: () => void, now = false): void {
    held++;
    live = now;
    try {
      fn();
    } finally {
      held--;
      if (!held && owed && !placing) {
        owed = false;
        placing = true;
        try {
          app.emit('resize');
        } finally {
          placing = false;
        }
      }
      app.report();
      live = false;
    }
  }

  const setZoom = (next: number | null, about?: { x: number; y: number }, now = false, held?: { x: number; y: number }): void => holding(() => {
    const v = viewport();
    const at = about ?? { x: v.left + v.width / 2, y: v.top + v.height / 2 };
    const before = held ?? toSlide(at);
    zoom = next === null ? null : clamp(hundredth(next), MIN_ZOOM, MAX_ZOOM);
    if (zoom !== null && Math.abs(zoom - fitScale()) < 0.005) zoom = null;
    place();
    const after = toScreen(before);
    el.scrollLeft += after.x - at.x;
    el.scrollTop += after.y - at.y;
    place();
  }, now);

  const settleZoom = () => stale !== null && holding(place);

  const step = (way: 1 | -1) => {
    const now = zoom ?? fitScale();
    const next = way > 0 ? ZOOMS.find((z) => z > now + 0.004) : [...ZOOMS].reverse().find((z) => z < now - 0.004);
    setZoom(next ?? (way > 0 ? MAX_ZOOM : MIN_ZOOM));
  };

  function toSlide(p: { x: number; y: number }): { x: number; y: number } {
    const o = origin();
    const s = scale();
    return { x: (p.x - o.x) / s, y: (p.y - o.y) / s };
  }

  function toScreen(p: { x: number; y: number }): { x: number; y: number } {
    const o = origin();
    const s = scale();
    return { x: o.x + p.x * s, y: o.y + p.y * s };
  }

  let edge: { x: number; y: number; again: () => void } | null = null;
  let frame = 0;
  const tick = () => {
    frame = 0;
    if (!edge || !el.classList.contains('zoomed')) return;
    const x = el.scrollLeft, y = el.scrollTop;
    el.scrollLeft += edge.x;
    el.scrollTop += edge.y;
    if (el.scrollLeft === x && el.scrollTop === y) return;
    place();
    edge.again();
  };
  const edgeScroll = (ev: { clientX: number; clientY: number } | null, again = () => {}) => {
    const v = viewport();
    const by = (d: number) => (d < 24 ? Math.ceil((16 * (24 - Math.max(d, 0))) / 24) : 0);
    edge = ev && el.classList.contains('zoomed') ? { x: by(v.right - ev.clientX) - by(ev.clientX - v.left), y: by(v.bottom - ev.clientY) - by(ev.clientY - v.top), again } : null;
    if (edge && !edge.x && !edge.y) edge = null;
    if (edge && !frame) frame = requestAnimationFrame(tick);
  };

  app.stage = {
    get scale() {
      return scale();
    },
    get origin() {
      return origin();
    },
    get zoom() {
      return zoom;
    },
    get zooming() {
      return held > 0;
    },
    get live() {
      return live;
    },
    get viewport() {
      return viewport();
    },
    el,
    toSlide,
    toScreen,
    setZoom,
    zoomIn: () => step(1),
    zoomOut: () => step(-1),
    fitScale,
    place,
    edgeScroll,
    setReach(next) {
      const over = next ? { left: Math.max(0, -next.left), top: Math.max(0, -next.top), right: Math.max(0, next.right - size.w), bottom: Math.max(0, next.bottom - size.h) } : { left: 0, top: 0, right: 0, bottom: 0 };
      const same = (Object.keys(over) as (keyof typeof over)[]).every((k) => Math.abs(over[k] - reach[k]) < 1);
      if (same) return;
      reach = over;
      place();
    },
  };

  new ResizeObserver(() => place()).observe(el);
  el.addEventListener('scroll', () => (el.scrollLeft !== placed.x || el.scrollTop !== placed.y) && place(), { passive: true });
  app.listen('resize', place);

  let pinch: number | null = null;
  const LINE = 16;
  let wheeled: { zoom: number | null; at: { x: number; y: number }; held: { x: number; y: number } } | null = null;
  let raw: { zoom: number; held: { x: number; y: number } } | null = null;
  let wheelFrame = 0;
  let settling = 0;
  const normal = (z: number): number | null => {
    const c = clamp(hundredth(z), MIN_ZOOM, MAX_ZOOM);
    return Math.abs(c - fitScale()) < 0.005 ? null : c;
  };
  const onWheel = (ev: WheelEvent) => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (t?.closest('tycho-viewer, aside.notes, .beeson-edit-menu')) return;
    const unit = ev.deltaMode === 1 ? LINE : ev.deltaMode === 2 ? viewport().height : 1;
    let dx = ev.deltaX * unit;
    let dy = ev.deltaY * unit;
    if (ev.ctrlKey) {
      ev.preventDefault();
      if (pinch !== null) return;
      const shown = wheeled ? wheeled.zoom : zoom;
      const kept = raw !== null && normal(raw.zoom) === shown ? raw : null;
      const at = { x: ev.clientX, y: ev.clientY };
      const seen = kept && toScreen(kept.held);
      const held = kept && seen && Math.hypot(seen.x - at.x, seen.y - at.y) < 2 ? kept.held : toSlide(at);
      raw = { zoom: clamp((kept ? kept.zoom : shown ?? fitScale()) * Math.exp(-clamp(dy, -50, 50) / 200), MIN_ZOOM, MAX_ZOOM), held };
      wheeled = { zoom: normal(raw.zoom), at, held };
      wheelFrame ||= requestAnimationFrame(() => {
        wheelFrame = 0;
        const w = wheeled;
        wheeled = null;
        if (w) setZoom(w.zoom, w.at, true, w.held);
      });
      clearTimeout(settling);
      settling = window.setTimeout(settleZoom, 200);
    } else if (el.classList.contains('zoomed') ? t?.closest('.reveal, .beeson-cursor-shield') : el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
      ev.preventDefault();
      if (ev.shiftKey && !dx) [dx, dy] = [dy, 0];
      el.scrollLeft += dx;
      el.scrollTop += dy;
    }
  };
  type Gesture = Event & { scale: number; clientX: number; clientY: number };
  const overCanvas = (ev: { clientX: number; clientY: number }) => {
    const v = viewport();
    return ev.clientX >= v.left && ev.clientX < v.right && ev.clientY >= v.top && ev.clientY < v.bottom;
  };
  const inCanvas = (ev: WheelEvent | PointerEvent | Gesture) => ev.target instanceof Element && (ev.target.matches('.beeson-cursor-shield') ? overCanvas(ev) : !!ev.target.closest('.reveal:not(.beeson-peek), .beeson-edit-canvas') && !ev.target.closest('aside.notes'));
  window.addEventListener('wheel', (ev) => {
    if (inCanvas(ev)) onWheel(ev);
  }, { passive: false });
  type Point = { x: number; y: number };
  const NEAR_FIT = 1.08;
  const fingers = new Map<number, Point & { pans: boolean }>();
  let grab: { zoom: number; span: number; at: Point; held: Point; on: boolean } | null = null;
  const hand = () => {
    const ps = [...fingers.values()].slice(0, 2);
    const [a, b = a] = ps;
    return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, span: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  const regrab = () => {
    if (grab?.on) settleZoom();
    if (grab?.span && zoom !== null && zoom < NEAR_FIT * fitScale()) setZoom(null);
    if (!fingers.size) return void (grab = null);
    const { at, span } = hand();
    grab = { zoom: zoom ?? fitScale(), span, at, held: toSlide(at), on: fingers.size > 1 };
  };
  window.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'touch' || !(ev.target instanceof Element) || ev.target.closest('tycho-viewer')) return;
    const pans = inCanvas(ev);
    if (!pans && !ev.target.closest('.beeson-overlay')) return;
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, pans });
    regrab();
  }, true);
  window.addEventListener('pointermove', (ev) => {
    const finger = fingers.get(ev.pointerId);
    if (!grab || !finger) return;
    Object.assign(finger, { x: ev.clientX, y: ev.clientY });
    const { at, span } = hand();
    grab.on ||= finger.pans && zoom !== null && !app.slides().hasAttribute('data-prevent-swipe') && Math.hypot(at.x - grab.at.x, at.y - grab.at.y) >= TAP;
    if (grab.on) setZoom(grab.span ? Math.max(fitScale(), (grab.zoom * span) / grab.span) : zoom, at, true, grab.held);
  }, true);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, (ev) => void (fingers.delete((ev as PointerEvent).pointerId) && regrab()), true);
  window.addEventListener('gesturestart', (ev) => {
    if (!inCanvas(ev as Gesture)) return;
    ev.preventDefault();
    if (fingers.size) return;
    pinch = zoom ?? fitScale();
  }, { passive: false });
  window.addEventListener('gesturechange', (ev) => {
    if (pinch === null) return;
    ev.preventDefault();
    const g = ev as Gesture;
    setZoom(pinch * g.scale, { x: g.clientX, y: g.clientY }, true);
  }, { passive: false });
  window.addEventListener('gestureend', () => {
    if (pinch === null) return;
    pinch = null;
    settleZoom();
  });
}
