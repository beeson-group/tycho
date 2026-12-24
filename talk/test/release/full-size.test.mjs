import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { color, stream } from '../helpers/mp4.mjs';
import { unzip } from '../helpers/pptx.mjs';

test('the demo deck is exported at full size, with its backdrops at 3840 by 2160 px and 60 frames per second', () => {
  const folder = mkdtempSync(join(tmpdir(), 'beeson-full-size-'));
  try {
    const output = join(folder, 'deck.pptx');
    const run = spawnSync(process.execPath, ['scripts/export-pptx.mjs', 'test-deck.html', output], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    console.log(run.stdout);
    const parts = [...unzip(readFileSync(output))];
    const placed = readFileSync('videos/clip-dark.mp4');
    const recordings = parts.filter(([name, data]) => name.endsWith('.mp4') && !data.equals(placed)).map(([, data]) => data);
    const at60 = recordings.map(stream).filter(({ fps }) => fps === 60).map(({ width, height }) => `${width} by ${height} px`);
    const full = at60.filter((size) => size === '3840 by 2160 px');
    const count = (what) => Number(run.stdout.match(new RegExp(`recorded ${what}: (\\d+)`))?.[1]);
    assert.ok(count('backdrops') > 0 && count('scenes') > 0 && count('surfaces and plots') > 0, run.stdout);
    assert.deepEqual([full.length, at60.length - full.length], [count('backdrops'), count('scenes')], at60.join(', '));
    for (const data of recordings) {
      assert.deepEqual(stream(data).keys, [1]);
      assert.deepEqual(color(data), { primaries: 1, transfer: 13, matrix: 1, fullRange: true });
    }
    const pictures = parts.filter(([name, data]) => name.endsWith('.png') && data.readUInt32BE(16) === 3840 && data.readUInt32BE(20) === 2160);
    assert.ok(pictures.length >= Number(run.stdout.match(/(\d+) slides for/)[1]), `${pictures.length} pictures at 3840 by 2160 px`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
