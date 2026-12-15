import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { serve, sleep, startChrome, waitFor } from './headless.mjs';

const USAGE = `usage: node web/scripts/record.mjs [--observer observer/_build] [--record observer/record.json] [--base <build of the base>] [--out <file>] [--rounds N]

  Measures the bytes and the draw calls of the Solar system ephemeris page, and fails when one differs from the record.
  With --base, it also measures the frame time of the page of --observer against the page of --base, in interleaved rounds,
  and fails when the page of --observer is slower beyond the threshold. With --out, it writes the record that it measured.`;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
if (args.includes('--help')) {
  console.error(USAGE);
  process.exit(2);
}
const observer = resolve(option('--observer', 'observer/_build'));
const recordPath = resolve(option('--record', 'observer/record.json'));
const base = option('--base', null);
const out = option('--out', null);
const rounds = Number(option('--rounds', '6'));

const PAGE = 'solar-system-ephemeris/index.html';
const RUNTIME = 'tycho.js';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DATE = { label: '2026-01-01 00:00 TDB', days: 9496.5 };
const CPU_THROTTLING = 4;
const TIMED_VIEWS = ['full', 'earth'];
const FRAMES = 60;
const WARM_FRAMES = 10;
const WARM_ROUNDS = 1;
const SLOWER = 0.05;

const viewer = `document.querySelector('tycho-viewer')`;

const SETTLE = `(() => {
  const v = ${viewer};
  const clock = v.scene.clock;
  const [from, to] = clock.range;
  v.pause();
  v.store.setFrame(Math.round(((${DATE.days} - from) / (to - from)) * clock.frame_count));
  v.invalidate();
  return true;
})()`;

const SHOW = (panel) => `(() => {
  const v = ${viewer};
  const label = v.scene.panels[${JSON.stringify(panel)}].label ?? ${JSON.stringify(panel)};
  const button = [...v.shadowRoot.querySelectorAll('.views button')].find((b) => b.getAttribute('aria-label') === label);
  if (button.querySelector('.hold') === null) button.click();
  else button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return true;
})()`;

const DRAW_CALLS = `(() => {
  const v = ${viewer};
  const info = v.renderer.gl.info;
  const frame = () => {
    v.dirty = true;
    v.tick(performance.now());
    if (v.raf) cancelAnimationFrame(v.raf);
    v.raf = 0;
  };
  frame();
  frame();
  info.autoReset = false;
  info.reset();
  frame();
  const calls = info.render.calls;
  info.autoReset = true;
  return calls;
})()`;

const FRAME_TIME = `(() => {
  const v = ${viewer};
  const clock = v.scene.clock;
  const [from, to] = clock.range;
  const start = ((${DATE.days} - from) / (to - from)) * clock.frame_count;
  const glc = v.renderer.gl.getContext();
  const pixel = new Uint8Array(4);
  v.store.setPlaying(true);
  v.anchor = { index: start, time: 0 };
  const times = [];
  for (let i = 0; i < ${WARM_FRAMES + FRAMES}; i++) {
    const t0 = performance.now();
    v.tick((1000 * i) / 60);
    if (v.raf) cancelAnimationFrame(v.raf);
    v.raf = 0;
    v.getBoundingClientRect();
    const t1 = performance.now();
    glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, pixel);
    if (i >= ${WARM_FRAMES}) times.push(t1 - t0);
  }
  v.store.setPlaying(false);
  times.sort((a, b) => a - b);
  return { median: times[times.length >> 1] };
})()`;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

const chromeExtra = ['--enable-unsafe-swiftshader', ...(process.env.CI ? ['--no-sandbox'] : [])];

async function openPage(chrome, server) {
  const tab = await chrome.openTab();
  await tab.send('Emulation.setDeviceMetricsOverride', PHONE);
  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await tab.send('Page.navigate', { url: server.url(PAGE) });
  await waitFor(tab, `${viewer}?.renderer?.panels.size > 0 && ${viewer}.dataset.shown !== undefined`, 'the page did not show the Solar system');
  return tab;
}

async function quiet(server, ms = 250, tries = 240) {
  for (let seen = -1, left = tries; seen !== server.served.length; left -= 1) {
    if (left === 0) throw new Error(`the page kept fetching files for ${(tries * ms) / 1000} s`);
    seen = server.served.length;
    await sleep(ms);
  }
}

const viewFiles = (folder) => JSON.parse(readFileSync(resolve(folder, 'solar-system-ephemeris/views.json'), 'utf8'));
const viewPanels = (folder) => {
  const scene = JSON.parse(readFileSync(resolve(folder, 'solar-system-ephemeris/scene.tys'), 'utf8'));
  return scene.controls.find((c) => c.kind === 'views').views.flatMap((v) => [v.panel, ...(v.views ?? []).map((w) => w.panel)]);
};

