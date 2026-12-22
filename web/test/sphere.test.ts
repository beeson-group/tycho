import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeMap, dotFade, heldMaps, holdMap, imageSize, MAP_GRACE_MS, portraitBasis, releaseMap, sphereSegments } from '../src/runtime/sphere';

const toPortrait = (longitude: number, latitude: number, p: [number, number, number]) =>
  new THREE.Vector3(...p).applyMatrix4(portraitBasis(longitude, latitude).transpose()).toArray();

describe('the portrait basis', () => {
  it('turns the portrait point toward the viewer, the east toward the right, and the north up, by a rotation', () => {
    for (const [lon, lat] of [
      [0, 0],
      [Math.PI / 2, 0],
      [-0.85, 0.47],
    ] as const) {
      const n: [number, number, number] = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
      toPortrait(lon, lat, n).forEach((x, i) => expect(x).toBeCloseTo([0, 0, 1][i]!, 12));
      toPortrait(lon, lat, [-Math.sin(lon), Math.cos(lon), 0]).forEach((x, i) => expect(x).toBeCloseTo([1, 0, 0][i]!, 12));
      const pole = toPortrait(lon, lat, [0, 0, 1]);
      expect(pole[0]).toBeCloseTo(0, 12);
      expect(pole[1]).toBeCloseTo(Math.cos(lat), 12);
      expect(portraitBasis(lon, lat).determinant()).toBeCloseTo(1, 12);
    }
  });
});

describe('the sphere on the screen', () => {
  it('has more segments as it grows on the screen', () => {
    expect([1, 23, 24, 95, 96, 383, 384, 1535, 1536, 1e5].map(sphereSegments)).toEqual([16, 16, 32, 32, 64, 64, 128, 128, 256, 256]);
  });

  it('has an outline that lies less than half a pixel inside the round one up to 6000 px of radius', () => {
    for (const radius of [23, 95, 383, 1535, 6000]) expect(radius * (1 - Math.cos(Math.PI / sphereSegments(radius)))).toBeLessThan(0.5);
  });

  it('is not displayed below one dot size, and takes over from the dot by two dot sizes', () => {
    expect(dotFade(8, 3.9)).toBeNull();
    expect(dotFade(8, 4)).toBe(0);
    expect(dotFade(8, 6)).toBe(0.5);
    expect(dotFade(8, 8)).toBe(1);
    expect(dotFade(8, 80)).toBe(1);
  });
});

const bytes = (...parts: (number[] | string)[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const be = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v >>> (8 * (n - 1 - i))) & 0xff);
const le = (v: number, n: number) => be(v, n).reverse();
const png = (w: number, h: number) => bytes([0x89], 'PNG', [13, 10, 26, 10], be(13, 4), 'IHDR', be(w, 4), be(h, 4), [8, 6, 0, 0, 0]);

describe('the size of an encoded map', () => {
  it('is read from the header of a PNG, JPEG, or WebP file without a decode', () => {
    expect(imageSize(png(8192, 4096))).toEqual([8192, 4096]);
    const jpeg = bytes(
      [0xff, 0xd8, 0xff, 0xe0],
      be(16, 2),
      'JFIF',
      new Array(9).fill(0),
      [0xff, 0xff, 0xc2],
      be(17, 2),
      [8],
      be(2048, 2),
      be(4096, 2),
      new Array(10).fill(0),
    );
    expect(imageSize(jpeg)).toEqual([4096, 2048]);
    const riff = (chunk: string, body: number[]) => bytes('RIFF', le(4 + 8 + body.length, 4), 'WEBP', chunk, le(body.length, 4), body);
    expect(imageSize(riff('VP8X', [0, 0, 0, 0, ...le(8191, 3), ...le(4095, 3)]))).toEqual([8192, 4096]);
    expect(imageSize(riff('VP8L', [0x2f, ...le(1023 | (511 << 14), 4), 0]))).toEqual([1024, 512]);
    expect(imageSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(640, 2), ...le(320, 2)]))).toEqual([640, 320]);
    expect(imageSize(bytes('GIF89a', new Array(20).fill(0)))).toBeNull();
  });
});

interface FakeBitmap {
  width: number;
  height: number;
  close: () => void;
  closed: boolean;
}

const fakeBitmap = (width: number, height: number): FakeBitmap => {
  const b = { width, height, closed: false, close: () => (b.closed = true) };
  return b;
};

