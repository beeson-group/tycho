import type { ColormapName } from '../scene.js';
import { DEFAULT_THEME, isDark, legible, PALETTES } from './colors.js';

/**
 * A colormap, given by its name or as a list of at least two `#rrggbb` colors, as a scene gives it (the scene types `ColormapName` and
 * `Colormap`). The colors of a list lie at equal steps, from the first at 0 to the last at 1. The maps `blues` and `reds` are the
 * lighter part of the `Blues` and `Reds` of matplotlib, from a mid blue or a mid red up to the lightest tint and without the near-black
 * end of the full maps, so that their low end still shows on black. The map `turbo` is the one of Google, and `acton` and `batlow` are of the
 * Scientific colour maps of Fabio Crameri.
 */
export type ColormapId = ColormapName | readonly string[];

const parsed = (colors: readonly string[]): number[][] => colors.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));

const STOPS: Record<ColormapName, number[][]> = {
  viridis: [
    [0.267, 0.005, 0.329],
    [0.283, 0.141, 0.458],
    [0.254, 0.265, 0.53],
    [0.207, 0.372, 0.553],
    [0.164, 0.471, 0.558],
    [0.128, 0.567, 0.551],
    [0.135, 0.659, 0.518],
    [0.267, 0.749, 0.441],
    [0.478, 0.821, 0.318],
    [0.741, 0.873, 0.15],
    [0.993, 0.906, 0.144],
  ],
  plasma: [
    [0.05, 0.03, 0.528],
    [0.294, 0.012, 0.615],
    [0.492, 0.012, 0.658],
    [0.665, 0.139, 0.586],
    [0.798, 0.28, 0.47],
    [0.902, 0.418, 0.36],
    [0.973, 0.585, 0.252],
    [0.993, 0.771, 0.155],
    [0.94, 0.975, 0.131],
  ],
  magma: [
    [0.001, 0.0, 0.014],
    [0.079, 0.054, 0.212],
    [0.232, 0.06, 0.438],
    [0.39, 0.1, 0.502],
    [0.55, 0.161, 0.506],
    [0.716, 0.215, 0.475],
    [0.869, 0.288, 0.409],
    [0.968, 0.44, 0.36],
    [0.995, 0.624, 0.427],
    [0.996, 0.813, 0.573],
    [0.987, 0.991, 0.75],
  ],
  cividis: [
    [0.0, 0.135, 0.304],
    [0.086, 0.218, 0.396],
    [0.243, 0.301, 0.42],
    [0.365, 0.383, 0.432],
    [0.478, 0.466, 0.448],
    [0.588, 0.55, 0.437],
    [0.702, 0.638, 0.402],
    [0.822, 0.73, 0.343],
    [0.945, 0.827, 0.244],
    [0.996, 0.91, 0.149],
  ],
  blues: [
    [0.19, 0.42, 0.71],
    [0.33, 0.6, 0.8],
    [0.53, 0.76, 0.87],
    [0.7, 0.85, 0.92],
    [0.85, 0.93, 0.98],
  ],
  reds: [
    [0.72, 0.1, 0.1],
    [0.89, 0.27, 0.2],
    [0.98, 0.5, 0.36],
    [0.99, 0.7, 0.58],
    [1.0, 0.86, 0.78],
  ],
  turbo: parsed(['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403']),
  acton: parsed([
    '#260d40',
    '#352253',
    '#423564',
    '#4f4775',
    '#5d5884',
    '#71618c',
    '#85648e',
    '#9b658f',
    '#b46791',
    '#ca7199',
    '#d586aa',
    '#db9cbd',
    '#e2b2cf',
    '#e7c7df',
    '#ecdaed',
    '#f0eafa',
  ]),
  batlow: parsed([
    '#011959',
    '#0d325e',
    '#124561',
    '#185562',
    '#26635f',
    '#3c6d56',
    '#577647',
    '#737e38',
    '#91862d',
    '#b38e2f',
    '#d29343',
    '#ed9a62',
    '#fba689',
    '#fdb2af',
    '#fcbfd3',
    '#faccfa',
  ]),
};

export function isColormap(id: unknown): id is ColormapId {
  if (typeof id === 'string') return Object.hasOwn(STOPS, id);
  return Array.isArray(id) && id.length >= 2 && id.every((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c));
}

const PARSED_LISTS = new WeakMap<readonly string[], number[][]>();
const LEGIBLE_STOPS = new Map<string, number[][]>();
const STEPS_PER_STOP = 16;

function between(stops: number[][], t: number, out: number[]): number[] {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const u = x - i;
  for (let c = 0; c < 3; c++) out[c] = stops[i][c] + (stops[i + 1][c] - stops[i][c]) * u;
  return out;
}

function stopsOf(id: ColormapId, background: string): number[][] {
  if (typeof id !== 'string') {
    let stops = PARSED_LISTS.get(id);
    if (stops === undefined) PARSED_LISTS.set(id, (stops = parsed(id)));
    return stops;
  }
  const given = STOPS[id];
  const theme = isDark(background) ? 'dark' : 'light';
  if (theme === 'dark' ? id !== 'magma' && id !== 'plasma' : id === 'acton' || id === 'batlow') return given;
  let stops = LEGIBLE_STOPS.get(id + theme);
  if (stops === undefined) {
    const last = (given.length - 1) * STEPS_PER_STOP;
    stops = Array.from({ length: last + 1 }, (_, k) => legible(between(given, k / last, []), PALETTES[theme].background));
    LEGIBLE_STOPS.set(id + theme, stops);
  }
  return stops;
}

export function colormapOn(id: ColormapId, background: string): (t: number, out: number[]) => number[] {
  const stops = stopsOf(id, background);
  return (t, out) => between(stops, t, out);
}

/**
 * The color of the colormap `id` at the position `t`, clamped to [0, 1], as its red, green, and blue components in [0, 1]. The color
 * is written into `out` when it is given. The stops of a colormap lie at equal steps, and each component is interpolated linearly
 * between them. The colors that cannot be read on the `background`, black by default, are changed in their lightness only. On every dark background, these
 * are the dark colors of `magma` and `plasma`. On every light one, these are the pale colors of every named colormap but `acton` and `batlow`. A legend or a
 * plot outside the viewer made with this function thus matches the colors of the viewer.
 */
export function colormap(id: ColormapId, t: number, out: number[] = [0, 0, 0], background: string = DEFAULT_THEME.background): number[] {
  return between(stopsOf(id, background), t, out);
}

/** The color of {@link colormap} on the `background`, black by default, as a CSS `rgb()` string with components from 0 to 255. */
export function colormapCss(id: ColormapId, t: number, background?: string): string {
  const [r, g, b] = colormap(id, t, undefined, background);
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
}
