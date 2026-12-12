import { isDtype, MemoryArrays, base64ToBytes, type ArrayInput, type DataArray, type DataStore, type Dtype } from './container.js';
import { fail } from './errors.js';

/** A reference to an array of a data container, stored there under the name `sha256`, i.e. the SHA-256 of its little-endian bytes in C order. */
export interface ArrayReference {
  sha256: string;
  dtype: Dtype;
  shape: number[];
}

/** The names of the bodies of a system, their NAIF ID codes, and the units of length and time, in km and in s. */
export interface ObjectSystem {
  primary?: string;
  secondary?: string;
  primary_naif?: number;
  secondary_naif?: number;
  length_km?: number;
  time_s?: number;
}

/**
 * An object, i.e. one astrodynamics result such as a periodic orbit. Its identifier is computed from `kind` and `recipe` alone. `parameters` are the
 * numbers reported with it, `source` is where it comes from, and `samples` are references to sampled arrays.
 */
export interface TychoObject {
  kind: string;
  recipe: Record<string, unknown>;
  parameters?: Record<string, number | ArrayReference>;
  source?: Record<string, unknown>;
  system?: ObjectSystem;
  samples?: Record<string, ArrayReference>;
}

const FORMAT = 'tycho-objects';
const VERSION = '1.0';
const FROZEN_KINDS = ['system', 'equilibrium-point', 'periodic-orbit', 'family', 'trajectory', 'transfer', 'low-thrust-transfer'];
const LINK = '#tyo=';
/** The sentence that a page shows when a link of objects cannot be read. */
export const LINK_REFUSAL = 'The link could not be read, since the text after #tyo= is not a link of objects.';
/** The sentence that a page shows when the file `name` is not a `.tyo` file of valid objects. */
export const fileRefusal = (name: string): string => `The file ${name} is not a .tyo file of valid objects.`;
/** The largest length in bytes of the inflated text of a link, 16 MiB, above which {@link decodeLink} refuses the link. */
export const LINK_TEXT_LIMIT = 16 * 2 ** 20;
const OBJECT_KEYS = ['kind', 'recipe', 'parameters', 'source', 'system', 'samples'];
const BODIES = ['primary', 'secondary'] as const;
type Range = [(x: number) => boolean, string];
const MASS_RATIO: Range = [(x) => x > 0 && x <= 0.5, '(0, 0.5]'];
const UNIT: Range = [(x) => x >= 0 && x <= 1, '[0, 1]'];
const POSITIVE: Range = [(x) => x > 0, '(0, inf)'];
const EPHEMERIS = 'ephemeris/1';
const MODELS: Record<string, { parameters: Record<string, Range>; forced: boolean; kinds?: string[]; keys?: string[] }> = {
  'cr3bp/1': { parameters: { mass_ratio: MASS_RATIO }, forced: false },
  'cr3bp/2': { parameters: { mass_ratio: MASS_RATIO, secondary_parameter: UNIT }, forced: false },
  's2bp/1': { parameters: { mass_ratio: MASS_RATIO }, forced: false },
  'er3bp/1': { parameters: { mass_ratio: MASS_RATIO, eccentricity: [(x) => x >= 0 && x < 1, '[0, 1)'] }, forced: true },
  'bcr4bp/1': {
    parameters: { mass_ratio: MASS_RATIO, sun_parameter: UNIT, sun_mass: POSITIVE, sun_distance: POSITIVE, initial_sun_angle: [() => true, '(-inf, inf)'] },
    forced: true,
  },
  'hr4bp/1': { parameters: { mass_ratio: MASS_RATIO, hill_parameter: [(x) => x >= 0, '[0, inf)'] }, forced: true },
  [EPHEMERIS]: { parameters: {}, forced: true, kinds: ['trajectory'], keys: ['bodies', 'center', 'frame', 'kernels'] },
};
const KIND_KEYS: Record<string, string[]> = {
  system: [],
  'equilibrium-point': ['point'],
  'periodic-orbit': ['period', 'state'],
  family: ['period', 'state'],
  trajectory: ['duration', 'state'],
  transfer: ['arrival', 'burns', 'departure', 'time_of_flight'],
  'low-thrust-transfer': ['arrival', 'departure', 'exhaust_velocity', 'thrust', 'thrust_acceleration', 'time_of_flight'],
};
const TIMED_KINDS = ['periodic-orbit', 'family', 'trajectory'];
const BOUNDARY_KINDS = ['periodic-orbit'];
const SYSTEM_KEYS: Record<string, 'name' | 'integer' | 'positive'> = {
  primary: 'name',
  secondary: 'name',
  primary_naif: 'integer',
  secondary_naif: 'integer',
  length_km: 'positive',
  time_s: 'positive',
};
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const LARGEST = Number.MAX_SAFE_INTEGER;
const LEVELS = 64;
const OBJECT_LEVEL = 3;