async function exactCounts(chrome) {
  const server = await serve(observer);
  const files = viewFiles(observer);
  const views = {};
  try {
    for (const panel of viewPanels(observer)) {
      const tab = await openPage(chrome, server);
      await quiet(server);
      const opened = server.served.length;
      if (panel !== 'full') {
        await tab.evaluate(SHOW(panel));
        await waitFor(tab, `${viewer}.dataset.shown.split(' ').includes(${JSON.stringify(files[panel])})`, `the view ${panel} did not load its arrays`);
        await quiet(server);
      }
      await tab.evaluate(SETTLE);
      await sleep(300);
      const draw_calls = await tab.evaluate(DRAW_CALLS);
      const fetched = server.served.slice(panel === 'full' ? 0 : opened).filter((r) => r.status === 200);
      const bytes = Object.fromEntries(fetched.map((r) => [r.path.replace(/^\//, ''), r.bytes]).sort(([a], [b]) => a.localeCompare(b)));
      views[panel] = { bytes: Object.values(bytes).reduce((a, b) => a + b, 0), files: bytes, draw_calls };
      server.served.length = 0;
      await tab.close();
      console.log(`${panel}: ${views[panel].bytes} bytes, ${draw_calls} draw calls`);
    }
  } finally {
    await server.close();
  }
  return { runtime: { file: RUNTIME, bytes: statSync(resolve(observer, RUNTIME)).size }, views };
}

async function framePage(chrome, server, panel) {
  const tab = await openPage(chrome, server);
  if (panel !== 'full') {
    await tab.evaluate(SHOW(panel));
    await waitFor(tab, `${viewer}.dataset.shown.split(' ').includes(${JSON.stringify(viewFiles(server.root)[panel])})`, `the view ${panel} did not load`);
  }
  await tab.evaluate(SETTLE);
  await sleep(1000);
  await tab.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLING });
  for (let i = 0; i < WARM_ROUNDS; i++) await tab.evaluate(FRAME_TIME);
  return tab;
}

async function frameTimes(chrome, builds, views = TIMED_VIEWS) {
  const servers = await Promise.all(builds.map((s) => serve(s)));
  const layout = [0, 1, 1, 0];
  const times = Object.fromEntries(views.map((panel) => [panel, builds.map(() => [])]));
  try {
    for (const panel of views) {
      const tabs = [];
      for (const i of layout) tabs.push(await framePage(chrome, servers[i], panel));
      for (let round = 0; round < rounds; round++) {
        const order = round % 2 === 0 ? layout.map((_, k) => k) : layout.map((_, k) => layout.length - 1 - k);
        const sums = builds.map(() => 0);
        for (const k of order) {
          await tabs[k].send('Page.bringToFront');
          const { median } = await tabs[k].evaluate(FRAME_TIME);
          sums[layout[k]] += median / 2;
        }
        sums.forEach((x, i) => times[panel][i].push(x));
      }
      for (const tab of tabs) await tab.close();
    }
  } finally {
    for (const server of servers) await server.close();
  }
  return times;
}

const flatten = (value, prefix = '') =>
  value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => flatten(v, prefix === '' ? k : `${prefix}.${k}`)) : [[prefix, value]];

const recordOf = (counts, times) => ({
  page: PAGE,
  screen: { width: PHONE.width, height: PHONE.height, device_pixel_ratio: PHONE.deviceScaleFactor },
  date: DATE.label,
  ...counts,
  frame_time: {
    cpu_throttling: CPU_THROTTLING,
    machine: cpus()[0]?.model ?? 'unknown',
    median_ms: Object.fromEntries(TIMED_VIEWS.map((panel) => [panel, times === null ? null : Number(median(times[panel][1]).toFixed(3))])),
  },
});

const write = (path, record) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n');
  console.log(`wrote ${path}`);
};

const chrome = await startChrome(chromeExtra);
try {
  const counts = await exactCounts(chrome);
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  const was = new Map(flatten({ runtime: record.runtime, views: record.views }));
  const now = new Map(flatten(counts));
  const differ = [...new Set([...was.keys(), ...now.keys()])].filter((k) => was.get(k) !== now.get(k));
  for (const k of differ) {
    const a = was.get(k);
    const b = now.get(k);
    const how = typeof a === 'number' && typeof b === 'number' ? (b > a ? 'worse than' : 'better than') : 'other than';
    console.log(`${k}: the record is ${a ?? 'missing'}, the page gives ${b ?? 'missing'}, ${how} the record`);
  }
  if (differ.length > 0) {
    process.exitCode = 1;
    console.log(
      'The record is measured on the runner of CI. To replace it, download the artifact solar-system-ephemeris-record of the workflow of tycho.observer as observer/record.json.',
    );
  } else console.log(`the bytes and the draw calls of ${Object.keys(counts.views).length} views and the bytes of the runtime match ${recordPath}`);
  const times = base === null ? null : await frameTimes(chrome, [resolve(base), observer]);
  if (times !== null) {
    const ratio = (t, panel) => median(t[panel][1].map((x, i) => x / t[panel][0][i]));
    console.log(`| view | base, ms | head, ms | head / base, median of the rounds |`);
    console.log(`|---|---|---|---|`);
    for (const panel of TIMED_VIEWS) {
      const [b, h] = times[panel];
      console.log(`| ${panel} | ${median(b).toFixed(3)} | ${median(h).toFixed(3)} | ${ratio(times, panel).toFixed(4)} |`);
    }
    const slower = TIMED_VIEWS.filter((panel) => ratio(times, panel) > 1 + SLOWER);
    const again = slower.length === 0 ? null : await frameTimes(chrome, [resolve(base), observer], slower);
    for (const panel of slower) {
      const first = ratio(times, panel);
      const second = ratio(again, panel);
      const confirmed = second > 1 + SLOWER;
      console.log(
        `frame_time.${panel}: the head is ${((first - 1) * 100).toFixed(1)} % slower than the base, beyond ${SLOWER * 100} %, and ${((second - 1) * 100).toFixed(1)} % slower when measured again${confirmed ? '' : ', within the threshold'}`,
      );
      if (confirmed) process.exitCode = 1;
    }
  }
  if (out !== null) write(resolve(out), recordOf(counts, times));
} finally {
  await chrome.close();
}
