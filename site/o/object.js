const CATALOG = "../catalog/";
const SITE =
  document.querySelector('meta[name="tycho-site"]')?.content ??
  new URL("../", location.href).href;
const CLOCK = {
  mode: "fraction",
  channels: ["time"],
  frame_count: 720,
  seconds: 12,
};
const COLORMAP = [
  "#30123b",
  "#4662d7",
  "#36aaf9",
  "#1ae4b6",
  "#72fe5e",
  "#c7ef34",
  "#fabb39",
  "#f66b19",
  "#cb2a04",
  "#7a0403",
];
const TRUNCATE = [0.1, 0.92];
const INK = "#f2f2ef";
const DIM = "#8d8d88";
const BODY_COLOR = {
  Sun: "#ffcc33",
  Earth: "#56b4e9",
  Moon: "#999999",
  Mars: "#e27b58",
  Phobos: "#8a7f73",
  Jupiter: "#d39c7e",
  Europa: "#c8b48c",
  Saturn: "#a49b72",
  Enceladus: "#dfeaf0",
  Titan: "#d9a441",
};
const BOLD = { minSamples: 400, maxSamples: 1200 };
const FAINT = { rtol: 1e-9, atol: 1e-9, minSamples: 96, maxSamples: 160 };
const FAMILY_SHOWN = 40;
const VIEW = { azimuth: -58, elevation: 22 };
const KINDS = {
  "periodic-orbit": "periodic orbit",
  family: "family",
  system: "system",
};
const NEARBY = 0.5;

const $ = (id) => document.getElementById(id);
const ui = {
  stage: $("stage"),
  viewer: $("viewer"),
  drop: $("drop"),
  file: $("file"),
  pick: $("pick"),
  identifier: $("identifier"),
  copyIdentifier: $("copy-identifier"),
  kind: $("kind"),
  candidate: $("candidate"),
  system: $("system"),
  massRatio: $("mass-ratio"),
  members: $("members"),
  period: $("period"),
  jacobi: $("jacobi"),
  stability: $("stability"),
  source: $("source"),
  release: $("release"),
  path: $("path"),
  download: $("download"),
  copyLink: $("copy-link"),
  figure: $("figure"),
  copyFigure: $("copy-figure"),
  contribute: $("contribute"),
  open: $("open"),
  address: $("address"),
  status: $("status"),
  tip: $("tip"),
};

const page = { shown: [], selected: 0, loads: 0, drawn: false };

const number = (x) => tycho.formatNumber(x);
const range = (lo, hi) =>
  lo === hi ? number(lo) : `${number(lo)} – ${number(hi)}`;
const isReference = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const massRatioOf = (object) => object.recipe.mass_ratio;
const say = (text) => (ui.status.textContent = text);

