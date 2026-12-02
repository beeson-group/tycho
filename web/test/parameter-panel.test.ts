import { describe, expect, it } from 'vitest';
import { SetCache } from '../src/evaluate/sets';
import { PALETTES } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import {
  axisScale,
  axisTicks,
  byShade,
  nearestHit,
  parameterTitle,
  plotBox,
  plotData,
  samePicture,
  steppedValue,
  traceMembers,
  zoomWindow,
  type PlotData,
} from '../src/runtime/parameters';
import { captionPanel, readoutPieces } from '../src/runtime/readouts';
import { isParameterPanel, type Readout, type Scene, type State } from '../src/scene';
import { validate } from '../src/validate';
import { loadCorpus } from './corpus';

describe('axisScale', () => {
  it('maps the values of a linear axis onto [0, 1], and back', () => {
    const s = axisScale(false, 2, 6);
    expect([2, 4, 6].map(s.to)).toEqual([0, 0.5, 1]);
    expect([0, 0.25, 1].map(s.from)).toEqual([2, 3, 6]);
  });
  it('maps the values of a logarithmic axis by their logarithm', () => {
    const s = axisScale(true, 1, 100);
    expect(s.to(10)).toBeCloseTo(0.5, 12);
    expect(s.from(0.5)).toBeCloseTo(10, 12);
  });
  it('puts a single value in the middle of an axis as wide as this value', () => {
    const s = axisScale(false, 3, 3);
    expect(s.to(3)).toBe(0.5);
    expect([s.from(0), s.from(1)]).toEqual([1.5, 4.5]);
    expect(axisScale(false, 0, 0).from(1)).toBe(0.5);
  });
  it('maps a single value by two maps that are inverses, so that the ticks beside the value are at places of their own', () => {
    const s = axisScale(false, 2 * Math.PI, 2 * Math.PI);
    for (const t of [0, 0.25, 0.5, 1]) expect(s.to(s.from(t))).toBeCloseTo(t, 12);
    const ticks = axisTicks(false, s.from(0), s.from(1), 5);
    const places = ticks.values.map(s.to);
    expect(places.length).toBeGreaterThan(2);
    for (let k = 1; k < places.length; k++) expect(places[k]! - places[k - 1]!).toBeGreaterThan(0.05);
    const log = axisScale(true, 1e-8, 1e-8);
    for (const t of [0, 0.5, 1]) expect(log.to(log.from(t))).toBeCloseTo(t, 12);
  });
});

describe('axisTicks', () => {
  it('steps a linear axis by 1, 2, or 5 times a power of ten', () => {
    const t = axisTicks(false, 0, 1, 10);
    expect(t.values.map(t.text)).toEqual(['0.0', '0.2', '0.4', '0.6', '0.8', '1.0']);
    const u = axisTicks(false, -1, 1, 8);
    expect(u.values.map(u.text)).toEqual(['−1.0', '−0.5', '0.0', '0.5', '1.0']);
  });
  it('writes two or more ticks on a short axis', () => {
    expect(axisTicks(false, 0.5, 6.6, 3).values).toEqual([2, 4, 6]);
    expect(axisTicks(false, 0.2, 0.9, 2).values.map((v) => Number(v.toFixed(1)))).toEqual([0.2, 0.4, 0.6, 0.8]);
  });
  it('writes the powers of ten on a logarithmic axis that shows two or more of them', () => {
    const t = axisTicks(true, 0.5, 2000, 5);
    expect(t.values).toEqual([1, 10, 100, 1000]);
    expect(t.values.map(t.text)).toEqual(['1', '10', '100', '1,000']);
  });
  it('writes the powers of ten below 0.0001 and from 1,000,000 with an exponent', () => {
    const t = axisTicks(true, 2e-14, 4.5e-8, 8);
    expect(t.values.map(t.text)).toEqual(['1e−13', '1e−12', '1e−11', '1e−10', '1e−9', '1e−8']);
    const u = axisTicks(true, 5e4, 2e6, 8);
    expect(u.values.map(u.text)).toEqual(['1e5', '1e6']);
  });
  it('writes fewer powers of ten on a logarithmic axis that is too short for all of them', () => {
    const t = axisTicks(true, 2e-14, 4.5e-8, 3);
    expect(t.values.map(t.text)).toEqual(['1e−12', '1e−10', '1e−8']);
    const u = axisTicks(true, 0.5, 2000, 2);
    expect(u.values).toEqual([1, 100]);
    expect(axisTicks(true, 5e-4, 2, 2).values.length).toBe(2);
  });
  it('writes the numbers of a linear axis below 0.0001 with an exponent', () => {
    const t = axisTicks(false, -2.1e-8, 4.5e-8, 4);
    expect(t.values.map(t.text)).toEqual(['−2e−8', '0', '2e−8', '4e−8']);
    const u = axisTicks(false, 0, 2.6e-9, 10);
    expect(u.values.map(u.text)).toEqual(['0', '5.0e−10', '1.0e−9', '1.5e−9', '2.0e−9', '2.5e−9']);
  });
  it('steps a logarithmic axis within one decade as a linear one', () => {
    expect(axisTicks(true, 2, 4, 4).values).toEqual([2, 3, 4]);
  });
  it('ends on an axis of a few units in the last place, with ticks at values of their own', () => {
    for (const log of [false, true]) {
      const [lo, hi] = [2 * Math.PI, 2 * Math.PI + 2 ** -50];
      const { values } = axisTicks(log, lo, hi, 5);
      expect(values.length).toBeGreaterThan(0);
      expect(values.length).toBeLessThan(60);
      expect(new Set(values).size).toBe(values.length);
      for (const v of values) expect(Math.abs(v - lo)).toBeLessThan(1e-12);
    }
  });
});

