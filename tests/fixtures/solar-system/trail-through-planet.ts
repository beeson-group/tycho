import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Chrome, findChrome } from "../../../web/test/chrome-driver.ts";

type Job = {
  page: string;
  size: [number, number];
  view: string;
  via?: string;
  seconds: number;
  step: number;
  frames: number;
  reach: number;
  zoomOut?: number;
  trail?: "read_from" | "trail_origins";
  playing?: boolean;
};

const job = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Job;
const path = findChrome();
if (path === null) {
  console.log(JSON.stringify({ skip: "no Chrome" }));
  process.exit(0);
}

const SETUP = `(async (views) => {
  const v = document.querySelector('tycho-viewer');
  for (const view of views) {
    const b = [...v.shadowRoot.querySelectorAll('.views button')].find((x) => x.getAttribute('aria-label') === view);
    b.click();
    v.pause();
    for (let k = 0; k < 6; k++) await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r, 300));
  }
})`;

const PANEL_CENTER = `(async () => {
  const v = document.querySelector('tycho-viewer');
  const host = [...v.shadowRoot.querySelectorAll('.panel')].find((h) => h.getBoundingClientRect().width > 0);
  const r = host.getBoundingClientRect();
  return [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
})`;

const ISOLATE = `(async (seconds, kind) => {
  const v = document.querySelector('tycho-viewer');
  if (seconds !== null) v.seek(seconds);
  for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
  const host = [...v.shadowRoot.querySelectorAll('.panel')].find((h) => h.getBoundingClientRect().width > 0);
  const p = [...v.renderer.panels.values()].find((q) => q.element !== null && host.contains(q.element));
  const trails = [...p.draws.values()].filter((d) =>
    kind === 'trail_origins' ? d.layer?.kind === 'body' && d.layer.trail_origins === 'clock' : d.layer?.kind === 'trajectories' && d.layer.read_from === 'reference',
  );
  if (trails.length !== 1) return { error: trails.length + ' layers with ' + kind + ', not 1' };
  for (const d of p.draws.values()) d.group.visible = trails.includes(d);
  for (const s of host.querySelectorAll('.labels')) s.style.visibility = 'hidden';
  for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  const c = v.renderer.canvas.getBoundingClientRect();
  const s = p.camera.position.clone().set(0, 0, 0).multiply(p.scene.scale).project(p.camera);
  const center = [c.left + p.rect.x + ((s.x + 1) / 2) * p.rect.w, c.top + p.rect.y + ((1 - s.y) / 2) * p.rect.h];
  const date = (v.shadowRoot.textContent.match(/\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d/) ?? [''])[0];
  return { center, rect: [c.left + p.rect.x, c.top + p.rect.y, p.rect.w, p.rect.h], date };
})`;

const MEASURE = `(async (png, cx, cy, reach) => {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const g = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  g.drawImage(shot, 0, 0);
  const { data, width, height } = g.getImageData(0, 0, shot.width, shot.height);
  const lit = [];
  let top = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      const l = Math.max(data[i], data[i + 1], data[i + 2]);
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= reach * reach && l > 24) lit.push([x + 0.5, y + 0.5, l]);
      top = Math.max(top, l);
    }
  const strong = lit.filter((q) => q[2] >= 0.5 * Math.max(...lit.map((r) => r[2]), 1));
  if (strong.length < 4) return { error: strong.length + ' lit pixels within ' + reach + ' px of the center' };
  let sw = 0, mx = 0, my = 0;
  for (const [x, y, w] of strong) (sw += w), (mx += w * x), (my += w * y);
  (mx /= sw), (my /= sw);
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y, w] of strong) (sxx += w * (x - mx) ** 2), (sxy += w * (x - mx) * (y - my)), (syy += w * (y - my) ** 2);
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let ux = Math.cos(angle), uy = Math.sin(angle);
  if ((mx - cx) * ux + (my - cy) * uy < 0) (ux = -ux), (uy = -uy);
  const across = (mx - cx) * -uy + (my - cy) * ux;
  const head = Math.min(...strong.map(([x, y]) => (x - cx) * ux + (y - cy) * uy));
  return { across, head, angle: Math.atan2(uy, ux), pixels: strong.length, top };
})`;

type Frame =
  | {
      date: string;
      across: number;
      head: number;
      angle: number;
      pixels: number;
    }
  | { error: string };
const frames: Frame[] = [];
const chrome = await Chrome.launch(path, ["--use-angle=swiftshader"]);
try {
  const [w, h] = job.size;
  await chrome.send("Page.enable");
  await chrome.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await chrome.send("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: h,
    deviceScaleFactor: 1,
    mobile: w < 600,
  });
  await chrome.send("Page.navigate", { url: pathToFileURL(job.page).href });
  await chrome.evaluate(`(async () => {
    const t0 = Date.now();
    while (!document.querySelector('tycho-viewer')?.renderer?.canvas) {
      if (Date.now() - t0 > 90000) throw new Error('the page did not load');
      await new Promise((r) => setTimeout(r, 50));
    }
  })()`);
  await chrome.evaluate(
    `${SETUP}(${JSON.stringify([...(job.via === undefined ? [] : [job.via]), job.view])})`,
  );
  if (job.zoomOut !== undefined) {
    const [x, y] = await chrome.evaluate<[number, number]>(`${PANEL_CENTER}()`);
    for (let k = 0; k < job.zoomOut; k++)
      await chrome.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY: 100,
      });
  }
  const kind = JSON.stringify(job.trail ?? "read_from");
  await chrome.evaluate(`${ISOLATE}(${job.seconds - job.step}, ${kind})`);
  if (job.playing)
    await chrome.evaluate(`document.querySelector('tycho-viewer').play()`);
  for (let k = 0; k < job.frames; k++) {
    const placed = await chrome.evaluate<
      | { center: [number, number]; rect: number[]; date: string }
      | { error: string }
    >(
      `${ISOLATE}(${job.playing ? null : job.seconds + k * job.step}, ${kind})`,
    );
    if ("error" in placed) {
      frames.push(placed);
      break;
    }
    const { data } = (await chrome.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width: w, height: h, scale: 1 },
    })) as { data: string };
    const m = await chrome.evaluate<Frame>(
      `${MEASURE}(${JSON.stringify(data)}, ${placed.center[0]}, ${placed.center[1]}, ${job.reach})`,
    );
    frames.push("error" in m ? m : { ...m, date: placed.date });
  }
} finally {
  await chrome.close();
}
console.log(JSON.stringify({ frames }));
