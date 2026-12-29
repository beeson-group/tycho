import type { SetData } from '../evaluate/sets.js';
import type { Colormap, ColormapByChoice, ColorName, ColorSpec, Scene, TrajectorySet } from '../scene.js';
import { colormap, type ColormapId } from './colormaps.js';
import { colorbarLabel } from './overlay.js';

export type Rgb = [number, number, number];

export interface Theme {
  background: string;
  foreground: string;
  grid: string;
  font?: string;
  gutter?: string;
  sceneForeground?: string;
  sceneBackground?: string;
  sketch?: string;
  accent2?: string;
  accent?: string;
  accentText?: string;
  interaction?: string;
  light?: Record<string, string | undefined>;
  replaced?: Record<string, string | undefined>;
}

/** The colors with a meaning and the colors of the bodies, by the names that a scene gives them. The name `text` is the foreground of the theme. */
export const COLORS = {
  gray: '#999999',
  stable: '#8b5cf6',
  unstable: '#ee7410',
  center: '#5aa9ff',
  error: '#ef4444',
  sun: '#daa800',
  mercury: '#b7a897',
  venus: '#d5a870',
  earth: '#82a2c3',
  moon: '#999999',
  mars: '#ba8b81',
  phobos: '#9a8a7a',
  deimos: '#b0a090',
  ceres: '#b0aaa0',
  jupiter: '#d39c7e',
  io: '#c4af44',
  europa: '#c2ac88',
  ganymede: '#a09888',
  callisto: '#7d7468',
  saturn: '#a49b72',
  enceladus: '#a8b0b8',
  titan: '#d7a858',
  uranus: '#93b8be',
  titania: '#b8b0a8',
  oberon: '#a89890',
  neptune: '#6bb797',
  triton: '#bcaca4',
  pluto: '#c1ac93',
  charon: '#a8a098',
  halley: '#9fb2c4',
} as const satisfies Record<Exclude<ColorName, 'text'>, string>;

const isNamed = (color: string): color is keyof typeof COLORS => Object.hasOwn(COLORS, color);

