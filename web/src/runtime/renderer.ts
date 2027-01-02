import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { fail, TychoError } from '../errors.js';
import { bound, clockRevolutions, revolutionOf, layerClock, type TrajectoryClock } from '../evaluate/clock.js';
import {
  arrowLayer,
  referenceContexts,
  referencePoint,
  sphereLight,
  hasHead,
  labelLayer,
  layerEnv,
  loopPolyline,
  insetBoxLayer,
  HEAD_POINTS,
  point,
  pointsLayer,
  lightPosition,
  trail as trailVertices,
  trackAxes,
  towardLight,
  trackFraction,
  trackTrail,
  trailTail,
  trailOrigins,
  TRACK_TRAIL_POINTS,
  whole,
  type Reference,
  type LayerEnv,
  type Vertex,
} from '../evaluate/layers.js';
import { cameraAt } from '../evaluate/index.js';
import { cameraView, numberAt, opacityAt, planeAxes, sizeAt, timeAt, keyframesValue, type CameraWindow, type Keyframe } from '../evaluate/timeline.js';
import type { InsetBoxLayerResult, Vec3 } from '../evaluate/types.js';
import type { Context, Frames, Track } from '../evaluate/frames.js';
import {
  cameraName,
  displayFrame,
  labelSet,
  layerVisible,
  members as resolveMembers,
  oneSet,
  panelReference,
  parameterMember,
  inputDef,
  inputValue,
  shownCamera,
  type PanelScope,
} from '../evaluate/resolve.js';
import type { SetData } from '../evaluate/sets.js';
import type {
  ArrowLayer,
  BodyLayer,
  Camera,
  Clock,
  ColorSpec,
  LabelLayer,
  Layout,
  Marker,
  MarkLayer,
  MorphLayer,
  InsetBoxLayer,
  PointsLayer,
  Scene,
  ShownPanel,
  State,
  StaticText,
  SurfaceLayer,
  StarsLayer,
  TrajectoriesLayer,
  Panel,
} from '../scene.js';
import { INDEX_CHANNEL, isParameterPanel } from '../scene.js';
import {
  colorCode,
  colorScale,
  colorScaleTitle,
  coloring,
  gradientCss,
  gradientStops,
  hexRgb,
  isByChoice,
  isThreshold,
  mixHex,
  sceneTheme,
  themed,
  themedMarker,
  type Coloring,
  type Rgb,
  type Theme,
} from './colors.js';
import type { ContextHolder } from './contexts.js';
import {
  LABEL_SIZE,
  linesRect,
  markerCanvas,
  markerStroke,
  plainText,
  runFont,
  runsWidth,
  staticRuns,
  TICK_SIZE,
  type BoxPaint,
  type TextRun,
} from './paint.js';
import { labelRuns, pointLabel, writeLabel } from './math.js';
import {
  EMPTY_RANGE,
  GeometryCache,
  revolutionPairs,
  pairs,
  needsReading,
  pairReadings,
  pairTrajectories,
  readingPairs,
  revealSpec,
  revealTrajectory,
  slicePairs,
  trajectoryRevolutionPairs,
  trailCapacity,
  vertexReading,
  type BodyTrailTable,
  type RevealSpec,
  type TrajectoryGeometry,
  type TrajectoryReadings,
} from './geometry.js';
import { GLYPHS, ICON_LINE_WIDTH, type IconName } from './icons.js';
import { clipLiangBarsky, outlineTriangles } from './outline.js';
import { MorphDraw } from './morph.js';
import { SurfaceDraw } from './surface.js';
import { BodySphere, dotFade, type HeldMap, holdMap, imageBlob, MAP_FADE_MS, PHONE_MAP_WIDTH, portraitBasis, releaseMap } from './sphere.js';
import { GridPlane, PERSPECTIVE_FOV_DEGREES, niceStep } from './grid.js';
import { StarsDraw, lightBackground } from './stars.js';
import { LightGlow, lightGlowStrength, lightSeen, sphereOutline, type LightOnScreen } from './light-glow.js';
import { mergeColorbars, type Colorbar, type PanelLabel } from './overlay.js';
import { tile, type Rect } from './tiles.js';

export const GUTTER = 1;
const HEAD_SIZE = 9;
const SMALLEST_ZOOMED_OUT_HEAD = 3;
const MARKS_AROUND_A_BODY = 10;
const HEAD_COLOR_FLOATS = 4;
const DEFAULT_ARROWHEAD_SIZE = 10;
const ARROWHEAD_WIDTH_PER_LENGTH = 0.8;
const BODY_SIZE = 8;
const DEFAULT_OUTLINE_MIN_SIZE = 8;
const DEFAULT_TAPER_WIDTH = 0.25;
const DEFAULT_TAPER_OPACITY = 0.35;

const HIDDEN = 'vec4(2.0, 2.0, 2.0, 1.0)';

const REVEAL_GLSL = `
attribute vec2 useg;
attribute float trajectory;
uniform highp sampler2D uRanges;
uniform highp sampler2D uAlphas;
uniform int uRangesWidth;
uniform int uKernel;
uniform float uRevolution;
uniform float uSkip;
uniform float uOpacity;
uniform float uFraction;
uniform float uTaperOpacity;
uniform float uFade;
uniform vec3 uAnchor;
ivec2 texelOf(float tr) {
  int t = int(tr + 0.5);
  return ivec2(t % uRangesWidth, t / uRangesWidth);
}
bool revealed(vec4 r) {
  bool lo = uRevolution > r.x || (uRevolution == r.x && r.y < useg.x);
  bool hi = uRevolution < r.z || (uRevolution == r.z && useg.y < r.w);
  return lo && hi && !(uSkip >= 0.0 && abs(trajectory - uSkip) < 0.5);
}
float along(vec4 r, float u) {
  return uFraction <= 0.0 ? 1.0 : clamp(1.0 - (r.z + r.w - (uRevolution + u)) / uFraction, 0.0, 1.0);
}
float alphaOf(float tr) {
  return uKernel == 1 ? texelFetch(uAlphas, texelOf(tr), 0).x : uOpacity;
}
`;

const QUAD_GLSL = `
uniform vec2 uResolution;
void trimSegment(const in vec4 start, inout vec4 end) {
  float nearEstimate = -0.5 * projectionMatrix[3][2] / projectionMatrix[2][2];
  float alpha = (nearEstimate - start.z) / (end.z - start.z);
  end.xyz = mix(start.xyz, end.xyz, alpha);
}
vec4 corner(vec3 a, vec3 b, float w) {
  vec4 va = modelViewMatrix * vec4(a, 1.0);
  vec4 vb = modelViewMatrix * vec4(b, 1.0);
  bool behind = projectionMatrix[2][3] == -1.0 && va.z >= 0.0 && vb.z >= 0.0;
  if (projectionMatrix[2][3] == -1.0) {
    if (va.z < 0.0 && vb.z >= 0.0) trimSegment(va, vb);
    else if (vb.z < 0.0 && va.z >= 0.0) trimSegment(vb, va);
  }
  vec4 ca = projectionMatrix * va;
  vec4 cb = projectionMatrix * vb;
  vec2 d = (cb.xy / cb.w - ca.xy / ca.w) * uResolution;
  float len = length(d);
  vec2 dir = len > 1e-9 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec4 c = position.y > 0.5 ? cb : ca;
  c.xy += nrm * position.x * w / uResolution * c.w;
  return behind ? ${HIDDEN} : c;
}
`;

const NARROW_VERTEX =
  REVEAL_GLSL +
  `
#ifdef USE_TRAJECTORY_COLOR
attribute vec3 tcolor;
#endif
#ifdef DASH
attribute float dist;
uniform highp sampler2D uDashFrom;
uniform int uDashWidth;
uniform float uSegBase;
float restartAt(float j) {
  int i = int(j + uSegBase + 0.5);
  return texelFetch(uDashFrom, ivec2(i % uDashWidth, i / uDashWidth), 0).x;
}
varying float vDist;
#endif
uniform vec3 uColor;
varying vec4 vColor;
void main() {
  vec4 r = texelFetch(uRanges, texelOf(trajectory), 0);
  if (!revealed(r)) {
    vColor = vec4(0.0);
    gl_Position = ${HIDDEN};
    return;
  }
  float s = along(r, gl_VertexID % 2 == 1 ? useg.y : useg.x);
#ifdef USE_TRAJECTORY_COLOR
  vec3 rgb = tcolor;
#else
  vec3 rgb = uColor;
#endif
#ifdef DASH
  vDist = dist - restartAt(float(gl_VertexID / 2));
#endif
  vColor = vec4(rgb, uFade * alphaOf(trajectory) * mix(uTaperOpacity, 1.0, s));
  gl_Position = projectionMatrix * (modelViewMatrix * vec4(position - uAnchor, 1.0));
}
`;

const WIDE_VERTEX =
  REVEAL_GLSL +
  QUAD_GLSL +
  `
attribute vec3 instanceStart;
attribute vec3 instanceEnd;
#ifdef USE_TRAJECTORY_COLOR
attribute vec3 colorStart;
attribute vec3 colorEnd;
#endif
#ifdef DASH
attribute float distStart;
attribute float distEnd;
uniform highp sampler2D uDashFrom;
uniform int uDashWidth;
uniform float uSegBase;
float restartAt(float j) {
  int i = int(j + uSegBase + 0.5);
  return texelFetch(uDashFrom, ivec2(i % uDashWidth, i / uDashWidth), 0).x;
}
varying float vDist;
#endif
uniform vec3 uColor;
uniform float uWidth;
uniform float uTaperWidth;
varying vec4 vColor;
void main() {
  vec4 r = texelFetch(uRanges, texelOf(trajectory), 0);
  if (!revealed(r)) {
    vColor = vec4(0.0);
    gl_Position = ${HIDDEN};
    return;
  }
  bool atEnd = position.y > 0.5;
  float s = along(r, atEnd ? useg.y : useg.x);
#ifdef USE_TRAJECTORY_COLOR
  vec3 rgb = atEnd ? colorEnd : colorStart;
#else
  vec3 rgb = uColor;
#endif
#ifdef DASH
  vDist = (atEnd ? distEnd : distStart) - restartAt(float(gl_InstanceID));
#endif
  vColor = vec4(rgb, uFade * alphaOf(trajectory) * mix(uTaperOpacity, 1.0, s));
  gl_Position = corner(instanceStart - uAnchor, instanceEnd - uAnchor, uWidth * mix(uTaperWidth, 1.0, s));
}
`;

const PIECE_VERTEX =
  QUAD_GLSL +
  `
attribute vec3 instanceStart;
attribute vec3 instanceEnd;
attribute vec4 colorStart;
attribute vec4 colorEnd;
attribute float widthStart;
attribute float widthEnd;
#ifdef DASH
attribute float distStart;
attribute float distEnd;
varying float vDist;
#endif
varying vec4 vColor;
void main() {
  bool atEnd = position.y > 0.5;
  vColor = atEnd ? colorEnd : colorStart;
#ifdef DASH
  vDist = atEnd ? distEnd : distStart;
#endif
  gl_Position = corner(instanceStart, instanceEnd, atEnd ? widthEnd : widthStart);
}
`;

const ARROW_VERTEX = `
uniform vec2 uResolution;
uniform vec4 uColor;
uniform float uWidth;
uniform float uHead;
uniform float uHeadWidth;
attribute vec3 instanceBase;
attribute vec3 instanceTip;
varying vec4 vColor;
void main() {
  vColor = uColor;
  vec4 ca = projectionMatrix * (modelViewMatrix * vec4(instanceBase, 1.0));
  vec4 cb = projectionMatrix * (modelViewMatrix * vec4(instanceTip, 1.0));
  vec2 half_ = 0.5 * uResolution;
  vec2 a = ca.xy / ca.w * half_;
  vec2 b = cb.xy / cb.w * half_;
  float len = length(b - a);
  if (ca.w <= 0.0 || cb.w <= 0.0 || len < 1e-3) {
    gl_Position = ${HIDDEN};
    return;
  }
  vec2 dir = (b - a) / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  float head = min(uHead, len);
  vec2 neck = b - dir * head;
#ifdef HEAD
  vec2 p = position.y > 0.5 ? b : neck + nrm * position.x * 0.5 * uHeadWidth * head;
#else
  float seamOverlap = min(0.5, head);
  vec2 p = (position.y > 0.5 ? neck + dir * seamOverlap : a) + nrm * position.x * 0.5 * uWidth;
#endif
  gl_Position = vec4(p / half_, 0.0, 1.0);
}
`;

const OUTLINE_VERTEX = `
uniform vec4 uColor;
varying vec4 vColor;
void main() {
  vColor = uColor;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = `
