import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { MemoryArrays, type ArrayInput, type Dtype, type TypedArray } from '../src/container';
import { TychoError } from '../src/errors';
import { validate } from '../src/validate';
import { baseScene } from './helpers';

const rule = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof TychoError) return e.rule;
    throw e;
  }
  return 'no error';
};

const TYPED: Record<Dtype, TypedArray> = {
  int8: Int8Array.of(-1, 2),
  uint8: Uint8Array.of(1, 2),
  int16: Int16Array.of(-1, 2),
  uint16: Uint16Array.of(1, 2),
  int32: Int32Array.of(-1, 2),
  uint32: Uint32Array.of(1, 2),
  float32: Float32Array.of(0.5, 2),
  float64: Float64Array.of(0.5, 2),
};

/** The arrays of `baseScene`: one trajectory of `n` samples along the x axis. */
const baseArrays = (n = 3): Record<string, ArrayInput> => ({
  off: Uint32Array.of(0, n),
  pos: { data: Float64Array.from({ length: 3 * n }, (_, i) => (i % 3 === 0 ? i / 3 : 0)), shape: [n, 3] },
  time: Float64Array.from({ length: n }, (_, i) => i),
});

describe('arrays in memory', () => {
  it('reads a typed array as an array of one dimension, with the dtype of the typed array, without a copy', () => {
    const store = new MemoryArrays(TYPED);
    expect(store.names()).toEqual(Object.keys(TYPED));
    for (const [dtype, data] of Object.entries(TYPED)) {
      const a = store.array(dtype);
      expect([a.name, a.dtype, a.shape]).toEqual([dtype, dtype, [2]]);
      expect(a.data).toBe(data);
    }
  });

  it('reads the elements of an array of more dimensions with its shape, without a copy', () => {
    const data = Float32Array.of(1, 2, 3, 4, 5, 6);
    const store = new MemoryArrays({ grid: { data, shape: [2, 3] }, empty: { data: new Float64Array(0), shape: [0, 3] } });
    expect([store.array('grid').dtype, store.array('grid').shape]).toEqual(['float32', [2, 3]]);
    expect(store.array('grid').data).toBe(data);
    expect(store.array('empty').shape).toEqual([0, 3]);
  });

  it('reads a typed array over a part of a larger buffer where it is', () => {
    const memory = new Float64Array(8).map((_, i) => i);
    const part = new Float64Array(memory.buffer, 16, 4);
    const a = new MemoryArrays({ v: part }).array('v');
    memory[3] = 30;
    expect(Array.from(a.data)).toEqual([2, 30, 4, 5]);
  });

  it('rejects a value that is not a typed array of a dtype of the format (array-dtype)', () => {
    for (const bad of [[1, 2], new DataView(new ArrayBuffer(8)), new Uint8ClampedArray(2), new BigInt64Array(2), new ArrayBuffer(8), null, 7, {}]) {
      expect(rule(() => new MemoryArrays({ a: bad as never }))).toBe('array-dtype');
      expect(rule(() => new MemoryArrays({ a: { data: bad as never, shape: [2] } }))).toBe('array-dtype');
    }
  });

  it('rejects a shape that is not a nonempty list of counts, and a shape that the elements do not fill (array-keys)', () => {
    const data = new Float64Array(6);
    for (const shape of [[], [2.5, 2], [-6], 'six', undefined, [4], [2, 2], [3, 2, 2]]) {
      expect(rule(() => new MemoryArrays({ a: { data, shape: shape as never } }))).toBe('array-keys');
    }
    // a shape with a hole, which every and reduce skip
    expect(rule(() => new MemoryArrays({ a: { data: new Float64Array(1), shape: new Array(1) } }))).toBe('array-keys');
  });

  it('reads the dtype of a typed array of another realm, and of one whose own Symbol.toStringTag names another dtype', () => {
    const data = Object.defineProperty(new Float32Array(2), Symbol.toStringTag, { value: 'Uint32Array' });
    expect(new MemoryArrays({ a: data }).array('a').dtype).toBe('float32');
    expect(new MemoryArrays({ a: runInNewContext('new Float64Array(2)') }).array('a').dtype).toBe('float64');
  });

  it('rejects arrays that are not an object (container), and names the array that the arrays lack (trajectory-set)', () => {
    expect(rule(() => new MemoryArrays(null as never))).toBe('container');
    expect(rule(() => new MemoryArrays([new Float64Array(1)] as never).array('1'))).toBe('container');
    const store = new MemoryArrays({});
    expect(store.has('pos')).toBe(false);
    expect(() => store.array('pos')).toThrow(/lack array "pos"/);
    expect(rule(() => store.array('pos'))).toBe('trajectory-set');
  });

  it('takes arrays over those of another store, which stays as it was', () => {
    const base = new MemoryArrays(baseArrays());
    const time = Float64Array.of(5, 6, 7);
    const next = new MemoryArrays({ time, extra: Int8Array.of(1) }, base);
    expect(next.names()).toEqual(['off', 'pos', 'time', 'extra']);
    expect(next.array('time').data).toBe(time);
    expect(next.array('pos')).toBe(base.array('pos'));
    expect(base.names()).toEqual(['off', 'pos', 'time']);
    expect(Array.from(base.array('time').data)).toEqual([0, 1, 2]);
  });

  it('is validated against a scene as a data container is', () => {
    const scene = baseScene();
    expect(validate(scene, new MemoryArrays(baseArrays()))).toEqual([]);
    expect(rule(() => validate(scene, new MemoryArrays({ ...baseArrays(), pos: new Float64Array(9) })))).toBe('trajectory-set');
    expect(rule(() => validate(scene, new MemoryArrays({ ...baseArrays(), off: Float64Array.of(0, 3) })))).toBe('trajectory-set');
    expect(rule(() => validate(scene, new MemoryArrays({ ...baseArrays(), time: Float64Array.of(0, 2, 1) })))).toBe('monotone-clock-channel');
    expect(rule(() => validate(scene, new MemoryArrays({ off: Uint32Array.of(0, 3) })))).toBe('trajectory-set');
  });
});
