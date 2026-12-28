import { cameraName, checkInset, checkState, fits, inputDef, shownCamera } from '../evaluate/resolve.js';
import { checkKeyframes, isShare } from '../evaluate/timeline.js';
import {
  CAMERA_NAMES,
  ID_PATTERN,
  offersCameraSwitch,
  type CameraName,
  type Keyframes,
  type Layout,
  type ShownPanel,
  type Scene,
  type State,
  type InputValue,
} from '../scene.js';
import { panelAreas, panelIds, removePanel, splitAt, type DropZone } from './layout.js';

export type Change = 'state' | 'frame' | 'playing';
export type Listener = (change: Change) => void;

type Values = NonNullable<State['inputs']>;

export function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function put<T>(obj: Record<string, T | undefined> | undefined, key: string, value: T | undefined): Record<string, T> {
  const out = dict<T>();
  for (const [k, v] of Object.entries(obj ?? {})) if (k !== key && v !== undefined) out[k] = v;
  if (value !== undefined) out[key] = value;
  return out;
}

const mod = (i: number, n: number): number => ((i % n) + n) % n;

export class Store {
  private snap: State;
  private index = 0;
  private play = false;
  private frameCount: number;
  private readonly listeners = new Set<Listener>();

  constructor(state: State, frameCount: number) {
    this.snap = state;
    this.frameCount = frameCount;
  }

  get state(): State {
    return this.snap;
  }

  get frame(): number {
    return this.index;
  }

  get playing(): boolean {
    return this.play;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: Change): void {
    for (const l of [...this.listeners]) l(change);
  }

  set(next: State): void {
    if (next === this.snap) return;
    this.snap = next;
    this.emit('state');
  }

  update(f: (s: State) => State): void {
    this.set(f(this.snap));
  }

  setFrame(i: number): void {
    if (!Number.isInteger(i)) return;
    const next = mod(i, this.frameCount);
    if (next === this.index) return;
    this.index = next;
    this.emit('frame');
  }

  setFrameCount(frameCount: number): void {
    this.frameCount = frameCount;
    if (this.index >= frameCount) this.setFrame(0);
  }

  setPlaying(on: boolean): void {
    if (on === this.play) return;
    this.play = on;
    this.emit('playing');
  }
}

function cloneInputValue(v: InputValue): InputValue {
  return Array.isArray(v) ? v.map(([x, y]) => [x, y]) : v;
}

function sameInputValue(a: InputValue, b: InputValue): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((pt, i) => pt[0] === b[i]![0] && pt[1] === b[i]![1]);
}

export function withInput(scene: Scene, state: State, id: string, value: InputValue, panel?: string): State {
  const v = inputDef(scene, id);
  if (v === undefined || !fits(v, value)) return state;
  const clean = cloneInputValue(value);
  if (v.scope === 'per_panel') {
    if (panel === undefined || !Object.hasOwn(state.panels, panel)) return state;
    const p = state.panels[panel]!;
    if (p.inputs !== undefined && Object.hasOwn(p.inputs, id) && sameInputValue(p.inputs[id]!, clean)) return state;
    return withPanel(state, panel, { ...p, inputs: put(p.inputs, id, clean) });
  }
  if (state.inputs !== undefined && Object.hasOwn(state.inputs, id) && sameInputValue(state.inputs[id]!, clean)) return state;
  return { ...state, inputs: put(state.inputs, id, clean) };
}

/**
 * The detail of the event `tycho-input`, fired once for each input whose value a control of the viewer changed, after `state` has it. The
 * controls are the sliders, tabs, menus, toggles, the pole-zero pad, the colorbars, the parameter panels, the keys, and the Reset scene
 * button.
 *
 * During a drag on a colorbar or a parameter panel, the event is fired at most once per frame, and on a colorbar it gives the value under
 * the pointer, also between the members displayed. It is not fired for `setInput`, `reset`, or values that `load` or `loadArrays` dropped.
 */
export interface InputDetail {
  /** The id of the input. */
  id: string;
  /** The new value, a number for `parameter` and `number`, a string for `choice`, a boolean for `toggle`, and `[x, y]` pairs for `points_2d`. */
  value: InputValue;
  /** The key of the shown panel in `state.panels` for an input that is kept per panel, and null for a shared input. */
  panel: string | null;
}