varying vec4 vColor;
#ifdef DASH
varying float vDist;
uniform float uPixels;
uniform vec2 uDash;
#endif
void main() {
#ifdef DASH
  if (mod(vDist * uPixels, uDash.x + uDash.y) > uDash.x) discard;
#endif
  gl_FragColor = vColor;
}
`;

const DISC_FILL = 0.875;
const DOT_BEFORE_SPHERE_RADII = 1.001;

function discTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(32, 32, 32 * DISC_FILL, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

function cameraBasis(cam: Camera): { right: THREE.Vector3; up: THREE.Vector3; normal: THREE.Vector3 } {
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  if (cam.kind === '2d') {
    if (cam.plane === 'xz') return { right: v(1, 0, 0), up: v(0, 0, 1), normal: v(0, -1, 0) };
    if (cam.plane === 'yz') return { right: v(0, 1, 0), up: v(0, 0, 1), normal: v(1, 0, 0) };
    return { right: v(1, 0, 0), up: v(0, 1, 0), normal: v(0, 0, 1) };
  }
  const [e1, e2, e3] =
    cam.up === 'x' ? [v(0, 1, 0), v(0, 0, 1), v(1, 0, 0)] : cam.up === 'y' ? [v(0, 0, 1), v(1, 0, 0), v(0, 1, 0)] : [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)];
  const normal = e1.clone().addScaledVector(e2, -1.6).addScaledVector(e3, 0.9).normalize();
  const right = new THREE.Vector3().crossVectors(e3, normal).normalize();
  return { right, up: e3, normal };
}

const TO_CLIP = new THREE.Matrix4();
const ON_SCREEN = { x: 0, y: 0 };

function onScreen(e: readonly number[], x: number, y: number, z: number, rect: Rect): boolean {
  const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
  const cz = (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!) / w;
  if (!(w > 0) || !(cz > -1 && cz < 1)) return false;
  ON_SCREEN.x = ((e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w + 1) * 0.5 * rect.w;
  ON_SCREEN.y = (1 - (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w) * 0.5 * rect.h;
  return true;
}

function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l = dx * dx + dy * dy;
  const k = l > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
  return Math.hypot(x - ax - k * dx, y - ay - k * dy);
}

function stretchOf(cam: Camera): THREE.Vector3 {
  return cam.kind === '3d' && cam.stretch !== undefined ? new THREE.Vector3(...cam.stretch) : new THREE.Vector3(1, 1, 1);
}

function quadGeometry(shared = new Shared()): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute(
    'position',
    shared.get('corners', () => new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3)),
  );
  g.setIndex(shared.get('triangles', () => new THREE.Uint16BufferAttribute([0, 1, 2, 2, 1, 3], 1)));
  return g;
}

const material = (vertexShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, string> = {}) =>
  new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: FRAGMENT,
    uniforms,
    defines,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function flatten(mat: THREE.Material, mark: number): void {
  mat.stencilWrite = true;
  mat.stencilRef = mark;
  mat.stencilFunc = THREE.NotEqualStencilFunc;
  mat.stencilFail = THREE.KeepStencilOp;
  mat.stencilZFail = THREE.KeepStencilOp;
  mat.stencilZPass = THREE.ReplaceStencilOp;
}

export class Shared {
  private readonly cache = new Map<string, unknown>();

  get<T>(key: string, make: () => T): T {
    let v = this.cache.get(key) as T | undefined;
    if (v === undefined) {
      v = make();
      this.cache.set(key, v);
    }
    return v;
  }

  touch(array: Float32Array): void {
    for (const v of this.cache.values())
      if ((v instanceof THREE.BufferAttribute || v instanceof THREE.InterleavedBuffer) && v.array === array) v.needsUpdate = true;
  }

  dispose(): void {
    for (const v of this.cache.values()) if (v instanceof THREE.BufferGeometry) v.dispose();
  }

  clear(): void {
    this.dispose();
    this.cache.clear();
  }
}

export interface DrawContext {
  scene: Scene;
  geometry: GeometryCache;
  shared: Shared;
  theme: Theme;
  disc: THREE.Texture;
  maps?: { limit: number; fade: boolean };
  trueSize?: boolean;
}

export interface TrajectoryPlan {
  kind: 'trajectories';
  index: number;
  layer: TrajectoriesLayer;
  set: SetData | null;
  members: number[];
  highlight: number | null;
  selected: number | null;
  channel: string | null;
  color: ColorSpec | undefined;
  readFrom: 'own' | 'reference';
  clock: Clock;
}

export interface BodyPlan {
  kind: 'body';
  index: number;
  layer: BodyLayer;
}

export interface MarkPlan {
  kind: 'axes' | 'grid';
  index: number;
  layer: MarkLayer;
}

export interface ArrowPlan {
  kind: 'arrow';
  index: number;
  layer: ArrowLayer;
  set: SetData | null;
  channel: string;
  clock: Clock;
}

export interface PointsPlan {
  kind: 'points';
  index: number;
  layer: PointsLayer;
  set: SetData | null;
  members: number[];
  color: ColorSpec | undefined;
}

export interface LabelPlan {
  kind: 'label';
  index: number;
  layer: LabelLayer;
  set: SetData | null;
}

export interface InsetBoxPlan {
  kind: 'inset_box';
  index: number;
  layer: InsetBoxLayer;
}

export interface MorphPlan {
  kind: 'morph';
  index: number;
  layer: MorphLayer;
}

export interface SurfacePlan {
  kind: 'surface';
  index: number;
  layer: SurfaceLayer;
}

export interface StarsPlan {
  kind: 'stars';
  index: number;
  layer: StarsLayer;
}

export type LayerPlan = TrajectoryPlan | ArrowPlan | InsetBoxPlan | BodyPlan | MarkPlan | PointsPlan | LabelPlan | MorphPlan | SurfacePlan | StarsPlan;

export interface PanelPlan {
  declaredId: string;
  declared: Panel;
  camera: Camera;
  display: string;
  scope: PanelScope;
  reference: Reference;
  layers: LayerPlan[];
}

export function resolveColor(scope: PanelScope, spec: ColorSpec | undefined): ColorSpec | undefined {
  if (spec === undefined || typeof spec === 'string' || isThreshold(spec) || !isByChoice(spec.colormap)) return spec;
  const by = spec.colormap;
  if (inputDef(scope.scene, by.input)?.kind !== 'choice') fail('panel', `the colormap is keyed on ${by.input}, which is not a choice`);
  const value = inputValue(scope, by.input);
  const name = typeof value === 'string' && Object.hasOwn(by.map, value) ? by.map[value] : undefined;
  if (name === undefined) fail('panel', `the colormap keyed on ${by.input} does not name a colormap for ${JSON.stringify(value)}`);
  return { ...spec, colormap: name };
}

export function shownCameraSpec(declared: Panel, shown: ShownPanel, wide = false): Camera {
  const spec: Camera = declared.camera ?? { kind: '2d', plane: 'xy' };
  const name = shownCamera(declared, shown);
  if (name === cameraName(declared.camera)) return wide || declaredWide(declared) === undefined ? spec : ({ ...spec, wide: undefined } as Camera);
  if (name === '3d') return { kind: '3d' };
  const [i, j] = planeAxes({ plane: name });
  const free = spec.kind === '2d' ? spec.aspect === 'free' : spec.stretch !== undefined && spec.stretch[i] !== spec.stretch[j];
  return free ? { kind: '2d', plane: name, aspect: 'free' } : { kind: '2d', plane: name };
}

const declaredWide = (declared: Panel) => (declared.camera?.kind === '3d' ? declared.camera.wide : undefined);

export function planPanel(scene: Scene, geometry: GeometryCache, state: State, pid: string): PanelPlan {
  const panel = state.panels[pid]!;
  const declared = scene.panels[panel.panel]!;
  if (isParameterPanel(declared)) fail('parameter-panel', `panel ${panel.panel} is a parameter panel, which is displayed without a camera`);
  const scope: PanelScope = { scene, state, panel };
  const display = displayFrame(scope, declared);
  const revolutions = clockRevolutions(scene.clock);
  const reference = panelReference(scope, declared, geometry.sets);
  const layers: LayerPlan[] = [];
  declared.layers.forEach((layer, index) => {
    if (!layerVisible(scope, layer)) return;
    if (layer.kind === 'trajectories') {
      const id = oneSet(scope, layer.sets);
      const set = id === null ? null : geometry.sets.get(id);
      const members = set === null ? [] : resolveMembers(scope, layer.members, set);
      const clock = layer.clock === undefined ? scene.clock : layerClock(scene.clock, layer.clock, geometry.frames, state.clock.channel);
      const channel = needsReading(layer, clock) ? (layer.clock === undefined ? state.clock.channel : clock.channels[0]!) : null;
      const readFrom = layer.read_from ?? 'own';
      if (readFrom !== 'own' && readFrom !== 'reference')
        fail('read-from', `a trajectories layer reads from ${JSON.stringify(readFrom)}, not own or reference`);
      if (set !== null && channel !== null && layer.clock === undefined && revolutions > 1 && !set.periodic)
        fail('revolutions', `a reading is taken on trajectory set ${set.id}, which is not periodic, and the clock has ${revolutions} revolutions`);
      const hl = layer.highlight;
      if (hl?.kernel !== undefined) {
        const sel = inputDef(scene, hl.input);
        if (sel?.kind !== 'parameter') fail('panel', `a highlight kernel needs a parameter input, and ${hl.input} is not one`);
      }
      const selected = set !== null && hl !== undefined ? parameterMember(scope, { input: hl.input }, set) : null;
      const highlight = selected !== null && members.includes(selected) ? selected : null;
      layers.push({ kind: 'trajectories', index, layer, set, members, highlight, selected, channel, color: resolveColor(scope, layer.color), readFrom, clock });
    } else if (layer.kind === 'arrow') {
      const id = oneSet(scope, layer.sets);
      const clock = layer.clock === undefined ? scene.clock : layerClock(scene.clock, layer.clock, geometry.frames, state.clock.channel);
      const channel = layer.clock === undefined ? state.clock.channel : clock.channels[0]!;
      layers.push({ kind: 'arrow', index, layer, set: id === null ? null : geometry.sets.get(id), channel, clock });
    } else if (layer.kind === 'inset_box') layers.push({ kind: 'inset_box', index, layer });
    else if (layer.kind === 'body') layers.push({ kind: 'body', index, layer });
    else if (layer.kind === 'points') {
      const id = oneSet(scope, layer.sets);
      const set = id === null ? null : geometry.sets.get(id);
      const members = set === null ? [] : resolveMembers(scope, layer.members, set);
      layers.push({ kind: 'points', index, layer, set, members, color: resolveColor(scope, layer.marker?.color) });
    } else if (layer.kind === 'label') {
      const id = labelSet(scope, layer);
      layers.push({ kind: 'label', index, layer, set: id === null ? null : geometry.sets.get(id) });
    } else if (layer.kind === 'morph') {
      layers.push({ kind: 'morph', index, layer });
    } else if (layer.kind === 'surface') {
      layers.push({ kind: 'surface', index, layer });
    } else if (layer.kind === 'stars') {
      layers.push({ kind: 'stars', index, layer });
    } else layers.push({ kind: layer.kind, index, layer });
  });
  const wide = declaredWide(declared);
  const camera = shownCameraSpec(declared, panel, wide !== undefined && inputValue(scope, wide.input) === true);
  return { declaredId: panel.panel, declared, camera, display, scope, reference, layers };
}

const layerSetId = (l: LayerPlan): string => (l.kind === 'trajectories' || l.kind === 'points' ? (l.set?.id ?? '') : '');

export function contentKey(plan: PanelPlan): string {
  return [plan.declaredId, plan.display, plan.reference?.set.id ?? '', ...plan.layers.map(layerSetId)].join('\0');
}

export function onlyShownChanged(prev: PanelPlan, plan: PanelPlan): boolean {
  if (prev.layers.length === 0 || prev.declaredId !== plan.declaredId || prev.display !== plan.display) return false;
  if ((prev.reference?.set.id ?? '') !== (plan.reference?.set.id ?? '')) return false;
  const ids = new Map(prev.layers.map((l) => [l.index, layerSetId(l)]));
  return plan.layers.every((l) => !ids.has(l.index) || ids.get(l.index) === layerSetId(l));
}

type Box6 = [number, number, number, number, number, number];

type Affine = Float64Array;

export function affineAt(frames: Frames, from: string, to: string, ctx: Context): Affine {
  const o = frames.transform([0, 0, 0], from, to, ctx);
  const probe = Math.max(1, Math.hypot(o[0], o[1], o[2]));
  const m = new Float64Array(12);
  for (let c = 0; c < 3; c++) {
    const e = frames.transform([c === 0 ? probe : 0, c === 1 ? probe : 0, c === 2 ? probe : 0], from, to, ctx);
    for (let r = 0; r < 3; r++) m[3 * r + c] = (e[r]! - o[r]!) / probe;
  }
  m.set(o, 9);
  return m;
}

export function referenceMatrix(
  env: LayerEnv,
  from: string,
  reference: NonNullable<Reference>,
  out = new THREE.Matrix4(),
  clock?: TrajectoryClock,
): THREE.Matrix4 {
  const { a, b, w } = referenceContexts(reference, referencePoint(env, reference, clock).at);
  const ma = affineAt(env.frames, from, env.display, a);
  const mb = affineAt(env.frames, from, env.display, b);
  const m = ma.map((x, i) => (1 - w) * x + w * mb[i]!);
  return out.set(m[0]!, m[1]!, m[2]!, m[9]!, m[3]!, m[4]!, m[5]!, m[10]!, m[6]!, m[7]!, m[8]!, m[11]!, 0, 0, 0, 1);
}

const REFERENCE_FIT_BUDGET = 4_000_000;
const BOX_CORNERS = 8;

function referenceFitBox(
  l: TrajectoryPlan & { set: SetData },
  reference: NonNullable<Reference>,
  display: string,
  geometry: GeometryCache,
  budget: number,
): Box6 {
  const frames = geometry.frames;
  const from = l.set.def.frame;
  const own = geometry.geometry(l.set.id, from);
  const revolutions = reference.set.periodic ? clockRevolutions(geometry.scene.clock) : 1;
  const mapVaries = frames.requirements(from, display).channels.size > 0;
  const m = mapVaries ? reference.set.count(reference.trajectory) : 1;
  let points = l.members.length === l.set.trajectories ? own.positions : Float64Array.from(l.members.flatMap((t) => [...own.trajectory(t, 0)]));
  const pointCount = points.length / 3;
  if (pointCount > BOX_CORNERS && pointCount * m * (mapVaries ? revolutions : 1) > budget) {
    const [x0, y0, z0, x1, y1, z1] = own.bounds();
    points = Float64Array.from([x0, y0, z0, x1, y0, z0, x0, y1, z0, x1, y1, z0, x0, y0, z1, x1, y0, z1, x0, y1, z1, x1, y1, z1]);
  }
  const box: Box6 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let revolution = 0; revolution < (mapVaries ? revolutions : 1); revolution++) {
    for (let i = 0; i < m; i++) {
      const a = affineAt(frames, from, display, { set: reference.set, trajectory: reference.trajectory, sample: i, shifted: false, revolution });
      for (let j = 0; j < points.length; j += 3) {
        const x = points[j]!;
        const y = points[j + 1]!;
        const z = points[j + 2]!;
        for (let r = 0; r < 3; r++) {
          const v = a[3 * r]! * x + a[3 * r + 1]! * y + a[3 * r + 2]! * z + a[9 + r]!;
          if (v < box[r]!) box[r] = v;
          if (v > box[r + 3]!) box[r + 3] = v;
        }
      }
    }
  }
  return box;
}

export function fitBox(plan: PanelPlan, geometry: GeometryCache, budget = REFERENCE_FIT_BUDGET): Box6 | null {
  let box: Box6 | null = null;
  for (const l of plan.layers) {
    if (l.kind !== 'trajectories' || l.set === null || l.members.length === 0 || l.layer.fit === false) continue;
    if (l.readFrom === 'reference' && plan.reference === null) continue;
    let parts: Box6[];
    if (l.readFrom === 'reference') parts = [referenceFitBox(l as TrajectoryPlan & { set: SetData }, plan.reference!, plan.display, geometry, budget)];
    else {
      const g = geometry.geometry(l.set.id, plan.display);
      parts = l.members.length === l.set.trajectories ? [g.bounds()] : l.members.map((t) => g.bounds(t));
    }
    for (const b of parts) {
      if (box === null) box = [...b];
      else for (let c = 0; c < 3; c++) ((box[c] = Math.min(box[c]!, b[c]!)), (box[c + 3] = Math.max(box[c + 3]!, b[c + 3]!)));
    }
  }
  return box;
}

const freeAspect = (cam: Camera): boolean => cam.kind === '2d' && cam.aspect === 'free';

const ROUNDING_OF_MAGNITUDE = 1e-9;
const FIT_MARGIN = 1.1;

export function orthoFit(box: THREE.Box3, cam: Camera, aspect: number): { center: THREE.Vector3; halfWidth: number; halfHeight: number } {
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-9);
  const { right, up } = cameraBasis(cam);
  const abs = (v: THREE.Vector3) => new THREE.Vector3(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
  const hw = cam.kind === '2d' ? size.dot(abs(right)) / 2 : radius;
  const hh = cam.kind === '2d' ? size.dot(abs(up)) / 2 : radius;
  const half = Math.max(hh, hw / aspect) * FIT_MARGIN;
  const halfHeight = half > 1e-12 ? half : Math.max(radius, 1);
  if (!freeAspect(cam)) return { center, halfWidth: halfHeight * aspect, halfHeight };
  const magnitude = (v: THREE.Vector3) => Math.max(Math.abs(box.min.dot(v)), Math.abs(box.max.dot(v)));
  const solid = (extent: number, m: number) => extent > 0 && extent > ROUNDING_OF_MAGNITUDE * m;
  return {
    center,
    halfWidth: solid(hw, magnitude(right)) ? hw * FIT_MARGIN : halfHeight * aspect,
    halfHeight: solid(hh, magnitude(up)) ? hh * FIT_MARGIN : halfHeight,
  };
}

export function kernelOpacity(floor: number, kernel: { width: number; opacity: number }, extent: number, d: number): number {
  const ratio = extent > 0 ? d / (kernel.width * extent) : 0;
  return Math.max(floor, kernel.opacity * Math.exp(-ratio * ratio));
}

export interface PlaneView {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  w: number;
  h: number;
  stepX: number;
  stepY: number;
}

export interface PanelPlane {
  view: PlaneView;
  rect: Rect;
  frame: string;
}

const TICK_SPACING_ACROSS = 110;
const TICK_SPACING_UP = 70;

export function planeView(camera: THREE.OrthographicCamera, cam: Camera & { kind: '2d' }, w: number, h: number): PlaneView {
  const { right, up } = cameraBasis(cam);
  const cx = camera.position.dot(right);
  const cy = camera.position.dot(up);
  const hw = (camera.right - camera.left) / (2 * camera.zoom);
  const hh = (camera.top - camera.bottom) / (2 * camera.zoom);
  return {
    x0: cx - hw,
    x1: cx + hw,
    y0: cy - hh,
    y1: cy + hh,
    w,
    h,
    stepX: niceStep(2 * hw, Math.max(3, w / TICK_SPACING_ACROSS)),
    stepY: niceStep(2 * hh, Math.max(3, h / TICK_SPACING_UP)),
  };
}

function multiples(a: number, b: number, step: number): number[] {
  const out: number[] = [];
  const k1 = Math.floor(b / step);
  for (let k = Math.ceil(a / step); k <= k1 && out.length < 1000; k++) out.push(k * step);
  return out;
}

function tickText(v: number, step: number): string {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return (Math.abs(v) < step * 1e-9 ? 0 : v).toFixed(decimals).replace('-', '−');
}

const tickWidth = (s: string): number => 7 * s.length - 3.5 * (s.split('.').length - 1);

type LabelMeasure = (font: string, text: string) => number;

let labelMeasure: LabelMeasure | null = null;
let labelFamily: string | null = null;
const labelWidths = new Map<string, number>();
const LABEL_WIDTHS_KEPT = 4096;

export function measureLabelsWith(measure: LabelMeasure | null, family: string | null): void {
  if (measure === labelMeasure && family === labelFamily) return;
  labelMeasure = measure;
  labelFamily = family;
  labelWidths.clear();
}

let measureContext: CanvasRenderingContext2D | null | undefined;

export const canvasLabelMeasure: LabelMeasure = (font, text) => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (measureContext === null) return (tickWidth(text) * Number(/([\d.]+)px/.exec(font)![1])) / 12;
  measureContext.font = font;
  return measureContext.measureText(text).width;
};

function labelWidth(text: PanelLabel['text'], size: number): number {
  return runsWidth(typeof text === 'string' ? labelRuns(text) : text, size, runWidth);
}

function runWidth(run: TextRun, size: number): number {
  if (labelMeasure === null || labelFamily === null) return (tickWidth(run.text) * size) / 12;
  const font = runFont(run, size, labelFamily);
  const key = `${font}\u0000${run.text}`;
  let w = labelWidths.get(key);
  if (w === undefined) {
    if (labelWidths.size >= LABEL_WIDTHS_KEPT) labelWidths.clear();
    w = labelMeasure(font, run.text);
    labelWidths.set(key, w);
  }
  return w;
}

export function labelBox(l: PanelLabel): [number, number, number, number] {
  const size = l.kind === 'title' ? 13 : 12;
  const along = labelWidth(l.text, size);
  const from = l.align === 'center' ? -along / 2 : l.align === 'end' ? -along : 0;
  return l.rotate ? [l.x - size / 2, l.y - from - along, l.x + size / 2, l.y - from] : [l.x + from, l.y - size / 2, l.x + from + along, l.y + size / 2];
}

export function layerLabelBox(layer: LabelLayer): [number, number, number, number] | null {
  const parts = typeof layer.text === 'string' ? [layer.text] : layer.text;
  const lines = parts
    .map((p) => (typeof p === 'string' ? p : 'sub' in p ? p.sub : 'sup' in p ? p.sup : ''))
    .join('')
    .split('\n');
  const size = layer.size ?? LABEL_SIZE;
  const w = (Math.max(...lines.map(tickWidth)) * size) / 12;
  if (w <= 0) return null;
  const [dx, dy] = layer.offset ?? [0, 0];
  const style = {
    size,
    align: layer.align ?? 'start',
    baseline: layer.baseline ?? 'middle',
    ...(layer.linespacing === undefined ? {} : { linespacing: layer.linespacing }),
  };
  const [left, top, , h] = linesRect(w, lines.length, dx!, dy!, style);
  const pad = layer.box === undefined ? 0 : (layer.box.pad ?? 4);
  return [left - pad, top - pad, left + w + pad, top + h + pad];
}

const withSuffix = (t: PanelLabel['text'], suffix: string): PanelLabel['text'] => (typeof t === 'string' ? t + suffix : [...t, ...labelRuns(suffix)]);

export function axisTitle(name: StaticText | undefined, unit: string | undefined): PanelLabel['text'] {
  if (name === undefined) return '';
  const t = typeof name === 'string' ? name : staticRuns(name);
  return unit && plainText(t) !== '' ? withSuffix(t, ` [${unit}]`) : t;
}

function boxesOverlap(a: readonly number[], b: readonly number[], clear = 0): boolean {
  return a[0]! - clear < b[2]! && b[0]! - clear < a[2]! && a[1]! - clear < b[3]! && b[1]! - clear < a[3]!;
}

export function labelsOverlap(a: PanelLabel, b: PanelLabel): boolean {
  return boxesOverlap(labelBox(a), labelBox(b));
}

const LABEL_REVEAL_HYSTERESIS = 2;

const TITLE_MIN_PANEL_SIZE = 160;

export const HALF_LINE_HEIGHT = 9;

export interface Clearance {
  header: number;
  readout?: number;
  strip?: number;
  bars: { right: number; top: number; width: number; height: number } | null;
  end?: [number, number, number, number] | null;
}

export function barsBox(c: Clearance, w: number): [number, number, number, number] | null {
  const b = c.bars;
  return b === null || b.width <= 0 || b.height <= 0 ? null : [w - b.right - b.width - 2, b.top - 2, w - b.right + 2, b.top + b.height + 2];
}

function labelLineBox(l: PanelLabel): [number, number, number, number] {
  const [ll, lt, lr, lb] = labelBox(l);
  const grow = l.rotate ? [HALF_LINE_HEIGHT - 6, 0] : [0, HALF_LINE_HEIGHT - 6];
  return [ll - grow[0]!, lt - grow[1]!, lr + grow[0]!, lb + grow[1]!];
}

export function labelOver(l: PanelLabel, box: [number, number, number, number]): boolean {
  return boxesOverlap(labelLineBox(l), box);
}

export function planeLabels(v: PlaneView, ticks: boolean, titles: [PanelLabel['text'], PanelLabel['text']] | null, top = 0, left = 0): PanelLabel[] {
  const out: PanelLabel[] = [];
  const sx = (x: number) => ((x - v.x0) / (v.x1 - v.x0)) * v.w;
  const sy = (y: number) => v.h - ((y - v.y0) / (v.y1 - v.y0)) * v.h;
  if (ticks) {
    const yTicks: PanelLabel[] = [];
    for (const y of multiples(v.y0, v.y1, v.stepY)) {
      const py = sy(y);
      if (py > Math.max(22, top + HALF_LINE_HEIGHT) && py < v.h - 44) yTicks.push({ text: tickText(y, v.stepY), x: 0, y: py, align: 'end', kind: 'tick' });
    }
    const column = left + Math.max(44, 22 + Math.max(0, ...yTicks.map((l) => tickWidth(plainText(l.text)))));
    for (const x of multiples(v.x0, v.x1, v.stepX)) {
      const px = sx(x);
      if (px > column + 12 && px < v.w - 16) out.push({ text: tickText(x, v.stepX), x: px, y: v.h - 28, align: 'center', kind: 'tick' });
    }
    for (const l of yTicks) out.push({ ...l, x: column });
  }
  if (titles !== null) {
    if (plainText(titles[0]) !== '' && v.h >= TITLE_MIN_PANEL_SIZE) out.push({ text: titles[0], x: v.w / 2, y: v.h - 10, align: 'center', kind: 'title' });
    if (plainText(titles[1]) !== '' && v.w >= TITLE_MIN_PANEL_SIZE)
      out.push({ text: titles[1], x: left + 10, y: v.h / 2, align: 'center', rotate: true, kind: 'title' });
  }
  return out;
}

export interface Draw {
  readonly key: string;
  readonly group: THREE.Group;
  extend(box: THREE.Box3): void;
  resize?(w: number, h: number): void;
  dispose(): void;
}

interface PassSpec {
  revolution: number;
  highlight: boolean;
  width: number;
  opacity: number;
}

interface TrajectorySource {
  ctx: DrawContext;
  set: SetData;
  geo: TrajectoryGeometry;
  display: string;
  readings: TrajectoryReadings;
  colorKey: string;
  coloring: Coloring;
  kernel: boolean;
  dist: Float32Array | null;
  distPairs: Float32Array | null;
  readonly shown: Shared;
}

function boundingSphere(positions: Float32Array): THREE.Sphere {
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (let a = 0; a < positions.length; a += 3) {
    const x = positions[a]!;
    const y = positions[a + 1]!;
    const z = positions[a + 2]!;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
    z1 = Math.max(z1, z);
  }
  return new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)).getBoundingSphere(new THREE.Sphere());
}

function sharedColoring(ctx: DrawContext, spec: ColorSpec | undefined, set: SetData): { key: string; coloring: Coloring } {
  const key = JSON.stringify([spec ?? null, ctx.theme.background], (_, v: unknown) => (typeof v === 'string' ? v + themed(v, ctx.theme) : v));
  return { key, coloring: ctx.shared.get(`coloring\0${set.id}\0${key}`, () => coloring(spec, set, ctx.theme)) };
}

class Pass {
  readonly holder = new THREE.Object3D();
  readonly mat: THREE.ShaderMaterial;
  readonly spec: PassSpec;
  private readonly src: TrajectorySource;
  private readonly wide: boolean;
  private obj: THREE.Mesh | THREE.LineSegments | null = null;
  private shown = '';

  constructor(src: TrajectorySource, spec: PassSpec, uniforms: Record<string, THREE.IUniform>) {
    this.src = src;
    this.spec = spec;
    this.wide = spec.width > 1;
    const own: Record<string, THREE.IUniform> = {
      ...uniforms,
      uRevolution: { value: spec.revolution },
      uSkip: { value: -1 },
      uSegBase: { value: 0 },
      uOpacity: { value: spec.opacity },
      uWidth: { value: spec.width },
      uKernel: { value: src.kernel && !spec.highlight ? 1 : 0 },
    };
    const defines: Record<string, string> = {};
    if (src.coloring.kind === 'sample') defines.USE_TRAJECTORY_COLOR = '';
    if (src.dist !== null) defines.DASH = '';
    this.mat = material(this.wide ? WIDE_VERTEX : NARROW_VERTEX, own, defines);
  }

  show(what: 'set' | number | null): void {
    this.mat.uniforms.uSegBase!.value = typeof what === 'number' ? this.src.set.start(what) - what : 0;
    const key = what === null ? '' : String(what);
    if (key === this.shown) return;
    this.clear();
    this.shown = key;
    if (what === null) return;
    const a = this.arrays(what);
    const build = () => (this.wide ? this.quads(what, a) : this.lines(what, a));
    const name = () => `${this.wide ? 'quads' : 'lines'}\0${Object.values(a).map((x) => x && keyOf(x))}`;
    const geometry = this.cache(what).get(name(), build);
    this.obj = this.wide ? new THREE.Mesh(geometry, this.mat) : new THREE.LineSegments(geometry, this.mat);
    this.obj.frustumCulled = false;
    this.obj.renderOrder = this.holder.parent?.renderOrder ?? 0;
    this.holder.add(this.obj);
  }

  private cache(what: 'set' | number): Shared {
    return what === 'set' ? this.src.ctx.shared : this.src.shown;
  }

  private arrays(what: 'set' | number): { pos: Float32Array; u: Float32Array; tr: Float32Array; col: Float32Array | null; dist: Float32Array | null } {
    const { ctx, set, geo, display, readings, coloring: c, colorKey, dist } = this.src;
    const revolution = this.spec.revolution;
    if (what === 'set') {
      return {
        pos: ctx.shared.get(`pos\0${set.id}\0${display}\0${geo.revolutionKey(revolution)}`, () => revolutionPairs(geo, revolution)),
        u: ctx.shared.get(`u\0${set.id}\0${readings.channel}`, () => pairReadings(set, readings.u)),
        tr: ctx.shared.get(`t\0${set.id}`, () => pairTrajectories(set)),
        col: c.kind === 'sample' ? ctx.shared.get(`c\0${set.id}\0${colorKey}`, () => pairs(set, c.rgb, 3)) : null,
        dist: dist === null ? null : (this.src.distPairs ?? ctx.shared.get(`d\0${set.id}\0${display}\0${keyOf(dist)}`, () => pairs(set, dist, 1))),
      };
    }
    const s = set.start(what);
    const m = set.count(what);
    const { shown, distPairs } = this.src;
    return {
      pos: shown.get(`pos\0${what}\0${geo.revolutionKey(revolution)}`, () => trajectoryRevolutionPairs(geo, what, revolution)),
      u: shown.get(`u\0${what}`, () => readingPairs(readings.u, s, m)),
      tr: shown.get(`t\0${what}`, () => new Float32Array(2 * (m - 1)).fill(what)),
      col: c.kind === 'sample' ? shown.get(`c\0${what}`, () => slicePairs(c.rgb, 3, s, m)) : null,
      dist:
        dist === null
          ? null
          : shown.get(`d\0${what}`, () => (distPairs !== null ? distPairs.subarray(2 * (s - what), 2 * (s - what + m - 1)) : slicePairs(dist, 1, s, m))),
    };
  }

  touchDist(): void {
    const g = this.obj?.geometry;
    if (g === undefined) return;
    for (const name of ['dist', 'distStart']) {
      const a = g.getAttribute(name);
      if (a instanceof THREE.InterleavedBufferAttribute) a.data.needsUpdate = true;
      else if (a !== undefined) a.needsUpdate = true;
    }
  }

  private lines(what: 'set' | number, a: ReturnType<Pass['arrays']>): THREE.BufferGeometry {
    const attr = (name: string, array: Float32Array, k: number) =>
      this.cache(what).get(`gl\0${name}\0${this.src.set.id}\0${keyOf(array)}`, () => new THREE.BufferAttribute(array, k));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', attr('position', a.pos, 3));
    g.boundingSphere = boundingSphere(a.pos);
    g.setAttribute('useg', attr('useg', a.u, 2));
    g.setAttribute('trajectory', attr('trajectory', a.tr, 1));
    if (a.col) g.setAttribute('tcolor', attr('tcolor', a.col, 3));
    if (a.dist) g.setAttribute('dist', attr('dist', a.dist, 1));
    return g;
  }

  private quads(what: 'set' | number, a: ReturnType<Pass['arrays']>): THREE.InstancedBufferGeometry {
    const buffer = (name: string, array: Float32Array, stride: number) =>
      this.cache(what).get(`gpu\0${name}\0${this.src.set.id}\0${keyOf(array)}`, () => new THREE.InstancedInterleavedBuffer(array, stride));
    const g = quadGeometry(this.cache(what));
    const pos = buffer('pos', a.pos, 6);
    g.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(pos, 3, 0));
    g.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(pos, 3, 3));
    g.setAttribute('useg', new THREE.InterleavedBufferAttribute(buffer('u', a.u, 4), 2, 0));
    g.setAttribute('trajectory', new THREE.InterleavedBufferAttribute(buffer('t', a.tr, 2), 1, 0));
    if (a.col) {
      const col = buffer('c', a.col, 6);
      g.setAttribute('colorStart', new THREE.InterleavedBufferAttribute(col, 3, 0));
      g.setAttribute('colorEnd', new THREE.InterleavedBufferAttribute(col, 3, 3));
    }
    if (a.dist) {
      const d = buffer('d', a.dist, 2);
      g.setAttribute('distStart', new THREE.InterleavedBufferAttribute(d, 1, 0));
      g.setAttribute('distEnd', new THREE.InterleavedBufferAttribute(d, 1, 1));
    }
    g.instanceCount = a.pos.length / 6;
    return g;
  }

  private clear(): void {
    if (this.obj === null) return;
    this.holder.remove(this.obj);
    this.obj = null;
  }

  dispose(): void {
    this.clear();
    this.mat.dispose();
  }
}

const arrayIds = new WeakMap<Float32Array, number>();
let nextId = 0;
function keyOf(a: Float32Array): number {
  let id = arrayIds.get(a);
  if (id === undefined) {
    id = nextId++;
    arrayIds.set(a, id);
  }
  return id;
}

const PIECE_FLOATS = 18;

class Pieces {
  readonly mesh: THREE.Mesh;
  private buffer: THREE.InstancedInterleavedBuffer;
  private readonly mat: THREE.ShaderMaterial;
  n = 0;

  constructor(capacity: number, resolution: THREE.IUniform, dash: Record<string, THREE.IUniform> | null = null) {
    this.mat = material(PIECE_VERTEX, { uResolution: resolution, ...(dash ?? {}) }, dash === null ? {} : { DASH: '' });
    this.buffer = this.allocate(capacity);
    this.mesh = new THREE.Mesh(this.geometry(), this.mat);
    this.mesh.frustumCulled = false;
  }

  private allocate(capacity: number): THREE.InstancedInterleavedBuffer {
    const b = new THREE.InstancedInterleavedBuffer(new Float32Array(PIECE_FLOATS * Math.max(1, capacity)), PIECE_FLOATS);
    b.setUsage(THREE.DynamicDrawUsage);
    return b;
  }

  private geometry(): THREE.InstancedBufferGeometry {
    const g = quadGeometry();
    const b = this.buffer;
    g.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(b, 3, 0));
    g.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(b, 3, 3));
    g.setAttribute('colorStart', new THREE.InterleavedBufferAttribute(b, 4, 6));
    g.setAttribute('colorEnd', new THREE.InterleavedBufferAttribute(b, 4, 10));
    g.setAttribute('widthStart', new THREE.InterleavedBufferAttribute(b, 1, 14));
    g.setAttribute('widthEnd', new THREE.InterleavedBufferAttribute(b, 1, 15));
    g.setAttribute('distStart', new THREE.InterleavedBufferAttribute(b, 1, 16));
    g.setAttribute('distEnd', new THREE.InterleavedBufferAttribute(b, 1, 17));
    g.instanceCount = 0;
    return g;
  }

  begin(count: number): Float32Array {
    if (PIECE_FLOATS * count > this.buffer.array.length) {
      this.mesh.geometry.dispose();
      this.buffer = this.allocate(2 * count);
      this.mesh.geometry = this.geometry();
    }
    this.n = 0;
    return this.buffer.array as Float32Array;
  }

  end(): void {
    (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, PIECE_FLOATS * this.n);
    this.buffer.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

interface Kernel {
  parameter: string;
  width: number;
  opacity: number;
  values: ArrayLike<number>;
  extent: number;
}

function kernelOf(ctx: DrawContext, layer: TrajectoriesLayer, set: SetData): Kernel | null {
  const k = layer.highlight?.kernel;
  if (k === undefined) return null;
  const sel = inputDef(ctx.scene, layer.highlight!.input);
  if (sel?.kind !== 'parameter' || sel.parameter === undefined) return null;
  const values = set.parameter(sel.parameter, 'panel');
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) ((lo = Math.min(lo, values[i]!)), (hi = Math.max(hi, values[i]!)));
  return { parameter: sel.parameter, width: k.width, opacity: k.opacity, values, extent: hi >= lo ? hi - lo : 0 };
}

export function dashRestarts(
  xy: ArrayLike<number>,
  dist: ArrayLike<number>,
  from: number,
  count: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  out: { [i: number]: number },
  at: number,
): void {
  let restart = count > 0 ? dist[from]! : 0;
  let wasInside = false;
  for (let i = 0; i + 1 < count; i++) {
    const ax = xy[2 * (from + i)]!;
    const ay = xy[2 * (from + i) + 1]!;
    const dx = xy[2 * (from + i + 1)]! - ax;
    const dy = xy[2 * (from + i + 1) + 1]! - ay;
    let t0 = 0;
    let t1 = 1;
    let crosses = true;
    for (const [q, r] of [
      [-dx, ax - x0],
      [dx, x1 - ax],
      [-dy, ay - y0],
      [dy, y1 - ay],
    ] as const) {
      if (q === 0) {
        if (r < 0) crosses = false;
      } else {
        const t = r / q;
        if (q < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    const inside = crosses && t0 <= t1;
    if (inside && (t0 > 0 || !wasInside)) {
      const d0 = dist[from + i]!;
      restart = d0 + t0 * (dist[from + i + 1]! - d0);
    }
    out[at + i] = restart;
    wasInside = inside && t1 >= 1;
  }
}

const TEXELS_PER_ROW = 2048;

function trajectoryTexture(trajectories: number): { data: Float32Array; texture: THREE.DataTexture; width: number } {
  const width = Math.min(Math.max(trajectories, 1), TEXELS_PER_ROW);
  const height = Math.ceil(Math.max(trajectories, 1) / width);
  const data = new Float32Array(4 * width * height);
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { data, texture, width };
}

function screenArclengths(xy: Float64Array, out: Float32Array, s: number, n: number): boolean {
  let d = 0;
  let changed = out[s] !== 0;
  out[s] = 0;
  for (let i = s + 1; i < s + n; i++) {
    d += Math.hypot(xy[2 * i]! - xy[2 * i - 2]!, xy[2 * i + 1]! - xy[2 * i - 1]!);
    const v = Math.fround(d);
    if (out[i] !== v) {
      out[i] = v;
      changed = true;
    }
  }
  return changed;
}

function arclengths(set: SetData, pos: ArrayLike<number>, up = 1, ratio = 1, out: Float32Array = new Float32Array(set.samples)): Float32Array {
  const k = [1, 1, 1];
  k[up] = ratio;
  for (let t = 0; t < set.trajectories; t++) {
    const s = set.start(t);
    let d = 0;
    out[s] = 0;
    for (let i = 1; i < set.count(t); i++) {
      const a = 3 * (s + i - 1);
      const b = 3 * (s + i);
      d += Math.hypot(k[0]! * (pos[b]! - pos[a]!), k[1]! * (pos[b + 1]! - pos[a + 1]!), k[2]! * (pos[b + 2]! - pos[a + 2]!));
      out[s + i] = d;
    }
  }
  return out;
}

const besideScratch = new THREE.Vector3();

export function apartness(pixels: number, size: number): number {
  return smoothstep(pixels / size - 1);
}

type PixelsFrom = (at: THREE.Vector3) => number;

function roomFor(size: number, around: number): number {
  return Math.min(1, around / (MARKS_AROUND_A_BODY * size));
}

export class MarkerSprites {
  readonly points: THREE.Points;
  private readonly material: THREE.PointsMaterial;
  private readonly marker: Marker;
  private readonly tinted: boolean;
  private texSize = 0;
  private texEdge = -1;
  private edgeWidth: number | undefined;
  private atScaleOne = 0;
  scale = 1;
  shape = 0;

  constructor(marker: Marker, size: number, tinted: boolean) {
    this.marker = marker;
    this.edgeWidth = typeof marker.edge_width === 'number' ? marker.edge_width : undefined;
    this.tinted = tinted;
    this.material = new THREE.PointsMaterial({
      size,
      sizeAttenuation: false,
      vertexColors: tinted,
      transparent: true,
      alphaTest: 0.01,
      depthTest: false,
      depthWrite: false,
    });
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.material);
    this.points.frustumCulled = false;
    this.grow(1);
    this.setSize(size);
  }

  setSize(size: number, edgeWidth = this.edgeWidth): void {
    this.edgeWidth = edgeWidth;
    const marker: Marker = { ...this.marker, edge_width: edgeWidth };
    this.shape = size;
    this.atScaleOne = size + markerStroke(marker, size);
    this.material.size = this.atScaleOne * this.scale;
    const want = Math.max(1, size);
    const edge = edgeWidth ?? 0;
    if (Math.abs(want / Math.max(this.texSize, 1e-9) - 1) > 0.05 || Math.abs(edge - this.texEdge) > 0.05 * Math.max(edge, 0.5)) {
      this.texSize = want;
      this.texEdge = edge;
      this.material.map?.dispose();
      const t = new THREE.CanvasTexture(markerCanvas(this.tinted ? { ...marker, color: undefined } : marker, want));
      t.needsUpdate = true;
      this.material.map = t;
      this.material.needsUpdate = true;
    }
  }

  setOpacity(opacity: number): void {
    this.material.opacity = opacity;
  }

  setScale(scale: number): void {
    this.scale = scale;
    this.material.size = this.atScaleOne * scale;
  }

  grow(n: number): void {
    const have = this.points.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (have !== undefined && have.count >= n) return;
    this.points.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(HEAD_COLOR_FLOATS * n).fill(1), HEAD_COLOR_FLOATS).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.points.geometry = g;
  }

  get position(): THREE.BufferAttribute {
    return this.points.geometry.getAttribute('position') as THREE.BufferAttribute;
  }

  get color(): THREE.BufferAttribute {
    return this.points.geometry.getAttribute('color') as THREE.BufferAttribute;
  }

  get radius(): number {
    return this.material.size / 2;
  }

  get shown(): boolean {
    return this.points.visible && this.material.opacity > 0;
  }

  show(n: number): void {
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
    this.points.geometry.setDrawRange(0, n);
    this.points.visible = n > 0;
  }

  each(visit: (at: THREE.Vector3, i: number) => void): void {
    const n = this.points.geometry.drawRange.count;
    for (let i = 0; i < n; i++) visit(besideScratch.fromBufferAttribute(this.position, i).add(this.points.position), i);
  }

  fadeEach(opacityOf: PixelsFrom): void {
    const { color } = this;
    let shown = false;
    this.each((at, i) => {
      const opacity = opacityOf(at);
      shown ||= opacity > 0;
      if (color.getW(i) === Math.fround(opacity)) return;
      color.setW(i, opacity);
      color.needsUpdate = true;
    });
    this.points.visible = shown;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.material.map?.dispose();
    this.material.dispose();
  }
}

function headMarker(layer: TrajectoriesLayer): Marker & { glow?: { channel: string; color?: string; size?: number; opacity?: number } } {
  const head = layer.head;
  return typeof head === 'object' && head !== null ? (head as Marker) : {};
}

export class TrajectoryDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  private readonly src: TrajectorySource;
  private readonly layer: TrajectoriesLayer;
  private readonly set: SetData;
  private readonly geo: TrajectoryGeometry;
  private readonly clocks: TrajectoryReadings | null;
  private readonly clock: Clock;
  private readonly spec: RevealSpec;
  private readonly color: ColorSpec | undefined;
  private readonly width: number;
  private readonly hiWidth: number;
  private readonly opacity: number;
  private readonly hiOpacity: number;
  private readonly fraction: number;
  private readonly taperWidth: number;
  private readonly taperOpacity: number;
  private readonly kernel: Kernel | null;
  private readonly ranges: ReturnType<typeof trajectoryTexture>;
  private readonly alphas: ReturnType<typeof trajectoryTexture> | null;
  private readonly dashFrom: ReturnType<typeof trajectoryTexture> | null;
  private dashScreen = new Float64Array(0);
  private readonly dashPlaced = new Float64Array(24).fill(NaN);
  private dashMembers: readonly number[] | null = null;
  private dashDist: Float32Array | null = null;
  private restartOut: number[] = [];
  private readonly resolution: THREE.IUniform<THREE.Vector2> = { value: new THREE.Vector2(1, 1) };
  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly baseHolder = new THREE.Object3D();
  private readonly hiHolder = new THREE.Object3D();
  private readonly anchor = new THREE.Vector3();
  private readonly unanchored = new Float64Array(3);
  private readonly inverse = new THREE.Matrix4();
  private readonly passes = new Map<string, Pass>();
  private readonly pieces: Pieces;
  private heads: MarkerSprites | null = null;
  private readonly headMembers: number[] = [];
  private glow: MarkerSprites | null = null;
  private readonly headSize: number;
  private readonly headColor: Rgb | null;
  private fill: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private fillBuffer = new Float32Array(0);
  private readonly drawsLine: boolean;
  private readonly flatMark: number;
  private readonly keyframed: boolean;
  private members: number[] = [];
  private highlight: number | null = null;
  private selected: number | null = null;
  private baseWhat: 'set' | number | null = null;
  private skip = -1;
  private filled = false;
  readonly referenceContext: boolean;
  private readonly geometry: GeometryCache;

  constructor(ctx: DrawContext, plan: TrajectoryPlan & { set: SetData }, display: string, key: string) {
    this.key = key;
    this.geometry = ctx.geometry;
    const set = plan.set;
    const layer = plan.layer;
    this.set = set;
    this.layer = layer;
    this.clock = plan.clock;
    this.referenceContext = plan.readFrom === 'reference';
    if (this.referenceContext) this.group.matrixAutoUpdate = false;
    this.geo = ctx.geometry.geometry(set.id, this.referenceContext ? set.def.frame : display);
    this.clocks = plan.channel === null ? null : ctx.geometry.readings(set.id, plan.channel);
    const readings = this.clocks ?? ctx.geometry.readings(set.id, INDEX_CHANNEL);
    this.spec = revealSpec(layer, set.periodic, clockRevolutions(plan.clock));
    this.color = plan.color;
    const { key: colorKey, coloring: color } = sharedColoring(ctx, plan.color, set);
    this.kernel = kernelOf(ctx, layer, set);
    this.drawsLine = layer.line !== false;
    this.flatMark = layer.group_opacity === true ? (plan.index % 255) + 1 : 0;
    const dashed = layer.dash !== undefined && this.drawsLine;
    this.src = {
      ctx,
      set,
      geo: this.geo,
      display: this.geo.frame,
      readings,
      colorKey,
      coloring: color,
      kernel: this.kernel !== null,
      dist: dashed ? ctx.shared.get(`dist\0${set.id}\0${this.geo.frame}`, () => arclengths(set, this.geo.positions)) : null,
      distPairs: null,
      shown: new Shared(),
    };
    this.width = layer.width ?? 1;
    this.hiWidth = layer.highlight?.width ?? this.width;
    this.opacity = typeof layer.opacity === 'number' ? layer.opacity : 1;
    this.hiOpacity = layer.highlight?.opacity ?? 1;
    this.fraction = this.spec.reveal === 'trail' ? this.spec.revolutions * this.spec.fraction : 0;
    this.taperWidth = layer.trail?.taper?.width ?? DEFAULT_TAPER_WIDTH;
    this.taperOpacity = layer.trail?.taper?.opacity ?? DEFAULT_TAPER_OPACITY;
    const marker = themedMarker(headMarker(layer), ctx.theme);
    this.keyframed =
      typeof layer.opacity === 'object' || typeof marker.size === 'object' || typeof marker.opacity === 'object' || typeof marker.edge_width === 'object';

    this.ranges = trajectoryTexture(set.trajectories);
    for (let t = 0; t < set.trajectories; t++) this.ranges.data.set(EMPTY_RANGE, 4 * t);
    this.alphas = this.kernel === null ? null : trajectoryTexture(set.trajectories);
    const dash = dashed ? { uPixels: { value: 1 }, uDash: { value: new THREE.Vector2(layer.dash![0], layer.dash![1]) } } : null;
    this.dashFrom = dashed ? trajectoryTexture(Math.max(1, set.samples - set.trajectories)) : null;
    this.uniforms = {
      uRanges: { value: this.ranges.texture },
      uAlphas: { value: (this.alphas ?? this.ranges).texture },
      uRangesWidth: { value: this.ranges.width },
      uColor: { value: new THREE.Vector3(...(color.kind === 'constant' ? color.rgb : [1, 1, 1])) },
      uResolution: this.resolution,
      uFraction: { value: this.fraction },
      uTaperWidth: { value: this.taperWidth },
      uTaperOpacity: { value: this.fraction > 0 ? this.taperOpacity : 1 },
      uFade: { value: 1 },
      uAnchor: { value: this.anchor },
      ...(dash ?? {}),
      ...(this.dashFrom === null ? {} : { uDashFrom: { value: this.dashFrom.texture }, uDashWidth: { value: this.dashFrom.width } }),
    };
    if (layer.fill !== undefined) {
      const f = layer.fill;
      const rgb = hexRgb(
        f.color !== undefined
          ? themed(f.color, ctx.theme)
          : color.kind === 'constant'
            ? `#${new THREE.Color(...color.rgb).getHexString()}`
            : ctx.theme.foreground,
      );
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(...rgb),
        transparent: true,
        opacity: f.opacity ?? 0.25,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.fill = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      this.fill.frustumCulled = false;
      this.group.add(this.fill);
    }
    this.group.add(this.baseHolder, this.hiHolder);

    this.pieces = new Pieces(2 * Math.min(set.trajectories, 64), this.resolution, dash);
    if (this.flatMark > 0) flatten(this.pieces.mesh.material as THREE.Material, this.flatMark);
    this.group.add(this.pieces.mesh);

    this.headSize = typeof marker.size === 'number' ? marker.size : HEAD_SIZE;
    this.headColor = marker.color !== undefined ? hexRgb(marker.color) : null;
    if (hasHead(layer)) {
      if (marker.glow !== undefined) {
        const g = marker.glow;
        this.glow = new MarkerSprites({ shape: 'disc', color: colorCode(g.color ?? '#d62728', ctx.theme) }, g.size ?? 2.4 * this.headSize, false);
        this.glow.setOpacity(g.opacity ?? 0.35);
        this.group.add(this.glow.points);
      }
      this.heads = new MarkerSprites(marker, this.headSize, marker.color === undefined || layer.beside !== undefined);
      this.group.add(this.heads.points);
    }
  }

  resize(w: number, h: number): void {
    this.resolution.value.set(Math.max(1, w), Math.max(1, h));
  }

  private dashRatio = 1;

  setPixels(across: number, up: number): boolean {
    const s = this.src;
    if (this.uniforms.uPixels === undefined || s.dist === null) return false;
    this.uniforms.uPixels.value = across;
    const ratio = up / Math.max(across, 1e-12);
    if (!(Math.abs(ratio / this.dashRatio - 1) > 0.01)) return false;
    this.dashRatio = ratio;
    if (s.distPairs === null) {
      s.dist = arclengths(this.set, this.geo.positions, this.planeAxes[1], ratio);
      s.distPairs = pairs(this.set, s.dist, 1);
    } else {
      arclengths(this.set, this.geo.positions, this.planeAxes[1], ratio, s.dist);
      s.ctx.shared.touch(pairs(this.set, s.dist, 1, s.distPairs));
    }
    this.dropPasses();
    this.filled = false;
    return true;
  }

  private colorAt(t: number, v: Vertex, out: Float32Array, o: number): void {
    const c = this.src.coloring;
    if (c.kind === 'constant') {
      out.set(c.rgb, o);
      return;
    }
    const s = this.set.start(t);
    if ('sample' in v) {
      for (let k = 0; k < 3; k++) out[o + k] = c.rgb[3 * (s + v.sample) + k]!;
      return;
    }
    for (let k = 0; k < 3; k++) out[o + k] = (1 - v.w) * c.rgb[3 * (s + v.k) + k]! + v.w * c.rgb[3 * (s + v.k + 1) + k]!;
  }

  private distAt(t: number, v: Vertex): number {
    const d = this.src.dist;
    if (d === null) return 0;
    const s = this.set.start(t);
    const k = 'sample' in v ? Math.min(v.sample, this.set.count(t) - 2) : v.k;
    const from = this.dashFrom?.data[4 * (s - t + Math.max(0, k))] ?? 0;
    if ('sample' in v) return d[s + v.sample]! - from;
    return (1 - v.w) * d[s + v.k]! + v.w * d[s + v.k + 1]! - from;
  }

  placeDash(camera: THREE.Camera, rect: { x: number; y: number; w: number; h: number }, width: number, height: number, margin: number, screen = false): void {
    const from = this.dashFrom;
    if (from === null || this.src.dist === null) return;
    if (screen && this.src.distPairs === null) return;
    const dist = this.src.dist;
    camera.updateMatrixWorld();
    this.group.updateWorldMatrix(true, false);
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.group.matrixWorld);
    const e = m.elements;
    const key = [...e, rect.x, rect.y, rect.w, rect.h, width, height, margin, screen ? 1 : 0];
    if (this.dashMembers === this.members && this.dashDist === dist && key.every((v, i) => v === this.dashPlaced[i])) return;
    this.dashPlaced.set(key);
    this.dashMembers = this.members;
    this.dashDist = dist;
    const pos = this.geo.positions;
    if (this.dashScreen.length < 2 * this.set.samples) this.dashScreen = new Float64Array(2 * this.set.samples);
    const xy = this.dashScreen;
    let changed = false;
    let measured = false;
    for (const t of this.members) {
      const s = this.set.start(t);
      const n = this.set.count(t);
      for (let i = s; i < s + n; i++) {
        const x = pos[3 * i]!;
        const y = pos[3 * i + 1]!;
        const z = pos[3 * i + 2]!;
        const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
        const nx = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w;
        const ny = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w;
        xy[2 * i] = rect.x + ((nx + 1) / 2) * rect.w;
        xy[2 * i + 1] = rect.y + ((1 - ny) / 2) * rect.h;
      }
      const at = s - t;
      if (screen) measured ||= screenArclengths(xy, dist, s, n);
      dashRestarts(xy, dist, s, n, -margin, -margin, width + margin, height + margin, this.restartOut, 0);
      for (let j = 0; j + 1 < n; j++) {
        const v = this.restartOut[j]!;
        if (from.data[4 * (at + j)] !== v) {
          from.data[4 * (at + j)] = v;
          changed = true;
        }
      }
    }
    if (changed) from.texture.needsUpdate = true;
    if (measured) {
      this.src.ctx.shared.touch(pairs(this.set, dist, 1, this.src.distPairs!));
      for (const p of this.passes.values()) p.touchDist();
    }
  }

  nearest(
    camera: THREE.Camera,
    rect: Rect,
    x: number,
    y: number,
    reach: number,
    seen: (at: THREE.Vector3) => boolean,
    heads = !this.drawsLine,
  ): { member: number; distance: number } | null {
    if (!this.group.visible) return null;
    this.baseHolder.updateWorldMatrix(true, false);
    const e = TO_CLIP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.baseHolder.matrixWorld).elements;
    let best = reach;
    let found = -1;
    if (heads) {
      const buf = this.heads?.position.array;
      if (buf === undefined) return null;
      this.headMembers.forEach((t, i) => {
        if (!onScreen(e, buf[3 * i]!, buf[3 * i + 1]!, buf[3 * i + 2]!, rect)) return;
        const d = Math.hypot(x - ON_SCREEN.x, y - ON_SCREEN.y);
        const at = d < best ? this.headAt(t) : null;
        if (at === null || !seen(at)) return;
        best = d;
        found = t;
      });
      return found < 0 ? null : { member: found, distance: best };
    }
    const { x: ax, y: ay, z: az } = this.anchor;
    for (const t of this.members) {
      const buf = this.geo.ensure(t, 0);
      const s = this.set.start(t);
      const n = this.set.count(t);
      let px = NaN;
      let py = NaN;
      for (let i = 0; i < n; i++) {
        const o = 3 * (s + i);
        if (!onScreen(e, buf[o]! - ax, buf[o + 1]! - ay, buf[o + 2]! - az, rect)) {
          px = NaN;
          continue;
        }
        const { x: sx, y: sy } = ON_SCREEN;
        const d = Number.isNaN(px) ? Math.hypot(x - sx, y - sy) : segmentDistance(x, y, px, py, sx, sy);
        if (d < best) {
          best = d;
          found = t;
        }
        px = sx;
        py = sy;
      }
    }
    return found < 0 ? null : { member: found, distance: best };
  }

  headAt(member: number): THREE.Vector3 | null {
    const k = this.headMembers.indexOf(member);
    if (k < 0 || this.heads === null || !this.heads.shown || this.heads.color.getW(k) === 0 || !this.group.visible) return null;
    this.baseHolder.updateWorldMatrix(true, false);
    return new THREE.Vector3().fromBufferAttribute(this.heads.position, k).applyMatrix4(this.baseHolder.matrixWorld);
  }

  get headRadius(): number {
    return this.heads?.radius ?? 0;
  }

  get labels(): readonly string[] | undefined {
    return this.set.def.labels;
  }

  get setId(): string {
    return this.set.id;
  }

  screenDist(): boolean {
    const s = this.src;
    if (s.dist === null || s.distPairs !== null) return false;
    s.dist = new Float32Array(this.set.samples);
    s.distPairs = pairs(this.set, s.dist, 1);
    this.dropPasses();
    this.filled = false;
    return true;
  }

  private fillKernel(): void {
    const k = this.kernel;
    if (k === null || this.alphas === null) return;
    const centre = this.selected === null ? null : k.values[this.selected]!;
    for (let t = 0; t < this.set.trajectories; t++) {
      this.alphas.data[4 * t] = centre === null ? this.opacity : kernelOpacity(this.opacity, k, k.extent, Math.abs(k.values[t]! - centre));
    }
    this.alphas.texture.needsUpdate = true;
  }

  private dropPasses(): void {
    for (const p of this.passes.values()) {
      p.holder.removeFromParent();
      p.dispose();
    }
    this.passes.clear();
    this.src.shown.clear();
  }

  private showPass(p: Pass): void {
    p.show(p.spec.highlight ? this.highlight : this.baseWhat);
    p.mat.uniforms.uSkip!.value = p.spec.highlight ? -1 : this.skip;
  }

  private pass(revolution: number, highlight: boolean): Pass {
    const key = `${highlight ? 'h' : 'b'}${revolution}`;
    let p = this.passes.get(key);
    if (p === undefined) {
      p = new Pass(
        this.src,
        { revolution, highlight, width: highlight ? this.hiWidth : this.width, opacity: highlight ? this.hiOpacity : this.opacity },
        this.uniforms,
      );
      if (this.flatMark > 0 && !highlight) flatten(p.mat, this.flatMark);
      (highlight ? this.hiHolder : this.baseHolder).add(p.holder);
      this.passes.set(key, p);
      this.showPass(p);
    }
    return p;
  }

  private syncPasses(base: [number, number], hi: [number, number]): void {
    for (const p of this.passes.values()) p.holder.visible = false;
    if (!this.drawsLine) return;
    if (this.baseWhat !== null) for (let revolution = base[0]; revolution <= base[1]; revolution++) this.pass(revolution, false).holder.visible = true;
    if (this.highlight !== null) for (let revolution = hi[0]; revolution <= hi[1]; revolution++) this.pass(revolution, true).holder.visible = true;
  }

  get isStatic(): boolean {
    return this.clocks === null && !this.referenceContext && !this.keyframed && this.layer.beside === undefined;
  }

  zoomOut(zoom: number): void {
    if (this.heads === null) return;
    const scale = Math.max(Math.min(1, zoom), Math.min(1, SMALLEST_ZOOMED_OUT_HEAD / this.heads.shape));
    this.heads.setScale(scale);
    this.glow?.setScale(scale);
  }

  get beside(): string | undefined {
    return this.layer.beside;
  }

  farthest(pixelsFrom: PixelsFrom): number {
    let pixels = 0;
    this.heads?.each((at) => (pixels = Math.max(pixels, pixelsFrom(at.applyMatrix4(this.group.matrix)))));
    return pixels;
  }

  standApart(pixelsFrom: PixelsFrom, around: number): void {
    if (this.heads === null) return;
    const room = roomFor(this.heads.shape, around);
    this.heads.setScale(Math.min(this.heads.scale, room));
    this.heads.fadeEach((at) => apartness(2 * room, 1) * apartness(pixelsFrom(at.applyMatrix4(this.group.matrix)), this.heads!.shape));
  }

  place(env: LayerEnv, reference: Reference): void {
    this.group.visible = reference !== null;
    if (reference === null) return;
    referenceMatrix(env, this.set.def.frame, reference, this.group.matrix, this.geometry.readings(reference.set.id, env.channel).clocks[reference.trajectory]);
    this.group.matrixWorldNeedsUpdate = true;
    const origin = this.inverse.copy(this.group.matrix).invert().elements;
    const [x, y, z] = [origin[12]!, origin[13]!, origin[14]!].map(Math.fround);
    if (x === this.anchor.x && y === this.anchor.y && z === this.anchor.z) return;
    this.anchor.set(x!, y!, z!);
    for (const o of [this.baseHolder, this.hiHolder, this.pieces.mesh, this.heads?.points, this.glow?.points]) o?.position.copy(this.anchor);
    this.filled = false;
  }

  private anchoredVertex(t: number, v: Vertex, out: Float32Array, o: number): void {
    const p = this.unanchored;
    this.geo.vertex(t, v, p);
    out[o] = p[0]! - this.anchor.x;
    out[o + 1] = p[1]! - this.anchor.y;
    out[o + 2] = p[2]! - this.anchor.z;
  }

  private fade(s: number): number {
    const layer = this.layer;
    const fade = typeof layer.opacity === 'object' ? opacityAt(layer.opacity, s) : 1;
    this.uniforms.uFade!.value = fade;
    const marker = headMarker(layer);
    this.heads?.setOpacity(fade * opacityAt(marker.opacity, s));
    if (this.heads !== null && (typeof marker.size === 'object' || typeof marker.edge_width === 'object'))
      this.heads.setSize(sizeAt(marker.size, s, HEAD_SIZE), marker.edge_width === undefined ? undefined : numberAt(marker.edge_width, s, 0));
    if (this.glow !== null) this.glow.setOpacity(fade * opacityAt(marker.opacity, s) * (marker.glow?.opacity ?? 0.35));
    if (this.fill !== null) this.fill.material.opacity = fade * (layer.fill?.opacity ?? 0.25);
    return fade;
  }

  update(plan: TrajectoryPlan, scene: Scene, q: number): boolean {
    const s = timeAt(scene.clock, q);
    const fadeNow = this.fade(s);
    const h = plan.highlight;
    const changed =
      plan.members.length !== this.members.length ||
      plan.members.some((t, i) => t !== this.members[i]) ||
      h !== this.highlight ||
      plan.selected !== this.selected;
    if (changed) {
      const single = plan.layer.members !== 'all' && plan.members.length === 1 ? plan.members[0]! : -1;
      this.members = plan.members;
      const baseWhat = single >= 0 ? (single === h ? null : single) : plan.members.length > 0 ? 'set' : null;
      if (h !== this.highlight || baseWhat !== this.baseWhat) this.src.shown.clear();
      this.highlight = h;
      this.selected = plan.selected;
      this.baseWhat = baseWhat;
      this.skip = single < 0 && h !== null ? h : -1;
      for (const p of this.passes.values()) this.showPass(p);
      for (let t = 0; t < this.set.trajectories; t++) this.ranges.data.set(EMPTY_RANGE, 4 * t);
      this.fillKernel();
      this.heads?.grow(plan.members.length);
      this.glow?.grow(plan.members.length);
      this.filled = false;
    }
    if (this.clocks === null && this.filled) return false;
    const P = this.pieces.begin(this.drawsLine ? (this.set.lagrange ? 4 + HEAD_POINTS : 2) * plan.members.length : 0);
    const hp = this.heads?.position;
    const hc = this.heads?.color;
    const gp = this.glow?.position;
    const glowChannel = headMarker(this.layer).glow?.channel;
    const glowValues = glowChannel === undefined ? null : this.set.channel(glowChannel, 'panel');
    let heads = 0;
    let glows = 0;
    const base: [number, number] = [Infinity, -Infinity];
    const hi: [number, number] = [Infinity, -Infinity];
    const fillVerts: number[] = [];
    for (const t of plan.members) {
      const tc = this.clocks?.clocks[t] ?? null;
      const rev = revealTrajectory(tc, this.clock, q, this.spec, Math.fround);
      this.ranges.data.set(rev.range, 4 * t);
      const isHi = t === h;
      if (rev.revolutions !== null) {
        const r = isHi ? hi : base;
        r[0] = Math.min(r[0], rev.revolutions[0]);
        r[1] = Math.max(r[1], rev.revolutions[1]);
      }
      const width = isHi ? this.hiWidth : this.width;
      const alpha = fadeNow * (isHi ? this.hiOpacity : this.alphas !== null ? this.alphas.data[4 * t]! : this.opacity);
      const tapered = this.fraction > 0 && rev.loop !== null;
      if (this.drawsLine) {
        for (const piece of rev.pieces) {
          const o = PIECE_FLOATS * this.pieces.n++;
          piece.forEach((v, e) => {
            this.anchoredVertex(t, v, P, o + 3 * e);
            this.colorAt(t, v, P, o + 6 + 4 * e);
            const sv = tapered ? clamp01(1 - (rev.loop! - vertexReading(tc!, v)) / this.fraction) : 1;
            P[o + 9 + 4 * e] = alpha * (tapered ? this.taperOpacity + (1 - this.taperOpacity) * sv : 1);
            P[o + 14 + e] = width > 1 && tapered ? width * (this.taperWidth + (1 - this.taperWidth) * sv) : width;
            P[o + 16 + e] = this.distAt(t, v);
          });
        }
      }
      if (hp !== undefined && hc !== undefined && rev.head !== null && heads < hp.count) {
        this.anchoredVertex(t, rev.head, hp.array as Float32Array, 3 * heads);
        if (this.headColor !== null) (hc.array as Float32Array).set(this.headColor, HEAD_COLOR_FLOATS * heads);
        else this.colorAt(t, rev.head, hc.array as Float32Array, HEAD_COLOR_FLOATS * heads);
        this.headMembers[heads] = t;
        heads++;
        if (gp !== undefined && glowValues !== null) {
          const v = rev.head;
          const k = 'sample' in v ? v.sample : v.w >= 1 ? v.k + 1 : v.k;
          if (glowValues[this.set.start(t) + k]! > 0) this.anchoredVertex(t, v, gp.array as Float32Array, 3 * glows++);
        }
      }
      if (this.fill !== null && !rev.hidden) this.fillTrajectory(t, tc, rev.loop, fillVerts);
    }
    this.pieces.end();
    this.heads?.show(heads);
    this.headMembers.length = heads;
    this.glow?.show(glows);
    if (this.fill !== null) this.setFill(fillVerts);
    this.syncPasses(base, hi);
    this.ranges.texture.needsUpdate = true;
    this.filled = true;
    return true;
  }

  private fillTrajectory(t: number, tc: TrajectoryClock | null, loop: number | null, out: number[]): void {
    const spec = this.spec;
    const n = spec.revolutions;
    let verts: Vertex[];
    if (tc === null || loop === null || spec.reveal === 'none') verts = whole(this.set.count(t), n, spec.periodic);
    else if (spec.reveal === 'grow') verts = loopPolyline(tc, 0, loop, n);
    else verts = trailVertices(tc, loop, n, spec.fraction, spec.periodic);
    const plane = this.planeAxes;
    const base = this.layer.fill?.base ?? 0;
    const p = new Float32Array(3);
    let prev: [number, number] | null = null;
    for (const v of verts) {
      this.geo.vertex(t, v, p, 0);
      const cur: [number, number] = [p[plane[0]]!, p[plane[1]]!];
      if (prev !== null) fillSegment(prev, cur, base, out);
      prev = cur;
    }
  }

  planeAxes: [number, number] = [0, 1];

  private setFill(verts: number[]): void {
    const fill = this.fill!;
    const n = verts.length / 2;
    if (3 * n > this.fillBuffer.length) {
      this.fillBuffer = new Float32Array(3 * Math.max(2 * n, 96));
      fill.geometry.dispose();
      fill.geometry = new THREE.BufferGeometry();
      fill.geometry.setAttribute('position', new THREE.BufferAttribute(this.fillBuffer, 3).setUsage(THREE.DynamicDrawUsage));
    }
    const [ix, iy] = this.planeAxes;
    this.fillBuffer.fill(0, 0, 3 * n);
    for (let i = 0; i < n; i++) {
      this.fillBuffer[3 * i + ix] = verts[2 * i]!;
      this.fillBuffer[3 * i + iy] = verts[2 * i + 1]!;
    }
    const attr = fill.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (attr !== undefined) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, 3 * n);
      attr.needsUpdate = true;
    }
    fill.geometry.setDrawRange(0, n);
    fill.visible = n > 0;
  }

  extend(): void {}

  colorbar(): Colorbar | null {
    const spec = this.color;
    if (spec === undefined || typeof spec === 'string' || isThreshold(spec)) return null;
    const scale = colorScale(spec, this.set, this.src.ctx.theme);
    const [lo, hi] = scale.range;
    const at = (v: number) => (hi === lo ? 0.5 : clamp01((v - lo) / (hi - lo)));
    const member = this.highlight ?? (this.layer.members !== 'all' && this.members.length === 1 ? this.members[0]! : null);
    const marker = scale.perTrajectory && member !== null ? at(scale.values[member]!) : null;
    const k = this.kernel;
    let band: [number, number] | null = null;
    if (k !== null && scale.perTrajectory && scale.name === k.parameter && this.selected !== null) {
      const v = scale.values[this.selected]!;
      const half = 1.5 * k.width * k.extent;
      band = [at(v - half), at(v + half)];
    }
    const seek = 'channel' in spec && member !== null ? { set: this.setId, trajectory: member, channel: spec.channel } : null;
    return { label: colorScaleTitle(this.set.def, scale), gradient: gradientCss(scale), stops: gradientStops(scale), lo, hi, marker, band, seek };
  }

  dispose(): void {
    this.dropPasses();
    this.ranges.texture.dispose();
    this.alphas?.texture.dispose();
    this.pieces.dispose();
    this.heads?.dispose();
    this.glow?.dispose();
    if (this.fill !== null) {
      this.fill.geometry.dispose();
      this.fill.material.dispose();
    }
  }
}

