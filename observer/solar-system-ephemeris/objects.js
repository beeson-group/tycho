import { drop, keep, take } from '../carry.js';
import { pairOf } from '../pairs.js';

export const SECONDS_PER_REVOLUTION = 4;
export const DAY = 86400;
export const AU_KM = 1.495978707e8;
export const EPHEMERIS = 'ephemeris/1';
export const TEXT = {
  missing: 'The ephemeris trajectory of this link is not kept in this browser, hence nothing is shown.',
  kernels: 'This ephemeris trajectory was computed on other SPICE kernels than those of this page, hence it is not displayed.',
  from: 'This ephemeris trajectory was not propagated from its object, hence it is not displayed.',
  center: 'This ephemeris trajectory is not centered on the primary of the pair of bodies of its object, hence it is not displayed.',
  span: 'This ephemeris trajectory is outside the time span of this page, hence it is not displayed.',
  samples: 'The samples of this ephemeris trajectory could not be read, hence it is not displayed.',
};
export const COLORS = ['#ff8a3d', '#4fc3f7', '#c792ea', '#9ccc65', '#ffd54f', '#f06292'];
const MARGIN = 1.2;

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

  add(object, color = this.freeColor()) {
    const id = this.identify(object);
    const kept = this.find(id);
    if (kept === undefined) this.items.push({ object, hidden: false, color });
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

export const isEphemeris = (object) => object.kind === 'trajectory' && object.recipe?.model === EPHEMERIS;

function kilometers(scene, parent) {
  if (scene.frames[parent]?.unit === 'km') return parent;
  const id = `${parent}-km`;
  scene.frames[id] ??= { parent, scale: AU_KM, unit: 'km' };
  return id;
}

export const clockOf = (base) => ({
  channel: base.clock.channels[0],
  seconds: DAY,
  range: base.clock.range,
});

export function compose(base, shown, tycho) {
  const scene = structuredClone(base);
  const arrays = {};
  const rate = daysPerSecond(base);
  for (const { id, object, pair, color, samples } of shown) {
    if (isEphemeris(object)) {
      const drawn = tycho.objectScene([{ object, color, arrays: samples }], {
        frame: kilometers(scene, pair.parent),
        prefix: `object-${id}-`,
        clock: clockOf(base),
      });
      Object.assign((scene.bodies ??= {}), drawn.bodies);
      Object.assign(scene.trajectory_sets, drawn.trajectory_sets);
      Object.assign((scene.inputs ??= {}), drawn.inputs);
      Object.assign(arrays, drawn.arrays);
      for (const view of pair.views) scene.panels[view].layers = [...scene.panels[view].layers, ...drawn.layers];
      continue;
    }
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
      if (typeof period === 'number') panel.speed = Math.min(panel.speed ?? 1, (period * pair.time_s) / DAY / SECONDS_PER_REVOLUTION / rate);
      const center = pair.primary === view || (view === 'full' && pair.primary === 'sun') ? -pair.mu : 1 - pair.mu;
      const width = 2 * MARGIN * reach(drawn, center) * pair.length_km / (scene.frames[panel.frame].unit === 'km' ? 1 : AU_KM);
      for (const keyframe of panel.camera?.keyframes ?? []) keyframe.width = Math.max(keyframe.width ?? 0, width);
    }
  }
  return { scene, arrays };
}

