import { describe, expect, it } from 'vitest';
import { cameraView, cameraWindow, keyframesValue, type CameraKeyframe, type CameraKeyframe3d, type FollowTarget } from '../src/evaluate/timeline';
import { SetData } from '../src/evaluate/sets';
import { isLayoutNode, panelIds, removePanel, setRatio, splitAt, type LayoutInset, type LayoutNode } from '../src/runtime/layout';
import { Sheet, sheetGeometry } from '../src/runtime/sheet';
import { insetRect, tile } from '../src/runtime/tiles';
import { loadCorpus } from './corpus';

const view = { azimuth: 0, elevation: 90 };
const target = (of: FollowTarget): [number, number, number] => ('body' in of && of.body === 'a' ? [1, 0, 0] : [0, 10, 0]);

describe('a 3d camera that follows a target (rule `camera-keyframes-3d`)', () => {
  const keys = [
    { at: 0, width: 1, follow: { body: 'a' }, height: 0.5, ...view },
    { at: 2, width: 4, follow: { body: 'a' }, center: [0, 0, 1], ease: 'through', stretch: 0, ...view },
    { at: 4, width: 4, follow: { body: 'b' }, ease: 'linear', portrait: { width: 9, center: [0, 1, 0] }, ...view },
  ] as unknown as CameraKeyframe3d[];

  it('is centered on the place of the target, moved by the center of the keyframe', () => {
    expect(cameraView(keys, 0, target)).toMatchObject({ center: [1, 0, 0], width: 1, height: 0.5, stretch: 1 });
    expect(cameraView(keys, 2, target)).toMatchObject({ center: [1, 0, 1], width: 4, stretch: 0 });
    expect(cameraView(keys, 3, target).center).toEqual([0.5, 5, 0.5]);
  });

  it('takes the values of the portrait only on a panel higher than wide', () => {
    expect(cameraView(keys, 4, target, true)).toMatchObject({ center: [0, 11, 0], width: expect.closeTo(9, 12) });
    expect(cameraView(keys, 4, target, false)).toMatchObject({ center: [0, 10, 0], width: 4 });
  });

  it('moves the center by as much as the width has changed, so that a target far away does not cross the panel at once', () => {
    const zoom = [
      { at: 0, width: 1, follow: { body: 'a' }, ...view },
      { at: 2, width: 100, center: [1, 0, 0], ease: 'linear', ...view },
      { at: 4, width: 100, center: [100, 0, 0], ease: 'linear', ...view },
    ] as unknown as CameraKeyframe3d[];
    const half = cameraView([{ ...zoom[0]!, center: [99, 0, 0] } as CameraKeyframe3d, zoom[1]!], 1, target);
    expect(half.width).toBeCloseTo(10, 12);
    expect(half.center[0]).toBeCloseTo(100 - (99 * 9) / 99, 12);
    expect(cameraView(zoom, 3, target).center[0]).toBeCloseTo(50.5, 12);
  });
});

describe('the ease through (rule `keyframes`)', () => {
  const at = (keyframes: unknown, s: number) => keyframesValue(keyframes as never, s);
  const slope = (keyframes: unknown, s: number) => (at(keyframes, s + 1e-5) - at(keyframes, s)) / 1e-5;

  it('goes through each keyframe with one slope on both sides, and does not pass a value that it is given', () => {
    const keys = [
      [0, 0],
      [1, 1, 'through'],
      [3, 2, 'through'],
      [4, 2, 'through'],
      [5, 0, 'through'],
    ];
    for (const [s, v] of keys) expect(at(keys, s as number)).toBe(v);
    expect(slope(keys, 1)).toBeCloseTo(slope(keys, 1 - 1e-5), 3);
    expect(slope(keys, 1)).toBeGreaterThan(0.3);
    const values = Array.from({ length: 501 }, (_, i) => at(keys, i / 100));
    expect(Math.max(...values)).toBe(2);
    expect(Math.min(...values)).toBe(0);
    expect(values.slice(300, 401).every((v) => v === 2)).toBe(true);
  });

  it('starts and ends at rest beside a keyframe with another ease', () => {
    const keys = [
      [0, 0],
      [1, 1, 'through'],
      [2, 2, 'linear'],
    ];
    expect(slope(keys, 0)).toBeCloseTo(0, 3);
    expect(slope(keys, 1 - 1e-5)).toBeCloseTo(0, 3);
  });
});

describe('the center of a camera whose keyframes have the ease through', () => {
  const step = 1e-4;
  const ease = 'through';
  const places = [0, 1, 3, 4];
  const speeds = (center: (s: number) => number, at: number) => [(center(at) - center(at - step)) / step, (center(at + step) - center(at)) / step] as const;

  it('goes through a fixed center with one speed on both sides, in 3d and in 2d', () => {
    const keys3d = places.map((x, i) => ({ at: i, width: 2 ** i, center: [x, -2 * x, 0], ease, ...view })) as unknown as CameraKeyframe3d[];
    const keys2d = places.map((x, i) => ({ at: i, width: 2 ** i, center: [x, -2 * x], ease })) as unknown as CameraKeyframe[];
    for (const center of [
      (s: number) => cameraView(keys3d, s, target).center,
      (s: number) => cameraWindow(keys2d, s, (i) => keys2d[i]!.center as [number, number])!.center,
    ]) {
      for (const at of [1, 2]) {
        const [before, after] = speeds((s) => center(s)[0]!, at);
        expect(before).toBeGreaterThan(0.9);
        expect(after / before).toBeCloseTo(1, 2);
        expect(center(at)[0]).toBeCloseTo(places[at]!, 12);
        expect(center(at)[1]).toBeCloseTo(-2 * places[at]!, 12);
      }
    }
  });

  it('keeps its speed where the camera is changed from a target that moves to a fixed center', () => {
    const keys = [
      { at: 0, width: 1, follow: { body: 'a' }, ease, ...view },
      { at: 1, width: 1.5, follow: { body: 'a' }, ease, ...view },
      { at: 2, width: 3, center: [4, 0, 0], ease, ...view },
      { at: 3, width: 4, center: [6, 0, 0], ease, ...view },
    ] as unknown as CameraKeyframe3d[];
    const moving = (s: number) => cameraView(keys, s, () => [s, 0, 0]).center[0];
    for (const at of [1, 2]) {
      const [before, after] = speeds(moving, at);
      expect(before).toBeGreaterThan(0.9);
      expect(after / before).toBeCloseTo(1, 2);
    }
  });
});

