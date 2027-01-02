import { Orbits } from './orbits.ts';
import { Dots, register as registerDrawing } from './dots.ts';
import { withoutOptions } from './address.ts';
import { initChrome, refreshChrome } from './chrome.ts';
import { mountCitations, syncCitations } from './citations.ts';
import { initClick } from './click.ts';
import { initControls } from './controls.ts';
import { initCursor, togglePointer } from './cursor.ts';
import { initFullscreen, toggleFullscreen } from './fullscreen.ts';
import { mountPlots, unmountPlot, type PlotView } from './plot.ts';
import { markViewers, stillViewers } from './print.ts';
import { mountLogos } from './logos.ts';
import { mountQr } from './qr.ts';
import { mountShapes } from './shapes.ts';
import { compilingFigure, figuresReady, mountFigures, previewFigure, redrawFigures, reloadFigure } from './tikz.ts';
import { initScrub } from './scrub.ts';
import { keepSlidesApart } from './slide-moves.ts';
import { initOverview } from './overview.ts';
import { mount as mountSurfaces, onRestore, three, unmount as unmountSurface } from './surface.ts';
import type { Surface } from './surface.ts';
import { mount as mountBundles, unmount as unmountBundle, type Bundle } from './bundle.ts';
import { fly } from './fly.ts';
import { fileOf, fitView, register, trajectoriesFor, type Placed, type View } from './trajectories.ts';
import { builtIn } from './backdrops.ts';
import { addRestoreSteps, applyAll, applySteps, backdropCues, backdropsWaiting, initSteps, initTimedSteps, typeset, type Internal } from './steps.ts';
import { numberTheorems } from './theorems.ts';
import { counting, mark, typedSlide } from './counting.ts';
import { forDeck, get, hold, initSwitcher, initTheme, set, toggle } from './switcher.ts';
import { coverAll, initVideos } from './video.ts';
import { typesetLabel } from './drawn-text.ts';
import { finishViewers, initViewers, rewindViewers } from './viewers.ts';
import { scenes, serveScenes } from './scene-files.ts';
import { COVER_LIMIT } from './cover-limit.ts';
import { slideFinished } from './first-slide.ts';
import { exported, themeFile, unpackLarge } from './files.ts';
import { refuseFiles } from './refuse-files.ts';
import { paperOf, printStyle, slideSizeOf } from './paper.ts';
import type { Deck, RevealOptions, SlideEvent } from './reveal.d.ts';

function numberOf(slide: HTMLElement | null | undefined, counted: HTMLElement[]): [string, string, string] {
  if (slide?.dataset.appendix) return [`A${slide.dataset.appendix}`, '', ''];
  if (!slide || slide.dataset.visibility === 'uncounted') return ['', '', ''];
  return [String(counted.indexOf(slide) + 1), '/', counted.length as unknown as string];
}

function numberPages(slides: Set<Element>): void {
  const pages = [...document.querySelectorAll<HTMLElement>('.reveal .pdf-page')];
  const own = pages.map((page) => page.querySelector<HTMLElement>(':scope > section'));
  const counted = own.filter((s): s is HTMLElement => !!s && slides.has(s) && s.dataset.visibility !== 'uncounted');
  let html = '';
  pages.forEach((page, i) => {
    const slide = own[i];
    if (slide && slides.has(slide)) {
      const [a, delimiter, b] = numberOf(slide, counted);
      html = typeof b === 'number' ? `<span class="slide-number-a">${a}</span><span class="slide-number-delimiter">${delimiter}</span><span class="slide-number-b">${b}</span>` : a;
    }
    const number = page.querySelector('.slide-number-pdf');
    if (number) number.innerHTML = html;
  });
}

const allSlides = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.reveal .slides section')].filter((s) => !s.querySelector('section'));
const nearFirst = (slide: HTMLElement): HTMLElement[] => {
  const slides = allSlides(), at = Math.max(0, slides.indexOf(slide));
  return [...slides.slice(at), ...slides.slice(0, at).reverse()];
};

type AnimatePair = { from: HTMLElement; to: HTMLElement; options?: { scale?: boolean; styles?: (string | { property: string })[] } };
type AnimateHost = { getAutoAnimatePairs(from: HTMLElement, to: HTMLElement): AnimatePair[]; Reveal: Deck };

const TEXT_BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, ul, ol, dl, blockquote, .foot';

function matchAutoAnimate(this: AnimateHost, from: HTMLElement, to: HTMLElement): AnimatePair[] {
  const seen = new Set<HTMLElement>();
  const unique = this.getAutoAnimatePairs(from, to).filter((pair) => (seen.has(pair.to) ? false : (seen.add(pair.to), true)));
  const pairs = unique.filter(
    (pair) => pair.to.hasAttribute('data-id') || !unique.some((outer) => outer.to !== pair.to && outer.to.tagName !== 'PRE' && outer.to.contains(pair.to)),
  );
  const styles = this.Reveal.getConfig().autoAnimateStyles ?? DEFAULTS.autoAnimateStyles ?? [];
  for (const pair of pairs) {
    if (pair.from.matches(TEXT_BLOCKS)) pair.options = { ...pair.options, scale: false, styles: [...(pair.options?.styles ?? styles), 'width'] };
  }
  return pairs;
}

const DEFAULTS: RevealOptions = {
  width: 1920,
  height: 1080,
  margin: 0,
  minScale: 0.1,
  maxScale: 3,
  hash: true,
  transition: 'fade',
  backgroundTransition: 'none',
  autoAnimateDuration: 0.5,
  autoAnimateEasing: 'ease-out',
  autoAnimateUnmatched: true,
  autoAnimateMatcher: matchAutoAnimate,
  autoAnimateStyles: ['opacity', 'color', 'background-color', 'padding', 'font-size', 'line-height', 'letter-spacing', 'border-width', 'border-color', 'border-radius', 'outline', 'outline-offset', 'translate', 'rotate'],
  progress: true,
  slideNumber: (slide: HTMLElement) => numberOf(slide, window.Reveal.getSlides()),
  controls: false,
  jumpToSlide: false,
  center: false,
  pdfSeparateFragments: true,
  pdfMaxPagesPerSlide: 1,
  scrollActivationWidth: 0,
};

