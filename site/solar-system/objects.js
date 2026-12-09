export const MASS_RATIO_SHARE = 0.05;
export const SECONDS_PER_REVOLUTION = 4;
export const COLORS = ['#ff8a3d', '#4fc3f7', '#c792ea', '#9ccc65', '#ffd54f', '#f06292'];
export const DRAWN = ['system', 'equilibrium-point', 'periodic-orbit'];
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

export function pairOf(object, pairs, tycho, nameOf = (body) => body) {
  const refusal = tycho.objectRefusal(object, DRAWN);
  if (refusal !== null) return { refusal };
  const noun = `This ${tycho.kindNoun(object.kind)}`;
  const mu = object.recipe.mass_ratio;
  const codes = codesOf(object);
  if (codes !== null) {
    const pair = pairs.find((p) => p.naif[0] === codes[0] && p.naif[1] === codes[1]);
    if (pair === undefined) {
      const { primary, secondary } = object.system ?? {};
      const bodies = primary !== undefined && secondary !== undefined ? ` ${primary} and ${secondary},` : '';
      return { refusal: `${noun} was computed for${bodies} a pair of bodies not shown on this page.` };
    }
    if (share(mu, pair) > MASS_RATIO_SHARE)
      return {
        refusal: `${noun} was computed with a mass ratio more than 5% away from the one of ${nameOf(pair.primary)} and ${nameOf(pair.secondary)} on this page.`,
      };
    return { pair };
  }
  let best = null;
  for (const pair of pairs) if (share(mu, pair) <= MASS_RATIO_SHARE && (best === null || share(mu, pair) < share(mu, best))) best = pair;
  if (best === null) return { refusal: `${noun} was computed with a mass ratio more than 5% away from the one of every pair of bodies on this page.` };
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
    for (const item of this.items) if (typeof item.color !== 'string') item.color = this.freeColor();
  }

  freeColor() {
    const held = new Set(this.items.map((item) => item.color));
    return COLORS.find((color) => !held.has(color)) ?? COLORS[this.items.length % COLORS.length];
  }

  find(id) {
    return this.items.find((item) => this.identify(item.object) === id);
  }

  add(object) {
    const id = this.identify(object);
    const kept = this.find(id);
    if (kept === undefined) this.items.push({ object, hidden: false, color: this.freeColor() });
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
  const nameOf = (body) => base.bodies[body]?.label ?? body;
  const shelf = new Shelf(storage, menu.dataset.key, tycho.identifier);
  const pairs_ = new Map();
  for (const item of [...shelf.items]) {
    const { pair } = pairOf(item.object, pairs, tycho, nameOf);
    if (pair === undefined) shelf.remove(tycho.identifier(item.object));
    else pairs_.set(tycho.identifier(item.object), pair);
  }
  const labels = new Map();
  const colorOf = (id) => shelf.find(id).color;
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
      const found = pairOf(object, pairs, tycho, nameOf);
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
      menu.refuse(tycho.LINK_REFUSAL);
    }
  };
  const openFile = async (file) => {
    try {
      await open(await tycho.read(file));
    } catch {
      menu.refuse(tycho.fileRefusal(file.name));
    }
  };
  menu.addEventListener('tycho-object-load', (event) => open(event.detail.objects));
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
