import {
  isParameterPanel,
  type Box,
  type InsetBoxLayer,
  type LabelLayer,
  type Marker,
  type Readout,
  type Scene,
  type State,
  type StaticText,
} from '../scene.js';
import type { PanelAreaRenderer } from './renderer.js';
import { loopSeconds, numberAt, opacityAt } from '../evaluate/timeline.js';
import { FRACTION, labelRuns, pointRuns, runText, SHIFTS } from './math.js';
import { MATH_FONT, MATH_SIZE } from './math-font.js';
import { hexRgb, mixHex, themed, type Theme } from './colors.js';
import { captionPanel } from './readouts.js';
import type { Rect } from './tiles.js';

export const FONT = '"Helvetica Neue", Arial, sans-serif';
export const LABEL_SIZE = 13;
export const TICK_SIZE = 12;

const SOFT_STOPS = 16;

type G = CanvasRenderingContext2D;

export const rgba = (hex: string, a: number): string => {
  const [r, g, b] = hexRgb(hex).map((c) => Math.round(255 * c));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};

export function drawMarker(g: G, shape: string, x: number, y: number, d: number, fill: string | null, edge: string | null, edgeWidth: number): void {
  const r = d / 2;
  g.beginPath();
  switch (shape) {
    case 'square':
      g.rect(x - r, y - r, d, d);
      break;
    case 'diamond':
      g.moveTo(x, y - r);
      g.lineTo(x + r, y);
      g.lineTo(x, y + r);
      g.lineTo(x - r, y);
      g.closePath();
      break;
    case 'triangle':
      g.moveTo(x, y - r);
      g.lineTo(x + 0.866 * r, y + 0.5 * r);
      g.lineTo(x - 0.866 * r, y + 0.5 * r);
      g.closePath();
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 === 0 ? r : 0.4 * r;
        if (i === 0) g.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
        else g.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
      }
      g.closePath();
      break;
    case 'cross':
    case 'plus': {
      if (shape === 'cross') {
        g.moveTo(x - r, y - r);
        g.lineTo(x + r, y + r);
        g.moveTo(x - r, y + r);
        g.lineTo(x + r, y - r);
      } else {
        g.moveTo(x - r, y);
        g.lineTo(x + r, y);
        g.moveTo(x, y - r);
        g.lineTo(x, y + r);
      }
      g.lineWidth = Math.max(1, edgeWidth || d / 6);
      g.strokeStyle = fill ?? '#ffffff';
      g.lineCap = 'butt';
      g.stroke();
      return;
    }
    case 'soft': {
      const fade = g.createRadialGradient(x, y, 0, x, y, r);
      for (let i = 0; i <= SOFT_STOPS; i++) fade.addColorStop(i / SOFT_STOPS, rgba(fill ?? '#ffffff', (1 - (i / SOFT_STOPS) ** 2) ** 3));
      g.fillStyle = fade;
      g.fillRect(x - r, y - r, d, d);
      return;
    }
    default:
      g.arc(x, y, r, 0, 2 * Math.PI);
  }
  if (shape === 'ring') {
    g.lineWidth = Math.max(1, edgeWidth || d / 6);
    g.strokeStyle = fill ?? '#ffffff';
    g.stroke();
    return;
  }
  if (fill !== null) {
    g.fillStyle = fill;
    g.fill();
  }
  if (edge !== null && edgeWidth > 0) {
    g.lineWidth = edgeWidth;
    g.strokeStyle = edge;
    g.lineJoin = 'miter';
    g.stroke();
  }
}

export function markerStroke(marker: Marker, size: number): number {
  const shape = marker.shape ?? 'disc';
  const ew = typeof marker.edge_width === 'number' ? marker.edge_width : marker.edge !== undefined ? 1 : 0;
  return shape === 'ring' || shape === 'cross' || shape === 'plus' ? Math.max(1, ew || size / 6) : marker.edge !== undefined ? ew : 0;
}

export function markerCanvas(marker: Marker, size: number, scale = 4): HTMLCanvasElement {
  const lw = markerStroke(marker, size);
  const sprite = size + lw;
  const n = Math.max(8, Math.min(512, Math.ceil(sprite * scale)));
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  const k = n / sprite;
  g.scale(k, k);
  drawMarker(g, marker.shape ?? 'disc', sprite / 2, sprite / 2, size, marker.color ?? '#ffffff', marker.edge ?? null, lw);
  return c;
}