export function entryOf(id, object, color, hidden, tycho, samples) {
  const ephemeris = isEphemeris(object);
  const [drawn] = tycho.objectScene([{ object, color, arrays: samples }], {
    frame: 'f',
    prefix: `entry-${id}-`,
    pair: !ephemeris,
    selected: 0,
    clock: { channel: 't', seconds: DAY },
  }).entries;
  return {
    id,
    label: drawn?.label ?? id,
    detail: drawn?.detail,
    line: ephemeris ? { color } : { color, dash: [5, 4] },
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

export function attach({
  viewer,
  menu,
  scene: base,
  pairs: { kernels, pairs },
  tycho,
  viewsShown,
  storage = localStore(),
  carry = { take, drop, keep },
  showView = (panel) => viewer.showView(panel),
  changed = () => undefined,
}) {
  const nameOf = (body) => base.panels[body]?.label ?? base.bodies[body]?.label ?? body;
  const shelf = new Shelf(storage, menu.dataset.key, tycho.identifier);
  const pairs_ = new Map();
  const samples = new Map();
  const fromOf = (object) => object.source?.from;
  const ephemerisOf = (object, model, arrays) => {
    const pair = pairs_.get(tycho.identifier(model));
    if (object.recipe.kernels !== kernels) return { refusal: TEXT.kernels };
    if (fromOf(object) !== tycho.identifier(model)) return { refusal: TEXT.from };
    if (object.recipe.center !== pair.naif[0]) return { refusal: TEXT.center };
    try {
      tycho.objectScene([{ object, arrays }], {
        frame: 'f',
        clock: clockOf(base),
      });
    } catch (error) {
      return { refusal: error.rule === 'object-span' ? TEXT.span : TEXT.samples };
    }
    return { pair };
  };
  const forget = (id) => {
    shelf.remove(id);
    pairs_.delete(id);
    if (samples.delete(id)) carry.drop(id).catch(() => undefined);
  };
  for (const item of [...shelf.items]) {
    if (isEphemeris(item.object)) continue;
    const { pair } = pairOf(item.object, pairs, tycho, nameOf);
    if (pair === undefined) shelf.remove(tycho.identifier(item.object));
    else pairs_.set(tycho.identifier(item.object), pair);
  }
  const restore = async () => {
    const refusals = [];
    for (const item of [...shelf.items]) {
      if (!isEphemeris(item.object)) continue;
      const id = tycho.identifier(item.object);
      const model = shelf.find(fromOf(item.object))?.object;
      const kept = model === undefined ? undefined : await carry.take(id).catch(() => undefined);
      const found = model === undefined ? { refusal: null } : kept === undefined ? { refusal: TEXT.missing } : ephemerisOf(item.object, model, kept.arrays);
      if (found.refusal === undefined) {
        samples.set(id, kept.arrays);
        pairs_.set(id, found.pair);
        continue;
      }
      if (found.refusal !== null) refusals.push(found.refusal);
      samples.set(id, null);
      forget(id);
    }
    if (refusals.length > 0) menu.refuse([...new Set(refusals)].join(' '));
  };
  const ordered = () => {
    const ids = shelf.items.map((item) => tycho.identifier(item.object));
    const models = shelf.items.filter((item) => !isEphemeris(item.object));
    return models
      .flatMap((model) => {
        const id = tycho.identifier(model.object);
        return [model, ...shelf.items.filter((item) => isEphemeris(item.object) && fromOf(item.object) === id)];
      })
      .map((item) => ({ ...item, id: ids[shelf.items.indexOf(item)] }));
  };
  const labels = new Map();
  const colorOf = (id) => shelf.find(id).color;
  const entry = (id, object, hidden) => {
    const color = colorOf(id);
    const key = `${id} ${color}`;
    if (!labels.has(key)) labels.set(key, entryOf(id, object, color, false, tycho, samples.get(id)));
    return { ...labels.get(key), hidden };
  };
  const render = async () => {
    const items = ordered();
    const shown = items
      .filter((item) => !item.hidden)
      .map((item) => ({
        ...item,
        pair: pairs_.get(item.id),
        color: colorOf(item.id),
        samples: samples.get(item.id),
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
  };
  let showing = restore().then(() => shelf.items.length > 0 && render());
  const show = () => (showing = showing.then(render));
  const seekEpoch = (object) => {
    const [first, last] = base.clock.range;
    const playing = viewer.playing;
    viewer.seek(((object.recipe.epoch / DAY - first) / (last - first)) * base.clock.seconds);
    if (playing) viewer.play();
  };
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
    showView(last.views[0]);
    viewsShown(last.views[0]);
    changed();
  };
  const openKept = async (id) => {
    const kept = await carry.take(id).catch(() => undefined);
    if (kept === undefined) return TEXT.missing;
    const [model, object] = await tycho.read(kept.object);
    if (object === undefined || !isEphemeris(object)) return TEXT.samples;
    const found = pairOf(model, pairs, tycho, nameOf);
    if (found.refusal !== undefined) return found.refusal;
    const modelId = tycho.identifier(model);
    const known = shelf.find(modelId) !== undefined;
    pairs_.set(shelf.add(model), found.pair);
    const ephemeris = ephemerisOf(object, model, kept.arrays);
    if (ephemeris.refusal !== undefined) {
      if (!known) forget(modelId);
      return ephemeris.refusal;
    }
    samples.set(shelf.add(object, colorOf(modelId)), kept.arrays);
    pairs_.set(id, ephemeris.pair);
    menu.refuse(null);
    await show();
    showView(found.pair.views[0]);
    seekEpoch(object);
    viewsShown(found.pair.views[0]);
    changed();
  };
  const openLink = async () => {
    const hash = location.hash;
    const kept = hash.startsWith('#tyk=');
    if (!kept && !hash.startsWith('#tyo=')) return;
    if (kept) {
      history.replaceState(history.state, '', location.pathname + location.search);
      const id = hash.slice('#tyk='.length);
      const refusal = await openKept(id).catch(() => TEXT.samples);
      if (refusal === undefined) return;
      menu.refuse(refusal);
      await carry.drop(id).catch(() => undefined);
      return;
    }
    try {
      const objects = await tycho.decodeLink(hash);
      history.replaceState(history.state, '', location.pathname + location.search);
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
    show().then(changed);
  });
  viewer.addEventListener('tycho-legend-remove', (event) => {
    const id = event.detail.id;
    if (shelf.find(id) === undefined) return;
    for (const item of [...shelf.items]) if (isEphemeris(item.object) && fromOf(item.object) === id) forget(tycho.identifier(item.object));
    forget(id);
    show().then(changed);
  });
  const snapshot = () => ({
    items: structuredClone(shelf.items),
    samples: new Map(samples),
    pairs: new Map(pairs_),
  });
  const apply = (kept) => {
    for (const [id, arrays] of kept.samples) if (arrays !== null && !samples.has(id)) carry.keep(id, { arrays }).catch(() => undefined);
    for (const id of samples.keys()) if (!kept.samples.has(id)) carry.drop(id).catch(() => undefined);
    shelf.items = structuredClone(kept.items);
    shelf.save();
    samples.clear();
    for (const [id, arrays] of kept.samples) samples.set(id, arrays);
    pairs_.clear();
    for (const [id, pair] of kept.pairs) pairs_.set(id, pair);
    return show();
  };
  return {
    open,
    openLink,
    openFile,
    shelf,
    snapshot,
    apply,
    settled: () => showing,
  };
}
