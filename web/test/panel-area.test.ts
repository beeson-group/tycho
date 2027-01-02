import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { overlaps, Shared, PanelAreaRenderer } from '../src/runtime/renderer';
import type { Keyframes, Layout, PointsLayer, Scene, State } from '../src/scene';
import { baseScene, MemoryStore } from './helpers';

function copyEnd(r: THREE.Vector4): { x: number; y: number } {
  let end = { x: 0, y: 0 };
  const gl = {
    setRenderTarget() {},
    clear() {},
    render() {},
    copyTextureToTexture(_source: THREE.Texture, _target: THREE.Texture, region: THREE.Box2, corner: THREE.Vector2) {
      end = { x: corner.x + region.max.x - region.min.x, y: corner.y + region.max.y - region.min.y };
    },
  };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { gl, scratch: null, region: new THREE.Box2(), corner: new THREE.Vector2() });
  stage.drawFine({ sky: new THREE.Scene(), staticScene: new THREE.Scene(), camera: new THREE.Camera() }, new THREE.WebGLRenderTarget(782, 600), r);
  return end;
}

describe('the copy of static layers', () => {
  it('stops at the end of the target when the viewport is rounded up past it', () => {
    expect(copyEnd(new THREE.Vector4(0, 0, 783, 600))).toEqual({ x: 782, y: 600 });
    expect(copyEnd(new THREE.Vector4(400, 100, 383, 501))).toEqual({ x: 782, y: 600 });
  });

  it('keeps the whole region of a panel inside the target', () => {
    expect(copyEnd(new THREE.Vector4(10, 20, 300, 200))).toEqual({ x: 310, y: 220 });
  });
});

class PixelGl {
  w = 0;
  h = 0;
  underlay = new Int32Array(0);
  canvas = new Int32Array(0);
  private target: THREE.WebGLRenderTarget | null = null;
  private drawn = 0;
  private readonly viewport = new THREE.Vector4();
  private readonly scissor = new THREE.Vector4();

  constructor(
    private readonly owner: (scene: THREE.Object3D) => number | null,
    private readonly blitScene: THREE.Scene,
  ) {}

  private paint(pixels: Int32Array, x: number, y: number, w: number, h: number, value: number | ((i: number) => number)): void {
    for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++)
      for (let i = Math.max(0, x); i < Math.min(this.w, x + w); i++) pixels[j * this.w + i] = typeof value === 'number' ? value : value(j * this.w + i);
  }

  seen(r: THREE.Vector4): number[] {
    const out = new Set<number>();
    for (let j = r.y; j < r.y + r.w; j++) for (let i = r.x; i < r.x + r.z; i++) out.add(this.canvas[j * this.w + i]!);
    return [...out].sort();
  }

  setDrawingBufferSize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.underlay = new Int32Array(w * h);
    this.canvas = new Int32Array(w * h);
  }
  getDrawingBufferSize(v: THREE.Vector2): THREE.Vector2 {
    return v.set(this.w, this.h);
  }
  setScissorTest(): void {}
  setClearColor(): void {}
  clear(): void {
    if (this.target === null) this.canvas.fill(0);
  }
  setViewport(x: number | THREE.Vector4, y = 0, w = 0, h = 0): void {
    if (typeof x === 'number') this.viewport.set(x, y, w, h);
    else this.viewport.copy(x);
  }
  getViewport(v: THREE.Vector4): THREE.Vector4 {
    return v.copy(this.viewport);
  }
  getCurrentViewport(v: THREE.Vector4): THREE.Vector4 {
    return v.copy(this.viewport);
  }
  setScissor(x: number | THREE.Vector4, y = 0, w = 0, h = 0): void {
    if (typeof x === 'number') this.scissor.set(x, y, w, h);
    else this.scissor.copy(x);
  }
  getScissor(v: THREE.Vector4): THREE.Vector4 {
    return v.copy(this.scissor);
  }
  initRenderTarget(): void {}
  compile(): void {}
  getContext(): { flush(): void } {
    return { flush: () => undefined };
  }
  setRenderTarget(t: THREE.WebGLRenderTarget | null): void {
    this.target = t;
  }
  render(scene: THREE.Object3D): void {
    const v = this.viewport;
    if (scene === this.blitScene) return this.paint(this.canvas, v.x, v.y, v.z, v.w, (i) => this.underlay[i]!);
    const id = this.owner(scene);
    if (id === null) return;
    if (this.target === null) this.paint(this.canvas, v.x, v.y, v.z, v.w, id);
    else if (this.target.samples > 0) this.drawn = id;
    else this.paint(this.underlay, this.target.viewport.x, this.target.viewport.y, this.target.viewport.z, this.target.viewport.w, id);
  }
  copyTextureToTexture(_s: THREE.Texture, _t: THREE.Texture, region: THREE.Box2, corner: THREE.Vector2): void {
    this.paint(this.underlay, corner.x, corner.y, region.max.x - region.min.x, region.max.y - region.min.y, this.drawn);
  }
}

