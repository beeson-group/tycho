/**
 * <tycho-viewer>, the embeddable element of the TyCHO runtime.
 *
 * Attributes:
 *   scene     URL of scene.tys, or a CSS selector of a block that holds it
 *   data      URL of data.tyd, or a CSS selector of a block that holds it
 *   theme     `dark` or `light`, a built-in palette that replaces the scene's theme, followed when it changes
 *   autoplay  plays as soon as the scene is loaded and the element is visible
 *   kiosk     hides every control and plays as `autoplay` does, for a slide
 *   minimal   hides the Add panel group, the icons and the camera switch of the panel headers, the frame and rate readouts, the View
 *             group, and Export, for a slide on which the controls of the scene are still worked by hand. With the value `panels`, the
 *             Add panel group, the icons, and the camera switch stay, for a slide on which panels are added by hand. With the value
 *             `slide`, the View group (home and reset buttons) stays while playback speed and step navigation are hidden.
 *   noexport  leaves the Export video capsule out of the footer, followed when it changes. The method `exportVideo` stays.
 *   board     the id of a declared panel with a 2d camera. Every panel that shows it has a pencil button in its header, with which
 *             the person at the page enters and leaves the mode `sketch` of its board. The pencil stays under `minimal`.
 *
 * A block is a `<script type="application/octet-stream">` with base64 text, and `data-encoding="base64"` is the default and the
 * only encoding. Each file is taken from the viewer's own child block marked `data-tycho="scene"` or `data-tycho="data"`, else from
 * its attribute, else from the block with the id `tycho-scene` or `tycho-data`, as on a page written by an older version. The
 * clock is not started by `autoplay` or `kiosk` under `prefers-reduced-motion: reduce`.
 *
 * Methods for a presentation that steps through a scene (rule `steps` of the spec): `seek(t)` shows time `t` of the timeline paused,
 * `goto(step)` shows a step, given by its id or index, paused, `playTo(step)` plays from the current time and pauses at a step,
 * and `next()` and `previous()` go through the steps. The property `time` is the time shown, and `currentStep` the id of the last
 * step at or before it. The event `tycho-step` fires with `detail: { id, index, at }` when playback reaches a step.
 *
 * Methods for a page that computes what it shows: `loadArrays(scene, arrays)` shows a scene from typed arrays in memory, in place of
 * the scene shown, and `updateArrays(arrays)` replaces arrays of that scene. Both keep the WebGL context, the panels, and the state.
 * The event `tycho-input` fires with `detail: { id, value, panel }` when a control of the viewer changes the value of an input, and
 * `setInput(id, value, panel)` sets the value of an input without this event. Every draw of the viewer feeds the frame rate of the
 * Playback group, and the event `tycho-fps` fires with `detail: { drawn, late, refresh }` when the text of the rate changes, and with
 * `detail: null` one second after the last draw, also under `minimal` and `kiosk`.
 *
 * The custom properties `--tycho-background`, `--tycho-foreground`, and `--tycho-grid` of the host take precedence over the theme.
 * The custom property `--tycho-sketch` of the host is the color in which a board paints sketches and pulls.
 * The custom property `--tycho-accent-2` of the host replaces the violet of what the pointer or the keyboard touches, e.g. a
 * dragged panel handle and its drop marker, and it is read again when the `theme` attribute changes.
 * Text in HTML inherits the font of the host, and text drawn on a canvas is set in `--tycho-font` when it is set. The clock runs only
 * while the element intersects the viewport and the page is visible, and it resumes from where it stopped. Keys act only while the
 * element or a descendant has focus, and a key that the viewer uses does not reach the page.
 *
 * The page state is the snapshot of section 2.8 of spec/tycho-scene.md, kept in a Store, restored from
 * and saved to localStorage under a hash of scene.tys and repaired before use. The sketches of the boards with a pencil and the pressed pencils
 * are saved and restored with it, under a second key. The state and the boards of a scene that `loadArrays` showed are
 * neither restored nor saved. Shown panels tile the panel area according to the snapshot's layout.
 *
 * The top bar holds the title, the shared inputs, and the Add panel group, whose panel handles are
 * the scene's declared panels. Drag a panel handle onto a panel's edge to split it there or onto its center
 * to replace it, or click it to add a panel. A declared panel that is already shown
 * is added as a copy. Drag a panel by its header to move or swap it, and a gutter to
 * resize. With the camera switch in the header of a panel, a 3d camera or the plane xy, xz, or yz of the display frame is chosen
 * for this panel (rule `camera-switch`), unless its declared panel leaves the switch out. Under the panel area the caption readouts
 * are stat tiles, and the footer groups Playback, View, and Export. A colorbar over the parameter of a shared input of kind parameter
 * sets it. Every string from the scene is written as text (rule `plain-text`).
 */
import { decodeEmbedded, Container, MemoryArrays, type ArrayInput } from '../container.js';
import { fail, TychoError } from '../errors.js';
import { fits, inputDef, shownCamera, type PanelScope } from '../evaluate/resolve.js';
import {
  CAMERA_NAMES,
  isParameterPanel,
  offersCameraSwitch,
  type CameraName,
  type Choice,
  type Control,
  type Layout,
  type ParameterPanel,
  type ShownPanel,
  type Readout,
  type Scene,
  type State,
  type InputValue,
} from '../scene.js';
import { validate } from '../validate.js';
import { Board, type BoardMode, type PanelView, type Sketch, type SketchDetail, type SketchOptions } from './board.js';
import { controlsTokens, hostTheme, sceneTheme, type Theme } from './colors.js';
import {
  EXPORT_FPS,
  EXPORT_LOOPS,
  checkExport,
  defaultExportFps,
  exportVideo as runExport,
  frameSchedule,
  sizePreset,
  webCodecsMissing,
  type ExportOptions,
  type ExportSource,
  type Picture,
  type SizePreset,
} from './export.js';
import { GeometryCache } from './geometry.js';
import { icon, type IconName } from './icons.js';
import { zoneFor, type DropZone } from './layout.js';
import {
  colorbarLink,
  controlUsesKey,
  formatNumber,
  FrameMeter,
  fpsText,
  fpsTitle,
  keyAction,
  loopPosition,
  loopSeconds,
  nearestStop,
  numberValues,
  parameterValues,
  partChars,
  positionIndex,
  positionProgress,
  readoutPieces,
  readsArrays,
  readoutTiles,
  sliderStops,
  barEnds,
  barValue,
  captionPanel,
  widestText,
  type ColorbarLink,
  type FrameReport,
  type ReadoutTile,
} from './readouts.js';
import { GUTTER, layoutAt, PanelAreaRenderer } from './renderer.js';
import { viewerContexts } from './contexts.js';
import { paintPanelArea } from './paint.js';
import { ParameterPlot, plotData, type PlotData, type PlotView } from './parameters.js';
import { rasterize } from './raster.js';
import { loopSeconds as timelineSeconds, planeAxes } from '../evaluate/timeline.js';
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
import { ratioAt, tile, withRatio, type Gutter } from './tiles.js';
import { PoleZeroPicker, type Points2dControl } from './picker.js';

const MAX_PANELS = 8;
/** The height in CSS pixels between a panel's header and its tick row below which its colorbars are hidden, since their title and two ends would not fit. */
const BAR_ROOM = 56;
/** The minimum count of choices at which a shared top-bar tabs control falls back to a compact select. */
const TOP_BAR_COMPACT_TABS_MIN_CHOICES = 8;
const SPEEDS = [0.25, 0.5, 1, 2, 4];
/** The keys that move the view of a panel with a 3d camera, in groups, each with what they do. The keys of the group `turn` turn the view to the left and to the right. */
const ORBIT_KEYS: readonly { keys: readonly string[]; does: string; turn?: true }[] = [
  { keys: ['X', 'Y', 'Z'], does: 'view from axis' },
  { keys: [',', '.'], does: 'turn 15°', turn: true },
  { keys: ['Shift'], does: 'other side · 90°' },
  { keys: ['F'], does: 'reset' },
];

/** A phone on its side, whose controls stand beside the panel area. */
const PHONE_LANDSCAPE = '(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';
/** The pages that are laid out for a phone, i.e. a narrow one and a phone on its side. A pole-zero pad starts collapsed on them. */
const PHONE = `(max-width: 720px), ${PHONE_LANDSCAPE}`;

