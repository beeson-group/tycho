import { tokenize } from '../../editor/tokens.ts';
import type { MenuItem, OpenMenu } from '../../editor/ui/menu.ts';
import { changedElements, deckChanges, placesOf, type Path, type SlideChange } from '../decks.ts';
import { PREVIEW_SCRIPT } from '../protocol.ts';
import { slidesOf, type Slide } from '../slides.ts';
import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import { own } from './trusted.ts';

const NARROW = 600;
const PAD = 28;
const GAP = 14;
const LEAST = 280;
const LABEL = 26;

const CSS = `
.beeson-session-compare { position: fixed; z-index: 55; display: grid; grid-template: "info actions close" 40px "stage stage stage" minmax(0, 1fr) / minmax(0, 1fr) auto auto; box-sizing: border-box; background: var(--ed-canvas); color: var(--ed-text); font: 12px/18px var(--ed-font); }
.beeson-session-compare[hidden], .beeson-session-compare .actions[hidden] { display: none; }
.beeson-session-compare :is(.info, .actions, .close) { display: flex; align-items: center; background: var(--ed-bg); border-bottom: 1px solid var(--ed-line); }
.beeson-session-compare .info { grid-area: info; gap: 8px; min-width: 0; padding-left: 14px; }
.beeson-session-compare .info strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-variant-numeric: tabular-nums; }
.beeson-session-compare .info strong::after { content: attr(data-longest); display: block; height: 0; overflow: hidden; visibility: hidden; }
.beeson-session-compare .info .sub { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ed-muted); font-variant-numeric: tabular-nums; }
.beeson-session-compare :is(.info, .close) button { flex: none; display: grid; place-items: center; width: 32px; height: 32px; margin: 0 4px 0 auto; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ed-text); }
.beeson-session-compare :is(.info, .close) button:hover { background: var(--ed-hover); }
.beeson-session-compare .info button[hidden] { display: none; }
.beeson-session-compare .close { grid-area: close; }
.beeson-session-compare .actions { grid-area: actions; gap: 1px; padding: 0 12px; }
.beeson-session-compare .actions button { box-sizing: border-box; height: 28px; padding: 0 11px; border: 0; border-radius: 6px 0 0 6px; background: var(--ed-ink); color: var(--ed-on-ink); font: 500 12px/1 var(--ed-font); white-space: nowrap; }
.beeson-session-compare .actions .all { display: grid; place-items: center; width: 28px; padding: 0; border-radius: 0 6px 6px 0; }
@media (pointer: coarse) { .beeson-session-compare .actions button { height: 32px; } .beeson-session-compare .actions .all { width: 40px; } }
.beeson-session-compare .actions button:not(:disabled):hover { opacity: 0.9; }
.beeson-session-compare .actions button:disabled { opacity: 0.45; }
.beeson-session-compare button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
.beeson-session-compare .stage { grid-area: stage; display: flex; flex-direction: column; align-items: center; justify-content: safe center; gap: ${GAP}px; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.beeson-session-compare .side { position: relative; flex: none; width: var(--w); }
.beeson-session-compare .side > button { position: absolute; inset: 0; padding: 0; border: 0; border-radius: 4px; background: none; }
.beeson-session-compare .side:not([data-pick]) > button { display: none; }
.beeson-session-compare .side .label { display: flex; gap: 8px; height: ${LABEL}px; line-height: ${LABEL - 6}px; white-space: nowrap; }
.beeson-session-compare .side .label strong { font-weight: 600; }
.beeson-session-compare .side .label span { overflow: hidden; text-overflow: ellipsis; color: var(--ed-muted); }
.beeson-session-compare .side .box { width: var(--w); height: var(--h); box-shadow: 0 0 0 1px var(--ed-line); overflow: hidden; }
.beeson-session-compare .side iframe { display: block; width: 100%; height: 100%; border: 0; }
.beeson-session-compare .side .box.none iframe { visibility: hidden; }
.beeson-session-compare .side[data-pick] .label::before { content: ''; flex: none; box-sizing: border-box; width: 16px; height: 16px; margin-top: 2px; border: 1.5px solid var(--ed-muted); border-radius: 50%; }
.beeson-session-compare .side[data-pick="picked"] .label::before { border-color: var(--ed-select); background: radial-gradient(var(--ed-select) 0 4.5px, transparent 5px); }
.beeson-session-compare .side[data-pick="picked"] .box { outline: 2px solid var(--ed-select); }
.beeson-session-compare .side[data-pick="dimmed"] { opacity: 0.5; }
.beeson-session-compare.narrow { z-index: 58; grid-template: "info close" 44px "stage stage" minmax(0, 1fr) "actions actions" auto / minmax(0, 1fr) auto; }
.beeson-session-compare.narrow .info .sub { display: none; }
.beeson-session-compare.narrow .stage { justify-content: flex-start; padding: 12px 0; box-sizing: border-box; }
.beeson-session-compare.narrow .actions { padding: 10px 16px; border-bottom: 0; background: transparent; }
.beeson-session-compare.narrow .actions button { height: 40px; font-size: 13px; }
.beeson-session-compare.narrow .actions .one { flex: 1; }
.beeson-session-compare.narrow .actions .all { width: 44px; }
html.beeson-history .beeson-edit-nav .row { opacity: 0.35; }
html.beeson-history .beeson-edit-nav .row[data-history] { opacity: 1; }
.beeson-edit-nav .row[data-history] .frame::after { content: attr(data-history); position: absolute; right: 0; top: 0; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 0 5px 0 5px; background: var(--ed-panel); color: var(--ed-changed); font: 600 12px/1 var(--ed-font); }
`;

