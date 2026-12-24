import { describe, expect, it } from 'vitest';
import { SetCache } from '../src/evaluate/sets';
import { PALETTES } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import {
  axisScale,
  axisTicks,
  byShade,
  clippedCurve,
  dotSize,
  nearestHit,
  parameterTitle,
  plotBox,
  plotData,
  samePicture,
  stampMembers,
  steppedValue,
  traceMembers,
  zoomWindow,
  type PlotData,
  traceReachable,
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
  it('writes large numbers without a comma, as the axes of the other panels', () => {
    const t = axisTicks(false, -400000, 400000, 4);
    expect(t.values.map(t.text)).toEqual(['−400000', '−200000', '0', '200000', '400000']);
  });
  it('writes two or more ticks on a short axis', () => {
    expect(axisTicks(false, 0.5, 6.6, 3).values).toEqual([2, 4, 6]);
    expect(axisTicks(false, 0.2, 0.9, 2).values.map((v) => Number(v.toFixed(1)))).toEqual([0.2, 0.4, 0.6, 0.8]);
  });
  it('writes the powers of ten on a logarithmic axis that shows two or more of them', () => {
    const t = axisTicks(true, 0.5, 2000, 5);
    expect(t.values).toEqual([1, 10, 100, 1000]);
    expect(t.values.map(t.text)).toEqual(['1', '10', '100', '1000']);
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
  it('leaves the numbers of the ticks and the titles out in a panel that is too small for them', () => {
    expect(plotBox(390, 119, 56)).toEqual({ left: 8, top: 64, right: 382, bottom: 111, bare: true });
    expect(plotBox(112, 300, 30)).toEqual({ left: 8, top: 38, right: 104, bottom: 292, bare: true });
    expect(plotBox(176, 122, 30).bare).toBe(false);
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
  it('displays the line through the members and a point at each, by color', () => {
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
    expect(lines).toEqual([`M ${px[n - 3]} 100`, 'L 1000 100']);
    expect(points).toHaveLength(n - 2);
  });
});

describe('dotSize', () => {
  const at = (zoom: number) => dotSize({ x: [0.5, 0.5 + 1 / zoom], y: [0, 1 / zoom] });
  it('grows from 1 px in the whole plot to 3 px in a view zoomed in 4 times, and no further', () => {
    expect([1, 2, 4, 100].map(at)).toEqual([1, expect.closeTo(Math.sqrt(3), 9), expect.closeTo(3, 9), 3]);
  });
});

describe('stampMembers', () => {
  const picture = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) });
  const shown = ({ width, height, data }: ReturnType<typeof picture>) =>
    Array.from({ length: height }, (_, row) =>
      Array.from({ length: width }, (_, col) => {
        const [r, g, b, a] = data.subarray(4 * (row * width + col));
        return a === 0 ? '.' : r === 255 ? 'r' : g === 255 ? 'g' : b === 255 ? 'b' : '?';
      }).join(''),
    );
  it('writes a square of 3 px for each point in the order of the colors, and cuts it at the edges of the plot', () => {
    const p = picture(8, 5);
    const [px, py] = [Float32Array.of(12.5, 13.5, 10, 40, NaN), Float32Array.of(21.5, 22.5, 25, 21, 21)];
    stampMembers(p, px, py, Uint8Array.of(1, 0, 2, 0, 0), Uint32Array.of(1, 0, 2, 3, 4), ['#ff0000', '#00ff00', '#0000ff'], [10, 20], 1);
    expect(shown(p)).toEqual(['.ggg....', '.gggr...', '.gggr...', '..rrr...', 'bb......']);
  });
  it('writes squares of 5 device pixels at the ratio 1.5', () => {
    const p = picture(12, 12);
    stampMembers(p, [3], [3], null, null, ['#ff0000'], [0, 0], 1.5);
    expect(shown(p).filter((row) => row.includes('r'))).toEqual(Array(5).fill('..rrrrr.....'));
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

describe('clippedCurve', () => {
  it('cuts a segment at the edges of the plot, so that its slope stays', () => {
    expect(clippedCurve([0, 10], [50, -50], 0, 100)).toEqual([
      [0, 50],
      [5, 0],
      [10, 0],
    ]);
    expect(clippedCurve([0, 10], [-100, 200], 0, 100)).toEqual([
      [0, 0],
      [expect.closeTo(10 / 3), 0],
      [expect.closeTo(20 / 3), 100],
      [10, 100],
    ]);
  });
  it('is at the edge of the plot along a segment with an infinite end', () => {
    expect(clippedCurve([0, 10, 20], [50, -Infinity, 60], 0, 100)).toEqual([
      [0, 50],
      [0, 0],
      [10, 0],
      [10, 0],
      [10, 0],
      [20, 0],
      [20, 60],
    ]);
  });
});

describe('traceReachable', () => {
  const box = { left: 0, top: 0, right: 100, bottom: 100, bare: false };
  const outline = (x: number[], lower: number[], upper: number[], scale = 1) => {
    const parts: [number, number][][] = [];
    const g = {
      moveTo: (a: number, b: number) => void parts.push([[a, b]]),
      lineTo: (a: number, b: number) => void parts[parts.length - 1]!.push([a, b]),
      closePath: () => {},
    };
    const region = { x: Float64Array.from(x), lower: Float64Array.from(lower), upper: Float64Array.from(upper) };
    traceReachable(
      g,
      region,
      (v) => v * scale,
      (v) => 100 - v,
      box,
    );
    return parts;
  };
  it('goes along the upper curve and back along the lower one', () => {
    expect(outline([10, 50], [20, 30], [60, 70])).toEqual([
      [
        [10, 40],
        [50, 30],
        [50, 70],
        [10, 80],
      ],
    ]);
  });
  it('is interrupted where one of the two curves is NaN', () => {
    const parts = outline([10, 20, 30, 40, 50, 60], [1, 1, NaN, 1, 1, 1], [9, 9, 9, 9, 9, NaN]);
    expect(parts.map((p) => [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[0]))])).toEqual([
      [10, 20],
      [40, 50],
    ]);
  });
  it('leaves out the values of x that are far outside a zoomed plot', () => {
    const n = 1001;
    const x = Array.from({ length: n }, (_, k) => k / 10);
    const [part] = outline(
      x,
      x.map(() => 10),
      x.map(() => 90),
      50,
    );
    expect(part!.length).toBeLessThan(60);
    expect(Math.max(...part!.map((q) => q[0]))).toBeGreaterThanOrEqual(100);
  });
  it('does not give a part when every value is NaN', () => {
    expect(outline([10, 20], [NaN, NaN], [NaN, NaN])).toEqual([]);
  });
});

describe('plotData of a panel with a range, a forbidden region, a ring, and a colorbar', () => {
  const section = (patch: object = {}) => {
    const c = loadCorpus('parameter-panel');
    const panel = { panel: 'section' };
    const state: State = { ...c.scene.initial, panels: { section: panel }, layout: { kind: 'panel', id: 'section' } };
    const declared = { ...c.scene.panels.section!, ...patch };
    if (!isParameterPanel(declared as never)) throw new Error('section is not a parameter panel');
    return plotData({ scene: c.scene, state, panel }, declared as never, new SetCache(c.scene, c.data), PALETTES.dark);
  };
  it('spans the axes over the range of the scene without a margin, and over the members with one', () => {
    const [d, free] = [section(), section({ range: { x: [0.5, 9] } })];
    expect([d.x.lo, d.x.hi, d.x.margin, d.y.lo, d.y.hi, d.y.margin]).toEqual([0.5, 9, 0, 0, 1, 0]);
    expect([free.x.margin, free.y.lo, free.y.hi, free.y.margin]).toEqual([0, 0.125, 0.5, 0.04]);
  });
  it('gives the curves of the forbidden region, and another picture for other curves', () => {
    const d = section();
    expect(Array.from(d.forbidden!.upper)).toEqual([1, 0.75, 0.5, 0.5]);
    expect(samePicture(d, section())).toBe(true);
    expect(samePicture(d, section({ forbidden_region: undefined }))).toBe(false);
    expect(samePicture(d, { ...d, forbidden: { ...d.forbidden!, upper: Float64Array.of(1, 1, 1, 1) } })).toBe(false);
  });
  it('gives one colorbar, for the layer that asks for it', () => {
    const d = section();
    expect(d.colorbars.map((b) => [b.label, b.lo, b.hi, b.marker])).toEqual([['energy', -1.5, 1.5, null]]);
    expect(d.layers.map((l) => [l.marker, l.sets[0]!.shade === null])).toEqual([
      ['square', true],
      ['dot', false],
      ['ring', true],
    ]);
  });
  it('does not give a colorbar for a layer that does not ask for one', () => {
    const c = loadCorpus('parameter-panel');
    const panel = c.scene.initial.panels.chart!;
    const d = plotData({ scene: c.scene, state: c.scene.initial, panel }, c.scene.panels.chart as never, new SetCache(c.scene, c.data), PALETTES.dark);
    expect(d.colorbars).toEqual([]);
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
    expect(readoutPieces(ctx, parts)).toEqual(['e = ', '', ', input ', '0.312500', ', frame ', '2']);
  });
});