describe('zoomWindow', () => {
  const whole = { x: [0, 1] as [number, number], y: [0, 1] as [number, number] };
  it('zooms about a place, which keeps its value', () => {
    const w = zoomWindow(whole, 0.5, [0.25, 0.75]);
    expect(w.x).toEqual([0.125, 0.625]);
    expect(w.y).toEqual([0.375, 0.875]);
  });
  it('keeps an axis whose place is null', () => {
    const w = zoomWindow(whole, 0.5, [null, 0.5]);
    expect(w.x).toEqual([0, 1]);
    expect(w.y).toEqual([0.25, 0.75]);
  });
  it('stays inside the whole axes, and does not zoom deeper than one part in 2000', () => {
    expect(zoomWindow(whole, 4, [0.5, 0.5])).toEqual(whole);
    const deep = zoomWindow(whole, 1e-9, [0.5, 0.5]);
    expect(deep.x[1] - deep.x[0]).toBeCloseTo(1 / 2000, 12);
    const moved = zoomWindow({ x: [0, 0.5], y: [0, 0.5] }, 1, [0.5, 0.5], [2, -2]);
    expect(moved.x).toEqual([0, 0.5]);
    expect(moved.y).toEqual([0.5, 1]);
  });
});

describe('nearestHit', () => {
  const box = plotBox(400, 300, 30);
  it('leaves room for the header, the numbers of the ticks, and the titles of the axes, of which the vertical one is above the plot', () => {
    expect(box).toEqual({ left: 64, top: 58, right: 384, bottom: 260, bare: false });
  });
  it('leaves the numbers of the ticks and the titles out in a panel that is too small for them', () => {
    expect(plotBox(390, 119, 56)).toEqual({ left: 8, top: 64, right: 382, bottom: 111, bare: true });
    expect(plotBox(112, 300, 30)).toEqual({ left: 8, top: 38, right: 104, bottom: 292, bare: true });
    expect(plotBox(160, 138, 30).bare).toBe(false);
  });
  it('plots behind the header in a panel whose room below the header is under 24 pixels, as the drawing of a camera is', () => {
    expect(plotBox(375, 76, 30)).toEqual({ left: 8, top: 38, right: 367, bottom: 68, bare: true });
    expect(plotBox(375, 76, 53)).toEqual({ left: 8, top: 8, right: 367, bottom: 68, bare: true });
    expect(plotBox(667, 36, 30)).toEqual({ left: 8, top: 8, right: 659, bottom: 28, bare: true });
  });
  it('gives the member nearest to a place, when one is within reach', () => {
    const px = Float32Array.of(100, 200, 300);
    const py = Float32Array.of(100, 100, 100);
    expect(nearestHit(px, py, 210, 110, box)).toBe(1);
    expect(nearestHit(px, py, 140, 100, box)).toBe(0);
    expect(nearestHit(px, py, 200, 200, box)).toBe(-1);
  });
  it('leaves out a member outside the plot', () => {
    expect(nearestHit(Float32Array.of(60, 100), Float32Array.of(100, 100), 70, 100, box)).toBe(1);
    expect(nearestHit(Float32Array.of(60), Float32Array.of(100), 70, 100, box)).toBe(-1);
  });
});