export const TEXT_HEIGHT = 0.984;
export const TEXT_DESCENT = 0.227;
export const TEXT_ASCENT = TEXT_HEIGHT - TEXT_DESCENT;
export const LINE_PITCH = 1.15;
const MATPLOTLIB_FONT_POINTS = 14;
const LEADER_SHRINK = 2 / MATPLOTLIB_FONT_POINTS;

export interface TextStyle {
  size: number;
  color: string;
  weight: 'light' | 'normal' | 'bold';
  font: string;
  align: 'start' | 'center' | 'end';
  baseline: 'top' | 'middle' | 'bottom' | 'alphabetic';
  opacity: number;
  box?: Box;
  linespacing?: number;
  maxWidth?: number;
}

export function linePitch(linespacing = 1.2): number {
  return LINE_PITCH + TEXT_ASCENT * (linespacing - 1.2);
}

export interface TextRun {
  text: string;
  shift?: 'sub' | 'point-sub' | 'sup';
  math?: 'roman' | 'italic';
  figures?: boolean;
  over?: readonly [readonly TextRun[], readonly TextRun[]];
}

function runLines(text: string | readonly TextRun[]): TextRun[][] {
  const runs = typeof text === 'string' ? labelRuns(text) : text;
  const lines: TextRun[][] = [[]];
  for (const r of runs) {
    r.text.split('\n').forEach((piece, i) => {
      if (i > 0) lines.push([]);
      if (piece !== '') lines[lines.length - 1]!.push({ ...r, text: piece });
    });
  }
  return lines;
}

export function runFont(run: TextRun | undefined, size: number, font: string, weight: TextStyle['weight'] = 'normal'): string {
  const height = size * (run?.shift ? SHIFTS[run.shift].size : 1) * (run?.math ? MATH_SIZE : 1);
  if (run?.math) return `${run.math === 'italic' ? 'italic ' : ''}${height}px ${MATH_FONT}`;
  return `${weight === 'normal' ? '' : weight === 'bold' ? 'bold ' : '300 '}${height}px ${font}`;
}

const fontOf = (style: TextStyle, run?: TextRun): string => runFont(run, style.size, style.font, style.weight);

const PLAIN_STYLE: TextStyle = { size: TICK_SIZE, color: '', weight: 'normal', font: FONT, align: 'start', baseline: 'alphabetic', opacity: 1 };

export function runsWidth(runs: readonly TextRun[], size: number, width: (run: TextRun, size: number) => number): number {
  return runs.reduce((sum, run) => {
    if (run.over === undefined) return sum + width(run, size);
    return sum + 2 * FRACTION.space * size * MATH_SIZE + Math.max(...run.over.map((part) => runsWidth(part, size * FRACTION.size, width)));
  }, 0);
}

const FIGURES = [...'0123456789'];
const FIGURE = /([\d \u2007\u2012])/;

export function runPieces(run: TextRun, width: (text: string) => number): { text: string; width: number; room: number }[] {
  if (!run.figures) return [{ text: run.text, width: width(run.text), room: width(run.text) }];
  const cell = Math.max(...FIGURES.map(width));
  return run.text
    .split(FIGURE)
    .filter((text) => text !== '')
    .map((text) => ({ text, width: width(text), room: FIGURE.test(text) ? cell : width(text) }));
}

export const piecesWidth = (run: TextRun, width: (text: string) => number): number => runPieces(run, width).reduce((sum, p) => sum + p.room, 0);

function lineWidth(g: G, line: readonly TextRun[], style: TextStyle): number {
  return runsWidth(line, style.size, (run, size) => {
    g.font = runFont(run, size, style.font, style.weight);
    return piecesWidth(run, (text) => g.measureText(text).width);
  });
}

function drawFraction(g: G, over: NonNullable<TextRun['over']>, x: number, base: number, width: number, style: TextStyle): void {
  const em = style.size * MATH_SIZE;
  const inner = width - 2 * FRACTION.space * em;
  const part = { ...style, size: style.size * FRACTION.size, align: 'center', baseline: 'alphabetic', box: undefined, opacity: 1, maxWidth: inner } as const;
  const { a, b } = g.getTransform();
  const rule = Math.max(FRACTION.rule * em, 1 / Math.hypot(a, b));
  drawText(g, over[0], x + width / 2, base - FRACTION.rise * em, part);
  drawText(g, over[1], x + width / 2, base + FRACTION.drop * em, part);
  g.fillRect(x + FRACTION.space * em, base - FRACTION.axis * em - rule / 2, inner, rule);
}

