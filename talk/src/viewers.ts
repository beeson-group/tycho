import type { Deck } from './reveal.d.ts';
import { stepShown, transitionsEnd } from './video.ts';

export type Viewer = HTMLElement & {
  readonly state?: object | null;
  readonly playing: boolean;
  readonly time: number;
  play(): void;
  seek(t: number): void;
};

const running = new WeakSet<Viewer>();
const turns = new WeakMap<Viewer, number>();
let turn = 0;
const loads = new WeakMap<Element, Promise<void>>();
const preparations = new WeakMap<Viewer, Promise<void>>();
const prepared = new WeakSet<Viewer>();
const SECONDS_BETWEEN_PICTURES = 0.5;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const loaded = (v: Element) => ((v as Viewer).state ?? null) !== null;
const failed = (v: Element) => !!v.shadowRoot?.querySelector('.status.error');

export function whenLoaded(v: Element): Promise<void> {
  let load = loads.get(v);
  if (!load) {
    load = new Promise((done) => {
      if (loaded(v) || failed(v)) return done();
      let settled = false;
      let raf = 0;
      let observer: MutationObserver | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        observer?.disconnect();
        done();
      };
      const check = () => {
        if (loaded(v) || failed(v)) finish();
      };
      const watch = () => {
        if (settled) return;
        check();
        if (settled) return;
        const root = v.shadowRoot;
        if (!root) {
          raf = requestAnimationFrame(watch);
          return;
        }
        observer = new MutationObserver(check);
        observer.observe(root, { attributes: true, attributeFilter: ['class', 'hidden'], childList: true, subtree: true });
        check();
      };
      if (window.customElements?.get('tycho-viewer')) watch();
      else if (window.customElements?.whenDefined) void window.customElements.whenDefined('tycho-viewer').then(watch);
      else watch();
    });
    loads.set(v, load);
  }
  return load;
}

const onScreen = (v: Element) =>
  new Promise<void>((done) => {
    new IntersectionObserver((entries, observer) => {
      if (!entries.at(-1)!.isIntersecting) return;
      observer.disconnect();
      done();
    }).observe(v);
  });

const moving = () =>
  document.getAnimations().some((a) => a.playState === 'running') ||
  [...document.querySelectorAll('video')].some((video) => !video.paused) ||
  [...document.querySelectorAll<Viewer>('tycho-viewer')].some((v) => v.playing);

async function drawThrough(v: Viewer): Promise<void> {
  await whenLoaded(v);
  if (!loaded(v)) return;
  await onScreen(v);
  while (!running.has(v) && moving()) await sleep(100);
  if (v.playing) return;
  const cover = v.animate({ opacity: [0, 0] }, 1);
  cover.pause();
  v.seek(Number.MAX_VALUE);
  for (let t = v.time; t > 0 && !v.playing; t -= SECONDS_BETWEEN_PICTURES) {
    v.seek(t);
    await onScreen(v);
  }
  if (!v.playing) v.seek(0);
  await onScreen(v);
  cover.cancel();
}

function whenPrepared(v: Viewer): Promise<void> {
  let drawn = preparations.get(v);
  if (!drawn) {
    drawn = drawThrough(v).then(() => void prepared.add(v));
    preparations.set(v, drawn);
  }
  return drawn;
}

const plays = (v: Element, slide: Element) => {
  if (v.hasAttribute('data-autoplay')) return true;
  const step = v.closest('.fragment.play');
  return !!step && slide.contains(step);
};

function hold(v: Viewer): void {
  if (loaded(v)) v.seek(0);
  else void whenLoaded(v).then(() => {
    if (!running.has(v)) v.seek(0);
  });
}

async function start(viewers: Viewer[]): Promise<void> {
  const mine = ++turn;
  for (const v of viewers) {
    running.add(v);
    turns.set(v, mine);
  }
  const play = (ready: Viewer[]) => {
    const current = ready.filter((v) => turns.get(v) === mine && running.has(v) && loaded(v));
    for (const v of current) v.seek(0);
    for (const v of current) v.play();
  };
  const waiting = viewers.filter((v) => !prepared.has(v));
  if (waiting.length) {
    for (const v of viewers) hold(v);
    await Promise.race([Promise.all(waiting.map(whenPrepared)), sleep(5000)]);
  }
  const late = viewers.filter((v) => !loaded(v));
  play(viewers);
  for (const v of late) void whenPrepared(v).then(() => play([v]));
}

function stop(v: Viewer): void {
  running.delete(v);
  turns.delete(v);
  hold(v);
}

export function stepViewers(slide: Element, shown: (v: Element) => boolean = (v) => stepShown(v, slide)): void {
  const starts: Viewer[] = [];
  for (const v of slide.querySelectorAll<Viewer>('tycho-viewer')) {
    if (!plays(v, slide)) continue;
    if (shown(v)) {
      if (!running.has(v)) starts.push(v);
    } else stop(v);
  }
  if (starts.length) void start(starts);
}

function leave(slide: Element): void {
  const left = [...slide.querySelectorAll<Viewer>('tycho-viewer')].filter((v) => plays(v, slide));
  if (!left.length) return;
  const mine = ++turn;
  for (const v of left) {
    running.delete(v);
    turns.set(v, mine);
  }
  setTimeout(() => {
    for (const v of left) if (turns.get(v) === mine) hold(v);
  }, transitionsEnd(getComputedStyle(slide)) + 50);
}

export function rewindViewers(slide: Element): void {
  void start([...slide.querySelectorAll<Viewer>('tycho-viewer')].filter((v) => running.has(v) && v.time > 0));
}

export function initViewers(deck: Deck): void {
  for (const v of document.querySelectorAll<Viewer>('.reveal .slides tycho-viewer')) {
    const slide = v.closest('section');
    if (!slide || !plays(v, slide)) continue;
    hold(v);
    if (!deck.isSpeakerNotes()) void whenPrepared(v);
  }
  const previewed = () => deck.isSpeakerNotes() || deck.isOverview();
  const sync = () => {
    const slide = deck.getCurrentSlide();
    if (slide) stepViewers(slide, (v) => stepShown(v, slide) && !(v.hasAttribute('data-autoplay') && previewed()));
  };
  deck.on('slidechanged', (event) => {
    const previous = (event as Event & { previousSlide?: HTMLElement | null }).previousSlide;
    if (previous && previous !== deck.getCurrentSlide()) leave(previous);
    sync();
  });
  deck.on('fragmentshown', sync);
  deck.on('fragmenthidden', sync);
  deck.on('overviewshown', sync);
  deck.on('overviewhidden', sync);
  deck.on('sync', () => queueMicrotask(sync));
  sync();
}
