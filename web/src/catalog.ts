import { Container } from './container.js';
import { fail } from './errors.js';
import { identifier, read, sha256, type ObjectSystem, type TychoObject } from './objects.js';

/** The URL of the root of the catalog that {@link get}, {@link query}, and {@link members} read when the option `catalog` is not given. */
export const CATALOG = 'https://tycho.observer/catalog/';

/**
 * Where the catalog is read. `release` is the name of a release, e.g. `'2026.12'`, and the latest release is meant without it. `catalog` is the URL of the
 * root of the catalog, which may be relative to the page, and {@link CATALOG} is meant without it.
 */
export interface CatalogOptions {
  release?: string;
  catalog?: string | URL;
}

/**
 * A query, with the parameter names of the periodic orbit API of JPL. `sys` and `family` are required. `libr` is the libration point, e.g. `1` or `'L1'`, and
 * `branch` is the last segment of the path of a branch. Each bound is inclusive and in the normalized units of the system.
 */
export interface Query {
  sys: string;
  family: string;
  libr?: number | string;
  branch?: string;
  periodmin?: number;
  periodmax?: number;
  jacobimin?: number;
  jacobimax?: number;
  stabmin?: number;
  stabmax?: number;
}

/**
 * The members of one branch as columns, in the order of the family. `state` has 6 numbers per member, one member after another, and `source` has the code
 * of the source of each member, i.e. an index into `sources`. `row` has the row of each member among all members of the branch. The columns of a mirrored
 * branch are computed from those of its partner.
 */
export interface Members {
  path: string;
  release: string;
  count: number;
  state: Float64Array;
  period: Float64Array;
  jacobi: Float64Array;
  stability: Float64Array;
  source: Uint8Array;
  row: Uint32Array;
  sources: string[];
  massRatio: number;
  system: ObjectSystem;
}

/** An object of the catalog, the release in which it was found, and its path, as {@link lookup} returns them. */
export interface Found {
  object: TychoObject;
  release: string;
  path: string;
}

interface Release {
  release: string;
  manifest: string;
  doi: string | null;
}

/** A system of a release, as its manifest lists it, with `system`, the block `system` of every object of the system. */
export interface CatalogSystem {
  name: string;
  identifier: string;
  mass_ratio: number;
  system: ObjectSystem;
}

/**
 * A branch of a release, as its manifest lists it. `period`, `jacobi`, and `stability` are the least and the largest values of its members, and `mirror` is
 * given only on a mirrored branch. `drawn` names the blob of the members that the catalog tool displays. `pieces` has the row of the first member of each piece
 * after the first, `ends` the reason why the family ends at its first and at its last member, and `bifurcations` the bifurcations of the family, at
 * fractional rows, each with the paths of the branches that are born there.
 */
export interface CatalogBranch {
  path: string;
  identifier: string;
  blob: string;
  count: number;
  period: [number, number];
  jacobi: [number, number];
  stability: [number, number];
  mirror?: { of: string; negate: number[] };
  drawn: { blob: string; count: number };
  pieces: number[];
  ends: [CatalogEnd | null, CatalogEnd | null];
  bifurcations: { at: number; type: string; into: string[] }[];
}

/** The reason why a family ends at one of its two end members, e.g. `'natural: surface of the secondary'`, with a sentence that details it. */
export interface CatalogEnd {
  reason: string;
  detail: string;
}

/**
 * The manifest of a release, i.e. its systems and its branches in order, the names of the sources of the members, and `source`, the catalog of JPL from
 * which the release was built. `excluded` lists the members of the input that were left out of the release, and `corrected` those whose state was moved
 * onto the nearest periodic orbit. `input`, `locator`, and `objects` are the SHA-256 of the input of the build, of all the locator files, and of all the
 * object files of the release. They pin the release as a whole, and {@link get}, {@link query}, and {@link members} do not check them, since each reads
 * only a few files of the release. `bodies` gives the equatorial radius of each body of the systems as `radius_km`, in km, and its map as `texture`,
 * the SHA-256 of the WebP image at `map/<sha256>.webp`.
 */
