import { Globe, type Body } from './globe.ts';
import type { Turn } from './turn.ts';
import { spacecraft, type Vector } from './spacecraft.ts';

export type Point = [number, number];
type Pose = readonly [number, number, number, number];
type Area = { center: number; color: string; label: HTMLElement; home: Point };
export type Place = { x: number; y: number; unit: number };
export type View = { heading: number; tilt: number; near: number };

const ANGLE = 0.29,
  AXIS = 326,
  RANGE = 0.43,
  FAN = 0.9,
  REACH = 130,
  PERIOD = 10,
  TURNED = 0.55,
  TILTED = 1.02,
  FAR = 1900,
  CRAFT = 0.84,
  LETTER = 30,
  GLIDE = 0.9,
  STAGGER = 0.09,
  CLOSE = 0.9,
  AWAY = 1.5,
  HURRY = 0.35,
  JOIN = 1.5,
  TAIL = 0.25,
  ENTRY = 3.5,
  BEAT = 1 / 120;
const pi = Math.PI,
  tau = 2 * pi,
  sin = Math.sin,
  cos = Math.cos;
const RATE = tau / PERIOD,
  MU = RATE * RATE * AXIS ** 3;
const CENTERS = [pi, 0, pi / 2, (3 * pi) / 2];

export const RADIUS = 47;
export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

export function kepler(M: number, e: number): Point {
  let E = M;
  for (let i = 0; i < 7; i++) E -= (E - e * sin(E) - M) / (1 - e * cos(E));
  return [AXIS * (cos(E) - e), AXIS * Math.sqrt(1 - e * e) * sin(E)];
}

export function insertion(s: number, e: number): Point {
  if (s >= 0) return kepler(-s, e);
  const near = AXIS * (1 - e),
    h = ENTRY,
    a = near / (h - 1),
    M = -s * (AXIS / a) ** 1.5;
  let F = Math.asinh(M / h);
  for (let i = 0; i < 8; i++) F -= (h * Math.sinh(F) - F - M) / (h * Math.cosh(F) - 1);
  return [a * (h - Math.cosh(F)), a * Math.sqrt(h * h - 1) * Math.sinh(F)];
}

export function approach(e: number): (seconds: number) => Point {
  const rate = RATE * Math.sqrt((1 + e) / (1 + ENTRY));
  return (seconds) => {
    const t = JOIN - seconds;
    return insertion(t < 0 ? -t * RATE : -rate * t * (1 + 0.7 * t), e);
  };
}

export function escape(at: Point, along: Point): (seconds: number) => Point {
  const course = Math.atan2(along[1], along[0]),
    speed = Math.max(1.2 * Math.sqrt((2 * MU) / Math.hypot(...at)), Math.hypot(...along)),
    track: Point[] = [at];
  let [x, y] = at,
    vx = speed * cos(course),
    vy = speed * sin(course);
  for (let t = 0; t < 8; t += BEAT) {
    const pull = (MU * BEAT) / Math.max(RADIUS, Math.hypot(x, y)) ** 3;
    vx -= pull * x;
    vy -= pull * y;
    x += vx * BEAT;
    y += vy * BEAT;
    track.push([x, y]);
  }
  return (seconds) => {
    const i = Math.min(seconds / BEAT, track.length - 1.001),
      k = Math.floor(i);
    return [mix(track[k][0], track[k + 1][0], i - k), mix(track[k][1], track[k + 1][1], i - k)];
  };
}
export const warp = (seconds: number) => seconds + 1.7 * seconds * seconds;
type Flight = { out: boolean; clock: number; span: number; fade: number; from: number; pace: (seconds: number) => number; path: (seconds: number) => Point };

export class Orbit {
  crewed = true;
  private shut = 0;
  private gone = false;
  private flight: Flight | null = null;
  fan = 0;
  girth = RADIUS;
  playing = true;
  seen = false;
  onchange = () => {};
  held = false;
  bare = false;
  docked = false;
  seats: Place[] = [];
  now: Place = { x: 0, y: 0, unit: 1 };
  readonly host: HTMLElement;
  private readonly wake: () => void;
  private readonly diagram = document.createElement('canvas');
  private readonly craft = document.createElement('canvas');
  private readonly c = this.diagram.getContext('2d')!;
  private readonly m = this.craft.getContext('2d')!;
  private readonly globes: Record<Body, Globe>;
  private center: Place = { x: 0, y: 0, unit: 1 };
  private turn = TURNED;
  private lean = TILTED;
  private areas: Area[] = [];
  body: Body = 'moon';
  private was: Body = 'moon';
  private swapped = 1;
  private e = 0.57;
  private phase = 0.9;
  private tipped = 0;
  private landed = 0;
  private dpr = 1;
  private dirty = true;
  private dark = false;
  version = 0;
  private readonly tones: Record<string, string> = {};