const POSTER_OPTIONS: RevealOptions = { progress: false, slideNumber: false, pdfSeparateFragments: false, showNotes: false, autoPlayMedia: false };

const TRACED = ['title', 'section', 'closing'];

type Backdrop = Orbits | Dots;
const backdrops: Backdrop[] = [];
const backdropOf = (el: HTMLElement): Backdrop | undefined => Dots.of(el) ?? Orbits.of(el);
const drawBackdrop = (el: HTMLElement, placed?: Placed): Backdrop => (Dots.draws(el) ? new Dots(el, placed) : new Orbits(el, placed));
const surfaces: (Surface | Bundle)[] = [];
onRestore(() => { for (const s of surfaces) s.draw(); });
const plots: PlotView[] = [];

if (exported()) unpackLarge();
const EDITING = !exported() && new URLSearchParams(location.search).has('edit');
if (EDITING && !window.BeesonPlaces && document.readyState === 'loading') document.write(`<script src="${themeFile('editor-places.js')}"></script>`);
if (!EDITING) refuseFiles();
const PLAYED = !EDITING && window.parent !== window && new URLSearchParams(location.search).has('from-editor');
const RECEIVER = window.parent !== window && /receiver/i.test(location.search);
const TAB = !EDITING && window.parent === window && !!window.opener && new URLSearchParams(location.search).has('from-editor');
const ENDS = (PLAYED || TAB) && !/controls=false/.test(location.search);
const COVERED = (PLAYED || TAB) && !RECEIVER;
const limit = COVERED ? new Promise<void>((done) => setTimeout(done, COVER_LIMIT - performance.now())) : new Promise<void>(() => {});
const toEditor = (eventName: string, state: unknown = window.Reveal.getState()) => (RECEIVER ? window.parent.opener : TAB ? window.opener : window.parent)?.postMessage(JSON.stringify({ namespace: 'beeson', eventName, state }), '*');
let speaker: Window | null = null;

function sameOrigin(ev: MessageEvent): boolean {
  if (ev.origin !== 'null') return ev.origin === location.origin;
  if (location.protocol !== 'file:') return false;
  const from = ev.source as Window | null;
  try {
    return !!from && (from === window.parent || from === window.opener || from.opener === window || (EDITING ? from === document.querySelector<HTMLIFrameElement>('.beeson-showing > div > iframe')?.contentWindow : from.parent?.opener === window));
  } catch {
    return false;
  }
}

window.addEventListener('message', (ev) => { if (typeof ev.data === 'string' && !sameOrigin(ev)) ev.stopImmediatePropagation(); }, true);

function shareMath(view: Document): void {
  for (const id of ['MJX-SVG-styles', 'MJX-SVG-global-cache']) {
    const own = document.getElementById(id);
    const shared = view.getElementById(id);
    if (!own || own.isEqualNode(shared)) continue;
    shared?.remove();
    view.body.append(view.importNode(own, true));
  }
}

function fromSpeaker(ev: MessageEvent): void {
  let m: { namespace?: string; eventName?: string; state?: unknown } | null = null;
  try {
    const from = ev.source as Window | null;
    if (from?.opener === window) {
      speaker = from;
      if (from.document.readyState === 'loading') from.document.close();
      shareMath(from.document);
    }
    if (from?.parent?.opener === window && typeof ev.data === 'string') m = JSON.parse(ev.data);
  } catch {
    return;
  }
  if (m?.namespace === 'beeson' && m.eventName === 'edit') (PLAYED || TAB ? toEditor('edit', m.state ?? window.Reveal.getState()) : edit());
}

type Indices = { indexh?: number; indexv?: number; indexf?: number };
const stepOf = (s: Indices) => `${s.indexh ?? 0}/${s.indexv ?? 0}/${s.indexf ?? -1}`;

function passKeys(): void {
  window.addEventListener('keydown', (ev) => {
    ev.stopImmediatePropagation();
    const speaker = window.parent as typeof window;
    const passed = new speaker.KeyboardEvent('keydown', ev);
    Object.defineProperty(passed, 'keyCode', { value: ev.keyCode });
    if (!speaker.document.dispatchEvent(passed)) ev.preventDefault();
  }, true);
}

function receiveSteps(deck: Deck): void {
  let posted: string[] = [];
  let left: string | null = null;
  let last: string | null = null;
  const post = () => {
    const config = deck.getConfig();
    if (!config.postMessageEvents) return;
    const step = stepOf(deck.getState());
    if (last !== null && step !== last) {
      if (!posted.length) left = last;
      last = step;
      posted.push(step);
      return;
    }
    config.postMessageEvents = false;
    queueMicrotask(() => (config.postMessageEvents = true));
  };
  deck.on('ready', () => (last = stepOf(deck.getState())));
  for (const type of ['slidechanged', 'fragmentshown', 'fragmenthidden']) deck.on(type, post);
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || typeof ev.data !== 'string' || !deck.isReady()) return;
    let m: { method?: string; args?: Indices[] } | null = null;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    const state = m?.method === 'setState' ? m.args?.[0] : null;
    if (!state || typeof state !== 'object') return;
    ev.stopImmediatePropagation();
    const step = stepOf(state);
    const at = posted.indexOf(step);
    if (at >= 0 || (posted.length && step === left)) {
      posted = posted.slice(at + 1);
      return;
    }
    posted = [];
    const config = deck.getConfig();
    const posts = config.postMessageEvents;
    config.postMessageEvents = false;
    try {
      deck.setState(state as Parameters<Deck['setState']>[0]);
    } finally {
      config.postMessageEvents = posts;
      last = stepOf(deck.getState());
    }
  });
}

function edit(): void {
  speaker?.close();
  const params = new URLSearchParams(location.search);
  params.set('edit', '');
  location.href = `${location.href.split(/[?#]/)[0]}?${params.toString().replace(/=(?=&|$)/g, '')}${location.hash}`;
}

