import { fail, TychoError } from './errors.js';

/** The dtype of an array of the data container, i.e. the type of its elements. */
export type Dtype = 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64';

/** The typed array of each {@link Dtype}, e.g. a `Float64Array` for `float64`. */
export type TypedArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

/**
 * One named array, with its elements flat in C order (rule `c-order`), i.e. one row after another with the last index varying fastest,
 * its shape, and its dtype.
 */
export interface DataArray {
  readonly name: string;
  readonly dtype: Dtype;
  readonly shape: readonly number[];
  readonly data: TypedArray;
}

/**
 * The arrays that {@link validate} and {@link evaluate} read, through `has` and `array`, which throws for a missing name. Arrays in memory
 * can implement it, so that a scene is evaluated without a data.tyd.
 */
export interface DataStore {
  has(name: string): boolean;
  array(name: string): DataArray;
}

/** An array stored as its little-endian bytes in C order, at the byte `offset` in the payload, i.e. in the part of the file that follows the header. */
export interface RawArrayInfo {
  dtype: Dtype;
  shape: number[];
  encoding: 'raw';
  offset: number;
  length: number;
}

/** An array stored in chunks of `chunk_rows` rows, each an `[offset, length]` in the payload (rule `shuffle-delta-deflate`). */
export interface EncodedArrayInfo {
  dtype: Dtype;
  shape: number[];
  encoding: 'shuffle-delta-deflate';
  chunk_rows: number;
  chunks: [number, number][];
}

/** How one array is stored (rule `container`): its dtype, its shape, and its encoding, with the place of its bytes in the payload. */
export type ArrayInfo = RawArrayInfo | EncodedArrayInfo;

/** The parsed JSON header of a data container, whose `arrays` give the {@link ArrayInfo} of each array. */
export interface DataHeader {
  format: 'tycho-data';
  version: 2;
  generator?: string;
  meta?: Record<string, unknown>;
  arrays: Record<string, ArrayInfo>;
}

/** The version of the data container that this runtime reads. */
export const DATA_VERSION = 2;
const MAGIC = [...'TYCD'].map((c) => c.charCodeAt(0));
const PREAMBLE = 12;
const ARRAY_KEYS: Record<string, Set<string>> = {
  raw: new Set(['dtype', 'shape', 'encoding', 'offset', 'length']),
  'shuffle-delta-deflate': new Set(['dtype', 'shape', 'encoding', 'chunk_rows', 'chunks']),
};

type TypedArrayConstructor = {
  new (buffer: ArrayBufferLike, byteOffset: number, length: number): TypedArray;
  new (length: number): TypedArray;
  readonly BYTES_PER_ELEMENT: number;
  readonly name: string;
};

const CONSTRUCTORS: Record<Dtype, TypedArrayConstructor> = {
  int8: Int8Array,
  uint8: Uint8Array,
  int16: Int16Array,
  uint16: Uint16Array,
  int32: Int32Array,
  uint32: Uint32Array,
  float32: Float32Array,
  float64: Float64Array,
};

const LITTLE_ENDIAN_HOST = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function isDtype(s: unknown): s is Dtype {
  return typeof s === 'string' && Object.hasOwn(CONSTRUCTORS, s);
}

export function itemSize(dtype: Dtype): number {
  return CONSTRUCTORS[dtype].BYTES_PER_ELEMENT;
}

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

function copyLittleEndian(bytes: DataView, byteOffset: number, count: number, dtype: Dtype): TypedArray {
  const out = new CONSTRUCTORS[dtype](count);
  const size = itemSize(dtype);
  const read: (o: number) => number = {
    int8: (o: number) => bytes.getInt8(o),
    uint8: (o: number) => bytes.getUint8(o),
    int16: (o: number) => bytes.getInt16(o, true),
    uint16: (o: number) => bytes.getUint16(o, true),
    int32: (o: number) => bytes.getInt32(o, true),
    uint32: (o: number) => bytes.getUint32(o, true),
    float32: (o: number) => bytes.getFloat32(o, true),
    float64: (o: number) => bytes.getFloat64(o, true),
  }[dtype];
  for (let i = 0; i < count; i++) out[i] = read(byteOffset + i * size);
  return out;
}

