import { glyph } from '../../../src/files/glyphs.ts';
import { iconOf } from '../../../src/files/tree.ts';
import { clamp, ease, mix, type Orbit, type Place } from './kepler.ts';

export type Box = { x: number; y: number; w: number; h: number };

const TREE: [string, boolean][] = [
  ['figures', true],
  ['src', true],
  ['tikz', true],
  ['index.html', false],
  ['preamble.tex', false],
  ['references.bib', false],
];
const DRAWN = 1050,
  PULL = 1.15,
  SAMPLES = 36,
  HOMEWARD = [1.5, 2.6];
const $ = <T extends Element = HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const make = (kind: string, tag = 'div') => Object.assign(document.createElement(tag), { className: kind });
const out = (t: number) => 1 - (1 - t) ** 4;
type Flight = { el: Element; paint: (t: number) => Keyframe; duration: number; delay: number; from: number; to: number; film: Animation | null };
const reached = ({ from, to, film }: Flight) => (film ? mix(from, to, film.effect!.getComputedTiming().progress ?? 1) : from);

export class Editor {
  frame: Box = { x: 0, y: 0, w: 1, h: 1 };
  inset = 0;
  page = { x: 0, y: 0 };
  opened = 0;
  private slid = 0;
  private goal = { slid: 0, opened: 0 };
  private on = false;
  private turn = 0;
  private flights: Flight[] = [];
  private w = 1;
  private h = 1;
  private compact = false;
  private tiles: Box[] = [];
  private seats: Box[] = [];
  private corner: Box = { x: 0, y: 0, w: 0, h: 0 };
  private shown = -1;
  private readonly own: number;
  private readonly orbit: Orbit;
  private readonly still: MediaQueryList;
  private readonly stand: () => Place;
  private readonly nav = $('nav');
  private readonly thumbs = [...document.querySelectorAll<HTMLElement>('nav button')];
  private readonly sheet = $('#page');
  private readonly edge = $('#edge');
  private readonly rows: HTMLElement[];
  private readonly leaves: HTMLElement[];
  private readonly mini = make('mini');

  constructor(own: number, orbit: Orbit, still: MediaQueryList, stand: () => Place) {
    this.own = own;
    this.orbit = orbit;
    this.still = still;
    this.stand = stand;
    this.rows = this.thumbs.map((_, i) => {
      const row = make(i === own ? 'slot own' : 'slot');
      row.append(Object.assign(make('no', 'span'), { textContent: String(i + 1) }));
      return row;
    });
    this.leaves = TREE.map(([name, folder]) => {
      const leaf = make('leaf'),
        twist = make('twist', 'span');
      if (folder) twist.append(glyph('chevron'));
      leaf.dataset.path = name;
      leaf.append(twist, glyph(iconOf(name, folder)), Object.assign(make('name', 'span'), { textContent: name }));
      for (const svg of leaf.querySelectorAll('svg')) svg.style.strokeWidth = svg.getAttribute('stroke-width')!;
      return leaf;
    });
    $('#column').append(...this.rows, ...this.leaves);
    const pic = make('pic', 'span');
    this.mini.inert = true;
    pic.append(this.mini);
    this.thumbs[own].append(pic);
  }

  get share() {
    return ease(this.slid);
  }

