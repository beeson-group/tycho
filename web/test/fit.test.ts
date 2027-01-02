import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TychoError } from '../src/errors';
import { progress } from '../src/evaluate/clock';
import { evaluate } from '../src/evaluate/index';
import type { LayerEnv } from '../src/evaluate/layers';
import type { TrajectoriesLayerResult } from '../src/evaluate/types';
import { members, sparse } from '../src/evaluate/resolve';
import type { SetData } from '../src/evaluate/sets';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache, pairReadings, pairs, readingPairs, slicePairs } from '../src/runtime/geometry';
import {
  cameraMoved,
  contentKey,
  fitBox,
  kernelOpacity,
  orthoFit,
  planeLabels,
  planeView,
  planPanel,
  Shared,
  PanelAreaRenderer,
  TrajectoryDraw,
  type TrajectoryPlan,
} from '../src/runtime/renderer';
import { withInput } from '../src/runtime/state';
import type { Camera, Layer, Scene, State, TrajectoriesLayer } from '../src/scene';
import { loadCorpus } from './corpus';
import { baseScene, MemoryStore } from './helpers';

const broucke = () => {
  const c = loadCorpus('broucke-mini');
  return { ...c, geometry: new GeometryCache(c.scene, c.data) };
};

describe('when a panel refits', () => {
  it("on a new display frame, reference trajectory's trajectory set, or trajectories layer's trajectory set, and not on a new member", () => {
    const c = broucke();
    const key = (st: State) => contentKey(planPanel(c.scene, c.geometry, st, 'p1'));
    const st = c.scene.initial;
    const base = key(st);
    const other = c.geometry.sets.get('family-7-periapsis').parameter('eccentricity')[2]!;
    expect(key(withInput(c.scene, st, 'e', other))).toBe(base);
    expect(key(withInput(c.scene, st, 'family', '8'))).not.toBe(base);
    expect(key(withInput(c.scene, st, 'branch', 'apoapsis'))).not.toBe(base);
    expect(key(withInput(c.scene, st, 'frame', 'rotating', 'p1'))).not.toBe(base);
  });
});

describe('fitBox', () => {
  it('contains every sample of every member of every trajectories layer, and is not larger', () => {
    const c = broucke();
    for (const frame of ['rotating-pulsating', 'rotating', 'barycentric-inertial', 'inertial-m1', 'inertial-m2']) {
      const st = withInput(c.scene, withInput(c.scene, c.scene.initial, 'family', '8'), 'frame', frame, 'p1');
      const plan = planPanel(c.scene, c.geometry, st, 'p1');
      const box = fitBox(plan, c.geometry)!;
      const p = c.geometry.geometry('family-8-periapsis', frame).positions;
      const want = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3)
        for (let k = 0; k < 3; k++) ((want[k] = Math.min(want[k]!, p[i + k]!)), (want[k + 3] = Math.max(want[k + 3]!, p[i + k]!)));
      expect(box).toEqual(want);
    }
  });
  it('leaves out a trajectories layer with fit false, and is null when every trajectories layer has fit false', () => {
    const c = broucke();
    const view = c.scene.panels.main!;
    const box = () => fitBox(planPanel(c.scene, c.geometry, c.scene.initial, 'p1'), c.geometry);
    const alone = box();
    const whole: TrajectoriesLayer = { kind: 'trajectories', sets: { set: 'family-8-periapsis' }, members: 'all' };
    view.layers = [...view.layers, whole];
    expect(box()).not.toEqual(alone);
    view.layers = [...view.layers.slice(0, -1), { ...whole, fit: false }];
    expect(box()).toEqual(alone);
    view.layers = view.layers.map((l) => (l.kind === 'trajectories' ? { ...l, fit: false } : l));
    expect(box()).toBeNull();
  });
  it('is null when the trajectories layers do not display anything', () => {
    const c = broucke();
    c.scene.panels.main!.layers = c.scene.panels.main!.layers.filter((l) => l.kind !== 'trajectories');
    expect(fitBox(planPanel(c.scene, c.geometry, c.scene.initial, 'p1'), c.geometry)).toBeNull();
  });
});

