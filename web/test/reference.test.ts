import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { evaluate } from '../src/evaluate/index';
import { TychoError } from '../src/errors';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { PanelAreaRenderer, planPanel, Shared } from '../src/runtime/renderer';
import type { Scene } from '../src/scene';
import { MemoryStore } from './helpers';

function referenceScene(revolutions: number, periodic: boolean): { scene: Scene; data: MemoryStore } {
  const scene = {
    format: 'tycho-scene',
    version: '0.6',
    frames: { f: {} },
    trajectory_sets: {
      timed: { frame: 'f', trajectories: 1, offsets: 'off', positions: 'pos', channels: { t: { array: 't' } }, periodic },
      untimed: { frame: 'f', trajectories: 1, offsets: 'off', positions: 'pos', periodic },
    },
    clock: { mode: 'fraction', channels: ['t'], frame_count: 8, revolutions },
    panels: {
      timed: { frame: 'f', reference: { sets: { set: 'timed' }, member: { index: 0 } }, layers: [] },
      untimed: { frame: 'f', reference: { sets: { set: 'untimed' }, member: { index: 0 } }, layers: [] },
    },
    initial: { clock: { channel: 't' }, panels: { p1: { panel: 'timed' } }, layout: { kind: 'panel', id: 'p1' } },
  } as unknown as Scene;
  const data = new MemoryStore()
    .add('off', [0, 3], 'uint32')
    .add('pos', [
      [0, 0, 0],
      [1, 0, 0],
      [0, 0, 0],
    ])
    .add('t', [0, 1, 2]);
  return { scene, data };
}

function rules(revolutions: number, periodic: boolean, panel: string): { evaluator: string | null; renderer: string | null } {
  const { scene, data } = referenceScene(revolutions, periodic);
  const state = { ...scene.initial, panels: { p1: { panel } } };
  const rule = (run: () => unknown) => {
    try {
      run();
      return null;
    } catch (e) {
      if (e instanceof TychoError) return e.rule;
      throw e;
    }
  };
  return { evaluator: rule(() => evaluate(scene, data, state, 0)), renderer: rule(() => planPanel(scene, new GeometryCache(scene, data), state, 'p1')) };
}

describe('the reference trajectory of a panel', () => {
  it('is accepted by the evaluator and the renderer when its set carries the clock channels', () => {
    expect(rules(1, false, 'timed')).toEqual({ evaluator: null, renderer: null });
  });

  it('is rejected by the evaluator and the renderer alike when its set lacks a clock channel (clock-channel-carried)', () => {
    expect(rules(1, false, 'untimed')).toEqual({ evaluator: 'clock-channel-carried', renderer: 'clock-channel-carried' });
  });

  it('is rejected by the evaluator and the renderer alike when the clock has two revolutions and its set is not periodic (revolutions)', () => {
    expect(rules(2, false, 'timed')).toEqual({ evaluator: 'revolutions', renderer: 'revolutions' });
    expect(rules(2, true, 'timed')).toEqual({ evaluator: null, renderer: null });
  });

  it('does not keep the evaluator from checking the revolutions of the clock before the frame index, when no set matches it (revolutions)', () => {
    const { scene, data } = referenceScene(2, true);
    scene.clock.mode = 'epoch';
    scene.panels.timed!.reference.sets = { tags: { none: 'x' } };
    for (const frameIndex of [0, 0.5]) expect(() => evaluate(scene, data, scene.initial, frameIndex)).toThrow(/epoch mode but has revolutions/);
  });
});

describe('a panel whose reference trajectory the renderer rejects', () => {
  it('is planned once for the state that breaks it, and keeps its margin, and on a choice that resolves it again, its zoom', () => {
    const { scene, data } = referenceScene(1, false);
    scene.trajectory_sets.timed!.tags = { kind: 'timed' };
    scene.trajectory_sets.untimed!.tags = { kind: 'untimed' };
    scene.inputs = { which: { kind: 'choice', values: ['timed', 'untimed'], default: 'timed', scope: 'shared' } };
    scene.panels.timed!.reference.sets = { tags: { kind: { input: 'which' } } };
    scene.panels.timed!.margin = { left: 0.25 };
    const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), {
      ctx: { scene, geometry: new GeometryCache(scene, data), shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() },
      gl: new Proxy({}, { get: (_, key) => () => (key === 'getContext' ? { flush: () => undefined } : undefined) }),
      panels: new Map(),
      retired: [],
      undrawn: [],
      lastState: null,
      transitions: false,
      size: { w: 0, h: 0, ratio: 0 },
      background: new THREE.Color(),
      cacheStatic: false,
      onChange: () => undefined,
    });
    const replan = vi.spyOn(stage, 'replan');
    const choose = (which: string) => ({ ...scene.initial, inputs: { which } });
    const timed = choose('timed');
    stage.renderAt(timed, 0, 400, 400, 1);
    const p = stage.panel('p1');
    p.camera.zoom = 2;
    p.userMoved = true;
    stage.renderAt(timed, 0, 400, 400, 1);
    const margin = p.rect;
    const untimed = choose('untimed');
    replan.mockClear();
    for (const q of [0, 0.25, 0.5]) expect(stage.renderAt(untimed, q, 400, 400, 1).get('p1')).toMatch(/lacks clock channels t/);
    expect([replan.mock.calls.length, p.rect]).toEqual([1, margin]);
    stage.renderAt(choose('timed'), 0, 400, 400, 1);
    expect([p.error, p.camera.zoom]).toEqual([null, 2]);
  });
});