  layout(w: number, h: number, compact: boolean, unit: number) {
    const open = this.on;
    this.fold();
    Object.assign(this, { w, h, compact });
    const header = $('header').getBoundingClientRect(),
      pager = $('.pager').getBoundingClientRect(),
      nav = this.nav.getBoundingClientRect(),
      title = this.sheet.querySelector('h2')!,
      pad = header.left,
      count = this.thumbs.length,
      tree = h >= (compact ? 600 : 560),
      row = compact ? clamp(Math.round(0.0245 * h), 18, 26) : clamp(Math.round(0.027 * h), 21, 30),
      head = { x: title.offsetLeft, y: title.offsetTop };
    this.tiles = this.thumbs.map((thumb) => {
      const { left, top, width, height } = thumb.getBoundingClientRect();
      return { x: left, y: top, w: width, h: height };
    });
    this.corner = { x: nav.left, y: nav.top, w: nav.width, h: nav.height };
    if (compact) {
      const gap = 8,
        side = Math.round(0.033 * w),
        tw = (w - 2 * pad - gap * (count - 1)) / count,
        th = tw / 1.6,
        foot = tree ? Math.round(pager.top - 10 - 3 * row) : Math.round(pager.top - 6),
        strip = Math.round(foot - 13 - th),
        top = Math.round(header.bottom + 12);
      this.seats = this.thumbs.map((_, i) => ({ x: pad + i * (tw + gap), y: strip, w: tw, h: th }));
      this.frame = { x: side, y: top, w: w - 2 * side, h: strip - 15 - top };
      this.inset = Math.round(head.x - side);
      this.leaves.forEach((leaf, i) =>
        this.put(leaf, i < 3 ? pad - 4 : pad + 0.36 * (w - 2 * pad), foot + (i % 3) * row, (w - 2 * pad) * (i < 3 ? 0.34 : 0.64), row),
      );
    } else {
      const room = clamp(Math.round(0.023 * h), 8, 26),
        top = Math.round(header.bottom + room),
        tall = Math.round(pager.top - room) - top,
        gap = clamp(Math.round(0.0165 * h), 7, 20),
        label = { w: 14, gap: 10 },
        under = h >= 560 ? TREE.length * row + Math.round(1.5 * gap) : 0,
        list = h >= 560 ? tall - TREE.length * row - Math.round(1.5 * gap) : tall,
        th = Math.min((list - gap * (count - 1)) / count, (0.1 * w) / 1.6),
        tw = 1.6 * th,
        left = pad + label.w + label.gap,
        x = Math.round(left + tw + clamp(0.019 * w, 12, 34));
      this.frame = { x, y: top, w: Math.round(w - pad) - x, h: tall };
      this.inset = Math.round(Math.min(0.036 * w, 0.055 * h));
      this.seats = this.thumbs.map((_, i) => ({ x: left, y: top + i * (th + gap), w: tw, h: th }));
      this.leaves.forEach((leaf, i) => this.put(leaf, pad - 5, top + tall - under + Math.round(1.5 * gap) + i * row, left + tw - pad + 9, row));
    }
    this.rows.forEach((slot, i) => {
      const { x, y, w, h } = this.seats[i];
      slot.hidden = compact;
      this.put(slot, pad - 5, y - 6, x + w - pad + 11, h + 12);
    });
    for (const leaf of this.leaves) leaf.hidden = !tree;
    const { frame, inset } = this;
    this.page = { x: Math.round(frame.x + inset - head.x), y: Math.round(frame.y + 0.92 * inset - head.y - 0.1 * unit) };
    Object.assign(this.edge.style, { width: `${frame.w}px`, height: `${frame.h}px` });
    const middle = compact ? '' : `${Math.min(frame.x + frame.w / 2, pager.left - 100)}px`;
    if (middle) $('#cue').style.setProperty('--middle', middle);
    this.shown = -1;
    this.paint();
    if (open) this.spread(true);
  }