function save(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function failure(error, what) {
  const rule = error?.rule ?? "";
  if (rule === "object-link")
    return "The link could not be read, since the text after #tyo= is not a link of objects.";
  if (rule.startsWith("object-"))
    return `The objects of ${what} could not be read, since one of them is not a valid object.`;
  if (rule === "catalog-identifier")
    return "The identifier of the link is not in the catalog.";
  if (rule === "catalog-name")
    return `${what} is neither a system nor a family of the catalog.`;
  if (rule === "catalog-address" || rule === "catalog-release")
    return `${what} is not an address of the catalog.`;
  if (rule === "catalog-fetch") return "The catalog could not be fetched.";
  if (rule.startsWith("catalog-")) return "A file of the catalog is broken.";
  return `${what} could not be shown.`;
}

function framing(points, aspect) {
  const a = (VIEW.azimuth * Math.PI) / 180;
  const e = (VIEW.elevation * Math.PI) / 180;
  const normal = [
    Math.cos(e) * Math.cos(a),
    Math.cos(e) * Math.sin(a),
    Math.sin(e),
  ];
  const right = [-normal[1], normal[0], 0].map(
    (v) => v / Math.hypot(normal[0], normal[1]),
  );
  const up = [
    -normal[2] * right[1],
    normal[2] * right[0],
    normal[0] * right[1] - normal[1] * right[0],
  ];
  const dot = (p, d) => p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  const middle = [0, 0, 0];
  for (const p of points) {
    const x = dot(p, right);
    const y = dot(p, up);
    box[0] = Math.min(box[0], x);
    box[1] = Math.max(box[1], x);
    box[2] = Math.min(box[2], y);
    box[3] = Math.max(box[3], y);
    for (let c = 0; c < 3; c++) middle[c] += p[c] / points.length;
  }
  const dx = (box[0] + box[1]) / 2 - dot(middle, right);
  const dy = (box[2] + box[3]) / 2 - dot(middle, up);
  const center = middle.map((m, c) => m + right[c] * dx + up[c] * dy);
  const width =
    1.3 * Math.max(box[1] - box[0], (box[3] - box[2]) * aspect, 1e-6);
  return { at: 0, center, width, ...VIEW };
}

function pack(name, orbits) {
  const total = orbits.reduce((sum, o) => sum + o.time.length, 0);
  const positions = new Float64Array(3 * total);
  const time = new Float64Array(total);
  const offsets = new Uint32Array(orbits.length + 1);
  let at = 0;
  orbits.forEach((orbit, k) => {
    for (let r = 0; r < orbit.time.length; r++, at++) {
      for (let c = 0; c < 3; c++)
        positions[3 * at + c] = orbit.states[6 * r + c];
      time[at] = orbit.time[r];
    }
    offsets[k + 1] = at;
  });
  return {
    [`${name}/offsets`]: offsets,
    [`${name}/positions`]: { data: positions, shape: [total, 3] },
    [`${name}/time`]: time,
  };
}

function thinned(count) {
  if (count <= FAMILY_SHOWN) return Array.from({ length: count }, (_, i) => i);
  return [
    ...new Set(
      Array.from({ length: FAMILY_SHOWN }, (_, k) =>
        Math.round((k * (count - 1)) / (FAMILY_SHOWN - 1)),
      ),
    ),
  ];
}

function trace(state, period, mu, options) {
  try {
    return tycho.propagate(state, mu, period, options);
  } catch {
    return null;
  }
}

function sceneOf(group, selected) {
  const mu = massRatioOf(selected.object);
  const system = group.find((s) => s.object.system)?.object.system ?? {};
  const libration = tycho.librationPoints(mu);
  const sets = {};
  const arrays = {};
  const layers = [];
  const points = [];
  const familyValues = [];
  const familyOrbits = [];
  for (const shown of group) {
    if (shown.object.kind !== "family" || !shown.members) continue;
    const m = shown.members;
    for (const i of thinned(m.count)) {
      const orbit = trace(
        m.state.subarray(6 * i, 6 * i + 6),
        m.period[i],
        mu,
        FAINT,
      );
      if (orbit === null) continue;
      familyOrbits.push(orbit);
      familyValues.push(m.jacobi[i]);
    }
  }
  const orbits = group.filter((s) => s.object.kind === "periodic-orbit");
  const bold = orbits.map((s) =>
    trace(s.object.recipe.state, s.object.recipe.period, mu, BOLD),
  );
  const chosen = orbits.indexOf(selected);
  const set = (id, count, extra = {}) => ({
    frame: "rotating",
    trajectories: count,
    offsets: `${id}/offsets`,
    positions: `${id}/positions`,
    channels: { time: { array: `${id}/time` } },
    ...extra,
  });
  if (familyOrbits.length > 0) {
    Object.assign(arrays, pack("family", familyOrbits), {
      "family/jacobi": Float64Array.from(familyValues),
    });
    sets.family = set("family", familyOrbits.length, {
      parameters: { jacobi: { array: "family/jacobi", label: "C" } },
    });
    const lo = Math.min(...familyValues);
    const hi = Math.max(...familyValues);
    layers.push({
      kind: "trajectories",
      sets: { set: "family" },
      members: "all",
      color: {
        parameter: "jacobi",
        colormap: COLORMAP,
        range: [lo, hi > lo ? hi : lo + 1],
        truncate: TRUNCATE,
      },
      opacity: 0.55,
      width: 1,
    });
    for (const o of familyOrbits)
      for (let r = 0; r < o.time.length; r += 4)
        points.push([
          o.states[6 * r],
          o.states[6 * r + 1],
          o.states[6 * r + 2],
        ]);
  }
  const drawnOrbits = bold.filter((o) => o !== null);
  if (drawnOrbits.length > 0) {
    Object.assign(arrays, pack("orbit", drawnOrbits));
    sets.orbit = set("orbit", drawnOrbits.length);
    const head =
      chosen >= 0 && bold[chosen] !== null
        ? drawnOrbits.indexOf(bold[chosen])
        : -1;
    drawnOrbits.forEach((o, k) => {
      layers.push({
        kind: "trajectories",
        sets: { set: "orbit" },
        members: { index: k },
        color: k === head ? INK : DIM,
        width: k === head ? 2 : 1.25,
      });
      for (let r = 0; r < o.time.length; r += 4)
        points.push([
          o.states[6 * r],
          o.states[6 * r + 1],
          o.states[6 * r + 2],
        ]);
    });
    if (head >= 0) {
      layers.push({
        kind: "trajectories",
        sets: { set: "orbit" },
        members: { index: head },
        reveal: "trail",
        trail: { fraction: 0.06 },
        color: INK,
        width: 2,
        head: { size: 7 },
      });
    }
  }
  const anchor = sets.orbit ? "orbit" : sets.family ? "family" : "anchor";
  if (anchor === "anchor") {
    sets.anchor = set("anchor", 1);
    Object.assign(arrays, {
      "anchor/offsets": Uint32Array.of(0, 2),
      "anchor/positions": { data: new Float64Array(6), shape: [2, 3] },
      "anchor/time": Float64Array.of(0, 1),
    });
  }
  const bodies = {
    primary: {
      label: system.primary ?? "primary",
      frame: "rotating",
      position: [-mu, 0, 0],
      color: BODY_COLOR[system.primary] ?? INK,
    },
    secondary: {
      label: system.secondary ?? "secondary",
      frame: "rotating",
      position: [1 - mu, 0, 0],
      color: BODY_COLOR[system.secondary] ?? INK,
    },
  };
  const near = nearbyPoints(points, libration);
  for (const k of near)
    bodies[`L${k + 1}`] = {
      label: `L${k + 1}`,
      frame: "rotating",
      position: libration[k],
      color: DIM,
    };
  layers.push(
    { kind: "body", body: "primary", size: 8 },
    { kind: "body", body: "secondary", size: 6 },
    ...near.map((k) => ({ kind: "body", body: `L${k + 1}`, size: 4 })),
  );
  const framed =
    points.length > 0
      ? [...points, ...near.map((k) => libration[k])]
      : [[-mu, 0, 0], [1 - mu, 0, 0], ...libration];
  const area = ui.viewer.shadowRoot
    ?.querySelector(".panel-area")
    ?.getBoundingClientRect();
  const aspect =
    area && area.height > 0
      ? area.width / area.height
      : ui.stage.clientWidth / Math.max(1, ui.stage.clientHeight);
  return {
    scene: {
      format: "tycho-scene",
      version: `${tycho.SCENE_MAJOR}.${tycho.SCENE_MINOR}`,
      requires: ["camera.keyframes_3d"],
      frames: {
        rotating: { label: "rotating", axes: ["x", "y", "z"], unit: "DU" },
      },
      bodies,
      trajectory_sets: sets,
      clock: CLOCK,
      controls: [{ kind: "playback" }],
      panels: {
        rotating: {
          label: "rotating",
          frame: "rotating",
          camera: { kind: "3d", keyframes: [framing(framed, aspect)] },
          reference: { sets: { set: anchor }, member: { index: 0 } },
          layers,
        },
      },
      initial: {
        clock: { channel: "time" },
        panels: { p1: { panel: "rotating" } },
        layout: { kind: "panel", id: "p1" },
      },
    },
    arrays,
  };
}

function nearbyPoints(points, libration) {
  if (points.length === 0) return [0, 1, 2, 3, 4];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let c = 0; c < 3; c++)
      ((lo[c] = Math.min(lo[c], p[c])), (hi[c] = Math.max(hi[c], p[c])));
  const size = Math.max(...hi.map((h, c) => h - lo[c]));
  const center = lo.map((l, c) => (l + hi[c]) / 2);
  const reach = libration.map((p) =>
    Math.max(...p.map((v, c) => Math.abs(v - center[c]) - (hi[c] - lo[c]) / 2)),
  );
  const near = reach.flatMap((r, k) => (r <= NEARBY * size ? [k] : []));
  return near.length > 0 ? near : [reach.indexOf(Math.min(...reach))];
}

