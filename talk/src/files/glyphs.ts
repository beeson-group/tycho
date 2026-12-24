import { TABLE } from '../table-icon.ts';

export type Glyph = { d: string[]; base?: string[]; tint?: string; baseTint?: string; grid?: number; width?: number };

const FILE = 'M4.5 2h4.38a1.5 1.5 0 0 1 1.06.44l2.12 2.12a1.5 1.5 0 0 1 .44 1.06v6.88a1.5 1.5 0 0 1-1.5 1.5h-6.5A1.5 1.5 0 0 1 3 12.5v-9A1.5 1.5 0 0 1 4.5 2z';
const CORNER = 'M9.25 2.25V4.5a1 1 0 0 0 1 1h2.25';
const FOLDER =
  'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.38a1.5 1.5 0 0 1 1.06.44l.62.62a1.5 1.5 0 0 0 1.06.44h3.88A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z';
const FRAME = 'M3.75 2.75h8.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5z';
const BADGED = 'M14 7V6a1.5 1.5 0 0 0-1.5-1.5H8.62a1.5 1.5 0 0 1-1.06-.44l-.62-.62A1.5 1.5 0 0 0 5.88 3H3.5A1.5 1.5 0 0 0 2 4.5v7A1.5 1.5 0 0 0 3.5 13H7';
const TILE = 'M10 8.75h4a1.25 1.25 0 0 1 1.25 1.25v4a1.25 1.25 0 0 1-1.25 1.25h-4a1.25 1.25 0 0 1-1.25-1.25v-4a1.25 1.25 0 0 1 1.25-1.25z';