export const plainText = (text: string | readonly TextRun[]): string => runText(typeof text === 'string' ? labelRuns(text) : text);

export function linesRect(
  w: number,
  lines: number,
  x: number,
  y: number,
  style: Pick<TextStyle, 'size' | 'align' | 'baseline' | 'linespacing'>,
): [number, number, number, number] {
  const h = (TEXT_HEIGHT + linePitch(style.linespacing) * (lines - 1)) * style.size;
  const left = style.align === 'center' ? x - w / 2 : style.align === 'end' ? x - w : x;
  const b = style.baseline;
  const top = b === 'middle' ? y - h / 2 : b === 'bottom' ? y - h : b === 'alphabetic' ? y - h + TEXT_DESCENT * style.size : y;
  return [left, top, w, h];
}

export function textRect(g: G, text: string | readonly TextRun[], x: number, y: number, style: TextStyle): [number, number, number, number] {
  const lines = runLines(text);
  const w = Math.min(style.maxWidth ?? Infinity, Math.max(0, ...lines.map((l) => lineWidth(g, l, style))));
  g.font = fontOf(style);
  return linesRect(w, lines.length, x, y, style);
}

export function drawText(g: G, text: string | readonly TextRun[], x: number, y: number, style: TextStyle): void {
  if (style.opacity <= 0 || plainText(text) === '') return;
  const [left, top, w, h] = textRect(g, text, x, y, style);
  g.save();
  g.globalAlpha *= style.opacity;
  const box = style.box;
  if (box !== undefined) {
    const pad = box.pad ?? 4;
    const r = box.radius ?? 0;
    g.beginPath();
    roundRect(g, left - pad, top - pad, w + 2 * pad, h + 2 * pad, r);
    if (box.fill !== undefined) {
      g.fillStyle = rgba(box.fill, box.opacity ?? 1);
      g.fill();
    }
    if (box.edge !== undefined && (box.edge_width ?? 1) > 0) {
      g.lineWidth = box.edge_width ?? 1;
      g.strokeStyle = rgba(box.edge, box.opacity ?? 1);
      g.stroke();
    }
  }
  g.fillStyle = style.color;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  runLines(text).forEach((line, i) => {
    const full = lineWidth(g, line, style);
    const lw = Math.min(style.maxWidth ?? Infinity, full);
    let lx = style.align === 'center' ? left + (w - lw) / 2 : style.align === 'end' ? left + w - lw : left;
    const base = top + (TEXT_ASCENT + linePitch(style.linespacing) * i) * style.size;
    for (const r of line) {
      if (r.over !== undefined) {
        const width = lineWidth(g, [r], style) * (full > 0 ? lw / full : 1);
        drawFraction(g, r.over, lx, base, width, style);
        lx += width;
        continue;
      }
      g.font = fontOf(style, r);
      const dy = r.shift === undefined ? 0 : SHIFTS[r.shift].drop * style.size;
      const squeeze = full > 0 ? lw / full : 1;
      for (const piece of runPieces(r, (text) => g.measureText(text).width)) {
        const at = lx + ((piece.room - piece.width) / 2) * squeeze;
        if (lw < full) g.fillText(piece.text, at, base + dy, piece.width * squeeze);
        else g.fillText(piece.text, at, base + dy);
        lx += piece.room * squeeze;
      }
    }
  });
  g.restore();
}

/**
 * Writes the label `label` on the canvas of `g` at (`x`, `y`) in the current `fillStyle`. A symbol between dollar signs, e.g. the `$\mu$` of
 * `Mass ratio, $\mu$`, is set in the font of the symbols. A label wider than `maxWidth` is condensed to that width.
 */
export function paintLabel(g: G, label: string, x: number, y: number, style: Partial<TextStyle> = {}): void {
  drawText(g, label, x, y, { ...PLAIN_STYLE, color: g.fillStyle as string, ...style });
}