const STYLE = `
:host { display: block; position: relative; background: var(--bg); color: var(--fg);
  font-family: inherit; font-size: 13px; font-style: normal; font-weight: 400; line-height: 1.4; letter-spacing: normal;
  text-align: left; text-transform: none; overflow: hidden; min-height: 240px; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.out { visibility: hidden; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 2px; }
button, select, input { font: inherit; color: inherit; margin: 0; }
.root { position: absolute; inset: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr auto auto; }
.root.kiosk { grid-template-rows: 1fr; }
.root.kiosk header, .root.kiosk .stats, .root.kiosk footer, .root.kiosk .pheader, .root.kiosk .picker { display: none; }
.root.picture { grid-template-rows: 1fr auto; }
.root.picture header, .root.picture footer, .root.picture .pheader, .root.picture .picker { display: none; }
.root.minimal:not(.keep-panels) .add, .root.minimal:not(.keep-panels) .pheader .icon:not(.pencil), .root.minimal:not(.keep-panels) .pheader .cam, .root.minimal .frame, .root.minimal .fps, .root.minimal:not(.slide) .cap.view, .root.minimal .cap.export, .root.minimal.slide .sel:has(> .speed), .root.minimal.slide .cap.steps { display: none; }
header h1:empty { display: none; }
.root.dragging, .root.dragging * { cursor: grabbing !important; }

header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; padding: 10px 14px 8px; max-width: 100%; }
header h1 { font-size: 17px; font-weight: 600; margin: 0; letter-spacing: 0.01em; }
.vars { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; min-width: 0; max-width: 100%; }
.vars:empty { display: none; }
.vars:not(:empty) { min-height: 30px; }
.add { display: flex; align-items: center; min-width: 0; }
.handles { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.k { color: var(--dim); font-size: 12px; }
.handles > .k { margin-right: 2px; }
.field { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; min-width: 0; max-width: 100%; }
.swatch { width: 9px; height: 9px; border-radius: 2px; flex: none; display: inline-block; }
.field output { font-size: 12px; font-variant-numeric: lining-nums tabular-nums; min-width: 7ch; color: var(--fg); }

.seg { display: inline-flex; flex-wrap: wrap; gap: 1px; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; background: var(--line); }
.seg button { flex: 1 1 auto; background: var(--surface); color: var(--dim); border: 0; padding: 4px 10px; cursor: pointer; white-space: normal;
  overflow-wrap: anywhere; }
.seg button:hover { background: var(--raised); color: var(--fg); }
.seg button[aria-pressed="true"] { background: var(--accent-tint); color: var(--fg); box-shadow: inset 0 -2px var(--accent); }
.seg button:focus-visible { outline-offset: -2px; }
.mini .seg button { padding: 1px 7px; font-size: 11px; }
.icon { width: 28px; height: 28px; flex: none; display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: 6px;
  background: none; color: var(--dim); cursor: pointer; }
.icon:hover { background: var(--raised); color: var(--fg); }
.icon:disabled { opacity: 0.45; cursor: default; background: none; color: var(--dim); }
.icon svg { width: 16px; height: 16px; }
.icon.play { color: var(--fg); }
.icon.play.on { color: var(--accent); }
.btn { display: inline-flex; align-items: center; gap: 6px; background: var(--surface); color: var(--fg); border: 1px solid var(--line);
  border-radius: 6px; padding: 4px 10px; cursor: pointer; }
.btn:hover { background: var(--raised); }
.btn svg { width: 14px; height: 14px; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: #000; }
.btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.btn.primary:active { background: var(--accent-press); border-color: var(--accent-press); }
.btn:disabled { opacity: 0.45; cursor: default; }
/* a closed dropdown shows a chevron that points right, and an open one shows it pointing down */
.chev { transition: transform 0.15s; }
.btn[aria-expanded="true"] .chev { transform: rotate(90deg); color: var(--accent-2); }
/* a select is drawn with the chevron of a .sel holder in place of the browser's arrow. a browser without :open leaves it pointing right */
select { -webkit-appearance: none; appearance: none; background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: 6px;
  padding: 3px 26px 3px 6px; cursor: pointer; min-width: 0; max-width: 100%; text-overflow: ellipsis; }
.sel { position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
.sel > .chev { position: absolute; right: 8px; width: 12px; height: 12px; color: var(--dim); pointer-events: none; }
.sel:has(select:open) > .chev { transform: rotate(90deg); color: var(--accent-2); }
select option { background: var(--raised); color: var(--fg); }
input[type=checkbox] { accent-color: var(--accent); }

input[type=range] { -webkit-appearance: none; appearance: none; background: none; width: 200px; height: 18px; cursor: pointer; --p: 0%; }
input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px;
  background: linear-gradient(to right, var(--accent) var(--p), var(--track) var(--p)); }
input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 14px; margin-top: -5px;
  border: 0; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }
input[type=range]:hover::-webkit-slider-thumb { background: var(--accent-hover); }
input[type=range]::-moz-range-track { height: 4px; border-radius: 2px; background: var(--track); }
input[type=range]::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--accent); }
input[type=range]::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }
input[type=range]:disabled { opacity: 0.4; cursor: default; }
.mini input[type=range] { width: 90px; }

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
.handle .caret:has(select:open) { color: var(--accent-2); }
.handle .caret:has(select:open) svg { transform: rotate(90deg); }
.handle .caret select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; border: 0; padding: 0; }
.handle .caret:has(select:focus-visible) { outline: 2px solid var(--accent-2); outline-offset: 2px; color: var(--accent-2); }
.handle.source { opacity: 0.4; }
.ghost { position: fixed; left: 0; top: 0; z-index: 30; pointer-events: none; transform: translate(12px, 12px);
  border-color: var(--accent-2); background: var(--raised); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5); }

.menu { position: fixed; z-index: 40; min-width: 180px; max-height: 70vh; overflow: auto; display: flex; flex-direction: column; padding: 4px;
  background: var(--raised); border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55); }
.menu button { text-align: left; background: none; border: 0; border-radius: 4px; padding: 5px 10px; color: var(--fg); cursor: pointer; white-space: nowrap; }
.menu button:hover { background: var(--accent-tint); }
.menu button:focus-visible { outline-offset: -2px; }

.panel-area { position: relative; min-height: 120px; overflow: hidden; background: var(--gutter); }
.panel-area > canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.panel-area > canvas.paint { pointer-events: none; }
.panels { position: absolute; inset: 0; }
.panel { position: absolute; overflow: hidden; }
/* a press on the body of a panel is a gesture of the camera or of the board, and must not start a selection in the labels over it */
.pbody { position: absolute; inset: 0; user-select: none; -webkit-user-select: none; }
.pbody > canvas.plot { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: crosshair; }
.pbody > canvas.plot:focus-visible { outline-offset: -2px; }
.root:not(.dragging) .pbody.board { cursor: crosshair !important; }
.pheader { position: absolute; top: 0; left: 0; right: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px;
  padding: 3px 3px 3px 6px; background: var(--header); cursor: grab; user-select: none; -webkit-user-select: none; touch-action: none;
  font-size: 12px; white-space: nowrap; min-width: 0; }
.pheader .t { font-weight: 600; flex: 0 1 auto; min-width: 2em; overflow: hidden; text-overflow: ellipsis; }
.pheader .m { color: var(--dim); flex: 0 10 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pheader .pc { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; flex: 0 1 auto; min-width: 0; }
.pheader select { padding: 0 20px 0 4px; font-size: 11px; }
.pheader .sel > .chev { right: 5px; width: 10px; height: 10px; }
.pheader .pc:empty { display: none; }
.pheader .sp { flex: 1 0 0; }
/* the camera switch and the icons stay together at the right end, also on the row that a narrow header wraps them to. They wrap in turn
   in a panel that is narrower than the group */
.pheader .tools { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 2px 8px; margin-left: auto; min-width: 0; }
.pheader .icon { width: 24px; height: 24px; }
.pheader .pencil[aria-pressed="true"] { background: var(--accent-tint); color: var(--fg); box-shadow: inset 0 -2px var(--accent); }
.pheader .handle { min-width: 0; }
.pheader .handle .body { padding: 1px 6px 1px 2px; min-width: 0; }
.pheader .handle .lbl { overflow: hidden; text-overflow: ellipsis; }
/* the camera switch shows the name of the camera and a chevron under a native select at opacity 0, as the caret of a handle does */
.pheader .cam { position: relative; display: inline-flex; align-items: center; gap: 2px; box-sizing: border-box; height: 24px; padding: 0 4px 0 6px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--surface); font-size: 11px; cursor: pointer; min-width: 0; }
.pheader .cam:hover { background: var(--raised); }
.pheader .cam .slot { overflow: hidden; }
.pheader .cam .slot > :not(:first-child) { visibility: hidden; }
.pheader .cam .chev { width: 10px; height: 10px; color: var(--dim); }
.pheader .cam:has(select:open) .chev { transform: rotate(90deg); color: var(--accent-2); }
.pheader .cam select { position: absolute; left: 0; top: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; border: 0; padding: 0; }
.pheader .cam:has(select:focus-visible) { outline: 2px solid var(--accent-2); outline-offset: 2px; }
/* a finger reaches the select over the border of the switch, from the top of the header to 9 px below the switch, which keeps its size */
@media (pointer: coarse) { .pheader .cam select { left: -1px; top: -4px; width: calc(100% + 2px); max-width: none; height: calc(100% + 14px); } }
/* a slot stacks parts in one place, as wide as the widest. in a frame handle, the labels after the first are hidden and set the width */
.slot { display: inline-grid; grid-template-columns: minmax(0, max-content); min-width: 0; }
.slot > * { grid-area: 1 / 1; }
.handle .slot > :not(:first-child) { visibility: hidden; }
.labels, .preadout, .perror, .drop, .cbars { pointer-events: none; }
.labels { position: absolute; inset: 0; z-index: 1; overflow: hidden; }
.labels > span { position: absolute; left: 0; top: 0; white-space: nowrap; color: var(--fg); font-size: 12px; text-shadow: 0 0 3px var(--bg), 0 0 3px var(--bg); }
/* the colorbars sit between the header, whose height the viewer writes as --header-height, and the row of x tick numbers, and shrink to fit */
.cbars { position: absolute; right: 10px; top: calc(var(--header-height, 30px) + 10px); bottom: 40px; z-index: 1; display: flex; align-items: flex-start; gap: 12px; }
.cbars.tight > .cbar { display: none; }
.cbar { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; max-height: 100%; font-size: 11px; color: var(--dim); }
.cbar-t { flex: none; max-width: 9em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* the end numbers stand left of the bar, beyond the reach of the marker of a highlight */
.cbar-b { display: flex; gap: 10px; height: 120px; flex: 0 1 auto; min-height: 0; }
.cbar-g { position: relative; width: 8px; border: 1px solid var(--line); }
.cbar-g.live { width: 12px; pointer-events: auto; cursor: ns-resize; touch-action: none; }
.cbar-g.live:hover { border-color: var(--dim); }
.cbar-k { position: absolute; left: -3px; right: -3px; background: var(--fg); opacity: 0.18; }
.cbar-g i { position: absolute; left: -9px; right: 0; bottom: 0; height: 0; }
.cbar-g i::before { content: ""; position: absolute; left: 0; top: -4px; border: 4px solid transparent; border-left: 6px solid var(--highlight); border-right: 0; }
.cbar-g.live i::after { content: ""; position: absolute; left: 9px; right: 0; top: -1px; height: 2px; background: var(--highlight); box-shadow: 0 0 0 1px var(--bg); }
.cbar-n { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; font-variant-numeric: tabular-nums; }
.preadout { position: absolute; left: 8px; bottom: 6px; z-index: 1; display: flex; flex-direction: column; gap: 6px;
  text-shadow: 0 0 3px var(--bg), 0 0 3px var(--bg); }
.perror { position: absolute; inset: 34px 12px auto 12px; z-index: 1; color: var(--error); white-space: pre-wrap; }
.drop { position: absolute; inset: 0; z-index: 3; display: grid; place-items: center; background: var(--accent-2-tint); border: 2px solid var(--accent-2); }
.pbody .follow { position: absolute; right: 8px; bottom: 8px; z-index: 2; padding: 3px 10px 3px 8px; font: inherit; font-size: 12px; cursor: pointer; }
.pbody .follow[hidden] { display: none; }
.pbody .hint { position: absolute; left: 8px; right: 8px; bottom: 8px; z-index: 2; width: fit-content; margin: 0 auto; display: flex; flex-wrap: wrap;
  justify-content: center; gap: 6px 18px; padding: 5px 9px; border-radius: 6px; background: var(--header); color: var(--dim);
  font-size: 11px; line-height: 1.3;
  pointer-events: none; opacity: 0; transition: opacity 0.2s; }
.hint .g { display: grid; justify-items: center; gap: 3px; white-space: nowrap; }
.hint .keys { display: inline-flex; align-items: center; gap: 3px; }
.hint kbd { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px; border: 1px solid var(--track); border-bottom-width: 2px;
  border-radius: 4px; background: var(--raised); color: var(--fg); font: inherit; font-weight: 600; line-height: 1; }
/* a comma and a period are too small to tell apart at the size of the letters */
.hint kbd.mark { align-items: end; padding-bottom: 7px; font-size: 17px; font-weight: 800; }
.hint svg { width: 13px; height: 13px; color: var(--fg); }
/* the keyframes are listed only where a pointer hovers, and not on a slide, where the audience would read them */
@media (hover: hover) { .pbody:hover .hint { opacity: 1; } }
.root.kiosk .hint, .root.minimal .hint, .root.picture .hint { display: none; }
.drop span { font-size: 11px; color: var(--fg); background: var(--raised); border-radius: 4px; padding: 1px 6px; }
.gutter { position: absolute; z-index: 2; touch-action: none; background: var(--gutter); }
.gutter.row { cursor: col-resize; }
.gutter.col { cursor: row-resize; }
.gutter:hover, .gutter.active { background: var(--accent-tint); }

.stats { display: flex; flex-direction: column; gap: 4px; padding: 8px 14px 0; }
.stats:empty { display: none; }
.readout dl { display: flex; flex-wrap: wrap; margin: 0; }
.wide dl > div { padding: 0 16px; border-left: 1px solid var(--line); }
.wide dl > div:first-child { border-left: 0; padding-left: 0; }
.stack dl { flex-direction: column; gap: 2px; }
.readout dt { font-size: 11px; color: var(--dim); }
.readout dd { margin: 0; white-space: nowrap; }
.readout b { display: inline-block; font-size: 15px; font-weight: 500; line-height: 1.25; font-variant-numeric: lining-nums tabular-nums; }
.stack b { font-size: 13px; }
.readout .u { color: var(--dim); font-size: 12px; margin-left: 0.35em; }
.readout .line { white-space: pre-wrap; font-variant-numeric: tabular-nums; }
.readout.warn .line, .readout b.warn { color: var(--accent); }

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
/* the body scrolls in a panel area that is shorter than the pad, so that the head with its toggle stays in reach */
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
  /* a finger presses the pencil within 6 px of its box, which stays the one of the other icons so that the header keeps its height.
     above the pencil this reach is the gap between two rows of a header, so that it does not cover a control of the row above. Below
     the pencil and below the camera switch, an icon on the next row of a narrow header is over their reach, and keeps its whole box */
  .pheader .icon { position: relative; }
  .pheader .pencil::after { content: ''; position: absolute; inset: -2px -6px -6px; }
  .pz-btn, .pz-lock, .pz-snap { min-height: 36px; }
}
/* a phone on its side is too short for the pad in one column, hence the controls stand beside the canvas */
@media ${PHONE_LANDSCAPE} {
  .picker:not(.collapsed) { width: auto; }
  .picker-body { display: grid; grid-template-columns: auto 224px; grid-template-rows: repeat(3, max-content) 68px; gap: 6px 8px;
    justify-content: center; }
  .pz-canvas { grid-row: 1 / span 4; }
  /* the panel area takes the whole height of the viewer, and the controls beside it scroll. the viewer writes its height as --root-height */
  .root:not(.kiosk, .picture) { grid-template-columns: minmax(0, 1fr) 240px; grid-template-rows: auto auto auto 1fr; overflow: hidden auto; }
  .root:not(.kiosk, .picture) > .panel-area { grid-area: 1 / 1 / -1; position: sticky; top: 0; height: var(--root-height, 100%); }
  /* the label of a panel handle is cut before the tools of the header wrap to a second row, and the handle takes the room the tools leave */
  .pheader .handle { flex: 1 1 6em; max-width: max-content; }
  .pheader .sp { display: none; }
}

footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 14px 10px; }
.cap { display: flex; align-items: center; gap: 4px; padding: 3px; min-height: 36px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.cap.playback { flex: 1 1 520px; flex-wrap: wrap; }
.cap.steps { gap: 2px; }
.cap.steps select { max-width: 220px; font-size: 12px; }
.cap .scrub { flex: 1 1 160px; min-width: 100px; width: auto; margin: 0 6px; }
.cap select { background: none; border-color: transparent; }
.cap select:hover { background: var(--raised); }
.frame, .fps { color: var(--dim); font-size: 12px; font-variant-numeric: lining-nums tabular-nums; white-space: nowrap; text-align: right; }
/* the rate reserves three digits as content, so that the dashes, 9 fps, and 120 fps take one width */
.fps { box-sizing: content-box; min-width: 7ch; padding: 0 6px 0 4px; }
.speed { font-variant-numeric: tabular-nums; }
.why { color: var(--dim); }
.disclose { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border: 0; border-radius: 6px;
  background: none; color: var(--fg); cursor: pointer; overflow: hidden; }
.disclose:hover { background: var(--raised); }
.disclose svg { width: 16px; height: 16px; }
.disclose .chev { width: 14px; height: 14px; color: var(--dim); }
.disclose[aria-expanded="true"] { background: var(--accent-tint); box-shadow: inset 0 -2px var(--accent); }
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
  header { padding: 6px 10px; gap: 6px 10px; }
  header h1 { font-size: 15px; }
  .vars { gap: 6px 10px; }
  .field { white-space: normal; }
  input[type=range] { width: 105px; }
  .stats { padding: 6px 10px 0; }
  .wide dl > div { padding: 0 8px; }
  .readout dd { white-space: normal; }
  footer { padding: 6px 10px 8px; gap: 6px 8px; }
  .cap.steps { max-width: 100%; }
  .cap.steps select { max-width: 155px; }
  .picker { right: 8px; bottom: 8px; max-height: calc(100% - 16px); }
  .picker:not(.collapsed) { left: 8px; right: 8px; width: auto; max-width: none; }
  .picker-body { align-items: center; }
}
`;

/** What the Add panel group offers, i.e. a declared panel, with the label of its panel handle. */
type Template = Extract<DropPayload, { kind: 'declared' }> & { label: string };
type DragPayload = Template | Extract<DropPayload, { kind: 'panel' }>;

interface Widget {
  el: HTMLElement;
  showRange?: [number, number] | undefined;
  sync(scope: PanelScope): void;
}

/**
 * Shows a widget only while the time `t` of the timeline lies in its `show_range` (rule `control`), writing to the page only on a
 * change. A widget out of its range keeps its place, so that the other controls stay where they are (hard invariant 7, #131).
 */
function showInRange(w: Widget, t: number): void {
  if (w.showRange === undefined) return;
  const out = t < w.showRange[0] - 1e-6 || t > w.showRange[1] + 1e-6;
  if (w.el.classList.contains('out') !== out) w.el.classList.toggle('out', out);
}

/**
 * The decimals that the readout of a number slider shows, i.e. those of its step, or else those of a hundredth of its range, and at
 * most six.
 */
export function sliderDecimals(min: number, max: number, step?: number): number {
  if (step === undefined) return Math.min(6, Math.max(0, -Math.floor(Math.log10((max - min) / 100) + 1e-9)));
  for (let d = 0; d < 6; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-9 * 10 ** d) return d;
  return 6;
}

/** A readout's elements, which are stat tiles when its text splits, or else one line that also shows an error. */
export interface ReadoutDom {
  parts: Readout['parts'];
  tiles: ReadoutTile[] | null;
  root: HTMLDivElement;
  list: HTMLElement | null;
  values: HTMLElement[];
  /** The least width in ch of each value, which only grows, so that the tiles keep their places. */
  widths: number[];
  line: HTMLDivElement;
}

