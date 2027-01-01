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

export interface Glyph {
  d: readonly string[];
  filled?: readonly string[];
  grid?: number;
}

/**
 * @license Tabler Icons, https://tabler.io/icons, and Octicons, https://primer.style/octicons, MIT License
 *
 * Copyright (c) 2020-2026 Paweł Kuna
 * Copyright (c) 2026 GitHub Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
export const HOUSE = { d: ['M5 12H3l9-9 9 9h-2', 'M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7', 'M9 21v-6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6'] } as const;

export const OCTICONS = {
  'octicon-mark-github': {
    d: [],
    filled: [
      'M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943',
    ],
  },
  'octicon-search': {
    d: [],
    filled: [
      'M10.68 11.74a6 6 0 0 1-7.922-8.982 6 6 0 0 1 8.982 7.922l3.04 3.04a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215ZM11.5 7a4.499 4.499 0 1 0-8.997 0A4.499 4.499 0 0 0 11.5 7Z',
    ],
    grid: 16,
  },
  'octicon-lock': {
    d: [],
    filled: [
      'M4 4a4 4 0 0 1 8 0v2h.25c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 12.25 15h-8.5A1.75 1.75 0 0 1 2 13.25v-5.5C2 6.784 2.784 6 3.75 6H4Zm8.25 3.5h-8.5a.25.25 0 0 0-.25.25v5.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25ZM10.5 6V4a2.5 2.5 0 1 0-5 0v2Z',
    ],
    grid: 16,
  },
  'octicon-repo': {
    d: [],
    filled: [
      'M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z',
    ],
    grid: 16,
  },
} as const satisfies Record<string, Glyph>;

export const TABLE = {
  d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M3 8.5h18', 'M3 14.7h18', 'M9 8.5v12.5', 'M15 8.5v12.5'],
} as const;

export const CONTRAST = { d: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0'], filled: ['M12 3a9 9 0 0 0 0 18 5.5 9 0 0 1 0-18z'] } as const;

export const EYE = {
  d: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
} as const;

export const PEOPLE = {
  d: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
} as const;

export const DATABASE = { d: ['M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0', 'M3 5v14a9 3 0 0 0 18 0V5', 'M3 12a9 3 0 0 0 18 0'] } as const;

export const CIRCLE_ARROW_UP = { d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'm16 12-4-4-4 4', 'M12 16V8'] } as const;

export const GLOBE = { d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20', 'M2 12h20'] } as const;

export const BAN = { d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M4.929 4.929 19.07 19.071'] } as const;

export const CHECK = { d: ['M20 6 9 17l-5-5'] } as const;

export const GLYPHS = {
  house: HOUSE,
  chevronDown: { d: ['m6 9 6 6 6-6'] },
  chevronLeft: { d: ['m15 18-6-6 6-6'] },
  chevronRight: { d: ['m9 18 6-6-6-6'] },
  grip: {
    d: [
      'M8 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M8 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M8 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
      'M14 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
    ],
  },
  x: { d: ['M18 6 6 18', 'm6 6 12 12'] },
  rotateCcw: { d: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'] },
  turnLeft: { d: ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'] },
  turnRight: { d: ['M21 7v6h-6', 'M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7'] },
  undo: { d: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'] },
  redo: { d: ['m15 14 5-5-5-5', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13'] },
  select: {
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
  eye: EYE,
  eyeOff: {
    d: [
      'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49',
      'M14.084 14.158a3 3 0 0 1-4.242-4.242',
      'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
      'm2 2 20 20',
    ],
  },
  plus: { d: ['M5 12h14', 'M12 5v14'] },
  download: { d: ['M12 15V3', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5'] },
  upload: { d: ['M12 3v12', 'm17 8-5-5-5 5', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'] },
  copy: { d: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'] },
  image: {
    d: [
      'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
      'M7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
      'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
    ],
  },
  send: {
    d: [
      'M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z',
      'm21.854 2.147-10.94 10.939',
    ],
  },
  pencil: {
    d: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  },
  info: { d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4', 'M12 8h.01'] },
  magnifier: { d: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34'] },
  lock: { d: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 10 0v4'] },
  settings: {
    d: [
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
      'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    ],
  },
  sun: {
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
    d: [
      'M4 6h16',
      'M9 6V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1',
      'm6 6 .87 12.6a2 2 0 0 0 2 1.9h6.26a2 2 0 0 0 2-1.9L18 6',
      'M10.2 10.5v5.5',
      'M13.8 10.5v5.5',
    ],
  },
  table: TABLE,
  zoomIn: { d: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34', 'M11 8v6', 'M8 11h6'] },
  object: {
    d: [
      'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z',
      'm3.3 7 8.7 5 8.7-5',
      'M12 22V12',
    ],
  },
  library: { d: ['m16 6 4 14', 'M12 6v14', 'M8 8v12', 'M4 4v16'] },
  externalLink: { d: ['M14 3h7v7', 'M21 3 11 13', 'M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5'] },
  contribute: { d: ['M15 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M3 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M13 6h3a2 2 0 0 1 2 2v7', 'M6 9v12'] },
  eraser: { d: ['M10.5 21 3 13.5 12.5 4 20 11.5z', 'M6.8 9.7l7.5 7.5', 'M10.5 21H21'] },
  circleDotDashed: {
    d: [
      'M10.1 2.18a9.93 9.93 0 0 1 3.8 0',
      'M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7',
      'M21.82 10.1a9.93 9.93 0 0 1 0 3.8',
      'M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69',
      'M13.9 21.82a9.94 9.94 0 0 1-3.8 0',
      'M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7',
      'M2.18 13.9a9.93 9.93 0 0 1 0-3.8',
      'M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69',
      'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
    ],
  },
  lasso: {
    d: ['M8.6 17.6C4.8 16.8 2 14.1 2 11c0-3.9 4.5-7 10-7s10 3.1 10 7-4.5 7-10 7', 'M8.5 18.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', 'M9.5 20c-.5 1.2-1.5 2-3 2'],
  },
  arrowLeftRight: { d: ['M7 4 3 8l4 4', 'M3 8h18', 'M17 12l4 4-4 4', 'M21 16H3'] },
  toFirst: { d: ['M20 5v14', 'M4 12h12', 'M9 7l-5 5 5 5'] },
  toLast: { d: ['M4 5v14', 'M20 12H8', 'M15 7l5 5-5 5'] },
  sheet: { d: ['m12 8 9 4-9 4-9-4z'] },
  layers: { d: ['m12 3 9 4-9 4-9-4z', 'm3 12 9 4 9-4', 'm3 17 9 4 9-4'] },
  play: { d: [], filled: ['M6 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 6 19z'] },
  pause: {
    d: [],
    filled: [
      'M15 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1-1v-14a1 1 0 0 1 1-1z',
      'M7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1-1v-14a1 1 0 0 1 1-1z',
    ],
  },
  stop: { d: [], filled: ['M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'] },
  contrast: CONTRAST,
} as const satisfies Record<string, Glyph>;

export const EDITOR_GLYPHS = {
  slide: { d: ['M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2-2v-10a2 2 0 0 1 2-2z'] },
  'add-slide': { d: ['M4.5 5h15a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1 -2.5 2.5h-15a2.5 2.5 0 0 1 -2.5-2.5v-9a2.5 2.5 0 0 1 2.5-2.5z', 'M12 9v6', 'M9 12h6'] },
  text: { d: ['M12 4v16', 'M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2', 'M9 20h6'] },
  video: {
    d: [
      'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5',
      'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2-2v-8a2 2 0 0 1 2-2z',
    ],
  },
  qr: {
    d: [
      'M5 3h3a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-3a2 2 0 0 1 -2-2v-3a2 2 0 0 1 2-2z',
      'M16 3h3a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-3a2 2 0 0 1 -2-2v-3a2 2 0 0 1 2-2z',
      'M5 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-3a2 2 0 0 1 -2-2v-3a2 2 0 0 1 2-2z',
      'M6.5 6.5v.01',
      'M17.5 6.5v.01',
      'M6.5 17.5v.01',
      'M14.5 14.5h2v2',
      'M20.5 14.5v2',
      'M14.5 20.5h2',
      'M20.5 20.5v.01',
    ],
  },
  present: { d: ['M2 3h20', 'M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3', 'm7 21 5-5 5 5'] },
  save: {
    d: [
      'M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
      'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7',
      'M7 3v4a1 1 0 0 0 1 1h7',
    ],
  },
  open: {
    d: [
      'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2',
    ],
  },
  format: {
    d: [
      'm14.622 17.897-10.68-2.913',
      'M18.376 2.622a1 1 0 1 1 3.002 3.002L17.36 9.643a.5.5 0 0 0 0 .707l.944.944a2.41 2.41 0 0 1 0 3.408l-.944.944a.5.5 0 0 1-.707 0L8.354 7.348a.5.5 0 0 1 0-.707l.944-.944a2.41 2.41 0 0 1 3.408 0l.944.944a.5.5 0 0 0 .707 0z',
      'M9 8c-1.804 2.71-3.97 3.46-6.583 3.948a.507.507 0 0 0-.302.819l7.32 8.883a1 1 0 0 0 1.185.204C12.735 20.405 16 16.792 16 15',
    ],
  },
  steps: {
    d: ['M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41L13.7 2.71a2.41 2.41 0 0 0-3.41 0Z', 'M12 8.5v7'],
  },
  navigator: { d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2-2v-14a2 2 0 0 1 2-2z', 'M9 3v18'] },
  inspector: { d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2-2v-14a2 2 0 0 1 2-2z', 'M15 3v18'] },
  notes: { d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2-2v-14a2 2 0 0 1 2-2z', 'M3 15h18'] },
  check: CHECK,
  minus: { d: ['M5 12h14'] },
  fit: { d: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'] },
  crop: { d: ['M6 2v14a2 2 0 0 0 2 2h14', 'M18 22V8a2 2 0 0 0-2-2H2'] },
  more: { d: ['m6 17 5-5-5-5', 'm13 17 5-5-5-5'] },
  warning: { d: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'] },
  square: { d: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2-2v-14a2 2 0 0 1 2-2z'] },
  shape: { d: ['M8.6 13.6H3.9a1 1 0 0 1-.87-1.5l4.9-8.5a1 1 0 0 1 1.74 0l3 5.2', 'M9 15a6 6 0 1 0 12 0a6 6 0 1 0-12 0'] },
  media: { d: ['m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551'] },
  'line-straight': { d: ['M5 19 19 5'] },
  'line-arrow': { d: ['M13 5h6v6', 'M19 5 5 19'] },
  'line-curve': { d: ['M4 19C5.5 10.5 11 6 19 5.5', 'M15.5 2.5l3.5 3-3.5 3.5'] },
  'line-elbow': { d: ['M4 19h6a2 2 0 0 0 2-2V8a2 2 0 0 1 2-2h6', 'm17 3 3 3-3 3'] },
  clock: { d: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 6v6l4 2'] },
  'arrow-up': { d: ['m5 12 7-7 7 7', 'M12 19V5'] },
  github: {
    d: [],
    filled: [
      'M12 0c6.63 0 12 5.37 12 12a12.02 12.02 0 0 1-8.175 11.385c-0.6 0.12-0.825-0.255-0.825-0.57 0-0.405 0.015-1.695 0.015-3.3 0-1.125-0.375-1.845-0.81-2.22 2.67-0.3 5.475-1.32 5.475-5.925 0-1.32-0.465-2.385-1.23-3.225 0.12-0.3 0.54-1.53-0.12-3.18 0 0-1.005-0.33-3.3 1.23-0.96-0.27-1.98-0.405-3-0.405-1.02 0-2.04 0.135-3 0.405-2.295-1.545-3.3-1.23-3.3-1.23-0.66 1.65-0.24 2.88-0.12 3.18-0.765 0.84-1.23 1.92-1.23 3.225 0 4.59 2.79 5.625 5.46 5.925-0.345 0.3-0.66 0.825-0.765 1.605-0.69 0.315-2.415 0.825-3.495-0.99-0.225-0.36-0.9-1.245-1.845-1.23-1.005 0.015-0.405 0.57 0.015 0.795 0.51 0.285 1.095 1.35 1.23 1.695 0.24 0.675 1.02 1.965 4.035 1.41 0 1.005 0.015 1.95 0.015 2.235 0 0.315-0.225 0.675-0.825 0.57A11.992 11.992 0 0 1 0 12c0-6.63 5.37-12 12-12Z',
    ],
  },
  unlock: { d: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 9.9-1'] },
  comment: { d: ['M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z'] },
  rehearse: {
    d: [
      'M15.033 9.44a.647.647 0 0 1 0 1.12l-4.065 2.352a.645.645 0 0 1-.968-.56V7.648a.645.645 0 0 1 .967-.56z',
      'M12 17v4',
      'M8 21h8',
      'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2-2v-10a2 2 0 0 1 2-2z',
    ],
  },
  group: {
    d: [
      'M3 7V5c0-1.1.9-2 2-2h2',
      'M17 3h2c1.1 0 2 .9 2 2v2',
      'M21 17v2c0 1.1-.9 2-2 2h-2',
      'M7 21H5c-1.1 0-2-.9-2-2v-2',
      'M8 7h5a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1-1v-3a1 1 0 0 1 1-1z',
      'M11 12h5a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1-1v-3a1 1 0 0 1 1-1z',
    ],
  },
  ungroup: {
    d: [
      'M13 14h6a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2-2v-3a2 2 0 0 1 2-2z',
      'M5 3h6a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2-2v-3a2 2 0 0 1 2-2z',
    ],
  },
  bigger: { d: ['m2 19.5 5.55-13.4a.5.5 0 0 1 .92 0L14 19.5', 'M3.9 15h8.2', 'M16.5 8h5.5', 'M19.25 5.25v5.5'] },
  smaller: { d: ['m2 19.5 5.55-13.4a.5.5 0 0 1 .92 0L14 19.5', 'M3.9 15h8.2', 'M16.5 8h5.5'] },
  'copy-style': {
    d: [
      'm12 9-8.414 8.414A2 2 0 0 0 3 18.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 3.828 21h1.344a2 2 0 0 0 1.414-.586L15 12',
      'm18 9 .4.4a1 1 0 1 1-3 3l-3.8-3.8a1 1 0 1 1 3-3l.4.4 3.4-3.4a1 1 0 1 1 3 3z',
      'm2 22 .414-.414',
    ],
  },
  'paste-style': {
    d: [
      'M12 14h8',
      'M16 4h2a2 2 0 0 1 2 2v2.37',
      'm17 17 3-3-3-3',
      'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-.37',
      'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1-1v-2a1 1 0 0 1 1-1z',
    ],
  },
  link: { d: ['m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13', 'm13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11', 'm9 15 6-6'] },
  'align-left': {
    d: [
      'M8 14h5a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-5a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z',
      'M8 4h12a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z',
      'M2 2v20',
    ],
  },
  'align-center': {
    d: [
      'M12 2v20',
      'M8 10H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2h4',
      'M16 10h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-4',
      'M8 20H7a2 2 0 0 1-2-2v-2c0-1.1.9-2 2-2h1',
      'M16 14h1a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-1',
    ],
  },
  'align-right': {
    d: [
      'M4 4h12a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z',
      'M11 14h5a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-5a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z',
      'M22 22V2',
    ],
  },
  'align-top': {
    d: [
      'M6 6h2a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2-2v-12a2 2 0 0 1 2-2z',
      'M16 6h2a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2-2v-5a2 2 0 0 1 2-2z',
      'M22 2H2',
    ],
  },
  'align-middle': {
    d: [
      'M2 12h20',
      'M10 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4',
      'M10 8V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4',
      'M20 16v1a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1',
      'M14 8V7c0-1.1.9-2 2-2h2a2 2 0 0 1 2 2v1',
    ],
  },
  'align-bottom': {
    d: [
      'M6 2h2a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2-2v-12a2 2 0 0 1 2-2z',
      'M16 9h2a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2-2v-5a2 2 0 0 1 2-2z',
      'M22 22H2',
    ],
  },
  'distribute-h': { d: ['M11 7h2a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2-2v-6a2 2 0 0 1 2-2z', 'M4 22V2', 'M20 22V2'] },
  'distribute-v': { d: ['M9 9h6a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z', 'M22 20H2', 'M22 4H2'] },
  'distribute-e': {
    d: [
      'M3 7V5a2 2 0 0 1 2-2h2',
      'M17 3h2a2 2 0 0 1 2 2v2',
      'M21 17v2a2 2 0 0 1-2 2h-2',
      'M7 21H5a2 2 0 0 1-2-2v-2',
      'M10 9h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1-1v-4a1 1 0 0 1 1-1z',
    ],
  },
  'column-narrow': { d: ['M4 4.5h16a2 2 0 0 1 2 2v11a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2-2v-11a2 2 0 0 1 2-2z', 'M6 9h6', 'M6 12h6', 'M6 15h3.5'] },
  'column-normal': { d: ['M4 4.5h16a2 2 0 0 1 2 2v11a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2-2v-11a2 2 0 0 1 2-2z', 'M6 9h9', 'M6 12h9', 'M6 15h6.5'] },
  'column-wide': { d: ['M4 4.5h16a2 2 0 0 1 2 2v11a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2-2v-11a2 2 0 0 1 2-2z', 'M6 9h12', 'M6 12h12', 'M6 15h9.5'] },
  outdent: { d: ['M21 5H11', 'M21 12H11', 'M21 19H11', 'm7 8-4 4 4 4'] },
  indent: { d: ['M21 5H11', 'M21 12H11', 'M21 19H11', 'm3 8 4 4-4 4'] },
  'mode-dark': { d: [], filled: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0'] },
  'mode-light': { d: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0'] },
  'order-front': {
    d: [
      'M10 8h4a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-4a2 2 0 0 1 -2-2v-4a2 2 0 0 1 2-2z',
      'M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2',
      'M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2',
    ],
  },
  'order-back': {
    d: [
      'M16 14h4a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-4a2 2 0 0 1 -2-2v-4a2 2 0 0 1 2-2z',
      'M4 2h4a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-4a2 2 0 0 1 -2-2v-4a2 2 0 0 1 2-2z',
      'M7 14v1a2 2 0 0 0 2 2h1',
      'M14 7h1a2 2 0 0 1 2 2v1',
    ],
  },
  'order-forward': { d: ['M7 12h10a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2-2v-5a2 2 0 0 1 2-2z', 'M12 8V2.5', 'm9 5.5 3-3 3 3'] },
  'order-backward': { d: ['M7 3h10a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2-2v-5a2 2 0 0 1 2-2z', 'M12 16v5.5', 'm9 18.5 3 3 3-3'] },
  'flip-h': {
    d: [
      'M12 14v2',
      'M12 20v2',
      'M12 2v2',
      'M12 8v2',
      'M20.288 16.703A1 1 0 0 0 22 16V8a1 1 0 0 0-1.712-.703l-3.99 3.991a1 1 0 0 0-.001 1.424z',
      'M3.712 16.703A1 1 0 0 1 2 16V8a1 1 0 0 1 1.712-.703l3.99 3.991a1 1 0 0 1 .001 1.424z',
    ],
  },
  'flip-v': {
    d: [
      'M10 12H8',
      'M16 12h-2',
      'M22 12h-2',
      'M4 12H2',
      'M7.298 20.288A1 1 0 0 0 8 22h8a1 1 0 0 0 .703-1.712l-3.991-3.99a1 1 0 0 0-1.424-.001z',
      'M7.298 3.712A1 1 0 0 1 8 2h8a1 1 0 0 1 .703 1.712l-3.991 3.99a1 1 0 0 1-1.424.001z',
    ],
  },
  'text-left': { d: ['M21 5H3', 'M15 12H3', 'M17 19H3'] },
  'text-center': { d: ['M21 5H3', 'M17 12H7', 'M19 19H5'] },
  'bullet-dot': { d: ['M7.5 12a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0'] },
  code: { d: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'] },
  plot: { d: ['M3 3v16a2 2 0 0 0 2 2h16', 'm19 9-5 5-4-4-3 3'] },
  brush: {
    d: [
      'M4 2h12a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2-2v-2a2 2 0 0 1 2-2z',
      'M10 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2',
      'M9 16h2a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1-1v-4a1 1 0 0 1 1-1z',
    ],
  },
  orbit: { d: ['M3 12a9 4.5 0 1 0 18 0a9 4.5 0 1 0-18 0'], filled: ['M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0'] },
  separator: { d: ['M12 4v16'] },
  space: { d: ['M3 8v8', 'M21 8v8', 'M3 12h18'] },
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
 * point per member. The icon `stop`, a filled square, is meant for a page, e.g. for a button that ends an animation. The icon `contrast`,
 * a phase of the Moon, is shown on the button that switches between light and dark mode. The icon `house` is taken from
 * [Tabler Icons](https://tabler.io/icons), and most of the others are taken from [Lucide](https://lucide.dev).
 *
 * @useDeclaredType
 */
export type IconName = keyof typeof GLYPHS;

export const ICON_LINE_WIDTH = 1.5;
export const ICON_GRID = 24;

export function glyphSvg({ d, filled = [], grid = ICON_GRID }: Glyph): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  const attrs = {
    viewBox: `0 0 ${grid} ${grid}`,
    'aria-hidden': 'true',
    focusable: 'false',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': String(ICON_LINE_WIDTH),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const add = (path: string, fill: boolean) => {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', path);
    if (fill) p.setAttribute('fill', 'currentColor');
    svg.appendChild(p);
  };
  for (const path of d) add(path, false);
  for (const path of filled) add(path, true);
  return svg;
}

export function icon(name: IconName, cls?: string): SVGSVGElement {
  const svg = glyphSvg(GLYPHS[name]);
  svg.setAttribute('class', cls === undefined ? `i i-${name}` : `i i-${name} ${cls}`);
  return svg;
}