  constructor(host: HTMLElement, wake: () => void) {
    this.host = host;
    this.wake = wake;
    this.globes = { moon: new Globe('moon', -ANGLE), earth: new Globe('earth', -ANGLE) };
    void this.rehearse();
    host.prepend(this.diagram, this.craft);
    this.read();
  }

  get eccentricity() {
    return this.e;
  }

  set eccentricity(e: number) {
    this.e = clamp(e || 0, 0, 0.75);
    this.redraw();
  }

  get solid() {
    return this.host.dataset.view === '3d';
  }

  get globe(): Globe {
    this.globes[this.body].draw(this.size, this.heading, this.tilt);
    return this.globes[this.body];
  }

  get view(): View {
    return { heading: this.heading, tilt: this.tilt, near: this.project(0, 0)[2] };
  }

  get facing(): Turn {
    return this.globes[this.body].facing(this.heading, this.tilt);
  }

  get at(): Place {
    const { x, y, unit } = this.now,
      [right, down] = this.project(0, 0);
    return { x: x + right * unit, y: y + down * unit, unit };
  }

  get focus(): Place {
    return { ...this.spot(0, 0), unit: this.center.unit };
  }

  get picture() {
    return { canvas: this.diagram, seat: this.center, now: this.now };
  }

  get extent(): [left: number, top: number, right: number, bottom: number] {
    const { tipped } = this;
    this.tipped = Number(this.solid);
    const ring = Array.from({ length: 72 }, (_, i) => this.project(...kepler((i * tau) / 72, this.e))),
      [fx, fy] = this.project(0, 0),
      xs = [...ring.map(([x]) => x), fx - RADIUS, fx + RADIUS],
      ys = [...ring.map(([, y]) => y), fy - RADIUS, fy + RADIUS];
    this.tipped = tipped;
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  get labels() {
    return this.areas.map(({ label }) => label);
  }

  read() {
    const { orbit, eccentricity } = this.host.dataset;
    const body = orbit === 'earth' ? 'earth' : 'moon';
    if (body !== this.body) {
      this.was = this.body;
      this.body = body;
      this.swapped = 0;
    }
    this.eccentricity = Number(eccentricity);
    this.areas = [...this.host.querySelectorAll<HTMLElement>('i')].map((label, i) => ({
      center: CENTERS[i % CENTERS.length],
      color: label.className,
      label,
      home: [0, 0],
    }));
    this.place(this.center);
    this.onchange();
  }

  place(center: Place, width = this.diagram.clientWidth, height = this.diagram.clientHeight) {
    this.center = center;
    this.dpr = Math.min(devicePixelRatio, 2);
    const w = Math.round(width * this.dpr),
      h = Math.round(height * this.dpr);
    if (this.diagram.width !== w || this.diagram.height !== h) {
      this.diagram.width = w;
      this.diagram.height = h;
    }
    this.redraw();
  }

  async prepare(unit: number) {
    for (const body of new Set([this.body, this.swapped < 1 ? this.was : this.body])) await this.globes[body].prepare(this.across(unit), this.heading, this.tilt);
  }

  redraw() {
    this.dirty = true;
    this.wake();
  }

  private async rehearse() {
    for (const globe of Object.values(this.globes)) {
      await globe.loaded;
      await new Promise((done) => setTimeout(done));
      if (this.bare) globe.draw(this.size, this.turn - ANGLE, this.lean);
    }
    await new Promise((done) => setTimeout(done));
    if (this.bare && this.diagram.width) {
      const { tipped, swapped, fan, girth } = this;
      Object.assign(this, { bare: false, tipped: 1, swapped: 0.5, fan: 1, girth: RADIUS });
      this.draw();
      Object.assign(this, { bare: true, tipped, swapped, fan, girth });
    }
    this.redraw();
  }

  settle() {
    this.swapped = this.fan = 1;
    this.tipped = this.solid ? 1 : 0;
    this.land();
  }

  land() {
    this.landed = Number(this.docked);
    this.shut = Number(!this.crewed);
    this.gone = !this.crewed;
    this.flight = null;
    this.redraw();
  }

  private get shown() {
    const { flight } = this;
    if (!flight) return Number(!this.gone);
    return flight.out ? flight.from * (1 - clamp((flight.clock - flight.fade) / (flight.span - flight.fade))) : clamp(flight.clock / flight.fade);
  }

  private launch() {
    const { flight, phase, e } = this;
    this.gone = false;
    if (this.crewed) {
      this.flight = { out: false, clock: 0, span: JOIN + TAIL, fade: 0.3, from: 0, pace: (t) => t, path: approach(e) };
      return;
    }
    const since = flight ? flight.pace(flight.clock) : 0,
      before = (s: number) => (flight ? flight.path(since + s) : kepler(phase - s * RATE, e)),
      at = before(0),
      was = before(-1e-3),
      fly = escape(at, [(at[0] - was[0]) * 1e3, (at[1] - was[1]) * 1e3]);
    this.flight = { out: true, clock: 0, span: AWAY, fade: 0.55 * AWAY, from: this.shown, pace: warp, path: (s) => (s < 0 ? before(s) : fly(s)) };
  }

  private soar(dt: number) {
    const { flight, crewed } = this;
    if (crewed ? this.gone : !this.gone && !flight?.out) this.launch();
    else if (crewed && flight?.out && flight.span > flight.clock + HURRY)
      Object.assign(flight, { from: this.shown, fade: flight.clock, span: flight.clock + HURRY });
    const now = this.flight;
    if (!now) return false;
    now.clock += dt;
    if (now.clock < now.span) return true;
    if (now.out) this.gone = true;
    else this.phase = (tau - RATE * (now.clock - JOIN)) % tau;
    this.flight = null;
    return true;
  }

  frame(dt: number, dark: boolean): boolean {
    if (dark !== this.dark || !this.tones.ink) this.ink();
    this.dark = dark;
    if (!this.seen) return false;
    const goal = this.solid ? 1 : 0,
      tipping = this.tipped !== goal,
      swapping = this.swapped < 1,
      fanning = this.fan < 1 && !this.bare,
      gliding = this.landed !== Number(this.docked),
      closing = this.shut !== Number(!this.crewed),
      soaring = this.soar(dt);
    if (closing) this.shut = clamp(this.shut + ((this.crewed ? -1 : 1) * dt) / CLOSE);
    if (tipping) this.tipped = goal ? Math.min(1, this.tipped + dt / 1.4) : Math.max(0, this.tipped - dt / 1.1);
    if (gliding) this.landed = clamp(this.landed + ((this.docked ? 1 : -1) * dt) / (GLIDE + STAGGER));
    if (swapping) this.swapped = Math.min(1, this.swapped + dt / 0.7);
    if (fanning) this.fan = Math.min(1, this.fan + dt / FAN);
    const flying = this.playing && !this.held && this.crewed && !soaring;
    if (flying) this.phase = (this.phase + tau - dt * RATE) % tau;
    if (this.dirty || tipping || swapping || fanning || closing) {
      this.draw();
      this.dirty = false;
      this.fly();
    } else if (flying || soaring) this.fly();
    if (gliding) this.letters();
    return tipping || swapping || fanning || gliding || flying || closing || soaring;
  }

  get steerable() {
    return this.solid && this.tipped === 1;
  }

  orbit(from: [number, number], dx: number, dy: number) {
    const rate = tau / this.diagram.clientHeight;
    this.turn = from[0] - rate * dx;
    this.turn -= tau * Math.round(this.turn / tau);
    this.lean = clamp(from[1] - rate * dy, 0, pi);
    this.redraw();
  }

  get angles(): [number, number] {
    return [this.turn, this.lean];
  }

  take(x: number, y: number) {
    let best = Infinity;
    this.flight = null;
    const from = this.phase;
    for (let i = 0; i < 720; i++) {
      const M = (i * tau) / 720,
        d = this.gap(kepler(M, this.e), x, y);
      if (d < best) {
        best = d;
        this.phase = M;
      }
    }
    if (from !== this.phase) this.fly();
  }

  distance(x: number, y: number) {
    return this.gap(this.path(0), x, y);
  }

  get seat(): Place {
    return this.center;
  }

  screen(point: Point) {
    const { x, y, unit } = this.now,
      [right, down, near] = this.project(...point),
      [fx, fy, body] = this.project(0, 0),
      gap = (Math.hypot(right - fx, down - fy) - RADIUS * body) * unit;
    return { x: x + right * unit, y: y + down * unit, near, gap: near < body ? gap : Infinity };
  }

  within(x: number, y: number) {
    return Math.hypot(x - this.now.x, y - this.now.y) < 1.12 * AXIS * this.now.unit;
  }

  private gap(point: Point, x: number, y: number) {
    const at = this.spot(...point);
    return Math.hypot(at.x - x, at.y - y);
  }

  private spot(u: number, v: number) {
    const { x, y, unit } = this.center,
      [right, down] = this.project(u, v);
    return { x: x + right * unit, y: y + down * unit };
  }

  private ink() {
    const style = getComputedStyle(this.host);
    for (const name of ['violet', 'orange', 'ink']) this.tones[name] = style.getPropertyValue(`--${name}`).trim();
    this.dirty = true;
  }

  private color(name: string) {
    return this.tones[name] ?? (CSS.supports('color', name) ? name : 'transparent');
  }

  private get heading() {
    return this.turn * ease(this.tipped) - ANGLE;
  }

  private get tilt() {
    return this.lean * ease(this.tipped);
  }

  private get size() {
    return this.across(this.center.unit);
  }

  private across(unit: number) {
    return Math.round(2 * RADIUS * unit * this.dpr);
  }

  private get pose(): Pose {
    const { heading, tilt } = this;
    return [cos(heading), sin(heading), cos(tilt), sin(tilt)];
  }

  private project(u: number, v: number, [ch, sh, ct, st] = this.pose): [number, number, number] {
    const along = u + AXIS * this.e,
      x = along * ch - v * sh,
      y = along * sh + v * ch,
      near = FAR / (FAR - y * st);
    return [x * near, y * ct * near, near];
  }

  private line(points: Vector[], close = false) {
    const { c } = this;
    c.beginPath();
    for (const [x, y] of points) c.lineTo(x, y);
    if (close) c.closePath();
  }

  private stroke(color: string, width: number, alpha = 1) {
    const { c } = this,
      before = c.globalAlpha;
    c.globalAlpha = before * alpha;
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
    c.globalAlpha = before;
  }

  private shape() {
    const { e, pose } = this,
      sweep = ease(this.fan) * (1 - ease(this.shut)),
      at = ([u, v]: Point) => this.project(u, v, pose),
      series = (length: number, point: (i: number) => Point) => Array.from({ length }, (_, i) => at(point(i)));
    return {
      axis: [at([-AXIS * (1 + e), 0]), at([AXIS * (1 - e), 0])],
      rim: series(240, (i) => {
        const E = (i * tau) / 240;
        return [AXIS * (cos(E) - e), AXIS * Math.sqrt(1 - e * e) * sin(E)];
      }),
      ticks: series(48, (i) => kepler((i * tau) / 48, e)),
      focus: at([0, 0]),
      fans: (sweep ? this.areas : []).map(({ center, color }) => ({
        tone: this.color(color),
        edge: series(81, (i) => kepler(center - RANGE + (2 * RANGE * sweep * i) / 80, e)),
        rays: series(Math.ceil(74 * sweep) - 1, (i) => kepler(center - RANGE + ((i + 1) * RANGE) / 37, e)),
      })),
    };
  }

  private plane({ axis, rim, ticks, focus, fans }: ReturnType<Orbit['shape']>) {
    const { c } = this,
      { ink } = this.tones;
    c.setLineDash([3, 7]);
    this.line(axis);
    this.stroke(ink, 1, 0.65);
    c.setLineDash([]);
    this.line(rim, true);
    this.stroke(ink, 1.6);
    for (const { tone, edge, rays } of fans) {
      this.line([focus, ...edge], true);
      c.save();
      c.globalAlpha *= 0.2;
      c.fillStyle = tone;
      c.fill();
      c.restore();
      this.stroke(tone, 1.6);
      for (const ray of rays) {
        this.line([focus, ray]);
        this.stroke(tone, 0.65, 0.6);
      }
    }
    c.fillStyle = ink;
    ticks.forEach(([x, y, near], i) => {
      c.beginPath();
      c.arc(x, y, (i % 6 ? 1.8 : 3.5) * near, 0, tau);
      c.fill();
    });
  }

  private draw() {
    this.version++;
    const { c, dpr, center } = this,
      scale = center.unit * dpr,
      [fx, fy, near] = this.project(0, 0),
      radius = this.girth * near,
      shape = this.shape();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.diagram.width, this.diagram.height);
    c.setTransform(scale, 0, 0, scale, center.x * dpr, center.y * dpr);
    this.plane(shape);
    c.imageSmoothingQuality = 'high';
    if (this.bare) {
      c.globalCompositeOperation = 'destination-out';
      c.beginPath();
      c.arc(fx, fy, radius, 0, tau);
      c.fill();
      c.globalCompositeOperation = 'source-over';
    } else
      for (const [body, alpha] of [
        [this.was, this.swapped < 1 ? 1 : 0],
        [this.body, ease(this.swapped)],
      ] as const) {
        if (!alpha) continue;
        const globe = this.globes[body];
        if (!globe.draw(this.size, this.heading, this.tilt)) continue;
        c.globalAlpha = alpha;
        c.drawImage(globe.canvas, fx - radius, fy - radius, 2 * radius, 2 * radius);
        c.globalAlpha = 1;
      }
    if (this.tilt) {
      c.save();
      c.beginPath();
      c.arc(fx, fy, radius, 0, pi, this.tilt > pi / 2);
      for (let i = 60; i >= 0; i--) {
        const a = (i * pi) / 60 - this.heading,
          [x, y] = this.project(this.girth * cos(a), this.girth * sin(a));
        c.lineTo(x, y);
      }
      c.clip();
      this.plane(shape);
      c.restore();
    }
    for (const area of this.areas) {
      const [u, v] = kepler(area.center, this.e),
        out = 1 + 34 / Math.hypot(u, v),
        { x, y } = this.spot(u * out, v * out);
      area.home = [x, y];
      area.label.style.fontSize = `${LETTER * center.unit}px`;
      area.label.style.color = this.color(area.color);
      area.label.style.opacity = String(1 - clamp(2 * this.shut));
    }
    this.letters();
  }