/** The width in px of the label `label` as it is written by {@link paintLabel}, without the limit of `maxWidth`. */
export function paintedWidth(g: G, label: string, style: Partial<TextStyle> = {}): number {
  return textRect(g, label, 0, 0, { ...PLAIN_STYLE, ...style, maxWidth: undefined })[2];
}

function roundRect(g: G, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y);
  g.arcTo(x + w, y, x + w, y + rr, rr);
  g.lineTo(x + w, y + h - rr);
  g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  g.lineTo(x + rr, y + h);
  g.arcTo(x, y + h, x, y + h - rr, rr);
  g.lineTo(x, y + rr);
  g.arcTo(x, y, x + rr, y, rr);
  g.closePath();
}

export function styleOf(
  spec: Pick<LabelLayer, 'size' | 'color' | 'weight' | 'align' | 'baseline' | 'opacity' | 'box' | 'linespacing'>,
  theme: Theme,
  s: number,
): TextStyle {
  const box =
    spec.box === undefined
      ? undefined
      : { ...spec.box, ...(spec.box.fill ? { fill: themed(spec.box.fill, theme) } : {}), ...(spec.box.edge ? { edge: themed(spec.box.edge, theme) } : {}) };
  return {
    size: spec.size ?? LABEL_SIZE,
    color: spec.color !== undefined ? themed(spec.color, theme) : theme.foreground,
    weight: spec.weight ?? 'normal',
    font: theme.font ?? FONT,
    align: spec.align ?? 'start',
    baseline: spec.baseline ?? 'middle',
    opacity: opacityAt(spec.opacity, s),
    box,
    ...(spec.linespacing === undefined ? {} : { linespacing: spec.linespacing }),
  };
}

export function drawLabel(g: G, layer: LabelLayer, text: string | readonly TextRun[], ax: number, ay: number, theme: Theme, s: number, limit = Infinity): void {
  const style = styleOf(layer, theme, s);
  if (style.opacity <= 0 || plainText(text) === '') return;
  const scale = limit === Infinity ? 1 : Math.min(1, limit / textRect(g, text, 0, 0, style)[2]);
  style.size *= scale;
  const [dx, dy] = (layer.offset ?? [0, 0]).map((d) => numberAt(d, s, 0) * scale) as [number, number];
  const x = ax + dx;
  const y = ay + dy;
  if (layer.leader !== undefined && layer.leader !== false && (dx !== 0 || dy !== 0)) {
    const [left, top, w, h] = textRect(g, text, x, y, style);
    const pad = layer.box !== undefined ? (layer.box.pad ?? 4) : 0;
    const cx = left + w / 2;
    const cy = top + h / 2;
    const vx = ax - cx;
    const vy = ay - cy;
    const hw = w / 2 + pad;
    const hh = h / 2 + pad;
    const t = Math.min(Math.abs(vx) > 1e-9 ? hw / Math.abs(vx) : Infinity, Math.abs(vy) > 1e-9 ? hh / Math.abs(vy) : Infinity);
    const shrink = LEADER_SHRINK * style.size;
    if (t < 1) {
      const ex = cx + t * vx;
      const ey = cy + t * vy;
      const len = Math.hypot(ax - ex, ay - ey);
      if (len > 2 * shrink) {
        const ux = (ax - ex) / len;
        const uy = (ay - ey) / len;
        const leader = layer.leader === true ? {} : layer.leader;
        g.save();
        g.globalAlpha *= style.opacity;
        g.strokeStyle = leader.color !== undefined ? themed(leader.color, theme) : style.color;
        g.lineWidth = leader.width ?? 1;
        g.beginPath();
        g.moveTo(ex + shrink * ux, ey + shrink * uy);
        g.lineTo(ax - shrink * ux, ay - shrink * uy);
        g.stroke();
        g.restore();
      }
    }
  }
  drawText(g, text, x, y, style);
}

const TICK_MANTISSAS = [1, 2, 2.5, 5, 10];

