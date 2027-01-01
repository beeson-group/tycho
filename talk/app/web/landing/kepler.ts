import { Globe, type Body } from './globe.ts';
import type { Turn } from './turn.ts';
import { spacecraft, type Vector } from './spacecraft.ts';

type Point = [number, number];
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
  STAGGER = 0.09;
const pi = Math.PI,
  tau = 2 * pi,
  sin = Math.sin,
  cos = Math.cos;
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

export class Orbit {
  fan = 0;
  girth = RADIUS;
  playing = true;
  seen = false;
  onchange = () => {};
  held = false;
  bare = false;
  docked = false;
  seats: Place[] = [];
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
  private readonly tones: Record<string, string> = {};

  constructor(host: HTMLElement, wake: () => void) {
    this.host = host;
    this.wake = wake;
    this.globes = { moon: new Globe('moon', -ANGLE), earth: new Globe('earth', -ANGLE) };
    Promise.all([this.globes.moon.loaded, this.globes.earth.loaded]).then(() => this.rehearse());
    host.prepend(this.diagram, this.craft);
    this.read();
  }

  get eccentricity() {
    return this.e;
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
    return { ...this.spot(0, 0), unit: this.center.unit };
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
    this.e = clamp(Number(eccentricity) || 0, 0, 0.75);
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

  redraw() {
    this.dirty = true;
    this.wake();
  }

  private rehearse() {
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
    this.redraw();
  }

  frame(dt: number, dark: boolean): boolean {
    if (dark !== this.dark) this.dirty = true;
    this.dark = dark;
    if (this.dirty) this.ink();
    if (!this.seen) return false;
    const goal = this.solid ? 1 : 0,
      tipping = this.tipped !== goal,
      swapping = this.swapped < 1,
      fanning = this.fan < 1 && !this.bare,
      gliding = this.landed !== Number(this.docked);
    if (tipping) this.tipped = goal ? Math.min(1, this.tipped + dt / 1.4) : Math.max(0, this.tipped - dt / 1.1);
    if (gliding) this.landed = clamp(this.landed + ((this.docked ? 1 : -1) * dt) / (GLIDE + STAGGER));
    if (swapping) this.swapped = Math.min(1, this.swapped + dt / 0.7);
    if (fanning) this.fan = Math.min(1, this.fan + dt / FAN);
    const flying = this.playing && !this.held;
    if (flying) this.phase = (this.phase + tau - (dt * tau) / PERIOD) % tau;
    if (this.dirty || tipping || swapping || fanning) {
      this.draw();
      this.dirty = false;
      this.fly();
    } else if (flying) this.fly();
    if (gliding) this.letters();
    return tipping || swapping || fanning || gliding || flying;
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
    const from = this.phase;
    for (let i = 0; i < 720; i++) {
      const M = (i * tau) / 720,
        d = this.gap(M, x, y);
      if (d < best) {
        best = d;
        this.phase = M;
      }
    }
    if (from !== this.phase) this.redraw();
  }

  distance(x: number, y: number) {
    return this.gap(this.phase, x, y);
  }

  within(x: number, y: number) {
    return Math.hypot(x - this.center.x, y - this.center.y) < 1.12 * AXIS * this.center.unit;
  }

  private gap(M: number, x: number, y: number) {
    const at = this.spot(...kepler(M, this.e));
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
    return Math.round(2 * RADIUS * this.center.unit * this.dpr);
  }

  private project(u: number, v: number): [number, number, number] {
    const { heading, tilt } = this,
      along = u + AXIS * this.e,
      x = along * cos(heading) - v * sin(heading),
      y = along * sin(heading) + v * cos(heading),
      near = FAR / (FAR - y * sin(tilt));
    return [x * near, y * cos(tilt) * near, near];
  }

  private line(points: Point[], close = false) {
    const { c } = this;
    c.beginPath();
    for (const point of points) {
      const [x, y] = this.project(...point);
      c.lineTo(x, y);
    }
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

  private plane() {
    const { c, e } = this,
      ink = this.tones.ink,
      sweep = ease(this.fan);
    c.setLineDash([3, 7]);
    this.line([
      [-AXIS * (1 + e), 0],
      [AXIS * (1 - e), 0],
    ]);
    this.stroke(ink, 1, 0.65);
    c.setLineDash([]);
    this.line(
      Array.from({ length: 240 }, (_, i) => {
        const E = (i * tau) / 240;
        return [AXIS * (cos(E) - e), AXIS * Math.sqrt(1 - e * e) * sin(E)];
      }),
      true,
    );
    this.stroke(ink, 1.6);
    if (sweep)
      for (const { center, color } of this.areas) {
        const tone = this.color(color),
          from = center - RANGE,
          reach = 2 * RANGE * sweep;
        this.line([[0, 0], ...Array.from({ length: 81 }, (_, i) => kepler(from + (reach * i) / 80, e))], true);
        c.save();
        c.globalAlpha *= 0.2;
        c.fillStyle = tone;
        c.fill();
        c.restore();
        this.stroke(tone, 1.6);
        for (let i = 1; i < 74 * sweep; i++) {
          this.line([[0, 0], kepler(from + (i * RANGE) / 37, e)]);
          this.stroke(tone, 0.65, 0.6);
        }
      }
    c.fillStyle = ink;
    for (let i = 0; i < 48; i++) {
      const [x, y, near] = this.project(...kepler((i * tau) / 48, e));
      c.beginPath();
      c.arc(x, y, (i % 6 ? 1.8 : 3.5) * near, 0, tau);
      c.fill();
    }
  }

  private draw() {
    const { c, dpr, center } = this,
      scale = center.unit * dpr,
      [fx, fy, near] = this.project(0, 0),
      radius = this.girth * near;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.diagram.width, this.diagram.height);
    c.setTransform(scale, 0, 0, scale, center.x * dpr, center.y * dpr);
    this.plane();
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
      this.plane();
      c.restore();
    }
    for (const area of this.areas) {
      const [u, v] = kepler(area.center, this.e),
        out = 1 + 34 / Math.hypot(u, v),
        { x, y } = this.spot(u * out, v * out);
      area.home = [x, y];
      area.label.style.fontSize = `${LETTER * center.unit}px`;
      area.label.style.color = this.color(area.color);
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

  private fly() {
    const { m, dpr, center: at, phase, e } = this,
      size = Math.ceil(2 * REACH * at.unit * dpr),
      [u, v, near] = this.project(...kepler(phase, e)),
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
    const trail = Array.from({ length: 31 }, (_, i) => this.project(...kepler(phase + 0.0045 * i, e)));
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
    const [p, q] = kepler(phase - 0.001, e),
      [a, b] = kepler(phase + 0.001, e),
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