const FRAME_CSS = `
.reveal :is(.progress, .scrub, .slide-number), .theme-switch { display: none !important; }
.reveal .fragment { opacity: 1 !important; visibility: visible !important; }
html, body { overflow: hidden !important; }
.beeson-changed-frame { position: fixed; z-index: 2147483000; box-sizing: border-box; border: 2px solid #e5a53a; border-radius: 4px; pointer-events: none; }
`;

const FIT = /^(h[1-6]|p|ul|ol|blockquote|pre)$/;
const NAVIGATION = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const MEASURE = [0, 150, 600, 1500];
const EDITS_STOPPED = 1000;
export const ALL = 'Restore All Slides';

type RevealLike = { isReady?(): boolean; on?(type: string, fn: () => void): void; configure?(o: object): void; getIndices(el: Element): { h: number; v?: number }; slide(h: number, v?: number): void };

export type At = { old: string; change: SlideChange };
export type Choice = 'other' | 'mine';
export type Opened = {
  key: string;
  read(): Promise<string>;
  label: string;
  by: string;
  now: string;
  only?: { slide: number; number: number }[];
  start?: { slide: number };
  title(change: SlideChange | null): string;
  sub(changes: SlideChange[], change: SlideChange | null): string;
  restore?: { slide(at: At): Promise<void>; all(old: string): Promise<void> };
  picks?: { of(slide: number): Choice | undefined; set(slide: number, choice: Choice): void };
};

