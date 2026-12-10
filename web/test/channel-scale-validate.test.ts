import { describe, expect, it } from 'vitest';
import { MemoryArrays } from '../src/container';
import { TychoError } from '../src/errors';
import { evaluate } from '../src/evaluate/index';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';

const EPOCH = { mode: 'epoch', channels: ['t'], frame_count: 5, range: [0, 2] };

const scene = (periodic = false, clock: object = EPOCH) =>
  ({
    format: 'tycho-scene',
    version: '0.5',
    frames: { ecl: {}, scaled: { parent: 'ecl', scale: { channel: 's' } } },
    trajectory_sets: {
      arc: { frame: 'scaled', trajectories: 1, offsets: 'o', positions: 'p', periodic, channels: { t: { array: 't' }, s: { array: 's' } } },
    },
    inputs: {},
    clock,
    panels: {
      v: {
        frame: 'ecl',
        reference: { sets: { set: 'arc' }, member: { index: 0 } },
        layers: [{ kind: 'trajectories', sets: { set: 'arc' }, members: 'all', reveal: 'grow', head: true }],
      },
    },
    initial: { inputs: {}, clock: { channel: 't' }, panels: { p1: { panel: 'v' } }, layout: { kind: 'panel', id: 'p1' } },
  }) as unknown as Scene;

const data = (s: number[]) =>
  new MemoryArrays({
    o: new Uint32Array([0, 3]),
    p: { data: new Float32Array([1, 0, 0, 1, 1, 0, 1, 2, 0]), shape: [3, 3] },
    t: new Float32Array([0, 1, 2]),
    s: new Float32Array(s),
  });

const refusal = (f: () => unknown): TychoError | null => {
  try {
    f();
  } catch (e) {
    if (e instanceof TychoError) return e;
    throw e;
  }
  return null;
};

describe('a frame scale taken from a channel (rule `origin`)', () => {
  it('is refused by validate when a sample is zero, before evaluate throws', () => {
    const e = refusal(() => validate(scene(), data([-1, 0, 1])));
    expect(e?.rule).toBe('origin');
    expect(e?.message).toContain('frame scaled');
    expect(e?.message).toContain('trajectory set arc');
  });

  it('is refused by validate when it changes sign between two samples', () => {
    const e = refusal(() => validate(scene(), data([-1, -0.5, 1])));
    expect(e?.rule).toBe('origin');
    expect(e?.message).toContain('frame scaled');
    expect(e?.message).toContain('trajectory set arc');
  });

  it('is refused when it is zero on another revolution of a periodic set', () => {
    expect(refusal(() => validate(scene(true, { mode: 'fraction', channels: ['t'], frame_count: 5, revolutions: 2 }), data([-2, -1.5, -1])))?.rule).toBe(
      'origin',
    );
  });

  it('passes validate and evaluate when every sample has one sign', () => {
    for (const s of [
      [1, 2, 3],
      [-3, -2, -1],
    ]) {
      expect(validate(scene(), data(s))).toEqual([]);
      for (let i = 0; i < 5; i++) expect(refusal(() => evaluate(scene(), data(s), scene().initial, i))).toBeNull();
    }
  });
});