function pixelStage(layout: Layout) {
  const scene = baseScene({ version: '0.4' });
  scene.panels.main!.layers = [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', reveal: 'none' }];
  const data = new MemoryStore()
    .add('off', [0, 2], 'uint32')
    .add('pos', [
      [0, 0],
      [10, 1],
    ])
    .add('time', [0, 1]);
  return stageOf(scene, data, layout);
}

function stageOf(scene: Scene, data: MemoryStore, layout: Layout, shown: State['panels'] = { p1: { panel: 'main' }, p2: { panel: 'main' } }) {
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const blit = { scene: new THREE.Scene(), camera: new THREE.Camera(), material: { uniforms: { uUnderlay: { value: null } } } };
  const panels = new Map<string, any>();
  const gl = new PixelGl((s) => {
    for (const [pid, p] of panels) if (p.staticScene === s) return Number(pid.slice(1));
    return null;
  }, blit.scene);
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), {
    gl,
    ctx,
    panels,
    blit,
    lastState: null,
    undrawn: [],
    retired: [],
    size: { w: 0, h: 0, ratio: 0 },
    background: new THREE.Color(),
    cacheStatic: true,
    coarseDrags: false,
    refineTimer: null,
    underlay: null,
    scratch: null,
    viewport: new THREE.Vector4(),
    cssViewport: new THREE.Vector4(),
    cssScissor: new THREE.Vector4(),
    buffer: new THREE.Vector2(),
    region: new THREE.Box2(),
    corner: new THREE.Vector2(),
    onChange: () => undefined,
  });
  const state: State = { clock: { channel: 'time' }, panels: shown, layout };
  const at = (s: number, inputs?: State['inputs']) => stage.renderAt(inputs === undefined ? state : { ...state, inputs }, s / 8, 100, 40, 1);
  const shows = (pid: string): number[] => gl.seen(panels.get(pid).underlay);
  return { at, shows, panels };
}

describe('the underlay shared by the panels', () => {
  const split = (keys: readonly (readonly [number, number])[]): Layout => ({
    kind: 'split',
    dir: 'row',
    ratio: 0.5,
    keyframes: keys.map((k) => [...k]) as Keyframes,
    a: { kind: 'panel', id: 'p1' },
    b: { kind: 'panel', id: 'p2' },
  });

  it('tells regions that share a pixel from those that touch or were never set', () => {
    const r = (x: number, y: number, w: number, h: number) => new THREE.Vector4(x, y, w, h);
    expect(overlaps(r(0, 0, 10, 10), r(9, 9, 5, 5))).toBe(true);
    expect(overlaps(r(0, 0, 100, 40), r(62, 0, 38, 40))).toBe(true);
    expect(overlaps(r(0, 0, 10, 10), r(10, 0, 5, 5))).toBe(false);
    expect(overlaps(r(0, 0, 10, 10), r(0, 10, 5, 5))).toBe(false);
    expect(overlaps(r(-1, -1, -1, -1), r(0, 0, 100, 40))).toBe(false);
  });

  for (const [name, keys, cover] of [
    [
      'the first panel',
      [
        [0, 1],
        [2, 1],
        [4, 0.6],
      ],
      'p1',
    ],
    [
      'the second panel',
      [
        [0, 0],
        [2, 0],
        [4, 0.4],
      ],
      'p2',
    ],
  ] as const) {
    it(`paints a panel's own static layers after ${name} covered its region, across a seek (section 2.11)`, () => {
      const { at, shows } = pixelStage(split(keys));
      at(6);
      expect([shows('p1'), shows('p2')]).toEqual([[1], [2]]);
      at(0);
      expect(shows(cover)).toEqual([Number(cover.slice(1))]);
      at(7);
      expect([shows('p1'), shows('p2')]).toEqual([[1], [2]]);
    });
  }

  it('does not paint the static layers of a panel again when nothing covered its region', () => {
    const { at, panels } = pixelStage(split([[0, 0.6]]));
    at(1);
    const rebuilt = [...panels.values()].map((p) => p.rebuiltAt);
    at(2);
    expect([...panels.values()].map((p) => p.rebuiltAt)).toEqual(rebuilt);
  });
});