  private letters() {
    this.areas.forEach(({ label, home: [x, y] }, i) => {
      const seat = this.seats[i],
        t = seat ? ease(clamp((this.landed * (GLIDE + STAGGER) - i * STAGGER) / GLIDE)) : 0,
        lift = sin(pi * t) * innerHeight * (i ? -0.09 : 0.07);
      label.style.transform = seat
        ? `translate(${mix(x, seat.x, t)}px, ${mix(y, seat.y, t) + lift}px) translate(-50%, -50%) scale(${mix(1, seat.unit / this.center.unit, t)})`
        : `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    });
  }

  private path(lag: number): Point {
    const { flight } = this;
    return flight ? flight.path(flight.pace(flight.clock) - lag / RATE) : kepler(this.phase + lag, this.e);
  }

  private fly() {
    this.craft.style.opacity = String(this.shown);
    if (this.gone) return;
    const { m, dpr, center: at, pose } = this,
      size = Math.ceil(2 * REACH * at.unit * dpr),
      [u, v, near] = this.project(...this.path(0), pose),
      left = Math.round((at.x + u * at.unit) * dpr - size / 2),
      top = Math.round((at.y + v * at.unit) * dpr - size / 2),
      scale = at.unit * dpr,
      orange = this.color('orange');
    if (this.craft.width !== size) {
      this.craft.width = this.craft.height = size;
      this.craft.style.width = this.craft.style.height = `${size / dpr}px`;
    }
    this.craft.style.transform = `translate(${left / dpr}px, ${top / dpr}px)`;
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.clearRect(0, 0, size, size);
    m.setTransform(scale, 0, 0, scale, at.x * dpr - left, at.y * dpr - top);
    m.lineCap = 'round';
    m.strokeStyle = orange;
    const trail = Array.from({ length: 31 }, (_, i) => this.project(...this.path(0.0045 * i), pose));
    for (let i = 30; i > 0; i--) {
      m.globalAlpha = (1 - i / 31) ** 1.5;
      m.lineWidth = 3.4 * (1 - i / 40);
      m.beginPath();
      m.moveTo(trail[i][0], trail[i][1]);
      m.lineTo(trail[i - 1][0], trail[i - 1][1]);
      m.stroke();
    }
    m.globalAlpha = 1;
    m.lineCap = 'butt';
    const [p, q] = this.path(-0.001),
      [a, b] = this.path(0.001),
      course = Math.atan2(q - b, p - a) + this.heading,
      lean = (x: number, y: number, z: number): Vector => [x, y * cos(this.tilt) - z * sin(this.tilt), y * sin(this.tilt) + z * cos(this.tilt)];
    m.save();
    m.translate(u, v);
    m.scale(near * CRAFT, near * CRAFT);
    spacecraft(m, [lean(cos(course), sin(course), 0), lean(-sin(course), cos(course), 0), lean(0, 0, 1)], { ink: this.tones.ink, orange });
    m.restore();
    const [fx, fy, body] = this.project(0, 0);
    if (near < body) {
      m.globalCompositeOperation = 'destination-out';
      m.beginPath();
      m.arc(fx, fy, this.girth * body, 0, tau);
      m.fill();
      m.globalCompositeOperation = 'source-over';
    }
  }
}
