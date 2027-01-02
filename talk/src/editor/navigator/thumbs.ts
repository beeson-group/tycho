import type { App } from '../app.ts';
import { COPIED_TEX } from '../math.ts';
import { isRuntimeClass } from '../render.ts';
import { completeRange, showRange } from '../shown-steps.ts';
import { phone } from '../ui/dom.ts';
import type { Placed } from '../../trajectories.ts';
import { whenLoaded } from '../../viewers.ts';
import { picturesOf, releaseFiles, watchActions, whenAtRest } from './picture.ts';

export const DETAIL = 360;
const PAUSE = 100;

const HOST_CSS = `
:host { display: block; position: relative; overflow: hidden; contain: strict; }
.beeson-picture { position: absolute; left: 0; top: 0; width: 100%; height: auto; pointer-events: none; }
`;

const CSS = `${HOST_CSS}
.reveal.beeson-thumb { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; overflow: hidden; background: var(--bg); pointer-events: none; }
.reveal.beeson-thumb .slides { position: absolute; inset: 0 auto auto 0; margin: 0; transform-origin: 0 0; pointer-events: none; }
.reveal.beeson-thumb .slides > section { display: block !important; position: absolute; inset: 0; transform: none !important; }
.reveal.beeson-thumb * { transition: none !important; }
.reveal.beeson-thumb :is(.fragment, .r-stack > *) { visibility: visible !important; opacity: 1 !important; }
:host([data-away]) .slides > section > :not(.backdrop, :has(.backdrop)) { display: none !important; }
.reveal.beeson-thumb :is(.fragment, .r-stack > *).beeson-off { visibility: hidden !important; }
.reveal.beeson-thumb .beeson-backdrops-waiting :is(.backdrop, .backdrop *) { visibility: hidden !important; }
.reveal.beeson-thumb:not([data-theme="light"]) .for-light, .reveal.beeson-thumb[data-theme="light"] .for-dark { display: none !important; }
.reveal.beeson-thumb[data-theme="dark"] .invert { filter: invert(1) hue-rotate(180deg); }
.reveal.beeson-thumb[data-theme="light"] { --lockup: url("BRAND/lockup-light.png"); }
.reveal.beeson-thumb:not([data-theme="light"]) .slides section.split .text-column { box-shadow: 1px 0 0 var(--line); }
.reveal.beeson-thumb.no-logo .slides section::after { content: none; }
.reveal.beeson-thumb.no-lockup .slides section.title::before, .reveal.beeson-thumb.no-lockup .slides section.closing::before { content: none; }
`;

const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';

const sheets = new Map<string, CSSStyleSheet>();
const sheetOf = (text: string): CSSStyleSheet => {
  let sheet = sheets.get(text);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    sheets.set(text, sheet);
  }
  return sheet;
};

function brandUrl(links: HTMLLinkElement[]): string {
  const theme = links.find((l) => new URL(l.href, location.href).pathname.endsWith('/beeson.css'));
  return new URL('../brand', theme?.href ?? new URL('theme/beeson.css', location.href)).href;
}

