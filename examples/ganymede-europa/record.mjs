import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromeArgs, closeChrome, findChrome } from '../../web/scripts/chrome.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const [page, out] = args;
const [width, height] = option('--size', '1280x720').split('x').map(Number);
const ratio = Number(option('--ratio', '1'));
const theme = option('--theme', 'dark');
const [from, to] = option('--from-to', '0,1e9').split(',').map(Number);
const minimal = args.includes('--minimal');
const WORKERS = 4;
const PER_SECOND = 60;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const PLACES = `(() => {
  const [id, { camera, rect }] = [...v.renderer.panels][0];
  const names = {};
  for (const { layer, x, y } of v.renderer.paintInfo(id).labels) names[layer.text.source ?? layer.text] = [x + (layer.offset?.[0] ?? 0), y + (layer.offset?.[1] ?? 0)];
  return { names, matrix: [...camera.matrixWorld.elements], width: rect.w, height: rect.h };
})()`;

async function open() {
  const profile = mkdtempSync(join(tmpdir(), 'ganymede-europa-'));
  const chrome = spawn(findChrome(), [...chromeArgs(profile, 0), '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let port;
  let target;
  for (let i = 0; i < 100 && target === undefined; i++) {
    try {
      [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
      target = await (
        await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
          method: 'PUT',
        })
      ).json();
    } catch {
      await sleep(100);
    }
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, failed) => ((ws.onopen = done), (ws.onerror = failed)));
  const pending = new Map();
  const messages = [];
  let id = 0;
  let loaded;
  const load = new Promise((done) => (loaded = done));
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Page.loadEventFired') loaded();
    if (message.method === 'Runtime.exceptionThrown') messages.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    if (message.method === 'Runtime.consoleAPICalled') messages.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const send = (method, params = {}) =>
    new Promise((done) => {
      pending.set(++id, done);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const { result } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.exception?.description ?? 'failed');
    return result.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: ratio,
    mobile: width < height,
  });
  await send('Page.navigate', { url: pathToFileURL(resolve(page)).href });
  await load;
  await run(`(async () => {
    const ready = async () => {
      window.v = document.querySelector('tycho-viewer');
      for (let i = 0; i < 400 && !v?.state; i++) await new Promise((done) => setTimeout(done, 50));
      if (!v?.state) throw new Error('the viewer did not load');
    };
    await ready();
    if (${minimal}) {
      const copy = v.cloneNode(true);
      copy.setAttribute('minimal', '');
      v.replaceWith(copy);
      await ready();
    }
    v.setAttribute('theme', '${theme}');
    v.pause();
    await new Promise((done) => setTimeout(done, 400));
  })()`);
  const close = async () => {
    ws.close();
    await closeChrome(chrome, port);
    rmSync(profile, { recursive: true, force: true });
  };
  return { send, run, messages, close };
}

const folder = mkdtempSync(join(tmpdir(), 'ganymede-europa-pictures-'));
const rows = [];
let next = 0;
let last = Infinity;
let first = 0;
async function work() {
  const { send, run, messages, close } = await open();
  try {
    const seconds = await run('v.scene.clock.seconds');
    first = Math.round(from * PER_SECOND);
    last = Math.min(Math.round(to * PER_SECOND), Math.round(seconds * PER_SECOND) - 1);
    next = Math.max(next, first);
    while (next <= last) {
      const k = next++;
      const at = (k + 0.25) / PER_SECOND;
      const places = await run(`(async () => {
        v.seek(${at});
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return ${PLACES};
      })()`);
      const { result } = await send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 95,
      });
      writeFileSync(join(folder, `${String(k - first).padStart(5, '0')}.jpg`), Buffer.from(result.data, 'base64'));
      rows[k - first] = { second: k / PER_SECOND, ...places };
    }
    if (messages.length > 0) console.log('messages of the page:', [...new Set(messages)].join('\n'));
  } finally {
    await close();
  }
}

try {
  await Promise.all(Array.from({ length: WORKERS }, work));
  mkdirSync(resolve(out, '..'), { recursive: true });
  const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const encode = ['-v', 'error', '-y', '-framerate', String(PER_SECOND), '-i', join(folder, '%05d.jpg'), '-vf', even];
  spawnSync('ffmpeg', [...encode, '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: 'inherit' });
  writeFileSync(out.replace(/\.mp4$/, '.json'), JSON.stringify(rows));
  console.log(`${rows.length} pictures in ${out}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
