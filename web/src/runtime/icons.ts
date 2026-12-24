/**
 * @license Lucide, https://lucide.dev, ISC License
 *
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
 * All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or
 * without fee is hereby granted, provided that the above copyright notice and this permission
 * notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
 * SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
 * AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
 * NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
 * OF THIS SOFTWARE.
 */

export const SVG = 'http://www.w3.org/2000/svg';

interface Glyph {
  grid: 16 | 24;
  fill: boolean;
  d: readonly string[];
}

const dot = (x: number, y: number) => `M${x - 1} ${y}a1 1 0 1 0 2 0a1 1 0 1 0-2 0`;

export const GLYPHS = {
  house: {
    grid: 24,
    fill: false,
    d: [
      'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8',
      'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    ],
  },
  chevronDown: { grid: 24, fill: false, d: ['m6 9 6 6 6-6'] },
  chevronLeft: { grid: 24, fill: false, d: ['m15 18-6-6 6-6'] },
  chevronRight: { grid: 24, fill: false, d: ['m9 18 6-6-6-6'] },
  grip: { grid: 24, fill: false, d: [[5, 12, 19].map((y) => dot(9, y)).join(''), [5, 12, 19].map((y) => dot(15, y)).join('')] },
  x: { grid: 24, fill: false, d: ['M18 6 6 18', 'm6 6 12 12'] },
  rotateCcw: { grid: 24, fill: false, d: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'] },
  turnLeft: { grid: 24, fill: false, d: ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'] },
  turnRight: { grid: 24, fill: false, d: ['M21 7v6h-6', 'M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7'] },
  undo: { grid: 24, fill: false, d: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'] },
  redo: { grid: 24, fill: false, d: ['m15 14 5-5-5-5', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13'] },
  select: {
    grid: 24,
    fill: false,
    d: [
      'M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z',
      'M5 3a2 2 0 0 0-2 2',
      'M19 3a2 2 0 0 1 2 2',
      'M5 21a2 2 0 0 1-2-2',
      'M9 3h1',
      'M9 21h2',
      'M14 3h1',
      'M3 9v1',
      'M21 9v2',
      'M3 14v1',
    ],
  },
  eye: {
    grid: 24,
    fill: false,
    d: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
  },
  eyeOff: {
    grid: 24,
    fill: false,
    d: [
      'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49',
      'M14.084 14.158a3 3 0 0 1-4.242-4.242',
      'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
      'm2 2 20 20',
    ],
  },
  plus: { grid: 24, fill: false, d: ['M5 12h14', 'M12 5v14'] },
  download: { grid: 24, fill: false, d: ['M12 15V3', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5'] },
  upload: { grid: 24, fill: false, d: ['M12 3v12', 'm17 8-5-5-5 5', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'] },
  copy: {
    grid: 24,
    fill: false,
    d: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  },
  image: {
    grid: 24,
    fill: false,
    d: [
      'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
      'M7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
      'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
    ],
  },
  send: {
    grid: 24,
    fill: false,
    d: [
      'M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z',
      'm21.854 2.147-10.94 10.939',
    ],
  },
  pencil: {
    grid: 24,
    fill: false,
    d: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  },
  info: { grid: 24, fill: false, d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4', 'M12 8h.01'] },
  magnifier: { grid: 24, fill: false, d: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34'] },
  lock: { grid: 24, fill: false, d: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 10 0v4'] },
  settings: {
    grid: 24,
    fill: false,
    d: [
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
      'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    ],
  },
  sun: {
    grid: 24,
    fill: false,
    d: [
      'M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
      'M12 2v2',
      'M12 20v2',
      'm4.93 4.93 1.41 1.41',
      'm17.66 17.66 1.41 1.41',
      'M2 12h2',
      'M20 12h2',
      'm6.34 17.66-1.41 1.41',
      'm19.07 4.93-1.41 1.41',
    ],
  },
  bin: {
    grid: 24,
    fill: false,
    d: ['M10 11v6', 'M14 11v6', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  },
  table: {
    grid: 24,
    fill: false,
    d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M3 8.5h18', 'M3 14.7h18', 'M9 8.5v12.5', 'M15 8.5v12.5'],
  },
  zoomIn: { grid: 24, fill: false, d: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34', 'M11 8v6', 'M8 11h6'] },
  object: {
    grid: 24,
    fill: false,
    d: [
      'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z',
      'm3.3 7 8.7 5 8.7-5',
      'M12 22V12',
    ],
  },
  library: { grid: 24, fill: false, d: ['m16 6 4 14', 'M12 6v14', 'M8 8v12', 'M4 4v16'] },
  externalLink: { grid: 24, fill: false, d: ['M14 3h7v7', 'M21 3 11 13', 'M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5'] },
  contribute: {
    grid: 24,
    fill: false,
    d: ['M15 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M3 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M13 6h3a2 2 0 0 1 2 2v7', 'M6 9v12'],
  },
  eraser: { grid: 24, fill: false, d: ['M10.5 21 3 13.5 12.5 4 20 11.5z', 'M6.8 9.7l7.5 7.5', 'M10.5 21H21'] },
  circleDotDashed: {
    grid: 24,
    fill: false,
    d: [
      'M10.1 2.18a9.93 9.93 0 0 1 3.8 0',
      'M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7',
      'M21.82 10.1a9.93 9.93 0 0 1 0 3.8',
      'M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69',
      'M13.9 21.82a9.94 9.94 0 0 1-3.8 0',
      'M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7',
      'M2.18 13.9a9.93 9.93 0 0 1 0-3.8',
      'M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69',
      dot(12, 12),
    ],
  },
  lasso: {
    grid: 24,
    fill: false,
    d: ['M8.6 17.6C4.8 16.8 2 14.1 2 11c0-3.9 4.5-7 10-7s10 3.1 10 7-4.5 7-10 7', 'M8.5 18.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', 'M9.5 20c-.5 1.2-1.5 2-3 2'],
  },
  arrowLeftRight: { grid: 24, fill: false, d: ['M7 4 3 8l4 4', 'M3 8h18', 'M17 12l4 4-4 4', 'M21 16H3'] },
  toFirst: { grid: 24, fill: false, d: ['M20 5v14', 'M4 12h12', 'M9 7l-5 5 5 5'] },
  toLast: { grid: 24, fill: false, d: ['M4 5v14', 'M20 12H8', 'M15 7l5 5-5 5'] },
  sheet: { grid: 24, fill: false, d: ['m12 8 9 4-9 4-9-4z'] },
  layers: { grid: 24, fill: false, d: ['m12 3 9 4-9 4-9-4z', 'm3 12 9 4 9-4', 'm3 17 9 4 9-4'] },
  play: { grid: 16, fill: true, d: ['M5 3.5v9l7.5-4.5z'] },
  pause: { grid: 16, fill: true, d: ['M4.5 3H7v10H4.5zM9 3h2.5v10H9z'] },
} as const satisfies Record<string, Glyph>;

/**
 * The name of an icon of the viewer. The icons `undo`, an arrow bent back, `info`, a circled "i", `magnifier`, a lens, and `settings`,
 * a cog, are not shown in the viewer. They are meant for a page, e.g. for a button that undoes a change, for an icon that opens an
 * explanation, for the lens beside a magnification factor such as ×8, and for a button that opens the settings of the display. The icons
 * `upload`, an arrow out of a tray, `copy`, two overlapping squares, and `send`, a paper plane, are meant for buttons of a page as well.
 * So are the icons `redo`, an arrow bent forward, and `select`, a pointer in a dashed square, e.g. for a button that brings an undone
 * change back and for one that starts a selection. The icons `eye`, an eye, and `eyeOff`, a crossed-out eye, are meant for a button
 * that hides and shows a part of a page, displayed as `eye` while the part is shown.
 * The icon `lock`, a padlock, is meant for a page, e.g. for an entry that leads to a tool that is not open to everyone.
 * The icon `bin`, a waste bin, is shown on the button that clears a panel and on the action that deletes a row of a table. The icon
 * `table`, a frame with an empty header row above three columns, is shown on the button that shows and hides a table. The icon `zoomIn`,
 * a lens with a plus, is shown on the zoom tool, since the plain `magnifier` stands for a magnification factor. The icon `object`, a
 * box, stands for an object of TyCHO and opens the Object menu. The icons `library`, books on a shelf, `externalLink`, an arrow out of a
 * frame, and `contribute`, two joined nodes, are meant for the entries of the Object menu that load from the catalog, open a page, and
 * contribute an object. The icons `eraser`, `lasso`, `arrowLeftRight`, `toFirst`, an arrow to a bar at the left, and `toLast`, an
 * arrow to a bar at the right, are meant for the tools of a page, e.g. for the first and the last member of a family.
 * The icon `circleDotDashed`, a dot in a dashed ring, is meant for a tool of a page that shows a Poincaré section.
 * The icon `image`, a framed picture, is shown on the Copy image button of the footer. The icon `sun`, a disc with rays, is shown on the
 * button of a panel header that turns the camera toward the light, and at the edge of a panel whose light is outside it. The icons
 * `sheet`, one flat sheet, and `layers`, a stack of three sheets, tell whether a parameter panel plots quantities along an orbit or one
 * point per member. Every icon but `play`, `pause`, and `sheet` is taken from [Lucide](https://lucide.dev).
 *
 * @useDeclaredType
 */
export type IconName = keyof typeof GLYPHS;

export function icon(name: IconName, cls?: string): SVGSVGElement {
  const g: Glyph = GLYPHS[name];
  const svg = document.createElementNS(SVG, 'svg');
  const attrs: Record<string, string> = {
    viewBox: `0 0 ${g.grid} ${g.grid}`,
    'aria-hidden': 'true',
    focusable: 'false',
    fill: g.fill ? 'currentColor' : 'none',
    stroke: g.fill ? 'none' : 'currentColor',
  };
  if (!g.fill) Object.assign(attrs, { 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  svg.setAttribute('class', cls === undefined ? `i i-${name}` : `i i-${name} ${cls}`);
  for (const d of g.d) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}