export function inputChanges(scene: Scene, before: State, after: State): InputDetail[] {
  const out: InputDetail[] = [];
  if (before === after) return out;
  for (const [id, v] of Object.entries(scene.inputs ?? {})) {
    if (v === undefined) continue;
    const held = (values: Values | undefined): InputValue => (values !== undefined && Object.hasOwn(values, id) ? values[id]! : v.default);
    const compare = (was: Values | undefined, now: Values | undefined, panel: string | null): void => {
      if (was !== now && !sameInputValue(held(was), held(now))) out.push({ id, value: cloneInputValue(held(now)), panel });
    };
    if (v.scope !== 'per_panel') compare(before.inputs, after.inputs, null);
    else for (const [pid, p] of Object.entries(after.panels)) if (Object.hasOwn(before.panels, pid)) compare(before.panels[pid]!.inputs, p!.inputs, pid);
  }
  return out;
}

export function withChannel(state: State, channel: string): State {
  return state.clock.channel === channel ? state : { ...state, clock: { channel } };
}

export function withPanel(state: State, id: string, panel: ShownPanel): State {
  return { ...state, panels: put(state.panels, id, panel) };
}

export function withCamera(scene: Scene, state: State, id: string, name: CameraName): State {
  if (!Object.hasOwn(state.panels, id) || !CAMERA_NAMES.includes(name)) return state;
  const { camera, ...rest } = state.panels[id]!;
  const declared = scene.panels[rest.panel];
  if (declared === undefined || !offersCameraSwitch(declared) || shownCamera(declared, { ...rest, camera }) === name) return state;
  return withPanel(state, id, name === cameraName(declared.camera) ? rest : { ...rest, camera: name });
}

export function withLayout(state: State, layout: Layout): State {
  return { ...state, layout };
}

export function withoutPanel(state: State, id: string): State {
  if (!Object.hasOwn(state.panels, id) || Object.keys(state.panels).length < 2) return state;
  const layout = removePanel(state.layout, id);
  if (layout === null) return state;
  return { ...state, panels: put(state.panels, id, undefined), layout };
}

export function newPanelId(state: State): string {
  for (let n = Object.keys(state.panels).length + 1; ; n++) {
    const id = `p${n}`;
    if (!Object.hasOwn(state.panels, id)) return id;
  }
}

export function swapLeaves(node: Layout, a: string, b: string): Layout {
  if (node.kind === 'panel') return node.id === a ? { kind: 'panel', id: b } : node.id === b ? { kind: 'panel', id: a } : node;
  if (node.kind === 'inset') return { ...node, a: swapLeaves(node.a, a, b), b: swapLeaves(node.b, a, b) as typeof node.b };
  return { ...node, a: swapLeaves(node.a, a, b), b: swapLeaves(node.b, a, b) };
}

export type DropPayload = { kind: 'declared'; panel: string } | { kind: 'panel'; id: string };

function shownCopy(state: State, panel: string, target: string): ShownPanel {
  const ids = [target, ...panelIds(state.layout)];
  const from = ids.map((id) => state.panels[id]).find((p) => p !== undefined && p.panel === panel);
  const copy: ShownPanel = { panel, inputs: Object.assign(dict<InputValue>(), from?.inputs) };
  if (from?.camera !== undefined) copy.camera = from.camera;
  return copy;
}

export function withDrop(scene: Scene, state: State, target: string, zone: DropZone, payload: DropPayload, maxPanels = Infinity): State {
  if (!Object.hasOwn(state.panels, target)) return state;
  const base = state.panels[target]!;
  if (payload.kind === 'panel') {
    if (payload.id === target || !Object.hasOwn(state.panels, payload.id)) return state;
    if (zone === 'centre') return withLayout(state, swapLeaves(state.layout, payload.id, target));
    const without = removePanel(state.layout, payload.id);
    return without === null ? state : withLayout(state, splitAt(without, target, payload.id, zone));
  }
  if (!Object.hasOwn(scene.panels, payload.panel)) return state;
  if (zone === 'centre') {
    if (base.panel === payload.panel) return state;
    const { camera: _, ...kept } = base;
    return withPanel(state, target, { ...kept, panel: payload.panel });
  }
  if (Object.keys(state.panels).length >= maxPanels) return state;
  const id = newPanelId(state);
  return withLayout(withPanel(state, id, shownCopy(state, payload.panel, target)), splitAt(state.layout, target, id, zone));
}