describe('orthoFit', () => {
  const box = new THREE.Box3(new THREE.Vector3(-1, 0, -3), new THREE.Vector3(3, 2, 4));
  it('keeps a world unit square and leaves a tenth of margin', () => {
    expect(orthoFit(box, { kind: '2d', plane: 'xy' }, 1).halfHeight).toBeCloseTo(2.2, 12);
    expect(orthoFit(box, { kind: '2d', plane: 'xy' }, 4).halfHeight).toBeCloseTo(1.1, 12);
    expect(orthoFit(box, { kind: '2d', plane: 'xz' }, 1).halfHeight).toBeCloseTo(3.85, 12);
    expect(orthoFit(box, { kind: '2d', plane: 'yz' }, 0.5).halfHeight).toBeCloseTo(3.85, 12);
    expect(orthoFit(box, { kind: '2d' }, 1).center.toArray()).toEqual([1, 1, 0.5]);
  });
  it('shows the whole box at any aspect', () => {
    for (const aspect of [0.3, 1, 2.7]) {
      const { halfHeight } = orthoFit(box, { kind: '2d', plane: 'xy' }, aspect);
      expect(halfHeight * aspect).toBeGreaterThanOrEqual(2);
      expect(halfHeight).toBeGreaterThanOrEqual(1);
    }
  });
  it('under a free aspect fits the two axes separately, and a flat axis at the scale of the equal fit', () => {
    const wide = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 0));
    const equal = orthoFit(wide, { kind: '2d', plane: 'xy' }, 1);
    expect([equal.halfWidth, equal.halfHeight]).toEqual([expect.closeTo(5.5, 12), expect.closeTo(5.5, 12)]);
    const free = orthoFit(wide, { kind: '2d', plane: 'xy', aspect: 'free' }, 1);
    expect([free.halfWidth, free.halfHeight]).toEqual([expect.closeTo(5.5, 12), expect.closeTo(0.55, 12)]);
    const line = new THREE.Box3(new THREE.Vector3(0, 2, 0), new THREE.Vector3(10, 2, 0));
    const flat = orthoFit(line, { kind: '2d', plane: 'xy', aspect: 'free' }, 2);
    expect([flat.halfWidth, flat.halfHeight]).toEqual([expect.closeTo(5.5, 12), expect.closeTo(2.75, 12)]);
  });
  it('under a free aspect keeps a tiny but real extent, e.g. a residual below 1e-12 against an iteration count', () => {
    const residual = new THREE.Box3(new THREE.Vector3(0, 1e-15, 0), new THREE.Vector3(10, 5e-13, 0));
    const fit = orthoFit(residual, { kind: '2d', plane: 'xy', aspect: 'free' }, 1);
    expect([fit.halfWidth, fit.halfHeight]).toEqual([expect.closeTo(5.5, 12), expect.closeTo(2.7445e-13, 16)]);
  });
});

function widePanel(camera: Camera, layers: Layer[] = []) {
  const scene = baseScene();
  scene.panels.main!.camera = camera;
  scene.panels.main!.layers.push(...layers);
  const data = new MemoryStore()
    .add('off', [0, 2], 'uint32')
    .add('pos', [
      [0, 0],
      [10, 1],
    ])
    .add('time', [0, 1]);
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null });
  const p = stage.panel('p1');
  p.rect = { x: 0, y: 0, w: 400, h: 400 };
  stage.replan(p, scene.initial);
  stage.fit(p);
  stage.follow(p);
  const ends = () => {
    p.camera.updateMatrixWorld();
    return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 0)].map((v) => v.project(p.camera));
  };
  return { stage, p, ends };
}

function boxPanel(camera: Camera, edit: (scene: Scene) => void = () => {}) {
  const scene = baseScene({ version: '0.3' });
  scene.panels.main!.camera = camera;
  scene.panels.main!.layers.push({ kind: 'axes' });
  edit(scene);
  const data = new MemoryStore()
    .add('off', [0, 2], 'uint32')
    .add('pos', [
      [0, 0, 0],
      [10, 1, 1],
    ])
    .add('time', [0, 1]);
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null });
  const p = stage.panel('p1');
  p.rect = { x: 0, y: 0, w: 400, h: 400 };
  stage.replan(p, scene.initial);
  stage.fit(p);
  return { stage, p };
}

describe('the fit of a 3d camera in perspective', () => {
  it('shows the bounding sphere of what the panel displays within its height and its width, whatever the shape of the panel', () => {
    const distance = (w: number, h: number) => {
      const { stage, p } = boxPanel({ kind: '3d' });
      p.rect = { x: 0, y: 0, w, h };
      stage.fit(p);
      const d = p.camera.position.distanceTo(p.target);
      const seen = Math.asin(p.box.getSize(new THREE.Vector3()).length() / 2 / d);
      const half = (p.camera.fov * Math.PI) / 360;
      expect(seen).toBeLessThan(half);
      expect(seen).toBeLessThan(Math.atan(Math.tan(half) * p.camera.aspect));
      return d;
    };
    distance(390, 782);
    expect(distance(844, 318)).toBeCloseTo(distance(400, 400), 9);
  });
});