const isObject = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(x) as object | null);
const isNumber = (x: unknown): x is number => typeof x === 'number';
const isFinite = (x: unknown): x is number => Number.isFinite(x);
const isInteger = (x: unknown): x is number => Number.isSafeInteger(x);
const isCount = (x: unknown): x is number => isInteger(x) && x >= 0;
const sameKeys = (o: Record<string, unknown>, keys: string[]): boolean => Object.keys(o).sort().join() === [...keys].sort().join();

const K = Uint32Array.from(
  '428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da 983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2'
    .split(' ')
    .map((h) => parseInt(h, 16)),
);

export function sha256(message: Uint8Array): Uint8Array {
  const bits = message.length * 8;
  const padded = new Uint8Array(Math.ceil((message.length + 9) / 64) * 64);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < padded.length; at += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(at + 4 * t);
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15]!;
      const b = w[t - 2]!;
      w[t] = w[t - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[t - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, k] = Array.from(h);
    for (let t = 0; t < 64; t++) {
      const t1 = (k! + (rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + K[t]! + w[t]!) >>> 0;
      const t2 = ((rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22)) + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) >>> 0;
      [k, g, f, e, d, c, b, a] = [g, f, e, (d! + t1) >>> 0, c, b, a, (t1 + t2) >>> 0];
    }
    [a, b, c, d, e, f, g, k].forEach((x, i) => (h[i] = h[i]! + x!));
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(4 * i, x));
  return out;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function canonicalString(s: string, where: string): string {
  if (s.startsWith('=')) fail('object-canonical', `${where}: the string ${JSON.stringify(s)} begins with =, which marks a number in canonical bytes`);
  if (!/^[ !#-[\]-~]*$/.test(s)) fail('object-canonical', `${where}: the string ${JSON.stringify(s)} has a character outside printable ASCII, a ", or a \\`);
  return `"${s}"`;
}

function canonicalNumber(x: number, where: string): string {
  if (!Number.isFinite(x)) fail('object-canonical', `${where}: ${x} is not a finite number`);
  if (Math.abs(x) > LARGEST) fail('object-canonical', `${where}: ${x} is above 2**53 - 1 in magnitude`);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x + 0);
  return `"=${hex(new Uint8Array(view.buffer))}"`;
}

function tooDeep(level: number, where: string, rule: string): void {
  if (level > LEVELS) fail(rule, `${where}: the arrays and objects nest deeper than ${LEVELS} levels in a file`);
}

function canonical(v: unknown, where: string, level: number): string {
  if (Array.isArray(v)) {
    tooDeep(level, where, 'object-canonical');
    return `[${Array.from(v, (x, i) => canonical(x, `${where}[${i}]`, level + 1)).join(',')}]`;
  }
  if (isObject(v)) {
    tooDeep(level, where, 'object-canonical');
    const keys = Object.keys(v);
    for (const key of keys) canonicalString(key, where);
    return `{${keys
      .sort()
      .map((k) => `"${k}":${canonical(v[k], `${where}.${k}`, level + 1)}`)
      .join(',')}}`;
  }
  if (typeof v === 'string') return canonicalString(v, where);
  if (isNumber(v)) return canonicalNumber(v, where);
  fail('object-canonical', `${where}: ${String(v)} is not an object, an array, a string, or a number`);
}

/**
 * The canonical bytes of the kind and the recipe of `object`, from which its identifier is computed. Every other key is left out, and the kind may be any
 * string. It throws a TychoError of rule `object-canonical` on a value that cannot be written, e.g. a boolean, a NaN, or a string outside printable ASCII.
 */
export function canonicalBytes(object: TychoObject): Uint8Array {
  if (!isObject(object) || typeof object.kind !== 'string' || !isObject(object.recipe))
    fail('object-canonical', 'the object lacks a string kind or an object recipe');
  return new TextEncoder().encode(canonical({ kind: object.kind, recipe: object.recipe }, 'object', OBJECT_LEVEL));
}

/**
 * The identifier of `object`, i.e. the first 160 bits of the SHA-256 of its {@link canonicalBytes}, as 32 characters of the lowercase Crockford base32
 * alphabet `0123456789abcdefghjkmnpqrstvwxyz`, 5 bits each, the most significant first.
 */
export function identifier(object: TychoObject): string {
  const digest = sha256(canonicalBytes(object));
  let out = '';
  for (let i = 0; i < 32; i++) {
    const bit = 5 * i;
    const pair = (digest[bit >> 3]! << 8) | (digest[(bit >> 3) + 1] ?? 0);
    out += ALPHABET[(pair >> (11 - (bit & 7))) & 31];
  }
  return out;
}

function checkReference(ref: unknown, where: string): asserts ref is ArrayReference {
  if (!isObject(ref) || !sameKeys(ref, ['sha256', 'dtype', 'shape'])) {
    fail('object-array', `${where} is not an array reference, i.e. an object with the keys sha256, dtype, and shape`);
  }
  if (typeof ref.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(ref.sha256)) {
    fail('object-array', `${where} has sha256 ${JSON.stringify(ref.sha256)}, not 64 lowercase hexadecimal digits`);
  }
  if (!isDtype(ref.dtype)) fail('object-array', `${where} has dtype ${JSON.stringify(ref.dtype)}, which a data container does not store`);
  const shape = ref.shape;
  if (!Array.isArray(shape) || shape.length === 0 || !Array.from(shape).every(isCount)) {
    fail('object-array', `${where} has shape ${JSON.stringify(shape)}, not a nonempty list of counts`);
  }
}

function naifCodesOfTheBodies(recipe: Record<string, unknown>): Partial<Record<(typeof BODIES)[number], number>> {
  const given = BODIES.filter((body) => Object.hasOwn(recipe, body));
  if (given.length === 1) fail('object-recipe', `the recipe of a system gives ${given[0]} alone, while primary and secondary are given both or not at all`);
  for (const body of given) {
    if (!isInteger(recipe[body])) fail('object-recipe', `the ${body} ${JSON.stringify(recipe[body])} of the recipe of a system is not an integer NAIF ID code`);
  }
  return Object.fromEntries(given.map((body) => [body, recipe[body] as number]));
}

function checkEphemeris(recipe: Record<string, unknown>): void {
  const { kernels, frame, center, bodies } = recipe;
  if (typeof kernels !== 'string' || !/^[0-9a-f]{64}$/.test(kernels))
    fail('object-recipe', `the kernels ${JSON.stringify(kernels)} are not a SHA-256 of 64 lowercase hexadecimal digits`);
  if (frame !== 'ECLIPJ2000') fail('object-recipe', `the frame ${JSON.stringify(frame)} is not "ECLIPJ2000"`);
  if (!isInteger(center)) fail('object-recipe', `the center ${JSON.stringify(center)} is not an integer NAIF ID code`);
  if (!Array.isArray(bodies) || !bodies.every(isInteger) || bodies.some((body, k) => k > 0 && body <= bodies[k - 1]))
    fail('object-recipe', 'the bodies are not a list of integer NAIF ID codes in increasing order');
  if (!bodies.includes(center)) fail('object-recipe', `the center ${center} is not one of the bodies`);
}

function checkEphemerisSamples(samples: Record<string, ArrayReference>): void {
  const { time, state } = samples;
  const n = time?.shape[0] ?? 0;
  if (time?.dtype !== 'float64' || time.shape.length !== 1 || n < 2 || state?.dtype !== 'float64' || state.shape.join() !== `${n},6`)
    fail(
      'object-envelope',
      'the samples of an ephemeris trajectory are not time, float64 of shape [n], and state, float64 of shape [n, 6], with n of at least 2',
    );
}

function isState(x: unknown): boolean {
  return Array.isArray(x) && x.length === 6 && Array.from(x).every(isNumber);
}

function checkBoundary(end: unknown, role: string, outer: Record<string, unknown>, whole = 'transfer'): void {
  if (!isObject(end) || !sameKeys(end, ['kind', 'recipe']) || !isObject(end.recipe)) {
    fail('object-recipe', `the ${role} of a ${whole} is not an object with the keys kind and recipe`);
  }
  if (typeof end.kind !== 'string' || !BOUNDARY_KINDS.includes(end.kind)) {
    fail('object-recipe', `the ${role} of a ${whole} is of the kind ${JSON.stringify(end.kind)}, not one of ${BOUNDARY_KINDS.join(', ')}`);
  }
  const recipe = end.recipe as Record<string, unknown>;
  checkRecipe(end.kind, recipe);
  const shared = ['model', ...Object.keys(MODELS[outer.model as string]!.parameters)];
  const other = shared.find((key) => recipe[key] !== outer[key]);
  if (other !== undefined) fail('object-recipe', `the ${other} of the ${role} of a ${whole} differs from the ${other} of the ${whole}`);
}

function checkBurns(burns: unknown, flight: unknown): void {
  if (!Array.isArray(burns) || burns.length === 0) fail('object-recipe', 'the burns of a transfer are not a nonempty list');
  let last = -Infinity;
  for (const burn of burns as unknown[]) {
    if (!isObject(burn) || !sameKeys(burn, ['time', 'dv'])) fail('object-recipe', 'a burn of a transfer is not an object with the keys time and dv');
    const { time, dv } = burn;
    if (!isNumber(time) || !(time > last))
      fail('object-recipe', `the time ${JSON.stringify(time)} of a burn is not a number after the time of the burn before`);
    if (!Array.isArray(dv) || dv.length !== 3 || !Array.from(dv).every(isNumber)) fail('object-recipe', 'the dv of a burn is not a list of 3 numbers');
    last = time;
  }
  if (!isNumber(flight) || !(flight > 0)) fail('object-recipe', `the time of flight ${JSON.stringify(flight)} is not a positive number`);
  const first = (burns[0] as { time: number }).time;
  if (last - first > flight) fail('object-recipe', `the burns of a transfer span ${last - first}, more than its time of flight ${flight}`);
}

function checkThrust(thrust: unknown, flight: unknown): void {
  if (!Array.isArray(thrust) || thrust.length === 0) fail('object-recipe', 'the thrust of a low-thrust transfer is not a nonempty list');
  let last = -Infinity;
  for (const setting of thrust as unknown[]) {
    if (!isObject(setting) || !sameKeys(setting, ['time', 'throttle', 'direction'])) {
      fail('object-recipe', 'a setting of the thrust is not an object with the keys time, throttle, and direction');
    }
    const { time, throttle, direction } = setting;
    if (!isNumber(time) || !(time > last)) {
      fail('object-recipe', `the time ${JSON.stringify(time)} of a setting of the thrust is not a number after the time of the setting before`);
    }
    if (!isNumber(throttle) || !(throttle >= 0 && throttle <= 1)) fail('object-recipe', `the throttle ${JSON.stringify(throttle)} is not a number in [0, 1]`);
    if (!Array.isArray(direction) || direction.length !== 3 || !Array.from(direction).every(isNumber)) {
      fail('object-recipe', 'the direction of the thrust is not a list of 3 numbers');
    }
    if (throttle > 0 && (direction as number[]).every((x) => x === 0)) fail('object-recipe', 'the direction of a setting that thrusts is zero');
    last = time;
  }
  if (!isNumber(flight) || !(flight > 0)) fail('object-recipe', `the time of flight ${JSON.stringify(flight)} is not a positive number`);
  const first = (thrust[0] as { time: number }).time;
  if (last - first > flight) fail('object-recipe', `the settings of the thrust span ${last - first}, more than the time of flight ${flight}`);
}

function checkRecipe(kind: string, recipe: Record<string, unknown>): void {
  const model = recipe.model;
  const known = typeof model === 'string' && Object.hasOwn(MODELS, model);
  if (!known) fail('object-recipe', `the model ${JSON.stringify(model)} is not one of ${Object.keys(MODELS).join(', ')}`);
  if ((kind === 'system' || kind === 'equilibrium-point') && model !== 'cr3bp/1')
    fail('object-recipe', `the model of a ${kind} is "cr3bp/1", not ${JSON.stringify(model)}`);
  const { parameters, forced, kinds, keys: own = [] } = MODELS[model]!;
  if (kinds !== undefined && !kinds.includes(kind)) fail('object-recipe', `the model ${model} is given to a ${kinds.join(' or a ')} alone, not to a ${kind}`);
  const keys = ['model', ...Object.keys(parameters), ...own, ...KIND_KEYS[kind]!, ...(forced && TIMED_KINDS.includes(kind) ? ['epoch'] : [])].sort();
  const named = Object.keys(recipe).filter((k) => kind !== 'system' || !(BODIES as readonly string[]).includes(k));
  if (named.sort().join() !== keys.join())
    fail('object-recipe', `the recipe of a ${kind} in ${model} has the keys ${named.join(', ')}, not ${keys.join(', ')}`);
  for (const [name, [inside, range]] of Object.entries(parameters)) {
    const v = recipe[name];
    if (!isNumber(v) || !inside(v)) fail('object-recipe', `the ${name} ${JSON.stringify(v)} is not a number in ${range}`);
  }
  const { state, period, epoch } = recipe;
  if (kind === 'system') {
    naifCodesOfTheBodies(recipe);
  } else if (kind === 'equilibrium-point') {
    if (!Number.isInteger(recipe.point) || (recipe.point as number) < 1 || (recipe.point as number) > 5)
      fail('object-recipe', `the point ${JSON.stringify(recipe.point)} is not an integer from 1 to 5`);
  } else if (kind === 'periodic-orbit' || kind === 'trajectory') {
    if (!isState(state)) fail('object-recipe', 'the state is not a list of 6 numbers');
    if (kind === 'periodic-orbit' && (!isNumber(period) || !(period > 0)))
      fail('object-recipe', `the period ${JSON.stringify(period)} is not a positive number`);
    const duration = recipe.duration;
    if (kind === 'trajectory' && (!isNumber(duration) || duration === 0))
      fail('object-recipe', `the duration ${JSON.stringify(duration)} is not a nonzero number`);
    if (forced && !isNumber(epoch)) fail('object-recipe', `the epoch ${JSON.stringify(epoch)} is not a number`);
    if (model === EPHEMERIS) checkEphemeris(recipe);
  } else if (kind === 'family') {
    checkReference(state, 'the state');
    checkReference(period, 'the period');
    const rows = state.shape[0]!;
    if (state.dtype !== 'float64' || state.shape.length !== 2 || state.shape[1] !== 6 || rows < 1) {
      fail('object-recipe', `the state of a family is ${state.dtype} of shape [${state.shape.join(', ')}], not float64 of shape [n, 6]`);
    }
    for (const [name, ref] of [['period', period], ...(forced ? [['epoch', epoch]] : [])] as [string, unknown][]) {
      checkReference(ref, `the ${name}`);
      if (ref.dtype !== 'float64' || ref.shape.length !== 1 || ref.shape[0] !== rows) {
        fail('object-recipe', `the ${name} of a family is ${ref.dtype} of shape [${ref.shape.join(', ')}], not float64 of shape [${rows}]`);
      }
    }
  } else if (kind === 'transfer') {
    checkBoundary(recipe.departure, 'departure', recipe);
    checkBoundary(recipe.arrival, 'arrival', recipe);
    checkBurns(recipe.burns, recipe.time_of_flight);
  } else if (kind === 'low-thrust-transfer') {
    checkBoundary(recipe.departure, 'departure', recipe, 'low-thrust transfer');
    checkBoundary(recipe.arrival, 'arrival', recipe, 'low-thrust transfer');
    for (const name of ['thrust_acceleration', 'exhaust_velocity']) {
      const v = recipe[name];
      if (!isNumber(v) || !(v > 0)) fail('object-recipe', `the ${name} ${JSON.stringify(v)} is not a positive number`);
    }
    checkThrust(recipe.thrust, recipe.time_of_flight);
  }
}

function checkTree(v: unknown, where: string, level: number): void {
  if (typeof v === 'string') {
    if (/\p{Cs}/u.test(v)) fail('object-envelope', `${where}: a string contains a lone surrogate, which UTF-8 does not encode`);
  } else if (Array.isArray(v)) {
    tooDeep(level, where, 'object-envelope');
    for (const item of v) checkTree(item, where, level + 1);
  } else if (isObject(v)) {
    tooDeep(level, where, 'object-envelope');
    for (const [k, item] of Object.entries(v)) {
      checkTree(k, where, level);
      checkTree(item, where, level + 1);
    }
  }
}

function checkJson(v: unknown, where: string): void {
  if (Array.isArray(v)) for (const item of v) checkJson(item, where);
  else if (isObject(v)) for (const item of Object.values(v)) checkJson(item, where);
  else if (!(v === null || typeof v === 'string' || typeof v === 'boolean' || isFinite(v))) {
    fail('object-envelope', `${where}: ${String(v)} is not a value that JSON text contains`);
  }
}

function checkSystemAgainstRecipe(kind: string, recipe: Record<string, unknown>, system: ObjectSystem): void {
  if (kind !== 'system') return;
  const codes = naifCodesOfTheBodies(recipe);
  for (const body of BODIES) {
    const given = system[`${body}_naif`];
    if (given !== undefined && given !== codes[body]) {
      fail('object-envelope', `the key ${body}_naif of the block system is ${given}, while the ${body} of the recipe is ${codes[body]}`);
    }
  }
}

function checkBlocks(object: Record<string, unknown>): void {
  for (const name of ['parameters', 'source', 'system', 'samples']) {
    if (name in object && !isObject(object[name])) fail('object-envelope', `the block ${name} is not an object`);
  }
  checkJson(object.source ?? {}, 'the block source');
  for (const [name, v] of Object.entries((object.parameters ?? {}) as Record<string, unknown>)) {
    if (isObject(v)) checkReference(v, `the parameter ${name}`);
    else if (!isFinite(v)) fail('object-envelope', `the parameter ${name} is ${JSON.stringify(v)}, not a finite number or an array reference`);
  }
  for (const [name, v] of Object.entries((object.samples ?? {}) as Record<string, unknown>)) checkReference(v, `the sample ${name}`);
  if ((object.recipe as Record<string, unknown>).model === EPHEMERIS) checkEphemerisSamples((object.samples ?? {}) as Record<string, ArrayReference>);
  for (const [name, v] of Object.entries((object.system ?? {}) as Record<string, unknown>)) {
    const need = Object.hasOwn(SYSTEM_KEYS, name) ? SYSTEM_KEYS[name] : undefined;
    if (need === undefined) fail('object-envelope', `the block system has the key ${JSON.stringify(name)}, not one of ${Object.keys(SYSTEM_KEYS).join(', ')}`);
    const ok = need === 'name' ? typeof v === 'string' : need === 'integer' ? isInteger(v) : isFinite(v) && v > 0;
    if (!ok) fail('object-envelope', `the key ${name} of the block system is ${JSON.stringify(v)}, not a ${need === 'name' ? 'string' : `${need} number`}`);
  }
}

/**
 * Throws a TychoError when `object` is not an object that a `.tyo` file may contain. The kind must be one of the frozen kinds `system`,
 * `equilibrium-point`, `periodic-orbit`, `family`, `trajectory`, `transfer`, and `low-thrust-transfer` (rule `object-kind`), and the recipe must be the frozen recipe of its
 * kind for one of the models `cr3bp/1`, `cr3bp/2`, `s2bp/1`, `er3bp/1`, `bcr4bp/1`, `hr4bp/1`, and `ephemeris/1` (rule `object-recipe`).
 */
export function validateObject(object: unknown): asserts object is TychoObject {
  if (!isObject(object)) fail('object-envelope', 'an object is not a JSON object');
  checkTree(object, 'the object', OBJECT_LEVEL);
  const extra = Object.keys(object).filter((k) => !OBJECT_KEYS.includes(k));
  if (extra.length > 0) fail('object-envelope', `the object has the keys ${extra.join(', ')}, not among ${OBJECT_KEYS.join(', ')}`);
  if (typeof object.kind !== 'string' || !isObject(object.recipe)) fail('object-envelope', 'the object lacks a string kind or an object recipe');
  if (!FROZEN_KINDS.includes(object.kind))
    fail('object-kind', `the kind ${JSON.stringify(object.kind)} is not one of the frozen kinds ${FROZEN_KINDS.join(', ')}`);
  canonicalBytes(object as unknown as TychoObject);
  checkRecipe(object.kind, object.recipe);
  checkBlocks(object);
  checkSystemAgainstRecipe(object.kind, object.recipe, (object.system ?? {}) as ObjectSystem);
}

function envelopeText(objects: readonly TychoObject[]): string {
  for (const object of objects) validateObject(object);
  return JSON.stringify({ format: FORMAT, version: VERSION, objects });
}

function structureError(text: string): string | undefined {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const keys = stack.at(-1);
      if (keys && expectKey) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (keys.has(key)) return `an object has the key ${JSON.stringify(key)} twice`;
        keys.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === '{' || c === '[') {
      if (stack.length === LEVELS) return `the arrays and objects nest deeper than ${LEVELS} levels`;
      stack.push(c === '{' ? new Set() : null);
      expectKey = c === '{';
    } else if (c === '}' || c === ']') {
      stack.pop();
    } else if (c === ',') {
      expectKey = !!stack.at(-1);
    }
  }
  return undefined;
}

