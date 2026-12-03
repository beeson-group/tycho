import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the poster needs Google Chrome, which CI provides at /usr/bin/google-chrome');

function page(make: string, controls: unknown[]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><script src="tycho.js"></script></head><body><script>
const n = 200;
const positions = new Float64Array(3 * n), time = new Float64Array(n);
for (let i = 0; i < n; i++) {
  positions[3 * i] = Math.cos((2 * Math.PI * i) / (n - 1));
  positions[3 * i + 1] = Math.sin((2 * Math.PI * i) / (n - 1));
  time[i] = i;
}
const scene = {
  format: 'tycho-scene', version: '0.2',
  frames: { a: {} },
  trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 },
  panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 's' }, member: { index: 0 } },
    layers: [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', head: true }] } },
  controls: ${JSON.stringify(controls)},
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
setTimeout(() => (${make})().loadArrays(scene, { off: Uint32Array.of(0, n), pos: { data: positions, shape: [n, 3] }, time }), 300);
</script></body></html>`;
}

const PAGES = {
  scrubber: page(`() => document.body.appendChild(document.createElement('tycho-viewer'))`, [{ kind: 'playback' }]),
  minimal: page(
    `() => {
      const viewer = document.createElement('tycho-viewer');
      viewer.setAttribute('minimal', '');
      return document.body.appendChild(viewer);
    }`,
    [],
  ),
};

describe.skipIf(chromePath === null)('the poster of a page', () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-poster-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    for (const [name, html] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), html);
  }, 30000);

  afterAll(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  for (const name of Object.keys(PAGES)) {
    it(`is taken at 1920 by 1080 in the middle of the loop, on the page with the viewer ${name === 'minimal' ? 'without a scrubber' : 'with a scrubber'}`, async () => {
      const out = join(dir, `${name}.png`);
      const { stdout } = await promisify(execFile)(process.execPath, [join(root, 'web/scripts/poster.mjs'), join(dir, `${name}.html`), out], {
        env: { ...process.env, CHROME: chromePath! },
        timeout: 80000,
      });
      expect(stdout).toContain('at 6 s of 12 s');
      expect(existsSync(out)).toBe(true);
      const png = readFileSync(out);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1920, 1080]);
    }, 90000);
  }

  it('is taken at the size given after the two paths', async () => {
    const out = join(dir, 'sized.png');
    await promisify(execFile)(process.execPath, [join(root, 'web/scripts/poster.mjs'), join(dir, 'minimal.html'), out, '1280x720'], {
      env: { ...process.env, CHROME: chromePath! },
      timeout: 80000,
    });
    const png = readFileSync(out);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 720]);
  }, 90000);

  it('is taken at the device scale given after the size', async () => {
    const out = join(dir, 'scaled.png');
    await promisify(execFile)(process.execPath, [join(root, 'web/scripts/poster.mjs'), join(dir, 'minimal.html'), out, '1022x574@2'], {
      env: { ...process.env, CHROME: chromePath! },
      timeout: 80000,
    });
    const png = readFileSync(out);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2044, 1148]);
  }, 90000);

  it('is taken at the time given after the size', async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(root, 'web/scripts/poster.mjs'), join(dir, 'minimal.html'), join(dir, 'timed.png'), '1280x720', '9'],
      {
        env: { ...process.env, CHROME: chromePath! },
        timeout: 80000,
      },
    );
    expect(stdout).toContain('at 9 s of 12 s');
  }, 90000);

  it('closes its Chrome and removes its profile when it is ended by a signal', async () => {
    const blank = join(dir, 'blank.html');
    writeFileSync(blank, '<!doctype html><title>blank</title>');
    const run = promisify(execFile)(process.execPath, [join(root, 'web/scripts/poster.mjs'), blank, join(dir, 'blank.png')], {
      env: { ...process.env, CHROME: chromePath!, TMPDIR: dir },
      timeout: 5000,
    });
    await expect(run).rejects.toMatchObject({ killed: true });
    expect(readdirSync(dir).filter((name) => name.startsWith('tycho-poster-'))).toEqual([]);
  }, 30000);
});