describe("an 3d camera's stretch and turn (2.7)", () => {
  const near = (v: THREE.Vector3) => v.toArray().map((x) => expect.closeTo(x, 9));
  it('stretches what the panel displays, fits the stretched box, and displays every axis at one length after the stretch', () => {
    const { p } = boxPanel({ kind: '3d', stretch: [1, 1, 5] });
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
    expect(p.staticScene.scale.toArray()).toEqual([1, 1, 5]);
    expect(p.box.max.toArray()).toEqual([10, 1, 1]);
    expect(p.target.toArray()).toEqual([5, 0.5, 2.5]);
    const drawn = p.draws.get(1).tips.map((t: THREE.Vector3) =>
      t
        .clone()
        .multiply(new THREE.Vector3(1, 1, 5))
        .length(),
    );
    expect(drawn).toEqual([5, 5, 5]);
    const plain = boxPanel({ kind: '3d' }).p;
    expect(plain.scene.scale.toArray()).toEqual([1, 1, 1]);
    expect(plain.target.toArray()).toEqual([5, 0.5, 0.5]);
  });
  it('turns the camera about the up axis through its target by turn degrees times the progress, and back at the start of a loop', () => {
    const { stage, p } = boxPanel({ kind: '3d', auto_rotate: 90 });
    const offset = () => p.camera.position.clone().sub(p.target);
    const start = offset();
    stage.autoRotate(p, 0.5);
    expect(offset().toArray()).toEqual(near(start.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4)));
    stage.autoRotate(p, 0);
    expect(offset().toArray()).toEqual(near(start));
    const y = boxPanel({ kind: '3d', up: 'y', auto_rotate: -180 });
    const from = y.p.camera.position.clone().sub(y.p.target);
    y.stage.autoRotate(y.p, 0.25);
    expect(y.p.camera.position.clone().sub(y.p.target).toArray()).toEqual(near(from.applyAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 4)));
  });
  it('moves a 3d camera to the view of its keyframes, down the up axis at an elevation of 90, until the viewer moves it', () => {
    const keyframes: NonNullable<Extract<Camera, { kind: '3d' }>['keyframes']> = [
      { at: 0, center: [1, 2, 0], width: 4, azimuth: -90, elevation: 90 },
      { at: 10, center: [3, 2, 0], width: 16, azimuth: 0, elevation: 0, ease: 'linear' },
    ];
    for (const projection of ['orthographic', 'perspective'] as const) {
      const { stage, p } = boxPanel({ kind: '3d', projection, keyframes }, (scene) => {
        scene.clock = { ...scene.clock, seconds: 10 };
      });
      const axes = () => {
        p.camera.updateMatrixWorld();
        const e = p.camera.matrixWorld.elements;
        return { right: [e[0], e[1], e[2]], up: [e[4], e[5], e[6]], toward: [e[8], e[9], e[10]] };
      };
      stage.keyed3d(p, 0);
      expect(axes()).toEqual({ right: near(new THREE.Vector3(1, 0, 0)), up: near(new THREE.Vector3(0, 1, 0)), toward: near(new THREE.Vector3(0, 0, 1)) });
      expect(p.target.toArray()).toEqual(near(new THREE.Vector3(1, 2, 0)));
      stage.keyed3d(p, 0.5);
      expect(p.target.toArray()).toEqual(near(new THREE.Vector3(2, 2, 0)));
      const s = Math.SQRT1_2;
      expect(axes().toward).toEqual(near(new THREE.Vector3(s * s, -s * s, s)));
      if (p.camera instanceof THREE.OrthographicCamera) expect(p.camera.right - p.camera.left).toBeCloseTo(8, 9);
      else {
        const across = 2 * p.camera.position.distanceTo(p.target) * Math.tan((p.camera.fov * Math.PI) / 360) * p.camera.aspect;
        expect(across).toBeCloseTo(8, 9);
      }
      stage.keyed3d(p, 1);
      expect(axes()).toEqual({ right: near(new THREE.Vector3(0, 1, 0)), up: near(new THREE.Vector3(0, 0, 1)), toward: near(new THREE.Vector3(1, 0, 0)) });
      p.userMoved = true;
      const held = { position: p.camera.position.toArray(), target: p.target.toArray(), axes: axes() };
      stage.keyed3d(p, 0);
      expect({ position: p.camera.position.toArray(), target: p.target.toArray(), axes: axes() }).toEqual(held);
    }
  });
  it('adds the turn to where the viewer moved the camera, and does not turn a camera without a turn', () => {
    const { stage, p } = boxPanel({ kind: '3d', auto_rotate: 90 });
    const z = new THREE.Vector3(0, 0, 1);
    const start = p.camera.position.clone().sub(p.target);
    p.camera.position.copy(p.target).add(start.clone().applyAxisAngle(z, 0.1));
    stage.autoRotate(p, 0.5);
    expect(p.camera.position.clone().sub(p.target).toArray()).toEqual(near(start.clone().applyAxisAngle(z, 0.1 + Math.PI / 4)));
    const still = boxPanel({ kind: '3d' });
    const before = still.p.camera.position.clone();
    still.stage.autoRotate(still.p, 0.5);
    expect(still.p.camera.position.toArray()).toEqual(before.toArray());
  });
});

describe('a 2d camera with a free aspect (2.7)', () => {
  it('fits a 10 by 1 trajectory to fill a square panel in both directions, which an equal aspect does not', () => {
    const [a, b] = widePanel({ kind: '2d', aspect: 'free' }).ends();
    expect([a!.x, a!.y, b!.x, b!.y]).toEqual([-1 / 1.1, -1 / 1.1, 1 / 1.1, 1 / 1.1].map((x) => expect.closeTo(x, 9)));
    const [c, d] = widePanel({ kind: '2d' }).ends();
    expect(d!.x - c!.x).toBeCloseTo(2 / 1.1, 9);
    expect(d!.y - c!.y).toBeCloseTo(0.2 / 1.1, 9);
    const [e, f] = widePanel({ kind: '2d', aspect: 'equal' }).ends();
    expect([e!.y, f!.y]).toEqual([c!.y, d!.y]);
  });
  it('keeps the rectangle it shows when the panel is resized after the viewer moved the camera, while an equal aspect widens it', () => {
    for (const [camera, width] of [
      [{ kind: '2d', aspect: 'free' }, 11],
      [{ kind: '2d' }, 22],
    ] as const) {
      const { stage, p } = widePanel(camera);
      p.userMoved = true;
      p.rect = { x: 0, y: 0, w: 800, h: 400 };
      stage.aspect(p);
      stage.follow(p);
      expect(p.view.x1 - p.view.x0).toBeCloseTo(width, 9);
    }
  });
  it('ticks and numbers each axis at a step for its scale', () => {
    const { p } = widePanel({ kind: '2d', aspect: 'free' }, [{ kind: 'axes' }]);
    expect([p.view.stepX, p.view.stepY]).toEqual([2, 0.2]);
    const ticks = planeLabels(p.view, true, null);
    expect(ticks.filter((l) => l.align === 'center').map((l) => l.text)).toEqual(['2', '4', '6', '8', '10']);
    expect(ticks.filter((l) => l.align === 'end').map((l) => l.text)).toEqual(['0.2', '0.4', '0.6', '0.8']);
    const equal = widePanel({ kind: '2d' }, [{ kind: 'axes' }]).p.view;
    expect(equal.stepX).toBe(equal.stepY);
  });
});