const built = new WeakMap<CSSStyleSheet, CSSStyleSheet>();
function linkSheet(link: HTMLLinkElement): CSSStyleSheet | null {
  const from = link.sheet;
  if (!from) return null;
  let sheet = built.get(from);
  if (!sheet) {
    try {
      sheet = new CSSStyleSheet({ media: link.media || '' });
      const text = [...from.cssRules].map((r) => r.cssText).join('\n');
      sheet.replaceSync(text.replace(/url\("([^"]*)"\)/g, (_, u: string) => `url("${new URL(u, link.href).href}")`));
    } catch {
      return null;
    }
    built.set(from, sheet);
  }
  return sheet;
}

type Styles = { links: HTMLLinkElement[]; adopted: CSSStyleSheet[] };
function deckStyles(): Styles {
  const all = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  const fromLinks = all.map((l) => linkSheet(l));
  const links = all.filter((_, i) => !fromLinks[i]);
  const styles = [...document.querySelectorAll('style')].filter((s) => !s.id.startsWith('beeson-edit-')).map((s) => sheetOf(s.textContent ?? ''));
  return { links, adopted: [...fromLinks.filter((x): x is CSSStyleSheet => !!x), ...styles, sheetOf(CSS.replaceAll('BRAND', brandUrl(all)))] };
}

function isStyled(live: HTMLElement): boolean {
  const had = (live.getRootNode() as ShadowRoot).adoptedStyleSheets;
  const now = deckStyles().adopted;
  return had.length === now.length && now.every((sheet, i) => sheet === had[i]);
}

export function laidOut<T>(slide: HTMLElement, measure: () => T): T {
  const style = slide.getAttribute('style');
  const hidden = slide.hidden;
  const present = slide.classList.contains('present');
  slide.hidden = false;
  slide.style.display = 'block';
  if (!present) {
    slide.style.visibility = 'hidden';
    slide.classList.add('present');
  }
  try {
    return measure();
  } finally {
    if (!present) slide.classList.remove('present');
    if (style === null) slide.removeAttribute('style');
    else slide.setAttribute('style', style);
    slide.hidden = hidden;
  }
}

type Viewer = HTMLElement & {
  renderer: { release(): void } | null;
  canvas: HTMLCanvasElement | null;
  paintCanvas?: HTMLCanvasElement | null;
  panelAreaSize?: { w: number; h: number };
  stageSize?: { w: number; h: number };
  draw(ratio?: number): void;
  store?: { readonly playing?: boolean; subscribe?(listener: (change: string) => void): unknown } | null;
};

const staleViewers = new WeakSet<Viewer>();

function stillBox(viewer: Viewer, scale: number, ratio: number, laidOutNow: boolean): HTMLElement {
  const box = document.createElement('div');
  box.className = viewer.className;
  box.classList.add('viewer-still');
  box.setAttribute('style', viewer.getAttribute('style') ?? '');
  const position = getComputedStyle(viewer).position;
  box.style.position = position === 'static' ? 'relative' : position;
  if (!viewer.offsetWidth) return box;
  box.style.width = `${viewer.offsetWidth}px`;
  box.style.height = `${viewer.offsetHeight}px`;
  if (!viewer.renderer || !viewer.canvas) return box;
  const host = viewer.getBoundingClientRect();
  const k = host.width / viewer.offsetWidth;
  const r = viewer.canvas.getBoundingClientRect();
  const [w, h] = [r.width / k, r.height / k];
  if (w < 1 || h < 1) return box;
  const still = document.createElement('canvas');
  still.width = Math.max(1, Math.round(w * scale * ratio));
  still.height = Math.max(1, Math.round(h * scale * ratio));
  still.style.cssText = `position: absolute; left: ${(r.left - host.left) / k}px; top: ${(r.top - host.top) / k}px; width: ${w}px; height: ${h}px`;
  const mode = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  if (!viewer.hasAttribute('data-keep-theme') && viewer.getAttribute('theme') !== mode) viewer.setAttribute('theme', mode);
  const area = 'stageSize' in viewer ? 'stageSize' : 'panelAreaSize';
  const size = viewer[area];
  try {
    if (laidOutNow) {
      if (!size?.w || !size?.h) viewer[area] = { w: viewer.canvas.clientWidth, h: viewer.canvas.clientHeight };
      viewer.draw(Math.min(ratio, (2 * still.width) / viewer.canvas.clientWidth));
      shrinkByHalves(still, [viewer.canvas, viewer.paintCanvas].filter((c): c is HTMLCanvasElement => !!c?.width && !!c.height));
      box.append(still);
      viewer[area] = size;
      viewer.draw();
      staleViewers.delete(viewer);
    } else {
      viewer[area] = { w: viewer.canvas.clientWidth, h: viewer.canvas.clientHeight };
      viewer.draw(Math.min(ratio, (2 * still.width) / viewer.canvas.clientWidth));
      shrinkByHalves(still, [viewer.canvas, viewer.paintCanvas].filter((c): c is HTMLCanvasElement => !!c?.width && !!c.height));
      box.append(still);
      viewer[area] = size;
      staleViewers.add(viewer);
      viewer.renderer.release();
    }
  } catch {}
  return box;
}

function shrinkByHalves(still: HTMLCanvasElement, layers: HTMLCanvasElement[]): void {
  let from = layers;
  while (from.length) {
    const { width: w, height: h } = from[0];
    const last = w <= 2 * still.width || h <= 2 * still.height;
    const to = last ? still : document.createElement('canvas');
    if (!last) [to.width, to.height] = [Math.ceil(w / 2), Math.ceil(h / 2)];
    const pen = to.getContext('2d');
    if (!pen) return;
    pen.imageSmoothingQuality = 'high';
    for (const c of from) pen.drawImage(c, 0, 0, to.width, to.height);
    if (last) return;
    from = [to];
  }
}

export function stillViewers(slide: Element, clone: Element, scale: number): void {
  const viewers = [...slide.querySelectorAll<Viewer>('tycho-viewer')];
  if (!viewers.length) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const wasShown = viewers.map((v) => v.offsetWidth > 0);
  const boxes = () => viewers.map((v, i) => stillBox(v, scale, ratio, wasShown[i]));
  const hidden = viewers.some((v, i) => v.renderer && !wasShown[i]) && slide instanceof HTMLElement;
  const made = hidden ? laidOut(slide, boxes) : boxes();
  clone.querySelectorAll('tycho-viewer').forEach((v, i) => v.replaceWith(made[i]));
}

export function cloneElementForThumb(slide: Element): HTMLElement {
  if (!slide.querySelector('tycho-viewer')) return slide.cloneNode(true) as HTMLElement;
  const copy = (node: Node): Node => {
    if (node instanceof Element && node.localName === 'tycho-viewer') return node.cloneNode(false);
    const out = node.cloneNode(false);
    for (const child of node.childNodes) out.appendChild(copy(child));
    return out;
  };
  return copy(slide) as HTMLElement;
}

const places = new WeakMap<Element, Placed>();

export function drawBackdrops(slide: Element, clone: Element): Promise<void>[] {
  const preview = (window as unknown as { Beeson?: { preview?(el: HTMLElement, placed?: Placed): { ready: Promise<void> } } }).Beeson?.preview;
  const from = slide.querySelectorAll('.backdrop');
  const drawing: Promise<void>[] = [];
  clone.querySelectorAll<HTMLElement>('.backdrop').forEach((el, i) => {
    const canvas = from[i]?.querySelector(':scope > canvas.orbits-base, :scope > canvas.dots');
    if (preview && canvas && !canvas.hasAttribute('width')) drawing.push(preview(el, places.get(el)).ready);
  });
  clone.querySelectorAll<HTMLElement>('.backdrop .label').forEach((l) => {
    if (!l.style.left) l.remove();
  });
  return drawing;
}

type Drawn = { el: HTMLElement; fit(): void };
function drawUnshown(slide: Element): void {
  const { surfaces = [], plots = [] } = (window as unknown as { Beeson?: { surfaces?: Drawn[]; plots?: (Drawn & { still(): void })[] } }).Beeson ?? {};
  const inSlide = (d: Drawn) => slide.contains(d.el);
  const flat = plots.filter((p) => inSlide(p) && !p.el.querySelector('.plot-area > svg[viewBox]'));
  const due = [...surfaces.filter((s) => inSlide(s) && !s.el.querySelector(':scope > canvas.surface-image')?.hasAttribute('width')), ...flat];
  if (!due.length || !(slide instanceof HTMLElement)) return;
  laidOut(slide, () => due.forEach((d) => d.fit()));
  for (const p of flat) p.still();
}

export function cloneSlide(slide: Element, scale: number): HTMLElement {
  drawUnshown(slide);
  const clone = cloneElementForThumb(slide);
  clone.querySelectorAll('aside.notes').forEach((n) => n.remove());
  const from = [...slide.querySelectorAll('canvas')];
  const backdrops = [...slide.querySelectorAll<HTMLElement>('.backdrop')];
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const size = () => ({
    sizes: from.map((c) => [c.offsetWidth, c.offsetHeight]),
    boxes: backdrops.map((b) => ({ left: b.offsetLeft, top: b.offsetTop, width: b.offsetWidth, height: b.offsetHeight })),
    whole: backdrops.length ? { width: (slide as HTMLElement).offsetWidth, height: (slide as HTMLElement).offsetHeight } : { width: 0, height: 0 },
  });
  let { sizes, boxes, whole } = size();
  if (sizes.some(([w]) => !w) && slide instanceof HTMLElement) ({ sizes, boxes, whole } = laidOut(slide, size));
  clone.querySelectorAll('.backdrop').forEach((el, i) => places.set(el, { ...boxes[i], slide: whole, scale }));
  clone.querySelectorAll('canvas').forEach((canvas, i) => {
    const source = from[i];
    const w = sizes[i][0] || parseFloat(source.style.width) || source.width;
    const h = sizes[i][1] || parseFloat(source.style.height) || source.height;
    canvas.width = Math.max(1, Math.round(w * scale * ratio));
    canvas.height = Math.max(1, Math.round(h * scale * ratio));
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    if (source.width && source.height) shrinkByHalves(canvas, [source]);
  });
  stillViewers(slide, clone, scale);
  clone.querySelectorAll('img[data-defer-src]').forEach((img) => {
    const src = img.getAttribute('data-defer-src');
    if (src !== null && !img.hasAttribute('src')) img.setAttribute('src', src);
    img.removeAttribute('data-defer-src');
  });
  clone.querySelectorAll('video').forEach((v) => {
    const poster = v.getAttribute('data-defer-poster');
    if (poster !== null && !v.hasAttribute('poster')) v.setAttribute('poster', poster);
    v.removeAttribute('data-defer-poster');
    v.removeAttribute('data-defer-preload');
    v.removeAttribute('autoplay');
    v.removeAttribute('data-autoplay');
    v.preload = 'none';
  });
  for (const el of [clone, ...clone.querySelectorAll('*')]) {
    for (const name of ['contenteditable', 'tabindex', 'hidden', 'aria-hidden', 'role']) el.removeAttribute(name);
    for (const c of [...el.classList]) if (isRuntimeClass(c) && !c.startsWith('plot-')) el.classList.remove(c);
  }
  if (window.MathJax) hideTex(clone);
  showRange(clone, completeRange(clone));
  clone.classList.add('present');
  clone.style.display = 'block';
  clone.style.top = '0';
  return clone;
}

const TEX = /\\\((?:[\s\S]*?\\\)|[\s\S]*$)|\\\[(?:[\s\S]*?\\\]|[\s\S]*$)/g;
function hideTex(clone: Element): void {
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const raw: Text[] = [];
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    if (/\\[([]/.test(t.data) && !t.parentElement?.closest('mjx-container, pre, code, script, style, textarea')) raw.push(t);
  }
  for (const t of raw) {
    const parts = document.createDocumentFragment();
    let at = 0;
    for (const m of t.data.matchAll(TEX)) {
      parts.append(t.data.slice(at, m.index));
      const hidden = document.createElement('span');
      hidden.style.visibility = 'hidden';
      hidden.textContent = m[0];
      parts.append(hidden);
      at = m.index + m[0].length;
    }
    parts.append(t.data.slice(at));
    t.replaceWith(parts);
  }
}

function glyphsOf(clone: Element): SVGSVGElement | null {
  const ids = new Set<string>();
  for (const use of clone.querySelectorAll('use')) {
    const href = use.getAttribute('href') ?? use.getAttributeNS(XLINK, 'href') ?? '';
    if (href.startsWith('#')) ids.add(href.slice(1));
  }
  const glyphs = [...ids].map((id) => document.getElementById(id)).filter((g): g is HTMLElement => !!g && !clone.contains(g));
  if (!glyphs.length) return null;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('style', 'display: none');
  const defs = document.createElementNS(SVG, 'defs');
  defs.append(...glyphs.map((g) => g.cloneNode(true)));
  svg.append(defs);
  return svg;
}

export type Size = { width: number; height: number };

const settled = new WeakSet<HTMLLinkElement>();

function styledRoot(host: HTMLElement, { links, adopted }: Styles): ShadowRoot {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = adopted;
  const have = [...root.querySelectorAll('link')].map((l) => l.href).join('\n');
  if (have !== links.map((l) => l.href).join('\n')) {
    root.querySelectorAll('link').forEach((l) => l.remove());
    root.prepend(...links.map((l) => {
      const copy = l.cloneNode(true) as HTMLLinkElement;
      for (const type of ['load', 'error']) copy.addEventListener(type, () => settled.add(copy), { once: true });
      return copy;
    }));
  }
  return root;
}

export function drawInto(host: HTMLElement, slide: Element, deck: Size, width: number, detail = width): Promise<unknown> | null {
  const root = styledRoot(host, deckStyles());
  const wrap = document.createElement('div');
  wrap.className = 'reveal beeson-thumb';
  const theme = document.documentElement.dataset.theme;
  if (theme) wrap.dataset.theme = theme;
  for (const c of ['no-logo', 'no-lockup']) wrap.classList.toggle(c, document.body.classList.contains(c));
  const live = document.querySelector<HTMLElement>('.reveal:not(.beeson-peek)');
  wrap.classList.toggle('own-logo', !!live?.classList.contains('own-logo'));
  for (const name of ['--logo', '--lockup']) wrap.style.setProperty(name, live?.style.getPropertyValue(name) ?? '');
  wrap.setAttribute('inert', '');
  const slides = document.createElement('div');
  slides.className = 'slides';
  slides.style.cssText = `width: ${deck.width}px; height: ${deck.height}px; transform: scale(${width / deck.width});`;
  const clone = cloneSlide(slide, detail / deck.width);
  slides.append(clone);
  wrap.append(slides);
  const glyphs = glyphsOf(clone);
  if (glyphs) wrap.append(glyphs);
  showIn(root, wrap);
  const loading = [...root.querySelectorAll('link')].filter((l) => !settled.has(l));
  const ended = (l: HTMLLinkElement) => new Promise((done) => ['load', 'error'].forEach((type) => l.addEventListener(type, done, { once: true })));
  if (loading.length) return Promise.all(loading.map(ended)).then(() => (clone.isConnected ? Promise.all(drawBackdrops(slide, clone)) : null));
  const backdrops = drawBackdrops(slide, clone);
  return backdrops.length ? Promise.all(backdrops) : null;
}

function copyInto(host: HTMLElement, from: Element, deck: Size, width: number, detail: number): void {
  const source = from.getRootNode() as ShadowRoot;
  const root = styledRoot(host, { links: [...source.querySelectorAll('link')], adopted: [...source.adoptedStyleSheets] });
  const wrap = from.cloneNode(true) as HTMLElement;
  wrap.querySelector<HTMLElement>('.slides')!.style.transform = `scale(${width / deck.width})`;
  const drawn = [...from.querySelectorAll('canvas')];
  wrap.querySelectorAll('canvas').forEach((canvas, i) => {
    const { width: w, height: h } = drawn[i];
    if (!w || !h) return;
    canvas.width = Math.max(1, Math.round((w * detail) / DETAIL));
    canvas.height = Math.max(1, Math.round((h * detail) / DETAIL));
    shrinkByHalves(canvas, [drawn[i]]);
  });
  showIn(root, wrap);
}

function showIn(root: ShadowRoot, shown: HTMLElement): void {
  root.querySelector('.beeson-thumb, .beeson-picture')?.remove();
  root.append(shown);
}

function smallCopy(picture: HTMLImageElement, pixels: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = picture.className;
  canvas.width = pixels;
  canvas.height = Math.max(1, Math.round((pixels * picture.naturalHeight) / picture.naturalWidth));
  const pen = canvas.getContext('2d');
  if (pen) pen.imageSmoothingQuality = 'high';
  pen?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function showPicture(host: HTMLElement, picture: HTMLElement): void {
  if (host.shadowRoot && picture.parentNode === host.shadowRoot) return;
  showIn(styledRoot(host, { links: [], adopted: [sheetOf(HOST_CSS)] }), picture);
}

const QUIET = new Set(['contenteditable', 'tabindex', 'aria-hidden', 'hidden', 'role', 'aria-label', 'data-appendix', 'data-visibility', 'data-draft', COPIED_TEX]);

function seen(m: MutationRecord): boolean {
  if (m.type !== 'attributes') return true;
  const el = m.target as Element;
  const name = m.attributeName ?? '';
  if (name === 'class') {
    const kept = (v: string | null) => (v ?? '').split(/\s+/).filter((c) => c && !isRuntimeClass(c)).sort().join(' ');
    return kept(m.oldValue) !== kept(el.getAttribute('class'));
  }
  if (name === 'style') return el.localName !== 'section';
  return !QUIET.has(name);
}

export const DELAY = 300;
const THEME_DELAY = 500;
const CANVAS_POLL = 300;
const BLANK_POLL = 5000;
const HIDDEN_LOOKS = 10;
const LOOK = 64;
const VISUAL = '.backdrop, tycho-viewer, .tikz, .plot, .surface, .bundle, video, img.for-dark, img.for-light, img.invert';
const ownCanvases = (root: Element): HTMLCanvasElement[] => [...root.querySelectorAll('canvas')].filter((c) => !c.closest('.backdrop, .surface, .plot, .viewer-still'));
const hasOwnCanvas = (slide: Element): boolean => ownCanvases(slide).length > 0;
const isCssOnly = (slide: Element): boolean => !slide.querySelector(VISUAL) && !hasOwnCanvas(slide);
const redrawnLater = (slide: Element): boolean => !!slide.querySelector('.backdrop') && !slide.classList.contains('present');
const WAITS = 20;

let hashCanvas: HTMLCanvasElement | null = null;
function look(sources: HTMLCanvasElement[]): { hash: number; blank: boolean } {
  if (!hashCanvas) {
    hashCanvas = document.createElement('canvas');
    hashCanvas.width = LOOK;
    hashCanvas.height = LOOK;
  }
  const pen = hashCanvas.getContext('2d', { willReadFrequently: true });
  if (!pen) return { hash: 0, blank: false };
  let h = 2166136261;
  let blank = false;
  let ink = 0;
  for (const src of sources) {
    h = Math.imul(h ^ src.width, 16777619);
    h = Math.imul(h ^ src.height, 16777619);
    if (!src.width || !src.height) continue;
    pen.clearRect(0, 0, LOOK, LOOK);
    try {
      pen.drawImage(src, 0, 0, LOOK, LOOK);
      const { data } = pen.getImageData(0, 0, LOOK, LOOK);
      for (let i = 0; i < data.length; i += 4) {
        h = Math.imul(h ^ data[i], 16777619);
        h = Math.imul(h ^ data[i + 1], 16777619);
        h = Math.imul(h ^ data[i + 2], 16777619);
        h = Math.imul(h ^ data[i + 3], 16777619);
        ink += data[i + 3];
      }
      blank = !ink;
    } catch {}
  }
  return { hash: h >>> 0, blank };
}

function rawTex(slide: Element): boolean {
  if (!window.MathJax) return false;
  const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
  const active = document.activeElement;
  const editing = active && slide.contains(active) ? active : null;
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!/\\[([]/.test(t.nodeValue ?? '')) continue;
    const up = t.parentElement;
    if (!up || up.closest('mjx-container, pre, code, script, style, textarea, aside.notes') || editing?.contains(up)) continue;
    return true;
  }
  return false;
}

function soonest(step: () => void): () => void {
  if (!('scheduler' in window)) {
    const timer = setTimeout(step, 0);
    return () => clearTimeout(timer);
  }
  const stopped = new AbortController();
  scheduler.postTask(step, { priority: 'user-blocking', signal: stopped.signal }).catch((e) => stopped.signal.aborted || reportError(e));
  return () => stopped.abort();
}

type CanvasWatch = { timer: number; lastHash: number | null; stable: number; blank: boolean; looks: number; delay: number };

abstract class Pictures {
  protected readonly app: App;
  protected readonly scroller: HTMLElement;
  protected readonly hosts = new Map<Element, HTMLElement>();
  protected readonly inView = new Set<HTMLElement>();
  protected readonly shown = new Set<HTMLElement>();
  protected readonly folded = new Set<HTMLElement>();
  readonly taken = new WeakMap<Element, HTMLImageElement>();
  protected listShown = true;
  width: number;
  protected readonly seenBy: IntersectionObserver[];

  constructor(app: App, scroller: HTMLElement, width: number) {
    this.app = app;
    this.scroller = scroller;
    this.width = width;
    const watch = (hosts: Set<HTMLElement>, rootMargin: string) => new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const host = e.target as HTMLElement;
          if (e.isIntersecting) hosts.add(host);
          else hosts.delete(host);
          this.listShown = !!e.rootBounds?.width;
          if (this.listShown && !e.boundingClientRect.width) this.folded.add(host);
          else this.folded.delete(host);
          host.toggleAttribute('data-away', !this.inView.has(host));
        }
        this.fill();
      },
      { root: scroller, rootMargin },
    );
    this.seenBy = [watch(this.inView, '200px'), watch(this.shown, '0px')];
  }

  protected abstract fill(): void;

  protected added(_slide: Element): void {}

  protected dropped(_slide: Element, _host: HTMLElement): void {}

  protected deck(): Size {
    const s = this.app.slides() as HTMLElement;
    return { width: parseFloat(s.style.width) || s.offsetWidth || 1920, height: parseFloat(s.style.height) || s.offsetHeight || 1080 };
  }

  get pixels(): number {
    return Math.round(this.width * (window.devicePixelRatio || 1));
  }

  lacks(slide: Element): boolean {
    return this.hosts.has(slide) && this.taken.get(slide)?.naturalWidth !== this.pixels;
  }

  sees(slide: Element): boolean {
    const host = this.hosts.get(slide);
    return !!host && this.inView.has(host);
  }

  shows(slide: Element): boolean {
    const host = this.hosts.get(slide);
    return !!host && this.shown.has(host);
  }

  setHosts(next: Map<Element, HTMLElement>): void {
    for (const [slide, host] of this.hosts) {
      if (next.get(slide) === host) continue;
      for (const seen of this.seenBy) seen.unobserve(host);
      this.inView.delete(host);
      this.shown.delete(host);
      this.folded.delete(host);
      this.hosts.delete(slide);
      this.dropped(slide, host);
    }
    for (const [slide, host] of next) {
      if (this.hosts.get(slide) === host) continue;
      this.hosts.set(slide, host);
      this.added(slide);
      for (const seen of this.seenBy) seen.observe(host);
    }
    this.fill();
  }

  lookAgain(host: HTMLElement): void {
    for (const seen of this.seenBy) {
      seen.unobserve(host);
      seen.observe(host);
    }
  }

  setWidth(width: number): void {
    if (Math.abs(width - this.width) < 0.5) return;
    this.width = width;
    const scale = `scale(${width / this.deck().width})`;
    for (const host of this.hosts.values()) {
      const slides = host.shadowRoot?.querySelector<HTMLElement>('.beeson-thumb .slides');
      if (slides) slides.style.transform = scale;
    }
    this.fill();
  }
}

