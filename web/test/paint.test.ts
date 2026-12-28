import { describe, expect, it } from 'vitest';
import { loopSeconds } from '../src/evaluate/timeline';
import { drawLabel, drawMarker, drawText, paintPanelArea, runsOf, textRect, type TextStyle } from '../src/runtime/paint';
import { layerLabelBox, type PanelAreaRenderer } from '../src/runtime/renderer';
import type { LabelLayer } from '../src/scene';
import { loadCorpus } from './corpus';

function recorder(): { g: CanvasRenderingContext2D; alphas: number[] } {
  const saved: number[] = [];
  const alphas: number[] = [];
  const g = new Proxy<Record<string, unknown>>(
    { globalAlpha: 1 },
    {
      get(target, key: string) {
        if (key in target) return target[key];
        if (key === 'save') return () => saved.push(target.globalAlpha as number);
        if (key === 'restore') return () => (target.globalAlpha = saved.pop());
        if (key === 'strokeRect') return () => alphas.push(target.globalAlpha as number);
        if (key === 'measureText') return () => ({ width: 10 });
        return () => undefined;
      },
    },
  );
  return { g: g as unknown as CanvasRenderingContext2D, alphas };
}

describe('the paint of the stage (section 2.11)', () => {
  it('fades the box of an axes layer by the opacity of the layer, a number or a keyframes', () => {
    const c = loadCorpus('two-panels');
    const pid = Object.keys(c.scene.initial.panels)[0]!;
    const L = loopSeconds(c.scene.clock);
    const rect = { x: 0, y: 0, w: 200, h: 100 };
    const theme = { background: '#000000', foreground: '#ffffff', grid: '#333333' };
    const alphaAt = (opacity: unknown, q: number): number[] => {
      const box = { rect, x0: 0, x1: 1, y0: 0, y1: 1, ticks: { x: true, y: true }, size: 14, titles: ['x', 'y'], opacity };
      const renderer = { paintInfo: (id: string) => (id === pid ? { outer: rect, rect, opacity: undefined, labels: [], box } : null) };
      const { g, alphas } = recorder();
      paintPanelArea(g, renderer as unknown as PanelAreaRenderer, c.scene, c.scene.initial, theme, q, 200, 100, () => []);
      return alphas;
    };
    const fadeIn = {
      keyframes: [
        [0, 0],
        [L, 1, 'linear'],
      ],
    };
    expect(alphaAt(0.25, 0)).toEqual([0.25]);
    expect(alphaAt(fadeIn, 0.5)).toEqual([0.5]);
    expect(alphaAt(undefined, 0)).toEqual([1]);
  });

  it('writes a label with a max_width smaller where its text would be wider, with its offset scaled alike, and never larger', () => {
    const theme = { background: '#0f1e29', foreground: '#eef4f5', grid: '#31434e' };
    const layer = {
      kind: 'label',
      text: 'Network',
      at: { point: [0, 0, 0] },
      offset: [10, -40],
      size: 80,
      weight: 'light',
      max_width: 2,
    } as unknown as LabelLayer;
    const drawn = (limit?: number): { font: string; x: number; y: number }[] => {
      const out: { font: string; x: number; y: number }[] = [];
      const g = {
        font: '',
        save: () => undefined,
        restore: () => undefined,
        measureText: (t: string) => ({ width: (t.length * parseFloat(/([\d.]+)px/.exec(g.font)![1]!)) / 2 }),
        fillText: (_t: string, x: number, y: number) => out.push({ font: g.font, x, y }),
      };
      drawLabel(g as unknown as CanvasRenderingContext2D, layer, 'Network', 100, 200, theme, 0, limit);
      return out;
    };
    const [whole] = drawn();
    expect(whole!.font).toMatch(/^300 80px /);
    expect(whole!.x).toBe(110);
    const [half] = drawn(140);
    expect(half!.font).toMatch(/^300 40px /);
    expect(half!.x).toBe(105);
    expect(half!.y - 200).toBeCloseTo((whole!.y - 200) / 2, 9);
    expect(drawn(1e6)).toEqual([whole]);
  });

  it('slides a label between the keyframes of its offset, and its box with it', () => {
    const theme = { background: '#0f1e29', foreground: '#eef4f5', grid: '#31434e' };
    const across = {
      keyframes: [
        [0, -30],
        [1, 30],
      ],
    };
    const layer = { kind: 'label', text: 'Earth', at: { point: [0, 0, 0] }, offset: [across, 10] } as unknown as LabelLayer;
    const places: number[] = [];
    const g = {
      font: '',
      save: () => undefined,
      restore: () => undefined,
      measureText: (t: string) => ({ width: 6 * t.length }),
      fillText: (_t: string, x: number) => places.push(x),
    };
    const times = [0, 0.25, 0.5, 1];
    for (const s of times) drawLabel(g as unknown as CanvasRenderingContext2D, layer, 'Earth', 100, 200, theme, s);
    expect(places).toEqual([70, 85, 100, 130]);
    const lefts = times.map((s) => layerLabelBox(layer, s)![0]);
    expect(lefts.map((x) => x - lefts[0]!)).toEqual([0, 15, 30, 60]);
  });

  it('frames an inset in the color of its inset box, fades the frame with the panel, and does not cover what is below it', () => {
    const { scene } = loadCorpus('follow-camera');
    const theme = { background: '#0f1e29', foreground: '#eef4f5', grid: '#31434e' };
    const rect = { x: 0, y: 0, w: 200, h: 100 };
    const inner = { x: 20, y: 30, w: 40, h: 40 };
    const frames = (q: number) => {
      const strokes: { color: unknown; alpha: unknown; box: number[] }[] = [];
      const fills: number[][] = [];
      const g: Record<string, unknown> = {
        globalAlpha: 1,
        save: () => undefined,
        restore: () => (g.globalAlpha = 1),
        strokeRect: (...box: number[]) => strokes.push({ color: g.strokeStyle, alpha: g.globalAlpha, box }),
        fillRect: (...box: number[]) => fills.push(box),
        clearRect: (...box: number[]) => fills.push(box),
      };
      const rest = new Proxy(g, { get: (t, k: string) => (k in t ? t[k] : () => undefined) });
      const info = (id: string) => ({
        outer: id === 'close' ? inner : rect,
        rect: id === 'close' ? inner : rect,
        floating: id === 'close',
        opacity: (scene.panels[id] as { opacity?: unknown }).opacity,
        labels: [],
        box: null,
      });
      paintPanelArea(
        rest as unknown as CanvasRenderingContext2D,
        { paintInfo: info } as unknown as PanelAreaRenderer,
        scene,
        scene.initial,
        theme,
        q,
        200,
        100,
        () => [],
      );
      return { strokes, inside: fills.filter(([x, y, w, h]) => x === inner.x && y === inner.y && w === inner.w && h === inner.h) };
    };
    const at = (s: number) => frames(s / loopSeconds(scene.clock));
    expect(at(1)).toEqual({ strokes: [], inside: [] });
    expect(at(2.5).strokes).toEqual([{ color: '#ffe680', alpha: 0.5, box: [20.5, 30.5, 39, 39] }]);
    expect(at(6)).toEqual({ strokes: [{ color: '#ffe680', alpha: 1, box: [20.5, 30.5, 39, 39] }], inside: [] });
  });

  it('keeps the width of a value and the places of its figures in a font whose figures differ in width', () => {
    const wide: Record<string, number> = { '1': 4, ' ': 3, '\u2007': 3, '7': 9 };
    const drawn: [string, number][] = [];
    const g = {
      font: '',
      save: () => undefined,
      restore: () => undefined,
      measureText: (t: string) => ({ width: [...t].reduce((sum, c) => sum + (wide[c] ?? 10), 0) }),
      fillText: (t: string, x: number) => drawn.push([t, x]),
    } as unknown as CanvasRenderingContext2D;
    const style: TextStyle = { size: 14, color: '#ffffff', weight: 'normal', font: 'serif', align: 'start', baseline: 'bottom', opacity: 1 };
    const parts = ['Day ', { clock: 'value' as const, decimals: 0, width: 4 }];
    const runs = (value: string) => runsOf(parts, ['Day ', value]);
    const widths = ['   3', '  11', '\u2007171', '1782', '2300'].map((value) => textRect(g, runs(value), 0, 0, style)[2]);
    expect(widths).toEqual(widths.map(() => 73));
    drawText(g, runs('1782'), 0, 0, style);
    expect(drawn).toEqual([
      ['Day ', 0],
      ['1', 36],
      ['7', 43.5],
      ['8', 53],
      ['2', 63],
    ]);
  });

  it('draws a soft marker as a disc that fades from its center to its edge', () => {
    const stops: [number, number][] = [];
    const placed: number[][] = [];
    const g = {
      createRadialGradient: (...at: number[]) => {
        placed.push(at);
        return { addColorStop: (at: number, color: string) => stops.push([at, Number(/([\d.e-]+)\)$/.exec(color)![1])]) };
      },
      beginPath: () => undefined,
      fillRect: (...box: number[]) => placed.push(box),
    } as unknown as CanvasRenderingContext2D;
    drawMarker(g, 'soft', 50, 40, 20, '#ff7a3c', null, 0);
    expect(placed).toEqual([
      [50, 40, 0, 50, 40, 10],
      [40, 30, 20, 20],
    ]);
    expect(stops[0]).toEqual([0, 1]);
    expect(stops.at(-1)).toEqual([1, 0]);
    for (let i = 1; i < stops.length; i++) expect(stops[i]![1]).toBeLessThan(stops[i - 1]![1]);
  });
});
