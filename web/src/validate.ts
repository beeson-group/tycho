import type { DataStore } from './container.js';
import { epochMilliseconds } from './calendar.js';
import { fail } from './errors.js';
import { clockRevolutions } from './evaluate/clock.js';
import { ZETA_MAX_TERMS } from './evaluate/complex.js';
import { Frames, type Requirements } from './evaluate/frames.js';
import { arrowParts, checkInsetBoxPanel, hasHead, starRows } from './evaluate/layers.js';
import { layerInput, parameterAxis, plotted } from './evaluate/parameters.js';
import {
  checkInset,
  checkState,
  displayFrame,
  layerVisible,
  layoutIds,
  oneSet,
  insetBoxTarget,
  querySets,
  inputDef,
  type PanelScope,
} from './evaluate/resolve.js';
import { SetCache } from './evaluate/sets.js';
import { CAMERA_KEYS, LAYER_KEYS, PART_KEYS } from './scene.gen.js';
import {
  checkCameraKeyframes,
  checkCameraKeyframes3d,
  checkKeyframes,
  checkKeyframed,
  isOpacity,
  isPositive,
  isShare,
  loopSeconds,
} from './evaluate/timeline.js';
import {
  ID_PATTERN,
  INDEX_CHANNEL,
  INDEX_PARAMETER,
  SCENE_MAJOR,
  SCENE_MINOR,
  SUPPORTED_FEATURES,
  isParameterPanel,
  type Body,
  type Camera,
  type ConstantScalar,
  type Layout,
  type MemberRef,
  type Scalar,
  type Scene,
  type SetQuery,
  type State,
  type Trail,
  type TrajectoriesLayer,
  type ArrowLayer,
  type InsetBoxLayer,
  type LabelLayer,
  type PointsLayer,
  type MorphCoord,
  type MorphLayer,
  type SurfaceLayer,
  type LayerClock,
  type Marker,
  type ColorSpec,
  type ParameterPanel,
  type Control,
  type TrajectorySet,
  type TextPart,
  type Box,
  type View,
  type InnerView,
} from './scene.js';

const SHAPES = ['disc', 'ring', 'square', 'diamond', 'triangle', 'star', 'cross', 'plus', 'soft'];
const CONTROL_KINDS = ['slider', 'tabs', 'toggle', 'points_2d', 'action', 'views', 'playback'];
const COLORMAPS = ['viridis', 'plasma', 'magma', 'cividis', 'blues', 'reds'];

const isColormap = (c: unknown): boolean =>
  typeof c === 'string' ? COLORMAPS.includes(c) : Array.isArray(c) && c.length >= 2 && c.every((x) => typeof x === 'string' && COLOR.test(x));
const NOT_A_COLORMAP = `not one of ${COLORMAPS.join(', ')} or a list of at least two #rrggbb colors`;

const checkId = (id: string, what: string): void => {
  if (!ID_PATTERN.test(id)) fail('identifier', `${what} ${JSON.stringify(id)} does not match [A-Za-z0-9_.-]+`);
};

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const COLOR = /^#[0-9a-fA-F]{6}$/;

function unknownKeys(value: unknown, known: readonly string[], where: string, warnings: string[]): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  for (const k of Object.keys(value)) if (!known.includes(k)) warnings.push(`${where} has a key ${JSON.stringify(k)} that this reader does not know`);
}

function checkVersion(scene: Scene): void {
  if (scene.format !== 'tycho-scene') fail('scene', `the format is ${JSON.stringify(scene.format)}, not "tycho-scene"`);
  const problems: string[] = [];
  const m = /^([0-9]+)\.([0-9]+)$/.exec(String(scene.version));
  if (m === null) problems.push(`version ${JSON.stringify(scene.version)} is not "major.minor"`);
  else if (Number(m[1]) !== SCENE_MAJOR) problems.push(`major version ${m[1]} is unknown to this reader, which reads ${SCENE_MAJOR}.x`);
  else if (SCENE_MAJOR === 0 && Number(m[2]) > SCENE_MINOR)
    problems.push(`version ${m[1]}.${m[2]} is newer than this reader's ${SCENE_MAJOR}.${SCENE_MINOR}, and the format is unstable until 1.0`);
  const missing = (scene.requires ?? []).filter((f) => !SUPPORTED_FEATURES.has(f));
  if (missing.length > 0) problems.push(`the required features ${missing.join(', ')} are not implemented`);
  if (problems.length > 0) fail('version', problems.join(', and '));
}

function checkInputRef(scene: Scene, id: string, kind: string | null, rule: string): void {
  const v = inputDef(scene, id);
  if (v === undefined) fail(rule, `input ${JSON.stringify(id)} is not declared`);
  if (kind !== null && v.kind !== kind) fail(rule, `input ${id} is a ${v.kind}, not a ${kind}`);
}

function checkScalar(s: Scalar | ConstantScalar | undefined, what: string, constant: boolean): void {
  if (s === undefined) return;
  if (typeof s === 'number') {
    if (!Number.isFinite(s)) fail('finite-number', `${what} is ${String(s)}, not finite`);
    return;
  }
  if ('attr' in s) {
    if (!finite(s.factor ?? 1) || !finite(s.offset ?? 0)) fail('finite-number', `${what} has a factor or offset that is not finite`);
    return;
  }
  if (constant) fail('origin', `${what} takes a number or an attribute, not a channel`);
  if (s.channel === INDEX_CHANNEL) fail('context-number', `${what} reads channel ${INDEX_CHANNEL}, which is not allowed in a frame edge`);
}

function checkQuery(scene: Scene, q: SetQuery): void {
  if ('set' in q) {
    if (!Object.hasOwn(scene.trajectory_sets, q.set)) fail('set-query', `the set query names ${JSON.stringify(q.set)}, which is not a trajectory set`);
  } else {
    for (const v of Object.values(q.tags)) if (typeof v === 'object' && v !== null) checkInputRef(scene, v.input, 'choice', 'set-query');
  }
}

const unit = (x: unknown): boolean => typeof x === 'number' && x >= 0 && x <= 1;

function checkViews(scene: Scene, c: Extract<Control, { kind: 'views' }>): void {
  if (typeof c.label !== 'string') fail('views-control', `a views control has the label ${JSON.stringify(c.label)}, not a text`);
  if (!Array.isArray(c.views) || c.views.length < 2)
    fail('views-control', `a views control has ${JSON.stringify(c.views)} as views, not a list of two or more`);
  const seen = new Set<string>();
  const toggles = c.views[0].toggle !== undefined;
  const check = (v: View | InnerView): void => {
    const panel = typeof v?.panel === 'string' && Object.hasOwn(scene.panels, v.panel) ? scene.panels[v.panel]! : undefined;
    if (panel === undefined) fail('views-control', `a view shows panel ${JSON.stringify(v?.panel)}, which is not declared`);
    if (isParameterPanel(panel) || panel.camera?.kind !== '3d') fail('views-control', `a view shows panel ${v.panel}, which does not have a 3d camera`);
    if (seen.has(v.panel)) fail('views-control', `two views show panel ${v.panel}`);
    seen.add(v.panel);
    const bodies = scene.bodies ?? {};
    const body = typeof v.body === 'string' && Object.hasOwn(bodies, v.body) ? bodies[v.body]! : undefined;
    if (body === undefined) fail('views-control', `the view of panel ${v.panel} is displayed as body ${JSON.stringify(v.body)}, which is not declared`);
    if ((v.toggle !== undefined) !== toggles)
      fail('views-control', `the view of panel ${v.panel} ${toggles ? 'does not name' : 'names'} a toggle, unlike the first view`);
    if (v.toggle === undefined) return;
    const input = inputDef(scene, v.toggle);
    if (input?.kind !== 'toggle')
      fail('views-control', `the view of panel ${v.panel} names ${JSON.stringify(v.toggle)} as its toggle, which is not a declared toggle`);
    if (input.scope === 'per_panel') fail('views-control', `the view of panel ${v.panel} names toggle ${v.toggle}, whose scope is per_panel, not shared`);
  };
  for (const v of c.views) {
    check(v);
    for (const key of ['listed', 'note']) if (key in v) fail('views-control', `the view of panel ${v.panel} has the key ${key}, which only an inner view has`);
    if (v.views === undefined) continue;
    if (!Array.isArray(v.views) || v.views.length < 1)
      fail('views-control', `the view of panel ${v.panel} has ${JSON.stringify(v.views)} as inner views, not a list of one or more`);
    for (const inner of v.views) {
      if (typeof inner === 'object' && inner !== null && 'views' in inner)
        fail('views-control', `the inner view of panel ${JSON.stringify(inner.panel)} has inner views of its own`);
      check(inner);
      const of = `the inner view of panel ${inner.panel}`;
      if ('list_toggle' in inner) fail('views-control', `${of} has the key list_toggle, which only a view has`);
      if (inner.listed !== undefined && typeof inner.listed !== 'boolean')
        fail('views-control', `${of} has ${JSON.stringify(inner.listed)} as listed, not true or false`);
      if (inner.note === undefined) continue;
      if (inner.listed !== true) fail('views-control', `${of} has a note and is not listed`);
      if (typeof inner.note !== 'string') fail('views-control', `${of} has the note ${JSON.stringify(inner.note)}, not a text`);
    }
  }
  const named = new Set(c.views.flatMap((v) => [v, ...(v.views ?? [])]).flatMap((v) => (v.toggle === undefined ? [] : [v.toggle])));
  for (const v of c.views) {
    if (v.list_toggle === undefined) continue;
    const of = `the list_toggle of the view of panel ${v.panel}`;
    if (typeof v.list_toggle?.label !== 'string') fail('views-control', `${of} is ${JSON.stringify(v.list_toggle)}, not an input and a label`);
    const id = v.list_toggle.input;
    const input = inputDef(scene, id);
    if (input?.kind !== 'toggle') fail('views-control', `${of} names ${JSON.stringify(id)}, which is not a declared toggle`);
    if (input.scope === 'per_panel') fail('views-control', `${of} names toggle ${id}, whose scope is per_panel, not shared`);
    if (named.has(id)) fail('views-control', `${of} names ${id}, which a view of the control names as its toggle`);
  }
  for (const v of c.views.flatMap((v) => [v, ...(v.views ?? [])])) {
    if (v.off === undefined) continue;
    if (!toggles) fail('views-control', `the view of panel ${v.panel} names off in a control without toggles`);
    if (!Array.isArray(v.off)) fail('views-control', `the view of panel ${v.panel} has ${JSON.stringify(v.off)} as off, not a list of toggles`);
    const once = new Set<string>();
    for (const id of v.off) {
      if (!named.has(id))
        fail('views-control', `the off of the view of panel ${v.panel} names ${JSON.stringify(id)}, which no view of the control names as its toggle`);
      if (once.has(id)) fail('views-control', `the off of the view of panel ${v.panel} names toggle ${id} twice`);
      once.add(id);
    }
  }
}

function checkWide(scene: Scene, id: string, camera: Extract<Camera, { kind: '3d' }>): void {
  const wide = camera.wide as { input?: unknown; width?: unknown } | null;
  if (typeof wide !== 'object' || wide === null || typeof wide.input !== 'string')
    fail('camera-wide', `the camera of panel ${id} has the wide ${JSON.stringify(wide)}, not an input and a width`);
  const input = inputDef(scene, wide.input);
  if (input?.kind !== 'toggle') fail('camera-wide', `the camera of panel ${id} names ${JSON.stringify(wide.input)}, which is not a declared toggle`);
  if (input.scope === 'per_panel') fail('camera-wide', `the camera of panel ${id} names toggle ${wide.input}, whose scope is per_panel, not shared`);
  if (!finite(wide.width) || wide.width <= 0)
    fail('camera-wide', `the camera of panel ${id} has the wide width ${JSON.stringify(wide.width)}, not a positive number`);
  if (camera.keyframes === undefined) fail('camera-wide', `the camera of panel ${id} has a wide without keyframes`);
}