  private put({ style }: HTMLElement, x: number, y: number, w: number, h: number) {
    Object.assign(style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  }

  open(now: boolean) {
    this.goal = { slid: 1, opened: 1 };
    if (now || this.still.matches) this.slid = this.opened = 1;
    this.mirror();
    this.spread(this.still.matches);
    this.paint();
  }

  ready() {
    this.goal.opened = this.opened = 1;
    this.paint();
  }

  close(away: boolean, now: boolean) {
    if (!away) this.goal.slid = 0;
    if (!away && now) this.slid = 0;
    if (this.opened) this.goal.opened = 1;
    if (this.flights.length) void this.run(false, this.still.matches, () => this.fold());
  }

  get moving() {
    return this.slid !== this.goal.slid;
  }

  tick(dt: number): boolean {
    const { goal } = this,
      near = (from: number, to: number, step: number) => (from < to ? Math.min(to, from + step) : Math.max(to, from - step)),
      moving = this.slid !== goal.slid,
      opening = this.opened !== goal.opened;
    if (moving) this.slid = near(this.slid, goal.slid, dt / (goal.slid ? PULL : 0.8));
    if (opening) this.opened = near(this.opened, goal.opened, dt / PULL);
    if (opening) this.paint();
    return moving || opening;
  }

  private paint() {
    if (this.opened === this.shown) return;
    this.shown = this.opened;
    const t = ease(this.opened),
      { frame, page, w, h } = this;
    this.sheet.style.transform = `translate(${page.x * t}px, ${page.y * t}px)`;
    this.edge.style.transform = `translate(${frame.x * t}px, ${frame.y * t}px) scale(${mix(w / frame.w, 1, t)}, ${mix(h / frame.h, 1, t)})`;
    this.edge.style.opacity = String(clamp(5 * this.opened));
  }

  light(path: string) {
    const leaf = this.leaves.find((leaf) => leaf.dataset.path === path);
    for (const old of leaf?.getAnimations({ subtree: true }) ?? []) if ((old.effect as KeyframeEffect).pseudoElement) old.cancel();
    leaf?.animate([{ opacity: 1 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 1700, easing: 'ease-in', pseudoElement: '::before' });
  }

  mirror() {
    if (this.compact) return;
    const { frame, own, page } = this,
      { w, h } = this.seats[own],
      small = Math.min(w / frame.w, h / frame.h),
      stamp = document.createElement('canvas'),
      { canvas, seat, now: at } = this.orbit.picture,
      now = this.stand(),
      icons = make('icons'),
      grown = now.unit / seat.unit,
      sheet = this.sheet.cloneNode(true) as HTMLElement,
      dpr = canvas.width / this.w,
      pen = stamp.getContext('2d')!;
    const k = 2 * small;
    stamp.width = Math.round(k * frame.w);
    stamp.height = Math.round(k * frame.h);
    pen.imageSmoothingQuality = 'high';
    pen.setTransform((k * grown) / dpr, 0, 0, (k * grown) / dpr, k * (now.x - frame.x - grown * seat.x), k * (now.y - frame.y - grown * seat.y));
    if (canvas.width) pen.drawImage(canvas, 0, 0);
    Object.assign(stamp.style, { left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.w}px`, height: `${frame.h}px` });
    sheet.style.transform = `translate(${page.x}px, ${page.y}px)`;
    const things = [...document.querySelectorAll<HTMLElement>('#objects .object')].map((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.classList.remove('selected');
      return copy;
    });
    Object.assign(this.mini.style, {
      width: `${this.w}px`,
      height: `${this.h}px`,
      transform: `translate(${(w - small * frame.w) / 2 - small * frame.x}px, ${(h - small * frame.h) / 2 - small * frame.y}px) scale(${small})`,
    });
    icons.append(...[...document.querySelectorAll('#bodies .body')].map((el) => el.cloneNode(true)));
    icons.style.setProperty('--size', $('#bodies').style.getPropertyValue('--size'));
    icons.style.transform = `translate(${now.x - at.x}px, ${now.y - at.y}px)`;
    this.mini.replaceChildren(stamp, sheet, ...things, icons);
  }

  private spread(now: boolean) {
    if (!this.flights.length) this.build();
    void this.run(true, now, () => this.mirror());
  }

  private async run(on: boolean, now: boolean, then: () => void) {
    const turn = ++this.turn;
    this.on = on;
    for (const flight of this.flights) {
      const { el, paint, duration, delay, film } = flight,
        from = now ? Number(on) : reached(flight),
        to = Number(on),
        frames = Array.from({ length: SAMPLES + 1 }, (_, i) => ({ offset: i / SAMPLES, ...paint(mix(from, to, i / SAMPLES)) }));
      Object.assign(flight, { from, to });
      flight.film = el.animate(frames, {
        duration: now ? 0 : (duration * Math.abs(to - from)) / (on ? 1 : HOMEWARD[Number(!this.thumbs.includes(el as HTMLElement))]),
        delay: on && !from ? delay : 0,
        fill: 'both',
      });
      film?.cancel();
    }
    if (!now) await Promise.all(this.flights.map(({ film }) => film!.finished)).catch(() => {});
    if (turn === this.turn) then();
  }

  private add(el: Element, paint: Flight['paint'], duration: number, delay: number) {
    this.flights.push({ el, paint, duration, delay, from: 0, to: 0, film: null });
  }

  private build() {
    const { corner, compact } = this,
      last = this.thumbs.length - 1,
      turn = 74;
    Object.assign(this.nav.style, { width: `${corner.w}px`, height: `${corner.h}px` });
    this.nav.classList.add('navigator');
    this.nav.classList.toggle('pictures', compact);
    const bend = (v: number) => (v <= -turn ? 0 : v >= turn ? v : (v + turn) ** 2 / (4 * turn));
    this.thumbs.forEach((thumb, i) => {
      const from = this.tiles[i],
        to = this.seats[i],
        a = { x: from.x + from.w / 2, y: from.y + from.h / 2 },
        b = { x: to.x + to.w / 2, y: to.y + to.h / 2 },
        enter = -Math.max(0, a.x - b.x),
        leave = a.y - b.y,
        track = (s: number) => ({ x: b.x + bend(-s), y: a.y - bend(s) }),
        first = track(enter),
        end = track(leave);
      Object.assign(thumb.style, { left: `${to.x - corner.x}px`, top: `${to.y - corner.y}px`, width: `${to.w}px`, height: `${to.h}px` });
      this.add(
        thumb,
        (t) => {
          const e = ease(t),
            at = track(mix(enter, leave, e)),
            x = compact ? mix(a.x, b.x, out(t)) - b.x : at.x + mix(a.x - first.x, b.x - end.x, e) - b.x,
            y = compact ? mix(a.y, b.y, e) - b.y : at.y + mix(a.y - first.y, b.y - end.y, e) - b.y;
          return { transform: `translate(${x}px, ${y}px) scale(${mix(from.w / to.w, 1, e)})` };
        },
        compact ? 800 : DRAWN,
        60 + 34 * i,
      );
    });
    this.rows.forEach((row, i) => this.add(row, (t) => ({ opacity: t }), 320, 60 + DRAWN + 34 * i - 120));
    this.leaves.forEach((leaf, i) =>
      this.add(
        leaf,
        (t) => ({ transform: compact ? `translateY(${mix(40, 0, out(t))}px)` : `translateX(${mix(-260, 0, out(t))}px)`, opacity: clamp(t * 3) }),
        700,
        DRAWN * 0.6 + 34 * last + 45 * i,
      ),
    );
  }

  private fold() {
    this.turn++;
    for (const { film } of this.flights) film?.cancel();
    this.flights = [];
    this.on = false;
    this.nav.classList.remove('navigator');
    this.nav.removeAttribute('style');
    for (const thumb of this.thumbs) thumb.removeAttribute('style');
  }
}