const reportedOnReadableSide = (): void => {};

const UNBROKEN_MS = 8;

export const nextTask = (): Promise<void> =>
  new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      done();
    };
    port2.postMessage(null);
  });

async function inflate(src: Uint8Array, out: Uint8Array, where: string): Promise<void> {
  const expected = out.length;
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  writer.write(src as Uint8Array<ArrayBuffer>).catch(reportedOnReadableSide);
  writer.close().catch(reportedOnReadableSide);
  const reader = stream.readable.getReader();
  let at = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > expected) {
        reader.cancel().catch(() => {});
        fail('shuffle-delta-deflate', `${where} inflates to more than the ${expected} bytes of its rows`);
      }
      out.set(value, at);
      at += value.length;
    }
  } catch (e) {
    if (e instanceof TychoError) throw e;
    const why = (e as Error).message;
    fail('shuffle-delta-deflate', `${where} does not inflate${why ? `: ${why}` : ''}`);
  }
  if (at !== expected) fail('shuffle-delta-deflate', `${where} inflates to ${at} bytes, not the ${expected} of its rows`);
}

function restore(t: Uint8Array, m: number, w: number, size: number, out: ArrayBuffer, byteOffset: number): void {
  const n = m * w;
  if (size === 1) {
    const o = new Uint8Array(out, byteOffset, n);
    o.set(t.subarray(0, Math.min(w, n)));
    for (let e = w; e < n; e++) o[e] = t[e]! + o[e - w]!;
  } else if (size === 2) {
    const o = new Uint16Array(out, byteOffset, n);
    for (let e = 0; e < n; e++) {
      const v = t[e]! | (t[n + e]! << 8);
      o[e] = e < w ? v : v + o[e - w]!;
    }
  } else if (size === 4) {
    const o = new Uint32Array(out, byteOffset, n);
    const n2 = 2 * n;
    const n3 = 3 * n;
    for (let e = 0; e < n; e++) {
      const v = (t[e]! | (t[n + e]! << 8) | (t[n2 + e]! << 16) | (t[n3 + e]! << 24)) >>> 0;
      o[e] = e < w ? v : v + o[e - w]!;
    }
  } else {
    const o = new Uint32Array(out, byteOffset, 2 * n);
    const lo = LITTLE_ENDIAN_HOST ? 0 : 1;
    const hi = 1 - lo;
    for (let e = 0; e < n; e++) {
      let a = (t[e]! | (t[n + e]! << 8) | (t[2 * n + e]! << 16) | (t[3 * n + e]! << 24)) >>> 0;
      let b = (t[4 * n + e]! | (t[5 * n + e]! << 8) | (t[6 * n + e]! << 16) | (t[7 * n + e]! << 24)) >>> 0;
      if (e >= w) {
        const p = 2 * (e - w);
        a += o[p + lo]!;
        b += o[p + hi]! + (a > 0xffffffff ? 1 : 0);
      }
      o[2 * e + lo] = a;
      o[2 * e + hi] = b;
    }
  }
}

function longestChunkBytes(info: EncodedArrayInfo): number {
  return Math.min(info.chunk_rows, info.shape[0]!) * info.shape.slice(1).reduce((a, b) => a * b, 1) * itemSize(info.dtype);
}

