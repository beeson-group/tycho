import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Chrome, findChrome } from "../../../web/test/chrome-driver.ts";

type View = {
  name: string;
  view: string;
  labels: string[];
  seconds: number[];
  distances?: Record<string, number>;
  unchecked?: string[];
  outside?: string[];
  reveal?: string[];
  revealed?: string[];
  anywhere?: string[];
};
type Job = {
  page: string;
  sizes: [number, number][];
  views: View[];
  show?: string[];
  outside?: string[];
  zoomOut?: string;
};

const WHEEL_NOTCHES = 400;
const NOTCHES_PER_EVENT = 5;

const job = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Job;
const path = findChrome();
if (path === null) {
  console.log(JSON.stringify({ skip: "no Chrome" }));
  process.exit(0);
}

const SHOW = `(async (view, seconds) => {
  const v = document.querySelector('tycho-viewer');
  v.showView(view);
  v.pause();
  v.seek(seconds);
  for (let k = 0; k < 6; k++) await new Promise((r) => requestAnimationFrame(r));
})`;

const MEASURE = `(async () => {
  const v = document.querySelector('tycho-viewer');
  for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  const host = [...v.shadowRoot.querySelectorAll('.panel')].find((h) => h.getBoundingClientRect().width > 0);
  const box = host.getBoundingClientRect();
  const band = { left: box.left, right: box.right, top: host.querySelector('.pheader').getBoundingClientRect().bottom, bottom: host.querySelector('.preadout').getBoundingClientRect().top };
  const p = [...v.renderer.panels.values()].find((q) => q.element !== null && host.contains(q.element));
  const canvas = v.renderer.canvas.getBoundingClientRect();
  const x0 = canvas.left + p.rect.x;
  const y0 = canvas.top + p.rect.y;
  const text = (t) => (typeof t === 'string' ? t : t.map((part) => (typeof part === 'string' ? part : (part.text ?? part.sub ?? part.sup ?? ''))).join(''));
  const anchors = [];
  for (const d of p.draws.values()) {
    if (d.layer?.kind === 'label') {
      const a = v.renderer.labelAnchor(p, d, p.camera.position.clone().set(1, 1, 1));
      anchors.push(a === null ? { text: text(d.layer.text), outside: true } : { text: text(d.layer.text), left: x0 + a[0] + d.box[0], top: y0 + a[1] + d.box[1], right: x0 + a[0] + d.box[2], bottom: y0 + a[1] + d.box[3] });
    } else if (d.label != null && d.at != null && d.group.visible) {
      if (d.at.clone().applyMatrix4(p.camera.matrixWorldInverse).z >= 0) {
        anchors.push({ text: text(d.label), outside: true, distance: d.at.length() });
        continue;
      }
      const s = d.at.clone().project(p.camera);
      const x = x0 + ((s.x + 1) / 2) * p.rect.w;
      const y = y0 + ((1 - s.y) / 2) * p.rect.h;
      anchors.push({ text: text(d.label), left: x, right: x, top: y, bottom: y, distance: d.at.length() });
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
  distance?: number;
};
const inside = (b: Box, band: Omit<Box, "text">) =>
  !b.outside &&
  b.left >= band.left &&
  b.right <= band.right &&
  b.top >= band.top &&
  b.bottom <= band.bottom;
const failures: string[] = [];
const overlaps: string[] = [];
const chrome = await Chrome.launch(path, ["--use-angle=swiftshader"]);
const measure = () =>
  chrome.evaluate<{
    band: Omit<Box, "text">;
    anchors: Box[];
    spans: Box[];
    date: string;
  }>(`${MEASURE}()`);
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
      for (const id of ${JSON.stringify(job.show ?? [])}) document.querySelector('tycho-viewer').setInput(id, true);
    })()`);
    for (const view of job.views) {
      for (const seconds of view.seconds) {
        await chrome.evaluate(
          `${SHOW}(${JSON.stringify(view.view)}, ${seconds})`,
        );
        for (const pass of view.reveal === undefined
          ? ["opened"]
          : ["opened", "revealed"]) {
          if (pass === "revealed")
            await chrome.evaluate(
              `(async () => { for (const id of ${JSON.stringify(view.reveal)}) document.querySelector('tycho-viewer').setInput(id, true); for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r)); })()`,
            );
          const wanted = pass === "revealed" ? view.revealed! : view.labels;
          let m = await measure();
          let notches = 0;
          if (job.zoomOut !== undefined) {
            const [x, y] = [
              (m.band.left + m.band.right) / 2,
              (m.band.top + m.band.bottom) / 2,
            ];
            const shown = () =>
              m.spans.some(
                (b) => b.text === job.zoomOut && inside(b, m.band),
              ) &&
              m.anchors
                .filter((b) => b.text === job.zoomOut)
                .every((b) => inside(b, m.band));
            while (!shown() && notches < WHEEL_NOTCHES) {
              await chrome.send("Input.dispatchMouseEvent", {
                type: "mouseWheel",
                x,
                y,
                deltaX: 0,
                deltaY: 100 * NOTCHES_PER_EVENT,
              });
              notches += NOTCHES_PER_EVENT;
              m = await measure();
            }
          }
          const where = `${w}x${h} ${view.name}${pass === "revealed" ? " revealed" : ""} ${m.date}${notches > 0 ? ` after ${notches} wheel notches` : ""}`;
          const texts = m.anchors.map((a) => a.text).sort();
          if (JSON.stringify(texts) !== JSON.stringify([...wanted].sort()))
            failures.push(
              `${where}: labels ${texts.join(", ")}, not ${wanted.join(", ")}`,
            );
          const boxes = [
            ...m.anchors.filter((a) => !a.outside && a.right > a.left),
            ...m.spans,
          ];
          for (const [i, a] of boxes.entries())
            for (const b of boxes.slice(i + 1))
              if (
                a.left < b.right &&
                b.left < a.right &&
                a.top < b.bottom &&
                b.top < a.bottom
              )
                (job.zoomOut !== undefined &&
                [a.text, b.text].includes(job.zoomOut)
                  ? failures
                  : overlaps
                ).push(
                  `${where}: ${a.text} at ${[a.left, a.top, a.right, a.bottom].map(Math.round).join(",")} overlaps ${b.text} at ${[b.left, b.top, b.right, b.bottom].map(Math.round).join(",")}`,
                );
          if (
            job.zoomOut !== undefined &&
            !m.spans.some((b) => b.text === job.zoomOut && inside(b, m.band))
          )
            failures.push(
              `${where}: ${job.zoomOut} is not shown inside the panel`,
            );
          for (const [label, want] of Object.entries(view.distances ?? {}))
            for (const a of m.anchors.filter((b) => b.text === label))
              if (!(Math.abs(a.distance! - want) <= 0.01 * want))
                failures.push(
                  `${where}: ${label} is ${Math.round(a.distance!)} km from the center, not ${Math.round(want)} km`,
                );
          const placed = (b: Box) =>
            b.outside
              ? "none"
              : [b.left, b.top, b.right, b.bottom].map(Math.round).join(",");
          const band = [m.band.left, m.band.top, m.band.right, m.band.bottom]
            .map(Math.round)
            .join(",");
          for (const b of [...m.anchors, ...m.spans]) {
            if (
              (job.zoomOut !== undefined && b.text !== job.zoomOut) ||
              (view.unchecked ?? []).includes(b.text) ||
              (view.anywhere ?? []).includes(b.text)
            )
              continue;
            const away =
              job.zoomOut === undefined &&
              [...(job.outside ?? []), ...(view.outside ?? [])].includes(
                b.text,
              );
            if (away && inside(b, m.band))
              failures.push(
                `${where}: ${b.text} at ${placed(b)}, inside ${band}`,
              );
            if (!away && !inside(b, m.band))
              failures.push(
                `${where}: ${b.text} at ${placed(b)}, outside ${band}`,
              );
          }
        }
        if (view.reveal !== undefined)
          await chrome.evaluate(
            `(async () => { for (const id of ${JSON.stringify(view.reveal)}) document.querySelector('tycho-viewer').setInput(id, false); })()`,
          );
      }
    }
  }
} finally {
  await chrome.close();
}
console.log(JSON.stringify({ failures, overlaps }));
