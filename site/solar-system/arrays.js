const showArraysByView = async (viewer) => {
  const said = new Map();
  const say = (label, text) => {
    if (text === '') said.delete(label);
    else said.set(label, text);
    if (said.size === 0) viewer.removeAttribute('status');
    else viewer.setAttribute('status', [...said.values()].join('\n'));
  };
  const read = async (label, files, show) => {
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
    (cache) => Promise.all([json('scene.tys', cache), json('views.json', cache), arrays('home.tyd', cache)]),
    ([scene, , home]) => viewer.loadArrays(scene, home),
  );
  const asked = new Set();
  const shown = [];
  const showArraysOfViews = () => {
    for (const { panel } of Object.values(viewer.state?.panels ?? {})) {
      const file = files[panel];
      if (file === undefined || asked.has(file)) continue;
      asked.add(file);
      const label = scene.panels[Object.keys(files).find((first) => files[first] === file)].label;
      read(
        label,
        (cache) => arrays(file, cache),
        (loaded) => viewer.updateArrays(loaded),
      ).then(() => {
        shown.push(file);
        viewer.dataset.shown = shown.join(' ');
      });
    }
  };
  viewer.dataset.shown = '';
  for (const type of ['tycho-input', 'click']) viewer.addEventListener(type, showArraysOfViews);
  showArraysOfViews();
  return { scene, json, showArraysOfViews };
};
const showObjects = (viewer, menu, loaded) => {
  let glue;
  const objects = () =>
    (glue ??= loaded.then(async ({ scene, json, showArraysOfViews }) => {
      const [module, pairs] = await Promise.all([import('./objects.js'), json('pairs.json', 'default')]);
      return module.attach({ viewer, menu, scene, pairs, tycho, viewsShown: showArraysOfViews });
    }));
  menu.offers = ['load', 'catalog'];
  menu.addEventListener('tycho-object-load', (event) => objects().then((glued) => glued.open(event.detail.objects)), { once: true });
  menu.addEventListener('tycho-object-error', () => menu.refuse('The file is not a .tyo file of valid Objects.'));
  for (const type of ['dragenter', 'dragover']) document.addEventListener(type, (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) objects().then((glued) => glued.openFile(file));
  });
  const linked = () => location.hash.startsWith('#tyo=') && objects().then((glued) => glued.openLink());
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
  if (menu !== null) showObjects(viewer, menu, loaded);
}
