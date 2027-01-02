import earthMap from '../../../../src/pytycho/_maps/earth.webp';
import moonMap from '../../../../src/pytycho/_maps/moon.webp';
import type { Turn } from './turn.ts';

export type Body = 'moon' | 'earth';
type Skin = { map: string; polar: boolean; gain: number; gamma: number; night: number; limb: [number, number, number] };

const SKINS: Record<Body, Skin> = {
  earth: { map: earthMap, polar: true, gain: 1.9, gamma: 0.82, night: 0.05, limb: [70, 120, 190] },
  moon: { map: moonMap, polar: false, gain: 1.85, gamma: 1.7, night: 0.1, limb: [0, 0, 0] },
};
const SUN = [-0.745, 0.35, 0.568];
const EAST = [Math.cos(0.22), Math.sin(0.22)];

export class Globe {
  readonly canvas = document.createElement('canvas');
  version = 0;
  private readonly skin: Skin;
  private readonly pen = this.canvas.getContext('2d')!;
  private readonly base = document.createElement('canvas');
  readonly loaded: Promise<void>;
  private ready = false;
  private map: ImageData | null = null;
  private frame: ImageData | null = null;
  private dots = new Float32Array(0);
  private seen = '';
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

  private fit(size: number) {
    const map = document.createElement('canvas'),
      pen = map.getContext('2d', { willReadFrequently: true })!,
      radius = size / 2 - 1,
      dots: number[] = [];
    map.width = Math.min(1024, Math.round(Math.PI * size));
    map.height = map.width >> 1;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(this.base, 0, 0, map.width, map.height);
    this.map = pen.getImageData(0, 0, map.width, map.height);
    this.canvas.width = this.canvas.height = size;
    this.frame = this.pen.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const x = ((i % size) + 0.5 - size / 2) / radius,
        y = (size / 2 - Math.floor(i / size) - 0.5) / radius,
        far = Math.hypot(x, y),
        cover = Math.min(1, Math.max(0, (1 - far) * radius + 0.5));
      if (!cover) continue;
      const inside = Math.min(1, 0.999 / far),
        z = Math.sqrt(1 - (far * inside) ** 2),
        sun = x * inside * SUN[0] + y * inside * SUN[1] + z * SUN[2],
        day = Math.min(1, Math.max(0, (sun + 0.06) / 0.3));
      dots.push(
        i * 4,
        x * inside,
        y * inside,
        z,
        this.skin.night + day * day * (3 - 2 * day) * (0.45 + 0.55 * Math.max(0, sun)),
        (1 - z) ** 3 * Math.max(0, sun + 0.15),
        cover * 255,
      );
    }
    this.dots = Float32Array.from(dots);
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
    const key = `${size} ${heading.toFixed(4)} ${tilt.toFixed(4)}`;
    if (key === this.seen) return true;
    if (this.canvas.width !== size) this.fit(size);
    this.seen = key;
    this.version++;
    const { dots, skin, tone } = this,
      turn = this.facing(heading, tilt),
      { data: from, width: w, height: h } = this.map!,
      { data: to } = this.frame!,
      [red, green, blue] = skin.limb;
    for (let k = 0; k < dots.length; k += 7) {
      const at = dots[k],
        x = dots[k + 1],
        y = dots[k + 2],
        z = dots[k + 3],
        light = dots[k + 4] * skin.gain,
        haze = dots[k + 5],
        north = turn[3] * x + turn[4] * y + turn[5] * z,
        lon = Math.atan2(turn[0] * x + turn[1] * y + turn[2] * z, turn[6] * x + turn[7] * y + turn[8] * z),
        px = ((lon / (2 * Math.PI) + 1.5) % 1) * w - 0.5,
        py = Math.min(h - 1.001, Math.max(0, (0.5 - Math.asin(Math.max(-1, Math.min(1, north))) / Math.PI) * h - 0.5)),
        x0 = Math.floor(px),
        y0 = Math.floor(py),
        fx = px - x0,
        fy = py - y0,
        a = 4 * (y0 * w + ((x0 + w) % w)),
        b = 4 * (y0 * w + ((x0 + 1) % w)),
        low = 4 * w;
      for (let j = 0; j < 3; j++) {
        const top = from[a + j] + (from[b + j] - from[a + j]) * fx,
          bottom = from[a + low + j] + (from[b + low + j] - from[a + low + j]) * fx;
        to[at + j] = tone[(top + (bottom - top) * fy) | 0] * light + haze * (j ? (j === 1 ? green : blue) : red);
      }
      to[at + 3] = dots[k + 6];
    }
    this.pen.putImageData(this.frame!, 0, 0);
    return true;
  }
}
