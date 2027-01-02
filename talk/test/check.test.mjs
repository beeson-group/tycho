import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { decodePng } from './helpers/png.mjs';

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

test('the check fails on a heading away from its place on most slides of the layout, unless the slide allows heading', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-headings.html');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  for (const theme of ['dark', 'light']) {
    assert.match(failed(run, `${theme}-05.png (#/4/0)`).join('\n'), /the heading is 30 px lower than on most slides of the layout content, whose heading is 120 px from the left and 120 px from the top/);
    assert.match(failed(run, `${theme}-06.png (#/5/0)`).join('\n'), /the heading is 6 px more to the right than on most slides of the layout content/);
    for (const n of ['01', '02', '03', '04', '07', '08', '09']) assert.deepEqual(failed(run, `${theme}-${n}.png`), [], `${theme}-${n}.png`);
    assert.match(allowed(run, `${theme}-08.png (#/7/0)`).join('\n'), /the heading is 30 px lower/);
  }
});

test('the check fails on a sentence or a formula copied in place at a step, unless the slide allows copy', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-copies.html');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const copied = failed(run, 'slide 1 (#/0/0)');
  assert.equal(copied.length, 2, copied.join('\n'));
  assert.match(copied[0], /at step 2, a copy of "One sentence written twice\." is shown as this one is hidden: write it once, keep it shown, and change only what changes/);
  assert.match(copied[1], /at step 2, a copy of "x = y" is shown as this one is hidden/);
  assert.deepEqual(failed(run, 'slide 2 (#/1/0)'), []);
  assert.deepEqual(failed(run, 'slide 3 (#/2/0)'), []);
  assert.match(allowed(run, 'slide 3 (#/2/0)').join('\n'), /at step 2, a copy of "A sentence written twice\."/);
});

test('the check fails on an element moved at a step without a move in its markup, unless the slide allows move', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-moves.html');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const moved = failed(run, 'slide 1 (#/0/0)');
  assert.equal(moved.length, 1, moved.join('\n'));
  assert.match(moved[0], /at step 1, "A line pushed down\." is placed \d+ px lower than at the step before: keep it at one place at every step/);
  assert.deepEqual(failed(run, 'slide 2 (#/1/0)'), []);
  assert.deepEqual(failed(run, 'slide 3 (#/2/0)'), []);
  assert.match(allowed(run, 'slide 3 (#/2/0)').join('\n'), /at step 1, "A line pushed down on purpose\." is placed \d+ px lower/);
});

test('the check writes a sheet of the steps of each slide, with a frame halfway through each fade between two steps, also in a browser that prefers reduced motion', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-moves.html', { reduced: true });
  const frames = (name) => {
    const { width, height, channels, px } = decodePng(readFileSync(join(run.out, name)));
    const cells = Math.round((width - 8) / 968) * Math.round((height - 8) / 548);
    const at = ((height - 8 - 270) * width + width - 8 - 480) * channels;
    return px[at] === 128 && px[at + 1] === 128 && px[at + 2] === 128 ? `fewer than ${cells}` : `${cells}`;
  };
  for (const theme of ['dark', 'light']) {
    for (const n of ['01', '02', '03']) assert.ok(existsSync(join(run.out, `steps-${theme}-${n}.png`)), `steps-${theme}-${n}.png`);
    assert.match(run.stdout, new RegExp(`^${theme}: 3 sheets of steps saved to .*steps-${theme}-\\*\\.png$`, 'm'));
    assert.equal(frames(`steps-${theme}-02.png`), '9', `the sheet of slide 2 holds ${frames(`steps-${theme}-02.png`)} frames, not its 5 steps and the 4 fades between them`);
  }
});