function checkBodyRadius(id: string, b: Body): void {
  if (b.radius === undefined) {
    for (const key of ['texture', 'rings', 'portrait'] as const) if (b[key] !== undefined) fail('body-radius', `body ${id} has a ${key} but not a radius`);
    return;
  }
  if (!isPositive(b.radius)) fail('body-radius', `body ${id} has radius ${JSON.stringify(b.radius)}, which is not a positive number`);
  const r = b.rings;
  if (r !== undefined && !(isPositive(r.inner) && isPositive(r.outer) && r.inner < r.outer))
    fail('body-radius', `the rings of body ${id} go from ${JSON.stringify(r.inner)} to ${JSON.stringify(r.outer)}, not from a positive inner radius out`);
  for (const key of ['longitude', 'latitude'] as const) {
    const v = b.portrait?.[key];
    if (v !== undefined && !Number.isFinite(v)) fail('body-radius', `the portrait of body ${id} has ${key} ${JSON.stringify(v)}, which is not a number`);
  }
}

function checkTrail(id: string, trail: Trail): void {
  if (!(trail.fraction > 0 && trail.fraction <= 1)) fail('panel', `panel ${id}: a trail fraction is ${trail.fraction}, not in (0, 1]`);
  if (trail.taper !== undefined && !(unit(trail.taper.width ?? 0) && unit(trail.taper.opacity ?? 0)))
    fail('panel', `panel ${id}: a trail taper is not in [0, 1]`);
}