describe('lazy geometry and per-trajectory buffers', () => {
  it('one trajectory transformed alone equals its slice of the whole trajectory set, shifted too', () => {
    const c = broucke();
    const fresh = new GeometryCache(c.scene, c.data).geometry('family-7-apoapsis', 'inertial-m1');
    const whole = c.geometry.geometry('family-7-apoapsis', 'inertial-m1');
    const set = whole.set;
    for (let t = 0; t < set.trajectories; t++) {
      const s = set.start(t);
      const m = set.count(t);
      expect(Array.from(fresh.trajectory(t, true))).toEqual(Array.from(whole.shifted!.subarray(3 * s, 3 * (s + m))));
      expect(Array.from(fresh.trajectory(t, false))).toEqual(Array.from(whole.positions.subarray(3 * s, 3 * (s + m))));
    }
  });
  it('a trajectory pass displays the same pairs as its part of the whole-set pass', () => {
    const c = broucke();
    const g = c.geometry.geometry('family-8-apoapsis', 'rotating');
    const set = g.set;
    const all = pairs(set, g.positions, 3);
    const u = c.geometry.readings(set.id, 'time').u;
    const allU = pairReadings(set, u);
    for (let t = 0; t < set.trajectories; t++) {
      const j = set.start(t) - t;
      const m = set.count(t);
      expect(Array.from(slicePairs(g.trajectory(t, false), 3, 0, m))).toEqual(Array.from(all.subarray(6 * j, 6 * (j + m - 1))));
      expect(Array.from(readingPairs(u, set.start(t), m))).toEqual(Array.from(allU.subarray(4 * j, 4 * (j + m - 1))));
    }
  });
});

describe('a panel plan of the grammar of 0.2', () => {
  const revolutions = () => {
    const c = loadCorpus('revolutions');
    return { ...c, geometry: new GeometryCache(c.scene, c.data) };
  };
  const trajectories = (c: ReturnType<typeof revolutions>, st: State) =>
    planPanel(c.scene, c.geometry, st, 'p1').layers.filter((l): l is TrajectoryPlan => l.kind === 'trajectories');

  it("resolves a colormap keyed on a choice by the panel's value, and leaves the rest alone", () => {
    const c = revolutions();
    const inertial = trajectories(c, c.scene.initial);
    const rot = trajectories(c, withInput(c.scene, c.scene.initial, 'frame', 'rot', 'p1'));
    const teal = ['#004552', '#005b68', '#00717d', '#008993', '#00a1a8', '#00babd', '#56d0cc', '#95e1da', '#ccf1eb'];
    expect(inertial.map((l) => (typeof l.color === 'object' && 'colormap' in l.color ? l.color.colormap : (l.color ?? null)))).toEqual([
      null,
      null,
      null,
      null,
      teal,
      teal,
    ]);
    expect(rot.map((l) => (typeof l.color === 'object' && 'colormap' in l.color ? l.color.colormap : (l.color ?? null)))).toEqual([
      null,
      null,
      null,
      null,
      'viridis',
      'viridis',
    ]);
    expect(inertial[4]!.color).toEqual({ parameter: 'e', colormap: teal });
  });

  it('takes its members from the evaluator for every reference, a count included', () => {
    const c = revolutions();
    const plan = planPanel(c.scene, c.geometry, c.scene.initial, 'p1');
    const fan = c.geometry.sets.get('fan');
    const ts = plan.layers.filter((l): l is TrajectoryPlan => l.kind === 'trajectories');
    expect(ts[4]!.members).toEqual(sparse(5, 2));
    expect(ts[4]!.members).toEqual([0, 3, 4]);
    for (const l of ts) expect(l.members).toEqual(members(plan.scope, l.layer.members, l.set!));
    expect(ts[5]!.selected).toBe(ts[5]!.highlight);
    expect(fan.parameter('e')[ts[5]!.selected!]).toBeCloseTo(0.2, 12);
  });

  it('refuses a reading on a trajectory set that is not periodic when the clock has revolutions (revolutions)', () => {
    const c = revolutions();
    c.scene.panels.v!.layers[5] = { ...(c.scene.panels.v!.layers[5] as TrajectoriesLayer), reveal: 'grow' };
    expect(() => planPanel(c.scene, c.geometry, c.scene.initial, 'p1')).toThrow(TychoError);
    expect(() => planPanel(c.scene, c.geometry, c.scene.initial, 'p1')).toThrow(/\[revolutions\]/);
  });

  it('fits every revolution the loop displays', () => {
    const c = revolutions();
    const box = fitBox(planPanel(c.scene, c.geometry, c.scene.initial, 'p1'), c.geometry)!;
    const g = c.geometry.geometry('loop', 'inertial');
    for (let j = 0; j < 3; j++) {
      const p = g.revolutionPositions(j);
      for (let i = 0; i < p.length; i += 3)
        for (let k = 0; k < 3; k++) (expect(p[i + k]!).toBeGreaterThanOrEqual(box[k]! - 1e-15), expect(p[i + k]!).toBeLessThanOrEqual(box[k + 3]! + 1e-15));
    }
  });
});

