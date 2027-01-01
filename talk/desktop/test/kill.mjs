import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { packageApp, programOf } from '../package.mjs';

const LEAST = 'Start editing here.'.length + 15;
const LIMIT_MS = 60_000;

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-kill-')));
const program = programOf(packageApp(dir, { main: 'desktop/test/kill/main.ts', more: ['desktop/test'] }));
const disk = join(dir, 'disk');
const [image, cut] = ['killed', 'cut'].map((name) => join(dir, `${name}.sparseimage`));
const hdiutil = (verb, ...args) => execFileSync('/usr/bin/hdiutil', [verb, '-quiet', ...args]);
const attach = (file) => hdiutil('attach', '-nobrowse', '-noverify', '-mountpoint', disk, file);
async function detach() {
  for (let triesLeft = 10; ; triesLeft--)
    try {
      return hdiutil('detach', '-force', disk);
    } catch (e) {
      if (!triesLeft) throw e;
      await new Promise((done) => setTimeout(done, 500));
    }
}
after(async () => {
  await detach().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

function start(what, take) {
  const child = spawn(program, {
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, TYCHO_DESKTOP_TEST_DIR: disk, TYCHO_DESKTOP_TEST_KILL: what },
  });
  const kill = () => process.kill(-child.pid, 'SIGKILL');
  const late = setTimeout(kill, LIMIT_MS);
  createInterface({ input: child.stdout }).on('line', (line) => line.startsWith('{') && take(JSON.parse(line), kill));
  return new Promise((done) => child.once('close', () => (clearTimeout(late), done())));
}

async function textAtNextStart() {
  let text = null;
  await start('read', (said) => (text = said.text));
  return { text, file: readFileSync(join(disk, 'data', 'talks', 'talk-killed', 'index.html'), 'utf8') };
}

test(
  'the text that was displayed as saved is in the talk after the app was killed while text was typed, and after a power cut',
  { timeout: 4 * LIMIT_MS },
  async (t) => {
    mkdirSync(disk);
    hdiutil('create', '-size', '2g', '-fs', 'APFS', '-type', 'SPARSE', '-volname', 'tycho-kill', image);
    attach(image);
    let saved = '';
    await start('type', (said, kill) => {
      if (saved.length >= LEAST) return;
      saved = said.saved;
      if (saved.length < LEAST) return;
      execFileSync('/bin/cp', ['-c', image, cut]);
      kill();
    });
    assert.ok(saved.length >= LEAST, `only ${JSON.stringify(saved)} was displayed as saved`);
    const holds = ({ text, file }) => {
      assert.ok(text?.startsWith(saved), `displayed as saved: ${saved}\nat the next start: ${text}`);
      assert.ok(file.includes(saved), `index.html does not contain ${saved}`);
    };
    await t.test('the app was killed', async () => holds(await textAtNextStart()));
    await t.test('the power was cut, hence only what was written through to the disk is left', async () => {
      await detach();
      attach(cut);
      holds(await textAtNextStart());
    });
  },
);
