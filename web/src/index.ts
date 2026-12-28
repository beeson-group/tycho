export { Container, DATA_VERSION, decodeEmbedded } from './container.js';
export type { ArrayInfo, ArrayInput, DataArray, DataHeader, DataStore, Dtype, EncodedArrayInfo, RawArrayInfo, TypedArray } from './container.js';
export { TychoError } from './errors.js';
export {
  CHECK_TOLERANCE,
  CLOSURE_TOLERANCE,
  EXTENT_TOLERANCE,
  INTEGRATOR_TOLERANCE,
  LOCAL_STABILITY,
  MANIFOLD_ESCAPE,
  MANIFOLD_OFFSET,
  ROUTH_MASS_RATIO,
  SAME_ORBIT_TOLERANCE,
  STABILITY_INDEX,
  SYMPLECTIC_TOLERANCE,
  VARIATION_TOLERANCE,
  closure,
  derivative,
  distance,
  equilibriumStarts,
  ENVELOPE_PHASES,
  factorization,
  factorizationStepwise,
  isCandidate,
  jacobi,
  librationPoints,
  LIBRATION_POINTS,
  librationLayer,
  localStability,
  localStabilityEnvelope,
  localStabilityStepwise,
  manifoldArc,
  manifoldArcStepwise,
  manifoldStarts,
  manifoldStartsStepwise,
  monodromy,
  propagate,
  stabilityIndex,
  symplecticDefect,
} from './cr3bp.js';
export type {
  ManifoldArc,
  ManifoldBranch,
  ManifoldStart,
  ManifoldStarts,
  Monodromy,
  OrbitFactorization,
  PeriodicOrbit,
  PeriodicOrbitLike,
  PropagateOptions,
  Propagation,
} from './cr3bp.js';
export { SCENE_MAJOR, SCENE_MINOR } from './scene.js';
export type * from './scene.js';
export { validate } from './validate.js';
export { evaluate } from './evaluate/index.js';
export {
  arrayReference,
  canonicalBytes,
  decodeLink,
  encodeLink,
  fileRefusal,
  identifier,
  LINK_REFUSAL,
  LINK_TEXT_LIMIT,
  linkKeys,
  read,
  resolveArray,
  validateObject,
  write,
} from './objects.js';
export type { ArrayReference, LinkKeys, ObjectSystem, TychoObject } from './objects.js';
export { kindNoun, modelName, objectRefusal, objectScene } from './object-scene.js';
export type { ObjectScene, ObjectSceneOptions, SceneObject } from './object-scene.js';
export { contribute, show } from './links.js';
export type { Contribution, ShowOptions } from './links.js';
export { CATALOG, get, lookup, manifest, members, query } from './catalog.js';
export type { CatalogBranch, CatalogEnd, CatalogOptions, CatalogSystem, Found, Manifest, Members, Query } from './catalog.js';
export type * from './evaluate/types.js';
export { PHONE_SIDEWAYS, TychoViewerElement, define } from './runtime/element.js';
export { TychoObjectMenuElement } from './runtime/object-menu.js';
export type { ObjectLoadDetail, ObjectMenuEntry, ObjectMenuTarget } from './runtime/object-menu.js';
export { TychoSettingsElement } from './runtime/settings.js';
export { TychoLegendElement } from './runtime/legend.js';
export type { LegendEntry, LegendMarkerShape, LegendRemoveDetail, LegendToggleDetail } from './runtime/legend.js';
export { catalogRef, pickFromCatalog, pickedRef, pickRequest, returnPick } from './runtime/pick.js';
export type { CatalogRef, PickOptions, PickRequest } from './runtime/pick.js';
export { TychoReadoutsElement } from './runtime/readout-grid.js';
export type { ReadoutItem } from './runtime/readout-grid.js';
export { attachTip, TychoInfoElement } from './runtime/info.js';
export { onRightButton } from './runtime/right-button.js';
export type { RightPress } from './runtime/right-button.js';
export { keepNextTap } from './runtime/touch.js';
export { plainLabel, writeLabel } from './runtime/math.js';
export { paintedWidth, paintLabel } from './runtime/paint.js';
export type { TextRun, TextStyle } from './runtime/paint.js';
export { TychoToolStripElement } from './runtime/tool-strip.js';
export type { ToolDef, ToolDetail } from './runtime/tool-strip.js';
export { TychoSliderElement, TychoSliderGroupElement } from './runtime/slider.js';
export { TychoClockElement } from './runtime/clock.js';
export { TychoDividerElement } from './runtime/divider.js';
export { TychoUnitsElement } from './runtime/units.js';
export type { SystemUnits } from './runtime/units.js';
export type { PlayDetail } from './runtime/clock.js';
export { TychoTableElement } from './runtime/table.js';
export type {
  TableAction,
  TableClearance,
  TableColumn,
  TableColumnsDetail,
  TableRow,
  TableRowDetail,
  TableSubRow,
  TableVisibilityDetail,
} from './runtime/table.js';
export { TychoMemberCountElement, TychoMemberStripElement } from './runtime/member-strip.js';
export {
  MANIFOLD_COLORS,
  MANIFOLD_SETS,
  MANIFOLD_TOGGLES,
  manifoldArrays,
  manifoldKindBranches,
  manifoldKindShown,
  manifoldLayers,
  manifoldLegend,
  TychoManifoldsElement,
} from './runtime/manifolds.js';
export {
  LocalStabilityComputation,
  LocalStabilityEnvelopeComputation,
  LocalStabilityHorizonsComputation,
  localStabilityColor,
  localStabilityLegend,
  localStabilityRange,
} from './runtime/local-stability.js';
export type { LocalStabilityComputationOptions } from './runtime/local-stability.js';
export {
  chosenManifoldArcs,
  MANIFOLD_PERIODS,
  MANIFOLD_POINTS,
  MANIFOLD_STATUS,
  ManifoldComputation,
  manifoldPeriods,
  manifoldSources,
  selectedManifoldArc,
} from './runtime/manifold-computation.js';
export type { ComputedManifoldArc, ManifoldComputationOptions, ManifoldOrigin } from './runtime/manifold-computation.js';
export type {
  ManifoldArrays,
  ManifoldKind,
  ManifoldPick,
  ManifoldSet,
  ManifoldSource,
  ManifoldStatus,
  ManifoldsDetail,
  ManifoldsValue,
  ManifoldUnits,
} from './runtime/manifolds.js';
export { session } from './runtime/session.js';
export type { SessionState } from './runtime/session.js';
export { PageHistory, TychoHistoryButtonsElement } from './runtime/history.js';
export type { BrowserWindow, Gesture, HistoryEntry, HistoryOptions } from './runtime/history.js';
export type { MemberDetail } from './runtime/member-strip.js';
export type { SliderColormap, SliderDetail, SliderScale, SliderStop } from './runtime/slider.js';
export type {
  BoardDetail,
  BoardMode,
  BoardOptions,
  Overlay,
  PanelView,
  PullDetail,
  Sketch,
  SketchDetail,
  SketchHistory,
  SketchJoin,
  SketchOptions,
  SketchSelection,
  SketchSnap,
  ViewDetail,
} from './runtime/board.js';
export type { InputDetail } from './runtime/state.js';
export type { TapDetail } from './runtime/parameters.js';
export { EXPORT_LIMITS, sizePreset } from './runtime/export.js';
export type { ExportLimits, ExportOptions, ExportSize, ImageOptions, SizePreset } from './runtime/export.js';
export { barStep, followValue, formatNumber, stepStop } from './runtime/readouts.js';
export { fixedChars, formatFixed } from './runtime/fixed.js';
export type { FixedFormat } from './runtime/fixed.js';
export type { FollowOptions, FrameReport } from './runtime/readouts.js';
export { colormap, colormapCss } from './runtime/colormaps.js';
export { COLORS } from './runtime/colors.js';
export type { ColormapId } from './runtime/colormaps.js';
export type { IconName } from './runtime/icons.js';
export * as THREE from 'three';

