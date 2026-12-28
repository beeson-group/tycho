const AT_LOAD = ['scene.tys', 'views.json', 'moons.json', 'home.tyd'];
const SEAM_ROWS = 8;
const NEAR_ROWS = 4;
const AHEAD_DAYS = 1;
const positionsOf = ({ samples, mean, sines }) => {
  const sum = new Float64Array(3 * samples);
  for (const [rate, xCos, yCos, zCos, xSin, ySin, zSin] of sines) {
    const [turnCos, turnSin] = [Math.cos(rate), Math.sin(rate)];
    let [cos, sin] = [Math.cos(rate * (samples >> 1)), -Math.sin(rate * (samples >> 1))];
    for (let at = 0; at < sum.length; at += 3) {
      sum[at] += xCos * cos + xSin * sin;
      sum[at + 1] += yCos * cos + ySin * sin;
      sum[at + 2] += zCos * cos + zSin * sin;
      const next = cos * turnCos - sin * turnSin;
      sin = sin * turnCos + cos * turnSin;
      cos = next;
    }
  }
  const positions = new Float32Array(sum.length);
  for (let at = 0; at < sum.length; at += 3) for (let axis = 0; axis < 3; axis++) positions[at + axis] = sum[at + axis] + mean[axis];
  return positions;
};
const moonsInMotion = (viewer, scene, sums) => {
  const summed = new Map();
  const [first, last] = scene.clock.range;
  const day = () => first + (viewer.time / scene.clock.seconds) * (last - first);
  const toggles = scene.controls.flatMap((control) => (control.kind === 'views' ? control.views : [])).flatMap((view) => view.views ?? []);
  const trails = new Map();
  for (const { body, trail } of Object.values(scene.panels).flatMap((panel) => panel.layers)) {
    const set = scene.bodies[body]?.trajectory?.set;
    if (trail !== undefined && sums[set] !== undefined) trails.set(set, Math.max(trails.get(set) ?? 0, trail.fraction * (last - first)));
  }
  const missing = (inputs, wanted = []) => {
    const arrays = {};
    for (const { panel, toggle } of toggles) {
      if (sums[panel] === undefined || summed.has(panel) || !(inputs[toggle] === true || wanted.includes(panel))) continue;
      const { positions, offsets } = scene.trajectory_sets[panel];
      summed.set(panel, positionsOf(sums[panel]));
      arrays[positions] = { data: summed.get(panel), shape: [sums[panel].samples, 3] };
      arrays[offsets] = new Uint32Array([0, sums[panel].samples]);
    }
    return arrays;
  };
  const replaced = (arrays) => {
    const joined = { ...arrays };
    const seams = [];
    for (const moon of Object.keys(sums)) {
      const { positions, channels } = scene.trajectory_sets[moon];
      if (arrays[positions] === undefined) continue;
      const { data: exact, shape } = arrays[positions];
      const near = summed.get(moon) ?? null;
      summed.set(moon, null);
      if (near === null) continue;
      const { start, step } = channels.t;
      const [rows] = shape;
      const row = (time) => Math.min(rows, Math.max(0, Math.floor((time - start) / step)));
      const from = row(day() - trails.get(moon) - NEAR_ROWS * step);
      const to = row(day() + AHEAD_DAYS + (NEAR_ROWS + 1) * step);
      const end = Math.min(rows, to + SEAM_ROWS);
      const path = exact.slice();
      path.set(near.subarray(3 * from, 3 * to), 3 * from);
      for (let at = 3 * to; at < 3 * end; at++) {
        const share = (Math.floor(at / 3) - to + 1) / (SEAM_ROWS + 1);
        path[at] = near[at] + share * share * (3 - 2 * share) * (exact[at] - near[at]);
      }
      joined[positions] = { data: path, shape };
      seams.push({ from: start + (from - NEAR_ROWS) * step, to: start + (end + NEAR_ROWS) * step + trails.get(moon) });
    }
    return { joined, seen: () => seams.some(({ from, to }) => day() >= from && day() <= to) };
  };
  return { missing, replaced };
};
const showArraysByView = async (viewer) => {
  const said = new Map();
  const say = (label, text) => {
    if (text === '') said.delete(label);
    else said.set(label, text);
    if (said.size === 0) viewer.removeAttribute('status');
    else viewer.setAttribute('status', [...said.values()].join('\n'));
  };
  const read = async (label, files, show = () => undefined) => {
    const slow = setTimeout(() => say(label, `${label} is loading…`), 1000);
    for (let wait = 1000, cache = 'default'; ; wait = Math.min(2 * wait, 30000), cache = 'reload') {
      try {
        const loaded = await files(cache);
        clearTimeout(slow);
        await show(loaded);
        say(label, '');
        return loaded;
      } catch (error) {
        console.warn(error);
        clearTimeout(slow);
        say(label, `${label} did not load. It is asked for again.`);
        await new Promise((again) => setTimeout(again, wait));
      }
    }
  };
  const fetched = async (name, cache) => {
    const stalled = new AbortController();
    let quiet;
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => stalled.abort(new Error(`${name} stalled`)), 20000);
    };
    heard();
    try {
      const response = await fetch(viewer.dataset.arrays + name, { signal: stalled.signal, cache });
      if (!response.ok) throw new Error(`${name} was answered with ${response.status}`);
      const parts = [];
      for (const reader = response.body.getReader(); ; heard()) {
        const { done, value } = await reader.read();
        if (done) return new Blob(parts);
        parts.push(value);
      }
    } finally {
      clearTimeout(quiet);
      stalled.abort();
    }
  };
  const json = async (name, cache) => JSON.parse(await (await fetched(name, cache)).text());
  const arrays = async (name, cache) => {
    const container = await tycho.Container.parse(await (await fetched(name, cache)).arrayBuffer());
    return Object.fromEntries(container.names().map((array) => [array, container.array(array)]));
  };
  let moons;
  const [scene, files] = await read(
    'The solar system',
    (cache) => Promise.all(AT_LOAD.map((name) => (name.endsWith('.tyd') ? arrays : json)(name, cache))),
    ([scene, , sums, home]) => {
      moons = moonsInMotion(viewer, scene, sums);
      return viewer.loadArrays(scene, { ...home, ...moons.missing(Object.fromEntries(Object.entries(scene.inputs).map(([id, input]) => [id, input.default]))) });
    },
  );
  const show = async (exact) => {
    const { joined, seen } = moons.replaced(exact);
    await viewer.updateArrays(joined);
    if (!seen()) return;
    const wait = setInterval(() => {
      if (seen()) return;
      clearInterval(wait);
      viewer.updateArrays(exact);
    }, 250);
  };
  const asked = new Set();
  const shown = [];
  const switches = new Map(
    (scene.controls ?? [])
      .flatMap((control) => (control.kind === 'views' ? control.views : []))
      .filter((view) => view.list_toggle !== undefined)
      .map((view) => [view.list_toggle.input, view.list_toggle.label]),
  );
  const every = (list) => list.flatMap((view) => [view, ...every(view.views ?? [])]);
  const views = new Map(
    (scene.controls ?? [])
      .flatMap((control) => (control.kind === 'views' ? every(control.views) : []))
      .map((view) => [scene.panels[view.panel]?.label ?? view.panel, view.panel]),
  );
  const viewOf = (event) =>
    views.get(
      event
        .composedPath()
        .find((node) => node.tagName === 'BUTTON' && node.closest('.views') !== null)
        ?.getAttribute('aria-label'),
    );
  const showArraysOfViews = (wanted) => {
    const panels = Object.values(viewer.state?.panels ?? {}).map(({ panel }) => panel);
    const inputs = viewer.state?.inputs ?? {};
    const missing = moons.missing(inputs, [...panels, wanted]);
    if (Object.keys(missing).length > 0) viewer.updateArrays(missing);
    for (const name of [...panels, wanted, ...[...switches.keys()].filter((id) => inputs[id] === true)]) {
      const parts = files[name];
      if (parts === undefined || asked.has(parts[0])) continue;
      asked.add(parts[0]);
      const label = switches.has(name)
        ? `The data of the ${switches.get(name)}`
        : scene.panels[Object.keys(files).find((first) => files[first][0] === parts[0])].label;
      read(label, async (cache) => {
        for (const file of parts.filter((part) => !shown.includes(part))) {
          await show(await arrays(file, cache));
          shown.push(file);
          viewer.dataset.shown = shown.join(' ');
        }
      });
    }
  };
  viewer.dataset.shown = '';
  for (const type of ['tycho-input', 'pointerover', 'focusin', 'click']) viewer.addEventListener(type, (event) => showArraysOfViews(viewOf(event)));
  showArraysOfViews();
  return { scene, json, viewOf, showArraysOfViews };
};
const entryOfStep = (scene, step) =>
  Object.values(scene.panels)
    .flatMap((panel) => panel.layers)
    .find((layer) => layer.kind === 'body' && step.startsWith(`${layer.body}-`))?.visible?.input;
