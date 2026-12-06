import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CATALOG, get, lookup, manifest, members, query, type Query } from '../src/catalog';
import { TychoError } from '../src/errors';
import { identifier, type TychoObject } from '../src/objects';

interface Cases {
  catalog: string;
  get: { address: string; release?: string; identifier: string; object: TychoObject }[];
  query: { parameters: Query; release?: string; identifiers: string[] }[];
  failures: { get?: string; query?: Query; release?: string; corrupt?: string; rule: string }[];
  drawn: { path: string; rows: number[] }[];
}

const shared = fileURLToPath(new URL('../../spec/catalog/', import.meta.url));
const CASES = JSON.parse(readFileSync(join(shared, 'cases.json'), 'utf8')) as Cases;
const fixture = join(shared, CASES.catalog);

function filesBelow(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.set(relative(dir, path).split('\\').join('/'), new Uint8Array(readFileSync(path)));
    }
  };
  walk(dir);
  return out;
}

const FILES = filesBelow(fixture);
const fetched: string[] = [];
const corrupted = new Map<string, string>();
const replaced = new Map<string, Map<string, Uint8Array>>();
let roots = 0;

function rootFor(corrupt?: string): string {
  const root = `https://fixture.test/${++roots}/catalog/`;
  if (corrupt) corrupted.set(root, corrupt);
  return root;
}

async function serve(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  fetched.push(url);
  const root = url.slice(0, url.indexOf('/catalog/') + '/catalog/'.length);
  const path = url.slice(root.length);
  const bytes = replaced.get(root)?.get(path) ?? FILES.get(path);
  if (!bytes) return new Response('not found', { status: 404 });
  const served = bytes.slice();
  if (corrupted.get(root) === path) served[served.length - 1]! ^= 1;
  return new Response(served);
}

const ruleOf = async (f: () => Promise<unknown>): Promise<string> => {
  try {
    await f();
  } catch (e) {
    if (e instanceof TychoError) return e.rule;
    throw e;
  }
  return 'no error';
};

const json = (x: unknown) => JSON.parse(JSON.stringify(x)) as unknown;
const options = (catalog: string, release?: string) => (release === undefined ? { catalog } : { catalog, release });

beforeAll(() => vi.stubGlobal('fetch', vi.fn(serve)));
afterAll(() => vi.unstubAllGlobals());

describe('the shared cases of spec/catalog', () => {
  it('names the root of the published catalog in one constant', () => {
    expect(CATALOG).toBe('https://tycho.observer/catalog/');
  });

  it.each(CASES.get.map((c) => [c.address.slice(-40), c] as const))('get %s returns the object of the case', async (_, c) => {
    const found = await get(c.address, options(rootFor(), c.release));
    expect(identifier(found)).toBe(c.identifier);
    expect(json(found)).toEqual(json(c.object));
  });

  it.each(CASES.query.map((c) => [JSON.stringify(c.parameters), c] as const))('query %s returns the identifiers of the case in order', async (_, c) => {
    const found = await query(c.parameters, options(rootFor(), c.release));
    expect(found.map(identifier)).toEqual(c.identifiers);
  });

  it.each(CASES.failures.map((c) => [c.rule, JSON.stringify(c.get ?? c.query), c] as const))('fails under %s for %s', async (rule, _, c) => {
    const where = options(rootFor(c.corrupt), c.release);
    expect(await ruleOf(() => (c.get !== undefined ? get(c.get, where) : query(c.query!, where)))).toBe(rule);
  });
  it.each(CASES.drawn.map((c) => [c.path, c] as const))('gives the members of %s that the case draws, with the option drawn', async (path, c) => {
    const root = rootFor();
    const [all, drawn] = await Promise.all([members(path, { catalog: root }), members(path, { catalog: root, drawn: true })]);
    expect(drawn.count).toBe(c.rows.length);
    expect(Array.from(drawn.state)).toEqual(c.rows.flatMap((row) => Array.from(all.state.subarray(6 * row, 6 * row + 6))));
    for (const column of ['period', 'jacobi', 'stability', 'source'] as const) {
      expect(Array.from(drawn[column])).toEqual(c.rows.map((row) => all[column][row]));
    }
    expect(Array.from(drawn.row)).toEqual(c.rows);
    expect(Array.from(all.row)).toEqual(Array.from({ length: all.count }, (_, i) => i));
  });

  it('gives each branch of a manifest its pieces, its ends, and its bifurcations, and each body the SHA-256 of its map', async () => {
    const found = await manifest({ catalog: rootFor() });
    const branch = (path: string) => found.branches.find((b) => b.path === path)!;
    const lyapunov = branch('earth-moon/lyapunov/L1');
    expect(lyapunov.pieces).toEqual([]);
    expect(lyapunov.ends).toEqual([null, null]);
    expect(lyapunov.bifurcations.at(-1)).toEqual({ at: 35.103, type: 'tangent', into: ['earth-moon/halo/L1/N', 'earth-moon/halo/L1/S'] });
    expect(branch('earth-moon/halo/L1/S').bifurcations).toEqual(branch('earth-moon/halo/L1/N').bifurcations);
    expect(Object.keys(found.bodies)).toEqual(['Earth', 'Moon']);
    const moon = new Uint8Array(readFileSync(new URL('../../src/pytycho/_maps/moon.webp', import.meta.url)));
    expect(found.bodies.Moon).toEqual({ texture: createHash('sha256').update(moon).digest('hex') });
  });
});