function hasNonfinite(v: unknown): boolean {
  if (typeof v === 'number') return !Number.isFinite(v);
  if (Array.isArray(v)) return v.some(hasNonfinite);
  return isObject(v) && Object.values(v).some(hasNonfinite);
}

function parse(text: string): TychoObject[] {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch (e) {
    fail('object-json', `the text is not JSON: ${(e as Error).message}`);
  }
  const error = structureError(text);
  if (error !== undefined) fail('object-json', error);
  if (hasNonfinite(envelope)) fail('object-json', 'a number is not finite as a binary64');
  if (!isObject(envelope) || !sameKeys(envelope, ['format', 'version', 'objects'])) {
    fail('object-envelope', 'the file is not an object with the keys format, version, and objects');
  }
  if (envelope.format !== FORMAT) fail('object-envelope', `the format ${JSON.stringify(envelope.format)} is not "${FORMAT}"`);
  if (envelope.version !== VERSION) fail('object-envelope', `the version ${JSON.stringify(envelope.version)} is not "${VERSION}"`);
  if (!Array.isArray(envelope.objects)) fail('object-envelope', 'objects is not a list');
  for (const object of envelope.objects) validateObject(object);
  return envelope.objects as TychoObject[];
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (e) {
    fail('object-json', `the text is not UTF-8: ${(e as Error).message}`);
  }
}

