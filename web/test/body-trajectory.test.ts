import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { progress, TrajectoryClock } from '../src/evaluate/clock';
import { evaluate } from '../src/evaluate/index';
import { bodyLayer, TRACK_TRAIL_POINTS, type LayerEnv } from '../src/evaluate/layers';
import type { BodyLayerResult, Vec3 } from '../src/evaluate/types';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { BodyDraw, Shared, type DrawContext } from '../src/runtime/renderer';
import type { BodyLayer, Scene, State } from '../src/scene';
import { loadCorpus } from './corpus';

const corpus = loadCorpus('body-trajectory');

function envAt(scene: Scene, geo: GeometryCache, state: State, panel: string, display: string, i: number): LayerEnv {
  const scope = { scene, state, panel: { panel } };
  return { scope, frames: geo.frames, clock: scene.clock, channel: state.clock.channel, q: progress(scene.clock.frame_count, i), display };
}

describe('the segment of a body with a trajectory (body-trajectory)', () => {
  it('is found from any earlier segment as the binary search finds it', () => {
    const geo = new GeometryCache(corpus.scene, corpus.data);
    const clock = new TrajectoryClock(geo.sets.get('moons'), 0, 't');
    const reads = [-1, 0, 1, 0.5, 0.0625, 0.0624, 0.0626, 0.9999, 1e-17, -0, Infinity, -Infinity, NaN];
    let seed = 7;
    for (let n = 0; n < 500; n++) reads.push((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.1);
    for (const u of reads) for (let hint = 0; hint < clock.m - 1; hint++) expect(clock.segment(u, hint), `u ${u} from segment ${hint}`).toBe(clock.locate(u).k);
  });

  it('shares one clock among the bodies on one trajectory, whose answers are those of a body alone', () => {
    const geo = new GeometryCache(corpus.scene, corpus.data);
    const tracks = ['moon', 'l1', 'l4'].map((b) => geo.frames.track(b, 't')!);
    expect(tracks[1]!.clock).toBe(tracks[0]!.clock);
    expect(tracks[2]!.clock).toBe(tracks[0]!.clock);
    expect(geo.frames.track('planet', 't')!.clock).not.toBe(tracks[0]!.clock);
    for (const [j, u] of [0.9, 0.1, 0.5, 0.95, 0.02, 0.6].entries()) {
      const track = tracks[j % 3]!;
      const alone = new GeometryCache(corpus.scene, corpus.data).frames;
      expect(geo.frames.trackPosition(track, 'ecl', u), `${track.body} at ${u}`).toEqual(alone.trackPosition(alone.track(track.body, 't')!, 'ecl', u));
    }
  });

  it('is at the origin of a frame about itself, with its trail', () => {
    const scene = structuredClone(corpus.scene);
    scene.frames.moon_c = { parent: 'planet_c', origin: { body: 'moon' } };
    const geo = new GeometryCache(scene, corpus.data);
    const layer: BodyLayer = { kind: 'body', body: 'moon', trail: { fraction: 0.125 } };
    for (const i of [1, 5, 16]) {
      const r = bodyLayer(envAt(scene, geo, scene.initial, 'planet', 'moon_c', i), layer, null);
      for (const p of [r.position!, ...r.trail!]) for (const x of p) expect(Math.abs(x)).toBeLessThan(1e-15);
    }
  });
});

function drawnTrail(draw: BodyDraw): number[][] {
  const { geometry } = draw.group.children[0] as THREE.Line;
  const drawn = (geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  expect(geometry.drawRange.start).toBe(0);
  return Array.from({ length: geometry.drawRange.count }, (_, i) => Array.from(drawn.subarray(3 * i, 3 * i + 3)));
}

describe('a body with a trajectory is displayed as the evaluator body (body-layer)', () => {
  it('displays the point of the evaluator and a trail with its ends on its curve, and hides both while the body is hidden', () => {
    const scene = structuredClone(corpus.scene);
    scene.panels.ecl!.layers = scene.panels.ecl!.layers.map((l) => ({ ...l, trail: { fraction: 0.25 } }) as BodyLayer);
    const geo = new GeometryCache(scene, corpus.data);
    const ctx = { scene, geometry: geo, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
    const layers = scene.panels.ecl!.layers as BodyLayer[];
    const draws = layers.map((l, j) => new BodyDraw(ctx, l, `body ${j}`));
    const seen = { hidden: 0, shown: 0 };
    for (const i of [1, 9, 12, 16, 24, 28, 20, 4]) {
      const want = evaluate(scene, corpus.data, scene.initial, i).panels.a!.layers as BodyLayerResult[];
      layers.forEach((layer, j) => {
        const draw = draws[j]!;
        draw.update(envAt(scene, geo, scene.initial, 'ecl', 'ecl', i), layer, null);
        const [trail, point] = draw.group.children as [THREE.Line, THREE.Points];
        const w = want[j]!;
        expect(point.visible, `${layer.body} at frame ${i}`).toBe(w.position !== null);
        expect(trail.visible, `${layer.body} at frame ${i}`).toBe(w.position !== null);
        if (w.position === null) {
          expect(draw.at).toBeNull();
          seen.hidden++;
          return;
        }
        seen.shown++;
        const at = point.geometry.getAttribute('position') as THREE.BufferAttribute;
        expect([at.getX(0), at.getY(0), at.getZ(0)]).toEqual(Array.from(Float32Array.from(w.position)));
        expect(draw.at!.toArray()).toEqual(w.position);
        const drawn = drawnTrail(draw);
        expect(drawn.length).toBeGreaterThanOrEqual(w.trail!.length);
        expect([drawn[0], drawn.at(-1)]).toEqual([w.trail![0], w.trail!.at(-1)].map((q) => Array.from(Float32Array.from(q!))));
      });
    }
    expect(seen.hidden).toBeGreaterThan(0);
    expect(seen.shown).toBeGreaterThan(0);
    for (const d of draws) d.dispose();
  });

  it.each([
    { range: [0, 1], fraction: 0.25 },
    { range: [0, 1], fraction: 1 },
    { range: [0, 1], fraction: 1e-15 },
    { range: [0.3, 0.33], fraction: 1 },
    { range: [0.3, 0.33], fraction: 0.25 },
    { range: [0, 0.1], fraction: 0.4 },
  ])(
    'draws a trail through points in order that are as close as the points of the evaluator, with $fraction of the trajectory and the clock over $range',
    ({ range, fraction }) => {
      const scene = structuredClone(corpus.scene);
      const layer: BodyLayer = { kind: 'body', body: 'moon', trail: { fraction } };
      scene.panels.ecl!.layers = [layer];
      scene.clock = { ...scene.clock, range: range as [number, number] };
      const geo = new GeometryCache(scene, corpus.data);
      const ctx = { scene, geometry: geo, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
      const kept = new BodyDraw(ctx, layer, 'kept');
      const read = vi.spyOn(geo.frames, 'trackPosition');
      let compared = 0;
      for (const q of [0, 0.01, 0.02, 0.3, 0.5, 0.51, 1, 0.75, 0.02]) {
        const env = { ...envAt(scene, geo, scene.initial, 'ecl', 'ecl', 1), q };
        const want = (bodyLayer(env, layer, null) as BodyLayerResult).trail!;
        kept.update(env, layer, null);
        const alone = new BodyDraw(ctx, layer, 'alone');
        read.mockClear();
        alone.update(env, layer, null);
        const readings = [...new Set(read.mock.calls.map((c) => c[2]))].sort((a, b) => a - b);
        const drawn = drawnTrail(alone);
        expect(drawnTrail(kept), `kept, at ${q}`).toEqual(drawn);
        expect([drawn[0], drawn.at(-1)]).toEqual([want[0], want.at(-1)].map((p) => Array.from(Float32Array.from(p!))));
        alone.dispose();
        if (readings.length < TRACK_TRAIL_POINTS) continue;
        compared++;
        expect(drawn).toEqual(readings.map((u) => Array.from(Float32Array.from(geo.frames.trackPosition(geo.frames.track('moon', 't')!, 'ecl', u)))));
        const longest = (readings.at(-1)! - readings[0]!) / (TRACK_TRAIL_POINTS - 1);
        for (let i = 1; i < readings.length; i++) expect(readings[i]! - readings[i - 1]!).toBeLessThanOrEqual(longest * (1 + 1e-6) + 1e-16);
      }
      if (fraction > 1e-9) expect(compared).toBe(8);
      read.mockRestore();
      kept.dispose();
    },
  );

  it('evaluates only the ends and the new points of a trail while the clock runs, and every point again with trail_origins clock', () => {
    const geo = new GeometryCache(corpus.scene, corpus.data);
    const ctx = {
      scene: corpus.scene,
      geometry: geo,
      shared: new Shared(),
      theme: sceneTheme(corpus.scene),
      disc: new THREE.Texture(),
    } as unknown as DrawContext;
    const evaluated = (layer: BodyLayer): number[] => {
      const draw = new BodyDraw(ctx, layer, 'body');
      const calls = vi.spyOn(geo.frames, 'trackPosition');
      const counts = [0.5, 0.5005, 0.501, 0.6].map((q) => {
        calls.mockClear();
        draw.update({ ...envAt(corpus.scene, geo, corpus.scene.initial, 'ecl', 'ecl', 1), q }, layer, null);
        return calls.mock.calls.length;
      });
      calls.mockRestore();
      draw.dispose();
      return counts;
    };
    const layer: BodyLayer = { kind: 'body', body: 'moon', trail: { fraction: 0.25 } };
    const [first, second, third, jump] = evaluated(layer);
    expect(first).toBeGreaterThan(30);
    expect(Math.max(second!, third!)).toBeLessThanOrEqual(4);
    expect(jump!).toBeGreaterThan(4);
    expect(Math.min(...evaluated({ ...layer, trail_origins: 'clock' }))).toBeGreaterThanOrEqual(TRACK_TRAIL_POINTS);
  });
});
