import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Chrome, findChrome } from "../../../web/test/chrome-driver.ts";

type View = { button: number; labels: string[]; seconds: number[] };
type Job = { page: string; sizes: [number, number][]; views: View[] };

const job = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Job;
const path = findChrome();
if (path === null) {
  console.log(JSON.stringify({ skip: "no Chrome" }));
  process.exit(0);
}

const MEASURE = `(async (button, seconds) => {
  const v = document.querySelector('tycho-viewer');
  v.shadowRoot.querySelectorAll('.views button')[button].click();
  v.pause();
  v.seek(seconds);
  for (let k = 0; k < 6; k++) await new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => setTimeout(r, 200));
  for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  const host = [...v.shadowRoot.querySelectorAll('.panel')].find((h) => h.getBoundingClientRect().width > 0);
  const box = host.getBoundingClientRect();
  const band = { left: box.left, right: box.right, top: host.querySelector('.pheader').getBoundingClientRect().bottom, bottom: host.querySelector('.preadout').getBoundingClientRect().top };
  const p = [...v.renderer.panels.values()].find((q) => q.element !== null && host.contains(q.element));
  const canvas = v.renderer.canvas.getBoundingClientRect();
  const x0 = canvas.left + p.rect.x;
  const y0 = canvas.top + p.rect.y;
  const text = (t) => (typeof t === 'string' ? t : t.map((part) => (typeof part === 'string' ? part : (part.sub ?? part.sup ?? ''))).join(''));
  const anchors = [];
  for (const d of p.draws.values()) {
    if (d.layer?.kind === 'label') {
      const a = v.renderer.labelAnchor(p, d, d.at.clone().set(1, 1, 1));
      anchors.push(a === null ? { text: text(d.layer.text), outside: true } : { text: text(d.layer.text), left: x0 + a[0] + d.box[0], top: y0 + a[1] + d.box[1], right: x0 + a[0] + d.box[2], bottom: y0 + a[1] + d.box[3] });
    } else if (d.label != null && d.at != null && d.group.visible) {
      const s = d.at.clone().project(p.camera);
      const x = x0 + ((s.x + 1) / 2) * p.rect.w;
      const y = y0 + ((1 - s.y) / 2) * p.rect.h;
      anchors.push({ text: text(d.label), left: x, right: x, top: y, bottom: y });
    }
  }
  const spans = [...host.querySelectorAll('.labels > span')].filter((s) => !s.hidden).map((s) => {
    const r = s.getBoundingClientRect();
    return { text: s.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
  return { band, anchors, spans, date: (v.shadowRoot.textContent.match(/\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d/) ?? [''])[0] };
})`;

type Box = {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  outside?: boolean;
};
const failures: string[] = [];
const chrome = await Chrome.launch(path, ["--use-angle=swiftshader"]);
try {
  await chrome.send("Page.enable");
  await chrome.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  for (const [w, h] of job.sizes) {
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
    for (const view of job.views) {
      for (const seconds of view.seconds) {
        const m = await chrome.evaluate<{
          band: Omit<Box, "text">;
          anchors: Box[];
          spans: Box[];
          date: string;
        }>(`${MEASURE}(${view.button}, ${seconds})`);
        const where = `${w}x${h} ${view.labels[0]} ${m.date}`;
        const texts = m.anchors.map((a) => a.text).sort();
        if (JSON.stringify(texts) !== JSON.stringify([...view.labels].sort()))
          failures.push(
            `${where}: labels ${texts.join(", ")}, not ${view.labels.join(", ")}`,
          );
        for (const b of [...m.anchors, ...m.spans]) {
          const inside =
            !b.outside &&
            b.left >= m.band.left &&
            b.right <= m.band.right &&
            b.top >= m.band.top &&
            b.bottom <= m.band.bottom;
          if (!inside)
            failures.push(
              `${where}: ${b.text} at ${b.outside ? "none" : [b.left, b.top, b.right, b.bottom].map(Math.round).join(",")}, outside ${[m.band.left, m.band.top, m.band.right, m.band.bottom].map(Math.round).join(",")}`,
            );
        }
      }
    }
  }
} finally {
  await chrome.close();
}
console.log(JSON.stringify({ failures }));
