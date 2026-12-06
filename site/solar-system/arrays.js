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
    for (let wait = 1000; ; wait = Math.min(2 * wait, 30000)) {
      try {
        const loaded = await files();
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
  const fetched = async (name) => {
    const stalled = new AbortController();
    let quiet;
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => stalled.abort(new Error(`${name} stalled`)), 20000);
    };
    heard();
    try {
      const response = await fetch(viewer.dataset.arrays + name, { signal: stalled.signal });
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
  const json = async (name) => JSON.parse(await (await fetched(name)).text());
  const arrays = async (name) => {
    const container = await tycho.Container.parse(await (await fetched(name)).arrayBuffer());
    return Object.fromEntries(container.names().map((array) => [array, container.array(array)]));
  };
  const [scene, files] = await read(
    'The solar system',
    () => Promise.all([json('scene.tys'), json('views.json'), arrays('home.tyd')]),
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
        () => arrays(file),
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
};
for (const viewer of document.querySelectorAll('tycho-viewer[data-arrays]')) showArraysByView(viewer);
