export const MASS_RATIO_SHARE = 0.05;
export const SECONDS_PER_REVOLUTION = 4;
export const COLORS = ['#ff8a3d', '#4fc3f7', '#c792ea', '#9ccc65', '#ffd54f', '#f06292'];
const NOT_ON_THIS_PAGE = ['family', 'trajectory', 'transfer'];
const MARGIN = 1.2;

const planetOf = (code) => (Number.isInteger(code) && code >= 1 && code <= 9 ? 100 * code + 99 : code);
const share = (mu, pair) => Math.abs(mu - pair.mu) / pair.mu;

export function codesOf(object) {
  const block = object.system ?? {};
  const own = object.kind === 'system' ? object.recipe : {};
  const primary = block.primary_naif ?? own.primary;
  const secondary = block.secondary_naif ?? own.secondary;
  return primary === undefined || secondary === undefined ? null : [planetOf(primary), planetOf(secondary)];
}

export function pairOf(object, pairs, tycho) {
  const refusal = tycho.objectRefusal(object);
  if (refusal !== null) return { refusal };
  const id = tycho.identifier(object);
  if (NOT_ON_THIS_PAGE.includes(object.kind))
    return {
      refusal: `The Object ${id} is a ${object.kind}, which this page does not draw yet.`,
    };
  const mu = object.recipe.mass_ratio;
  const codes = codesOf(object);
  if (codes !== null) {
    const pair = pairs.find((p) => p.naif[0] === codes[0] && p.naif[1] === codes[1]);
    if (pair === undefined)
      return {
        refusal: `The Object ${id} is of the NAIF codes ${codes[0]} and ${codes[1]}, which are not a pair of this page.`,
      };
    if (share(mu, pair) > MASS_RATIO_SHARE)
      return {
        refusal: `The mass ratio of the Object ${id} differs from that of the pair of the NAIF codes ${codes[0]} and ${codes[1]} by more than 5%.`,
      };
    return { pair };
  }
  let best = null;
  for (const pair of pairs) if (share(mu, pair) <= MASS_RATIO_SHARE && (best === null || share(mu, pair) < share(mu, best))) best = pair;
  if (best === null)
    return {
      refusal: `The mass ratio of the Object ${id} is not within 5% of that of a pair of this page.`,
    };
  return { pair: best };
}

export class Shelf {
  constructor(storage, key, identify) {
    this.storage = storage;
    this.key = key;
    this.identify = identify;
    this.items = [];
    try {
      const text = storage?.getItem(key);
      if (text) this.items = JSON.parse(text).filter((item) => item?.object !== undefined);
    } catch {
      this.items = [];
    }
  }

  find(id) {
    return this.items.find((item) => this.identify(item.object) === id);
  }

  add(object) {
    const id = this.identify(object);
    const kept = this.find(id);
    if (kept === undefined) this.items.push({ object, hidden: false });
    else kept.hidden = false;
    this.save();
    return id;
  }

  hide(id, hidden) {
    const kept = this.find(id);
    if (kept !== undefined) kept.hidden = hidden;
    this.save();
  }

  remove(id) {
    this.items = this.items.filter((item) => this.identify(item.object) !== id);
    this.save();
  }

  save() {
    try {
      if (this.items.length === 0) this.storage?.removeItem(this.key);
      else this.storage?.setItem(this.key, JSON.stringify(this.items));
    } catch {
      return;
    }
  }
}

export function daysPerSecond(scene) {
  const [start, stop] = scene.clock.range;
  return (stop - start) / scene.clock.seconds;
}

export function reach(drawn, from) {
  let most = 0;
  for (const value of Object.values(drawn.arrays)) {
    const array = value?.data;
    if (!(array instanceof Float64Array) || value.shape?.length !== 2 || value.shape[1] !== 3) continue;
    for (let i = 0; i < array.length; i += 3) most = Math.max(most, Math.hypot(array[i] - from, array[i + 1], array[i + 2]));
  }
  return most;
}