const AT_REST = EDITING || /[?&]still\b/.test(location.search);
const still = () => EDITING || Orbits.reduced() || window.Reveal.isPrintView() || /print-pdf/.test(location.search);

function mountBackdrops(scope: ParentNode): void {
  for (const el of scope.querySelectorAll<HTMLElement>('.backdrop')) {
    const o = backdropOf(el) ?? drawBackdrop(el);
    if (!backdrops.includes(o)) backdrops.push(o);
  }
}

function remount(scope: ParentNode = document): void {
  mountBackdrops(scope);
  if (scope.querySelector('.surface') && (!deferred()?.tycho || three())) {
    for (const s of [...mountSurfaces(scope), ...mountBundles(scope)]) if (!surfaces.includes(s)) surfaces.push(s);
  }
  for (const p of mountPlots(scope)) if (!plots.includes(p)) plots.push(p);
}

function hydrateMedia(scope: ParentNode): void {
  for (const img of scope.querySelectorAll<HTMLImageElement>('img[data-defer-src]')) {
    const src = img.getAttribute('data-defer-src');
    if (src !== null && !img.hasAttribute('src')) img.setAttribute('src', src);
    img.removeAttribute('data-defer-src');
  }
  for (const video of scope.querySelectorAll<HTMLVideoElement>('video[data-defer-poster], video[data-defer-preload]')) {
    const poster = video.getAttribute('data-defer-poster');
    if (poster !== null && !video.hasAttribute('poster')) video.setAttribute('poster', poster);
    video.removeAttribute('data-defer-poster');
    if (video.hasAttribute('data-defer-preload')) {
      video.removeAttribute('preload');
      video.removeAttribute('data-defer-preload');
    }
  }
}

type DeferredScripts = { tycho?: string; mathjaxConfig?: string; mathjax?: string; rest: string[] };
const deferred = (): DeferredScripts | undefined => (window as { __slidesDefer?: DeferredScripts }).__slidesDefer;
const loadScript = (src: string): Promise<void> =>
  new Promise((done, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => done();
    s.onerror = () => fail(new Error(`could not load ${src}`));
    document.head.append(s);
  });

let tychoLoad: Promise<void> | null = null;
function ensureTycho(): Promise<void> {
  const src = deferred()?.tycho;
  if (!src || window.customElements?.get('tycho-viewer')) return Promise.resolve();
  return (tychoLoad ??= loadScript(src).catch((e) => {
    tychoLoad = null;
    console.warn(e);
  }));
}

function* texIn(root: Element): Generator<Element> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (el && /\\\(|\\\[/.test(n.nodeValue ?? '') && !el.closest('code, pre, .mathjax_ignore, script, style, textarea')) yield el;
  }
}

const hasTexIn = (root: Element): boolean => !texIn(root).next().done;

const needsMathIn = (root: Element): boolean => !!root.querySelector('.label, .plot') || hasTexIn(root);

const typesetDone = new WeakSet<Element>();
const typesetInFlight = new WeakMap<Element, Promise<void>>();
const staleSlides = new Set<HTMLElement>();
let themeTransitioning = false;
let themeTimer = 0;
let themeDrainToken = 0;
let mathStartup: Promise<unknown> | null = null;
let mathDrainQueue: HTMLElement[] = [];
let mathDrainRunning = false;
let mathDrainWaiters: (() => void)[] = [];
let prepareQueue: HTMLElement[] = [];
let prepareRunning = false;
let prepareWaiters: (() => void)[] = [];
const pendingSurfaces: HTMLElement[] = [];

const inViewTransition = (): boolean =>
  themeTransitioning || !!(document as Document & { activeViewTransition?: unknown }).activeViewTransition;

let showOpen = false;
document.addEventListener('beeson:show', (ev) => {
  showOpen = !!(ev as CustomEvent<{ open?: boolean }>).detail?.open;
});
const hiddenByShow = (): boolean => showOpen;
const pauseBackground = (): boolean => inViewTransition() || hiddenByShow();

const sliceQueue: (() => void)[] = [];
const sliceChannel = new MessageChannel();
let sliceDue = false;
let frameAt = 0;
let frameTime = 16;
const sliceBudget = (): number => (EDITING ? 8 : Math.max(3, Math.min(8, frameTime / 2)));
function nextSlice(): void {
  if (sliceDue || !sliceQueue.length) return;
  sliceDue = true;
  const send = () => sliceChannel.port2.postMessage(null);
  if (EDITING) return send();
  const raf = requestAnimationFrame((t) => {
    clearTimeout(timer);
    if (t > frameAt) frameTime = Math.min(frameTime, t - frameAt);
    frameAt = t;
    send();
  });
  const timer = window.setTimeout(() => {
    cancelAnimationFrame(raf);
    send();
  }, 200);
}
sliceChannel.port1.onmessage = () => {
  sliceDue = false;
  sliceQueue.shift()?.();
  nextSlice();
};
const scheduleSlice = (fn: () => void): void => {
  if (pauseBackground()) {
    window.setTimeout(fn, 150);
    return;
  }
  sliceQueue.push(fn);
  nextSlice();
};

function typesetSlide(slide: HTMLElement | null | undefined): Promise<void> {
  if (!slide?.isConnected || typesetDone.has(slide) || !window.MathJax?.startup?.promise) return Promise.resolve();
  const existing = typesetInFlight.get(slide);
  if (existing) return existing;
  if (!hasTexIn(slide)) {
    typesetDone.add(slide);
    return Promise.resolve();
  }
  const run = (async () => {
    try {
      await mathStartup?.catch(() => undefined);
      await window.MathJax?.typesetPromise?.([slide]);
    } catch (e) {
      console.warn(e);
    } finally {
      typesetDone.add(slide);
      typesetInFlight.delete(slide);
      if (slide.isConnected) applySteps(slide);
    }
  })();
  typesetInFlight.set(slide, run);
  return run;
}