function checkMarker(id: string, m: Marker & { glow?: unknown }, rule: string): void {
  if (m.shape !== undefined && !SHAPES.includes(m.shape))
    fail(rule, `panel ${id}: a marker's shape is ${JSON.stringify(m.shape)}, not one of ${SHAPES.join(', ')}`);
  for (const key of ['color', 'edge'] as const)
    if (m[key] !== undefined && !COLOR.test(m[key])) fail(rule, `panel ${id}: a marker's ${key} is ${JSON.stringify(m[key])}, not a #rrggbb color`);
  checkKeyframed(m.size, `panel ${id}: a marker's size`, isPositive, rule);
  checkKeyframed(m.opacity, `panel ${id}: a marker's opacity`, isOpacity, rule);
  checkKeyframed(m.edge_width, `panel ${id}: a marker's edge_width`, (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, rule);
}

function checkLayerClock(scene: Scene, id: string, c: LayerClock | undefined): void {
  if (c === undefined) return;
  if (c === null || typeof c !== 'object' || typeof c.channel !== 'string')
    fail('layer-clock', `panel ${id}: a layer's clock is ${JSON.stringify(c)}, not {channel, range} or {channel, keyframes}`);
  if (c.since !== undefined && c.frame === undefined)
    fail('layer-clock', `panel ${id}: a layer's clock on ${c.channel} has since but does not read a pair frame`);
  if (c.frame !== undefined) {
    if (c.range !== undefined || c.keyframes !== undefined)
      fail('layer-clock', `panel ${id}: a layer's clock on ${c.channel} reads pair frame ${c.frame} and also has a range or keyframes`);
    const pair = Object.hasOwn(scene.frames, c.frame) ? scene.frames[c.frame]!.pair : undefined;
    if (pair === undefined)
      fail('layer-clock', `panel ${id}: a layer's clock on ${c.channel} reads frame ${JSON.stringify(c.frame)}, which is not a pair frame`);
    if (pair.at !== undefined) fail('layer-clock', `panel ${id}: a layer's clock on ${c.channel} reads pair frame ${c.frame}, which is frozen`);
    if (c.since !== undefined && !finite(c.since))
      fail('pair-angle', `panel ${id}: a layer's clock on ${c.channel} has since ${JSON.stringify(c.since)}, not a finite number`);
    return;
  }
  if ((c.range === undefined) === (c.keyframes === undefined))
    fail(
      'layer-clock',
      `panel ${id}: a layer's clock on ${c.channel} has ${c.range === undefined ? 'neither a range nor keyframes' : 'both a range and keyframes'}`,
    );
  if (c.range !== undefined && !(Array.isArray(c.range) && c.range.length === 2 && c.range.every(finite)))
    fail('layer-clock', `panel ${id}: a layer's clock on ${c.channel} has range ${JSON.stringify(c.range)}, not two finite numbers`);
  if (c.keyframes !== undefined) checkKeyframes(c.keyframes, `panel ${id}: the clock of a layer on ${c.channel}`);
}

function checkParts(scene: Scene, parts: unknown, what: string): void {
  if (typeof parts === 'string') return;
  if (!Array.isArray(parts)) fail('control', `${what} has text ${JSON.stringify(parts)}, not a string or a list of parts`);
  for (const p of parts as TextPart[]) {
    if (typeof p === 'string') continue;
    if (p === null || typeof p !== 'object') fail('control', `${what} has a part ${JSON.stringify(p)}`);
    if ('input' in p) checkInputRef(scene, p.input, null, 'control');
    if ('roc_status' in p) {
      const rs = p.roc_status;
      if (rs === null || typeof rs !== 'object') fail('control', `${what} has invalid roc_status ${JSON.stringify(rs)}`);
      checkInputRef(scene, rs.poles.input, 'points_2d', 'control');
      if (rs.period !== undefined && typeof rs.period !== 'number') checkInputRef(scene, rs.period.input, 'number', 'control');
      else if (typeof rs.period === 'number' && (!Number.isFinite(rs.period) || rs.period <= 0))
        fail('control', `${what} has nonpositive roc_status period ${rs.period}`);
      continue;
    }
    if ('channel' in p && p.channel === INDEX_CHANNEL) fail('control', `${what} has a channel part naming ${INDEX_CHANNEL}, which is not allowed in a readout`);
    if ('timed_text' in p) {
      if (!Array.isArray(p.timed_text)) fail('timeline-parts', `${what} has timed_text ${JSON.stringify(p.timed_text)}, not a list of [t, text] pairs`);
      let last = -Infinity;
      for (const st of p.timed_text) {
        if (!Array.isArray(st) || st.length !== 2 || !finite(st[0]) || typeof st[1] !== 'string')
          fail('timeline-parts', `${what} has a timed text ${JSON.stringify(st)}, not [t, text]`);
        if ((st[0] as number) < last) fail('timeline-parts', `${what} has timed text whose times decrease`);
        last = st[0] as number;
      }
      continue;
    }
    if ('keyframes' in p) checkKeyframes(p.keyframes, what);
    if ('clock' in p && !['frame_index', 'frame_count', 'value', 'time'].includes(p.clock))
      fail('control', `${what} has a clock part ${JSON.stringify(p.clock)}`);
    const f = p as { factor?: unknown; offset?: unknown; digits?: unknown; decimals?: unknown };
    if (!finite(f.factor ?? 1) || !finite(f.offset ?? 0)) fail('finite-number', `${what} has a part whose factor or offset is not finite`);
    if (f.digits !== undefined && !(Number.isInteger(f.digits) && (f.digits as number) >= 1 && (f.digits as number) <= 17))
      fail('control', `${what} has digits ${String(f.digits)}, not in 1 to 17`);
    if (f.decimals !== undefined && !(Number.isInteger(f.decimals) && (f.decimals as number) >= 0 && (f.decimals as number) <= 17))
      fail('timeline-parts', `${what} has decimals ${String(f.decimals)}, not in 0 to 17`);
    if (f.digits !== undefined && f.decimals !== undefined) fail('timeline-parts', `${what} has a part with both digits and decimals`);
    const width = (p as { width?: unknown }).width;
    if (width !== undefined && !(Number.isInteger(width) && (width as number) >= 0 && (width as number) <= 40))
      fail('timeline-parts', `${what} has width ${String(width)}, not in 0 to 40`);
    if ('date' in p && p.date !== undefined) checkDate(scene, p, what);
  }
}

function checkDate(scene: Scene, p: Exclude<TextPart, string>, what: string): void {
  const date = (p as { date: unknown }).date as { epoch?: unknown; to?: unknown } | null;
  if (date === null || typeof date !== 'object' || Array.isArray(date)) fail('date', `${what} has a date ${JSON.stringify(date)}, not an object`);
  const extra = Object.keys(date).filter((k) => k !== 'epoch' && k !== 'to');
  if (extra.length > 0) fail('date', `${what} has a date with unknown keys ${extra.join(', ')}`);
  if (typeof date.epoch !== 'string' || epochMilliseconds(date.epoch) === null)
    fail('date', `${what} has the epoch ${JSON.stringify(date.epoch)}, not a date and time of the years 0001 to 9999`);
  if (date.to !== undefined && date.to !== 'day' && date.to !== 'minute') fail('date', `${what} has a date to ${JSON.stringify(date.to)}, not day or minute`);
  const clash = ['digits', 'decimals', 'grouping', 'width'].filter((k) => k in p);
  if (clash.length > 0) fail('date', `${what} has a part with a date and ${clash.join(', ')}, which the date replaces`);
  const input = 'input' in p ? p.input : null;
  const kind = input === null ? undefined : inputDef(scene, input)?.kind;
  if (kind !== undefined && kind !== 'number' && kind !== 'parameter') fail('date', `${what} has a date on input ${input}, whose value is not a number`);
}

function isStaticText(t: unknown): boolean {
  const part = (x: unknown) =>
    typeof x === 'string' ||
    (x !== null &&
      typeof x === 'object' &&
      Object.keys(x).length === 1 &&
      (typeof (x as { sub?: unknown }).sub === 'string' || typeof (x as { sup?: unknown }).sup === 'string'));
  return typeof t === 'string' || (Array.isArray(t) && t.every(part));
}

function checkTextStyle(
  id: string,
  t: { align?: unknown; baseline?: unknown; size?: unknown; color?: unknown; weight?: unknown; linespacing?: unknown; box?: Box; opacity?: unknown },
): void {
  if (t.align !== undefined && !['start', 'center', 'end'].includes(t.align as string)) fail('label', `${id}: an align is ${JSON.stringify(t.align)}`);
  if (t.baseline !== undefined && !['top', 'middle', 'bottom', 'alphabetic'].includes(t.baseline as string))
    fail('label', `${id}: a baseline is ${JSON.stringify(t.baseline)}`);
  if (t.size !== undefined && !isPositive(t.size)) fail('label', `${id}: a text size is ${JSON.stringify(t.size)}, not positive`);
  if (t.color !== undefined && !COLOR.test(t.color as string)) fail('label', `${id}: a text color is ${JSON.stringify(t.color)}, not #rrggbb`);
  if (t.weight !== undefined && !['light', 'normal', 'bold'].includes(t.weight as string))
    fail('label', `${id}: a weight is ${JSON.stringify(t.weight)}, not light, normal, or bold`);
  if (t.linespacing !== undefined && !isPositive(t.linespacing)) fail('label', `${id}: a linespacing is ${JSON.stringify(t.linespacing)}, not positive`);
  checkKeyframed(t.opacity, `${id}: an opacity`, isOpacity, 'label');
  const b = t.box;
  if (b !== undefined) {
    for (const key of ['fill', 'edge'] as const) if (b[key] !== undefined && !COLOR.test(b[key])) fail('label', `${id}: a box ${key} is not #rrggbb`);
    if (b.opacity !== undefined && !unit(b.opacity)) fail('label', `${id}: a box opacity is not in [0, 1]`);
  }
}

function checkLabelLayer(scene: Scene, id: string, layer: LabelLayer): void {
  checkParts(scene, layer.text, `panel ${id}: a label`);
  checkTextStyle(`panel ${id}`, layer);
  checkLayerClock(scene, id, layer.clock);
  const at = layer.at as Record<string, unknown>;
  if (at === null || typeof at !== 'object') fail('label', `panel ${id}: a label's anchor is ${JSON.stringify(at)}`);
  if (layer.max_width !== undefined && (!isPositive(layer.max_width) || 'screen' in at))
    fail('label', `panel ${id}: a label's max_width is ${JSON.stringify(layer.max_width)}, not positive, or its anchor is a place on the screen`);
  if ('point' in at) {
    const pt = at.point as unknown;
    if (!Array.isArray(pt) || pt.length !== 3 || !pt.every(finite))
      fail('label', `panel ${id}: a label's point is ${JSON.stringify(pt)}, not three finite numbers`);
    if (at.frame !== undefined && !Object.hasOwn(scene.frames, at.frame as string))
      fail('label', `panel ${id}: a label's point is in frame ${JSON.stringify(at.frame)}, which is not declared`);
  } else if ('sets' in at) {
    checkQuery(scene, at.sets as SetQuery);
    if (!Number.isInteger(at.member) || (at.member as number) < 0)
      fail('label', `panel ${id}: a label's member is ${JSON.stringify(at.member)}, not a trajectory index`);
  } else if ('screen' in at) {
    const sc = at.screen as unknown;
    if (!Array.isArray(sc) || sc.length !== 2 || !sc.every(finite))
      fail('label', `panel ${id}: a label's screen place is ${JSON.stringify(sc)}, not two fractions`);
  } else fail('label', `panel ${id}: a label's anchor is ${JSON.stringify(at)}, not a point, a member, or a place on the screen`);
  const off = layer.offset as unknown;
  if (off !== undefined && !(Array.isArray(off) && off.length === 2)) fail('label', `panel ${id}: a label's offset is ${JSON.stringify(off)}, not two lengths`);
  for (const d of layer.offset ?? []) checkKeyframed(d, `panel ${id}: a length of a label's offset`, finite, 'label');
  const lead = layer.leader;
  if (lead !== undefined && typeof lead === 'object' && lead.color !== undefined && !COLOR.test(lead.color))
    fail('label', `panel ${id}: a leader's color is not #rrggbb`);
}

function checkPointsLayer(scene: Scene, id: string, layer: PointsLayer): void {
  checkMembers(scene, id, layer);
  const reveal = layer.reveal ?? 'none';
  if (reveal !== 'none' && reveal !== 'grow') fail('points', `panel ${id}: a points layer's reveal is ${JSON.stringify(reveal)}, not none or grow`);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `panel ${id}: a points layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (layer.marker !== undefined) {
    const { color, ...rest } = layer.marker;
    checkMarker(id, typeof color === 'object' ? rest : { ...rest, color }, 'points');
    checkColor(scene, id, color);
  }
  checkKeyframed(layer.opacity, `panel ${id}: a points layer's opacity`, isOpacity);
  checkLayerClock(scene, id, layer.clock);
}

function checkMembers(scene: Scene, id: string, layer: TrajectoriesLayer | ArrowLayer | PointsLayer): void {
  checkQuery(scene, layer.sets);
  if (typeof layer.members === 'object' && 'input' in layer.members) checkInputRef(scene, layer.members.input, 'parameter', 'members');
  const m = layer.members;
  if (typeof m === 'object' && 'evenly_spaced' in m && !(Number.isInteger(m.evenly_spaced) && m.evenly_spaced >= 1)) {
    fail('members', `panel ${id}: evenly_spaced ${JSON.stringify(m.evenly_spaced)} is not an integer of at least one`);
  }
}

function checkArrowLayer(scene: Scene, id: string, layer: ArrowLayer): void {
  checkMembers(scene, id, layer);
  arrowParts(layer);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `panel ${id}: an arrow layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (layer.color !== undefined && !COLOR.test(layer.color))
    fail('arrow', `panel ${id}: an arrow layer's color is ${JSON.stringify(layer.color)}, not a #rrggbb color`);
  if (layer.head?.size !== undefined && !(layer.head.size > 0)) fail('arrow', `panel ${id}: an arrowhead size is ${layer.head.size}, not positive`);
  checkKeyframed(layer.opacity, `panel ${id}: an arrow layer's opacity`, isOpacity);
  if (layer.width !== undefined && !(layer.width > 0)) fail('panel', `panel ${id}: an arrow layer's width is ${layer.width}, not positive`);
  checkLayerClock(scene, id, layer.clock);
}

function checkInsetBoxLayer(scene: Scene, id: string, layer: InsetBoxLayer): void {
  checkInsetBoxPanel(scene, id, layer);
  if (layer.color !== undefined && !COLOR.test(layer.color))
    fail('inset-box', `panel ${id}: an inset_box layer's color is ${JSON.stringify(layer.color)}, not a #rrggbb color`);
  checkKeyframed(layer.opacity, `panel ${id}: an inset_box layer's opacity`, isOpacity);
  if (layer.width !== undefined && !(layer.width > 0)) fail('panel', `panel ${id}: an inset_box layer's width is ${layer.width}, not positive`);
  const dash = layer.dash as unknown;
  if (dash !== undefined && !(Array.isArray(dash) && dash.length === 2 && dash.every((d) => finite(d) && d > 0)))
    fail('inset-box', `panel ${id}: an inset_box layer's dash is ${JSON.stringify(dash)}, not two positive lengths`);
  if (layer.min_size !== undefined && !(finite(layer.min_size) && layer.min_size >= 0))
    fail('inset-box', `panel ${id}: an inset_box layer's min_size is ${layer.min_size}, not a nonnegative length`);
}

function checkTrajectoryLayer(scene: Scene, id: string, layer: TrajectoriesLayer): void {
  checkMembers(scene, id, layer);
  if (layer.fit !== undefined && typeof layer.fit !== 'boolean')
    fail('panel', `panel ${id}: a trajectories layer's fit is ${JSON.stringify(layer.fit)}, not a boolean`);
  const hl = layer.highlight;
  if (hl !== undefined) {
    checkInputRef(scene, hl.input, 'parameter', 'panel');
    if (hl.width !== undefined && !(hl.width > 0)) fail('panel', `panel ${id}: a highlight width is ${hl.width}, not positive`);
    if (hl.opacity !== undefined && !unit(hl.opacity)) fail('panel', `panel ${id}: a highlight opacity is ${hl.opacity}, not in [0, 1]`);
    if (hl.kernel !== undefined) {
      if (!(hl.kernel.width > 0 && hl.kernel.width <= 1)) fail('panel', `panel ${id}: a highlight kernel's width is ${hl.kernel.width}, not in (0, 1]`);
      if (!unit(hl.kernel.opacity)) fail('panel', `panel ${id}: a highlight kernel's opacity is ${hl.kernel.opacity}, not in [0, 1]`);
    }
  }
  const reveal = layer.reveal ?? 'none';
  if (!['none', 'grow', 'trail'].includes(reveal))
    fail('panel', `panel ${id}: a trajectories layer's reveal is ${JSON.stringify(reveal)}, not none, grow, or trail`);
  if (reveal === 'trail' && layer.trail === undefined) fail('panel', `panel ${id}: a trajectories layer has reveal "trail" but lacks a trail`);
  if (layer.trail !== undefined) checkTrail(id, layer.trail);
  if (layer.head !== undefined && typeof layer.head !== 'boolean') {
    if (typeof layer.head !== 'object' || layer.head === null)
      fail('head', `panel ${id}: a trajectories layer's head is ${JSON.stringify(layer.head)}, not a boolean or an object`);
    if (layer.head.color !== undefined && !COLOR.test(layer.head.color))
      fail('head', `panel ${id}: a head color is ${JSON.stringify(layer.head.color)}, not a #rrggbb color`);
    checkMarker(id, layer.head, 'head');
    if (layer.head.max_size !== undefined && !isPositive(layer.head.max_size))
      fail('head', `panel ${id}: a head's max_size is ${JSON.stringify(layer.head.max_size)}, not positive`);
    const glow = layer.head.glow;
    if (glow !== undefined) {
      if (typeof glow.channel !== 'string' || glow.channel === INDEX_CHANNEL)
        fail('timeline', `panel ${id}: a glow names channel ${JSON.stringify(glow.channel)}`);
      if (glow.color !== undefined && !COLOR.test(glow.color)) fail('timeline', `panel ${id}: a glow's color is not #rrggbb`);
      if (glow.size !== undefined && !isPositive(glow.size)) fail('timeline', `panel ${id}: a glow's size is not positive`);
      if (glow.opacity !== undefined && !unit(glow.opacity)) fail('timeline', `panel ${id}: a glow's opacity is not in [0, 1]`);
    }
  }
  if (layer.line !== undefined && typeof layer.line !== 'boolean')
    fail('panel', `panel ${id}: a trajectories layer's line is ${JSON.stringify(layer.line)}, not a boolean`);
  if (layer.group_opacity !== undefined && typeof layer.group_opacity !== 'boolean')
    fail('panel', `panel ${id}: a trajectories layer's group_opacity is ${JSON.stringify(layer.group_opacity)}, not a boolean`);
  const dash = layer.dash as unknown;
  if (dash !== undefined && !(Array.isArray(dash) && dash.length === 2 && dash.every((d) => finite(d) && d > 0)))
    fail('timeline', `panel ${id}: a trajectories layer's dash is ${JSON.stringify(dash)}, not two positive lengths`);
  if (layer.fill !== undefined) {
    if (layer.fill.base !== undefined && !finite(layer.fill.base)) fail('finite-number', `panel ${id}: a fill's base is not finite`);
    if (layer.fill.color !== undefined && !COLOR.test(layer.fill.color)) fail('panel', `panel ${id}: a fill's color is not #rrggbb`);
    if (layer.fill.opacity !== undefined && !unit(layer.fill.opacity)) fail('panel', `panel ${id}: a fill's opacity is not in [0, 1]`);
  }
  if (layer.sheet !== undefined) {
    if (layer.sheet === null || typeof layer.sheet !== 'object') fail('sheet', `panel ${id}: a sheet is ${JSON.stringify(layer.sheet)}, not an object`);
    const { opacity, rim, shade } = layer.sheet;
    checkKeyframed(opacity, `panel ${id}: a sheet's opacity`, isOpacity, 'sheet');
    checkKeyframed(rim, `panel ${id}: the opacity of the rim of a sheet`, isOpacity, 'sheet');
    if (shade !== undefined && (typeof shade !== 'string' || shade === INDEX_CHANNEL))
      fail('sheet', `panel ${id}: a sheet names channel ${JSON.stringify(shade)}`);
  }
  checkLayerClock(scene, id, layer.clock);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `panel ${id}: a trajectories layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (layer.read_from !== undefined && layer.read_from !== 'own' && layer.read_from !== 'reference')
    fail('read-from', `panel ${id}: a trajectories layer's read_from is ${JSON.stringify(layer.read_from)}, not own or reference`);
  checkKeyframed(layer.opacity, `panel ${id}: a trajectories layer's opacity`, isOpacity);
  if (layer.width !== undefined && !(layer.width > 0)) fail('panel', `panel ${id}: a trajectories layer's width is ${layer.width}, not positive`);
  checkColor(scene, id, layer.color);
}

function morphCoord(c: MorphCoord, id: string, nyquist: boolean): void {
  if (typeof c === 'number') {
    if (!Number.isFinite(c)) fail('morph', `panel ${id}: a morph coordinate is ${String(c)}, not finite`);
    return;
  }
  if (!nyquist) fail('morph', `panel ${id}: a Nyquist multiple needs the period of a conformal_exp morph`);
  if (c === null || typeof c !== 'object' || !('nyquist' in c) || !finite(c.nyquist))
    fail('morph', `panel ${id}: a morph coordinate is ${JSON.stringify(c)}, not a finite number or {nyquist}`);
}

function checkMorphLayer(scene: Scene, id: string, layer: MorphLayer): void {
  if (layer.map !== 'conformal_exp' && layer.map !== 'zeta') fail('morph', `panel ${id}: morph map is ${JSON.stringify(layer.map)}, not conformal_exp or zeta`);
  checkKeyframed(layer.alpha, `panel ${id}: a morph layer's alpha`, isOpacity, 'morph');
  const conformal = layer.map === 'conformal_exp';
  if (conformal) {
    if (layer.terms !== undefined) fail('morph', `panel ${id}: a conformal_exp morph has terms`);
    if (layer.period === undefined) fail('morph', `panel ${id}: a conformal_exp morph lacks a period`);
    else if (typeof layer.period === 'number') {
      if (!finite(layer.period) || layer.period <= 0) fail('morph', `panel ${id}: morph period ${layer.period} is not positive`);
    } else {
      checkInputRef(scene, layer.period.input, 'number', 'morph');
    }
  } else {
    if (layer.period !== undefined) fail('morph', `panel ${id}: a zeta morph has a period`);
    if (!Number.isInteger(layer.terms) || layer.terms! < 1 || layer.terms! > ZETA_MAX_TERMS)
      fail('morph', `panel ${id}: a zeta morph has terms ${JSON.stringify(layer.terms)}, not an integer from 1 to ${ZETA_MAX_TERMS}`);
  }
  checkKeyframed(layer.opacity, `panel ${id}: a morph layer's opacity`, isOpacity, 'morph');
  if (!Array.isArray(layer.items)) fail('morph', `panel ${id}: morph items is not a list`);
  for (const item of layer.items) {
    if (item.visible !== undefined) checkInputRef(scene, item.visible.input, 'toggle', 'visible');
    checkKeyframed(item.opacity, `panel ${id}: morph item opacity`, isOpacity, 'morph');
    if (item.kind === 'line') {
      item.from.forEach((c) => morphCoord(c, id, conformal));
      item.to.forEach((c) => morphCoord(c, id, conformal));
      if (item.samples !== undefined && (!Number.isInteger(item.samples) || item.samples < 2))
        fail('morph', `panel ${id}: morph line samples ${item.samples} is less than 2`);
      if (item.color !== undefined && !COLOR.test(item.color)) fail('morph', `panel ${id}: morph line color ${item.color} is not #rrggbb`);
      if (item.width !== undefined && (!finite(item.width) || item.width <= 0)) fail('morph', `panel ${id}: morph line width is not positive`);
      if (item.dash !== undefined && (!Array.isArray(item.dash) || item.dash.length !== 2 || item.dash.some((d) => !finite(d) || d <= 0)))
        fail('morph', `panel ${id}: morph line dash is invalid`);
      checkKeyframed(item.reveal, `panel ${id}: morph line reveal`, isOpacity, 'morph');
    } else if (item.kind === 'region') {
      item.u.forEach((c) => morphCoord(c, id, conformal));
      item.v.forEach((c) => morphCoord(c, id, conformal));
      if (item.samples !== undefined && (!Array.isArray(item.samples) || item.samples.length !== 2 || item.samples.some((s) => !Number.isInteger(s) || s < 1)))
        fail('morph', `panel ${id}: morph region samples are invalid`);
      if (item.color !== undefined && !COLOR.test(item.color)) fail('morph', `panel ${id}: morph region color ${item.color} is not #rrggbb`);
      checkKeyframed(item.reveal, `panel ${id}: morph region reveal`, isOpacity, 'morph');
      if (item.reveal_origin !== undefined) {
        if (!Array.isArray(item.reveal_origin) || item.reveal_origin.length !== 2)
          fail('morph', `panel ${id}: morph region reveal_origin must be a 2-element list`);
        item.reveal_origin.forEach((c) => morphCoord(c, id, conformal));
      }
    } else fail('morph', `panel ${id}: unknown morph item kind ${JSON.stringify((item as { kind: unknown }).kind)}`);
  }
}

type Points2dControl = Extract<Control, { kind: 'points_2d' }>;

function checkPreset(scene: Scene, control: Points2dControl, preset: NonNullable<Points2dControl['presets']>[number]): void {
  const what = `preset ${JSON.stringify(preset?.id)} of a points_2d control`;
  const pairs = (v: unknown): v is [number, number][] => Array.isArray(v) && v.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(finite));
  if (preset === null || typeof preset !== 'object' || !pairs(preset.poles) || (preset.zeros !== undefined && !pairs(preset.zeros)))
    fail('control', `${what} does not contain lists of [x, y] pairs`);
  const [poles, zeros] = [preset.poles.length, preset.zeros?.length ?? 0];
  if (poles < 1 || poles > 6 || zeros > 5) fail('control', `${what} has ${poles} poles and ${zeros} zeros, outside [1, 6] and [0, 5]`);
  if (zeros > poles) fail('control', `${what} has ${zeros} zeros and ${poles} poles, which is improper`);
  if (preset.gain !== undefined && !finite(preset.gain)) fail('control', `${what} has a gain that is not finite`);
  for (const [id, count, name] of [
    [control.input, poles, 'poles'],
    [control.secondary_input, zeros, 'zeros'],
  ] as const) {
    const def = id === undefined ? undefined : inputDef(scene, id);
    if (def?.kind !== 'points_2d' || (name === 'zeros' && preset.zeros === undefined)) continue;
    const [lo, hi] = [def.min_points ?? 0, def.max_points ?? 6];
    if (count < lo || count > hi) fail('control', `${what} has ${count} ${name}, outside the counts [${lo}, ${hi}] of input ${id}`);
  }
}