function systemName(system) {
  return system?.primary && system?.secondary
    ? `${system.primary}–${system.secondary}`
    : "–";
}

function sourceText(source) {
  if (!source || typeof source.name !== "string") return "–";
  return typeof source.continued === "string"
    ? `${source.name} and ${source.continued}`
    : source.name;
}

function facts(shown) {
  const { object } = shown;
  const parameters = object.parameters ?? {};
  ui.identifier.textContent = shown.identifier;
  ui.kind.textContent = KINDS[object.kind] ?? object.kind;
  ui.system.textContent = systemName(object.system);
  ui.massRatio.textContent = number(massRatioOf(object));
  ui.release.textContent = shown.release ?? "–";
  ui.path.textContent = shown.path ?? "–";
  ui.source.textContent = sourceText(object.source);
  ui.candidate.hidden = shown.candidate !== true;
  ui.members.textContent = "–";
  ui.period.textContent = "–";
  ui.jacobi.textContent = "–";
  ui.stability.textContent = "–";
  if (object.kind === "periodic-orbit") {
    const { state, period } = object.recipe;
    ui.period.textContent = number(period);
    ui.jacobi.textContent = number(
      typeof parameters.jacobi === "number"
        ? parameters.jacobi
        : tycho.jacobi(state, massRatioOf(object)),
    );
    ui.stability.textContent =
      typeof parameters.stability === "number"
        ? number(parameters.stability)
        : shown.stability === undefined
          ? "…"
          : shown.stability === null
            ? "–"
            : number(shown.stability);
  } else if (object.kind === "family" && shown.members) {
    const m = shown.members;
    const extent = (a) => range(Math.min(...a), Math.max(...a));
    ui.members.textContent = number(m.count);
    ui.period.textContent = extent(m.period);
    ui.jacobi.textContent = extent(m.jacobi);
    ui.stability.textContent = extent(m.stability);
  } else if (object.kind === "family" && isReference(object.recipe.period)) {
    ui.members.textContent = number(object.recipe.period.shape[0]);
  }
}