export function fillSegment(a: [number, number], b: [number, number], base: number, out: number[]): void {
  const [x0, y0] = a;
  const [x1, y1] = b;
  const up0 = y0 > base;
  const up1 = y1 > base;
  if (!up0 && !up1) return;
  const quad = (xa: number, ya: number, xb: number, yb: number) => out.push(xa, base, xa, ya, xb, yb, xa, base, xb, yb, xb, base);
  if (up0 && up1) {
    quad(x0, y0, x1, y1);
    return;
  }
  const xc = x0 + ((base - y0) / (y1 - y0)) * (x1 - x0);
  if (up0) out.push(x0, base, x0, y0, xc, base);
  else out.push(xc, base, x1, y1, x1, base);
}

class PointsDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  private readonly sprites: MarkerSprites;
  private readonly layer: PointsLayer;
  private readonly coloring: Coloring;
  readonly isStatic: boolean;
  private members: number[] | null = null;

  constructor(ctx: DrawContext, plan: PointsPlan & { set: SetData }, key: string) {
    this.key = key;
    const layer = plan.layer;
    this.layer = layer;
    const m = layer.marker ?? {};
    this.coloring = sharedColoring(ctx, plan.color, plan.set).coloring;
    const fill = plan.color === undefined ? ctx.theme.foreground : typeof plan.color === 'string' ? plan.color : undefined;
    const tinted = this.coloring.kind === 'sample';
    this.sprites = new MarkerSprites(themedMarker({ ...m, color: fill }, ctx.theme), typeof m.size === 'number' ? m.size : 4, tinted);
    this.group.add(this.sprites.points);
    this.isStatic =
      (layer.reveal ?? 'none') === 'none' &&
      layer.before === undefined &&
      layer.after === undefined &&
      typeof m.size !== 'object' &&
      typeof m.edge_width !== 'object' &&
      typeof m.opacity !== 'object' &&
      typeof layer.opacity !== 'object';
  }

  update(env: LayerEnv, plan: PointsPlan): void {
    const s = timeAt(env.base?.clock ?? env.clock, env.q);
    const m = this.layer.marker ?? {};
    this.sprites.setOpacity(opacityAt(this.layer.opacity, s) * opacityAt(m.opacity, s));
    if (typeof m.size === 'object' || typeof m.edge_width === 'object')
      this.sprites.setSize(sizeAt(m.size, s, 4), m.edge_width === undefined ? undefined : numberAt(m.edge_width, s, 0));
    const old = this.members;
    const same = old !== null && (plan.members === old || (plan.members.length === old.length && plan.members.every((t, i) => t === old[i])));
    if (this.isStatic && same) return;
    const result = pointsLayer(env, this.layer, plan.set);
    let n = 0;
    for (const mem of result.members) n += mem.points.length;
    this.sprites.grow(n);
    const pos = this.sprites.position.array as Float32Array;
    const col = this.sprites.color.array as Float32Array;
    const c = this.coloring;
    let i = 0;
    for (const mem of result.members) {
      const start = plan.set!.start(mem.index);
      for (let j = 0; j < mem.points.length; j++) {
        pos.set(mem.points[j]!, 3 * i);
        if (c.kind === 'sample') for (let k = 0; k < 3; k++) col[HEAD_COLOR_FLOATS * i + k] = c.rgb[3 * (start + j) + k]!;
        i++;
      }
    }
    this.sprites.show(n);
    this.members = plan.members;
  }

  extend(box: THREE.Box3): void {
    const a = this.sprites.position;
    const r = this.sprites.points.geometry.drawRange;
    for (let i = 0; i < Math.min(a.count, r.count); i++) box.expandByPoint(new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)));
  }

  dispose(): void {
    this.sprites.dispose();
  }
}

class LabelDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  readonly layer: LabelLayer;
  at: THREE.Vector3 | null = null;
  readonly box: [number, number, number, number] | null;
  opacity = 1;

  constructor(layer: LabelLayer, key: string) {
    this.key = key;
    this.layer = layer;
    this.box = layerLabelBox(layer);
  }

  update(env: LayerEnv, plan: LabelPlan, reference: Reference): void {
    this.opacity = opacityAt(this.layer.opacity, timeAt(env.clock, env.q));
    const r = labelLayer(env, this.layer, plan.set, reference);
    this.at = r.position === null ? null : new THREE.Vector3(...r.position);
  }

  extend(): void {}

  dispose(): void {}
}

const imageDecodes = new WeakMap<Uint8Array, Promise<THREE.Texture>>();
const decodedTextures = new WeakMap<Uint8Array, THREE.Texture>();

function undecodable(rule: string, body: string, what: string, name: string): TychoError {
  return new TychoError(rule, `body ${body} has ${what} ${name}, which cannot be decoded as a PNG, JPEG, or WebP file`);
}

function imageTexture(bytes: Uint8Array): Promise<THREE.Texture> {
  let t = imageDecodes.get(bytes);
  if (t === undefined) {
    t = (async () => {
      const bitmap = await createImageBitmap(imageBlob(bytes), { imageOrientation: 'flipY' });
      const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
      texture.generateMipmaps = false;
      texture.minFilter = THREE.NearestFilter;
      texture.magFilter = THREE.NearestFilter;
      texture.flipY = false;
      texture.colorSpace = THREE.NoColorSpace;
      texture.needsUpdate = true;
      decodedTextures.set(bytes, texture);
      return texture;
    })();
    imageDecodes.set(bytes, t);
  }
  return t;
}

const MOST_TRAIL_STEPS = 2 * (TRACK_TRAIL_POINTS - 1);

class KeptTrail {
  private readonly steps = new Float64Array(MOST_TRAIL_STEPS + 1);
  private readonly points = new Float32Array(3 * (MOST_TRAIL_STEPS + 1));
  private readonly scratch: Vec3 = [0, 0, 0];
  private track: Track | null = null;
  private display = '';
  private step = 0;

  write(env: LayerEnv, track: Track, u: number, fraction: number, head: Vec3, out: Float32Array): number {
    const tail = trailTail(env, track, u, fraction);
    const halvings = Math.max(0, Math.ceil(Math.log2(fraction / (u - tail)) - 1e-6));
    const step = fraction / 2 ** halvings / (TRACK_TRAIL_POINTS - 1);
    if (track !== this.track || env.display !== this.display || step !== this.step) this.steps.fill(-1);
    this.track = track;
    this.display = env.display;
    this.step = step;
    const { steps, points, scratch } = this;
    out.set(env.frames.trackPosition(track, env.display, tail, scratch));
    let n = 1;
    const first = Math.floor(tail / step) + 1;
    for (let k = first; n <= MOST_TRAIL_STEPS && k * step < u; k++) {
      const at = k % steps.length;
      if (steps[at] !== k) {
        points.set(env.frames.trackPosition(track, env.display, k * step, scratch), 3 * at);
        steps[at] = k;
      }
      for (let j = 0; j < 3; j++) out[3 * n + j] = points[3 * at + j]!;
      n++;
    }
    out.set(head, 3 * n);
    return n + 1;
  }
}

export class BodyDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  readonly label: PanelLabel['text'] | null;
  readonly size: number;
  at: THREE.Vector3 | null = null;
  extent: number;
  covers = false;
  collided = false;
  readonly labelRank: number;
  disc: LightOnScreen | null = null;
  readonly isLight: boolean;
  opacity = 1;
  apart = 1;
  private axes: [Vec3, Vec3, Vec3] | null = null;
  private readonly point: THREE.Points;
  private readonly trail: THREE.Line;
  private readonly sphere: BodySphere | null;
  private readonly radius: number | undefined;
  private readonly atTrueSize: boolean;
  private readonly portrait: THREE.Matrix4 | null;
  private readonly baseAlphaTest: number;
  private readonly geometry: GeometryCache;
  private readonly scratch = new Float64Array(3);
  private readonly trackPoint: Vec3 = [0, 0, 0];
  private readonly keptTrail = new KeptTrail();
  private readonly lightBody: string | null;
  private light: string | null = null;
  private readonly lightAt: Vec3 = [0, 0, 0];
  private lit = false;
  private lightFrom: { display: string; set: string; trajectory: number; table: BodyTrailTable | null } = { display: '', set: '', trajectory: -1, table: null };
  private capacity = 0;
  readonly layer: BodyLayer;
  readonly ready: Promise<void>;
  private imageError: TychoError | null = null;
  private readonly maps: { name: string; what: string; bytes: Uint8Array; kind: 'surface' | 'rings' }[] = [];
  private readonly mapOptions: { limit: number; fade: boolean };
  private readonly onImage: () => void;
  private holding = false;
  private held: HeldMap[] = [];
  private mapsShown: Promise<void> = Promise.resolve();
  private fadeFrom: number | null = null;
  private prepared = false;
  private heldAhead = false;
  fading = false;

  constructor(ctx: DrawContext, layer: BodyLayer, key: string, onImage: () => void = () => undefined) {
    this.key = key;
    this.onImage = onImage;
    this.mapOptions = ctx.maps ?? { limit: Infinity, fade: false };
    this.layer = layer;
    this.geometry = ctx.geometry;
    const bodies = ctx.scene.bodies ?? {};
    const body = Object.hasOwn(bodies, layer.body) ? bodies[layer.body] : undefined;
    this.label = body?.label === undefined ? null : pointLabel(body.label);
    this.labelRank = body?.radius !== undefined ? 1 : body?.position !== undefined ? 0 : 2;
    this.size = layer.size ?? BODY_SIZE;
    this.extent = this.size / 2;
    const color = new THREE.Color(...hexRgb(body?.color !== undefined ? themed(body.color, ctx.theme) : ctx.theme.foreground));
    const decodes: Promise<void>[] = [];
    const decode = (name: string, use: (t: THREE.Texture) => void) => {
      const bytes = ctx.geometry.bytes(name);
      const t = decodedTextures.get(bytes);
      if (t !== undefined) {
        use(t);
        return;
      }
      decodes.push(
        imageTexture(bytes).then(
          (t) => {
            use(t);
            onImage();
          },
          () => {
            this.imageError = undecodable('timeline', layer.body, 'image', name);
            onImage();
          },
        ),
      );
    };
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3).setUsage(THREE.DynamicDrawUsage));
    this.point = new THREE.Points(
      pg,
      new THREE.PointsMaterial({
        color,
        size: this.size,
        sizeAttenuation: false,
        map: ctx.disc,
        alphaTest: 0.5,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.point.frustumCulled = false;
    const image = body?.image;
    if (image !== undefined) {
      const m = this.point.material as THREE.PointsMaterial;
      m.color.setRGB(1, 1, 1);
      m.alphaTest = 0.01;
      m.map = null;
      decode(image, (t) => {
        m.map = t;
        m.needsUpdate = true;
      });
    }
    this.baseAlphaTest = (this.point.material as THREE.PointsMaterial).alphaTest;
    this.trail = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false }),
    );
    this.trail.frustumCulled = false;
    this.group.add(this.trail, this.point);
    this.atTrueSize = ctx.trueSize === true;
    this.radius = layer.true_size === true || this.atTrueSize ? body?.radius : undefined;
    const light = ctx.scene.light;
    this.isLight = light === layer.body;
    this.lightBody = this.radius === undefined || light === undefined || light === layer.body ? null : light;
    this.sphere = null;
    this.portrait = null;
    if (this.radius !== undefined && body !== undefined) {
      const radius = this.radius;
      const rings = body.rings === undefined ? null : { inner: body.rings.inner / radius, outer: body.rings.outer / radius };
      const sphere = new BodySphere(color, rings);
      this.sphere = sphere;
      this.portrait = portraitBasis(body.portrait?.longitude ?? 0, body.portrait?.latitude ?? 0).transpose();
      if (body.texture !== undefined) this.maps.push({ name: body.texture, what: 'texture', bytes: ctx.geometry.bytes(body.texture), kind: 'surface' });
      if (body.rings !== undefined)
        this.maps.push({ name: body.rings.texture, what: 'rings texture', bytes: ctx.geometry.bytes(body.rings.texture), kind: 'rings' });
      this.group.add(...sphere.objects);
    }
    this.ready = Promise.all(decodes).then(() => undefined);
  }

  get trueSize(): boolean {
    return this.sphere !== null;
  }

  get beside(): string | undefined {
    return this.layer.beside;
  }

  farthest(pixelsFrom: PixelsFrom): number {
    return this.at === null ? 0 : pixelsFrom(besideScratch.copy(this.at));
  }

  standApart(pixelsFrom: PixelsFrom, around: number): void {
    this.apart = apartness(2 * roomFor(this.size, around), 1) * apartness(this.farthest(pixelsFrom), this.size);
    (this.point.material as THREE.PointsMaterial).opacity = this.opacity * this.apart;
  }

  mapsReady(): Promise<void> {
    return this.mapsShown;
  }

  get mapsWaiting(): boolean {
    return this.holding && this.fadeFrom === null && this.imageError === null;
  }

  prepare(camera: AnyCamera, spec: Camera, rect: Rect, stretch: THREE.Vector3): void {
    if (this.prepared || this.sphere === null) return;
    const { visible } = this.point;
    this.place(camera, spec, rect, stretch);
    this.point.visible = visible;
    this.prepared = true;
    this.heldAhead = this.holding;
  }

  land(): void {
    this.prepared = false;
    this.heldAhead = false;
  }

  private holdMaps(on: boolean): void {
    if ((!on && this.heldAhead) || on === this.holding || this.sphere === null) return;
    this.holding = on;
    this.fading = false;
    const sphere = this.sphere;
    if (!on) {
      this.held.forEach(releaseMap);
      this.held = [];
      sphere.setMaps(null, null);
      this.fadeFrom = null;
      this.mapsShown = Promise.resolve();
      return;
    }
    const held = this.maps.map((m) => holdMap(m.bytes, m.kind, this.mapOptions.limit));
    this.held = held;
    const show = (textures: (THREE.Texture | null)[], from: number) => {
      const surface = this.maps.findIndex((m) => m.kind === 'surface');
      const rings = this.maps.findIndex((m) => m.kind === 'rings');
      sphere.setMaps(textures[surface] ?? null, textures[rings] ?? null);
      this.fadeFrom = from;
    };
    if (held.every((h) => h.texture !== null)) {
      show(
        held.map((h) => h.texture),
        -Infinity,
      );
      return;
    }
    const shown: Promise<void> = Promise.all(
      held.map((h, i) =>
        h.decode.catch(() => {
          const m = this.maps[i]!;
          throw undecodable('body-radius', this.layer.body, m.what, m.name);
        }),
      ),
    ).then(
      (textures) => {
        if (this.mapsShown !== shown) return;
        show(textures, this.mapOptions.fade ? performance.now() : -Infinity);
        this.onImage();
      },
      (e: TychoError) => {
        if (this.mapsShown !== shown) return;
        this.imageError = e;
        this.onImage();
      },
    );
    this.mapsShown = shown;
  }

  update(env: LayerEnv, layer: BodyLayer, reference: PanelPlan['reference']): void {
    if (this.imageError !== null) throw this.imageError;
    const opacity = opacityAt(this.layer.opacity, timeAt(env.clock, env.q));
    this.opacity = opacity;
    (this.point.material as THREE.PointsMaterial).opacity = opacity;
    (this.trail.material as THREE.LineBasicMaterial).opacity = 0.6 * opacity;
    this.light = this.lightBody === null ? null : sphereLight(env, layer.body);
    if (this.light === null) this.lit = false;
    const track = env.frames.track(layer.body, env.channel);
    if (track !== null) {
      this.updateTrack(env, layer, track);
      return;
    }
    if (reference === null) {
      this.point.visible = false;
      this.trail.visible = false;
      this.at = null;
      this.axes = null;
      return;
    }
    const { set, trajectory } = reference;
    const revolutions = clockRevolutions(env.clock);
    const tc = this.geometry.readings(set.id, env.channel).clocks[trajectory]!;
    const table = this.geometry.bodyTrail(layer.body, env.display, set.id, trajectory);
    const { loopReading, at: v } = referencePoint(env, reference, tc);
    const s = this.scratch;
    table.vertex(v, s);
    this.axes = this.radius === undefined ? null : table.axes(v, this.radius);
    if (this.light !== null) {
      const l = this.lightAt;
      const p = this.trackPoint;
      p[0] = s[0]!;
      p[1] = s[1]!;
      p[2] = s[2]!;
      const from = this.lightFrom;
      if (from.display !== env.display || from.set !== set.id || from.trajectory !== trajectory)
        this.lightFrom = { display: env.display, set: set.id, trajectory, table: this.geometry.bodyTrail(this.light, env.display, set.id, trajectory) };
      this.lightFrom.table!.vertex(v, s);
      l[0] = s[0]!;
      l[1] = s[1]!;
      l[2] = s[2]!;
      s[0] = p[0];
      s[1] = p[1];
      s[2] = p[2];
      this.lit = towardLight(p, l) !== null;
    }
    this.point.visible = !this.hasImage || (this.point.material as THREE.PointsMaterial).map !== null;
    this.at = new THREE.Vector3(s[0], s[1], s[2]);
    const pa = this.point.geometry.getAttribute('position') as THREE.BufferAttribute;
    pa.setXYZ(0, s[0]!, s[1]!, s[2]!);
    pa.needsUpdate = true;
    if (layer.trail === undefined) {
      this.trail.visible = false;
      return;
    }
    const fraction = layer.trail.fraction;
    let tail = loopReading - revolutions * fraction;
    if (tail < 0 && !set.periodic) tail = 0;
    const need = trailCapacity(table.m, revolutions, fraction);
    if (need > this.capacity) {
      this.capacity = need;
      this.trail.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * this.capacity), 3).setUsage(THREE.DynamicDrawUsage));
      this.trail.geometry = g;
    }
    const a = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    const n = table.polyline(tc, env.channel, tail, loopReading, revolutions, a.array as Float32Array);
    a.clearUpdateRanges();
    a.addUpdateRange(0, 3 * n);
    a.needsUpdate = true;
    this.trail.geometry.setDrawRange(0, n);
    this.trail.visible = n > 1;
  }

  private updateTrack(env: LayerEnv, layer: BodyLayer, track: Track): void {
    const u = trackFraction(env, track);
    if (u === null) {
      this.point.visible = false;
      this.trail.visible = false;
      this.at = null;
      this.axes = null;
      return;
    }
    const p = env.frames.trackPosition(track, env.display, u, this.trackPoint);
    this.axes = this.radius === undefined ? null : trackAxes(env, track, u, p, this.radius);
    if (this.light !== null) this.lit = towardLight(p, env.frames.bodyOnTrack(this.light, env.display, track, u, this.lightAt)) !== null;
    this.point.visible = !this.hasImage || (this.point.material as THREE.PointsMaterial).map !== null;
    this.at = new THREE.Vector3(p[0], p[1], p[2]);
    const pa = this.point.geometry.getAttribute('position') as THREE.BufferAttribute;
    pa.setXYZ(0, p[0], p[1], p[2]);
    pa.needsUpdate = true;
    if (layer.trail === undefined) {
      this.trail.visible = false;
      return;
    }
    if (this.capacity < MOST_TRAIL_STEPS + 2) {
      this.capacity = MOST_TRAIL_STEPS + 2;
      this.trail.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * this.capacity), 3).setUsage(THREE.DynamicDrawUsage));
      this.trail.geometry = g;
    }
    const a = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    const out = a.array as Float32Array;
    const origins = trailOrigins(env, layer, track);
    let count = TRACK_TRAIL_POINTS;
    if (origins === undefined) count = this.keptTrail.write(env, track, u, layer.trail.fraction, p, out);
    else trackTrail(env, track, u, layer.trail.fraction, this.trackPoint, (q, i) => out.set(q, 3 * i), origins);
    a.clearUpdateRanges();
    a.addUpdateRange(0, 3 * count);
    a.needsUpdate = true;
    this.trail.geometry.setDrawRange(0, count);
    this.trail.visible = true;
  }

  extend(box: THREE.Box3): void {
    if (this.at === null) return;
    box.expandByPoint(this.at);
    if (this.axes === null) return;
    const r = Math.hypot(...this.axes[0]);
    box.expandByPoint(this.at.clone().addScalar(r)).expandByPoint(this.at.clone().addScalar(-r));
  }

  heightAbove(point: THREE.Vector3, stretch: THREE.Vector3): number | null {
    if (this.sphere === null || this.at === null || this.axes === null || this.opacity <= 0) return null;
    const [a, b, c] = this.axes;
    const away = Math.hypot(point.x - this.at.x * stretch.x, point.y - this.at.y * stretch.y, point.z - this.at.z * stretch.z);
    return away - Math.max(Math.hypot(...a), Math.hypot(...b), Math.hypot(...c));
  }

  hides(at: THREE.Vector3): boolean {
    return this.sphere?.hides(at) ?? false;
  }

  place(camera: AnyCamera, spec: Camera, rect: Rect, stretch: THREE.Vector3): void {
    this.extent = this.size / 2;
    this.covers = false;
    this.disc = null;
    this.point.position.set(0, 0, 0);
    const m = this.point.material as THREE.PointsMaterial;
    m.size = this.size;
    if (this.size < 1) this.point.visible = false;
    if (this.hasImage && this.at !== null) {
      const v = this.at.clone().multiply(stretch).project(camera);
      if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1) this.point.visible = false;
    }
    const sphere = this.sphere;
    if (sphere === null) return;
    m.opacity = this.opacity;
    m.alphaTest = this.baseAlphaTest;
    if (this.at === null || this.axes === null || this.opacity <= 0) {
      sphere.hide();
      this.holdMaps(false);
      return;
    }
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const right = new THREE.Vector3(e[0], e[1], e[2]).normalize();
    const up = new THREE.Vector3(e[4], e[5], e[6]).normalize();
    const back = new THREE.Vector3(e[8], e[9], e[10]).normalize();
    const r = Math.hypot(...this.axes[0]);
    const center = this.at.clone().multiply(stretch);
    const c = center.clone().project(camera);
    const px = (d: THREE.Vector3) => {
      const q = center.clone().addScaledVector(d, r).project(camera);
      return Math.hypot(((q.x - c.x) * rect.w) / 2, ((q.y - c.y) * rect.h) / 2);
    };
    const rx = px(right);
    const ry = px(up);
    const seen = c.z > -1 && c.z < 1 && rx > 0 && ry > 0;
    const view = center.clone().applyMatrix4(camera.matrixWorldInverse).toArray();
    const away = Math.hypot(...view);
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const focal = perspective ? (camera.projectionMatrix.elements[5]! * rect.h) / 2 : 0;
    const wide = r * sphere.reach;
    const behind = perspective && r > 0 && view[2] >= -camera.near;
    const reachesIn = behind && view[2] - r < -camera.near;
    const onlyRingsReachIn = behind && !reachesIn && view[2] - wide < -camera.near;
    const lens = (seen || reachesIn) && perspective && away > r ? { center: view, radius: r, focal } : null;
    const outline = lens === null ? null : sphereOutline(view, r, focal);
    const tangent = perspective && away > r ? (focal * r) / Math.sqrt(away * away - r * r) : 0;
    const flat = seen ? Math.sqrt(rx * ry) : lens === null ? 0 : tangent;
    const rs = outline === null ? flat : Math.sqrt(outline.long * outline.short);
    const [x, y] = [outline?.x ?? (c.x * rect.w) / 2, outline?.y ?? (c.y * rect.h) / 2];
    const shown = !this.atTrueSize || 2 * rs >= 1;
    if (rs > 0 && shown) this.disc = { x, y, radius: rs, depth: c.z, sphere: lens };
    if (this.atTrueSize) {
      this.extent = rs;
      m.size = this.dotSize(rs);
      if (!shown) this.point.visible = false;
    }
    const fade = dotFade(this.size, onlyRingsReachIn ? tangent : rs);
    const hull = perspective ? (away > wide ? sphereOutline(view, wide, focal) : null) : { x, y, long: rs * sphere.reach };
    const outside = hull !== null && (Math.abs(hull.x) - hull.long > rect.w / 2 || Math.abs(hull.y) - hull.long > rect.h / 2);
    if (fade === null || outside) {
      sphere.hide();
      this.holdMaps(false);
      return;
    }
    this.holdMaps(true);
    const mix = this.fadeFrom === null ? 0 : Math.min(1, (performance.now() - this.fadeFrom) / MAP_FADE_MS);
    sphere.setMix(mix);
    this.fading = this.fadeFrom !== null && mix < 1;
    const dot = this.opacity * (1 - fade);
    m.opacity = dot;
    m.size = Math.max(this.size, this.dotSize(rs));
    m.alphaTest = this.baseAlphaTest * Math.max(dot, 1e-3);
    if (dot <= 0) this.point.visible = false;
    const linear =
      spec.kind === '2d'
        ? new THREE.Matrix4()
            .makeBasis(right.clone().multiplyScalar((rs * r) / rx), up.clone().multiplyScalar((rs * r) / ry), back.clone().multiplyScalar(r))
            .multiply(this.portrait!)
        : new THREE.Matrix4().makeBasis(new THREE.Vector3(...this.axes[0]), new THREE.Vector3(...this.axes[1]), new THREE.Vector3(...this.axes[2]));
    const toViewer = camera instanceof THREE.OrthographicCamera ? back : camera.position.clone().sub(center).normalize();
    this.point.position
      .copy(toViewer)
      .multiplyScalar(DOT_BEFORE_SPHERE_RADII * r)
      .divide(stretch);
    const viewer = perspective ? new THREE.Vector4(...camera.position.clone().sub(center).toArray(), 1) : new THREE.Vector4(back.x, back.y, back.z, 0);
    sphere.show(linear, this.at, stretch, viewer, rs, this.opacity, spec.kind === '3d' && this.lit ? this.lightAt : null, spec.kind === '3d' && this.isLight);
    this.extent = Math.max(this.size / 2, rs);
    const cx = ((c.x + 1) / 2) * rect.w;
    const cy = ((1 - c.y) / 2) * rect.h;
    this.covers = rs > Math.hypot(Math.max(cx, rect.w - cx), Math.max(cy, rect.h - cy));
  }

  private dotSize(radius: number): number {
    return (2 * radius) / (this.hasImage ? 1 : DISC_FILL);
  }

  testDepth(on: boolean): void {
    (this.trail.material as THREE.LineBasicMaterial).depthTest = on;
    const m = this.point.material as THREE.PointsMaterial;
    m.depthTest = on;
    m.depthWrite = on && m.opacity >= 1;
  }

  private get hasImage(): boolean {
    const bodies = this.geometry.scene.bodies ?? {};
    return Object.hasOwn(bodies, this.layer.body) && bodies[this.layer.body]!.image !== undefined;
  }

  dispose(): void {
    (this.point.material as THREE.PointsMaterial).map?.dispose();
    for (const o of [this.point, this.trail]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    this.land();
    this.holdMaps(false);
    this.sphere?.dispose();
  }
}

class ArrowDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  private readonly geometry: GeometryCache;
  private readonly resolution: THREE.IUniform<THREE.Vector2> = { value: new THREE.Vector2(1, 1) };
  private readonly shaft: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly head: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private buffer: THREE.InstancedInterleavedBuffer;

  constructor(ctx: DrawContext, plan: ArrowPlan & { set: SetData }, key: string) {
    this.key = key;
    this.geometry = ctx.geometry;
    const { layer } = plan;
    const uniforms = {
      uResolution: this.resolution,
      uColor: {
        value: new THREE.Vector4(...hexRgb(themed(layer.color ?? ctx.theme.foreground, ctx.theme)), typeof layer.opacity === 'number' ? layer.opacity : 1),
      },
      uWidth: { value: layer.width ?? 1 },
      uHead: { value: layer.head?.size ?? DEFAULT_ARROWHEAD_SIZE },
      uHeadWidth: { value: ARROWHEAD_WIDTH_PER_LENGTH },
    };
    this.buffer = this.allocate(plan.set.trajectories);
    const head = new THREE.InstancedBufferGeometry();
    head.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    this.shaft = new THREE.Mesh(this.attach(quadGeometry()), material(ARROW_VERTEX, uniforms));
    this.head = new THREE.Mesh(this.attach(head), material(ARROW_VERTEX, uniforms, { HEAD: '' }));
    for (const m of [this.shaft, this.head]) m.frustumCulled = false;
    this.group.add(this.shaft, this.head);
  }

  private allocate(capacity: number): THREE.InstancedInterleavedBuffer {
    return new THREE.InstancedInterleavedBuffer(new Float32Array(6 * Math.max(1, capacity)), 6).setUsage(THREE.DynamicDrawUsage);
  }

  private attach(g: THREE.InstancedBufferGeometry): THREE.InstancedBufferGeometry {
    g.setAttribute('instanceBase', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    g.setAttribute('instanceTip', new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    g.instanceCount = 0;
    return g;
  }

  update(env: LayerEnv, plan: ArrowPlan & { set: SetData }): void {
    if (typeof plan.layer.opacity === 'object')
      (this.shaft.material.uniforms.uColor!.value as THREE.Vector4).w = opacityAt(plan.layer.opacity, timeAt(env.clock, env.q));
    const clocks = this.geometry.readings(plan.set.id, plan.channel).clocks;
    const result = arrowLayer(env, plan.layer, plan.set, (t) => clocks[t]!);
    const shown = result.members.filter((m) => m.base !== null && m.tip !== null);
    if (6 * shown.length > this.buffer.array.length) {
      this.buffer = this.allocate(2 * shown.length);
      for (const m of [this.shaft, this.head]) {
        m.geometry.deleteAttribute('instanceBase');
        m.geometry.deleteAttribute('instanceTip');
        this.attach(m.geometry);
      }
    }
    const a = this.buffer.array as Float32Array;
    shown.forEach((m, i) => {
      a.set(m.base!, 6 * i);
      a.set(m.tip!, 6 * i + 3);
    });
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, 6 * shown.length);
    this.buffer.needsUpdate = true;
    for (const m of [this.shaft, this.head]) {
      m.geometry.instanceCount = shown.length;
      m.visible = shown.length > 0;
    }
  }

  resize(w: number, h: number): void {
    this.resolution.value.set(Math.max(1, w), Math.max(1, h));
  }

  extend(): void {}

  dispose(): void {
    for (const m of [this.shaft, this.head]) {
      m.geometry.dispose();
      m.material.dispose();
    }
  }
}

