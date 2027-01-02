import earthMap from '../../../../src/pytycho/_maps/earth.webp';
import moonMap from '../../../../src/pytycho/_maps/moon.webp';
import type { Turn } from './turn.ts';

export type Body = 'moon' | 'earth';
type Fit = { size: number; map: ImageData; frame: ImageData; dots: Float32Array; seen: string };
type Skin = { map: string; polar: boolean; gain: number; gamma: number; night: number; limb: [number, number, number] };

const SKINS: Record<Body, Skin> = {
  earth: { map: earthMap, polar: true, gain: 1.9, gamma: 0.82, night: 0.05, limb: [70, 120, 190] },
  moon: { map: moonMap, polar: false, gain: 1.85, gamma: 1.7, night: 0.1, limb: [0, 0, 0] },
};
const SUN = [-0.745, 0.35, 0.568];
const EAST = [Math.cos(0.22), Math.sin(0.22)];
const shown = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done)));

function blend(from: Uint8ClampedArray, a: number, b: number, low: number, fx: number, fy: number) {
  const top = from[a] + (from[b] - from[a]) * fx,
    bottom = from[a + low] + (from[b + low] - from[a + low]) * fx;
  return (top + (bottom - top) * fy) | 0;
}

export class Globe {
  readonly canvas = document.createElement('canvas');
  version = 0;
  private readonly skin: Skin;
  private readonly pen = this.canvas.getContext('2d')!;
  private readonly base = document.createElement('canvas');
  readonly loaded: Promise<void>;
  private ready = false;
  private fit: Fit | null = null;
  private next: Fit | null = null;
  private readonly tone: Float32Array;
  private readonly east: [number, number];

  constructor(body: Body, home: number) {
    this.skin = SKINS[body];
    this.tone = Float32Array.from({ length: 256 }, (_, i) => 255 * (i / 255) ** this.skin.gamma);
    this.east = [Math.cos(home), Math.sin(home)];
    this.loaded = this.load().catch(() => {});
  }

  private async load() {
    const bitmap = await createImageBitmap(await (await fetch(this.skin.map)).blob());
    [this.base.width, this.base.height] = [1024, 512];
    const pen = this.base.getContext('2d', { willReadFrequently: true })!;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(bitmap, 0, 0, 1024, 512);
    bitmap.close();
    this.ready = true;
  }

  private shrunk(size: number): ImageData {
    const map = document.createElement('canvas'),
      pen = map.getContext('2d', { willReadFrequently: true })!;
    map.width = Math.min(1024, Math.round(Math.PI * size));
    map.height = map.width >> 1;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(this.base, 0, 0, map.width, map.height);
    return pen.getImageData(0, 0, map.width, map.height);
  }

  private fitted(size: number, map = this.shrunk(size)): Fit {
    const radius = size / 2 - 1,
      dots = new Float32Array(7 * size * size);
    let n = 0;
    for (let i = 0; i < size * size; i++) {
      const x = ((i % size) + 0.5 - size / 2) / radius,
        y = (size / 2 - Math.floor(i / size) - 0.5) / radius,
        far = Math.sqrt(x * x + y * y),
        cover = Math.min(1, Math.max(0, (1 - far) * radius + 0.5));
      if (!cover) continue;
      const inside = Math.min(1, 0.999 / far),
        z = Math.sqrt(1 - (far * inside) ** 2),
        sun = x * inside * SUN[0] + y * inside * SUN[1] + z * SUN[2],
        day = Math.min(1, Math.max(0, (sun + 0.06) / 0.3));
      dots[n++] = i * 4;
      dots[n++] = x * inside;
      dots[n++] = y * inside;
      dots[n++] = z;
      dots[n++] = this.skin.night + day * day * (3 - 2 * day) * (0.45 + 0.55 * Math.max(0, sun));
      dots[n++] = (1 - z) ** 3 * Math.max(0, sun + 0.15);
      dots[n++] = cover * 255;
    }
    return { size, map, frame: new ImageData(size, size), dots: dots.slice(0, n), seen: '' };
  }

  async prepare(size: number, heading: number, tilt: number) {
    if (!this.ready || size < 4 || size === this.fit?.size) return;
    await shown();
    const map = this.shrunk(size);
    await shown();
    const fit = this.fitted(size, map);
    await shown();
    this.light(fit, heading, tilt);
    this.next = fit;
    await shown();
  }

  facing(heading: number, tilt: number): Turn {
    const [ex, ey] = this.east,
      [cx, cy] = EAST,
      [c, s, ct, st] = [Math.cos(heading), Math.sin(heading), Math.cos(tilt), Math.sin(tilt)],
      along = (a: number, b: number): [number, number, number] => [a * c + b * s, (b * c - a * s) * ct, (a * s - b * c) * st],
      up: [number, number, number] = [0, st, ct];
    return this.skin.polar ? [...along(-cy, cx), ...up, ...along(cx, cy)] : [...along(ex, ey), ...along(-ey, ex), ...up];
  }

  draw(size: number, heading: number, tilt: number): boolean {
    if (!this.ready || size < 4) return false;
    const old = this.fit?.seen;
    if (this.fit?.size !== size) {
      this.fit = this.next?.size === size ? this.next : this.fitted(size);
      this.next = null;
      this.canvas.width = this.canvas.height = size;
    }
    this.light(this.fit, heading, tilt);
    if (this.fit.seen === old) return true;
    this.version++;
    this.pen.putImageData(this.fit.frame, 0, 0);
    return true;
  }

  private light(fit: Fit, heading: number, tilt: number) {
    const seen = `${fit.size} ${heading.toFixed(4)} ${tilt.toFixed(4)}`;
    if (seen === fit.seen) return;
    fit.seen = seen;
    const { skin, tone } = this,
      { dots } = fit,
      turn = this.facing(heading, tilt),
      { data: from, width: w, height: h } = fit.map,
      { data: to } = fit.frame,
      [red, green, blue] = skin.limb,
      [ex, ey, ez, nx, ny, nz, px, py, pz] = turn,
      low = 4 * w,
      last = h - 1.001,
      wide = w / (2 * Math.PI),
      tall = h / Math.PI;
    for (let k = 0; k < dots.length; k += 7) {
      const at = dots[k] | 0,
        x = dots[k + 1],
        y = dots[k + 2],
        z = dots[k + 3],
        light = dots[k + 4] * skin.gain,
        haze = dots[k + 5],
        north = Math.max(-1, Math.min(1, nx * x + ny * y + nz * z)),
        across = Math.atan2(ex * x + ey * y + ez * z, px * x + py * y + pz * z) * wide + 0.5 * w + 0.5,
        down = Math.min(last, Math.max(0, 0.5 * h - 0.5 - Math.asin(north) * tall)),
        right = across | 0,
        row = (down | 0) * w,
        a = 4 * (row + (right || w) - 1),
        b = 4 * (row + (right === w ? 0 : right)),
        fx = across - right,
        fy = down - (down | 0);
      to[at] = tone[blend(from, a, b, low, fx, fy)] * light + haze * red;
      to[at + 1] = tone[blend(from, a + 1, b + 1, low, fx, fy)] * light + haze * green;
      to[at + 2] = tone[blend(from, a + 2, b + 2, low, fx, fy)] * light + haze * blue;
      to[at + 3] = dots[k + 6];
    }
  }
}
