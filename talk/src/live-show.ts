import { counting, mark } from './counting.ts';
import { LOGO_ATTRS } from './editor/tokens.ts';
import { bustLogos, bustMedia, mediaPathOf, renewal } from './media-bust.ts';

type LivePayload = {
  v: string;
  mediaRev: number;
  media?: Record<string, string>;
  text?: string;
  base?: string;
  unchanged?: boolean;
};

type Place = { indexh: number; indexv: number; indexf?: number };

type RevealApi = {
  isReady(): boolean;
  isPrintView(): boolean;
  getCurrentSlide(): HTMLElement | null;
  getIndices(): { h: number; v: number };
  getState(): Place;
  setState(s: Place): void;
  dispatchEvent(event: { type: string; data: Record<string, unknown> }): void;
  sync(): void;
  layout(): void;
  on(event: string, fn: () => void): void;
};

type BeesonApi = {
  mount?(root: Element): void;
  unmount?(root: Element): void;
  refreshChrome?(): void;
};

const POLL_MS = 1200;
const TOPS = '.reveal .slides > section';
const LEFT_OUT = 'section[data-visibility="hidden"]:empty';

const slidesIn = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(TOPS)];
const shown = (slide: Element): boolean => !slide.matches(LEFT_OUT) && !(slide.childElementCount && [...slide.children].every((el) => el.matches(LEFT_OUT)));
const steps = (slide: Element): Element[] => [...slide.children].filter((el) => el.localName === 'section');
const sameSteps = (a: Element[], b: Element[]): boolean => a.length !== b.length || a.every((step, k) => shown(step) === shown(b[k]));

function copyOf(slide: HTMLElement): HTMLElement {
  const copy = document.importNode(slide, true);
  for (const step of steps(copy)) if (!shown(step)) step.remove();
  return copy;
}

function placeIn(known: Element[], incoming: Element[], was: Place): { place: Place; left: boolean } {
  const at = known.indexOf(known.filter(shown)[was.indexh]);
  const indexh = incoming.slice(0, Math.max(at, 0)).filter(shown).length;
  if (at < 0 || !shown(incoming[at])) return { place: { ...was, indexh, indexv: 0, indexf: undefined }, left: true };
  const before = steps(known[at]);
  const now = steps(incoming[at]);
  const step = before.indexOf(before.filter(shown)[was.indexv]);
  if (step < 0 || before.length !== now.length) return { place: { ...was, indexh }, left: false };
  const indexv = now.slice(0, step).filter(shown).length;
  return shown(now[step]) ? { place: { ...was, indexh, indexv }, left: false } : { place: { ...was, indexh, indexv, indexf: undefined }, left: true };
}

const LIVE_CSS = `
.beeson-live-pill { position: fixed; left: 14px; bottom: 14px; z-index: 90; display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 999px; background: rgba(20, 22, 28, 0.72); color: #f5f5f7; border: 1px solid rgba(255, 255, 255, 0.16); font: 600 11px/1 system-ui, sans-serif; backdrop-filter: blur(8px); opacity: 0.35; transition: opacity 0.2s ease; }
.beeson-live-pill:hover, .beeson-live-pill.pending { opacity: 0.96; }
.beeson-live-pill button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; padding: 2px 4px; cursor: pointer; border-radius: 4px; }
.beeson-live-pill button:hover { background: rgba(255, 255, 255, 0.14); }
.beeson-live-pill .dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; }
.beeson-live-pill.paused .dot { background: #9ca3af; }
.beeson-live-pill .apply { background: #f59e0b; color: #111827; padding: 2px 6px; }
@media print { .beeson-live-pill { display: none !important; } }
html.reveal-print .beeson-live-pill { display: none !important; }
`;