async function decodeArray(name: string, info: EncodedArrayInfo, payload: Uint8Array, scratch: Uint8Array): Promise<TypedArray> {
  const size = itemSize(info.dtype);
  const rows = info.shape[0]!;
  const width = info.shape.slice(1).reduce((a, b) => a * b, 1);
  const out = new ArrayBuffer(rows * width * size);
  for (const [k, [offset, length]] of info.chunks.entries()) {
    const first = k * info.chunk_rows;
    const m = Math.min(info.chunk_rows, rows - first);
    const t = scratch.subarray(0, m * width * size);
    await inflate(payload.subarray(offset, offset + length), t, `chunk ${k} of array ${name}`);
    restore(t, m, width, size, out, first * width * size);
  }
  return new CONSTRUCTORS[info.dtype](out, 0, rows * width);
}

function checkArray(name: string, v: unknown, payloadSize: number): asserts v is ArrayInfo {
  if (!isObject(v)) fail('container', `array ${name} is not an object`);
  const keys = typeof v.encoding === 'string' && Object.hasOwn(ARRAY_KEYS, v.encoding) ? ARRAY_KEYS[v.encoding]! : null;
  if (keys === null) fail('array-keys', `array ${name} has encoding ${JSON.stringify(v.encoding)}, which this reader does not know`);
  const extra = Object.keys(v).filter((k) => !keys.has(k));
  if (extra.length > 0) fail('array-keys', `array ${name} has keys ${extra.sort().join(', ')} that this reader does not know`);
  const missing = [...keys].filter((k) => !Object.hasOwn(v, k));
  if (missing.length > 0) fail('array-keys', `array ${name} lacks the keys ${missing.join(', ')}`);
  if (!isDtype(v.dtype)) fail('array-dtype', `array ${name} has dtype ${JSON.stringify(v.dtype)}, not one of ${Object.keys(CONSTRUCTORS).join(', ')}`);
  const shape = v.shape;
  if (!Array.isArray(shape) || shape.length === 0 || !shape.every(isCount)) {
    fail('array-keys', `array ${name} has shape ${JSON.stringify(shape)}, not a nonempty list of counts`);
  }
  const expected = shape.reduce((a: number, b: number) => a * b, 1) * itemSize(v.dtype);
  if (!Number.isSafeInteger(expected)) fail('array-keys', `array ${name} has shape [${shape.join(', ')}], which is too large`);
  if (v.encoding === 'raw') {
    if (!isCount(v.offset) || !isCount(v.length)) fail('array-keys', `array ${name} has an offset or a length that is not a count`);
    if (v.offset % 8 !== 0) fail('array-keys', `array ${name} starts at byte ${v.offset}, which is not a multiple of 8`);
    if (v.length !== expected) {
      fail('array-keys', `array ${name} has length ${v.length}, while shape [${shape.join(', ')}] of ${v.dtype} takes ${expected} bytes`);
    }
    if (v.offset + v.length > payloadSize) {
      fail('array-keys', `array ${name} runs past the end of the file, at bytes ${v.offset} to ${v.offset + v.length} of the payload`);
    }
    return;
  }
  const rows = v.chunk_rows;
  if (!isCount(rows) || rows < 1) fail('shuffle-delta-deflate', `array ${name} has chunk_rows ${JSON.stringify(rows)}, not a positive integer`);
  if (!Array.isArray(v.chunks)) fail('shuffle-delta-deflate', `the chunks of array ${name} are not a list`);
  const count = Math.ceil(shape[0] / rows);
  if (v.chunks.length !== count) {
    fail('shuffle-delta-deflate', `array ${name} has ${v.chunks.length} chunks, while ${shape[0]} rows in chunks of ${rows} take ${count}`);
  }
  v.chunks.forEach((span: unknown, k: number) => {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(isCount))
      fail('shuffle-delta-deflate', `chunk ${k} of array ${name} is not an [offset, length] pair of counts`);
    if (span[0] + span[1] > payloadSize) fail('shuffle-delta-deflate', `chunk ${k} of array ${name} runs past the end of the file`);
  });
}

/** A parsed data.tyd. Raw arrays are built once, on first access, and encoded arrays by `parse`. The class does not require a DOM. */
export class Container implements DataStore {
  /** The parsed JSON header. */
  readonly header: DataHeader;
  private readonly bytes: DataView;
  private readonly payloadStart: number;
  private readonly cache = new Map<string, DataArray>();