describe('the arrays that the panels of one frame share', () => {
  const row: Layout = { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } };
  const angles = [1.234, 2.345, 3.456];

  function turningStage(change: (scene: Scene) => void = () => undefined) {
    const scene = baseScene({ version: '0.4' });
    scene.frames.b = { parent: 'a', rotation: { axis: 'z', angle: { channel: 'time' } } };
    scene.frames.c = { parent: 'a', origin: [1, 0, 0], rotation: { axis: 'z', angle: { channel: 'time' } } };
    scene.panels.main!.frame = 'b';
    scene.panels.other = { ...scene.panels.main!, frame: 'c' };
    change(scene);
    const data = new MemoryStore()
      .add('off', [0, 3], 'uint32')
      .add('pos', [
        [0, 0],
        [10, 1],
        [4, 7],
      ])
      .add('time', angles);
    return stageOf(scene, data, row, { p1: { panel: 'main' }, p2: { panel: 'other' } });
  }

  it('computes the cosine of a rotation once per sample for two panels with the same trajectories', () => {
    const { at } = turningStage();
    const cos = vi.spyOn(Math, 'cos');
    at(0);
    const computed = cos.mock.calls.map(([angle]) => angle).filter((angle) => angles.includes(angle));
    cos.mockRestore();
    expect(computed.sort()).toEqual(angles);
  });

  it('keeps one copy of the arrays of the member shown for all of its revolutions', () => {
    const { at, panels } = turningStage((scene) => {
      scene.clock.revolutions = 3;
      scene.trajectory_sets.s!.periodic = true;
      scene.panels.main!.layers = [{ kind: 'trajectories', sets: { set: 's' }, members: { index: 0 }, width: 3, reveal: 'none' }];
    });
    at(0);
    const kept = new Set<ArrayLike<number>>();
    const quads: THREE.Mesh[] = [...panels.get('p1').draws.get(0).passes.values()].map((pass) => pass.obj);
    expect(quads.length).toBe(3);
    for (const { geometry } of quads)
      for (const a of [geometry.index!, ...Object.values(geometry.attributes)])
        kept.add(a instanceof THREE.InterleavedBufferAttribute ? a.data.array : a.array);
    const contents = [...kept].map((a) => Array.from(a).join());
    expect(contents.filter((c, i) => contents.indexOf(c) !== i)).toEqual([]);
  });

  it('sorts each line by the center that three.js gives its vertices', () => {
    const { at, panels } = turningStage();
    at(0);
    const lines: THREE.LineSegments[] = [];
    for (const p of panels.values())
      for (const s of [p.scene, p.staticScene]) s.traverse((o: THREE.Object3D) => o instanceof THREE.LineSegments && lines.push(o));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const { geometry } of lines) {
      const own = geometry.boundingSphere!.center.toArray();
      geometry.computeBoundingSphere();
      expect(own).toEqual(geometry.boundingSphere!.center.toArray());
    }
  });
});

