import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import { TychoError } from '../src/errors';
import {
  arrayReference,
  canonicalBytes,
  decodeLink,
  encodeLink,
  identifier,
  LINK_TEXT_LIMIT,
  read,
  resolveArray,
  sha256,
  validateObject,
  write,
  type TychoObject,
} from '../src/objects';
import { encodeTyd } from './helpers';

interface Vectors {
  identifiers: { name: string; object: TychoObject; valid: boolean; canonical: string; sha256: string; identifier: string }[];
  arrays: { name: string; dtype: 'float64'; values: number[] | number[][]; sha256: string; shape: number[] }[];
  refused: { name: string; text: string; rule: string }[];
  links: { name: string; link: string; objects: TychoObject[] }[];
  refused_links: { name: string; link: string; rule: string }[];
}

const VECTORS = JSON.parse(readFileSync(new URL('../../spec/objects/vectors.json', import.meta.url), 'utf8')) as Vectors;
const VALID = VECTORS.identifiers.filter((v) => v.valid).map((v) => v.object);

const ruleOf = async (f: () => unknown): Promise<string> => {
  try {
    await f();
  } catch (e) {
    if (e instanceof TychoError) return e.rule;
    throw e;
  }
  return 'no error';
};

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

describe('sha256', () => {
  it('gives the known answers of the empty message, "abc", and a message of two blocks', () => {
    const ascii = (s: string) => new TextEncoder().encode(s);
    expect(hex(sha256(ascii('')))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hex(sha256(ascii('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex(sha256(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('agrees with node:crypto on every length from 0 to 300 bytes', () => {
    const data = Uint8Array.from({ length: 300 }, (_, i) => (i * 131 + 7) % 256);
    for (let n = 0; n <= 300; n++) expect(hex(sha256(data.subarray(0, n)))).toBe(createHash('sha256').update(data.subarray(0, n)).digest('hex'));
  });
});

describe('identifiers', () => {
  it.each(VECTORS.identifiers)('$name', (v) => {
    expect(new TextDecoder().decode(canonicalBytes(v.object))).toBe(v.canonical);
    expect(hex(sha256(new TextEncoder().encode(v.canonical)))).toBe(v.sha256);
    expect(identifier(v.object)).toBe(v.identifier);
  });

  it.each(VECTORS.identifiers)('$name is valid only when its kind and its recipe are frozen', async (v) => {
    expect(await ruleOf(() => validateObject(v.object))).toEqual(v.valid ? 'no error' : expect.stringMatching(/^object-/));
  });

  it('do not depend on the blocks outside the recipe', () => {
    const obj = VALID[1]!;
    expect(identifier({ kind: obj.kind, recipe: obj.recipe })).toBe(identifier(obj));
    expect(identifier({ ...obj, parameters: { jacobi: 3 } })).toBe(identifier(obj));
  });

  it('refuse a value that JSON text cannot hold', async () => {
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: NaN } }))).toBe('object-canonical');
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: undefined } }))).toBe('object-canonical');
  });

  it('refuse an array with a hole or an undefined entry', async () => {
    const orbit = VALID[1]!;
    const holed = [...(orbit.recipe.state as number[])];
    delete holed[2];
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: holed } }))).toBe('object-canonical');
    expect(await ruleOf(() => validateObject({ ...orbit, recipe: { ...orbit.recipe, state: holed } }))).toBe('object-canonical');
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: [1, undefined] } }))).toBe('object-canonical');
    const family = VALID.find((v) => v.kind === 'family')!;
    const state = family.recipe.state as Record<string, unknown>;
    const shape = [1, 1, 6];
    delete shape[1];
    expect(await ruleOf(() => validateObject({ ...family, recipe: { ...family.recipe, state: { ...state, shape } } }))).toBe('object-canonical');
    expect(await ruleOf(() => validateObject({ ...family, samples: { x: { ...state, shape } } }))).toBe('object-array');
    expect(await ruleOf(() => write([{ ...VALID[0]!, source: { x: holed } }]))).toBe('object-envelope');
  });

  it.each([
    ['a typed array', Float64Array.from([1, 2])],
    ['a Map', new Map()],
    ['a Date', new Date(0)],
    ['a Number object', new Number(1)],
    ['an object with a prototype', Object.create({ a: 1 }) as object],
  ])('refuse %s, which is not a plain object', async (_name, value) => {
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: value } }))).toBe('object-canonical');
    expect(await ruleOf(() => write([{ ...VALID[0]!, source: { x: value } }]))).toBe('object-envelope');
  });

  it('refuse a typed array as the state of a periodic orbit, as pytycho refuses an ndarray', async () => {
    const orbit = VALID[1]!;
    const state = Float64Array.from(orbit.recipe.state as number[]);
    expect(await ruleOf(() => validateObject({ ...orbit, recipe: { ...orbit.recipe, state } }))).toBe('object-canonical');
  });

  it('accept an object without a prototype', () => {
    const recipe = Object.assign(Object.create(null) as Record<string, unknown>, VALID[0]!.recipe);
    expect(identifier({ kind: 'system', recipe })).toBe(identifier(VALID[0]!));
  });
});