export function compose(base, shown, tycho) {
  const scene = structuredClone(base);
  const arrays = {};
  const rate = daysPerSecond(base);
  for (const { id, object, pair, color } of shown) {
    const frame = `pair-${pair.secondary}`;
    scene.frames[frame] ??= {
      parent: pair.parent,
      pair: { primary: pair.primary, secondary: pair.secondary, mu: pair.mu },
    };
    const drawn = tycho.objectScene([{ object, color }], {
      frame,
      prefix: `object-${id}-`,
      pair: true,
      selected: 0,
    });
    Object.assign((scene.bodies ??= {}), drawn.bodies);
    Object.assign(scene.trajectory_sets, drawn.trajectory_sets);
    Object.assign((scene.inputs ??= {}), drawn.inputs);
    Object.assign(arrays, drawn.arrays);
    const period = object.recipe.period;
    for (const view of pair.views) {
      const panel = scene.panels[view];
      panel.layers = [...panel.layers, ...drawn.layers];
      if (typeof period === 'number') panel.speed = Math.min(panel.speed ?? 1, (period * pair.period) / (2 * Math.PI) / SECONDS_PER_REVOLUTION / rate);
      const center = pair.primary === view || (view === 'full' && pair.primary === 'sun') ? -pair.mu : 1 - pair.mu;
      const width = 2 * MARGIN * reach(drawn, center) * pair.distance[view];
      for (const keyframe of panel.camera?.keyframes ?? []) keyframe.width = Math.max(keyframe.width ?? 0, width);
    }
  }
  return { scene, arrays };
}

export function entryOf(id, object, color, hidden, tycho) {
  const [drawn] = tycho.objectScene([{ object, color }], {
    frame: 'f',
    prefix: `entry-${id}-`,
    pair: true,
    selected: 0,
  }).entries;
  return {
    id,
    label: drawn?.label ?? id,
    line: { color, dash: [5, 4] },
    hidden,
    removable: true,
  };
}

function localStore() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function attach({ viewer, menu, scene: base, pairs, tycho, viewsShown, storage = localStore() }) {
  const shelf = new Shelf(storage, menu.dataset.key, tycho.identifier);
  const pairs_ = new Map();
  for (const item of [...shelf.items]) {
    const { pair } = pairOf(item.object, pairs, tycho);
    if (pair === undefined) shelf.remove(tycho.identifier(item.object));
    else pairs_.set(tycho.identifier(item.object), pair);
  }
  const labels = new Map();
  const colorOf = (id) => COLORS[shelf.items.findIndex((item) => tycho.identifier(item.object) === id) % COLORS.length];
  const entry = (id, object, hidden) => {
    const color = colorOf(id);
    const key = `${id} ${color}`;
    if (!labels.has(key)) labels.set(key, entryOf(id, object, color, false, tycho));
    return { ...labels.get(key), hidden };
  };
  let showing = Promise.resolve();
  const show = () =>
    (showing = showing.then(async () => {
      const items = shelf.items.map((item) => ({
        ...item,
        id: tycho.identifier(item.object),
      }));
      const shown = items
        .filter((item) => !item.hidden)
        .map((item) => ({
          ...item,
          pair: pairs_.get(item.id),
          color: colorOf(item.id),
        }));
      const { scene, arrays } = compose(base, shown, tycho);
      await viewer.loadArrays(scene, arrays, {
        keepView: true,
        keepArrays: true,
      });
      viewer.setLegendGroup(
        'Objects',
        items.map((item) => entry(item.id, item.object, item.hidden)),
      );
    }));
  const open = async (objects) => {
    const refusals = [];
    let last;
    for (const object of objects) {
      const found = pairOf(object, pairs, tycho);
      if (found.refusal !== undefined) refusals.push(found.refusal);
      else pairs_.set(shelf.add(object), (last = found.pair));
    }
    menu.refuse(refusals.length === 0 ? null : refusals.join(' '));
    if (last === undefined) return;
    await show();
    viewer.showView(last.views[0]);
    viewsShown();
  };
  const openLink = async () => {
    if (!location.hash.startsWith('#tyo=')) return;
    try {
      const objects = await tycho.decodeLink(location.hash);
      history.replaceState(null, '', location.pathname + location.search);
      await open(objects);
    } catch {
      menu.refuse('The link could not be read, since the text after #tyo= is not a link of Objects.');
    }
  };
  const openFile = async (file) => {
    try {
      await open(await tycho.read(file));
    } catch {
      menu.refuse(`The file ${file.name} is not a .tyo file of valid Objects.`);
    }
  };
  menu.addEventListener('tycho-object-load', (event) => open(event.detail.objects));
  menu.addEventListener('tycho-object-error', () => menu.refuse('The file is not a .tyo file of valid Objects.'));
  viewer.addEventListener('tycho-legend-toggle', (event) => {
    if (shelf.find(event.detail.id) === undefined) return;
    shelf.hide(event.detail.id, event.detail.hidden);
    show();
  });
  viewer.addEventListener('tycho-legend-remove', (event) => {
    if (shelf.find(event.detail.id) === undefined) return;
    shelf.remove(event.detail.id);
    pairs_.delete(event.detail.id);
    show();
  });
  if (shelf.items.length > 0) show();
  return { open, openLink, openFile, shelf, settled: () => showing };
}
