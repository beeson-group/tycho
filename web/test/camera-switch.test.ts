// Tests the renderer under Node, without WebGL, for a camera that was chosen with the camera switch of a panel (rule `camera-switch`).
// The tests are about the camera that a shown panel shows, the place that a camera returns to, and the transition between two cameras.
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { TRANSITION_MS, PanelAreaRenderer, Shared, shownCameraSpec } from '../src/runtime/renderer';
import { withCamera } from '../src/runtime/state';
import type { Camera, CameraName, Panel, Scene, State } from '../src/scene';
import { baseScene, MemoryStore } from './helpers';

const END_TO_END = [
  [0, 0, 0],
  [10, 1, 1],
];

/**
 * A panel of 400 by 400 CSS pixels under `camera` that draws one trajectory, from (0, 0, 0) to (10, 1, 1) unless `positions` are given, and
 * the axes, planned and fitted without WebGL. With `draw`, the panel is planned, fitted, and laid out for a state as in a frame. With `choose`, the same is done for the
 * camera `name` of the camera switch.
 */
function panel(camera: Camera | undefined, edit: (scene: Scene) => void = () => {}, positions = END_TO_END) {
  const scene = baseScene({ version: '0.6' });
  if (camera !== undefined) scene.panels.main!.camera = camera;
  scene.panels.main!.layers.push({ kind: 'axes' });
  edit(scene);
  const data = new MemoryStore()
    .add('off', [0, positions.length], 'uint32')
    .add('pos', positions)
    .add(
      'time',
      positions.map((_, i) => i / (positions.length - 1)),
    );
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), { ctx, panels: new Map(), retired: [], lastState: null, transitions: false });
  const p = stage.panel('p1');
  p.rect = { x: 0, y: 0, w: 400, h: 400 };
  let state: State = scene.initial;
  const draw = (next: State, rect = p.rect) => {
    state = next;
    stage.replan(p, state);
    const resized = rect.w !== p.rect.w || rect.h !== p.rect.h;
    p.rect = rect;
    if (p.needsFit || (resized && !p.userMoved)) stage.fit(p);
    else if (resized) stage.aspect(p);
    stage.follow(p);
  };
  const choose = (name: CameraName, rect = p.rect) => draw(withCamera(scene, state, 'p1', name), rect);
  draw(state);
  /** The two ends of the trajectory in normalized device coordinates, from -1 to 1 across and up the panel, as the panel is drawn. */
  const ends = (): number[] => {
    const k = p.scene.scale;
    p.drawn.updateMatrixWorld();
    return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 1)].flatMap((v) => v.multiply(k).project(p.drawn).toArray().slice(0, 2));
  };
  const axes = () => [...p.draws.values()].find((d: { kind?: string }) => d.kind === 'axes');
  return { scene, stage, p, draw, choose, ends, axes };
}

const close = (values: number[], digits: number) => values.map((v) => expect.closeTo(v, digits));

describe('the camera that a shown panel shows (rule camera-switch)', () => {
  const main = baseScene().panels.main!;
  it('is the declared camera, with its keyframes and its turn, when no other camera was chosen', () => {
    const turning: Panel = { ...main, camera: { kind: '3d', auto_rotate: 90 } };
    expect(shownCameraSpec(turning, { panel: 'main' })).toBe(turning.camera);
    expect(shownCameraSpec(turning, { panel: 'main', camera: '3d' })).toBe(turning.camera);
    const keyed: Panel = { ...main, camera: { kind: '2d', plane: 'xz', keyframes: [{ at: 0, center: [0, 0], width: 2 }] } };
    expect(shownCameraSpec(keyed, { panel: 'main', camera: 'xz' })).toBe(keyed.camera);
    expect(shownCameraSpec(main, { panel: 'main' })).toEqual({ kind: '2d', plane: 'xy' });
  });
  it('is a camera of the chosen name without keyframes otherwise, which keeps the aspect of a declared 2d camera', () => {
    const turning: Panel = { ...main, camera: { kind: '3d', auto_rotate: 90, up: 'y' } };
    expect(shownCameraSpec(turning, { panel: 'main', camera: 'yz' })).toEqual({ kind: '2d', plane: 'yz' });
    const keyed: Panel = { ...main, camera: { kind: '2d', plane: 'xz', aspect: 'free', keyframes: [{ at: 0, center: [0, 0], width: 2, height: 1 }] } };
    expect(shownCameraSpec(keyed, { panel: 'main', camera: 'xy' })).toEqual({ kind: '2d', plane: 'xy', aspect: 'free' });
    expect(shownCameraSpec(keyed, { panel: 'main', camera: '3d' })).toEqual({ kind: '3d' });
    expect(shownCameraSpec(main, { panel: 'main', camera: '3d' })).toEqual({ kind: '3d' });
  });
  it('has a free aspect in a plane along whose two axes the declared 3d camera stretches differently', () => {
    const stretched: Panel = { ...main, camera: { kind: '3d', stretch: [1, 1, 5] } };
    expect(shownCameraSpec(stretched, { panel: 'main', camera: 'xy' })).toEqual({ kind: '2d', plane: 'xy' });
    expect(shownCameraSpec(stretched, { panel: 'main', camera: 'xz' })).toEqual({ kind: '2d', plane: 'xz', aspect: 'free' });
    expect(shownCameraSpec(stretched, { panel: 'main', camera: 'yz' })).toEqual({ kind: '2d', plane: 'yz', aspect: 'free' });
  });
});