function checkSurfaceLayer(scene: Scene, id: string, layer: SurfaceLayer, data?: DataStore): void {
  const src = layer.source;
  if (src === null || typeof src !== 'object') fail('surface', `panel ${id}: surface layer lacks source`);
  if (src.kind === 'grid') {
    if (!(finite(src.x[0]) && finite(src.x[1]) && src.x[0] < src.x[1] && finite(src.y[0]) && finite(src.y[1]) && src.y[0] < src.y[1]))
      fail('surface', `panel ${id}: surface grid domain is invalid`);
    if (data !== undefined) {
      if (!data.has(src.array)) fail('surface', `panel ${id}: surface grid array ${JSON.stringify(src.array)} is missing from data.tyd`);
      const arr = data.array(src.array);
      if ((arr.dtype !== 'float32' && arr.dtype !== 'float64') || arr.shape.length !== 2 || arr.shape[0]! < 2 || arr.shape[1]! < 2)
        fail('surface', `panel ${id}: surface grid array ${src.array} must be 2d float32/float64 of at least 2x2`);
    }
  } else if (src.kind === 'rational_s' || src.kind === 'rational_z') {
    checkInputRef(scene, src.poles.input, 'points_2d', 'surface');
    const polesDef = inputDef(scene, src.poles.input);
    const poles = polesDef?.kind === 'points_2d' ? polesDef.default.length : 1;
    if (poles < 1 || poles > 6) fail('surface', `panel ${id}: the poles of a surface default to ${poles} points, outside [1, 6]`);
    if (src.zeros !== undefined) {
      checkInputRef(scene, src.zeros.input, 'points_2d', 'surface');
      const zerosDef = inputDef(scene, src.zeros.input);
      const zeros = zerosDef?.kind === 'points_2d' ? zerosDef.default.length : 0;
      if (zeros > 5) fail('surface', `panel ${id}: the zeros of a surface default to ${zeros} points, outside [0, 5]`);
      if (zeros > poles) fail('surface', `panel ${id}: a surface defaults to ${zeros} zeros and ${poles} poles, which is improper`);
    }
    if (src.gain !== undefined && typeof src.gain !== 'number') checkInputRef(scene, src.gain.input, 'number', 'surface');
    else if (typeof src.gain === 'number' && !finite(src.gain)) fail('surface', `panel ${id}: surface gain is not finite`);
    if (src.kind === 'rational_z' && src.period === undefined) fail('surface', `panel ${id}: rational_z surface requires period`);
    if (src.period !== undefined && typeof src.period !== 'number') checkInputRef(scene, src.period.input, 'number', 'surface');
    else if (typeof src.period === 'number' && (!finite(src.period) || src.period <= 0)) fail('surface', `panel ${id}: surface period is not positive`);
    if (!(finite(src.x[0]) && finite(src.x[1]) && src.x[0] < src.x[1] && finite(src.y[0]) && finite(src.y[1]) && src.y[0] < src.y[1]))
      fail('surface', `panel ${id}: surface domain is invalid`);
    if (
      src.resolution !== undefined &&
      (!Array.isArray(src.resolution) || src.resolution.length !== 2 || src.resolution.some((n) => !Number.isInteger(n) || n < 2))
    )
      fail('surface', `panel ${id}: surface resolution is invalid`);
  } else fail('surface', `panel ${id}: unknown surface source ${JSON.stringify((src as { kind: unknown }).kind)}`);
  if (layer.scale !== undefined && typeof layer.scale !== 'string') {
    checkInputRef(scene, layer.scale.input, 'choice', 'surface');
    const c = inputDef(scene, layer.scale.input);
    if (c?.kind === 'choice' && c.values.some((v) => v !== 'linear' && v !== 'log')) fail('surface', `panel ${id}: surface scale choice must be linear/log`);
  } else if (typeof layer.scale === 'string' && layer.scale !== 'linear' && layer.scale !== 'log') {
    fail('surface', `panel ${id}: surface scale is ${JSON.stringify(layer.scale)}, not linear or log`);
  }
  if (layer.clamp !== undefined && (!finite(layer.clamp.max) || layer.clamp.max <= 0 || !finite(layer.clamp.softness) || layer.clamp.softness <= 0))
    fail('surface', `panel ${id}: surface clamp requires positive max and softness`);
  if (layer.height_scale !== undefined && (!finite(layer.height_scale) || layer.height_scale <= 0))
    fail('surface', `panel ${id}: surface height_scale must be positive`);
  if (layer.colormap !== undefined && !isColormap(layer.colormap))
    fail('surface', `panel ${id}: the surface colormap ${JSON.stringify(layer.colormap)} is ${NOT_A_COLORMAP}`);
  if (
    layer.color_range !== undefined &&
    (!Array.isArray(layer.color_range) || layer.color_range.length !== 2 || !layer.color_range.every(finite) || layer.color_range[0] === layer.color_range[1])
  )
    fail('surface', `panel ${id}: surface color_range must be two distinct numbers`);
  if (layer.roc?.visible !== undefined) checkInputRef(scene, layer.roc.visible.input, 'toggle', 'visible');
  checkKeyframed(layer.roc?.opacity, `panel ${id}: surface roc opacity`, isOpacity, 'surface');
  if (layer.slices?.continuous?.visible !== undefined) checkInputRef(scene, layer.slices.continuous.visible.input, 'toggle', 'visible');
  checkKeyframed(layer.slices?.continuous?.opacity, `panel ${id}: continuous slice opacity`, isOpacity, 'surface');
  if (layer.slices?.discrete?.visible !== undefined) checkInputRef(scene, layer.slices.discrete.visible.input, 'toggle', 'visible');
  if (layer.slices?.discrete?.count !== undefined && typeof layer.slices.discrete.count !== 'number')
    checkInputRef(scene, layer.slices.discrete.count.input, 'number', 'surface');
  checkKeyframed(layer.slices?.discrete?.opacity, `panel ${id}: discrete slice opacity`, isOpacity, 'surface');
  if (layer.slices?.clip !== undefined && typeof layer.slices.clip !== 'boolean') fail('surface', `panel ${id}: surface slices clip must be a boolean`);
  if (layer.markers?.visible !== undefined) checkInputRef(scene, layer.markers.visible.input, 'toggle', 'visible');
  checkKeyframed(layer.markers?.opacity, `panel ${id}: surface markers opacity`, isOpacity, 'surface');
  checkKeyframed(layer.grow, `panel ${id}: a surface layer's grow`, isOpacity, 'surface');
  checkKeyframed(layer.opacity, `panel ${id}: a surface layer's opacity`, isOpacity, 'surface');
}

function checkColor(scene: Scene, id: string, color: ColorSpec | undefined): void {
  if (typeof color !== 'object') return;
  if (color === null) fail('panel', `panel ${id}: a color is null, not a #rrggbb color or a colormap`);
  if ('thresholds' in color) {
    const c = color;
    const t = c.thresholds;
    if (!Array.isArray(t) || t.length === 0 || !t.every(finite) || t.some((x, i) => i > 0 && !(x > t[i - 1]!)))
      fail('timeline', `panel ${id}: a threshold color's thresholds are ${JSON.stringify(t)}, not increasing finite numbers`);
    if (!Array.isArray(c.colors) || c.colors.length !== t.length + 1 || !c.colors.every((x) => COLOR.test(x)))
      fail('timeline', `panel ${id}: a threshold color has ${JSON.stringify(c.colors)} for ${t.length} thresholds, not one #rrggbb color more than thresholds`);
  } else {
    const cmap = color.colormap;
    if (typeof cmap === 'object' && cmap !== null && !Array.isArray(cmap)) {
      checkInputRef(scene, cmap.input, 'choice', 'panel');
      const values = (inputDef(scene, cmap.input) as { values: string[] }).values;
      const keys = Object.keys(cmap.map ?? {});
      const missing = values.filter((v) => !Object.hasOwn(cmap.map, v));
      const extra = keys.filter((k) => !values.includes(k));
      if (missing.length > 0) fail('panel', `panel ${id}: a colormap keyed on ${cmap.input} does not name a colormap for ${JSON.stringify(missing)}`);
      if (extra.length > 0) fail('panel', `panel ${id}: a colormap keyed on ${cmap.input} maps ${JSON.stringify(extra)}, which are not its values`);
      for (const k of keys) if (!isColormap(cmap.map[k])) fail('panel', `panel ${id}: the colormap ${JSON.stringify(cmap.map[k])} is ${NOT_A_COLORMAP}`);
    } else if (!isColormap(cmap)) fail('panel', `panel ${id}: the colormap ${JSON.stringify(cmap)} is ${NOT_A_COLORMAP}`);
    if ('parameter' in color === 'channel' in color) fail('panel', `panel ${id}: a colormap color names both or neither of parameter and channel`);
  }
}