function enqueueMathDrain(slides: HTMLElement[], current: HTMLElement | null): Promise<void> {
  for (const s of slides) {
    if (s !== current && !typesetDone.has(s) && hasTexIn(s) && !mathDrainQueue.includes(s)) mathDrainQueue.push(s);
  }
  if (!mathDrainQueue.length && !mathDrainRunning) return Promise.resolve();
  let blocks: Element[] = [];
  return new Promise((done) => {
    mathDrainWaiters.push(done);
    if (mathDrainRunning) return;
    mathDrainRunning = true;
    const step = () => {
      if (pauseBackground()) {
        window.setTimeout(step, 150);
        return;
      }
      const start = performance.now();
      const runBatch = async () => {
        while (mathDrainQueue.length) {
          if (pauseBackground()) {
            window.setTimeout(step, 150);
            return;
          }
          if (!EDITING && !blocks.length) blocks = [...new Set(texIn(mathDrainQueue[0]))];
          const block = blocks.shift();
          if (block && hasTexIn(block)) await window.MathJax!.typesetPromise!([block]).catch(console.warn);
          if (!blocks.length) await typesetSlide(mathDrainQueue.shift());
          if (performance.now() - start >= sliceBudget()) {
            scheduleSlice(step);
            return;
          }
        }
        mathDrainRunning = false;
        const waiters = mathDrainWaiters;
        mathDrainWaiters = [];
        for (const w of waiters) w();
      };
      void runBatch();
    };
    scheduleSlice(step);
  });
}

function prioritizeSlide(slide: HTMLElement | null | undefined): void {
  if (!slide) return;
  const pi = prepareQueue.indexOf(slide);
  if (pi > 0) {
    prepareQueue.splice(pi, 1);
    prepareQueue.unshift(slide);
  }
  const mi = mathDrainQueue.indexOf(slide);
  if (mi > 0) {
    mathDrainQueue.splice(mi, 1);
    mathDrainQueue.unshift(slide);
  }
}

let mathStarted: Promise<void> | null = null;
function startMath(): Promise<void> {
  const startup = window.MathJax?.startup;
  if (!startup?.promise) return Promise.resolve();
  if (!mathStarted) {
    mathStartup = startup.promise;
    const slide = window.Reveal.getCurrentSlide();
    const first = mathStartup.then(() => typesetSlide(slide));
    const all = first.then(() => enqueueMathDrain(nearFirst(slide), slide));
    mathStarted = EDITING ? all : first;
    startup.promise = mathStarted;
    void mathStarted.then(() => document.dispatchEvent(new Event('beeson:math-ready')));
  }
  return mathStarted;
}

let mathjaxLoad: Promise<void> | null = null;
function loadMathJax(): Promise<void> {
  const d = deferred();
  if (!d?.mathjax || (!mathjaxLoad && window.MathJax?.startup?.promise)) return Promise.resolve();
  return (mathjaxLoad ??= (async () => {
    for (const href of [d.mathjaxConfig, d.mathjax!, d.mathjax!.replace(/tex-svg\.js$/, 'mathjax-tex-font/svg.js')]) {
      if (href) document.head.append(Object.assign(document.createElement('link'), { rel: 'preload', as: 'script', href }));
    }
    if (d.mathjaxConfig) await loadScript(d.mathjaxConfig);
    await loadScript(d.mathjax!);
  })().catch((e) => {
    mathjaxLoad = null;
    delete document.body.dataset.mathjax;
    console.warn(e);
  }));
}

async function ensureMathJax(): Promise<void> {
  await loadMathJax();
  await startMath();
}

async function typesetCurrent(slide: HTMLElement): Promise<void> {
  await loadMathJax();
  void startMath();
  await typesetSlide(slide);
}

let warmFn: ((gate?: () => Promise<unknown>) => void) | null = null;
function warm(gate?: () => Promise<unknown>): void {
  const run = warmFn;
  warmFn = null;
  run?.(gate);
}

const gone = (slide: Element | null | undefined) => Promise.allSettled((slide?.getAnimations() ?? []).map((a) => a.finished));
const within = (slide: Element | null | undefined) => (slide ? backdrops.filter((o) => slide.contains(o.el)) : []);
const surfacesOf = (slide: Element | null | undefined) => (slide ? surfaces.filter((s) => slide.contains(s.el)) : []);
const plotsIn = (slide: Element | null | undefined) => (slide ? plots.filter((p) => slide.contains(p.el)) : []);

function stepPlots(slide: Element): void {
  const own = plotsIn(slide);
  for (const p of own) { p.fit(); p.syncSteps(); }
  if (own.length) applySteps(slide);
}

const waiting = (o: Backdrop) => o.el.classList.contains('fragment') && !o.el.classList.contains('visible');
const held = (o: Backdrop, slide: Element | null = o.el.closest('section')): boolean => backdropsWaiting(slide);
const restOrComplete = (o: Backdrop) => (!EDITING && held(o) ? o.reset() : o.complete());

function animated(o: Backdrop, slide: Element | null = o.el.closest('section')): boolean {
  if (waiting(o) || held(o, slide)) return false;
  const loop = o.el.hasAttribute('data-loop');
  if (slide?.hasAttribute('data-auto-animate')) return loop;
  return loop || o.el.hasAttribute('data-live') || TRACED.some((c) => slide?.classList.contains(c)) || backdropCues(slide).length > 0;
}

function playBackdrop(o: Backdrop, slide: HTMLElement): void {
  o.fit();
  if (still()) { restOrComplete(o); return; }
  if (waiting(o) || held(o, slide)) { o.reset(); return; }
  const loop = o.el.hasAttribute('data-loop');
  if (slide.hasAttribute('data-auto-animate')) {
    o.complete();
    const seconds = Number(slide.dataset.autoAnimateDuration ?? window.Reveal.getConfig().autoAnimateDuration ?? 1);
    setTimeout(() => {
      if (window.Reveal.getCurrentSlide() !== slide) return;
      o.fit();
      if (loop) o.start();
    }, seconds * 1000 + 50);
  } else if (animated(o, slide)) {
    o.reset();
    o.start();
  } else o.complete();
}

function show(slide: HTMLElement): void {
  stepPlots(slide);
  for (const p of plotsIn(slide)) if (still()) p.still(); else p.start();
  for (const o of within(slide)) playBackdrop(o, slide);
  for (const s of surfacesOf(slide)) {
    s.fit();
    s.sync(false);
    if (!still()) s.start();
  }
}