export function outlineCorners(
  map: InsetBoxLayerResult & { origin: Vec3; axes: [Vec3, Vec3, Vec3] },
  view: PlaneView,
  target: Camera & { kind: '2d' },
  camera: THREE.OrthographicCamera | THREE.PerspectiveCamera,
  host: Camera,
  w: number,
  h: number,
): [[number, number], [number, number], [number, number], [number, number]] | null {
  const { right, up } = cameraBasis(target);
  const k = stretchOf(host);
  camera.updateMatrixWorld();
  const [ax, ay, az] = map.axes.map((a) => new THREE.Vector3(...a));
  const out: [number, number][] = [];
  for (const [x, y] of [
    [view.x0, view.y0],
    [view.x1, view.y0],
    [view.x1, view.y1],
    [view.x0, view.y1],
  ] as const) {
    const p = right.clone().multiplyScalar(x).addScaledVector(up, y);
    const q = new THREE.Vector3(...map.origin).addScaledVector(ax!, p.x).addScaledVector(ay!, p.y).addScaledVector(az!, p.z);
    q.multiply(k).applyMatrix4(camera.matrixWorldInverse);
    if (camera instanceof THREE.PerspectiveCamera && q.z >= -camera.near) return null;
    q.applyMatrix4(camera.projectionMatrix);
    out.push([((q.x + 1) / 2) * w, ((1 - q.y) / 2) * h]);
  }
  return out as [[number, number], [number, number], [number, number], [number, number]];
}

export function insetBoxShownPanel(map: InsetBoxLayerResult | null): string | null {
  return map?.origin == null ? null : map.shown_panel;
}

class InsetBoxDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  private readonly layer: InsetBoxLayer;
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private positions = new Float32Array(0);
  private map: InsetBoxLayerResult | null = null;

  constructor(ctx: DrawContext, layer: InsetBoxLayer, key: string) {
    this.key = key;
    this.layer = layer;
    const color = new THREE.Vector4(...hexRgb(themed(layer.color ?? ctx.theme.foreground, ctx.theme)), typeof layer.opacity === 'number' ? layer.opacity : 1);
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material(OUTLINE_VERTEX, { uColor: { value: color } }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  update(env: LayerEnv, reference: Reference): void {
    if (typeof this.layer.opacity === 'object')
      (this.mesh.material.uniforms.uColor!.value as THREE.Vector4).w = opacityAt(this.layer.opacity, timeAt(env.clock, env.q));
    this.map = insetBoxLayer(env, this.layer, reference);
  }

  get target(): string | null {
    return insetBoxShownPanel(this.map);
  }

  place(host: PanelRender, target: PanelRender | undefined): void {
    const map = this.map;
    let tri: number[] = [];
    const { w, h } = host.rect;
    if (map?.origin != null && map.axes !== null && target?.view != null && target.error === null && target.cameraSpec.kind === '2d') {
      const corners = outlineCorners({ ...map, origin: map.origin, axes: map.axes }, target.view, target.cameraSpec, host.drawn, host.cameraSpec, w, h);
      const look = { width: this.layer.width ?? 1, minSize: this.layer.min_size ?? DEFAULT_OUTLINE_MIN_SIZE, dash: this.layer.dash };
      if (corners !== null) tri = outlineTriangles(corners, w, h, look);
    }
    const n = tri.length / 2;
    if (3 * n > this.positions.length) {
      this.positions = new Float32Array(3 * Math.max(2 * n, 96));
      this.mesh.geometry.dispose();
      this.mesh.geometry = new THREE.BufferGeometry();
      this.mesh.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    }
    for (let i = 0; i < n; i++) {
      this.positions[3 * i] = (2 * tri[2 * i]!) / w - 1;
      this.positions[3 * i + 1] = 1 - (2 * tri[2 * i + 1]!) / h;
    }
    if (n > 0) {
      const attr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, 3 * n);
      attr.needsUpdate = true;
    }
    this.mesh.geometry.setDrawRange(0, n);
    this.mesh.visible = n > 0;
  }

  extend(): void {}

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const LIGHT_MARK_SIZE = 14;
const LIGHT_MARK_MARGIN = 4;
const LIGHT_MARK_TEXELS = 64;
const LIGHT_MARK_LEAST_SINE = 1e-3;

const SCREEN_UV_VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const GLYPH_FRAGMENT = `
uniform sampler2D uMap;
uniform vec4 uColor;
varying vec2 vUv;
void main() {
  float a = texture2D(uMap, vUv).a * uColor.a;
  if (a <= 0.0) discard;
  gl_FragColor = vec4(uColor.rgb, a);
}
`;

function glyphTexture(name: IconName, texels: number): THREE.Texture {
  const glyph = GLYPHS[name];
  const c = document.createElement('canvas');
  c.width = c.height = texels;
  const g = c.getContext('2d')!;
  g.scale(texels / 24, texels / 24);
  g.strokeStyle = '#fff';
  g.lineWidth = ICON_LINE_WIDTH;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const d of glyph.d) g.stroke(new Path2D(d));
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

export function lightMarkBand(p: { rect: Rect; outer: Rect; clearance: Clearance }): [number, number, number, number] {
  const oy = p.rect.y - p.outer.y;
  return [
    Math.max(0, (p.clearance.strip ?? 0) - (p.rect.x - p.outer.x)),
    Math.max(0, p.clearance.header - oy),
    p.rect.w,
    Math.min(p.rect.h, p.outer.h - (p.clearance.readout ?? 0) - oy),
  ];
}

export function lightMarkAt(camera: AnyCamera, light: THREE.Vector3, rect: Rect, band: [number, number, number, number]): [number, number] | null {
  const m = LIGHT_MARK_SIZE / 2 + LIGHT_MARK_MARGIN;
  const [x0, y0, x1, y1] = [band[0] + m, band[1] + m, band[2] - m, band[3] - m];
  if (!(x1 > x0 && y1 > y0)) return null;
  camera.updateMatrixWorld();
  const l = light.clone().applyMatrix4(camera.matrixWorldInverse);
  const perspective = camera instanceof THREE.PerspectiveCamera;
  const screen = (v: THREE.Vector3): [number, number] => {
    const q = v.clone().applyMatrix4(camera.projectionMatrix);
    return [((q.x + 1) / 2) * rect.w, ((1 - q.y) / 2) * rect.h];
  };
  if (perspective ? l.z < -camera.near : l.z < 0) {
    const [x, y] = screen(l);
    if (x >= band[0] && x <= band[2] && y >= band[1] && y <= band[3]) return null;
  }
  if (!(Math.hypot(l.x, l.y) >= LIGHT_MARK_LEAST_SINE * l.length())) return null;
  const P = camera.projectionMatrix.elements;
  const ux = (rect.w / 2) * P[0]! * l.x;
  const uy = -(rect.h / 2) * P[5]! * l.y;
  const n = Math.hypot(ux, uy);
  const [cx, cy] = screen(new THREE.Vector3(0, 0, perspective ? -2 * camera.near : -1));
  const reach = 2 * Math.hypot(rect.w, rect.h);
  const t = clipLiangBarsky([cx, cy], [cx + (ux / n) * reach, cy + (uy / n) * reach], x0, x1, y0, y1);
  return t === null ? null : [cx + (ux / n) * reach * t[1], cy + (uy / n) * reach * t[1]];
}

class LightMark {
  readonly scene = new THREE.Scene();
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly positions = new Float32Array(18);
  private theme: Theme | null = null;
  private of: Scene | null = null;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0], 2));
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: SCREEN_UV_VERTEX,
        fragmentShader: GLYPH_FRAGMENT,
        uniforms: { uMap: { value: null }, uColor: { value: new THREE.Vector4(1, 1, 1, 1) } },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  place(ctx: DrawContext, camera: AnyCamera, light: THREE.Vector3, rect: Rect, band: [number, number, number, number]): [number, number] | null {
    const at = lightMarkAt(camera, light, rect, band);
    if (at === null) return null;
    const u = this.mesh.material.uniforms;
    u.uMap!.value ??= glyphTexture('sun', LIGHT_MARK_TEXELS);
    if (this.theme !== ctx.theme || this.of !== ctx.scene) {
      this.theme = ctx.theme;
      this.of = ctx.scene;
      const body = ctx.scene.bodies?.[ctx.scene.light ?? ''];
      const rgb = hexRgb(body?.color !== undefined ? themed(body.color, this.theme) : this.theme.foreground);
      (u.uColor!.value as THREE.Vector4).set(...rgb, 1);
    }
    const h = LIGHT_MARK_SIZE / 2;
    const corners = [
      [at[0] - h, at[1] - h],
      [at[0] + h, at[1] - h],
      [at[0] - h, at[1] + h],
      [at[0] - h, at[1] + h],
      [at[0] + h, at[1] - h],
      [at[0] + h, at[1] + h],
    ];
    corners.forEach(([x, y], i) => {
      this.positions[3 * i] = (2 * x!) / rect.w - 1;
      this.positions[3 * i + 1] = 1 - (2 * y!) / rect.h;
    });
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    return at;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material.uniforms.uMap!.value as THREE.Texture | null)?.dispose();
    this.mesh.material.dispose();
  }
}

class MarkDraw implements Draw {
  readonly key: string;
  readonly group = new THREE.Group();
  readonly kind: 'axes' | 'grid';
  readonly follows: boolean;
  readonly full: boolean;
  readonly ticks: boolean;
  readonly box: MarkLayer | null;
  private readonly theme: Theme;
  private readonly lines: THREE.LineSegments;
  private shown = '';
  private readonly square: boolean;
  readonly plane: GridPlane | null;
  tips: THREE.Vector3[] = [];

  constructor(ctx: DrawContext, layer: MarkLayer, cam: Camera, key: string) {
    this.key = key;
    this.kind = layer.kind;
    this.theme = ctx.theme;
    const plane = cam.kind === '2d';
    this.box = layer.kind === 'axes' && layer.span === 'box' && plane ? layer : null;
    if (layer.kind === 'axes') {
      this.full = (layer.span ?? (plane ? 'full' : 'positive')) === 'full';
      this.ticks = plane && this.full;
    } else {
      this.full = false;
      this.ticks = plane && (layer.labels ?? plane);
    }
    this.follows = this.ticks || (layer.kind === 'grid' && plane);
    this.square = layer.kind === 'grid' && !this.ticks && !freeAspect(cam);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false });
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), mat);
    this.lines.frustumCulled = false;
    this.group.add(this.lines);
    this.plane = layer.kind === 'grid' && !plane ? new GridPlane(hexRgb(ctx.theme.grid), hexRgb(mixHex(ctx.theme.grid, ctx.theme.foreground, 0.3))) : null;
    if (this.plane !== null) this.group.add(this.plane.mesh);
  }

  private set(pos: number[], col: number[]): void {
    this.lines.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    this.lines.geometry = g;
  }

  testDepth(on: boolean): void {
    (this.lines.material as THREE.LineBasicMaterial).depthTest = on;
    if (this.plane !== null) this.plane.mesh.material.depthTest = on;
  }

  layout(box: THREE.Box3, cam: Camera, stretch = new THREE.Vector3(1, 1, 1)): void {
    if (this.follows || this.box !== null) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const pos: number[] = [];
    const col: number[] = [];
    const add = (a: THREE.Vector3, b: THREE.Vector3, rgb: Rgb, alpha: number) => {
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      col.push(...rgb, alpha, ...rgb, alpha);
    };
    if (this.kind === 'axes') {
      const seen = size.clone().multiply(stretch);
      const most = Math.max(seen.x, seen.y, seen.z, 1e-9);
      const len = (e: number) => niceStep(freeAspect(cam) && e > ROUNDING_OF_MAGNITUDE * most ? e : most, 2);
      const fg = hexRgb(this.theme.foreground);
      this.tips = [
        new THREE.Vector3(len(seen.x) / stretch.x, 0, 0),
        new THREE.Vector3(0, len(seen.y) / stretch.y, 0),
        new THREE.Vector3(0, 0, len(seen.z) / stretch.z),
      ];
      for (const tip of this.tips) add(this.full ? tip.clone().negate() : new THREE.Vector3(), tip, fg, 0.8);
    } else if (this.plane !== null && cam.kind === '3d') {
      const { right, up, normal } = cameraBasis({ kind: '2d', plane: cam.up === 'x' ? 'yz' : cam.up === 'y' ? 'xz' : 'xy' });
      const k = Math.abs(normal.x) > 0.5 ? 'x' : Math.abs(normal.y) > 0.5 ? 'y' : 'z';
      const axis = new THREE.Vector3();
      axis[k] = 1;
      const spansZero = box.min[k] <= 0 && box.max[k] >= 0;
      this.plane.place(right, up, axis, spansZero ? 0 : center[k], stretch);
      return;
    }
    this.set(pos, col);
  }

  follow(v: PlaneView, cam: Camera & { kind: '2d' }): void {
    if (!this.follows) return;
    const stepX = this.square ? Math.min(v.stepX, v.stepY) : v.stepX;
    const stepY = this.square ? stepX : v.stepY;
    const key = [v.x0, v.x1, v.y0, v.y1, stepX, stepY].join(',');
    if (key === this.shown) return;
    this.shown = key;
    const { right, up } = cameraBasis(cam);
    const pos: number[] = [];
    const col: number[] = [];
    const add = (a0: number, b0: number, a1: number, b1: number, rgb: Rgb, alpha: number) => {
      const p = right.clone().multiplyScalar(a0).addScaledVector(up, b0);
      const q = right.clone().multiplyScalar(a1).addScaledVector(up, b1);
      pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
      col.push(...rgb, alpha, ...rgb, alpha);
    };
    if (this.kind === 'axes') {
      const fg = hexRgb(this.theme.foreground);
      if (v.y0 <= 0 && v.y1 >= 0) add(v.x0, 0, v.x1, 0, fg, 0.5);
      if (v.x0 <= 0 && v.x1 >= 0) add(0, v.y0, 0, v.y1, fg, 0.5);
    } else {
      const grid = hexRgb(this.theme.grid);
      const zero = hexRgb(mixHex(this.theme.grid, this.theme.foreground, 0.3));
      for (const x of multiples(v.x0, v.x1, stepX)) add(x, v.y0, x, v.y1, x === 0 ? zero : grid, 1);
      for (const y of multiples(v.y0, v.y1, stepY)) add(v.x0, y, v.x1, y, y === 0 ? zero : grid, 1);
    }
    this.set(pos, col);
  }

  extend(): void {}

  dispose(): void {
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
    this.plane?.dispose();
  }
}

const DRAG_REBUILD_GAP_MS = 100;
const REFINE_AFTER_DRAG_MS = 150;

function pixelTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    samples,
    depthBuffer: true,
    stencilBuffer: true,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
  });
}

function veilPass(): { scene: THREE.Scene; material: THREE.ShaderMaterial } {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uColor: { value: new THREE.Vector4() } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform vec4 uColor; out vec4 color; void main() { color = uColor; }',
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  return { scene, material };
}

function blitPass(): { scene: THREE.Scene; camera: THREE.Camera; material: THREE.ShaderMaterial } {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uUnderlay: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D uUnderlay; out vec4 color; void main() { color = texelFetch(uUnderlay, ivec2(gl_FragCoord.xy), 0); }',
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  return { scene, camera: new THREE.OrthographicCamera(), material };
}

export function cameraMoved(camera: THREE.Camera, seen: Float64Array): boolean {
  camera.updateMatrixWorld();
  const a = camera.matrixWorld.elements;
  const b = camera.projectionMatrix.elements;
  let moved = false;
  for (let i = 0; i < 16; i++) {
    if (seen[i] !== a[i]) ((moved = true), (seen[i] = a[i]!));
    if (seen[16 + i] !== b[i]) ((moved = true), (seen[16 + i] = b[i]!));
  }
  return moved;
}

export function overlaps(a: THREE.Vector4, b: THREE.Vector4): boolean {
  return a.x < b.x + b.z && b.x < a.x + a.z && a.y < b.y + b.w && b.y < a.y + a.w;
}

type AnyCamera = THREE.OrthographicCamera | THREE.PerspectiveCamera;

class PanelRender {
  readonly id: string;
  readonly scene = new THREE.Scene();
  readonly staticScene = new THREE.Scene();
  readonly sky = new THREE.Scene();
  readonly underlay = new THREE.Vector4(-1, -1, -1, -1);
  underlayDirty = true;
  staticKey = '';
  rebuiltAt = -Infinity;
  coarse = false;
  readonly cameraSeen = new Float64Array(32);
  camera: AnyCamera = new THREE.OrthographicCamera();
  cameraSpec: Camera = { kind: '2d', plane: 'xy' };
  controls: OrbitControls | null = null;
  element: HTMLElement | null = null;
  labels: HTMLElement | null = null;
  labelFamily: string | null = null;
  clearance: Clearance = { header: 0, bars: null };
  ctx: DrawContext | null = null;
  plan: PanelPlan | null = null;
  planBeforeError: PanelPlan | null = null;
  error: string | null = null;
  readonly draws = new Map<number, Draw>();
  rect: Rect = { x: 0, y: 0, w: 1, h: 1 };
  outer: Rect = { x: 0, y: 0, w: 1, h: 1 };
  window: CameraWindow | null = null;
  atWindow = false;
  content = '';
  keepView = false;
  held = false;
  nextSpec: Camera | null = null;
  needsFit = true;
  userMoved = false;
  fitting = false;
  halfWidth = 1;
  halfHeight = 1;
  box: THREE.Box3 | null = null;
  readonly target = new THREE.Vector3();
  turned = 0;
  homeDistance = 1;
  widened: number | null = null;
  view: PlaneView | null = null;
  board = false;
  readonly keptViews = new Map<string, KeptView>();
  wide: boolean | null = null;
  carried: CarriedView | null = null;
  transition: Transition | null = null;
  flight: Flight | null = null;
  flyTo: string | null = null;
  flightCamera: AnyCamera | null = null;
  flightZoom = 1;
  trueSize = false;
  depthTested = false;
  light: THREE.Vector3 | null = null;
  readonly lightAt = new THREE.Vector3();
  lightMarkAt: [number, number] | null = null;
  sun: SunMode | null = null;
  resume: SunView | null = null;
  tapped: Dot | null = null;
  pointed: Dot | null = null;
  unnamed: Dot | null = null;
  pointer: { x: number; y: number; reach: number } | null = null;

  constructor(id: string) {
    this.id = id;
  }

  get drawn(): AnyCamera {
    return this.flightCamera ?? this.transition?.camera ?? this.camera;
  }
}

interface Flight {
  from: PanelRender;
  fromPanel: string;
  body: string;
  start: number | null;
  s: number;
  startPose: FlightPose | null;
  readonly endPose: FlightPose;
  readonly pose: FlightPose;
  readonly map: FrameMap;
  readonly ta: THREE.Vector3;
  readonly tb: THREE.Vector3;
}

const emptyPose = (): FlightPose => ({ quaternion: new THREE.Quaternion(), half: 1, nx: 0, ny: 0, fov: PERSPECTIVE_FOV_DEGREES });

const cameraKey = (c: Camera): string => JSON.stringify(c);
const viewKey = (c: Camera): string => cameraKey({ ...c, keyframes: undefined });
const narrowKey = (c: Camera): string => viewKey({ ...c, wide: undefined } as Camera);
const wideWidth = (c: Camera): number => (c.kind === '3d' ? (c.wide?.width ?? 0) : 0);

function testLiveDepth(p: PanelRender): void {
  const on = p.trueSize;
  p.depthTested = on;
  for (const d of p.draws.values()) {
    if (d instanceof BodyDraw || d instanceof MarkDraw) d.testDepth(on);
    else if (d instanceof TrajectoryDraw && d.group.parent === p.scene)
      d.group.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (m !== undefined) for (const x of Array.isArray(m) ? m : [m]) x.depthTest = on;
      });
  }
}

function depthRange(p: PanelRender): void {
  const cam = p.camera;
  if (!(cam instanceof THREE.PerspectiveCamera)) return;
  const target = p.controls?.target ?? p.target;
  const dist = Math.max(cam.position.distanceTo(target), 1e-12);
  const box = p.box;
  const k = stretchOf(p.cameraSpec).toArray();
  const corner =
    box === null || box.isEmpty() ? 0 : Math.hypot(...k.map((s, i) => s * Math.max(Math.abs(box.min.getComponent(i)), Math.abs(box.max.getComponent(i)))));
  const stretch = stretchOf(p.cameraSpec);
  let height = Infinity;
  for (const d of p.draws.values()) if (d instanceof BodyDraw) height = Math.min(height, d.heightAbove(cam.position, stretch) ?? Infinity);
  const near = Math.min(dist / 1000, height > 0 ? height / 2 : Infinity);
  const far = Math.max(1000 * dist + target.length() + corner, p.light === null ? 0 : 2 * p.light.distanceTo(cam.position));
  if (cam.near === near && cam.far === far) return;
  cam.near = near;
  cam.far = far;
  cam.updateProjectionMatrix();
}

function zoomPastHome(p: PanelRender): number {
  const cam = p.camera;
  if (cam instanceof THREE.OrthographicCamera) return cam.zoom * p.flightZoom;
  return (p.homeDistance * p.flightZoom) / Math.max(1e-12, cam.position.distanceTo(p.controls?.target ?? p.target));
}

function standApart(p: PanelRender): void {
  const bodies = [...p.draws.values()].filter((d): d is BodyDraw => d instanceof BodyDraw);
  const cam = p.drawn;
  const across = (cam.projectionMatrix.elements[0]! * p.rect.w) / 2;
  const up = (cam.projectionMatrix.elements[5]! * p.rect.h) / 2;
  const scale = p.scene.scale;
  const marks = [...p.draws.values()].filter((d) => (d instanceof TrajectoryDraw || d instanceof BodyDraw) && d.beside !== undefined && d.group.visible) as (
    TrajectoryDraw | BodyDraw
  )[];
  for (const body of new Set(marks.map((d) => d.beside))) {
    const group = marks.filter((d) => d.beside === body);
    const from = bodies.find((b) => b.layer.body === body && b.at !== null)?.at;
    if (from == null) {
      for (const d of group) d.standApart(() => 0, 0);
      continue;
    }
    const center = from.clone().multiply(scale).applyMatrix4(cam.matrixWorldInverse);
    const depth = cam instanceof THREE.OrthographicCamera ? 1 : Math.max(1e-12, -center.z);
    const pixelsFrom: PixelsFrom = (at) => {
      const { x, y, z } = at.multiply(scale).applyMatrix4(cam.matrixWorldInverse).sub(center);
      return Math.hypot(x * across, y * up, z * up) / depth;
    };
    const around = Math.max(...group.map((d) => d.farthest(pixelsFrom)));
    for (const d of group) d.standApart(pixelsFrom, around);
  }
}

function keepOtherPointerKindFromControls(c: OrbitControls): void {
  const own = c as unknown as Record<'_onPointerDown' | '_onPointerMove' | '_onPointerUp', (e: PointerEvent) => void> & { _pointers: number[] };
  const [down, move, up] = [own._onPointerDown, own._onPointerMove, own._onPointerUp];
  const kept = new Set<number>();
  let touch = false;
  own._onPointerDown = (e) => {
    if (own._pointers.length === 0) touch = e.pointerType === 'touch';
    else if ((e.pointerType === 'touch') !== touch) return void kept.add(e.pointerId);
    kept.delete(e.pointerId);
    down(e);
  };
  own._onPointerMove = (e) => kept.has(e.pointerId) || move(e);
  own._onPointerUp = (e) => kept.delete(e.pointerId) || up(e);
}

function leaveWheelAndTouchToPage(c: OrbitControls, pressed: () => boolean): void {
  const own = c as unknown as { _onPointerDown: (e: PointerEvent) => void; _onMouseWheel: (e: WheelEvent) => void };
  const [down, wheel] = [own._onPointerDown, own._onMouseWheel];
  own._onPointerDown = (e) => {
    if (e.pointerType === 'mouse' || pressed()) down(e);
  };
  own._onMouseWheel = (e) => {
    if (pressed()) wheel(e);
  };
}

interface KeptView {
  camera: AnyCamera;
  target: THREE.Vector3;
  halfWidth: number;
  halfHeight: number;
  turned: number;
  atWindow: boolean;
  homeDistance: number;
  widened: number | null;
}

const zoomScale = (camera: AnyCamera, target: THREE.Vector3): number =>
  camera instanceof THREE.OrthographicCamera ? camera.zoom : camera.position.distanceTo(target);

function widerView(view: KeptView, width: number, aspect: number): KeptView {
  const camera = view.camera.clone() as AnyCamera;
  if (camera instanceof THREE.OrthographicCamera) {
    const shown = Math.max(width / 2, view.halfWidth / camera.zoom);
    const halfWidth = Math.max(width / 2, view.halfWidth);
    camera.zoom = halfWidth / shown;
    camera.far = Math.max(camera.far, 10 * width);
    camera.near = -camera.far;
    return { ...view, camera, halfWidth, halfHeight: halfWidth / aspect, widened: camera.zoom };
  }
  const home = width / (2 * Math.tan((camera.fov * Math.PI) / 360) * aspect);
  const offset = camera.position.clone().sub(view.target);
  camera.position.copy(view.target).add(offset.setLength(Math.max(home, offset.length())));
  camera.aspect = aspect;
  return { ...view, camera, homeDistance: Math.max(home, view.homeDistance), widened: offset.length() };
}

interface Dot {
  layer: number;
  set: string;
  member: number;
  text: string | undefined;
}

const sameDot = (a: Dot | null, b: Dot | null): boolean => a !== null && b !== null && a.layer === b.layer && a.set === b.set && a.member === b.member;

interface CarriedView {
  center: THREE.Vector3;
  half: number;
}

function carriedView(camera: AnyCamera, target: THREE.Vector3, stretch: THREE.Vector3): CarriedView {
  camera.updateMatrixWorld();
  const sight = camera.getWorldDirection(new THREE.Vector3());
  const depth = target.clone().sub(camera.position).dot(sight);
  const center = camera.position.clone().addScaledVector(sight, depth).divide(stretch);
  const half =
    camera instanceof THREE.PerspectiveCamera
      ? (Math.max(depth, 1e-9) * Math.tan((camera.fov * Math.PI) / 360)) / camera.zoom
      : (camera.top - camera.bottom) / (2 * camera.zoom);
  return { center, half };
}

interface TransitionView {
  center: THREE.Vector3;
  quaternion: THREE.Quaternion;
  half: number;
  across: number;
  fov: number;
  stretch: THREE.Vector3;
}

interface Transition {
  from: TransitionView;
  start: number | null;
  view: TransitionView | null;
  camera: THREE.PerspectiveCamera;
}

export const TRANSITION_MS = 300;
const ORTHO_STAND_IN_FOV = 0.02;

function transitionView(camera: AnyCamera, target: THREE.Vector3, stretch: THREE.Vector3, aspect: number): TransitionView {
  camera.updateMatrixWorld();
  const sight = camera.getWorldDirection(new THREE.Vector3());
  const depth = target.clone().sub(camera.position).dot(sight);
  const center = camera.position.clone().addScaledVector(sight, depth).divide(stretch);
  const quaternion = camera.quaternion.clone();
  if (camera instanceof THREE.PerspectiveCamera) {
    const half = Math.max(depth, 1e-9) * Math.tan((camera.fov * Math.PI) / 360);
    return { center, quaternion, half, across: 1, fov: camera.fov, stretch: stretch.clone() };
  }
  const half = (camera.top - camera.bottom) / (2 * camera.zoom);
  const across = (camera.right - camera.left) / (2 * camera.zoom * half * aspect);
  return { center, quaternion, half, across, fov: ORTHO_STAND_IN_FOV, stretch: stretch.clone() };
}