function colorData(pid: string, id: string, set: TrajectorySet, color: ColorSpec | undefined): void {
  if (typeof color !== 'object') return;
  if ('channel' in color && !Object.hasOwn(set.channels ?? {}, color.channel))
    fail('panel', `panel ${pid}: trajectory set ${id} lacks channel ${color.channel} for a layer's color`);
  if ('parameter' in color && !Object.hasOwn(set.parameters ?? {}, color.parameter))
    fail('panel', `panel ${pid}: trajectory set ${id} lacks parameter ${color.parameter} for a layer's color`);
}

function checkParameterPanel(scene: Scene, id: string, panel: ParameterPanel): void {
  if ((panel.kind as unknown) !== 'parameters') fail('version', `panel ${id}: panel kind ${JSON.stringify(panel.kind)} is not implemented`);
  if (panel.x === undefined || panel.y === undefined || !Array.isArray(panel.layers)) fail('parameter-panel', `parameter panel ${id} lacks x, y, or layers`);
  for (const key of ['x', 'y'] as const) {
    const axis: unknown = panel[key];
    if (typeof axis === 'string') continue;
    const input = axis !== null && typeof axis === 'object' ? (axis as { input?: unknown }).input : undefined;
    if (typeof input !== 'string') fail('parameter-panel', `the ${key} axis of parameter panel ${id} is ${JSON.stringify(axis)}, not a parameter or an input`);
    checkInputRef(scene, input, 'choice', 'parameter-panel');
  }
  if (panel.log !== undefined && !(Array.isArray(panel.log) && panel.log.every((name) => typeof name === 'string')))
    fail('parameter-panel', `the log of parameter panel ${id} is ${JSON.stringify(panel.log)}, not a list of parameters`);
  for (const key of ['x', 'y'] as const) {
    const range: unknown = panel.range?.[key];
    if (range === undefined) continue;
    const name = panel[key];
    if (typeof name !== 'string') fail('parameter-panel', `the ${key} axis of parameter panel ${id} has a range and is given by an input`);
    if (!(Array.isArray(range) && range.length === 2 && range.every(finite) && range[0] < range[1]))
      fail('parameter-panel', `the range of the ${key} axis of parameter panel ${id} is ${JSON.stringify(range)}, not two increasing numbers`);
    if ((panel.log ?? []).includes(name) && !(range[0] > 0))
      fail('parameter-panel', `the range of the logarithmic ${key} axis of parameter panel ${id} starts at ${range[0]}, which is not positive`);
  }
  if (panel.forbidden_region !== undefined) {
    const region: Partial<Record<string, unknown>> | null = panel.forbidden_region;
    if (region === null || !(['x', 'lower', 'upper'] as const).every((key) => typeof region[key] === 'string' && region[key] !== ''))
      fail('parameter-panel', `the forbidden region of parameter panel ${id} does not name the arrays x, lower, and upper`);
    if (typeof panel.x !== 'string' || typeof panel.y !== 'string')
      fail('parameter-panel', `parameter panel ${id} has a forbidden region and an axis that is given by an input`);
  }
  for (const layer of panel.layers) {
    if (layer === null || typeof layer !== 'object' || layer.sets === undefined) fail('parameter-panel', `a layer of parameter panel ${id} lacks sets`);
    checkQuery(scene, layer.sets);
    layerInput({ scene }, id, layer);
    const color: unknown = layer.color;
    if (typeof color === 'string' ? !COLOR.test(color) : color !== undefined && !(color !== null && typeof color === 'object' && 'parameter' in color))
      fail('parameter-panel', `panel ${id}: the color of a layer is ${JSON.stringify(color)}, not a #rrggbb color or a colormap over a parameter`);
    checkColor(scene, id, layer.color);
    if (layer.line !== undefined && typeof layer.line !== 'boolean')
      fail('parameter-panel', `panel ${id}: the line of a layer is ${JSON.stringify(layer.line)}, not a boolean`);
    if (layer.marker !== undefined && layer.marker?.shape !== 'ring' && layer.marker?.shape !== 'dot')
      fail('parameter-panel', `panel ${id}: the marker of a layer is ${JSON.stringify(layer.marker)}, not one of shape "ring" or "dot"`);
    if (layer.colorbar !== undefined && typeof layer.colorbar !== 'boolean')
      fail('parameter-panel', `panel ${id}: the colorbar of a layer is ${JSON.stringify(layer.colorbar)}, not a boolean`);
    if (layer.colorbar === true && typeof layer.color !== 'object')
      fail('parameter-panel', `panel ${id}: a layer with a colorbar has a fixed color, not a colormap over a parameter`);
  }
}

/**
 * Checks a scene, and also its data and a state when they are given, and returns the warnings as a list of strings. It throws a
 * TychoError for the first broken rule. The function does not require a DOM.
 */