describe('an inset (rule `inset`)', () => {
  const leaf = (id: string) => ({ kind: 'panel', id }) as const;
  const inset: LayoutInset = { kind: 'inset', a: leaf('main'), b: leaf('close'), at: [0.15, 0.5], size: 0.4, portrait: { at: [0.9, 0.9], size: 0.3 } };

  it('is a square whose place and size are fractions of the area, and it stays inside the area', () => {
    expect(insetRect(inset as never, { x: 10, y: 20, w: 1000, h: 500 })).toEqual({ x: 60, y: 170, w: 200, h: 200 });
    expect(insetRect(inset as never, { x: 0, y: 0, w: 400, h: 800 })).toEqual({ x: 280, y: 660, w: 120, h: 120 });
    expect(insetRect({ ...inset, at: [0, 1] } as never, { x: 0, y: 0, w: 1000, h: 500 })).toEqual({ x: 0, y: 300, w: 200, h: 200 });
  });

  it('does not take room from the panel below it', () => {
    const area = { x: 0, y: 0, w: 1000, h: 500 };
    const tiles = tile(inset as never, area, 6);
    expect(tiles.panels.get('main')).toEqual(area);
    expect([...tiles.floating]).toEqual(['close']);
    expect(tiles.gutters).toEqual([]);
  });

  it('is kept when the panel below it is split, and is removed with either of its panels', () => {
    expect(isLayoutNode(inset)).toBe(true);
    expect(isLayoutNode({ ...inset, b: { kind: 'split', dir: 'row', ratio: 0.5, a: leaf('x'), b: leaf('y') } })).toBe(false);
    const wider = splitAt(inset, 'main', 'new', 'right') as LayoutInset;
    expect(wider.kind).toBe('inset');
    expect(panelIds(wider).sort()).toEqual(['close', 'main', 'new']);
    expect((setRatio(wider, wider.a, 0.3) as LayoutInset).a).toMatchObject({ kind: 'split', ratio: 0.3 });
    expect(removePanel(inset, 'close')).toEqual(leaf('main'));
    expect(removePanel(inset, 'main')).toEqual(leaf('close'));
    expect(removePanel(wider, 'new') as LayoutNode).toMatchObject({ kind: 'inset', a: leaf('main') });
  });
});

describe('a sheet (rule `sheet`)', () => {
  const { scene, data } = loadCorpus('follow-camera');
  const set = new SetData('tube', scene.trajectory_sets.tube!, data);
  const positions = data.array(scene.trajectory_sets.tube!.positions).data as Float64Array;

  it('joins each member to the next one and the last to the first', () => {
    const g = sheetGeometry(set, positions, null);
    expect(g.getAttribute('position').count).toBe(15);
    expect(g.getIndex()!.count).toBe(3 * 4 * 6);
    const joined = new Set<string>();
    const index = g.getIndex()!.array;
    for (let i = 0; i < index.length; i += 6) joined.add(`${Math.floor(index[i]! / 5)}-${Math.floor(index[i + 1]! / 5)}`);
    expect([...joined]).toEqual(['0-1', '1-2', '2-0']);
  });

  it('has normals across the tube whose length is the spacing of the members over its mean, and carries the shade', () => {
    const shade = data.array('tube/channels/shade').data as Float64Array;
    const g = sheetGeometry(set, positions, shade);
    const normal = g.getAttribute('normal');
    const at = g.getAttribute('position');
    for (let i = 0; i < normal.count; i++) {
      expect(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))).toBeCloseTo(0.5, 6);
      expect(normal.getX(i)).toBeCloseTo(0, 6);
      expect(Math.abs(normal.getY(i) * at.getY(i) + normal.getZ(i) * at.getZ(i))).toBeCloseTo(0.5, 6);
    }
    expect([...g.getAttribute('shade').array]).toEqual([...shade].map(Math.fround));
  });

  it('is displayed with the opacity of its surface and of its rim, which are set apart', () => {
    const sheet = new Sheet(sheetGeometry(set, positions, null), [0, 0.5, 1], { value: 0.25 });
    const { uniforms } = sheet.mesh.material;
    expect([uniforms.uOpacity!.value, uniforms.uRim!.value, uniforms.uFade!.value]).toEqual([0, 0, 0.25]);
    sheet.setOpacity(0.1, 0.8);
    expect([uniforms.uOpacity!.value, uniforms.uRim!.value]).toEqual([0.1, 0.8]);
    sheet.dispose();
  });
});