describe('the decode of a map', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks the browser to scale a map wider than the limit while it is decoded', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('createImageBitmap', (_: Blob, o: ImageBitmapOptions) => {
      calls.push(o);
      return Promise.resolve(fakeBitmap(o.resizeWidth ?? 2048, o.resizeHeight ?? 1024));
    });
    const b = (await decodeMap(png(8192, 4096), 4096)) as unknown as FakeBitmap;
    expect([b.width, b.height]).toEqual([4096, 2048]);
    expect(calls).toEqual([{ imageOrientation: 'flipY', resizeWidth: 4096, resizeHeight: 2048, resizeQuality: 'high' }]);
    calls.length = 0;
    await decodeMap(png(2048, 1024), 4096);
    expect(calls).toEqual([{ imageOrientation: 'flipY' }]);
  });

  it('scales the map on a canvas in a browser that ignores the resize options', async () => {
    const full = fakeBitmap(8192, 4096);
    const drawn: number[][] = [];
    class Canvas {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return { drawImage: (_: unknown, x: number, y: number, w: number, h: number) => drawn.push([x, y, w, h]) };
      }
    }
    vi.stubGlobal('OffscreenCanvas', Canvas);
    vi.stubGlobal('createImageBitmap', (source: unknown) =>
      Promise.resolve(source instanceof Canvas ? fakeBitmap((source as Canvas).width, (source as Canvas).height) : full),
    );
    const b = (await decodeMap(png(8192, 4096), 4096)) as unknown as FakeBitmap;
    expect([b.width, b.height, full.closed]).toEqual([4096, 2048, true]);
    expect(drawn).toEqual([[0, 0, 4096, 2048]]);
  });

  it('decodes a map once while `holdMap` and `releaseMap` are called on it again and again, and frees its texture and bitmap after the grace time without a holder', async () => {
    vi.useFakeTimers();
    const made: FakeBitmap[] = [];
    vi.stubGlobal('createImageBitmap', () => {
      made.push(fakeBitmap(64, 32));
      return Promise.resolve(made.at(-1));
    });
    const map = png(64, 32);
    const first = holdMap(map, 'surface', 4096);
    const texture = await first.decode;
    let disposed = 0;
    texture.addEventListener('dispose', () => disposed++);
    releaseMap(first);
    for (let k = 0; k < 100; k++) {
      vi.advanceTimersByTime(MAP_GRACE_MS / 10);
      expect(holdMap(map, 'surface', 4096)).toBe(first);
      releaseMap(first);
    }
    expect([made.length, disposed, heldMaps()]).toEqual([1, 0, 1]);
    vi.advanceTimersByTime(MAP_GRACE_MS - 1);
    expect([disposed, made[0]!.closed]).toEqual([0, false]);
    vi.advanceTimersByTime(1);
    expect([disposed, made[0]!.closed, heldMaps()]).toEqual([1, true, 0]);
    const again = holdMap(map, 'surface', 4096);
    expect(again).not.toBe(first);
    await again.decode;
    expect(made.length).toBe(2);
    releaseMap(again);
    vi.advanceTimersByTime(MAP_GRACE_MS);
    expect(heldMaps()).toBe(0);
  });

  it('gives each use of one image its own wrap mode, anisotropy, and size limit, and frees each with its last holder', async () => {
    vi.useFakeTimers();
    const made: FakeBitmap[] = [];
    vi.stubGlobal('createImageBitmap', (_: Blob, o: ImageBitmapOptions) => {
      made.push(fakeBitmap(o.resizeWidth ?? 8192, o.resizeHeight ?? 4096));
      return Promise.resolve(made.at(-1));
    });
    const map = png(8192, 4096);
    const uses = [holdMap(map, 'surface', 8192), holdMap(map, 'rings', 8192), holdMap(map, 'surface', 4096)];
    expect(holdMap(map, 'rings', 8192)).toBe(uses[1]);
    const textures = await Promise.all(uses.map((h) => h.decode));
    expect(textures.map((t) => [t.wrapS, t.anisotropy, (t.image as FakeBitmap).width])).toEqual([
      [THREE.RepeatWrapping, 4, 8192],
      [THREE.ClampToEdgeWrapping, 1, 8192],
      [THREE.RepeatWrapping, 4, 4096],
    ]);
    expect(made.length).toBe(3);
    uses.forEach(releaseMap);
    vi.advanceTimersByTime(MAP_GRACE_MS);
    expect([made.map((b) => b.closed), heldMaps()]).toEqual([[true, false, true], 1]);
    releaseMap(uses[1]!);
    vi.advanceTimersByTime(MAP_GRACE_MS);
    expect([made[1]!.closed, heldMaps()]).toEqual([true, 0]);
  });
});