export function validate(scene: Scene, data?: DataStore, state?: State): string[] {
  const warnings: string[] = [];
  checkVersion(scene);
  for (const k of Object.keys(scene))
    if (!(PART_KEYS.scene as readonly string[]).includes(k)) warnings.push(`the scene has a top-level key ${JSON.stringify(k)} that this reader does not know`);
  unknownKeys(scene.theme, PART_KEYS.theme, 'the theme', warnings);
  for (const [k, v] of Object.entries(scene.theme ?? {})) {
    if (k === 'font') {
      if (typeof v !== 'string') fail('scene', `theme font is ${JSON.stringify(v)}, not a CSS font family`);
    } else if (k === 'light') {
      if (
        v === null ||
        typeof v !== 'object' ||
        !Object.entries(v)
          .flat()
          .every((c) => typeof c === 'string' && COLOR.test(c))
      )
        fail('scene', `theme light is ${JSON.stringify(v)}, not an object from #rrggbb colors to #rrggbb colors`);
    } else if (typeof v !== 'string' || !COLOR.test(v)) fail('scene', `theme ${k} is ${JSON.stringify(v)}, not a #rrggbb color`);
  }
  unknownKeys(scene.clock, PART_KEYS.clock, 'the clock', warnings);
  for (const [id, f] of Object.entries(scene.frames)) unknownKeys(f, PART_KEYS.frame, `frame ${id}`, warnings);
  for (const [id, b] of Object.entries(scene.bodies ?? {})) {
    unknownKeys(b, PART_KEYS.body, `body ${id}`, warnings);
    unknownKeys(b!.rings, PART_KEYS.rings, `the rings of body ${id}`, warnings);
    unknownKeys(b!.portrait, PART_KEYS.portrait, `the portrait of body ${id}`, warnings);
    if (b!.color !== undefined && !COLOR.test(b!.color)) fail('body', `body ${id} has color ${JSON.stringify(b!.color)}, not #rrggbb`);
  }
  for (const [id, s] of Object.entries(scene.trajectory_sets)) unknownKeys(s, PART_KEYS.trajectorySet, `trajectory set ${id}`, warnings);
  for (const [id, v] of Object.entries(scene.panels)) {
    if (isParameterPanel(v!)) {
      unknownKeys(v, PART_KEYS.parameterPanel, `panel ${id}`, warnings);
      for (const layer of Array.isArray(v.layers) ? v.layers : []) unknownKeys(layer, PART_KEYS.parameterLayer, `a layer of panel ${id}`, warnings);
      continue;
    }
    unknownKeys(v, PART_KEYS.panel, `panel ${id}`, warnings);
    if (v!.camera !== undefined) unknownKeys(v!.camera, CAMERA_KEYS[v!.camera.kind === '3d' ? '3d' : '2d'], `the camera of panel ${id}`, warnings);
    for (const layer of v!.layers)
      if (Object.hasOwn(LAYER_KEYS, layer.kind))
        unknownKeys(layer, LAYER_KEYS[layer.kind as keyof typeof LAYER_KEYS], `a ${layer.kind} layer of panel ${id}`, warnings);
  }
  for (const [what, table] of [
    ['frame', scene.frames],
    ['body', scene.bodies],
    ['trajectory set', scene.trajectory_sets],
    ['input', scene.inputs],
    ['panel', scene.panels],
  ] as const) {
    for (const id of Object.keys(table ?? {})) checkId(id, what);
  }

  const frames = new Frames(scene);
  const isFrame = (id: string) => frames.tree.has(id);
  for (const [id, f] of Object.entries(scene.frames)) {
    if (Array.isArray(f!.origin)) f!.origin.forEach((s) => checkScalar(s, `the origin of frame ${id}`, false));
    checkScalar(f!.rotation?.angle, `the rotation of frame ${id}`, false);
    checkScalar(f!.scale, `the scale of frame ${id}`, false);
    if (f!.axes !== undefined && f!.axes.length !== 3) fail('frame', `frame ${id} has ${f!.axes.length} axis labels, not three`);
    if (f!.axes !== undefined && !f!.axes.every(isStaticText))
      fail('frame', `frame ${id} has an axis title that is not a string or a list of strings and sub and sup parts`);
  }
  for (const [id, b] of Object.entries(scene.bodies ?? {})) {
    frames.bodyFrame(id);
    b!.position?.forEach((s) => checkScalar(s, `the position of body ${id}`, true));
    for (const side of ['before', 'after'] as const)
      if (b![side] !== undefined && b![side] !== 'clamp' && b![side] !== 'hidden')
        fail('body-trajectory', `body ${id} has ${side} ${JSON.stringify(b![side])}, not clamp or hidden`);
    checkBodyRadius(id, b!);
  }
  if (scene.light !== undefined) {
    if (typeof scene.light !== 'string' || !Object.hasOwn(scene.bodies ?? {}, scene.light))
      fail('light', `the light is ${JSON.stringify(scene.light)}, which is not a declared body`);
    if (frames.hidable(scene.light)) fail('light', `the light is body ${scene.light}, which can be hidden`);
  }
  if (Object.keys(scene.trajectory_sets).length === 0) fail('trajectory-set', 'the scene does not have a trajectory set');
  for (const [id, s] of Object.entries(scene.trajectory_sets)) {
    if (!isFrame(s!.frame)) fail('trajectory-set', `trajectory set ${id} is in frame ${s!.frame}, which is not declared`);
    if (!Number.isInteger(s!.trajectories) || s!.trajectories < 1)
      fail('trajectory-set', `trajectory set ${id} has trajectories ${String(s!.trajectories)}, not a count of at least one`);
    if (s!.labels !== undefined) {
      if (!Array.isArray(s!.labels) || !s!.labels.every((l) => typeof l === 'string'))
        fail('trajectory-set', `the labels of trajectory set ${id} are not a list of texts`);
      if (s!.labels.length !== s!.trajectories)
        fail('trajectory-set', `trajectory set ${id} has ${s!.labels.length} labels for ${s!.trajectories} trajectories`);
    }
    if (Object.hasOwn(s!.channels ?? {}, INDEX_CHANNEL))
      fail('identifier', `trajectory set ${id} declares a channel named ${INDEX_CHANNEL}, which is reserved`);
    if (Object.hasOwn(s!.parameters ?? {}, INDEX_PARAMETER))
      fail('identifier', `trajectory set ${id} declares a parameter named ${INDEX_PARAMETER}, which is reserved`);
    for (const [k, v] of Object.entries(s!.attrs ?? {})) if (!finite(v)) fail('finite-number', `attribute ${k} of trajectory set ${id} is not finite`);
  }
  for (const [name, v] of Object.entries(scene.inputs ?? {})) {
    const scope: unknown = v!.scope;
    if (scope !== undefined && scope !== 'shared' && scope !== 'per_panel')
      fail('input', `input ${name} has scope ${JSON.stringify(scope)}, not shared or per_panel`);
    if (v!.kind === 'parameter') {
      if (typeof v!.parameter !== 'string') fail('input', `input ${name} is of kind parameter but does not name a parameter`);
      if (!finite(v!.default)) fail('input', `input ${name} defaults to ${String(v!.default)}, not a finite number`);
    } else if (v!.kind === 'choice') {
      if (!v!.values.includes(v!.default)) fail('input', `choice ${name} defaults to ${JSON.stringify(v!.default)}, which is not one of its values`);
      if (v!.labels !== undefined && v!.labels.length !== v!.values.length)
        fail('input', `choice ${name} has ${v!.labels.length} labels for ${v!.values.length} values`);
    } else if (v!.kind === 'toggle') {
      const d: unknown = v!.default;
      if (typeof d !== 'boolean') fail('input', `toggle ${name} defaults to ${JSON.stringify(d)}, not a boolean`);
    } else if (v!.kind === 'number') {
      if (!finite(v!.min) || !finite(v!.max) || !(v!.min < v!.max)) fail('number-input', `number input ${name} requires finite min < max`);
      if (v!.step !== undefined && (!finite(v!.step) || v!.step <= 0)) fail('number-input', `number input ${name} requires positive step`);
      if (!finite(v!.default) || v!.default < v!.min || v!.default > v!.max) fail('number-input', `number input ${name} default is outside [min, max]`);
    } else if (v!.kind === 'points_2d') {
      const minP = v!.min_points ?? 0;
      const maxP = v!.max_points ?? 6;
      if (!Number.isInteger(minP) || minP < 0 || !Number.isInteger(maxP) || maxP < minP)
        fail('points-2d', `points_2d input ${name} has invalid min_points/max_points`);
      if (v!.bounds !== undefined) {
        const [[x0, x1], [y0, y1]] = v!.bounds;
        if (!(finite(x0) && finite(x1) && x0 < x1 && finite(y0) && finite(y1) && y0 < y1)) fail('points-2d', `points_2d input ${name} has invalid bounds`);
      }
      if (
        !Array.isArray(v!.default) ||
        v!.default.length < minP ||
        v!.default.length > maxP ||
        !v!.default.every((pt) => Array.isArray(pt) && pt.length === 2 && finite(pt[0]) && finite(pt[1]))
      )
        fail('points-2d', `points_2d input ${name} default does not fit point bounds`);
    } else fail('input', `input ${name} has kind ${JSON.stringify((v as { kind: unknown }).kind)}, not parameter, choice, toggle, number, or points_2d`);
  }
  const clock = scene.clock;
  if (clock.mode !== 'fraction' && clock.mode !== 'epoch') fail('clock', `the clock mode is ${JSON.stringify(clock.mode)}, not fraction or epoch`);
  if (!Number.isInteger(clock.frame_count) || clock.frame_count < 1)
    fail('clock', `the clock has frame_count ${String(clock.frame_count)}, not a count of at least one`);
  if (clock.mode === 'epoch') {
    if (clock.range !== undefined && clock.keyframes !== undefined) fail('clock-keyframes', 'the clock in epoch mode has both a range and keyframes');
    if (clock.range === undefined && clock.keyframes === undefined)
      fail('clock-mode', 'the clock is in epoch mode but does not have a range of two numbers or keyframes');
    if (clock.range !== undefined && !clock.range.every(finite)) fail('finite-number', 'the clock range is not finite');
    if (clock.keyframes !== undefined) checkKeyframes(clock.keyframes, 'the clock');
  } else if (clock.keyframes !== undefined) fail('clock-keyframes', 'the clock in fraction mode has keyframes, which only a clock in epoch mode takes');
  if (clock.end !== undefined && clock.end !== 'loop' && clock.end !== 'stop')
    fail('steps', `the clock's end is ${JSON.stringify(clock.end)}, not loop or stop`);
  const seconds = loopSeconds(clock);
  let lastStep = -Infinity;
  const stepIds = new Set<string>();
  for (const st of scene.steps ?? []) {
    checkId(st.id, 'step');
    if (stepIds.has(st.id)) fail('steps', `step ${st.id} is declared twice`);
    stepIds.add(st.id);
    if (!finite(st.at) || st.at < 0 || st.at > seconds) fail('steps', `step ${st.id} is at ${String(st.at)}, not a time in [0, ${seconds}]`);
    if (st.at < lastStep) fail('steps', `the steps are not in order of time at ${st.id}`);
    lastStep = st.at;
  }
  for (const [i, o] of (scene.overlays ?? []).entries()) {
    const where = `overlay ${i}`;
    if (!Array.isArray(o.at) || o.at.length !== 2 || !o.at.every(finite)) fail('timeline', `${where} is at ${JSON.stringify(o.at)}, not two fractions`);
    if (o.kind === 'text') {
      checkParts(scene, o.text, where);
      checkTextStyle(where, o);
    } else if (o.kind === 'legend') {
      checkKeyframed(o.opacity, `${where}: the opacity`, isOpacity, 'timeline');
      for (const e of o.entries) {
        if (!isStaticText(e.label)) fail('timeline', `${where} has an entry whose label is not a string or a list of strings and sub and sup parts`);
        if (e.marker !== undefined) checkMarker(where, e.marker, 'timeline');
        if (e.line?.color !== undefined && !COLOR.test(e.line.color)) fail('timeline', `${where} has a line color that is not #rrggbb`);
        for (const c of e.colors ?? []) if (!COLOR.test(c)) fail('timeline', `${where} has a color ${JSON.stringify(c)} that is not #rrggbb`);
        if (e.colormap !== undefined && !isColormap(e.colormap))
          fail('timeline', `${where} has an entry whose colormap ${JSON.stringify(e.colormap)} is ${NOT_A_COLORMAP}`);
        if (e.toggle !== undefined) {
          const input = inputDef(scene, e.toggle);
          if (input?.kind !== 'toggle')
            fail('legend', `${where} has an entry that names ${JSON.stringify(e.toggle)} as its toggle, which is not a declared toggle`);
          if (input.scope === 'per_panel') fail('legend', `${where} has an entry that names toggle ${e.toggle}, whose scope is per_panel, not shared`);
        }
      }
    } else fail('version', `overlay kind ${JSON.stringify((o as { kind: unknown }).kind)} is not implemented`);
  }
  if (clock.labels !== undefined && clock.labels.length !== clock.channels.length)
    fail('clock', `the clock has ${clock.labels.length} labels for ${clock.channels.length} channels`);
  if (clock.seconds !== undefined && !(finite(clock.seconds) && clock.seconds > 0))
    fail('clock', `the clock seconds are ${JSON.stringify(clock.seconds)}, not a positive finite number`);
  clockRevolutions(clock);
  for (const [id, panel] of Object.entries(scene.panels)) {
    if (isParameterPanel(panel!)) {
      checkParameterPanel(scene, id, panel);
      continue;
    }
    if (typeof panel!.frame === 'string') {
      if (!isFrame(panel!.frame)) fail('panel', `panel ${id} displays ${panel!.frame}, which is not a frame`);
    } else {
      checkInputRef(scene, panel!.frame.input, 'choice', 'panel');
      const v = inputDef(scene, panel!.frame.input)!;
      if (v.kind === 'choice') for (const f of v.values) if (!isFrame(f)) fail('panel', `the frame of panel ${id} can be ${f}, which is not a frame`);
    }
    checkQuery(scene, panel!.reference.sets);
    if ((panel!.reference.member as unknown) === 'all')
      fail('members', `panel ${id}: the member of the reference trajectory is "all", but a reference resolves to one trajectory`);
    if ('evenly_spaced' in (panel!.reference.member as object))
      fail('members', `panel ${id}: the member of the reference trajectory is evenly_spaced, but a reference resolves to one trajectory`);
    if ('input' in panel!.reference.member) checkInputRef(scene, panel!.reference.member.input, 'parameter', 'members');
    if (panel!.speed !== undefined && !(finite(panel!.speed) && panel!.speed > 0))
      fail('panel-speed', `panel ${id}: the speed is ${JSON.stringify(panel!.speed)}, not a number above 0`);
    if (panel!.camera !== undefined && panel!.camera.kind !== '2d' && panel!.camera.kind !== '3d')
      fail('panel', `panel ${id}: a camera kind is ${JSON.stringify((panel!.camera as { kind: unknown }).kind)}, not 2d or 3d`);
    const aspect = (panel!.camera as { aspect?: unknown } | undefined)?.aspect;
    if (panel!.camera?.kind === '2d' && aspect !== undefined && aspect !== 'equal' && aspect !== 'free')
      fail('panel', `panel ${id}: a 2d camera's aspect is ${JSON.stringify(aspect)}, not equal or free`);
    if (panel!.camera?.kind === '2d' && panel!.camera.keyframes !== undefined) {
      checkCameraKeyframes(panel!.camera.keyframes, aspect === 'free', `the camera of panel ${id}`);
      for (const k of panel!.camera.keyframes)
        for (const t of k.follow ?? [])
          if (panel!.layers[t.layer]?.kind !== 'trajectories')
            fail('camera-keyframes', `panel ${id}: a camera keyframe follows layer ${t.layer}, which is not a trajectories layer of the panel`);
    }
    if (panel!.camera_switch !== undefined && typeof panel!.camera_switch !== 'boolean')
      fail('camera-switch', `panel ${id}: the camera_switch is ${JSON.stringify(panel!.camera_switch)}, not true or false`);
    checkKeyframed(panel!.opacity, `panel ${id}: the opacity`, isOpacity);
    const margin = panel!.margin;
    if (margin !== undefined) {
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const m = margin[side];
        if (m !== undefined && !(finite(m) && m >= 0 && m < 1)) fail('timeline', `panel ${id}: the ${side} margin is ${String(m)}, not a fraction in [0, 1)`);
      }
      if ((margin.top ?? 0) + (margin.bottom ?? 0) >= 1 || (margin.left ?? 0) + (margin.right ?? 0) >= 1)
        fail('timeline', `panel ${id}: the margins leave nothing to display in`);
    }
    if (panel!.camera?.kind === '3d') {
      const { stretch, auto_rotate } = panel!.camera;
      if (stretch !== undefined && !(Array.isArray(stretch) && stretch.length === 3 && stretch.every((k) => finite(k) && k > 0)))
        fail('panel', `panel ${id}: a 3d camera's stretch is ${JSON.stringify(stretch)}, not three positive finite factors`);
      if (auto_rotate !== undefined && !finite(auto_rotate))
        fail('panel', `panel ${id}: a 3d camera's auto_rotate is ${JSON.stringify(auto_rotate)}, not a finite number of degrees`);
      if (panel!.camera.keyframes !== undefined) {
        checkCameraKeyframes3d(panel!.camera.keyframes, `the camera of panel ${id}`);
        for (const { follow: t } of panel!.camera.keyframes) {
          if (t === undefined) continue;
          if ('body' in t && !Object.hasOwn(scene.bodies ?? {}, t.body))
            fail('camera-keyframes-3d', `panel ${id}: a camera keyframe follows body ${t.body}, which is not a body of the scene`);
          if ('layer' in t && panel!.layers[t.layer]?.kind !== 'trajectories')
            fail('camera-keyframes-3d', `panel ${id}: a camera keyframe follows layer ${t.layer}, which is not a trajectories layer of the panel`);
        }
        if (auto_rotate !== undefined) fail('camera-keyframes-3d', `panel ${id}: a 3d camera has both keyframes and auto_rotate`);
      }
      if (panel!.camera.wide !== undefined) checkWide(scene, id, panel!.camera);
    }
    for (const layer of panel!.layers) {
      if (!Object.keys(LAYER_KEYS).includes(layer.kind)) fail('version', `panel ${id}: layer kind ${JSON.stringify(layer.kind)} is not implemented`);
      if (layer.visible !== undefined) checkInputRef(scene, layer.visible.input, 'toggle', 'visible');
      if (layer.kind === 'trajectories') checkTrajectoryLayer(scene, id, layer);
      else if (layer.kind === 'arrow') checkArrowLayer(scene, id, layer);
      else if (layer.kind === 'inset_box') checkInsetBoxLayer(scene, id, layer);
      else if (layer.kind === 'label') checkLabelLayer(scene, id, layer);
      else if (layer.kind === 'points') checkPointsLayer(scene, id, layer);
      else if (layer.kind === 'morph') checkMorphLayer(scene, id, layer);
      else if (layer.kind === 'surface') checkSurfaceLayer(scene, id, layer, data);
      else if (layer.kind === 'stars') {
        if (typeof layer.frame !== 'string' || !frames.tree.has(layer.frame))
          fail('stars', `panel ${id}: a stars layer is in frame ${JSON.stringify(layer.frame)}, which is not declared`);
        if (typeof layer.array !== 'string') fail('stars', `panel ${id}: a stars layer's array is ${JSON.stringify(layer.array)}, not a name`);
        if (data !== undefined) starRows(layer, data);
        checkKeyframed(layer.opacity, `panel ${id}: a stars layer's opacity`, isOpacity);
      } else if (layer.kind === 'body') {
        if (!Object.hasOwn(scene.bodies ?? {}, layer.body)) fail('body-layer', `panel ${id} displays ${layer.body}, which is not a body`);
        if (layer.trail !== undefined) checkTrail(id, layer.trail);
        if (layer.size !== undefined && !(layer.size > 0)) fail('panel', `panel ${id}: a body layer's size is ${layer.size}, not positive`);
        if (layer.true_size !== undefined && typeof layer.true_size !== 'boolean')
          fail('true-size', `panel ${id}: a body layer has true_size ${JSON.stringify(layer.true_size)}, which is not a boolean`);
        if (layer.true_size === true && scene.bodies![layer.body]!.radius === undefined)
          fail('true-size', `panel ${id}: a true_size layer displays body ${layer.body}, which does not have a radius`);
        checkKeyframed(layer.opacity, `panel ${id}: a body layer's opacity`, isOpacity);
      } else if (layer.kind === 'axes') {
        if (layer.span !== undefined && layer.span !== 'full' && layer.span !== 'positive' && layer.span !== 'box')
          fail('panel', `panel ${id}: an axes layer's span is ${JSON.stringify(layer.span)}, not full, positive, or box`);
        if (layer.ticks !== undefined && !(Array.isArray(layer.ticks) && layer.ticks.every((t) => t === 'x' || t === 'y')))
          fail('timeline', `panel ${id}: an axes layer's ticks are ${JSON.stringify(layer.ticks)}, not a list of x and y`);
        if (layer.size !== undefined && !isPositive(layer.size)) fail('timeline', `panel ${id}: an axes layer's size is not positive`);
        const titles = layer.titles as unknown;
        if (titles !== undefined) {
          if (!Array.isArray(titles) || titles.length !== 2)
            fail('timeline', `panel ${id}: an axes layer's titles are ${JSON.stringify(titles)}, not two texts`);
          for (const tt of titles) checkParts(scene, tt, `panel ${id}: an axes title`);
        }
        checkKeyframed(layer.opacity, `panel ${id}: an axes layer's opacity`, isOpacity);
      } else if (layer.kind === 'grid') {
        if (layer.labels !== undefined && typeof layer.labels !== 'boolean')
          fail('panel', `panel ${id}: a grid layer's labels is ${JSON.stringify(layer.labels)}, not a boolean`);
        checkKeyframed(layer.opacity, `panel ${id}: a grid layer's opacity`, isOpacity);
      }
    }
  }
  for (const c of scene.controls ?? []) {
    if (!CONTROL_KINDS.includes(c.kind)) fail('version', `control kind ${JSON.stringify(c.kind)} is not implemented`);
    if ('show_range' in c && c.show_range !== undefined) {
      if (
        !Array.isArray(c.show_range) ||
        c.show_range.length !== 2 ||
        !finite(c.show_range[0]) ||
        !finite(c.show_range[1]) ||
        c.show_range[0] > c.show_range[1]
      )
        fail('control', `control show_range ${JSON.stringify(c.show_range)} is not [t0, t1]`);
    }
    if (c.kind === 'slider') {
      const target = inputDef(scene, c.input);
      if (target === undefined) fail('control', `input ${JSON.stringify(c.input)} is not declared`);
      if (target.kind === 'parameter') {
        if (c.domain === undefined) fail('control', `slider over parameter ${c.input} lacks domain`);
        checkQuery(scene, c.domain);
      } else if (target.kind === 'number') {
        if (c.domain !== undefined) fail('control', `slider over number input ${c.input} cannot have domain`);
      } else fail('control', `input ${c.input} is a ${target.kind}, not parameter or number`);
    } else if (c.kind === 'tabs') checkInputRef(scene, c.input, 'choice', 'control');
    else if (c.kind === 'toggle') {
      checkInputRef(scene, c.input, 'toggle', 'control');
      if (c.color !== undefined && !COLOR.test(c.color)) fail('control', `toggle control color ${JSON.stringify(c.color)} is not #rrggbb`);
    } else if (c.kind === 'points_2d') {
      checkInputRef(scene, c.input, 'points_2d', 'control');
      if (c.secondary_input !== undefined) checkInputRef(scene, c.secondary_input, 'points_2d', 'control');
      if (c.gain_input !== undefined) checkInputRef(scene, c.gain_input, 'number', 'control');
      if (c.period_input !== undefined) checkInputRef(scene, c.period_input, 'number', 'control');
      if (c.preset_input !== undefined) checkInputRef(scene, c.preset_input, 'choice', 'control');
      if (c.show_time_domain !== undefined) checkInputRef(scene, c.show_time_domain, 'toggle', 'control');
      for (const preset of c.presets ?? []) checkPreset(scene, c, preset);
    } else if (c.kind === 'action') {
      const checkTarget = (v: unknown) => {
        if (typeof v === 'number') {
          if (!Number.isFinite(v) || v < 0 || v > seconds) fail('action-control', `action time ${v} is outside [0, ${seconds}]`);
        } else if (typeof v === 'string') {
          if (!stepIds.has(v)) fail('action-control', `action target step ${JSON.stringify(v)} is not declared`);
        } else fail('action-control', `action target ${JSON.stringify(v)} is not a time or step id`);
      };
      checkTarget(c.from);
      checkTarget(c.to);
    } else if (c.kind === 'views') checkViews(scene, c);
  }
  for (const r of scene.readouts ?? []) {
    if (r.place !== 'caption' && r.place !== 'panel') fail('control', `readout place ${JSON.stringify(r.place)} is not caption or panel`);
    checkParts(scene, r.parts, 'a readout');
  }

  let sets: SetCache | undefined;
  if (data !== undefined) {
    for (const [id, b] of Object.entries(scene.bodies ?? {})) {
      for (const texture of [b!.texture, b!.rings?.texture])
        if (texture !== undefined && (!data.has(texture) || data.array(texture).dtype !== 'uint8'))
          fail('body-radius', `body ${id} has texture ${JSON.stringify(texture)}, which is not an array of uint8 bytes of the data container`);
      if (b!.image === undefined) continue;
      if (!data.has(b!.image)) fail('body', `body ${id} has image ${JSON.stringify(b!.image)}, which is not in the data container`);
      if (data.array(b!.image).dtype !== 'uint8') fail('body', `body ${id} has image ${b!.image}, which is not an array of uint8 bytes`);
    }
    const cache = new SetCache(scene, data);
    sets = cache;
    const layerChannels = new Set<string>();
    for (const v of Object.values(scene.panels)) {
      if (isParameterPanel(v!)) continue;
      for (const l of v!.layers) if ('clock' in l && l.clock !== undefined && l.clock.channel !== INDEX_CHANNEL) layerChannels.add(l.clock.channel);
    }
    for (const id of Object.keys(scene.trajectory_sets)) {
      const s = cache.get(id);
      for (const name of Object.keys(s.def.channels ?? {})) if (s.uniform(name) === null) s.channel(name);
      for (const name of Object.keys(s.def.parameters ?? {})) {
        const p = s.parameter(name);
        for (let t = 0; t < s.trajectories; t++)
          if (!Number.isFinite(p[t]!)) fail('trajectory-set', `parameter ${name} of trajectory set ${id} is not finite at trajectory ${t}`);
      }
      for (const ch of new Set([...scene.clock.channels, ...layerChannels])) {
        if (ch === INDEX_CHANNEL || !s.hasChannel(ch)) continue;
        if (s.uniform(ch) !== null) continue;
        if (s.lagrange) fail('lagrange-8', `trajectory set ${id} is read through 8 samples, and its clock channel ${ch} is not uniform`);
        const c = s.channel(ch);
        for (let t = 0; t < s.trajectories; t++) {
          const a = s.start(t);
          const m = s.count(t);
          const sign = Math.sign(c[a + 1]! - c[a]!);
          for (let i = 0; i < m; i++) {
            if (!Number.isFinite(c[a + i]!))
              fail('monotone-clock-channel', `clock channel ${ch} of trajectory set ${id} is not finite along trajectory ${t} at sample ${i}`);
            if (i + 1 < m && !((c[a + i + 1]! - c[a + i]!) * sign > 0))
              fail('monotone-clock-channel', `clock channel ${ch} of trajectory set ${id} is not strictly monotone along trajectory ${t} at sample ${i}`);
          }
          if (!Number.isFinite(c[a + m - 1]! - c[a]!))
            fail('monotone-clock-channel', `clock channel ${ch} of trajectory set ${id} has an infinite span along trajectory ${t}`);
        }
      }
    }
  }
  for (const st of state === undefined ? [scene.initial] : [scene.initial, state]) validateState(scene, frames, st, warnings, sets);
  return warnings;
}