describe('traceMembers', () => {
  const box = plotBox(400, 300, 30);
  // a context that records the calls of a trace, each as its name and its arguments, with the style that was set before it
  const recorder = () => {
    const calls: string[] = [];
    const g = {
      strokeStyle: '',
      fillStyle: '',
      beginPath: () => {},
      moveTo: (x: number, y: number) => calls.push(`M ${x} ${y}`),
      lineTo: (x: number, y: number) => calls.push(`L ${x} ${y}`),
      stroke: () => calls.push(`stroke ${g.strokeStyle}`),
      fillRect: (x: number, y: number) => calls.push(`R ${x + 1.5} ${y + 1.5} ${g.fillStyle}`),
    };
    return { g, calls };
  };
  it('draws the line through the members and a point at each, by color', () => {
    const { g, calls } = recorder();
    const [px, py] = [Float32Array.of(100, 110, 120, 130), Float32Array.of(100, 100, 100, 100)];
    traceMembers(g, px, py, Uint8Array.of(0, 0, 1, 1), Uint32Array.of(0, 1, 2, 3), ['a', 'b'], true, box);
    expect(calls.join('; ')).toBe(
      'stroke ; M 100 100; L 110 100; L 120 100; stroke a; M 120 100; L 130 100; stroke b; R 100 100 a; R 110 100 a; R 120 100 b; R 130 100 b',
    );
  });
  it('leaves out a segment that the points at its ends cover, a segment outside the plot, and a point outside the plot', () => {
    const { g, calls } = recorder();
    const n = 1002;
    const px = Float32Array.from({ length: n }, (_, i) => 100 + i / 10);
    const py = new Float32Array(n).fill(100);
    [px[n - 2], px[n - 1]] = [1000, 1010];
    const order = Uint32Array.from({ length: n }, (_, i) => i);
    traceMembers(g, px, py, new Uint8Array(n), order, ['a'], true, box);
    const [lines, points] = [calls.filter((c) => c.startsWith('M') || c.startsWith('L')), calls.filter((c) => c.startsWith('R'))];
    // the segment that leaves the plot is drawn, and the clip of the plot cuts it
    expect(lines).toEqual([`M ${px[n - 3]} 100`, 'L 1000 100']);
    expect(points).toHaveLength(n - 2);
  });
});