describe('array references', () => {
  const arrays = VECTORS.arrays.map((v) => ({ data: Float64Array.from(v.values.flat()), shape: v.shape }));

  it.each(VECTORS.arrays.map((v, i) => [v.name, v, i] as const))('%s', (_, v, i) => {
    expect(arrayReference(arrays[i]!)).toEqual({ sha256: v.sha256, dtype: v.dtype, shape: v.shape });
  });

  it('resolve from a data container under their SHA-256', async () => {
    const refs = arrays.map((a) => arrayReference(a));
    const container = await Container.parse(
      encodeTyd(refs.map((r, i) => ({ name: r.sha256, dtype: 'float64', shape: r.shape, values: Array.from(arrays[i]!.data, (x) => x + 0) }))),
    );
    refs.forEach((r, i) => expect(Array.from(resolveArray(r, container).data)).toEqual(Array.from(arrays[i]!.data, (x) => x + 0)));
    expect(await ruleOf(() => resolveArray({ ...refs[0]!, shape: [18] }, container))).toBe('object-array');
    expect(await ruleOf(() => resolveArray({ ...refs[0]!, sha256: '0'.repeat(64) }, container))).toBe('object-array');
  });

  it.each([NaN, Infinity, -Infinity])('refuse %s', async (value) => {
    expect(await ruleOf(() => arrayReference(Float64Array.of(1, value)))).toBe('object-array');
  });

  it('keep an integer array and do not change the given array', () => {
    const array = Float32Array.of(-0, 2);
    expect(arrayReference(array)).toEqual(arrayReference(Float32Array.of(0, 2)));
    expect(Object.is(array[0], -0)).toBe(true);
    const integers = Int32Array.of(-1, 0, 3);
    expect(arrayReference(integers).sha256).toBe(createHash('sha256').update(new Uint8Array(integers.buffer)).digest('hex'));
  });

  it('refuse an array whose bytes do not match its SHA-256', async () => {
    const container = await Container.parse(encodeTyd([{ name: '0'.repeat(64), dtype: 'float64', shape: [3], values: [0, 0, 0] }]));
    expect(await ruleOf(() => resolveArray({ sha256: '0'.repeat(64), dtype: 'float64', shape: [3] }, container))).toBe('object-array');
  });
});

