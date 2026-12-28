import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve, sleep, startChrome, waitFor } from './headless.mjs';

const USAGE = `usage: node web/scripts/record.mjs [--observer observer/_build] [--record observer/record.json] [--base <build of the base>] [--rounds N]

  Measures the bytes and the draw calls of the Solar system ephemeris page, and fails when a limit on the bytes is passed or
  when a count of draw calls differs from the record. The limits and the counts are changed by hand in the record. The bytes of
  the moons are those that are sent after a view is asked for until its moons are in motion.
  With --base, it measures only the frame time of the page of --observer against the page of --base, in interleaved rounds,
  and fails when the page of --observer is slower beyond the threshold.`;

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
const rounds = Number(option('--rounds', '6'));

const PAGE = 'solar-system-ephemeris/index.html';
const RUNTIME = 'tycho.js';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DAYS = 9496.5;
const CPU_THROTTLING = 4;
const TIMED_VIEWS = ['full', 'earth'];
const FRAMES = 60;
const TABS = 4;
const WARM_FRAMES = 10;
const WARM_ROUNDS = 1;
const SLOWER = 0.05;

const viewer = `document.querySelector('tycho-viewer')`;

const SETTLE = `(() => {
  const v = ${viewer};
  const clock = v.scene.clock;
  const [from, to] = clock.range;
  v.pause();
  v.store.setFrame(Math.round(((${DAYS} - from) / (to - from)) * clock.frame_count));
  v.invalidate();
  return true;
})()`;

const SHOW = (panel) => `(${viewer}.showView(${JSON.stringify(panel)}), true)`;

const MOVING = (panel) => `(() => {
  const { scene, geometry } = ${viewer};
  const { views } = scene.controls.find((c) => c.kind === 'views').views.find((v) => v.panel === ${JSON.stringify(panel)});
  return views.filter((v) => scene.inputs[v.toggle].default).every((v) => {
    const { positions, channels } = scene.trajectory_sets[v.panel];
    return channels.t.start + (geometry.data.array(positions).shape[0] - 1) * channels.t.step >= scene.clock.range[1];
  });
})()`;