function contributable() {
  const fresh = page.shown.filter((s) => !s.release).map((s) => s.object);
  const refers = fresh.some((o) =>
    [o.recipe, o.parameters, o.samples].some((b) =>
      Object.values(b ?? {}).some(isReference),
    ),
  );
  return fresh.length > 0 && !refers ? fresh : null;
}

function syncControls() {
  const any = page.shown.length > 0;
  const clipboard = typeof navigator.clipboard?.writeText === "function";
  ui.copyIdentifier.disabled = !any || !clipboard;
  ui.download.disabled = !any;
  ui.copyLink.disabled = !any || !clipboard;
  ui.figure.disabled = !any || !page.drawn;
  ui.copyFigure.disabled = !any || !page.drawn;
  ui.contribute.disabled = !any || !page.drawn || contributable() === null;
  ui.pick.disabled = page.shown.length < 2;
}

function clear() {
  for (const node of [
    ui.identifier,
    ui.kind,
    ui.system,
    ui.massRatio,
    ui.members,
    ui.period,
    ui.jacobi,
    ui.stability,
    ui.source,
    ui.release,
    ui.path,
  ])
    node.textContent = "–";
  ui.candidate.hidden = true;
  ui.pick.replaceChildren(new Option("–"));
  ui.viewer.hidden = true;
  ui.drop.hidden = false;
  page.shown = [];
  page.drawn = false;
  syncControls();
}

async function draw(load) {
  const selected = page.shown[page.selected];
  const group = page.shown.filter(
    (s) => massRatioOf(s.object) === massRatioOf(selected.object),
  );
  ui.drop.hidden = true;
  ui.viewer.hidden = false;
  await new Promise(requestAnimationFrame);
  if (load !== page.loads) return;
  const { scene, arrays } = sceneOf(group, selected);
  page.scene = scene;
  await ui.viewer.loadArrays(scene, arrays);
  if (load !== page.loads) return;
  page.drawn = true;
  syncControls();
}

async function compute(load) {
  for (const shown of page.shown) {
    if (shown.object.kind !== "periodic-orbit") continue;
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (load !== page.loads) return;
    shown.candidate = tycho.isCandidate(shown.object.recipe);
    if (typeof shown.object.parameters?.stability !== "number") {
      try {
        shown.stability = tycho.stabilityIndex(
          tycho.monodromy(shown.object.recipe).matrix,
        );
      } catch {
        shown.stability = null;
      }
    }
    if (shown === page.shown[page.selected]) facts(shown);
  }
}