function mountWithin(root: Element): void {
  remount();
  mountQr(root);
  mountShapes(root);
  void mountFigures(root, get());
  numberTheorems();
  mountCitations();
  for (const o of backdrops) if (root.contains(o.el)) { o.fit(); o.complete(); }
  for (const s of surfaces) if (root.contains(s.el)) { s.fit(); s.sync(false); s.draw(); }
  for (const p of plots) if (root.contains(p.el)) { p.fit(); p.syncSteps(); p.still(); }
  if (root.matches('tycho-viewer') || root.querySelector('tycho-viewer')) {
    markViewers();
    syncViewers(get());
    if (AT_REST) finishViewers(root);
  }
  const slide = root.closest('.reveal .slides section');
  if (slide) applySteps(slide);
}

function remountBackdrop(el: HTMLElement): Backdrop {
  const at = backdrops.findIndex((o) => o.el === el);
  (at >= 0 ? backdrops[at] : backdropOf(el))?.destroy();
  const o = drawBackdrop(el);
  if (at >= 0) backdrops.splice(at, 1, o);
  else backdrops.push(o);
  o.complete();
  void o.ready.then(() => o.complete());
  return o;
}

function remountWidget(el: HTMLElement): void {
  if (el.matches('.backdrop')) {
    remountBackdrop(el);
    return;
  }
  if (el.matches('.surface')) {
    const idx = surfaces.findIndex((s) => s.el === el);
    if (idx >= 0) surfaces.splice(idx, 1);
    unmountSurface(el);
    unmountBundle(el);
    mountWithin(el.parentElement ?? document.documentElement);
    return;
  }
  if (el.matches('.plot')) {
    const idx = plots.findIndex((p) => p.el === el);
    if (idx >= 0) plots.splice(idx, 1);
    unmountPlot(el);
    mountWithin(el.parentElement ?? document.documentElement);
    return;
  }
  if (el.matches('.tikz')) void mountFigures(el, get());
}

function unmountWithin(root: Element): void {
  for (let i = backdrops.length - 1; i >= 0; i--) if (root.contains(backdrops[i].el)) backdrops.splice(i, 1)[0].destroy();
  for (let i = surfaces.length - 1; i >= 0; i--) {
    const el = surfaces[i].el;
    if (!root.contains(el)) continue;
    surfaces.splice(i, 1);
    unmountSurface(el);
    unmountBundle(el);
  }
  for (let i = plots.length - 1; i >= 0; i--) if (root.contains(plots[i].el)) unmountPlot(plots.splice(i, 1)[0].el);
}

function preview(el: HTMLElement, placed?: Placed): Backdrop {
  const o = drawBackdrop(el, placed);
  o.complete();
  void o.ready.then(() => o.complete());
  return o;
}