const DRAW_CALLS = `(async () => {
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
  await v.renderer.ready();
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
  const start = ((${DAYS} - from) / (to - from)) * clock.frame_count;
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
  await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await tab.send('Emulation.setDeviceMetricsOverride', PHONE);
  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await tab.send('Page.navigate', { url: server.url(PAGE) });
  await waitFor(
    tab,
    `${viewer}?.renderer?.connected && ${viewer}.renderer.panels.size > 0 && ${viewer}.dataset.shown !== undefined`,
    'the page did not show the Solar system',
  );
  return tab;
}

async function quiet(server, ms = 250, tries = 240) {
  for (let seen = -1, left = tries; seen !== server.served.length; left -= 1) {
    if (left === 0) throw new Error(`the page kept fetching files for ${(tries * ms) / 1000} s`);
    seen = server.served.length;
    await sleep(ms);
  }
}

const viewFiles = (folder) => {
  const files = JSON.parse(readFileSync(resolve(folder, 'solar-system-ephemeris/views.json'), 'utf8'));
  return Object.fromEntries(Object.entries(files).map(([view, parts]) => [view, [parts].flat()]));
};
const shows = (file) => `${viewer}.dataset.shown.split(' ').includes(${JSON.stringify(file)})`;
const viewPanels = (folder) => {
  const scene = JSON.parse(readFileSync(resolve(folder, 'solar-system-ephemeris/scene.tys'), 'utf8'));
  return scene.controls.find((c) => c.kind === 'views').views.flatMap((v) => [v.panel, ...(v.views ?? []).map((w) => w.panel)]);
};

async function exactCount(chrome, server, panel, files) {
  server.served.length = 0;
  const tab = await openPage(chrome, server);
  await quiet(server);
  const opened = server.served.length;
  const planet = files?.length > 1 && files.at(-1) === `${panel}.tyd`;
  const moving = planet && (await tab.evaluate(MOVING(panel)));
  if (panel !== 'full') {
    await tab.evaluate(SHOW(panel));
    await waitFor(tab, shows(files.at(-1)), `the view ${panel} did not load its arrays`);
    await quiet(server);
  }
  await tab.evaluate(SETTLE);
  const draw_calls = await tab.evaluate(DRAW_CALLS);
  const fetched = server.served.slice(panel === 'full' ? 0 : opened).filter((r) => r.status === 200);
  await tab.close();
  const sum = (responses) => responses.reduce((total, r) => total + r.bytes, 0);
  const sent = () => sum(fetched.slice(0, 1 + fetched.findIndex((r) => r.path.endsWith(`/${files[0]}`))));
  const moons = !planet ? null : moving ? 0 : sent();
  return { bytes: sum(fetched), moons, draw_calls };
}

async function exactCounts(chrome) {
  const files = viewFiles(observer);
  const views = Object.fromEntries(viewPanels(observer).map((panel) => [panel, null]));
  const left = Object.keys(views);
  const count = async () => {
    const server = await serve(observer);
    try {
      while (left.length > 0) {
        const panel = left.shift();
        views[panel] = await exactCount(chrome, server, panel, files[panel]);
        console.log(`${panel}: ${views[panel].bytes} bytes, ${views[panel].draw_calls} draw calls`);
      }
    } finally {
      await server.close();
    }
  };
  await Promise.all(Array.from({ length: TABS }, count));
  return views;
}

async function framePage(chrome, server, panel) {
  const tab = await openPage(chrome, server);
  if (panel !== 'full') {
    await tab.evaluate(SHOW(panel));
    await waitFor(tab, shows(viewFiles(server.root)[panel].at(-1)), `the view ${panel} did not load`);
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

async function checkCounts(chrome) {
  const { bytes_limit, draw_calls } = JSON.parse(readFileSync(recordPath, 'utf8'));
  const views = await exactCounts(chrome);
  const faults = [];
  const within = (what, bytes, limit) => {
    console.log(`${what}: ${bytes} of at most ${limit} bytes`);
    if (!(bytes <= limit)) faults.push(`${what}: ${bytes} bytes, over the limit of ${limit}`);
  };
  within('the runtime', statSync(resolve(observer, RUNTIME)).size, bytes_limit.runtime);
  for (const [panel, { bytes, moons }] of Object.entries(views)) {
    within(`the view ${panel}`, bytes, panel === 'full' ? bytes_limit.opening : bytes_limit.view);
    if (moons !== null) within(`the moons of the view ${panel}`, moons, bytes_limit.moons);
  }
  for (const panel of new Set([...Object.keys(draw_calls), ...Object.keys(views)])) {
    const now = views[panel]?.draw_calls;
    if (now !== draw_calls[panel]) faults.push(`the view ${panel}: ${now ?? 'missing'} draw calls, and the record is ${draw_calls[panel] ?? 'missing'}`);
  }
  if (faults.length === 0) return;
  process.exitCode = 1;
  console.log(`${faults.join('\n')}\nWhen the change is wanted, write the new number into ${recordPath} by hand.`);
}

async function compareFrameTimes(chrome) {
  const builds = [resolve(base), observer];
  const times = await frameTimes(chrome, builds);
  const ratio = (t, panel) => median(t[panel][1].map((x, i) => x / t[panel][0][i]));
  console.log(`| view | base, ms | head, ms | head / base, median of the rounds |`);
  console.log(`|---|---|---|---|`);
  for (const panel of TIMED_VIEWS) {
    const [b, h] = times[panel];
    console.log(`| ${panel} | ${median(b).toFixed(3)} | ${median(h).toFixed(3)} | ${ratio(times, panel).toFixed(4)} |`);
  }
  const slower = TIMED_VIEWS.filter((panel) => ratio(times, panel) > 1 + SLOWER);
  const again = slower.length === 0 ? null : await frameTimes(chrome, builds, slower);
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

const chrome = await startChrome(chromeExtra);
try {
  await (base === null ? checkCounts(chrome) : compareFrameTimes(chrome));
} finally {
  await chrome.close();
}
