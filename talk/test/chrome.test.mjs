import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { findChrome, launch } from '../scripts/chrome.mjs';

function standIn(t, path) {
  const root = mkdtempSync(join(tmpdir(), 'slides-chrome-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), '');
  return root;
}

test('CHROME_PATH is used first', (t) => {
  const root = standIn(t, 'chrome');
  assert.equal(findChrome({ env: { CHROME_PATH: join(root, 'chrome') }, platform: 'linux' }), join(root, 'chrome'));
});

test('Edge is used on Windows when Chrome is missing', (t) => {
  const path = join('Microsoft', 'Edge', 'Application', 'msedge.exe');
  const root = standIn(t, path);
  assert.equal(findChrome({ env: { 'PROGRAMFILES(X86)': root }, platform: 'win32' }), join(root, path));
});

test('an early exit of Chrome is reported', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'slides-check-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));

  const { status, stderr } = spawnSync(process.execPath, ['scripts/check.mjs', '--out', out], {
    env: { ...process.env, CHROME_PATH: process.execPath },
    encoding: 'utf8',
  });

  assert.match(stderr, /Chrome exited/);
  assert.equal(status, 1);
});

function renderersOf(root) {
  const rows = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command }));
  const below = (pid) => rows.filter((row) => row.parent === pid).flatMap((row) => [row, ...below(row.pid)]);
  return below(root).filter(({ command }) => command.includes('--type=renderer')).map(({ pid }) => pid);
}

const crashes = {
  'crashed': { skip: false, end: (page) => page.send('Page.crash').catch(() => {}) },
  'was killed': {
    skip: process.platform === 'win32',
    end: () => {
      const pids = renderersOf(process.pid);
      assert.ok(pids.length > 0, 'the process of the page was not found');
      for (const pid of pids) process.kill(pid, 'SIGKILL');
    },
  },
};
for (const [how, { skip, end }] of Object.entries(crashes)) {
  test(`a call to a page whose process ${how} fails at once and names the crash`, { skip, timeout: 60000 }, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const names = (what) => (error) => error.message === `the page of Chrome crashed, e.g. since the memory was full, before it answered ${what}`;
    const started = Date.now();
    const inFlight = assert.rejects(page.evaluate('new Promise(() => {})'), names('Runtime.evaluate'));
    const event = assert.rejects(page.next('Page.loadEventFired'), names('Page.loadEventFired'));
    end(page);
    await Promise.all([inFlight, event]);
    await assert.rejects(page.screenshot(), names('Page.captureScreenshot'));
    assert.ok(Date.now() - started < 20000, 'the calls waited for the timeout');
    const other = await browser.newPage();
    assert.equal(await other.evaluate('1 + 1'), 2);
  });
}

test('chromeArgs disables MacAppCodeSignClone on macOS only, in the one --disable-features of a platform', async () => {
  const { chromeArgs } = await import('../scripts/chrome.mjs');
  const features = (platform) => chromeArgs({ profile: 'p', platform }).filter((arg) => arg.startsWith('--disable-features='));
  assert.deepEqual(features('darwin'), ['--disable-features=MacAppCodeSignClone']);
});

test('chromeArgs replaces the keychain by a mock on macOS only', async () => {
  const { chromeArgs } = await import('../scripts/chrome.mjs');
  const mocked = (platform) => chromeArgs({ profile: 'p', platform }).includes('--use-mock-keychain');
  assert.deepEqual(['darwin', 'linux', 'win32'].map(mocked), [true, false, false]);
});

test('close() ends a Chrome that does not exit after Browser.close', { skip: process.platform === 'win32', timeout: 10000 }, async (t) => {
  pipeChrome(t, 'hangClose');
  const signaled = join(dirname(process.env.CHROME_PATH), 'signaled');
  const browser = await launch({ timeout: 500 });
  await browser.close();
  assert.ok(existsSync(signaled));
});

