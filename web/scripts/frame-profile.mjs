import { extname, resolve, sep } from 'node:path';
import { serve, sleep, startChrome } from './headless.mjs';

const args = process.argv.slice(2);
const page = args.find((a) => !a.startsWith('--') && extname(a) === '.html');
if (page === undefined) {
  console.error(
    'usage: node web/scripts/frame-profile.mjs <page.html> [--frames N] [--size WxH] [--dpr D] [--set input=value]... [--no-cache] [--compare-cache] [--drag id:from:to [--switch input=value]...] [--json]',
  );
  process.exit(2);
}
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const frames = Number(option('--frames', '600'));
const [width, height] = option('--size', '1600x1000').split('x').map(Number);
const dpr = Number(option('--dpr', '2'));
const sets = args.flatMap((a, i) => (a === '--set' ? [args[i + 1].split('=')] : []));
const json = args.includes('--json');
const cache = !args.includes('--no-cache');
const compare = args.includes('--compare-cache');
const drag = option('--drag', null);
const switches = args.flatMap((a, i) => (a === '--switch' ? [args[i + 1].split('=')] : []));

const root = resolve('.');
const target = resolve(page);
if (!target.startsWith(root + sep)) {
  console.error(`${page} is outside the working directory ${root}, which the script serves`);
  process.exit(2);
}

const server = await serve(root);
const url = server.url(target);
const chrome = await startChrome();

const MEASURE = `(async (frames, sets, cache) => {
  const v = document.querySelector('tycho-viewer');
  v.renderer.cacheStatic = cache;
  const frameCount = v.scene.clock.frame_count;
  for (const [id, value] of sets) {
    const input = v.scene.inputs[id];
    const parsed = input.kind === 'parameter' ? Number(value) : input.kind === 'toggle' ? value === 'true' : value;
    v.store.update((s) => ({ ...s, inputs: { ...s.inputs, [id]: parsed } }));
  }
  const glc = v.renderer.gl.getContext();
  const pixel = new Uint8Array(4);
  const revolutions = v.scene.clock.revolutions ?? 1;
  v.store.setPlaying(true);
  v.anchor = { index: 0, time: 0 };
  const at = (q) => (q * 1000 * 8 * revolutions) / v.speed;
  const run = (n, wait) => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const q = (i + 0.37) / n;
      const t0 = performance.now();
      v.tick(at(q));
      if (v.raf) cancelAnimationFrame(v.raf);
      v.raf = 0;
      if (wait) glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, pixel);
      out[i] = performance.now() - t0;
    }
    return Array.from(out);
  };
  run(120, true);
  const cpu = run(frames, false);
  const gpu = run(frames, true);
  v.store.setPlaying(false);
  const renderer = (() => {
    const ext = glc.getExtension('WEBGL_debug_renderer_info');
    return ext ? glc.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  })();
  return { frameCount, panels: v.renderer.panels.size, cpu, gpu, renderer };
})(${frames}, ${JSON.stringify(sets)}, ${cache})`;

const DRAG = `(async (spec, switches) => {
  const [id, from, to] = spec.split(':');
  const v = document.querySelector('tycho-viewer');
  const R = v.renderer;
  const glc = R.gl.getContext();
  const pixel = new Uint8Array(4);
  const set = (x) => v.store.update((s) => ({ ...s, inputs: { ...s.inputs, [id]: x } }));
  const frame = () => {
    v.dirty = true;
    v.tick(performance.now());
    if (v.raf) cancelAnimationFrame(v.raf);
    v.raf = 0;
  };
  const sweep = (coarse) => {
    R.coarseDrags = coarse;
    const out = [];
    for (let i = 0; i < 240; i++) {
      set(Number(from) + ((Number(to) - Number(from)) * (i % 120)) / 119);
      const t0 = performance.now();
      frame();
      glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, pixel);
      out.push(performance.now() - t0);
    }
    return out;
  };
  const fine = sweep(false);
  const coarse = sweep(true);
  const w = glc.drawingBufferWidth;
  const h = glc.drawingBufferHeight;
  const read = () => {
    const px = new Uint8Array(4 * w * h);
    glc.readPixels(0, 0, w, h, glc.RGBA, glc.UNSIGNED_BYTE, px);
    return px;
  };
  const check = (label, n) => {
    for (let i = 0; i < n; i++) frame();
    const cached = read();
    R.cacheStatic = false;
    frame();
    const ref = read();
    R.cacheStatic = true;
    let over32 = 0;
    for (let i = 0; i < ref.length; i++) if (Math.abs(ref[i] - cached[i]) > 32) over32++;
    return { label, over32, channels: ref.length };
  };
  const checks = [];
  await new Promise((r) => setTimeout(r, 400));
  checks.push(check('the refine after the drag', 1));
  checks.push(check('two frames after the refine', 2));
  if (switches.length > 0) {
    for (const [k, value] of switches) v.store.update((s) => ({ ...s, inputs: { ...s.inputs, [k]: value } }));
    checks.push(check('the frame of the change', 1));
    checks.push(check('three frames after the change', 3));
  }
  return { fine, coarse, checks };
})(${JSON.stringify(drag)}, ${JSON.stringify(switches)})`;

