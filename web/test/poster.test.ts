import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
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
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const [name, html] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), html);
  }, 30000);

  afterAll(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it('is taken at the size and at the time given after the two paths', async () => {
    const out = join(dir, 'sized.png');
    const { stdout } = await promisify(execFile)(process.execPath, [join(root, 'web/scripts/poster.mjs'), join(dir, 'minimal.html'), out, '1280x720', '9'], {
      env: { ...process.env, CHROME: chromePath! },
      timeout: 80000,
    });
    const png = readFileSync(out);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 720]);
    expect(stdout).toContain('at 9 s of 12 s');
  }, 90000);
});