function pipeChrome(t, mode, { hold = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slides-pipe-chrome-'));
  const previous = process.env.CHROME_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const exe = join(root, 'chrome');
  writeFileSync(
    exe,
    `#!/usr/bin/env node
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${hold});
const fs = require('node:fs');
const mode = ${JSON.stringify(mode)};
if (mode === 'refuseSandbox' && !process.argv.includes('--no-sandbox')) {
  fs.appendFileSync(__dirname + '/log', 'refused ');
  process.stderr.write('[1:1:0101/000000.000000:FATAL:zygote_host_impl_linux.cc(132)] No usable sandbox! If you want to live dangerously, you can try using --no-sandbox.\\n');
  process.exit(1);
}
const input = fs.createReadStream(null, { fd: 3 });
const output = fs.createWriteStream(null, { fd: 4 });
const send = (msg) => output.write(JSON.stringify(msg) + '\\0');
fs.writeFileSync(__dirname + '/ready', '');
fs.appendFileSync(__dirname + '/log', 'launch ');
const exitWithoutWaitingForPipeRead = () => process.kill(process.pid, 'SIGKILL');
process.on('SIGTERM', () => {
  fs.writeFileSync(__dirname + '/signaled', '');
  exitWithoutWaitingForPipeRead();
});
let buf = '';
let creates = 0;
let targets = 0;
const closed = [];
const ready = Date.now() + (mode === 'slowStart' ? 1500 : 0);
input.setEncoding('utf8');
input.on('data', function read(chunk) {
  buf += chunk;
  if (Date.now() < ready) {
    setTimeout(() => read(''), ready - Date.now());
    return;
  }
  for (let end; (end = buf.indexOf('\\0')) >= 0;) {
    const msg = JSON.parse(buf.slice(0, end));
    buf = buf.slice(end + 1);
    if (msg.method === 'Target.createTarget') {
      creates++;
      if (mode === 'hangCreateFirst' && creates === 1) continue;
      targets++;
      send({ id: msg.id, result: { targetId: 't' + targets } });
    } else if (msg.method === 'Target.attachToTarget') {
      send({ id: msg.id, result: { sessionId: 's' + msg.params.targetId } });
    } else if (msg.method === 'Target.closeTarget') {
      closed.push(msg.params.targetId);
      fs.appendFileSync(__dirname + '/log', 'closeTarget ');
      if (mode === 'hangCloseFirst' && msg.params.targetId === 't1') continue;
      send({ id: msg.id, result: { success: true } });
    } else if (msg.method === 'Page.enable') {
      if (mode === 'hangAll' || ((mode === 'hangFirst' || mode === 'hangCloseFirst') && msg.sessionId === 'st1')) continue;
      if (mode === 'detachFirst' && msg.sessionId === 'st1') {
        send({ method: 'Target.detachedFromTarget', params: { sessionId: 'st1', targetId: 't1' } });
        continue;
      }
      send({ id: msg.id, result: {} });
    } else if (msg.method === 'Runtime.evaluate' && msg.params.expression.includes('.pdf-page')) {
      send({ id: msg.id, result: { result: { value: mode === 'hangPrint' ? 1 : 40 } } });
    } else if (msg.method === 'Runtime.evaluate') {
      send({ id: msg.id, result: { result: { value: { creates, targets, closed } } } });
    } else if (msg.method === 'Page.printToPDF') {
      if (mode === 'slowPrint') setTimeout(() => send({ id: msg.id, result: { data: Buffer.from('%PDF-'.repeat(200000)).toString('base64') } }), 1000);
    } else if (msg.method === 'Page.captureScreenshot' && mode === 'garbledShot') {
      output.write('{"id": ' + msg.id + ', "result": \\0');
    } else if (msg.method === 'Page.captureScreenshot') {
      if (mode === 'hangShotOnce' && !fs.existsSync(__dirname + '/hung')) {
        fs.writeFileSync(__dirname + '/hung', '');
        continue;
      }
      send({ id: msg.id, result: { data: '' } });
    } else if (msg.method === 'Browser.close') {
      fs.appendFileSync(__dirname + '/log', 'close ');
      send({ id: msg.id, result: {} });
      if (mode === 'slowClose') setTimeout(exitWithoutWaitingForPipeRead, 300);
      else if (mode !== 'hangClose') process.exit(0);
    } else {
      send({ id: msg.id, result: {} });
    }
  }
});
`,
    { mode: 0o755 },
  );
  process.env.CHROME_PATH = exe;
  return Object.assign(async () => {
    while (!existsSync(join(root, 'ready'))) await sleep(10);
  }, { log: () => readFileSync(join(root, 'log'), 'utf8') });
}

test('chromeArgs keeps the sandbox of Chrome on every platform unless it is turned off, and sends a staged deck through its proxy', async () => {
  const { chromeArgs } = await import('../scripts/chrome.mjs');
  for (const platform of ['linux', 'darwin', 'win32']) {
    assert.ok(!chromeArgs({ profile: 'p', platform }).includes('--no-sandbox'), platform);
    assert.ok(chromeArgs({ profile: 'p', platform, sandbox: false }).includes('--no-sandbox'), platform);
  }
  const proxied = chromeArgs({ profile: 'p', proxy: 'http://127.0.0.1:9' });
  assert.ok(proxied.includes('--proxy-server=http://127.0.0.1:9'));
  assert.ok(proxied.includes('--proxy-bypass-list=<-loopback>'));
  assert.ok(!chromeArgs({ profile: 'p' }).some((arg) => arg.startsWith('--proxy')));
});

test('chromeArgs trusts a certificate only by the hash of its public key that is given', async () => {
  const { chromeArgs } = await import('../scripts/chrome.mjs');
  assert.ok(chromeArgs({ profile: 'p', trust: 'abc=' }).includes('--ignore-certificate-errors-spki-list=abc='));
  assert.ok(!chromeArgs({ profile: 'p' }).some((arg) => arg.startsWith('--ignore-certificate-errors')));
});

test('a Chrome that cannot start its sandbox is launched again without it, and later launches skip the sandbox at once', { skip: process.platform === 'win32', timeout: 15000 }, async (t) => {
  const chrome = pipeChrome(t, 'refuseSandbox');
  const written = [];
  const write = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (chunk, ...rest) {
    written.push(String(chunk));
    return write.call(this, chunk, ...rest);
  });
  await (await launch({ timeout: 5000 })).close();
  await (await launch({ timeout: 5000 })).close();
  assert.equal(chrome.log(), 'refused launch close launch close ');
  assert.equal(written.filter((text) => text.includes('run without it')).length, 1, written.join(''));
});
