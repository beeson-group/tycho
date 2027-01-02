import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { TRANSITION_MS, PanelAreaRenderer, Shared } from '../src/runtime/renderer';
import { withCamera } from '../src/runtime/state';
import type { Camera, CameraName, Scene, State } from '../src/scene';
import { baseScene, MemoryStore } from './helpers';

const END_TO_END = [
  [0, 0, 0],
  [10, 1, 1],
];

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
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), {
    ctx,
    panels: new Map(),
    retired: [],
    undrawn: [],
    lastState: null,
    transitions: false,
  });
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
  const ends = (): number[] => {
    const k = p.scene.scale;
    p.drawn.updateMatrixWorld();
    return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 1)].flatMap((v) => v.multiply(k).project(p.drawn).toArray().slice(0, 2));
  };
  const axes = () => [...p.draws.values()].find((d: { kind?: string }) => d.kind === 'axes');
  return { scene, stage, p, draw, choose, ends, axes };
}

const close = (values: number[], digits: number) => values.map((v) => expect.closeTo(v, digits));

describe('a panel whose camera was switched', () => {
  it('shows the chosen plane of its display frame, fitted to what it displays, with the axes of a 2d camera', () => {
    const { p, choose, axes } = panel({ kind: '3d' });
    expect(p.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect([p.view, axes().ticks]).toEqual([null, false]);
    choose('xz');
    expect(p.cameraSpec).toEqual({ kind: '2d', plane: 'xz' });
    expect(p.camera).toBeInstanceOf(THREE.OrthographicCamera);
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
  it('stretches what it displays only under the declared 3d camera', () => {
    const { p, choose } = panel({ kind: '3d', stretch: [1, 1, 5] });
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
    choose('xz');
    expect([p.scene.scale.toArray(), p.staticScene.scale.toArray()]).toEqual([
      [1, 1, 1],
      [1, 1, 1],
    ]);
    expect([p.view.y0, p.view.y1]).toEqual(close([-0.05, 1.05], 9));
    choose('3d');
    expect(p.scene.scale.toArray()).toEqual([1, 1, 5]);
  });
});

describe('the place of a camera before a switch', () => {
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
    expect(t.p.userMoved).toBe(true);
    t.choose('xz');
    t.choose('xy');
    expect(t.p.view).toEqual(moved);
    expect(t.p.userMoved).toBe(true);
    t.choose('3d');
    t.p.camera.position.set(7, 8, 9);
    t.p.camera.lookAt(t.p.target);
    t.p.userMoved = true;
    t.choose('yz');
    t.choose('3d');
    expect(t.p.camera.position.toArray()).toEqual(close([7, 8, 9], 9));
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
  it('displays the panel as the camera before the switch showed it, then in between, and then with the chosen camera', () => {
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
      t.choose(chosen === '3d' ? 'xy' : '3d');
      t.stage.runTransition(t.p, 3000);
      t.stage.runTransition(t.p, 3000 + TRANSITION_MS);
      t.choose(chosen);
      t.stage.runTransition(t.p, 5000);
      t.stage.runTransition(t.p, 5000 + TRANSITION_MS * 0.999);
      expect(t.ends(), at).toEqual(close(after, 2));
    }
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
});

describe('the zoom and the center of a camera through a switch', () => {
  const NAMES = ['3d', 'xy', 'xz', 'yz'] as const;
  const looked = (t: ReturnType<typeof panel>) => {
    const cam = t.p.camera;
    cam.updateMatrixWorld();
    const sight = cam.getWorldDirection(new THREE.Vector3());
    const target = t.p.controls?.target ?? t.p.target;
    const center = cam.position.clone().addScaledVector(sight, target.clone().sub(cam.position).dot(sight));
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const px = (v: THREE.Vector3) =>
      v
        .clone()
        .project(cam)
        .toArray()
        .slice(0, 2)
        .map((c, i) => (c * (i === 0 ? t.p.rect.w : t.p.rect.h)) / 2);
    const [a, b] = [px(center), px(center.clone().add(right))];
    return { center, scale: Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!), at: (v: THREE.Vector3) => px(v) };
  };
  const zoomAndPan = (t: ReturnType<typeof panel>, turn: boolean) => {
    const cam = t.p.camera;
    const target = t.p.target.clone().add(new THREE.Vector3(1.5, -0.25, 0.4));
    const offset = cam.position.clone().sub(t.p.target);
    if (turn) offset.applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.7).applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.3);
    if (cam instanceof THREE.PerspectiveCamera) offset.multiplyScalar(0.3);
    else cam.zoom *= 3.5;
    t.p.target.copy(target);
    cam.position.copy(target).add(offset);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    t.p.userMoved = true;
    t.stage.follow(t.p);
  };
  const pose = (t: ReturnType<typeof panel>) => [
    ...t.p.camera.position.toArray(),
    ...t.p.camera.quaternion.toArray(),
    ...t.p.target.toArray(),
    t.p.camera.zoom,
  ];

  for (const from of NAMES)
    for (const to of NAMES)
      if (from !== to)
        it(`keeps the point at the center and the pixels per unit at the target from ${from} to ${to}`, () => {
          const t = panel({ kind: '3d' });
          t.choose(from);
          zoomAndPan(t, from === '3d');
          const before = looked(t);
          t.choose(to);
          const after = looked(t);
          expect(after.scale).toBeCloseTo(before.scale, 6);
          expect(after.at(before.center)).toEqual(close([0, 0], 6));
        });

  for (const plane of ['xy', 'xz', 'yz'] as const) {
    it(`returns to the pose of a turned, zoomed, and panned 3d camera after ${plane} and back`, () => {
      const t = panel({ kind: '3d' });
      zoomAndPan(t, true);
      const start = pose(t);
      t.choose(plane);
      t.choose('3d');
      expect(pose(t)).toEqual(close(start, 6));
    });
    it(`returns to the view of a zoomed and panned ${plane} camera after 3d and back`, () => {
      const t = panel({ kind: '3d' });
      t.choose(plane);
      zoomAndPan(t, false);
      const start = pose(t);
      t.choose('3d');
      t.choose(plane);
      expect(pose(t)).toEqual(close(start, 6));
    });
  }

  it('shows the fit of each camera after Reset view, and the fit of the new camera after a switch from a camera that the user did not move', () => {
    const t = panel({ kind: '3d' });
    const home3d = pose(t);
    t.choose('xy');
    const homeXy = pose(t);
    t.choose('3d');
    expect(pose(t)).toEqual(close(home3d, 9));
    zoomAndPan(t, true);
    t.choose('xy');
    t.stage.refit('p1');
    t.draw(withCamera(t.scene, t.scene.initial, 'p1', 'xy'));
    expect(pose(t)).toEqual(close(homeXy, 9));
    t.choose('3d');
    expect(pose(t)).toEqual(close(home3d, 9));
  });
});

describe('a 3d camera whose switch widens it (rule camera-wide)', () => {
  const WIDTH = 4;
  const FAR = 50;
  const declared = (projection: 'perspective' | 'orthographic', width = WIDTH): Camera => ({
    kind: '3d',
    projection,
    keyframes: [{ at: 0, center: [1, 2, 3], width, azimuth: 20, elevation: 30 }],
    wide: { input: 'far', width: FAR },
  });
  const wide = (camera: Camera, on = false) => {
    const t = panel(camera, (scene) => (scene.inputs = { far: { kind: 'toggle', default: on } }));
    let state = t.scene.initial;
    const draw = (next: State, rect = t.p.rect) => {
      state = next;
      t.draw(state, rect);
      t.stage.keyed3d(t.p, 0);
    };
    draw(state);
    const flip = (value: boolean) => draw({ ...state, inputs: { ...state.inputs, far: value } });
    return { ...t, flip, choose: (name: CameraName) => draw(withCamera(t.scene, state, 'p1', name)), again: (rect = t.p.rect) => draw({ ...state }, rect) };
  };
  const seen = ({ p }: { p: any }) => {
    const { camera, target } = p;
    const width =
      camera instanceof THREE.PerspectiveCamera
        ? 2 * camera.position.distanceTo(target) * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect
        : (camera.right - camera.left) / camera.zoom;
    return { width, from: camera.position.clone().sub(target).normalize().toArray(), center: target.toArray() };
  };
  const near = (view: ReturnType<typeof seen>, width = view.width) => ({
    width: expect.closeTo(width, 6),
    from: close(view.from, 6),
    center: close(view.center, 6),
  });
  const turnAndZoom = ({ p }: { p: any }, factor: number) => {
    const offset = p.camera.position
      .clone()
      .sub(p.target)
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), 1);
    p.target.add(new THREE.Vector3(0.5, 0, 0));
    if (p.camera instanceof THREE.PerspectiveCamera) offset.multiplyScalar(factor);
    else p.camera.zoom /= factor;
    p.camera.position.copy(p.target).add(offset);
    p.camera.lookAt(p.target);
    p.camera.updateProjectionMatrix();
    p.userMoved = true;
  };

  for (const projection of ['perspective', 'orthographic'] as const) {
    it(`shows the wide view about the same center and from the same side, and the view before it again (${projection})`, () => {
      const t = wide(declared(projection));
      const home = seen(t);
      expect(home.width).toBeCloseTo(WIDTH, 6);
      t.flip(true);
      expect(seen(t)).toEqual(near(home, FAR));
      t.flip(false);
      expect(seen(t)).toEqual(near(home));

      turnAndZoom(t, 0.5);
      const moved = seen(t);
      t.flip(true);
      expect(seen(t)).toEqual(near(moved, FAR));
      expect(zoomed(t)).toBeCloseTo(1, 6);
      turnAndZoom(t, 0.1);
      t.flip(false);
      expect(seen(t)).toEqual(near(moved));
      t.flip(true);
      expect(seen(t)).toEqual(near(moved, FAR));
    });
  }
  const zoomed = ({ p }: { p: any }) => (p.camera instanceof THREE.PerspectiveCamera ? p.homeDistance / p.camera.position.distanceTo(p.target) : p.camera.zoom);

  it('returns to the view that belongs to its switch after a camera of a plane, also when the switch was set there', () => {
    const t = wide(declared('perspective'));
    turnAndZoom(t, 0.5);
    const moved = seen(t);
    t.flip(true);
    const out = seen(t);
    t.choose('xy');
    t.choose('3d');
    expect(seen(t)).toEqual(near(out));
    t.flip(false);
    expect(seen(t)).toEqual(near(moved));
    t.stage.refit('p1');
    t.choose('xy');
    t.flip(true);
    t.choose('3d');
    expect(seen(t).width).toBeCloseTo(FAR, 6);
  });
});