function validateState(scene: Scene, frames: Frames, state: State, warnings: string[], sets?: SetCache): void {
  checkState(scene, state);
  for (const id of layoutIds(state.layout)) checkId(id, 'panel');
  const ratios = (node: Layout): void => {
    if (node.kind === 'panel') return;
    if (node.kind === 'inset') {
      checkInset(node);
      ratios(node.a);
      return;
    }
    if (!(node.ratio > 0 && node.ratio < 1)) fail('state', `a split ratio is ${String(node.ratio)}, not in (0, 1)`);
    if (node.keyframes !== undefined) checkKeyframes(node.keyframes, 'a split', isShare);
    ratios(node.a);
    ratios(node.b);
  };
  ratios(state.layout);
  const revolutions = clockRevolutions(scene.clock);
  const relative = (scene.readouts ?? [])
    .map((r) => ({
      place: r.place,
      parts: r.parts.filter((p): p is Exclude<typeof p, string> => typeof p !== 'string' && ('parameter' in p || 'attr' in p || 'channel' in p)),
    }))
    .filter((r) => r.parts.length > 0);
  const scalesChecked = new Set<string>();
  const checkChannelScale = (pid: string, fid: string, setId: string, name: string) => {
    const key = JSON.stringify([fid, setId]);
    if (sets === undefined || name === INDEX_CHANNEL || scalesChecked.has(key)) return;
    scalesChecked.add(key);
    const set = sets.get(setId);
    if (!set.hasChannel(name)) return;
    const c = set.channel(name);
    const periods = set.def.periodic === true ? revolutions : 0;
    for (let t = 0; t < set.trajectories; t++) {
      const a = set.start(t);
      const m = set.count(t);
      const advance = c[a + m - 1]! - c[a]!;
      const sign = c[a]! - periods * advance;
      for (let j = -periods; j <= Math.max(periods - 1, 0); j++) {
        for (let i = 0; i < m; i++) {
          if (!((c[a + i]! + j * advance) * sign > 0))
            fail('origin', `panel ${pid}: the scale of frame ${fid} is zero or changes sign along trajectory ${t} of trajectory set ${setId}`);
        }
      }
    }
  };
  const shown = layoutIds(state.layout);
  const first = shown.find((pid) => !isParameterPanel(scene.panels[state.panels[pid]!.panel]!));
  const sliders = (scope: PanelScope) => {
    for (const c of scene.controls ?? []) {
      if (c.kind !== 'slider' || c.domain === undefined) continue;
      const sel = inputDef(scene, c.input);
      if (sel?.kind !== 'parameter' || sel.parameter === INDEX_PARAMETER) continue;
      for (const setId of querySets(scope, c.domain)) {
        if (!Object.hasOwn(scene.trajectory_sets[setId]!.parameters ?? {}, sel.parameter))
          fail('control', `the slider over ${c.input} has trajectory set ${setId} in its domain, which lacks parameter ${sel.parameter}`);
      }
    }
  };
  for (const [pid, panel] of Object.entries(state.panels)) {
    for (const id of Object.keys(panel!.inputs ?? {})) {
      const v = inputDef(scene, id);
      if (v !== undefined && v.scope !== 'per_panel') warnings.push(`panel ${pid} sets ${id}, which is shared and never read there`);
    }
    const declared = scene.panels[panel!.panel]!;
    const scope: PanelScope = { scene, state, panel: panel! };
    if (isParameterPanel(declared)) {
      checkShownParameterPanel(scope, declared, sets);
      if (pid === shown[0]) sliders(scope);
      continue;
    }
    const display = displayFrame(scope, declared);
    const stores = (setId: string, req: Requirements, what: string) => {
      const set = scene.trajectory_sets[setId]!;
      const ch = [...req.channels].filter((c) => c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c));
      const at = [...req.attrs].filter((a) => !Object.hasOwn(set.attrs ?? {}, a));
      if (ch.length + at.length > 0) {
        fail(
          'transform-channels',
          `panel ${pid}: trajectory set ${setId} lacks ${[...ch.map((c) => `channel ${c}`), ...at.map((a) => `attribute ${a}`)].join(', ')} for ${what} in frame ${display}`,
        );
      }
    };
    const need = (setId: string, from: string, what: string, req = frames.requirements(from, display)) => {
      const set = scene.trajectory_sets[setId]!;
      stores(setId, req, what);
      for (const fid of edgesUsed(frames, scene, from, display)) {
        const s = scene.frames[fid]!.scale;
        if (s !== undefined && typeof s === 'object' && 'attr' in s && (s.factor ?? 1) * (set.attrs?.[s.attr] ?? NaN) + (s.offset ?? 0) === 0) {
          fail('origin', `panel ${pid}: the scale of frame ${fid} is zero for trajectory set ${setId}`);
        }
        if (s !== undefined && typeof s === 'object' && 'channel' in s) checkChannelScale(pid, fid, setId, s.channel);
      }
    };
    const clocked = (setId: string, what: string, own?: LayerClock) => {
      const set = scene.trajectory_sets[setId]!;
      const channels = own === undefined ? scene.clock.channels : [own.channel];
      const missing = channels.filter((c) => c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c));
      if (missing.length > 0) fail('clock-channel-carried', `panel ${pid}: trajectory set ${setId}, ${what}, lacks clock channels ${missing.join(', ')}`);
      if (own === undefined && revolutions > 1 && set.periodic !== true)
        fail('revolutions', `panel ${pid}: trajectory set ${setId}, ${what}, is not periodic, and the clock has ${revolutions} revolutions`);
    };
    const member = (setId: string, ref: MemberRef) => {
      const set = scene.trajectory_sets[setId]!;
      if (ref === 'all' || 'evenly_spaced' in ref) return;
      if ('index' in ref) {
        if (ref.index >= set.trajectories)
          fail('members', `panel ${pid}: member index ${ref.index} is not below the trajectory count ${set.trajectories} of trajectory set ${setId}`);
        return;
      }
      const sel = inputDef(scene, ref.input);
      if (sel?.kind === 'parameter' && sel.parameter !== INDEX_PARAMETER && !Object.hasOwn(set.parameters ?? {}, sel.parameter)) {
        fail('members', `panel ${pid}: trajectory set ${setId} lacks parameter ${sel.parameter} for input ${ref.input}`);
      }
    };
    const reference = oneSet(scope, declared.reference.sets);
    if (reference !== null) {
      need(reference, scene.trajectory_sets[reference]!.frame, 'the reference');
      clocked(reference, 'the reference');
      member(reference, declared.reference.member);
      const set = scene.trajectory_sets[reference]!;
      for (const r of relative) {
        if (r.place === 'panel' || pid === first) {
          for (const p of r.parts) {
            if ('parameter' in p && p.parameter !== INDEX_PARAMETER && !Object.hasOwn(set.parameters ?? {}, p.parameter))
              fail('control', `the ${r.place} readout through panel ${pid} names parameter ${p.parameter}, which trajectory set ${reference} lacks`);
            if ('attr' in p && !Object.hasOwn(set.attrs ?? {}, p.attr))
              fail('control', `the ${r.place} readout through panel ${pid} names attribute ${p.attr}, which trajectory set ${reference} lacks`);
            if ('channel' in p && !Object.hasOwn(set.channels ?? {}, p.channel))
              fail('control', `the ${r.place} readout through panel ${pid} names channel ${p.channel}, which trajectory set ${reference} lacks`);
          }
        }
      }
    }
    for (const layer of declared.layers) {
      if (!layerVisible(scope, layer)) continue;
      if (layer.kind === 'trajectories') {
        const id = oneSet(scope, layer.sets);
        if (id === null) continue;
        if (layer.read_from !== 'reference') need(id, scene.trajectory_sets[id]!.frame, 'its trajectories');
        else if (reference !== null) need(reference, scene.trajectory_sets[id]!.frame, `a layer of trajectory set ${id} that reads from the reference`);
        member(id, layer.members);
        if (layer.highlight !== undefined) member(id, { input: layer.highlight.input });
        const set = scene.trajectory_sets[id]!;
        colorData(pid, id, set, layer.color);
        const shade = layer.sheet?.shade;
        if (shade !== undefined && !Object.hasOwn(set.channels ?? {}, shade))
          fail('sheet', `panel ${pid}: trajectory set ${id} lacks channel ${shade} for a sheet`);
        if (layer.sheet !== undefined && set.trajectories < 3)
          fail('sheet', `panel ${pid}: a sheet joins the ${set.trajectories} members of trajectory set ${id}, fewer than three`);
        if (layer.sheet !== undefined && sets !== undefined) {
          const joined = sets.get(id);
          for (let t = 1; t < joined.trajectories; t++)
            if (joined.count(t) !== joined.count(0))
              fail(
                'sheet',
                `panel ${pid}: a sheet joins members of trajectory set ${id} with ${joined.count(0)} and ${joined.count(t)} samples, not one count`,
              );
        }
        const glow = typeof layer.head === 'object' ? layer.head.glow : undefined;
        if (glow !== undefined && !Object.hasOwn(set.channels ?? {}, glow.channel))
          fail('timeline', `panel ${pid}: trajectory set ${id} lacks channel ${glow.channel} for a head's glow`);
        const hides = (layer.clock !== undefined || scene.clock.mode === 'epoch') && (layer.before === 'hidden' || layer.after === 'hidden');
        if ((layer.reveal ?? 'none') !== 'none' || hasHead(layer) || hides) clocked(id, 'on which a reading is taken', layer.clock);
      } else if (layer.kind === 'arrow') {
        const id = oneSet(scope, layer.sets);
        if (id === null) continue;
        need(id, scene.trajectory_sets[id]!.frame, 'its arrows');
        member(id, layer.members);
        const set = scene.trajectory_sets[id]!;
        for (const c of layer.vector) {
          if (c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c))
            fail('arrow', `panel ${pid}: trajectory set ${id} lacks channel ${c} of an arrow layer's vector`);
        }
        const scale = layer.scale;
        if (typeof scale === 'object' && 'attr' in scale && !Object.hasOwn(set.attrs ?? {}, scale.attr))
          fail('transform-channels', `panel ${pid}: trajectory set ${id} lacks attribute ${scale.attr} for an arrow layer's scale`);
        clocked(id, 'on which a reading is taken', layer.clock);
      } else if (layer.kind === 'points') {
        const id = oneSet(scope, layer.sets);
        if (id === null) continue;
        need(id, scene.trajectory_sets[id]!.frame, 'its points');
        member(id, layer.members);
        colorData(pid, id, scene.trajectory_sets[id]!, layer.marker?.color);
        const hides = (layer.clock !== undefined || scene.clock.mode === 'epoch') && (layer.before === 'hidden' || layer.after === 'hidden');
        if ((layer.reveal ?? 'none') === 'grow' || hides) clocked(id, 'on which a reading is taken', layer.clock);
      } else if (layer.kind === 'label') {
        const at = layer.at as { sets?: SetQuery; member?: number; frame?: string };
        if (at.sets !== undefined) {
          const id = oneSet(scope, at.sets);
          if (id === null) continue;
          need(id, scene.trajectory_sets[id]!.frame, 'a label');
          if (at.member! >= scene.trajectory_sets[id]!.trajectories)
            fail('label', `panel ${pid}: a label names member ${at.member}, which is not a trajectory of trajectory set ${id}`);
          clocked(id, 'on which a label reads', layer.clock);
        } else if (at.frame !== undefined && reference !== null) need(reference, at.frame, 'a label in another frame');
      } else if (layer.kind === 'inset_box' && reference !== null) {
        const target = insetBoxTarget(scope, layer.panel);
        if (target !== null) need(reference, target.frame, `the inset box of panel ${layer.panel}`);
      } else if (layer.kind === 'stars' && reference !== null && (declared.camera?.kind === '3d' || declared.camera_switch !== false)) {
        stores(reference, frames.turnRequirements(layer.frame, display), 'a stars layer');
      } else if (layer.kind === 'body' && scene.bodies?.[layer.body]?.trajectory !== undefined) {
        frames.bodyRequirements(layer.body, display);
      } else if (layer.kind === 'body' && reference !== null) {
        need(reference, scene.trajectory_sets[reference]!.frame, `body ${layer.body}`, frames.bodyRequirements(layer.body, display));
      }
    }
    const light = scene.light;
    if (light !== undefined && (declared.camera?.kind === '3d' || declared.camera_switch !== false)) {
      for (const layer of declared.layers) {
        if (layer.kind !== 'body' || layer.true_size !== true || layer.body === light || scene.bodies?.[layer.body]?.radius === undefined) continue;
        const context = scene.bodies[layer.body]!.trajectory?.set ?? reference;
        if (context === null) continue;
        const set = scene.trajectory_sets[context]!;
        const req = frames.bodyRequirements(light, display);
        const lacks = [
          ...[...req.channels].filter((c) => c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c)).map((c) => `channel ${c}`),
          ...[...req.attrs].filter((a) => !Object.hasOwn(set.attrs ?? {}, a)).map((a) => `attribute ${a}`),
        ];
        if (lacks.length > 0)
          fail('light', `panel ${pid}: trajectory set ${context} lacks ${lacks.join(', ')} for the light ${light} on body ${layer.body} in frame ${display}`);
      }
    }
    const cam = declared.camera;
    if (cam?.keyframes !== undefined) {
      const rule = cam.kind === '2d' ? 'camera-keyframes' : 'camera-keyframes-3d';
      const targets = cam.kind === '2d' ? cam.keyframes.map((k) => k.follow ?? []) : cam.keyframes.map((k) => (k.follow === undefined ? [] : [k.follow]));
      for (const of of targets) {
        for (const t of of) {
          if (!('layer' in t)) continue;
          const l = declared.layers[t.layer];
          if (l?.kind !== 'trajectories') continue;
          const id = oneSet(scope, l.sets);
          if (id === null) continue;
          if (t.member >= scene.trajectory_sets[id]!.trajectories)
            fail(rule, `panel ${pid}: a camera keyframe follows member ${t.member}, which is not a trajectory of trajectory set ${id}`);
          clocked(id, 'which a camera follows', l.clock);
        }
      }
    }
    if (pid === shown[0]) sliders(scope);
  }
}