/**
 * The objects of a `.tyo` file, given as its text, a `Blob` such as a `File`, or its bytes. The file must be UTF-8 JSON without a duplicate key (rule
 * `object-json`), of the form `{"format": "tycho-objects", "version": "1.0", "objects": [...]}` (rule `object-envelope`). Every object is checked with
 * {@link validateObject}.
 */
export async function read(source: string | Blob | ArrayBuffer | ArrayBufferView): Promise<TychoObject[]> {
  if (typeof source === 'string') return parse(source);
  if (source instanceof Blob) return parse(decodeUtf8(new Uint8Array(await source.arrayBuffer())));
  const bytes = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
  return parse(decodeUtf8(bytes));
}

/** A `.tyo` file of `objects`, after each is checked with {@link validateObject}. */
export function write(objects: readonly TychoObject[]): Blob {
  return new Blob([envelopeText(objects) + '\n'], { type: 'application/json' });
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const response = new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream));
  return new Uint8Array(await response.arrayBuffer());
}

async function inflate(packed: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      fail('object-link', `the bytes after #tyo= do not inflate as one zlib stream: ${(e as Error).message}`);
    }
    if (chunk.done) return new Uint8Array(await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer());
    if (size + chunk.value.length > LINK_TEXT_LIMIT) {
      await reader.cancel().catch(() => undefined);
      fail('object-link', `the bytes after #tyo= inflate to more than ${LINK_TEXT_LIMIT} bytes`);
    }
    chunks.push(chunk.value);
    size += chunk.value.length;
  }
}