function initLiveShow(): void {
  const params = new URLSearchParams(location.search);
  if (params.has('edit') || params.has('print-pdf')) return;
  const win = window as unknown as { Reveal?: RevealApi; Beeson?: BeesonApi; MathJax?: { typesetPromise?(els: Element[]): Promise<unknown> } };
  const style = document.createElement('style');
  style.id = 'beeson-live-show-style';
  style.textContent = LIVE_CSS;
  document.head.append(style);

  const tag = document.querySelector<HTMLScriptElement>('script[data-slides-version]');
  let version = tag?.dataset.slidesVersion ?? '';
  const servedMediaRev = Number(tag?.dataset.slidesMediaRev ?? NaN);
  let paused = false;
  let timer = 0;
  let pendingCurrent: { slide: HTMLElement; next: HTMLElement } | null = null;
  let lastMedia: Map<string, string> | null = null;
  let latest: HTMLElement[] | null = null;
  const slidesOf = (html: string) => slidesIn(new DOMParser().parseFromString(html, 'text/html'));

  const pill = document.createElement('div');
  pill.className = 'beeson-live-pill';
  const dot = document.createElement('span');
  dot.className = 'dot';
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.textContent = 'Live';
  const applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'apply';
  applyBtn.textContent = 'Update (U)';
  applyBtn.hidden = true;
  pill.append(dot, toggleBtn, applyBtn);
  if (window.parent === window || !params.has('receiver')) document.body.append(pill);

  const renderPill = () => {
    pill.classList.toggle('paused', paused);
    pill.classList.toggle('pending', !!pendingCurrent);
    toggleBtn.textContent = paused ? 'Paused' : 'Live';
    applyBtn.hidden = !pendingCurrent;
  };

  const slidesContainer = () => document.querySelector<HTMLElement>('.reveal .slides');

  const mountSlide = async (el: HTMLElement) => {
    const mj = win.MathJax;
    if (mj?.typesetPromise) {
      try {
        await mj.typesetPromise([el]);
      } catch {}
    }
    win.Beeson?.mount?.(el);
    win.Beeson?.refreshChrome?.();
  };

  const swap = (old: HTMLElement, next: HTMLElement): HTMLElement => {
    const copy = copyOf(next);
    win.Beeson?.unmount?.(old);
    old.replaceWith(copy);
    return copy;
  };

  const renewed = new Map<string, string>();
  const settle = async (sections: HTMLElement[], place: Place | null, left = false) => {
    for (const sec of sections) bustMedia(sec, renewed);
    if (latest) mark(slidesIn(document), counting(latest), latest.filter(shown));
    const reveal = win.Reveal;
    if (reveal?.isReady()) {
      const previousSlide = reveal.getCurrentSlide();
      reveal.sync();
      const { h, v } = reveal.getIndices();
      if (place) reveal.setState(place);
      const now = reveal.getIndices();
      if (left && now.h === h && now.v === v) reveal.dispatchEvent({ type: 'slidechanged', data: { indexh: h, indexv: v, previousSlide, currentSlide: reveal.getCurrentSlide() } });
    }
    for (const sec of sections) if (sec.isConnected) await mountSlide(sec);
    if (reveal?.isReady()) reveal.layout();
  };

  const placeNow = (): Place | null => (win.Reveal?.isReady() ? win.Reveal.getState() : null);

  const applyPendingNow = async () => {
    const req = pendingCurrent;
    if (!req) return;
    pendingCurrent = null;
    renderPill();
    if (req.slide.isConnected) await settle([swap(req.slide, req.next)], placeNow());
  };

  let listed: Record<string, string> | null = null;
  const refreshMedia = (hashes: Record<string, string>, rev: number) => {
    if (listed) bustLogos(listed, hashes);
    listed = hashes;
    const first = lastMedia === null;
    const known = (lastMedia ??= new Map());
    const changed = new Map<string, string>();
    for (const [path, hash] of Object.entries(hashes)) {
      const prev = known.get(path);
      known.set(path, hash);
      if (prev === undefined ? !first || (!Number.isNaN(servedMediaRev) && rev !== servedMediaRev) : prev !== hash) changed.set(path, renewal(hash));
    }
    for (const [path, version] of changed) renewed.set(path, version);
    bustMedia(document, changed);
  };

  const COMPLEX = 'aside.notes, mjx-container, [data-defer-src], [data-defer-poster], tycho-viewer, .tikz, .surface, .plot, .qr, .backdrop, canvas, svg';
  const REVEAL_STYLE = /^(?:top:\s*-?[\d.]+px;\s*)?display:\s*(?:block|none);?$/;
  const cleanSection = (el: HTMLElement): string | null => {
    if (el.querySelector(COMPLEX)) return null;
    const copy = el.cloneNode(true) as HTMLElement;
    copy.classList.remove('present', 'past', 'future');
    if (!copy.classList.length) copy.removeAttribute('class');
    copy.removeAttribute('hidden');
    copy.removeAttribute('aria-hidden');
    const style = copy.getAttribute('style');
    if (style !== null && REVEAL_STYLE.test(style.trim())) copy.removeAttribute('style');
    if (copy.getAttribute('data-visibility') === 'uncounted' && copy.matches('.title, .section, .closing')) copy.removeAttribute('data-visibility');
    return copy.outerHTML;
  };

  const reconcileDeck = async (html: string, base?: string) => {
    const container = slidesContainer();
    if (!container) return;
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.body.classList.toggle('no-logo', parsed.body.classList.contains('no-logo'));
    document.body.classList.toggle('no-lockup', parsed.body.classList.contains('no-lockup'));
    for (const name of LOGO_ATTRS) {
      const file = parsed.body.getAttribute(name);
      if (file === null) document.body.removeAttribute(name);
      else if (mediaPathOf(document.body.getAttribute(name) ?? '') !== mediaPathOf(file)) document.body.setAttribute(name, file);
    }
    bustMedia(document.body, renewed, (el) => el === document.body);
    const { paper } = parsed.body.dataset;
    if (paper && document.body.dataset.paper && paper !== document.body.dataset.paper) document.body.dataset.paper = paper;
    if (parsed.title && parsed.title !== document.title) document.title = parsed.title;
    const incoming = slidesIn(parsed);
    const known = latest ?? (base === undefined ? null : slidesOf(base));
    const existing = slidesIn(document);
    const activeTop = (win.Reveal?.isReady() ? win.Reveal.getCurrentSlide() : null)?.closest<HTMLElement>(TOPS) ?? null;
    const now = incoming.filter(shown);
    const placed: HTMLElement[] = [];

    latest = incoming;
    if (known && incoming.length === known.length && known.filter(shown).length === existing.length) {
      const was = placeNow();
      let moved = false;
      let k = 0;
      incoming.forEach((next, i) => {
        const old = shown(known[i]) ? existing[k++] : null;
        if (next.isEqualNode(known[i])) return;
        if (!shown(next)) {
          if (!old) return;
          win.Beeson?.unmount?.(old);
          old.remove();
          moved = true;
        } else if (!old) {
          const copy = copyOf(next);
          container.insertBefore(copy, existing[k] ?? null);
          placed.push(copy);
          moved = true;
        } else if (old === activeTop && sameSteps(steps(known[i]), steps(next))) {
          pendingCurrent = { slide: old, next };
        } else {
          placed.push(swap(old, next));
          moved ||= old === activeTop;
        }
      });
      if (pendingCurrent && !pendingCurrent.slide.isConnected) pendingCurrent = null;
      renderPill();
      const to = moved && was ? placeIn(known, incoming, was) : null;
      if (moved || placed.length) await settle(placed, to?.place ?? null, to?.left);
      return;
    }
    const activeIndex = activeTop ? existing.indexOf(activeTop) : -1;
    if (!known && now.length === existing.length && activeIndex >= 0) {
      const activeWas = cleanSection(existing[activeIndex]);
      if (activeWas !== null && activeWas === cleanSection(now[activeIndex])) {
        for (let i = 0; i < now.length; i++) {
          if (i === activeIndex) continue;
          const was = cleanSection(existing[i]);
          if (was === null || was !== cleanSection(now[i])) placed.push(swap(existing[i], now[i]));
        }
        if (placed.length) await settle(placed, null);
        return;
      }
    }
    const place = placeNow();
    win.Beeson?.unmount?.(container);
    container.replaceChildren(...now.map(copyOf));
    pendingCurrent = null;
    renderPill();
    await settle(slidesIn(document), place);
  };

  let polling: Promise<void> | null = null;
  let again = false;
  let pollCount = 0;
  const pollOnce = async () => {
    const askBase = !latest && pollCount > 0;
    pollCount++;
    const res = await fetch(`.session/live?since=${encodeURIComponent(version)}${askBase ? '&base' : ''}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as LivePayload;
    if (data.media) refreshMedia(data.media, data.mediaRev);
    if (!data.v || data.v === version) {
      if (typeof data.base === 'string' && !latest) latest = slidesOf(data.base);
      return;
    }
    if (typeof data.text === 'string') {
      let base = data.base;
      if (!latest && base === undefined) {
        try {
          const baseRes = await fetch(`.session/live?since=${encodeURIComponent(version)}&base`, { cache: 'no-store' });
          if (baseRes.ok) base = ((await baseRes.json()) as LivePayload).base;
        } catch {}
      }
      await reconcileDeck(data.text, base);
    }
    version = data.v;
  };
  const poll = (): Promise<void> => {
    if (paused || document.visibilityState === 'hidden') return Promise.resolve();
    if (polling) {
      again = true;
      return polling;
    }
    polling = (async () => {
      do {
        again = false;
        try {
          await pollOnce();
        } catch {}
      } while (again && !paused);
      polling = null;
    })();
    return polling;
  };
  const startPolling = () => {
    clearInterval(timer);
    void poll();
    timer = window.setInterval(() => void poll(), POLL_MS);
  };

  toggleBtn.addEventListener('click', () => {
    paused = !paused;
    renderPill();
    if (!paused) void poll();
  });
  applyBtn.addEventListener('click', () => void applyPendingNow());
  pill.addEventListener('click', (ev) => { if (ev.detail) (ev.target as HTMLElement).blur(); });

  window.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    if ((ev.key === 'u' || ev.key === 'U') && pendingCurrent) {
      ev.preventDefault();
      void applyPendingNow();
    }
  });

  const attachReveal = () => {
    const reveal = win.Reveal;
    if (!reveal) return;
    reveal.on('slidechanged', () => {
      const req = pendingCurrent;
      if (!req) return;
      if (reveal.getCurrentSlide()?.closest(TOPS) === req.slide) return;
      pendingCurrent = null;
      renderPill();
      if (req.slide.isConnected) void settle([swap(req.slide, req.next)], null);
    });
  };

  let started = false;
  const waitReveal = () => {
    if (win.Reveal?.isReady()) {
      attachReveal();
      started = true;
      startPolling();
    } else {
      window.setTimeout(waitReveal, 150);
    }
  };
  waitReveal();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !paused) void poll();
  });
  window.addEventListener('pagehide', () => clearInterval(timer));
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted && started) startPolling();
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLiveShow, { once: true });
else initLiveShow();

export {};