export function withAdd(
  scene: Scene,
  state: State,
  payload: Extract<DropPayload, { kind: 'declared' }>,
  maxPanels: number,
  tall: (id: string) => boolean,
): State {
  if (Object.keys(state.panels).length >= maxPanels) return state;
  const largest = panelAreas(state.layout).reduce((a, b) => (b.area > a.area ? b : a));
  return withDrop(scene, state, largest.id, tall(largest.id) ? 'bottom' : 'right', payload, maxPanels);
}

export function fnv1a(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function storageKey(sceneText: string, kind: 'state' | 'boards' = 'state'): string {
  return `tycho:${kind}:${fnv1a(sceneText)}:${sceneText.length}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function keepValues(scene: Scene, stored: unknown, scope: 'shared' | 'per_panel'): Values {
  const out = dict<InputValue>();
  if (!isObject(stored)) return out;
  for (const [id, value] of Object.entries(stored)) {
    const v = inputDef(scene, id);
    if (v === undefined || (v.scope ?? 'shared') !== scope || !fits(v, value)) continue;
    out[id] = cloneInputValue(value as InputValue);
  }
  return out;
}

function splitKeyframes(keyframes: unknown): Keyframes | undefined {
  if (keyframes === undefined) return undefined;
  try {
    return checkKeyframes(keyframes, 'a split', isShare).map((k) => [...k]) as Keyframes;
  } catch {
    return undefined;
  }
}

function cleanLayout(node: unknown, keep: (id: string) => boolean, seen: Set<string>): Layout | null | undefined {
  if (!isObject(node)) return undefined;
  if (node.kind === 'panel') {
    if (typeof node.id !== 'string') return undefined;
    if (!keep(node.id) || seen.has(node.id)) return null;
    seen.add(node.id);
    return { kind: 'panel', id: node.id };
  }
  if (node.kind === 'inset') {
    const under = cleanLayout(node.a, keep, seen);
    const over = cleanLayout(node.b, keep, seen);
    if (under === undefined || over === undefined || (over !== null && over.kind !== 'panel')) return undefined;
    if (under === null || over === null) return under ?? over;
    try {
      checkInset(node);
    } catch {
      return undefined;
    }
    return { ...(node as unknown as Extract<Layout, { kind: 'inset' }>), a: under, b: over };
  }
  if (node.kind !== 'split' || (node.dir !== 'row' && node.dir !== 'col')) return undefined;
  const a = cleanLayout(node.a, keep, seen);
  const b = cleanLayout(node.b, keep, seen);
  if (a === undefined || b === undefined) return undefined;
  if (a === null) return b;
  if (b === null) return a;
  const r = node.ratio;
  const ratio = typeof r === 'number' && r > 0 && r < 1 ? r : 0.5;
  const split: Layout = { kind: 'split', dir: node.dir, ratio, a, b };
  const keyframes = splitKeyframes(node.keyframes);
  if (keyframes !== undefined) split.keyframes = keyframes;
  return split;
}

export function repair(scene: Scene, stored: unknown): State {
  const initial = (): State => structuredClone(scene.initial);
  if (!isObject(stored) || !isObject(stored.clock) || !isObject(stored.panels)) return initial();
  const channel = stored.clock.channel;
  if (typeof channel !== 'string' || !scene.clock.channels.includes(channel)) return initial();

  const panels = dict<ShownPanel>();
  for (const [pid, p] of Object.entries(stored.panels)) {
    if (!ID_PATTERN.test(pid) || !isObject(p) || typeof p.panel !== 'string' || !Object.hasOwn(scene.panels, p.panel)) continue;
    panels[pid] = { panel: p.panel, inputs: keepValues(scene, p.inputs, 'per_panel') };
    const camera = CAMERA_NAMES.find((name) => name === p.camera);
    if (camera !== undefined && offersCameraSwitch(scene.panels[p.panel]!)) panels[pid].camera = camera;
  }
  const layout = cleanLayout(stored.layout, (id) => Object.hasOwn(panels, id), new Set());
  if (layout === undefined || layout === null) return initial();
  const shown = new Set<string>();
  const walk = (n: Layout): void => (n.kind === 'panel' ? void shown.add(n.id) : (walk(n.a), walk(n.b)));
  walk(layout);
  for (const pid of Object.keys(panels)) if (!shown.has(pid)) delete panels[pid];
  if (Object.keys(panels).length === 0) return initial();

  const state: State = { inputs: keepValues(scene, stored.inputs, 'shared'), clock: { channel }, panels, layout };
  try {
    checkState(scene, state);
  } catch {
    return initial();
  }
  return state;
}