describe('a panel whose camera was switched', () => {
  it('shows the chosen plane of its display frame, fitted to what it draws, with the axes of a 2d camera', () => {
    const { p, choose, axes } = panel({ kind: '3d' });
    expect(p.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect([p.view, axes().ticks]).toEqual([null, false]);
    choose('xz');
    expect(p.cameraSpec).toEqual({ kind: '2d', plane: 'xz' });
    expect(p.camera).toBeInstanceOf(THREE.OrthographicCamera);
    // x is drawn across the panel and z up it, and the trajectory from (0, 0, 0) to (10, 1, 1) is as wide as the panel less the margin
    expect([p.view.x0, p.view.x1, p.view.y0, p.view.y1]).toEqual(close([-0.5, 10.5, -5, 6], 9));
    expect(axes().ticks).toBe(true);
    choose('yz');
    expect([p.view.x0, p.view.x1, p.view.y0, p.view.y1]).toEqual(close([-0.05, 1.05, -0.05, 1.05], 9));
  });
  it('shows a 3d camera over a declared 2d camera, and the declared camera again with its keyframes', () => {
    const keyed: Camera = { kind: '2d', keyframes: [{ at: 0, center: [5, 0.5], width: 4 }] };
    const { p, choose, axes } = panel(keyed);
    expect(axes().ticks).toBe(true);
    choose('3d');
    expect(p.cameraSpec).toEqual({ kind: '3d' });
    expect(p.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect([p.view, axes().ticks]).toEqual([null, false]);
    choose('xy');
    expect(p.cameraSpec).toBe(keyed);
  });
  it('stretches what it draws only under the declared 3d camera', () => {
    const { p, choose } = panel({ kind: '3d', stretch: [1, 1, 5] });
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
    choose('xz');
    expect([p.scene.scale.toArray(), p.staticScene.scale.toArray()]).toEqual([
      [1, 1, 1],
      [1, 1, 1],
    ]);
    // z is fitted separately under the free aspect
    expect([p.view.y0, p.view.y1]).toEqual(close([-0.05, 1.05], 9));
    choose('3d');
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
  });
});

describe('what a panel draws in the plane of its camera, after a switch', () => {
  /** The fill of the trajectories layer of a panel, as the corners of its triangles. */
  const fill = ({ p, stage, scene }: ReturnType<typeof panel>): number[][] => {
    stage.advance(p, scene.initial, 0);
    const draw = [...p.draws.values()].find((d: { fill?: THREE.Mesh | null }) => d.fill != null);
    const position = draw.fill.geometry.getAttribute('position');
    const count = draw.fill.geometry.drawRange.count;
    return Array.from({ length: count }, (_, i) => [position.getX(i), position.getY(i), position.getZ(i)]);
  };
  it('lays the fill of a trajectory that is not revealed out in the chosen plane', () => {
    const t = panel({ kind: '2d' }, (scene) => Object.assign(scene.panels.main!.layers[0]!, { fill: {} }));
    // the fill reaches from the trajectory from (0, 0, 0) to (10, 1, 1) down to y = 0 in the plane xy
    const xy = fill(t);
    expect(xy.length).toBeGreaterThan(0);
    expect([Math.max(...xy.map((v) => v[1]!)), Math.max(...xy.map((v) => Math.abs(v[2]!)))]).toEqual([1, 0]);
    t.choose('xz');
    const xz = fill(t);
    expect([Math.max(...xz.map((v) => Math.abs(v[1]!))), Math.max(...xz.map((v) => v[2]!))]).toEqual([0, 1]);
  });
  it('measures a dash along the chosen plane under a free aspect', () => {
    // the trajectory is 10 long along x, and 1 along y and along z, hence the planes xy and xz show it at the same aspect
    const bent = [
      [0, 0, 0],
      [5, 1, 0],
      [10, 0, 1],
    ];
    const t = panel({ kind: '2d', aspect: 'free' }, (scene) => Object.assign(scene.panels.main!.layers[0]!, { dash: [4, 2] }), bent);
    const { p, stage, scene } = t;
    /** The arclength at the end of the trajectory, in which the axis up the screen is scaled to the pixels of the axis across it, after a frame. */
    const length = (): number => {
      stage.advance(p, scene.initial, 0);
      const draw = [...p.draws.values()].find((d: { src?: { dist: Float32Array | null } }) => d.src?.dist != null);
      const ortho = p.camera as THREE.OrthographicCamera;
      draw.setPixels(p.rect.w / ((ortho.right - ortho.left) / ortho.zoom), p.rect.h / ((ortho.top - ortho.bottom) / ortho.zoom));
      return draw.src.dist[2];
    };
    // a step of 1 up the screen is as long as a step of 10 across it
    expect(length()).toBeCloseTo(Math.hypot(5, 10, 0) + Math.hypot(5, 10, 1), 4);
    t.choose('xz');
    expect(length()).toBeCloseTo(Math.hypot(5, 1, 0) + Math.hypot(5, 1, 10), 4);
  });
  it('keeps the draw of a trajectories layer with a dash or a fill through a switch that leaves what the draw holds as it is', () => {
    const trajectories = ({ p }: ReturnType<typeof panel>) => [...p.draws.values()].find((d: object) => 'setPixels' in d);
    // under an equal aspect, a dash is measured along the trajectory in three dimensions, whatever the camera
    const dashed = panel({ kind: '2d' }, (scene) => Object.assign(scene.panels.main!.layers[0]!, { dash: [4, 2] }));
    const dash = trajectories(dashed);
    for (const name of ['xz', '3d', 'yz', 'xy'] as const) {
      dashed.choose(name);
      expect(trajectories(dashed), name).toBe(dash);
    }
    // a fill is laid out in the plane xy under a 3d camera as well
    const filled = panel({ kind: '2d' }, (scene) => Object.assign(scene.panels.main!.layers[0]!, { fill: {} }));
    const fillXy = trajectories(filled);
    filled.choose('3d');
    expect(trajectories(filled)).toBe(fillXy);
    filled.choose('xz');
    expect(trajectories(filled)).not.toBe(fillXy);
  });
});

describe('the place of a camera before a switch', () => {
  /** Pans and zooms the 2d camera of a panel as the viewer does, and returns the rectangle that is shown afterward. */
  const move = ({ p, stage }: ReturnType<typeof panel>) => {
    p.camera.position.x += 3;
    p.camera.zoom = 2;
    p.camera.updateProjectionMatrix();
    p.userMoved = true;
    stage.follow(p);
    return { ...p.view };
  };
  it('is returned to after a switch to another camera and back', () => {
    const t = panel({ kind: '2d' });
    const moved = move(t);
    t.choose('3d');
    expect(t.p.userMoved).toBe(false);
    t.choose('xz');
    t.choose('xy');
    expect(t.p.view).toEqual(moved);
    expect(t.p.userMoved).toBe(true);
    // the place of a 3d camera is kept as well
    t.choose('3d');
    t.p.camera.position.set(7, 8, 9);
    t.p.userMoved = true;
    t.choose('yz');
    t.choose('3d');
    expect(t.p.camera.position.toArray()).toEqual([7, 8, 9]);
  });
  it('keeps one unit as long across as up the panel when the panel was resized in between', () => {
    const t = panel({ kind: '2d' });
    const moved = move(t);
    t.choose('xz', { x: 0, y: 0, w: 800, h: 400 });
    t.choose('xy');
    const v = t.p.view;
    expect([v.y0, v.y1]).toEqual([moved.y0, moved.y1]);
    expect(v.x1 - v.x0).toBeCloseTo(2 * (moved.x1 - moved.x0), 9);
  });
  it('is the fit for a camera that the user did not move', () => {
    const t = panel({ kind: '2d' });
    const fitted = { ...t.p.view };
    t.choose('xz');
    move(t);
    t.choose('xy');
    expect(t.p.view).toEqual(fitted);
    expect(t.p.userMoved).toBe(false);
  });
  it('is forgotten by Reset view, by another declared panel, and by a scene that is shown without its views kept', () => {
    const forgets = (act: (t: ReturnType<typeof panel>) => void) => {
      const t = panel({ kind: '2d' }, (scene) => {
        scene.panels.other = { ...scene.panels.main!, camera: { kind: '2d' } };
      });
      const fitted = { ...t.p.view };
      move(t);
      t.choose('xz');
      act(t);
      t.choose('xy');
      expect(t.p.view).toEqual(fitted);
    };
    forgets((t) => t.stage.refit('p1'));
    forgets((t) => {
      const shows = (declared: string): State => ({ ...t.scene.initial, panels: { p1: { panel: declared } } });
      t.draw(shows('other'));
      t.draw(shows('main'));
      t.choose('xz');
    });
    forgets((t) => {
      const next = structuredClone(t.scene);
      t.stage.setScene(next, t.stage.ctx.geometry, false);
      t.draw(withCamera(next, next.initial, 'p1', 'xz'));
    });
  });
  it('stays through a scene that is shown with its views kept, unless the panel has another camera in this scene', () => {
    const shown = (edit: (next: Scene) => void) => {
      const t = panel({ kind: '2d' });
      const moved = move(t);
      t.choose('xz');
      const next = structuredClone(t.scene);
      edit(next);
      t.stage.setScene(next, t.stage.ctx.geometry, true);
      t.draw(withCamera(next, next.initial, 'p1', 'xz'));
      t.draw(withCamera(next, next.initial, 'p1', 'xy'));
      return { t, moved };
    };
    const same = shown(() => {});
    expect([same.t.p.view, same.t.p.userMoved]).toEqual([same.moved, true]);
    const other = shown((next) => {
      next.panels.main!.camera = { kind: '2d', aspect: 'free' };
    });
    expect([other.t.p.view, other.t.p.userMoved]).not.toEqual([other.moved, true]);
    expect(other.t.p.userMoved).toBe(false);
  });
});

describe('the transition of the camera switch', () => {
  it('draws the panel as the camera before the switch showed it, then in between, and then with the chosen camera', () => {
    for (const [declared, chosen, digits] of [
      [{ kind: '2d' }, '3d', 2],
      [{ kind: '3d' }, 'xz', 9],
      [{ kind: '2d' }, 'yz', 2],
      [{ kind: '3d', stretch: [1, 1, 5] }, 'xz', 9],
      [{ kind: '2d', aspect: 'free' }, '3d', 2],
    ] as const) {
      const at = `${JSON.stringify(declared)} to ${chosen}`;
      const t = panel(declared as Camera);
      t.stage.transitions = true;
      const before = t.ends();
      t.choose(chosen);
      expect(t.p.transition, at).not.toBeNull();
      t.stage.runTransition(t.p, 1000);
      expect(t.ends(), at).toEqual(close(before, digits));
      t.stage.runTransition(t.p, 1000 + TRANSITION_MS / 2);
      const between = t.ends();
      expect(between.every(Number.isFinite), at).toBe(true);
      t.stage.runTransition(t.p, 1000 + TRANSITION_MS);
      expect(t.p.transition, at).toBeNull();
      expect(t.p.drawn, at).toBe(t.p.camera);
      const after = t.ends();
      expect(between, at).not.toEqual(close(before, 3));
      expect(between, at).not.toEqual(close(after, 3));
      // the picture just before the end of a transition is close to the picture at its end
      t.choose(chosen === '3d' ? 'xy' : '3d');
      t.stage.runTransition(t.p, 3000);
      t.stage.runTransition(t.p, 3000 + TRANSITION_MS);
      t.choose(chosen);
      t.stage.runTransition(t.p, 5000);
      t.stage.runTransition(t.p, 5000 + TRANSITION_MS * 0.999);
      expect(t.ends(), at).toEqual(close(after, 2));
    }
  });
  it('starts a second switch from the picture that was drawn last', () => {
    const t = panel({ kind: '2d' });
    t.stage.transitions = true;
    t.choose('3d');
    t.stage.runTransition(t.p, 1000);
    t.stage.runTransition(t.p, 1000 + TRANSITION_MS / 2);
    const between = t.ends();
    t.choose('xz');
    t.stage.runTransition(t.p, 2000);
    expect(t.ends()).toEqual(close(between, 9));
  });
  it('hides the labels of the panel while it runs', () => {
    const t = panel({ kind: '3d' });
    t.stage.transitions = true;
    t.choose('xy');
    t.stage.runTransition(t.p, 1000);
    expect(t.stage.labelItems(t.p)).toEqual([]);
    t.stage.runTransition(t.p, 1000 + TRANSITION_MS);
    expect(t.stage.labelItems(t.p).length).toBeGreaterThan(0);
  });
  it('does not run without the option, for another declared panel, or before the camera was fitted', () => {
    const still = panel({ kind: '2d' });
    still.choose('3d');
    expect(still.p.transition).toBeNull();
    const other = panel({ kind: '2d' }, (scene) => {
      scene.panels.other = { ...scene.panels.main!, camera: { kind: '3d' } };
    });
    other.stage.transitions = true;
    other.draw({ ...other.scene.initial, panels: { p1: { panel: 'other' } } });
    expect(other.p.transition).toBeNull();
    const unfitted = panel({ kind: '2d' });
    unfitted.stage.transitions = true;
    unfitted.p.needsFit = true;
    unfitted.choose('3d');
    expect(unfitted.p.transition).toBeNull();
  });
  it('draws each frame with its own camera, without the texts that the camera of the panel places, and asks for the next frame', () => {
    const t = panel({ kind: '2d' }, (scene) => scene.panels.main!.layers.push({ kind: 'label', text: 'A', at: { point: [5, 0.5, 0] } }));
    // a WebGL renderer that only records the camera of each draw
    const cameras: THREE.Camera[] = [];
    const record = { render: (_: THREE.Object3D, camera: THREE.Camera) => void cameras.push(camera) };
    const gl = new Proxy(record, { get: (target, key) => (key === 'render' ? target.render : () => undefined) });
    let asked = 0;
    Object.assign(t.stage, {
      gl,
      size: { w: 0, h: 0, ratio: 0 },
      background: new THREE.Color(),
      cacheStatic: false,
      transitions: true,
      onChange: () => asked++,
    });
    const now = vi.spyOn(performance, 'now');
    /** Draws a frame of the whole panel area at the time `at` in milliseconds, and returns the cameras of its draws and what was placed over the panel. */
    const frame = (state: State, at: number) => {
      now.mockReturnValue(at);
      cameras.length = 0;
      asked = 0;
      t.stage.renderAt(state, 0, 400, 400, 1);
      return { cameras: [...new Set(cameras)], labels: t.stage.labels('p1').length, texts: t.stage.paintInfo('p1').labels.length, asked };
    };
    try {
      expect(frame(t.scene.initial, 0)).toEqual({ cameras: [t.p.camera], labels: expect.any(Number), texts: 1, asked: 0 });
      const xz = withCamera(t.scene, t.scene.initial, 'p1', 'xz');
      const first = frame(xz, 1000);
      expect(t.p.transition).not.toBeNull();
      expect(first).toEqual({ cameras: [t.p.transition.camera], labels: 0, texts: 0, asked: 1 });
      expect(frame(xz, 1000 + TRANSITION_MS / 2)).toEqual(first);
      const last = frame(xz, 1000 + TRANSITION_MS);
      expect(t.p.transition).toBeNull();
      expect(last.cameras).toEqual([t.p.camera]);
      expect(last.labels).toBeGreaterThan(0);
      expect([last.texts, last.asked]).toEqual([1, 0]);
    } finally {
      now.mockRestore();
    }
  });
  it('ends when the user moves the camera, and not when the camera is fitted', () => {
    const t = panel({ kind: '2d' });
    const listens = { addEventListener() {}, removeEventListener() {} };
    let asked = 0;
    Object.assign(t.stage, { transitions: true, onChange: () => asked++ });
    // the controls of a camera are made only for a panel with an element, which here takes their listeners and never calls them
    t.p.element = { ...listens, ownerDocument: listens, style: {} };
    t.choose('3d');
    t.stage.runTransition(t.p, 1000);
    t.stage.runTransition(t.p, 1000 + TRANSITION_MS / 2);
    // the fit of the chosen camera moved it through its controls
    expect([t.p.transition === null, t.p.userMoved, t.p.drawn === t.p.camera, asked]).toEqual([false, false, false, 0]);
    t.p.controls.rotateLeft(0.4);
    t.p.controls.update();
    expect([t.p.transition, t.p.userMoved, t.p.drawn === t.p.camera, asked]).toEqual([null, true, true, 1]);
    expect(t.p.scene.scale.toArray()).toEqual([1, 1, 1]);
  });
});