describe('the requests of the catalog client', () => {
  const sent = async (f: () => Promise<unknown>): Promise<string[]> => {
    const before = fetched.length;
    await f();
    return fetched.slice(before);
  };
  const member = CASES.get.find((c) => /^[0-9a-z]{32}$/.test(c.address) && c.object.kind === 'periodic-orbit')!;

  it('costs the list of releases, the manifest, one locator file, and one blob for a bare identifier', async () => {
    const root = rootFor();
    const urls = await sent(() => get(member.address, { catalog: root }));
    expect(urls.map((u) => u.slice(root.length).replace(/[0-9a-f]{64}/, '<sha256>'))).toEqual([
      'releases.json',
      '2026.12/manifest.json',
      `2026.12/locator/${member.address.slice(0, 2)}.bin`,
      'blob/<sha256>.tyd',
    ]);
  });

  it('fetches each file at most once per page', async () => {
    const root = rootFor();
    await get(member.address, { catalog: root });
    expect(await sent(() => get(member.address, { catalog: root }))).toEqual([]);
    const urls = await sent(() => query({ sys: 'earth-moon', family: 'halo' }, { catalog: root }));
    expect(urls).toEqual([]);
  });

  it('skips a branch whose limits do not overlap the bounds without fetching its blob', async () => {
    const root = rootFor();
    const urls = await sent(() => query({ sys: 'earth-moon', family: 'lyapunov', periodmax: 2.5 }, { catalog: root }));
    expect(urls.filter((u) => u.includes('/blob/'))).toEqual([]);
  });

  it('refuses an unknown key of a query', async () => {
    expect(await ruleOf(() => query({ sys: 'earth-moon', family: 'halo', periodMin: 1 } as Query, { catalog: rootFor() }))).toBe('catalog-query');
  });

  it('refuses a manifest with a branch whose system it does not list', async () => {
    const root = rootFor();
    const text = (path: string) => new TextDecoder().decode(FILES.get(path)!);
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const manifest = JSON.parse(text('2026.12/manifest.json')) as { systems: { name: string }[] };
    manifest.systems = manifest.systems.filter((s) => s.name !== 'earth-moon');
    const releases = JSON.parse(text('releases.json')) as { releases: { manifest: string }[] };
    releases.releases.at(-1)!.manifest = createHash('sha256').update(bytes(manifest)).digest('hex');
    replaced.set(
      root,
      new Map([
        ['2026.12/manifest.json', bytes(manifest)],
        ['releases.json', bytes(releases)],
      ]),
    );
    expect(await ruleOf(() => query({ sys: 'earth-moon', family: 'halo' }, { catalog: root }))).toBe('catalog-file');
    expect(await ruleOf(() => members('earth-moon/halo/L1/N', { catalog: root }))).toBe('catalog-file');
  });

  it('refuses a catalog that cannot be fetched', async () => {
    expect(await ruleOf(() => get('earth-moon', { catalog: 'https://fixture.test/missing/' }))).toBe('catalog-fetch');
  });
});

describe('lookup', () => {
  const member = CASES.get.find((c) => /^[0-9a-z]{32}$/.test(c.address) && c.object.kind === 'periodic-orbit')!;

  it('gives the object of get together with its release and the path of its branch', async () => {
    const root = rootFor();
    const found = await lookup(member.address, { catalog: root });
    expect(json(found.object)).toEqual(json(member.object));
    expect(found.release).toBe('2026.12');
    const orbits = await query({ sys: 'earth-moon', family: found.path.split('/')[1]! }, { catalog: root });
    expect(orbits.map(identifier)).toContain(member.identifier);
  });

  it('gives the path of a family and the name of a system', async () => {
    const root = rootFor();
    expect((await lookup('earth-moon/halo/L1/S', { catalog: root })).path).toBe('earth-moon/halo/L1/S');
    const family = await get('earth-moon/halo/L1/S', { catalog: root });
    expect((await lookup(identifier(family), { catalog: root })).path).toBe('earth-moon/halo/L1/S');
    expect(await lookup('earth-moon', { catalog: root })).toMatchObject({ release: '2026.12', path: 'earth-moon' });
  });
});