  private constructor(header: DataHeader, bytes: DataView, payloadStart: number) {
    this.header = header;
    this.bytes = bytes;
    this.payloadStart = payloadStart;
  }

  /**
   * Parses a data container, checking rules `array-dtype`, `array-keys`, `container-version`, and `shuffle-delta-deflate`, and inflates its
   * arrays with `DecompressionStream`.
   */
  static async parse(input: ArrayBufferLike | ArrayBufferView): Promise<Container> {
    const bytes = ArrayBuffer.isView(input) ? new DataView(input.buffer, input.byteOffset, input.byteLength) : new DataView(input);
    const size = bytes.byteLength;
    if (size < PREAMBLE || MAGIC.some((b, i) => bytes.getUint8(i) !== b)) {
      fail('container', 'the bytes are not a TyCHO data container, since they lack the 12-byte preamble that starts with the magic "TYCD"');
    }
    const version = bytes.getUint32(4, true);
    if (version !== DATA_VERSION) {
      fail('container-version', `data container version ${version} is not supported, since this reader reads only version ${DATA_VERSION}`);
    }
    const headerLength = bytes.getUint32(8, true);
    if (PREAMBLE + headerLength > size) fail('container', `the header length ${headerLength} runs past the end of the file`);

    let header: DataHeader;
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes.buffer, bytes.byteOffset + PREAMBLE, headerLength));
      header = JSON.parse(text) as DataHeader;
    } catch (e) {
      fail('container', `the header is not JSON: ${(e as Error).message}`);
    }
    if (header === null || typeof header !== 'object') fail('container', 'the header is not a JSON object');
    if (header.format !== 'tycho-data') fail('container', `header format is ${JSON.stringify(header.format)}, not "tycho-data"`);
    if (header.version !== DATA_VERSION) {
      fail('container-version', `header version ${JSON.stringify(header.version)} is not supported, since this reader reads only version ${DATA_VERSION}`);
    }
    if (header.generator !== undefined && typeof header.generator !== 'string') fail('container', 'the header generator is not a string');
    if (header.meta !== undefined && !isObject(header.meta)) fail('container', 'the header meta is not an object');
    if (!isObject(header.arrays)) fail('container', 'the header lacks an "arrays" object');

    const payloadStart = PREAMBLE + headerLength + ((8 - ((PREAMBLE + headerLength) % 8)) % 8);
    const payloadSize = Math.max(0, size - payloadStart);
    for (const [name, v] of Object.entries(header.arrays)) checkArray(name, v, payloadSize);

    const container = new Container(header, bytes, payloadStart);
    const encoded = Object.entries(header.arrays).filter((e): e is [string, EncodedArrayInfo] => e[1].encoding === 'shuffle-delta-deflate');
    if (encoded.length > 0) {
      if (typeof DecompressionStream === 'undefined') fail('shuffle-delta-deflate', 'this runtime lacks DecompressionStream, which encoded arrays need');
      const payload = new Uint8Array(bytes.buffer, bytes.byteOffset + payloadStart, payloadSize);
      const scratch = new Uint8Array(Math.max(...encoded.map(([, info]) => longestChunkBytes(info))));
      let since = performance.now();
      for (const [name, info] of encoded) {
        if (performance.now() - since > UNBROKEN_MS) {
          await nextTask();
          since = performance.now();
        }
        const data = await decodeArray(name, info, payload, scratch);
        container.cache.set(name, { name, dtype: info.dtype, shape: [...info.shape], data });
      }
    }
    return container;
  }

  /** Whether an array named `name` is in the container. */
  has(name: string): boolean {
    return Object.hasOwn(this.header.arrays, name);
  }

  /** The names of the arrays in the container. */
  names(): string[] {
    return Object.keys(this.header.arrays);
  }

  /** The array named `name`. It throws a TychoError for a name that is not in the container. */
  array(name: string): DataArray {
    const cached = this.cache.get(name);
    if (cached) return cached;
    if (!this.has(name)) fail('trajectory-set', `the data container lacks array ${JSON.stringify(name)}`);
    const info = this.header.arrays[name] as RawArrayInfo;
    const count = info.length / itemSize(info.dtype);
    const at = this.bytes.byteOffset + this.payloadStart + info.offset;
    const data =
      LITTLE_ENDIAN_HOST && at % itemSize(info.dtype) === 0
        ? new CONSTRUCTORS[info.dtype](this.bytes.buffer, at, count)
        : copyLittleEndian(this.bytes, this.payloadStart + info.offset, count, info.dtype);
    const array: DataArray = { name, dtype: info.dtype, shape: [...info.shape], data };
    this.cache.set(name, array);
    return array;
  }
}