function checkShownParameterPanel(scope: PanelScope, panel: ParameterPanel, sets?: SetCache): void {
  const pid = scope.panel.panel;
  const axes = (['x', 'y'] as const).map((key) => ({ key, parameter: parameterAxis(scope, panel, key).parameter }));
  for (const layer of panel.layers) {
    const input = layerInput(scope, pid, layer);
    const def = input === undefined ? undefined : inputDef(scope.scene, input);
    for (const id of querySets(scope, layer.sets)) {
      const set = scope.scene.trajectory_sets[id]!;
      const lacks = (name: string) => name !== INDEX_PARAMETER && !Object.hasOwn(set.parameters ?? {}, name);
      for (const axis of axes)
        if (lacks(axis.parameter))
          fail('parameter-panel', `trajectory set ${id} lacks parameter ${JSON.stringify(axis.parameter)} for the ${axis.key} axis of panel ${pid}`);
      if (def?.kind === 'parameter' && lacks(def.parameter))
        fail('parameter-panel', `trajectory set ${id} lacks parameter ${JSON.stringify(def.parameter)} for input ${input} of panel ${pid}`);
      if (typeof layer.color === 'object' && 'parameter' in layer.color && !Object.hasOwn(set.parameters ?? {}, layer.color.parameter))
        fail('parameter-panel', `panel ${pid}: trajectory set ${id} lacks parameter ${layer.color.parameter} for a layer's color`);
    }
  }
  if (sets !== undefined) plotted(scope, panel, sets);
}

function edgesUsed(frames: Frames, scene: Scene, from: string, to: string, stack: string[] = []): Set<string> {
  const { up, down } = frames.tree.path(from, to);
  const used = new Set<string>();
  for (const fid of [...up, ...down]) {
    if (stack.includes(fid)) continue;
    used.add(fid);
    const o = scene.frames[fid]!.origin;
    if (o !== undefined && !Array.isArray(o) && scene.bodies![o.body]!.trajectory === undefined) {
      for (const e of edgesUsed(frames, scene, frames.bodyFrame(o.body), scene.frames[fid]!.parent!, [...stack, fid])) used.add(e);
    }
  }
  return used;
}
