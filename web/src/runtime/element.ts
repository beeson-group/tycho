import { decodeEmbedded, Container, MemoryArrays, nextTask, type ArrayInput } from '../container.js';
import { fail, TychoError } from '../errors.js';
import { fits, inputDef, entryListed, inputValue, shownCamera, type PanelScope } from '../evaluate/resolve.js';
import {
  CAMERA_NAMES,
  isParameterPanel,
  offersCameraSwitch,
  type CameraName,
  type Choice,
  type Control,
  type InnerView,
  type View,
  type Layout,
  type ParameterPanel,
  type ShownPanel,
  type Readout,
  type Scene,
  type State,
  type InputValue,
} from '../scene.js';
import { validate } from '../validate.js';
import {
  Board,
  type BoardMode,
  type BoardOptions,
  type Overlay,
  type PanelView,
  type Sketch,
  type SketchDetail,
  type SketchHistory,
  type SketchOptions,
  type SketchSelection,
  type SketchSnap,
  type ViewDetail,
} from './board.js';
import { chosenColormap, controlsTokens, cssColor, hostTheme, isDark, sceneTheme, themed, type Theme } from './colors.js';
import {
  EXPORT_FPS,
  EXPORT_LOOPS,
  checkExport,
  defaultExportFps,
  exportImage as runImage,
  exportVideo as runExport,
  frameSchedule,
  sizePreset,
  webCodecsMissing,
  type ExportOptions,
  type ExportSource,
  type ImageOptions,
  type Picture,
  type SizePreset,
} from './export.js';
import { channelAtReading, GeometryCache } from './geometry.js';
import type { Colorbar } from './overlay.js';
import { TychoLegendElement, type LegendEntry, type LegendRemoveDetail, type LegendToggleDetail } from './legend.js';
import { TychoObjectMenuElement } from './object-menu.js';
import { PageTheme } from './page-theme.js';
import { TychoSettingsElement } from './settings.js';
import { attachTip, TychoInfoElement, TychoTipElement } from './info.js';
import { addBuiltInTool, ONE_ROW_STRIP_PX, setDisabledByViewer, TychoToolStripElement, type ToolDetail } from './tool-strip.js';
import { TychoManifoldsElement } from './manifolds.js';
import { placePopup } from './popup.js';
import { GRID_CSS, gridCell, gridList, reserveChars, reserveText, TychoReadoutsElement } from './readout-grid.js';
import { icon, ICON_GRID, SVG, type IconName } from './icons.js';
import { zoneFor, type DropZone } from './layout.js';
import {
  colorbarLink,
  controlUsesKey,
  formatNumber,
  historyKey,
  FrameMeter,
  fpsText,
  keyAction,
  loopPosition,
  loopSeconds,
  nearestStop,
  partChars,
  positionIndex,
  positionProgress,
  readoutPieces,
  readsArrays,
  widestRocText,
  readoutTiles,
  sliderStops,
  barEnds,
  barValue,
  followValue,
  barStep,
  stepStop,
  captionPanel,
  type ColorbarLink,
  type FollowOptions,
  type FrameReport,
  type ReadoutTile,
  sliderDecimals,
} from './readouts.js';
import { FLIGHT_MS, GUTTER, HALF_LINE_HEIGHT, layoutAt, PanelAreaRenderer, type PanelPlane } from './renderer.js';
import { imageType } from './sphere.js';
import { viewerContexts } from './contexts.js';
import { labelRuns, plainLabel, writeLabel } from './math.js';
import { paintPanelArea } from './paint.js';
import { ParameterPlot, plotData, TAP_SLOP, type PlotData, type PlotView, type ShownPlane, type TapDetail } from './parameters.js';
import { rasterize } from './raster.js';
import { loopSeconds as timelineSeconds, opacityAt, planeAxes, sizeAt } from '../evaluate/timeline.js';
import {
  inputChanges,
  repair,
  storageKey,
  Store,
  withAdd,
  withCamera,
  withChannel,
  withDrop,
  withLayout,
  withoutPanel,
  withInput,
  type DropPayload,
} from './state.js';
import { SMALLEST_SHARE, tile, withRatio, type Rect } from './tiles.js';
import { onRightButton, type RightPress } from './right-button.js';
import { keepNextTap } from './touch.js';
import { PoleZeroPicker, type Points2dControl } from './picker.js';
import { defineSlider } from './slider.js';
import { switchCss } from './inputs.js';
import { defineUnits } from './units.js';
import { defineDivider, type TychoDividerElement } from './divider.js';
import { defineClock, type PlayDetail, type TychoClockElement } from './clock.js';
import { TychoTableElement } from './table.js';
import { defineMemberCount, TychoMemberStripElement } from './member-strip.js';
import { defineHistoryButtons, pageHistory, type PageHistory } from './history.js';

const PARAMETER_BOX_CHARS = '−1.23457e−10'.length;
const MAX_PANELS = 8;
const COPY_NOTE_MS = 4000;
const MIN_COLORBAR_ROOM = 56;
const FEWEST_PX_BESIDE_READOUTS = 200;
const LEGEND_GAP_PX = 6;
const TOP_BAR_COMPACT_TABS_MIN_CHOICES = 8;
const SPEEDS = [0.25, 0.5, 1, 2, 4];
const ORBIT_KEYS: readonly { keys: readonly string[]; does: string; turn?: true }[] = [
  { keys: ['X', 'Y', 'Z'], does: 'view from axis' },
  { keys: [',', '.'], does: 'turn 15°', turn: true },
  { keys: ['Shift'], does: 'other side · 90°' },
  { keys: ['F'], does: 'reset' },
];

/** The media query of a phone turned sideways, i.e. a touch screen in landscape at most 500 px high, read by the viewer and by the pages of tycho.observer. */
export const PHONE_SIDEWAYS = '(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';
const PHONE = `(max-width: 720px), ${PHONE_SIDEWAYS}`;
const onPhone = (): boolean => typeof matchMedia === 'function' && matchMedia(PHONE).matches;

const BUILT_IN_TOOLS: readonly [string, IconName, string, 'toggle' | 'action', string, boolean | 'board' | 'table'][] = [
  ['pencil', 'pencil', 'Sketch (E)', 'toggle', 'draw', 'board'],
  ['select', 'select', 'Select', 'toggle', 'draw', 'board'],
  ['undo', 'undo', 'Undo', 'action', 'history', 'board'],
  ['redo', 'redo', 'Redo', 'action', 'history', 'board'],
  ['clear', 'bin', 'Clear', 'action', 'history', 'board'],
  ['reset', 'house', 'Reset views (F)', 'action', 'view', true],
  ['zoom', 'zoomIn', 'Zoom to rectangle (right click)', 'toggle', 'view', true],
  ['table', 'table', 'Table', 'toggle', 'table', 'table'],
];

const KIOSK_PARTS = ['panels', 'picker', 'gradients', 'replay', 'views', 'camera'] as const;
const VIEW_BUTTON = 32;
const VIEW_GAP = 6;
const INNER_GAP = 16;
export const HOLD_MS = 450;
export const HOLD_SHOWN_AFTER_MS = 120;
const HOLD_RING_RADIUS = 14.5;
const FINE_REACH = 16;
const COARSE_REACH = 24;
const HOLD_RING_LENGTH = 2 * Math.PI * HOLD_RING_RADIUS;
const RELEASED_BY = ['pointerdown', 'keydown', 'scroll'] as const;
const PRESS_SHOWS = 'Press or Enter: show this view.';
const HOLD_FLIPS = 'Long press or Space: show or hide this body.';

const SHARES_ROW = 'flex: 1 1 0; min-width: min-content; max-width: max-content;';

const STYLE = `
:host { display: block; position: relative; background: var(--bg); color: var(--fg);
  font-family: inherit; font-size: 13px; font-style: normal; font-weight: 400; line-height: 1.4; letter-spacing: normal;
  text-align: left; text-transform: none; overflow: hidden; min-height: 240px; }
:host([kiosk]), :host([kiosk-phone]), :host([minimal~='slide']) { min-height: 0; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.out { visibility: hidden; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--highlight); outline-offset: 2px; }
button, select, input { font: inherit; color: inherit; margin: 0; }
.root { position: absolute; inset: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr auto auto; }
.root.kiosk { grid-template-rows: 1fr; }
.root.kiosk header, .root.kiosk .stats, .root.kiosk footer, .root.kiosk .panel-area > .end, .root.kiosk:not(.kiosk-panels, .kiosk-camera) .pheader, .root.kiosk tycho-tool-strip, .root.kiosk .pheader .add, .root.kiosk:not(.kiosk-picker) .picker { display: none; }
.root.kiosk-camera:not(.kiosk-panels) .pheader { background: none; cursor: inherit; pointer-events: none; }
.root.kiosk-camera:not(.kiosk-panels) .pheader > :not(.tools), .root.kiosk-camera:not(.kiosk-panels) .pheader .tools > :not(.sun, .reset), .root.kiosk-camera:not(.kiosk-panels) .pbody .follow { display: none; }
.root.kiosk-camera:not(.kiosk-panels) .pheader .tools { pointer-events: auto; }
.root.kiosk-gradients .cbar-t, .root.kiosk-gradients .cbar-n { display: none; }
.root.kiosk-picker { grid-template-columns: minmax(0, 1fr) auto; }
.root.kiosk-picker > .picker { position: relative; right: auto; bottom: auto; grid-area: 1 / 2 / -1 / 3; align-self: center; margin: 10px 10px 10px 0; }
.root.kiosk-picker > .picker[hidden] { display: flex !important; visibility: hidden; }
.root.kiosk-replay { grid-template-rows: 1fr auto; }
.root.kiosk-replay footer { display: flex; grid-column: 1 / -1; justify-content: flex-end; }
.root.kiosk-replay.kiosk-picker > .picker { grid-row: 1 / 2; }
.root.kiosk-views { grid-template-rows: auto 1fr; }
.root.kiosk-views.kiosk-replay { grid-template-rows: auto 1fr auto; }
.root.kiosk-views > .viewsbar { grid-area: 1 / 1 / 2 / 2; display: flex; flex-wrap: wrap; gap: 8px 16px; padding: 8px 14px; }
.root.kiosk-views > .panel-area { grid-area: 2 / 1 / 3 / 2; }
.root.kiosk-views.kiosk-replay.kiosk-picker > .picker { grid-row: 2 / 3; }
.root.picture { grid-template-rows: 1fr auto; }
.root.picture header, .root.picture footer, .root.picture .panel-area > .end, .root.picture .pheader, .root.picture .picker, .root.picture tycho-tool-strip { display: none; }
.root.minimal:not(.keep-panels) .add, .root.minimal:not(.keep-panels) .pheader .t, .root.minimal:not(.keep-panels) .pheader .icon, .root.minimal:not(.keep-panels) .pheader .cam, .root.minimal .frame, .root.minimal .fps, .root.minimal:not(.slide, .keep-reset) .cap.view, .root.minimal .cap.export, .root.minimal.slide .sel:has(> .speed), .root.minimal.slide .cap.steps { display: none; }
header h1:empty { display: none; }
header.own > slot[name="title"] { display: flex; align-items: center; gap: 8px; margin-left: auto; }
@media (min-width: 1100px) {
  header.own > slot[name="title"] { order: 1; }
  header.themed { position: relative; min-height: 42px; padding-right: 52px; }
  header.themed > slot[name="title"] { position: absolute; top: 10px; right: 14px; height: 24px; }
}
@media (max-width: 1099px) {
  header.own > .vars { flex-basis: 100%; }
  header.themed > slot[name="title"] { align-self: start; height: 24px; }
  header.themed > h1 { ${SHARES_ROW} }
}
@media (max-width: 720px) and (orientation: portrait) { header.own > h1 { ${SHARES_ROW} } }
slot[name="title"]::slotted(*) { margin-block: -4px; }
slot[name="title"]::slotted(.theme-toggle) { position: relative; width: 24px; height: 24px; }
slot[name="title"]::slotted(.theme-toggle:focus-visible) { outline: 2px solid var(--highlight); outline-offset: 2px; }
header.themed > .vars { position: relative; }
header:not(.own, :has(h1:not(:empty), .vars:not(:empty))) { padding: 0; }
.root.dragging, .root.dragging * { cursor: grabbing !important; }

header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; padding: 10px 14px 8px; max-width: 100%; }
header h1 { font-size: 17px; font-weight: 600; margin: 0; letter-spacing: 0.01em; }
.vars { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; min-width: 0; max-width: 100%; }
.vars:empty { display: none; }
.vars:not(:empty) { min-height: 30px; }
.k { color: var(--dim); font-size: 12px; }
.field { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; min-width: 0; max-width: 100%; }
.swatch { width: 9px; height: 9px; border-radius: 2px; flex: none; display: inline-block; }

.views { display: grid; gap: ${VIEW_GAP}px; }
.views button { position: relative; width: ${VIEW_BUTTON}px; height: ${VIEW_BUTTON}px; padding: 0; border: 0; border-radius: 50%; background: var(--surface); cursor: pointer; touch-action: manipulation; }
.views button, .views button * { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
.views img, .views .disc { display: block; width: 100%; height: 100%; border-radius: 50%; pointer-events: none; }
.views .disc { background: radial-gradient(circle farthest-side at 36% 32%, color-mix(in srgb, var(--body) 80%, #fff), var(--body) 40%, color-mix(in srgb, var(--body) 35%, #000)); }
.views button[aria-pressed="true"]::after { content: ''; position: absolute; inset: var(--on-disc, 0); border-radius: 50%; box-shadow: inset 0 0 0 2px var(--highlight); }
.views button:hover :is(img, .disc) { filter: brightness(1.2); }
.field:not(.toggles) .views button.holds::after,
.views button[aria-pressed="mixed"]::after { content: ''; position: absolute; inset: 0; border-radius: 50%; border: 2px dashed var(--highlight); }
.views button.more { box-shadow: inset 0 0 0 1px var(--line); font-size: 12px; font-variant-numeric: tabular-nums; }
.views button.more:hover, .views button.more[aria-expanded="true"] { background: var(--raised); }
.viewrows { display: flex; flex-wrap: wrap; align-items: flex-start; gap: ${VIEW_GAP}px ${INNER_GAP}px; min-width: 0; }
.inner { display: grid; }
.inner > .views { grid-area: 1 / 1; }
.inner > .views.off { visibility: hidden; opacity: 0; pointer-events: none; }
.inner.fade > .views { transition: opacity ${FLIGHT_MS}ms ease-in-out, visibility ${FLIGHT_MS}ms; }
.toggles .views button[aria-pressed="true"]::after { box-shadow: inset 0 0 0 1px var(--body); }
.toggles .views button[aria-pressed="false"] :is(img, .disc) { opacity: 0.3; filter: saturate(0.4); }
.toggles .views button[aria-pressed="false"]:hover :is(img, .disc) { filter: saturate(0.4) brightness(1.2); }
.toggles .views button[aria-current="true"]::before, .toggles .views button.holds::before { content: ''; position: absolute; inset: var(--around-disc, -3px); border-radius: 50%; border: 1px solid var(--fg); pointer-events: none; }
.toggles .views button.holds::before { border-style: dashed; }
.views .hold { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); pointer-events: none; overflow: visible; }
.views .hold circle { fill: none; stroke: var(--body); stroke-width: 3; stroke-dasharray: ${HOLD_RING_LENGTH}; stroke-dashoffset: ${HOLD_RING_LENGTH}; opacity: 0; }
.views button.charging .hold circle { stroke-dashoffset: 0; opacity: 1;
  transition: stroke-dashoffset ${HOLD_MS - HOLD_SHOWN_AFTER_MS}ms linear ${HOLD_SHOWN_AFTER_MS}ms, opacity 0s linear ${HOLD_SHOWN_AFTER_MS}ms; }
.seg { display: inline-flex; flex-wrap: wrap; gap: 1px; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; background: var(--line); }
.seg button { flex: 1 1 auto; background: var(--surface); color: var(--dim); border: 0; padding: 4px 10px; cursor: pointer; white-space: normal;
  overflow-wrap: anywhere; }
.seg button:hover { background: var(--raised); color: var(--fg); }
.seg button[aria-pressed="true"] { background: color-mix(in srgb, var(--highlight) 18%, transparent); color: var(--highlight); box-shadow: inset 0 -2px var(--highlight); }
.seg button:focus-visible { outline-offset: -2px; }
.mini .seg button { padding: 1px 7px; font-size: 11px; }
.icon { width: 28px; height: 28px; flex: none; display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: 6px;
  background: none; color: var(--dim); cursor: pointer; }
.icon:hover { background: var(--raised); color: var(--fg); }
.icon:disabled { opacity: 0.45; cursor: default; background: none; color: var(--dim); }
.icon svg { width: 16px; height: 16px; }
.btn { display: inline-flex; align-items: center; gap: 6px; background: var(--surface); color: var(--fg); border: 1px solid var(--line);
  border-radius: 6px; padding: 4px 10px; cursor: pointer; }
.btn:hover { background: var(--raised); }
.btn svg { width: 14px; height: 14px; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
.btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.btn.primary:active { background: var(--accent-press); border-color: var(--accent-press); }
.btn:disabled { opacity: 0.45; cursor: default; }
.chev { transition: transform 0.15s; }
.btn[aria-expanded="true"] .chev { transform: rotate(90deg); color: var(--highlight); }
select { -webkit-appearance: none; appearance: none; background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: 6px;
  padding: 3px 26px 3px 6px; cursor: pointer; min-width: 0; max-width: 100%; text-overflow: ellipsis; }
.sel { position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
.sel > .chev { position: absolute; right: 8px; width: 12px; height: 12px; color: var(--dim); pointer-events: none; }
.sel:has(select:open) > .chev { transform: rotate(90deg); color: var(--highlight); }
select option { background: var(--raised); color: var(--fg); }
${switchCss()}
.handle { display: inline-flex; align-items: stretch; border: 1px solid var(--line); border-radius: 6px; background: var(--surface);
  color: var(--fg); user-select: none; -webkit-user-select: none; white-space: nowrap; }
.handle .body { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px 3px 4px; cursor: grab; touch-action: none; border-radius: 5px; }
.handle .body:not(:last-child) { border-radius: 5px 0 0 5px; }
.handle .body:hover, .handle .caret:hover { background: var(--raised); }
.handle .body:focus-visible { outline-offset: -2px; }
.handle .grip { width: 14px; height: 14px; flex: none; color: var(--dim); }
.handle .caret { position: relative; display: inline-grid; place-items: center; min-width: 24px; padding: 0 4px; border: 0;
  border-left: 1px solid var(--line); border-radius: 0 5px 5px 0; background: none; color: var(--dim); cursor: pointer; }
.handle .caret svg { width: 14px; height: 14px; transition: transform 0.15s; }
.handle .caret:has(select:open) { color: var(--highlight); }
.handle .caret:has(select:open) svg { transform: rotate(90deg); }
.handle .caret select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; border: 0; padding: 0; }
.handle .caret:has(select:focus-visible) { outline: 2px solid var(--highlight); outline-offset: 2px; color: var(--highlight); }
.handle.source { opacity: 0.4; }
.ghost { position: fixed; left: 0; top: 0; z-index: 30; pointer-events: none; transform: translate(12px, 12px);
  border-color: var(--highlight); background: var(--raised); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5); }

.menu { position: fixed; z-index: 40; width: max-content; min-width: 180px; overflow: hidden auto; overscroll-behavior: contain; display: flex; flex-direction: column; padding: 4px;
  background: var(--raised); border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55); }
.menu button { flex: none; text-align: left; background: none; border: 0; border-radius: 4px; padding: 5px 10px; color: var(--fg); cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.menu button:hover { background: color-mix(in srgb, var(--highlight) 16%, transparent); }
.menu button:focus-visible { outline-offset: -2px; }
.menu .list { gap: 0; }
.menu .list button { --on-disc: 4px calc(100% - 34px) 4px 6px; --around-disc: 1px calc(100% - 37px) 1px 3px;
  display: flex; align-items: center; gap: 10px; width: 100%; height: 36px; padding: 0 10px 0 6px; }
.list :is(img, .disc) { flex: none; width: 28px; height: 28px; }
.list .hold { inset: 4px auto auto 6px; width: 28px; height: 28px; }
.list .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.list .note { flex: none; margin-left: auto; padding-left: 14px; font-size: 12px; color: var(--dim); }
.menu > .field { gap: 10px; min-height: 36px; padding: 0 10px 0 6px; cursor: pointer; }
.menu > .field input { margin: 0 8px; }
.menu:has(> .list + .field) { padding-bottom: 0; scroll-padding-bottom: 45px; }
.menu > .list + .field { position: sticky; bottom: 0; flex: none; min-height: 40px; margin-top: 4px; padding-bottom: 4px; border-top: 1px solid var(--line); background: var(--raised); }

.panel-area { position: relative; min-height: 120px; overflow: hidden; background: var(--gutter); }
.panel-area > canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.panel-area > canvas.paint { pointer-events: none; }
.panels { position: absolute; inset: 0; }
.panel { position: absolute; overflow: hidden; }
.root.pagescroll .panel:not(.pressed) > .pbody { touch-action: manipulation !important; }
.root.pagescroll .panel.pressed { outline: var(--tycho-panel-pressed-line, 1px) solid var(--fg); outline-offset: -1px; }
.pbody { position: absolute; inset: 0; user-select: none; -webkit-user-select: none; }
.pbody > canvas.plot { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: crosshair; }
.pbody > canvas.plot:focus-visible { outline-offset: -2px; }
.root:not(.dragging) .pbody.ondot { cursor: pointer !important; }
.root:not(.dragging) .pbody.board { cursor: crosshair !important; }
.root:not(.dragging) .pbody.board.nostart { cursor: default !important; }
.pheader { position: absolute; top: 0; left: 0; right: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px;
  padding: 3px 3px 3px 6px; background: var(--header); cursor: grab; user-select: none; -webkit-user-select: none; touch-action: none;
  font-size: 12px; white-space: nowrap; min-width: 0; }
.pheader .t { font-weight: 600; flex: 0 1 auto; min-width: 2em; overflow: hidden; text-overflow: ellipsis; }
.pheader .m { color: var(--dim); flex: 0 10 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pheader .pc { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; flex: 0 1 auto; min-width: 0; }
.pheader select { padding: 0 20px 0 4px; font-size: 11px; }
.pheader .chev { width: 10px; height: 10px; stroke-width: ${ICON_GRID / 10}; }
.pheader .sel > .chev { right: 5px; }
.pheader .pc:empty { display: none; }
.pheader .sp { flex: 1 0 0; }
.pheader .tools { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 2px 8px; margin-left: auto; min-width: 0; }
.pheader .icon { width: 24px; height: 24px; }
.pheader .sun[aria-pressed="true"] { background: var(--highlight); color: var(--bg); }
.pheader .handle { min-width: 0; }
.pheader .handle .body { padding: 1px 6px 1px 2px; min-width: 0; }
.pheader .handle .lbl { overflow: hidden; text-overflow: ellipsis; }
.pheader .cam { position: relative; display: inline-flex; align-items: center; gap: 2px; box-sizing: border-box; height: 24px; padding: 0 4px 0 6px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--surface); font-size: 11px; cursor: pointer; min-width: 0; }
.pheader .cam:hover { background: var(--raised); }
.pheader .cam .slot { overflow: hidden; }
.pheader .cam .slot > :not(:first-child) { visibility: hidden; }
.pheader .cam .chev { color: var(--dim); }
.pheader .cam:has(select:open) .chev { transform: rotate(90deg); color: var(--highlight); }
.pheader .cam select { position: absolute; left: 0; top: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; border: 0; padding: 0; }
.pheader .cam:has(select:focus-visible) { outline: 2px solid var(--highlight); outline-offset: 2px; }
@media (max-width: 340px) { .pheader, .pheader .pc, .pheader .tools { column-gap: 3px; } }
@media (pointer: coarse) { .pheader .cam select { left: -1px; top: -4px; width: calc(100% + 2px); max-width: none; height: calc(100% + 14px); } }
.slot { display: inline-grid; grid-template-columns: minmax(0, max-content); min-width: 0; }
.slot > * { grid-area: 1 / 1; }
.handle .slot > :not(:first-child) { visibility: hidden; }
.zoomveil { position: absolute; inset: 0; z-index: 6; cursor: crosshair; touch-action: none; }
.zoombox { position: absolute; box-sizing: border-box; border: 1px solid var(--highlight); background: color-mix(in srgb, var(--highlight) 12%, transparent);
  pointer-events: none; }
.panel > tycho-tool-strip { position: absolute; left: 6px; top: calc(var(--header-height, 30px) + 6px); z-index: 7;
  max-height: calc(100% - var(--header-height, 30px) - 12px); }
.labels, .preadout, .perror, .drop, .cbars { pointer-events: none; }
.labels { position: absolute; inset: 0; z-index: 1; overflow: hidden; }
.labels > span { position: absolute; left: 0; top: 0; white-space: nowrap; color: var(--fg); font-size: 12px; line-height: ${2 * HALF_LINE_HEIGHT}px; text-shadow: 0 0 3px var(--bg), 0 0 3px var(--bg); }
.cbars { position: absolute; right: 10px; top: calc(var(--header-height, 30px) + 10px); bottom: max(40px, var(--end-room, 0px)); z-index: 1; display: flex; align-items: flex-start; gap: 12px; max-width: calc(100% - 20px); }
.cbars.tight > .cbar { display: none; }
.cbar { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; min-width: 0; max-height: 100%; font-size: 11px; color: var(--dim); }
.cbar-t { flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cbar-b { display: flex; gap: 10px; height: 120px; flex: 0 1 auto; min-height: 0; }
.cbar-g { position: relative; width: 8px; border: 1px solid var(--line); }
.cbar-g.live { width: 12px; pointer-events: auto; cursor: ns-resize; touch-action: none; }
.cbar-g.live:hover { border-color: var(--dim); }
.cbar-k { position: absolute; left: -3px; right: -3px; background: var(--fg); opacity: 0.18; }
.cbar-g i { position: absolute; left: -9px; right: 0; bottom: 0; height: 0; }
.cbar-g i::before { content: ""; position: absolute; left: 0; top: -4px; border: 4px solid transparent; border-left: 6px solid var(--highlight); border-right: 0; }
.cbar-g.live i::after { content: ""; position: absolute; left: 9px; right: 0; top: -1px; height: 2px; background: var(--highlight); box-shadow: 0 0 0 1px var(--bg); }
@media (pointer: coarse) { .cbar-g.live::before { content: ""; position: absolute; inset: 0 -14px; } }
.cbar-n { min-width: 9ch; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; font-variant-numeric: tabular-nums; }
.preadout { position: absolute; left: 8px; bottom: 6px; z-index: 2; display: flex; flex-direction: column; gap: 6px;
  text-shadow: 0 0 3px var(--bg), 0 0 3px var(--bg); }
.panel-area > .end { position: absolute; right: var(--end-right, 8px); bottom: var(--end-bottom, 6px); z-index: 3; display: flex; align-items: center; justify-content: flex-end;
  gap: 6px; min-height: 20px; width: min(var(--end-width, calc(100% - 16px)), 360px); white-space: nowrap; pointer-events: none; }
.panel-area > .end > slot::slotted(*), .panel-area > .end > .cap { pointer-events: auto; }
.panel-area > .end > slot[name="status"]::slotted(*) { flex: 0 1 auto; min-width: 0; margin: 0; padding: 0 6px; line-height: 20px; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; border-radius: 6px; background: var(--bg); }
.panel-area > .end > slot[name="status"]::slotted(:empty) { padding: 0; }
.panel-area > .end > slot[name="action"]::slotted(*) { flex: none; }
.preadout > tycho-legend, .panel-area > tycho-legend { pointer-events: auto; text-shadow: none; }
.preadout > tycho-legend { align-self: flex-start; }
.panel-area > tycho-legend { position: absolute; z-index: 2; }
.perror { position: absolute; inset: max(34px, calc(var(--header-height, 30px) + 4px)) 12px auto 12px; z-index: 1; color: var(--error); white-space: pre-wrap; }
.perror.said { inset: max(34px, calc(var(--header-height, 30px) + 20px)) 24px auto 24px; color: var(--dim); }
.root:not(.kiosk) .panel:has(> tycho-tool-strip:not([hidden])) .perror.said { left: 66px; }
.drop { position: absolute; inset: 0; z-index: 3; display: grid; place-items: center; background: var(--accent-2-tint); border: 2px solid var(--accent-2); }
.pbody .follow { position: absolute; left: 50%; top: calc(var(--header-height, 30px) + 6px); transform: translateX(-50%); z-index: 2; white-space: nowrap; padding: 3px 10px 3px 8px; font: inherit; font-size: 12px; cursor: pointer; }
.pbody .follow[hidden] { display: none; }
.root.kiosk .pbody .follow { padding: 6px; }
.pbody .hint { position: absolute; left: 8px; right: 8px; bottom: 8px; z-index: 2; width: fit-content; margin: 0 auto; display: flex; flex-wrap: wrap;
  justify-content: center; gap: 6px 18px; padding: 5px 9px; border-radius: 6px; background: var(--header); color: var(--dim);
  font-size: 11px; line-height: 1.3;
  pointer-events: none; opacity: 0; transition: opacity 0.2s; }
.hint .g { display: grid; justify-items: center; gap: 3px; white-space: nowrap; }
.hint .keys { display: inline-flex; align-items: center; gap: 3px; }
.hint kbd { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px; border: 1px solid var(--track); border-bottom-width: 2px;
  border-radius: 4px; background: var(--raised); color: var(--fg); font: inherit; font-weight: 600; line-height: 1; }
.hint kbd.mark { align-items: end; padding-bottom: 7px; font-size: 17px; font-weight: 800; }
.hint svg { width: 13px; height: 13px; color: var(--fg); }
@media (hover: hover) { .pbody:hover .hint { opacity: 1; } }
.pbody .hint[data-covering] { visibility: hidden; }
.root.kiosk .hint, .root.minimal .hint, .root.picture .hint { display: none; }
.drop span { font-size: 11px; color: var(--fg); background: var(--raised); border-radius: 4px; padding: 1px 6px; }
.gutter { position: absolute; z-index: 2; background: var(--gutter); }
.gutter tycho-divider { position: absolute; }
.root .add.restore { display: inline-grid !important; }
.gutter.row tycho-divider { top: 0; bottom: 0; left: 50%; }
.gutter.col tycho-divider { left: 0; right: 0; top: 50%; }

.stats { display: flex; flex-direction: column; gap: 4px; padding: 8px 14px 0; container-type: inline-size; }
.stats:empty { display: none; }
${GRID_CSS}
.readout .line { white-space: pre-wrap; font-variant-numeric: tabular-nums; }

.picker { position: absolute; right: 10px; bottom: 10px; z-index: 6; display: flex; flex-direction: column; width: 244px;
  max-width: calc(100% - 20px); max-height: calc(100% - 20px);
  background: var(--header); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32); overflow: hidden; }
.picker.collapsed { width: auto; }
.picker-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px;
  border-bottom: 1px solid var(--line); font-size: 12px; font-weight: 600; }
.picker.collapsed .picker-head { border-bottom: 0; }
.picker-toggle { display: inline-grid; place-items: center; border: 0; background: none; color: var(--dim); cursor: pointer; padding: 2px 4px; }
.picker-toggle svg { width: 14px; height: 14px; transition: transform 0.15s; }
.picker-toggle[aria-expanded="true"] svg { transform: rotate(90deg); }
.picker-toggle:hover { color: var(--fg); }
.picker-body { display: flex; flex-direction: column; gap: 6px; padding: 8px; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; }
.picker-body > * { flex: none; }
.pz-canvas, .pz-time { display: block; border: 1px solid var(--line); border-radius: 4px; touch-action: none; }
.pz-canvas { cursor: crosshair; }
.pz-toggles { display: flex; align-items: center; gap: 12px; font-size: 11px; }
.pz-lock, .pz-snap { display: inline-flex; align-items: center; gap: 4px; color: var(--dim); cursor: pointer; }
.pz-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 11px; }
.pz-btn { flex: 1 1 0; justify-content: center; padding: 2px 6px; font-size: 11px; }
.pz-info { font-size: 11px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (pointer: coarse) {
  .picker-head { padding: 0 0 0 8px; }
  .picker-toggle { min-width: 36px; min-height: 36px; }
  .pheader .icon { position: relative; }
  .pz-btn, .pz-lock, .pz-snap { min-height: 36px; }
}
@media ${PHONE_SIDEWAYS} {
  .picker:not(.collapsed) { width: auto; }
  .picker-body { display: grid; grid-template-columns: auto 224px; grid-template-rows: repeat(3, max-content) 68px; gap: 6px 8px;
    justify-content: center; }
  .pz-canvas { grid-row: 1 / span 4; }
  .root.beside:not(.kiosk, .picture) { grid-template-columns: minmax(0, 1fr) 240px; grid-template-rows: auto auto auto 1fr; overflow: hidden auto; }
  .root.beside:not(.kiosk, .picture) > .panel-area { grid-area: 1 / 1 / -1; position: sticky; top: 0; height: var(--root-height, 100%); }
  .pheader .handle { flex: 1 1 6em; max-width: max-content; }
  .pheader .sp { display: none; }
}

footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 14px 10px; }
.cap { display: flex; align-items: center; gap: 4px; padding: 3px; min-height: 36px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.cap.playback { flex: 1 1 520px; flex-wrap: wrap; }
footer > .end { order: 1; flex: 0 1 auto; margin-left: auto; min-width: 0; display: flex; align-items: center; justify-content: flex-end; gap: 8px; white-space: nowrap; }
footer > .end > slot[name="status"]::slotted(*) { flex: 0 1 auto; width: 24ch; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
footer > .end > slot[name="action"]::slotted(*) { flex: none; }
.cap.steps { gap: 2px; }
.cap.steps select { max-width: 220px; font-size: 12px; }
.cap tycho-clock { flex: 1 1 192px; min-width: 132px; }
tycho-slider { font-family: inherit; }
tycho-slider.slider { width: 320px; max-width: 100%; }
.pheader tycho-slider.slider { width: 300px; }
.cap select { background: none; border-color: transparent; }
.cap select:hover { background: var(--raised); }
.frame, .fps { color: var(--dim); font-size: 12px; font-variant-numeric: lining-nums tabular-nums; white-space: nowrap; text-align: right; }
.fps { box-sizing: content-box; min-width: 7ch; padding: 0 6px 0 4px; }
.speed { font-variant-numeric: tabular-nums; }
.why { color: var(--dim); }
footer { position: relative; }
.copynote { position: absolute; right: 14px; bottom: 100%; z-index: 7; box-sizing: border-box; max-width: calc(100% - 28px); padding: 2px 8px; font-size: 12px;
  overflow-wrap: anywhere; color: var(--dim); background: var(--surface); border: 1px solid var(--line); border-radius: 6px; pointer-events: none; }
.copynote:empty { opacity: 0; }
.disclose { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border: 0; border-radius: 6px;
  background: none; color: var(--fg); cursor: pointer; overflow: hidden; }
.disclose:hover { background: var(--raised); }
.disclose svg { width: 16px; height: 16px; }
.disclose .chev { width: 14px; height: 14px; color: var(--dim); }
.disclose[aria-expanded="true"] { background: color-mix(in srgb, var(--highlight) 18%, transparent); box-shadow: inset 0 -2px var(--highlight); }
.disclose[aria-expanded="true"] .chev { transform: rotate(90deg); }
.disclose:disabled { color: var(--dim); cursor: default; background: none; }
.disclose .xprog { position: absolute; left: 0; top: 0; height: 2px; width: 0; background: var(--accent); }
.exportbar { flex-basis: 100%; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 4px 4px 4px 8px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.exportbar .info { flex: 1 1 12em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dim);
  font-variant-numeric: tabular-nums; }
.exportbar progress { width: 160px; accent-color: var(--accent); }
.status { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px; color: var(--dim); white-space: pre-wrap; z-index: 5; }
.status.error { color: var(--error); }

@media ${PHONE} {
  .root:has(header .views) .pheader .handle { flex: 1 1 6em; max-width: max-content; }
  .root:has(header .views) .pheader .sp { display: none; }
  header { padding: 6px 10px; gap: 6px 10px; }
  header h1 { font-size: 15px; }
  header.themed > slot[name="title"] { height: 21px; }
  .vars { gap: 6px 10px; }
  .field { white-space: normal; }
  .stats { padding: 6px 10px 0; }
  footer { padding: 6px 10px 8px; gap: 6px 8px; }
  .cap.steps { max-width: 100%; }
  .cap.steps select { max-width: 155px; }
  .picker { right: 8px; bottom: 8px; max-height: calc(100% - 16px); }
  .picker:not(.collapsed) { left: 8px; right: 8px; width: auto; max-width: none; }
  .picker-body { align-items: center; }
  .root.kiosk-picker { grid-template-columns: minmax(0, 1fr); }
  .root.kiosk-picker > .picker { position: absolute; grid-area: auto; align-self: auto; margin: 0; }
}
`;

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable]';