function blendViews(a: TransitionView, b: TransitionView, s: number): TransitionView {
  return {
    center: a.center.clone().lerp(b.center, s),
    quaternion: a.quaternion.clone().slerp(b.quaternion, s),
    half: a.half ** (1 - s) * b.half ** s,
    across: a.across ** (1 - s) * b.across ** s,
    fov: a.fov + (b.fov - a.fov) * s,
    stretch: a.stretch.clone().lerp(b.stretch, s),
  };
}

function showView(camera: THREE.PerspectiveCamera, view: TransitionView, aspect: number, reach: number): void {
  const dist = view.half / Math.tan((view.fov * Math.PI) / 360);
  const sight = new THREE.Vector3(0, 0, -1).applyQuaternion(view.quaternion);
  camera.quaternion.copy(view.quaternion);
  camera.position.copy(view.center).multiply(view.stretch).addScaledVector(sight, -dist);
  camera.fov = view.fov;
  camera.aspect = aspect;
  camera.near = Math.max(dist - reach, dist / 1000);
  camera.far = dist + reach;
  camera.updateProjectionMatrix();
  camera.projectionMatrix.elements[0]! /= view.across;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld();
}

export const FLIGHT_MS = 2500;
const UNIFORM_SCALE_TOLERANCE = 1e-3;

export interface FlightPose {
  quaternion: THREE.Quaternion;
  half: number;
  nx: number;
  ny: number;
  fov: number;
}

export interface FrameMap {
  matrix: THREE.Matrix4;
  rotation: THREE.Quaternion;
  scale: number;
}

const flightScratch = { v: new THREE.Vector3(), q: new THREE.Quaternion(), m: new THREE.Matrix4(), p: new THREE.Vector3(), k: new THREE.Vector3() };