async function placeInCatalog(shown) {
  if (shown.release) return;
  try {
    const found = await tycho.lookup(shown.identifier, { catalog: CATALOG });
    Object.assign(shown, { release: found.release, path: found.path });
  } catch {
    return;
  }
  if (shown.object.kind === "family" && !shown.members)
    shown.members = await membersOf(shown);
}

async function membersOf(shown) {
  try {
    return await tycho.members(shown.path, {
      catalog: CATALOG,
      release: shown.release,
    });
  } catch {
    return null;
  }
}

async function show(found, what, load = ++page.loads) {
  if (found.length === 0) {
    clear();
    say(`No object is in ${what}.`);
    return;
  }
  page.shown = found.map((f) => ({
    identifier: tycho.identifier(f.object),
    ...f,
  }));
  page.selected = 0;
  page.drawn = false;
  ui.pick.replaceChildren(
    ...page.shown.map(
      (s, i) =>
        new Option(
          `${i + 1}. ${KINDS[s.object.kind] ?? s.object.kind} ${s.identifier.slice(0, 8)}`,
          String(i),
        ),
    ),
  );
  facts(page.shown[0]);
  syncControls();
  await Promise.all(page.shown.map(placeInCatalog));
  if (load !== page.loads) return;
  for (const shown of page.shown)
    if (shown.object.kind === "family" && shown.release && !shown.members)
      shown.members = await membersOf(shown);
  facts(page.shown[0]);
  syncControls();
  const lacking = page.shown.find(
    (s) => s.object.kind === "family" && !s.members,
  );
  say(
    lacking
      ? `The members of the family ${lacking.identifier} are not in ${what}, hence they are not drawn.`
      : "",
  );
  await draw(load);
  if (load !== page.loads) return;
  compute(load);
}

