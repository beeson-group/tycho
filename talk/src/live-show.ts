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

type RevealApi = {
  isReady(): boolean;
  isPrintView(): boolean;
  getCurrentSlide(): HTMLElement | null;
  getState(): unknown;
  setState(s: unknown): void;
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
  let pendingCurrent: { index: number; html: string } | null = null;
  let lastMedia: Map<string, string> | null = null;
  let latestSections: string[] | null = null;
  const sectionsOf = (html: string) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll<HTMLElement>('.reveal .slides > section')].map((s) => s.outerHTML);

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
  document.body.append(pill);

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

  const swap = (oldSec: HTMLElement, rawHtml: string): HTMLElement | null => {
    const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${rawHtml}</body></html>`, 'text/html');
    const fresh = doc.body.firstElementChild;
    if (!fresh) return null;
    const imported = document.importNode(fresh, true) as HTMLElement;
    win.Beeson?.unmount?.(oldSec);
    oldSec.replaceWith(imported);
    return imported;
  };

  const renewed = new Map<string, string>();
  const settle = async (sections: HTMLElement[], state: unknown) => {
    for (const sec of sections) bustMedia(sec, renewed);
    const reveal = win.Reveal;
    if (reveal?.isReady()) {
      reveal.sync();
      if (state) reveal.setState(state);
    }
    for (const sec of sections) if (sec.isConnected) await mountSlide(sec);
    if (reveal?.isReady()) reveal.layout();
  };

  const replaceSection = async (oldSec: HTMLElement, rawHtml: string, preserveActive: boolean) => {
    const state = preserveActive && win.Reveal?.isReady() ? win.Reveal.getState() : null;
    const imported = swap(oldSec, rawHtml);
    if (imported) await settle([imported], state);
  };

  const applyPendingNow = async () => {
    const req = pendingCurrent;
    if (!req) return;
    pendingCurrent = null;
    renderPill();
    const container = slidesContainer();
    if (!container) return;
    const currentSections = [...container.querySelectorAll<HTMLElement>(':scope > section')];
    const target = currentSections[req.index];
    if (target) await replaceSection(target, req.html, true);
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
    if (parsed.title && parsed.title !== document.title) document.title = parsed.title;
    const incoming = [...parsed.querySelectorAll<HTMLElement>('.reveal .slides > section')];
    const nextRaw = incoming.map((s) => s.outerHTML);
    const known = latestSections ?? (base === undefined ? null : sectionsOf(base));
    const existing = [...container.querySelectorAll<HTMLElement>(':scope > section')];
    const currentSlide = win.Reveal?.isReady() ? win.Reveal.getCurrentSlide() : null;
    const activeTop = currentSlide ? currentSlide.closest<HTMLElement>('.reveal .slides > section') : null;
    const activeIndex = activeTop ? existing.indexOf(activeTop) : -1;

    latestSections = nextRaw;
    if (known && incoming.length === existing.length && known.length === existing.length) {
      const placed: HTMLElement[] = [];
      for (let i = 0; i < incoming.length; i++) {
        if (nextRaw[i] === known[i]) continue;
        if (i === activeIndex) {
          pendingCurrent = { index: i, html: nextRaw[i] };
          renderPill();
        } else {
          const sec = swap(existing[i], nextRaw[i]);
          if (sec) placed.push(sec);
        }
      }
      if (placed.length) await settle(placed, null);
    } else if (!known && incoming.length === existing.length && activeIndex >= 0) {
      const activeWas = cleanSection(existing[activeIndex]);
      const activeNow = activeWas === null ? null : cleanSection(incoming[activeIndex]);
      if (activeWas !== null && activeWas === activeNow) {
        const placed: HTMLElement[] = [];
        for (let i = 0; i < incoming.length; i++) {
          if (i === activeIndex) continue;
          const was = cleanSection(existing[i]);
          if (was !== null && was === cleanSection(incoming[i])) continue;
          const sec = swap(existing[i], nextRaw[i]);
          if (sec) placed.push(sec);
        }
        if (placed.length) await settle(placed, null);
        return;
      }
      const state = win.Reveal?.isReady() ? win.Reveal.getState() : null;
      const frag = document.createDocumentFragment();
      for (const sec of incoming) frag.append(document.importNode(sec, true));
      win.Beeson?.unmount?.(container);
      container.replaceChildren(frag);
      pendingCurrent = null;
      renderPill();
      await settle([...container.querySelectorAll<HTMLElement>(':scope > section')], state);
    } else {
      const state = win.Reveal?.isReady() ? win.Reveal.getState() : null;
      const frag = document.createDocumentFragment();
      for (const sec of incoming) frag.append(document.importNode(sec, true));
      win.Beeson?.unmount?.(container);
      container.replaceChildren(frag);
      pendingCurrent = null;
      renderPill();
      await settle([...container.querySelectorAll<HTMLElement>(':scope > section')], state);
    }
  };

  let polling: Promise<void> | null = null;
  let again = false;
  let pollCount = 0;
  const pollOnce = async () => {
    const askBase = !latestSections && pollCount > 0;
    pollCount++;
    const res = await fetch(`.session/live?since=${encodeURIComponent(version)}${askBase ? '&base' : ''}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as LivePayload;
    if (data.media) refreshMedia(data.media, data.mediaRev);
    if (!data.v || data.v === version) {
      if (typeof data.base === 'string' && !latestSections) latestSections = sectionsOf(data.base);
      return;
    }
    if (typeof data.text === 'string') {
      let base = data.base;
      if (!latestSections && base === undefined) {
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
      const container = slidesContainer();
      const current = reveal.getCurrentSlide()?.closest<HTMLElement>('.reveal .slides > section') ?? null;
      const existing = container ? [...container.querySelectorAll<HTMLElement>(':scope > section')] : [];
      const nowIndex = current ? existing.indexOf(current) : -1;
      if (nowIndex !== req.index) {
        pendingCurrent = null;
        renderPill();
        const target = existing[req.index];
        if (target) void replaceSection(target, req.html, false);
      }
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
