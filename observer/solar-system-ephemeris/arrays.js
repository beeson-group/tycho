const AT_LOAD = ['scene.tys', 'views.json', 'home.tyd'];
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
  const [scene, files] = await read(
    'The solar system',
    (cache) => Promise.all(AT_LOAD.map((name) => (name.endsWith('.tyd') ? arrays : json)(name, cache))),
    ([scene, , home]) => viewer.loadArrays(scene, home),
  );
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
    for (const name of [...panels, wanted, ...[...switches.keys()].filter((id) => inputs[id] === true)]) {
      const parts = files[name];
      if (parts === undefined || asked.has(parts[0])) continue;
      asked.add(parts[0]);
      const label = switches.has(name)
        ? `The data of the ${switches.get(name)}`
        : scene.panels[Object.keys(files).find((first) => files[first][0] === parts[0])].label;
      read(label, async (cache) => {
        for (const file of parts.filter((part) => !shown.includes(part))) {
          await viewer.updateArrays(await arrays(file, cache));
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