export class Copies extends Pictures {
  readonly source: Thumbs;
  private readonly detail: number;
  private readonly copied = new WeakMap<HTMLElement, number>();
  private pause: Promise<void> | null = null;

  constructor(app: App, source: Thumbs, scroller: HTMLElement, width: number, detail: number) {
    super(app, scroller, width);
    this.source = source;
    this.detail = detail;
    source.copies.add(this);
  }

  show(): void {
    const box = this.scroller.getBoundingClientRect();
    const seen = [...this.hosts.values()].filter((host) => {
      const r = host.getBoundingClientRect();
      return r.height > 0 && r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right;
    });
    for (const host of seen) {
      this.inView.add(host);
      this.shown.add(host);
      host.removeAttribute('data-away');
    }
    this.fill();
  }

  hide(): void {
    for (const seen of this.seenBy) seen.disconnect();
    this.inView.clear();
    this.shown.clear();
    for (const host of this.hosts.values()) host.setAttribute('data-away', '');
    this.hosts.clear();
  }

  protected dropped(_slide: Element, host: HTMLElement): void {
    this.copied.delete(host);
  }

  copyDrawn(): void {
    let deck: Size | null = null;
    for (const [slide, host] of this.hosts) {
      const drawing = this.source.drawings.get(slide);
      if (!drawing || !this.inView.has(host) || this.copied.get(host) === drawing) continue;
      const picture = this.taken.get(slide);
      const from = this.source.live(slide);
      const other = this.source.pictured(slide);
      if (picture) showPicture(host, picture);
      else if (from) copyInto(host, from, (deck ??= this.deck()), this.width, this.detail);
      else if (other) showPicture(host, smallCopy(other, this.pixels));
      else continue;
      this.copied.set(host, drawing);
    }
  }

