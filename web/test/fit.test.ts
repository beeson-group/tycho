// Tests the camera fit, the lazy per-trajectory geometry, and the per-trajectory buffers under Node, which do not need WebGL.
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { MemoryArrays } from '../src/container';
import { TychoError } from '../src/errors';
import { progress } from '../src/evaluate/clock';
import { evaluate } from '../src/evaluate/index';
import type { LayerEnv } from '../src/evaluate/layers';
import type { TrajectoriesLayerResult } from '../src/evaluate/types';
import { members, sparse } from '../src/evaluate/resolve';
import type { SetData } from '../src/evaluate/sets';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache, pairReadings, pairs, readingPairs, revealSpec, revealTrajectory, slicePairs, vertexReading } from '../src/runtime/geometry';
import { mergeColorbars, type Colorbar } from '../src/runtime/overlay';
import {
  barsBox,
  cameraMoved,
  contentKey,
  fitBox,
  kernelOpacity,
  labelBox,
  layerLabelBox,
  labelOver,
  labelsOverlap,
  axisTitle,
  orthoFit,
  planeLabels,
  planeView,
  planPanel,
  Shared,
  PanelAreaRenderer,
  TrajectoryDraw,
  type TrajectoryPlan,
  writeLabel,
} from '../src/runtime/renderer';
import { installDom } from './dom-shim';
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
  it('holds every sample of every member of every trajectories layer, and is not larger', () => {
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
    // the whole of family 8 is larger than the drawn members of the family the initial state shows
    const whole: TrajectoriesLayer = { kind: 'trajectories', sets: { set: 'family-8-periapsis' }, members: 'all' };
    view.layers = [...view.layers, whole];
    expect(box()).not.toEqual(alone);
    view.layers = [...view.layers.slice(0, -1), { ...whole, fit: false }];
    expect(box()).toEqual(alone);
    view.layers = view.layers.map((l) => (l.kind === 'trajectories' ? { ...l, fit: false } : l));
    expect(box()).toBeNull();
  });
  it('is null when the trajectories layers do not draw anything', () => {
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

/** A panel of 400 by 400 CSS pixels that draws one trajectory from (0, 0) to (10, 1) with `layers` after it, planned, fitted, and laid out without WebGL. */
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
  // the trajectory's two ends in normalized device coordinates, from -1 to 1 across and up the panel
  const ends = () => {
    p.camera.updateMatrixWorld();
    return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 0)].map((v) => v.project(p.camera));
  };
  return { stage, p, ends };
}

/** A panel of 400 by 400 CSS pixels under `camera` that draws one trajectory from (0, 0, 0) to (10, 1, 1) and the axes, planned and fitted without WebGL. `edit` changes the scene first. */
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
  it('shows the bounding sphere of what the panel draws within its height and its width, whatever the shape of the panel', () => {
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
    // a panel wider than tall keeps the distance of a square one
    expect(distance(844, 318)).toBeCloseTo(distance(400, 400), 9);
  });
});