interface BarDom {
  root: HTMLDivElement;
  title: HTMLDivElement;
  grad: HTMLDivElement;
  /** The part of the bar a highlight's kernel lights. */
  band: HTMLSpanElement;
  mark: HTMLElement;
  hi: HTMLSpanElement;
  lo: HTMLSpanElement;
  gradient: string;
  range: [number, number];
  link: ColorbarLink | null;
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
  /** The name and the select of the camera switch, or null when the declared panel leaves the switch out. */
  camera: { label: HTMLSpanElement; select: HTMLSelectElement } | null;
  /** The keys of a 3d camera, shown while the panel shows one. */
  hint: HTMLElement;
  /** Enters and leaves the mode `sketch` of the board, on a panel that shows the declared panel of the attribute `board`. */
  pencil: HTMLButtonElement | null;
  close: HTMLButtonElement;
  readouts: ReadoutDom[];
  error: HTMLDivElement;
  /** Returns the panel to its camera keyframes, shown while the viewer has moved it off them. */
  follow: HTMLButtonElement;
  drop: HTMLDivElement;
  dropLabel: HTMLSpanElement;
  bars: HTMLDivElement;
  barDom: BarDom[];
  /** The snapshot the colorbars were last read for. */
  barsFor: State | null;
  widgets: Widget[];
  /** The declared panel that the shown panel showed when its DOM was built. */
  panel: string;
  /** The plot of a parameter panel (rule `parameter-panel`), which is drawn in place of the drawing of a camera, or null for any other panel. */
  plot: ParameterPlot | null;
  /** Why the plot cannot be drawn, or the empty string. */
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

/** The keys of a 3d camera as key caps, each group over what they do, which a panel shows while the pointer is over it. */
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

/**
 * Calls `move` at each move of the pointer that `capture` captured, and `end` once when the pointer is released, cancelled, or lost
 * by `capture`, or when the returned function is called. `end` is passed true only after a release. A move of a mouse without a
 * button down also ends it, since a release outside the window is not always dispatched to `capture`.
 */
function follow(capture: HTMLElement, move: (e: PointerEvent) => void, end: (released: boolean) => void): () => void {
  const types = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
  const done = (e: PointerEvent | null) => {
    capture.removeEventListener('pointermove', moved);
    for (const t of types) capture.removeEventListener(t, done);
    end(e?.type === 'pointerup');
  };
  const moved = (e: PointerEvent) => (e.pointerType === 'mouse' && e.buttons === 0 ? done(e) : move(e));
  capture.addEventListener('pointermove', moved);
  for (const t of types) capture.addEventListener(t, done);
  return () => done(null);
}

/** A button that shows only an icon, named for assistive technology and in a tooltip. */
function iconButton(name: IconName, label: string, tip: string, cls = 'icon'): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.title = tip;
  b.appendChild(icon(name));
  b.addEventListener('pointerdown', stop);
  return b;
}

/** `select` in a holder that draws a chevron over its right end. */
function withChevron(select: HTMLSelectElement): HTMLSpanElement {
  const holder = el('span', 'sel');
  holder.append(select, icon('chevronRight', 'chev'));
  return holder;
}

/** A group of controls on one surface, named for assistive technology. */
function capsule(name: string, cls?: string): HTMLDivElement {
  const c = el('div', cls === undefined ? 'cap' : `cap ${cls}`);
  c.setAttribute('role', 'group');
  c.setAttribute('aria-label', name);
  return c;
}