export interface Manifest {
  format: 'tycho-catalog';
  version: string;
  release: string;
  source: { title: string; address: string; retrieved: string; credit: string };
  input: string;
  sources: string[];
  systems: CatalogSystem[];
  branches: CatalogBranch[];
  excluded: { path: string; row: number; reason: string }[];
  corrected: { path: string; row: number; moved: number }[];
  bodies: Record<
    string,
    { radius_km: number; texture: string; portrait?: { longitude: number; latitude: number }; rings?: { inner: number; outer: number; texture: string } }
  >;
  locator: string;
  objects: string;
}

interface Columns {
  state: Float64Array;
  period: Float64Array;
  jacobi: Float64Array;
  stability: Float64Array;
  source: Uint8Array;
  row: Uint32Array | null;
}

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const IDENTIFIER = /^[0-9a-hjkmnp-tv-z]{32}$/;
const RELEASE = /^[0-9]{4}\.(0[1-9]|1[0-2])$/;
const ENTRY_BYTES = 9;
const BOUNDS = ['period', 'jacobi', 'stability'] as const;
const QUERY_KEYS = ['sys', 'family', 'libr', 'branch', 'periodmin', 'periodmax', 'jacobimin', 'jacobimax', 'stabmin', 'stabmax'];

const loaded = new Map<string, Promise<unknown>>();