describe('a points layer that the clock does not change', () => {
  afterEach(() => vi.unstubAllGlobals());

  function rowStage(layer: Partial<PointsLayer> = {}) {
    const context = new Proxy({}, { get: () => () => undefined, set: () => true });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const scene = baseScene({ version: '0.4', inputs: { k: { kind: 'parameter', parameter: '@index', default: 0 } } });
    scene.trajectory_sets.s!.trajectories = 2;
    scene.trajectory_sets.s!.parameters = { e: { array: 'e' } };
    scene.panels.main!.layers = [{ kind: 'points', sets: { set: 's' }, members: { input: 'k' }, ...layer }];
    const data = new MemoryStore()
      .add('off', [0, 2, 4], 'uint32')
      .add('pos', [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ])
      .add('time', [0, 1, 0, 1])
      .add('e', [0, 1]);
    const { at, panels } = stageOf(scene, data, { kind: 'panel', id: 'p1' });
    const sprites = () => panels.get('p1').draws.get(0).sprites;
    const drawn = (): number[] => Array.from(sprites().position.array.subarray(0, 3 * sprites().points.geometry.drawRange.count));
    const colors = (): number[] =>
      Array.from({ length: sprites().points.geometry.drawRange.count as number }, (_, i) =>
        ['getX', 'getY', 'getZ'].map((c) => sprites().color[c](i) as number),
      )
        .flat()
        .map((c) => Math.round(100 * c) / 100);
    const tinted = (): boolean => sprites().points.material.vertexColors;
    const marker = (): { color?: string } => sprites().marker;
    const fills = (): number => sprites().position.version;
    return { at, drawn, colors, tinted, marker, fills };
  }

  it('paints the member that a parameter input selects again when the input moves', () => {
    const { at, drawn } = rowStage();
    at(0, { k: 0 });
    expect(drawn()).toEqual([0, 0, 0, 1, 0, 0]);
    at(0, { k: 1 });
    expect(drawn()).toEqual([0, 1, 0, 1, 1, 0]);
  });

  it('is filled once while the input selects the same member, across frames and values of the input', () => {
    const { at, fills } = rowStage();
    at(0, { k: 0 });
    const once = fills();
    at(4, { k: 0 });
    at(4, { k: 0.2 });
    expect(fills()).toBe(once);
    at(4, { k: 1 });
    expect(fills()).toBe(once + 1);
  });

  it('takes the color of each sample from a colormap over a channel, for the member that the input selects', () => {
    const { at, colors, tinted } = rowStage({ marker: { color: { colormap: 'blues', channel: 'time', range: [0, 1] } } });
    at(0, { k: 1 });
    expect(tinted()).toBe(true);
    expect(colors()).toEqual([0.19, 0.42, 0.71, 0.85, 0.93, 0.98]);
  });

  it('takes the color of each member from a colormap over a parameter, read in reverse with a truncation from 1 to 0', () => {
    const { at, colors } = rowStage({ marker: { color: { colormap: 'blues', parameter: 'e', truncate: [1, 0] } } });
    at(0, { k: 0 });
    expect(colors()).toEqual([0.85, 0.93, 0.98, 0.85, 0.93, 0.98]);
    at(0, { k: 1 });
    expect(colors()).toEqual([0.19, 0.42, 0.71, 0.19, 0.42, 0.71]);
  });

  it('takes the color of each sample by thresholds of a channel', () => {
    const { at, colors } = rowStage({ marker: { color: { channel: 'time', thresholds: [0.5], colors: ['#ff0000', '#0000ff'] } } });
    at(0, { k: 0 });
    expect(colors()).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it('colors only the samples that a reveal by growth displays', () => {
    const { at, drawn, colors } = rowStage({ reveal: 'grow', marker: { color: { channel: 'time', thresholds: [0.5], colors: ['#ff0000', '#0000ff'] } } });
    at(0, { k: 0 });
    expect(drawn()).toEqual([0, 0, 0]);
    expect(colors()).toEqual([1, 0, 0]);
    at(8, { k: 0 });
    expect(colors()).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it('is filled once while it is colored by a channel and the input selects the same member', () => {
    const { at, fills } = rowStage({ marker: { color: { colormap: 'magma', channel: 'time' } } });
    at(0, { k: 0 });
    const once = fills();
    at(4, { k: 0 });
    expect(fills()).toBe(once);
  });

  it('paints a fixed color into the texture of its marker, without a color per point', () => {
    const { at, tinted } = rowStage({ marker: { color: '#ff0000' } });
    at(0, { k: 0 });
    expect(tinted()).toBe(false);
  });

  it('displays a marker without a color in the foreground of the theme', () => {
    const { at, marker, tinted } = rowStage();
    at(0, { k: 0 });
    expect(tinted()).toBe(false);
    expect(marker().color).toBe('#d8d8d8');
  });
});
