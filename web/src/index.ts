/**
 * The TyCHO browser runtime: the scene format reader, its pure evaluator, and the
 * `<tycho-viewer>` element, which is registered on load wherever custom elements exist.
 * It is bundled as an immediately invoked function expression (IIFE) that exposes `tycho`, and as an ES module.
 */
export { Container, DATA_VERSION, decodeEmbedded } from './container.js';
export type { ArrayInfo, ArrayInput, DataArray, DataHeader, DataStore, Dtype, EncodedArrayInfo, RawArrayInfo, TypedArray } from './container.js';
export { TychoError } from './errors.js';
export { SCENE_MAJOR, SCENE_MINOR } from './scene.js';
export type * from './scene.js';
export { validate } from './validate.js';
export { evaluate } from './evaluate/index.js';
export type * from './evaluate/types.js';
export { TychoViewerElement, define } from './runtime/element.js';
export type { BoardMode, PanelView, PullDetail, Sketch, SketchDetail, SketchJoin, SketchOptions } from './runtime/board.js';
export type { InputDetail } from './runtime/state.js';
export { EXPORT_LIMITS, sizePreset } from './runtime/export.js';
export type { ExportLimits, ExportOptions, ExportSize, SizePreset } from './runtime/export.js';
export { formatNumber } from './runtime/readouts.js';
export type { FrameReport } from './runtime/readouts.js';
export { colormap, colormapCss } from './runtime/colormaps.js';
export type { IconName } from './runtime/icons.js';

import { define, type TychoViewerElement } from './runtime/element.js';
import type { ExportOptions } from './runtime/export.js';
import { icon as viewerIcon, type IconName } from './runtime/icons.js';

/** Exports a video of a viewer's current state and resolves to an MP4 blob. */
export function exportVideo(element: TychoViewerElement, options?: ExportOptions): Promise<Blob> {
  return element.exportVideo(options);
}

/**
 * One of the viewer's icons as an `<svg>` without a size, for a page around the viewer. The width and the height of the icon are set
 * in the stylesheet of the page, and the icon is drawn in the text color. It is hidden from assistive technology, and the label is
 * therefore written on the button around it.
 */
export function icon(name: IconName): SVGSVGElement {
  return viewerIcon(name);
}

define();