/**
 * An array in memory, as a typed array of one dimension or as `{data, shape}` with the elements in C order. Its dtype is that of the typed
 * array. `Uint8ClampedArray`, `BigInt64Array`, and `BigUint64Array` are not taken.
 */
export type ArrayInput = TypedArray | { readonly data: TypedArray; readonly shape: readonly number[] };

const DTYPE_OF = new Map(Object.entries(CONSTRUCTORS).map(([dtype, c]) => [c.name, dtype as Dtype]));
const TYPED_ARRAY_NAME = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Int8Array.prototype), Symbol.toStringTag)!.get!;

function dtypeOf(v: unknown): Dtype | undefined {
  return DTYPE_OF.get(TYPED_ARRAY_NAME.call(v) ?? '');
}

export class MemoryArrays implements DataStore {
  private readonly arrays: Map<string, DataArray>;

  constructor(arrays: Readonly<Record<string, ArrayInput>>, base?: MemoryArrays) {
    if (!isObject(arrays)) fail('container', 'the arrays are not an object that maps names to arrays');
    this.arrays = new Map(base?.arrays);
    for (const [name, v] of Object.entries(arrays)) {
      const bare = ArrayBuffer.isView(v);
      const data = bare ? v : (v as { data?: unknown } | null)?.data;
      const dtype = dtypeOf(data);
      if (dtype === undefined) fail('array-dtype', `array ${name} is not a typed array of one of ${Object.keys(CONSTRUCTORS).join(', ')}`);
      const length = (data as TypedArray).length;
      const given = bare ? [length] : (v as { shape?: unknown }).shape;
      const shapeWithoutHoles = Array.isArray(given) ? [...given] : given;
      if (!Array.isArray(shapeWithoutHoles) || shapeWithoutHoles.length === 0 || !shapeWithoutHoles.every(isCount)) {
        fail('array-keys', `array ${name} has shape ${JSON.stringify(shapeWithoutHoles)}, not a nonempty list of counts`);
      }
      const size = shapeWithoutHoles.reduce((a: number, b: number) => a * b, 1);
      if (size !== length) fail('array-keys', `array ${name} has ${length} elements, while shape [${shapeWithoutHoles.join(', ')}] takes ${size}`);
      this.arrays.set(name, { name, dtype, shape: [...shapeWithoutHoles], data: data as TypedArray });
    }
  }

  has(name: string): boolean {
    return this.arrays.has(name);
  }

  names(): string[] {
    return [...this.arrays.keys()];
  }

  array(name: string): DataArray {
    const array = this.arrays.get(name);
    if (array === undefined) fail('trajectory-set', `the arrays lack array ${JSON.stringify(name)}`);
    return array;
  }
}

export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/\s+/g, ''));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decodes the base64 text of an embedded `<script>` block into bytes, without a DOM. `encoding` is its `data-encoding`. */
export function decodeEmbedded(text: string, encoding = 'base64'): Uint8Array<ArrayBuffer> {
  if (encoding !== 'base64') fail('container', `data encoding ${encoding} is not base64`);
  return base64ToBytes(text);
}
