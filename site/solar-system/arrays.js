const showArraysByView = async (viewer) => {
  const read = async (name) => {
    const response = await fetch(viewer.dataset.arrays + name);
    if (!response.ok) throw new Error(`${name} was answered with ${response.status}`);
    return response;
  };
  const arrays = async (name) => {
    const container = await tycho.Container.parse(await (await read(name)).arrayBuffer());
    return Object.fromEntries(container.names().map((array) => [array, container.array(array)]));
  };
  const [scene, files, home] = await Promise.all([read('scene.tys').then((r) => r.text()), read('views.json').then((r) => r.json()), arrays('home.tyd')]);
  await viewer.loadArrays(scene, home);
  const asked = new Set();
  const shown = [];
  const showArraysOfView = async () => {
    const file = files[Object.values(viewer.state?.panels ?? {})[0]?.panel];
    if (file === undefined || asked.has(file)) return;
    asked.add(file);
    try {
      await viewer.updateArrays(await arrays(file));
    } catch (error) {
      asked.delete(file);
      throw error;
    }
    shown.push(file);
    viewer.dataset.shown = shown.join(' ');
  };
  viewer.dataset.shown = '';
  for (const type of ['tycho-input', 'click']) viewer.addEventListener(type, showArraysOfView);
  await showArraysOfView();
};
for (const viewer of document.querySelectorAll('tycho-viewer[data-arrays]')) showArraysByView(viewer);
