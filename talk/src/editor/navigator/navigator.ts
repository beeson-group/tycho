import type { App, Flag, Pane } from '../app.ts';
import { completeRange, showRange } from '../shown-steps.ts';
import { draftChip, isDraft } from '../draft-slide.ts';
import { nextShown, slidesOf, transitionOf } from '../review/transitions.ts';
import { NAV_KEY, navShown } from '../shell/places.ts';
import { injectStyle, store } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { cloneElementForThumb, drawBackdrops, drawInto, stillViewers, type Thumbs } from './thumbs.ts';
import { insertFiles } from '../media/actions.ts';
import { kindOf } from '../media/store.ts';

const LAYOUTS = ['title', 'section', 'closing', 'figure', 'split'];
const PEEK_WIDTH = 320;
const PEEK_DELAY = 300;
const DRAG_START = 4;
const SCROLL_BAND = 28;

export function describe(slide: Element): { title: string; kind: string } {
  const heading = [...slide.querySelectorAll('h1, h2, h3, p, .caption')].find((h) => !h.closest('aside.notes, .backdrop') && (h.textContent ?? '').trim());
  const title = (heading?.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Untitled slide';
  const kind = LAYOUTS.find((c) => slide.classList.contains(c)) ?? 'content';
  return { title, kind };
}

function transitionName(app: App, slide: Element): string | null {
  const t = transitionOf(app, slide);
  if (t === 'magic') return 'Magic Move';
  if (t === null) return nextShown(app, slide)?.getAttribute('data-transition') ?? null;
  return null;
}

export const isHidden = (slide: Element): boolean => slide.getAttribute('data-visibility') === 'hidden';

const hasSteps = (slide: Element): boolean => [...slide.querySelectorAll('.fragment')].some((f) => !f.closest('aside.notes'));

export function numbers(slides: Element[], written: (slide: Element) => string | null): string[] {
  let n = 0;
  let a = 0;
  let appendix = false;
  return slides.map((s) => {
    let label = '';
    if (isHidden(s)) label = '';
    else if (appendix) label = `A${++a}`;
    else if (!s.matches('.title, .section, .closing') && written(s) !== 'uncounted') label = String(++n);
    if (s.classList.contains('closing')) appendix = true;
    return label;
  });
}

export function showPlaces(slides: Element[]): number[] {
  let n = 0;
  return slides.map((s) => (isHidden(s) ? n + 1 : ++n));
}

export function places(slides: Element[]): string[] {
  const at = showPlaces(slides);
  return slides.map((s, i) => (isHidden(s) ? '' : String(at[i])));
}

const READABLE = 120;

function shownWhole(row: HTMLElement): boolean {
  const pic = row.querySelector('.frame')?.getBoundingClientRect();
  const list = row.closest('.rows')?.getBoundingClientRect();
  return !!pic && !!list && pic.width >= READABLE && pic.top >= list.top && pic.bottom <= list.bottom;
}

const CSS = `
.beeson-edit-nav { --nav-bg: var(--ed-panel, #f4f4f6); --nav-text: var(--ed-text, #1d1d1f); --nav-muted: var(--ed-muted, #86868b); --nav-line: var(--ed-line, #d2d2d7); --nav-select: var(--ed-select, #7a5af8); --nav-current: rgba(0, 0, 0, 0.07); --nav-hover: rgba(0, 0, 0, 0.2); --nav-shadow: 0 1px 3px rgba(0, 0, 0, 0.22); }
@media (prefers-color-scheme: dark) {
  .beeson-edit-nav { --nav-bg: var(--ed-panel, #232326); --nav-text: var(--ed-text, #f2f2f7); --nav-muted: var(--ed-muted, #98989d); --nav-line: var(--ed-line, #3a3a3c); --nav-select: var(--ed-select, #9b82ff); --nav-current: rgba(255, 255, 255, 0.09); --nav-hover: rgba(255, 255, 255, 0.3); --nav-shadow: 0 1px 3px rgba(0, 0, 0, 0.6); }
}
.beeson-edit-nav { position: fixed; left: 0; top: 44px; bottom: 36px; z-index: 50; width: 240px; box-sizing: border-box; display: none; flex-direction: column; background: var(--nav-bg); border-right: 1px solid var(--nav-line); color: var(--nav-text); font: 12px/1.3 system-ui, sans-serif; }
html.beeson-nav .beeson-edit-nav { display: flex; }
html.beeson-in-session .beeson-edit-nav:not(:has(.beeson-session-switch))::before { content: ''; flex: none; height: var(--ed-switch-row); }
.beeson-edit-nav .rows { position: relative; flex: 1; overflow: auto; padding: 10px 10px 40px 4px; outline: none; contain: layout style; }
.beeson-edit-nav .foot { flex: none; display: flex; align-items: center; height: 32px; padding: 0 6px; border-top: 1px solid var(--nav-line); }
.beeson-edit-nav .foot button { display: grid; place-items: center; width: 26px; height: 24px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--nav-text); }
.beeson-edit-nav .foot button:hover { background: var(--nav-current); }
.beeson-edit-nav .foot button:focus-visible { outline: 2px solid var(--nav-select); outline-offset: -2px; }
.beeson-edit-nav .row { position: relative; display: grid; grid-template-columns: 24px 1fr; column-gap: 6px; align-items: end; width: 100%; box-sizing: border-box; margin: 0 0 8px; padding: 5px 6px 5px 0; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: default; touch-action: none; }
.beeson-edit-nav .row:focus-visible { outline: none; }
.beeson-edit-nav .row[aria-current="true"] { background: var(--nav-current); }
.beeson-edit-nav .row .no { color: var(--nav-muted); text-align: right; font-variant-numeric: tabular-nums; line-height: 1; padding-bottom: 1px; }
.beeson-edit-nav .row.changed .no::after { content: ''; display: block; width: 6px; height: 6px; margin: 5px 0 0 auto; border-radius: 50%; background: var(--violet, #96f); }
.beeson-edit-nav .row .frame { position: relative; border-radius: 5px; box-shadow: var(--nav-shadow); outline: 1px solid var(--nav-line); outline-offset: 0; }
.beeson-edit-nav .row .pic { display: block; aspect-ratio: 16 / 9; border-radius: 5px; background: var(--bg, #000); }
.beeson-edit-nav .row:hover:not([aria-selected="true"]):not(.dragged) .frame { outline: 3px solid var(--nav-hover); outline-offset: 2px; }
.beeson-edit-nav .row[aria-selected="true"] .frame { outline: 3px solid var(--nav-select); outline-offset: 2px; }
.beeson-edit-nav .rows:focus-within .row[aria-selected="true"] .no { color: var(--nav-select); font-weight: 600; }
.beeson-edit-nav .row .dots { position: absolute; left: 6px; bottom: 5px; display: flex; gap: 3px; pointer-events: none; }
.beeson-edit-nav .row .dots[hidden] { display: none; }
.beeson-edit-nav .row .dots i { width: 5px; height: 5px; border-radius: 50%; background: #fff; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); }
.beeson-edit-nav .row .trans { position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; border-bottom-right-radius: 5px; background: var(--nav-select); clip-path: polygon(100% 0, 100% 100%, 0 100%); pointer-events: none; }
.beeson-edit-nav .row .trans[hidden] { display: none; }
.beeson-edit-nav .row .beeson-draft-chip { position: absolute; left: 4px; top: 4px; }
.beeson-edit-nav .row.skip .beeson-draft-chip { display: none; }
.beeson-edit-nav .row.skip { align-items: center; padding-top: 2px; padding-bottom: 2px; }
.beeson-edit-nav .row.skip .frame { height: 5px; box-shadow: none; outline: 0; border-top: 1px solid var(--nav-muted); border-bottom: 1px solid var(--nav-muted); border-radius: 0; }
.beeson-edit-nav .row.skip .pic, .beeson-edit-nav .row.skip .dots, .beeson-edit-nav .row.skip .trans { display: none; }
.beeson-edit-nav .row.skip[aria-selected="true"] .frame { outline: 0; border-color: var(--nav-select); }
.beeson-edit-nav .row.dragged { opacity: 0.35; }
.beeson-edit-nav .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.beeson-edit-nav .drop { position: absolute; left: 22px; right: 10px; height: 3px; margin-top: -1.5px; border-radius: 2px; background: var(--nav-select); pointer-events: none; }
.beeson-edit-nav .drop::before { content: ""; position: absolute; left: -7px; top: -3.5px; width: 6px; height: 6px; border: 2px solid var(--nav-select); border-radius: 50%; background: var(--nav-bg); }
.beeson-edit-nav .drop[hidden] { display: none; }
.beeson-edit-ghost { position: fixed; z-index: 70; pointer-events: none; border-radius: 6px; overflow: visible; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35); transform: rotate(-1.5deg); opacity: 0.95; }
.beeson-edit-ghost .pic { border-radius: 6px; aspect-ratio: 16 / 9; background: var(--bg, #000); }
.beeson-edit-ghost .count { position: absolute; right: -8px; top: -8px; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border-radius: 10px; background: var(--ed-select, #7a5af8); color: #fff; font: 600 12px/20px system-ui, sans-serif; text-align: center; }
.beeson-edit-peek { position: fixed; left: 248px; z-index: 57; width: 320px; overflow: hidden; border-radius: 6px; outline: 1px solid var(--line, #555); background: var(--bg, #000); box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4); pointer-events: none; }
.beeson-edit-peek[hidden] { display: none; }
.beeson-edit-peek .reveal { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; overflow: hidden; }
.beeson-edit-peek :is(.fragment, .r-stack > *) { visibility: visible !important; opacity: 1 !important; transition: none !important; }
.beeson-edit-peek :is(.fragment, .r-stack > *).beeson-off { visibility: hidden !important; }
`;

type Row = { el: HTMLButtonElement; no: HTMLElement; pic: HTMLElement; dots: HTMLElement; trans: HTMLElement; draft: HTMLElement; num: HTMLElement; title: HTMLElement; kind: HTMLElement };

type Place = { current: Element | null; slides: Element[]; nav: boolean };

type Drag = { slide: Element; x: number; y: number; id: number; on: boolean; slides: Element[]; gap: number; ghost: HTMLElement | null; scroll: number };

export type MoveTo = { slides: Element[]; gap: number };

export function droppedOrder(list: Element[], moved: Element[], gap: number): Element[] {
  const set = new Set(moved);
  const rest = list.filter((s) => !set.has(s));
  const at = gap - list.slice(0, gap).filter((s) => set.has(s)).length;
  return [...rest.slice(0, at), ...list.filter((s) => set.has(s)), ...rest.slice(at)];
}

export class Navigator implements Pane {
  readonly pane = document.createElement('div');
  readonly button = document.createElement('button');
  readonly list = document.createElement('div');
  private readonly peek = document.createElement('div');
  private readonly drop = document.createElement('div');
  private readonly foot = document.createElement('div');
  private readonly app: App;
  private readonly rows = new Map<Element, Row>();
  private thumbs: Thumbs | null = null;
  private on = true;
  private timer = 0;
  private anchor: Element | null = null;
  private drag: Drag | null = null;
  private eatClick = false;
  private changed = new Set<Element>();
  private last: Element | null = null;
  private paintedCurrent: Element | null = null;
  private paintedSelected = new Set<Element>();
  private paintedChanged = new Set<Element>();
  private paintedFirst: Element | null = null;
  private slideIndex = new Map<Element, number>();
  private slideNums: string[] = [];
  private dirtySlides = new Set<Element>();
  private watch: MutationObserver | null = null;
  private pendingScroll: Element | null = null;
  private scrollRaf = 0;
  table: { shown: boolean; focus(slide: Element | null): void } | null = null;
  refreshed: (() => void) | null = null;

  constructor(app: App) {
    injectStyle('nav', CSS);
    this.app = app;
    this.pane.className = 'beeson-edit-nav';
    this.pane.setAttribute('aria-label', 'Slides');
    this.button.textContent = 'Navigator';
    this.button.title = 'Show the navigator of the slides at the left';
    this.list.className = 'rows';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Slides');
    this.list.setAttribute('aria-multiselectable', 'true');
    this.list.dataset.context = 'navigator';
    this.drop.className = 'drop';
    this.drop.hidden = true;
    this.list.append(this.drop);
    this.peek.className = 'beeson-edit-peek';
    this.peek.hidden = true;
    this.peek.setAttribute('aria-hidden', 'true');
    this.peek.setAttribute('inert', '');
    this.foot.className = 'foot';
    const add = document.createElement('button');
    add.type = 'button';
    add.dataset.command = 'slide.gallery';
    add.title = 'Add Slide';
    add.setAttribute('aria-label', 'Add Slide');
    add.append(icon('plus', 16));
    add.addEventListener('click', () => void this.app.commands.run('slide.gallery', add).catch((e) => this.app.fail(e)));
    this.foot.append(add);
    this.pane.append(this.list, this.foot, this.peek);
    this.button.addEventListener('click', () => this.toggle());
    this.list.addEventListener('keydown', (ev) => this.onKey(ev));
    this.list.addEventListener('pointerdown', (ev) => this.onDown(ev));
    this.list.addEventListener('pointermove', (ev) => this.onMove(ev));
    this.list.addEventListener('pointerup', (ev) => this.onUp(ev));
    this.list.addEventListener('pointercancel', () => this.endDrag(false));
    this.list.addEventListener('lostpointercapture', () => this.endDrag(false));
    this.list.addEventListener('focusin', () => {
      if (this.app.selection && this.app.selection.kind !== 'slides') this.selectOnly(this.app.current());
    });
    this.list.addEventListener('dragover', (ev) => this.onFileOver(ev));
    this.list.addEventListener('dragleave', (ev) => {
      if (!this.drag && !(ev.relatedTarget instanceof Node && this.list.contains(ev.relatedTarget))) this.drop.hidden = true;
    });
    window.addEventListener('drop', (ev) => this.onFileDrop(ev), true);
    new ResizeObserver(() => this.measure()).observe(this.list);
    this.on = navShown();
    this.show(this.on);
  }

  get shown(): boolean {
    return this.on;
  }

  get seen(): boolean {
    return this.on && this.pane.getClientRects().length > 0;
  }

  useThumbs(thumbs: Thumbs): void {
    this.thumbs = thumbs;
    this.thumbs.setHosts(new Map([...this.rows].map(([s, r]) => [s, r.pic])));
    this.measure();
  }

  toggle(): void {
    if (this.on && this.pane.isConnected && !this.pane.getClientRects().length) {
      void this.app.commands.run(this.app.steps.shown ? 'view.steps' : 'shell.format').catch((e) => this.app.fail(e));
      return;
    }
    this.show(!this.on);
    store(NAV_KEY, this.on ? '1' : '0');
    this.app.relayout();
    this.refresh();
  }

  private show(on: boolean): void {
    this.on = on;
    if (!on) this.hidePeek();
    document.documentElement.classList.toggle('beeson-nav', on);
    this.button.classList.toggle('on', on);
    this.button.setAttribute('aria-pressed', String(on));
  }

  slides(): Element[] {
    return slidesOf(this.app);
  }

  get marked(): number[] {
    const slides = this.slides();
    return [...this.changed].map((s) => slides.indexOf(s) + 1).filter((n) => n > 0).sort((a, b) => a - b);
  }

  mark(numbers: number[]): void {
    const slides = this.slides();
    for (const n of numbers) if (slides[n - 1]) this.changed.add(slides[n - 1]);
    this.last = null;
    this.refresh(SEL_FLAGS);
  }

  selected(): Element[] {
    const sel = this.app.selection;
    if (sel?.kind === 'slides') {
      const items = sel.items.filter((s) => s.isConnected && s.parentElement === this.app.slides());
      if (items.length) return items;
    }
    const current = this.app.current();
    return current ? [current] : [];
  }

  select(slides: Element[], current: Element | null = slides.at(-1) ?? null, anchor: Element | null = current): void {
    this.app.selection.set('slides', slides);
    this.anchor = anchor;
    if (current) this.app.showSlide(current);
    this.refresh(SEL_FLAGS);
  }

  private selectOnly(slide: Element | null): void {
    if (slide) this.select([slide], slide);
  }

  keeping<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
    const take = (): Place => ({ current: this.app.current(), slides: this.selected(), nav: this.app.region() === 'navigator' });
    return this.app.history.keeping(label, take, (p) => this.restore(p), fn);
  }

  private restore(p: Place): void {
    const slides = p.slides.filter((s) => s.isConnected);
    const current = p.current?.isConnected ? p.current : (slides.at(-1) ?? null);
    if (!current) return;
    const host = p.nav ? null : this.app.caretHost();
    if (host && current.contains(host)) {
      this.app.showSlide(current);
      this.app.selection.set('text', [host]);
      return this.refresh();
    }
    this.select(slides.length ? slides : [current], current);
    const table = this.table?.shown ? this.table : null;
    if (table) {
      queueMicrotask(() => {
        this.app.flush();
        table.focus(current);
      });
      return;
    }
    if (p.nav || this.app.region() === 'navigator' || document.activeElement === document.body) this.focus(current);
  }

  focus(slide: Element | null = this.app.current()): void {
    if (this.table?.shown) {
      this.app.flush();
      return this.table.focus(slide);
    }
    const row = slide ? this.rows.get(slide) : null;
    row?.el.focus({ preventScroll: true });
    row?.el.scrollIntoView({ block: 'nearest' });
  }

  rowOf(slide: Element | null): HTMLElement | null {
    return (slide && this.rows.get(slide)?.el) || null;
  }

  private makeRow(slide: Element): Row {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'row';
    el.setAttribute('role', 'option');
    el.dataset.context = 'slide';
    const no = document.createElement('span');
    no.className = 'no';
    no.setAttribute('aria-hidden', 'true');
    const frame = document.createElement('span');
    frame.className = 'frame';
    const pic = document.createElement('span');
    pic.className = 'pic';
        const dots = document.createElement('span');
    dots.className = 'dots';
    dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
    const trans = document.createElement('span');
    trans.className = 'trans';
    trans.hidden = true;
    const draft = draftChip();
    frame.append(pic, dots, trans, draft);
    const sr = (cls: string) => {
      const s = document.createElement('span');
      s.className = `${cls} sr`;
      return s;
    };
    const num = sr('num');
    const title = sr('title');
    const kind = sr('kind');
    el.append(no, frame, num, title, kind);
    el.addEventListener('click', (ev) => this.onClick(slide, ev));
    el.addEventListener('contextmenu', () => {
      if (!this.selected().includes(slide)) this.selectOnly(slide);
    });
    el.addEventListener('pointerenter', () => {
      this.hidePeek();
      if (!this.drag) this.timer = window.setTimeout(() => this.showPeek(slide, el), PEEK_DELAY);
    });
    el.addEventListener('pointerleave', () => this.hidePeek());
    return { el, no, pic, dots, trans, draft, num, title, kind };
  }

  private noteRecords(records: MutationRecord[]): void {
    for (const m of records) {
      const node = m.target instanceof Element ? m.target : m.target.parentElement;
      const slide = node?.closest('.reveal .slides > section');
      if (slide) this.dirtySlides.add(slide);
    }
  }

  private ensureWatch(): void {
    if (this.watch) return;
    const slides = this.app.slides();
    if (!slides.matches('.slides')) return;
    this.watch = new MutationObserver((records) => this.noteRecords(records));
    this.watch.observe(slides, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'data-visibility', 'data-transition', 'data-auto-animate', 'data-draft'],
    });
  }

  private updateRow(slide: Element, row: Row, i: number, num: string): void {
    const { title, kind } = describe(slide);
    const hidden = isHidden(slide);
    const steps = hasSteps(slide);
    if (row.no.textContent !== num) row.no.textContent = num;
    const index = String(i + 1);
    if (row.num.textContent !== index) row.num.textContent = index;
    if (row.title.textContent !== title) row.title.textContent = title;
    if (row.kind.textContent !== kind) row.kind.textContent = kind;
    row.el.classList.toggle('skip', hidden);
    row.dots.hidden = !steps;
    const effect = transitionName(this.app, slide);
    row.trans.hidden = !effect;
    const draft = isDraft(slide);
    row.draft.hidden = !draft;
    const label = `Slide ${i + 1}: ${title}${hidden ? ', hidden' : ''}${draft ? ', draft' : ''}${steps ? ', with steps' : ''}${effect ? `, with the transition ${effect}` : ''}`;
    if (row.el.getAttribute('aria-label') !== label) row.el.setAttribute('aria-label', label);
    const tip = `Slide ${i + 1}: ${title}`;
    if (row.el.title !== tip) row.el.title = tip;
  }

  refresh(flags?: ReadonlySet<Flag>): void {
    this.ensureWatch();
    if (this.watch) this.noteRecords(this.watch.takeRecords());
    const focusIn = this.list.contains(document.activeElement);
    if (flags && !flags.has('structure') && this.rows.size > 0) {
      if (flags.has('content') && this.dirtySlides.size > 0) {
        let needsFull = false;
        const targets = new Set<Element>();
        for (const slide of this.dirtySlides) {
          const row = this.rows.get(slide);
          if (!row || isHidden(slide) !== row.el.classList.contains('skip')) {
            needsFull = true;
            break;
          }
          targets.add(slide);
          const prev = slide.previousElementSibling;
          if (prev && this.rows.has(prev)) targets.add(prev);
        }
        if (!needsFull) {
          this.dirtySlides.clear();
          for (const slide of targets) {
            const row = this.rows.get(slide)!;
            const idx = this.slideIndex.get(slide)!;
            this.updateRow(slide, row, idx, this.slideNums[idx] ?? '');
          }
          this.paint(focusIn);
          this.refreshed?.();
          return;
        }
      } else if (!flags.has('content') || this.dirtySlides.size === 0) {
        this.paint(focusIn);
        this.refreshed?.();
        return;
      }
    }
    this.dirtySlides.clear();
    const slides = this.slides();
    const nums = places(slides);
    const kept = new Set(slides);
    for (const [s, r] of this.rows) {
      if (kept.has(s)) continue;
      r.el.remove();
      this.rows.delete(s);
      this.paintedSelected.delete(s);
      this.paintedChanged.delete(s);
      if (this.paintedCurrent === s) this.paintedCurrent = null;
      if (this.paintedFirst === s) this.paintedFirst = null;
      this.hidePeek();
    }
    let changed = false;
    let prev: Element = this.drop;
    this.slideIndex.clear();
    this.slideNums = nums;
    slides.forEach((slide, i) => {
      this.slideIndex.set(slide, i);
      let row = this.rows.get(slide);
      if (!row) {
        row = this.makeRow(slide);
        this.rows.set(slide, row);
        changed = true;
      }
      if (prev.nextSibling !== row.el) {
        prev.after(row.el);
        changed = true;
      }
      prev = row.el;
      this.updateRow(slide, row, i, nums[i]);
    });
    if (changed && this.thumbs) this.thumbs.setHosts(new Map([...this.rows].map(([s, r]) => [s, r.pic])));
    this.paint(focusIn || this.list.contains(document.activeElement), changed);
    this.refreshed?.();
  }

  private paint(focusIn = this.list.contains(document.activeElement), full = false): void {
    const current = this.app.current();
    const moved = current !== this.paintedCurrent;
    if (current !== this.last) {
      if (this.last) this.changed.delete(this.last);
      this.last = current;
    }
    const sel = this.app.selection?.kind === 'slides' ? new Set(this.selected()) : new Set(current ? [current] : []);
    const first = !current && this.rows.size ? (this.rows.keys().next().value as Element) : null;
    const touch = new Set<Element>();
    if (full) {
      for (const s of this.rows.keys()) touch.add(s);
    } else {
      if (this.paintedCurrent) touch.add(this.paintedCurrent);
      if (current) touch.add(current);
      if (this.paintedFirst) touch.add(this.paintedFirst);
      if (first) touch.add(first);
      for (const s of this.paintedSelected) if (!sel.has(s)) touch.add(s);
      for (const s of sel) if (!this.paintedSelected.has(s)) touch.add(s);
      for (const s of this.paintedChanged) if (!this.changed.has(s)) touch.add(s);
      for (const s of this.changed) if (!this.paintedChanged.has(s)) touch.add(s);
    }
    for (const slide of touch) {
      const row = this.rows.get(slide);
      if (!row) continue;
      const here = slide === current;
      row.el.classList.toggle('changed', this.changed.has(slide));
      row.el.setAttribute('aria-current', here ? 'true' : 'false');
      row.el.setAttribute('aria-selected', sel.has(slide) ? 'true' : 'false');
      row.el.tabIndex = here || slide === first ? 0 : -1;
    }
    this.paintedCurrent = current;
    this.paintedSelected = sel;
    this.paintedChanged = new Set(this.changed);
    this.paintedFirst = first;
    if (current && !this.drag && this.on && (moved || full)) {
      this.pendingScroll = current;
      if (!this.scrollRaf) {
        this.scrollRaf = requestAnimationFrame(() => {
          this.scrollRaf = 0;
          const target = this.pendingScroll;
          this.pendingScroll = null;
          if (!target || this.drag || !this.on) return;
          const row = this.rows.get(target);
          if (!row) return;
          const top = row.el.offsetTop;
          const bottom = top + row.el.offsetHeight;
          const viewTop = this.list.scrollTop;
          const viewBottom = viewTop + this.list.clientHeight;
          if (top < viewTop) this.list.scrollTop = top;
          else if (bottom > viewBottom) this.list.scrollTop = bottom - this.list.clientHeight;
        });
      }
    }
    if (current && !this.drag && focusIn) {
      const row = this.rows.get(current);
      if (row && document.activeElement !== row.el) row.el.focus({ preventScroll: true });
    }
  }

  private measure(): void {
    const first = this.rows.values().next().value as Row | undefined;
    const width = first && !first.el.classList.contains('skip') ? first.pic.getBoundingClientRect().width : this.list.clientWidth - 44;
    if (width > 0) this.thumbs?.setWidth(width);
  }

  private onClick(slide: Element, ev: MouseEvent): void {
    this.hidePeek();
    if (this.eatClick) {
      this.eatClick = false;
      return;
    }
    const list = this.slides();
    const mod = this.app.platform === 'mac' ? ev.metaKey : ev.ctrlKey;
    if (ev.shiftKey) {
      const anchor = this.anchor && list.includes(this.anchor) ? this.anchor : (this.selected()[0] ?? slide);
      const [a, b] = [list.indexOf(anchor), list.indexOf(slide)].sort((x, y) => x - y);
      this.select(list.slice(a, b + 1), slide, anchor);
    } else if (mod) {
      const now = this.app.selection.kind === 'slides' ? this.selected() : [];
      if (now.includes(slide) && now.length > 1) {
        const rest = now.filter((s) => s !== slide);
        this.select(rest, slide === this.app.current() ? rest.at(-1)! : this.app.current(), this.anchor);
      } else this.select([...now, slide], slide);
    } else this.selectOnly(slide);
    this.focus(this.app.current());
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.defaultPrevented || ev.altKey || ev.metaKey || ev.ctrlKey) return;
    if (this.drag && ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      this.endDrag(false);
      return;
    }
    const slides = this.slides();
    const at = slides.indexOf(this.app.current() as Element);
    const to: Record<string, number> = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: slides.length - 1 };
    const i = to[ev.key];
    if (i === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (i < 0 || i >= slides.length) return;
    if (ev.shiftKey) {
      const anchor = this.anchor && slides.includes(this.anchor) ? this.anchor : slides[at];
      const [a, b] = [slides.indexOf(anchor), i].sort((x, y) => x - y);
      this.select(slides.slice(a, b + 1), slides[i], anchor);
    } else this.selectOnly(slides[i]);
    this.focus(slides[i]);
  }

  private rowAt(target: EventTarget | null): [Element, Row] | null {
    const el = target instanceof Element ? target.closest('.row') : null;
    for (const entry of this.rows) if (entry[1].el === el) return entry;
    return null;
  }

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0 || (this.app.platform === 'mac' && ev.ctrlKey)) return;
    const hit = this.rowAt(ev.target);
    if (!hit) return;
    this.drag = { slide: hit[0], x: ev.clientX, y: ev.clientY, id: ev.pointerId, on: false, slides: [], gap: -1, ghost: null, scroll: 0 };
  }

  private onMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || ev.pointerId !== d.id) return;
    if (!d.on) {
      if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < DRAG_START) return;
      this.startDrag(d);
      if (this.drag !== d) return;
    }
    this.placeGhost(ev.clientX, ev.clientY);
    this.placeDrop(ev.clientY);
    const box = this.list.getBoundingClientRect();
    d.scroll = ev.clientY < box.top + SCROLL_BAND ? -1 : ev.clientY > box.bottom - SCROLL_BAND ? 1 : 0;
    if (d.scroll) this.autoScroll(ev.clientY);
  }

  private startDrag(d: Drag): void {
    this.hidePeek();
    d.on = true;
    if (!this.selected().includes(d.slide) || this.app.selection.kind !== 'slides') this.selectOnly(d.slide);
    d.slides = this.selected();
    if (this.app.commands.refused('slide.moveTo', { slides: d.slides, gap: -1 })) {
      this.endDrag(false);
      return;
    }
    try {
      this.list.setPointerCapture(d.id);
    } catch {}
    for (const s of d.slides) this.rows.get(s)?.el.classList.add('dragged');
    const row = this.rows.get(d.slide);
    const ghost = document.createElement('div');
    ghost.className = 'beeson-edit-ghost';
    const width = row?.pic.getBoundingClientRect().width || 150;
    ghost.style.width = `${width}px`;
    const pic = document.createElement('div');
    pic.className = 'pic';
    ghost.append(pic);
    if (d.slides.length > 1) {
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = String(d.slides.length);
      ghost.append(count);
    }
    document.body.append(ghost);
    d.ghost = ghost;
    const stage = this.app.slides() as HTMLElement;
    drawInto(pic, d.slide, { width: stage.offsetWidth || 1920, height: stage.offsetHeight || 1080 }, width);
  }

  private placeGhost(x: number, y: number): void {
    const g = this.drag?.ghost;
    if (!g) return;
    g.style.left = `${x + 14}px`;
    g.style.top = `${y - 18}px`;
  }

  private placeDrop(y: number): void {
    const d = this.drag;
    if (!d) return;
    const rows = this.slides().map((s) => this.rows.get(s)!.el);
    let gap = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) {
        gap = i;
        break;
      }
    }
    d.gap = gap;
    this.drawDrop(gap);
  }

  private drawDrop(gap: number): void {
    const rows = this.slides().map((s) => this.rows.get(s)!.el);
    const box = this.list.getBoundingClientRect();
    const before = rows[gap - 1]?.getBoundingClientRect();
    const after = rows[gap]?.getBoundingClientRect();
    const at = before && after ? (before.bottom + after.top) / 2 : after ? after.top - 2 : before ? before.bottom + 2 : box.top;
    this.drop.style.top = `${at - box.top + this.list.scrollTop}px`;
    this.drop.hidden = false;
  }

  private autoScroll(y: number): void {
    const d = this.drag;
    if (!d || !d.scroll) return;
    this.list.scrollTop += d.scroll * 8;
    this.placeDrop(y);
    requestAnimationFrame(() => {
      if (this.drag === d && d.scroll) this.autoScroll(y);
    });
  }

  private onUp(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || ev.pointerId !== d.id) return;
    if (d.on) this.placeDrop(ev.clientY);
    this.endDrag(d.on);
  }

  private fileGap(y: number): number {
    return this.slides().filter((s) => this.rows.get(s)!.el.getBoundingClientRect().top <= y).length;
  }

  private onFileOver(ev: DragEvent): void {
    const dt = ev.dataTransfer;
    if (this.drag || !dt || !this.app.pairing?.root || this.app.readOnly || !dt.types.includes('Files')) return;
    if (![...dt.items].every((i) => i.kind !== 'file' || /^(image|video)\//.test(i.type))) return;
    ev.preventDefault();
    dt.dropEffect = 'copy';
    this.drawDrop(this.fileGap(ev.clientY));
  }

  private onFileDrop(ev: DragEvent): void {
    if (this.drag || !(ev.target instanceof Node) || !this.list.contains(ev.target)) return;
    this.drop.hidden = true;
    const dropped = [...(ev.dataTransfer?.files ?? [])];
    if (!dropped.length || !this.app.pairing?.root) return;
    ev.preventDefault();
    const before = this.slides()[this.fileGap(ev.clientY)] ?? null;
    const run = async () => {
      const files = dropped.filter((f) => kindOf(f));
      if (!files.length) return;
      await this.app.history.transact(files.length > 1 ? 'Media' : 'New Slide', () => this.keeping('New Slide', async () => {
        const slide = await this.app.doc.insertSlide('figure', before);
        this.select([slide], slide);
        await insertFiles(this.app, files, slide.querySelector('.plate'));
      }));
    };
    run().catch((e) => this.app.fail(e));
  }

  private endDrag(dropped: boolean): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.drop.hidden = true;
    d.ghost?.remove();
    for (const r of this.rows.values()) r.el.classList.remove('dragged');
    if (!d.on) return;
    this.eatClick = true;
    setTimeout(() => (this.eatClick = false), 0);
    if (!dropped || d.gap < 0) return;
    const list = this.slides();
    const order = droppedOrder(list, d.slides, d.gap);
    if (order.every((s, i) => s === list[i])) return;
    const arg: MoveTo = { slides: d.slides, gap: d.gap };
    void this.app.commands.run('slide.moveTo', arg).catch((e) => this.app.fail(e));
  }

  private hidePeek(): void {
    clearTimeout(this.timer);
    this.peek.hidden = true;
    this.peek.replaceChildren();
  }

  private showPeek(slide: Element, row: HTMLElement): void {
    if (this.drag || !slide.isConnected || isHidden(slide) || shownWhole(row)) return;
    const stage = slide.parentElement as HTMLElement;
    const width = stage.offsetWidth || 1920;
    const height = stage.offsetHeight || 1080;
    const clone = cloneElementForThumb(slide);
    const from = slide.querySelectorAll('canvas');
    clone.querySelectorAll('canvas').forEach((canvas, i) => {
      try {
        canvas.getContext('2d')?.drawImage(from[i], 0, 0);
      } catch {}
    });
    clone.querySelectorAll('aside.notes').forEach((n) => n.remove());
    stillViewers(slide, clone, PEEK_WIDTH / width);
    clone.querySelectorAll('video').forEach((v) => {
      v.removeAttribute('autoplay');
      v.preload = 'none';
    });
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      for (const name of ['id', 'contenteditable', 'tabindex', 'hidden', 'aria-hidden']) el.removeAttribute(name);
      el.classList.remove('beeson-hover', 'beeson-overflow', 'current-fragment', 'past', 'future');
      if (el.classList.contains('fragment')) el.classList.add('visible');
    }
    showRange(clone, completeRange(clone));
    clone.classList.add('present');
    clone.style.display = 'block';
    const deck = document.createElement('div');
    deck.className = 'reveal beeson-peek';
    const slides = document.createElement('div');
    slides.className = 'slides';
    slides.style.cssText = `inset: 0 auto auto 0; margin: 0; width: ${width}px; height: ${height}px; transform: scale(${PEEK_WIDTH / width}); transform-origin: 0 0;`;
    slides.append(clone);
    deck.append(slides);
    const peekHeight = (PEEK_WIDTH * height) / width;
    const top = Math.max(52, Math.min(row.getBoundingClientRect().top, innerHeight - 44 - peekHeight));
    this.peek.style.left = `${this.pane.getBoundingClientRect().right + 8}px`;
    this.peek.style.top = `${top}px`;
    this.peek.style.height = `${peekHeight}px`;
    this.peek.replaceChildren(deck);
    this.peek.hidden = false;
    drawBackdrops(slide, clone);
  }
}

const SEL_FLAGS = new Set<Flag>(['selection']);

export function install(app: App): void {
  const nav = app.nav as Navigator;
  app.selection.listen(() => nav.refresh(SEL_FLAGS));
  app.listen('slide', () => {
    const current = app.current();
    if (current && app.selection.kind === 'slides' && !app.selection.items.includes(current)) nav.select([current], current);
  });
  document.addEventListener(
    'pointerdown',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const active = document.activeElement;
      if (target?.closest('.reveal') && active instanceof HTMLElement && nav.pane.contains(active)) active.blur();
    },
    true,
  );
}
