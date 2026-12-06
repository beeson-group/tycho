import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/evaluate/index';
import { TychoError } from '../src/errors';
import { GeometryCache } from '../src/runtime/geometry';
import { planPanel } from '../src/runtime/renderer';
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
});