const COMPARE = `(async (sets) => {
  const v = document.querySelector('tycho-viewer');
  for (const [id, value] of sets) {
    const input = v.scene.inputs[id];
    const parsed = input.kind === 'parameter' ? Number(value) : input.kind === 'toggle' ? value === 'true' : value;
    v.store.update((s) => ({ ...s, inputs: { ...s.inputs, [id]: parsed } }));
  }
  const glc = v.renderer.gl.getContext();
  const w = glc.drawingBufferWidth;
  const h = glc.drawingBufferHeight;
  const revolutions = v.scene.clock.revolutions ?? 1;
  v.store.setPlaying(true);
  v.anchor = { index: 0, time: 0 };
  const at = (q) => (q * 1000 * 8 * revolutions) / v.speed;
  const shot = (q) => {
    v.tick(at(q));
    if (v.raf) cancelAnimationFrame(v.raf);
    v.raf = 0;
    const px = new Uint8Array(4 * w * h);
    glc.readPixels(0, 0, w, h, glc.RGBA, glc.UNSIGNED_BYTE, px);
    return px;
  };
  const out = [];
  for (const q of [0.0, 0.37, 0.91]) {
    v.renderer.cacheStatic = false;
    const a = shot(q);
    v.renderer.cacheStatic = true;
    shot(q);
    const b = shot(q);
    let over2 = 0, over32 = 0, max = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i] - b[i]);
      if (d > max) max = d;
      if (d > 2) over2++;
      if (d > 32) over32++;
    }
    out.push({ q, pixels: w * h, max, over2, over32 });
  }
  v.store.setPlaying(false);
  return out;
})(${JSON.stringify(sets)})`;

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { median: at(0.5), p90: at(0.9), p99: at(0.99), max: s[s.length - 1], over8: xs.filter((x) => x > 8.3).length };
};

try {
  const tab = await chrome.openTab();
  await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
  await tab.send('Page.navigate', { url });
  let ready = false;
  for (let i = 0; i < 600 && !ready; i++) {
    await sleep(100);
    ready = await tab.evaluate(`!!document.querySelector('tycho-viewer')?.renderer?.panels.size`).catch(() => false);
  }
  if (!ready) throw new Error('the page did not get a renderer within a minute');
  await tab.evaluate(`(() => { try { localStorage.clear(); } catch {} document.querySelector('tycho-viewer').reset(); return 1; })()`);
  await sleep(1500);
  if (drag !== null) {
    const d = await tab.evaluate(DRAG);
    const f = stats(d.fine);
    const c = stats(d.coarse);
    const ms = (x) => x.toFixed(2);
    console.log(`${page}: 240 frames of a drag of ${drag}, with the GPU wait`);
    console.log('| per frame, ms | median | p90 | p99 | max | over 8.3 ms |');
    console.log('|---|---|---|---|---|---|');
    console.log(`| antialiased rebuilds | ${ms(f.median)} | ${ms(f.p90)} | ${ms(f.p99)} | ${ms(f.max)} | ${f.over8} |`);
    console.log(`| coarse while dragging | ${ms(c.median)} | ${ms(c.p90)} | ${ms(c.p99)} | ${ms(c.max)} | ${c.over8} |`);
    for (const c of d.checks) console.log(`${c.label}: ${c.over32} of ${c.channels} channels differ from the uncached frame by over 32/255`);
    process.exitCode = d.checks.every((c) => c.over32 <= 0.002 * c.channels) ? 0 : 1;
    throw Object.assign(new Error('dragged'), { done: true });
  }
  if (compare) {
    const rows = await tab.evaluate(COMPARE);
    if (json) console.log(JSON.stringify({ page, sets, rows }));
    else {
      console.log(`${page}: frames with the static-layer cache against frames without it`);
      console.log('| progress | channels over 2/255 | over 32/255 | largest difference |');
      console.log('|---|---|---|---|');
      for (const r of rows) console.log(`| ${r.q} | ${r.over2} of ${4 * r.pixels} | ${r.over32} | ${r.max} |`);
    }
    process.exitCode = rows.every((r) => r.over32 <= 0.002 * 4 * r.pixels) ? 0 : 1;
  }
  const result = compare ? null : await tab.evaluate(MEASURE);
  if (result === null) throw Object.assign(new Error('compared'), { done: true });
  const cpu = stats(result.cpu);
  const gpu = stats(result.gpu);
  const ms = (x) => x.toFixed(2);
  if (json) {
    console.log(
      JSON.stringify({
        page,
        frames,
        size: [width, height],
        dpr,
        sets,
        renderer: result.renderer,
        panels: result.panels,
        frame_count: result.frameCount,
        cpu,
        gpu,
      }),
    );
  } else {
    console.log(
      `${page}: ${result.panels} panels, ${result.frameCount} frame indices, ${frames} frames at ${width}x${height} css px, pixel ratio ${dpr}, ${result.renderer}`,
    );
    if (sets.length) console.log(`inputs: ${sets.map(([k, v]) => `${k}=${v}`).join(', ')}`);
    console.log('| per frame, ms | median | p90 | p99 | max | over 8.3 ms |');
    console.log('|---|---|---|---|---|---|');
    console.log(`| CPU only | ${ms(cpu.median)} | ${ms(cpu.p90)} | ${ms(cpu.p99)} | ${ms(cpu.max)} | ${cpu.over8} |`);
    console.log(`| with the GPU wait | ${ms(gpu.median)} | ${ms(gpu.p90)} | ${ms(gpu.p99)} | ${ms(gpu.max)} | ${gpu.over8} |`);
  }
} catch (e) {
  if (!e.done) throw e;
} finally {
  await chrome.close();
  await server.close();
}