import { define, type TychoViewerElement } from './runtime/element.js';
import { ignoreAutofill as skipAutofill } from './runtime/autofill.js';
import type { ExportOptions } from './runtime/export.js';
import { icon as viewerIcon, type IconName } from './runtime/icons.js';
import { create as createHistory } from './runtime/history.js';

/** Exports a video of the current state of a viewer, the same as {@link TychoViewerElement.exportVideo}. */
export function exportVideo(element: TychoViewerElement, options?: ExportOptions): Promise<Blob> {
  return element.exportVideo(options);
}

/**
 * An icon of the viewer as a new `<svg>`, for a page around the viewer. Its size is set in the stylesheet of the page, and it is displayed in
 * the text color. It is hidden from screen readers, hence its button carries the label, e.g. with `aria-label`.
 */
export function icon(name: IconName): SVGSVGElement {
  return viewerIcon(name);
}

/**
 * The undo history of a page. `tycho.history.create({ root, depth, backDepth })` makes the one {@link PageHistory} of a page, whose actions are
 * undone by Cmd+Z, by Back, and by the buttons of `<tycho-history-buttons>`, and redone by Cmd+Shift+Z, by Forward, and by the same buttons.
 */
export const history = { create: createHistory };

/**
 * Marks a text field of a page so that password managers do not offer to fill it, and returns the field. It sets `autocomplete="off"` and
 * the attributes with which NordPass, 1Password, LastPass, Bitwarden, Dashlane, and Proton Pass skip a field. Call it when the field is
 * created, before it is shown, since a password manager keeps what it has read of a field. On a touch screen it also sets the text to 16 px,
 * below which Safari on an iPhone zooms the page when the field is tapped. The text of a date field is not changed, since it is not zoomed.
 */
export function ignoreAutofill<T extends HTMLInputElement | HTMLTextAreaElement>(field: T): T {
  return skipAutofill(field);
}

define();
