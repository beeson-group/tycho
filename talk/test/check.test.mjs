import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync,  } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

function check(t, page, { reduced = false, browser = 'chrome', preload = reduced ? './test/helpers/reduced-motion.mjs' : null, env = process.env, limit = 0 } = {}) {
  const out = mkdtempSync(join(tmpdir(), 'beeson-check-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return new Promise((done) => {
    const imports = preload ? ['--import', preload] : [];
    const child = spawn(process.execPath, [...imports, 'scripts/check.mjs', '--browser', browser, '--deck', page.includes('/') ? page : `test/pages/${page}`, '--out', out], { env });
    let stdout = '';
    let stderr = '';
    let ended = true;
    const timer = limit && setTimeout(() => {
      ended = false;
      child.kill();
    }, limit);
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('close', (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr, out, ended });
    });
  });
}

const failed = (run, where) => run.stderr.split('\n').filter((line) => line.trim().startsWith(where));
const allowed = (run, where) => run.stdout.split('\n').filter((line) => line.startsWith(`allowed with data-allow: ${where}`));

test('the check fails on speaker notes of more than 40 words, unless the slide allows notes', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-notes.html');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(failed(run, 'slide 1 (#/0/0)').join('\n'), /the speaker notes have 41 words, over 40: keep only what the speaker needs and the slide does not show/);
  assert.deepEqual(failed(run, 'slide 2 (#/1/0)'), []);
  assert.deepEqual(failed(run, 'slide 3 (#/2/0)'), []);
  assert.match(allowed(run, 'slide 3 (#/2/0)').join('\n'), /the speaker notes have 60 words/);
  assert.match(run.stdout, /^slide 3 \(#\/2\/0\) allows notes with data-allow$/m);
  assert.match(failed(run, 'slide 4 (#/3/0)').join('\n'), /data-allow names jump, which the check does not know: write notes, heading, copy, move, outside/);
});

test('the check fails on text off the slide at the last step of its slide, unless the slide allows outside', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-outside.html');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const outside = failed(run, 'slide 1 (#/0/0)');
  assert.equal(outside.length, 1, outside.join('\n'));
  assert.match(outside[0], /at the last step, "A line below the slide\." runs \d+ px off the slide: shorten it, or move it into the 1920 by 1080 px of the slide/);
  assert.deepEqual(failed(run, 'slide 2 (#/1/0)'), []);
  assert.deepEqual(failed(run, 'slide 3 (#/2/0)'), []);
  assert.match(allowed(run, 'slide 3 (#/2/0)').join('\n'), /at the last step, "A line below the slide on purpose\." runs \d+ px off the slide/);
});