async function fitWindow(el: HTMLElement, box?: { left: number; top: number; width: number; height: number }): Promise<View | null> {
  if (Dots.draws(el)) {
    const dots = Dots.of(el);
    await dots?.ready;
    return dots?.viewFitted(box) ?? null;
  }
  const trajectories = fileOf(el) !== null ? (await trajectoriesFor(el)).trajectories : builtIn(el.dataset.backdrop ?? '');
  const b = box ?? { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
  const paper = paperOf(document.body);
  return b.width && b.height ? fitView(trajectories, b, paper ? slideSizeOf(paper) : { width: 1920, height: 1080 }) : null;
}

function completeAll(scope: ParentNode = document): void {
  remount(scope);
  const all = scope === document;
  for (const o of all ? backdrops : within(scope as Element)) { o.fit(); restOrComplete(o); }
  for (const s of all ? surfaces : surfacesOf(scope as Element)) { s.fit(); s.sync(false); s.draw(); }
  for (const p of all ? plots : plotsIn(scope as Element)) { p.fit(); p.syncSteps(); p.still(); }
  if (AT_REST) finishViewers(scope);
  if (all) applyAll(document);
  else if (scope instanceof Element && scope.matches('section')) applySteps(scope);
  else applyAll(scope);
}

function enqueuePrepare(slides: HTMLElement[], current: HTMLElement | null): Promise<void> {
  const ordered = current ? [current, ...slides.filter((s) => s !== current)] : slides;
  for (const s of ordered) if (!prepareQueue.includes(s)) prepareQueue.push(s);
  if (!prepareQueue.length && !prepareRunning) return Promise.resolve();
  return new Promise((done) => {
    prepareWaiters.push(done);
    if (prepareRunning) return;
    prepareRunning = true;
    const step = () => {
      if (pauseBackground()) {
        window.setTimeout(step, 150);
        return;
      }
      const start = performance.now();
      for (;;) {
        const next = prepareQueue.shift();
        if (!next) {
          prepareRunning = false;
          const waiters = prepareWaiters;
          prepareWaiters = [];
          for (const w of waiters) w();
          return;
        }
        if (!next.isConnected) continue;
        const hadWork = !!next.querySelector('img[data-defer-src], video[data-defer-poster], video[data-defer-preload], .tikz, .backdrop, .surface, .plot, tycho-viewer');
        hydrateMedia(next);
        void mountFigures(next, get());
        if (next.querySelector('.surface') && deferred()?.tycho && !three() && !pendingSurfaces.includes(next)) pendingSurfaces.push(next);
        if (still()) completeAll(next);
        else remount(next);
        syncViewers(get(), next);
        if (hadWork || performance.now() - start > sliceBudget()) {
          scheduleSlice(step);
          return;
        }
      }
    };
    scheduleSlice(step);
  });
}

function drainPendingSurfaces(): Promise<void> {
  if (!pendingSurfaces.length) return Promise.resolve();
  return new Promise((done) => {
    const step = () => {
      if (pauseBackground()) {
        window.setTimeout(step, 150);
        return;
      }
      const next = pendingSurfaces.shift();
      if (!next) return done();
      if (next.isConnected) {
        if (still()) completeAll(next);
        else remount(next);
      }
      scheduleSlice(step);
    };
    scheduleSlice(step);
  });
}

function updateSlideTheme(slide: HTMLElement | null | undefined, theme: 'dark' | 'light'): void {
  if (!slide) return;
  staleSlides.delete(slide);
  for (const o of within(slide)) o.redraw();
  for (const s of surfacesOf(slide)) { s.recolor(); s.draw(); }
  redrawFigures(theme, slide);
  syncViewers(theme, slide);
}

async function uncover(deck: Deck, mathFor: (slide: HTMLElement) => Promise<unknown>): Promise<void> {
  const finished = async () => {
    let slide: HTMLElement;
    do await slideFinished((slide = deck.getCurrentSlide()), within(slide), () => mathFor(slide));
    while (deck.getCurrentSlide() !== slide);
  };
  await Promise.race([finished(), limit]);
  const slide = deck.getCurrentSlide();
  if (!still()) show(slide);
  for (const video of slide.querySelectorAll('video')) if (!video.paused) video.currentTime = 0;
  rewindViewers(slide);
  delete document.body.dataset.unfinished;
  if (!Orbits.reduced()) document.body.animate({ opacity: [0, 1] }, { duration: 400, easing: 'ease-out' });
  if (PLAYED) toEditor('finished');
}

function layOutAllWhileReady(slides: Element): void {
  document.addEventListener('ready', () => slides.classList.add('all-laid-out'), { capture: true, once: true });
  document.addEventListener('ready', () => slides.classList.remove('all-laid-out'), { once: true });
}

async function start(options: Partial<RevealOptions> = {}): Promise<void> {
  const deck = window.Reveal;
  if (COVERED) document.body.dataset.unfinished = '';
  if (PLAYED) await Promise.race([new Promise((done) => requestAnimationFrame(() => setTimeout(done))), new Promise((done) => setTimeout(done, 100))]);
  const plugins = [...(options.plugins ?? [])];
  if (window.RevealNotes && !plugins.includes(window.RevealNotes)) plugins.push(window.RevealNotes);
  if (window.RevealHighlight && !EDITING && !plugins.includes(window.RevealHighlight)) plugins.push(window.RevealHighlight);
  if (!RECEIVER) initSwitcher();
  if (!EDITING) {
    const tops = [...document.querySelectorAll<HTMLElement>('.reveal .slides > section')];
    mark(tops, counting(tops));
  }
  const paper = paperOf(document.body);
  if (paper) document.documentElement.setAttribute('data-still', '');
  mountLogos();
  mountQr(document);
  mountShapes(document);
  numberTheorems();
  mountCitations();
  const lazy = !!deferred() && !/print-pdf/.test(location.search);
  if (!EDITING && (deferred()?.mathjax || window.MathJax?.startup?.promise)) document.body.dataset.mathjax = '';
  if (!lazy) void mountFigures(document, get());
  markViewers();
  const slides = new Set(document.querySelectorAll('.reveal .slides section'));
  deck.on('pdf-ready', () => {
    const printed = paperOf(document.body);
    if (printed) document.head.append(Object.assign(document.createElement('style'), { textContent: printStyle(printed) }));
    hydrateMedia(document);
    numberPages(slides);
    completeAll();
    mountShapes(document);
    void mountFigures(document, get());
    mountCitations();
    coverAll(document);
    void typeset().then(() => applyAll(document));
    syncViewers(get());
    void stillViewers();
  });
  const hooks: { internal?: Internal } = {};
  if (!EDITING) plugins.push({ id: 'beeson-restore', init: (reveal: unknown) => { hooks.internal = reveal as Internal; addRestoreSteps(document); } });
  if (RECEIVER) receiveSteps(deck);
  if (RECEIVER && !/postMessageEvents=true/.test(location.search)) passKeys();
  const editing: Partial<RevealOptions> = EDITING ? { showHiddenSlides: true, focusBodyOnPageVisibilityChange: false } : PLAYED && !RECEIVER ? { postMessageEvents: true } : {};
  if (EDITING && !document.querySelector('script[data-slides-editor]')) document.head.append(Object.assign(document.createElement('script'), { src: themeFile('editor.js') }));
  const config = { ...DEFAULTS, ...editing, ...options, ...(paper && POSTER_OPTIONS), ...(paper && slideSizeOf(paper)), plugins };
  const size = { w: Number(config.width), h: Number(config.height) };
  const giveSize = (w: number, h: number) => {
    document.body.style.setProperty('--slide-width', `${w}px`);
    document.body.style.setProperty('--slide-height', `${h}px`);
  };
  if (paper) {
    giveSize(size.w, size.h);
    new MutationObserver(() => {
      const now = paperOf(document.body);
      if (!now) return;
      const { width, height } = slideSizeOf(now);
      const had = deck.getConfig();
      if (width === had.width && height === had.height) return;
      giveSize(width, height);
      deck.configure({ width, height });
      document.dispatchEvent(new CustomEvent('beeson:paper'));
    }).observe(document.body, { attributes: true, attributeFilter: ['data-paper'] });
  }
  if (size.w > 0 && size.h > 0) window.BeesonPlaces?.(size);
  if (EDITING) layOutAllWhileReady(document.querySelector('.reveal .slides')!);
  await withoutOptions(() => deck.initialize(config));

  initChrome();
  initSteps(deck);
  syncCitations();
  void document.fonts.ready.then(() => syncCitations());
  const { internal } = hooks;
  if (internal) initTimedSteps(deck, forDeck, internal);
  const { autoSlide } = deck.getConfig();
  const time = (delay: typeof autoSlide) => {
    deck.getConfig().autoSlide = delay;
    internal?.cueAutoSlide();
  };
  if (COVERED) time(false);
  let current = deck.getCurrentSlide();
  let waits = lazy && !EDITING;
  let turn = 0;
  const load = async (slide: HTMLElement): Promise<void> => {
    prioritizeSlide(slide);
    hydrateMedia(slide);
    void mountFigures(slide, get());
    mountBackdrops(slide);
    serveNext();
    const loose = [...slide.querySelectorAll('img')].filter((img) => !img.complete && img.getClientRects().length && !img.closest('.figure-box'));
    if (!EDITING && (loose.length || needsMathIn(slide))) slide.dataset.loading = '';
    const placed = loose.map((img) => new Promise((done) => (img.addEventListener('load', done, { once: true }), img.addEventListener('error', done, { once: true }))));
    await Promise.race([limit, Promise.all([slide.querySelector('tycho-viewer, .surface') && ensureTycho(), needsMathIn(slide) && typesetCurrent(slide), ...(EDITING ? [] : placed)])]);
    delete slide.dataset.loading;
  };
  const mathForUncover = (slide: HTMLElement): Promise<unknown> => {
    if (!needsMathIn(slide)) return Promise.resolve();
    const first = lazy ? typesetCurrent(slide) : typesetSlide(slide);
    return slide.querySelector('.label, .plot') ? Promise.all([first, window.MathJax?.startup?.promise]) : first;
  };
  if (lazy) {
    warmFn = (gate) => {
      const mountRest = async () => {
        await Promise.all([ensureTycho(), ensureMathJax(), ...deferred()!.rest.map((src) => loadScript(src).catch(console.warn))]);
        await gate?.();
        await enqueuePrepare(nearFirst(deck.getCurrentSlide()), deck.getCurrentSlide());
        await drainPendingSurfaces();
        if (deck.getCurrentSlide() !== current) {
          remount(deck.getCurrentSlide());
          if (!still()) show(deck.getCurrentSlide());
        }
        syncViewers(get());
        waits = false;
        document.dispatchEvent(new Event('beeson:ready'));
      };
      void mountRest();
    };
    do await load((current = deck.getCurrentSlide()));
    while (deck.getCurrentSlide() !== current);
  } else if (!/print-pdf/.test(location.search)) void startMath();
  remount(lazy ? current : document);
  initCursor(() => backdrops, () => deck.getCurrentSlide(), !EDITING);
  deck.addKeyBinding({ keyCode: 68, key: 'D', description: 'Switch dark and light' }, (ev) => { if (forDeck(ev)) toggle(); });
  deck.addKeyBinding({ keyCode: 80, key: 'P', description: 'Pointer' }, (ev) => { if (forDeck(ev)) togglePointer(); });
  deck.addKeyBinding(70, (ev) => { if (forDeck(ev)) (PLAYED ? toEditor('fullscreen') : toggleFullscreen()); });
  deck.registerKeyboardShortcut('F', 'Full screen on and off');
  if (!EDITING && !deck.isPrintView() && !/print-pdf/.test(location.search)) {
    if (!PLAYED) initFullscreen();
    initScrub(deck);
    initOverview(deck);
    initVideos(deck);
    if (!AT_REST) initViewers(deck);
    if (internal) initClick(deck, () => internal.cueAutoSlide(), ENDS ? () => toEditor('edit') : undefined);
  }
  if (PLAYED || TAB) for (const keyCode of [27, 69]) deck.addKeyBinding(keyCode, (ev) => { if (forDeck(ev)) toEditor('edit', ENDS ? undefined : null); });
  else if (!EDITING) deck.addKeyBinding({ keyCode: 69, key: 'E', description: 'Edit the deck' }, (ev) => { if (forDeck(ev)) (RECEIVER ? toEditor('edit') : edit()); });
  if (PLAYED) document.addEventListener('keydown', (ev) => { if (ev.keyCode === 83 && forDeck(ev)) toEditor('speaker'); }, true);
  let typed = '';
  if ((PLAYED && !RECEIVER) || TAB) {
    document.addEventListener('keydown', (ev) => { if (!/^[0-9]$/.test(ev.key) && ev.key !== 'Enter') typed = ''; }, true);
    for (let d = 0; d < 10; d++) for (const keyCode of [48 + d, 96 + d]) deck.addKeyBinding(keyCode, (ev) => { if (forDeck(ev)) typed = (typed + d).slice(-4); });
    deck.addKeyBinding(13, (ev) => {
      if (deck.isOverview()) deck.toggleOverview(false);
      else if (forDeck(ev) && !typed) deck.next();
      else if (forDeck(ev)) {
        const shown = [...document.querySelectorAll<HTMLElement>('.reveal .slides > section')];
        const slide = typedSlide(shown, shown.filter((s) => s.dataset.visibility !== 'uncounted'), Number(typed));
        if (slide) deck.slide(shown.indexOf(slide), 0, -1);
      }
      typed = '';
    });
    deck.addKeyBinding(8, (ev) => { if (forDeck(ev)) deck.prev(); });
  }
  if (ENDS) document.addEventListener('keydown', (ev) => {
    if (!['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'N'].includes(ev.key) || (ev.key === 'Enter' && typed)) return;
    if (!forDeck(ev) || deck.isOverview() || !deck.isLastSlide() || deck.availableFragments().next) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    toEditor('edit');
  }, true);
  if (!EDITING && !RECEIVER) window.addEventListener('message', fromSpeaker);
  if (PLAYED || TAB) window.addEventListener('pagehide', () => speaker?.close());

  if (still()) completeAll(lazy ? current : document);
  else show(current);
  if (COVERED) void uncover(deck, mathForUncover).then(() => time(autoSlide));
  if (lazy && !EDITING) void Promise.all([document.fonts.ready, ...within(current).map((o) => o.ready)]).then(() => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(warm, 80))));
  keepSlidesApart(deck);
  deck.on('slidechanged', (event) => {
    const ev = event as SlideEvent;
    prioritizeSlide(ev.currentSlide);
    if (staleSlides.has(ev.currentSlide)) updateSlideTheme(ev.currentSlide, get());
    if (!still()) void gone(ev.previousSlide).then(() => {
      if (ev.previousSlide !== deck.getCurrentSlide()) for (const o of within(ev.previousSlide)) if (!deck.getCurrentSlide().contains(o.el)) o.reset();
    });
    const before = surfacesOf(ev.previousSlide);
    for (const s of before) s.stop();
    const key = (s: { el: HTMLElement }) => JSON.stringify(Object.entries(s.el.dataset).filter(([k]) => k !== 'surfaceState' && k !== 'shown').sort());
    for (const s of surfacesOf(ev.currentSlide)) {
      const from = before.find((b) => key(b) === key(s));
      if (from) s.follow(from as Surface & Bundle);
    }
    for (const p of plotsIn(ev.previousSlide)) if (!ev.currentSlide.contains(p.el)) p.leave();
    const mine = ++turn;
    if (waits || (!EDITING && !/print-pdf/.test(location.search) && !typesetDone.has(ev.currentSlide) && hasTexIn(ev.currentSlide))) {
      current = ev.currentSlide;
      void load(current).then(() => {
        remount(ev.currentSlide);
        if (turn === mine) show(ev.currentSlide);
      });
    } else show(ev.currentSlide);
    syncCitations();
  });
  const step = () => {
    for (const s of surfacesOf(deck.getCurrentSlide())) s.sync(!still());
    stepPlots(deck.getCurrentSlide());
    syncCitations(deck.getCurrentSlide());
  };
  deck.on('fragmentshown', (event) => {
    step();
    if (!still()) fly(deck.getCurrentSlide(), (event as Event & { fragments?: Element[] }).fragments ?? []);
  });
  deck.on('fragmenthidden', step);
  const stepped = (event: Event) => {
    const shown = (event as Event & { fragments?: HTMLElement[] }).fragments ?? [];
    const cue = shown.some((f) => f.hasAttribute('data-backdrop-play'));
    for (const o of within(deck.getCurrentSlide())) if (cue || shown.includes(o.el)) playBackdrop(o, deck.getCurrentSlide());
  };
  deck.on('fragmentshown', stepped);
  deck.on('fragmenthidden', stepped);
  deck.on('resize', () => {
    const seen = ({ el }: { el: HTMLElement }) => el.checkVisibility?.({ visibilityProperty: true }) ?? true;
    const all = window.Reveal.isPrintView() || deck.isOverview(), active = deck.getCurrentSlide();
    for (const o of all ? backdrops : within(active)) if (seen(o)) o.fit();
    for (const s of all ? surfaces : surfacesOf(active)) if (seen(s)) s.fit();
    stepPlots(active);
  });
  document.addEventListener('beeson:plot-drawn', (ev) => {
    const slide = (ev.target as Element).closest('.reveal .slides section');
    if (slide) applySteps(slide);
  });
  syncViewers(get());
  if (document.readyState !== 'complete') window.addEventListener('load', serveNext, { once: true });
  document.addEventListener('beeson:theme', () => {
    const theme = get();
    if (window.Reveal.isPrintView()) {
      staleSlides.clear();
      for (const o of backdrops) o.redraw();
      for (const s of surfaces) { s.recolor(); s.draw(); }
      redrawFigures(theme);
      syncViewers(theme);
      document.dispatchEvent(new Event('beeson:redrawn'));
      return;
    }
    const active = deck.getCurrentSlide();
    updateSlideTheme(active, theme);
    for (const slide of allSlides()) if (slide !== active) staleSlides.add(slide);
    for (const o of backdrops) {
      const s = o.el.closest('section');
      if (s && s !== active) staleSlides.add(s);
    }
    for (const s of surfaces) {
      const sec = s.el.closest('section');
      if (sec && sec !== active) staleSlides.add(sec);
    }
    clearTimeout(themeTimer);
    const token = ++themeDrainToken;
    themeTransitioning = true;
    themeTimer = window.setTimeout(() => {
      themeTransitioning = false;
      const drain = () => {
        if (token !== themeDrainToken) return;
        if (hiddenByShow()) {
          window.setTimeout(drain, 150);
          return;
        }
        const next = staleSlides.values().next().value as HTMLElement | undefined;
        if (!next) {
          document.dispatchEvent(new Event('beeson:redrawn'));
          return;
        }
        staleSlides.delete(next);
        if (next.isConnected) updateSlideTheme(next, get());
        if (staleSlides.size) {
          if (typeof requestIdleCallback === 'function') requestIdleCallback(drain, { timeout: 200 });
          else window.setTimeout(drain, 0);
        } else {
          document.dispatchEvent(new Event('beeson:redrawn'));
        }
      };
      drain();
    }, 600);
  });
}

function syncViewers(theme: string, scope: ParentNode = document): void {
  for (const viewer of scope.querySelectorAll('tycho-viewer')) {
    if (!viewer.hasAttribute('data-keep-theme')) viewer.setAttribute('theme', theme);
    viewer.setAttribute('data-prevent-swipe', '');
  }
  serveNext();
}

const serveNext = (): void => serveScenes(() => window.Reveal?.getCurrentSlide?.());

initTheme();
if (!EDITING && !/print-pdf/.test(location.search)) initControls();
if (!document.querySelector('meta[name="color-scheme"]')) document.head.append(Object.assign(document.createElement('meta'), { name: 'color-scheme', content: 'light dark' }));

if (!EDITING && exported() && new URLSearchParams(location.search).has('edit')) {
  const told = document.createElement('dialog');
  told.className = 'beeson-not-editable';
  told.textContent = 'This single web page cannot be edited. To edit the talk, open index.html in its talk folder and add ?edit to its address.';
  told.addEventListener('click', () => told.close());
  document.body.append(told);
  told.show();
}

const Beeson = {
  start,
  theme: { get, set: (theme: 'dark' | 'light') => set(theme), toggle: () => toggle(), hold },
  backdrops,
  animated,
  surfaces,
  plots,
  figures: { get ready(): Promise<void> { return figuresReady(); }, reload: reloadFigure, preview: previewFigure, compiling: compilingFigure },
  trajectories: register,
  drawing: registerDrawing,
  mount: mountWithin,
  remount: remountBackdrop,
  remountWidget,
  unmount: unmountWithin,
  preview,
  fitWindow,
  typesetLabel,
  ensureMathJax,
  warm,
  scenes,
  refreshChrome: (): void => {
    refreshChrome();
    numberTheorems();
    mountCitations();
  },
  version: __VERSION__,
};

declare global {
  interface Window {
    Beeson: typeof Beeson;
    BeesonPlaces?: (size: { w: number; h: number }) => void;
  }
}

window.Beeson = Beeson;