/**
 * The fragment `#tyo=` followed by the base64url of the zlib-compressed `.tyo` text of `objects`, without padding. The objects travel in a link when this
 * fragment is appended to the URL of a page. A `.tyo` file is exchanged instead when the link would be longer than about 1,800 characters.
 */
export async function encodeLink(objects: readonly TychoObject[]): Promise<string> {
  const packed = await pipe(new TextEncoder().encode(envelopeText(objects)), new CompressionStream('deflate'));
  let binary = '';
  for (const b of packed) binary += String.fromCharCode(b);
  return LINK + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The keys of a link after its objects, e.g. `&epoch=2026-12-09&duration=53.57&send`. */
export interface LinkKeys {
  /** The start date, `YYYY-MM-DD`, read as 00:00:00 TDB of that day. */
  epoch?: string;
  /** The duration in days, nonzero, negative for a propagation backward in time. */
  duration?: number;
  /** Whether the object is sent to the ephemeris model at once. */
  send: boolean;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

function isDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return year >= 1 && days !== undefined && day >= 1 && day <= days;
}

/**
 * The keys of `link` after its objects or its address, i.e. after the first `&` of its fragment. `link` may be a whole URL or its fragment. It throws a
 * TychoError of rule `object-link` on a key other than `epoch=YYYY-MM-DD`, `duration=<days>`, and `send`, on a key given twice, and on a value that is not
 * a date of the Gregorian calendar or a nonzero decimal number.
 */
export function linkKeys(link: string): LinkKeys {
  const fragment = link.slice(link.indexOf('#') + 1);
  const keys: LinkKeys = { send: false };
  const seen = new Set<string>();
  for (const part of fragment.split('&').slice(1)) {
    const equals = part.indexOf('=');
    const name = equals < 0 ? part : part.slice(0, equals);
    const value = equals < 0 ? undefined : part.slice(equals + 1);
    if (seen.has(name)) fail('object-link', `the key ${name} is given twice`);
    seen.add(name);
    if (name === 'send' && value === undefined) keys.send = true;
    else if (name === 'epoch' && value !== undefined && isDate(value)) keys.epoch = value;
    else if (name === 'duration' && value !== undefined && DECIMAL.test(value) && Number(value) !== 0) keys.duration = Number(value);
    else fail('object-link', `the key ${part} is not one of epoch=YYYY-MM-DD, duration=<days>, and send`);
  }
  return keys;
}

/**
 * The objects of a link, i.e. of the text after `#tyo=` in `link` up to its {@link linkKeys}, which may be a whole URL or its fragment. It throws a TychoError of rule `object-link` on
 * a link without `#tyo=`, on text that is not base64url without padding, on bytes that do not inflate as one zlib stream, and on an inflated text longer
 * than {@link LINK_TEXT_LIMIT} bytes, and on keys that {@link linkKeys} refuses. The inflated text is checked as {@link read} checks a file.
 */
export async function decodeLink(link: string): Promise<TychoObject[]> {
  const at = link.indexOf(LINK);
  if (at < 0) fail('object-link', `the link does not contain ${LINK}`);
  linkKeys(link);
  const end = link.indexOf('&', at);
  const payload = link.slice(at + LINK.length, end < 0 ? undefined : end);
  if (!/^[A-Za-z0-9_-]*$/.test(payload) || payload.length % 4 === 1) fail('object-link', 'the text after #tyo= is not base64url without padding');
  const packed = base64ToBytes(payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (payload.length % 4)) % 4));
  return parse(decodeUtf8(await inflate(packed)));
}

