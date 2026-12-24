/** A position, as a plain array of three float64 numbers, which JSON.stringify writes as it is. */
export type Vec3 = [number, number, number];

/** One displayed member of a trajectories layer. */
export interface MemberResult {
  index: number;
  /** The polyline that is displayed (rule `polyline`). */
  line: Vec3[];
  /** The position of the moving point, present only when the layer has `head: true`. Null while the trajectory is hidden. */
  head?: Vec3 | null;
}

/** The result of a trajectories layer, with the matched set and one result per displayed member. */
export interface TrajectoriesLayerResult {
  kind: 'trajectories';
  /** Null when the set query does not match any trajectory set, and `members` is then empty. */
  set: string | null;
  members: MemberResult[];
}

/** One displayed member of an arrow layer. */
export interface ArrowMemberResult {
  index: number;
  /** The point at the reading. Null while the trajectory is hidden. */
  base: Vec3 | null;
  /** The base displaced by `scale` times the vector, blended in the same way. Null while the trajectory is hidden. */
  tip: Vec3 | null;
}

/** The result of an arrow layer, with the matched set and one result per displayed member. */
export interface ArrowLayerResult {
  kind: 'arrow';
  /** Null when the set query does not match any trajectory set, and `members` is then empty. */
  set: string | null;
  members: ArrowMemberResult[];
}

/** The result of an inset box layer, with the map from the display frame of the target panel into the display frame of the panel of the layer. */
export interface InsetBoxLayerResult {
  kind: 'inset_box';
  /** The declared panel whose window the box outlines. */
  panel: string;
  /** The first shown panel in layout order that names `panel`, or null when the layout does not show it, and the four keys below are then null. */
  shown_panel: string | null;
  /** The display frame of the target panel. */
  frame: string | null;
  /** The image of the origin of the target frame in the display frame, at the reading of the reference trajectory. Null when the reference does not resolve to a trajectory. */
  origin: Vec3 | null;
  /** The images of the three unit points of the target frame minus `origin`, i.e. the columns of the linear part of the map. Null as `origin` is. */
  axes: [Vec3, Vec3, Vec3] | null;
}

/** The result of a body layer. */
export interface BodyLayerResult {
  kind: 'body';
  body: string;
  /** Null when the reference does not resolve to a trajectory. */
  position: Vec3 | null;
  /** Present only when the layer has a `trail`. */
  trail?: Vec3[];
  /** Present only when the layer has `true_size`: the images of the points at the radius along the three axes of the frame of the body, minus `position`. Null as `position` is. */
  axes?: [Vec3, Vec3, Vec3] | null;
  /** Present only when the layer has `true_size` and the scene has a `light`: the unit vector from `position` toward the `light` of the scene, or null (rule `light`). */
  light?: Vec3 | null;
}

/** The result of a layer of axes or of a grid, for which the evaluator does not compute anything. */
export interface MarkLayerResult {
  kind: 'axes' | 'grid';
}

/** The result of a label layer. */
export interface LabelLayerResult {
  kind: 'label';
  /** The anchor in the display frame (rule `label`), or null for an anchor on the screen or one that does not resolve. */
  position: Vec3 | null;
}

/** One displayed member of a points layer. */
export interface PointsMemberResult {
  index: number;
  /** The displayed samples in storage order (rule `points`). Empty while the member is hidden or before its first sample is reached. */
  points: Vec3[];
}

/** The result of a points layer, with the matched set and one result per displayed member. */
export interface PointsLayerResult {
  kind: 'points';
  /** Null when the set query does not match any trajectory set, and `members` is then empty. */
  set: string | null;
  members: PointsMemberResult[];
}

export interface MorphLineResult {
  kind: 'line';
  points: Vec3[];
}

export interface MorphRegionResult {
  kind: 'region';
  grid: [number, number];
  points: Vec3[];
}

/** The result of a morph layer. */
export interface MorphLayerResult {
  kind: 'morph';
  alpha: number;
  items: (MorphLineResult | MorphRegionResult)[];
}

/** The result of a surface layer. */
export interface SurfaceLayerResult {
  kind: 'surface';
  source: 'grid' | 'rational_s' | 'rational_z';
  grid: [number, number];
  heights: number[];
  sigma_max?: number;
  r_max?: number;
  converges?: boolean;
  z_poles?: [number, number][];
  z_num?: [number, number][];
  z_den?: [number, number][];
}

/** The result of a stars layer (rule `stars`). */
export interface StarsLayerResult {
  kind: 'stars';
  /** The direction of each star in the display frame, of length 1, or null while the stars are not displayed. */
  directions: Vec3[] | null;
}

/** The result of one layer, whose kind is told apart by `kind`. */
export type LayerResult =
  | TrajectoriesLayerResult
  | ArrowLayerResult
  | InsetBoxLayerResult
  | BodyLayerResult
  | MarkLayerResult
  | LabelLayerResult
  | PointsLayerResult
  | MorphLayerResult
  | SurfaceLayerResult
  | StarsLayerResult;

/** The window of a camera with keyframes (rule `camera-keyframes`). */
export interface CameraResult {
  center: [number, number];
  width: number;
  /** Null unless the keyframes give a height, under a camera of free aspect. */
  height: number | null;
}

/** The result of a panel with a camera, with one result per layer. */
export interface PanelResult {
  /** The display frame of the panel, i.e. the frame in which its content is displayed. */
  frame: string;
  layers: LayerResult[];
  /** Present only when the camera of the panel has keyframes, and null when the camera does not have a window at the frame (rule `camera-keyframes`). */
  camera?: CameraResult | null;
}

/** The parameter and the scale of an axis of a parameter panel (rule `parameter-panel`). */
export interface ParameterAxis {
  parameter: string;
  log: boolean;
  range?: [number, number];
}

/** One trajectory set that is plotted in a layer of a parameter panel, with the values of the two axes per member and the current member of the layer, if any. */
export interface ParameterSetResult {
  set: string;
  x: number[];
  y: number[];
  current: number | null;
}

/** The result of a parameter panel (rule `parameter-panel`). */
export interface ParameterPanelResult {
  kind: 'parameters';
  x: ParameterAxis;
  y: ParameterAxis;
  forbidden_region?: { x: number[]; lower: number[]; upper: number[] };
  layers: { sets: ParameterSetResult[] }[];
}

/** The value that {@link evaluate} returns, as section 3 of the spec defines it, i.e. the result of each shown panel by its key. */
export interface EvaluateResult {
  panels: Record<string, PanelResult | ParameterPanelResult>;
}