  protected fill(): void {
    this.source.drawDue();
    this.copyDrawn();
    this.pause ??= whenAtRest(PAUSE).then(() => {
      this.pause = null;
      this.source.drawAgain([...this.hosts.keys()].filter((slide) => this.sees(slide) && !this.taken.has(slide)));
    });
  }
}

export class Thumbs extends Pictures {
  readonly copies = new Set<Copies>();
  readonly drawings = new WeakMap<Element, number>();
  private readonly dirty = new Set<Element>();
  private readonly themeOnly = new Set<Element>();
  private readonly timers = new Map<Element, number>();
  private readonly canvasWatch = new Map<Element, CanvasWatch>();
  private readonly waits = new Map<Element, number>();
  private readonly scenes = new WeakSet<Element>();
  private readonly unready = new WeakSet<Element>();
  private readonly hashes = new WeakMap<Element, number>();
  private taking = false;
  private wanted = new Set<Element>();
  private deckShown: boolean | null = null;
  private later: { rank: number; stop: () => void } | null = null;
  private ready = !('__slidesDefer' in window);

  constructor(app: App, scroller: HTMLElement) {
    super(app, scroller, DETAIL);
    watchActions();
    addEventListener('resize', () => void this.takeDue());
    document.addEventListener('beeson:ready', () => {
      this.ready = true;
      this.drawDue();
    }, { once: true });
    app.listen('slide', () => {
      const current = app.current();
      if (!current) return;
      this.restoreViewers(current);
      if (this.hosts.has(current) && hasOwnCanvas(current)) this.trackOwnCanvases(current);
    });
    const watch = new MutationObserver((records) => {
      const slides = new Set<Element>();
      for (const m of records) {
        if (!seen(m)) continue;
        const node = m.target instanceof Element ? m.target : m.target.parentElement;
        const slide = node?.closest('.reveal .slides > section');
        if (slide) slides.add(slide);
      }
      for (const s of slides) this.soon(s);
    });
    watch.observe(app.slides(), { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
    const moved = (e: Event) => {
      const slide = (e.target as Element | null)?.closest?.('tycho-viewer')?.closest('.reveal .slides > section');
      if (slide) this.soon(slide);
    };
    for (const type of ['pointerup', 'wheel', 'keyup']) app.slides().addEventListener(type, moved, { capture: true, passive: true });
  }

  live(slide: Element): HTMLElement | null {
    return this.hosts.get(slide)?.shadowRoot?.querySelector<HTMLElement>('.beeson-thumb') ?? null;
  }

  pictured(slide: Element): HTMLImageElement | null {
    return this.hosts.get(slide)?.shadowRoot?.querySelector<HTMLImageElement>('.beeson-picture') ?? null;
  }

  private filled(slide: Element): boolean {
    return !!(this.live(slide) ?? this.pictured(slide));
  }

  private places(): Pictures[] {
    return [this, ...this.copies];
  }

  drawAgain(slides: Element[]): void {
    for (const slide of slides) if (this.drawings.has(slide) && !this.live(slide)) this.markDue(slide);
    this.drawDue();
  }

  private async takeDue(): Promise<void> {
    if (this.taking) return;
    this.taking = true;
    try {
      while (this.untaken().length) {
        await whenAtRest();
        const due = this.untaken();
        if (due.length) await this.take(this.next(due));
      }
    } finally {
      this.taking = false;
      releaseFiles();
    }
  }

  private untaken(): Element[] {
    const places = this.places();
    return [...this.hosts.keys()].filter((slide) => this.drawings.has(slide) && !this.unready.has(slide) && (this.canvasWatch.get(slide)?.blank ?? true) && !this.dirty.has(slide) && !this.timers.has(slide) && (this.live(slide) || places.some((place) => place.lacks(slide))));
  }

  private async take(slide: Element): Promise<void> {
    const live = this.live(slide);
    if (!live || !isStyled(live)) return void this.draw(slide);
    const drawing = this.drawings.get(slide);
    const places = this.places().filter((place) => place.lacks(slide));
    const pictures = places.length ? await picturesOf(live, places.map((place) => place.width)).catch(() => null) : [];
    if (this.live(slide) !== live || this.drawings.get(slide) !== drawing || !isStyled(live) || this.dirty.has(slide)) return;
    if (!pictures) return void this.unready.add(slide);
    places.forEach((place, i) => place.taken.set(slide, pictures[i]));
    const taken = this.taken.get(slide);
    if (taken) showPicture(this.hosts.get(slide)!, taken);
    this.told(slide);
  }

  ahead(slides: Element[]): void {
    this.wanted = new Set(slides);
    this.fill();
  }

  private restoreViewers(slide: Element, retry = true): void {
    let pending = false;
    for (const v of slide.querySelectorAll<Viewer>('tycho-viewer')) {
      if (!staleViewers.has(v)) continue;
      if (!v.renderer) {
        staleViewers.delete(v);
        continue;
      }
      const panel = v.shadowRoot?.querySelector<HTMLElement>('.panel-area');
      if (!panel || !panel.clientWidth || !panel.clientHeight) {
        pending = true;
        continue;
      }
      staleViewers.delete(v);
      const area = 'stageSize' in v ? 'stageSize' : 'panelAreaSize';
      v[area] = { w: panel.clientWidth, h: panel.clientHeight };
      try {
        v.draw();
      } catch {}
    }
    if (pending && retry) requestAnimationFrame(() => this.restoreViewers(slide, false));
  }

  private stopCanvasWatch(slide: Element): void {
    const state = this.canvasWatch.get(slide);
    if (!state) return;
    clearTimeout(state.timer);
    this.canvasWatch.delete(slide);
  }

  private trackOwnCanvases(slide: Element): void {
    this.stopCanvasWatch(slide);
    const state: CanvasWatch = { timer: 0, lastHash: null, stable: 0, blank: false, looks: 0, delay: CANVAS_POLL };
    this.canvasWatch.set(slide, state);
    const check = () => {
      if (this.canvasWatch.get(slide) !== state) return;
      const host = this.hosts.get(slide);
      if (!host || !slide.isConnected || !hasOwnCanvas(slide)) {
        this.canvasWatch.delete(slide);
        void this.takeDue();
        return;
      }
      const thumb = this.live(slide);
      const sources = ownCanvases(slide);
      const { hash, blank } = look(sources);
      if (!thumb) {
        const same = hash === this.hashes.get(slide);
        if (this.filled(slide) && !same) this.soon(slide, 0);
        if (blank && same) {
          state.blank = true;
          return again();
        }
        this.canvasWatch.delete(slide);
        return;
      }
      if (hash !== state.lastHash) {
        const dests = ownCanvases(thumb);
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const scale = DETAIL / this.deck().width;
        sources.forEach((src, i) => {
          const dest = dests[i];
          if (!dest) return;
          if (!dest.width || !dest.height) {
            const w = src.offsetWidth || parseFloat(src.style.width) || src.width;
            const h = src.offsetHeight || parseFloat(src.style.height) || src.height;
            dest.width = Math.max(1, Math.round(w * scale * ratio));
            dest.height = Math.max(1, Math.round(h * scale * ratio));
            dest.style.width = `${w}px`;
            dest.style.height = `${h}px`;
          }
          dest.getContext('2d')?.clearRect(0, 0, dest.width, dest.height);
          if (src.width && src.height) shrinkByHalves(dest, [src]);
        });
        state.lastHash = hash;
        this.hashes.set(slide, hash);
        state.stable = 0;
        state.blank = false;
        state.delay = CANVAS_POLL;
        this.told(slide);
      } else {
        state.stable += 1;
      }
      state.looks += 1;
      if (state.stable >= 2 || (!slide.classList.contains('present') && state.looks >= HIDDEN_LOOKS)) {
        if (blank) state.blank = true;
        else this.canvasWatch.delete(slide);
        void this.takeDue();
        if (!blank) return;
      }
      again();
    };
    const again = () => {
      if (state.blank) state.delay = Math.min(2 * state.delay, BLANK_POLL);
      state.timer = window.setTimeout(check, state.delay);
    };
    state.timer = window.setTimeout(check, CANVAS_POLL);
  }

  private watch(viewer: Viewer): void {
    if (this.scenes.has(viewer)) return;
    this.scenes.add(viewer);
    const again = () => {
      const slide = viewer.closest('.reveal .slides > section');
      if (slide) this.soon(slide);
    };
    const subscribe = () => viewer.store?.subscribe?.((change) => {
      if (change !== 'frame' || !viewer.store?.playing) again();
    });
    if (viewer.renderer) subscribe();
    else {
      void whenLoaded(viewer).then(() => {
        subscribe();
        again();
      });
    }
  }

  protected added(slide: Element): void {
    this.themeOnly.delete(slide);
    this.changed(slide);
  }

  protected dropped(slide: Element): void {
    this.themeOnly.delete(slide);
    this.stopCanvasWatch(slide);
  }

  soon(slide: Element, delay = DELAY): void {
    this.themeOnly.delete(slide);
    clearTimeout(this.timers.get(slide));
    this.timers.set(
      slide,
      window.setTimeout(() => {
        this.timers.delete(slide);
        this.changed(slide);
        this.drawDue();
      }, delay),
    );
  }

  flipTheme(): void {
    for (const s of this.hosts.keys()) {
      const pictured = !this.live(s);
      if (pictured) this.changed(s);
      if (redrawnLater(s) || (pictured && isCssOnly(s))) continue;
      if (!pictured && !this.timers.has(s) && !this.dirty.has(s)) this.themeOnly.add(s);
      clearTimeout(this.timers.get(s));
      this.timers.set(
        s,
        window.setTimeout(() => {
          this.timers.delete(s);
          this.changed(s);
          this.drawDue();
        }, THEME_DELAY),
      );
    }
    this.drawDue();
  }

  all(): void {
    for (const s of this.hosts.keys()) if (!redrawnLater(s)) this.soon(s);
  }

  redrawn(): void {
    for (const s of this.hosts.keys()) if (redrawnLater(s)) this.soon(s, 100);
  }

  private changed(slide: Element): void {
    for (const place of this.places()) place.taken.delete(slide);
    this.markDue(slide);
  }

  private markDue(slide: Element): void {
    this.dirty.add(slide);
    this.hosts.get(slide)?.setAttribute('data-due', '');
  }

  private told(slide: Element): void {
    this.drawings.set(slide, (this.drawings.get(slide) ?? 0) + 1);
    for (const copy of this.copies) copy.copyDrawn();
  }

  private draw(slide: Element): boolean {
    const host = this.hosts.get(slide);
    const themeSwitch = this.themeOnly.delete(slide);
    this.dirty.delete(slide);
    host?.removeAttribute('data-due');
    this.unready.add(slide);
    if (!host || !slide.isConnected) return false;
    if (themeSwitch && isCssOnly(slide)) {
      const wrap = host.shadowRoot?.querySelector<HTMLElement>('.beeson-thumb');
      if (wrap) {
        const mode = document.documentElement.dataset.theme;
        if (mode) wrap.dataset.theme = mode;
        else delete wrap.dataset.theme;
        host.dataset.drawn = String(Number(host.dataset.drawn ?? 0) + 1);
        this.unready.delete(slide);
        this.told(slide);
        return false;
      }
    }
    const waited = this.waits.get(slide) ?? 0;
    if (waited < WAITS && rawTex(slide)) {
      this.waits.set(slide, waited + 1);
      this.soon(slide);
      if (host.shadowRoot?.querySelector('.beeson-thumb')) return false;
    } else this.waits.delete(slide);
    const pending = drawInto(host, slide, this.deck(), this.width, DETAIL);
    host.dataset.drawn = String(Number(host.dataset.drawn ?? 0) + 1);
    this.told(slide);
    const live = this.live(slide);
    if (!pending) this.unready.delete(slide);
    else {
      void pending.then(() => {
        this.told(slide);
        if (this.live(slide) === live) this.unready.delete(slide);
        void this.takeDue();
      }, () => {});
    }
    for (const v of slide.querySelectorAll<Viewer>('tycho-viewer')) this.watch(v);
    if (hasOwnCanvas(slide)) this.trackOwnCanvases(slide);
    return true;
  }

  private urgent(slide: Element): boolean {
    return this.sees(slide) || [...this.copies].some((copy) => copy.sees(slide));
  }

  private expected(slide: Element): boolean {
    return slide === this.app.current() && !this.filled(slide) && this.app.nav.shown && !this.hosts.get(slide)?.hasAttribute('data-away');
  }

  private turn(slide: Element): number {
    if (this.shows(slide) || this.expected(slide) || [...this.copies].some((copy) => copy.shows(slide))) return this.filled(slide) ? 1 : 0;
    return this.urgent(slide) ? 2 : 3;
  }

  private next(due: Element[]): Element {
    const turns = due.map((slide) => this.turn(slide));
    return due[turns.indexOf(Math.min(...turns))];
  }

  private due(): { slides: Element[]; rank: number } {
    const waiting = [...this.hosts].filter(([slide]) => this.dirty.has(slide));
    const urgent = waiting.map(([slide]) => slide).filter((slide) => this.urgent(slide) || this.expected(slide));
    if (urgent.length) return { slides: urgent, rank: urgent.some((slide) => this.turn(slide) < 2) ? 3 : 2 };
    const current = this.app.current();
    const rendered = (host: HTMLElement) => !phone() && this.listShown && !this.folded.has(host);
    const early = (slide: Element) => this.wanted.has(slide) && !(slide === current && this.drawings.has(slide)) && (this.deckShown ??= this.app.slides().checkVisibility());
    const due = waiting.filter(([slide, host]) => host.hasAttribute('data-away') && (rendered(host) || early(slide)));
    return { slides: due.map(([slide]) => slide), rank: due.some(([, host]) => rendered(host)) ? 1 : 0 };
  }

  protected fill(): void {
    this.deckShown = null;
    this.drawDue();
  }

  drawDue(): void {
    if (!this.ready) return;
    for (const slide of this.themeOnly) if (this.dirty.has(slide) && this.urgent(slide) && isCssOnly(slide)) this.draw(slide);
    const { slides, rank } = this.due();
    if (!slides.length) return void this.takeDue();
    if (this.later) {
      if (this.later.rank >= rank) return;
      this.later.stop();
    }
    const step = () => this.step();
    if (rank === 3) this.later = { rank, stop: soonest(step) };
    else if (rank === 2 || typeof requestIdleCallback !== 'function') {
      const timer = window.setTimeout(step, rank === 2 ? 0 : 16);
      this.later = { rank, stop: () => clearTimeout(timer) };
    } else {
      const idle = requestIdleCallback(step, { timeout: rank ? 200 : 2000 });
      this.later = { rank, stop: () => cancelIdleCallback(idle) };
    }
  }

  private step(): void {
    this.later = null;
    for (let { slides } = this.due(); slides.length; { slides } = this.due()) {
      if (this.draw(this.next(slides))) break;
    }
    this.drawDue();
  }
}

let navigatorThumbs: Thumbs | null = null;

export const copies = (app: App, scroller: HTMLElement, width: number, detail = width): Copies => new Copies(app, navigatorThumbs!, scroller, width, detail);

export function install(app: App): void {
  const nav = app.nav as unknown as { list: HTMLElement; useThumbs(t: Thumbs): void };
  const thumbs = new Thumbs(app, nav.list);
  navigatorThumbs = thumbs;
  nav.useThumbs(thumbs);
  followTheme(thumbs);
}

function followTheme(thumbs: Thumbs): void {
  document.addEventListener('beeson:redrawn', () => thumbs.redrawn());
  document.addEventListener('beeson:logos', () => {
    thumbs.all();
    thumbs.redrawn();
  });
  new MutationObserver(() => thumbs.flipTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