export function smoothstep(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

export function flightPose(camera: AnyCamera, target: THREE.Vector3, aspect: number, map: FrameMap | null, out: FlightPose): FlightPose {
  const rel = flightScratch.v.copy(target).sub(camera.position).applyQuaternion(flightScratch.q.copy(camera.quaternion).invert());
  const ortho = camera instanceof THREE.OrthographicCamera;
  const half = ortho ? (camera.top - camera.bottom) / (2 * camera.zoom) : -rel.z * Math.tan((camera.fov * Math.PI) / 360);
  out.half = half * (map?.scale ?? 1);
  out.nx = rel.x / (half * aspect);
  out.ny = rel.y / half;
  out.fov = ortho ? 0 : camera.fov;
  out.quaternion.copy(camera.quaternion);
  if (map !== null) out.quaternion.premultiply(map.rotation);
  return out;
}

export function blendPoses(a: FlightPose, b: FlightPose, s: number, out: FlightPose): FlightPose {
  out.quaternion.slerpQuaternions(a.quaternion, b.quaternion, s);
  out.half = a.half ** (1 - s) * b.half ** s;
  out.nx = a.nx + (b.nx - a.nx) * s;
  out.ny = a.ny + (b.ny - a.ny) * s;
  out.fov = a.fov + (b.fov - a.fov) * s;
  return out;
}

export function posesFly(a: FlightPose, b: FlightPose): boolean {
  return a.half > 0 && b.half > 0 && Number.isFinite(a.half) && Number.isFinite(b.half);
}

export function placeFlightCamera(camera: AnyCamera, pose: FlightPose, target: THREE.Vector3, aspect: number, map: FrameMap | null, reach: number): void {
  const scale = 1 / (map?.scale ?? 1);
  const half = pose.half * scale;
  const ortho = camera instanceof THREE.OrthographicCamera;
  const depth = ortho ? 0 : half / Math.tan((pose.fov * Math.PI) / 360);
  camera.quaternion.copy(pose.quaternion);
  if (map !== null) camera.quaternion.premultiply(flightScratch.q.copy(map.rotation).invert());
  const rel = flightScratch.v.set(pose.nx * half * aspect, pose.ny * half, -depth).applyQuaternion(camera.quaternion);
  camera.position.copy(target).sub(rel);
  if (ortho) {
    const r = Math.max(reach, 10 * half);
    [camera.left, camera.right, camera.top, camera.bottom, camera.zoom, camera.near, camera.far] = [-half * aspect, half * aspect, half, -half, 1, -r, r];
  } else {
    camera.fov = pose.fov;
    camera.aspect = aspect;
    camera.near = depth / 1000;
    camera.far = 1000 * depth + reach;
  }
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

function flightTarget(p: PanelRender, body: string, out: THREE.Vector3): THREE.Vector3 | null {
  for (const lp of p.plan?.layers ?? []) {
    if (lp.kind !== 'body' || lp.layer.body !== body) continue;
    const d = p.draws.get(lp.index);
    if (d instanceof BodyDraw && d.at !== null) return out.copy(d.at);
  }
  return null;
}

function flightReach(p: PanelRender, target: THREE.Vector3): number {
  const box = p.box;
  if (box === null || box.isEmpty()) return 0;
  return 2 * (box.getCenter(flightScratch.p).distanceTo(target) + box.getSize(flightScratch.k).length());
}

const flies = (a: Camera, b: Camera): boolean =>
  a.kind === '3d' && b.kind === '3d' && a.projection === b.projection && [a, b].every((c) => c.kind === '3d' && (c.stretch ?? [1, 1, 1]).every((k) => k === 1));

const turns = (c: Camera): boolean => c.kind === '3d' && (c.auto_rotate ?? 0) !== 0;
const MAX_KEYFRAME_ELEVATION = Math.PI / 2 - 1e-10;
const LOOK_AT_POLE_NUDGE = 1e-4;
const SUN_SCREEN_X = 0.5;
const SUN_RAISE_DEGREES = 6;
const SUN_CENTERED_SHARE = 0.01;
const SUN_SOLVE_STEPS = 48;

interface SunMode {
  readonly from: { position: THREE.Vector3; target: THREE.Vector3; zoom: number; userMoved: boolean };
  readonly toward: THREE.Vector3;
  readonly narrow?: SunView;
}

interface SunView {
  readonly sight: THREE.Vector3;
  readonly target: THREE.Vector3;
  readonly toward: THREE.Vector3;
  readonly extent: number | null;
  readonly narrow?: SunView;
}

const extentOf = (p: PanelRender, target: THREE.Vector3): number =>
  p.camera instanceof THREE.OrthographicCamera ? p.halfHeight / p.camera.zoom : p.camera.position.distanceTo(target);

export type SunButton = 'off' | 'on' | 'disabled';

function sunDirection(p: PanelRender): THREE.Vector3 | null {
  if (p.cameraSpec.kind !== '3d' || p.light === null || p.controls === null) return null;
  const cam = p.camera;
  const target = p.controls.target;
  const half =
    cam instanceof THREE.PerspectiveCamera ? cam.position.distanceTo(target) * Math.tan((cam.fov * Math.PI) / 360) : (cam.top - cam.bottom) / (2 * cam.zoom);
  const toward = p.light.clone().sub(target);
  return toward.length() <= SUN_CENTERED_SHARE * half ? null : toward.normalize();
}

export function sunPose(camera: AnyCamera, target: THREE.Vector3, light: THREE.Vector3, up: THREE.Vector3): THREE.Vector3 {
  const toward = light.clone().sub(target).normalize();
  const behind = toward.clone().multiplyScalar(-camera.position.distanceTo(target));
  const probe = camera.clone();
  const turnRaise = (angle: number) => {
    const offset = behind.clone().applyAxisAngle(up, angle);
    const side = offset.clone().cross(up);
    if (side.lengthSq() > 0) offset.applyAxisAngle(side.normalize(), (SUN_RAISE_DEGREES * Math.PI) / 180);
    probe.position.copy(target).add(offset);
    probe.up.copy(up);
    probe.lookAt(target);
    probe.updateMatrixWorld();
    const s = light.clone().project(probe);
    return { position: probe.position.clone(), x: s.z < 1 && s.z > -1 ? s.x : Infinity };
  };
  const sign = turnRaise(1e-3).x >= turnRaise(0).x ? 1 : -1;
  let [lo, hi] = [0, Math.PI / 2];
  for (let k = 0; k < SUN_SOLVE_STEPS; k++) {
    const mid = (lo + hi) / 2;
    if (turnRaise(sign * mid).x < SUN_SCREEN_X) lo = mid;
    else hi = mid;
  }
  return turnRaise((sign * (lo + hi)) / 2).position;
}

type PartOfDraw = (THREE.Mesh | THREE.Points) & { material: THREE.Material };

export class PanelAreaRenderer implements ContextHolder {
  canvas: HTMLCanvasElement;
  onChange: () => void = () => undefined;
  onContext: () => void = () => undefined;
  pressed: (pid: string) => boolean = () => true;
  private gl: THREE.WebGLRenderer | null = null;
  private canvasUsed = false;
  private compiled = false;
  private undrawn: PartOfDraw[] = [];
  private readonly preserveDrawingBuffer: boolean;
  private ctx: DrawContext;
  private readonly panels = new Map<string, PanelRender>();
  private readonly retired: { dispose(): void }[] = [];
  private lastState: State | null = null;
  private size = { w: 0, h: 0, ratio: 0 };
  private readonly background: THREE.Color;

  cacheStatic: boolean;
  coarseDrags: boolean;
  transitions: boolean;
  private refineTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly blit: { scene: THREE.Scene; camera: THREE.Camera; material: THREE.ShaderMaterial };
  private readonly lightGlow = new LightGlow();
  private lightMark: LightMark | null = null;
  private readonly veil: { scene: THREE.Scene; material: THREE.ShaderMaterial };
  private underlay: THREE.WebGLRenderTarget | null = null;
  private scratch: THREE.WebGLRenderTarget | null = null;
  private readonly viewport = new THREE.Vector4();
  private readonly cssViewport = new THREE.Vector4();
  private readonly cssScissor = new THREE.Vector4();
  private readonly buffer = new THREE.Vector2();
  private readonly region = new THREE.Box2();
  private readonly corner = new THREE.Vector2();

  constructor(
    canvas: HTMLCanvasElement,
    scene: Scene,
    geometry: GeometryCache,
    options: { preserveDrawingBuffer?: boolean; cacheStatic?: boolean; coarseDrags?: boolean; transitions?: boolean; theme?: Theme } = {},
  ) {
    this.canvas = canvas;
    THREE.ColorManagement.enabled = false;
    this.preserveDrawingBuffer = options.preserveDrawingBuffer ?? false;
    this.cacheStatic = options.cacheStatic ?? true;
    this.coarseDrags = options.coarseDrags ?? true;
    this.transitions = options.transitions ?? false;
    this.blit = blitPass();
    this.veil = veilPass();
    const theme = options.theme ?? sceneTheme(scene);
    this.background = new THREE.Color(...hexRgb(theme.background));
    this.ctx = { scene, geometry, shared: new Shared(), theme, disc: discTexture(), maps: { limit: Infinity, fade: this.transitions } };
  }

  get connected(): boolean {
    return this.gl !== null;
  }

  get live(): boolean {
    return this.gl !== null && !this.gl.getContext().isContextLost();
  }

  connect(): void {
    if (this.live) return;
    this.release();
    const again = this.canvasUsed;
    if (again) {
      const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
      fresh.width = fresh.height = 1;
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
    }
    this.canvasUsed = true;
    const gl = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, stencil: true, preserveDrawingBuffer: this.preserveDrawingBuffer });
    gl.outputColorSpace = THREE.LinearSRGBColorSpace;
    gl.autoClear = false;
    gl.debug.checkShaderErrors = !again;
    const canvas = this.canvas;
    canvas.addEventListener('webglcontextlost', () => {
      if (this.canvas !== canvas || this.gl === null) return;
      this.retireDraws();
      this.dropRetired();
      this.ctx.shared.dispose();
      this.onContext();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      if (this.canvas !== canvas || this.gl === null) {
        canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        return;
      }
      this.dropTargets();
      this.onContext();
      this.onChange();
    });
    this.gl = gl;
    this.compiled = false;
    this.undrawn = [];
    this.size = { w: 0, h: 0, ratio: 0 };
    const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.ctx.maps!.limit = Math.min(gl.capabilities.maxTextureSize, phone ? PHONE_MAP_WIDTH : Infinity);
  }

  release(): void {
    const gl = this.gl;
    if (gl === null) return;
    this.gl = null;
    this.dropTargets();
    gl.dispose();
    if (!gl.getContext().isContextLost()) gl.forceContextLoss();
    this.retireDraws();
    this.dropRetired();
    this.ctx.shared.dispose();
    this.ctx = { ...this.ctx, shared: new Shared() };
    this.ctx.geometry.release();
    for (const p of this.panels.values()) if (p.ctx !== null) p.ctx = this.ctx;
  }

  private dropTargets(): void {
    this.underlay = null;
    this.scratch = null;
    for (const p of this.panels.values()) p.underlayDirty = true;
  }

  setTheme(theme: Theme): void {
    this.ctx.theme = theme;
    this.background.setRGB(...hexRgb(theme.background));
    this.lastState = null;
    for (const p of this.panels.values()) p.underlayDirty = true;
  }

  setTrueSize(on: boolean): void {
    if (this.ctx.trueSize === on) return;
    this.ctx.trueSize = on;
    this.lastState = null;
  }

  setScene(scene: Scene, geometry: GeometryCache, keepView: boolean): void {
    if (scene === this.ctx.scene && keepView) this.lastState = null;
    else this.retireDraws();
    for (const p of this.panels.values()) {
      p.keepView = keepView;
      if (!keepView) this.refit(p.id);
    }
    this.retired.push(this.ctx.shared);
    this.ctx = { ...this.ctx, scene, geometry, shared: new Shared() };
  }

  private retireDraws(): void {
    for (const p of this.panels.values()) {
      this.endFlight(p);
      this.retireDrawsOf(p);
    }
    this.lastState = null;
  }

  private retireDrawsOf(p: PanelRender): void {
    for (const d of p.draws.values()) {
      d.group.removeFromParent();
      this.retired.push(d);
    }
    p.draws.clear();
    p.underlayDirty = true;
  }

  private dropRetired(): void {
    if (this.retired.length === 0) return;
    const used = new Set<unknown>(
      [...this.panels.values()].flatMap((p) => [p, p.flight?.from]).flatMap((p) => (p === undefined || p.draws.size === 0 ? [] : [p.ctx?.shared])),
    );
    const kept = this.retired.splice(0).filter((d) => {
      if (used.has(d)) return true;
      d.dispose();
      return false;
    });
    this.retired.push(...kept);
  }

  private panel(pid: string): PanelRender {
    let p = this.panels.get(pid);
    if (!p) {
      p = new PanelRender(pid);
      this.panels.set(pid, p);
    }
    return p;
  }

  bind(pid: string, element: HTMLElement | null): void {
    const p = this.panel(pid);
    if (p.element === element) return;
    this.dropControls(p);
    p.labels?.remove();
    p.labels = null;
    p.labelFamily = null;
    p.element = element;
    if (element !== null) {
      p.labels = document.createElement('div');
      p.labels.className = 'labels';
      element.append(p.labels);
      this.makeControls(p);
    }
  }

  setClearance(pid: string, clearance: Clearance): void {
    const p = this.panel(pid);
    const changed = JSON.stringify(clearance) !== JSON.stringify(p.clearance);
    p.clearance = clearance;
    if (changed && p.labels?.hasChildNodes()) this.placeLabels(p);
  }

  refit(pid: string): void {
    const p = this.panels.get(pid);
    if (p) {
      if (p.nextSpec !== null) p.cameraSpec = p.nextSpec;
      p.nextSpec = null;
      p.held = false;
      p.needsFit = true;
      p.userMoved = false;
      p.keptViews.clear();
      p.carried = null;
      p.sun = null;
    }
  }

  refitAll(): void {
    for (const pid of this.panels.keys()) this.refit(pid);
  }

  offKeys(pid: string): boolean {
    const p = this.panels.get(pid);
    return p !== undefined && p.userMoved && p.cameraSpec.keyframes !== undefined;
  }

  orbitPanels(): string[] {
    return [...this.panels.values()].filter((p) => p.cameraSpec.kind === '3d' && p.controls !== null).map((p) => p.id);
  }

  viewFrom(pid: string, axis: 'x' | 'y' | 'z', sign: 1 | -1): void {
    const p = this.panels.get(pid);
    if (p === undefined || p.cameraSpec.kind !== '3d' || p.controls === null) return;
    const target = p.controls.target;
    const distance = p.camera.position.distanceTo(target);
    const unit = (a: string) => new THREE.Vector3(a === 'x' ? 1 : 0, a === 'y' ? 1 : 0, a === 'z' ? 1 : 0);
    const dir = unit(axis).multiplyScalar(sign);
    const up = p.cameraSpec.up ?? 'z';
    if (axis === up) dir.addScaledVector(unit({ x: 'z', y: 'x', z: 'y' }[up]), -sign * LOOK_AT_POLE_NUDGE).normalize();
    p.camera.position.copy(target).addScaledVector(dir, distance);
    p.camera.lookAt(target);
    p.controls.update();
  }

  turnBy(pid: string, degrees: number): void {
    const p = this.panels.get(pid);
    if (p === undefined || p.cameraSpec.kind !== '3d' || p.controls === null) return;
    p.controls.rotateLeft((degrees * Math.PI) / 180);
  }

  sun(pid: string): SunButton {
    const p = this.panels.get(pid);
    if (p === undefined) return 'disabled';
    if (p.sun !== null) return 'on';
    return sunDirection(p) === null ? 'disabled' : 'off';
  }

  toggleSun(pid: string): void {
    const p = this.panels.get(pid);
    if (p === undefined || p.controls === null) return;
    const target = p.controls.target;
    const was = p.sun;
    if (was !== null) {
      p.sun = null;
      this.moveCamera(p, was.from.position, was.from.target, was.from.zoom);
      p.userMoved = was.from.userMoved;
      return;
    }
    const toward = sunDirection(p);
    if (toward === null || p.light === null) return;
    this.enterSun(p, sunPose(p.camera, target, p.light, cameraBasis(p.cameraSpec).up), target, p.camera.zoom, { toward });
  }

  private enterSun(p: PanelRender, position: THREE.Vector3, target: THREE.Vector3, zoom: number, mode: Omit<SunMode, 'from'>): void {
    const from = { position: p.camera.position.clone(), target: p.controls!.target.clone(), zoom: p.camera.zoom, userMoved: p.userMoved };
    p.sun = { ...mode, from };
    this.moveCamera(p, position, target, zoom);
    p.userMoved = true;
  }

  private leaveSunToFlip(p: PanelRender, sun: SunMode, wide: boolean): void {
    const { from, toward, narrow } = sun;
    const now = { sight: p.camera.position.clone().sub(p.target).normalize(), target: p.target.clone(), toward, extent: extentOf(p, p.target) };
    p.resume = wide ? { ...now, narrow: now } : (narrow ?? { ...now, extent: null });
    p.camera.position.copy(from.position);
    p.camera.zoom = from.zoom;
    p.camera.lookAt(from.target);
    p.target.copy(from.target);
    p.userMoved = from.userMoved;
  }

  private resumeSun(p: PanelRender): void {
    const view = p.resume;
    if (view === null || p.controls === null) return;
    p.resume = null;
    const here = extentOf(p, p.controls.target);
    const extent = p.wide ? Math.max(here, view.extent ?? 0) : (view.extent ?? here);
    const flat = p.camera instanceof THREE.OrthographicCamera;
    const distance = flat ? p.camera.position.distanceTo(p.controls.target) : extent;
    const position = view.target.clone().addScaledVector(view.sight, distance);
    this.enterSun(p, position, view.target, flat ? p.halfHeight / extent : p.camera.zoom, { toward: view.toward.clone(), narrow: view.narrow });
  }

  private moveCamera(p: PanelRender, position: THREE.Vector3, target: THREE.Vector3, zoom: number): void {
    const controls = p.controls!;
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    const from = !this.transitions
      ? null
      : p.transition !== null
        ? (p.transition.view ?? p.transition.from)
        : transitionView(p.camera, controls.target, stretchOf(p.cameraSpec), aspect);
    p.fitting = true;
    controls.target.copy(target);
    p.camera.position.copy(position);
    p.camera.zoom = zoom;
    p.camera.updateProjectionMatrix();
    p.camera.up.copy(cameraBasis(p.cameraSpec).up);
    p.camera.lookAt(target);
    controls.update();
    p.fitting = false;
    p.transition = from === null ? null : { from, start: null, view: null, camera: new THREE.PerspectiveCamera() };
    this.onChange();
  }

  private followLight(p: PanelRender): void {
    this.resumeSun(p);
    const sun = p.sun;
    if (sun === null || p.controls === null) return;
    const toward = sunDirection(p);
    if (toward === null || toward.equals(sun.toward)) return;
    const target = p.controls.target;
    p.fitting = true;
    p.camera.position.sub(target).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(sun.toward, toward)).add(target);
    p.camera.lookAt(target);
    p.controls.update();
    p.fitting = false;
    sun.toward.copy(toward);
  }

  private dropControls(p: PanelRender): void {
    if (p.controls === null) return;
    p.target.copy(p.controls.target);
    p.controls.dispose();
    p.controls = null;
  }

  private makeControls(p: PanelRender): void {
    this.dropControls(p);
    if (p.element === null) return;
    p.camera.up.copy(cameraBasis(p.cameraSpec).up);
    const c = new OrbitControls(p.camera);
    keepOtherPointerKindFromControls(c);
    leaveWheelAndTouchToPage(c, () => this.pressed(p.id));
    c.connect(p.element);
    c.enableDamping = false;
    c.screenSpacePanning = true;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN };
    if (p.cameraSpec.kind === '2d') {
      c.enableRotate = false;
      c.zoomToCursor = true;
      c.mouseButtons.LEFT = p.board ? null : THREE.MOUSE.PAN;
      c.touches = { ONE: p.board ? null : THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
    }
    c.target.copy(p.target);
    c.update();
    c.addEventListener('change', () => {
      if (p.fitting) return;
      if (p.cameraSpec.kind === '3d' && p.cameraSpec.keyframes !== undefined) p.camera.up.copy(cameraBasis(p.cameraSpec).up);
      p.userMoved = true;
      this.endTransition(p);
      this.onChange();
    });
    p.controls = c;
  }

  setBoard(pid: string, on: boolean): void {
    const p = this.panel(pid);
    p.board = on;
    if (p.controls === null || p.cameraSpec.kind !== '2d') return;
    p.controls.mouseButtons.LEFT = on ? null : THREE.MOUSE.PAN;
    p.controls.touches.ONE = on ? null : THREE.TOUCH.PAN;
  }

  setView(pid: string, x0: number, x1: number, y0: number, y1: number): boolean {
    const p = this.panels.get(pid);
    const spec = p?.cameraSpec;
    if (p === undefined || spec?.kind !== '2d' || p.plan === null || p.needsFit || p.rect.w < 1 || p.rect.h < 1) return false;
    const cam = p.camera;
    if (!(cam instanceof THREE.OrthographicCamera)) return false;
    const { right, up, normal } = cameraBasis(spec);
    const pxPerUnit = Math.min(p.rect.w / (x1 - x0), p.rect.h / (y1 - y0));
    const hw = freeAspect(spec) ? (x1 - x0) / 2 : p.rect.w / (2 * pxPerUnit);
    const hh = freeAspect(spec) ? (y1 - y0) / 2 : p.rect.h / (2 * pxPerUnit);
    const depth = cam.position.dot(normal);
    const center = right
      .clone()
      .multiplyScalar((x0 + x1) / 2)
      .addScaledVector(up, (y0 + y1) / 2);
    const target = center.clone().addScaledVector(normal, p.target.dot(normal));
    p.fitting = true;
    p.halfWidth = hw;
    p.halfHeight = hh;
    cam.left = -hw;
    cam.right = hw;
    cam.top = hh;
    cam.bottom = -hh;
    cam.zoom = 1;
    cam.position.copy(center).addScaledVector(normal, depth);
    cam.up.copy(up);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    p.target.copy(target);
    if (p.controls) {
      p.controls.target.copy(target);
      p.controls.update();
    }
    p.fitting = false;
    p.userMoved = true;
    this.endTransition(p);
    this.onChange();
    return true;
  }

  zoomBox(pid: string, left: number, top: number, right: number, bottom: number): boolean {
    const p = this.panels.get(pid);
    if (p === undefined || p.rect.w < 1 || p.rect.h < 1 || right - left < 1 || bottom - top < 1) return false;
    [left, right, top, bottom] = [left - p.rect.x, right - p.rect.x, top - p.rect.y, bottom - p.rect.y];
    if (p.cameraSpec.kind === '2d') {
      const v = p.view;
      if (v === null) return false;
      const x = (px: number) => v.x0 + (px / p.rect.w) * (v.x1 - v.x0);
      const y = (py: number) => v.y1 - (py / p.rect.h) * (v.y1 - v.y0);
      return this.setView(pid, x(left), x(right), y(bottom), y(top));
    }
    if (p.controls === null) return false;
    const cam = p.camera;
    const at = new THREE.Vector3((left + right) / p.rect.w - 1, 1 - (top + bottom) / p.rect.h, 0.5).unproject(cam);
    const toward = p.controls.target.clone().sub(cam.position);
    const distance = toward.length();
    toward.normalize();
    const perspective = cam instanceof THREE.PerspectiveCamera;
    const ray = perspective ? at.clone().sub(cam.position).normalize() : toward;
    const from = perspective ? cam.position : at;
    const along = ray.dot(toward);
    if (!(along > 1e-6) || !(distance > 0)) return false;
    const depth = this.boxDepth(p, left, top, right, bottom, from, toward) ?? p.controls.target.clone().sub(from).dot(toward);
    const center = from.clone().addScaledVector(ray, depth / along);
    const k = Math.max((right - left) / p.rect.w, (bottom - top) / p.rect.h);
    const reach = perspective ? center.clone().sub(cam.position).dot(toward) * k : distance;
    if (!(reach > 0)) return false;
    const position = center.clone().addScaledVector(toward, -reach);
    this.moveCamera(p, position, center, perspective ? cam.zoom : cam.zoom / k);
    p.userMoved = true;
    this.onChange();
    return true;
  }

  private boxDepth(p: PanelRender, left: number, top: number, right: number, bottom: number, from: THREE.Vector3, toward: THREE.Vector3): number | null {
    const cam = p.camera;
    const [mx, my] = [(left + right) / 2, (top + bottom) / 2];
    const best = { gap: Infinity, depth: 0 };
    const consider = (world: THREE.Vector3): void => {
      const s = world.clone().project(cam);
      const x = ((s.x + 1) / 2) * p.rect.w;
      const y = ((1 - s.y) / 2) * p.rect.h;
      if (!(s.z > -1 && s.z < 1) || x < left || x > right || y < top || y > bottom) return;
      const gap = Math.hypot(x - mx, y - my);
      if (gap < best.gap) Object.assign(best, { gap, depth: world.sub(from).dot(toward) });
    };
    const k = stretchOf(p.cameraSpec);
    for (const d of p.draws.values()) if (d instanceof BodyDraw && d.at !== null && d.group.visible) consider(d.at.clone().multiply(k));
    if (best.gap < Infinity) return best.depth;
    const v = new THREE.Vector3();
    for (const d of p.draws.values()) {
      if (!(d instanceof TrajectoryDraw) || !d.group.visible) continue;
      d.group.updateMatrixWorld();
      d.group.traverseVisible((o) => {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        const a = g?.getAttribute('instanceStart') ?? (o instanceof THREE.LineSegments ? g?.getAttribute('position') : undefined);
        if (a === undefined) return;
        for (let i = 0; i < a.count; i++) consider(v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld));
      });
    }
    return best.gap < Infinity ? best.depth : null;
  }

  trajectoryAt(x: number, y: number, sets: ReadonlySet<string>, reach: number): { set: string; member: number } | null {
    for (const p of this.panels.values()) {
      const { rect } = p;
      if (p.plan === null || rect.w < 1 || rect.h < 1 || x < rect.x || x > rect.x + rect.w || y < rect.y || y > rect.y + rect.h) continue;
      const hit = this.nearest(p, x, y, reach, (d) => sets.has(d.setId));
      return hit === null ? null : { set: hit.set, member: hit.member };
    }
    return null;
  }

  private nearest(p: PanelRender, x: number, y: number, reach: number, wanted: (d: TrajectoryDraw) => boolean, heads?: boolean): Dot | null {
    const cam = p.drawn;
    cam.updateMatrixWorld();
    let best: (Dot & { distance: number }) | null = null;
    for (const [layer, d] of p.draws) {
      if (!(d instanceof TrajectoryDraw) || !wanted(d)) continue;
      const hit = d.nearest(cam, p.rect, x - p.rect.x, y - p.rect.y, best?.distance ?? reach, (at) => this.seen(p, at), heads);
      if (hit !== null) best = { layer, set: d.setId, text: d.labels?.[hit.member], ...hit };
    }
    return best;
  }

  private seen(p: PanelRender, at: THREE.Vector3): boolean {
    for (const d of p.draws.values()) if (d instanceof BodyDraw && d.hides(at)) return false;
    return true;
  }

  private dotAt(pid: string, x: number, y: number, reach: number): Dot | null {
    const p = this.panels.get(pid);
    return p === undefined || p.plan === null ? null : this.nearest(p, x, y, reach, (d) => d.labels !== undefined, true);
  }

  tapDot(pid: string, x: number, y: number, reach: number): boolean {
    const p = this.panel(pid);
    const dot = this.dotAt(pid, x, y, reach);
    p.unnamed = sameDot(dot, p.tapped) ? dot : null;
    p.tapped = p.unnamed === null ? dot : null;
    return dot !== null;
  }

  pointDot(pid: string, at: { x: number; y: number; reach: number } | null): boolean {
    const p = this.panels.get(pid);
    if (p === undefined) return false;
    const before = this.onDot(pid) ? p.pointed : null;
    p.pointer = at;
    p.pointed = at === null ? null : this.dotAt(pid, at.x, at.y, at.reach);
    if (!sameDot(p.pointed, p.unnamed)) p.unnamed = null;
    return p.pointed !== before && !sameDot(p.pointed, before);
  }

  onDot(pid: string): boolean {
    const p = this.panels.get(pid);
    if (p === undefined || p.pointed === null || p.pointer === null) return false;
    const at = this.shownDot(p, p.pointed)?.at.project(p.drawn);
    if (at === undefined) return false;
    const { x, y, reach } = p.pointer;
    return Math.hypot(((at.x + 1) / 2) * p.rect.w + p.rect.x - x, ((1 - at.y) / 2) * p.rect.h + p.rect.y - y) < reach;
  }

  private shownDot(p: PanelRender, dot: Dot): { text: string; at: THREE.Vector3; radius: number } | null {
    const d = p.draws.get(dot.layer);
    const text = d instanceof TrajectoryDraw && d.setId === dot.set ? d.labels?.[dot.member] : undefined;
    const at = text === undefined ? null : (d as TrajectoryDraw).headAt(dot.member);
    return at === null || !this.seen(p, at) ? null : { text: text!, at, radius: (d as TrajectoryDraw).headRadius };
  }

  private namedDots(p: PanelRender): { text: string; at: THREE.Vector3; radius: number }[] {
    const pointed = !sameDot(p.pointed, p.unnamed) && this.onDot(p.id) ? p.pointed : null;
    return [pointed, sameDot(p.tapped, pointed) ? null : p.tapped].flatMap((dot) => (dot === null ? [] : (this.shownDot(p, dot) ?? [])));
  }

  plane(pid: string): PanelPlane | null {
    const p = this.panels.get(pid);
    if (p === undefined || p.plan === null || p.view === null || p.rect.w < 1 || p.rect.h < 1) return null;
    return { view: p.view, rect: p.rect, frame: p.plan.display };
  }

  private setCamera(p: PanelRender, spec: Camera, switched = false): void {
    this.dropControls(p);
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    let from: TransitionView | null = null;
    const width = wideWidth(spec);
    const flipped = switched && spec.kind === '3d' && p.wide !== null && p.wide !== width > 0;
    const carried = switched && !flipped && p.userMoved && !p.needsFit ? carriedView(p.camera, p.target, stretchOf(p.cameraSpec)) : null;
    if (switched) {
      if (this.transitions && !p.needsFit)
        from = p.transition !== null ? (p.transition.view ?? p.transition.from) : transitionView(p.camera, p.target, stretchOf(p.cameraSpec), aspect);
      if (flipped && p.sun !== null) this.leaveSunToFlip(p, p.sun, width > 0);
      const key = viewKey(p.cameraSpec);
      if (p.userMoved)
        p.keptViews.set(key, {
          camera: p.camera,
          target: p.target.clone(),
          halfWidth: p.halfWidth,
          halfHeight: p.halfHeight,
          turned: p.turned,
          atWindow: p.atWindow,
          homeDistance: p.homeDistance,
          widened: p.widened,
        });
      else p.keptViews.delete(key);
    } else {
      p.keptViews.clear();
      p.wide = null;
    }
    p.sun = null;
    p.transition = from === null ? null : { from, start: null, view: null, camera: new THREE.PerspectiveCamera() };
    p.cameraSpec = spec;
    if (spec.kind === '3d') p.wide = width > 0;
    let kept = p.keptViews.get(flipped ? narrowKey(spec) : viewKey(spec));
    if (flipped && width > 0 && kept !== undefined) kept = widerView(kept, width, aspect);
    const ortho = spec.kind === '2d' || spec.projection === 'orthographic';
    p.camera = kept?.camera ?? (ortho ? new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1) : new THREE.PerspectiveCamera(PERSPECTIVE_FOV_DEGREES, 1, 0.01, 100));
    const k = stretchOf(spec);
    p.scene.scale.copy(k);
    p.staticScene.scale.copy(k);
    p.underlayDirty = true;
    p.needsFit = kept === undefined;
    p.userMoved = kept !== undefined || carried !== null;
    p.carried = kept === undefined ? carried : null;
    if (kept !== undefined) {
      p.target.copy(kept.target);
      ({ halfWidth: p.halfWidth, halfHeight: p.halfHeight, turned: p.turned, atWindow: p.atWindow, homeDistance: p.homeDistance, widened: p.widened } = kept);
      this.aspect(p);
      if (carried !== null) this.carry(p, carried);
    }
    this.makeControls(p);
  }

  private carry(p: PanelRender, view: CarriedView): void {
    const cam = p.camera;
    const target = view.center.clone().multiply(stretchOf(p.cameraSpec));
    cam.updateMatrixWorld();
    const sight = cam.getWorldDirection(new THREE.Vector3());
    let depth = p.target.clone().sub(cam.position).dot(sight);
    if (cam instanceof THREE.PerspectiveCamera) depth = (view.half * cam.zoom) / Math.tan((cam.fov * Math.PI) / 360);
    else cam.zoom = (cam.top - cam.bottom) / (2 * view.half);
    p.fitting = true;
    cam.position.copy(target).addScaledVector(sight, -depth);
    cam.updateProjectionMatrix();
    p.target.copy(target);
    if (p.controls) {
      p.controls.target.copy(target);
      p.controls.update();
    }
    p.fitting = false;
  }

  private endTransition(p: PanelRender): void {
    if (p.transition === null) return;
    p.transition = null;
    const k = stretchOf(p.cameraSpec);
    p.scene.scale.copy(k);
    p.staticScene.scale.copy(k);
    p.underlayDirty = true;
  }

  private runTransition(p: PanelRender, now = performance.now()): void {
    const f = p.transition;
    if (f === null) return;
    f.start ??= now;
    const t = (now - f.start) / TRANSITION_MS;
    if (!(t < 1) || p.plan === null) {
      this.endTransition(p);
      return;
    }
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    const to = transitionView(p.camera, p.controls?.target ?? p.target, stretchOf(p.cameraSpec), aspect);
    const view = blendViews(f.from, to, t * t * (3 - 2 * t));
    f.view = view;
    const center = view.center.clone().multiply(view.stretch);
    const box = p.box === null || p.box.isEmpty() ? null : new THREE.Box3(p.box.min.clone().multiply(view.stretch), p.box.max.clone().multiply(view.stretch));
    const reach =
      box === null ? 1000 * view.half : 2 * (box.getCenter(new THREE.Vector3()).distanceTo(center) + box.getSize(new THREE.Vector3()).length()) + view.half;
    showView(f.camera, view, aspect, reach + (declaredWide(p.plan.declared)?.width ?? 0));
    p.scene.scale.copy(view.stretch);
    p.staticScene.scale.copy(view.stretch);
  }

  private renderStatic(p: PanelRender): void {
    const gl = this.gl!;
    if (p.sky.children.length > 0) gl.render(p.sky, p.drawn);
    if (p.staticScene.children.length > 0) gl.render(p.staticScene, p.drawn);
  }

  private drawStatic(p: PanelRender): void {
    const gl = this.gl!;
    if (p.staticScene.children.length === 0 || !this.cacheStatic || turns(p.cameraSpec) || p.flightCamera !== null) {
      this.renderStatic(p);
      return;
    }
    const size = gl.getDrawingBufferSize(this.buffer);
    if (this.underlay === null || this.underlay.width !== size.x || this.underlay.height !== size.y) {
      this.underlay?.dispose();
      this.underlay = pixelTarget(size.x, size.y, 0);
      gl.initRenderTarget(this.underlay);
      for (const q of this.panels.values()) q.underlayDirty = true;
    }
    const vp = gl.getCurrentViewport(this.viewport);
    if (!vp.equals(p.underlay)) {
      p.underlay.copy(vp);
      p.underlayDirty = true;
    }
    if (cameraMoved(p.drawn, p.cameraSeen)) p.underlayDirty = true;
    if (p.underlayDirty) {
      p.underlayDirty = false;
      const now = performance.now();
      p.coarse = this.coarseDrags && now - p.rebuiltAt < DRAG_REBUILD_GAP_MS;
      p.rebuiltAt = now;
      if (p.coarse) {
        this.drawCoarse(p, this.underlay, vp);
        this.scheduleRefine();
      } else this.drawFine(p, this.underlay, vp);
      for (const q of this.panels.values()) if (q !== p && overlaps(q.underlay, vp)) q.underlayDirty = true;
      this.restoreViewportFlooredByThree(gl);
    }
    this.blit.material.uniforms.uUnderlay!.value = this.underlay.texture;
    gl.render(this.blit.scene, this.blit.camera);
  }

  private restoreViewportFlooredByThree(gl: THREE.WebGLRenderer): void {
    gl.setViewport(gl.getViewport(this.cssViewport));
    gl.setScissor(gl.getScissor(this.cssScissor));
  }

  private drawCoarse(p: PanelRender, target: THREE.WebGLRenderTarget, r: THREE.Vector4): void {
    const gl = this.gl!;
    target.viewport.copy(r);
    target.scissor.copy(r);
    target.scissorTest = true;
    gl.setRenderTarget(target);
    gl.clear(true, false, true);
    this.renderStatic(p);
    gl.setRenderTarget(null);
  }

  private scheduleRefine(): void {
    if (this.refineTimer !== null) clearTimeout(this.refineTimer);
    this.refineTimer = setTimeout(() => {
      this.refineTimer = null;
      for (const q of this.panels.values()) {
        if (!q.coarse) continue;
        q.underlayDirty = true;
        q.rebuiltAt = -Infinity;
      }
      this.onChange();
    }, REFINE_AFTER_DRAG_MS);
  }

  private drawFine(p: PanelRender, target: THREE.WebGLRenderTarget, r: THREE.Vector4): void {
    const gl = this.gl!;
    let s = this.scratch;
    if (s === null || s.width < r.z || s.height < r.w) {
      s?.dispose();
      s = this.scratch = pixelTarget(Math.max(r.z, s?.width ?? 0), Math.max(r.w, s?.height ?? 0), 4);
    }
    s.viewport.set(0, 0, r.z, r.w);
    s.scissor.set(0, 0, r.z, r.w);
    s.scissorTest = true;
    gl.setRenderTarget(s);
    gl.clear(true, false, true);
    this.renderStatic(p);
    gl.setRenderTarget(null);
    this.region.min.set(0, 0);
    this.region.max.set(Math.min(r.z, target.width - r.x), Math.min(r.w, target.height - r.y));
    gl.copyTextureToTexture(s.texture, target.texture, this.region, this.corner.set(r.x, r.y));
  }

  private disposePanel(p: PanelRender): void {
    for (const d of p.flight?.from.draws.values() ?? []) d.dispose();
    for (const d of p.draws.values()) d.dispose();
    p.draws.clear();
    p.controls?.dispose();
    p.labels?.remove();
    this.panels.delete(p.id);
  }

  fly(pid: string, body: string): void {
    if (this.transitions) this.panel(pid).flyTo = body;
  }

  flightOf(pid: string): { from: string; s: number } | null {
    const p = this.panels.get(pid);
    if (p === undefined) return null;
    if (p.flight !== null) return { from: p.flight.fromPanel, s: p.flight.s };
    return p.flyTo !== null && p.plan !== null ? { from: p.plan.declaredId, s: 0 } : null;
  }

  private leave(p: PanelRender): PanelRender {
    const a = new PanelRender(p.id);
    a.ctx = p.ctx;
    a.plan = p.plan;
    a.cameraSpec = p.cameraSpec;
    a.camera = p.camera;
    a.target.copy(p.controls?.target ?? p.target);
    a.homeDistance = p.homeDistance;
    a.box = p.box;
    a.rect = p.rect;
    a.outer = p.outer;
    a.trueSize = p.trueSize;
    for (const [i, d] of p.draws) a.draws.set(i, d);
    p.draws.clear();
    for (const o of [...p.scene.children]) a.scene.add(o);
    for (const o of [...p.staticScene.children]) a.staticScene.add(o);
    for (const o of [...p.sky.children]) a.sky.add(o);
    a.scene.scale.copy(p.scene.scale);
    a.staticScene.scale.copy(p.staticScene.scale);
    const camera = () => (p.camera instanceof THREE.OrthographicCamera ? new THREE.OrthographicCamera() : new THREE.PerspectiveCamera());
    a.flightCamera = camera();
    p.flightCamera = camera();
    p.staticKey = '';
    p.underlayDirty = true;
    return a;
  }

  private endFlight(p: PanelRender): void {
    const f = p.flight;
    if (f === null) return;
    p.flight = null;
    p.flightCamera = null;
    p.flightZoom = 1;
    for (const d of f.from.draws.values()) {
      d.group.removeFromParent();
      this.retired.push(d);
    }
    for (const d of p.draws.values()) if (d instanceof BodyDraw) d.land();
    if (p.controls !== null) p.controls.enabled = true;
    p.underlayDirty = true;
    this.onChange();
  }

  private frameMap(a: PanelRender, b: PanelRender, state: State, q: number, out: FrameMap): boolean {
    const pa = a.plan;
    const pb = b.plan;
    if (pa === null || pb === null) return false;
    if (pa.display === pb.display) {
      out.matrix.identity();
      out.rotation.identity();
      out.scale = 1;
      return true;
    }
    const env = (p: PanelRender, plan: PanelPlan): LayerEnv => ({
      scope: plan.scope,
      frames: p.ctx!.geometry.frames,
      clock: this.ctx.scene.clock,
      channel: state.clock.channel,
      q,
      display: plan.display,
    });
    const m = out.matrix;
    if (pa.reference !== null) referenceMatrix(env(a, pa), pb.display, pa.reference, m);
    else if (pb.reference !== null) referenceMatrix(env(b, pb), pa.display, pb.reference, m).invert();
    else return false;
    const k = flightScratch.k;
    m.decompose(flightScratch.p, out.rotation, k);
    out.scale = (k.x + k.y + k.z) / 3;
    return out.scale > 0 && [k.x, k.y, k.z].every((x) => Math.abs(x - out.scale) <= UNIFORM_SCALE_TOLERANCE * out.scale);
  }

  private runFlight(p: PanelRender, state: State, q: number, now = performance.now()): void {
    const f = p.flight;
    if (f === null) return;
    const a = f.from;
    a.rect = p.rect;
    a.outer = p.outer;
    a.clearance = p.clearance;
    this.advance(a, state, q);
    f.start ??= now;
    const t = (now - f.start) / FLIGHT_MS;
    const mapped = this.frameMap(a, p, state, q, f.map);
    const ta = flightTarget(a, f.body, f.ta);
    const tb = flightTarget(p, f.body, f.tb);
    if (mapped && ta === null && tb !== null) f.ta.copy(tb).applyMatrix4(f.map.matrix);
    if (mapped && tb === null && ta !== null) f.tb.copy(ta).applyMatrix4(flightScratch.m.copy(f.map.matrix).invert());
    if (!(t < 1) || !mapped || (ta === null && tb === null) || a.camera.type !== p.camera.type) {
      this.endFlight(p);
      return;
    }
    if (p.controls !== null) p.controls.enabled = false;
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    f.startPose ??= flightPose(a.camera, f.ta, aspect, null, emptyPose());
    flightPose(p.transition?.camera ?? p.camera, f.tb, aspect, f.map, f.endPose);
    if (!posesFly(f.startPose, f.endPose)) {
      this.endFlight(p);
      return;
    }
    f.s = smoothstep(t);
    blendPoses(f.startPose, f.endPose, f.s, f.pose);
    a.flightZoom = f.startPose.half / f.pose.half;
    p.flightZoom = f.endPose.half / f.pose.half;
    placeFlightCamera(a.flightCamera!, f.pose, f.ta, aspect, null, flightReach(a, f.ta));
    placeFlightCamera(p.flightCamera!, f.pose, f.tb, aspect, f.map, flightReach(p, f.tb));
  }

  private replan(p: PanelRender, state: State): void {
    const scene = this.ctx.scene;
    const flyTo = p.flyTo;
    p.flyTo = null;
    let plan: PanelPlan;
    try {
      plan = planPanel(scene, this.ctx.geometry, state, p.id);
      p.error = null;
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      p.error = e.message;
      p.planBeforeError = p.plan ?? p.planBeforeError;
      p.plan = null;
      for (const d of p.draws.values()) d.group.visible = false;
      return;
    }
    const prev = p.plan ?? p.planBeforeError;
    const spec = plan.camera;
    const same = prev !== null && prev.declaredId === plan.declaredId;
    if (!same) this.endFlight(p);
    if (!same && prev !== null && flyTo !== null && flies(p.cameraSpec, spec))
      p.flight = {
        from: this.leave(p),
        fromPanel: prev.declaredId,
        body: flyTo,
        start: null,
        s: 0,
        startPose: null,
        endPose: emptyPose(),
        pose: emptyPose(),
        map: { matrix: new THREE.Matrix4(), rotation: new THREE.Quaternion(), scale: 1 },
        ta: new THREE.Vector3(),
        tb: new THREE.Vector3(),
      };
    if (p.ctx !== this.ctx) {
      this.retireDrawsOf(p);
      p.ctx = this.ctx;
    }
    if (!same) p.keptViews.clear();
    const kept = (dot: Dot | null): Dot | null =>
      same &&
      dot !== null &&
      plan.layers.some((l) => l.kind === 'trajectories' && l.index === dot.layer && l.set?.id === dot.set && l.set.def.labels?.[dot.member] === dot.text)
        ? dot
        : null;
    p.tapped = kept(p.tapped);
    p.pointed = kept(p.pointed);
    p.unnamed = kept(p.unnamed);
    const switched = same && (prev.scope.scene === scene || (p.keepView && narrowKey(spec) === narrowKey(p.cameraSpec)));
    if (!same || cameraKey(spec) !== cameraKey(p.nextSpec ?? p.cameraSpec)) {
      if (same && p.keepView && viewKey(spec) === viewKey(p.cameraSpec)) p.nextSpec = spec;
      else {
        p.nextSpec = null;
        this.setCamera(p, spec, switched);
      }
    }
    const content = contentKey(plan);
    if (content !== p.content) {
      p.content = content;
      if (!p.keepView && !(same && (p.userMoved || (prev !== null && onlyShownChanged(prev, plan))))) this.refit(p.id);
    }
    if (p.keepView && !p.needsFit) p.held = true;
    p.keepView = false;
    p.plan = plan;
    p.planBeforeError = null;
    const keep = new Set<number>();
    const theme = JSON.stringify(this.ctx.theme);
    try {
      for (const lp of plan.layers) {
        let key: string;
        if (lp.kind === 'trajectories') {
          if (lp.set === null) continue;
          const color = `${JSON.stringify(lp.color ?? null)}\0${theme}`;
          const free = spec.kind === '2d' && spec.aspect === 'free';
          const plane = lp.layer.fill !== undefined || (lp.layer.dash !== undefined && free) ? String(spec.kind === '2d' ? planeAxes(spec) : [0, 1]) : '';
          key = `trajectory\0${plan.declaredId}\0${lp.index}\0${lp.set.id}\0${plan.display}\0${lp.channel ?? ''}\0${color}\0${plane}`;
        } else if (lp.kind === 'arrow') {
          if (lp.set === null) continue;
          const look = JSON.stringify([lp.layer.color ?? null, theme, lp.layer.opacity, lp.layer.width, lp.layer.head]);
          key = `arrow\0${plan.declaredId}\0${lp.index}\0${lp.set.id}\0${plan.display}\0${lp.channel}\0${look}`;
        } else if (lp.kind === 'inset_box') {
          key = `inset_box\0${plan.declaredId}\0${lp.index}\0${JSON.stringify([lp.layer, theme])}`;
        } else if (lp.kind === 'points' || lp.kind === 'label') {
          if (lp.kind === 'points' && lp.set === null) continue;
          const color = lp.kind === 'points' ? JSON.stringify(lp.color ?? null) : '';
          key = `${lp.kind}\0${plan.declaredId}\0${lp.index}\0${lp.set?.id ?? ''}\0${plan.display}\0${JSON.stringify(lp.layer)}\0${color}\0${theme}`;
        } else if (lp.kind === 'morph' || lp.kind === 'surface' || lp.kind === 'stars') {
          key = `${lp.kind}\0${plan.declaredId}\0${lp.index}\0${JSON.stringify(lp.layer)}\0${theme}`;
        } else if (lp.kind === 'body')
          key = `body\0${plan.declaredId}\0${lp.index}\0${plan.display}\0${theme}\0${lp.layer.true_size === true}\0${this.ctx.trueSize === true}`;
        else key = `${lp.kind}\0${plan.declaredId}\0${lp.index}\0${plan.display}\0${theme}\0${cameraKey(spec)}`;
        keep.add(lp.index);
        const old = p.draws.get(lp.index);
        if (old !== undefined && old.key === key) {
          old.group.visible = true;
          continue;
        }
        if (old !== undefined) {
          old.group.removeFromParent();
          old.dispose();
          p.draws.delete(lp.index);
        }
        const draw: Draw =
          lp.kind === 'trajectories'
            ? new TrajectoryDraw(this.ctx, lp as TrajectoryPlan & { set: SetData }, plan.display, key)
            : lp.kind === 'arrow'
              ? new ArrowDraw(this.ctx, lp as ArrowPlan & { set: SetData }, key)
              : lp.kind === 'inset_box'
                ? new InsetBoxDraw(this.ctx, lp.layer, key)
                : lp.kind === 'body'
                  ? new BodyDraw(this.ctx, lp.layer, key, () => {
                      p.underlayDirty = true;
                      this.onChange();
                    })
                  : lp.kind === 'points'
                    ? new PointsDraw(this.ctx, lp as PointsPlan & { set: SetData }, key)
                    : lp.kind === 'label'
                      ? new LabelDraw(lp.layer, key)
                      : lp.kind === 'morph'
                        ? new MorphDraw(this.ctx, lp.layer, key, lp.index)
                        : lp.kind === 'surface'
                          ? new SurfaceDraw(this.ctx, lp.layer, key)
                          : lp.kind === 'stars'
                            ? new StarsDraw(lp.layer, this.ctx.geometry.data, this.ctx.theme, key)
                            : new MarkDraw(this.ctx, lp.layer, p.cameraSpec, key);
        draw.group.renderOrder = lp.index;
        let k = 0;
        for (const o of draw.group.children) o.renderOrder = 256 * lp.index + k++;
        p.draws.set(lp.index, draw);
        if (draw instanceof MarkDraw && p.box !== null) draw.layout(p.box, p.cameraSpec, stretchOf(p.cameraSpec));
      }
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      p.error = e.message;
      p.planBeforeError = p.plan ?? p.planBeforeError;
      p.plan = null;
      for (const d of p.draws.values()) d.group.visible = false;
      return;
    }
    for (const [index, d] of [...p.draws]) {
      if (keep.has(index)) continue;
      d.group.removeFromParent();
      d.dispose();
      p.draws.delete(index);
    }
    const keys: string[] = [];
    let inStaticRun = true;
    for (const lp of plan.layers) {
      const d = p.draws.get(lp.index);
      if (d === undefined) continue;
      if (d instanceof StarsDraw) {
        p.sky.add(d.group);
        keys.push(d.key);
        continue;
      }
      inStaticRun &&= d instanceof TrajectoryDraw && d.isStatic;
      (inStaticRun ? p.staticScene : p.scene).add(d.group);
      if (inStaticRun) keys.push(d.key);
    }
    p.trueSize = [...p.draws.values()].some((d) => d instanceof BodyDraw && d.trueSize);
    const staticKey = keys.join('\n');
    if (staticKey !== p.staticKey) {
      p.staticKey = staticKey;
      p.underlayDirty = true;
    }
  }

  private advance(p: PanelRender, state: State, q: number): void {
    const plan = p.plan;
    if (plan === null || p.ctx === null) return;
    const scene = this.ctx.scene;
    const env: LayerEnv = { scope: plan.scope, frames: p.ctx.geometry.frames, clock: scene.clock, channel: state.clock.channel, q, display: plan.display };
    p.error = null;
    const axes = p.cameraSpec.kind === '2d' ? planeAxes(p.cameraSpec) : ([0, 1] as [number, number]);
    p.light = null;
    try {
      const light = p.cameraSpec.kind === '3d' && scene.light !== undefined ? lightPosition(env, plan.reference) : null;
      if (light !== null) p.light = p.lightAt.set(light[0], light[1], light[2]).multiply(p.scene.scale);
      for (const lp of plan.layers) {
        const d = p.draws.get(lp.index);
        if (d instanceof TrajectoryDraw && lp.kind === 'trajectories') {
          d.planeAxes = axes;
          if (d.referenceContext) d.place(env, plan.reference);
          if (d.update(lp, scene, q) && d.isStatic) p.underlayDirty = true;
        } else if (d instanceof ArrowDraw && lp.kind === 'arrow') d.update(layerEnv(env, lp.layer), lp as ArrowPlan & { set: SetData });
        else if (d instanceof InsetBoxDraw && lp.kind === 'inset_box') d.update(env, plan.reference);
        else if (d instanceof BodyDraw && lp.kind === 'body') d.update(env, lp.layer, plan.reference);
        else if (d instanceof PointsDraw && lp.kind === 'points') d.update(layerEnv(env, lp.layer), lp);
        else if (d instanceof LabelDraw && lp.kind === 'label') d.update(env, lp, plan.reference);
        else if (d instanceof MorphDraw && lp.kind === 'morph') d.update(env, lp.layer);
        else if (d instanceof SurfaceDraw && lp.kind === 'surface') d.update(env, lp.layer);
        else if (d instanceof StarsDraw && lp.kind === 'stars' && d.update(env, lp.layer, plan.reference)) p.underlayDirty = true;
      }
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      p.error = e.message;
    }
  }

  private fit(p: PanelRender): void {
    const box = new THREE.Box3();
    const b = p.plan === null ? null : fitBox(p.plan, this.ctx.geometry);
    if (b !== null) box.set(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5]));
    else
      for (const d of p.draws.values())
        if ((d instanceof BodyDraw && d.group.visible) || d instanceof PointsDraw || d instanceof MorphDraw || d instanceof SurfaceDraw) d.extend(box);
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const spec = p.cameraSpec;
    const k = stretchOf(spec);
    const seen = new THREE.Box3(box.min.clone().multiply(k), box.max.clone().multiply(k));
    const center = seen.getCenter(new THREE.Vector3());
    const size = seen.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 1e-9);
    const { up, normal } = cameraBasis(spec);
    const cam = p.camera;
    p.fitting = true;
    if (cam instanceof THREE.OrthographicCamera) {
      ({ halfWidth: p.halfWidth, halfHeight: p.halfHeight } = orthoFit(seen, spec, p.rect.w / Math.max(1, p.rect.h)));
      const dist = 4 * radius + 1;
      const reach = 10 * (center.length() + dist + radius);
      cam.near = -reach;
      cam.far = reach;
      cam.zoom = 1;
      cam.position.copy(center).addScaledVector(normal, dist);
    } else {
      const vertical = (cam.fov * Math.PI) / 360;
      const half = Math.min(vertical, Math.atan(Math.tan(vertical) * (Math.max(1, p.rect.w) / Math.max(1, p.rect.h))));
      const dist = (radius / Math.sin(half)) * 1.08;
      p.homeDistance = dist;
      cam.position.copy(center).addScaledVector(normal, dist);
    }
    cam.up.copy(up);
    cam.lookAt(center);
    p.target.copy(center);
    p.turned = 0;
    p.widened = null;
    this.aspect(p);
    if (p.controls) {
      p.controls.target.copy(center);
      p.controls.update();
    }
    for (const d of p.draws.values()) if (d instanceof MarkDraw) d.layout(box, spec, k);
    p.box = box;
    p.fitting = false;
    p.needsFit = false;
    p.atWindow = false;
    if (p.carried !== null) {
      this.carry(p, p.carried);
      p.carried = null;
    }
  }

  private aspect(p: PanelRender): void {
    const aspect = Math.max(1, p.rect.w) / Math.max(1, p.rect.h);
    const cam = p.camera;
    const target = p.controls?.target ?? p.target;
    const widened = (at: number) => p.widened !== null && Math.abs(at / p.widened - 1) < 1e-6;
    const keepsWidth = widened(zoomScale(cam, target));
    if (cam instanceof THREE.OrthographicCamera) {
      if (keepsWidth) p.halfHeight = p.halfWidth / aspect;
      else if (!freeAspect(p.cameraSpec)) p.halfWidth = p.halfHeight * aspect;
      cam.top = p.halfHeight;
      cam.bottom = -p.halfHeight;
      cam.left = -p.halfWidth;
      cam.right = p.halfWidth;
    } else {
      const ratio = cam.aspect / aspect;
      const from = p.sun?.from;
      if (from !== undefined && widened(from.position.distanceTo(from.target))) from.position.sub(from.target).multiplyScalar(ratio).add(from.target);
      if (keepsWidth) {
        cam.position.sub(target).multiplyScalar(ratio).add(target);
        p.homeDistance *= ratio;
      }
      if (p.widened !== null) p.widened *= ratio;
      cam.aspect = aspect;
    }
    cam.updateProjectionMatrix();
  }

  private autoRotate(p: PanelRender, q: number): void {
    const spec = p.cameraSpec;
    if (spec.kind !== '3d' || spec.auto_rotate === undefined) return;
    const angle = (spec.auto_rotate * q * Math.PI) / 180;
    const target = p.controls?.target ?? p.target;
    p.camera.position
      .sub(target)
      .applyAxisAngle(cameraBasis(spec).up, angle - p.turned)
      .add(target);
    p.camera.lookAt(target);
    p.turned = angle;
  }

  private follow(p: PanelRender): void {
    const spec = p.cameraSpec;
    p.view = spec.kind === '2d' && p.camera instanceof THREE.OrthographicCamera ? planeView(p.camera, spec, p.rect.w, p.rect.h) : null;
    if (p.view === null || spec.kind !== '2d') return;
    for (const d of p.draws.values()) if (d instanceof MarkDraw) d.follow(p.view, spec);
  }

  private programOf(gl: THREE.WebGLRenderer, part: PartOfDraw): { isReady(): boolean } | undefined {
    return (gl.properties.get(part.material) as { currentProgram?: { isReady(): boolean } }).currentProgram;
  }

  private partPerProgram(gl: THREE.WebGLRenderer, draw: MorphDraw | SurfaceDraw): PartOfDraw[] {
    const parts = draw.group.children as PartOfDraw[];
    return [...new Map(parts.map((part) => [this.programOf(gl, part), part])).values()];
  }

  private drawAhead(gl: THREE.WebGLRenderer): void {
    const part = this.undrawn[0];
    if (part === undefined) return;
    this.onChange();
    if (this.programOf(gl, part)?.isReady() === false) return;
    this.undrawn.shift();
    if (part.parent?.parent == null) return;
    const { visible, geometry } = part;
    const { start, count } = geometry.drawRange;
    part.visible = true;
    geometry.setDrawRange(start, Math.max(3, count));
    gl.setScissorTest(true);
    gl.setScissor(0, 0, 1, 1);
    gl.render(part, this.blit.camera);
    part.visible = visible;
    geometry.setDrawRange(start, count);
  }

  renderAt(state: State, q: number, width: number, height: number, pixelRatio: number): Map<string, string> {
    const gl = this.gl;
    if (gl === null) return new Map();
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w !== this.size.w || h !== this.size.h || pixelRatio !== this.size.ratio) {
      gl.setDrawingBufferSize(w, h, pixelRatio);
      this.size = { w, h, ratio: pixelRatio };
    }
    const s = timeAt(this.ctx.scene.clock, q);
    const tiles = tile(layoutAt(state.layout, s), { x: 0, y: 0, w, h }, GUTTER);
    const drawn = [...tiles.panels].filter(([pid]) => !isParameterPanel(this.ctx.scene.panels[state.panels[pid]!.panel]!));
    for (const p of [...this.panels.values()]) if (!drawn.some(([pid]) => pid === p.id)) this.disposePanel(p);
    const replan = state !== this.lastState;
    this.lastState = state;
    const errors = new Map<string, string>();

    this.drawAhead(gl);
    gl.setScissorTest(false);
    gl.setClearColor(this.background, 1);
    gl.clear();
    gl.setScissorTest(true);
    const displayed = (p: PanelRender) => p.error === null && p.rect.w >= 1 && p.rect.h >= 1 && opacityAt(p.plan?.declared.opacity, s) > 0;
    const kept = new Set<string>();
    for (const [pid] of drawn) {
      const p = this.panel(pid);
      if (!replan && (p.plan !== null || p.error !== null)) continue;
      if (p.keepView) kept.add(pid);
      this.replan(p, state);
    }
    this.ctx.geometry.shareColumns();
    for (const [pid, outer] of drawn) {
      const p = this.panel(pid);
      const rect = inset(outer, (p.plan ?? p.planBeforeError)?.declared.margin);
      const resized = rect.w !== p.rect.w || rect.h !== p.rect.h;
      p.outer = outer;
      p.rect = rect;
      this.advance(p, state, q);
      if (p.needsFit || (resized && !p.userMoved && !p.held && !kept.has(pid))) this.fit(p);
      else if (resized) this.aspect(p);
      this.keyed(p, state, q);
      this.keyed3d(p, q);
      this.autoRotate(p, q);
      this.followLight(p);
      this.follow(p);
      this.runTransition(p);
      this.runFlight(p, state, q);
      depthRange(p);
      this.dress(p, q, w, h, pixelRatio);
      if (p.flight !== null) this.dress(p.flight.from, q, w, h, pixelRatio);
    }
    if (!this.compiled && drawn.some(([pid]) => displayed(this.panel(pid)))) {
      for (const [pid] of drawn) {
        const p = this.panel(pid);
        if (p.error !== null) continue;
        for (const scene of [p.sky, p.staticScene, p.scene]) gl.compile(scene, p.drawn);
        for (const d of p.draws.values()) if (d instanceof MorphDraw || d instanceof SurfaceDraw) this.undrawn.push(...this.partPerProgram(gl, d));
      }
      gl.getContext().flush();
      this.compiled = true;
      if (this.undrawn.length > 0) this.onChange();
    }
    this.ctx.geometry.dropColumns();
    for (const [pid] of drawn) {
      const p = this.panel(pid);
      const rect = p.rect;
      if (p.error !== null) {
        errors.set(pid, p.error);
        continue;
      }
      if (!displayed(p)) continue;
      const y = h - rect.y - rect.h;
      gl.setViewport(rect.x, y, rect.w, rect.h);
      gl.setScissor(rect.x, y, rect.w, rect.h);
      const f = p.flight;
      if (f === null) this.paint(p);
      else {
        this.paint(f.s < 0.5 ? p : f.from);
        this.veil.material.uniforms.uColor!.value.set(
          this.background.r,
          this.background.g,
          this.background.b,
          1 - smoothstep(f.s < 0.5 ? 2 * f.s : 2 - 2 * f.s),
        );
        gl.render(this.veil.scene, this.blit.camera);
        gl.clearDepth();
        this.paint(f.s < 0.5 ? f.from : p);
      }
      this.placeLabels(p);
    }
    gl.setScissorTest(false);
    this.dropRetired();
    for (const [pid] of tiles.panels) {
      const r = this.panels.get(pid);
      if (r?.transition == null && r?.flight == null && ![...(r?.draws.values() ?? [])].some((d) => d instanceof BodyDraw && d.fading)) continue;
      this.onChange();
      break;
    }
    return errors;
  }

  private dress(p: PanelRender, q: number, w: number, h: number, pixelRatio: number): void {
    p.drawn.updateMatrixWorld();
    for (const d of p.draws.values()) {
      if (!(d instanceof BodyDraw)) continue;
      if (p.flight !== null) d.prepare(p.camera, p.cameraSpec, p.rect, p.scene.scale);
      d.place(p.drawn, p.cameraSpec, p.rect, p.scene.scale);
    }
    for (const d of p.draws.values())
      if (d instanceof MarkDraw && d.plane !== null) {
        d.plane.target.copy(p.controls?.target ?? p.target);
        d.plane.across = p.rect.w;
      }
    const shown = p.flightCamera ?? p.camera;
    const ortho = shown instanceof THREE.OrthographicCamera ? shown : null;
    const screen = p.cameraSpec.kind === '3d';
    const flat = screen ? null : ortho;
    const across = flat === null ? 1 : p.rect.w / Math.max(1e-12, (flat.right - flat.left) / flat.zoom);
    const up = flat === null ? 1 : p.rect.h / Math.max(1e-12, (flat.top - flat.bottom) / flat.zoom);
    for (const lp of p.plan?.layers ?? []) {
      const d = p.draws.get(lp.index);
      if (!(d instanceof TrajectoryDraw) || lp.kind !== 'trajectories' || !(d.setPixels(across, up) || (screen && d.screenDist())) || p.error !== null)
        continue;
      if (d.update(lp, this.ctx.scene, q) && d.isStatic) p.underlayDirty = true;
    }
    for (const d of p.draws.values()) if (d instanceof TrajectoryDraw) d.placeDash(p.drawn, p.rect, w, h, 1 / pixelRatio, screen);
    const zoom = zoomPastHome(p);
    for (const d of p.draws.values()) if (d instanceof TrajectoryDraw) d.zoomOut(zoom);
    standApart(p);
  }

  private paint(p: PanelRender): void {
    const gl = this.gl!;
    const rect = p.rect;
    for (const d of p.draws.values()) d.resize?.(rect.w, rect.h);
    for (const d of p.draws.values()) if (d instanceof InsetBoxDraw) d.place(p, d.target === null ? undefined : this.panels.get(d.target));
    if (p.trueSize || p.depthTested) testLiveDepth(p);
    this.drawStatic(p);
    if (p.trueSize) gl.clearDepth();
    gl.render(p.scene, p.drawn);
    this.paintLightGlow(p);
    p.lightMarkAt = null;
    if (p.light === null || p.error !== null) return;
    this.lightMark ??= new LightMark();
    p.lightMarkAt = this.lightMark.place(this.ctx, p.drawn, p.light, rect, lightMarkBand(p));
    if (p.lightMarkAt !== null) gl.render(this.lightMark.scene, p.drawn);
  }

  private paintLightGlow(p: PanelRender): void {
    if (p.error !== null || p.cameraSpec.kind !== '3d' || lightBackground(this.ctx.theme)) return;
    const bodies = [...p.draws.values()].filter((d): d is BodyDraw & { disc: LightOnScreen } => d instanceof BodyDraw && d.disc !== null);
    const emitter = bodies.find((d) => d.isLight);
    if (emitter === undefined) return;
    const light = emitter.disc;
    const seen = emitter.opacity * Math.min(1, ...bodies.filter((d) => d !== emitter).map((d) => lightSeen(light, d.disc)));
    const fov = p.drawn instanceof THREE.PerspectiveCamera ? p.drawn.fov : PERSPECTIVE_FOV_DEGREES;
    if (this.lightGlow.set(p.rect.w, p.rect.h, light, this.ctx.trueSize ? 0 : emitter.size / 2, lightGlowStrength(light.radius, p.rect.h / 2, fov), seen))
      this.gl!.render(this.lightGlow.scene, p.drawn);
  }

  private labelItems(p: PanelRender): (PanelLabel & { hidden: boolean })[] {
    if (p.plan === null || p.transition !== null || p.flight !== null) return [];
    type Item = PanelLabel & { hidden: boolean };
    const items: Item[] = [];
    const ticksAndTitles: Item[] = [];
    const bodies: { item: Item; disc: number[] | null; draw: BodyDraw; index: number }[] = [];
    const labelLayerBoxes: number[][] = [];
    const frame = this.ctx.scene.frames[p.plan.display];
    const names: StaticText[] = frame?.axes ?? ['$x$', '$y$', '$z$'];
    const sight = p.camera.getWorldDirection(new THREE.Vector3());
    const k = stretchOf(p.cameraSpec);
    const ox = p.rect.x - p.outer.x;
    const oy = p.rect.y - p.outer.y;
    const bars = barsBox(p.clearance, p.outer.w);
    const add = (text: PanelLabel['text'], at: THREE.Vector3, dx: number, hide: boolean): Item => {
      const s = at.clone().multiply(k).project(p.camera);
      const x = ((s.x + 1) / 2) * p.rect.w + dx;
      const y = ((1 - s.y) / 2) * p.rect.h;
      const inside = s.z > -1 && s.z < 1 && x >= 0 && x <= p.rect.w && y >= 0 && y <= p.rect.h;
      const item = { text, x: x + ox, y: y + oy, hidden: hide || !inside };
      items.push(item);
      return item;
    };
    const onLeft = (text: PanelLabel['text'], at: THREE.Vector3, gap: number, hide: boolean): Item => {
      items.pop();
      const item = add(text, at, -gap, hide);
      item.align = 'end';
      return item;
    };
    const cut = (l: Item) => l.hidden || labelBox(l)[2] > ox + p.rect.w;
    const marks = [...p.draws.values()].filter((d): d is MarkDraw => d instanceof MarkDraw);
    if (p.view !== null && p.cameraSpec.kind === '2d') {
      const [ix, iy] = planeAxes(p.cameraSpec);
      const title = (i: number) => axisTitle(names[i], frame?.unit);
      const axes = marks.some((d) => d.follows && d.kind === 'axes');
      const ticks = marks.some((d) => d.ticks);
      for (const l of planeLabels(p.view, ticks, axes ? [title(ix), title(iy)] : null, p.clearance.header - oy, Math.max(0, (p.clearance.strip ?? 0) - ox))) {
        const item = { ...l, x: l.x + ox, y: l.y + oy, hidden: false };
        items.push(item);
        ticksAndTitles.push(item);
      }
    }
    for (const [index, d] of p.draws) {
      if (d instanceof MarkDraw && d.kind === 'axes' && !d.follows && d.box === null) {
        d.tips.forEach((tip, i) => {
          const name = axisTitle(names[i], undefined);
          const factor = k.getComponent(i);
          const title = plainText(name) !== '' && factor !== 1 ? withSuffix(name, ` ×${Number(factor.toPrecision(4))}`) : name;
          ticksAndTitles.push(add(title, tip, 4, Math.abs(tip.clone().multiply(k).normalize().dot(sight)) > 0.99));
        });
      } else if (d instanceof BodyDraw && d.label !== null && d.at !== null && d.group.visible && d.apart > 0) {
        const r = d.extent;
        const item = add(d.label, d.at, r + 3, d.covers);
        const cx = item.x - r - 3;
        const disc = (d.trueSize ? d.covers : item.hidden) ? null : [cx - r, item.y - r, cx + r, item.y + r];
        const flips = (d.trueSize && !d.covers && cut(item)) || (bars !== null && labelOver(item, bars));
        const placed = flips ? onLeft(d.label, d.at, r + 3, d.covers) : item;
        if (d.apart < 1) placed.opacity = d.apart;
        bodies.push({ item: placed, disc, draw: d, index });
      } else if (d instanceof LabelDraw && d.box !== null && d.opacity > 0 && p.error === null) {
        const a = this.labelAnchor(p, d, k);
        if (a !== null) labelLayerBoxes.push([a[0] + ox + d.box[0], a[1] + oy + d.box[1], a[0] + ox + d.box[2], a[1] + oy + d.box[3]]);
      }
    }
    const covered = [bars, p.clearance.end ?? null].filter((box) => box !== null);
    const dots = this.namedDots(p).map(({ text: name, at, radius }) => {
      const text = pointLabel(name);
      const item = add(text, at.divide(k), radius + 3, false);
      return cut(item) || covered.some((box) => labelOver(item, box)) ? onLeft(text, at, radius + 3, false) : item;
    });
    for (const box of covered) for (const l of items) if (labelOver(l, box)) l.hidden = true;
    const shown: (readonly number[])[] = [...labelLayerBoxes];
    dots.forEach((dot, i) => {
      dot.hidden ||= i > 0 && !dots[0]!.hidden && labelsOverlap(dot, dots[0]!);
      if (!dot.hidden) shown.push(labelLineBox(dot));
    });
    const drawnLarger = (a: (typeof bodies)[number], b: (typeof bodies)[number]) => b.draw.extent - a.draw.extent || a.index - b.index;
    for (const body of bodies.sort((a, b) => b.draw.labelRank - a.draw.labelRank || drawnLarger(a, b))) {
      const { item, draw } = body;
      const box = labelLineBox(item);
      const clear = draw.collided ? LABEL_REVEAL_HYSTERESIS : 0;
      draw.collided =
        !item.hidden &&
        (shown.some((s) => boxesOverlap(box, s, clear)) || bodies.some((o) => o.disc !== null && drawnLarger(o, body) < 0 && boxesOverlap(box, o.disc, clear)));
      if (draw.collided) item.hidden = true;
      else if (!item.hidden) shown.push(box);
    }
    if (shown.length > 0)
      for (const t of ticksAndTitles) {
        const box = labelBox(t);
        if (shown.some((s) => boxesOverlap(box, s))) t.hidden = true;
      }
    return items;
  }

  private labelAnchor(p: PanelRender, d: LabelDraw, k: THREE.Vector3): [number, number] | null {
    const at = d.layer.at as { screen?: [number, number] };
    if (at !== null && typeof at === 'object' && 'screen' in at && at.screen !== undefined) return [at.screen[0] * p.rect.w, at.screen[1] * p.rect.h];
    if (d.at === null) return null;
    const v = d.at.clone().multiply(k).project(p.camera);
    const x = ((v.x + 1) / 2) * p.rect.w;
    const y = ((1 - v.y) / 2) * p.rect.h;
    return v.z > -1 && v.z < 1 && x >= -0.5 && x <= p.rect.w + 0.5 && y >= -0.5 && y <= p.rect.h + 0.5 ? [x, y] : null;
  }

  labels(pid: string): PanelLabel[] {
    const p = this.panels.get(pid);
    return p === undefined
      ? []
      : this.labelItems(p)
          .filter((l) => !l.hidden)
          .map(({ hidden: _, ...l }) => l);
  }

  colorbars(pid: string): Colorbar[] {
    const p = this.panels.get(pid);
    const bars: Colorbar[] = [];
    if (p === undefined) return bars;
    for (const d of p.draws.values()) {
      if (!(d instanceof TrajectoryDraw) || !d.group.visible) continue;
      const b = d.colorbar();
      if (b !== null) bars.push(b);
    }
    return mergeColorbars(bars);
  }

  private placeLabels(p: PanelRender): void {
    const el = p.labels;
    if (el === null) return;
    p.labelFamily ??= getComputedStyle(el).fontFamily || null;
    measureLabelsWith(canvasLabelMeasure, p.labelFamily);
    const items = this.labelItems(p);
    while (el.children.length < items.length) el.appendChild(document.createElement('span'));
    while (el.children.length > items.length) el.lastChild!.remove();
    items.forEach((it, i) => {
      const span = el.children[i] as HTMLElement;
      writeLabel(span, it.text);
      span.hidden = it.hidden;
      span.style.opacity = it.opacity === undefined ? '' : String(it.opacity);
      const shift = it.align === 'center' ? '-50%' : it.align === 'end' ? '-100%' : '0';
      span.style.transformOrigin = '0 0';
      span.style.fontSize = it.kind === 'title' ? '13px' : '';
      span.style.transform = `translate(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px)${it.rotate ? ' rotate(-90deg)' : ''} translate(${shift}, -50%)`;
    });
  }

  private keyed(p: PanelRender, state: State, q: number): void {
    const spec = p.cameraSpec;
    p.window = null;
    if (spec.kind !== '2d' || spec.keyframes === undefined || p.plan === null || p.userMoved || !(p.camera instanceof THREE.OrthographicCamera)) return;
    const scene = this.ctx.scene;
    const env: LayerEnv = {
      scope: p.plan.scope,
      frames: this.ctx.geometry.frames,
      clock: scene.clock,
      channel: state.clock.channel,
      q,
      display: p.plan.display,
    };
    let win: CameraWindow | null;
    try {
      win = cameraAt(env, p.plan.declared, this.ctx.geometry.sets, p.plan.reference);
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      p.error = e.message;
      return;
    }
    if (win === null) {
      if (p.atWindow) this.fit(p);
      return;
    }
    p.window = win;
    p.atWindow = true;
    const cam = p.camera;
    const { right, up, normal } = cameraBasis(spec);
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    const hw = win.width / 2;
    const hh = win.height !== null ? win.height / 2 : hw / aspect;
    const depth = cam.position.dot(normal);
    const center = right.clone().multiplyScalar(win.center[0]).addScaledVector(up, win.center[1]);
    const target = center.clone().addScaledVector(normal, p.target.dot(normal));
    p.fitting = true;
    p.halfWidth = hw;
    p.halfHeight = hh;
    cam.left = -hw;
    cam.right = hw;
    cam.top = hh;
    cam.bottom = -hh;
    cam.zoom = 1;
    cam.position.copy(center).addScaledVector(normal, depth);
    cam.up.copy(up);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    p.target.copy(target);
    if (p.controls) {
      p.controls.target.copy(target);
      p.controls.update();
    }
    p.fitting = false;
  }

  private keyed3d(p: PanelRender, q: number): void {
    const spec = p.cameraSpec;
    if (spec.kind !== '3d' || spec.keyframes === undefined || p.userMoved) return;
    const view = cameraView(spec.keyframes, timeAt(this.ctx.scene.clock, q));
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const [u1, u2, u3] =
      spec.up === 'x' ? [v(0, 1, 0), v(0, 0, 1), v(1, 0, 0)] : spec.up === 'y' ? [v(0, 0, 1), v(1, 0, 0), v(0, 1, 0)] : [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)];
    const a = (view.azimuth * Math.PI) / 180;
    const e = (view.elevation * Math.PI) / 180;
    const flat = u1.clone().multiplyScalar(Math.cos(a)).addScaledVector(u2, Math.sin(a));
    const stand = Math.max(-MAX_KEYFRAME_ELEVATION, Math.min(MAX_KEYFRAME_ELEVATION, e));
    const toward = flat.clone().multiplyScalar(Math.cos(stand)).addScaledVector(u3, Math.sin(stand));
    const up = flat.clone().multiplyScalar(-Math.sin(e)).addScaledVector(u3, Math.cos(e));
    const center = new THREE.Vector3(...view.center).multiply(stretchOf(spec));
    const aspect = p.rect.w / Math.max(1, p.rect.h);
    const width = Math.max(view.width, wideWidth(spec));
    const hw = width / 2;
    const radius = (p.box === null || p.box.isEmpty() ? 0 : p.box.getSize(new THREE.Vector3()).multiply(stretchOf(spec)).length()) + center.length() + width;
    const cam = p.camera;
    p.fitting = true;
    if (cam instanceof THREE.OrthographicCamera) {
      p.halfWidth = hw;
      p.halfHeight = hw / aspect;
      cam.left = -hw;
      cam.right = hw;
      cam.top = p.halfHeight;
      cam.bottom = -p.halfHeight;
      cam.zoom = 1;
      cam.near = -10 * radius;
      cam.far = 10 * radius;
      cam.position.copy(center).addScaledVector(toward, radius);
    } else if (cam instanceof THREE.PerspectiveCamera) {
      const dist = hw / (Math.tan((cam.fov * Math.PI) / 360) * aspect);
      p.homeDistance = dist;
      cam.aspect = aspect;
      cam.position.copy(center).addScaledVector(toward, dist);
    }
    cam.up.copy(up);
    cam.lookAt(center);
    cam.updateProjectionMatrix();
    p.target.copy(center);
    if (p.controls) p.controls.target.copy(center);
    if (wideWidth(spec) > 0) p.widened = zoomScale(cam, center);
    p.fitting = false;
  }

  async ready(): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const p of this.panels.values())
      for (const d of [...p.draws.values(), ...(p.flight?.from.draws.values() ?? [])]) if (d instanceof BodyDraw) waits.push(d.ready, d.mapsReady());
    await Promise.all(waits);
  }

  get mapsPending(): boolean {
    for (const p of this.panels.values())
      for (const d of [...p.draws.values(), ...(p.flight?.from.draws.values() ?? [])]) if (d instanceof BodyDraw && d.mapsWaiting) return true;
    return false;
  }

  paintInfo(pid: string): PanelPaint | null {
    const p = this.panels.get(pid);
    if (p === undefined || p.plan === null || p.error !== null) return null;
    const scene = this.ctx.scene;
    const k = stretchOf(p.cameraSpec);
    const labels: PanelPaint['labels'] = [];
    let box: PanelPaint['box'] = null;
    let boxTitles: PanelPaint['boxTitles'];
    for (const lp of p.transition === null ? p.plan.layers : []) {
      const d = p.draws.get(lp.index);
      if (d instanceof LabelDraw) {
        const xy = this.labelAnchor(p, d, k);
        if (xy !== null) labels.push({ layer: d.layer, x: p.rect.x + xy[0], y: p.rect.y + xy[1] });
      } else if (d instanceof MarkDraw && d.box !== null && p.view !== null && p.cameraSpec.kind === '2d') {
        const frame = scene.frames[p.plan.display];
        const names = frame?.axes;
        const [ix, iy] = planeAxes(p.cameraSpec);
        const title = (i: number) => axisTitle(names?.[i], frame?.unit);
        const ticks = (d.box as { ticks?: string[] }).ticks ?? ['x', 'y'];
        box = {
          rect: p.rect,
          x0: p.view.x0,
          x1: p.view.x1,
          y0: p.view.y0,
          y1: p.view.y1,
          ticks: { x: ticks.includes('x'), y: ticks.includes('y') },
          size: (d.box as { size?: number }).size ?? TICK_SIZE,
          titles: [title(ix), title(iy)],
          opacity: d.box.opacity,
        };
        boxTitles = (d.box as { titles?: PanelPaint['boxTitles'] }).titles;
      }
    }
    return { outer: p.outer, rect: p.rect, opacity: p.plan.declared.opacity, labels, box, ...(boxTitles !== undefined ? { boxTitles } : {}) };
  }

  dispose(): void {
    for (const p of [...this.panels.values()]) this.disposePanel(p);
    this.dropRetired();
    if (this.refineTimer !== null) clearTimeout(this.refineTimer);
    this.blit.material.dispose();
    this.lightGlow.dispose();
    this.lightMark?.dispose();
    this.ctx.disc.dispose();
    this.release();
  }
}

