import type { Input, Layer, Panel, ParameterPanel, Points2DValue, Scene as SchemaScene, State, TrajectorySet } from './scene.gen.js';

export type * from './scene.gen.js';

export type ChannelDef = NonNullable<NonNullable<TrajectorySet['channels']>[string]>;
export type ParameterDef = NonNullable<NonNullable<TrajectorySet['parameters']>[string]>;
export type TrajectoriesLayer = Extract<Layer, { kind: 'trajectories' }>;
export type ArrowLayer = Extract<Layer, { kind: 'arrow' }>;
export type InsetBoxLayer = Extract<Layer, { kind: 'inset_box' }>;
export type BodyLayer = Extract<Layer, { kind: 'body' }>;
export type RayLayer = Extract<Layer, { kind: 'ray' }>;
export type MarkLayer = Extract<Layer, { kind: 'axes' | 'grid' }>;
export type LabelLayer = Extract<Layer, { kind: 'label' }>;
export type PointsLayer = Extract<Layer, { kind: 'points' }>;
export type MorphLayer = Extract<Layer, { kind: 'morph' }>;
export type SurfaceLayer = Extract<Layer, { kind: 'surface' }>;
export type StarsLayer = Extract<Layer, { kind: 'stars' }>;
export type ParameterInput = Extract<Input, { kind: 'parameter' }>;
export type Choice = Extract<Input, { kind: 'choice' }>;
export type Toggle = Extract<Input, { kind: 'toggle' }>;
export type NumberInput = Extract<Input, { kind: 'number' }>;
export type Points2dInput = Extract<Input, { kind: 'points_2d' }>;
export type Points2dValue = Points2DValue;
export type ShownPanel = NonNullable<State['panels'][string]>;
/** The name of a camera of the camera switch (rule `camera-switch`): `3d`, or the plane of a 2d camera. */
export type CameraName = NonNullable<ShownPanel['camera']>;
export const CAMERA_NAMES: readonly CameraName[] = ['3d', 'xy', 'xz', 'yz'];
/** The value of an input, i.e. a number for kind `parameter` or `number`, a string for a choice, a boolean for a toggle, and points for `points_2d`. */
export type InputValue = number | string | boolean | Points2DValue;
export type DeclaredPanel = Panel | ParameterPanel;

/**
 * A scene. Each of its declared panels is typed as a panel with a camera, which is the kind that nearly every reader of a declared
 * panel handles. A declared panel may also be a parameter panel (rule `parameter-panel`), and `isParameterPanel` tells the two apart.
 */
export type Scene = Omit<SchemaScene, 'panels'> & { panels: { [k: string]: Panel | undefined } };

/** Whether a declared panel is a parameter panel (rule `parameter-panel`), i.e. whether it has a `kind`. */
export function isParameterPanel(panel: DeclaredPanel): panel is ParameterPanel {
  return 'kind' in panel;
}

/** Whether the header of a shown panel of this declared panel has the camera switch (rule `camera-switch`), which a parameter panel does not have. */
export function offersCameraSwitch(panel: DeclaredPanel): boolean {
  return !isParameterPanel(panel) && panel.camera_switch !== false;
}

/** The major version of the scene format that this runtime reads. */
export const SCENE_MAJOR = 0;
/** The minor version of the scene format that this runtime reads. */
export const SCENE_MINOR = 6;

/** Features from `requires` that this reader implements, i.e. the features of section 4 that version 0.6 of the format includes. */
export const SUPPORTED_FEATURES: ReadonlySet<string> = new Set([
  'frames.origin_channel',
  'layers.arrows',
  'layers.read_from',
  'layers.inset_box',
  'clock.keyframes',
  'layers.clock',
  'camera.keyframes',
  'camera.keyframes_3d',
  'layers.label',
  'layers.points',
  'inputs.number',
  'inputs.points_2d',
  'layers.morph',
  'layers.surface',
  'layers.stars',
  'layers.ray',
  'controls.action',
  'controls.views',
  'controls.inner_views',
  'controls.view_toggles',
  'panels.parameters',
  'bodies.radius',
  'bodies.trajectory',
  'bodies.light',
  'parts.date',
]);

export const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'format',
  'version',
  'requires',
  'generator',
  'title',
  'theme',
  'frames',
  'bodies',
  'light',
  'trajectory_sets',
  'inputs',
  'clock',
  'panels',
  'controls',
  'readouts',
  'initial',
  'steps',
  'overlays',
]);

export const ID_PATTERN = /^[A-Za-z0-9_.-]+$/;
export const INDEX_CHANNEL = '@index';
/** The built-in parameter whose value is the number of the member in its set. */
export const INDEX_PARAMETER = '@index';
