import { fail } from '../errors.js';
import { CAMERA_NAMES, INDEX_CHANNEL, isParameterPanel, offersCameraSwitch } from '../scene.js';
import type {
  CameraName,
  LabelLayer,
  Layer,
  Layout,
  MemberRef,
  ShownPanel,
  Scene,
  Panel,
  SetQuery,
  State,
  StringValue,
  InputRef,
  Input,
  InputValue,
} from '../scene.js';
import { clockRevolutions } from './clock.js';
import type { Reference } from './layers.js';
import type { SetData } from './sets.js';

export interface PanelScope {
  scene: Scene;
  state: State;
  panel: ShownPanel;
}

export function inputDef(scene: Scene, id: string): Input | undefined {
  return scene.inputs !== undefined && Object.hasOwn(scene.inputs, id) ? scene.inputs[id] : undefined;
}

export function inputValue(scope: PanelScope, id: string): InputValue {
  const v = inputDef(scope.scene, id);
  if (v === undefined) fail('input', `input ${JSON.stringify(id)} is not declared`);
  const values = v.scope === 'per_panel' ? scope.panel.inputs : scope.state.inputs;
  const value = values !== undefined && Object.hasOwn(values, id) ? values[id] : undefined;
  return value === undefined ? v.default : value;
}

export function fits(v: Input, value: unknown): boolean {
  if (v.kind === 'parameter') return typeof value === 'number' && Number.isFinite(value);
  if (v.kind === 'number') return typeof value === 'number' && Number.isFinite(value) && value >= v.min && value <= v.max;
  if (v.kind === 'toggle') return typeof value === 'boolean';
  if (v.kind === 'points_2d') {
    if (!Array.isArray(value)) return false;
    const min = v.min_points ?? 0;
    const max = v.max_points ?? 6;
    if (value.length < min || value.length > max) return false;
    return value.every(
      (pt) =>
        Array.isArray(pt) && pt.length === 2 && typeof pt[0] === 'number' && Number.isFinite(pt[0]) && typeof pt[1] === 'number' && Number.isFinite(pt[1]),
    );
  }
  return typeof value === 'string' && v.values.includes(value);
}

export const cameraName = (camera: Panel['camera']): CameraName => (camera?.kind === '3d' ? '3d' : (camera?.plane ?? 'xy'));

export const shownCamera = (declared: Panel, shown: ShownPanel): CameraName => shown.camera ?? cameraName(declared.camera);