export interface PanelPaint {
  outer: Rect;
  rect: Rect;
  opacity: Panel['opacity'];
  boxTitles?: MarkLayer extends never ? never : Extract<MarkLayer, { kind: 'axes' }>['titles'];
  labels: { layer: LabelLayer; x: number; y: number }[];
  box: (Omit<BoxPaint, 'opacity'> & { opacity: MarkLayer['opacity'] }) | null;
}

export function inset(r: Rect, margin: Panel['margin']): Rect {
  if (margin === undefined) return r;
  const l = Math.round((margin.left ?? 0) * r.w);
  const rt = Math.round((margin.right ?? 0) * r.w);
  const t = Math.round((margin.top ?? 0) * r.h);
  const b = Math.round((margin.bottom ?? 0) * r.h);
  return { x: r.x + l, y: r.y + t, w: Math.max(0, r.w - l - rt), h: Math.max(0, r.h - t - b) };
}

export function layoutAt(layout: Layout, s: number): Layout {
  if (layout.kind === 'panel') return layout;
  const a = layoutAt(layout.a, s);
  const b = layoutAt(layout.b, s);
  const ratio = layout.keyframes === undefined ? layout.ratio : Math.min(1, Math.max(0, keyframesValue(layout.keyframes as Keyframe[], s)));
  if (a === layout.a && b === layout.b && ratio === layout.ratio) return layout;
  return { ...layout, ratio, a, b };
}