describe("an 3d camera's stretch and turn (2.7)", () => {
  const near = (v: THREE.Vector3) => v.toArray().map((x) => expect.closeTo(x, 9));
  it('stretches what the panel draws, fits the stretched box, and draws every axis at one length after the stretch', () => {
    const { p } = boxPanel({ kind: '3d', stretch: [1, 1, 5] });
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
    expect(p.staticScene.scale.toArray()).toEqual([1, 1, 5]);
    expect(p.box.max.toArray()).toEqual([10, 1, 1]);
    expect(p.target.toArray()).toEqual([5, 0.5, 2.5]);
    // the stretched box is 10 by 1 by 5, hence every axis is drawn 5 long, the round half of its largest side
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
  it('titles a stretched axis with its factor and places every label at the stretched point', () => {
    const { stage, p } = boxPanel({ kind: '3d', stretch: [1, 1, 2.5] });
    const items = stage.labelItems(p);
    expect(items.map((l: { text: string }) => l.text)).toEqual(['x', 'y', 'z ×2.5']);
    const tip = p.draws
      .get(1)
      .tips[2].clone()
      .multiply(new THREE.Vector3(1, 1, 2.5))
      .project(p.camera);
    expect(items[2].x).toBeCloseTo(((tip.x + 1) / 2) * 400 + 4, 9);
    expect(items[2].y).toBeCloseTo(((1 - tip.y) / 2) * 400, 9);
    const plain = boxPanel({ kind: '3d' });
    expect(plain.stage.labelItems(plain.p).map((l: { text: string }) => l.text)).toEqual(['x', 'y', 'z']);
  });
  it('titles a stretched axis whose frame title has parts with the runs of the title and its factor', () => {
    const { stage, p } = boxPanel({ kind: '3d', stretch: [1, 1, 2.5] }, (scene) => {
      scene.frames.a!.axes = ['x', 'y', ['z', { sub: '0' }]];
    });
    expect(stage.labelItems(p)[2].text).toEqual([{ text: 'z' }, { text: '0', shift: 'sub' }, { text: ' ×2.5' }]);
  });
  it('hands the frame titles of a box axes layer to the box painter as runs with the unit after them', () => {
    const { stage, p } = boxPanel({ kind: '2d', plane: 'xy' }, (scene) => {
      scene.frames.a = { axes: [['x', { sub: '0' }], ['y', { sup: '2' }], 'z'], unit: 'km' };
      scene.panels.main!.layers[1] = { kind: 'axes', span: 'box' };
    });
    stage.follow(p);
    expect(stage.paintInfo('p1').box.titles).toEqual([
      [{ text: 'x' }, { text: '0', shift: 'sub' }, { text: ' [km]' }],
      [{ text: 'y' }, { text: '2', shift: 'sup' }, { text: ' [km]' }],
    ]);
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
      // x to the right and y up the screen, as a 2d camera of plane xy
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
  it('stands a hair off the up axis toward its azimuth at an elevation of 90, where the controls read the azimuth once the viewer moves the camera', () => {
    for (const [elevation, sign] of [
      [90, 1],
      [-90, -1],
    ] as const) {
      const { stage, p } = boxPanel({ kind: '3d', keyframes: [{ at: 0, center: [1, 2, 0], width: 4, azimuth: 30, elevation }] });
      stage.keyed3d(p, 0);
      const from = p.camera.position.clone().sub(p.target);
      const flat = new THREE.Vector3(from.x, from.y, 0);
      expect(flat.length()).toBeGreaterThan(0);
      expect(flat.normalize().toArray()).toEqual([expect.closeTo(Math.cos(Math.PI / 6), 5), expect.closeTo(0.5, 5), 0]);
      expect(from.normalize().toArray()).toEqual(near(new THREE.Vector3(0, 0, sign)));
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
  it('lays a grid without numbers out across the view at the step of each axis', () => {
    const grid = (camera: Camera) => {
      const { p } = widePanel(camera, [{ kind: 'grid', labels: false }]);
      const draw = p.draws.get(1);
      const pos = draw.lines.geometry.getAttribute('position').array as Float32Array;
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (let i = 0; i < pos.length; i += 6) (pos[i] === pos[i + 3] ? xs : ys).add(Math.round((pos[i] === pos[i + 3] ? pos[i]! : pos[i + 1]!) * 1e6) / 1e6);
      return { follows: draw.follows, xs: [...xs].sort((a, b) => a - b), ys: [...ys].sort((a, b) => a - b) };
    };
    expect(grid({ kind: '2d', aspect: 'free' })).toEqual({ follows: true, xs: [0, 2, 4, 6, 8, 10], ys: [0, 0.2, 0.4, 0.6, 0.8, 1] });
  });
  it('lays a grid without numbers under an equal aspect out across the view after a pan, with square cells', () => {
    const { stage, p } = widePanel({ kind: '2d' }, [{ kind: 'grid', labels: false }]);
    p.camera.position.x += 30;
    p.camera.position.y -= 7;
    stage.follow(p);
    const pos = p.draws.get(1).lines.geometry.getAttribute('position').array as Float32Array;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < pos.length; i += 6) if (pos[i] === pos[i + 3]) xs.push(pos[i]!);
    for (let i = 0; i < pos.length; i += 6) if (pos[i + 1] === pos[i + 4]) ys.push(pos[i + 1]!);
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    const step = xs[1]! - xs[0]!;
    const { x0, x1, y0, y1 } = p.view;
    expect(ys[1]! - ys[0]!).toBeCloseTo(step, 6);
    expect([xs[0]! - x0, x1 - xs.at(-1)!, ys[0]! - y0, y1 - ys.at(-1)!].every((gap) => gap >= -1e-6 && gap < step)).toBe(true);
  });
  it('draws positive half-axes as long as a round fraction of the box along each axis', () => {
    const tips = (camera: Camera) =>
      widePanel(camera, [{ kind: 'axes', span: 'positive' }])
        .p.draws.get(1)
        .tips.map((v: THREE.Vector3) => v.toArray());
    expect(tips({ kind: '2d', aspect: 'free' })).toEqual([
      [5, 0, 0],
      [0, 0.5, 0],
      [0, 0, 5],
    ]);
    expect(tips({ kind: '2d' })).toEqual([
      [5, 0, 0],
      [0, 5, 0],
      [0, 0, 5],
    ]);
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
  it('a trajectory pass draws the same pairs as its part of the whole-set pass', () => {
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
  it('a taper reads the head at the reading and a wrapped tail one fraction behind', () => {
    const c = broucke();
    const set = c.geometry.sets.get('family-7-periapsis');
    const layer: TrajectoriesLayer = { kind: 'trajectories', sets: { set: set.id }, members: 'all', reveal: 'trail', trail: { fraction: 0.4 }, head: true };
    const tc = c.geometry.readings(set.id, 'true_anomaly').clocks[1]!;
    for (const q of [0.1, 0.25, 0.7]) {
      const rev = revealTrajectory(tc, c.scene.clock, q, revealSpec(layer, true));
      expect(rev.reading).toBe(q);
      expect(vertexReading(tc, rev.head!)).toBeCloseTo(q, 12);
      expect(vertexReading(tc, rev.pieces[0]![0])).toBeCloseTo(q - 0.4, 12);
      expect(vertexReading(tc, rev.pieces[rev.pieces.length - 1]![1])).toBeCloseTo(q, 12);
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
    // the parameter input `e` of the highlight, by nearest at 0.2, picks a member of the all-members layer
    expect(ts[5]!.selected).toBe(ts[5]!.highlight);
    expect(fan.parameter('e')[ts[5]!.selected!]).toBeCloseTo(0.2, 12);
  });

  it('refuses a reading on a trajectory set that is not periodic when the clock has revolutions (revolutions)', () => {
    const c = revolutions();
    c.scene.panels.v!.layers[5] = { ...(c.scene.panels.v!.layers[5] as TrajectoriesLayer), reveal: 'grow' };
    expect(() => planPanel(c.scene, c.geometry, c.scene.initial, 'p1')).toThrow(TychoError);
    expect(() => planPanel(c.scene, c.geometry, c.scene.initial, 'p1')).toThrow(/\[revolutions\]/);
  });

  it('fits every revolution the loop draws', () => {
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
    // the ratio is 0 when the extent is zero
    expect(kernelOpacity(0.05, k, 0, 5)).toBe(0.55);
    expect(kernelOpacity(0.8, k, 2, 0)).toBe(0.8);
  });
  it('merged colorbars keep the first marker and the first band that any of them has', () => {
    const bar = (marker: number | null, band: [number, number] | null): Colorbar => ({ label: 'e', gradient: 'g', stops: [], lo: 0, hi: 1, marker, band });
    expect(mergeColorbars([bar(null, null), bar(0.5, [0.4, 0.6]), bar(0.7, null)])).toEqual([bar(0.5, [0.4, 0.6])]);
    expect(mergeColorbars([bar(null, null), { ...bar(null, null), label: 'f' }])).toHaveLength(2);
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
    // 880 / 110 = 8 ticks across 4.4 and 440 / 70 ticks up 2.2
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
    // the left edge skips the top 22 pixels and the bottom 44, where the tick row and the corner are
    expect(left).toEqual(['\u22120.5', '0.0', '0.5']);
    for (const t of ticks) expect(t.x > 0 && t.x <= 880 && t.y > 0 && t.y < 440).toBe(true);
    const titles = labels.filter((l) => l.kind === 'title');
    expect(titles).toEqual([
      { text: 'x\u0303 [DU]', x: 440, y: 430, align: 'center', kind: 'title' },
      { text: 'y\u0303 [DU]', x: 10, y: 220, align: 'center', rotate: true, kind: 'title' },
    ]);
    // each title has a separate row. the tick row sits 28 px and the x title 10 px above the bottom edge. the y tick column ends
    // at 46.5 px for the label of -0.5 and starts at 22 px, clear of the 13 px that the y title spans around x = 10 px
    expect(new Set(ticks.filter((l) => l.align === 'center').map((l) => l.y))).toEqual(new Set([412]));
    expect(new Set(ticks.filter((l) => l.align === 'end').map((l) => l.x))).toEqual(new Set([46.5]));
    expect(planeLabels(v, false, null)).toEqual([]);
  });
  it('keeps the y tick column clear of the y title at its widest number, and drops a title that does not have room', () => {
    const wide = planeView(camera(0, 0, 1100, 2), { kind: '2d', plane: 'xy' }, 880, 440);
    const column = planeLabels(wide, true, null).filter((l) => l.align === 'end');
    expect(column.map((l) => l.text)).toContain('\u2212500');
    expect(new Set(column.map((l) => l.x))).toEqual(new Set([22 + 7 * 4]));
    // the x ticks start right of the column
    expect(
      Math.min(
        ...planeLabels(wide, true, null)
          .filter((l) => l.align === 'center')
          .map((l) => l.x),
      ),
    ).toBeGreaterThan(62);
    const kinds = (w: number, h: number) =>
      planeLabels(planeView(camera(0, 0, 1.1, 2), { kind: '2d', plane: 'xy' }, w, h), true, ['x', 'y'])
        .filter((l) => l.kind === 'title')
        .map((l) => l.text);
    expect([kinds(880, 160), kinds(880, 159), kinds(159, 440), kinds(150, 150)]).toEqual([['x', 'y'], ['y'], ['x'], []]);
    expect(planeLabels(planeView(camera(0, 0, 1.1, 2), { kind: '2d', plane: 'xy' }, 880, 150), true, ['x', 'y']).some((l) => l.kind === 'tick')).toBe(true);
  });
  it('titles an axis from a static text of a frame, with the unit after it, and sets its sub and sup runs as scripts (rule `timeline-parts`)', () => {
    expect(axisTitle('x', 'DU')).toBe('x [DU]');
    expect(axisTitle('', 'DU')).toBe('');
    expect(axisTitle(undefined, 'DU')).toBe('');
    const x0 = axisTitle(['initial x', { sub: '0' }], undefined);
    expect(x0).toEqual([{ text: 'initial x' }, { text: '0', shift: 'sub' }]);
    expect(axisTitle(['t', { sup: '2' }], 'TU')).toEqual([{ text: 't' }, { text: '2', shift: 'sup' }, { text: ' [TU]' }]);
    const v = planeView(camera(0, 0, 1.1, 2), { kind: '2d', plane: 'xy' }, 880, 440);
    const titles = planeLabels(v, false, [x0, []]);
    // an empty title is left out as an empty string is, and the box of a title is estimated from its plain text
    expect(titles).toEqual([{ text: x0, x: 440, y: 430, align: 'center', kind: 'title' }]);
    expect(labelBox(titles[0]!)).toEqual(labelBox({ ...titles[0]!, text: 'initial x0' }));
  });
  it('writes a label into its span once per change of text, with a sub or a sup run as a smaller span shifted off the baseline', () => {
    const { doc, uninstall } = installDom();
    try {
      const span = doc.createElement('span') as unknown as HTMLElement;
      writeLabel(span, [{ text: 'initial x' }, { text: '0', shift: 'sub' }, { text: '2', shift: 'sup' }]);
      const runs = [...span.children] as HTMLElement[];
      expect(runs.map((r) => r.textContent)).toEqual(['initial x', '0', '2']);
      expect(runs.map((r) => [r.style.fontSize ?? '', r.style.position ?? '', r.style.top ?? ''])).toEqual([
        ['', '', ''],
        ['70%', 'relative', '0.2571em'],
        ['70%', 'relative', '-0.6em'],
      ]);
      // the same runs again leave the spans in place, and a plain string replaces them
      writeLabel(span, [{ text: 'initial x' }, { text: '0', shift: 'sub' }, { text: '2', shift: 'sup' }]);
      expect(span.children[0]).toBe(runs[0]);
      writeLabel(span, [{ text: 'initial x' }, { text: '0', shift: 'sup' }, { text: '2', shift: 'sup' }]);
      expect(span.children[0]).not.toBe(runs[0]);
      writeLabel(span, 'x [DU]');
      expect([span.children.length, span.textContent]).toEqual([0, 'x [DU]']);
    } finally {
      uninstall();
    }
  });
  it('keeps the y tick column below the head, a line of text clear of its bottom edge', () => {
    const v = planeView(camera(0, 0, 1.1, 2), { kind: '2d', plane: 'xy' }, 880, 440);
    const left = (top: number) =>
      planeLabels(v, true, null, top)
        .filter((l) => l.align === 'end')
        .map((l) => l.y);
    // 0.5 sits 120 px from the top. it stays under a head 110 px tall and is dropped under one 111 px tall
    expect(Math.min(...left(0))).toBe(120);
    expect(left(110)).toEqual(left(0));
    expect(Math.min(...left(111))).toBeGreaterThan(120);
  });
  it('keep a label clear of the colorbars when its line of text does not reach their box', () => {
    const c = { header: 27, bars: { right: 10, top: 37, width: 50, height: 140 } };
    expect(barsBox(c, 600)).toEqual([538, 35, 592, 179]);
    expect(barsBox({ header: 27, bars: null }, 600)).toBeNull();
    expect(barsBox({ header: 27, bars: { ...c.bars, height: 0 } }, 600)).toBeNull();
    const box = barsBox(c, 600)!;
    // a line of 12 px text is 18 px tall, hence a label centered 9 px below the box touches it, and one 8 px below overlaps it
    expect(labelOver({ text: 'm2', x: 530, y: 188 }, box)).toBe(false);
    expect(labelOver({ text: 'm2', x: 530, y: 187 }, box)).toBe(true);
    expect(labelOver({ text: 'm2', x: 538, y: 100, align: 'end' }, box)).toBe(false);
  });
});

/**
 * A panel of 400 by 400 CSS pixels under `camera` that draws one trajectory from (0, 0, 0) to (10, 1, 1), the axes, and a
 * body labeled Moon, planned and fitted without WebGL. The Moon is placed at `place(p)` once the camera is fitted.
 */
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
  // outside a render, the matrix that projects a label is updated by hand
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
    expect(moonPanel({ kind: '3d' }, tip(0)).shown()).toEqual(['y', 'z', 'Moon']);
    // the label of a Moon at the origin is clear of every title
    expect(moonPanel({ kind: '3d' }, () => [0, 0, 0]).shown()).toEqual(['x', 'y', 'z', 'Moon']);
  });
  it('is hidden under a 2d camera, where the Moon is on the row of the x title just left of it, and the y title and the ticks are kept', () => {
    // the disc of the Moon is 12 px left of the center of the x title, on its row. its label is set 7 px right of the disc,
    // over the title
    const beside = (p: any): [number, number, number] => {
      const v = p.view;
      const x = planeLabels(v, true, ['x', 'y']).find((l) => l.kind === 'title' && !l.rotate)!;
      return [v.x0 + ((x.x - 12) / v.w) * (v.x1 - v.x0), v.y0 + ((v.h - x.y) / v.h) * (v.y1 - v.y0), 0];
    };
    const { stage, p, shown } = moonPanel({ kind: '2d', plane: 'xy' }, beside);
    const items = stage.labelItems(p).filter((l: { hidden: boolean }) => !l.hidden);
    expect(items.filter((l: { kind?: string }) => l.kind === 'title').map((l: { text: string }) => l.text)).toEqual(['y']);
    expect(items.some((l: { kind?: string }) => l.kind === 'tick')).toBe(true);
    expect(shown()).toContain('Moon');
    expect(moonPanel({ kind: '2d', plane: 'xy' }, () => [5, 0.5, 0]).shown()).toEqual(expect.arrayContaining(['x', 'y', 'Moon']));
  });
  it('is shown when the label of the body is hidden, as for a body just below the bottom edge', () => {
    // the label of the Moon is centered 1 px below the edge, outside the panel, and its box is 1.5 px deep into the box of
    // the x title
    const below = (p: any): [number, number, number] => {
      const v = p.view;
      const x = planeLabels(v, true, ['x', 'y']).find((l) => l.kind === 'title' && !l.rotate)!;
      return [v.x0 + ((x.x - 12) / v.w) * (v.x1 - v.x0), v.y0 - (1 / v.h) * (v.y1 - v.y0), 0];
    };
    expect(moonPanel({ kind: '2d', plane: 'xy' }, below).shown()).toEqual(expect.arrayContaining(['x', 'y']));
    expect(moonPanel({ kind: '2d', plane: 'xy' }, below).shown()).not.toContain('Moon');
  });
  it('is found from boxes estimated from the text at 12 px, or 13 px for a title, turned with a rotated label', () => {
    expect(labelBox({ text: 'Moon', x: 100, y: 50 })).toEqual([100, 44, 128, 56]);
    expect(labelBox({ text: 'Moon', x: 100, y: 50, align: 'end' })).toEqual([72, 44, 100, 56]);
    // a title of one letter is 7 * 13 / 12 px long, and the rotated y title is set upward, centered on its point
    const along = (7 * 13) / 12;
    const near = (b: number[]) => b.map((v) => expect.closeTo(v, 12));
    expect(labelBox({ text: 'x', x: 200, y: 390, align: 'center', kind: 'title' })).toEqual(near([200 - along / 2, 383.5, 200 + along / 2, 396.5]));
    expect(labelBox({ text: 'y', x: 10, y: 200, align: 'center', rotate: true, kind: 'title' })).toEqual(near([3.5, 200 - along / 2, 16.5, 200 + along / 2]));
    expect(labelBox({ text: 'y', x: 10, y: 200, rotate: true })).toEqual([4, 193, 16, 200]);
    // two rows of text at 12 px are not overlapping when 12 px apart, and are overlapping when 11 px apart
    expect(labelsOverlap({ text: 'Moon', x: 100, y: 50 }, { text: 'x', x: 110, y: 62 })).toBe(false);
    expect(labelsOverlap({ text: 'Moon', x: 100, y: 50 }, { text: 'x', x: 110, y: 61 })).toBe(true);
    expect(labelsOverlap({ text: 'Moon', x: 100, y: 50 }, { text: 'x', x: 128, y: 50 })).toBe(false);
  });
});

describe('an axis title at the tip of an axis along the line of sight', () => {
  // the Moon is far from every tip, so that no title is hidden under its label
  const far = (): [number, number, number] => [10, 1, 1];
  it('is hidden under a 3d camera that looks down the z axis, at an elevation of 90, where the tip of z is beside the origin', () => {
    const { stage, p, shown } = moonPanel({ kind: '3d', keyframes: [{ at: 0, center: [5, 0.5, 0], width: 16, azimuth: -90, elevation: 90 }] }, far);
    stage.keyed3d(p, 0);
    p.camera.updateMatrixWorld();
    expect(shown()).toEqual(['x', 'y', 'Moon']);
  });
  it('is shown under a 3d camera that looks across the axis', () => {
    expect(moonPanel({ kind: '3d' }, far).shown()).toEqual(['x', 'y', 'z', 'Moon']);
  });
});

type Disc = { label: string; at: [number, number]; size?: number };

/**
 * A panel of `side` by `side` CSS pixels under a 2d camera, planned and fitted without WebGL. One trajectory is drawn from
 * (`box[0]`, `box[0]`) to (`box[1]`, `box[1]`), then one body layer per entry of `discs`, in their order, the axes with `axes`, and
 * the layers of `more`. With `show(width, x)`, the camera is moved to a window `width` wide around (x, 0).
 */
function discsPanel(discs: Disc[], box: [number, number], axes = false, more: Layer[] = [], side = 400) {
  const body = (at: [number, number]): [number, number, number] => [at[0], at[1], 0];
  const scene = baseScene({ version: '0.3', bodies: Object.fromEntries(discs.map((d, i) => [`b${i}`, { frame: 'a', position: body(d.at), label: d.label }])) });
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
    // outside a render, the matrix that projects a label is updated by hand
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

/** A panel of `discsPanel` at one world unit per pixel, in which a disc at (x, y) is drawn x px from the left edge and 200 - y px from the top edge. */
function pixelPanel(discs: Disc[], axes = false, more: Layer[] = []) {
  const panel = discsPanel(discs, [-200, 200], axes, more);
  panel.show(400, 200);
  return panel;
}

describe('the label of a body under the label of another body', () => {
  // the Saturn-Enceladus system of the circular restricted three-body problem at the mass ratio mu, in nondimensional units.
  // the libration points L1 and L2 are 0.004 from Enceladus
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
  it('is hidden when its disc is the smaller one, as L1 and L2 are beside Enceladus when the whole system is shown', () => {
    const { stage, shown } = system();
    expect(shown()).toEqual(['Saturn', 'Enceladus']);
    // the shown labels of the panel, as the renderer gives them
    expect(stage.labels('p1').map((l: { text: string }) => l.text)).toEqual(['Saturn', 'Enceladus']);
  });
  it('is shown again once the two do not overlap, as after a zoom to Enceladus, and is hidden again after a zoom out', () => {
    const { show, shown } = system();
    // 0.004 is 80 px of a window 0.02 wide, and the label of Enceladus ends 69 px right of its disc
    show(0.02, 1 - mu);
    expect(shown()).toEqual(['L1', 'L2', 'Enceladus']);
    show(2.64, 0);
    expect(shown()).toEqual(['Saturn', 'Enceladus']);
  });
  it('is hidden when the two discs have the same size and its body layer is the later one of the panel', () => {
    const discs = (first: number, second: number): Disc[] => [
      { label: 'first', at: [100, 0], size: first },
      { label: 'second', at: [110, 0], size: second },
    ];
    expect(pixelPanel(discs(4, 4)).shown()).toEqual(['first']);
    expect(pixelPanel(discs(4, 6)).shown()).toEqual(['second']);
    expect(pixelPanel(discs(6, 4)).shown()).toEqual(['first']);
  });
  it('is shown when the other label is hidden itself', () => {
    // the label AAAA ends 34 px right of its disc, over the label BBBB. the label CCCC overlaps only the label BBBB
    const { shown } = pixelPanel([
      { label: 'AAAA', at: [100, 0], size: 6 },
      { label: 'BBBB', at: [120, 0], size: 4 },
      { label: 'CCCC', at: [140, 0], size: 4 },
    ]);
    expect(shown()).toEqual(['AAAA', 'CCCC']);
  });
  it('is hidden as well where a label is set to the left of its disc, clear of the colorbars', () => {
    // the colorbars are 338 px to 392 px from the left edge. the label of a disc of size 8 at 334 px would start at 341 px.
    // it is set to end at 327 px instead, over the label of a disc at 300 px
    const bars = { header: 0, bars: { right: 10, top: 20, width: 50, height: 300 } };
    const items = (far: number) => {
      const { stage, p } = pixelPanel([
        { label: 'far', at: [300, 0], size: far },
        { label: 'near', at: [334, 0], size: 8 },
      ]);
      p.clearance = bars;
      return stage
        .labelItems(p)
        .filter((l: { hidden: boolean }) => !l.hidden)
        .map((l: { text: string; align?: string }) => [l.text, l.align ?? 'start']);
    };
    expect(items(4)).toEqual([['near', 'end']]);
    expect(items(10)).toEqual([['far', 'start']]);
    // two labels that are both set to the left are compared where they are drawn
    const stacked = pixelPanel([
      { label: 'above', at: [334, 5], size: 8 },
      { label: 'below', at: [334, 0], size: 8 },
    ]);
    stacked.p.clearance = bars;
    expect(stacked.shown()).toEqual(['above']);
  });
  it('does not hide an axis title while it is hidden itself', () => {
    // the label BB is over the x title, 10 px above the bottom edge. the label AA is over the label BB and clear of the x title
    const { stage, p } = pixelPanel(
      [
        { label: 'AA', at: [176, -180], size: 6 },
        { label: 'BB', at: [190, -190], size: 4 },
      ],
      true,
    );
    const items = stage.labelItems(p);
    const [x, aa, bb] = ['x', 'AA', 'BB'].map((text) => items.find((l: { text: string }) => l.text === text));
    expect([labelsOverlap(x, aa), labelsOverlap(x, bb), labelsOverlap(aa, bb)]).toEqual([false, true, true]);
    expect([x.hidden, aa.hidden, bb.hidden]).toEqual([false, false, true]);
  });
  it('returns once it is 2 px clear of the shown labels, so that it does not flicker at the edge of an overlap', () => {
    // the label A is 7 px long, and both labels start 5 px right of their discs, which are 8 world units apart. the label B
    // thus starts 3200 / width - 7 px right of the end of the label A in a window `width` wide
    const { show, shown } = pixelPanel([
      { label: 'A', at: [196, 0], size: 4 },
      { label: 'B', at: [204, 0], size: 4 },
    ]);
    // two labels 1 px apart are both shown as long as neither was hidden
    expect(shown()).toEqual(['A', 'B']);
    show(500, 200);
    expect(shown()).toEqual(['A']);
    show(400, 200);
    expect(shown()).toEqual(['A']);
    show(340, 200);
    expect(shown()).toEqual(['A', 'B']);
    show(400, 200);
    expect(shown()).toEqual(['A', 'B']);
  });
});

describe('a tick number under the label of a body', () => {
  // in a panel of `pixelPanel` with the axes, the x tick numbers 100, 200, and 300 are centered 28 px above the bottom edge, at
  // y = -172. the y tick column ends 44 px from the left edge
  const row = (l: { kind?: string; align?: string }) => l.kind === 'tick' && l.align === 'center';
  const ticks = (stage: any, p: any) =>
    stage
      .labelItems(p)
      .filter((l: { kind?: string; hidden: boolean }) => row(l) && !l.hidden)
      .map((l: { text: string }) => l.text);
  it('is hidden, as 100 of the x row under the label of Saturn just left of it, and the other ticks and the titles are kept', () => {
    const { stage, p, shown } = pixelPanel([{ label: 'Saturn', at: [90, -172], size: 4 }], true);
    expect(ticks(stage, p)).not.toContain('100');
    expect(ticks(stage, p)).toEqual(expect.arrayContaining(['200', '300']));
    expect(shown()).toEqual(expect.arrayContaining(['x', 'y', 'Saturn']));
    // the label of the panel's video frame is hidden as well
    expect(
      stage
        .labels('p1')
        .filter(row)
        .map((l: { text: string }) => l.text),
    ).toEqual(['200', '300']);
  });
  it('is hidden in the y column, as 0 under the label of L3 set over it', () => {
    const { stage, p } = pixelPanel([{ label: 'L3', at: [30, 0], size: 4 }], true);
    const zero = stage.labelItems(p).find((l: { kind?: string; text: string }) => l.kind === 'tick' && l.text === '0');
    expect(zero.hidden).toBe(true);
  });
  it('is shown when the label of the body is hidden itself, under the label of a larger disc', () => {
    // the label BB is over the tick 100. the label AA is over the label BB and clear of the tick
    const { stage, p, shown } = pixelPanel(
      [
        { label: 'AA', at: [80, -158], size: 6 },
        { label: 'BB', at: [94, -168], size: 4 },
      ],
      true,
    );
    expect(shown()).toContain('AA');
    expect(shown()).not.toContain('BB');
    expect(ticks(stage, p)).toContain('100');
  });
});

describe('a tick number under the text of a label layer', () => {
  const row = (l: { kind?: string; align?: string }) => l.kind === 'tick' && l.align === 'center';
  const ticks = (stage: any, p: any) =>
    stage
      .labelItems(p)
      .filter((l: { kind?: string; hidden: boolean }) => row(l) && !l.hidden)
      .map((l: { text: string }) => l.text);
  it('is hidden, as 0.5 of the x row under L5 at a point of a frame, in a panel 390 px wide (issue 113)', () => {
    // a window 2.02 wide is drawn at 193 px per unit. the text L5 thus starts 289 px from the left edge and is centered 362 px
    // from the top edge, over the tick number 0.5, which is centered at (291.5, 362)
    const l5: Layer = { kind: 'label', text: 'L5', at: { point: [0.488, -0.866, 0], frame: 'a' } };
    const { stage, p, show } = discsPanel([], [-1, 1], true, [l5], 390);
    show(2.02, 0);
    expect(ticks(stage, p)).toEqual(['−0.5', '0.0']);
    // the label of the panel's video frame is hidden as well
    expect(
      stage
        .labels('p1')
        .filter(row)
        .map((l: { text: string }) => l.text),
    ).toEqual(['−0.5', '0.0']);
  });
  it('is hidden under a text at a place on the screen, and under a text that its offset moves over it', () => {
    // in a panel of `pixelPanel`, the tick number 100 covers 89.5 px to 110.5 px of the row 372 px from the top edge
    const over = (layer: Layer) => {
      const { stage, p } = pixelPanel([], true, [layer]);
      return !ticks(stage, p).includes('100');
    };
    expect(over({ kind: 'label', text: 'L5', at: { screen: [0.25, 0.93] } })).toBe(true);
    // a text of 15 px that starts at 60 px ends before the tick number, and it is moved 30 px to the right by its offset
    expect(over({ kind: 'label', text: 'L5', at: { point: [60, -172, 0] } })).toBe(false);
    expect(over({ kind: 'label', text: 'L5', at: { point: [60, -172, 0] }, offset: [30, 0] })).toBe(true);
  });
  it('is shown while the text is not drawn, at an opacity of 0', () => {
    const { stage, p } = pixelPanel([], true, [{ kind: 'label', text: 'L5', at: { point: [100, -172, 0] }, opacity: 0 }]);
    expect(ticks(stage, p)).toEqual(['100', '200', '300']);
  });
  it('is found from a box estimated from the text, which follows the size, the alignment, the offset, and the box of the layer', () => {
    const at = { screen: [0, 0] as [number, number] };
    const near = (b: number[]) => b.map((v) => expect.closeTo(v, 9));
    // a text of two characters is 14 * 13 / 12 px long at the default size of 13 px, and 0.984 * 13 px tall
    const [w, h] = [(14 * 13) / 12, 0.984 * 13];
    expect(layerLabelBox({ kind: 'label', text: 'L5', at })).toEqual(near([0, -h / 2, w, h / 2]));
    expect(layerLabelBox({ kind: 'label', text: 'L5', at, align: 'end', baseline: 'bottom', offset: [4, -6] })).toEqual(near([4 - w, -6 - h, 4, -6]));
    // the pad of a box is 4 px by default
    expect(layerLabelBox({ kind: 'label', text: 'L5', at, size: 12, baseline: 'top', box: { fill: '#000000' } })).toEqual(near([-4, -4, 18, 0.984 * 12 + 4]));
    // the second line of a text is set 1.15 sizes below the first one, and the box is as wide as the longer line
    expect(layerLabelBox({ kind: 'label', text: 'L5\nEarth', at, size: 12, baseline: 'top' })).toEqual(near([0, 0, 35, (0.984 + 1.15) * 12]));
    // a subscript counts as its text, and a part that shows a value is left out
    expect(layerLabelBox({ kind: 'label', text: ['L', { sub: '5' }, { clock: 'time' }], at })).toEqual(near([0, -h / 2, w, h / 2]));
    expect(layerLabelBox({ kind: 'label', text: [{ clock: 'time' }], at })).toBeNull();
  });
});

describe('an axis title under the text of a label layer', () => {
  // in a panel of `pixelPanel` with the axes, the x title is centered at (200, 390), 10 px above the bottom edge
  const titles = (layer: Layer) => {
    const { stage, p } = pixelPanel([], true, [layer]);
    return stage
      .labelItems(p)
      .filter((l: { kind?: string; hidden: boolean }) => l.kind === 'title' && !l.hidden)
      .map((l: { text: string }) => l.text);
  };
  it('is hidden, as the x title under L5 written just left of its center, and the y title is kept', () => {
    expect(titles({ kind: 'label', text: 'L5', at: { point: [196, -190, 0] } })).toEqual(['y']);
    expect(titles({ kind: 'label', text: 'L5', at: { point: [196, -100, 0] } })).toEqual(['x', 'y']);
  });
  it('is shown while the text is not drawn, as for an anchor just below the bottom edge', () => {
    // the anchor is 2 px below the bottom edge, outside the plot, and the box of the text would be 0.9 px deep into the box of the x title
    expect(titles({ kind: 'label', text: 'L5', at: { point: [196, -202, 0] } })).toEqual(['x', 'y']);
  });
});

describe('the label of a body over the disc of another body', () => {
  it('is hidden when the other disc is the larger one, as L1 beside the Moon, and is shown over a smaller disc', () => {
    // the label L1 runs from 101 px to 115 px, over the disc of the Moon from 109 px to 115 px. the label of the Moon starts at 118 px
    const discs = (moon: number, l1: number): Disc[] => [
      { label: 'Moon', at: [112, 4], size: moon },
      { label: 'L1', at: [96, 0], size: l1 },
    ];
    expect(pixelPanel(discs(6, 4)).shown()).toEqual(['Moon']);
    expect(pixelPanel(discs(4, 6)).shown()).toEqual(['Moon', 'L1']);
  });
  it('is hidden when the two discs have the same size and its body layer is the later one of the panel', () => {
    const { shown } = pixelPanel([
      { label: 'Moon', at: [112, 4], size: 4 },
      { label: 'L1', at: [97, 0], size: 4 },
    ]);
    expect(shown()).toEqual(['Moon']);
  });
  it('returns once it is 2 px clear of the disc, so that it does not flicker at its edge', () => {
    // the label A ends 12 px right of its disc, 16 world units left of the center of a disc 10 px wide. in a window `width` wide around
    // x = 200, it ends 17 - 6400 / width px left of the edge of the disc
    const { show, shown } = pixelPanel([
      { label: 'B', at: [200, 0], size: 10 },
      { label: 'A', at: [184, 0], size: 4 },
    ]);
    expect(shown()).toEqual(['B']);
    show(340, 200);
    expect(shown()).toEqual(['B']);
    show(320, 200);
    expect(shown()).toEqual(['B', 'A']);
    show(370, 200);
    expect(shown()).toEqual(['B', 'A']);
    show(400, 200);
    expect(shown()).toEqual(['B']);
  });
});

describe('the revolutions of a reveal-none layer (revolutions)', () => {
  it('draw a pass each, where the revolutions coincide as where they do not, as the evaluator draws every revolution', () => {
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
    it(`is drawn from its own frame by a model matrix where the evaluator draws it, inside the fit, under a ${camera.kind} camera`, () => {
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
  it("is placed by the reference trajectory's clock of the geometry cache, not by a clock built on every frame", () => {
    const st = c.scene.initial;
    const { plan, layer, env } = grid(c.scene, st);
    const cached = geometry.readings(plan.reference!.set.id, st.clock.channel).clocks[plan.reference!.trajectory]!;
    const reading = vi.spyOn(cached, 'reading');
    const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
    for (let i = 0; i <= c.scene.clock.frame_count; i++) draw.place(env(progress(c.scene.clock.frame_count, i)), plan.reference);
    expect(reading).toHaveBeenCalledTimes(c.scene.clock.frame_count + 1);
    reading.mockRestore();
    draw.dispose();
  });
  it('is fitted by the corners of its box when the budget is passed, and only when it has more than 8 points', () => {
    // the grid has 8 points and the ring 5, hence a budget of 0 leaves the fit by their points
    const plan = planPanel(c.scene, geometry, c.scene.initial, 'p1');
    expect(fitBox(plan, geometry, 0)).toEqual(fitBox(plan, geometry));
    // a circle of 12 points turned by the reference trajectory's time is fitted by the corners of its box, whose images reach past the circle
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
    // the key at 5 s follows layer 1, whose set query does not match any set, hence the camera lacks a window from 2 s on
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
    // one loop lasts 8 s, hence the progress 0.125 is the time 1 s, before the first key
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
      // the page draws again once the decoding failed, so that the error is shown without a further frame
      expect(onChange).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows its image from the first frame of a scene whose arrays hold the bytes that an earlier scene decoded', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({}));
    try {
      const scene = baseScene({ version: '0.4', bodies: { moon: { frame: 'a', position: [0, 0, 0], image: 'moon' } } });
      scene.panels.main!.layers.push({ kind: 'body', body: 'moon' });
      const moon = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
      const arrays = (): MemoryArrays =>
        new MemoryArrays({ off: Uint32Array.of(0, 2), pos: { data: Float64Array.of(0, 0, 0, 10, 1, 1), shape: [2, 3] }, time: Float64Array.of(0, 1), moon });
      const ctx = { scene, geometry: new GeometryCache(scene, arrays()), shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
      const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), lastState: null, onChange: vi.fn(), retired: [] });
      const p = stage.panel('p1');
      p.rect = { x: 0, y: 0, w: 400, h: 400 };
      const point = (): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> => [...p.draws.values()].find((d) => 'point' in d).point;
      stage.replan(p, scene.initial);
      stage.advance(p, scene.initial, 0);
      expect(point().visible).toBe(false);
      await stage.ready();
      stage.advance(p, scene.initial, 0);
      const texture = point().material.map;
      expect([point().visible, texture instanceof THREE.Texture]).toEqual([true, true]);

      stage.setScene(scene, new GeometryCache(scene, arrays()), true);
      stage.replan(p, scene.initial);
      stage.advance(p, scene.initial, 0);
      expect(point().visible).toBe(true);
      expect(point().material.map).toBe(texture);
      expect(p.error).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