describe('plotData', () => {
  const c = loadCorpus('parameter-panel');
  const scene: Scene = structuredClone(c.scene);
  const sets = scene.trajectory_sets;
  sets['fam-a']!.parameters!.period = { ...sets['fam-a']!.parameters!.period!, label: 'Period, T', unit: 'TU' };
  sets['fam-a']!.parameters!.ecc = { ...sets['fam-a']!.parameters!.ecc!, label: 'Eccentricity, e' };
  const cache = new SetCache(scene, c.data);
  const data = (pid: string, state: State = scene.initial): PlotData => {
    const panel = state.panels[pid]!;
    const declared = scene.panels[panel.panel]!;
    if (!isParameterPanel(declared)) throw new Error(`${pid} is not a parameter panel`);
    return plotData({ scene, state, panel }, declared, cache, PALETTES.dark);
  };

  it('titles each axis with the label of its parameter and the unit in brackets', () => {
    const d = data('chart');
    expect([d.x.title, d.y.title]).toEqual(['Period, T [TU]', 'Eccentricity, e']);
    expect(parameterTitle(scene, 'energy')).toBe('energy');
    expect(parameterTitle(scene, '@index')).toBe('Index');
  });
  it('spans each axis over the members of every layer', () => {
    const d = data('chart');
    expect([d.x.log, d.x.lo, d.x.hi]).toEqual([true, 1, 8]);
    expect([d.y.log, d.y.lo, d.y.hi]).toEqual([false, 0.125, 0.5]);
  });
  it('gives the members, the current member, and the values that a pick writes for each layer', () => {
    const d = data('chart');
    expect(d.layers.map((l) => [l.input, l.line, l.sets.map((s) => s.id)])).toEqual([
      ['e', true, ['fam-a']],
      [null, false, ['fam-b']],
    ]);
    const a = d.layers[0]!.sets[0]!;
    expect([Array.from(a.x), Array.from(a.y), a.current]).toEqual([[1, 2, 4, 8], [0.125, 0.25, 0.375, 0.5], 1]);
    expect(Array.from(a.values!)).toEqual([0.125, 0.25, 0.375, 0.5]);
    expect(d.layers[1]!.sets[0]!.values).toBeNull();
  });
  it('colors a layer by its colormap over a parameter, by its fixed color, or in the foreground', () => {
    const d = data('chart');
    const a = d.layers[0]!.sets[0]!;
    expect(d.layers[0]!.colors.length).toBeGreaterThan(8);
    expect(Array.from(a.shade!)).toEqual([0, 21, 42, 63]);
    expect([d.layers[1]!.colors, d.layers[1]!.sets[0]!.shade]).toEqual([['#aa3300'], null]);
    const state: State = { ...scene.initial, panels: { ...scene.initial.panels, chart: { panel: 'axes' } } };
    expect(data('chart', state).layers[0]!.colors).toEqual([PALETTES.dark.foreground]);
  });
  it('gives the value of the input of a layer, which a second pointer writes back', () => {
    expect(data('chart').layers.map((l) => l.value)).toEqual([0.3125, null]);
    const state: State = { ...scene.initial, inputs: { e: 0.5 }, panels: { ...scene.initial.panels, chart: { panel: 'axes' } } };
    expect(data('chart', state).layers.map((l) => l.value)).toEqual([0.5, null, 1]);
  });
  it('orders the members of a set by their shades, so that the members of one color are painted together', () => {
    const d = data('chart');
    expect(Array.from(d.layers[0]!.sets[0]!.order!)).toEqual([0, 1, 2, 3]);
    expect(d.layers[1]!.sets[0]!.order).toBeNull();
    expect(Array.from(byShade(Uint8Array.of(63, 0, 63, 7, 0, 7, 63)))).toEqual([1, 4, 3, 5, 0, 2, 6]);
  });
  it('reuses the shades, the order, and the colors of a set while its values and its colormap stay, so that a pick costs little', () => {
    const [a, b] = [data('chart'), data('chart', { ...scene.initial, inputs: { e: 0.5 } })];
    const [u, v] = [a.layers[0]!.sets[0]!, b.layers[0]!.sets[0]!];
    expect([v.shade, v.order, b.layers[0]!.colors]).toEqual([u.shade, u.order, a.layers[0]!.colors]);
    expect(v.shade).toBe(u.shade);
    expect(v.order).toBe(u.order);
    expect(b.layers[0]!.colors).toBe(a.layers[0]!.colors);
  });
  it('has the same picture for another current member, and another one for other members or other colors', () => {
    const d = data('chart');
    expect(samePicture(d, data('chart'))).toBe(true);
    expect(samePicture(d, data('chart', { ...scene.initial, inputs: { e: 0.5 } }))).toBe(true);
    expect(samePicture(d, data('chart', { ...scene.initial, inputs: { family: 'b' } }))).toBe(false);
    expect(samePicture(d, null)).toBe(false);
    const panel = scene.initial.panels.chart!;
    const light = plotData({ scene, state: scene.initial, panel: { ...panel, panel: 'axes' } }, scene.panels.axes as never, cache, PALETTES.light);
    const dark = plotData({ scene, state: scene.initial, panel: { ...panel, panel: 'axes' } }, scene.panels.axes as never, cache, PALETTES.dark);
    expect(samePicture(dark, light)).toBe(false);
  });
  it('writes the index of a member into an input over @index', () => {
    const state: State = { ...scene.initial, panels: { ...scene.initial.panels, chart: { panel: 'axes' } } };
    const k = data('chart', state).layers[2]!;
    expect([k.input, Array.from(k.sets[0]!.values!), k.sets[0]!.current]).toEqual(['k', [0, 1, 2, 3], 1]);
  });
});