describe('members', () => {
  it('gives the columns of a stored branch in the order of the family', async () => {
    const root = rootFor();
    const columns = await members('earth-moon/halo/L1/N', { catalog: root });
    const orbits = await query({ sys: 'earth-moon', family: 'halo', libr: 1, branch: 'N' }, { catalog: root });
    expect(columns.count).toBe(orbits.length);
    expect(columns.release).toBe('2026.12');
    expect(columns.sources).toEqual(['JPL', 'PyDyLAN']);
    expect(columns.massRatio).toBe(0.01215058560962404);
    orbits.forEach((o, i) => {
      expect(Array.from(columns.state.subarray(6 * i, 6 * i + 6))).toEqual(o.recipe.state);
      expect(columns.period[i]).toBe(o.recipe.period);
      expect(columns.jacobi[i]).toBe(o.parameters!.jacobi);
      expect(columns.stability[i]).toBe(o.parameters!.stability);
      expect(columns.sources[columns.source[i]!]).toBe(o.source!.name);
    });
  });

  it('computes the state of a mirrored branch from its partner', async () => {
    const root = rootFor();
    const north = await members('earth-moon/halo/L1/N', { catalog: root });
    const south = await members('earth-moon/halo/L1/S', { catalog: root });
    expect(south.period).toBe(north.period);
    expect(Array.from(south.state)).toEqual(Array.from(north.state, (x, i) => (i % 6 === 2 || i % 6 === 5 ? -x : x)));
    const orbits = await query({ sys: 'earth-moon', family: 'halo', branch: 'S' }, { catalog: root });
    expect(orbits.map((o) => o.recipe.state)).toEqual(Array.from({ length: south.count }, (_, i) => Array.from(south.state.subarray(6 * i, 6 * i + 6))));
  });

  it('refuses a path that is not a branch', async () => {
    expect(await ruleOf(() => members('earth-moon/halo/L9/N', { catalog: rootFor() }))).toBe('catalog-name');
  });
});

describe('manifest', () => {
  it('gives the manifest of the latest release, checked against the list of releases', async () => {
    const root = rootFor();
    const found = await manifest({ catalog: root });
    expect(found.release).toBe('2026.12');
    expect(found.sources).toEqual(['JPL', 'PyDyLAN']);
    expect(found.systems.map((s) => s.name)).toEqual(['earth-moon']);
    expect(found.branches.find((b) => b.path === 'earth-moon/halo/L1/S')?.mirror).toEqual({ of: 'earth-moon/halo/L1/N', negate: [2, 5] });
    expect(found).toEqual(JSON.parse(new TextDecoder().decode(FILES.get('2026.12/manifest.json'))));
  });

  it('refuses a manifest whose SHA-256 differs from its pin', async () => {
    expect(await ruleOf(() => manifest({ catalog: rootFor('2026.12/manifest.json') }))).toBe('catalog-hash');
  });

  it('refuses a release that the list does not have', async () => {
    expect(await ruleOf(() => manifest({ catalog: rootFor(), release: '2001.01' }))).toBe('catalog-release');
  });
});

const FULL = process.env.TYCHO_CATALOG;

describe.skipIf(!FULL || !existsSync(join(FULL, 'releases.json')))('a full release, read from the folder in TYCHO_CATALOG and skipped without it', () => {
  const real = globalThis.fetch;
  beforeAll(() => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.startsWith('file:')) return real(input);
      return existsSync(fileURLToPath(url)) ? new Response(new Uint8Array(readFileSync(fileURLToPath(url)))) : new Response('', { status: 404 });
    });
  });
  const root = () => new URL(`file://${FULL!.endsWith('/') ? FULL : `${FULL}/`}`).href;

  it('gives the member of each of 200 identifiers spread over all branches', { timeout: 600_000 }, async () => {
    const releases = JSON.parse(readFileSync(join(FULL!, 'releases.json'), 'utf8')) as { releases: { release: string }[] };
    const manifest = JSON.parse(readFileSync(join(FULL!, releases.releases.at(-1)!.release, 'manifest.json'), 'utf8')) as {
      branches: { path: string; count: number }[];
    };
    for (let k = 0; k < 200; k++) {
      const branch = manifest.branches[k % manifest.branches.length]!;
      const [sys, family, ...rest] = branch.path.split('/');
      const libr = /^L\d$/.test(rest[0] ?? '') ? rest.shift() : undefined;
      const orbits = await query({ sys: sys!, family: family!, libr, branch: rest[0] }, { catalog: root() });
      expect(orbits.length).toBe(branch.count);
      const orbit = orbits[(k * 7919) % orbits.length]!;
      const found = await get(`${identifier(orbit)}@${releases.releases.at(-1)!.release}/${branch.path}`, { catalog: root() });
      expect(json(found)).toEqual(json(orbit));
    }
  });
});