function withBase(text: string, href: string): string {
  const tokens = tokenize(text);
  const head = tokens.find((t) => t.type === 'start' && t.name === 'head');
  const at = head ? head.end : (tokens.find((t) => t.type === 'start')?.start ?? 0);
  const base = `<base href="${href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"><script>${PREVIEW_SCRIPT}</script><style>${FRAME_CSS}</style>`;
  return (text.slice(0, at) + base + text.slice(at)).replace(/(\sdata-visibility\s*=\s*["']?)hidden/gi, '$1shown');
}

function startDeck(w: Window): void {
  const own = [...document.scripts].find((s) => !s.src && s.text.includes('Beeson.start('));
  if (!own || !('Beeson' in w) || !w.Reveal || 'getConfig' in w.Reveal) return;
  const script = w.document.createElement('script');
  script.text = own.text;
  w.document.body.append(script);
}

const leaves = (doc: Document): Element[] => [...doc.querySelectorAll('.reveal .slides section')].filter((s) => !s.querySelector('section') && !s.matches('[data-generated]'));

function elementAt(section: Element, path: Path): Element {
  let el = section;
  for (const { name, nth, of } of path) {
    const same = [...el.children].filter((c) => c.localName === name && !c.matches('[data-generated], [data-restore]'));
    if (same.length !== of) return el;
    el = same[nth];
  }
  return el;
}

function rectOf(el: Element): DOMRect {
  const own = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  if (!FIT.test(el.localName) || s.position === 'absolute' || s.backgroundImage !== 'none' || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(s.backgroundColor)) return own;
  const r = el.ownerDocument.createRange();
  r.selectNodeContents(el);
  const tight = r.getBoundingClientRect();
  return tight.width && tight.height ? tight : own;
}

type Deck = { around: string; slides: string[] };

const deckOf = (text: string, slides: Slide[]): Deck => ({
  around: slides.length ? `${text.slice(0, slides[0].start)}\0${text.slice(slides[slides.length - 1].end)}` : text,
  slides: slides.map((s) => text.slice(s.start, s.end)),
});

class Side {
  readonly el = make('div', 'side');
  private readonly name = make('strong');
  private readonly by = make('span');
  private readonly button = make('button');

  constructor(content: HTMLElement, pick: () => void) {
    const label = make('div', 'label');
    label.append(this.name, this.by);
    this.button.type = 'button';
    this.button.addEventListener('click', pick);
    this.el.append(label, content, this.button);
  }

  head(name: string, by = ''): void {
    this.name.textContent = name;
    this.by.textContent = by;
    this.button.setAttribute('aria-label', by ? `${name}, ${by}` : name);
  }

  mark(pick: 'free' | 'picked' | 'dimmed' | null, off: string | null): void {
    if (pick) this.el.dataset.pick = pick;
    else delete this.el.dataset.pick;
    this.button.setAttribute('aria-pressed', String(pick === 'picked'));
    this.button.disabled = off !== null;
    this.button.title = off ?? '';
  }
}

class DeckFrame {
  readonly el = make('div', 'box');
  private readonly title: string;
  private readonly keys: (w: Window) => void;
  private frame: HTMLIFrameElement | null = null;
  private timers: number[] = [];
  private at = -1;
  private paths: Path[] = [];
  private loaded = false;
  private href = '';
  private drawn: Deck | null = null;
  text: string | null = null;
  slides: Slide[] = [];

  constructor(title: string, keys: (w: Window) => void) {
    this.title = title;
    this.keys = keys;
  }

  clear(): void {
    this.timers.forEach(clearTimeout);
    this.frame?.remove();
    this.frame = null;
    this.drawn = null;
    this.text = null;
    this.loaded = false;
    this.slides = [];
  }

  write(text: string, href: string): void {
    if (this.text === text) return;
    this.text = text;
    this.slides = slidesOf(text);
    this.href = href;
  }

  private drawnAt(at: number): number {
    if (!this.drawn || this.text === null || at < 0) return -1;
    const deck = deckOf(this.text, this.slides);
    if (deck.around !== this.drawn.around) return -1;
    return this.drawn.slides[at] === deck.slides[at] ? at : this.drawn.slides.indexOf(deck.slides[at]);
  }

  private draw(): void {
    const { text, slides, href } = this;
    if (text === null) return;
    this.clear();
    Object.assign(this, { text, slides });
    this.drawn = deckOf(text, slides);
    const frame = make('iframe');
    frame.title = this.title;
    frame.tabIndex = -1;
    this.frame = frame;
    frame.addEventListener('load', () => {
      const w = frame.contentWindow;
      if (frame !== this.frame || !w) return;
      this.keys(w);
      startDeck(w);
      const reveal = (w as Window & { Reveal?: RevealLike }).Reveal;
      const ready = () => {
        reveal?.configure?.({ transition: 'none', backgroundTransition: 'none' });
        this.loaded = true;
        this.show(this.at, this.paths);
      };
      if (!reveal || !reveal.isReady || reveal.isReady()) ready();
      else reveal.on?.('ready', ready);
      w.addEventListener('resize', () => this.measure());
    }, { once: true });
    frame.srcdoc = withBase(text, href);
    this.el.append(frame);
  }

  show(at: number, paths: Path[]): void {
    this.at = at;
    this.paths = paths;
    this.el.classList.toggle('none', at < 0);
    if (!this.frame || (at >= 0 && this.drawnAt(at) < 0)) this.draw();
    const w = this.frame?.contentWindow as (Window & { Reveal?: RevealLike }) | null | undefined;
    if (!this.loaded || !w || at < 0) return;
    const section = leaves(w.document)[this.drawnAt(at)];
    if (section && w.Reveal) {
      const { h, v } = w.Reveal.getIndices(section);
      w.Reveal.slide(h, v);
    }
    this.measure();
  }

  measure(): void {
    this.timers.forEach(clearTimeout);
    this.timers = MEASURE.map((ms) => window.setTimeout(() => this.outline(), ms));
  }

  private outline(): void {
    const doc = this.frame?.contentDocument;
    if (!doc?.body || !this.loaded) return;
    doc.querySelectorAll('.beeson-changed-frame').forEach((el) => el.remove());
    const section = leaves(doc)[this.drawnAt(this.at)];
    if (!section) return;
    const { clientWidth: W, clientHeight: H } = doc.documentElement;
    for (const path of this.paths) {
      const el = elementAt(section, path);
      const r = el === section ? new DOMRect(0, 0, W, H) : rectOf(el);
      if (!r.width && !r.height) continue;
      const [x, y] = [Math.max(1, r.left - 5), Math.max(1, r.top - 3)];
      const box = doc.createElement('div');
      box.className = 'beeson-changed-frame';
      box.style.cssText = `left: ${x}px; top: ${y}px; width: ${Math.min(W - 1, r.right + 5) - x}px; height: ${Math.min(H - 1, r.bottom + 3) - y}px;`;
      doc.body.append(box);
    }
  }
}

export class Compare {
  readonly el = make('section', 'beeson-session-compare');
  private readonly client: Client;
  private readonly panel: HTMLElement;
  private readonly fail: (title: string, e: unknown) => void;
  private readonly title = make('strong');
  private readonly sub = make('span', 'sub');
  private readonly more = make('button');
  private readonly actions = make('div', 'actions');
  private readonly one = make('button', 'one', 'Restore Slide');
  private readonly all = make('button', 'all');
  private readonly stage = make('div', 'stage');
  private readonly then: DeckFrame;
  private readonly now: DeckFrame;
  private readonly sides: Record<Choice, Side>;
  private opened: Opened | null = null;
  private changes: SlideChange[] = [];
  private to: Int32Array = new Int32Array();
  private at: { before: number; after: number } = { before: -1, after: -1 };
  private menu: OpenMenu | null = null;
  private timer = 0;
  private busy = false;
  deferred = false;

  constructor(client: Client, panel: HTMLElement, fail: (title: string, e: unknown) => void, close: () => void) {
    style('compare', CSS);
    this.client = client;
    this.panel = panel;
    this.fail = fail;
    this.then = new DeckFrame('The deck at this version', (w) => this.keys(w));
    this.now = new DeckFrame('The current deck', (w) => this.keys(w));
    this.sides = { other: new Side(this.then.el, () => this.mark('other')), mine: new Side(this.now.el, () => this.mark('mine')) };
    this.el.setAttribute('aria-label', 'Preview');
    this.el.hidden = true;
    const info = make('div', 'info');
    this.more.type = 'button';
    this.more.setAttribute('aria-label', 'Changed slides');
    this.more.setAttribute('aria-haspopup', 'menu');
    this.more.append(client.shell.icon('chevron-down', 16));
    this.more.addEventListener('click', (ev) => this.list(ev.detail === 0));
    info.append(this.title, this.sub, this.more);
    this.stage.append(this.sides.other.el, this.sides.mine.el);
    this.one.type = this.all.type = 'button';
    this.one.addEventListener('click', () => void this.restore());
    this.all.setAttribute('aria-label', ALL);
    this.all.setAttribute('aria-haspopup', 'menu');
    this.all.append(client.shell.icon('chevron-down', 14));
    this.all.addEventListener('click', (ev) => this.drop(this.all, ALL, [{ label: ALL, run: () => void this.restoreAll() }], ev.detail === 0, this.one));
    this.actions.append(this.one, this.all);
    const cross = make('button');
    cross.type = 'button';
    cross.setAttribute('aria-label', 'Close');
    cross.append(client.shell.icon('close', 16));
    cross.addEventListener('click', close);
    const end = make('div', 'close');
    end.append(cross);
    this.el.append(info, this.stage, this.actions, end);
    document.body.append(this.el);
    const layout = () => this.layout();
    window.addEventListener('resize', layout);
    window.visualViewport?.addEventListener('resize', layout);
    new ResizeObserver(layout).observe(panel);
    const nav = document.querySelector('.beeson-edit-nav');
    if (nav) new ResizeObserver(layout).observe(nav);
    client.shell.slides.onRefresh(() => this.rows());
    for (const type of ['pointerdown', 'click', 'dblclick', 'contextmenu', 'keydown']) window.addEventListener(type, (ev) => this.onNav(ev), true);
    client.on('edited', () => this.later());
    client.on('base', () => this.later());
  }

  get key(): string | null {
    return this.opened?.key ?? null;
  }

  private onNav(ev: Event): void {
    if (!this.opened || !(ev.target instanceof Element) || !ev.target.closest('.beeson-edit-nav')) return;
    if (ev instanceof KeyboardEvent) {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
      if (ev.key === 'Tab' || ev.key === 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (step) this.choose(Math.max(0, Math.min(this.now.slides.length - 1, this.at.after + step)));
      return;
    }
    ev.stopImmediatePropagation();
    if (ev.type !== 'pointerdown') ev.preventDefault();
    if (ev.type !== 'click') return;
    const { slides } = this.client.shell;
    const row = ev.target.closest('.row');
    const k = row ? slides.all().findIndex((s) => slides.row(s) === row) : -1;
    if (k >= 0) this.choose(k);
  }

  private keys(w: Window): void {
    w.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        window.dispatchEvent(own(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })));
      } else if (NAVIGATION.has(ev.key) || !(ev.ctrlKey || ev.metaKey || ev.altKey)) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    }, true);
    for (const type of ['pointerdown', 'click', 'wheel', 'touchstart']) w.addEventListener(type, (ev) => ev.stopImmediatePropagation(), true);
  }

  layout(): void {
    if (this.el.hidden) return;
    const c = this.client.shell.history.canvas();
    const narrow = innerWidth < NARROW;
    const [left, width, bottom] = narrow ? [0, innerWidth, this.panel.getBoundingClientRect().bottom || c.bottom] : [c.left, c.width, c.bottom];
    Object.assign(this.el.style, { left: `${left}px`, top: `${c.top}px`, width: `${width}px`, height: `${Math.max(0, bottom - c.top)}px` });
    this.el.classList.toggle('narrow', narrow);
    const deck = this.client.app.slides() as HTMLElement;
    const ratio = (deck.offsetWidth || 1920) / (deck.offsetHeight || 1080);
    const pad = narrow ? 16 : PAD;
    const high = (this.stage.clientHeight - 2 * PAD - GAP) / 2 - LABEL;
    const w = Math.max(80, Math.floor(Math.min(width - 2 * pad, narrow ? Infinity : Math.max(LEAST, high * ratio))));
    this.el.style.setProperty('--w', `${w}px`);
    this.el.style.setProperty('--h', `${Math.round(w / ratio)}px`);
    this.then.measure();
    this.now.measure();
    this.head();
  }

  hide(): void {
    this.opened = null;
    clearTimeout(this.timer);
    this.menu?.close();
    this.el.hidden = true;
    this.then.clear();
    this.now.clear();
    this.changes = [];
    this.at = { before: -1, after: -1 };
    this.rows();
  }

  async open(o: Opened): Promise<void> {
    const was = this.opened;
    if (was?.key === o.key) {
      this.opened = o;
      if (o.start && o.start !== was.start) this.pick(this.changes.find((c) => c.before === o.start!.slide) ?? this.changes[0] ?? null);
      this.head();
      return;
    }
    this.menu?.close();
    this.opened = o;
    this.changes = [];
    this.at = { before: -1, after: -1 };
    this.then.clear();
    this.sides.other.head(o.label, o.by);
    this.sides.mine.head(o.now);
    this.actions.hidden = !o.restore;
    this.el.hidden = false;
    this.layout();
    this.rows();
    let text: string;
    try {
      text = await o.read();
    } catch (e) {
      if (this.opened === o) this.fail(o.title(null), e);
      return;
    }
    const at = this.opened?.start;
    if (this.opened?.key !== o.key) return;
    this.then.write(text, this.href());
    this.compute();
    const here = this.client.shell.slides.all().indexOf(this.client.app.current()!);
    const start = this.changes.find((c) => (at ? c.before === at.slide : c.after === here));
    const first = start ?? this.changes[0];
    if (first) this.pick(first);
    else this.choose(Math.max(0, here));
  }

  private href(): string {
    const url = new URL(location.href);
    url.search = url.hash = '';
    return url.href;
  }

  private later(): void {
    if (!this.opened) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), EDITS_STOPPED);
  }

  refresh(): void {
    if (!this.opened || this.then.text === null || this.client.snapshot()?.mine === this.now.text) return;
    const { before, after } = this.at;
    this.compute();
    const change = this.changes.find((c) => (before >= 0 ? c.before === before : c.after === after));
    if (change) this.pick(change);
    else this.choose(Math.min(Math.max(0, before >= 0 ? this.to[before] : after), this.now.slides.length - 1));
  }

  private compute(): void {
    const old = this.then.text!;
    const text = this.client.snapshot()?.mine ?? old;
    this.now.write(text, this.href());
    this.to = placesOf(old, text);
    const only = this.opened?.only;
    this.changes = only ? only.map((c) => ({ kind: 'M', before: c.slide, after: this.to[c.slide] ?? -1, number: c.number })) : deckChanges(old, text).slides;
    this.rows();
  }

  private changeOf(): SlideChange | null {
    const { before, after } = this.at;
    return this.changes.find((c) => c.before === before && c.after === after) ?? null;
  }

  private pick(c: SlideChange | null): void {
    if (c) this.show(c.before, c.after);
  }

  choose(after: number): void {
    const c = this.changes.find((x) => x.after === after);
    if (c) this.pick(c);
    else this.show(this.to.indexOf(after), after);
  }

  private show(before: number, after: number): void {
    this.at = { before, after };
    const cutOf = (s: DeckFrame, k: number) => (s.slides[k] ? s.text!.slice(s.slides[k].start, s.slides[k].end) : null);
    const [x, y] = [cutOf(this.then, before), cutOf(this.now, after)];
    const paths = x !== null && y !== null ? changedElements(x, y) : { before: x === null ? [] : [[]], after: y === null ? [] : [[]] };
    this.then.show(before, paths.before);
    this.now.show(after, paths.after);
    const slide = this.client.shell.slides.all()[after];
    if (slide && slide !== this.client.app.current()) this.client.app.showSlide(slide);
    this.head();
  }

  private head(): void {
    const o = this.opened;
    if (!o) return;
    const change = this.changeOf();
    const put = (el: HTMLElement, text: string) => {
      if (el.textContent !== text) el.textContent = el.title = text;
    };
    const title = o.title(change);
    put(this.title, title);
    this.title.dataset.longest = this.changes.map((c) => o.title(c)).reduce((a, b) => (b.length > a.length ? b : a), title);
    put(this.sub, this.deferred ? 'The deck was changed. It is loaded again when this version is closed.' : this.then.text === null ? '' : o.sub(this.changes, change));
    this.more.hidden = !this.changes.length || !(innerWidth < NARROW || this.changes.some((c) => c.after < 0));
    const off = this.client.readOnly ? 'View only' : this.then.text === null ? '' : null;
    this.one.disabled = off !== null || !(change && change.before >= 0);
    this.all.disabled = off !== null;
    this.one.title = this.all.title = off ?? '';
    const picked = change && o.picks?.of(change.before);
    for (const choice of ['other', 'mine'] as const) {
      const pick = picked ? (picked === choice ? 'picked' : 'dimmed') : 'free';
      this.sides[choice].mark(o.picks && (change || this.then.text === null) ? pick : null, off);
    }
  }

  private mark(choice: Choice): void {
    const change = this.changeOf();
    if (change) this.opened?.picks?.set(change.before, choice);
  }

  private restore(): Promise<void> {
    const change = this.changeOf();
    return this.run('Restore Slide', async (r) => change && r.slide({ old: this.then.text!, change }));
  }

  private restoreAll(): Promise<void> {
    return this.run(ALL, (r) => r.all(this.then.text!));
  }

  private async run(label: string, act: (restore: NonNullable<Opened['restore']>) => Promise<unknown>): Promise<void> {
    const restore = this.opened?.restore;
    if (!restore || this.busy) return;
    this.busy = true;
    try {
      await act(restore);
    } catch (e) {
      this.fail(label, e);
    } finally {
      this.busy = false;
    }
  }

  private list(keyboard: boolean): void {
    const shown = this.changeOf();
    this.drop(this.more, 'Changed slides', this.changes.map((c) => ({ label: `Slide ${c.number}`, keys: c.kind, checked: c === shown, run: () => this.pick(c) })), keyboard);
  }

  private drop(owner: HTMLElement, label: string, items: MenuItem[], keyboard: boolean, anchor = owner): void {
    if (this.menu) return this.menu.close();
    const m = this.client.shell.menu(items, {
      anchor: anchor.getBoundingClientRect(),
      placement: 'below',
      owner,
      keyboard,
      label,
      onClose: () => {
        if (this.menu === m) this.menu = null;
      },
    });
    this.menu = m;
  }

  private rows(): void {
    const { slides } = this.client.shell;
    const kinds = new Map(this.changes.filter((c) => c.after >= 0).map((c) => [c.after, c.kind]));
    slides.all().forEach((s, k) => {
      const row = slides.row(s);
      const kind = this.opened ? kinds.get(k) : undefined;
      if (!row || row.dataset.history === kind) return;
      for (const el of [row, row.querySelector<HTMLElement>('.frame')]) {
        if (kind && el) el.dataset.history = kind;
        else delete el?.dataset.history;
      }
    });
  }
}