const frame = () => new Promise((done) => requestAnimationFrame(done));
const keepHistory = (viewer, trueSize, loaded) => {
  const page = { history: null, glued: null };
  let base = null;
  let viewsShown = () => undefined;
  let viewOf = () => undefined;
  let present = null;
  let restoring = 0;
  let travelling = null;
  let work = Promise.resolve();
  const shown = () => viewer.state.panels[Object.keys(viewer.state.panels)[0]].panel;
  const inputs = () => Object.fromEntries(Object.entries(base.inputs ?? {}).map(([id, input]) => [id, viewer.state.inputs?.[id] ?? input.default]));
  const now = () => ({
    view: shown(),
    inputs: inputs(),
    trueSize: trueSize.checked,
    objects: page.glued?.snapshot() ?? { items: [], samples: new Map(), pairs: new Map() },
  });
  const key = (state) => JSON.stringify([state.view, state.inputs, state.trueSize, state.objects.items]);
  const commit = () => {
    if (page.history === null || restoring > 0 || travelling !== null) return;
    const before = present;
    const after = now();
    if (key(before) === key(after)) return;
    present = after;
    page.history.record({
      label: 'solar system',
      undo: () => restore(before),
      redo: () => restore(after),
    });
  };
  const arrive = async (panel) => {
    for (const t0 = performance.now(); viewer.state !== null && shown() !== panel && performance.now() - t0 < 10000;) await frame();
  };
  const travel = (panel, go) => {
    const from = shown();
    travelling = panel;
    go();
    work = work.then(async () => {
      await frame();
      if (shown() !== from) await arrive(panel);
      travelling = null;
      commit();
    });
  };
  const restore = (state) => {
    restoring += 1;
    work = work.then(async () => {
      try {
        if (shown() !== state.view) {
          viewer.showView(state.view);
          viewsShown(state.view);
          await arrive(state.view);
        }
        trueSize.checked = state.trueSize;
        viewer.toggleAttribute('true-size', state.trueSize);
        const held = inputs();
        for (const [id, value] of Object.entries(state.inputs)) if (JSON.stringify(held[id]) !== JSON.stringify(value)) viewer.setInput(id, value);
        viewsShown(state.view);
        if (page.glued !== null && JSON.stringify(page.glued.snapshot().items) !== JSON.stringify(state.objects.items)) await page.glued.apply(state.objects);
      } finally {
        present = state;
        restoring -= 1;
      }
    });
  };
  viewer.addEventListener(
    'click',
    (event) => {
      const panel = viewOf(event);
      if (panel !== undefined) travel(panel, () => undefined);
    },
    true,
  );
  viewer.addEventListener(
    'keydown',
    (event) => {
      const panel = event.key === 'Enter' ? viewOf(event) : undefined;
      if (panel !== undefined) travel(panel, () => undefined);
    },
    true,
  );
  viewer.addEventListener('tycho-input', () => queueMicrotask(commit));
  viewer.addEventListener('tycho-step-choose', (event) => {
    const entry = entryOfStep(base, event.detail.id);
    if (entry === undefined) return;
    viewer.setInput(entry, true);
    page.changed();
  });
  trueSize.addEventListener('change', () => {
    viewer.toggleAttribute('true-size', trueSize.checked);
    page.changed();
  });
  loaded.then((found) => {
    base = found.scene;
    ({ viewOf, showArraysOfViews: viewsShown } = found);
    present = now();
    page.history = tycho.history.create({ root: viewer.closest('main') ?? document.body });
  });
  page.attached = (glued) => {
    page.glued = glued;
    if (present !== null) present = { ...present, objects: glued.snapshot() };
  };
  page.showView = (panel) => travel(panel, () => viewer.showView(panel));
  page.changed = () => queueMicrotask(commit);
  page.settled = () => work;
  return page;
};
const showObjects = (viewer, menu, loaded, page) => {
  let glue;
  const objects = () =>
    (glue ??= loaded.then(async ({ scene, json, showArraysOfViews }) => {
      const [module, pairs] = await Promise.all([import('./objects.js'), json('pairs.json', 'default')]);
      const glued = module.attach({
        viewer,
        menu,
        scene,
        pairs,
        tycho,
        viewsShown: showArraysOfViews,
        showView: page.showView,
        changed: page.changed,
      });
      await glued.settled();
      page.attached(glued);
      return glued;
    }));
  menu.offers = ['load', 'catalog'];
  menu.addEventListener('tycho-object-load', (event) => objects().then((glued) => glued.open(event.detail.objects)), { once: true });
  for (const type of ['dragenter', 'dragover']) document.addEventListener(type, (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) objects().then((glued) => glued.openFile(file));
  });
  const linked = () => /^#ty[ok]=/.test(location.hash) && objects().then((glued) => glued.openLink());
  addEventListener('hashchange', linked);
  linked();
  try {
    if (localStorage.getItem(menu.dataset.key) !== null) objects();
  } catch {
    return;
  }
};
for (const viewer of document.querySelectorAll('tycho-viewer[data-arrays]')) {
  const loaded = showArraysByView(viewer);
  const menu = viewer.querySelector('tycho-object-menu');
  if (menu === null) continue;
  const page = keepHistory(viewer, viewer.querySelector('input[name=true-size]'), loaded);
  globalThis.solarSystemEphemerisPage = page;
  showObjects(viewer, menu, loaded, page);
}