describe('.tyo files', () => {
  it.each(VECTORS.refused)('refuse $name', async (c) => {
    expect(await ruleOf(() => read(c.text))).toBe(c.rule);
    expect(await ruleOf(() => read(new TextEncoder().encode(c.text)))).toBe(c.rule);
  });

  it('are written and read back', async () => {
    const blob = write(VALID);
    expect(JSON.parse(await blob.text()).format).toBe('tycho-objects');
    expect(await read(blob)).toEqual(VALID);
  });

  it.each([
    ['an infinity', Infinity],
    ['a NaN', NaN],
    ['undefined', undefined],
    ['a function', () => 0],
    ['a nested NaN', [{ a: NaN }]],
  ])('are not written with %s in the block source', async (_name, value) => {
    const object = { ...VALID[0]!, source: { x: value } };
    expect(await ruleOf(() => write([object]))).toBe('object-envelope');
    expect(await ruleOf(() => encodeLink([object]))).toBe('object-envelope');
  });

  it('are not written with an object of a kind that is not frozen', async () => {
    expect(await ruleOf(() => write([VECTORS.identifiers[0]!.object]))).toBe('object-kind');
  });
});

describe('links', () => {
  it.each(VECTORS.links)('decode $name', async (c) => {
    expect(await decodeLink(c.link)).toEqual(c.objects);
  });

  it.each(VECTORS.refused_links)('refuse $name', async (c) => {
    expect(await ruleOf(() => decodeLink(c.link))).toBe(c.rule);
  });

  it('refuse a link whose inflated text is above the limit', async () => {
    const text = JSON.stringify({ format: 'tycho-objects', version: '1.0', objects: VALID.slice(0, 1) });
    const linkOf = async (size: number) => {
      const bytes = new TextEncoder().encode(text.padEnd(size));
      const packed = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
      return '#tyo=' + Buffer.from(packed).toString('base64url');
    };
    expect(await decodeLink(await linkOf(LINK_TEXT_LIMIT))).toEqual(VALID.slice(0, 1));
    expect(await ruleOf(async () => decodeLink(await linkOf(LINK_TEXT_LIMIT + 1)))).toBe('object-link');
    expect(LINK_TEXT_LIMIT).toBe(16 * 2 ** 20);
  });

  it('carry objects there and back', async () => {
    const link = await encodeLink(VALID);
    expect(link.startsWith('#tyo=')).toBe(true);
    expect(await decodeLink(`https://tycho.observer/o/${link}`)).toEqual(VALID);
  });
});

describe('limits', () => {
  const nested = (levels: number): unknown[] => {
    let value: unknown[] = [];
    for (let i = 1; i < levels; i++) value = [value];
    return value;
  };

  it('accept an object nested 64 levels deep in a file and refuse one level more', async () => {
    const blob = write([{ ...VALID[0]!, source: { x: nested(60) } }]);
    expect((await read(blob))[0]!.source!.x).toEqual(nested(60));
    expect(await ruleOf(() => validateObject({ ...VALID[0]!, source: { x: nested(61) } }))).toBe('object-envelope');
    expect(await ruleOf(() => validateObject({ ...VALID[0]!, source: { x: nested(100_000) } }))).toBe('object-envelope');
    expect(await ruleOf(() => canonicalBytes({ kind: 'x', recipe: { a: nested(100_000) } }))).toBe('object-canonical');
  });

  it('refuse a file nested 100,000 levels deep', async () => {
    const text = `{"format":"tycho-objects","version":"1.0","objects":[${'['.repeat(100_000)}${']'.repeat(100_000)}]}`;
    expect(await ruleOf(() => read(text))).toBe('object-json');
  });

  it.each([
    ['value', { source: { x: '\ud800' } }],
    ['key', { source: { '\udfff': 1 } }],
    ['name', { system: { primary: 'a\ud800' } }],
  ])('refuse a lone surrogate in a %s when objects are written', async (_name, block) => {
    const object = { ...VALID[0]!, ...block };
    expect(await ruleOf(() => validateObject(object))).toBe('object-envelope');
    expect(await ruleOf(() => write([object]))).toBe('object-envelope');
    expect(await ruleOf(() => encodeLink([object]))).toBe('object-envelope');
  });
});