function decodedAddress(fragment) {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

async function openFragment() {
  const fragment = location.hash.slice(1);
  const load = ++page.loads;
  say("");
  if (fragment === "") {
    clear();
    return;
  }
  try {
    if (fragment.startsWith("tyo=")) {
      const objects = await tycho.decodeLink(location.hash);
      if (load !== page.loads) return;
      await show(
        objects.map((object) => ({ object })),
        "the link",
        load,
      );
    } else {
      const address = decodedAddress(fragment);
      const found = await tycho.lookup(address, { catalog: CATALOG });
      const shown = { ...found };
      if (found.object.kind === "family" && load === page.loads)
        shown.members = await membersOf(found);
      if (load !== page.loads) return;
      await show([shown], "the catalog", load);
    }
  } catch (error) {
    if (load !== page.loads) return;
    page.loads++;
    clear();
    say(
      failure(
        error,
        fragment.startsWith("tyo=") ? "the link" : decodedAddress(fragment),
      ),
    );
  }
}

async function openFile(file) {
  const load = ++page.loads;
  say("");
  try {
    const objects = await tycho.read(file);
    const link = await tycho.encodeLink(objects);
    if (load !== page.loads) return;
    history.pushState(null, "", link.length <= 1800 ? link : location.pathname);
    await show(
      objects.map((object) => ({ object })),
      `the file ${file.name}`,
      load,
    );
  } catch (error) {
    if (load !== page.loads) return;
    page.loads++;
    clear();
    say(
      error?.rule?.startsWith("object-")
        ? `The file ${file.name} is not a .tyo file of valid objects.`
        : `The file ${file.name} could not be read.`,
    );
  }
}

function linkOf() {
  const objects = page.shown.map((s) => s.object);
  if (page.shown.length === 1 && page.shown[0].release) {
    const s = page.shown[0];
    return Promise.resolve(
      new URL(`o/#${s.identifier}@${s.release}/${s.path}`, SITE).href,
    );
  }
  return tycho
    .show(objects, { site: SITE, target: null })
    .then((link) => (link.includes("#tyo=") ? link : null));
}

async function copied(button, write) {
  const label = button.textContent;
  try {
    await write();
    button.textContent = "Copied";
  } catch (error) {
    button.textContent = "Failed";
    if (error?.rule === "clipboard")
      say(`${error.message.replace(/^\[clipboard\] /, "")}.`);
  }
  setTimeout(() => (button.textContent = label), 1500);
}

ui.copyIdentifier.addEventListener("click", () =>
  copied(ui.copyIdentifier, () =>
    navigator.clipboard.writeText(page.shown[page.selected].identifier),
  ),
);
ui.copyLink.addEventListener("click", async () => {
  const link = await linkOf();
  if (link === null)
    say("The objects are too long for a link. Download the .tyo file instead.");
  else await copied(ui.copyLink, () => navigator.clipboard.writeText(link));
});
ui.download.addEventListener("click", () =>
  save(
    tycho.write(page.shown.map((s) => s.object)),
    `${page.shown[0].identifier}.tyo`,
  ),
);
ui.figure.addEventListener("click", async () =>
  save(
    await ui.viewer.exportImage(),
    `${page.shown[page.selected].identifier}.png`,
  ),
);
ui.copyFigure.addEventListener("click", () =>
  copied(ui.copyFigure, () => ui.viewer.copyImage({ trim: true })),
);
ui.contribute.addEventListener("click", async () => {
  const objects = contributable();
  if (objects === null) return;
  const tab = window.open("about:blank", "_blank");
  try {
    const made = await tycho.contribute(objects, ui.viewer);
    for (const file of made.files) save(file, file.name);
    if (tab) tab.location.href = made.link;
    else window.open(made.link, "_blank");
  } catch (error) {
    tab?.close();
    say(`The contribution could not be prepared: ${error.message}.`);
  }
});
ui.pick.addEventListener("change", () => {
  page.selected = Number(ui.pick.value);
  facts(page.shown[page.selected]);
  page.drawn = false;
  syncControls();
  draw(page.loads);
});
ui.open.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = ui.address.value.trim();
  if (text === "") return;
  const fragment = text.includes("#")
    ? text.slice(text.lastIndexOf("#") + 1)
    : text;
  if (`#${fragment}` === location.hash) openFragment();
  else location.hash = fragment;
});
ui.file.addEventListener(
  "change",
  () => ui.file.files[0] && openFile(ui.file.files[0]),
);
for (const type of ["dragenter", "dragover"]) {
  document.addEventListener(type, (event) => {
    event.preventDefault();
    ui.stage.classList.add("dragging");
  });
}
document.addEventListener(
  "dragleave",
  (event) =>
    event.relatedTarget === null && ui.stage.classList.remove("dragging"),
);
document.addEventListener("drop", (event) => {
  event.preventDefault();
  ui.stage.classList.remove("dragging");
  const file = event.dataTransfer?.files[0];
  if (file) openFile(file);
});
addEventListener("hashchange", openFragment);
addEventListener("popstate", openFragment);

let explained = null;
function showTip(anchor) {
  explained = anchor;
  ui.tip.textContent = anchor.dataset.tip;
  ui.tip.hidden = false;
  const box = anchor.getBoundingClientRect();
  const { width, height } = ui.tip.getBoundingClientRect();
  const below = box.bottom + 6 + height <= innerHeight;
  ui.tip.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
  ui.tip.style.top = `${below ? box.bottom + 6 : Math.max(8, box.top - height - 6)}px`;
}
function hideTip() {
  explained = null;
  ui.tip.hidden = true;
}
for (const info of document.querySelectorAll(".info")) {
  info.append(tycho.icon("info"));
  info.setAttribute("aria-describedby", "tip");
  info.addEventListener("click", (event) =>
    explained === info && event.pointerType !== "mouse"
      ? hideTip()
      : showTip(info),
  );
  info.addEventListener(
    "pointerenter",
    (event) => event.pointerType === "mouse" && showTip(info),
  );
  info.addEventListener(
    "pointerleave",
    (event) => event.pointerType === "mouse" && hideTip(),
  );
  info.addEventListener(
    "focus",
    () => info.matches(":focus-visible") && showTip(info),
  );
  info.addEventListener("blur", hideTip);
}
document.addEventListener(
  "pointerdown",
  (event) => event.target.closest?.(".info") || hideTip(),
  true,
);
document.addEventListener(
  "keydown",
  (event) => event.key === "Escape" && hideTip(),
);
document.addEventListener("scroll", hideTip, { capture: true, passive: true });

globalThis.objectPage = page;
syncControls();
openFragment();
