import { icon } from '../../../src/editor/ui/icons.ts';
import { clamp, ease, escape, insertion, mix, warp, type Orbit, type Point } from './kepler.ts';

export type Kind = 'table' | 'text' | 'formula' | 'shape' | 'media' | 'qr';
type Spot = { x: number; y: number };
type State = 'orbit' | 'held' | 'loose' | 'spent' | 'gone' | 'back';
export type Body = {
  kind: Kind;
  el: HTMLButtonElement;
  state: State;
  at: Spot;
  from: Spot;
  near: number;
  rank: number;
  shown: number;
  clock: number;
  burn: ((seconds: number) => Point) | null;
};

const SVG = 'http://www.w3.org/2000/svg';
const LABELS: [Kind, string][] = [
  ['qr', 'QR Code'],
  ['table', 'Table'],
  ['text', 'Text'],
  ['formula', 'Formula'],
  ['shape', 'Shape'],
  ['media', 'Media'],
];
const tau = 2 * Math.PI,
  SPACING = tau / LABELS.length,
  RATE = tau / 40,
  LEAD = 1.45,
  INSERTED = 5 * SPACING + 0.3,
  ARRIVAL = 2.9,
  BACK = 0.5,
  SPENT = 0.22,
  LEAVING = 0.76,
  FRONT = Infinity;
const LASTS: Partial<Record<State, number>> = { loose: BACK, spent: SPENT, back: BACK };
const out = ({ state }: Body) => state === 'spent' || state === 'gone';
const settled = (t: number) => 1 - (1 - t) ** 3;
const spring = (t: number) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;
const inserting = (seconds: number) => INSERTED + RATE * (seconds - ARRIVAL) - (INSERTED + LEAD - RATE * ARRIVAL) * (1 - seconds / ARRIVAL) ** 3;

export class Bodies {
  readonly list: Body[];
  playing = true;
  seen = false;
  ondrop: (body: Body, x: number, y: number) => void = () => {};
  onpick: (body: Body) => void = () => {};
  onhold: () => void = () => {};
  private present = false;
  private arrival = 0;
  private leaving = LEAVING;
  private clock = 0;
  private half = 22;
  private dirty = true;
  private readonly order: Body[];
  private readonly host: HTMLElement;
  private readonly orbit: Orbit;
  private readonly wake: () => void;

  constructor(host: HTMLElement, orbit: Orbit, wake: () => void) {
    this.host = host;
    this.orbit = orbit;
    this.wake = wake;
    this.list = LABELS.map(([kind, label]) => {
      const el = document.createElement('button'),
        badge = document.createElementNS(SVG, 'svg'),
        disc = document.createElementNS(SVG, 'circle'),
        glyph = icon(kind);
      el.className = 'body';
      el.setAttribute('aria-label', label);
      badge.setAttribute('viewBox', '0 0 48 48');
      badge.setAttribute('aria-hidden', 'true');
      disc.setAttribute('class', 'disc');
      disc.setAttribute('cx', '24');
      disc.setAttribute('cy', '24');
      disc.setAttribute('r', '23');
      glyph.setAttribute('class', 'glyph');
      glyph.setAttribute('x', '11');
      glyph.setAttribute('y', '11');
      glyph.setAttribute('width', '26');
      glyph.setAttribute('height', '26');
      glyph.style.strokeWidth = glyph.getAttribute('stroke-width')!;
      badge.append(disc, glyph);
      el.append(badge);
      host.append(el);
      const body: Body = { kind, el, state: 'orbit', at: { x: 0, y: 0 }, from: { x: 0, y: 0 }, near: 1, rank: -1, shown: -1, clock: 0, burn: null };
      this.listen(body);
      return body;
    });
    this.order = [...this.list];
  }

  size(unit: number) {
    const size = clamp(2 * Math.round(1.53 * unit), 40, 64);
    this.half = size / 2;
    this.host.style.setProperty('--size', `${size}px`);
    this.redraw();
  }

  get radius() {
    return this.half;
  }

  private listen(body: Body) {
    const { el } = body;
    let press: (Spot & { dx: number; dy: number; moved: boolean }) | null = null,
      dragged = false;
    el.onpointerdown = (ev) => {
      if (ev.button || out(body)) return;
      ev.stopPropagation();
      this.onhold();
      press = { x: ev.clientX, y: ev.clientY, dx: body.at.x - ev.clientX, dy: body.at.y - ev.clientY, moved: false };
      dragged = false;
      this.carry(body, body.at.x, body.at.y);
      el.setPointerCapture(ev.pointerId);
    };
    el.onpointermove = (ev) => {
      if (!press || body.state !== 'held') return;
      if (!press.moved && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < 5) return;
      press.moved = dragged = true;
      this.carry(body, ev.clientX + press.dx, ev.clientY + press.dy);
    };
    el.onpointercancel = () => {
      press = null;
      this.release(body);
    };
    el.onlostpointercapture = () => {
      const moved = press?.moved;
      press = null;
      if (moved && body.state === 'held') this.ondrop(body, body.at.x, body.at.y);
    };
    el.onclick = () => {
      if (!dragged && (body.state === 'orbit' || body.state === 'held')) this.onpick(body);
      dragged = false;
    };
  }