function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let found = loaded.get(key) as Promise<T> | undefined;
  if (!found) {
    found = load();
    loaded.set(key, found);
    found.catch(() => loaded.delete(key));
  }
  return found;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function rootOf(options: CatalogOptions | undefined): string {
  const base = typeof document !== 'undefined' ? document.baseURI : undefined;
  const url = new URL(String(options?.catalog ?? CATALOG), base);
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

function fetchBytes(url: string): Promise<Uint8Array> {
  return once(`bytes ${url}`, async () => {
    let response: Response;
    try {
      response = await fetch(url);
    } catch (e) {
      fail('catalog-fetch', `${url} could not be fetched: ${(e as Error).message}`);
    }
    if (!response.ok) fail('catalog-fetch', `${url} could not be fetched: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  });
}

function checkHash(bytes: Uint8Array, expected: string, url: string): void {
  const actual = hex(sha256(bytes));
  if (actual !== expected) fail('catalog-hash', `${url} has the SHA-256 ${actual}, not ${expected}`);
}

function parseJson(bytes: Uint8Array, url: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch (e) {
    fail('catalog-file', `${url} is not UTF-8 JSON: ${(e as Error).message}`);
  }
}

function releases(root: string): Promise<Release[]> {
  return once(`releases ${root}`, async () => {
    const url = root + 'releases.json';
    const list = parseJson(await fetchBytes(url), url) as { format?: unknown; version?: unknown; releases?: unknown };
    if (list?.format !== 'tycho-releases' || list.version !== '1.0' || !Array.isArray(list.releases) || list.releases.length === 0) {
      fail('catalog-file', `${url} is not a nonempty list of releases of the format "tycho-releases", version "1.0"`);
    }
    return list.releases as Release[];
  });
}

function manifestOf(root: string, release: Release): Promise<Manifest> {
  return once(`manifest ${root}${release.release}`, async () => {
    const url = `${root}${release.release}/manifest.json`;
    const bytes = await fetchBytes(url);
    checkHash(bytes, release.manifest, url);
    const parsed = parseJson(bytes, url) as Manifest;
    if (parsed?.format !== 'tycho-catalog' || parsed.version !== '1.0' || parsed.release !== release.release) {
      fail('catalog-file', `${url} is not the manifest of release ${release.release} of the format "tycho-catalog", version "1.0"`);
    }
    const orphan = parsed.branches.find((b) => !parsed.systems.some((s) => s.name === b.path.split('/')[0]));
    if (orphan) fail('catalog-file', `${url} has the branch ${orphan.path}, whose system is not among its systems`);
    return parsed;
  });
}

async function releasesToTry(root: string, name: string | undefined): Promise<Release[]> {
  const all = await releases(root);
  if (name === undefined) return [...all].reverse();
  const found = all.find((r) => r.release === name);
  if (!found) fail('catalog-release', `the catalog does not have a release ${JSON.stringify(name)}, only ${all.map((r) => r.release).join(', ')}`);
  return [found];
}

function columns(root: string, blob: string): Promise<Columns> {
  return once(`columns ${root}${blob}`, async () => {
    const url = `${root}blob/${blob}.tyd`;
    const bytes = await fetchBytes(url);
    checkHash(bytes, blob, url);
    const container = await Container.parse(bytes);
    const named = (container.header.meta?.columns ?? {}) as Record<string, unknown>;
    const column = (name: string) => {
      const array = named[name];
      if (typeof array !== 'string' || !container.has(array)) fail('catalog-file', `${url} lacks the column ${name}`);
      return container.array(array).data;
    };
    const row = 'row' in named ? (column('row') as Uint32Array) : null;
    return {
      state: column('state') as Float64Array,
      period: column('period') as Float64Array,
      jacobi: column('jacobi') as Float64Array,
      stability: column('stability') as Float64Array,
      source: column('source') as Uint8Array,
      row,
    };
  });
}

function systemOf(manifest: Manifest, path: string): CatalogSystem {
  const name = path.split('/')[0];
  return manifest.systems.find((s) => s.name === name)!;
}

function member(manifest: Manifest, branch: CatalogBranch, stored: Columns, row: number): TychoObject {
  const system = systemOf(manifest, branch.path);
  const state = Array.from(stored.state.subarray(6 * row, 6 * row + 6));
  for (const k of branch.mirror?.negate ?? []) state[k] = -state[k]!;
  return {
    kind: 'periodic-orbit',
    recipe: { model: 'cr3bp/1', mass_ratio: system.mass_ratio, state, period: stored.period[row]! },
    parameters: { jacobi: stored.jacobi[row]!, stability: stored.stability[row]! },
    source: { name: manifest.sources[stored.source[row]!]! },
    system: { ...system.system },
  };
}

function locatorKey(id: string): number {
  let key = 0;
  for (let b = 10; b < 42; b++) key = key * 2 + ((ALPHABET.indexOf(id[Math.floor(b / 5)]!) >> (4 - (b % 5))) & 1);
  return key;
}

function locate(bytes: Uint8Array, key: number): { branch: number; row: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.byteLength / ENTRY_BYTES);
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (view.getUint32(mid * ENTRY_BYTES) < key) lo = mid + 1;
    else hi = mid;
  }
  const found: { branch: number; row: number }[] = [];
  for (let at = lo * ENTRY_BYTES; at < count * ENTRY_BYTES && view.getUint32(at) === key; at += ENTRY_BYTES) {
    found.push({ branch: view.getUint16(at + 4), row: view.getUint8(at + 6) * 65536 + view.getUint16(at + 7) });
  }
  return found;
}

async function objectFile(root: string, id: string): Promise<TychoObject> {
  const url = `${root}object/${id}.tyo`;
  const objects = await once(`object ${url}`, async () => read(await fetchBytes(url)));
  if (objects.length !== 1 || identifier(objects[0]!) !== id) fail('catalog-hash', `${url} does not contain one object with the identifier ${id}`);
  return objects[0]!;
}

async function inRelease(root: string, release: Release, id: string, path: string | undefined): Promise<Found | undefined> {
  const [found, locator] = await Promise.all([manifestOf(root, release), fetchBytes(`${root}${release.release}/locator/${id.slice(0, 2)}.bin`)]);
  const named = found.systems.find((s) => s.identifier === id)?.name ?? found.branches.find((b) => b.identifier === id)?.path;
  if (named !== undefined) return { object: await objectFile(root, id), release: release.release, path: named };
  const entries = locate(locator, locatorKey(id)).filter((e) => e.branch < found.branches.length && e.row < found.branches[e.branch]!.count);
  const preferred = (e: { branch: number }) => found.branches[e.branch]!.path === path;
  for (const tried of [entries.filter(preferred), entries.filter((e) => !preferred(e))]) {
    const objects = await Promise.all(
      tried.map(async (e) => member(found, found.branches[e.branch]!, await columns(root, found.branches[e.branch]!.blob), e.row)),
    );
    const at = objects.findIndex((o) => identifier(o) === id);
    if (at >= 0) return { object: objects[at]!, release: release.release, path: found.branches[tried[at]!.branch]!.path };
  }
  return undefined;
}

function parseAddress(address: string, option: string | undefined): { id?: string; name?: string; release?: string; path?: string } {
  const text = address.slice(address.lastIndexOf('#') + 1);
  const at = text.indexOf('@');
  const head = at < 0 ? text : text.slice(0, at);
  const tail = at < 0 ? '' : text.slice(at + 1);
  const slash = tail.indexOf('/');
  const given = slash < 0 ? tail : tail.slice(0, slash);
  const path = slash < 0 ? '' : tail.slice(slash + 1);
  if (given && !RELEASE.test(given))
    fail('catalog-address', `${JSON.stringify(given)} in ${JSON.stringify(address)} is not a release, i.e. a year and a month such as 2026.12`);
  if (given && option !== undefined && given !== option) {
    fail('catalog-address', `the address ${JSON.stringify(address)} gives the release ${given}, while the option release is ${option}`);
  }
  const release = option ?? (given || undefined);
  if (IDENTIFIER.test(head)) return { id: head, release, path: path || undefined };
  if (path) fail('catalog-address', `${JSON.stringify(address)} is neither an address nor a name, since a path does not follow the release of a name`);
  return { name: head, release };
}

/**
 * The object of `address` in the catalog. An address is an identifier, optionally followed by `@` and a release, and then optionally by `/` and the path
 * of a branch, e.g. `egn1g3arpztp66sd2syq5q84f6yj1340@2026.12/earth-moon/halo/L1/N`. A name, i.e. the path of a branch or the name of a system, optionally
 * followed by `@` and a release, gives the family object of the branch or the system object. A link to the Single object tool is read as the address in its
 * fragment. Without a release, an identifier is looked for from the latest release to the oldest, and a name is taken from the latest release. The
 * identifier of the object is checked, and so is the SHA-256 of each file against its pin. Every error is a TychoError whose `rule` begins with `catalog-`.
 */
export async function get(address: string, options?: CatalogOptions): Promise<TychoObject> {
  return (await lookup(address, options)).object;
}

/**
 * The object of `address`, found as {@link get} finds it, together with the release in which it was found and its path, i.e. the path of the branch of a
 * periodic orbit or of a family, and the name of a system.
 */
export async function lookup(address: string, options?: CatalogOptions): Promise<Found> {
  const root = rootOf(options);
  const parsed = parseAddress(address, options?.release);
  const tried = await releasesToTry(root, parsed.release);
  if (parsed.name !== undefined) {
    const found = await manifestOf(root, tried[0]!);
    const id = found.systems.find((s) => s.name === parsed.name)?.identifier ?? found.branches.find((b) => b.path === parsed.name)?.identifier;
    if (id === undefined) fail('catalog-name', `${JSON.stringify(parsed.name)} is neither an identifier nor a system or a branch of release ${found.release}`);
    return { object: await objectFile(root, id), release: found.release, path: parsed.name };
  }
  for (const release of tried) {
    const found = await inRelease(root, release, parsed.id!, parsed.path);
    if (found) return found;
  }
  fail('catalog-identifier', `the identifier ${parsed.id} is not in ${tried.length === 1 ? `release ${tried[0]!.release}` : 'any release'} of the catalog`);
}

function bounds(q: Query): [number, number][] {
  const extra = Object.keys(q).filter((k) => !QUERY_KEYS.includes(k));
  if (extra.length > 0) fail('catalog-query', `the query has the keys ${extra.join(', ')}, not among ${QUERY_KEYS.join(', ')}`);
  if (typeof q.sys !== 'string' || typeof q.family !== 'string') fail('catalog-query', 'the query lacks a string sys or family');
  return BOUNDS.map((name) => {
    const short = name === 'stability' ? 'stab' : name;
    return ['min', 'max'].map((end) => {
      const v = (q as unknown as Record<string, unknown>)[short + end];
      if (v === undefined) return end === 'min' ? -Infinity : Infinity;
      if (typeof v !== 'number' || Number.isNaN(v)) fail('catalog-query', `the bound ${short + end} is ${JSON.stringify(v)}, not a number`);
      return v;
    }) as [number, number];
  });
}

function matches(path: string, q: Query): boolean {
  const [sys, family, ...rest] = path.split('/');
  if (sys !== q.sys || family !== q.family) return false;
  const point = rest[0] !== undefined && /^L\d$/.test(rest[0]) ? rest.shift() : undefined;
  if (q.libr !== undefined && point !== `L${String(q.libr).replace(/^L/, '')}`) return false;
  return q.branch === undefined || rest[0] === String(q.branch);
}

/**
 * The periodic orbits of every branch that matches `parameters`, within all bounds, in the order of the branches in the manifest and of the members in each
 * branch. Without `libr` or `branch`, every libration point or every branch of the family is matched. A branch whose limits do not overlap the bounds is
 * skipped without its blob being fetched.
 */
export async function query(parameters: Query, options?: CatalogOptions): Promise<TychoObject[]> {
  const limits = bounds(parameters);
  const root = rootOf(options);
  const [release] = await releasesToTry(root, options?.release);
  const found = await manifestOf(root, release!);
  const named = found.branches.filter((b) => matches(b.path, parameters));
  if (named.length === 0) {
    const { sys, family, libr, branch } = parameters;
    const wanted = [sys, family, ...(libr === undefined ? [] : [`L${String(libr).replace(/^L/, '')}`]), ...(branch === undefined ? [] : [branch])].join('/');
    fail('catalog-name', `release ${found.release} of the catalog does not have a branch ${wanted}`);
  }
  const branches = named.filter((b) => BOUNDS.every((name, k) => limits[k]![0] <= b[name][1] && b[name][0] <= limits[k]![1]));
  const stored = await Promise.all(branches.map((b) => columns(root, b.blob)));
  const out: TychoObject[] = [];
  const [period, jacobi, stability] = limits as [[number, number], [number, number], [number, number]];
  branches.forEach((branch, k) => {
    const c = stored[k]!;
    for (let row = 0; row < branch.count; row++) {
      const p = c.period[row]!;
      const j = c.jacobi[row]!;
      const s = c.stability[row]!;
      if (p >= period[0] && p <= period[1] && j >= jacobi[0] && j <= jacobi[1] && s >= stability[0] && s <= stability[1])
        out.push(member(found, branch, c, row));
    }
  });
  return out;
}

/**
 * The manifest of a release, or of the latest release without the option `release`, checked against the SHA-256 that the list of releases pins. The tools
 * of tycho.observer fill their menus of systems and branches from it.
 */
export async function manifest(options?: CatalogOptions): Promise<Manifest> {
  const root = rootOf(options);
  const [release] = await releasesToTry(root, options?.release);
  return manifestOf(root, release!);
}

/**
 * The members of the branch at `path`, e.g. `'earth-moon/halo/L1/S'`, as typed arrays, for the tools of tycho.observer that display a whole family without one
 * object being built per member. The state of a mirrored branch is computed from the blob of its partner. With the option `drawn`, only the members that
 * the catalog tool displays, which the release chooses, are given, and `row` tells where each is among all members.
 */
export async function members(path: string, options?: CatalogOptions & { drawn?: boolean }): Promise<Members> {
  const root = rootOf(options);
  const [release] = await releasesToTry(root, options?.release);
  const found = await manifestOf(root, release!);
  const branch = found.branches.find((b) => b.path === path);
  if (!branch) fail('catalog-name', `release ${release!.release} of the catalog does not have a branch ${JSON.stringify(path)}`);
  const chosen = options?.drawn ? branch.drawn : branch;
  const stored = await columns(root, chosen.blob);
  let state = stored.state;
  if (branch.mirror) {
    state = state.slice();
    for (let at = 0; at < state.length; at += 6) for (const k of branch.mirror.negate) state[at + k] = -state[at + k]!;
  }
  const system = systemOf(found, path);
  return {
    path,
    release: release!.release,
    count: chosen.count,
    state,
    period: stored.period,
    jacobi: stored.jacobi,
    stability: stored.stability,
    source: stored.source,
    row: stored.row ?? Uint32Array.from({ length: chosen.count }, (_, i) => i),
    sources: [...found.sources],
    massRatio: system.mass_ratio,
    system: { ...system.system },
  };
}