export const GLYPHS: Record<string, Glyph> = {
  chevron: { d: ['M6 4l4 4-4 4'] },
  back: { d: ['M10 4 6 8l4 4'] },
  close: { d: ['M4 4l8 8', 'M12 4l-8 8'] },
  file: { d: [FILE, CORNER] },
  folder: { d: [FOLDER] },
  newFile: { d: [FILE, CORNER, 'M7.75 7.75v3.5', 'M6 9.5h3.5'] },
  newFolder: { d: [FOLDER, 'M8 7.25v3.5', 'M6.25 9h3.5'] },
  upload: { d: ['M8 10.25V2.75', 'M5 5.5l3-3 3 3', 'M2.75 10.25v1.5a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5v-1.5'] },
  image: { tint: 'purple', d: [FRAME, 'M2.5 11l3-3 2.5 2.5 1.75-1.75 3.5 3.25', 'F10.25 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2z'] },
  video: { tint: 'pink', d: [FRAME, 'F6.75 5.75v4.5L10.5 8z'] },
  deck: {
    tint: 'orange',
    d: ['M3.5 3h9A1.5 1.5 0 0 1 14 4.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 9.5v-5A1.5 1.5 0 0 1 3.5 3z', 'M8 11v2.5', 'M5.5 13.5h5'],
  },
  table: { tint: 'green', ...TABLE },
  pdf: {
    tint: 'red',
    width: 1.1,
    d: [
      FILE,
      CORNER,
      'M7.75 4.35C7.71 4.35 7.64 4.51 7.62 4.79C7.61 5.07 7.6 5.53 7.66 6.03C7.72 6.54 7.81 7.19 7.96 7.81C8.11 8.44 8.32 9.22 8.56 9.78C8.79 10.34 9.08 10.81 9.36 11.18C9.63 11.55 9.95 11.81 10.2 12.02C10.45 12.23 10.71 12.37 10.88 12.45C11.04 12.53 11.17 12.52 11.19 12.48C11.21 12.45 11.15 12.34 11 12.23C10.85 12.13 10.6 11.98 10.29 11.86C9.98 11.75 9.57 11.62 9.14 11.55C8.72 11.48 8.21 11.43 7.75 11.43C7.29 11.43 6.78 11.48 6.36 11.55C5.93 11.62 5.52 11.75 5.21 11.86C4.9 11.98 4.65 12.13 4.5 12.23C4.35 12.34 4.29 12.45 4.31 12.48C4.33 12.52 4.46 12.53 4.62 12.45C4.79 12.37 5.05 12.23 5.3 12.02C5.55 11.81 5.87 11.55 6.14 11.18C6.42 10.81 6.71 10.34 6.94 9.78C7.18 9.22 7.39 8.44 7.54 7.81C7.69 7.19 7.78 6.54 7.84 6.03C7.9 5.53 7.89 5.07 7.88 4.79C7.86 4.51 7.79 4.35 7.75 4.35z',
    ],
  },
  tex: {
    tint: 'blue',
    width: 1.1,
    d: [
      'M1.5 5.5l.25-1.5h4.5l.25 1.5',
      'M4 4v6.5',
      'M2.75 10.5h2.5',
      'M6.5 7h3l.5.75',
      'M7.5 7v5.5',
      'M6.5 12.5h3.25l.25-.75',
      'M7.5 9.75h1.5',
      'M11.25 4l3 6.5',
      'M14.25 4l-3 6.5',
      'M10.5 4h1.5',
      'M13.5 4h1.25',
      'M10.5 10.5h1.25',
      'M13.5 10.5h1.25',
    ],
  },
  bib: { tint: 'blue', d: ['M10.25 8a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0z', 'M10.25 5.75V9a1.75 1.75 0 0 0 3.5 0V8a5.75 5.75 0 1 0-2.25 4.56'] },
  js: {
    tint: 'yellow',
    width: 1.1,
    d: [
      'M4.25 2.25h7.5a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-7.5a2 2 0 0 1-2-2v-7.5a2 2 0 0 1 2-2z',
      'M7.25 7v3.25a1.5 1.5 0 0 1-3 0',
      'M11.75 7.5a1 1 0 0 0-1-.75h-.5a1.12 1.12 0 0 0 0 2.25h.5a1.12 1.12 0 0 1 0 2.25h-.5a1 1 0 0 1-1-.75',
    ],
  },
  css: {
    tint: 'lavender',
    d: [
      'M5 5.75H4.25a2.25 2.25 0 0 0 0 4.5H5',
      'M10 5.75H7.9a1.12 1.12 0 0 0 0 2.25h.7a1.12 1.12 0 0 1 0 2.25H6.5',
      'M14.75 5.75h-2.1a1.12 1.12 0 0 0 0 2.25h.7a1.12 1.12 0 0 1 0 2.25h-2.1',
    ],
  },
  html: { tint: 'orange', d: ['M2.75 2.25h10.5l-1 10-4.25 1.5-4.25-1.5z', 'M10.25 5H6l.25 2.75h3.75l-.25 2.5L8 10.75l-1.75-.5'] },
  code: { d: [FILE, CORNER, 'M6.5 8 5 9.5 6.5 11', 'M9.5 8 11 9.5 9.5 11'] },
  python: {
    tint: 'blue',
    baseTint: 'yellow',
    width: 1.1,
    base: [
      'M5 10.5v2A1.5 1.5 0 0 0 6.5 14h3a1.5 1.5 0 0 0 1.5-1.5v-2h1.5A1.5 1.5 0 0 0 14 9V7a1.5 1.5 0 0 0-1.5-1.5H11v1A1.5 1.5 0 0 1 9.5 8h-.75',
      'M11 10.5H8',
      'F9 11.6a.65.65 0 1 1 0 1.3.65.65 0 0 1 0-1.3z',
    ],
    d: [
      'M11 5.5V3.5A1.5 1.5 0 0 0 9.5 2h-3A1.5 1.5 0 0 0 5 3.5v2H3.5A1.5 1.5 0 0 0 2 7v2a1.5 1.5 0 0 0 1.5 1.5H5V9.5A1.5 1.5 0 0 1 6.5 8h.75',
      'M5 5.5h3',
      'F7 3.1a.65.65 0 1 1 0 1.3.65.65 0 0 1 0-1.3z',
    ],
  },
  'folder-figures': { tint: 'purple', base: [BADGED], d: [TILE, 'M9 14.5l2.25-2.25 2.5 2.5', 'F13.25 10.5a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z'] },
  'folder-videos': { tint: 'pink', base: [BADGED], d: ['M10 9.25v5.5a.5.5 0 0 0 .75.43l4.25-2.75a.5.5 0 0 0 0-.86L10.75 8.82a.5.5 0 0 0-.75.43z'] },
  'folder-tikz': { tint: 'blue', base: [BADGED], d: ['M9.25 10.5l.25-1.5h5l.25 1.5', 'M12 9v6.25', 'M10.75 15.25h2.5'] },
  'folder-data': { tint: 'green', base: [BADGED], d: [TILE, 'M8.75 11.5h6.5', 'M12 11.5v3.75'] },
  'folder-src': { tint: 'teal', base: [BADGED], d: ['M10.5 9 8.5 12l2 3', 'M13.5 9l2 3-2 3'] },
  'folder-demos': { tint: 'yellow', base: [BADGED], d: ['M12 8.5l3.25 1.75v3.5L12 15.5l-3.25-1.75v-3.5z', 'M8.75 10.25 12 12l3.25-1.75', 'M12 12v3.5'] },
  'folder-backdrops': { tint: 'yellow', base: [BADGED], d: ['M8.75 10.5c1.1-1 2.15-1 3.25 0s2.15 1 3.25 0', 'M8.75 13.5c1.1-1 2.15-1 3.25 0s2.15 1 3.25 0'] },
  'folder-tycho': {
    tint: 'orange',
    base: [BADGED],
    d: [
      'M12 10.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5z',
      'M15.38 10.77A3.6 1.2 -20 0 1 8.62 13.23A3.6 1.2 -20 0 1 9.35 12.05',
      'M14.06 10.33A3.6 1.2 -20 0 1 15.38 10.77',
    ],
  },
  'folder-vendor': { tint: 'slate', base: [BADGED], d: ['M9.25 9v6', 'M11.75 9v6', 'M13.6 9.4l1.6 5.4'] },
};

const SVG = 'http://www.w3.org/2000/svg';

export function glyph(name: string): SVGSVGElement {
  const { d, base = [], tint, baseTint, grid = 16, width = 1.25 } = GLYPHS[name]!;
  const svg = document.createElementNS(SVG, 'svg');
  const set = (el: Element, attrs: Record<string, string>) => Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  set(svg, { viewBox: `0 0 ${grid} ${grid}`, width: '16', height: '16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': String((width * grid) / 16), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'data-icon': name });
  if (tint) set(svg, { class: `tint-${tint}` });
  for (const [part, behind] of [...base.map((p) => [p, true] as const), ...d.map((p) => [p, false] as const)]) {
    const path = document.createElementNS(SVG, 'path');
    if (behind) set(path, { class: baseTint ? `tint-${baseTint}` : 'base' });
    set(path, part.startsWith('F') ? { d: `M${part.slice(1)}`, fill: 'currentColor', stroke: 'none' } : { d: part });
    svg.append(path);
  }
  return svg;
}
