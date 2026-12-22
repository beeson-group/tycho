import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chromeArgs, closeChrome } from '../scripts/chrome.mjs';
import { Chrome, findChrome, guard, sweepProfiles } from './chrome-driver';

const chromePath = findChrome();

function codeSignClones(): string[] {
  const folder = join(dirname(execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim()), 'X');
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.code_sign_clone'))
    .flatMap((name) => readdirSync(join(folder, name)).map((clone) => join(name, clone)));
}

const STAND_IN = `
const { createHash } = require('node:crypto');
const server = require('node:http').createServer((req, res) => {
  res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + server.address().port + '/devtools/browser/stand-in' }));
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  socket.once('data', (frame) => {
    const message = JSON.parse(Buffer.from(frame.subarray(6).map((byte, i) => byte ^ frame[2 + (i % 4)])).toString());
    if (message.method === 'Browser.close' && process.argv[1].startsWith('exits')) setTimeout(() => process.exit(0), 300);
  });
});
if (process.argv[1] === 'exits-before-its-helper') {
  require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] }).unref();
}
if (process.argv[1] === 'ignores-sigterm') process.on('SIGTERM', () => {});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port)));
`;

async function standIn(mode: 'exits' | 'exits-before-its-helper' | 'hangs' | 'ignores-sigterm'): Promise<{ child: ChildProcess; port: number }> {
  const child = spawn(process.execPath, ['-e', STAND_IN, '--', mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number>((resolve) => child.stdout!.once('data', (d: Buffer) => resolve(Number(d.toString()))));
  return { child, port };
}

describe('the arguments of Chrome', () => {
  const features = (platform: NodeJS.Platform) => chromeArgs('profile', 0, platform).filter((arg) => arg.startsWith('--disable-features='));

  it('disable MacAppCodeSignClone on macOS, in one --disable-features, since Chrome reads only the last one', () => {
    expect(features('darwin')).toEqual(['--disable-features=MacAppCodeSignClone']);
  });
});

describe('sweepProfiles', () => {
  it('removes the profiles older than the limit and keeps the younger ones and other entries', () => {
    const folder = mkdtempSync(join(tmpdir(), 'sweep-'));
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
    for (const [name, age] of [
      ['tycho-chrome-old', 2],
      ['tycho-chrome-young', 0.5],
      ['other-old', 2],
    ] as const) {
      mkdirSync(join(folder, name));
      utimesSync(join(folder, name), hoursAgo(age), hoursAgo(age));
    }
    sweepProfiles(folder, 3600_000);
    expect(readdirSync(folder).sort()).toEqual(['other-old', 'tycho-chrome-young']);
    rmSync(folder, { recursive: true });
  });
});

describe('guard', () => {
  const idle = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

  it('keeps the profile of a running Chrome young, so that a sweep does not remove it', async () => {
    const chrome = idle();
    const profile = mkdtempSync(join(tmpdir(), 'guard-'));
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
    utimesSync(profile, twoHoursAgo, twoHoursAgo);
    guard(chrome, profile);
    await expect.poll(() => Date.now() - statSync(profile).mtimeMs, { timeout: 5000 }).toBeLessThan(60_000);
    chrome.kill();
    await expect.poll(() => existsSync(profile), { timeout: 5000 }).toBe(false);
  });

  it('ends Chrome and removes its profile when the process that launched it is killed', async () => {
    const owner = idle();
    const chrome = idle();
    const profile = mkdtempSync(join(tmpdir(), 'guard-'));
    const exited = new Promise((done) => chrome.once('exit', done));
    guard(chrome, profile, owner.pid);
    owner.kill('SIGKILL');
    await exited;
    expect(chrome.signalCode).toBe('SIGKILL');
    await expect.poll(() => existsSync(profile), { timeout: 5000 }).toBe(false);
  });
});

describe('closeChrome', () => {
  it('leaves Chrome to exit after Browser.close, without a signal', async () => {
    const { child, port } = await standIn('exits');
    await closeChrome(child, port);
    expect([child.exitCode, child.signalCode]).toEqual([0, null]);
  });

  it('does not wait for a helper of Chrome that keeps its error stream open, as the updater of Chrome on macOS does', async () => {
    const { child, port } = await standIn('exits-before-its-helper');
    await closeChrome(child, port);
    expect(child.exitCode).toBe(0);
    expect(child.stderr!.destroyed).toBe(true);
  });

  it('ends a Chrome that does not exit after Browser.close', async () => {
    const { child, port } = await standIn('hangs');
    const start = performance.now();
    await closeChrome(child, port, 500);
    expect(child.signalCode).toBe('SIGTERM');
    expect(performance.now() - start).toBeGreaterThanOrEqual(500);
  });

  it('kills a Chrome that ignores Browser.close and SIGTERM, in a bounded time', async () => {
    const { child, port } = await standIn('ignores-sigterm');
    const start = performance.now();
    await closeChrome(child, port, 500);
    expect(child.signalCode).toBe('SIGKILL');
    expect(performance.now() - start).toBeLessThan(5000);
  }, 15000);
});

describe.skipIf(chromePath === null || process.platform !== 'darwin')('a Chrome of the driver on macOS', () => {
  it('does not copy its app into a temp folder', async () => {
    for (let attempt = 1; ; attempt++) {
      const before = new Set(codeSignClones());
      const chrome = await Chrome.launch(chromePath!);
      const copies = codeSignClones().filter((clone) => !before.has(clone));
      await chrome.close();
      if (copies.length === 0) return;
      expect(attempt, `a copy of the app was made at each of 3 starts of Chrome, the last one at ${copies}`).toBeLessThan(3);
    }
  }, 60000);
});