describe('a highlight kernel (2.7)', () => {
  it('gives max(o, a exp(-(d / (w extent))^2)), and the floor where the kernel is weaker', () => {
    const k = { width: 0.05, opacity: 0.55 };
    expect(kernelOpacity(0.05, k, 2, 0)).toBe(0.55);
    expect(kernelOpacity(0.05, k, 2, 0.1)).toBeCloseTo(0.55 * Math.exp(-1), 15);
    expect(kernelOpacity(0.05, k, 2, 0.3)).toBe(0.05);
    expect(kernelOpacity(0.05, k, 0, 5)).toBe(0.55);
    expect(kernelOpacity(0.8, k, 2, 0)).toBe(0.8);
  });
});

describe("a 2d camera's axes and grid follow the visible rectangle", () => {
  const camera = (cx: number, cy: number, half: number, aspect: number, zoom = 1) => {
    const cam = new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, -10, 10);
    cam.position.set(cx, cy, 5);
    cam.zoom = zoom;
    return cam;
  };
  it('reads the rectangle off the camera, through pan and zoom', () => {
    const v = planeView(camera(0.3, -0.2, 1.1, 2), { kind: '2d', plane: 'xy' }, 880, 440);
    expect([v.x0, v.x1, v.y0, v.y1]).toEqual([0.3 - 2.2, 0.3 + 2.2, -0.2 - 1.1, -0.2 + 1.1].map((x) => expect.closeTo(x, 12)));
    expect([v.stepX, v.stepY]).toEqual([0.5, 0.5]);
    const zoomed = planeView(camera(0.3, -0.2, 1.1, 2, 4), { kind: '2d', plane: 'xy' }, 880, 440);
    expect(zoomed.x1 - zoomed.x0).toBeCloseTo(1.1, 12);
    expect([zoomed.stepX, zoomed.stepY]).toEqual([0.1, 0.1]);
    const xz = planeView(camera(0, 0, 1, 1), { kind: '2d', plane: 'xz' }, 500, 500);
    expect(xz.x1 - xz.x0).toBeCloseTo(2, 12);
  });
  it('numbers the lines at the step, with decimals from it, clear of the corners, and titles the two axes', () => {
    const v = planeView(camera(0, 0, 1.1, 2), { kind: '2d', plane: 'xy' }, 880, 440);
    const labels = planeLabels(v, true, ['x\u0303 [DU]', 'y\u0303 [DU]']);
    const ticks = labels.filter((l) => l.kind === 'tick');
    const bottom = ticks.filter((l) => l.align === 'center').map((l) => l.text);
    const left = ticks.filter((l) => l.align === 'end').map((l) => l.text);
    expect(bottom).toEqual(['\u22121.5', '\u22121.0', '\u22120.5', '0.0', '0.5', '1.0', '1.5', '2.0']);
    expect(left).toEqual(['\u22120.5', '0.0', '0.5']);
    for (const t of ticks) expect(t.x > 0 && t.x <= 880 && t.y > 0 && t.y < 440).toBe(true);
    const titles = labels.filter((l) => l.kind === 'title');
    expect(titles).toEqual([
      { text: 'x\u0303 [DU]', x: 440, y: 430, align: 'center', kind: 'title' },
      { text: 'y\u0303 [DU]', x: 10, y: 220, align: 'center', rotate: true, kind: 'title' },
    ]);
    expect(new Set(ticks.filter((l) => l.align === 'center').map((l) => l.y))).toEqual(new Set([412]));
    expect(new Set(ticks.filter((l) => l.align === 'end').map((l) => l.x))).toEqual(new Set([46.5]));
    expect(planeLabels(v, false, null)).toEqual([]);
  });
});

function moonPanel(camera: Camera, place: (p: any) => [number, number, number]) {
  const scene = baseScene({ version: '0.3', bodies: { moon: { frame: 'a', position: [0, 0, 0], label: 'Moon' } } });
  scene.panels.main!.camera = camera;
  scene.panels.main!.layers.push({ kind: 'axes' }, { kind: 'body', body: 'moon' });
  const data = new MemoryStore()
    .add('off', [0, 2], 'uint32')
    .add('pos', [
      [0, 0, 0],
      [10, 1, 1],
    ])
    .add('time', [0, 1]);
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null });
  const p = stage.panel('p1');
  p.rect = { x: 0, y: 0, w: 400, h: 400 };
  stage.replan(p, scene.initial);
  stage.fit(p);
  stage.follow(p);
  scene.bodies!.moon!.position = place(p);
  stage.advance(p, scene.initial, 0);
  p.camera.updateMatrixWorld();
  const shown = () =>
    stage
      .labelItems(p)
      .filter((l: { hidden: boolean }) => !l.hidden)
      .map((l: { text: string }) => l.text);
  return { stage, p, shown };
}

describe('an axis title under the label of a body', () => {
  it('is hidden under an 3d camera, where the Moon is at the tip of the x axis, and the other titles are kept', () => {
    const tip = (i: number) => (p: any) => p.draws.get(1).tips[i].toArray();
    expect(moonPanel({ kind: '3d' }, tip(0)).shown()).toEqual(['$y$', '$z$', 'Moon']);
    expect(moonPanel({ kind: '3d' }, () => [0, 0, 0]).shown()).toEqual(['$x$', '$y$', '$z$', 'Moon']);
  });
});