export function boxTicks(lo: number, hi: number, bins: number): { values: number[]; step: number } {
  const range = hi - lo;
  if (!(range > 0) || !Number.isFinite(range)) return { values: [], step: 1 };
  const raw = range / Math.max(1, bins);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const all = [10, 1, 0.1, 0.01].flatMap((k) => TICK_MANTISSAS.map((m) => m * mag * k));
  const up = all.filter((x) => x >= raw * (1 - 1e-9)).sort((x, y) => x - y);
  const down = all.filter((x) => x < raw * (1 - 1e-9)).sort((x, y) => y - x);
  const ordered = [...up, ...down];
  let values: number[] = [];
  let step = ordered[0]!;
  for (const st of ordered) {
    step = st;
    values = [];
    for (let k = Math.ceil(lo / st - 1e-9); k <= Math.floor(hi / st + 1e-9) && values.length < 200; k++) values.push(k * st + 0);
    if (values.length >= 2) break;
  }
  return { values, step };
}

export function tickLabel(v: number, step: number): string {
  let decimals = 0;
  while (decimals < 10 && Math.abs(Math.round(step * 10 ** decimals) - step * 10 ** decimals) > 1e-9 * 10 ** decimals) decimals++;
  return (Math.abs(v) < step * 1e-9 ? 0 : v).toFixed(decimals).replace('-', '−');
}

export interface BoxPaint {
  rect: Rect;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  ticks: { x: boolean; y: boolean };
  size: number;
  titles: [string | readonly TextRun[], string | readonly TextRun[]];
  opacity: number;
}

export function drawBox(g: G, b: BoxPaint, theme: Theme): void {
  if (b.opacity <= 0 || b.rect.w < 2 || b.rect.h < 2) return;
  const { x, y, w, h } = b.rect;
  const font = theme.font ?? FONT;
  const fg = theme.foreground;
  const tick = (3.5 / MATPLOTLIB_FONT_POINTS) * b.size;
  const pad = (3.5 / MATPLOTLIB_FONT_POINTS) * b.size;
  const titlePad = (4 / MATPLOTLIB_FONT_POINTS) * b.size;
  const lineWidth = (0.8 / MATPLOTLIB_FONT_POINTS) * b.size;
  g.save();
  g.globalAlpha *= b.opacity;
  g.strokeStyle = fg;
  g.fillStyle = fg;
  g.lineWidth = lineWidth;
  g.strokeRect(x, y, w, h);
  g.font = `${b.size}px ${font}`;
  const sx = (v: number) => x + ((v - b.x0) / (b.x1 - b.x0)) * w;
  const sy = (v: number) => y + h - ((v - b.y0) / (b.y1 - b.y0)) * h;
  const xt = boxTicks(b.x0, b.x1, Math.max(1, Math.floor(w / (3 * b.size))));
  const yt = boxTicks(b.y0, b.y1, Math.max(1, Math.floor(h / (2 * b.size))));
  g.beginPath();
  for (const v of xt.values) {
    g.moveTo(sx(v), y + h);
    g.lineTo(sx(v), y + h + tick);
  }
  for (const v of yt.values) {
    g.moveTo(x, sy(v));
    g.lineTo(x - tick, sy(v));
  }
  g.stroke();
  let yLabelWidth = 0;
  g.textBaseline = 'alphabetic';
  if (b.ticks.x) {
    g.textAlign = 'center';
    for (const v of xt.values) g.fillText(tickLabel(v, xt.step), sx(v), y + h + tick + pad + TEXT_ASCENT * b.size);
  }
  if (b.ticks.y) {
    g.textAlign = 'right';
    for (const v of yt.values) {
      const t = tickLabel(v, yt.step);
      yLabelWidth = Math.max(yLabelWidth, g.measureText(t).width);
      g.fillText(t, x - tick - pad, sy(v) + (TEXT_ASCENT / 2) * b.size);
    }
  }
  const title = (16 / MATPLOTLIB_FONT_POINTS) * b.size;
  const style: TextStyle = { size: title, color: fg, weight: 'normal', font, align: 'center', baseline: 'alphabetic', opacity: 1 };
  if (plainText(b.titles[0]) !== '') {
    drawText(g, b.titles[0], x + w / 2, y + h + tick + pad + (b.ticks.x ? TEXT_HEIGHT * b.size : 0) + titlePad + TEXT_ASCENT * title, style);
  }
  if (plainText(b.titles[1]) !== '') {
    g.save();
    g.translate(x - tick - pad - (b.ticks.y ? yLabelWidth : 0) - titlePad, y + h / 2);
    g.rotate(-Math.PI / 2);
    drawText(g, b.titles[1], 0, -TEXT_DESCENT * title, style);
    g.restore();
  }
  g.restore();
}