const safari = { skip: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only', timeout: 300000 };

async function safariCheck(t, options) {
  for (let wait = 0; wait < 300 && spawnSync('pgrep', ['-x', 'Safari']).status === 0; wait++) await new Promise((done) => setTimeout(done, 100));
  const folder = mkdtempSync(join(tmpdir(), 'beeson-safari-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'index.html'), readFileSync('test/pages/check-moves.html', 'utf8').replaceAll('../../theme/', 'theme/'));
  symlinkSync(resolve('theme'), join(folder, 'theme'));
  return check(t, join(folder, 'index.html'), { browser: 'safari', ...options });
}

const safariMissing = (run) => /did not start|session not created|remote automation|the page is hidden/i.test(run.stderr) && !run.stdout.includes('slides saved');

test('in Safari, the check runs the steps in the first mode only and renders their sheets in Chrome, since each copy of a WebGL canvas into another canvas can wait 15 s in Safari on a slow macOS runner', safari, async (t) => {
  const run = await safariCheck(t);
  if (safariMissing(run)) return t.skip(`Safari did not run: ${run.stderr.trim().split('\n').slice(-6).join(' ')}`);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /page errors/);
  for (const n of ['01', '02', '03']) {
    assert.ok(existsSync(join(run.out, `dark-${n}.png`)) && existsSync(join(run.out, `light-${n}.png`)), `the screenshots of slide ${n} in both modes`);
    assert.ok(existsSync(join(run.out, `steps-dark-${n}.png`)), `steps-dark-${n}.png`);
    assert.ok(!existsSync(join(run.out, `steps-light-${n}.png`)), `steps-light-${n}.png`);
  }
  assert.equal(decodePng(readFileSync(join(run.out, 'steps-dark-02.png'))).width % 968, 8);
  assert.match(run.stdout, /^dark: 3 sheets of steps saved to .*steps-dark-\*\.png$/m);
  assert.match(run.stdout, /^light: steps not run, since Safari runs them in the first mode only$/m);
});

test('in Safari without Chrome, the check renders the sheets of the steps in Safari', safari, async (t) => {
  const run = await safariCheck(t, { env: { ...process.env, CHROME_PATH: join(tmpdir(), 'no-chrome-here') } });
  if (safariMissing(run)) return t.skip(`Safari did not run: ${run.stderr.trim().split('\n').slice(-6).join(' ')}`);
  assert.doesNotMatch(run.stderr, /Chrome not found/);
  assert.match(run.stdout, /^dark: 3 sheets of steps saved to .*steps-dark-\*\.png$/m);
  assert.equal(decodePng(readFileSync(join(run.out, 'steps-dark-02.png'))).width % 968, 8);
  assert.match(run.stdout, /^editor: /m);
});

test('the check in Safari closes Chrome also when its session of Safari ends with an error', safari, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'beeson-temp-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const run = await safariCheck(t, { preload: './test/helpers/safari-close-fails.mjs', env: { ...process.env, TMPDIR: temp }, limit: 120000 });
  if (safariMissing(run)) return t.skip(`Safari did not run: ${run.stderr.trim().split('\n').slice(-6).join(' ')}`);
  assert.ok(run.ended, `the check was still running 2 minutes in:\n${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /the session of Safari ended with an error/);
  assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith('beeson-chrome-')), []);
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

test('the check notes text displayed over the parts of a figure, the marks of a plot, the picture of a contained image, or the painting of a canvas, but not text in the empty part of their boxes or in the leading of a line', { timeout: 300000 }, async (t) => {
  const run = await check(t, 'check-overlaps.html');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const noted = (where) => run.stdout.split('\n').filter((line) => line.startsWith(`overlap notice: ${where}`));
  assert.match(noted('slide 1 (#/0/0)').join('\n'), /"A line written over the drawing\." overlaps a TikZ figure/);
  assert.deepEqual(noted('slide 2 (#/1/0)'), []);
  assert.deepEqual(noted('slide 3 (#/2/0)'), []);
  assert.deepEqual(noted('slide 4 (#/3/0)'), []);
  assert.match(noted('slide 5 (#/4/0)').join('\n'), /"A line over the curve\." overlaps a plot/);
  assert.deepEqual(noted('slide 6 (#/5/0)'), []);
  assert.match(noted('slide 7 (#/6/0)').join('\n'), /"A line over the label\." overlaps a plot/);
  assert.deepEqual(noted('slide 8 (#/7/0)'), []);
  assert.match(noted('slide 9 (#/8/0)').join('\n'), /"A line across the picture\." overlaps a figure/);
  assert.deepEqual(noted('slide 10 (#/9/0)'), []);
  assert.deepEqual(noted('slide 11 (#/10/0)'), []);
  assert.match(noted('slide 12 (#/11/0)').join('\n'), /"A line over it\." overlaps a figure/);
  assert.match(noted('slide 13 (#/12/0)').join('\n'), /"A line on it\." overlaps a figure/);
});

test('no slide of the template names the path of a file in its text', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('index.html', 'print-pdf&still'));
  const text = await page.evaluate('document.body.innerText');
  assert.match(text, /Embedding TyCHO scenes/);
  assert.deepEqual(text.match(/(?<![:/\w.-])[\w.-]+(?:\/[\w.-]+)+\.\w+/g), null);
});