describe('steppedValue', () => {
  it('gives the value of the member beside the current one of the first layer with an input, and stops at the ends', () => {
    const c = loadCorpus('parameter-panel');
    const panel = c.scene.initial.panels.chart!;
    const declared = c.scene.panels.chart!;
    if (!isParameterPanel(declared)) throw new Error('chart is not a parameter panel');
    const d = plotData({ scene: c.scene, state: c.scene.initial, panel }, declared, new SetCache(c.scene, c.data), PALETTES.dark);
    expect(steppedValue(d, 1)).toEqual({ input: 'e', value: 0.375 });
    expect(steppedValue(d, -1)).toEqual({ input: 'e', value: 0.125 });
    expect(steppedValue(d, -5)).toEqual({ input: 'e', value: 0.125 });
    expect(steppedValue({ ...d, layers: [d.layers[1]!] }, 1)).toBeNull();
  });
  it('steps over a member whose value an earlier member has, which the input cannot show', () => {
    const c = loadCorpus('parameter-panel');
    const declared = c.scene.panels.chart!;
    if (!isParameterPanel(declared)) throw new Error('chart is not a parameter panel');
    const d = plotData(
      { scene: c.scene, state: c.scene.initial, panel: c.scene.initial.panels.chart! },
      declared,
      new SetCache(c.scene, c.data),
      PALETTES.dark,
    );
    const over = (values: number[], current: number): PlotData => {
      const layer = d.layers[0]!;
      return { ...d, layers: [{ ...layer, sets: [{ ...layer.sets[0]!, values: Float64Array.from(values), current }] }] };
    };
    expect(steppedValue(over([1, 1, 2, 2, 3], 0), 1)?.value).toBe(2);
    expect(steppedValue(over([1, 1, 2, 2, 3], 2), 1)?.value).toBe(3);
    expect(steppedValue(over([1, 1, 2, 2, 3], 4), -1)?.value).toBe(2);
    expect(steppedValue(over([1, 1, 2, 2, 3], 2), -1)?.value).toBe(1);
    // the last two members repeat the values of the first two, hence the third member is the last that the input shows
    expect(steppedValue(over([1, 2, 3, 2, 1], 2), 1)?.value).toBe(3);
    expect(steppedValue(over([1, 2, 3, 2, 1], 2), -1)?.value).toBe(2);
    expect(steppedValue(over([6, 6, 6], 0), 1)?.value).toBe(6);
  });
});

describe('validate', () => {
  it('reports the color of a parameter layer under rule parameter-panel', () => {
    const c = loadCorpus('parameter-panel');
    const message = (color: unknown): string => {
      const scene = structuredClone(c.scene) as unknown as { panels: { chart: { layers: { color?: unknown }[] } } };
      scene.panels.chart.layers[0]!.color = color;
      try {
        validate(scene as unknown as Scene, c.data, c.scene.initial);
      } catch (e) {
        return (e as Error).message;
      }
      return 'no error';
    };
    expect(message({ parameter: 'ecc', colormap: 'viridis' })).toBe('no error');
    expect(message({ parameter: 'gone', colormap: 'viridis' })).toMatch(/^\[parameter-panel\] .* lacks parameter gone for a layer's color$/);
    expect(message({ channel: 't', colormap: 'viridis' })).toMatch(/^\[parameter-panel\] .* not a #rrggbb color or a colormap over a parameter$/);
    expect(message({ channel: 't', thresholds: [0], colors: ['#000000', '#ffffff'] })).toMatch(/^\[parameter-panel\] /);
    expect(message('red')).toMatch(/^\[parameter-panel\] /);
  });
});

describe('the caption', () => {
  const c = loadCorpus('parameter-panel');
  const alone: State = { ...c.scene.initial, panels: { chart: { panel: 'chart' }, axes: { panel: 'axes' } }, layout: c.scene.initial.layout };
  alone.layout = { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'chart' }, b: { kind: 'panel', id: 'axes' } };
  it('is read through the first shown panel that is not a parameter panel, and through the first shown panel when every one is', () => {
    const both: State = {
      ...c.scene.initial,
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'chart' }, b: { kind: 'panel', id: 'orbits' } },
    };
    expect(captionPanel(c.scene, both)).toBe('orbits');
    expect(captionPanel(c.scene, alone)).toBe('chart');
  });
  it('keeps its strings, its inputs, and its clock parts in a parameter panel, where a part over the reference trajectory does not have a value', () => {
    const parts: Readout['parts'] = ['e = ', { parameter: 'ecc', digits: 4 }, ', input ', { input: 'e' }, ', frame ', { clock: 'frame_index' }];
    const ctx = { scene: c.scene, geometry: new GeometryCache(c.scene, c.data), state: alone, panel: 'chart', frameIndex: 2 };
    expect(readoutPieces(ctx, parts)).toEqual(['e = ', '—', ', input ', '0.3125', ', frame ', '2']);
  });
});