export const isColor = (color: unknown): boolean => typeof color === 'string' && (color === 'text' || isNamed(color) || /^#[0-9a-fA-F]{6}$/.test(color));

export const colorCode = (color: string, text: string): string => (color === 'text' ? text : isNamed(color) ? COLORS[color] : color);

export function themed(color: string, theme: Theme): string {
  const code = colorCode(color, theme.foreground);
  if (code !== color) return code;
  const h = color.toLowerCase();
  if (h === theme.sceneForeground?.toLowerCase()) return theme.foreground;
  if (h === theme.sceneBackground?.toLowerCase()) return theme.background;
  return theme.replaced?.[h] ?? color;
}

export function themedMarker<M extends { color?: string; edge?: string }>(m: M, theme: Theme): M {
  return { ...m, ...(m.color !== undefined ? { color: themed(m.color, theme) } : {}), ...(m.edge !== undefined ? { edge: themed(m.edge, theme) } : {}) };
}

export const DEFAULT_THEME: Theme = { background: '#000000', foreground: '#d8d8d8', grid: '#262626' };

export function sceneTheme(scene: Scene): Theme {
  return { ...DEFAULT_THEME, ...(scene.theme ?? {}) };
}

export const PALETTES = {
  dark: { background: '#050505', foreground: '#f2f2ef', grid: '#232320' },
  light: { background: '#faf8f3', foreground: '#141413', grid: '#e3e0d8' },
} as const satisfies Record<string, Theme>;

export function cssColorHex(value: string): string | null {
  const text = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(text)) return `#${[...text.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  if (text === '') return null;
  const g = document.createElement('canvas').getContext?.('2d', { willReadFrequently: true });
  if (g === null || g === undefined) return null;
  const fillOver = (previousFill: string) => {
    g.fillStyle = previousFill;
    g.fillStyle = text;
    return g.fillStyle;
  };
  const rejectedByCanvas = fillOver('#000000') !== fillOver('#ffffff');
  if (rejectedByCanvas) return null;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return `#${[r!, gr!, b!].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

export function hostTheme(base: Theme, name: string | null, read: (property: string) => string): Theme {
  const palette = name === 'dark' || name === 'light';
  const theme: Theme = palette ? PALETTES[name] : base;
  const out: Theme = {
    background: cssColorHex(read('--tycho-background')) ?? theme.background,
    foreground: cssColorHex(read('--tycho-foreground')) ?? theme.foreground,
    grid: cssColorHex(read('--tycho-grid')) ?? theme.grid,
  };
  const font = read('--tycho-font') || base.font;
  if (font) out.font = font;
  const sketch = cssColorHex(read('--tycho-sketch'));
  if (sketch !== null) out.sketch = sketch;
  const accent2 = cssColorHex(read('--tycho-accent-2'));
  if (accent2 !== null) out.accent2 = accent2;
  const accent = cssColorHex(read('--tycho-accent'));
  if (accent !== null) out.accent = accent;
  const accentText = cssColorHex(read('--tycho-accent-text'));
  if (accentText !== null) out.accentText = accentText;
  const interaction = cssColorHex(read('--tycho-interaction'));
  if (interaction !== null) out.interaction = interaction;
  out.sceneForeground = base.foreground;
  out.sceneBackground = base.background;
  if (base.light !== undefined && !isDark(out.background)) {
    out.replaced = Object.fromEntries(Object.entries(base.light).map(([from, to]) => [from.toLowerCase(), to]));
    out.grid = cssColorHex(read('--tycho-grid')) ?? out.replaced[base.grid.toLowerCase()] ?? out.grid;
  }
  if (base.gutter !== undefined) {
    const gutterFollowsPaletteBackground = palette && base.gutter.toLowerCase() === base.background.toLowerCase();
    out.gutter = gutterFollowsPaletteBackground ? out.background : base.gutter;
  }
  return out;
}

export const ACCENT = { accent: '#f0a050', violet: '#c050f0', violetText: '#d98cff', error: '#ff7a7a' } as const;

export const INTERACTION = { dark: '#5aa9ff', light: '#1560bd' } as const;

export const TOWARD_BACKGROUND = { surface: 0.95, raised: 0.82, line: 0.8, dim: 0.287, track: 0.574 } as const;

export function isDark(hex: string): boolean {
  return hexRgb(hex).reduce((a, b) => a + b, 0) < 1.5;
}

export function controlsTokens(theme: Theme): Record<string, string> {
  const bg = mixHex(theme.background, theme.background, 0);
  const fg = mixHex(theme.foreground, theme.foreground, 0);
  const surface = mixHex(fg, bg, TOWARD_BACKGROUND.surface);
  const line = mixHex(fg, bg, TOWARD_BACKGROUND.line);
  const dark = isDark(bg);
  const accent = theme.accent ?? ACCENT.accent;
  const accentText = theme.accentText ?? textOn(accent);
  const interaction = theme.interaction ?? INTERACTION[dark ? 'dark' : 'light'];
  return {
    '--tycho-ui-background': bg,
    '--tycho-ui-foreground': fg,
    '--tycho-ui-accent': accent,
    '--tycho-ui-accent-text': accentText,
    '--tycho-ui-interaction': interaction,
    '--tycho-ui-highlight': fg,
    '--bg': bg,
    '--fg': fg,
    '--surface': surface,
    '--raised': mixHex(fg, bg, TOWARD_BACKGROUND.raised),
    '--line': line,
    '--dim': mixHex(fg, bg, TOWARD_BACKGROUND.dim),
    '--track': mixHex(fg, bg, TOWARD_BACKGROUND.track),
    '--gutter': theme.gutter ?? line,
    '--header': `${surface}cc`,
    '--interaction': interaction,
    '--accent': accent,
    '--accent-text': accentText,
    '--accent-hover': mixHex(accent, '#ffffff', 0.2),
    '--accent-press': mixHex(accent, '#000000', 0.12),
    '--accent-tint': mixHex(accent, surface, 0.84),
    '--accent-2': theme.accent2 ?? ACCENT.violet,
    '--accent-2-text': theme.accent2 ?? ACCENT.violetText,
    '--accent-2-tint': `${theme.accent2 ?? ACCENT.violet}29`,
    '--error': ACCENT.error,
    '--highlight': fg,
  };
}

function luminance(hex: string): number {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hexRgb(hex).map(linear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function textOn(hex: string): string {
  const l = luminance(hex);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

export function hexRgb(hex: string): Rgb {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (m === null) return [1, 1, 1];
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255];
}

export function mixHex(a: string, b: string, t: number): string {
  const x = hexRgb(a);
  const y = hexRgb(b);
  const c = (i: number) =>
    Math.round(255 * ((1 - t) * x[i]! + t * y[i]!))
      .toString(16)
      .padStart(2, '0');
  return `#${c(0)}${c(1)}${c(2)}`;
}

export function colormapPosition(value: number, range: readonly [number, number], truncate: readonly [number, number] = [0, 1]): number {
  const [lo, hi] = range;
  const t = hi === lo ? 0.5 : Math.min(1, Math.max(0, (value - lo) / (hi - lo)));
  return truncate[0] + t * (truncate[1] - truncate[0]);
}

function extent(values: ArrayLike<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

export interface ColorScale {
  id: ColormapId;
  name: string;
  perTrajectory: boolean;
  values: ArrayLike<number>;
  range: [number, number];
  truncate: [number, number];
}

export type ChoiceValue = (input: string) => string | undefined;

export const isByChoice = (colormap: Colormap | ColormapByChoice): colormap is ColormapByChoice => typeof colormap === 'object' && !Array.isArray(colormap);

export function chosenColormap(colormap: Colormap | ColormapByChoice, theme: Theme, value?: ChoiceValue): ColormapId {
  if (!isByChoice(colormap)) return typeof colormap === 'string' ? colormap : colormap.map((c) => colorCode(c, theme.foreground));
  const v = value?.(colormap.input);
  const named = v !== undefined && Object.hasOwn(colormap.map, v) ? colormap.map[v] : undefined;
  return chosenColormap(named ?? Object.values(colormap.map).find((c) => c !== undefined) ?? 'viridis', theme);
}

export type ThresholdColor = Extract<ColorSpec, { thresholds: unknown }>;

export const isThreshold = (spec: ColorSpec | undefined): spec is ThresholdColor => typeof spec === 'object' && spec !== null && 'thresholds' in spec;

export function thresholdIndex(thresholds: readonly number[], x: number): number {
  let j = 0;
  while (j < thresholds.length && thresholds[j]! < x) j++;
  return j;
}

export function colorScale(spec: Exclude<ColorSpec, string | ThresholdColor>, set: SetData, theme: Theme, value?: ChoiceValue): ColorScale {
  const perTrajectory = 'parameter' in spec;
  const name = 'parameter' in spec ? spec.parameter : spec.channel;
  const values = 'parameter' in spec ? set.parameter(spec.parameter, 'panel') : set.channel(spec.channel, 'panel');
  return {
    id: chosenColormap(spec.colormap, theme, value),
    name,
    perTrajectory,
    values,
    range: spec.range ?? extent(values),
    truncate: spec.truncate ?? [0, 1],
  };
}

export function colorScaleTitle(set: TrajectorySet, scale: Pick<ColorScale, 'name' | 'perTrajectory'>): string {
  const { name } = scale;
  if (scale.perTrajectory) {
    const params = set.parameters ?? {};
    const def = Object.hasOwn(params, name) ? params[name] : undefined;
    return colorbarLabel(def?.label ?? name, def?.unit);
  }
  const channels = set.channels ?? {};
  return colorbarLabel(name, Object.hasOwn(channels, name) ? channels[name]?.unit : undefined);
}

export type Coloring = { kind: 'constant'; rgb: Rgb } | { kind: 'sample'; rgb: Float32Array };

export function coloring(spec: ColorSpec = 'text', set: SetData, theme: Theme): Coloring {
  if (typeof spec === 'string') return { kind: 'constant', rgb: hexRgb(themed(spec, theme)) };
  if (isThreshold(spec)) {
    const values = set.channel(spec.channel, 'panel');
    const colors = spec.colors.map((c) => hexRgb(themed(c, theme)));
    const out = new Float32Array(3 * set.samples);
    for (let i = 0; i < set.samples; i++) out.set(colors[thresholdIndex(spec.thresholds, values[i]!)]!, 3 * i);
    return { kind: 'sample', rgb: out };
  }
  const scale = colorScale(spec, set, theme);
  const out = new Float32Array(3 * set.samples);
  const rgb = [0, 0, 0];
  if (scale.perTrajectory) {
    for (let t = 0; t < set.trajectories; t++) {
      colormap(scale.id, colormapPosition(scale.values[t]!, scale.range, scale.truncate), rgb);
      for (let i = set.start(t); i < set.start(t) + set.count(t); i++) out.set(rgb, 3 * i);
    }
  } else {
    for (let i = 0; i < set.samples; i++) out.set(colormap(scale.id, colormapPosition(scale.values[i]!, scale.range, scale.truncate), rgb), 3 * i);
  }
  return { kind: 'sample', rgb: out };
}

export function gradientStops(scale: ColorScale, stops = 12): [number, string][] {
  const out: [number, string][] = [];
  const rgb = [0, 0, 0];
  for (let i = 0; i < stops; i++) {
    const t = i / (stops - 1);
    colormap(scale.id, scale.truncate[0] + t * (scale.truncate[1] - scale.truncate[0]), rgb);
    out.push([t, `rgb(${rgb.map((v) => Math.round(255 * v)).join(',')})`]);
  }
  return out;
}

export function gradientCss(scale: ColorScale, stops = 12): string {
  return `linear-gradient(to top, ${gradientStops(scale, stops)
    .map(([t, css]) => `${css} ${(100 * t).toFixed(1)}%`)
    .join(', ')})`;
}