export function coverPanel(g: G, r: Rect, opacity: number, theme: Theme): void {
  if (opacity >= 1) return;
  g.save();
  g.fillStyle = rgba(theme.background, 1 - Math.max(0, opacity));
  g.fillRect(r.x, r.y, r.w, r.h);
  g.restore();
}

const INSET_FRAME = 0.55;

function frameInset(g: G, r: Rect, opacity: number, color: string): void {
  if (opacity <= 0) return;
  g.save();
  g.globalAlpha = opacity;
  g.strokeStyle = color;
  g.lineWidth = 1;
  g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  g.restore();
}

function insetColor(scene: Scene, panel: string, theme: Theme): string {
  const layers = Object.values(scene.panels).flatMap((p) => (p === undefined || isParameterPanel(p) ? [] : p.layers));
  const box = layers.find((l): l is InsetBoxLayer => l.kind === 'inset_box' && l.panel === panel);
  return box?.color === undefined ? mixHex(theme.foreground, theme.background, INSET_FRAME) : themed(box.color, theme);
}

export function paintPanelArea(
  g: CanvasRenderingContext2D,
  renderer: PanelAreaRenderer,
  scene: Scene,
  state: State,
  theme: Theme,
  q: number,
  w: number,
  h: number,
  text: (pid: string, parts: Readout['parts']) => string[],
): void {
  const s = q * loopSeconds(scene.clock);
  const first = captionPanel(scene, state);
  const shown = Object.keys(state.panels).map((pid) => ({ pid, info: renderer.paintInfo(pid) }));
  for (const { pid, info } of [...shown.filter((p) => p.info?.floating !== true), ...shown.filter((p) => p.info?.floating === true)]) {
    if (info === null || info.outer.w < 1 || info.outer.h < 1) continue;
    const opacity = opacityAt(info.opacity, s);
    if (info.floating) frameInset(g, info.outer, opacity, insetColor(scene, state.panels[pid]!.panel, theme));
    else coverPanel(g, info.outer, opacity, theme);
    if (opacity <= 0) continue;
    g.save();
    g.globalAlpha = opacity;
    if (info.box !== null) {
      const own = info.boxTitles;
      const titles: BoxPaint['titles'] =
        own === undefined
          ? info.box.titles
          : ([0, 1].map((i) => {
              const t = own[i];
              if (t === undefined) return info.box!.titles[i]!;
              const parts = typeof t === 'string' ? [t] : t;
              return runsOf(parts, text(pid, parts));
            }) as BoxPaint['titles']);
      drawBox(g, { ...info.box, titles, opacity: opacityAt(info.box.opacity, s) }, theme);
    }
    for (const l of info.labels) {
      const parts = typeof l.layer.text === 'string' ? [l.layer.text] : l.layer.text;
      const runs = runsOf(parts, text(pid, parts));
      drawLabel(g, l.layer, 'screen' in l.layer.at ? runs : pointRuns(runs), l.x, l.y, theme, s, l.limit);
    }
    g.restore();
  }
  for (const o of scene.overlays ?? []) {
    if (o.kind === 'text') {
      const parts = typeof o.text === 'string' ? [o.text] : o.text;
      drawText(g, runsOf(parts, text(first, parts)), o.at[0] * w, o.at[1] * h, styleOf(o, theme, s));
    }
  }
}

export function runsOf(parts: Readout['parts'], pieces: string[]): TextRun[] {
  return pieces.flatMap((text, i) => {
    const p = parts[i] as object | string | undefined;
    if (typeof p === 'object' && p !== null && 'sub' in p) return { text, shift: 'sub' as const };
    if (typeof p === 'object' && p !== null && 'sup' in p) return { text, shift: 'sup' as const };
    const number = typeof p === 'object' && p !== null && !('timed_text' in p);
    return number ? labelRuns(text).map((run) => (run.math === undefined ? { ...run, figures: true } : run)) : labelRuns(text);
  });
}

export function staticRuns(label: StaticText): readonly TextRun[] {
  if (typeof label === 'string') return labelRuns(label);
  return label.flatMap((p) =>
    typeof p === 'string' ? labelRuns(p) : 'sub' in p ? { text: p.sub, shift: 'sub' as const } : { text: p.sup, shift: 'sup' as const },
  );
}