/** A button group, one button per item, the current one pressed. */
function seg(items: { id: string; label: string }[], onPick: (id: string) => void, name?: string): { el: HTMLDivElement; set(id: string): void } {
  const root = el('div', 'seg');
  root.setAttribute('role', 'group');
  if (name !== undefined) root.setAttribute('aria-label', name);
  const buttons = new Map<string, HTMLButtonElement>();
  for (const it of items) {
    const b = el('button', undefined, it.label);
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

/** Sets a range input's value and its filled part, which WebKit draws from `--p`. */
function setRange(range: HTMLInputElement, value: number): void {
  range.value = String(value);
  const max = Number(range.max) - Number(range.min);
  range.style.setProperty('--p', `${max > 0 ? (100 * (Number(range.value) - Number(range.min))) / max : 0}%`);
}

/**
 * A handle holds a grip and a label in a body that drags. With `withSelect`, a caret follows the body, i.e. a chevron under a native
 * select at opacity 0, which opens the platform's picker and never starts a drag. The label takes the width of the widest of
 * `labels`, so that a change of the label does not move the parts beside the handle (hard invariant 7, #131).
 */
export function buildHandle(text: string, withSelect: boolean, labels: readonly string[] = []) {
  const root = el('div', 'handle');
  const body = el('span', 'body');
  const label = el('span', 'lbl', text);
  if (labels.length > 0) {
    const slot = el('span', 'slot');
    slot.append(label, ...labels.map((l) => el('span', 'lbl', l)));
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

/**
 * The camera switch of a panel (rule `camera-switch`), i.e. the name of the camera that is shown and a chevron, under a native select at
 * opacity 0, which opens the platform's picker and never starts a drag. The name takes the width of the widest name, so that a switch
 * does not move the parts beside it (hard invariant 7).
 */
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

/** A readout's elements, as stat tiles when `readoutTiles` splits its parts, in a row under the panel area or stacked in a panel. */
export function buildReadout(parts: Readout['parts'], cls: 'wide' | 'stack'): ReadoutDom {
  const tiles = readoutTiles(parts);
  const root = el('div', `readout ${cls}`);
  const line = el('div', 'line');
  let list: HTMLElement | null = null;
  const values: HTMLElement[] = [];
  const widths: number[] = [];
  if (tiles !== null) {
    list = el('dl');
    for (const t of tiles) {
      const item = el('div');
      const dd = el('dd');
      const b = el('b');
      if (t.width !== null) b.style.minWidth = `${t.width}ch`;
      widths.push(t.width ?? 0);
      dd.appendChild(b);
      if (t.unit !== '') dd.appendChild(el('span', 'u', t.unit));
      item.append(el('dt', undefined, t.label), dd);
      list.appendChild(item);
      values.push(b);
    }
    root.appendChild(list);
    line.hidden = true;
  }
  root.appendChild(line);
  return { parts, tiles, root, list, values, widths, line };
}

/**
 * Widens the value of each tile of a readout to the most characters `chars` gives for its part, so that the tiles keep their places
 * while the values change (hard invariant 7, #131). A width only grows, e.g. over arrays that a page replaces at each frame of a drag.
 */
export function reserveTiles(r: ReadoutDom, chars: (part: Readout['parts'][number]) => number | null): void {
  r.tiles?.forEach((t, i) => {
    const n = chars(r.parts[t.part]!) ?? 0;
    if (n <= r.widths[i]!) return;
    r.widths[i] = n;
    r.values[i]!.style.minWidth = `${n}ch`;
  });
}

/** Writes a readout: its value parts into the tiles, or the whole text, or an error, as a line. */
export function fillReadout(r: ReadoutDom, pieces: string[] | { error: string }): void {
  const ok = Array.isArray(pieces);
  const warn = ok && pieces.some((s) => s.includes('⚠'));
  r.root.classList.toggle('warn', warn);
  if (ok && r.tiles !== null && r.list !== null && pieces.length > 0) {
    r.list.hidden = false;
    r.line.hidden = true;
    r.tiles.forEach((t, i) => {
      const txt = pieces[t.part] ?? '';
      setText(r.values[i]!, txt);
      r.values[i]!.classList.toggle('warn', txt.includes('⚠'));
    });
    return;
  }
  if (r.list !== null) r.list.hidden = true;
  r.line.hidden = false;
  setText(r.line, ok ? pieces.join('') : pieces.error);
}

/** The words inside a drop marker. */
export function dropText(payload: { kind: string }, zone: DropZone): string {
  const panel = payload.kind === 'panel';
  if (zone === 'centre') return panel ? 'swap' : 'replace';
  const side = { left: 'left', right: 'right', top: 'above', bottom: 'below' }[zone];
  return `${panel ? 'move' : 'split'} ${side}`;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A scene without its trajectory sets, its title, the seconds of its clock, and the labels and the layers of its panels, as JSON. The top
 * bar, the footer, and the headers of the panels are built from this part of the scene alone, and the rest is written into them in place.
 */
function controlsKey(scene: Scene): string {
  const panels = Object.entries(scene.panels).map(([id, p]) => [id, { ...p, label: null, layers: null }]);
  return JSON.stringify({ ...scene, title: null, clock: { ...scene.clock, seconds: null }, trajectory_sets: null, panels });
}

/** The distinct warnings of `loadArrays` that a viewer writes to the console. A page may give a scene with another warning at every frame. */
const WARNINGS = 100;

/** What `read` returns. An error of `read` that is not a TychoError is thrown as one of rule `scene`, so that every rejection has a rule. */
function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof TychoError) throw e;
    let why: string;
    try {
      why = `${e instanceof Error ? e.message : String(e)}`;
    } catch {
      // e.g. an object without a prototype
      why = 'a value was thrown that has no text';
    }
    throw new TychoError('scene', `the scene and its arrays cannot be read: ${why}`);
  }
}

/**
 * A function that calls `run` at most once per animation frame. The first call in a frame is passed on at once. Of the later calls
 * in the same frame, the last one is passed on in the next frame.
 */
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

/** HTMLElement where there is one, so that importing this module under Node does not throw. */
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

/**
 * The class of the `<tycho-viewer>` element. It reads its attributes once, when it connects, apart from `theme`, and shows the
 * error of a scene that cannot be read in place of the panels.
 */
export class TychoViewerElement extends Base {
  static readonly observedAttributes = ['theme', 'noexport'];

  private scene: Scene | null = null;
  private sceneText = '';
  private geometry: GeometryCache | null = null;
  private store: Store | null = null;
  private renderer: PanelAreaRenderer | null = null;
  /** The sketches and the pulls of the panels, which are kept when a scene is loaded. */
  private readonly board = new Board({
    renderer: () => this.renderer,
    panels: () => Object.keys(this.store?.state.panels ?? {}),
    shown: (pid) => this.shownPanel(pid),
    inert: () => this.kiosk,
    invalidate: () => this.invalidate(),
    emit: (type, detail) => {
      // a sketch is stored with the state once the drag that draws or changes it has ended
      if (type === 'tycho-sketch' && !(detail as SketchDetail).live) this.save();
      this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
    },
  });
  /** The colors in use, or null before a scene loads. */
  private theme: Theme | null = null;
  private kiosk = false;
  /** The value of the attribute `board`, or null without the attribute. */
  private boardPanel: string | null = null;

  /** The declared panel whose shown panels have a pencil, i.e. the one of the attribute `board` when its camera is a 2d camera, or null. */
  private get pencilPanel(): string | null {
    const id = this.boardPanel;
    const panels = this.scene?.panels;
    if (id === null || panels === undefined || !Object.hasOwn(panels, id)) return null;
    return isParameterPanel(panels[id]!) || panels[id]!.camera?.kind === '3d' ? null : id;
  }
  /**
   * What a twin made by `exportVideo` shows, or null for a viewer on the page. A twin is hidden, is drawn only by the export, and
   * does not save its state. As `kiosk` it is the picture of a kiosk viewer, and as `picture` the panel area over its caption readouts.
   */
  private twin: 'kiosk' | 'picture' | null = null;
  private minimal = false;
  private keepPanels = false;
  private slideMode = false;
  private loading = false;
  /** Counts the loads begun, so that a load that a later one overtook drops its result. */
  private loads = 0;
  /** The warnings that `loadArrays` wrote to the console, each of which is written once. It holds `WARNINGS` texts at most. */
  private readonly warned = new Set<string>();
  /** The per-panel choice that the frame handle of a panel shows. */
  private choice: { id: string; def: Choice; label: string } | null = null;

  private root!: HTMLDivElement;
  private header!: HTMLElement;
  private titleEl!: HTMLHeadingElement;
  private varsEl!: HTMLDivElement;
  private addEl!: HTMLDivElement;
  private panelArea!: HTMLDivElement;
  private panelsEl!: HTMLDivElement;
  private statusEl!: HTMLDivElement;
  private statsEl!: HTMLDivElement;
  private footer!: HTMLElement;
  private canvas: HTMLCanvasElement | null = null;
  /** The 2D canvas over the panel area, on which labels, boxes, and overlays are painted. */
  private paintCanvas: HTMLCanvasElement | null = null;

  /** The held progress, valid while the frame index is the one it was taken at. */
  private get heldProgress(): number | null {
    return this.heldValue !== null && this.store !== null && this.store.frame === this.heldFrame ? this.heldValue : null;
  }

  private set heldProgress(q: number | null) {
    this.heldValue = q;
    if (q !== null && this.scene !== null) this.heldFrame = Math.min(this.scene.clock.frame_count - 1, Math.floor(q * this.scene.clock.frame_count));
  }
  /** The progress shown while paused at a time between two frame indices, e.g. after `seek`, or null. */
  private heldValue: number | null = null;
  /** The frame index at which `heldValue` was taken. Any other frame index, e.g. after a scrub, drops it. */
  private heldFrame = -1;
  /** The loop position, unwrapped from the anchor of playback, at which `playTo` pauses, and the step it stops at. */
  private stopAt: { x: number; index: number } | null = null;

  private readonly panelDom = new Map<string, PanelDom>();
  /** The part of the axes that each parameter panel showed before its plot is built again with `keepView`, by shown panel. */
  private readonly plotViews = new Map<string, { panel: string; view: PlotView }>();
  private readonly gutterDom = new Map<string, HTMLDivElement>();
  private gutters: Gutter[] = [];
  private sceneWidgets: Widget[] = [];
  private pickers: PoleZeroPicker[] = [];
  private captions: ReadoutDom[] = [];
  private addHandles: HTMLElement[] = [];
  /** The template of each panel handle of the Add panel group, with the elements that show its label. */
  private addLabels: { template: Template; label: HTMLElement }[] = [];
  private addButton: HTMLButtonElement | null = null;
  private addGroup: HTMLElement | null = null;
  private stepsCap: { root: HTMLElement; prev: HTMLButtonElement; next: HTMLButtonElement; select: HTMLSelectElement } | null = null;
  private playback: {
    play: HTMLButtonElement;
    scrub: HTMLInputElement;
    frame: HTMLSpanElement;
    fps: HTMLSpanElement;
    channel: { set(id: string): void } | null;
  } | null = null;
  private menu: { anchor: HTMLElement; close(focus: boolean): void } | null = null;
  /** Ends the drag of a panel or a panel handle in progress without a drop. A drag must be ended when the panels are built again under it. */
  private endDrag: (() => void) | null = null;
  /** Closes the export row when it is open, and returns whether it was open. */
  private closeExport: (() => boolean) | null = null;

  private raf = 0;
  /** The panel under the pointer, on which the keys of a 3d camera act, or null. */
  private hovered: string | null = null;
  /** Whether the element intersects the viewport. It stays true where IntersectionObserver does not exist. */
  private intersecting = true;
  /** Whether the animation loop may run, i.e. the element intersects the viewport and the page is visible. */
  private shown = false;
  private viewObserver: IntersectionObserver | null = null;
  /**
   * Whether the viewer made a new WebGL context for one that the browser took after the viewer was last shown. It does so once until
   * it is shown again, so that viewers beyond the browser's limit of contexts do not take them from each other without end.
   */
  private retook = false;
  private readonly onVisibility = () => this.syncShown();
  private dirty = true;
  private anchor = { index: 0, time: 0 };
  /**
   * The loop position that playback last reached, unwrapped from the anchor, or null while paused. A new anchor taken there stays in the
   * loop from which the stop of playTo is counted.
   */
  private reached: number | null = null;
  private speed = 1;
  private readonly meter = new FrameMeter();
  /** The text of the frame rate last shown, which the event `tycho-fps` follows also when the Playback group is hidden or absent. */
  private rateText = fpsText(null);
  /** The time of the last draw that fed the meter, and the timer that shows dashes one second after it, or 0 when it is not set. */
  private lastDraw = 0;
  private rateTimer = 0;
  /** The panel area's size in CSS pixels, kept by the resize observer so that a draw never forces a layout. */
  private panelAreaSize = { w: 0, h: 0 };
  private saveTimer = 0;
  private resizeObserver: ResizeObserver | null = null;
  /** Watches the header and the colorbars of every panel, whose sizes the labels are kept clear of. */
  private overlayObserver: ResizeObserver | null = null;
  private readonly onPageHide = () => this.flushSave();
  private unsubscribe: (() => void) | null = null;
  private lastPanels: State['panels'] | null = null;
  private lastLayout: Layout | null = null;
  /** Restates the export's length when the speed changes. */
  private refreshExport: (() => void) | null = null;
  /** Cancels the export that was started from the footer, if one is running. */
  private cancelExport: (() => void) | null = null;
  /** The capsule, the options bar, and the note of the video export in the footer. */
  private exportParts: HTMLElement[] = [];

  connectedCallback(): void {
    // a twin is set up by openTwin and not loaded from the page
    if (this.twin !== null) return;
    if (this.shadowRoot === null) this.buildShell();
    if (this.scene !== null) {
      this.applyTheme();
      this.start();
      return;
    }
    if (this.loading) return;
    this.loading = true;
    // the parser may not have reached the blocks yet, whether they are children of the element or come after it
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void this.loadFromSources(), { once: true });
    else void this.loadFromSources();
  }

  disconnectedCallback(): void {
    this.board.cancel();
    this.stop();
  }

  attributeChangedCallback(name: string): void {
    if (name !== 'noexport') this.applyTheme();
    else if (this.store !== null) {
      this.cancelExport?.();
      this.placeExport();
    }
  }

  private buildShell(): void {
    this.kiosk = this.hasAttribute('kiosk') || this.twin === 'kiosk';
    this.boardPanel = this.getAttribute('board');
    this.minimal = this.hasAttribute('minimal');
    const minTokens = this.minimal ? (this.getAttribute('minimal') ?? '').split(/\s+/) : [];
    this.keepPanels = minTokens.includes('panels');
    this.slideMode = minTokens.includes('slide');
    const shadow = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = STYLE;
    shadow.appendChild(style);
    this.root = el(
      'div',
      `root${this.kiosk ? ' kiosk' : ''}${this.twin === 'picture' ? ' picture' : ''}${this.minimal ? ' minimal' : ''}${this.keepPanels ? ' keep-panels' : ''}${this.slideMode ? ' slide' : ''}`,
    );
    this.header = el('header');
    this.titleEl = el('h1');
    this.varsEl = el('div', 'vars');
    this.varsEl.setAttribute('role', 'group');
    this.varsEl.setAttribute('aria-label', 'Scene');
    this.addEl = el('div', 'add');
    this.addEl.setAttribute('role', 'group');
    this.addEl.setAttribute('aria-label', 'Add panel');
    this.header.append(this.titleEl, this.varsEl, this.addEl);
    this.panelArea = el('div', 'panel-area');
    this.panelsEl = el('div', 'panels');
    this.statusEl = el('div', 'status', 'loading…');
    this.panelArea.append(this.panelsEl, this.statusEl);
    this.board.listen(this.panelsEl);
    this.statsEl = el('div', 'stats');
    this.footer = el('footer');
    this.root.append(this.header, this.panelArea, this.statsEl, this.footer);
    shadow.appendChild(this.root);
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
    this.addEventListener('keydown', (ev) => this.onKey(ev));
  }

  /** Shows an error in place of the panels, which ends the stroke or the pull that was drawn on them. */
  private fail(message: string): void {
    this.statusEl.hidden = false;
    this.statusEl.className = 'status error';
    this.statusEl.textContent = message;
    this.board.cancel();
  }

  /** The element that `selector` matches, or null when it does not match any or is not a valid selector, as most URLs are not. */
  private select(selector: string): HTMLElement | null {
    const root = this.getRootNode() as Document | ShadowRoot;
    try {
      return (root.querySelector?.(selector) ?? document.querySelector(selector)) as HTMLElement | null;
    } catch {
      return null;
    }
  }

  /** The block or the URL of the scene or the data, by the order given at the top of this file, or null when the page gives neither. */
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

  /** Loads the scene that the page gives this viewer. A viewer without any source stays empty until a caller invokes `load`. */
  private async loadFromSources(): Promise<void> {
    // the count of loads begun at which an error is shown, which is 0 while the sources are read and 1 during the load of their bytes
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
      // a call of load or loadArrays made in the meantime takes precedence over the error, as over the bytes
      if (this.loads === own) this.fail(`the scene did not load: ${(e as Error).message}`);
    }
  }

  /**
   * Loads a scene from the text of scene.tys and the bytes of data.tyd, and resolves once the scene or
   * its error shows. A load begun later takes precedence over this one.
   */
  async load(sceneText: string, dataBytes: Uint8Array): Promise<void> {
    if (this.shadowRoot === null) this.buildShell();
    const ticket = ++this.loads;
    let scene: Scene;
    let data: Container;
    try {
      scene = JSON.parse(sceneText) as Scene;
      data = await Container.parse(dataBytes);
      if (ticket !== this.loads) return;
      for (const w of validate(scene, data)) console.warn(`TyCHO: ${w}`);
      // console.warn may be a function of the page that begins a later load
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
    this.stopAt = null;
    this.choice = this.templateChoice();
    this.statusEl.hidden = true;
    this.applyTheme();
    this.titleEl.textContent = scene.title ?? '';
    this.buildTopBar();
    this.buildFooter();
    this.start();
    if ((this.kiosk || this.hasAttribute('autoplay')) && !reducedMotion()) this.play();
    this.recallBoards();
  }

  /** The arrays of a scene that `loadArrays` showed, or null for a scene of `load` and before a scene loads. */
  private get memory(): MemoryArrays | null {
    const data = this.geometry?.data;
    return data instanceof MemoryArrays ? data : null;
  }

  /**
   * Shows a scene from arrays in memory, and resolves once the viewer holds it. `scene` is the scene or its JSON text. `arrays` maps the
   * name of each array to a typed array, or to `{ data, shape }` for an array of more than one dimension. The arrays are read where they
   * are, without a copy. The scene and the arrays are checked as `load` checks them. When a check fails, the promise is rejected with a
   * TychoError, and the viewer stays as it was. The WebGL context, the panels, and the state stay where they fit the new scene. With
   * `keepView` every view stays too, and without it each panel is fitted to what it draws. A call takes precedence over a `load` that
   * is still read.
   */
  async loadArrays(scene: Scene | string, arrays: Readonly<Record<string, ArrayInput>>, options: { keepView?: boolean } = {}): Promise<void> {
    // a getter of the scene, of the arrays, or of the options may begin a later load, which takes precedence
    const ticket = this.loads;
    const { text, next, data, keepView } = checked(() => {
      const text = typeof scene === 'string' ? scene : JSON.stringify(scene);
      const data = new MemoryArrays(arrays);
      // the scene shown is kept for its own text, so that swap leaves everything that is built from the scene alone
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
   * Replaces the arrays named in `arrays` in the scene that `loadArrays` showed, and resolves once the viewer holds them. The arrays are
   * given and checked as in `loadArrays`, and their lengths may change. The views and the state stay. The promise is rejected with a
   * TychoError, and the viewer stays as it was, when a check fails or when the viewer does not show a scene of `loadArrays`.
   */
  async updateArrays(arrays: Readonly<Record<string, ArrayInput>>): Promise<void> {
    const scene = this.scene;
    const shown = this.memory;
    if (scene === null || shown === null) fail('scene', 'updateArrays replaces arrays of a scene that loadArrays showed, and the viewer does not show one');
    const ticket = this.loads;
    const data = checked(() => {
      const data = new MemoryArrays(arrays, shown);
      validate(scene, data);
      return data;
    });
    if (ticket === this.loads) this.swap(scene, this.sceneText, data, true);
  }

  /**
   * Shows `scene` over `data` in place of the scene shown. The renderer, the store, and the state that `scene` can use stay. The top
   * bar, the footer, and the headers of the panels stay as well, unless `scene` differs from the scene shown in more than its
   * trajectory sets, its title, the seconds of its clock, and the labels and the layers of its panels.
   */
  private swap(scene: Scene, text: string, data: MemoryArrays, keepView: boolean): void {
    if (this.shadowRoot === null) this.buildShell();
    this.loads++;
    const old = this.scene;
    // an error in place of the panels, e.g. the one of a load that failed, gives way to the scene as it does in load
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
      this.titleEl.textContent = scene.title ?? '';
      this.buildTopBar();
      this.buildFooter();
    } else if (scene !== old) {
      setText(this.titleEl, scene.title ?? '');
      this.relabelAddGroup();
    }
    if (fresh) {
      this.start();
      if ((this.kiosk || this.hasAttribute('autoplay')) && !reducedMotion()) this.play();
      return;
    }
    if (scene === old) {
      // the stops of a slider over a parameter, the widths of the readouts, and the colorbars are read from the arrays
      this.reserveReadouts([...this.captions, ...[...this.panelDom.values()].flatMap((dom) => dom.readouts)], true);
      if (this.panelDom.size > 0) this.syncWidgets();
      for (const dom of this.panelDom.values()) dom.barsFor = null;
      this.invalidate();
      return;
    }
    // playTo goes on to its step when the new scene has the step at the same time, and the clock runs on without a stop otherwise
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
    // repair falls back to the whole initial state for a clock channel that the scene lacks, which would drop the inputs and the layout
    const kept = store.state;
    store.set(repair(scene, scene.clock.channels.includes(kept.clock.channel) ? kept : { ...kept, clock: scene.initial.clock }));
    if (!rebuilt) return;
    for (const p of this.pickers) p.collapseIfCut();
    if (store.playing) this.showPlaying();
  }

  /** Shows a playing clock on a Playback group built for a paused one. Playback keeps its anchor, from which the stop of playTo is counted. */
  private showPlaying(): void {
    const { anchor, reached } = this;
    this.onChange('playing');
    this.anchor = anchor;
    this.reached = reached;
  }

  // lifecycle

  private start(): void {
    if (this.scene === null || this.store === null || this.renderer !== null || !this.isConnected) return;
    this.canvas = el('canvas');
    this.panelArea.insertBefore(this.canvas, this.panelsEl);
    this.paintCanvas = el('canvas', 'paint');
    this.panelArea.insertBefore(this.paintCanvas, this.panelsEl);
    // a twin's frames are read back from its canvas after each draw
    const twin = this.twin === null ? { transitions: !reducedMotion() } : { preserveDrawingBuffer: true, coarseDrags: false };
    this.renderer = new PanelAreaRenderer(this.canvas, this.scene, this.geometry!, { theme: this.theme!, ...twin });
    this.renderer.onChange = () => this.invalidate();
    this.renderer.onContext = () => {
      viewerContexts.settle();
      this.invalidate();
    };
    // an export draws a twin at once, and needs to know whether it can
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
      this.fitAddGroup();
      this.invalidate();
    });
    this.resizeObserver.observe(this.panelArea);
    this.resizeObserver.observe(this.header);
    this.resizeObserver.observe(this.root);
    this.overlayObserver = new ResizeObserver((entries) => {
      const pids = new Set(entries.map((e) => (e.target.closest('.panel') as HTMLElement | null)?.dataset.id));
      for (const pid of pids) {
        const dom = pid === undefined ? undefined : this.panelDom.get(pid);
        if (dom !== undefined) this.measureOverlay(pid!, dom);
      }
      this.invalidate();
    });
    for (const dom of this.panelDom.values()) this.observeOverlay(dom);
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
  }

  /**
   * Gives the renderer a WebGL context, on a new canvas when it held one before, and shows the error in place of the panels when
   * the browser cannot make one. The renderer of a viewer on the page joins the pool of contexts, which may release it while the
   * viewer is not shown.
   */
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

  /** The computed value of a custom property on the host, or an empty string when it is not set. */
  private hostProperty(name: string): string {
    return typeof getComputedStyle === 'undefined' ? '' : getComputedStyle(this).getPropertyValue(name).trim();
  }

  /** Recolors the controls and a live renderer from the scene's theme, the `theme` attribute, and the custom properties of the host. */
  private applyTheme(): void {
    if (this.scene === null) return;
    this.theme = hostTheme(sceneTheme(this.scene), this.getAttribute('theme'), (name) => this.hostProperty(name));
    for (const [k, v] of Object.entries(controlsTokens(this.theme))) this.style.setProperty(k, v);
    this.renderer?.setTheme(this.theme);
    // the plot of a parameter panel is drawn in the colors of the theme
    for (const dom of this.panelDom.values()) if (dom.plot !== null) dom.barsFor = null;
    if (this.store !== null && this.panelDom.size > 0) this.syncWidgets();
    this.invalidate();
  }

  // state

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
      // a viewer without the attribute `board` leaves alone what a viewer with it stored for the same scene
      const panel = this.pencilPanel;
      if (panel === null) return;
      const boards: Record<string, { panel: string; axes: [number, number]; pencil: boolean; sketches: { closed: boolean; points: number[] }[] }> = {};
      for (const [pid, sketches] of Object.entries(this.board.sketches)) {
        const shown = this.shownPanel(pid)!;
        if (shown.declared !== panel || shown.axes === null) continue;
        const pencil = this.board.mode(pid) === 'sketch';
        if (sketches.length === 0 && !pencil) continue;
        boards[pid] = { panel, axes: shown.axes, pencil, sketches: sketches.map((s) => ({ closed: s.closed, points: Array.from(s.controlPoints) })) };
      }
      const key = storageKey(this.sceneText, 'boards');
      if (Object.keys(boards).length > 0) localStorage.setItem(key, JSON.stringify(boards));
      else localStorage.removeItem(key);
    } catch {
      // localStorage may be unavailable, and the state and the boards are then not saved
    }
  }

  /** Shows on every pencil whether its panel is in the mode `sketch`. A pencil stays in its place and is disabled while its panel shows a 3d camera. */
  private syncPencils(): void {
    for (const [pid, dom] of this.panelDom) {
      if (dom.pencil === null) continue;
      dom.pencil.disabled = this.shownPanel(pid)?.axes == null;
      dom.pencil.setAttribute('aria-pressed', String(this.board.mode(pid) === 'sketch'));
    }
  }

  /**
   * Gives the shown panels with a pencil the sketches that were stored for the scene, from their control points, and presses the pencils
   * that were pressed. A panel takes what was stored under its key while it shows the plane of the stored sketches, unless a load kept its
   * board. A board without a pencil is left to the page that switched it on, which would otherwise find the sketches that it adds at its
   * start doubled. The page is told of the sketches once all of them are added. What a viewer did not write is left out, from the first
   * sketch that the board refuses.
   */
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
          if (b.pencil === true) this.board.setMode(pid, 'sketch');
          for (const s of b.sketches) this.board.add(pid, s.points, { closed: s.closed === true, controlPoints: true });
        } catch {
          // the rest of the record of this panel cannot be read
        }
      }
    });
    this.syncPencils();
  }

  /** Returns to the scene's initial state, removes the sketches of every board, releases every pencil, and discards what was stored of them. */
  reset(): void {
    if (this.scene === null || this.store === null) return;
    const scene = this.scene;
    const store = this.store;
    try {
      if (this.memory === null) {
        localStorage.removeItem(storageKey(this.sceneText));
        if (this.boardPanel !== null) localStorage.removeItem(storageKey(this.sceneText, 'boards'));
      }
    } catch {
      // localStorage may be unavailable, and a state was then never stored
    }
    this.closeMenu(false);
    // the page is told that the sketches are gone once the scene is in its initial state
    this.board.batch(() => {
      for (const pid of Object.keys(this.board.sketches)) {
        this.board.clear(pid);
        if (this.shownPanel(pid)!.declared === this.pencilPanel && this.board.mode(pid) === 'sketch') this.setBoardMode(pid, 'off');
      }
      store.set(structuredClone(scene.initial));
    });
    for (const pid of this.panelDom.keys()) this.renderer?.refit(pid);
  }

  /** The current state snapshot of section 2.8, or null before a scene loads. */
  get state(): State | null {
    return this.store?.state ?? null;
  }

  /**
   * Sets the value of an input of the scene shown, as a control of the viewer does, without the event `tycho-input`. `panel` is the id
   * of a shown panel, which an input of scope `per_panel` needs and any other input ignores. A TychoError is thrown, and the state stays,
   * when the viewer does not show a scene (rule `scene`), for an input that the scene does not declare or a value that does not fit the
   * input (rule `input`), and for an input of scope `per_panel` without a shown panel (rule `input-scope`).
   */
  setInput(id: string, value: InputValue, panel?: string): void {
    const scene = this.scene;
    const store = this.store;
    if (scene === null || store === null) fail('scene', 'setInput sets an input of the scene shown, and the viewer does not show one');
    const v = inputDef(scene, id);
    if (v === undefined) fail('input', `input ${JSON.stringify(id)} is not declared`);
    if (!fits(v, value)) fail('input', `${v.kind} ${id} cannot hold ${JSON.stringify(value)}`);
    if (v.scope === 'per_panel' && (panel === undefined || !Object.hasOwn(store.state.panels, panel)))
      fail(
        'input-scope',
        `input ${id} is kept per panel, and ${panel === undefined ? 'a panel is not given' : `${JSON.stringify(panel)} is not a shown panel`}`,
      );
    store.update((s) => withInput(scene, s, id, value, panel));
  }

  /** Runs what a control of the viewer does to the state, and fires the event `tycho-input` for each input whose value changed. */
  private byControl(run: () => void): void {
    const before = this.store!.state;
    run();
    // a listener may show another scene, hence the changes are read before the first event
    for (const detail of inputChanges(this.scene!, before, this.store!.state))
      this.dispatchEvent(new CustomEvent('tycho-input', { detail, bubbles: true, composed: true }));
  }

  // the board, i.e. sketches and pulls on the panels of a 2d camera. The page `docs/api/javascript.md` describes each member.

  /**
   * The declared panel that a key shows and the two axes of its plane, which are null under a 3d camera and in a parameter panel, or null
   * when no panel has the key.
   */
  private shownPanel(pid: string): { declared: string; axes: [number, number] | null } | null {
    const panels = this.store?.state.panels;
    if (panels === undefined || !Object.hasOwn(panels, pid)) return null;
    const shown = panels[pid]!;
    const declared = this.scene?.panels[shown.panel];
    if (declared !== undefined && isParameterPanel(declared)) return { declared: shown.panel, axes: null };
    const camera = declared === undefined ? 'xy' : shownCamera(declared, shown);
    return { declared: shown.panel, axes: camera === '3d' ? null : planeAxes({ plane: camera }) };
  }

  /** Sets what a press on a shown panel with a 2d camera does: `off` moves the camera, `sketch` draws a sketch, and `pull` draws a pull. */
  setBoardMode(panel: string, mode: BoardMode): void {
    this.board.setMode(panel, mode);
    this.syncPencils();
    this.save();
  }

  /** The sketches of every shown panel with a 2d camera, by the key of the panel. */
  get sketches(): Record<string, Sketch[]> {
    return this.board.sketches;
  }

  /**
   * Fits a sketch to points of the display frame, given as x, y, and z of each, as if they were drawn at the scale that the panel has now,
   * or at the scale `pixelsPerUnit`. With `closed` true the sketch is closed, with false it stays open, and otherwise the closing rule decides.
   * With `controlPoints` true, the points are the control points of the sketch, and nothing is fitted.
   */
  addSketch(panel: string, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    return this.board.add(panel, points, options);
  }

  /** Closes an open sketch, and returns the closed sketch. A sketch that is closed already is returned as it is. */
  closeSketch(panel: string, id: number): Sketch {
    return this.board.close(panel, id);
  }

  /** Removes the active sketch of a panel. */
  undoSketch(panel: string): void {
    this.board.undo(panel);
  }

  /** Removes every sketch of a panel. */
  clearSketches(panel: string): void {
    this.board.clear(panel);
  }

  /** Moves the origin of the pull under way on a panel to a point of the display frame, e.g. to a marker near it. */
  setPullOrigin(panel: string, point: ArrayLike<number>): void {
    this.board.setPullOrigin(panel, point);
  }

  /**
   * The part of the display plane that a panel with a 2d camera shows, along the right and up axes of the camera, and the rectangle of
   * its drawing in CSS px from the top left corner of the viewer. Null for a 3d camera and for a panel that has not been drawn yet.
   */
  panelView(panel: string): PanelView | null {
    const plane = this.board.view(panel);
    if (plane === null) return null;
    const area = this.panelArea.getBoundingClientRect();
    const box = this.getBoundingClientRect();
    // a page may scale the viewer, and the rectangle is in the px of the viewer
    const k = box.width > 0 ? this.offsetWidth / box.width : 1;
    const { x0, x1, y0, y1 } = plane.view;
    return {
      x0,
      x1,
      y0,
      y1,
      left: (area.left - box.left) * k + plane.rect.x,
      top: (area.top - box.top) * k + plane.rect.y,
      width: plane.rect.w,
      height: plane.rect.h,
    };
  }

  private onChange(change: 'state' | 'frame' | 'playing'): void {
    const store = this.store!;
    if (change === 'state') {
      const st = store.state;
      if (st.panels !== this.lastPanels) this.syncPanels();
      if (st.layout !== this.lastLayout || st.panels !== this.lastPanels) this.layoutDom();
      this.lastPanels = st.panels;
      this.lastLayout = st.layout;
      this.syncWidgets();
      this.save();
    } else if (change === 'playing') {
      const t = this.playback;
      if (t !== null) {
        const label = store.playing ? 'Pause (k)' : 'Play (k)';
        t.play.replaceChildren(icon(store.playing ? 'pause' : 'play'));
        t.play.setAttribute('aria-label', label);
        t.play.title = label;
        t.play.classList.toggle('on', store.playing);
      }
      this.meter.reset();
      const clock = this.scene!.clock;
      if (store.playing) {
        // playback resumes from the time that was held, between two frame indices, and from the start once a clock that
        // ends with a stop holds the end of its loop, as a video plays again (rule `steps`)
        const ended = clock.end === 'stop' && this.heldProgress !== null && this.heldProgress >= 1 - 2e-9;
        this.anchor = { index: ended ? 0 : this.heldProgress === null ? store.frame : this.heldProgress * clock.frame_count, time: performance.now() };
        this.heldProgress = null;
      } else if (this.reached !== null) this.heldProgress = positionProgress(this.reached, clock.frame_count);
      this.reached = null;
      if (!store.playing) this.stopAt = null;
      if (t !== null) this.showRate(null);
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

  /** Stops the animation loop when the element stops being shown, and restarts it when the element comes back, with the clock where it paused. */
  private syncShown(): void {
    const shown = this.intersecting && !document.hidden;
    if (shown === this.shown) return;
    this.shown = shown;
    const renderer = this.renderer;
    if (shown) this.retook = false;
    if (renderer !== null && renderer.connected && this.twin === null) {
      // a context that the browser took while the viewer was not shown is made again at the next draw, which joins the pool again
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
      this.anchor = { index: this.playPosition(), time: performance.now() };
    }
    this.invalidate();
  }

  /** The loop position that playback last reached, between two frame indices, so that a new anchor does not move the picture back to a frame index. */
  private playPosition(): number {
    return this.reached ?? this.store!.frame;
  }

  /**
   * One animation frame. In live playback it maps wall time to a loop position, whose integer part is the
   * frame index the controls show, and draws at the fractional progress every frame. Otherwise it draws
   * if anything changed.
   */
  private tick(now: number): void {
    this.raf = 0;
    this.board.flush();
    const store = this.store!;
    const clock = this.scene!.clock;
    if (store.playing) {
      let x = loopPosition(this.anchor.index, now - this.anchor.time, 1000, clock.frame_count, this.speed, loopSeconds(clock));
      const stop = this.stopAt;
      // a clock that ends with a stop holds the end of its loop, as a video does (rule `steps`)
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
    if (this.dirty) {
      this.dirty = false;
      if (this.draw()) this.countDraw(now);
    }
    if (store.playing) this.schedule();
  }

  /**
   * Counts a draw presented at `now`, the time given to a callback of requestAnimationFrame, in the frame rate. A page that draws over
   * the viewer calls it after each of its draws. A time at or before the last counted draw is not counted, hence a frame drawn by both
   * the page and the viewer is counted once. One timer shows dashes one second after the last draw, and it is set again only when it
   * fires while draws still come, rather than at every draw.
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

  /** Shows the frame rate in the Playback group, and fires the event `tycho-fps` when its text changes. */
  private showRate(report: FrameReport | null): void {
    const text = fpsText(report);
    const t = this.playback;
    if (t !== null) {
      setText(t.fps, text);
      const title = fpsTitle(report);
      if (t.fps.title !== title) t.fps.title = title;
    }
    if (text === this.rateText) return;
    this.rateText = text;
    this.dispatchEvent(new CustomEvent('tycho-fps', { detail: report, bubbles: true, composed: true }));
  }

  /** Reads the panel area's size once per resize, so that the draw loop never forces a layout. */
  private measurePanelArea(): void {
    this.panelAreaSize = { w: this.panelArea.clientWidth, h: this.panelArea.clientHeight };
  }

  /**
   * Draws the panel area and its overlays at the pixel ratio of the screen, at most 2, or at `ratio` when it is given, and returns
   * whether it drew. It does not draw without a renderer, a WebGL context, or an area.
   */
  private draw(ratio = Math.min(window.devicePixelRatio || 1, 2)): boolean {
    const renderer = this.renderer;
    const store = this.store!;
    const scene = this.scene!;
    if (renderer === null) return false;
    const st = store.state;
    const { w, h } = this.panelAreaSize;
    if (w < 1 || h < 1) return false;
    // a viewer makes its context when it first draws, and again after the pool released it, or after the browser took it once there is room
    const retake = renderer.connected && !renderer.live && this.twin === null && !this.retook && viewerContexts.room(renderer);
    if (retake) this.retook = true;
    if ((!renderer.connected || retake) && !this.connect()) return false;
    const q =
      store.playing && this.reached !== null
        ? positionProgress(this.reached, scene.clock.frame_count)
        : (this.heldProgress ?? store.frame / scene.clock.frame_count);
    const errors = renderer.renderAt(st, q, w, h, ratio);
    this.paint(q, w, h, ratio);
    if (this.animatedLayout) this.layoutDom(q);
    for (const [pid, dom] of this.panelDom) {
      // a panel panned or zoomed off its camera keyframes offers to follow them again
      const off = renderer.offKeys?.(pid) ?? false;
      if (dom.follow.hidden === off) dom.follow.hidden = !off;
      for (const r of dom.readouts) fillReadout(r, this.pieces(pid, r.parts, q));
      if (dom.barsFor !== st) {
        if (dom.plot === null) this.syncBars(pid, dom);
        else this.syncPlot(pid, dom);
        dom.barsFor = st;
      }
      setText(dom.error, errors.get(pid) ?? dom.plotError);
      dom.plot?.draw(ratio);
    }
    const first = captionPanel(scene, st);
    for (const r of this.captions) fillReadout(r, this.pieces(first, r.parts, q));
    if (this.playback) {
      setRange(this.playback.scrub, store.frame);
      setText(this.playback.frame, `${store.frame} / ${scene.clock.frame_count}`);
    }
    const tSec = q * timelineSeconds(scene.clock);
    for (const w of this.sceneWidgets) showInRange(w, tSec);
    for (const dom of this.panelDom.values()) for (const w of dom.widgets) showInRange(w, tSec);
    for (const p of this.pickers) p.setTime(tSec);
    if (this.stepsCap !== null) {
      const steps = scene.steps ?? [];
      const cur = this.currentStep;
      const idx = steps.findIndex((st) => st.id === cur);
      if (cur !== null && this.stepsCap.select.value !== cur) this.stepsCap.select.value = cur;
      const first = idx <= 0 && tSec <= (steps[0]?.at ?? 0) + 1e-6;
      const last = idx >= steps.length - 1;
      if (this.stepsCap.prev.disabled !== first) this.stepsCap.prev.disabled = first;
      if (this.stepsCap.next.disabled !== last) this.stepsCap.next.disabled = last;
    }
    return true;
  }

  /** Whether a split of the layout moves with the timeline, so that the panels' elements follow it at every frame. */
  private get animatedLayout(): boolean {
    const keyed = (n: Layout): boolean => n.kind === 'split' && (n.keyframes !== undefined || keyed(n.a) || keyed(n.b));
    return this.store !== null && keyed(this.store.state.layout);
  }

  /** Paints the labels, the boxes, the panel fades, and the overlays over the panel area at progress `q`. */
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
    paintPanelArea(g, renderer, this.scene, this.store!.state, this.theme, q, w, h, (pid, parts) => {
      const r = this.pieces(pid, parts, q);
      return 'error' in r ? [] : r;
    });
    if (this.twin === null) this.board.paint(g, this.theme);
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

  // playback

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

  private step(by: number): void {
    const store = this.store;
    if (store === null) return;
    this.pause();
    this.heldProgress = null;
    store.setFrame(store.frame + by);
  }

  // steps (rule `steps`)

  /** The steps of the scene, in order of time. */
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

  /** Shows time `t` of the timeline, in seconds, paused. A time at the end of the loop holds its last picture. */
  seek(t: number): void {
    const scene = this.scene;
    const store = this.store;
    if (scene === null || store === null || !Number.isFinite(t)) return;
    const L = timelineSeconds(scene.clock);
    const q = Math.min(Math.max(t / L, 0), 1 - 1e-9);
    this.stopAt = null;
    this.pause();
    this.heldProgress = q;
    this.reached = null;
    store.setFrame(Math.min(scene.clock.frame_count - 1, Math.floor(q * scene.clock.frame_count)));
    this.invalidate();
  }

  /** Shows a step, given by its id or its index, paused. */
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
    // the target is counted from the loop of the time shown, hence playback takes a new anchor there, in [0, frameCount)
    if (store.playing) this.anchor = { index: positionProgress(this.playPosition(), frameCount) * frameCount, time: performance.now() };
    else this.heldProgress ??= store.frame / frameCount;
    store.setPlaying(true);
    this.stopAt = { x: target, index };
  }

  /** Plays to the next step, and returns its id, or null when the time shown is at or past the last step. */
  next(): string | null {
    const t = this.time + 1e-6;
    const i = this.steps.findIndex((st) => st.at > t);
    if (i < 0) return null;
    this.playTo(i);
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
      // a clock that ends with a stop does not play around to a stage behind the time shown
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

  /** Goes to a frame, playing on from there when playing. */
  private seekFrame(frame: number): void {
    const store = this.store!;
    store.setFrame(frame);
    this.reached = null;
    this.heldProgress = null;
    this.stopAt = null;
    if (store.playing) this.anchor = { index: store.frame, time: performance.now() };
  }

  private onKey(ev: KeyboardEvent): void {
    if (this.useKey(ev)) ev.stopPropagation();
  }

  /**
   * Acts on a key that reached the element, and returns whether the viewer used it. A key used by a focused control counts as
   * used, since a listener on the document, such as reveal.js's, sees the event retargeted to the element and cannot tell.
   */
  private useKey(ev: KeyboardEvent): boolean {
    if (this.store === null || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
    if (ev.key === 'Escape') {
      if (this.menu !== null) this.closeMenu(true);
      else if (!this.closeExport?.()) return false;
      ev.preventDefault();
      return true;
    }
    const action = keyAction(ev.key, ev.shiftKey, this.scene!.clock.frame_count, ev.code);
    const target = ev.composedPath()[0] as Element | undefined;
    // a key that a focused control takes itself, such as Space on a button, is left to the control, and the other keys act
    // on the viewer, so that 0 rewinds the loop right after a click on a tab
    if (target !== undefined && ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(target.tagName)) {
      if (controlUsesKey(target.tagName, (target as HTMLInputElement).type, ev.key)) return true;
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
      // the panel under the pointer, or every panel with a 3d camera when the pointer is over none of them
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
    if (!this.hasPlayback() && !this.kiosk) return false;
    ev.preventDefault();
    if (action.kind === 'toggle') this.store.setPlaying(!this.store.playing);
    else if (action.kind === 'step') this.step(action.by);
    else this.seekFrame(action.frame);
    return true;
  }

  /** Returns every panel with camera keyframes to its keyframes, and fits every other panel's camera to what it draws. */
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

  /** Moves the first shared slider by `by` stops, and returns false when there is not a slider with stops to move. */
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
    this.playback = null;
    this.stepsCap = null;
    if (this.hasPlayback()) {
      const cap = capsule('Playback', 'playback');
      const play = iconButton('play', 'Play (k)', 'Play (k)', 'icon play');
      play.addEventListener('click', () => this.store!.setPlaying(!this.store!.playing));
      const scrub = el('input', 'scrub');
      scrub.type = 'range';
      scrub.min = '0';
      scrub.max = String(scene.clock.frame_count - 1);
      scrub.step = '1';
      scrub.setAttribute('aria-label', 'Frame');
      scrub.addEventListener('pointerdown', stop);
      scrub.addEventListener('input', () => {
        this.pause();
        this.store!.setFrame(Number(scrub.value));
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
        this.anchor = { index: this.playPosition(), time: performance.now() };
        this.refreshExport?.();
      });
      cap.append(play, scrub, frame, withChevron(speed));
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
      fps.title = fpsTitle(null);
      cap.append(fps);
      this.footer.append(cap);
      this.playback = { play, scrub, frame, fps, channel };
    }
    if ((scene.steps?.length ?? 0) > 0) {
      const stepsCap = capsule('Steps', 'steps');
      const prev = iconButton('chevronLeft', 'Previous step', 'Previous step');
      prev.addEventListener('click', () => this.previous());
      const select = el('select', 'step-select');
      select.setAttribute('aria-label', 'Step');
      scene.steps!.forEach((st, i) => {
        const o = el('option', undefined, `${i + 1}/${scene.steps!.length} · ${st.label ?? st.id}`);
        o.value = st.id;
        select.appendChild(o);
      });
      select.addEventListener('change', () => {
        if (select.value !== '') this.goto(select.value);
      });
      const next = iconButton('chevronRight', 'Next step', 'Next step');
      next.addEventListener('click', () => this.next());
      stepsCap.append(prev, withChevron(select), next);
      this.footer.append(stepsCap);
      this.stepsCap = { root: stepsCap, prev, next, select };
    }
    const view = capsule('View', 'view');
    const fit = iconButton('house', 'Reset every view', "Reset every view: return each panel to its timeline's camera, or fit it to what it draws (F)");
    fit.addEventListener('click', () => this.fitAll());
    const reset = iconButton('rotateCcw', 'Reset scene', 'Reset scene: panels, layout, and controls as written');
    reset.addEventListener('click', () => this.byControl(() => this.reset()));
    view.append(fit, reset);
    this.footer.append(view);
    this.placeExport();
  }

  // video export

  /**
   * Exports a video of the current state, at the viewer's playback speed unless `options.speed` is set, and resolves to an MP4
   * blob. The frames show what a kiosk viewer of this size shows when `options.kiosk` is true, which is the default for a kiosk
   * viewer, and the panel area over its caption readouts otherwise. It rejects for the reasons that exportVideo in export.ts lists, and
   * when the viewer has not loaded a scene.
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
    return runExport(source, { speed: this.speed, ...options });
  }

  /** The size in CSS pixels of what an export shows at the size of this viewer, i.e. the whole viewer for a kiosk, and the panel area over the caption readouts otherwise. */
  private pictureSize(kiosk: boolean): { w: number; h: number } {
    if (kiosk) return { w: this.clientWidth, h: this.clientHeight };
    const stats = this.kiosk ? 0 : this.statsEl.offsetHeight;
    return { w: this.panelArea.clientWidth, h: this.panelArea.clientHeight + stats };
  }

  /**
   * Lays out a hidden twin of this viewer at w by h CSS pixels, with a frozen copy of the state, for an export to draw. The twin
   * lives in this viewer's shadow root, hence it inherits the font, the custom properties, and the theme of this viewer.
   */
  private async openTwin(kind: 'kiosk' | 'picture', w: number, h: number, ratio: number): Promise<Picture> {
    const twin = document.createElement(this.localName) as TychoViewerElement;
    twin.twin = kind;
    const theme = this.getAttribute('theme');
    if (theme !== null) twin.setAttribute('theme', theme);
    twin.style.cssText = `position: absolute; left: 0; top: 0; width: ${w}px; height: ${h}px; min-height: 0; visibility: hidden; pointer-events: none;`;
    twin.tabIndex = -1;
    twin.setAttribute('aria-hidden', 'true');
    twin.buildShell();
    twin.scene = this.scene;
    twin.sceneText = this.sceneText;
    twin.geometry = this.geometry;
    twin.store = new Store(structuredClone(this.store!.state), this.scene!.clock.frame_count);
    twin.choice = twin.templateChoice();
    twin.statusEl.hidden = true;
    twin.titleEl.textContent = this.scene!.title ?? '';
    this.root.appendChild(twin);
    try {
      // the theme is read from the computed style, which the twin has once it is in the page
      twin.applyTheme();
      twin.buildTopBar();
      twin.buildFooter();
      twin.start();
      if (twin.renderer === null) throw new Error(twin.statusEl.textContent ?? 'the export cannot draw the panel area');
      // a first frame builds the panels' draws, whose body images are decoded, and the fonts are loaded, before the video starts
      twin.drawAt(0, 0, ratio);
      await twin.renderer.ready();
      await document.fonts?.ready;
    } catch (e) {
      twin.stop();
      twin.remove();
      throw e;
    }
    return {
      draw: (g, index, q) => {
        twin.drawAt(index, q, ratio);
        rasterize(g, twin);
      },
      close: () => {
        twin.stop();
        twin.remove();
      },
    };
  }

  /** Draws a twin at frame index `index` and progress `q`, at `ratio` canvas pixels per CSS pixel. */
  private drawAt(index: number, q: number, ratio: number): void {
    this.store!.setFrame(index);
    // the progress is held at the frame index of the export's schedule, which may round differently from the progress
    this.heldValue = q;
    this.heldFrame = index;
    this.measurePanelArea();
    this.layoutDom(q);
    for (const [pid, dom] of this.panelDom) this.measureOverlay(pid, dom);
    this.draw(ratio);
  }

  /** Builds the export capsule at the end of the footer, after removing the one built before, unless the attribute `noexport` is set. */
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
    cap.appendChild(button);
    this.footer.appendChild(cap);
    this.exportParts.push(cap);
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
    // the size of the panels preset depends on the rate, since the size and the rate must fit one H.264 level together
    const panelsSize = () => sizePreset('panels', this.pictureSize(this.kiosk), window.devicePixelRatio || 1, Number(fps.value));
    const loops = select(
      'Loops',
      EXPORT_LOOPS.map((n) => [String(n), n === 1 ? '1 loop' : `${n} loops`]),
    );
    const info = el('span', 'info');
    const start = el('button', 'btn primary', 'Start');
    start.type = 'button';
    // the progress and the Cancel button, which takes the place of Start, keep their places while idle (hard invariant 7, #131)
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
    // one loop at the highest rate that fits EXPORT_LIMITS at the current speed, or at the lowest rate when every rate exceeds them
    const preselect = () => {
      if (running !== null) return;
      const clock = this.scene!.clock;
      loops.value = '1';
      fps.value = String(defaultExportFps(clock.frame_count, this.speed, loopSeconds(clock)) ?? EXPORT_FPS[0]);
    };
    const refresh = () => {
      if (running !== null) return;
      const st = panelsSize();
      const clock = this.scene!.clock;
      const sch = frameSchedule(clock.frame_count, Number(fps.value), Number(loops.value), this.speed, 0, loopSeconds(clock));
      const refused = checkExport(sch.count, Number(fps.value));
      const panels = size.value === 'panels' ? `${st.width}×${st.height}, ` : '';
      info.textContent = refused ?? `${panels}${sch.count} frames, ${sch.duration.toFixed(1)} s at ${this.speed}× speed`;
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
        (this.scene!.title ?? 'tycho')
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

  // the top bar

  private makeWidget(control: Exclude<Control, { kind: 'playback' }>, panel: string | undefined): Widget | null {
    const scene = this.scene!;
    const showRange = 'show_range' in control ? control.show_range : undefined;
    if (control.kind === 'action') {
      const btn = el('button', 'btn', control.label);
      btn.type = 'button';
      btn.addEventListener('pointerdown', stop);
      btn.addEventListener('click', () => this.runAction(control.from, control.to));
      return { el: btn, showRange, sync: () => undefined };
    }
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
      f.appendChild(el('span', 'k', control.label));
      f.addEventListener('pointerdown', stop);
      return f;
    };
    const compactAt = panel === undefined ? TOP_BAR_COMPACT_TABS_MIN_CHOICES : 4;
    if (control.kind === 'tabs' && v.kind === 'choice' && v.values.length >= compactAt) {
      // a compact select where a row of tabs would not fit
      const c = v as Choice;
      const select = el('select');
      c.values.forEach((value, i) => {
        const o = el('option', undefined, c.labels?.[i] ?? value);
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
      wrapper.append(el('span', 'k', control.label), s.el);
      wrapper.addEventListener('pointerdown', stop);
      return { el: wrapper, showRange, sync: (scope) => s.set(String(current(scope))) };
    }
    if (control.kind === 'toggle' && v.kind === 'toggle') {
      const box = el('input');
      box.type = 'checkbox';
      if (control.color !== undefined) box.style.accentColor = control.color;
      box.addEventListener('change', () => write(box.checked));
      const f = field();
      if (control.color !== undefined) {
        const sw = el('span', 'swatch');
        sw.style.background = control.color;
        f.insertBefore(sw, f.firstChild);
      }
      f.prepend(box);
      return { el: f, showRange, sync: (scope) => void (box.checked = current(scope) === true) };
    }
    if (control.kind === 'slider' && v.kind === 'parameter') {
      const range = el('input');
      range.type = 'range';
      range.min = '0';
      range.step = '1';
      const out = el('output');
      let stops: number[] = [];
      // the output takes the width of the widest value of the parameter in the arrays shown, or between them, which a drag on a colorbar
      // sets. The width only grows (hard invariant 7, #131)
      let widthFor: unknown = null;
      let width = 7;
      range.addEventListener('input', () => {
        setRange(range, Number(range.value));
        const value = stops[Number(range.value)];
        if (value !== undefined) write(value);
      });
      const f = field();
      f.append(range, out);
      return {
        el: f,
        showRange,
        sync: (scope) => {
          stops = sliderStops(scope, this.geometry!.sets, control as Extract<Control, { kind: 'slider' }>);
          if (widthFor !== this.geometry!.sets && v.parameter !== undefined) {
            widthFor = this.geometry!.sets;
            let [lo, hi] = [Infinity, -Infinity];
            for (const x of parameterValues(scene, this.geometry!.sets, v.parameter)) [lo, hi] = [Math.min(lo, x), Math.max(hi, x)];
            const values = lo <= hi ? [...parameterValues(scene, this.geometry!.sets, v.parameter), ...numberValues(lo, hi)] : [];
            const n = widestText(values, (x) => formatNumber(x));
            if (n > width) out.style.minWidth = `${(width = n)}ch`;
          }
          range.disabled = stops.length === 0;
          range.max = String(Math.max(0, stops.length - 1));
          const value = current(scope) as number;
          setRange(range, Math.max(0, nearestStop(stops, value)));
          out.textContent = formatNumber(value);
        },
      };
    }
    if (control.kind === 'slider' && v.kind === 'number') {
      const range = el('input');
      range.type = 'range';
      range.min = String(v.min);
      range.max = String(v.max);
      range.step = v.step !== undefined ? String(v.step) : 'any';
      const decimals = sliderDecimals(v.min, v.max, v.step);
      const out = el('output');
      out.style.minWidth = `${Math.max(
        7,
        widestText(numberValues(v.min, v.max, v.step), (x) => formatNumber(x, undefined, decimals)),
      )}ch`;
      range.addEventListener('input', () => {
        const num = Number(range.value);
        setRange(range, num);
        write(num);
      });
      const f = field();
      f.append(range, out);
      return {
        el: f,
        showRange,
        sync: (scope) => {
          const num = Number(current(scope));
          setRange(range, num);
          out.textContent = formatNumber(num, undefined, decimals);
        },
      };
    }
    return null;
  }

  /**
   * The per-panel choice that the frame handle of a panel shows, i.e. the one that the frame of a declared panel reads, or else the first.
   * The choice of an axis of a parameter panel is left out, since the header of that panel shows it.
   */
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

  /** What the Add panel group offers, i.e. every declared panel by its label or id. */
  private templates(): Template[] {
    return Object.entries(this.scene!.panels).map(([id, p]) => ({ kind: 'declared' as const, panel: id, label: p!.label ?? id }));
  }

  private buildTopBar(): void {
    const scene = this.scene!;
    this.varsEl.replaceChildren();
    this.sceneWidgets = [];
    for (const p of this.pickers) p.dispose();
    this.pickers = [];
    const mobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;
    for (const c of scene.controls ?? []) {
      if (c.kind === 'playback') continue;
      if (c.kind === 'points_2d') {
        const picker = new PoleZeroPicker(c as Points2dControl, mobile, (updates) => {
          this.byControl(() => this.store!.update((s) => updates.reduce((acc, [id, val]) => withInput(scene, acc, id, val), s)));
        });
        this.panelArea.appendChild(picker.el);
        this.pickers.push(picker);
        continue;
      }
      if (c.kind !== 'action' && inputDef(scene, c.input)?.scope === 'per_panel') continue;
      const w = this.makeWidget(c, undefined);
      if (w) {
        this.sceneWidgets.push(w);
        this.varsEl.appendChild(w.el);
      }
    }
    this.buildAddGroup();
    this.statsEl.replaceChildren();
    this.captions = (scene.readouts ?? []).filter((r) => r.place === 'caption').map((r) => buildReadout(r.parts, 'wide'));
    this.statsEl.append(...this.captions.map((r) => r.root));
    this.reserveReadouts(this.captions);
  }

  /** Reserves the widths of the tiles of `readouts` over the scene and the arrays shown, or only of the parts read from the arrays with `arraysOnly`. */
  private reserveReadouts(readouts: ReadoutDom[], arraysOnly = false): void {
    const scene = this.scene!;
    const sets = this.geometry!.sets;
    for (const r of readouts) reserveTiles(r, (p) => (arraysOnly && !readsArrays(scene, p) ? null : partChars(scene, sets, p)));
  }

  private buildAddGroup(): void {
    this.addEl.replaceChildren();
    const items = this.templates();
    const group = el('div', 'handles');
    group.appendChild(el('span', 'k', 'Add panel'));
    this.addHandles = [];
    this.addLabels = [];
    for (const t of items) {
      const c = buildHandle(t.label, false);
      c.body.setAttribute('role', 'button');
      c.body.tabIndex = 0;
      c.body.setAttribute('aria-roledescription', 'draggable');
      c.body.title = 'Drag onto a panel: an edge splits it, the center replaces it. Click to add a panel.';
      c.body.addEventListener('pointerdown', (ev) => this.startDrag(ev, t, c.body, c.root));
      c.body.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        ev.stopPropagation();
        this.addPanel(t);
      });
      group.appendChild(c.root);
      this.addHandles.push(c.root);
      this.addLabels.push({ template: t, label: c.label });
    }
    const fallback = el('button', 'btn');
    fallback.type = 'button';
    fallback.setAttribute('aria-haspopup', 'menu');
    fallback.setAttribute('aria-expanded', 'false');
    fallback.append(icon('plus'), el('span', undefined, 'Add panel'), icon('chevronRight', 'chev'));
    fallback.hidden = true;
    fallback.addEventListener('pointerdown', stop);
    fallback.addEventListener('click', () =>
      this.openMenu(
        fallback,
        items.map((t) => ({ label: t.label, run: () => this.addPanel(t) })),
      ),
    );
    this.addEl.append(group, fallback);
    this.addGroup = group;
    this.addButton = fallback;
    this.fitAddGroup();
  }

  /** Writes the labels of the declared panels into the panel handles of the Add panel group, which stay, and closes the menu of the Add panel button. */
  private relabelAddGroup(): void {
    const templates = this.templates();
    let changed = false;
    for (const [i, { template, label }] of this.addLabels.entries()) {
      const text = templates[i]!.label;
      if (template.label === text) continue;
      template.label = text;
      label.textContent = text;
      changed = true;
    }
    if (!changed) return;
    this.closeMenu(false);
    this.fitAddGroup();
  }

  /** Shows the panel handles on one line, or the single Add panel menu button when they would wrap. */
  private fitAddGroup(): void {
    const group = this.addGroup;
    const button = this.addButton;
    if (group === null || button === null || this.addHandles.length < 2) return;
    const focused = this.shadowRoot?.activeElement ?? null;
    group.hidden = false;
    button.hidden = true;
    const first = this.addHandles[0]!;
    const last = this.addHandles[this.addHandles.length - 1]!;
    const wraps = last.offsetTop > first.offsetTop + first.offsetHeight / 2;
    group.hidden = wraps;
    button.hidden = !wraps;
    if (wraps && focused !== null && group.contains(focused)) button.focus();
  }

  private addPanel(t: Template): void {
    this.store!.update((s) => withAdd(this.scene!, s, t, MAX_PANELS, (id) => this.isTall(id)));
  }

  private isTall(pid: string): boolean {
    const r = this.panelDom.get(pid)?.host.getBoundingClientRect();
    return r !== undefined && r.width < r.height;
  }

  // menus

  /** Opens a menu under `anchor`, or closes it when it is the one open. */
  private openMenu(anchor: HTMLElement, entries: MenuEntry[]): void {
    const again = this.menu?.anchor === anchor;
    this.closeMenu(false);
    if (again) return;
    const menu = el('div', 'menu');
    menu.setAttribute('role', 'menu');
    const items: HTMLButtonElement[] = [];
    for (const e of entries) {
      const b = el('button', undefined, e.label);
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      b.addEventListener('click', () => {
        this.closeMenu(true);
        e.run();
      });
      menu.appendChild(b);
      items.push(b);
    }
    menu.addEventListener('pointerdown', stop);
    menu.addEventListener('keydown', (ev) => {
      const i = items.indexOf(this.shadowRoot!.activeElement as HTMLButtonElement);
      const n = items.length;
      const go = (k: number) => items[((k % n) + n) % n]?.focus();
      if (ev.key === 'ArrowDown') go(i + 1);
      else if (ev.key === 'ArrowUp') go(i - 1);
      else if (ev.key === 'Home') go(0);
      else if (ev.key === 'End') go(n - 1);
      else if (ev.key === 'Escape') this.closeMenu(true);
      else if (ev.key === 'Tab') this.closeMenu(false);
      else return;
      if (ev.key !== 'Tab') ev.preventDefault();
      ev.stopPropagation();
    });
    this.root.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    const below = r.bottom + 4 + menu.offsetHeight <= window.innerHeight;
    menu.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${below ? r.bottom + 4 : Math.max(4, r.top - menu.offsetHeight - 4)}px`;
    anchor.setAttribute('aria-expanded', 'true');
    const outside = (ev: Event) => {
      const path = ev.composedPath();
      if (!path.includes(menu) && !path.includes(anchor)) this.closeMenu(false);
    };
    window.addEventListener('pointerdown', outside, true);
    this.menu = {
      anchor,
      close: (focus) => {
        menu.remove();
        anchor.setAttribute('aria-expanded', 'false');
        window.removeEventListener('pointerdown', outside, true);
        if (focus) anchor.focus();
      },
    };
    items[0]?.focus();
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
        setText(dom.handleLabel, declared.label ?? panel.panel);
        continue;
      }
      const frame = typeof declared.frame === 'string' ? declared.frame : String(this.panelValue(scope, declared.frame.input));
      const f = Object.hasOwn(scene.frames, frame) ? scene.frames[frame] : undefined;
      const frameLabel = f?.label ?? frame;
      dom.title.textContent = declared.label ?? panel.panel;
      // the frame handle already names a panel whose title is empty or repeats the label of its frame
      dom.title.hidden = declaredCount < 2 || dom.title.textContent === '' || dom.title.textContent === frameLabel;
      const vf = declared.frame;
      const framedBy = typeof vf === 'string' ? null : vf.input;
      if (choice !== null && dom.select !== null) {
        const value = String(this.panelValue(scope, choice.id));
        dom.select.value = value;
        setText(dom.handleLabel, choice.def.labels?.[choice.def.values.indexOf(value)] ?? value);
        dom.meta.textContent = frameLabel;
        // a panel control over the frame already shows it
        dom.meta.hidden =
          framedBy === choice.id ||
          (framedBy !== null &&
            (scene.controls ?? []).some(
              (c) => c.kind !== 'playback' && c.kind !== 'action' && c.input === framedBy && inputDef(scene, framedBy)?.scope === 'per_panel',
            ));
      } else {
        setText(dom.handleLabel, frameLabel);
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

  // panels and layout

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
    // a camera that the camera switch chose drops the board of its panel, and a 3d camera does not have a board
    this.syncPencils();
  }

  private createPanelDom(pid: string, panel: ShownPanel): void {
    const scene = this.scene!;
    const declared = scene.panels[panel.panel]!;
    const plotted = isParameterPanel(declared) ? declared : null;
    const host = el('div', 'panel');
    host.dataset.id = pid;
    const body = el('div', 'pbody');
    // a panel readout reads through the reference of its panel, which a parameter panel does not have
    const readouts = plotted !== null ? [] : (scene.readouts ?? []).filter((r) => r.place === 'panel').map((r) => buildReadout(r.parts, 'stack'));
    this.reserveReadouts(readouts);
    const preadout = el('div', 'preadout');
    preadout.append(...readouts.map((r) => r.root));
    const error = el('div', 'perror');
    const bars = el('div', 'cbars');
    const drop = el('div', 'drop');
    const dropLabel = el('span');
    drop.appendChild(dropLabel);
    drop.hidden = true;
    const follow = el('button', 'btn follow');
    follow.type = 'button';
    follow.append(icon('house'), el('span', undefined, 'Timeline view'));
    follow.title = "Back to the timeline's camera (F returns every panel)";
    follow.hidden = true;
    follow.addEventListener('pointerdown', stop);
    follow.addEventListener('click', () => this.fitPanel(pid));
    // the keys of a 3d camera act on the panel under the pointer
    const hint = buildHint();
    hint.hidden = plotted !== null;
    body.append(preadout, error, bars, drop, follow, hint);
    body.addEventListener('pointerenter', () => (this.hovered = pid));
    body.addEventListener('pointerleave', () => {
      if (this.hovered === pid) this.hovered = null;
    });
    body.addEventListener('dblclick', () => {
      if (this.board.mode(pid) === 'off') this.fitPanel(pid);
    });
    const header = el('div', 'pheader');
    const title = el('span', 't');
    const choice = plotted !== null ? null : this.choice;
    const handle = buildHandle('', choice !== null, choice === null ? [] : choice.def.values.map((value, i) => choice.def.labels?.[i] ?? value));
    handle.body.title = 'Drag to move the panel: onto an edge of another to place it there, onto its center to swap';
    if (choice !== null && handle.select !== null) {
      const select = handle.select;
      select.setAttribute('aria-label', choice.label);
      choice.def.values.forEach((value, i) => {
        const o = el('option', undefined, choice.def.labels?.[i] ?? value);
        o.value = value;
        select.appendChild(o);
      });
      select.addEventListener('change', () => this.byControl(() => this.store!.update((s) => withInput(scene, s, choice.id, select.value, pid))));
    }
    const meta = el('span', 'm');
    // the handle names a parameter panel, whose header does not have a title or a frame beside it
    title.hidden = meta.hidden = plotted !== null;
    const pc = el('span', 'pc mini');
    const widgets: Widget[] = [];
    // the menus of the axes of a parameter panel whose parameter a choice gives
    const axes = plotted === null ? [] : ([plotted.x, plotted.y] as const).map((a) => (typeof a === 'string' ? null : a.input));
    axes.forEach((id, k) => {
      if (id === null || inputDef(scene, id)?.kind !== 'choice') return;
      const w = this.axisMenu(pid, id, k === 0 ? 'x' : 'y', k === 0 ? 'Horizontal axis' : 'Vertical axis');
      widgets.push(w);
      pc.appendChild(w.el);
    });
    for (const c of scene.controls ?? []) {
      if (c.kind === 'playback' || c.kind === 'action' || inputDef(scene, c.input)?.scope !== 'per_panel') continue;
      if ((choice !== null && c.kind === 'tabs' && c.input === choice.id) || axes.includes(c.input)) continue;
      const w = this.makeWidget(c, pid);
      if (w) {
        widgets.push(w);
        pc.appendChild(w.el);
      }
    }
    const pencil = panel.panel === this.pencilPanel ? iconButton('pencil', 'Sketch', 'Sketch: draw on this panel', 'icon pencil') : null;
    pencil?.setAttribute('aria-pressed', String(this.board.mode(pid) === 'sketch'));
    pencil?.addEventListener('click', () => this.setBoardMode(pid, this.board.mode(pid) === 'sketch' ? 'off' : 'sketch'));
    const home = iconButton(
      'house',
      'Reset view',
      `Reset view: ${plotted !== null ? 'show every member' : 'fit to what this panel draws'} (F resets every panel)`,
    );
    home.addEventListener('click', () => this.fitPanel(pid));
    let plot: ParameterPlot | null = null;
    if (plotted !== null) {
      const kept = this.plotViews.get(pid);
      plot = new ParameterPlot(
        { pick: (input, value) => this.byControl(() => this.store!.update((s) => withInput(scene, s, input, value))), invalidate: () => this.invalidate() },
        home,
        kept?.panel === panel.panel ? kept.view : undefined,
      );
      body.prepend(plot.canvas);
    }
    const close = iconButton('x', 'Close panel', 'Close panel');
    close.addEventListener('click', () => this.store!.update((s) => withoutPanel(s, pid)));
    const camera = offersCameraSwitch(declared) ? buildCameraSwitch() : null;
    camera?.select.addEventListener('change', () => this.store!.update((s) => withCamera(scene, s, pid, camera.select.value as CameraName)));
    const tools = el('span', 'tools');
    tools.append(...(camera === null ? [] : [camera.root]), ...(pencil === null ? [] : [pencil]), home, close);
    header.append(title, handle.root, meta, pc, el('span', 'sp'), tools);
    header.addEventListener('pointerdown', (ev) => this.startDrag(ev, { kind: 'panel', id: pid }, header, handle.root));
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
      pencil,
      close,
      readouts,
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
    // the camera and the board belong to the drawing of a camera, which a parameter panel does not have
    if (plot === null) {
      this.renderer?.bind(pid, body);
      this.board.attach(pid, body);
    }
    this.observeOverlay(this.panelDom.get(pid)!);
  }

  /** The menu of an axis of a parameter panel, with the label `name` before it, over the choice `id` that gives the parameter of the axis. */
  private axisMenu(pid: string, id: string, name: string, label: string): Widget {
    const scene = this.scene!;
    const def = inputDef(scene, id) as Choice;
    const select = el('select');
    select.setAttribute('aria-label', label);
    select.title = label;
    def.values.forEach((value, i) => {
      const o = el('option', undefined, def.labels?.[i] ?? value);
      o.value = value;
      select.appendChild(o);
    });
    select.addEventListener('change', () => this.byControl(() => this.store!.update((s) => withInput(scene, s, id, select.value, pid))));
    const field = el('label', 'field');
    field.append(el('span', 'k', name), withChevron(select));
    field.addEventListener('pointerdown', stop);
    return { el: field, sync: (scope) => void (select.value = String(this.panelValue(scope, id))) };
  }

  /** Resolves what the plot of a parameter panel shows in the state, and gives it to the plot. A panel that cannot be resolved shows why. */
  private syncPlot(pid: string, dom: PanelDom): void {
    const scene = this.scene!;
    const state = this.store!.state;
    const panel = state.panels[pid];
    if (dom.plot === null || panel === undefined || this.theme === null) return;
    const declared = scene.panels[panel.panel]!;
    if (!isParameterPanel(declared)) return;
    let data: PlotData | null = null;
    dom.plotError = '';
    try {
      data = plotData({ scene, state, panel }, declared, this.geometry!.sets, this.theme);
    } catch (e) {
      if (!(e instanceof TychoError)) throw e;
      dom.plotError = e.message;
    }
    dom.plot.set(data, this.theme);
  }

  private observeOverlay(dom: PanelDom): void {
    this.overlayObserver?.observe(dom.header);
    this.overlayObserver?.observe(dom.bars);
    // the plot of a parameter panel is drawn at the size of its body
    if (dom.plot !== null) this.overlayObserver?.observe(dom.body);
  }

  /**
   * Measures the header of a panel and writes its height as --header-height, which places the colorbars under it, hides the colorbars when
   * they do not have room, and gives the renderer both boxes, which the labels are kept clear of. It reads the layout, hence it
   * runs when the observer reports a change of size, or before a frame of an export, but not in the draw loop.
   */
  private measureOverlay(pid: string, dom: PanelDom): void {
    const header = dom.header.offsetHeight;
    const value = `${header}px`;
    if (dom.host.style.getPropertyValue('--header-height') !== value) dom.host.style.setProperty('--header-height', value);
    const bars = dom.bars;
    bars.classList.toggle('tight', bars.clientHeight < BAR_ROOM);
    let height = 0;
    for (const c of bars.children) height = Math.max(height, (c as HTMLElement).offsetHeight);
    if (dom.plot !== null) return dom.plot.place(dom.body.clientWidth, dom.body.clientHeight, header);
    const width = bars.offsetWidth;
    const right = dom.body.clientWidth - bars.offsetLeft - width;
    this.renderer?.setClearance(pid, { header, bars: height > 0 && width > 0 ? { right, top: bars.offsetTop, width, height } : null });
  }

  private removePanelDom(pid: string): void {
    const dom = this.panelDom.get(pid);
    if (!dom) return;
    if (dom.plot === null) {
      this.renderer?.bind(pid, null);
      this.board.detach(pid);
    }
    for (const part of [dom.header, dom.bars, dom.body]) this.overlayObserver?.unobserve(part);
    dom.host.remove();
    this.panelDom.delete(pid);
  }

  /** Places panels and gutters where the layout tiles the panel area. */
  private layoutDom(q?: number): void {
    if (this.store === null) return;
    const { w, h } = this.panelAreaSize;
    const at = q ?? this.heldProgress ?? this.store.frame / this.scene!.clock.frame_count;
    const tiles = tile(layoutAt(this.store.state.layout, at * timelineSeconds(this.scene!.clock)), { x: 0, y: 0, w, h }, GUTTER);
    for (const [pid, r] of tiles.panels) {
      const dom = this.panelDom.get(pid);
      if (!dom) continue;
      Object.assign(dom.host.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    }
    this.gutters = tiles.gutters;
    const seen = new Set<string>();
    for (const g of tiles.gutters) {
      seen.add(g.path);
      let d = this.gutterDom.get(g.path);
      if (!d) {
        d = el('div', 'gutter');
        const path = g.path;
        d.addEventListener('pointerdown', (ev) => this.startResize(ev, path, d!));
        this.gutterDom.set(g.path, d);
        this.panelsEl.appendChild(d);
      }
      d.className = `gutter ${g.dir}`;
      Object.assign(d.style, { left: `${g.rect.x}px`, top: `${g.rect.y}px`, width: `${g.rect.w}px`, height: `${g.rect.h}px` });
    }
    for (const [path, d] of [...this.gutterDom]) {
      if (seen.has(path)) continue;
      d.remove();
      this.gutterDom.delete(path);
    }
  }

  private startResize(ev: PointerEvent, path: string, gutter: HTMLDivElement): void {
    const g = this.gutters.find((x) => x.path === path);
    if (!g || ev.button !== 0) return;
    ev.preventDefault();
    gutter.classList.add('active');
    gutter.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => {
      const r = this.panelArea.getBoundingClientRect();
      const ratio = ratioAt(g, e.clientX - r.left, e.clientY - r.top, GUTTER);
      this.store!.update((s) => withLayout(s, withRatio(s.layout, path, ratio)));
    };
    follow(gutter, move, () => gutter.classList.remove('active'));
  }

  // colorbars, one of which can set a parameter input

  /** Writes a panel's colorbars from the renderer's data, in place, so that a drag on one survives the redraw it causes. */
  private syncBars(pid: string, dom: PanelDom): void {
    const scene = this.scene!;
    const bars = this.renderer!.colorbars(pid);
    if (dom.barDom.length !== bars.length) {
      dom.barDom = bars.map(() => this.makeBar(pid));
      dom.bars.replaceChildren(...dom.barDom.map((d) => d.root));
    }
    const panel = this.store!.state.panels[pid];
    const declared = panel === undefined ? undefined : scene.panels[panel.panel];
    bars.forEach((b, i) => {
      const d = dom.barDom[i]!;
      setText(d.title, b.label);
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
      const value = d.link === null ? null : (this.panelValue({ scene, state: this.store!.state, panel: panel! }, d.link.input) as number);
      // the marker of a bar that sets an input sits at the value of the input, as the thumb of a range input
      const marker = value === null ? b.marker : b.hi === b.lo ? 0.5 : Math.min(1, Math.max(0, (value - b.lo) / (b.hi - b.lo)));
      d.mark.hidden = marker === null;
      if (marker !== null) d.mark.style.bottom = `${(100 * marker).toFixed(2)}%`;
      const g = d.grad;
      g.classList.toggle('live', d.link !== null);
      if (d.link === null || value === null) {
        for (const a of ['role', 'tabindex', 'aria-orientation', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext', 'title'])
          g.removeAttribute(a);
        return;
      }
      g.setAttribute('role', 'slider');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-orientation', 'vertical');
      g.setAttribute('aria-label', d.link.label);
      g.setAttribute('aria-valuemin', String(b.lo));
      g.setAttribute('aria-valuemax', String(b.hi));
      g.setAttribute('aria-valuenow', String(value));
      g.setAttribute('aria-valuetext', formatNumber(value));
      g.title = `Drag or click to set ${d.link.label}`;
    });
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
    const d: BarDom = { root, title, grad, band, mark, hi, lo, gradient: '', range: [0, 1], link: null };
    // a pointer may move several times between two animation frames, and a page may compute an orbit at each event `tycho-input`
    const set = oncePerFrame((t: number) => this.setFromBar(d, t));
    grad.addEventListener('pointerdown', (ev) => {
      if (d.link === null || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      grad.focus();
      grad.setPointerCapture(ev.pointerId);
      const at = (e: PointerEvent) => {
        const r = grad.getBoundingClientRect();
        set(r.height > 0 ? (r.bottom - e.clientY) / r.height : 0);
      };
      at(ev);
      follow(grad, at, () => {});
    });
    grad.addEventListener('dblclick', stop);
    grad.addEventListener('keydown', (ev) => {
      if (d.link === null) return;
      const by: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10, Home: -Infinity, End: Infinity };
      if (!(ev.key in by)) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.stepBar(pid, d, by[ev.key]!);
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

  /**
   * Sets the bar's parameter input to the value at `t` along the bar, between the stops, as a range input does. A page that draws a few
   * members of a family may thus select among all of them, and a layer that reads the input selects the member nearest the value.
   */
  private setFromBar(d: BarDom, t: number): void {
    if (d.link === null) return;
    const value = barValue(d.range[0], d.range[1], t);
    const input = d.link.input;
    this.byControl(() => this.store!.update((s) => withInput(this.scene!, s, input, value)));
  }

  private stepBar(pid: string, d: BarDom, by: number): void {
    if (d.link === null) return;
    const stops = this.barStops(pid, d.link);
    const st = this.store!.state;
    if (stops.length === 0 || st.panels[pid] === undefined) return;
    const value = this.panelValue({ scene: this.scene!, state: st, panel: st.panels[pid]! }, d.link.input) as number;
    const i = Math.min(stops.length - 1, Math.max(0, nearestStop(stops, value) + by));
    const input = d.link.input;
    this.byControl(() => this.store!.update((s) => withInput(this.scene!, s, input, stops[i]!)));
  }

  // drag and drop, with pointer events so that it works on touch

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
      if (payload.kind === 'panel' && payload.id === id) return;
      const dom = this.panelDom.get(id);
      if (!dom) return;
      const r = dom.host.getBoundingClientRect();
      const zone = zoneFor(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      target = { id, zone };
      dom.drop.hidden = false;
      dom.drop.style.inset =
        zone === 'left' ? '0 50% 0 0' : zone === 'right' ? '0 0 0 50%' : zone === 'top' ? '0 0 50% 0' : zone === 'bottom' ? '50% 0 0 0' : '0';
      setText(dom.dropLabel, dropText(payload, zone));
    };
    this.endDrag = follow(capture, move, (released) => {
      this.endDrag = null;
      clear();
      const dragged = ghost !== null;
      ghost?.remove();
      handle.classList.remove('source');
      this.root.classList.remove('dragging');
      if (!released) return;
      if (!dragged) {
        if (payload.kind !== 'panel') this.addPanel(payload);
        return;
      }
      if (target) this.dropOn(target.id, target.zone, payload);
    });
  }

  private dropOn(targetId: string, zone: DropZone, payload: DragPayload): void {
    const scene = this.scene!;
    this.store!.update((st) => withDrop(scene, st, targetId, zone, payload, MAX_PANELS));
  }
}

/**
 * Registers TychoViewerElement as the custom element `tag`, which a page passes when the default name is taken. It does
 * not do anything when an element named `tag` is already defined or where the environment lacks custom elements (e.g. Node).
 */
export function define(tag = 'tycho-viewer'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tag)) customElements.define(tag, TychoViewerElement);
}