  of(kind: Kind) {
    return this.list.find((body) => body.kind === kind)!;
  }

  carry(body: Body, x: number, y: number) {
    if (body.state !== 'held') body.el.dataset.held = '';
    body.state = 'held';
    body.at = { x, y };
    this.redraw();
  }

  release(body: Body) {
    if (body.state === 'held') this.change(body, 'loose');
  }

  spend(body: Body) {
    this.change(body, 'spent');
  }

  take(body: Body) {
    if (body.state === 'held' || out(body)) return;
    body.state = 'gone';
    this.redraw();
  }

  restore(body: Body) {
    if (out(body)) this.change(body, 'back');
  }

  private change(body: Body, state: State) {
    delete body.el.dataset.held;
    body.from = { ...body.at };
    body.clock = 0;
    body.state = state;
    this.redraw();
  }

  redraw() {
    this.dirty = true;
    this.wake();
  }

  set(present: boolean, now: boolean) {
    if (present !== this.present) {
      const burning = this.leaving < LEAVING;
      for (const body of this.list) {
        delete body.el.dataset.held;
        body.state = out(body) ? 'gone' : 'orbit';
        if (!present && !burning) body.burn = this.depart(body);
      }
      this.present = present;
      if (present) this.arrival = 0;
      else if (!burning) this.leaving = 0;
    }
    if (now) {
      this.arrival = ARRIVAL;
      this.leaving = LEAVING;
      this.clock = Math.max(this.clock, INSERTED);
      for (const body of this.list) body.state = out(body) ? 'gone' : 'orbit';
    }
    this.redraw();
  }

  private depart(body: Body) {
    const { eccentricity } = this.orbit,
      s = this.phase(body),
      rate = this.arrival < ARRIVAL ? (inserting(this.arrival + 1e-3) - inserting(this.arrival)) * 1e3 : RATE,
      at = insertion(s, eccentricity),
      next = insertion(s + 1e-3, eccentricity);
    return escape(at, [(next[0] - at[0]) * 1e3 * rate, (next[1] - at[1]) * 1e3 * rate]);
  }

  private get away() {
    return !this.present || this.leaving < LEAVING;
  }

  private phase(body: Body) {
    return this.clock - this.list.indexOf(body) * SPACING;
  }

  frame(dt: number): boolean {
    if (!this.seen) return false;
    const leaving = this.leaving < LEAVING,
      arriving = this.present && !leaving && this.arrival < ARRIVAL;
    if (arriving) {
      this.arrival = Math.min(ARRIVAL, this.arrival + dt);
      this.clock = inserting(this.arrival);
    } else if (!this.away && this.playing) this.clock += dt * RATE;
    if (leaving) this.leaving = Math.min(LEAVING, this.leaving + dt);
    let busy = arriving || leaving || (this.present && this.playing);
    for (const body of this.list) {
      const lasts = LASTS[body.state];
      if (lasts === undefined) continue;
      body.clock += dt;
      busy = true;
      if (body.clock >= lasts) body.state = body.state === 'spent' ? 'gone' : 'orbit';
    }
    if (busy || this.dirty) this.draw();
    this.dirty = false;
    return busy;
  }

  private draw() {
    const { half } = this,
      { eccentricity, now } = this.orbit,
      { away } = this;
    for (const body of this.list) {
      const s = this.phase(body),
        seat = this.orbit.screen(away && body.burn ? body.burn(warp(this.leaving)) : insertion(s, eccentricity));
      let { x, y } = seat,
        size = 1,
        shown = s < -LEAD || seat.near < 0 || seat.near > 6 ? 0 : clamp((seat.gap + 18 * now.unit) / (36 * now.unit));
      body.near = seat.near;
      if (body.state === 'gone') shown = 0;
      else if (away) shown *= 1 - this.leaving / LEAVING;
      else if (body.state === 'held') {
        ({ x, y } = body.at);
        shown = 1;
        body.near = FRONT;
      } else if (body.state === 'loose') {
        const t = ease(clamp(body.clock / BACK));
        x = mix(body.from.x, x, t);
        y = mix(body.from.y, y, t);
        body.near = FRONT;
      } else if (body.state === 'spent') {
        const t = clamp(body.clock / SPENT);
        ({ x, y } = body.from);
        size = mix(1, 1.5, settled(t));
        shown = 1 - t;
        body.near = FRONT;
      } else if (body.state === 'back') {
        const t = clamp(body.clock / BACK);
        size = Math.max(0, spring(t));
        shown *= clamp(3 * t);
      }
      if (body.state !== 'held') body.at = { x, y };
      const { style } = body.el;
      if (shown !== body.shown) {
        if (!shown !== !body.shown || body.shown < 0) style.visibility = shown ? 'inherit' : 'hidden';
        style.opacity = String(shown);
        body.shown = shown;
      }
      if (shown) style.transform = `translate3d(${x - half}px, ${y - half}px, 0)${size === 1 ? '' : ` scale(${size})`}`;
    }
    this.order.sort((a, b) => (a.near === b.near ? 0 : a.near - b.near));
    this.order.forEach((body, rank) => {
      if (body.rank !== rank) body.el.style.zIndex = String((body.rank = rank));
    });
  }
}
