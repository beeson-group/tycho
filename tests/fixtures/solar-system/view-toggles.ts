import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { AUDIT } from "../../../web/test/audit.ts";
import { Chrome, findChrome } from "../../../web/test/chrome-driver.ts";

type Job = {
  page: string;
  sizes: [number, number][];
  seconds: number;
  hide: string;
  fly: string;
  inner: string;
};
type Seen = {
  shown: string;
  toggles: Record<string, boolean>;
  drawn: number[];
  labels: string[];
  moved: { element: string; dx: number; dy: number; dw: number; dh: number }[];
  scroll: boolean;
  header: number[];
  overlaps: string[];
};

const constant = (file: string, name: string) =>
  Number(
    readFileSync(
      new URL(`../../../web/src/runtime/${file}`, import.meta.url),
      "utf8",
    ).match(new RegExp(`export const ${name} = (\\d+);`))![1],
  );
const HOLD_MS = constant("element.ts", "HOLD_MS");
const FLIGHT_MS = constant("renderer.ts", "FLIGHT_MS");
const job = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Job;
const path = findChrome();
if (path === null) {
  console.log(JSON.stringify({ skip: "no Chrome" }));
  process.exit(0);
}

const frames = `for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));`;
const HELPERS = `
window.audit = ${AUDIT};
window.v = document.querySelector('tycho-viewer');
window.button = (name) => [...v.shadowRoot.querySelectorAll('.views button')].find((b) => b.getAttribute('aria-label') === name);
window.seen = () => {
  const id = Object.keys(v.state.panels)[0];
  const host = [...v.shadowRoot.querySelectorAll('.panel')].find((h) => h.getBoundingClientRect().width > 0);
  const p = v.renderer.panels.get(id);
  return {
    shown: v.state.panels[id].panel,
    toggles: Object.fromEntries(Object.entries(v.scene.inputs).map(([k, d]) => [k, (v.state.inputs ?? {})[k] ?? d.default])),
    drawn: [...p.draws.entries()].filter(([, d]) => d.group.visible).map(([k]) => k).sort((a, b) => a - b),
    labels: [...host.querySelectorAll('.labels > span')].filter((s) => !s.hidden && s.getClientRects().length > 0).map((s) => s.textContent).sort(),
    scroll: innerWidth < document.documentElement.scrollWidth,
    header: (() => { const r = v.shadowRoot.querySelector('header').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })(),
    overlaps: (() => {
      const shown = (b) => b.getClientRects().length > 0 && getComputedStyle(b).visibility === 'visible';
      const parts = [...v.shadowRoot.querySelectorAll('.views button')].filter(shown);
      parts.push(...v.shadowRoot.querySelectorAll('.add button'));
      const found = [];
      for (let i = 0; i < parts.length; i++)
        for (let j = i + 1; j < parts.length; j++) {
          const [a, b] = [parts[i].getBoundingClientRect(), parts[j].getBoundingClientRect()];
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
            found.push((parts[i].getAttribute('aria-label') ?? 'Add panel') + ' / ' + (parts[j].getAttribute('aria-label') ?? 'Add panel'));
        }
      return found;
    })(),
  };
};
`;

const out: Record<string, Seen[]> = {};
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
    await chrome.send("Page.navigate", { url: "about:blank" });
    await chrome.send("Storage.clearDataForOrigin", {
      origin: "file://",
      storageTypes: "local_storage",
    });
    await chrome.send("Page.navigate", { url: pathToFileURL(job.page).href });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.renderer?.canvas) {
        if (Date.now() - t0 > 90000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      ${HELPERS}
      v.pause();
      v.seek(${job.seconds});
      ${frames}
      await new Promise((r) => setTimeout(r, 300));
      ${frames}
    })()`);
    const step = async (act: () => Promise<unknown>, wait: number) => {
      await chrome.evaluate("audit.snap()");
      await act();
      return chrome.evaluate<Seen>(`(async () => {
        ${frames}
        await new Promise((r) => setTimeout(r, ${wait}));
        ${frames}
        return { ...seen(), moved: audit.diff() };
      })()`);
    };
    const hold = async (label: string) => {
      const at = await chrome.evaluate<{ x: number; y: number }>(
        `(() => { const r = button(${label}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      for (const [type, wait] of [
        ["mousePressed", HOLD_MS + 150],
        ["mouseReleased", 0],
      ] as const) {
        await chrome.send("Input.dispatchMouseEvent", {
          type,
          ...at,
          button: "left",
          buttons: type === "mousePressed" ? 1 : 0,
          clickCount: 1,
        });
        await new Promise((r) => setTimeout(r, wait));
      }
    };
    const press = (label: string) =>
      chrome.evaluate(`button(${label}).click()`);
    const name = JSON.stringify(job.hide);
    const fly = JSON.stringify(job.fly);
    const inner = JSON.stringify(job.inner);
    out[`${w}x${h}`] = [
      await step(async () => {}, 0),
      await step(() => hold(name), 0),
      await step(() => hold(name), 0),
      await step(() => press(fly), FLIGHT_MS + 300),
      await step(() => press(inner), FLIGHT_MS + 300),
    ];
  }
} finally {
  await chrome.close();
}
console.log(JSON.stringify(out));