type Template = Extract<DropPayload, { kind: 'declared' }> & { label: string };
type DragPayload = Extract<DropPayload, { kind: 'panel' }>;

interface Widget {
  el: HTMLElement;
  showRange?: [number, number] | undefined;
  sync(scope: PanelScope): void;
}

export function viewColumns(n: number, room: number): number {
  const fits = Math.max(1, Math.floor((room + VIEW_GAP) / (VIEW_BUTTON + VIEW_GAP)));
  return Math.ceil(n / Math.ceil(n / fits));
}

function imageDataUrl(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${imageType(bytes)};base64,${btoa(text)}`;
}

interface Overlaid {
  overlay: Overlay;
  view: PanelView;
  offset: [number, number];
}

function paintOverlays(g: CanvasRenderingContext2D, overlaid: Overlaid[], side: 'under' | 'over'): void {
  for (const { overlay, view, offset } of overlaid) {
    const paint = overlay[side];
    if (typeof paint !== 'function') continue;
    g.save();
    g.translate(-offset[0], -offset[1]);
    g.beginPath();
    g.rect(view.left, view.top, view.width, view.height);
    g.clip();
    try {
      paint.call(overlay, g, { ...view });
    } catch (e) {
      reportError(e);
    } finally {
      g.restore();
    }
  }
}

function showInRange(w: Widget, t: number): void {
  if (w.showRange === undefined) return;
  const out = t < w.showRange[0] - 1e-6 || t > w.showRange[1] + 1e-6;
  if (w.el.classList.contains('out') !== out) w.el.classList.toggle('out', out);
}

export interface ReadoutDom {
  parts: Readout['parts'];
  tiles: ReadoutTile[] | null;
  root: HTMLDivElement;
  list: HTMLElement | null;
  values: HTMLElement[];
  widths: number[];
  line: HTMLDivElement;
}

interface BarDom {
  root: HTMLDivElement;
  title: HTMLDivElement;
  grad: HTMLDivElement;
  band: HTMLSpanElement;
  mark: HTMLElement;
  hi: HTMLSpanElement;
  lo: HTMLSpanElement;
  gradient: string;
  range: [number, number];
  link: ColorbarLink | null;
  seek: NonNullable<Colorbar['seek']> | null;
  placed: string | null;
}

function placeMark(d: BarDom, at: number | null): void {
  const bottom = at === null ? '' : `${(100 * at).toFixed(2)}%`;
  if (bottom === d.placed) return;
  d.placed = bottom;
  d.mark.hidden = at === null;
  if (at !== null) d.mark.style.bottom = bottom;
}

interface PanelDom {
  host: HTMLDivElement;
  body: HTMLDivElement;
  header: HTMLDivElement;
  title: HTMLSpanElement;
  handle: HTMLDivElement;
  handleLabel: HTMLSpanElement;
  select: HTMLSelectElement | null;
  meta: HTMLSpanElement;
  camera: { label: HTMLSpanElement; select: HTMLSelectElement } | null;
  hint: HTMLElement;
  sun: HTMLButtonElement | null;
  tools: HTMLSpanElement;
  close: HTMLButtonElement;
  readouts: ReadoutDom[];
  preadout: HTMLDivElement;
  error: HTMLDivElement;
  follow: HTMLButtonElement;
  drop: HTMLDivElement;
  dropLabel: HTMLSpanElement;
  bars: HTMLDivElement;
  barDom: BarDom[];
  barsFor: State | null;
  widgets: Widget[];
  panel: string;
  plot: ParameterPlot | null;
  plotError: string;
}

interface MenuEntry {
  label: string;
  run: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls !== undefined) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function labelEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string | undefined, label: string): HTMLElementTagNameMap[K] {
  const e = el(tag, cls);
  writeLabel(e, label);
  return e;
}

function buildHint(): HTMLElement {
  const hint = el('div', 'hint');
  for (const g of ORBIT_KEYS) {
    const keys = el('span', 'keys');
    keys.append(...g.keys.map((k) => el('kbd', g.turn ? 'mark' : undefined, k)));
    if (g.turn) {
      keys.prepend(icon('turnLeft'));
      keys.append(icon('turnRight'));
    }
    const group = el('div', 'g');
    group.append(keys, el('span', undefined, g.does));
    hint.append(group);
  }
  return hint;
}

function setText(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

const stop = (ev: Event) => ev.stopPropagation();

const releasedOutsideWindow = (e: PointerEvent): boolean => e.pointerType === 'mouse' && e.buttons === 0;

function follow(capture: HTMLElement, move: (e: PointerEvent) => void, end: (released: boolean) => void): () => void {
  const types = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
  const done = (e: PointerEvent | null) => {
    capture.removeEventListener('pointermove', moved);
    for (const t of types) capture.removeEventListener(t, done);
    end(e?.type === 'pointerup');
  };
  const moved = (e: PointerEvent) => (releasedOutsideWindow(e) ? done(e) : move(e));
  capture.addEventListener('pointermove', moved);
  for (const t of types) capture.addEventListener(t, done);
  return () => done(null);
}

function iconButton(name: IconName, label: string, tip: string, cls = 'icon'): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.title = tip;
  b.appendChild(icon(name));
  b.addEventListener('pointerdown', stop);
  return b;
}

function withChevron(select: HTMLSelectElement): HTMLSpanElement {
  const holder = el('span', 'sel');
  holder.append(select, icon('chevronRight', 'chev'));
  return holder;
}

function capsule(name: string, cls?: string): HTMLDivElement {
  const c = el('div', cls === undefined ? 'cap' : `cap ${cls}`);
  c.setAttribute('role', 'group');
  c.setAttribute('aria-label', name);
  return c;
}

function seg(items: { id: string; label: string }[], onPick: (id: string) => void, name?: string): { el: HTMLDivElement; set(id: string): void } {
  const root = el('div', 'seg');
  root.setAttribute('role', 'group');
  if (name !== undefined) root.setAttribute('aria-label', plainLabel(name));
  const buttons = new Map<string, HTMLButtonElement>();
  for (const it of items) {
    const b = labelEl('button', undefined, it.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('pointerdown', stop);
    b.addEventListener('click', () => onPick(it.id));
    buttons.set(it.id, b);
    root.appendChild(b);
  }
  return {
    el: root,
    set(id: string) {
      for (const [k, b] of buttons) b.setAttribute('aria-pressed', String(k === id));
    },
  };
}

export function buildHandle(text: string, withSelect: boolean, labels: readonly string[] = []) {
  const root = el('div', 'handle');
  const body = el('span', 'body');
  const label = labelEl('span', 'lbl', text);
  if (labels.length > 0) {
    const slot = el('span', 'slot');
    slot.append(label, ...labels.map((l) => labelEl('span', 'lbl', l)));
    for (const sizer of [...slot.children].slice(1)) sizer.setAttribute('aria-hidden', 'true');
    body.append(icon('grip', 'grip'), slot);
  } else body.append(icon('grip', 'grip'), label);
  root.appendChild(body);
  let select: HTMLSelectElement | null = null;
  if (withSelect) {
    const holder = el('span', 'caret');
    select = el('select');
    holder.append(icon('chevronRight'), select);
    holder.addEventListener('pointerdown', stop);
    root.appendChild(holder);
  }
  return { root, body, label, select };
}

function buildCameraSwitch() {
  const root = el('span', 'cam');
  const label = el('span', 'lbl');
  const slot = el('span', 'slot');
  slot.append(label, ...CAMERA_NAMES.map((name) => el('span', 'lbl', name)));
  for (const sizer of [...slot.children].slice(1)) sizer.setAttribute('aria-hidden', 'true');
  const select = el('select');
  select.setAttribute('aria-label', 'Camera');
  select.title = 'Camera: 3d, or a plane of the display frame';
  for (const name of CAMERA_NAMES) {
    const o = el('option', undefined, name);
    o.value = name;
    select.appendChild(o);
  }
  root.append(slot, icon('chevronRight', 'chev'), select);
  root.addEventListener('pointerdown', stop);
  return { root, label, select };
}

export function buildReadout(parts: Readout['parts'], cls: 'wide' | 'stack'): ReadoutDom {
  const tiles = readoutTiles(parts);
  const root = el('div', `readout ${cls}`);
  const line = el('div', 'line');
  let list: HTMLElement | null = null;
  const values: HTMLElement[] = [];
  const widths: number[] = [];
  if (tiles !== null) {
    list = gridList(cls === 'stack');
    for (const t of tiles) {
      const cell = gridCell(t.label, t.unit);
      if (t.width !== null) reserveChars(cell.value, t.width);
      widths.push(t.width ?? 0);
      list.appendChild(cell.root);
      values.push(cell.value);
    }
    root.appendChild(list);
    line.hidden = true;
  }
  root.appendChild(line);
  return { parts, tiles, root, list, values, widths, line };
}

export function reserveTiles(r: ReadoutDom, chars: (part: Readout['parts'][number]) => number | null): void {
  r.tiles?.forEach((t, i) => {
    const n = chars(r.parts[t.part]!) ?? 0;
    if (n <= r.widths[i]!) return;
    r.widths[i] = n;
    reserveChars(r.values[i]!, n);
  });
}

export function fillReadout(r: ReadoutDom, pieces: string[] | { error: string }): void {
  const ok = Array.isArray(pieces);
  if (ok && r.tiles !== null && r.list !== null && pieces.length > 0) {
    r.list.hidden = false;
    r.line.hidden = true;
    r.tiles.forEach((t, i) => {
      writeLabel(r.values[i]!, pieces[t.part] ?? '');
    });
    return;
  }
  if (r.list !== null) r.list.hidden = true;
  r.line.hidden = false;
  writeLabel(r.line, ok ? pieces.flatMap(labelRuns) : pieces.error);
}

export function dropText(zone: DropZone): string {
  if (zone === 'centre') return 'swap';
  return `move ${{ left: 'left', right: 'right', top: 'above', bottom: 'below' }[zone]}`;
}

type ViewsControl = Extract<Control, { kind: 'views' }>;

interface ViewPlace {
  body: string;
  parent: string | null;
  depth: number;
}

function viewPlace(control: ViewsControl, panel: string): ViewPlace | undefined {
  const home = control.views[0].panel;
  for (const v of control.views) {
    if (v.panel === panel) return v.panel === home ? { body: v.body, parent: null, depth: 0 } : { body: v.body, parent: home, depth: 1 };
    const inner = v.views?.find((w) => w.panel === panel);
    if (inner !== undefined) return { body: inner.body, parent: v.panel, depth: v.panel === home ? 1 : 2 };
  }
  return undefined;
}

function viewStop(control: ViewsControl, shown: string, target: string): string {
  const home = control.views[0].panel;
  const a = viewPlace(control, shown);
  const b = viewPlace(control, target);
  if (a !== undefined && b !== undefined) {
    if (a.parent === target || b.parent === shown) return target;
    if (a.parent !== null && a.parent === b.parent) return a.parent;
  }
  return shown === home || target === home ? target : home;
}

function flightBody(control: ViewsControl, from: string, to: string): string | undefined {
  const a = viewPlace(control, from);
  const b = viewPlace(control, to);
  if (b === undefined) return undefined;
  if (a === undefined) return b.depth === 0 ? undefined : b.body;
  return b.depth < a.depth ? a.body : b.body;
}

function everyView(control: ViewsControl): (View | InnerView)[] {
  return control.views.flatMap((v) => [v, ...(v.views ?? [])]);
}

function inputsNamed(value: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(value)) for (const x of value) inputsNamed(x, out);
  else if (typeof value === 'object' && value !== null)
    for (const [k, x] of Object.entries(value)) {
      if (k === 'input' && typeof x === 'string') out.add(x);
      else inputsNamed(x, out);
    }
  return out;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function panelLabels(scene: Scene): string {
  return JSON.stringify(Object.entries(scene.panels).map(([id, p]) => p!.label ?? id));
}

function controlsKey(scene: Scene): string {
  const panels = Object.entries(scene.panels).map(([id, p]) => [
    id,
    {
      ...p,
      label: null,
      layers: null,
      range: p !== undefined && 'range' in p,
      forbidden_region: null,
      camera: p !== undefined && 'camera' in p ? { ...p.camera, keyframes: null } : null,
    },
  ]);
  const inputs = Object.entries(scene.inputs ?? {}).map(([id, input]) => [id, { ...input, default: null }]);
  const overlays = (scene.overlays ?? []).map((o) => (o.kind === 'legend' ? null : o));
  return JSON.stringify({ ...scene, title: null, clock: { ...scene.clock, seconds: null }, trajectory_sets: null, panels, inputs, overlays });
}

const WARNINGS = 100;

function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof TychoError) throw e;
    let why: string;
    try {
      why = `${e instanceof Error ? e.message : String(e)}`;
    } catch {
      why = 'a value was thrown that has no text';
    }
    throw new TychoError('scene', `the scene and its arrays cannot be read: ${why}`);
  }
}

export function oncePerFrame<T>(run: (value: T) => void): (value: T) => void {
  let waiting = false;
  let held: [T] | null = null;
  const pass = (value: T): void => {
    if (waiting) {
      held = [value];
      return;
    }
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      const last = held;
      held = null;
      if (last !== null) pass(last[0]);
    });
    run(value);
  };
  return pass;
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

/**
 * The class of the `<tycho-viewer>` element. A scene that cannot be read shows its error, with the name of the broken rule, in place of
 * the panels.
 *
 * Children with `slot="title"` are shown at the right end of the row of the title. Children with `slot="status"` and `slot="action"` are shown at the right end of the
 * footer, or at the bottom right corner of the first panel of the bottom row when nothing else would be shown in the footer, which is then left out.
 *
 * With the attribute `true-size`, every body with a radius is shown at its true size, without a least size in CSS pixels. Only the label and the trail are
 * shown for a body whose diameter is below 1 px.
 */
export class TychoViewerElement extends Base {
  static readonly observedAttributes = ['theme', 'noexport', 'status', 'tools', 'minimal', 'true-size'];

  private scene: Scene | null = null;
  private sceneText = '';
  private geometry: GeometryCache | null = null;
  private store: Store | null = null;
  private renderer: PanelAreaRenderer | null = null;
  private readonly board = new Board({
    renderer: () => this.renderer,
    panels: () => Object.keys(this.store?.state.panels ?? {}),
    shown: (pid) => this.shownPanel(pid),
    inert: () => this.kiosk,
    invalidate: () => this.invalidate(),
    emit: (type, detail) => {
      if (type === 'tycho-sketch' && !(detail as SketchDetail).live) this.save();
      if (type === 'tycho-sketch' || type === 'tycho-board') this.syncStrip();
      if (type === 'tycho-board' || (detail as SketchDetail).change === 'clear') this.pageUndo()?.dispatchEvent(new Event('change'));
      this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
    },
    kept: (pid, gone) => this.keptSketch(pid, gone),
  });
  private undoHistory: PageHistory | null = null;
  private readonly undoChanged = () => this.syncStrip();
  private readonly undoStarts = () => this.board.cancelSketch();
  private theme: Theme | null = null;
  private kiosk = false;
  private outsideClock: TychoClockElement | null = null;
  private readonly onClockKey = (ev: KeyboardEvent): void => this.onKey(ev);
  private boardPanel: string | null = null;

  private get pencilPanel(): string | null {
    const id = this.boardPanel;
    const panels = this.scene?.panels;
    if (id === null || panels === undefined || !Object.hasOwn(panels, id)) return null;
    return isParameterPanel(panels[id]!) || panels[id]!.camera?.kind === '3d' ? null : id;
  }
  private twin: 'kiosk' | 'picture' | null = null;
  private pageTheme: PageTheme | null = null;
  private phoneKiosk = false;
  private keepPicker = false;
  private keepReplay = false;
  private keepViews = false;
  private viewRows: { row: HTMLElement; groups: HTMLElement[]; most: number }[] = [];
  private viewNames: (() => void)[] = [];
  private viewImages: { img: HTMLImageElement; array: string; bytes: Uint8Array }[] = [];
  private viewsBar: HTMLElement | null = null;
  private anchorRate = 1;
  private exportRate = 1;
  private route: { control: ViewsControl; panel: string } | null = null;
  private viewValues = new WeakMap<ViewsControl, Map<string, Record<string, boolean>>>();
  private panelReads = new WeakMap<object, Set<string>>();
  private drawn = false;
  private loading = false;
  private loads = 0;
  private pending: (() => void) | null = null;
  private readonly warned = new Set<string>();
  private choice: { id: string; def: Choice; label: string } | null = null;

  private root!: HTMLDivElement;
  private header!: HTMLElement;
  private titleEl!: HTMLHeadingElement;
  private titleSlotted = false;
  private varsEl!: HTMLDivElement;
  private panelArea!: HTMLDivElement;
  private panelsEl!: HTMLDivElement;
  private statusEl!: HTMLDivElement;
  private statsEl!: HTMLDivElement;
  private footer!: HTMLElement;
  private canvas: HTMLCanvasElement | null = null;
  private paintCanvas: HTMLCanvasElement | null = null;
  private overlays = new Map<string, Overlay>();
  private legends = new Map<string, { entries: LegendEntry[]; collapsed: boolean }>();
  private readonly panelLegends = new WeakMap<HTMLElement, TychoLegendElement>();
  private sceneLegends: { legend: TychoLegendElement; overlay: Extract<NonNullable<Scene['overlays']>[number], { kind: 'legend' }> }[] = [];
  private readonly legendGroups = new Map<string, LegendEntry[]>();
  private toldViews = new Map<string, string>();

  private get heldProgress(): number | null {
    return this.heldValue !== null && this.store !== null && this.store.frame === this.heldFrame ? this.heldValue : null;
  }

  private set heldProgress(q: number | null) {
    this.heldValue = q;
    if (q !== null && this.store !== null) this.heldFrame = this.store.frame;
  }
  private heldValue: number | null = null;
  private heldFrame = -1;
  private stopAt: { x: number; index: number } | null = null;

  private readonly panelDom = new Map<string, PanelDom>();
  private readonly tables = new Map<string, { table: TychoTableElement; shown: boolean }>();
  private readonly plotViews = new Map<string, { panel: string; view: PlotView }>();
  private readonly gutterDom = new Map<string, { band: HTMLDivElement; divider: TychoDividerElement }>();
  private sceneWidgets: Widget[] = [];
  private pickers: PoleZeroPicker[] = [];
  private captions: ReadoutDom[] = [];
  private stepsCap: { root: HTMLElement; prev: HTMLButtonElement; next: HTMLButtonElement; select: HTMLSelectElement } | null = null;
  private playback: {
    clock: TychoClockElement;
    frame: HTMLSpanElement;
    fps: HTMLSpanElement;
    channel: { set(id: string): void } | null;
  } | null = null;
  private strip: TychoToolStripElement | null = null;
  private addButton!: HTMLButtonElement;
  private asideBar: TychoDividerElement | null = null;
  private restoreRatio = NaN;
  private footerEnd!: HTMLDivElement;
  private viewCap: HTMLElement | null = null;
  private zoomVeil: HTMLDivElement | null = null;
  private startZoom: ((from: RightPress) => void) | null = null;
  private stripPanel: string | null = null;
  private endPanel: string | null = null;
  private endAlone = false;
  private endSlotted = new Set<Element>();
  private menu: { anchor: HTMLElement; close(focus: boolean): void } | null = null;
  private endDrag: (() => void) | null = null;
  private closeExport: (() => boolean) | null = null;

  private raf = 0;
  private hovered: string | null = null;
  private pageScroll = false;
  private pressed: string | null = null;
  private pressEnd: AbortController | null = null;
  private readonly releaseOn = (ev: Event): void => {
    if (ev.type === 'keydown' && (ev as KeyboardEvent).key !== 'Escape') return;
    if (ev.type === 'pointerdown' && ev.composedPath().includes(this)) return;
    this.release();
  };
  private intersecting = true;
  private shown = false;
  private viewObserver: IntersectionObserver | null = null;
  private retook = false;
  private readonly onVisibility = () => this.syncShown();
  private dirty = true;
  private pointer: { pid: string; at: { x: number; y: number } | null } | null = null;
  private anchor = { index: 0, time: 0 };
  private reached: number | null = null;
  private speed = 1;
  private readonly meter = new FrameMeter();
  private rateText = fpsText(null);
  private lastDraw = 0;
  private rateTimer = 0;
  private panelAreaSize = { w: 0, h: 0 };
  private saveTimer = 0;
  private resizeObserver: ResizeObserver | null = null;
  private overlayObserver: ResizeObserver | null = null;
  private readonly onPageHide = () => this.flushSave();
  private unsubscribe: (() => void) | null = null;
  private lastPanels: State['panels'] | null = null;
  private shownPanels = '';
  private lastLayout: Layout | null = null;
  private refreshExport: (() => void) | null = null;
  private cancelExport: (() => void) | null = null;
  private exportParts: HTMLElement[] = [];

  connectedCallback(): void {
    this.outsideClock?.addEventListener('keydown', this.onClockKey);
    if (this.twin !== null) return;
    if (this.shadowRoot === null) this.buildShell();
    if ('tychoPage' in document.documentElement.dataset && this.pageTheme === null) {
      this.pageTheme = new PageTheme(this, !this.kiosk && window.parent === window, () => this.applyTheme());
    }
    if (this.scene !== null) {
      this.applyTheme();
      this.start();
      return;
    }
    if (this.loading) return;
    this.loading = true;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void this.loadFromSources(), { once: true });
    else void this.loadFromSources();
  }

  disconnectedCallback(): void {
    this.outsideClock?.removeEventListener('keydown', this.onClockKey);
    this.board.cancel();
    this.release();
    this.stop();
  }

  private press(pid: string): void {
    if (this.pressed === pid) return;
    this.release();
    this.pressed = pid;
    this.panelDom.get(pid)?.host.classList.add('pressed');
    this.pressEnd = new AbortController();
    const body = this.panelDom.get(pid)?.body;
    if (body !== undefined) keepNextTap(body, { signal: this.pressEnd.signal });
    for (const type of RELEASED_BY) window.addEventListener(type, this.releaseOn, { capture: true, passive: true });
  }

  private release(): void {
    if (this.pressed === null) return;
    this.panelDom.get(this.pressed)?.host.classList.remove('pressed');
    this.pressEnd?.abort();
    this.pressed = null;
    for (const type of RELEASED_BY) window.removeEventListener(type, this.releaseOn, { capture: true });
  }

  attributeChangedCallback(name: string, before?: string | null, after?: string | null): void {
    if (name === 'tools') {
      if (this.shadowRoot !== null && this.scene !== null) this.buildStrip();
    } else if (name === 'status') {
      if (this.shadowRoot === null || before === after) return;
      if (this.statusEl.className === 'status') setText(this.statusEl, this.getAttribute('status') || 'loading…');
      this.invalidate();
    } else if (name === 'minimal') {
      if (this.shadowRoot === null) return;
      this.syncMinimal();
      this.placeEnd();
    } else if (name === 'true-size') {
      this.renderer?.setTrueSize(this.hasAttribute('true-size'));
      this.invalidate();
    } else if (name !== 'noexport') this.applyTheme();
    else if (this.store !== null) {
      this.cancelExport?.();
      this.placeExport();
    }
  }

  private syncMinimal(): void {
    const minimal = this.hasAttribute('minimal') && !this.phoneKiosk;
    const tokens = minimal ? this.getAttribute('minimal')!.split(/\s+/) : [];
    this.root.classList.toggle('minimal', minimal);
    this.root.classList.toggle('keep-panels', tokens.includes('panels'));
    this.root.classList.toggle('keep-reset', tokens.includes('reset'));
    this.root.classList.toggle('slide', tokens.includes('slide'));
  }

  private buildShell(): void {
    const phoneKiosk = this.hasAttribute('kiosk-phone') && onPhone();
    const kiosk = phoneKiosk ? this.getAttribute('kiosk-phone') : this.getAttribute('kiosk');
    this.kiosk = kiosk !== null || this.twin === 'kiosk';
    this.boardPanel = this.getAttribute('board');
    this.phoneKiosk = phoneKiosk;
    const kept = (kiosk ?? '').split(/\s+/);
    this.keepPicker = kept.includes('picker');
    this.keepReplay = this.kiosk && kept.includes('replay');
    this.keepViews = this.kiosk && kept.includes('views');
    this.pageScroll = this.hasAttribute('pagescroll');
    const shadow = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = STYLE;
    shadow.appendChild(style);
    this.root = el('div', `root${this.kiosk ? ' kiosk' : ''}${this.twin === 'picture' ? ' picture' : ''}${this.pageScroll ? ' pagescroll' : ''}`);
    this.syncMinimal();
    for (const part of KIOSK_PARTS) if (kept.includes(part)) this.root.classList.add(`kiosk-${part}`);
    this.header = el('header');
    this.titleEl = el('h1');
    this.varsEl = el('div', 'vars');
    this.varsEl.setAttribute('role', 'group');
    this.varsEl.setAttribute('aria-label', 'Scene');
    const menu = el('slot');
    menu.name = 'title';
    menu.addEventListener('slotchange', () => {
      const live = this.pageTheme?.toggle?.button;
      for (const part of menu.assignedElements()) if (part.matches('.theme-toggle') && part !== live) part.remove();
      const parts = menu.assignedElements();
      this.titleSlotted = parts.some((part) => part !== live);
      this.header.classList.toggle('own', parts.length > 0);
      this.header.classList.toggle('themed', live?.assignedSlot === menu);
      this.placeEnd();
    });
    this.header.append(this.titleEl, menu, this.varsEl);
    const strip = document.createElement('tycho-tool-strip');
    this.strip = strip instanceof TychoToolStripElement ? strip : null;
    if (this.strip !== null) this.strip.defaultAction = (detail) => this.useTool(detail);
    strip.addEventListener('pointerdown', stop);
    this.addButton = this.buildAddButton();
    this.footerEnd = el('div', 'end');
    const status = el('slot');
    status.name = 'status';
    const action = el('slot');
    action.name = 'action';
    this.footerEnd.append(status, action);
    const slotted = () => {
      const shown = new Set([...status.assignedElements(), ...action.assignedElements()]);
      for (const left of this.endSlotted) if (!shown.has(left)) this.overlayObserver?.unobserve(left);
      for (const e of shown) this.overlayObserver?.observe(e);
      this.endSlotted = shown;
      this.placeEnd();
    };
    status.addEventListener('slotchange', slotted);
    action.addEventListener('slotchange', slotted);
    this.panelArea = el('div', 'panel-area');
    this.panelsEl = el('div', 'panels');
    this.statusEl = el('div', 'status', this.getAttribute('status') || 'loading…');
    this.panelArea.append(this.panelsEl, this.statusEl);
    this.board.listen(this.panelsEl);
    const pressZoom = () => this.strip?.button('zoom')?.click();
    onRightButton(this.panelArea, {
      on: (target) => target === this.zoomVeil || [...this.panelDom.values()].some((dom) => target === dom.body || target === dom.plot?.canvas),
      drag: (from) => {
        if (this.zoomVeil === null) pressZoom();
        this.startZoom?.(from);
      },
      click: () => {
        if (this.strip?.button('zoom')?.getClientRects().length) pressZoom();
      },
    });
    this.statsEl = el('div', 'stats');
    this.footer = el('footer');
    this.root.append(this.header, this.panelArea, this.statsEl, this.footer);
    shadow.appendChild(this.root);
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
    this.addEventListener('keydown', (ev) => this.onKey(ev));
  }

  private fail(message: string): void {
    this.statusEl.hidden = false;
    this.statusEl.className = 'status error';
    this.statusEl.textContent = message;
    this.board.cancel();
  }

  private select(selector: string): HTMLElement | null {
    const root = this.getRootNode() as Document | ShadowRoot;
    try {
      return (root.querySelector?.(selector) ?? document.querySelector(selector)) as HTMLElement | null;
    } catch {
      return null;
    }
  }

  private source(kind: 'scene' | 'data'): HTMLElement | string | null {
    for (const child of this.children) if (child.tagName === 'SCRIPT' && child.getAttribute('data-tycho') === kind) return child as HTMLElement;
    const value = this.getAttribute(kind);
    if (!value) return this.select(`#tycho-${kind}`);
    const found = this.select(value);
    if (found === null && value.startsWith('#')) throw new Error(`the ${kind} selector ${value} does not match an element`);
    return found ?? value;
  }

  private async read(source: HTMLElement | string): Promise<Uint8Array> {
    if (typeof source !== 'string') return decodeEmbedded(source.textContent ?? '', source.getAttribute('data-encoding') ?? 'base64');
    const response = await fetch(source);
    if (!response.ok) throw new Error(`${source} answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  private async loadFromSources(): Promise<void> {
    let own = 0;
    try {
      const scene = this.source('scene');
      const data = this.source('data');
      if (scene === null && data === null) {
        this.loading = false;
        return;
      }
      if (scene === null || data === null) throw new Error(`the ${scene === null ? 'scene' : 'data'} is missing`);
      const [sceneBytes, dataBytes] = await Promise.all([this.read(scene), this.read(data)]);
      if (this.loads > 0) return;
      own = 1;
      await this.load(new TextDecoder('utf-8').decode(sceneBytes), dataBytes);
    } catch (e) {
      if (this.loads === own) this.fail(`the scene did not load: ${(e as Error).message}`);
    }
  }

  /**
   * Shows the scene of the text of scene.tys and the bytes of data.tyd, and resolves once the scene or its error shows. A later `load`,
   * `loadArrays`, or `updateArrays` takes precedence over a load that is still decoding. The warnings of {@link validate} are written to
   * the console with the prefix `TyCHO:`.
   *
   * The state is kept where it fits the new scene, the cameras are fitted again, and the boards are kept as {@link setBoardMode} describes.
   */
  async load(sceneText: string, dataBytes: Uint8Array): Promise<void> {
    if (this.shadowRoot === null) this.buildShell();
    this.applyPending();
    const ticket = ++this.loads;
    let scene: Scene;
    let data: Container;
    try {
      scene = JSON.parse(sceneText) as Scene;
      data = await Container.parse(dataBytes);
      if (ticket !== this.loads) return;
      for (const w of validate(scene, data)) console.warn(`TyCHO: ${w}`);
      if (ticket !== this.loads) return;
    } catch (e) {
      if (ticket !== this.loads) return;
      this.stop();
      this.fail(e instanceof TychoError ? e.message : `the scene cannot be read: ${(e as Error).message}`);
      return;
    }
    this.stop();
    this.scene = scene;
    this.sceneText = sceneText;
    this.geometry = new GeometryCache(scene, data);
    this.store = new Store(this.recall(), scene.clock.frame_count);
    this.drawn = false;
    this.stopAt = null;
    this.choice = this.templateChoice();
    this.statusEl.hidden = true;
    this.applyTheme();
    this.writeTitle();
    this.buildTopBar();
    this.buildFooter();
    this.start();
    this.startClock();
    this.recallBoards();
  }

  private get memory(): MemoryArrays | null {
    const data = this.geometry?.data;
    return data instanceof MemoryArrays ? data : null;
  }

  /**
   * Shows a scene from arrays in memory, e.g. computed with a propagator compiled to WebAssembly, and resolves once the viewer has it.
   * `scene` is the scene or its JSON text.
   *
   * The scene and the arrays are checked as by `load`. On a broken rule, the promise is rejected with a TychoError and the previous scene
   * stays. Other errors, e.g. JSON that cannot be parsed, are rejected under rule `scene`. At most 100 distinct warnings per viewer are
   * written to the console.
   *
   * The WebGL context, the panels, and the state are kept, and the state is repaired against the new scene as a stored state is. A `playTo`
   * under way still pauses at its step when the new scene has the same clock and step. The top bar, the footer, and the panel headers are
   * built again, closing any open menu, unless the scenes differ only in their trajectory sets, layers, legends, defaults of inputs, and
   * camera keyframes. Scenes are compared as JSON text, in which the order of the keys counts, and passing the same text again is cheapest.
   *
   * Without `keepView`, each panel is fitted to what it displays. With `keepView: true`, the cameras, the views of the camera switch, and the
   * axes of parameter panels stay, unless a panel shows another declared panel, camera, or parameter. A camera that differs only in its
   * keyframes is kept, and its new keyframes are followed from the next fit, e.g. by the button Reset view. A kept camera is not fitted
   * again when its panel is resized. With `keepArrays: true`, the arrays
   * shown by the previous call of `loadArrays` or `updateArrays` are kept, and `arrays` adds to them or replaces those of the same name.
   *
   * The arrays are not copied, hence a typed array must not be written into until a later call has replaced it. A typed array over the
   * fixed-length `ArrayBuffer` of a WebAssembly memory is detached when the memory grows, and must then be given again. The image of a body
   * is decoded once per typed array.
   *
   * The state and the boards of such a scene are not stored.
   */
  async loadArrays(
    scene: Scene | string,
    arrays: Readonly<Record<string, ArrayInput>>,
    options: { keepView?: boolean; keepArrays?: boolean } = {},
  ): Promise<void> {
    this.applyPending();
    const ticket = this.loads;
    const { text, next, data, keepView } = checked(() => {
      const text = typeof scene === 'string' ? scene : JSON.stringify(scene);
      const data = new MemoryArrays(arrays, options.keepArrays === true ? (this.memory ?? undefined) : undefined);
      const next = this.scene !== null && text === this.sceneText ? this.scene : (JSON.parse(text) as Scene);
      for (const w of validate(next, data)) {
        if (this.warned.has(w) || this.warned.size >= WARNINGS) continue;
        this.warned.add(w);
        console.warn(`TyCHO: ${w}`);
      }
      return { text, next, data, keepView: options.keepView === true };
    });
    if (ticket === this.loads) this.swap(next, text, data, keepView);
  }

  /**
   * Replaces the named arrays of the scene shown by `loadArrays`, whose lengths may change, and resolves once the viewer has them. The
   * views, the state, and a flight of the camera between two views stay. On a failed check, or without a scene of `loadArrays`, the promise
   * is rejected with a TychoError and the viewer stays as it was.
   */
  async updateArrays(arrays: Readonly<Record<string, ArrayInput>>): Promise<void> {
    this.applyPending();
    const { scene, memory, loads } = this;
    if (scene === null || memory === null) fail('scene', 'updateArrays replaces arrays of a scene that loadArrays showed, and the viewer does not show one');
    const data = checked(() => {
      const data = new MemoryArrays(arrays, memory);
      validate(scene, data);
      return data;
    });
    if (loads !== this.loads) return;
    this.loads++;
    const replace = (): void => this.swap(scene, this.sceneText, data, true);
    this.pending = replace;
    if (this.flying()) await nextTask();
    if (this.pending === replace) this.applyPending();
  }

  private applyPending(): void {
    const replace = this.pending;
    this.pending = null;
    replace?.();
  }

  private swap(scene: Scene, text: string, data: MemoryArrays, keepView: boolean): void {
    if (this.shadowRoot === null) this.buildShell();
    this.loads++;
    const old = this.scene;
    const fresh = old === null || this.store === null || !this.statusEl.hidden;
    if (fresh) this.stop();
    else this.flushSave();
    const rebuilt = fresh || (scene !== old && controlsKey(scene) !== controlsKey(old));
    this.scene = scene;
    this.sceneText = text;
    this.geometry = new GeometryCache(scene, data);
    if (fresh) {
      this.store = new Store(structuredClone(scene.initial), scene.clock.frame_count);
      this.stopAt = null;
    }
    const store = this.store!;
    this.renderer?.setScene(scene, this.geometry, keepView);
    for (const [pid, dom] of this.panelDom) {
      if (!keepView) dom.plot?.reset();
      else if (rebuilt && dom.plot !== null) this.plotViews.set(pid, { panel: dom.panel, view: dom.plot.view });
    }
    if (rebuilt) {
      this.closeMenu(false);
      this.endDrag?.();
      for (const pid of [...this.panelDom.keys()]) this.removePanelDom(pid);
      this.lastPanels = null;
      this.lastLayout = null;
      this.choice = this.templateChoice();
      this.statusEl.hidden = true;
      this.applyTheme();
      this.writeTitle();
      this.buildTopBar();
      this.buildFooter();
    } else if (scene !== old) {
      this.writeTitle();
      this.placeEnd();
      if (panelLabels(scene) !== panelLabels(old!)) {
        this.closeMenu(false);
        for (const rename of this.viewNames) rename();
      }
    }
    if (fresh) {
      this.start();
      this.startClock();
      return;
    }
    if (scene === old) {
      for (const view of this.viewImages) {
        const bytes = this.geometry.bytes(view.array);
        if (bytes !== view.bytes) view.img.src = imageDataUrl((view.bytes = bytes));
      }
      this.reserveReadouts([...this.captions, ...[...this.panelDom.values()].flatMap((dom) => dom.readouts)], true);
      if (this.panelDom.size > 0) this.syncWidgets();
      for (const dom of this.panelDom.values()) dom.barsFor = null;
      this.invalidate();
      return;
    }
    if (this.renderer !== null) {
      const collapsed = this.sceneLegends.map(({ legend }) => legend.collapsed);
      for (const { legend } of this.sceneLegends) legend.remove();
      this.sceneLegends = [];
      this.buildSceneLegends();
      this.sceneLegends.forEach(({ legend }, i) => (legend.collapsed = collapsed[i] ?? false));
    }
    const stop = this.stopAt;
    if (stop !== null && stop.index >= 0) {
      const was = old!.steps![stop.index]!;
      const index = (scene.steps ?? []).findIndex((st) => st.id === was.id && st.at === was.at);
      this.stopAt = index < 0 ? null : { ...stop, index };
    }
    if (JSON.stringify(scene.clock) !== JSON.stringify(old!.clock)) {
      store.setFrameCount(scene.clock.frame_count);
      this.seekFrame(store.frame);
    }
    const kept = store.state;
    store.set(repair(scene, scene.clock.channels.includes(kept.clock.channel) ? kept : { ...kept, clock: scene.initial.clock }));
    if (!rebuilt) return;
    for (const p of this.pickers) p.collapseIfCut();
    if (store.playing) this.showPlaying();
  }

  private showPlaying(): void {
    const { anchor, reached } = this;
    this.onChange('playing');
    this.anchor = anchor;
    this.reached = reached;
  }

  private start(): void {
    if (this.scene === null || this.store === null || this.renderer !== null || !this.isConnected) return;
    this.canvas = el('canvas');
    this.panelArea.insertBefore(this.canvas, this.panelsEl);
    this.paintCanvas = el('canvas', 'paint');
    this.panelArea.insertBefore(this.paintCanvas, this.panelsEl);
    this.buildSceneLegends();
    const twin = this.twin === null ? { transitions: !reducedMotion() } : { preserveDrawingBuffer: true, coarseDrags: false };
    this.renderer = new PanelAreaRenderer(this.canvas, this.scene, this.geometry!, { theme: this.theme!, ...twin });
    this.renderer.setTrueSize(this.hasAttribute('true-size'));
    this.renderer.onChange = () => this.invalidate();
    this.renderer.pressed = (pid) => !this.pageScroll || this.pressed === pid;
    this.renderer.onContext = () => {
      viewerContexts.settle();
      this.invalidate();
    };
    if (this.twin !== null && !this.connect()) return;
    this.unsubscribe = this.store.subscribe((change) => this.onChange(change));
    this.measurePanelArea();
    if (this.twin !== null) {
      this.onChange('state');
      return;
    }
    this.resizeObserver = new ResizeObserver(() => {
      this.root.style.setProperty('--root-height', `${this.root.clientHeight}px`);
      this.measurePanelArea();
      this.layoutDom();
      this.fitViews();
      this.fitLegendRooms();
      this.fitHints();
      this.invalidate();
    });
    this.resizeObserver.observe(this.panelArea);
    this.resizeObserver.observe(this.header);
    this.resizeObserver.observe(this.root);
    this.overlayObserver = new ResizeObserver((entries) => {
      const pids = new Set(
        entries.map((e) =>
          e.target === this.footerEnd || (e.target as Element).assignedSlot?.parentElement === this.footerEnd
            ? (this.endPanel ?? undefined)
            : (e.target.closest('.panel') as HTMLElement | null)?.dataset.id,
        ),
      );
      if (pids.has(undefined) && this.tables.size > 0) this.placeTables();
      for (const pid of pids) {
        const dom = pid === undefined ? undefined : this.panelDom.get(pid);
        if (dom !== undefined) this.measureOverlay(pid!, dom);
      }
      this.fitLegendRooms();
      this.fitHints();
      this.invalidate();
    });
    for (const dom of this.panelDom.values()) this.observeOverlay(dom);
    for (const { legend } of this.sceneLegends) this.overlayObserver.observe(legend);
    if (this.strip !== null) this.overlayObserver.observe(this.strip);
    this.overlayObserver.observe(this.footerEnd);
    for (const e of this.endSlotted) this.overlayObserver.observe(e);
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (typeof IntersectionObserver !== 'undefined') {
      this.intersecting = false;
      this.viewObserver = new IntersectionObserver(
        (entries) => {
          this.intersecting = entries[entries.length - 1]!.isIntersecting;
          this.syncShown();
        },
        { threshold: 0 },
      );
      this.viewObserver.observe(this);
    }
    this.lastPanels = null;
    this.lastLayout = null;
    for (const pid of [...this.panelDom.keys()]) this.removePanelDom(pid);
    this.onChange('state');
    for (const p of this.pickers) p.collapseIfCut();
    if (this.store.playing) this.showPlaying();
    this.syncShown();
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.rateTimer !== 0) {
      window.clearTimeout(this.rateTimer);
      this.rateTimer = 0;
      this.showRate(null);
    }
    this.shown = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.viewObserver?.disconnect();
    this.viewObserver = null;
    this.flushSave();
    this.closeMenu(false);
    window.removeEventListener('pagehide', this.onPageHide);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.overlayObserver?.disconnect();
    this.overlayObserver = null;
    this.dropRenderer();
    this.canvas?.remove();
    this.canvas = null;
    this.paintCanvas?.remove();
    this.paintCanvas = null;
    for (const { legend } of this.sceneLegends) legend.remove();
    this.sceneLegends = [];
  }

  private connect(): boolean {
    const renderer = this.renderer!;
    try {
      renderer.connect();
    } catch (e) {
      this.dropRenderer();
      this.fail(`WebGL is not available: ${(e as Error).message}`);
      return false;
    }
    this.canvas = renderer.canvas;
    if (this.twin === null) viewerContexts.use(renderer, this.shown);
    return true;
  }

  private dropRenderer(): void {
    if (this.renderer === null) return;
    viewerContexts.drop(this.renderer);
    this.renderer.dispose();
    this.renderer = null;
  }

  private hostProperty(name: string): string {
    if (typeof getComputedStyle === 'undefined') return '';
    const value = getComputedStyle(this).getPropertyValue(name).trim();
    if (!value.includes('light-dark(') || this.shadowRoot === null) return value;
    const bySchemeOfPage = document.createElement('span');
    bySchemeOfPage.style.color = value;
    this.shadowRoot.append(bySchemeOfPage);
    const resolved = getComputedStyle(bySchemeOfPage).color;
    bySchemeOfPage.remove();
    return resolved;
  }

  private applyTheme(): void {
    if (this.scene === null) return;
    const name = this.pageTheme === null ? this.getAttribute('theme') : this.pageTheme.name();
    this.theme = hostTheme(sceneTheme(this.scene), name, (property) => this.hostProperty(property));
    if (this.twin === null) this.pageTheme?.paint(this.theme.background);
    for (const [k, v] of Object.entries(controlsTokens(this.theme))) this.style.setProperty(k, v);
    this.root.style.colorScheme = isDark(this.theme.background) ? 'dark' : 'light';
    this.renderer?.setTheme(this.theme);
    for (const dom of this.panelDom.values()) dom.barsFor = null;
    for (const { legend } of this.sceneLegends) legend.repaint();
    for (const dom of this.panelDom.values()) this.panelLegends.get(dom.preadout)?.repaint();
    if (this.store !== null && this.panelDom.size > 0) this.syncWidgets();
    this.invalidate();
  }

  private recall(): State {
    const scene = this.scene!;
    if (this.kiosk) return structuredClone(scene.initial);
    try {
      const text = localStorage.getItem(storageKey(this.sceneText));
      return text === null ? structuredClone(scene.initial) : repair(scene, JSON.parse(text));
    } catch {
      return structuredClone(scene.initial);
    }
  }

  private save(): void {
    if (this.kiosk || this.twin !== null || this.memory !== null) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.flushSave(), 300);
  }

  private flushSave(): void {
    if (this.saveTimer === 0 || this.store === null) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    try {
      localStorage.setItem(storageKey(this.sceneText), JSON.stringify(this.store.state));
      const panel = this.pencilPanel;
      if (panel === null) return;
      const boards: Record<string, { panel: string; axes: [number, number]; mode: BoardMode; sketches: { closed: boolean; points: number[] }[] }> = {};
      for (const [pid, sketches] of Object.entries(this.board.sketches)) {
        const shown = this.shownPanel(pid)!;
        if (shown.declared !== panel || shown.axes === null) continue;
        const mode = this.board.mode(pid) === 'pull' ? 'off' : this.board.mode(pid);
        if (sketches.length === 0 && mode === 'off') continue;
        boards[pid] = { panel, axes: shown.axes, mode, sketches: sketches.map((s) => ({ closed: s.closed, points: Array.from(s.controlPoints) })) };
      }
      const key = storageKey(this.sceneText, 'boards');
      if (Object.keys(boards).length > 0) localStorage.setItem(key, JSON.stringify(boards));
      else localStorage.removeItem(key);
    } catch {}
  }

  private syncPencils(): void {
    this.syncStrip();
  }

  private pressPencil(pid: string): void {
    this.setBoardMode(pid, this.board.mode(pid) === 'sketch' ? 'show' : 'sketch');
    this.board.tell(pid);
  }

  private keyPencil(): string | null {
    if (this.kiosk) return null;
    const pressable = Object.keys(this.store!.state.panels).filter((pid) => this.pencilOf(pid));
    return this.hovered !== null && pressable.includes(this.hovered) ? this.hovered : (pressable[0] ?? null);
  }

  private recallBoards(): void {
    if (this.kiosk) return;
    let stored: unknown;
    try {
      stored = JSON.parse(localStorage.getItem(storageKey(this.sceneText, 'boards')) ?? 'null');
    } catch {
      return;
    }
    if (typeof stored !== 'object' || stored === null) return;
    this.board.keep();
    const kept = this.board.sketches;
    this.board.batch(() => {
      for (const [pid, b] of Object.entries(stored)) {
        try {
          const shown = this.shownPanel(pid);
          if (shown?.axes == null || shown.declared !== this.pencilPanel || b.panel !== shown.declared) continue;
          if (b.axes?.[0] !== shown.axes[0] || b.axes[1] !== shown.axes[1]) continue;
          if (this.board.mode(pid) !== 'off' || kept[pid]!.length > 0) continue;
          const mode = b.mode === 'sketch' || b.mode === 'show' ? b.mode : b.pencil === true ? 'sketch' : 'off';
          if (mode !== 'off') {
            this.board.setMode(pid, mode);
            this.board.tell(pid);
          }
          for (const s of b.sketches) this.board.add(pid, s.points, { closed: s.closed === true, controlPoints: true });
        } catch {}
      }
    });
    this.syncPencils();
  }

  /**
   * Returns to the initial state, clears every board, and discards the stored state and boards, without the event `tycho-input`. The board
   * of every panel with a pencil is returned from the modes `sketch` and `show` to `off`, with the event `tycho-board`.
   */
  reset(): void {
    if (this.scene === null || this.store === null) return;
    const scene = this.scene;
    const store = this.store;
    try {
      if (this.memory === null) {
        localStorage.removeItem(storageKey(this.sceneText));
        if (this.boardPanel !== null) localStorage.removeItem(storageKey(this.sceneText, 'boards'));
      }
    } catch {}
    this.closeMenu(false);
    this.board.batch(() => {
      for (const pid of Object.keys(this.board.sketches)) {
        this.board.clear(pid);
        this.board.forget(pid);
        if (this.shownPanel(pid)!.declared !== this.pencilPanel || (this.board.mode(pid) !== 'sketch' && this.board.mode(pid) !== 'show')) continue;
        this.setBoardMode(pid, 'off');
        this.board.tell(pid);
      }
      store.set(structuredClone(scene.initial));
    });
    for (const pid of this.panelDom.keys()) this.renderer?.refit(pid);
  }

  /**
   * The current state (rule `state`), or null before a scene loads. It contains the shown panels, their layout and cameras, the input values,
   * and the clock channel. The event `tycho-panels` is fired when other panels of the scene are shown.
   *
   * The state is kept in local storage under a hash of scene.tys, hence two pages of one scene on one site share it. A stored state is
   * repaired against the scene before use.
   */
  get state(): State | null {
    return this.store?.state ?? null;
  }

  /**
   * Places the Table `table` in the panel `panel`, a key of `state.panels`, or in the first panel of the layout when `panel` is left out.
   * The Table is kept in this panel when the scene is loaded again, and it is shown at first. Its attribute `dock` is set to `right`
   * unless the page set it, e.g. to `bottom` for the wide table of the catalog. A Table docked to the bottom keeps to the right of a legend at the
   * bottom left of the panel while at least 320 px are left beside the legend, and scrolls the columns that do not fit. With `null`, the Table of
   * the panel is taken out.
   */
  setTable(table: TychoTableElement | null, panel?: string): void {
    const key = panel ?? '';
    const was = this.tables.get(key);
    if (was !== undefined && was.table !== table) was.table.remove();
    if (table === null) {
      if (this.tables.delete(key)) this.buildStrip();
      return;
    }
    if (!table.hasAttribute('dock')) table.setAttribute('dock', 'right');
    this.tables.set(key, { table, shown: was?.shown ?? true });
    this.placeTables();
    if (was === undefined) this.buildStrip();
  }

  /**
   * Shows or hides the Table of the panel `panel`, or of the first panel when `panel` is left out, e.g. from the Table button of the tool
   * strip. The event `tycho-table` is fired when the Table is shown or hidden, with the detail `{ panel, shown }`, where `panel` is the key
   * of `state.panels`.
   */
  showTable(shown: boolean, panel?: string): void {
    const entry = this.tableOf(panel);
    if (entry === undefined || entry.shown === shown) return;
    entry.shown = shown;
    entry.table.hidden = !shown;
    this.placeTables();
    this.syncStrip();
    const pid = panel ?? this.firstPanel() ?? '';
    this.dispatchEvent(new CustomEvent('tycho-table', { detail: { panel: pid, shown }, bubbles: true, composed: true }));
  }

  /** Whether the Table of the panel `panel`, or of the first panel when `panel` is left out, is shown, or `null` when the panel does not have a Table. */
  tableShown(panel?: string): boolean | null {
    return this.tableOf(panel)?.shown ?? null;
  }

  private tableOf(panel?: string): { table: TychoTableElement; shown: boolean } | undefined {
    return this.tables.get(panel ?? '') ?? (panel !== undefined && panel === this.firstPanel() ? this.tables.get('') : undefined);
  }

  /**
   * Sets an input as a control of the viewer does, without the event `tycho-input`. `panel`, a key of `state.panels`, is needed for an
   * input of scope `per_panel`. A `parameter` input shows the member with the nearest value.
   *
   * @throws A TychoError, with the state unchanged, without a scene (rule `scene`), for an unknown input or a value that does not fit it
   * (rule `input`), and for a `panel` that is not shown (rule `input-scope`).
   */
  setInput(id: string, value: InputValue, panel?: string): void {
    const scene = this.scene;
    const store = this.store;
    if (scene === null || store === null) fail('scene', 'setInput sets an input of the scene shown, and the viewer does not show one');
    const v = inputDef(scene, id);
    if (v === undefined) fail('input', `input ${JSON.stringify(id)} is not declared`);
    if (!fits(v, value)) fail('input', `${v.kind} ${id} cannot have the value ${JSON.stringify(value)}`);
    if (v.scope === 'per_panel' && (panel === undefined || !Object.hasOwn(store.state.panels, panel)))
      fail(
        'input-scope',
        `input ${id} is kept per panel, and ${panel === undefined ? 'a panel is not given' : `${JSON.stringify(panel)} is not a shown panel`}`,
      );
    store.update((s) => withInput(scene, s, id, value, panel));
  }

  private byControl(run: () => void): void {
    const before = this.store!.state;
    run();
    for (const detail of inputChanges(this.scene!, before, this.store!.state))
      this.dispatchEvent(new CustomEvent('tycho-input', { detail, bubbles: true, composed: true }));
  }

  private shownPanel(pid: string): { declared: string; axes: [number, number] | null } | null {
    const panels = this.store?.state.panels;
    if (panels === undefined || !Object.hasOwn(panels, pid)) return null;
    const shown = panels[pid]!;
    const declared = this.scene?.panels[shown.panel];
    if (declared !== undefined && isParameterPanel(declared)) return { declared: shown.panel, axes: null };
    const camera = declared === undefined ? 'xy' : shownCamera(declared, shown);
    return { declared: shown.panel, axes: camera === '3d' ? null : planeAxes({ plane: camera }) };
  }

  /**
   * Sets the {@link BoardMode} of a board, i.e. a shown panel with a 2d camera, and those of its {@link BoardOptions} that are given.
   * `panel` is a key of `state.panels`, here and in the other board methods.
   *
   * A board is kept across `load` when the new scene shows a panel under the same key, from the same declared panel, in the same plane. Any
   * other board is dropped, also when its panel is closed or switched to another declared panel or camera. Its stroke or pull under way is
   * then cancelled, and its sketches are cleared, in the plane of the dropped board. Its options and its sketch history are dropped with it.
   *
   * Boards are not displayed under `kiosk` or in a video.
   *
   * @throws A RangeError for a panel that is not shown, for a 3d camera, for an unknown mode, and for an option that is not true or false.
   */
  setBoardMode(panel: string, mode: BoardMode, options: BoardOptions = {}): void {
    this.board.setMode(panel, mode, options);
    this.syncPencils();
    this.save();
  }

  /** The sketches of every board, under the key of its panel, as a copy. */
  get sketches(): Record<string, Sketch[]> {
    return this.board.sketches;
  }

  /**
   * Fits a sketch to `points`, flat x, y, and z in the display frame, as if they were the samples of a stroke, and returns it with the
   * event `tycho-sketch`.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, for fewer than two finite points, or four with `controlPoints:
   * true`, for a `pixelsPerUnit` that is not positive, and for points too far apart in px to fit. An Error is thrown, without
   * `pixelsPerUnit` and `controlPoints`, for a panel not yet displayed.
   */
  addSketch(panel: string, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    return this.board.add(panel, points, options);
  }

  /**
   * Fits the sketch `id` to `points` as `addSketch` does, and returns it with the event `tycho-sketch` of change `edit`. The sketch keeps its
   * id and its place among the sketches of the panel, and the active sketch stays the same. A drag of a control point under way on the panel
   * is cancelled first.
   *
   * @throws A RangeError for an unknown id, and whatever `addSketch` throws.
   */
  setSketch(panel: string, id: number, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    return this.board.set(panel, id, points, options);
  }

  /**
   * Samples the sketch `id` along its curve, and returns x, y, and z of the samples in the display frame. `perSpan` samples are taken on each
   * span of the spline, i.e. between two knots, and 16 by default. An open sketch of n control points gives (n - 3) * perSpan + 1 samples,
   * from its first end to its last. A closed sketch gives n * perSpan samples once around, without its first sample again.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, for an unknown id, and for a `perSpan` that is not a positive
   * whole number.
   */
  sampleSketch(panel: string, id: number, perSpan?: number): Float64Array {
    return this.board.sampleOf(panel, id, perSpan);
  }

  /**
   * Closes the open sketch `id` with a closed spline at the current scale of the panel, and returns it with the event `tycho-sketch`. A
   * closed sketch is returned as it is, without an event.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, and for an unknown id. An Error is thrown for a panel not yet
   * displayed.
   */
  closeSketch(panel: string, id: number): Sketch {
    return this.board.close(panel, id);
  }

  /**
   * Goes back to the state of the {@link SketchHistory} before the present one, with the change `undo`. A stroke or a drag under way is
   * cancelled first. Nothing is done on a board without such a state. In a page with a {@link PageHistory}, the newest sketch action of the page
   * is undone instead, on whichever board it was made, or the newest action of any kind when an object was opened after it.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  undoSketch(panel: string): void {
    this.stepSketch(panel, 'undo');
  }

  /**
   * Returns to the state of the {@link SketchHistory} that the last `undoSketch` left, with the change `redo`. Nothing is done on a board
   * without such a state. A stroke or a drag under way is cancelled first. In a page with a {@link PageHistory}, the sketch action undone last is
   * redone instead, on whichever board it was made, or the action of any kind undone last when an object was opened before it.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  redoSketch(panel: string): void {
    this.stepSketch(panel, 'redo');
  }

  /**
   * The {@link SketchHistory} of a board.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  sketchHistory(panel: string): SketchHistory {
    return this.board.history(panel);
  }

  /**
   * Keeps the present sketches of a board as a new state of its {@link SketchHistory}, and returns the name of this state. A page calls it
   * after its own changes, e.g. after `addSketch`, so that `undoSketch` goes back to the sketches before them.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  markSketchHistory(panel: string): number {
    const at = this.board.mark(panel);
    this.syncStrip();
    return at;
  }

  /**
   * Starts the {@link SketchHistory} of a board at its present sketches, and drops every state before and after them. A page calls it once
   * after it has added its first sketches, e.g. those of an example or of the last visit, so that `undoSketch` goes back to these sketches
   * and not to an empty board.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  startSketchHistory(panel: string): void {
    this.board.forget(panel);
    this.syncStrip();
    this.pageUndo()?.dispatchEvent(new Event('change'));
  }

  /**
   * Removes every sketch of a panel with the change `clear`.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  clearSketches(panel: string): void {
    this.board.clear(panel);
  }

  /**
   * Moves the origin of the pull under way to `point`, x, y, and z in the display frame, e.g. to a marker near the press. A listener of the
   * `start` event can call it.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, and for a point that is not three finite numbers.
   */
  setPullOrigin(panel: string, point: ArrayLike<number>): void {
    this.board.setPullOrigin(panel, point);
  }

  /**
   * The {@link PanelView} of a panel, or null for a 3d camera and for a panel not yet displayed, e.g. right after `load`.
   *
   * @throws A RangeError for a panel that is not shown.
   */
  panelView(panel: string): PanelView | null {
    const plane = this.board.view(panel) ?? this.plotPlane(panel);
    return plane === null ? null : this.viewOf(plane);
  }

  /**
   * The trajectory of one of the sets `sets` that is drawn nearest to the point at `clientX` and `clientY`, e.g. of a click, in the panel under
   * the point, as `{ set, member }`, where `member` counts the trajectories of the set from 0. Only trajectories of a layer that is shown are
   * found. The distance is measured on the screen from the point to the drawn segments, or to the head for a layer without lines, and a
   * trajectory farther than `reach` CSS pixels is not found. A head behind the sphere of a body is not found either. The reach is 16 by
   * default, and 24 when the main pointer is coarse, e.g. a finger. It is null when no trajectory is found, and outside the panels.
   */
  trajectoryAt(clientX: number, clientY: number, sets: readonly string[], reach?: number): { set: string; member: number } | null {
    const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    const at = this.renderer === null ? null : this.inPanelArea(clientX, clientY, reach ?? (coarse ? COARSE_REACH : FINE_REACH));
    return at === null || this.renderer === null ? null : this.renderer.trajectoryAt(at.x, at.y, new Set(sets), at.reach);
  }

  private inPanelArea(clientX: number, clientY: number, reach: number): { x: number; y: number; reach: number } | null {
    const area = this.panelArea.getBoundingClientRect();
    if (!(area.width > 0)) return null;
    const k = this.panelArea.offsetWidth / area.width;
    return { x: (clientX - area.left) * k, y: (clientY - area.top) * k, reach: reach * k };
  }

  private nameDots(pid: string, body: HTMLElement): () => boolean {
    let hits = [false, false];
    const free = () => this.board.mode(pid) === 'off' || this.board.mode(pid) === 'show';
    let press: { x: number; y: number; time: number; how: keyof typeof TAP_SLOP } | null = null;
    body.addEventListener('pointerdown', (ev) => {
      const how = ev.pointerType === 'mouse' ? 'mouse' : 'coarse';
      press = ev.isPrimary && ev.button === 0 ? { x: ev.clientX, y: ev.clientY, time: ev.timeStamp, how } : null;
    });
    body.addEventListener('pointermove', (ev) => {
      if (press !== null && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > TAP_SLOP[press.how]) press = null;
      if (ev.pointerType !== 'mouse' || (press !== null && ev.buttons !== 0)) return;
      this.pointer = { pid, at: ev.buttons === 0 && free() ? { x: ev.clientX, y: ev.clientY } : null };
      this.schedule();
    });
    body.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType !== 'mouse') return;
      this.pointer = { pid, at: null };
      this.schedule();
    });
    body.addEventListener('click', (ev) => {
      const from = press;
      press = null;
      hits = [hits[1]!, false];
      if (from === null || ev.target !== body || !free() || (from.how === 'coarse' && ev.timeStamp - from.time >= HOLD_MS)) return;
      const at = this.inPanelArea(ev.clientX, ev.clientY, from.how === 'mouse' ? FINE_REACH : COARSE_REACH);
      if (at === null) return;
      hits[1] = this.renderer?.tapDot(pid, at.x, at.y, at.reach) === true;
      this.invalidate();
    });
    return () => hits.includes(true);
  }

  private pointDots(): void {
    const pointer = this.pointer;
    this.pointer = null;
    if (pointer === null) return;
    const at = pointer.at === null ? null : this.inPanelArea(pointer.at.x, pointer.at.y, FINE_REACH);
    for (const pid of this.panelDom.keys()) if (this.renderer?.pointDot?.(pid, pid === pointer.pid ? at : null) === true) this.dirty = true;
  }

  /**
   * Shows the box from `x0` to `x1` and from `y0` to `y1` of the display plane on a panel with a 2d camera, whole and centered, as a drag of
   * the camera would. The box fills the panel along one axis, and the other axis shows more, unless the camera has `aspect: 'free'`. A
   * parameter panel shows these values of its two axes, cut at the ends of the axes. The view stays until the camera is moved or reset, also
   * when the panel is resized.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, and for a box that is not four finite numbers with `x0 < x1` and
   * `y0 < y1`. An Error is thrown for a panel not yet displayed.
   */
  setPanelView(panel: string, box: Pick<PanelView, 'x0' | 'x1' | 'y0' | 'y1'>): void {
    const plot = this.panelDom.get(panel)?.plot ?? null;
    if (plot === null) this.twoD(panel);
    const { x0, x1, y0, y1 } = box ?? {};
    const finite = [x0, x1, y0, y1].every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!finite || !(x0! < x1!) || !(y0! < y1!)) throw new RangeError('the box of a panel view is four finite numbers with x0 < x1 and y0 < y1');
    if (plot !== null ? !plot.showPart({ x0: x0!, x1: x1!, y0: y0!, y1: y1! }) : this.renderer === null || !this.renderer.setView(panel, x0!, x1!, y0!, y1!))
      throw new Error(`the panel "${panel}" is not displayed yet`);
  }

  /**
   * Paints `overlay` over a panel with a 2d camera each time the viewer is painted, in place of the overlay set before, or nothing with null. A
   * page calls it again with the same overlay to paint it again, e.g. after its data changed. The overlay is kept until it is set again, and
   * it is painted while the panel is shown with a 2d camera, but not in a video or an exported image. An error thrown by the overlay is
   * reported to the page as an uncaught error, and the viewer goes on painting.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, and for an overlay that is not an object or null, or whose `under`
   * or `over` is given and is not a function.
   */
  setOverlay(panel: string, overlay: Overlay | null): void {
    this.twoD(panel);
    const painter = (key: 'under' | 'over'): boolean => overlay![key] === undefined || typeof overlay![key] === 'function';
    if (overlay !== null && (typeof overlay !== 'object' || !painter('under') || !painter('over')))
      throw new RangeError('an overlay is an object with the functions under and over, or null');
    if (overlay === null) this.overlays.delete(panel);
    else this.overlays.set(panel, overlay);
    this.invalidate();
  }

  /**
   * Shows the legend `<tycho-legend>` with `entries` at the bottom left of the shown panel `panel`, in place of the legend set before, or removes it with
   * null or an empty list. The legend is kept while the panel is shown, and it is displayed in a video and an exported image without its hidden entries. When an
   * entry is pressed, the event `tycho-legend-toggle` is sent from the viewer with the detail `{ panel, id, hidden }`, and the page shows or hides what the
   * entry stands for. A page that hides a part without a press calls this method again with the entry `hidden`. On a phone, the legend starts collapsed
   * under its title, and it stays as the user left it when this method is called again.
   *
   * @throws A RangeError for a panel that is not shown, and for entries that are not a list of objects with a string `id` and `label`.
   */
  setLegend(panel: string, entries: readonly LegendEntry[] | null): void {
    if (this.store === null || !Object.hasOwn(this.store.state.panels, panel)) throw new RangeError(`the panel ${JSON.stringify(panel)} is not shown`);
    if (entries !== null && (!Array.isArray(entries) || !entries.every((e) => typeof e?.id === 'string' && typeof e.label === 'string')))
      throw new RangeError('the entries of a legend are a list of objects with a string id and label');
    if (entries === null || entries.length === 0) this.legends.delete(panel);
    else this.legends.set(panel, { entries: entries.map((e) => ({ ...e })), collapsed: this.legends.get(panel)?.collapsed ?? onPhone() });
    this.placeLegend(panel);
  }

  /**
   * Shows the entries of the page under the heading `group`, e.g. "Objects", below the entries of the first legend of the scene, or removes them for null or
   * an empty list. The legend is widened to the entries, up to the width of the panel, at which a label is cut with an ellipsis. Each entry is a hide/show
   * button, and a `removable` entry also has a remove button. When an entry is pressed, its `hidden` is flipped and
   * the event `tycho-legend-toggle` is sent from the viewer with the detail `{ panel: '', id, hidden }`, and the page shows or hides what the entry stands
   * for. When its remove button is pressed, the event `tycho-legend-remove` is sent from the viewer with the detail `{ panel: '', id }`, and the page
   * calls this method again without the entry. The groups are kept when `loadArrays` shows another scene.
   *
   * @throws A RangeError for entries that are not a list of objects with a string `id` and `label`.
   */
  setLegendGroup(group: string, entries: readonly LegendEntry[] | null): void {
    if (entries !== null && (!Array.isArray(entries) || !entries.every((e) => typeof e?.id === 'string' && typeof e.label === 'string')))
      throw new RangeError('the entries of a legend are a list of objects with a string id and label');
    if (entries === null || entries.length === 0) this.legendGroups.delete(group);
    else
      this.legendGroups.set(
        group,
        entries.map((e) => ({ ...e, group })),
      );
    if (this.scene !== null) this.fillSceneLegends((overlay) => overlay === this.sceneLegends[0]?.overlay);
  }

  private groupEntry(id: string): { group: string; entry: LegendEntry } | null {
    const cut = id.indexOf('\n');
    if (cut < 0) return null;
    const group = id.slice(0, cut);
    const entry = this.legendGroups.get(group)?.find((e) => e.id === id.slice(cut + 1));
    return entry === undefined ? null : { group, entry };
  }

  /**
   * Presses or releases Select of a board in the mode `'sketch'`, as the button Select does, also on a board without a pencil. While Select
   * is pressed, a press acts as a press with Shift pressed. A stroke or a drag under way on the board is cancelled first. Nothing is done on a
   * board in another mode, and Select is released when the board leaves the mode `'sketch'`.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, and for an `on` that is not true or false.
   */
  setSelecting(panel: string, on: boolean): void {
    this.twoD(panel);
    if (typeof on !== 'boolean') throw new RangeError('Select is pressed with true and released with false');
    this.board.setSelecting(panel, on);
    this.syncPencils();
  }

  /**
   * Whether Select of a board is pressed.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  selecting(panel: string): boolean {
    return this.board.selecting(panel);
  }

  /**
   * The {@link SketchSelection} of a board, or null while no control point is selected.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera.
   */
  sketchSelection(panel: string): SketchSelection | null {
    return this.board.selection(panel);
  }

  /**
   * Sets the {@link SketchSnap} of a board, or none with null, and applies it at once to each sketch of the board, with the event
   * `tycho-sketch` of change `edit` for each sketch that it moves. The snap is kept with the board until it is set again.
   *
   * @throws A RangeError for a panel that is not shown or has a 3d camera, for a snap that is not a function or null, and whatever the
   * snap throws, also when it returns control points of the wrong count or numbers that are not finite.
   */
  setSnap(panel: string, snap: SketchSnap | null): void {
    this.board.setSnap(panel, snap);
  }

  private twoD(panel: string): void {
    const shown = this.shownPanel(panel);
    if (shown === null) throw new RangeError(`the viewer does not show a panel "${panel}"`);
    if (shown.axes === null) throw new RangeError(`the panel "${panel}" has a 3d camera, and needs a 2d camera`);
  }

  private viewOf(plane: ShownPlane, [dx, dy] = this.areaOffset()): PanelView {
    const { x0, x1, y0, y1 } = plane.view;
    return { x0, x1, y0, y1, left: dx + plane.rect.x, top: dy + plane.rect.y, width: plane.rect.w, height: plane.rect.h };
  }

  private areaOffset(): [number, number] {
    const area = this.panelArea.getBoundingClientRect();
    const box = this.getBoundingClientRect();
    const k = box.width > 0 ? this.offsetWidth / box.width : 1;
    return [(area.left - box.left) * k, (area.top - box.top) * k];
  }

  private planes(): [string, PanelPlane][] {
    const renderer = this.renderer;
    if (renderer === null || this.store === null) return [];
    const out: [string, PanelPlane][] = [];
    for (const pid of Object.keys(this.store.state.panels)) {
      const plane = this.shownPanel(pid)?.axes != null ? renderer.plane(pid) : null;
      if (plane !== null) out.push([pid, plane]);
    }
    return out;
  }

  private plotPlane(pid: string): ShownPlane | null {
    const dom = this.panelDom.get(pid);
    return dom?.plot?.plane(parseFloat(dom.host.style.left), parseFloat(dom.host.style.top)) ?? null;
  }

  private plotPlanes(): [string, ShownPlane][] {
    return [...this.panelDom.keys()].flatMap((pid): [string, ShownPlane][] => {
      const plane = this.plotPlane(pid);
      return plane === null ? [] : [[pid, plane]];
    });
  }

  private tellViews(planes: [string, ShownPlane][]): void {
    const seen = new Set<string>();
    let offset: [number, number] | null = null;
    for (const [pid, plane] of planes) {
      seen.add(pid);
      const { x0, x1, y0, y1 } = plane.view;
      const { x, y, w, h } = plane.rect;
      const key = `${x0} ${x1} ${y0} ${y1} ${x} ${y} ${w} ${h}`;
      if (this.toldViews.get(pid) === key) continue;
      this.toldViews.set(pid, key);
      offset ??= this.areaOffset();
      const detail: ViewDetail = { panel: pid, view: this.viewOf(plane, offset) };
      this.dispatchEvent(new CustomEvent('tycho-view', { detail, bubbles: true, composed: true }));
    }
    for (const pid of this.toldViews.keys()) if (!seen.has(pid)) this.toldViews.delete(pid);
  }

  private onChange(change: 'state' | 'frame' | 'playing'): void {
    const store = this.store!;
    if (change === 'state') {
      const st = store.state;
      if (st.panels !== this.lastPanels) this.syncPanels();
      if (st.layout !== this.lastLayout || st.panels !== this.lastPanels) this.layoutDom();
      const before = this.shownPanels;
      this.shownPanels = String(Object.values(st.panels).map((p) => p!.panel));
      this.lastPanels = st.panels;
      this.lastLayout = st.layout;
      this.syncWidgets();
      this.save();
      if (before !== '' && this.shownPanels !== before) this.dispatchEvent(new CustomEvent('tycho-panels', { bubbles: true, composed: true }));
    } else if (change === 'playing') {
      if (this.playback !== null) this.playback.clock.playing = store.playing;
      this.meter.reset();
      const clock = this.scene!.clock;
      if (store.playing) {
        const ended = clock.end === 'stop' && this.heldProgress !== null && this.heldProgress >= 1 - 2e-9;
        this.anchor = { index: ended ? 0 : this.heldProgress === null ? store.frame : this.heldProgress * clock.frame_count, time: performance.now() };
        this.heldProgress = null;
      } else if (this.reached !== null) this.heldProgress = positionProgress(this.reached, clock.frame_count);
      this.reached = null;
      if (!store.playing) this.stopAt = null;
      if (this.playback !== null) this.showRate(null);
    }
    this.invalidate();
  }

  private invalidate(): void {
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.raf === 0 && this.renderer !== null && this.shown && this.twin === null) this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  private syncShown(): void {
    const shown = this.intersecting && !document.hidden;
    if (shown === this.shown) return;
    this.shown = shown;
    const renderer = this.renderer;
    if (shown) this.retook = false;
    if (renderer !== null && renderer.connected && this.twin === null) {
      if (shown && !renderer.live) renderer.release();
      else viewerContexts.use(renderer, shown);
    }
    if (!shown) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      return;
    }
    if (this.store?.playing) {
      this.meter.reset();
      if (!this.kiosk) this.anchor = { index: this.playPosition(), time: performance.now() };
    }
    this.invalidate();
  }

  private playPosition(): number {
    return this.reached ?? this.store!.frame;
  }

  private tick(now: number): void {
    this.raf = 0;
    this.board.flush();
    const store = this.store!;
    const clock = this.scene!.clock;
    const rate = this.rate();
    if (rate !== this.anchorRate) {
      if (store.playing)
        this.anchor = {
          index: loopPosition(this.anchor.index, now - this.anchor.time, 1000, clock.frame_count, this.anchorRate, loopSeconds(clock)),
          time: now,
        };
      this.anchorRate = rate;
    }
    const first = this.firstPanel();
    if (rate !== this.exportRate && (first === null || this.renderer?.flightOf(first) == null)) {
      this.exportRate = rate;
      this.refreshExport?.();
    }
    if (store.playing) {
      let x = loopPosition(this.anchor.index, now - this.anchor.time, 1000, clock.frame_count, rate, loopSeconds(clock));
      const stop = this.stopAt;
      const end = clock.end === 'stop' ? Math.floor(this.anchor.index / clock.frame_count) * clock.frame_count + clock.frame_count * (1 - 1e-9) : Infinity;
      const target = Math.min(stop?.x ?? Infinity, end);
      if (x >= target) {
        x = target;
        const reached = stop !== null && stop.x <= end && stop.index >= 0 ? stop.index : null;
        store.setFrame(positionIndex(x, clock.frame_count));
        this.reached = x;
        this.stopAt = null;
        this.pause();
        if (reached !== null) this.reachStep(reached);
      } else {
        store.setFrame(positionIndex(x, clock.frame_count));
        this.reached = x;
      }
      this.dirty = true;
    }
    this.pointDots();
    if (this.dirty) {
      this.dirty = false;
      if (this.draw()) {
        this.countDraw(now);
        if (!this.drawn) {
          this.drawn = true;
          this.dispatchEvent(new CustomEvent('tycho-drawn', { bubbles: true, composed: true }));
        }
      }
    }
    if (store.playing) this.schedule();
  }

  /**
   * Counts a frame at `now`, the time of a requestAnimationFrame callback, in the frame rate of the Playback group (see {@link
   * FrameReport}). A page that paints over the viewer calls it after each of its frames. A frame painted by both the page and the viewer is
   * counted once.
   */
  countDraw(now: number): void {
    if (now <= this.lastDraw) return;
    this.meter.note(now);
    this.lastDraw = now;
    this.showRate(this.meter.report(now, this.store?.playing === true));
    if (this.rateTimer === 0) this.rateTimer = window.setTimeout(this.expireRate, 1000);
  }

  private readonly expireRate = (): void => {
    const wait = this.lastDraw + 1000 - performance.now();
    this.rateTimer = wait > 0 ? window.setTimeout(this.expireRate, wait) : 0;
    if (wait <= 0) this.showRate(null);
  };

  private showRate(report: FrameReport | null): void {
    const text = fpsText(report);
    const t = this.playback;
    if (t !== null) {
      setText(t.fps, text);
    }
    if (text === this.rateText) return;
    this.rateText = text;
    this.dispatchEvent(new CustomEvent('tycho-fps', { detail: report, bubbles: true, composed: true }));
  }

  private measurePanelArea(): void {
    this.panelAreaSize = { w: this.panelArea.clientWidth, h: this.panelArea.clientHeight };
  }

  private draw(ratio = Math.min(window.devicePixelRatio || 1, 2)): boolean {
    const renderer = this.renderer;
    const store = this.store!;
    const scene = this.scene!;
    if (renderer === null) return false;
    const st = store.state;
    const { w, h } = this.panelAreaSize;
    if (w < 1 || h < 1) return false;
    const retake = renderer.connected && !renderer.live && this.twin === null && !this.retook && viewerContexts.room(renderer);
    if (retake) this.retook = true;
    if ((!renderer.connected || retake) && !this.connect()) return false;
    const q =
      store.playing && this.reached !== null
        ? positionProgress(this.reached, scene.clock.frame_count)
        : (this.heldProgress ?? store.frame / scene.clock.frame_count);
    const errors = renderer.renderAt(st, q, w, h, ratio);
    this.continueRoute();
    this.paint(q, w, h, ratio);
    if (this.animatedLayout) this.layoutDom(q);
    const status = this.getAttribute('status') ?? '';
    const said = this.panelDom.get(this.firstPanel() ?? '');
    for (const [pid, dom] of this.panelDom) {
      const off = renderer.offKeys?.(pid) ?? false;
      if (dom.follow.hidden === off) dom.follow.hidden = !off;
      dom.body.classList.toggle('ondot', renderer.onDot?.(pid) ?? false);
      if (dom.sun !== null) {
        const state = renderer.sun?.(pid) ?? 'disabled';
        if (dom.sun.disabled !== (state === 'disabled')) dom.sun.disabled = state === 'disabled';
        if (dom.sun.getAttribute('aria-pressed') !== String(state === 'on')) dom.sun.setAttribute('aria-pressed', String(state === 'on'));
      }
      for (const r of dom.readouts) fillReadout(r, this.pieces(pid, r.parts, q));
      if (dom.barsFor !== st) {
        if (dom.plot === null ? this.syncBars(pid, dom) : this.syncPlot(pid, dom)) this.measureOverlay(pid, dom);
        dom.barsFor = st;
      }
      if (dom.plot === null) for (const d of dom.barDom) if (d.seek !== null) this.trackBar(d, q);
      const wrong = errors.get(pid) ?? dom.plotError;
      const text = wrong === '' && dom === said ? status : wrong;
      if (dom.error.textContent !== text) {
        dom.error.textContent = text;
        dom.error.classList.toggle('said', wrong === '');
      }
      dom.plot?.draw(ratio);
    }
    if (this.twin === null) this.tellViews([...this.planes(), ...this.plotPlanes()]);
    const first = captionPanel(scene, st);
    for (const r of this.captions) fillReadout(r, this.pieces(first, r.parts, q));
    if (this.playback) {
      this.playback.clock.value = store.frame;
      const count = String(scene.clock.frame_count);
      setText(this.playback.frame, `${String(store.frame).padStart(count.length, '0')} / ${count}`);
    }
    const tSec = q * timelineSeconds(scene.clock);
    this.fadeSceneLegends();
    for (const w of this.sceneWidgets) showInRange(w, tSec);
    for (const dom of this.panelDom.values()) for (const w of dom.widgets) showInRange(w, tSec);
    for (const p of this.pickers) p.setTime(tSec);
    if (this.stepsCap !== null) {
      const steps = scene.steps ?? [];
      const cur = this.currentStep;
      const idx = steps.findIndex((st) => st.id === cur);
      if (this.stepsCap.select.value !== (cur ?? '')) this.stepsCap.select.value = cur ?? '';
      const first = idx <= 0 && tSec <= (steps[0]?.at ?? 0) + 1e-6;
      const last = idx >= steps.length - 1;
      if (this.stepsCap.prev.disabled !== first) this.stepsCap.prev.disabled = first;
      if (this.stepsCap.next.disabled !== last) this.stepsCap.next.disabled = last;
    }
    return true;
  }

  private get animatedLayout(): boolean {
    const keyed = (n: Layout): boolean => n.kind === 'split' && (n.keyframes !== undefined || keyed(n.a) || keyed(n.b));
    return this.store !== null && keyed(this.store.state.layout);
  }

  private paint(q: number, w: number, h: number, ratio: number): void {
    const c = this.paintCanvas;
    const renderer = this.renderer;
    if (c === null || renderer === null || this.scene === null || this.theme === null) return;
    const bw = Math.round(w * ratio);
    const bh = Math.round(h * ratio);
    if (c.width !== bw || c.height !== bh) {
      c.width = bw;
      c.height = bh;
    }
    const g = c.getContext('2d');
    if (g === null) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, bw, bh);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const overlaid = this.twin === null ? this.overlaid() : [];
    paintOverlays(g, overlaid, 'under');
    paintPanelArea(g, renderer, this.scene, this.store!.state, this.theme, q, w, h, (pid, parts) => {
      const r = this.pieces(pid, parts, q);
      return 'error' in r ? [] : r;
    });
    if (this.twin === null) this.board.paint(g, this.theme);
    paintOverlays(g, overlaid, 'over');
  }

  private overlaid(): Overlaid[] {
    if (this.overlays.size === 0) return [];
    const offset = this.areaOffset();
    return this.planes()
      .filter(([pid]) => this.overlays.has(pid))
      .map(([pid, plane]) => ({ overlay: this.overlays.get(pid)!, view: this.viewOf(plane, offset), offset }));
  }

  private pieces(pid: string, parts: Readout['parts'], q: number): string[] | { error: string } {
    try {
      const ctx = { scene: this.scene!, geometry: this.geometry!, state: this.store!.state, panel: pid, frameIndex: this.store!.frame, progress: q };
      return readoutPieces(ctx, parts);
    } catch (e) {
      if (e instanceof TychoError) return { error: e.message };
      throw e;
    }
  }

  private firstPanel(): string | null {
    const walk = (n: Layout): string => (n.kind === 'panel' ? n.id : walk(n.a));
    return this.store === null ? null : walk(this.store.state.layout);
  }

  private panelSpeed(id: string): number {
    const declared = this.scene!.panels[id];
    return declared === undefined || isParameterPanel(declared) ? 1 : (declared.speed ?? 1);
  }

  private rate(): number {
    const first = this.firstPanel();
    if (first === null) return this.speed;
    const to = this.panelSpeed(this.store!.state.panels[first]!.panel);
    const flight = this.renderer?.flightOf(first) ?? null;
    return this.speed * (flight === null ? to : this.panelSpeed(flight.from) ** (1 - flight.s) * to ** flight.s);
  }

  /**
   * Shows the view or the inner view `panel` of a views control of the scene, as a press of its button does, with the flight of the camera.
   *
   * @throws A RangeError for a panel that is not a view of a views control of the scene.
   */
  showView(panel: string): void {
    const control = (this.scene?.controls ?? []).find((c): c is ViewsControl => c.kind === 'views' && everyView(c).some((v) => v.panel === panel));
    if (control === undefined) throw new RangeError(`the panel ${JSON.stringify(panel)} is not a view of a views control`);
    this.goToView(control, panel);
  }

  private goToView(control: ViewsControl, panel: string): void {
    const first = this.firstPanel();
    const renderer = this.renderer;
    if (first === null) return;
    if (renderer?.flightOf(first) != null) {
      this.route = { control, panel };
      return;
    }
    this.route = null;
    const shown = this.store!.state.panels[first]!.panel;
    if (shown === panel) return;
    const flies = renderer?.transitions === true;
    const to = flies ? viewStop(control, shown, panel) : panel;
    if (to !== panel) this.route = { control, panel };
    const body = flightBody(control, shown, to);
    if (flies && body !== undefined) renderer!.fly(first, body);
    const values = this.swapViewValues(control, shown, to);
    this.byControl(() =>
      this.store!.update((s) =>
        values.reduce((acc, [id, x]) => withInput(this.scene!, acc, id, x), withDrop(this.scene!, s, first, 'centre', { kind: 'declared', panel: to })),
      ),
    );
  }

  private swapViewValues(control: ViewsControl, from: string, to: string): [string, boolean][] {
    const views = everyView(control);
    if (!views.some((v) => v.off !== undefined)) return [];
    const toggles = [...new Set(views.flatMap((v) => (v.toggle === undefined ? [] : [v.toggle])))];
    let kept = this.viewValues.get(control);
    if (kept === undefined) this.viewValues.set(control, (kept = new Map()));
    kept.set(from, Object.fromEntries(toggles.map((id) => [id, this.toggleValue(id)])));
    const off = views.find((v) => v.panel === to)?.off ?? [];
    const values = kept.get(to) ?? Object.fromEntries(toggles.map((id) => [id, !off.includes(id) && inputDef(this.scene!, id)?.default === true]));
    return Object.entries(values);
  }

  private reads(panel: string): Set<string> {
    const declared = this.scene!.panels[panel];
    if (declared === undefined) return new Set();
    let found = this.panelReads.get(declared);
    if (found === undefined) this.panelReads.set(declared, (found = inputsNamed(declared, new Set())));
    return found;
  }

  private flippable(toggle: string): boolean {
    const first = this.firstPanel();
    return first !== null && this.reads(this.store!.state.panels[first]!.panel).has(toggle);
  }

  private flying(): boolean {
    const first = this.firstPanel();
    return first !== null && (this.route !== null || this.renderer?.flightOf(first) != null);
  }

  private continueRoute(): void {
    const route = this.route;
    const first = this.firstPanel();
    if (first !== null && this.renderer?.flightOf(first) != null) return;
    if (route === null || first === null) return;
    this.route = null;
    queueMicrotask(() => this.goToView(route.control, route.panel));
  }

  private startClock(): void {
    if (this.keepReplay) this.seek(timelineSeconds(this.scene!.clock));
    else if ((this.kiosk || this.hasAttribute('autoplay')) && !reducedMotion()) this.play();
  }

  private hasPlayback(): boolean {
    return (this.scene?.controls ?? []).some((c) => c.kind === 'playback');
  }

  /** Whether the clock is set to run. It stays true while the clock waits for the element to be shown. */
  get playing(): boolean {
    return this.store?.playing ?? false;
  }

  /** Starts the clock, at once or when the element is next shown. It does not do anything before a scene loads. */
  play(): void {
    this.store?.setPlaying(true);
  }

  /** Stops the clock. It does not do anything before a scene loads. */
  pause(): void {
    this.store?.setPlaying(false);
  }

  private pressPlay(): void {
    const store = this.store!;
    store.setPlaying(!store.playing);
    this.dispatchEvent(new CustomEvent<PlayDetail>('tycho-play', { detail: { playing: store.playing }, bubbles: true, composed: true }));
  }

  private step(by: number): void {
    const store = this.store;
    if (store === null) return;
    this.pause();
    this.heldProgress = null;
    store.setFrame(store.frame + by);
  }

  /** The steps of the scene (rule `steps`), i.e. its named times for a presentation, in order of time. */
  get steps(): { id: string; at: number; label?: string }[] {
    return [...(this.scene?.steps ?? [])];
  }

  /** The time of the timeline shown, in seconds, or 0 before a scene loads. */
  get time(): number {
    if (this.scene === null || this.store === null) return 0;
    const frameCount = this.scene.clock.frame_count;
    const q = this.store.playing && this.reached !== null ? positionProgress(this.reached, frameCount) : (this.heldProgress ?? this.store.frame / frameCount);
    return q * timelineSeconds(this.scene.clock);
  }

  /** The id of the last step at or before the time shown, or null when there is none. */
  get currentStep(): string | null {
    const t = this.time + 1e-9;
    let id: string | null = null;
    for (const st of this.steps) if (st.at <= t) id = st.id;
    return id;
  }

  private stepIndex(step: string | number): number {
    const all = this.steps;
    const i = typeof step === 'number' ? step : all.findIndex((st) => st.id === step);
    if (!Number.isInteger(i) || i < 0 || i >= all.length) throw new Error(`the scene does not have a step ${JSON.stringify(step)}`);
    return i;
  }

  /** Shows time `t` of the timeline (rule `timeline`), in seconds, paused. A time at the end of the loop shows its last picture. */
  seek(t: number): void {
    const scene = this.scene;
    const store = this.store;
    if (scene === null || store === null || !Number.isFinite(t)) return;
    const L = timelineSeconds(scene.clock);
    const q = Math.min(Math.max(t / L, 0), 1 - 1e-9);
    this.stopAt = null;
    this.pause();
    this.reached = null;
    store.setFrame(Math.min(scene.clock.frame_count - 1, Math.floor(q * scene.clock.frame_count)));
    this.heldProgress = q;
    this.invalidate();
  }

  /**
   * Shows a step, given by its id or index, paused.
   *
   * @throws An Error for a step that the scene does not have.
   */
  goto(step: string | number): void {
    this.seek(this.steps[this.stepIndex(step)]!.at);
  }

  /** Plays from the time shown, and pauses at the time of a step, given by its id or index. A step behind the time shown is reached on the next loop. */
  playTo(step: string | number): void {
    const scene = this.scene;
    const store = this.store;
    if (scene === null || store === null) return;
    const index = this.stepIndex(step);
    const L = timelineSeconds(scene.clock);
    const frameCount = scene.clock.frame_count;
    const now = this.time;
    const at = this.steps[index]!.at;
    if (Math.abs(at - now) < 1e-9) {
      this.reachStep(index);
      return;
    }
    const target = (at > now ? 0 : 1) * frameCount + Math.min((at / L) * frameCount, frameCount * (1 - 1e-9));
    if (store.playing) this.anchor = { index: positionProgress(this.playPosition(), frameCount) * frameCount, time: performance.now() };
    else this.heldProgress ??= store.frame / frameCount;
    store.setPlaying(true);
    this.stopAt = { x: target, index };
  }

  /**
   * Plays to the next step, and returns its id, or null when the time shown is at or past the last step. While the clock plays, the next
   * step is shown at once, paused, and the event `tycho-step` is fired.
   *
   * The event `tycho-step-choose` with the `id` of a step is fired when a person presses `Next step` or `Previous step` or picks a step in the
   * list, already at the press, whereas `tycho-step` is fired on arrival. It is not fired by playback or by a call of a method.
   */
  next(): string | null {
    const t = this.time + 1e-6;
    const i = this.steps.findIndex((st) => st.at > t);
    if (i < 0) return null;
    if (this.store?.playing === true) {
      this.goto(i);
      this.reachStep(i);
    } else this.playTo(i);
    return this.steps[i]!.id;
  }

  /** Shows the step before the time shown, paused, and returns its id, or null when there is none. */
  previous(): string | null {
    const t = this.time - 1e-6;
    let i = -1;
    this.steps.forEach((st, k) => {
      if (st.at < t) i = k;
    });
    if (i < 0) return null;
    this.goto(i);
    return this.steps[i]!.id;
  }

  private reachStep(index: number): void {
    const st = this.steps[index];
    if (st === undefined) return;
    this.dispatchEvent(new CustomEvent('tycho-step', { detail: { id: st.id, index, at: st.at }, bubbles: true, composed: true }));
  }

  private runAction(from: number | string, to: number | string): void {
    if (this.scene === null || this.store === null) return;
    if (typeof from === 'string') this.goto(from);
    else this.seek(from);
    if (typeof to === 'string') {
      if (this.scene.clock.end === 'stop' && this.steps[this.stepIndex(to)]!.at < this.time - 1e-9) this.goto(to);
      else this.playTo(to);
      return;
    }
    const L = timelineSeconds(this.scene.clock);
    const frameCount = this.scene.clock.frame_count;
    const now = this.time;
    if (Math.abs(to - now) < 1e-9) return;
    if (to < now && this.scene.clock.end === 'stop') {
      this.seek(to);
      return;
    }
    const target = (to > now ? 0 : 1) * frameCount + Math.min((to / L) * frameCount, frameCount * (1 - 1e-9));
    this.heldProgress ??= this.store.frame / frameCount;
    this.store.setPlaying(true);
    this.stopAt = { x: target, index: -1 };
  }

  private seekFrame(frame: number): void {
    const store = this.store!;
    store.setFrame(frame);
    this.reached = null;
    this.heldProgress = null;
    this.stopAt = null;
    if (store.playing) this.anchor = { index: store.frame, time: performance.now() };
    this.invalidate();
  }

  private onKey(ev: KeyboardEvent): void {
    if (this.useKey(ev)) ev.stopPropagation();
  }

  private pageUndo(): PageHistory | null {
    const h = this.isConnected ? pageHistory(this) : null;
    if (h !== this.undoHistory) {
      this.undoHistory?.removeEventListener('change', this.undoChanged);
      this.undoHistory?.removeEventListener('step', this.undoStarts);
      h?.addEventListener('change', this.undoChanged);
      h?.addEventListener('step', this.undoStarts);
      this.undoHistory = h;
    }
    return h;
  }

  private stepSketch(pid: string, change: 'undo' | 'redo'): void {
    this.board.history(pid);
    const h = this.pageUndo();
    if (h !== null) h[change]('sketch');
    else this.board[change](pid);
  }

  private keptSketch(pid: string, gone: () => boolean): void {
    this.pageUndo()?.record({ scope: 'sketch', label: 'Sketch', gone, undo: () => this.board.undo(pid), redo: () => this.board.redo(pid) });
  }

  private useHistoryKey(ev: KeyboardEvent, change: 'undo' | 'redo'): boolean {
    if (this.pageUndo() !== null) return false;
    const target = ev.composedPath()[0] as HTMLElement | undefined;
    if (target !== undefined && (target.isContentEditable || controlUsesKey(target.tagName, (target as Partial<HTMLInputElement>).type ?? '', 'z')))
      return false;
    const pid = this.board.edited();
    if (pid === null) return false;
    ev.preventDefault();
    if (change === 'undo') this.board.undo(pid);
    else this.board.redo(pid);
    return true;
  }

  private useKey(ev: KeyboardEvent): boolean {
    if (this.store === null) return false;
    const change = historyKey(ev.key, ev.ctrlKey, ev.metaKey, ev.shiftKey, ev.altKey);
    if (change !== null) return this.useHistoryKey(ev, change);
    if (ev.metaKey || ev.altKey || (ev.ctrlKey && (ev.key !== 'Escape' || this.zoomVeil === null))) return false;
    if (ev.key === 'Escape') {
      if (this.zoomVeil !== null) this.disarmZoom();
      else if (this.menu !== null) this.closeMenu(true);
      else if (!this.closeExport?.()) return false;
      ev.preventDefault();
      return true;
    }
    const action = keyAction(ev.key, ev.shiftKey, this.scene!.clock.frame_count, ev.code);
    const target = ev.composedPath()[0] as Element | undefined;
    if (target !== undefined && ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(target.tagName)) {
      if (controlUsesKey(target.tagName, (target as HTMLInputElement).type, ev.key)) return true;
    }
    if (ev.key === 'e' || ev.key === 'E') {
      const pid = this.keyPencil();
      if (pid === null) return false;
      ev.preventDefault();
      this.pressPencil(pid);
      return true;
    }
    if (action === null) return false;
    if (action.kind === 'fit') {
      ev.preventDefault();
      this.fitAll();
      return true;
    }
    if (action.kind === 'slider') {
      if (!this.stepSlider(action.by)) return false;
      ev.preventDefault();
      return true;
    }
    if (action.kind === 'view' || action.kind === 'turn') {
      const renderer = this.renderer;
      const orbits = renderer?.orbitPanels() ?? [];
      const pids = this.hovered !== null && orbits.includes(this.hovered) ? [this.hovered] : orbits;
      if (renderer === null || pids.length === 0) return false;
      ev.preventDefault();
      for (const pid of pids) {
        if (action.kind === 'view') renderer.viewFrom(pid, action.axis, action.sign);
        else renderer.turnBy(pid, action.degrees);
      }
      this.invalidate();
      return true;
    }
    if (!this.hasPlayback() && !this.kiosk && this.outsideClock === null) return false;
    ev.preventDefault();
    if ((this.playback?.clock ?? this.outsideClock)?.disabled === true) return true;
    if (action.kind === 'toggle') this.pressPlay();
    else if (action.kind === 'step') this.step(action.by);
    else this.seekFrame(action.frame);
    return true;
  }

  /**
   * Returns each panel with camera keyframes to them (rule `camera-keyframes`), shows every member in each parameter panel, and fits every
   * other panel to what it displays.
   */
  fitAll(): void {
    this.renderer?.refitAll();
    for (const dom of this.panelDom.values()) dom.plot?.reset();
    this.invalidate();
  }

  private fitPanel(pid: string): void {
    this.renderer?.refit(pid);
    this.panelDom.get(pid)?.plot?.reset();
    this.invalidate();
  }

  private stepSlider(by: number): boolean {
    const scene = this.scene!;
    const st = this.store!.state;
    const first = this.firstPanel();
    const control = (scene.controls ?? []).find((c) => c.kind === 'slider' && inputDef(scene, c.input)?.scope !== 'per_panel') as
      Extract<Control, { kind: 'slider' }> | undefined;
    if (control === undefined || first === null) return false;
    const scope: PanelScope = { scene, state: st, panel: st.panels[first]! };
    const stops = sliderStops(scope, this.geometry!.sets, control);
    if (stops.length === 0) return false;
    const value = this.panelValue(scope, control.input) as number;
    const i = Math.min(stops.length - 1, Math.max(0, nearestStop(stops, value) + by));
    this.byControl(() => this.store!.update((s) => withInput(scene, s, control.input, stops[i]!)));
    return true;
  }

  private buildFooter(): void {
    const scene = this.scene!;
    this.footer.replaceChildren();
    this.viewCap?.remove();
    this.viewCap = null;
    this.playback = null;
    this.stepsCap = null;
    if (this.keepReplay) {
      const cap = capsule('Replay', 'replay');
      const replay = iconButton('rotateCcw', 'Replay', 'Replay from the start');
      replay.addEventListener('click', () => {
        this.seek(0);
        this.play();
      });
      cap.append(replay);
      this.footer.append(cap);
      return;
    }
    if (this.hasPlayback()) {
      const cap = capsule('Playback', 'playback');
      const clock = el('tycho-clock');
      clock.keyHint = ' (k)';
      clock.max = scene.clock.frame_count - 1;
      clock.value = this.store!.frame;
      clock.playing = this.store!.playing;
      clock.addEventListener('pointerdown', stop);
      clock.addEventListener('tycho-play', (ev) => {
        ev.stopPropagation();
        this.pressPlay();
      });
      clock.addEventListener('input', (ev) => {
        ev.stopPropagation();
        this.pause();
        this.seekFrame(clock.value);
      });
      const frame = el('span', 'frame');
      frame.style.minWidth = `${2 * String(scene.clock.frame_count).length + 3}ch`;
      frame.title = 'Frame index of the loop. Left and right step, Home goes to 0';
      const speed = el('select', 'speed');
      speed.setAttribute('aria-label', 'Playback speed');
      speed.title = 'Playback speed';
      for (const s of SPEEDS) {
        const o = el('option', undefined, `${s}×`);
        o.value = String(s);
        o.selected = s === this.speed;
        speed.appendChild(o);
      }
      speed.addEventListener('change', () => {
        this.speed = Number(speed.value);
        this.refreshExport?.();
        this.invalidate();
      });
      cap.append(clock, frame, withChevron(speed));
      let channel: { el: HTMLDivElement; set(id: string): void } | null = null;
      if (scene.clock.channels.length > 1) {
        channel = seg(
          scene.clock.channels.map((c, i) => ({ id: c, label: scene.clock.labels?.[i] ?? c })),
          (c) => this.store!.update((s) => withChannel(s, c)),
          'Clock',
        );
        channel.el.title = 'What the frame index runs along';
        cap.append(channel.el);
      }
      const fps = el('span', 'fps', fpsText(null));
      cap.append(fps);
      this.footer.append(cap);
      this.playback = { clock, frame, fps, channel };
    }
    if ((scene.steps?.length ?? 0) > 0) {
      const stepsCap = capsule('Steps', 'steps');
      const chosen = (id: string | null): void => {
        if (id !== null) this.dispatchEvent(new CustomEvent('tycho-step-choose', { detail: { id }, bubbles: true, composed: true }));
      };
      const prev = iconButton('chevronLeft', 'Previous step', 'Previous step');
      prev.addEventListener('click', () => chosen(this.previous()));
      const select = el('select', 'step-select');
      select.setAttribute('aria-label', 'Step');
      if (scene.steps![0]!.at > 0) {
        const none = el('option', undefined, `0/${scene.steps!.length}`);
        none.value = '';
        none.hidden = none.disabled = true;
        select.appendChild(none);
      }
      scene.steps!.forEach((st, i) => {
        const o = el('option', undefined, `${i + 1}/${scene.steps!.length} · ${plainLabel(st.label ?? st.id)}`);
        o.value = st.id;
        select.appendChild(o);
      });
      select.addEventListener('change', () => {
        if (select.value === '') return;
        this.goto(select.value);
        chosen(select.value);
      });
      const next = iconButton('chevronRight', 'Next step', 'Next step');
      next.addEventListener('click', () => chosen(this.next()));
      stepsCap.append(prev, withChevron(select), next);
      this.footer.append(stepsCap);
      this.stepsCap = { root: stepsCap, prev, next, select };
    }
    const view = capsule('View', 'view');
    const reset = iconButton('rotateCcw', 'Reset scene', 'Reset scene: panels, layout, and controls as written');
    reset.addEventListener('click', () => this.byControl(() => this.reset()));
    view.append(reset);
    this.viewCap = view;
    this.footer.append(view, this.footerEnd);
    this.placeExport();
    this.buildStrip();
    this.placeEnd();
  }

  private placeEnd(): void {
    const kept = this.root.classList.contains('keep-reset');
    this.footerEnd.hidden = !kept && this.endSlotted.size === 0;
    if (this.scene === null || this.viewCap === null) return;
    if (kept) this.footerEnd.insertBefore(this.viewCap, this.footerEnd.lastElementChild);
    else if (this.viewCap.parentElement === this.footerEnd)
      this.footer.append(this.viewCap, ...(this.footerEnd.parentElement === this.footer ? [this.footerEnd] : []));
    const shown = (e: Element) => !e.classList.contains('copynote') && getComputedStyle(e).display !== 'none';
    const alone = !this.footerEnd.hidden && !this.keepReplay && [...this.footer.children].every((c) => c === this.footerEnd || !shown(c));
    this.endAlone = alone;
    this.footer.hidden = alone;
    if (alone) this.moveEnd(this.panelArea);
    else if (!this.keepReplay) this.moveEnd(this.footer);
    const title = this.titleSlotted || this.titleEl.textContent !== '';
    const inFooter = !alone && [...this.footer.children].some(shown);
    this.root.classList.toggle('beside', title || this.varsEl.children.length + this.statsEl.children.length > 0 || inFooter);
  }

  private moveEnd(to: HTMLElement): void {
    const from = this.footerEnd.parentElement;
    if (from === to) return;
    const active = document.activeElement as HTMLElement | null;
    const focused = active?.assignedSlot?.parentElement === this.footerEnd ? active : null;
    to.append(this.footerEnd);
    focused?.focus();
    if (from === this.panelArea) for (const name of ['--end-bottom', '--end-width', '--end-right']) this.footerEnd.style.removeProperty(name);
    const dom = this.endPanel === null ? undefined : this.panelDom.get(this.endPanel);
    if (dom !== undefined) this.measureOverlay(this.endPanel!, dom);
  }

  /**
   * Records the video of the [Export video button](https://pytycho.readthedocs.io/en/stable/guide/html.html#the-video-export) and resolves
   * to the MP4 as a blob. The options are described under {@link ExportOptions}.
   *
   * The frames are painted from a hidden copy of the viewer laid out at the size of the video, which inherits the fonts and custom
   * properties of the page. The color is stated in the MP4 as BT.709 primaries and matrix, the sRGB transfer function, and limited range.
   *
   * The promise is rejected with an `AbortError` when `options.signal` aborts, and with its reason without a scene, without a WebCodecs
   * H.264 encoder for the size, and beyond `options.limits`.
   */
  exportVideo(options: ExportOptions = {}): Promise<Blob> {
    if (this.scene === null || this.store === null || this.geometry === null) return Promise.reject(new Error('the viewer has not loaded a scene'));
    const kiosk = options.kiosk ?? this.kiosk;
    const scene = this.scene;
    const source: ExportSource = {
      clock: scene.clock,
      panelArea: this.pictureSize(kiosk),
      open: (w, h, ratio) => this.openTwin(kiosk ? 'kiosk' : 'picture', w, h, ratio),
    };
    return runExport(source, { speed: this.rate(), ...options });
  }

  /**
   * Paints the viewer as it is shown into a PNG, and resolves to it as a blob, e.g. for the figure of a contribution. The picture is painted, as a frame of
   * {@link exportVideo} is, from a hidden copy of the viewer at its size. The options are described under {@link ImageOptions}. The promise is rejected
   * without a scene.
   */
  exportImage(options: ImageOptions = {}): Promise<Blob> {
    if (this.scene === null || this.store === null || this.geometry === null) return Promise.reject(new Error('the viewer has not loaded a scene'));
    const kiosk = options.kiosk ?? this.kiosk;
    const source: ExportSource = {
      clock: this.scene.clock,
      panelArea: this.pictureSize(kiosk),
      open: (w, h, ratio) => this.openTwin(kiosk ? 'kiosk' : 'picture', w, h, ratio),
    };
    return runImage(source, this.store.frame, this.time / timelineSeconds(this.scene.clock), options);
  }

  /**
   * Writes the PNG of {@link exportImage} to the clipboard, and resolves to it as a blob. The options are described under {@link ImageOptions}. The
   * write is started before the call returns, as Safari requires within the handler of a click. The promise is rejected without a scene, and with a
   * TychoError of rule `clipboard` when the browser cannot write an image to the clipboard or refuses to.
   */
  copyImage(options: ImageOptions = {}): Promise<Blob> {
    if (this.scene === null) return Promise.reject(new Error('the viewer has not loaded a scene'));
    const write = typeof navigator === 'undefined' ? undefined : navigator.clipboard?.write?.bind(navigator.clipboard);
    if (write === undefined || typeof ClipboardItem === 'undefined')
      return Promise.reject(new TychoError('clipboard', 'this browser cannot write an image to the clipboard'));
    const png = this.exportImage(options);
    png.catch(() => undefined);
    return write([new ClipboardItem({ 'image/png': png })]).then(
      () => png,
      (e: unknown) =>
        png.then(() => {
          throw new TychoError('clipboard', `the browser refused to write the image to the clipboard: ${(e as Error).message}`);
        }),
    );
  }

  private pictureSize(kiosk: boolean): { w: number; h: number } {
    if (kiosk) return { w: this.clientWidth, h: this.clientHeight };
    const stats = this.kiosk ? 0 : this.statsEl.offsetHeight;
    return { w: this.panelArea.clientWidth, h: this.panelArea.clientHeight + stats };
  }

  private async openTwin(kind: 'kiosk' | 'picture', w: number, h: number, ratio: number): Promise<Picture> {
    const twin = document.createElement(this.localName) as TychoViewerElement;
    twin.twin = kind;
    twin.pageTheme = this.pageTheme;
    const theme = this.getAttribute('theme');
    if (theme !== null) twin.setAttribute('theme', theme);
    twin.toggleAttribute('true-size', this.hasAttribute('true-size'));
    twin.style.cssText = `position: absolute; left: 0; top: 0; width: ${w}px; height: ${h}px; min-height: 0; visibility: hidden; pointer-events: none;`;
    twin.tabIndex = -1;
    twin.setAttribute('aria-hidden', 'true');
    twin.buildShell();
    twin.scene = this.scene;
    twin.sceneText = this.sceneText;
    twin.geometry = this.geometry;
    twin.store = new Store(structuredClone(this.store!.state), this.scene!.clock.frame_count);
    twin.choice = twin.templateChoice();
    twin.legends = new Map([...this.legends].map(([pid, set]) => [pid, { entries: set.entries.map((e) => ({ ...e })), collapsed: set.collapsed }]));
    twin.statusEl.hidden = true;
    twin.writeTitle();
    this.root.appendChild(twin);
    try {
      twin.applyTheme();
      twin.buildTopBar();
      twin.buildFooter();
      twin.start();
      twin.sceneLegends.forEach(({ legend }, i) => (legend.collapsed = this.sceneLegends[i]?.legend.collapsed ?? false));
      if (twin.renderer === null) throw new Error(twin.statusEl.textContent ?? 'the export cannot display the panel area');
      twin.drawAt(0, 0, ratio);
      await twin.renderer.ready();
      await document.fonts?.ready;
    } catch (e) {
      twin.stop();
      twin.remove();
      throw e;
    }
    return {
      draw: async (g, index, q) => {
        twin.drawAt(index, q, ratio);
        if (twin.renderer?.mapsPending) {
          await twin.renderer.ready();
          twin.drawAt(index, q, ratio);
        }
        rasterize(g, twin);
      },
      close: () => {
        twin.stop();
        twin.remove();
      },
    };
  }

  private drawAt(index: number, q: number, ratio: number): void {
    this.store!.setFrame(index);
    this.heldProgress = q;
    this.measurePanelArea();
    this.layoutDom(q);
    for (const [pid, dom] of this.panelDom) this.measureOverlay(pid, dom);
    this.draw(ratio);
  }

  private placeExport(): void {
    for (const part of this.exportParts) part.remove();
    this.exportParts = [];
    this.closeExport = null;
    this.refreshExport = null;
    this.cancelExport = null;
    if (!this.hasAttribute('noexport')) this.buildExport();
  }

  private buildExport(): void {
    const cap = capsule('Export', 'export');
    const button = el('button', 'disclose');
    button.type = 'button';
    button.append(icon('download'), el('span', undefined, 'Export video'), icon('chevronRight', 'chev'));
    const bar = el('div', 'exportbar');
    const copy = iconButton('image', 'Copy image', 'Copy image');
    const note = el('span', 'copynote');
    note.setAttribute('role', 'status');
    let fade = 0;
    const tell = (text: string) => {
      note.textContent = text;
      window.clearTimeout(fade);
      fade = window.setTimeout(() => (note.textContent = ''), COPY_NOTE_MS);
    };
    copy.addEventListener('click', () => {
      this.copyImage({ trim: true })
        .then((blob) => createImageBitmap(blob))
        .then((image) => {
          tell(`copied the image, ${image.width}×${image.height}`);
          image.close();
        })
        .catch((e: unknown) => tell(`copy failed: ${(e as Error).message.replace(/^\[clipboard\] /, '')}`));
    });
    cap.append(button, copy);
    this.footer.append(cap, note);
    this.exportParts.push(cap, note);
    const missing = webCodecsMissing();
    if (missing !== null) {
      button.disabled = true;
      const why = el('span', 'why', `video export is unavailable: ${missing}`);
      this.footer.append(why);
      this.exportParts.push(why);
      return;
    }
    const meter = el('span', 'xprog');
    meter.hidden = true;
    button.appendChild(meter);
    bar.id = 'xbar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Export options');
    bar.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'xbar');
    const setOpen = (open: boolean) => {
      bar.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (open) {
        preselect();
        refresh();
      }
    };
    this.closeExport = () => {
      if (bar.hidden) return false;
      setOpen(false);
      button.focus();
      return true;
    };
    button.addEventListener('click', () => setOpen(bar.hidden !== false));
    const select = (name: string, items: [string, string][]) => {
      const s = el('select');
      s.setAttribute('aria-label', name);
      s.title = name;
      for (const [value, label] of items) {
        const o = el('option', undefined, label);
        o.value = value;
        s.appendChild(o);
      }
      return s;
    };
    const size = select('Size', [
      ['720p', '1280×720'],
      ['1080p', '1920×1080'],
      ['panels', 'size of the panels'],
    ]);
    const fps = select(
      'Frame rate',
      EXPORT_FPS.map((f) => [String(f), `${f} fps`]),
    );
    fps.value = '30';
    const panelsSize = () => sizePreset('panels', this.pictureSize(this.kiosk), window.devicePixelRatio || 1, Number(fps.value));
    const loops = select(
      'Loops',
      EXPORT_LOOPS.map((n) => [String(n), n === 1 ? '1 loop' : `${n} loops`]),
    );
    const info = el('span', 'info');
    const start = el('button', 'btn primary', 'Start');
    start.type = 'button';
    const progress = el('progress', 'out');
    const cancel = el('button', 'btn out', 'Cancel');
    cancel.type = 'button';
    const run = el('span', 'slot');
    run.append(start, cancel);
    const close = iconButton('x', 'Close export options', 'Close (Esc)');
    close.addEventListener('click', () => {
      setOpen(false);
      button.focus();
    });
    let running: AbortController | null = null;
    const preselect = () => {
      if (running !== null) return;
      const clock = this.scene!.clock;
      loops.value = '1';
      fps.value = String(defaultExportFps(clock.frame_count, this.rate(), loopSeconds(clock)) ?? EXPORT_FPS[0]);
    };
    const refresh = () => {
      if (running !== null) return;
      const st = panelsSize();
      const clock = this.scene!.clock;
      const sch = frameSchedule(clock.frame_count, Number(fps.value), Number(loops.value), this.rate(), 0, loopSeconds(clock));
      const refused = checkExport(sch.count, Number(fps.value));
      const panels = size.value === 'panels' ? `${st.width}×${st.height}, ` : '';
      info.textContent = refused ?? `${panels}${sch.count} frames, ${sch.duration.toFixed(1)} s at ${formatNumber(this.rate())}× speed`;
      info.title = info.textContent;
      start.disabled = refused !== null;
    };
    for (const s of [size, fps, loops]) s.addEventListener('change', refresh);
    this.refreshExport = () => {
      if (bar.hidden) return;
      preselect();
      refresh();
    };
    start.addEventListener('click', () => {
      const controller = new AbortController();
      running = controller;
      start.disabled = true;
      start.classList.add('out');
      cancel.classList.remove('out');
      progress.classList.remove('out');
      progress.value = 0;
      meter.hidden = false;
      meter.style.width = '0%';
      const preset = size.value as SizePreset;
      const name = `${
        plainLabel(this.scene!.title ?? 'tycho')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 60) || 'tycho'
      }.mp4`;
      let video = '';
      this.exportVideo({
        size: preset,
        fps: Number(fps.value),
        loops: Number(loops.value),
        signal: controller.signal,
        onConfig: (c) => (video = `${c.width}×${c.height} H.264 ${c.codec}`),
        onProgress: (done, total) => {
          progress.max = total;
          progress.value = done;
          meter.style.width = `${total > 0 ? (100 * done) / total : 0}%`;
          info.textContent = `${video}, frame ${done} of ${total}`;
        },
      })
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          const a = el('a');
          a.href = url;
          a.download = name;
          this.shadowRoot!.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 60000);
          info.textContent = `saved ${name}, ${video}, ${(blob.size / 1e6).toFixed(2)} MB`;
        })
        .catch((e: unknown) => {
          info.textContent = e instanceof DOMException && e.name === 'AbortError' ? 'canceled' : `export failed: ${(e as Error).message}`;
        })
        .finally(() => {
          running = null;
          start.disabled = false;
          start.classList.remove('out');
          cancel.classList.add('out');
          progress.classList.add('out');
          meter.hidden = true;
        });
    });
    this.cancelExport = () => running?.abort();
    cancel.addEventListener('click', this.cancelExport);
    bar.append(withChevron(size), withChevron(fps), withChevron(loops), info, run, progress, close);
    this.footer.append(bar);
    this.exportParts.push(bar);
  }

  private makeWidget(control: Exclude<Control, { kind: 'playback' }>, panel: string | undefined): Widget | null {
    const scene = this.scene!;
    const showRange = 'show_range' in control ? control.show_range : undefined;
    if (control.kind === 'action') {
      const btn = el('button', 'btn');
      btn.append(labelEl('span', undefined, control.label));
      btn.type = 'button';
      btn.addEventListener('pointerdown', stop);
      btn.addEventListener('click', () => this.runAction(control.from, control.to));
      return { el: btn, showRange, sync: () => undefined };
    }
    if (control.kind === 'views') return this.viewsWidget(control);
    if (control.kind === 'points_2d') return null;
    const v = inputDef(scene, control.input);
    if (v === undefined) return null;
    const write = (value: InputValue) => this.byControl(() => this.store!.update((s) => withInput(scene, s, control.input, value, panel)));
    const current = (scope: PanelScope): InputValue => {
      const values = v.scope === 'per_panel' ? scope.panel.inputs : scope.state.inputs;
      return values !== undefined && Object.hasOwn(values, control.input) ? values[control.input]! : v.default;
    };
    const field = (): HTMLLabelElement => {
      const f = el('label', 'field');
      f.appendChild(labelEl('span', 'k', control.label));
      f.addEventListener('pointerdown', stop);
      return f;
    };
    const compactAt = panel === undefined ? TOP_BAR_COMPACT_TABS_MIN_CHOICES : 4;
    if (control.kind === 'tabs' && v.kind === 'choice' && v.values.length >= compactAt) {
      const c = v as Choice;
      const select = el('select');
      c.values.forEach((value, i) => {
        const o = el('option', undefined, plainLabel(c.labels?.[i] ?? value));
        o.value = value;
        select.appendChild(o);
      });
      select.addEventListener('change', () => write(select.value));
      const f = field();
      f.appendChild(withChevron(select));
      return { el: f, showRange, sync: (scope) => void (select.value = String(current(scope))) };
    }
    if (control.kind === 'tabs' && v.kind === 'choice') {
      const c = v as Choice;
      const s = seg(
        c.values.map((value, i) => ({ id: value, label: c.labels?.[i] ?? value })),
        (value) => write(value),
        control.label,
      );
      const wrapper = el('span', 'field');
      wrapper.append(labelEl('span', 'k', control.label), s.el);
      wrapper.addEventListener('pointerdown', stop);
      return { el: wrapper, showRange, sync: (scope) => s.set(String(current(scope))) };
    }
    if (control.kind === 'toggle' && v.kind === 'toggle') {
      const box = el('input');
      box.type = 'checkbox';
      box.setAttribute('role', 'switch');
      box.addEventListener('change', () => write(box.checked));
      const f = field();
      if (control.color !== undefined) {
        const sw = el('span', 'swatch');
        const color = cssColor(control.color);
        sw.style.background = color;
        box.style.setProperty('--on', color);
        f.insertBefore(sw, f.firstChild);
      }
      f.prepend(box);
      return { el: f, showRange, sync: (scope) => void (box.checked = current(scope) === true) };
    }
    if (control.kind === 'slider' && (v.kind === 'parameter' || v.kind === 'number')) {
      const slider = el('tycho-slider', 'slider');
      slider.label = control.label;
      slider.addEventListener('pointerdown', stop);
      if (v.kind === 'number') {
        slider.min = v.min;
        slider.max = v.max;
        slider.step = v.step ?? 0;
        slider.decimals = sliderDecimals(v.min, v.max, v.step);
        slider.addEventListener('input', () => write(slider.value));
        return { el: slider, showRange, sync: (scope) => void (slider.value = Number(current(scope))) };
      }
      let stops: number[] = [];
      slider.chars = PARAMETER_BOX_CHARS;
      let exact = NaN;
      let exactAt = -1;
      slider.step = 1;
      slider.parse = (text) => {
        const x = Number(text.replace(/\u2212/g, '-').trim());
        return text.trim() === '' || !Number.isFinite(x) || stops.length === 0 ? null : nearestStop(stops, x);
      };
      slider.addEventListener('input', () => {
        const value = stops[slider.value];
        if (value !== undefined) write(value);
      });
      return {
        el: slider,
        showRange,
        sync: (scope) => {
          const next = sliderStops(scope, this.geometry!.sets, control as Extract<Control, { kind: 'slider' }>);
          const same = next.length === stops.length && next.every((x, i) => x === stops[i]);
          stops = next;
          if (!same || slider.format === null) {
            const shown = next;
            slider.max = Math.max(1, shown.length - 1);
            slider.format = (i) => {
              if (shown.length === 0) return '';
              const k = Math.min(shown.length - 1, Math.round(i));
              return formatNumber(k === exactAt ? exact : shown[k]!);
            };
          }
          slider.disabled = stops.length === 0;
          exact = current(scope) as number;
          exactAt = Math.max(0, nearestStop(stops, exact));
          slider.value = exactAt;
        },
      };
    }
    return null;
  }

  private nameView(panel: string, put: (name: string) => void): void {
    const rename = () => put(this.scene!.panels[panel]?.label ?? panel);
    this.viewNames.push(rename);
    rename();
  }

  private viewButton(control: ViewsControl, v: View | InnerView): HTMLButtonElement {
    const scene = this.scene!;
    const body = scene.bodies![v.body]!;
    const b = el('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.style.setProperty('--body', cssColor(body.color ?? 'text'));
    if (body.image === undefined) b.append(el('span', 'disc'));
    else {
      const img = el('img');
      img.alt = '';
      img.draggable = false;
      const bytes = this.geometry!.bytes(body.image);
      img.src = imageDataUrl(bytes);
      this.viewImages.push({ img, array: body.image, bytes });
      b.append(img);
    }
    const printed = el('span', 'name');
    this.nameView(v.panel, (name) => {
      b.setAttribute('aria-label', plainLabel(name));
      b.title = plainLabel(name);
      writeLabel(printed, name);
    });
    if ('listed' in v && v.listed === true) {
      b.append(printed);
      if (v.note !== undefined) {
        b.append(labelEl('span', 'note', v.note));
        b.setAttribute('aria-description', plainLabel(v.note));
      }
    }
    const show = () => {
      this.closeMenu(true);
      this.goToView(control, v.panel);
    };
    const toggle = v.toggle;
    if (toggle === undefined) {
      b.addEventListener('click', show);
      return b;
    }
    this.holdToFlip(b, toggle, show);
    b.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      if (ev.repeat) return;
      if (ev.key === 'Enter') show();
      else if (this.flippable(toggle)) this.flipToggle(toggle);
    });
    b.addEventListener('keyup', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') ev.preventDefault();
    });
    return b;
  }

  private toggleValue(id: string): boolean {
    const inputs = this.store!.state.inputs;
    return (inputs !== undefined && Object.hasOwn(inputs, id) ? inputs[id] : inputDef(this.scene!, id)?.default) === true;
  }

  private flipToggle(id: string, to = !this.toggleValue(id)): void {
    this.byControl(() => this.store!.update((s) => withInput(this.scene!, s, id, to)));
  }

  private holdToFlip(b: HTMLButtonElement, toggle: string, show: () => void): void {
    const ring = document.createElementNS(SVG, 'svg');
    ring.setAttribute('class', 'hold');
    ring.setAttribute('viewBox', `0 0 ${VIEW_BUTTON} ${VIEW_BUTTON}`);
    ring.setAttribute('aria-hidden', 'true');
    const circle = document.createElementNS(SVG, 'circle');
    circle.setAttribute('cx', String(VIEW_BUTTON / 2));
    circle.setAttribute('cy', String(VIEW_BUTTON / 2));
    circle.setAttribute('r', String(HOLD_RING_RADIUS));
    ring.append(circle);
    b.append(ring);
    let timer = 0;
    let spent = false;
    let touch = false;
    const flip = () => {
      spent = true;
      if (this.flippable(toggle)) this.flipToggle(toggle);
    };
    const stopHold = () => {
      clearTimeout(timer);
      timer = 0;
      b.classList.remove('charging');
    };
    b.addEventListener('pointerdown', (ev) => {
      spent = false;
      touch = ev.pointerType !== 'mouse';
      if (ev.button !== 0) return;
      if (ev.shiftKey) {
        flip();
        return;
      }
      b.classList.toggle('charging', this.flippable(toggle));
      timer = window.setTimeout(() => {
        stopHold();
        flip();
      }, HOLD_MS);
    });
    b.addEventListener('pointermove', (ev) => {
      if (timer === 0) return;
      const box = b.getBoundingClientRect();
      if (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom) stopHold();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(type, stopHold);
    b.addEventListener('click', (ev) => {
      if (spent && ev.detail > 0) spent = false;
      else show();
    });
    b.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (touch) return;
      stopHold();
      flip();
    });
  }

  private viewList(v: View, entries: HTMLButtonElement[], toggles: boolean): { button: HTMLButtonElement; flip: Widget | null } {
    const button = el('button', 'more', `+${entries.length === 0 ? '' : entries.length}`);
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    const menu = el('div', toggles ? 'menu toggles' : 'menu');
    menu.setAttribute('role', 'group');
    const more = entries.length === 0 ? 'More' : `${entries.length} more`;
    this.nameView(v.panel, (name) => {
      for (const part of [button, menu]) part.setAttribute('aria-label', `${more} of ${plainLabel(name)}`);
    });
    if (entries.length > 0) {
      const list = el('div', 'views list');
      list.append(...entries);
      menu.append(list);
    }
    const flip = v.list_toggle === undefined ? null : this.makeWidget({ kind: 'toggle', ...v.list_toggle }, undefined);
    if (flip !== null) menu.append(flip.el);
    const items = [...entries, ...(flip === null ? [] : flip.el.querySelectorAll('input'))];
    button.addEventListener('click', () => {
      const current = entries.find((b) => b.getAttribute(toggles ? 'aria-current' : 'aria-pressed') === 'true');
      this.showMenu(button, menu, items, current);
    });
    return { button, flip };
  }

  private viewsWidget(control: ViewsControl): Widget {
    const row = el('div', 'views');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', plainLabel(control.label));
    const buttons = control.views.map((v) => this.viewButton(control, v));
    row.append(...buttons);
    const toggles = control.views[0].toggle !== undefined;
    const f = el('span', toggles ? 'field toggles' : 'field');
    f.addEventListener('pointerdown', stop);
    const groups = control.views.flatMap((v) => {
      if (v.views === undefined && v.list_toggle === undefined) return [];
      const group = el('div', 'views off');
      group.setAttribute('role', 'group');
      this.nameView(v.panel, (name) => group.setAttribute('aria-label', plainLabel(name)));
      const inner = (v.views ?? []).map((w) => ({ view: w, button: this.viewButton(control, w) }));
      const entries = inner.filter((w) => w.view.listed === true).map((w) => w.button);
      group.append(...inner.map((w) => w.button).filter((b) => !entries.includes(b)));
      const list = entries.length === 0 && v.list_toggle === undefined ? null : this.viewList(v, entries, toggles);
      if (list !== null) group.append(list.button);
      return [{ view: v, el: group, inner, list }];
    });
    const stack = el('div', 'inner');
    if (groups.length === 0) f.append(row);
    else {
      stack.append(...groups.map((g) => g.el));
      const rows = el('div', 'viewrows');
      rows.append(row, stack);
      f.append(rows);
    }
    this.viewRows.push({ row, groups: groups.map((g) => g.el), most: Math.max(0, ...groups.map((g) => g.el.children.length)) });
    const name = (panel: string) => plainLabel(this.scene!.panels[panel]?.label ?? panel);
    const mark = (b: HTMLButtonElement, v: View | InnerView, shown: string, holds: boolean) => {
      const flips = this.reads(shown).has(v.toggle!);
      b.setAttribute('aria-pressed', String(!flips || this.toggleValue(v.toggle!)));
      if (v.panel === shown) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
      b.classList.toggle('holds', holds);
      const told = flips ? `${PRESS_SHOWS} ${HOLD_FLIPS}` : PRESS_SHOWS;
      b.title = `${name(v.panel)}\n${told}`;
      const note = 'note' in v && v.note !== undefined ? `${plainLabel(v.note)}. ` : '';
      b.setAttribute('aria-description', holds ? `${name(shown)} is shown, an inner view of this view. ${told}` : `${note}${told}`);
    };
    return {
      el: f,
      sync: (scope) => {
        const shown = scope.panel.panel;
        const owner = control.views.find((v) => v.panel === shown || v.views?.some((w) => w.panel === shown));
        buttons.forEach((b, i) => {
          const v = control.views[i]!;
          if (toggles) mark(b, v, shown, v === owner && v.panel !== shown);
          else b.setAttribute('aria-pressed', v.panel === shown ? 'true' : v === owner ? 'mixed' : 'false');
        });
        if (groups.length === 0) return;
        const first = this.firstPanel();
        stack.classList.toggle('fade', first !== null && this.renderer?.flightOf(first) != null);
        for (const { view, el: group, inner, list } of groups) {
          group.classList.toggle('off', view !== owner);
          for (const { view: w, button: b } of inner) {
            if (toggles) mark(b, w, shown, false);
            else b.setAttribute('aria-pressed', String(w.panel === shown));
          }
          if (list === null) continue;
          if (view !== owner && this.menu?.anchor === list.button) {
            const focused = this.shadowRoot!.activeElement?.closest('.menu') != null;
            this.closeMenu(false);
            if (focused) buttons[control.views.indexOf(owner!)]?.focus({ preventScroll: true });
          }
          const holds = inner.some(({ view: w }) => w.listed === true && w.panel === shown);
          list.button.classList.toggle('holds', holds);
          if (holds) list.button.setAttribute('aria-description', `${name(shown)} is shown.`);
          else list.button.removeAttribute('aria-description');
          list.flip?.sync(scope);
        }
      },
    };
  }

  private fitViews(): void {
    for (const { row, groups, most } of this.viewRows) {
      const host = this.viewsBar ?? this.header;
      const style = getComputedStyle(host);
      const room = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 6;
      const count = row.children.length;
      const outer = viewColumns(count, room);
      row.style.gridTemplateColumns = `repeat(${outer}, ${VIEW_BUTTON}px)`;
      if (most === 0) continue;
      const roomBeside = room - outer * (VIEW_BUTTON + VIEW_GAP) + VIEW_GAP - INNER_GAP;
      const beside = viewColumns(most, roomBeside);
      const fits = roomBeside >= VIEW_BUTTON && Math.ceil(most / beside) <= Math.ceil(count / outer);
      const columns = fits ? beside : viewColumns(most, room);
      for (const g of groups) {
        g.style.gridTemplateColumns = `repeat(${columns}, ${VIEW_BUTTON}px)`;
        g.style.gridTemplateRows = `repeat(${Math.ceil(most / columns)}, ${VIEW_BUTTON}px)`;
      }
    }
  }

  private templateChoice(): { id: string; def: Choice; label: string } | null {
    const scene = this.scene!;
    const declared = Object.values(scene.panels).map((v) => v!);
    const axes = new Set(declared.flatMap((v) => (isParameterPanel(v) ? [v.x, v.y] : [])).map((a) => (typeof a === 'string' ? '' : a.input)));
    const choices = Object.entries(scene.inputs ?? {}).filter(([id, v]) => v?.kind === 'choice' && v.scope === 'per_panel' && !axes.has(id)) as [
      string,
      Choice,
    ][];
    if (choices.length === 0) return null;
    const framed = new Set(declared.map((v) => (isParameterPanel(v) || typeof v.frame === 'string' ? '' : v.frame.input)));
    const [id, def] = choices.find(([c]) => framed.has(c)) ?? choices[0]!;
    const tabs = (scene.controls ?? []).find((c) => c.kind === 'tabs' && c.input === id) as Extract<Control, { kind: 'tabs' | 'toggle' }> | undefined;
    return { id, def, label: tabs?.label ?? id };
  }

  private templates(): Template[] {
    return Object.entries(this.scene!.panels).map(([id, p]) => ({ kind: 'declared' as const, panel: id, label: p!.label ?? id }));
  }

  private writeTitle(): void {
    const title = this.scene!.title ?? '';
    writeLabel(this.titleEl, title);
    if (document.title === title) document.title = plainLabel(title);
  }

  private buildTopBar(): void {
    const scene = this.scene!;
    this.varsEl.replaceChildren();
    this.sceneWidgets = [];
    this.viewRows = [];
    this.viewNames = [];
    this.viewImages = [];
    this.viewsBar?.remove();
    this.viewsBar = null;
    for (const p of this.pickers) p.dispose();
    this.pickers = [];
    const mobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;
    for (const c of scene.controls ?? []) {
      if (c.kind === 'playback') continue;
      if (c.kind === 'points_2d') {
        const picker = new PoleZeroPicker(c as Points2dControl, mobile, (updates) => {
          this.byControl(() => this.store!.update((s) => updates.reduce((acc, [id, val]) => withInput(scene, acc, id, val), s)));
        });
        (this.keepPicker ? this.root : this.panelArea).appendChild(picker.el);
        this.pickers.push(picker);
        continue;
      }
      if (c.kind !== 'action' && c.kind !== 'views' && inputDef(scene, c.input)?.scope === 'per_panel') continue;
      const w = this.makeWidget(c, undefined);
      if (w === null) continue;
      this.sceneWidgets.push(w);
      if (c.kind === 'views' && this.keepViews) {
        if (this.viewsBar === null) this.root.insertBefore((this.viewsBar = el('div', 'viewsbar')), this.panelArea);
        this.viewsBar.append(w.el);
      } else this.varsEl.appendChild(w.el);
    }
    this.statsEl.replaceChildren();
    this.captions = (scene.readouts ?? []).filter((r) => r.place === 'caption').map((r) => buildReadout(r.parts, 'wide'));
    this.statsEl.append(...this.captions.map((r) => r.root));
    this.reserveReadouts(this.captions);
    this.fitViews();
  }

  private reserveReadouts(readouts: ReadoutDom[], arraysOnly = false): void {
    const scene = this.scene!;
    const sets = this.geometry!.sets;
    for (const r of readouts) {
      reserveTiles(r, (p) => (arraysOnly && !readsArrays(scene, p) ? null : partChars(scene, sets, p)));
      if (!arraysOnly) r.tiles?.forEach((t, i) => reserveText(r.values[i]!, widestRocText(scene, r.parts[t.part]!)));
    }
  }

  get aside(): TychoDividerElement | null {
    return this.asideBar;
  }

  /**
   * A `<tycho-divider collapsible="end">` of the page that sizes a part beside the viewer, or null. While the part after this divider is
   * removed, the + of the viewer is shown at the top right of its top right panel, also under `minimal`, and brings the part back.
   * With the attribute `collapsible`, the second panel of the split at the root of the layout is removed in the same way by its divider,
   * and the layout of the state, which is saved, then gives this split a ratio of 1.
   */
  set aside(bar: TychoDividerElement | null) {
    for (const type of ['tycho-panel-removed', 'tycho-panel-added']) {
      this.asideBar?.removeEventListener(type, this.asideChanged);
      bar?.addEventListener(type, this.asideChanged);
    }
    this.asideBar = bar;
    this.asideChanged();
  }

  private readonly asideChanged = (): void => {
    if (this.addButton !== undefined) this.addButton.classList.toggle('restore', this.restorable());
  };

  private squeezed(r: Rect): boolean {
    const { w, h } = this.panelAreaSize;
    return w >= 1 && h >= 1 && (r.w < 1 || r.h < 1);
  }

  private rootRemoved(): boolean {
    const layout = this.store?.state.layout;
    return this.hasAttribute('collapsible') && layout?.kind === 'split' && layout.ratio >= 1;
  }

  private restorable(): boolean {
    return this.asideBar?.removed === true || this.rootRemoved();
  }

  /**
   * The tool strip of the viewer, a `<tycho-tool-strip>` placed in its top left panel, or null before the viewer is connected. A page adds
   * tools of its own with its method `addTool`. The built-in tools are named by the attribute `tools`, as described in the JavaScript guide.
   */
  get toolStrip(): TychoToolStripElement | null {
    return this.shadowRoot === null ? null : this.strip;
  }

  /**
   * The Play button and the scrubber of the Playback group of the footer, a `<tycho-clock>`, or null without a playback control. A page
   * disables both while there is nothing to play with `viewer.clock.disabled = true`, which also turns off the keys of the clock, i.e. Space
   * and `k`, the left and right arrows, Home, and the digits. A press of Play, of Space, or of `k` fires the event `tycho-play` on the
   * viewer, with the state of the clock after the press.
   */
  get clock(): TychoClockElement | null {
    return this.playback?.clock ?? null;
  }

  /**
   * Gives the keys of the clock to `clock`, a `<tycho-clock>` that the page displays outside the viewer for a scene without a playback control.
   * With the focus in the viewer or in `clock`, Space and `k` play and pause, the left and right arrows step one frame, Home goes to the first
   * frame, and a digit seeks to its tenth of the duration, as in the footer of a viewer with a playback control. ` (k)` is written after Play
   * or Pause in the name of its button. The page still plays, pauses, and seeks from the events of `clock`, and sets its value. With `null`,
   * the clock is let go.
   */
  setClock(clock: TychoClockElement | null): void {
    this.outsideClock?.removeEventListener('keydown', this.onClockKey);
    this.outsideClock = clock;
    if (clock === null) return;
    clock.keyHint = ' (k)';
    if (this.isConnected) clock.addEventListener('keydown', this.onClockKey);
  }

  private buildStrip(): void {
    const strip = this.strip;
    if (strip === null) return;
    const listed = this.getAttribute('tools');
    const wanted = listed === null ? null : listed.split(/\s+/).filter((t) => t !== '');
    const board = this.pencilPanel !== null;
    for (const [id, name, label, kind, group, byDefault] of BUILT_IN_TOOLS) {
      if (strip.button(id) === null) addBuiltInTool(strip, { id, icon: name, label, kind, group });
      const applies = id === 'table' ? this.tables.size > 0 : true;
      const fallback = byDefault === 'board' ? board : byDefault === 'table' ? this.tables.size > 0 : byDefault;
      strip.setShown(id, applies && (wanted === null ? fallback : wanted.includes(id)));
    }
    this.syncStrip();
  }

  private stripBoard(): string | null {
    if (this.store === null) return null;
    const flat = Object.keys(this.store.state.panels).filter((pid) => this.shownPanel(pid)?.axes != null);
    if (this.stripPanel !== null && flat.includes(this.stripPanel) && this.shownPanel(this.stripPanel)!.declared === this.pencilPanel) return this.stripPanel;
    return flat.find((pid) => this.shownPanel(pid)!.declared === this.pencilPanel) ?? flat.find((pid) => this.board.mode(pid) !== 'off') ?? null;
  }

  private pencilOf(pid: string): boolean {
    const shown = this.shownPanel(pid);
    return shown?.axes != null && shown.declared === this.pencilPanel && this.board.pencil(pid);
  }

  private syncStrip(): void {
    const strip = this.strip;
    if (strip === null || this.store === null) return;
    const pid = this.stripBoard();
    const sketching = pid !== null && this.board.mode(pid) === 'sketch';
    const history = pid === null ? null : this.board.history(pid);
    const h = this.pageUndo();
    for (const panel of this.root.querySelectorAll<HTMLElement>('.panel[data-id]')) {
      const scope = h !== null && this.board.mode(panel.dataset.id!) !== 'off' ? 'sketch' : null;
      if (panel.getAttribute('data-undo-scope') === scope) continue;
      if (scope === null) panel.removeAttribute('data-undo-scope');
      else panel.setAttribute('data-undo-scope', scope);
    }
    setDisabledByViewer(strip, 'pencil', pid === null || !this.board.pencil(pid));
    strip.setPressed('pencil', sketching);
    setDisabledByViewer(strip, 'select', !sketching);
    strip.setPressed('select', sketching && this.board.selecting(pid));
    setDisabledByViewer(strip, 'undo', history === null || (h === null ? history.undo === 0 : !h.can('undo', 'sketch')));
    setDisabledByViewer(strip, 'redo', history === null || (h === null ? history.redo === 0 : !h.can('redo', 'sketch')));
    setDisabledByViewer(strip, 'clear', pid === null || this.board.count(pid) === 0);
    strip.setPressed(
      'table',
      [...this.tables.values()].some((entry) => entry.shown),
    );
    strip.setPressed('zoom', this.zoomVeil !== null);
  }

  private useTool({ id, pressed }: ToolDetail): void {
    const pid = this.stripBoard();
    if (id === 'zoom') {
      if (pressed === true) this.armZoom();
      else this.disarmZoom();
    } else if (id === 'table') for (const key of [...this.tables.keys()]) this.showTable(pressed === true, key === '' ? undefined : key);
    else if (id === 'reset') this.fitAll();
    else if (pid !== null && id === 'pencil') this.pressPencil(pid);
    else if (pid !== null && id === 'select') this.board.setSelecting(pid, !this.board.selecting(pid));
    else if (pid !== null && id === 'undo') this.undoSketch(pid);
    else if (pid !== null && id === 'redo') this.redoSketch(pid);
    else if (pid !== null && id === 'clear') this.board.clear(pid);
    this.syncStrip();
  }

  private armZoom(): void {
    if (this.zoomVeil !== null || this.store === null) return;
    const veil = el('div', 'zoomveil');
    const box = el('div', 'zoombox');
    box.hidden = true;
    veil.append(box);
    let drag: { pointer: number; pid: string; bounds: DOMRect; x: number; y: number; to: [number, number] } | null = null;
    const inside = (b: DOMRect, x: number, y: number): [number, number] => [Math.min(Math.max(x, b.left), b.right), Math.min(Math.max(y, b.top), b.bottom)];
    const draw = () => {
      if (drag === null) return;
      const area = this.panelArea.getBoundingClientRect();
      const [x0, x1] = [Math.min(drag.x, drag.to[0]), Math.max(drag.x, drag.to[0])];
      const [y0, y1] = [Math.min(drag.y, drag.to[1]), Math.max(drag.y, drag.to[1])];
      Object.assign(box.style, { left: `${x0 - area.left}px`, top: `${y0 - area.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      box.hidden = false;
    };
    keepNextTap(veil);
    const start = (ev: RightPress) => {
      if (drag !== null) return;
      const hit = this.zoomTarget(ev.clientX, ev.clientY);
      if (hit === null) return;
      veil.setPointerCapture?.(ev.pointerId);
      drag = { pointer: ev.pointerId, pid: hit.pid, bounds: hit.bounds, x: ev.clientX, y: ev.clientY, to: [ev.clientX, ev.clientY] };
      draw();
    };
    veil.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      if (ev.button <= 0) start(ev);
    });
    veil.addEventListener('pointermove', (ev) => {
      if (drag === null || ev.pointerId !== drag.pointer) return;
      drag.to = inside(drag.bounds, ev.clientX, ev.clientY);
      draw();
    });
    const end = (ev: PointerEvent) => {
      if (drag === null || ev.pointerId !== drag.pointer) return;
      const done = drag;
      drag = null;
      if (ev.type === 'pointerup') {
        done.to = inside(done.bounds, ev.clientX, ev.clientY);
        this.zoomPanel(done.pid, [Math.min(done.x, done.to[0]), Math.min(done.y, done.to[1]), Math.max(done.x, done.to[0]), Math.max(done.y, done.to[1])]);
      }
      this.disarmZoom();
    };
    veil.addEventListener('pointerup', end);
    veil.addEventListener('pointercancel', end);
    veil.addEventListener('wheel', (ev) => ev.preventDefault(), { passive: false });
    this.zoomVeil = veil;
    this.startZoom = start;
    this.panelArea.append(veil);
    this.syncStrip();
  }

  private disarmZoom(): void {
    if (this.zoomVeil === null) return;
    this.zoomVeil.remove();
    this.zoomVeil = this.startZoom = null;
    this.syncStrip();
  }

  private zoomTarget(x: number, y: number): { pid: string; bounds: DOMRect } | null {
    for (const [pid, dom] of this.panelDom) {
      if (!dom.host.isConnected) continue;
      const target = dom.plot?.canvas ?? dom.body;
      const b = target.getBoundingClientRect();
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return { pid, bounds: b };
    }
    return null;
  }

  private zoomPanel(pid: string, [left, top, right, bottom]: [number, number, number, number]): void {
    if (right - left < 4 || bottom - top < 4) return;
    const dom = this.panelDom.get(pid);
    if (dom === undefined) return;
    if (dom.plot !== null) {
      const c = dom.plot.canvas.getBoundingClientRect();
      dom.plot.zoomBox(left - c.left, top - c.top, right - c.left, bottom - c.top);
    } else {
      const area = this.panelArea.getBoundingClientRect();
      const k = area.width > 0 ? this.panelArea.offsetWidth / area.width : 1;
      this.renderer?.zoomBox(pid, (left - area.left) * k, (top - area.top) * k, (right - area.left) * k, (bottom - area.top) * k);
    }
    this.invalidate();
  }

  private placeCorners(panels: Map<string, Rect>): void {
    let left: [string, Rect] | null = null;
    let right: [string, Rect] | null = null;
    for (const [pid, r] of panels) {
      if (!this.panelDom.has(pid) || this.squeezed(r)) continue;
      const higher = (than: Rect) => r.y < than.y - 0.5;
      const level = (than: Rect) => Math.abs(r.y - than.y) <= 0.5;
      if (left === null || higher(left[1]) || (level(left[1]) && r.x < left[1].x)) left = [pid, r];
      if (right === null || higher(right[1]) || (level(right[1]) && r.x + r.w > right[1].x + right[1].w)) right = [pid, r];
    }
    const was = this.stripPanel;
    this.stripPanel = left === null ? null : left[0];
    const host = left === null ? null : this.panelDom.get(left[0])!.host;
    if (host !== null && this.strip !== null && this.strip.parentNode !== host) {
      host.append(this.strip);
      for (const pid of [was, this.stripPanel]) {
        const dom = pid === null ? undefined : this.panelDom.get(pid);
        if (dom !== undefined) this.measureOverlay(pid!, dom);
      }
    }
    let low: [string, Rect] | null = null;
    for (const [pid, r] of panels) {
      if (!this.panelDom.has(pid) || this.squeezed(r)) continue;
      const below = (than: Rect) => r.y + r.h > than.y + than.h + 0.5;
      const level = (than: Rect) => Math.abs(r.y + r.h - (than.y + than.h)) <= 0.5;
      if (low === null || below(low[1]) || (level(low[1]) && r.x < low[1].x)) low = [pid, r];
    }
    const before = this.endPanel;
    this.endPanel = low === null ? null : low[0];
    for (const pid of before === this.endPanel ? [] : [before, this.endPanel]) {
      const dom = pid === null ? undefined : this.panelDom.get(pid);
      if (dom === undefined) continue;
      if (pid === this.endPanel) this.overlayObserver?.observe(dom.body);
      this.measureOverlay(pid!, dom);
    }
    const tools = right === null ? null : this.panelDom.get(right[0])!.tools;
    if (tools !== null && this.addButton.parentNode !== tools) {
      const focused = this.shadowRoot?.activeElement === this.addButton;
      tools.append(this.addButton);
      if (focused) this.addButton.focus();
    }
  }

  private buildAddButton(): HTMLButtonElement {
    const button = el('button', 'icon add');
    button.type = 'button';
    button.setAttribute('aria-label', 'Add panel');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.append(icon('plus'));
    attachTip(button, 'Add panel');
    button.addEventListener('pointerdown', stop);
    button.addEventListener('click', () => {
      if (this.asideBar?.removed === true) this.asideBar.removed = false;
      else if (this.rootRemoved()) this.restoreRoot();
      else
        this.openMenu(
          button,
          this.templates().map((t) => ({ label: t.label, run: () => this.addPanel(t) })),
        );
    });
    return button;
  }

  private restoreRoot(): void {
    const ratio = Number.isFinite(this.restoreRatio) ? this.restoreRatio : this.scene!.initial.layout.kind === 'split' ? this.scene!.initial.layout.ratio : 0.5;
    this.store!.update((s) => withLayout(s, withRatio(s.layout, '', ratio > 0 && ratio < 1 ? ratio : 0.5)));
    this.dispatchEvent(new CustomEvent('tycho-panel-added', { bubbles: true, composed: true }));
  }

  private addPanel(t: Template): void {
    this.store!.update((s) => withAdd(this.scene!, s, t, MAX_PANELS, (id) => this.isTall(id)));
  }

  private isTall(pid: string): boolean {
    const r = this.panelDom.get(pid)?.host.getBoundingClientRect();
    return r !== undefined && r.width < r.height;
  }

  private openMenu(anchor: HTMLElement, entries: MenuEntry[]): void {
    const menu = el('div', 'menu');
    menu.setAttribute('role', 'menu');
    const items = entries.map((e) => {
      const b = labelEl('button', undefined, e.label);
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      b.addEventListener('click', () => {
        this.closeMenu(true);
        e.run();
      });
      return b;
    });
    menu.append(...items);
    this.showMenu(anchor, menu, items);
  }

  private showMenu(anchor: HTMLElement, menu: HTMLElement, items: HTMLElement[], first = items[0]): void {
    const again = this.menu?.anchor === anchor;
    this.closeMenu(false);
    if (again) return;
    const closed = new AbortController();
    const { signal } = closed;
    menu.addEventListener('pointerdown', stop, { signal });
    menu.addEventListener(
      'keydown',
      (ev) => {
        const i = items.indexOf(this.shadowRoot!.activeElement as HTMLElement);
        const n = items.length;
        const go = (k: number) => items[((k % n) + n) % n]?.focus();
        if (ev.key === 'ArrowDown') go(i + 1);
        else if (ev.key === 'ArrowUp') go(i - 1);
        else if (ev.key === 'Home') go(0);
        else if (ev.key === 'End') go(n - 1);
        else if (ev.key === 'Escape' || ev.key === 'Tab') this.closeMenu(true);
        else if (ev.key !== 'Enter' || !ev.repeat) return;
        if (ev.key !== 'Tab') ev.preventDefault();
        ev.stopPropagation();
      },
      { signal },
    );
    this.root.appendChild(menu);
    placePopup(menu, anchor);
    anchor.setAttribute('aria-expanded', 'true');
    const outside = (ev: Event) => {
      const path = ev.composedPath();
      if (path.includes(menu) || path.includes(anchor)) return;
      this.closeMenu(true);
      const takesFocus = path.some((t) => t !== this && t instanceof HTMLElement && t.matches(FOCUSABLE));
      if (!takesFocus) ev.preventDefault();
    };
    window.addEventListener('pointerdown', outside, { capture: true, signal });
    const at = anchor.getBoundingClientRect();
    const scrolled = () => {
      const now = anchor.getBoundingClientRect();
      if (now.left !== at.left || now.top !== at.top) this.closeMenu(true);
    };
    for (const scroller of [window, this.root]) scroller.addEventListener('scroll', scrolled, { capture: true, passive: true, signal });
    window.addEventListener('resize', () => this.closeMenu(true), { signal });
    this.menu = {
      anchor,
      close: (focus) => {
        menu.remove();
        anchor.setAttribute('aria-expanded', 'false');
        closed.abort();
        if (focus) anchor.focus({ preventScroll: true });
      },
    };
    first?.focus();
  }

  private closeMenu(focus: boolean): void {
    const m = this.menu;
    this.menu = null;
    m?.close(focus);
  }

  private syncWidgets(): void {
    const store = this.store!;
    const scene = this.scene!;
    const st = store.state;
    const first = this.firstPanel();
    const tSec = this.time;
    this.syncSceneLegends();
    if (first !== null) {
      const scope: PanelScope = { scene, state: st, panel: st.panels[first]! };
      for (const w of this.sceneWidgets) {
        w.sync(scope);
        showInRange(w, tSec);
      }
      if (this.theme !== null) {
        for (const p of this.pickers) {
          p.sync(scope, this.theme);
          p.setTime(tSec);
        }
      }
    }
    const declaredCount = Object.keys(scene.panels).length;
    const choice = this.choice;
    for (const [pid, dom] of this.panelDom) {
      const panel = st.panels[pid];
      if (panel === undefined) continue;
      const scope: PanelScope = { scene, state: st, panel };
      for (const w of dom.widgets) {
        w.sync(scope);
        showInRange(w, tSec);
      }
      const declared = scene.panels[panel.panel]!;
      dom.close.hidden = Object.keys(st.panels).length < 2;
      if (isParameterPanel(declared)) {
        writeLabel(dom.handleLabel, declared.label ?? panel.panel);
        continue;
      }
      const frame = typeof declared.frame === 'string' ? declared.frame : String(this.panelValue(scope, declared.frame.input));
      const f = Object.hasOwn(scene.frames, frame) ? scene.frames[frame] : undefined;
      const frameLabel = f?.label ?? frame;
      const name = declared.label ?? panel.panel;
      writeLabel(dom.title, name);
      dom.title.hidden = declaredCount < 2 || name === '' || name === frameLabel;
      const vf = declared.frame;
      const framedBy = typeof vf === 'string' ? null : vf.input;
      if (choice !== null && dom.select !== null) {
        const value = String(this.panelValue(scope, choice.id));
        dom.select.value = value;
        writeLabel(dom.handleLabel, choice.def.labels?.[choice.def.values.indexOf(value)] ?? value);
        writeLabel(dom.meta, frameLabel);
        dom.meta.hidden =
          framedBy === choice.id ||
          (framedBy !== null &&
            (scene.controls ?? []).some(
              (c) => 'input' in c && c.kind !== 'points_2d' && c.input === framedBy && inputDef(scene, framedBy)?.scope === 'per_panel',
            ));
      } else {
        writeLabel(dom.handleLabel, frameLabel);
        dom.meta.hidden = true;
      }
      const camera = shownCamera(declared, panel);
      if (dom.camera !== null) {
        dom.camera.select.value = camera;
        setText(dom.camera.label, camera);
      }
      dom.hint.hidden = camera !== '3d';
    }
    this.playback?.channel?.set(st.clock.channel);
  }

  private panelValue(scope: PanelScope, id: string): InputValue {
    const v = inputDef(scope.scene, id);
    if (v === undefined) return '';
    const values = v.scope === 'per_panel' ? scope.panel.inputs : scope.state.inputs;
    return values !== undefined && Object.hasOwn(values, id) ? values[id]! : v.default;
  }

  private syncPanels(): void {
    const st = this.store!.state;
    this.board.keep();
    for (const pid of [...this.panelDom.keys()]) if (!Object.hasOwn(st.panels, pid)) this.removePanelDom(pid);
    for (const pid of Object.keys(st.panels)) {
      const dom = this.panelDom.get(pid);
      if (dom !== undefined && dom.panel === st.panels[pid]!.panel) continue;
      if (dom !== undefined) this.removePanelDom(pid);
      this.createPanelDom(pid, st.panels[pid]!);
    }
    this.plotViews.clear();
    this.syncPencils();
    this.placeTables();
  }

  private createPanelDom(pid: string, panel: ShownPanel): void {
    const scene = this.scene!;
    const declared = scene.panels[panel.panel]!;
    const plotted = isParameterPanel(declared) ? declared : null;
    const host = el('div', 'panel');
    host.dataset.id = pid;
    const body = el('div', 'pbody');
    const readouts = plotted !== null ? [] : (scene.readouts ?? []).filter((r) => r.place === 'panel').map((r) => buildReadout(r.parts, 'stack'));
    this.reserveReadouts(readouts);
    const preadout = el('div', 'preadout');
    preadout.append(...readouts.map((r) => r.root));
    const error = el('div', 'perror');
    const bars = el('div', 'cbars');
    bars.setAttribute('part', `colorbars colorbars-${panel.panel}`);
    const drop = el('div', 'drop');
    const dropLabel = el('span');
    drop.appendChild(dropLabel);
    drop.hidden = true;
    const follow = el('button', 'btn follow');
    follow.type = 'button';
    follow.append(icon('house'));
    if (this.kiosk) follow.setAttribute('aria-label', 'Reset view');
    else follow.append(el('span', undefined, 'Timeline view'));
    follow.title = this.kiosk ? 'Reset view' : "Back to the timeline's camera (F returns every panel)";
    follow.hidden = true;
    follow.addEventListener('pointerdown', stop);
    follow.addEventListener('click', () => this.fitPanel(pid));
    const hint = buildHint();
    hint.hidden = plotted !== null;
    body.append(preadout, error, bars, drop, follow, hint);
    body.addEventListener('pointerenter', () => (this.hovered = pid));
    body.addEventListener('pointerleave', () => {
      if (this.hovered === pid) this.hovered = null;
    });
    const dotClicked = plotted === null ? this.nameDots(pid, body) : () => false;
    body.addEventListener('dblclick', (ev) => {
      if (ev.ctrlKey || this.panelDom.get(pid)?.plot?.tapsOnly === true || dotClicked()) return;
      if (this.board.mode(pid) === 'off' || this.board.mode(pid) === 'show') this.fitPanel(pid);
    });
    if (!this.pageScroll || plotted !== null) keepNextTap(body);
    else {
      body.addEventListener('pointerdown', (ev) => {
        if (ev.pointerType === 'mouse') this.press(pid);
      });
      body.addEventListener('click', () => this.press(pid));
    }
    const header = el('div', 'pheader');
    const title = el('span', 't');
    const choice = plotted !== null ? null : this.choice;
    const handle = buildHandle('', choice !== null, choice === null ? [] : choice.def.values.map((value, i) => choice.def.labels?.[i] ?? value));
    handle.body.title = 'Drag onto an edge of another panel to place it, onto its center to swap';
    if (choice !== null && handle.select !== null) {
      const select = handle.select;
      select.setAttribute('aria-label', plainLabel(choice.label));
      choice.def.values.forEach((value, i) => {
        const o = el('option', undefined, plainLabel(choice.def.labels?.[i] ?? value));
        o.value = value;
        select.appendChild(o);
      });
      select.addEventListener('change', () => this.byControl(() => this.store!.update((s) => withInput(scene, s, choice.id, select.value, pid))));
    }
    const meta = el('span', 'm');
    title.hidden = meta.hidden = plotted !== null;
    const pc = el('span', 'pc mini');
    const widgets: Widget[] = [];
    const axes = plotted === null ? [] : ([plotted.x, plotted.y] as const).map((a) => (typeof a === 'string' ? null : a.input));
    axes.forEach((id, k) => {
      if (id === null || inputDef(scene, id)?.kind !== 'choice') return;
      const w = this.axisMenu(pid, id, k === 0 ? 'x' : 'y', k === 0 ? 'Horizontal axis' : 'Vertical axis');
      widgets.push(w);
      pc.appendChild(w.el);
    });
    for (const c of scene.controls ?? []) {
      if (c.kind === 'playback' || c.kind === 'action' || c.kind === 'views' || inputDef(scene, c.input)?.scope !== 'per_panel') continue;
      if ((choice !== null && c.kind === 'tabs' && c.input === choice.id) || axes.includes(c.input)) continue;
      const w = this.makeWidget(c, pid);
      if (w) {
        widgets.push(w);
        pc.appendChild(w.el);
      }
    }
    const home = iconButton(
      'house',
      'Reset view',
      `Reset view: ${plotted !== null ? (plotted.range === undefined ? 'show every member' : 'show the whole axes') : 'fit to what this panel displays'} (F resets every panel)`,
      'icon reset',
    );
    home.addEventListener('click', () => this.fitPanel(pid));
    let plot: ParameterPlot | null = null;
    if (plotted !== null) {
      const kept = this.plotViews.get(pid);
      plot = new ParameterPlot(
        {
          pick: (input, value) => this.byControl(() => this.store!.update((s) => withInput(scene, s, input, value))),
          tap: (x, y, hit) => this.dispatchEvent(new CustomEvent<TapDetail>('tycho-tap', { detail: { panel: pid, x, y, hit }, bubbles: true, composed: true })),
          invalidate: () => this.invalidate(),
        },
        home,
        kept?.panel === panel.panel ? kept.view : undefined,
      );
      body.prepend(plot.canvas);
    }
    const close = iconButton('x', 'Close panel', 'Close panel');
    close.addEventListener('click', () => this.store!.update((s) => withoutPanel(s, pid)));
    const camera = offersCameraSwitch(declared) ? buildCameraSwitch() : null;
    camera?.select.addEventListener('change', () => this.store!.update((s) => withCamera(scene, s, pid, camera.select.value as CameraName)));
    const sun =
      plotted === null && scene.light !== undefined
        ? iconButton('sun', 'Toward the light', 'Turn the camera to the light and follow it. Press again to turn back', 'icon sun')
        : null;
    sun?.setAttribute('aria-pressed', 'false');
    sun?.addEventListener('click', () => {
      this.renderer?.toggleSun(pid);
      this.invalidate();
    });
    const tools = el('span', 'tools');
    tools.append(...[sun, camera?.root ?? null].filter((b) => b !== null), home, close);
    header.append(title, handle.root, meta, pc, el('span', 'sp'), tools);
    header.addEventListener('pointerdown', (ev) => this.startDrag(ev, { kind: 'panel', id: pid }, header, handle.root));
    keepNextTap(header);
    host.append(body, header);
    this.panelsEl.appendChild(host);
    this.panelDom.set(pid, {
      host,
      body,
      header,
      title,
      handle: handle.root,
      handleLabel: handle.label,
      select: handle.select,
      meta,
      camera,
      hint,
      sun,
      tools,
      close,
      readouts,
      preadout,
      error,
      follow,
      drop,
      dropLabel,
      bars,
      barDom: [],
      barsFor: null,
      widgets,
      panel: panel.panel,
      plot,
      plotError: '',
    });
    this.placeLegend(pid);
    if (plot === null) {
      this.renderer?.bind(pid, body);
      this.board.attach(pid, body);
    }
    this.observeOverlay(this.panelDom.get(pid)!);
  }

  private axisMenu(pid: string, id: string, name: string, label: string): Widget {
    const scene = this.scene!;
    const def = inputDef(scene, id) as Choice;
    const select = el('select');
    select.setAttribute('aria-label', label);
    select.title = label;
    def.values.forEach((value, i) => {
      const o = el('option', undefined, plainLabel(def.labels?.[i] ?? value));
      o.value = value;
      select.appendChild(o);
    });
    select.addEventListener('change', () => this.byControl(() => this.store!.update((s) => withInput(scene, s, id, select.value, pid))));
    const field = el('label', 'field');
    field.append(el('span', 'k', name), withChevron(select));
    field.addEventListener('pointerdown', stop);
    return { el: field, sync: (scope) => void (select.value = String(this.panelValue(scope, id))) };
  }

  private syncPlot(pid: string, dom: PanelDom): boolean {
    const scene = this.scene!;
    const state = this.store!.state;
    const panel = state.panels[pid];
    if (dom.plot === null || panel === undefined || this.theme === null) return false;
    const declared = scene.panels[panel.panel]!;
    if (!isParameterPanel(declared)) return false;
    let data: PlotData | null = null;
    dom.plotError = '';
    try {
      data = plotData({ scene, state, panel }, declared, this.geometry!.sets, this.theme);
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      dom.plotError = e.message;
    }
    dom.plot.set(data, this.theme);
    return this.syncBars(pid, dom, data?.colorbars ?? []);
  }

  private observeOverlay(dom: PanelDom): void {
    this.overlayObserver?.observe(dom.header);
    this.overlayObserver?.observe(dom.bars);
    this.overlayObserver?.observe(dom.preadout);
    this.overlayObserver?.observe(dom.hint);
    if (dom.plot !== null) this.overlayObserver?.observe(dom.body);
  }

  private fitHints(): void {
    const parts = this.sceneLegends.map(({ legend }) => legend.getBoundingClientRect());
    for (const dom of this.panelDom.values()) {
      const hint = dom.hint.getBoundingClientRect();
      const covering =
        hint.width > 0 &&
        [...parts, ...[...dom.preadout.children].map((part) => part.getBoundingClientRect())].some(
          (r) => r.width > 0 && r.left < hint.right && hint.left < r.right && r.top < hint.bottom && hint.top < r.bottom,
        );
      if (dom.hint.hasAttribute('data-covering') !== covering) dom.hint.toggleAttribute('data-covering', covering);
    }
  }

  private fitLegendRooms(): void {
    const area = this.panelArea.getBoundingClientRect();
    const scale = this.panelArea.offsetHeight > 0 ? area.height / this.panelArea.offsetHeight : 1;
    const gap = LEGEND_GAP_PX * scale;
    const fit = (legend: TychoLegendElement, dom: PanelDom, edge: 'top' | 'middle' | 'bottom', at: number) => {
      const l = legend.getBoundingClientRect();
      const body = dom.body.getBoundingClientRect();
      let top = (dom.header.offsetHeight > 0 ? Math.max(body.top, dom.header.getBoundingClientRect().bottom) : body.top) + gap;
      if (this.strip !== null && this.strip.parentElement === dom.host && this.strip.offsetWidth > 0) {
        const s = this.strip.getBoundingClientRect();
        if (s.left < l.right && l.left < s.right) top = Math.max(top, s.top + ONE_ROW_STRIP_PX * scale + gap);
      }
      const bottom = body.bottom - gap;
      const room = edge === 'bottom' ? at - top : edge === 'top' ? bottom - at : 2 * Math.min(at - top, bottom - at);
      const value = `${Math.max(0, Math.floor(room / scale))}px`;
      if (legend.style.getPropertyValue('--legend-room') !== value) legend.style.setProperty('--legend-room', value);
    };
    for (const [pid, dom] of this.panelDom) {
      const legend = this.panelLegends.get(dom.preadout);
      if (legend !== undefined && this.legends.has(pid)) fit(legend, dom, 'bottom', legend.getBoundingClientRect().bottom);
    }
    for (const { legend, overlay } of this.sceneLegends) {
      const base = overlay.baseline ?? 'top';
      const edge = base === 'bottom' || base === 'alphabetic' ? 'bottom' : base === 'middle' ? 'middle' : 'top';
      const at = area.top + overlay.at[1] * area.height;
      const l = legend.getBoundingClientRect();
      const x = (l.left + l.right) / 2;
      const doms = [...this.panelDom.values()];
      const under = doms.find((d) => {
        const b = d.body.getBoundingClientRect();
        return b.left <= x && x <= b.right && b.top <= at && at <= b.bottom;
      });
      const first = this.firstPanel();
      const dom = under ?? (first === null ? undefined : this.panelDom.get(first));
      if (dom !== undefined) fit(legend, dom, edge, at);
    }
  }

  private placeTables(): void {
    for (const [key, entry] of this.tables) {
      const pid = key === '' ? (this.firstPanel() ?? '') : key;
      const dom = this.panelDom.get(pid);
      if (dom === undefined) continue;
      if (entry.table.parentElement !== dom.host) dom.host.appendChild(entry.table);
      entry.table.hidden = !entry.shown;
      const strip = dom.host.querySelector<HTMLElement>('[data-tool-strip]');
      const box = dom.host.getBoundingClientRect();
      const at = strip?.getBoundingClientRect();
      let room = 0;
      for (const legend of [this.panelLegends.get(dom.preadout), ...this.sceneLegends.map((s) => s.legend)]) {
        const r = legend?.getBoundingClientRect();
        const lowerLeft = r !== undefined && r.width > 0 && r.right > box.left && r.left < box.left + box.width / 2 && r.bottom > box.top + box.height / 2;
        if (lowerLeft && r.top < box.bottom) room = Math.max(room, r.right - box.left + 6);
      }
      const end = pid === this.endPanel && this.footerEnd.parentElement === this.panelArea ? box.bottom - this.footerEnd.getBoundingClientRect().top + 6 : 0;
      entry.table.clearance =
        at === undefined || at.width === 0
          ? { top: 0, left: 0, legend: room, end }
          : { top: at.bottom - box.top + 6, left: at.right - box.left + 6, legend: room, end };
    }
  }

  private measureOverlay(pid: string, dom: PanelDom): void {
    const end = pid === this.endPanel && this.footerEnd.parentElement === this.panelArea ? this.footerEnd : null;
    let endRoom = 0;
    let endBox: [number, number, number, number] | null = null;
    if (end !== null) {
      const stack = dom.preadout.offsetWidth > 0 ? dom.preadout.offsetLeft + dom.preadout.offsetWidth + 8 : 8;
      const beside = dom.body.clientWidth - stack - 8;
      const lifted = dom.preadout.offsetHeight > 0 && beside < FEWEST_PX_BESIDE_READOUTS;
      const bottom = lifted ? dom.body.clientHeight - dom.preadout.offsetTop + 6 : 6;
      const width = `${lifted ? dom.body.clientWidth - 16 : beside}px`;
      if (end.style.getPropertyValue('--end-bottom') !== `${bottom}px`) end.style.setProperty('--end-bottom', `${bottom}px`);
      if (end.style.getPropertyValue('--end-width') !== width) end.style.setProperty('--end-width', width);
      const area = this.panelArea.getBoundingClientRect();
      const scale = area.width > 0 ? this.panelArea.offsetWidth / area.width : 1;
      const right = `${Math.round((area.right - dom.body.getBoundingClientRect().right) * scale) + 8}px`;
      if (end.style.getPropertyValue('--end-right') !== right) end.style.setProperty('--end-right', right);
      endRoom = bottom + end.offsetHeight + 6;
      const body = dom.body.getBoundingClientRect();
      for (const shown of [...end.children].flatMap((e) => (e instanceof HTMLSlotElement ? e.assignedElements() : [e]))) {
        const r = shown.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const box: [number, number, number, number] = [r.left - body.left - 2, r.top - body.top - 2, r.right - body.left + 2, r.bottom - body.top + 2];
        endBox = endBox === null ? box : [Math.min(endBox[0], box[0]), Math.min(endBox[1], box[1]), Math.max(endBox[2], box[2]), Math.max(endBox[3], box[3])];
      }
    }
    if (dom.body.style.getPropertyValue('--end-room') !== `${endRoom}px`) dom.body.style.setProperty('--end-room', `${endRoom}px`);
    if (this.tables.size > 0) this.placeTables();
    const header = dom.header.offsetHeight;
    const value = `${header}px`;
    const strip = this.strip !== null && this.strip.parentElement === dom.host ? this.strip : null;
    const readouts = dom.preadout.offsetHeight > 0 ? dom.body.offsetTop + dom.preadout.offsetTop - 6 : dom.host.clientHeight;
    strip?.fit(Math.min(dom.host.clientHeight, readouts) - header - 12);
    const inset = strip === null || strip.offsetWidth === 0 ? 0 : strip.offsetLeft + strip.offsetWidth - dom.body.offsetLeft;
    if (dom.host.style.getPropertyValue('--header-height') !== value) dom.host.style.setProperty('--header-height', value);
    const bars = dom.bars;
    bars.classList.toggle('tight', bars.clientHeight < MIN_COLORBAR_ROOM);
    let height = 0;
    for (const c of bars.children) height = Math.max(height, (c as HTMLElement).offsetHeight);
    if (dom.plot !== null) {
      const column = height > 0 ? dom.barDom[0]!.grad.parentElement! : null;
      const end = column === null ? undefined : bars.offsetLeft + column.offsetLeft;
      return dom.plot.place(dom.body.clientWidth, dom.body.clientHeight, header, inset, end, endRoom);
    }
    const width = bars.offsetWidth;
    const right = dom.body.clientWidth - bars.offsetLeft - width;
    const readout = Math.max(endRoom, dom.preadout.offsetHeight > 0 ? dom.body.clientHeight - dom.preadout.offsetTop : 0);
    this.renderer?.setClearance(pid, {
      header,
      readout,
      strip: inset,
      bars: height > 0 && width > 0 ? { right, top: bars.offsetTop, width, height } : null,
      end: endBox,
    });
  }

  private placeLegend(pid: string): void {
    const dom = this.panelDom.get(pid);
    if (dom === undefined) return;
    const set = this.legends.get(pid);
    let legend = this.panelLegends.get(dom.preadout);
    if (set === undefined) {
      legend?.remove();
      this.panelLegends.delete(dom.preadout);
      return;
    }
    if (legend === undefined) {
      legend = document.createElement('tycho-legend') as TychoLegendElement;
      legend.panel = pid;
      legend.picture = this.twin !== null;
      legend.addEventListener('pointerdown', stop);
      legend.addEventListener('wheel', stop);
      legend.addEventListener('tycho-legend-collapse', (ev) => {
        const kept = this.legends.get(pid);
        if (kept !== undefined) kept.collapsed = (ev as CustomEvent<{ collapsed: boolean }>).detail.collapsed;
      });
      legend.addEventListener('tycho-legend-toggle', (ev) => {
        const { id, hidden } = (ev as CustomEvent<{ id: string; hidden: boolean }>).detail;
        queueMicrotask(() => {
          const entry = this.legends.get(pid)?.entries.find((e) => e.id === id);
          if (entry !== undefined && !ev.defaultPrevented) entry.hidden = hidden;
        });
      });
      dom.preadout.prepend(legend);
      this.panelLegends.set(dom.preadout, legend);
    }
    legend.entries = set.entries;
    legend.collapsed = set.collapsed;
  }

  private buildSceneLegends(): void {
    const scene = this.scene!;
    (scene.overlays ?? []).forEach((overlay) => {
      if (overlay.kind !== 'legend') return;
      const legend = document.createElement('tycho-legend') as TychoLegendElement;
      legend.picture = this.twin !== null;
      legend.collapsed = onPhone();
      const [fx, fy] = overlay.at;
      const align = overlay.align ?? 'center';
      const base = overlay.baseline ?? 'top';
      const st = legend.style;
      if (align === 'end') st.right = `${100 * (1 - fx)}%`;
      else st.left = `${100 * fx}%`;
      if (base === 'bottom' || base === 'alphabetic') st.bottom = `${100 * (1 - fy)}%`;
      else st.top = `${100 * fy}%`;
      if (align === 'center' || base === 'middle') st.transform = `translate(${align === 'center' ? -50 : 0}%, ${base === 'middle' ? -50 : 0}%)`;
      if (overlay.size !== undefined) st.fontSize = `${overlay.size}px`;
      legend.addEventListener('pointerdown', stop);
      legend.addEventListener('wheel', stop);
      legend.addEventListener('tycho-legend-remove', (ev) => {
        const found = this.groupEntry((ev as CustomEvent<LegendRemoveDetail>).detail.id);
        if (found === null) return;
        ev.stopPropagation();
        const detail: LegendRemoveDetail = { panel: '', id: found.entry.id };
        this.dispatchEvent(new CustomEvent('tycho-legend-remove', { detail, bubbles: true, composed: true }));
      });
      legend.addEventListener('tycho-legend-toggle', (ev) => {
        const { id, hidden } = (ev as CustomEvent<{ id: string; hidden: boolean }>).detail;
        const found = this.groupEntry(id);
        if (found !== null) {
          ev.stopPropagation();
          const detail: LegendToggleDetail = { panel: '', id: found.entry.id, hidden };
          if (this.dispatchEvent(new CustomEvent('tycho-legend-toggle', { detail, bubbles: true, composed: true, cancelable: true })))
            found.entry.hidden = hidden;
          else ev.preventDefault();
          return;
        }
        const toggle = overlay.entries[Number(id)]?.toggle;
        queueMicrotask(() => {
          if (toggle !== undefined && !ev.defaultPrevented) this.byControl(() => this.store!.update((s) => withInput(scene, s, toggle, !hidden)));
        });
      });
      this.panelArea.appendChild(legend);
      this.overlayObserver?.observe(legend);
      this.sceneLegends.push({ legend, overlay });
    });
    this.syncSceneLegends();
  }

  private syncSceneLegends(): void {
    this.fillSceneLegends(() => true);
    this.fadeSceneLegends();
  }

  private fillSceneLegends(which: (overlay: (typeof this.sceneLegends)[number]['overlay']) => boolean): void {
    const first = this.firstPanel();
    if (this.sceneLegends.length === 0 || first === null || this.theme === null) return;
    const scene = this.scene!;
    const st = this.store!.state;
    const scope: PanelScope = { scene, state: st, panel: st.panels[first]! };
    const theme = this.theme;
    const s = this.time;
    const color = (c: unknown) => (typeof c === 'string' ? themed(c, theme) : undefined);
    for (const { legend, overlay } of this.sceneLegends) {
      if (!which(overlay)) continue;
      legend.style.color = color(overlay.color) ?? '';
      legend.columns = overlay.columns ?? overlay.entries.length;
      legend.handleLength = overlay.handle_length ?? null;
      legend.handlePad = overlay.handle_pad ?? null;
      legend.columnSpacing = overlay.column_spacing ?? 2;
      legend.entries = overlay.entries.map((e, i): LegendEntry => {
        const out: LegendEntry = {
          id: String(i),
          label: typeof e.label === 'string' ? e.label : e.label.flatMap((p) => labelRuns(typeof p === 'string' ? p : 'sub' in p ? p.sub : p.sup)),
        };
        if (e.line !== undefined) out.line = { ...e.line, color: color(e.line.color), dash: e.line.dash as [number, number] | undefined };
        const m = e.marker;
        if (m !== undefined)
          out.marker = {
            shape: m.shape,
            color: color(m.color),
            edge: color(m.edge),
            size: m.size === undefined ? undefined : sizeAt(m.size, s, 0),
            edgeWidth: m.edge_width === undefined ? undefined : sizeAt(m.edge_width, s, 0),
            opacity: opacityAt(m.opacity, s),
          };
        if (e.colors !== undefined) out.colors = e.colors.map((c) => themed(c, theme));
        if (e.colormap !== undefined) out.colormap = { name: chosenColormap(e.colormap, theme) };
        if (e.toggle === undefined) out.fixed = true;
        else out.hidden = inputValue(scope, e.toggle) === false;
        if (!entryListed(scene, st, e)) out.absent = true;
        return out;
      });
      if (overlay === this.sceneLegends[0]!.overlay)
        for (const [group, entries] of this.legendGroups) legend.entries = [...legend.entries, ...entries.map((e) => ({ ...e, id: `${group}\n${e.id}` }))];
    }
  }

  private fadeSceneLegends(): void {
    const s = this.time;
    for (const { legend, overlay } of this.sceneLegends) {
      const opacity = String(opacityAt(overlay.opacity, s));
      if (legend.style.opacity !== opacity) legend.style.opacity = opacity;
    }
    this.fillSceneLegends((overlay) =>
      overlay.entries.some((e) => e.marker !== undefined && [e.marker.size, e.marker.edge_width, e.marker.opacity].some((v) => typeof v === 'object')),
    );
  }

  private removePanelDom(pid: string): void {
    const dom = this.panelDom.get(pid);
    if (!dom) return;
    if (this.pressed === pid) this.release();
    if (dom.plot === null) {
      this.renderer?.bind(pid, null);
      this.board.detach(pid);
    }
    for (const part of [dom.header, dom.bars, dom.preadout, dom.hint, dom.body]) this.overlayObserver?.unobserve(part);
    dom.host.remove();
    this.panelDom.delete(pid);
  }

  private layoutDom(q?: number): void {
    if (this.store === null) return;
    const { w, h } = this.panelAreaSize;
    const at = q ?? this.heldProgress ?? this.store.frame / this.scene!.clock.frame_count;
    const tiles = tile(layoutAt(this.store.state.layout, at * timelineSeconds(this.scene!.clock)), { x: 0, y: 0, w, h }, GUTTER);
    for (const [pid, r] of tiles.panels) {
      const dom = this.panelDom.get(pid);
      if (!dom) continue;
      Object.assign(dom.host.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, display: this.squeezed(r) ? 'none' : '' });
    }
    this.placeCorners(tiles.panels);
    this.asideChanged();
    const seconds = at * timelineSeconds(this.scene!.clock);
    const written = new Map(tile(layoutAt(this.scene!.initial.layout, seconds), { x: 0, y: 0, w, h }, GUTTER).gutters.map((g) => [g.path, g]));
    const seen = new Set<string>();
    for (const g of tiles.gutters) {
      seen.add(g.path);
      let gutter = this.gutterDom.get(g.path);
      if (!gutter) {
        const path = g.path;
        const divider = document.createElement('tycho-divider');
        divider.setAttribute('aria-label', 'Size of the panels');
        divider.addEventListener('input', () => {
          const extent = Number(divider.dataset.extent);
          if (extent > 0) this.store!.update((s) => withLayout(s, withRatio(s.layout, path, divider.value / extent)));
        });
        divider.addEventListener('tycho-panel-removed', () => {
          const layout = this.store!.state.layout;
          this.restoreRatio = layout.kind === 'split' ? layout.ratio : NaN;
          this.store!.update((s) => withLayout(s, withRatio(s.layout, path, 1)));
        });
        gutter = { band: el('div', 'gutter'), divider };
        gutter.band.appendChild(divider);
        this.gutterDom.set(g.path, gutter);
        this.panelsEl.appendChild(gutter.band);
      }
      const { band, divider } = gutter;
      band.className = `gutter ${g.dir}`;
      Object.assign(band.style, { left: `${g.rect.x}px`, top: `${g.rect.y}px`, width: `${g.rect.w}px`, height: `${g.rect.h}px` });
      const row = g.dir === 'row';
      const extent = Math.max(1, (row ? g.outer.w : g.outer.h) - GUTTER);
      divider.dataset.extent = String(extent);
      divider.setAttribute('orientation', row ? 'vertical' : 'horizontal');
      if (g.path === '' && this.hasAttribute('collapsible')) {
        divider.setAttribute('collapsible', 'end');
        divider.extent = extent;
      } else divider.removeAttribute('collapsible');
      if (divider.tabIndex !== (this.kiosk ? -1 : 0)) divider.tabIndex = this.kiosk ? -1 : 0;
      const start = written.get(g.path);
      const before = (r: Rect, o: Rect) => (row ? r.x - o.x : r.y - o.y);
      Object.assign(divider, {
        min: Math.round(SMALLEST_SHARE * extent),
        max: Math.round((1 - SMALLEST_SHARE) * extent),
        default: start?.dir === g.dir ? before(start.rect, start.outer) : Math.round(extent / 2),
      });
      divider.value = before(g.rect, g.outer);
    }
    for (const [path, { band }] of [...this.gutterDom]) {
      if (seen.has(path)) continue;
      band.remove();
      this.gutterDom.delete(path);
    }
  }

  private syncBars(pid: string, dom: PanelDom, bars: Colorbar[] = this.renderer!.colorbars(pid)): boolean {
    const scene = this.scene!;
    const changed = dom.barDom.length !== bars.length;
    if (changed) {
      dom.barDom = bars.map(() => this.makeBar(pid));
      dom.bars.replaceChildren(...dom.barDom.map((d) => d.root));
    }
    const panel = this.store!.state.panels[pid];
    const declared = panel === undefined ? undefined : scene.panels[panel.panel];
    bars.forEach((b, i) => {
      const d = dom.barDom[i]!;
      writeLabel(d.title, b.label);
      if (d.gradient !== b.gradient) {
        d.gradient = b.gradient;
        d.grad.style.background = b.gradient;
      }
      const [lo, hi] = barEnds(b.lo, b.hi);
      setText(d.hi, hi);
      setText(d.lo, lo);
      d.range = [b.lo, b.hi];
      d.band.hidden = b.band === null;
      if (b.band !== null) {
        d.band.style.bottom = `${(100 * b.band[0]).toFixed(2)}%`;
        d.band.style.height = `${(100 * (b.band[1] - b.band[0])).toFixed(2)}%`;
      }
      d.link = declared === undefined || isParameterPanel(declared) ? null : colorbarLink(scene, declared, b.label);
      d.seek = d.link === null ? (b.seek ?? null) : null;
      const value = d.link === null ? null : (this.panelValue({ scene, state: this.store!.state, panel: panel! }, d.link.input) as number);
      const marker = value === null ? b.marker : b.hi === b.lo ? 0.5 : Math.min(1, Math.max(0, (value - b.lo) / (b.hi - b.lo)));
      if (d.seek === null) placeMark(d, marker);
      else d.placed = null;
      const g = d.grad;
      g.classList.toggle('live', d.link !== null || d.seek !== null);
      if ((d.link === null || value === null) && d.seek === null) {
        for (const a of ['role', 'tabindex', 'aria-orientation', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext', 'title'])
          g.removeAttribute(a);
        return;
      }
      g.setAttribute('role', 'slider');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-orientation', 'vertical');
      g.setAttribute('aria-label', plainLabel(d.link?.label ?? b.label));
      g.setAttribute('aria-valuemin', String(b.lo));
      g.setAttribute('aria-valuemax', String(b.hi));
      if (d.seek !== null) {
        g.title = 'Drag or click to move the clock to the nearest time at this value';
        return;
      }
      g.setAttribute('aria-valuenow', String(value));
      g.setAttribute('aria-valuetext', formatNumber(value!));
      g.title = `Drag or click to set ${plainLabel(d.link!.label)}`;
    });
    return changed;
  }

  private makeBar(pid: string): BarDom {
    const root = el('div', 'cbar');
    const title = el('div', 'cbar-t');
    const body = el('div', 'cbar-b');
    const grad = el('div', 'cbar-g');
    const band = el('span', 'cbar-k');
    const mark = el('i');
    grad.append(band, mark);
    const ticks = el('div', 'cbar-n');
    const hi = el('span');
    const lo = el('span');
    ticks.append(hi, lo);
    body.append(ticks, grad);
    root.append(title, body);
    const d: BarDom = { root, title, grad, band, mark, hi, lo, gradient: '', range: [0, 1], link: null, seek: null, placed: null };
    const drag: FollowOptions = { periodic: true, jump: false, came: 0 };
    const set = oncePerFrame((t: number) => (d.link !== null ? this.setFromBar(d, t) : this.seekFromBar(d, t, drag)));
    grad.addEventListener('pointerdown', (ev) => {
      if ((d.link === null && d.seek === null) || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      grad.focus({ focusVisible: false });
      grad.setPointerCapture(ev.pointerId);
      [drag.jump, drag.came] = [true, 0];
      if (d.seek !== null) this.pause();
      const at = (e: PointerEvent) => {
        const h = grad.clientHeight;
        set(h > 0 ? (grad.getBoundingClientRect().top + grad.clientTop + h - e.clientY) / h : 0);
      };
      at(ev);
      follow(
        grad,
        (e) => {
          drag.jump = false;
          at(e);
        },
        () => {},
      );
    });
    keepNextTap(grad);
    grad.addEventListener('dblclick', stop);
    grad.addEventListener('keydown', (ev) => {
      if (d.link === null && d.seek === null) return;
      const by = barStep(ev.key);
      if (by === undefined) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (d.link !== null) return this.stepBar(pid, d, by);
      const frame = this.store!.frame;
      this.step(Math.min(Math.max(by, -frame), this.scene!.clock.frame_count - 1 - frame));
    });
    return d;
  }

  private barStops(pid: string, link: ColorbarLink): number[] {
    const st = this.store!.state;
    const panel = st.panels[pid];
    if (panel === undefined) return [];
    const control = { kind: 'slider' as const, input: link.input, label: link.label, domain: link.domain };
    return sliderStops({ scene: this.scene!, state: st, panel }, this.geometry!.sets, control);
  }

  private setFromBar(d: BarDom, t: number): void {
    if (d.link === null) return;
    const value = barValue(d.range[0], d.range[1], t);
    const input = d.link.input;
    this.byControl(() => this.store!.update((s) => withInput(this.scene!, s, input, value)));
  }

  private trackBar(d: BarDom, q: number): void {
    const seek = d.seek!;
    const set = this.geometry!.sets.get(seek.set);
    const tc = this.geometry!.readings(seek.set, this.store!.state.clock.channel).clocks[seek.trajectory];
    if (tc === undefined || !set.hasChannel(seek.channel)) return placeMark(d, null);
    const [lo, hi] = d.range;
    const value = channelAtReading(set, tc, seek.trajectory, seek.channel, this.scene!.clock, q);
    placeMark(d, hi === lo ? 0.5 : Math.min(1, Math.max(0, (value - lo) / (hi - lo))));
    const text = formatNumber(value);
    if (d.grad.getAttribute('aria-valuetext') === text) return;
    d.grad.setAttribute('aria-valuenow', String(value));
    d.grad.setAttribute('aria-valuetext', text);
  }

  private seekFromBar(d: BarDom, t: number, drag: FollowOptions): void {
    const scene = this.scene;
    const seek = d.seek;
    if (seek === null || scene === null || this.store === null || this.geometry === null) return;
    const [lo, hi] = d.range;
    const set = this.geometry.sets.get(seek.set);
    const tc = this.geometry.readings(seek.set, this.store.state.clock.channel).clocks[seek.trajectory];
    if (tc === undefined || !set.hasChannel(seek.channel)) return;
    const n = scene.clock.frame_count;
    const valueAt = (k: number) => channelAtReading(set, tc, seek.trajectory, seek.channel, scene.clock, k / n);
    this.seekFrame(followValue(valueAt, n, this.store.frame, barValue(lo, hi, t), drag));
  }

  private stepBar(pid: string, d: BarDom, by: number): void {
    if (d.link === null) return;
    const stops = this.barStops(pid, d.link);
    const st = this.store!.state;
    if (stops.length === 0 || st.panels[pid] === undefined) return;
    const value = this.panelValue({ scene: this.scene!, state: st, panel: st.panels[pid]! }, d.link.input) as number;
    const next = stepStop(
      [...new Set([d.range[0], ...stops, d.range[1]])].sort((x, y) => x - y),
      value,
      by,
    );
    if (next === undefined) return;
    const input = d.link.input;
    this.byControl(() => this.store!.update((s) => withInput(this.scene!, s, input, next)));
  }

  private startDrag(ev: PointerEvent, payload: DragPayload, capture: HTMLElement, handle: HTMLElement): void {
    if (ev.button !== 0 || this.store === null) return;
    ev.preventDefault();
    this.closeMenu(false);
    this.endDrag?.();
    const sx = ev.clientX;
    const sy = ev.clientY;
    const shadow = this.shadowRoot!;
    let ghost: HTMLElement | null = null;
    let target: { id: string; zone: DropZone } | null = null;
    capture.setPointerCapture(ev.pointerId);
    const clear = () => {
      for (const d of this.panelDom.values()) d.drop.hidden = true;
    };
    const move = (e: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(e.clientX - sx, e.clientY - sy) < 4) return;
        ghost = handle.cloneNode(true) as HTMLElement;
        ghost.classList.add('ghost');
        this.root.appendChild(ghost);
        handle.classList.add('source');
        this.root.classList.add('dragging');
      }
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
      clear();
      target = null;
      const under = shadow.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const host = under?.closest('.panel') as HTMLElement | null;
      if (!host) return;
      const id = host.dataset.id!;
      if (payload.id === id) return;
      const dom = this.panelDom.get(id);
      if (!dom) return;
      const r = dom.host.getBoundingClientRect();
      const zone = zoneFor(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      target = { id, zone };
      dom.drop.hidden = false;
      dom.drop.style.inset =
        zone === 'left' ? '0 50% 0 0' : zone === 'right' ? '0 0 0 50%' : zone === 'top' ? '0 0 50% 0' : zone === 'bottom' ? '50% 0 0 0' : '0';
      setText(dom.dropLabel, dropText(zone));
    };
    this.endDrag = follow(capture, move, (released) => {
      this.endDrag = null;
      clear();
      const dragged = ghost !== null;
      ghost?.remove();
      handle.classList.remove('source');
      this.root.classList.remove('dragging');
      if (released && dragged && target) this.dropOn(target.id, target.zone, payload);
    });
  }

  private dropOn(targetId: string, zone: DropZone, payload: DragPayload): void {
    const scene = this.scene!;
    this.store!.update((st) => withDrop(scene, st, targetId, zone, payload, MAX_PANELS));
  }
}

/**
 * Registers TychoViewerElement as the custom element `tag`, for a page on which the default name is taken, and the shared parts of the pages, e.g.
 * TychoObjectMenuElement as `<tycho-object-menu>`. Either bundle calls it with the default name. A name that is taken is left as it is, and nothing is
 * registered without custom elements.
 */
export function define(tag = 'tycho-viewer'): void {
  defineSlider();
  defineClock();
  defineDivider();
  defineUnits();
  defineHistoryButtons();
  defineMemberCount();
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('tycho-tool-strip')) customElements.define('tycho-tool-strip', TychoToolStripElement);
  if (!customElements.get('tycho-legend')) customElements.define('tycho-legend', TychoLegendElement);
  if (!customElements.get('tycho-object-menu')) customElements.define('tycho-object-menu', TychoObjectMenuElement);
  if (!customElements.get('tycho-settings')) customElements.define('tycho-settings', TychoSettingsElement);
  if (!customElements.get('tycho-readouts')) customElements.define('tycho-readouts', TychoReadoutsElement);
  if (!customElements.get('tycho-tip')) customElements.define('tycho-tip', TychoTipElement);
  if (!customElements.get('tycho-info')) customElements.define('tycho-info', TychoInfoElement);
  if (!customElements.get('tycho-table')) customElements.define('tycho-table', TychoTableElement);
  if (!customElements.get('tycho-member-strip')) customElements.define('tycho-member-strip', TychoMemberStripElement);
  if (!customElements.get('tycho-manifolds')) customElements.define('tycho-manifolds', TychoManifoldsElement);
  if (!customElements.get(tag)) customElements.define(tag, TychoViewerElement);
}
