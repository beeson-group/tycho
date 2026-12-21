import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const buildable = existsSync(join(root, 'web/dist/tycho.esm.js')) && spawnSync('uv', ['--version']).status === 0;

const PLANT = `
import importlib.util, json, shutil, sys
from pathlib import Path

root, out = Path(sys.argv[1]), Path(sys.argv[2])


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pack = load("observer_catalog_pack", root / "observer/catalog/pack.py")
build = load("observer_catalog_build", root / "observer/catalog/build.py")
pack.find_bifurcations = lambda branches, _systems, _map: {key: [] for key in branches}
jpl = out / "jpl"
shutil.copytree(root / "observer/catalog/sample", jpl)
for name in ("earth-moon_lyapunov_L1.json", "earth-moon_halo_L1_N.json", "earth-moon_halo_L1_S.json"):
    answer = json.loads((jpl / name).read_text())
    answer["data"][20][7] = repr(float(answer["data"][20][7]) * (1 + 1e-6))
    if name == "earth-moon_lyapunov_L1.json":
        answer["data"][10][8] = repr(float(answer["data"][10][8]) * 2.0)
    (jpl / name).write_text(json.dumps(answer))
pack.pack(jpl, None, out / "input.tyd")
listed = out / "listed.json"
listed.write_text("{}")
build.build(out / "catalog", out / "input.tyd", excluded=listed, corrected=listed, releases=None, drawn=30)
`;

describe.skipIf(!buildable)('the scan of a built release for candidates', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-scan-'));
    execFileSync('uv', ['run', 'python', '-c', PLANT, root, dir], { cwd: root, stdio: 'pipe' });
  }, 240_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('names a planted candidate, and the member of the mirrored branch whose partner is a planted candidate, and fails', () => {
    const run = spawnSync(process.execPath, [join(root, 'observer/catalog/scan.mjs'), join(dir, 'catalog')], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(1);
    const named = [...run.stdout.matchAll(/^(\S+) row (\d+) is a candidate$/gm)].map(([, path, row]) => [path, Number(row)] as const);
    expect(named.map(([path]) => path)).toEqual(['earth-moon/lyapunov/L1', 'earth-moon/halo/L1/N', 'earth-moon/halo/L1/S']);
    expect(named[1]![1]).toBe(named[2]![1]);
    expect(run.stdout).toMatch(
      /^scanned 205 members of 5 branches of release 2026\.12, 2 of them mirrored, with \d+ threads in \d+ s: 3 candidates, 1 stability mismatches$/m,
    );
    const mismatches = [...run.stdout.matchAll(/^(\S+) row (\d+) has stability .+ instead of .+$/gm)].map(([, path, row]) => [path, Number(row)] as const);
    expect(mismatches).toEqual([['earth-moon/lyapunov/L1', 10]]);
  }, 60_000);

  it('passes on the fixture of the catalog, in which no member is a candidate', () => {
    const run = spawnSync(process.execPath, [join(root, 'observer/catalog/scan.mjs'), join(root, 'spec/catalog/fixture')], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/: 0 candidates, 0 stability mismatches\n$/);
  }, 60_000);
});