type Disc = { label: string; at: [number, number]; size?: number; radius?: number; moving?: boolean };

type Dot = [label: string, x: number, y: number];

function discsPanel(discs: Disc[], box: [number, number], axes = false, more: Layer[] = [], side = 400, dots: Dot[] = []) {
  const body = (at: [number, number]): [number, number, number] => [at[0], at[1], 0];
  const where = (d: Disc, i: number) => (d.moving ? { trajectory: { set: `m${i}`, member: 0 } } : { position: body(d.at) });
  const base = baseScene();
  const scene = baseScene({
    version: '0.3',
    ...(discs.some((d) => d.moving) ? { clock: { mode: 'epoch', channels: ['time'], frame_count: 4, range: [0, 1] } } : {}),
    trajectory_sets: {
      ...base.trajectory_sets,
      ...Object.fromEntries(
        discs.flatMap((d, i) =>
          d.moving ? [[`m${i}`, { frame: 'a', trajectories: 1, offsets: 'off', positions: `m${i}`, channels: { time: { array: 'time' } } }]] : [],
        ),
      ),
    },
    bodies: Object.fromEntries(
      discs.map((d, i) => [`b${i}`, { frame: 'a', ...where(d, i), label: d.label, ...(d.radius === undefined ? {} : { radius: d.radius }) }]),
    ),
  });
  scene.panels.main!.camera = { kind: '2d', plane: 'xy' };
  scene.panels.main!.layers.push(...discs.map((d, i): Layer => ({ kind: 'body', body: `b${i}`, ...(d.size === undefined ? {} : { size: d.size }) })));
  if (axes) scene.panels.main!.layers.push({ kind: 'axes' });
  scene.panels.main!.layers.push(...more);
  const data = new MemoryStore()
    .add('off', [0, 2], 'uint32')
    .add('pos', [
      [box[0], box[0]],
      [box[1], box[1]],
    ])
    .add('time', [0, 1]);
  if (dots.length > 0) {
    const labels = dots.map(([label]) => label);
    scene.trajectory_sets!.dots = {
      frame: 'a',
      trajectories: dots.length,
      labels,
      offsets: 'dot-off',
      positions: 'dot-pos',
      channels: { time: { array: 'dot-time' } },
    };
    scene.panels.main!.layers.push({ kind: 'trajectories', sets: { set: 'dots' }, members: 'all', line: false, head: { size: 4 }, fit: false });
    const each = <T>(value: (d: Dot) => T): T[] => dots.flatMap((d) => [value(d), value(d)]);
    data.add('dot-off', [0, ...dots.map((_, i) => 2 * i + 2)], 'uint32');
    data.add(
      'dot-pos',
      each(([, x, y]) => [x, y]),
    );
    data.add(
      'dot-time',
      dots.flatMap(() => [0, 1]),
    );
  }
  discs.forEach((d, i) => {
    if (d.moving) data.add(`m${i}`, [d.at, d.at]);
  });
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null });
  const p = stage.panel('p1');
  p.rect = { x: 0, y: 0, w: side, h: side };
  p.outer = { ...p.rect };
  stage.replan(p, scene.initial);
  stage.fit(p);
  const place = () => {
    stage.follow(p);
    stage.advance(p, scene.initial, 0);
    p.camera.updateMatrixWorld();
  };
  place();
  const show = (width: number, x: number) => {
    p.camera.zoom = (p.camera.right - p.camera.left) / width;
    p.camera.position.x = x;
    p.camera.position.y = 0;
    p.camera.updateProjectionMatrix();
    place();
  };
  const shown = () =>
    stage
      .labelItems(p)
      .filter((l: { hidden: boolean }) => !l.hidden)
      .map((l: { text: string }) => l.text);
  return { stage, p, show, shown };
}

function pixelPanel(discs: Disc[], axes = false, more: Layer[] = [], dots: Dot[] = []) {
  const panel = discsPanel(discs, [-200, 200], axes, more, 400, dots);
  panel.show(400, 200);
  return panel;
}

describe('the label of a body under the label of another body', () => {
  const mu = 1.9e-7;
  const system = () =>
    discsPanel(
      [
        { label: 'L1', at: [1 - mu - 0.004, 0], size: 4 },
        { label: 'L2', at: [1 - mu + 0.004, 0], size: 4 },
        { label: 'Saturn', at: [-mu, 0], size: 10 },
        { label: 'Enceladus', at: [1 - mu, 0], size: 6 },
      ],
      [-1.2, 1.2],
    );
  it('is shown again once the two do not overlap, as after a zoom to Enceladus, and is hidden again after a zoom out', () => {
    const { show, shown } = system();
    show(0.02, 1 - mu);
    expect(shown()).toEqual(['L1', 'L2', 'Enceladus']);
    show(2.64, 0);
    expect(shown()).toEqual(['Saturn', 'Enceladus']);
  });
});