export function checkState(scene: Scene, state: State): void {
  if (!scene.clock.channels.includes(state.clock.channel))
    fail('clock', `the state's clock channel ${JSON.stringify(state.clock.channel)} is not one of the scene's clock channels`);
  const values = (vals: Record<string, unknown> | undefined, where: string) => {
    for (const [id, value] of Object.entries(vals ?? {})) {
      const v = inputDef(scene, id);
      if (v !== undefined && !fits(v, value)) fail('input', `${where}: ${v.kind} ${id} cannot have the value ${JSON.stringify(value)}`);
    }
  };
  values(state.inputs, 'the state');
  const ids = Object.keys(state.panels);
  if (ids.length === 0) fail('state', 'the state does not have a panel');
  for (const [pid, panel] of Object.entries(state.panels)) {
    if (!Object.hasOwn(scene.panels, panel!.panel)) fail('state', `shown panel ${pid} names ${JSON.stringify(panel!.panel)}, which is not a declared panel`);
    values(panel!.inputs, `panel ${pid}`);
    if (panel!.camera === undefined) continue;
    if (!CAMERA_NAMES.includes(panel!.camera)) fail('state', `the camera of shown panel ${pid} is ${JSON.stringify(panel!.camera)}, not 3d, xy, xz, or yz`);
    if (!offersCameraSwitch(scene.panels[panel!.panel]!))
      fail('state', `shown panel ${pid} has the camera ${panel!.camera}, but its declared panel ${panel!.panel} leaves the camera switch out`);
  }
  const shown = layoutIds(state.layout).sort();
  if (shown.length !== ids.length || shown.some((id, i) => id !== ids.slice().sort()[i])) {
    fail('state', `the layout shows the panels ${shown.join(', ')}, while the state has the panels ${ids.slice().sort().join(', ')}`);
  }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function checkInset(node: { at?: unknown; size?: unknown; portrait?: unknown; b?: unknown }): void {
  const own = (node.portrait ?? {}) as { at?: unknown; size?: unknown };
  if ((node.b as { kind?: unknown } | undefined)?.kind !== 'panel') fail('inset', `an inset contains ${JSON.stringify(node.b)}, not one panel`);
  for (const at of [node.at, own.at ?? node.at])
    if (!Array.isArray(at) || at.length !== 2 || !at.every((x) => finite(x) && x >= 0 && x <= 1))
      fail('inset', `an inset is placed at ${JSON.stringify(at)}, not at two fractions in [0, 1]`);
  for (const size of [node.size, own.size ?? node.size])
    if (!finite(size) || !(size > 0 && size <= 1)) fail('inset', `the size of an inset is ${JSON.stringify(size)}, not in (0, 1]`);
}

export function layoutIds(node: Layout, out: string[] = []): string[] {
  if (node.kind === 'panel') out.push(node.id);
  else (layoutIds(node.a, out), layoutIds(node.b, out));
  return out;
}

export function stringValue(scope: PanelScope, s: StringValue): InputValue {
  return typeof s === 'string' ? s : inputValue(scope, s.input);
}

export function querySets(scope: PanelScope, q: SetQuery): string[] {
  if ('set' in q) {
    if (!Object.hasOwn(scope.scene.trajectory_sets, q.set)) fail('set-query', `the set query names ${JSON.stringify(q.set)}, which is not a trajectory set`);
    return [q.set];
  }
  if (q.tags === null || typeof q.tags !== 'object') fail('set-query', `a tags query has tags ${JSON.stringify(q.tags)}, not an object`);
  const want = Object.entries(q.tags).map(([k, v]) => [k, stringValue(scope, v!)] as const);
  return Object.entries(scope.scene.trajectory_sets)
    .filter(([, set]) => want.every(([k, v]) => Object.hasOwn(set!.tags ?? {}, k) && set!.tags![k] === v))
    .map(([id]) => id);
}

export function oneSet(scope: PanelScope, q: SetQuery): string | null {
  const ids = querySets(scope, q);
  if (ids.length > 1) fail('set-query', `the set query ${JSON.stringify(q)} matches the ${ids.length} trajectory sets ${ids.join(', ')}, where one is needed`);
  return ids[0] ?? null;
}

export function parameterMember(scope: PanelScope, ref: InputRef, set: SetData): number {
  const def = inputDef(scope.scene, ref.input);
  if (def === undefined || def.kind !== 'parameter') fail('members', `input ${ref.input} is not of kind parameter`);
  const value = inputValue(scope, ref.input);
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('input', `input ${ref.input} has the value ${JSON.stringify(value)}, not a finite number`);
  const p = set.parameter(def.parameter, 'members');
  let best = 0;
  for (let i = 1; i < set.trajectories; i++) if (Math.abs(p[i]! - value) < Math.abs(p[best]! - value)) best = i;
  return best;
}

function literalIndex(k: number, set: SetData): number {
  if (!Number.isInteger(k) || k < 0) fail('members', `member index ${JSON.stringify(k)} is not a trajectory index`);
  if (k >= set.trajectories) fail('members', `member index ${k} is not below the trajectory count ${set.trajectories} of trajectory set ${set.id}`);
  return k;
}

export function sparse(trajectories: number, n: number): number[] {
  if (!Number.isInteger(n) || n < 1) fail('members', `evenly_spaced ${JSON.stringify(n)} is not an integer of at least one`);
  const step = n >= trajectories ? 1 : Math.floor(trajectories / n + 0.5);
  const out: number[] = [];
  for (let i = 0; i < trajectories; i += step) out.push(i);
  if (out[out.length - 1] !== trajectories - 1) out.push(trajectories - 1);
  return out;
}

export function members(scope: PanelScope, ref: MemberRef, set: SetData): number[] {
  if (ref === 'all') return Array.from({ length: set.trajectories }, (_, i) => i);
  if (ref === null || typeof ref !== 'object') fail('members', `a member reference is "all", {index}, {evenly_spaced}, or {input}, not ${JSON.stringify(ref)}`);
  if ('index' in ref) return [literalIndex(ref.index, set)];
  if ('evenly_spaced' in ref) return sparse(set.trajectories, ref.evenly_spaced);
  return [parameterMember(scope, ref, set)];
}

export function referenceMember(scope: PanelScope, ref: { index: number } | InputRef, set: SetData): number {
  if ((ref as unknown) === 'all') fail('members', 'the member of the reference trajectory is "all", but a reference resolves to one trajectory');
  if (ref === null || typeof ref !== 'object') fail('members', `the member of the reference trajectory is {index} or {input}, not ${JSON.stringify(ref)}`);
  if ('evenly_spaced' in (ref as object))
    fail('members', 'the member of the reference trajectory is evenly_spaced, but a reference resolves to one trajectory');
  return 'index' in ref ? literalIndex(ref.index, set) : parameterMember(scope, ref, set);
}

export function panelReference(scope: PanelScope, panel: Panel, sets: { get(id: string): SetData }): Reference {
  const id = oneSet(scope, panel.reference.sets);
  if (id === null) return null;
  const set = sets.get(id);
  const trajectory = referenceMember(scope, panel.reference.member, set);
  const { clock } = scope.scene;
  const missing = clock.channels.filter((c) => c !== INDEX_CHANNEL && !set.hasChannel(c));
  if (missing.length > 0) fail('clock-channel-carried', `the reference trajectory's trajectory set ${set.id} lacks clock channels ${missing.join(', ')}`);
  if (clockRevolutions(clock) > 1 && !set.periodic)
    fail('revolutions', `the reference trajectory's trajectory set ${set.id} is not periodic, and the clock has ${clockRevolutions(clock)} revolutions`);
  return { set, trajectory };
}

export function labelSet(scope: PanelScope, layer: LabelLayer): string | null {
  const at = layer.at as { sets?: unknown };
  return at !== null && typeof at === 'object' && 'sets' in at ? oneSet(scope, at.sets as never) : null;
}

export function insetBoxTarget(scope: PanelScope, panelId: string): { shown: string; frame: string } | null {
  const { scene, state } = scope;
  const shown = layoutIds(state.layout).find((pid) => state.panels[pid]?.panel === panelId);
  if (shown === undefined) return null;
  const declared = scene.panels[panelId]!;
  if (isParameterPanel(declared)) fail('inset-box', `an inset_box layer names panel ${panelId}, which is a parameter panel`);
  return { shown, frame: displayFrame({ scene, state, panel: state.panels[shown]! }, declared) };
}

export function displayFrame(scope: PanelScope, panel: Panel): string {
  const id = typeof panel.frame === 'string' ? panel.frame : inputValue(scope, panel.frame.input);
  if (typeof id !== 'string' || !Object.hasOwn(scope.scene.frames, id)) fail('panel', `the panel displays ${JSON.stringify(id)}, which is not a frame`);
  return id;
}

export function layerVisible(scope: PanelScope, layer: Layer): boolean {
  if (layer.visible === undefined) return true;
  const def = inputDef(scope.scene, layer.visible.input);
  if (def === undefined || def.kind !== 'toggle') fail('visible', `a layer's visible names ${layer.visible.input}, which is not a toggle`);
  const v = inputValue(scope, layer.visible.input);
  if (typeof v !== 'boolean') fail('visible', `toggle ${layer.visible.input} has the value ${JSON.stringify(v)}, not a boolean`);
  return v;
}