/**
 * The reference to `array` as stored in a data container, whose SHA-256 is taken of its little-endian bytes in C order. In an array of a floating dtype, -0
 * is written as +0 before, and NaN and the infinities are refused with rule `object-array`. Store the array under the name `reference.sha256` with the same
 * values, so that {@link resolveArray} finds it.
 */
export function arrayReference(array: ArrayInput): ArrayReference {
  const { dtype, shape, data: given } = new MemoryArrays({ array }).array('array');
  const float = given instanceof Float32Array || given instanceof Float64Array;
  if (float && !given.every(Number.isFinite)) fail('object-array', 'the array contains NaN or an infinity, which a reference does not take');
  const data = float ? given.map((x) => x + 0) : given;
  return { sha256: hex(sha256(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))), dtype, shape: [...shape] };
}

/** The array of `store` named by the SHA-256 of `reference`, after its dtype, its shape, and its SHA-256 are checked (rule `object-array`). */
export function resolveArray(reference: ArrayReference, store: DataStore): DataArray {
  checkReference(reference, 'the reference');
  if (!store.has(reference.sha256)) fail('object-array', `the data container lacks the array ${reference.sha256}`);
  const array = store.array(reference.sha256);
  if (array.dtype !== reference.dtype || array.shape.join() !== reference.shape.join()) {
    fail('object-array', `the array ${reference.sha256} is ${array.dtype} of shape [${array.shape.join(', ')}], not as its reference says`);
  }
  const { data } = array;
  if (hex(sha256(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))) !== reference.sha256) {
    fail('object-array', `the bytes of the array ${reference.sha256} do not have this SHA-256`);
  }
  return array;
}