describe('the name of a dot, i.e. the label of a trajectory shown as a head without a line', () => {
  const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
  beforeEach(() => void vi.stubGlobal('document', { createElement: () => ({ getContext: () => pen }) }));
  afterEach(() => void vi.unstubAllGlobals());
  const dots: Dot[] = [
    ['Ymir', 100, 0],
    ['Fornjot', 180, 0],
    ['Loge', 390, 0],
  ];
  const named = (discs: Disc[] = []) => {
    const panel = pixelPanel(discs, false, [], dots);
    const { stage, p } = panel;
    const tap = (x: number, y: number, reach = 16): string[] => {
      stage.tapDot('p1', x, 200 - y, reach);
      return panel.shown();
    };
    const point = (x: number, y: number): string[] => {
      stage.pointDot('p1', { x, y: 200 - y, reach: 16 });
      return panel.shown();
    };
    return { ...panel, p, tap, point };
  };
  it('is shown at a tap within the reach of the dot, moves to another tapped dot, and is removed by a tap on the same dot or on empty space', () => {
    const { tap, shown } = named();
    expect(shown()).toEqual([]);
    expect(tap(110, 8)).toEqual(['Ymir']);
    expect(tap(180, -15)).toEqual(['Fornjot']);
    expect(tap(180, 0)).toEqual([]);
    expect(tap(100, 0)).toEqual(['Ymir']);
    expect(tap(140, 0)).toEqual([]);
    expect(tap(120, 0)).toEqual([]);
    expect(tap(120, 0, 24)).toEqual(['Ymir']);
  });
});

describe('the revolutions of a reveal-none layer (revolutions)', () => {
  it('display a pass each, where the revolutions coincide as where they do not, as the evaluator displays every revolution', () => {
    const c = loadCorpus('revolutions');
    const geometry = new GeometryCache(c.scene, c.data);
    const ctx = { scene: c.scene, geometry, shared: new Shared(), theme: sceneTheme(c.scene), disc: new THREE.Texture() };
    expect([geometry.geometry('loop', 'rot').invariant, geometry.geometry('loop', 'inertial').invariant]).toEqual([true, false]);
    for (const frame of ['rot', 'inertial']) {
      const plan = planPanel(c.scene, geometry, withInput(c.scene, c.scene.initial, 'frame', frame, 'p1'), 'p1');
      const layer = plan.layers.find((l) => l.kind === 'trajectories' && l.index === 0) as TrajectoryPlan & { set: SetData };
      expect(layer.layer.reveal).toBe('none');
      const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
      draw.update(layer, c.scene, 0.4);
      const passes = (draw as unknown as { passes: Map<string, { holder: THREE.Object3D }> }).passes;
      expect(
        [...passes].filter(([, p]) => p.holder.visible).map(([key]) => key),
        frame,
      ).toEqual(['b0', 'b1', 'b2']);
      draw.dispose();
    }
  });
});

describe('the static-layer cache sees every camera change', () => {
  it('reports a pan, a zoom, a change of aspect, and a refit, and does not report anything while the camera stays', () => {
    const cam = new THREE.OrthographicCamera(-2, 2, 1, -1, -10, 10);
    cam.position.set(0, 0, 5);
    cam.updateProjectionMatrix();
    const seen = new Float64Array(32);
    expect(cameraMoved(cam, seen)).toBe(true);
    expect(cameraMoved(cam, seen)).toBe(false);
    cam.position.x += 0.25;
    expect(cameraMoved(cam, seen)).toBe(true);
    expect(cameraMoved(cam, seen)).toBe(false);
    cam.zoom = 1.5;
    cam.updateProjectionMatrix();
    expect(cameraMoved(cam, seen)).toBe(true);
    cam.left = -3;
    cam.updateProjectionMatrix();
    expect(cameraMoved(cam, seen)).toBe(true);
    cam.lookAt(1, 0, 0);
    expect(cameraMoved(cam, seen)).toBe(true);
    expect(cameraMoved(cam, seen)).toBe(false);
  });
});

describe('a trajectories layer in the reference trajectory context (read-from)', () => {
  const c = loadCorpus('read-from-reference');
  const geometry = new GeometryCache(c.scene, c.data);
  const ctx = { scene: c.scene, geometry, shared: new Shared(), theme: sceneTheme(c.scene), disc: new THREE.Texture() };
  const grid = (scene: typeof c.scene, st: State) => {
    const plan = planPanel(scene, geometry, st, 'p1');
    const layer = plan.layers.find((l) => l.kind === 'trajectories' && l.index === 0) as TrajectoryPlan & { set: SetData };
    const env = (q: number): LayerEnv => ({
      scope: plan.scope,
      frames: geometry.frames,
      clock: scene.clock,
      channel: st.clock.channel,
      q,
      display: plan.display,
    });
    return { plan, layer, env };
  };
  for (const camera of [{ kind: '2d', plane: 'xy' }, { kind: '3d' }] as Camera[]) {
    it(`is displayed from its own frame by a model matrix where the evaluator displays it, inside the fit, under a ${camera.kind} camera`, () => {
      const scene = structuredClone(c.scene);
      scene.panels.v!.camera = camera;
      const own = geometry.geometry('grid', 'pulsating').positions;
      for (const frame of ['pulsating', 'rotating', 'inertial', 'inertial-m1']) {
        const st = withInput(scene, scene.initial, 'frame', frame, 'p1');
        const { plan, layer, env } = grid(scene, st);
        expect(layer.readFrom).toBe('reference');
        const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
        expect(draw.isStatic).toBe(false);
        const box = fitBox(plan, geometry)!;
        for (let i = 0; i <= scene.clock.frame_count; i++) {
          const q = progress(scene.clock.frame_count, i);
          draw.update(layer, scene, q);
          draw.place(env(q), plan.reference);
          expect(draw.group.visible).toBe(true);
          const want = (evaluate(scene, c.data, st, i).panels.p1!.layers[0] as TrajectoriesLayerResult).members.flatMap((m) => m.line);
          expect(want.length).toBe(own.length / 3);
          want.forEach((w, j) => {
            const p = new THREE.Vector3(own[3 * j]!, own[3 * j + 1]!, own[3 * j + 2]!).applyMatrix4(draw.group.matrix);
            [p.x, p.y, p.z].forEach((x, k) => {
              expect(x).toBeCloseTo(w[k]!, 12);
              expect(box[k]! - 1e-12 <= x && x <= box[k + 3]! + 1e-12, `${frame} frame ${i} vertex ${j}`).toBe(true);
            });
          });
        }
        draw.dispose();
      }
    });
  }
  it('is fitted by the corners of its box when the budget is passed, and only when it has more than 8 points', () => {
    const plan = planPanel(c.scene, geometry, c.scene.initial, 'p1');
    expect(fitBox(plan, geometry, 0)).toEqual(fitBox(plan, geometry));
    const circle = Array.from({ length: 12 }, (_, k) => [Math.cos((k * Math.PI) / 6), Math.sin((k * Math.PI) / 6)]);
    const scene = baseScene({ frames: { a: {}, b: { parent: 'a', rotation: { axis: 'z', angle: { channel: 'time' } } } } });
    scene.trajectory_sets.u = { frame: 'a', trajectories: 1, offsets: 'uoff', positions: 'upos' };
    scene.panels.main!.frame = 'b';
    scene.panels.main!.layers = [{ kind: 'trajectories', sets: { set: 'u' }, members: 'all', read_from: 'reference' }];
    const data = new MemoryStore()
      .add('off', [0, 2], 'uint32')
      .add('pos', [
        [1, 0],
        [0, 1],
      ])
      .add('time', [0, 1])
      .add('uoff', [0, 12], 'uint32')
      .add('upos', circle);
    const g = new GeometryCache(scene, data);
    const own = planPanel(scene, g, scene.initial, 'p1');
    const exact = fitBox(own, g)!;
    const corners = fitBox(own, g, 0)!;
    for (let k = 0; k < 3; k++) expect(corners[k]! <= exact[k]! && exact[k + 3]! <= corners[k + 3]!).toBe(true);
    expect(corners[3]!).toBeCloseTo(Math.cos(1) + Math.sin(1), 12);
    expect(exact[3]!).toBeCloseTo(1, 12);
  });
  it('is hidden, and is left out of the fit, when the reference trajectory does not match a set', () => {
    const st = withInput(c.scene, c.scene.initial, 'family', 'b');
    const { plan, layer, env } = grid(c.scene, st);
    expect(plan.reference).toBeNull();
    const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
    draw.update(layer, c.scene, 0.5);
    draw.place(env(0.5), plan.reference);
    expect(draw.group.visible).toBe(false);
    const box = fitBox(plan, geometry)!;
    const orbit = geometry.geometry('orbit', plan.display);
    expect(box).toEqual(orbit.bounds());
    draw.dispose();
  });
});

describe('a 2d camera with keys (rule `camera-keyframes`)', () => {
  it('shows its fit again once its keys do not give a window', () => {
    const camera: Camera = {
      kind: '2d',
      keyframes: [
        { at: 2, center: [5, 0.5], width: 4 },
        { at: 5, follow: [{ layer: 1, member: 0 }], width: 4 },
      ],
    };
    const { stage, p } = widePanel(camera, [{ kind: 'trajectories', sets: { tags: { family: 'none' } }, members: 'all' }]);
    const state: State = stage.ctx.scene.initial;
    const across = () => {
      stage.follow(p);
      return [p.view.x0, p.view.x1];
    };
    const fitted = across();
    stage.keyed(p, state, 0.125);
    expect(across()).toEqual([3, 7].map((x) => expect.closeTo(x, 9)));
    stage.keyed(p, state, 0.5);
    expect(across()).toEqual(fitted.map((x: number) => expect.closeTo(x, 9)));
  });
});

describe('a body with an image (section 2.11)', () => {
  it('shows an error in its panel when the image cannot be decoded', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('The source image could not be decoded.')));
    try {
      const scene = baseScene({ version: '0.4', bodies: { moon: { frame: 'a', position: [0, 0, 0], image: 'bodies/moon/image' } } });
      scene.panels.main!.layers.push({ kind: 'body', body: 'moon' });
      const data = new MemoryStore()
        .add('off', [0, 2], 'uint32')
        .add('pos', [
          [0, 0, 0],
          [10, 1, 1],
        ])
        .add('time', [0, 1])
        .add('bodies/moon/image', [0x89, 0x50, 0x4e, 0x47], 'uint8');
      const geometry = new GeometryCache(scene, data);
      const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
      const onChange = vi.fn();
      const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null, onChange });
      const p = stage.panel('p1');
      p.rect = { x: 0, y: 0, w: 400, h: 400 };
      stage.replan(p, scene.initial);
      await stage.ready();
      stage.advance(p, scene.initial, 0);
      expect(p.error).toMatch(/\[timeline\] body moon has image bodies\/moon\/image, which cannot be decoded/);
      expect(onChange).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
