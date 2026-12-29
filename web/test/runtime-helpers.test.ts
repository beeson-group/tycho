import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { SetCache, type SetData } from '../src/evaluate/sets';
import { colormap, colormapCss, isColormap } from '../src/runtime/colormaps';
import { coloring, colormapPosition, colorScaleTitle, DEFAULT_THEME, gradientStops, hexRgb, mixHex, PALETTES } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import {
  formatNumber,
  REVOLUTION_SECONDS,
  loopPosition,
  loopSeconds,
  nearestStop,
  parameterValues,
  positionIndex,
  positionProgress,
  readoutText,
  readsArrays,
  sliderStops,
} from '../src/runtime/readouts';
import { withInput } from '../src/runtime/state';
import { tile, withRatio } from '../src/runtime/tiles';
import type { ColormapName, ColorSpec, Layout, Readout, Scene } from '../src/scene';
import { validate } from '../src/validate';
import { baseScene, MemoryStore, state } from './helpers';
import { loadCorpus } from './corpus';

describe('formatNumber', () => {
  it('gives digits as significant digits, keeping trailing zeros', () => {
    expect(formatNumber(0.123456, 3)).toBe('0.123');
    expect(formatNumber(0.2, 3)).toBe('0.200');
    expect(formatNumber(12.5, 2)).toBe('13');
    expect(formatNumber(1234.5, 2)).toBe('1.2e3');
    expect(formatNumber(-0.000012345, 2)).toBe('−0.000012');
    expect(formatNumber(-1.2345e-7, 2)).toBe('−1.2e−7');
    expect(formatNumber(-0.5, 2)).toBe('−0.50');
  });
  it('without digits, gives an integer as it is and any other number to six significant digits', () => {
    expect(formatNumber(42)).toBe('42');
    expect(formatNumber(-0)).toBe('0');
    expect(formatNumber(1 / 3)).toBe('0.333333');
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatNumber(2.5e-9)).toBe('2.5e−9');
    expect(formatNumber(Infinity)).toBe('∞');
  });
});

describe('the widths of readouts', () => {
  const scene = { trajectory_sets: { a: {} }, inputs: { k: { kind: 'number' }, e: { kind: 'parameter', parameter: 'e' } } } as unknown as Scene;
  const over = (values: Float64Array) => ({ get: () => ({ hasParameter: () => true, parameter: () => values }) }) as unknown as SetCache;
  it('reads every value of a short parameter array', () => {
    expect([...parameterValues(scene, over(Float64Array.of(3, -1, 2)), 'e')]).toEqual([3, -1, 2]);
  });
  it('reads a bounded number of values of a long parameter array, among them its least and greatest', () => {
    const values = Float64Array.from({ length: 100000 }, (_, i) => Math.sin(i) * i);
    const read = [...parameterValues(scene, over(values), 'e')];
    expect(read.length).toBeLessThanOrEqual(4098);
    expect(Math.min(...read)).toBe(Math.min(...values));
    expect(Math.max(...read)).toBe(Math.max(...values));
  });
  it('tells the parts read from the arrays, whose widths are read again when the arrays change', () => {
    expect([{ parameter: 'e' }, { attr: 'mu' }, { input: 'e' }].map((p) => readsArrays(scene, p))).toEqual([true, true, true]);
    expect(['text', { input: 'k' }, { clock: 'frame_index' }].map((p) => readsArrays(scene, p as never))).toEqual([false, false, false]);
  });
});

describe('slider stops (section 2.9)', () => {
  const scene = (): Scene => {
    const s = baseScene({
      inputs: {
        c: { kind: 'parameter', parameter: 'C', default: 2.9 },
        fam: { kind: 'choice', values: ['x', 'y', 'none'], default: 'x' },
      },
      controls: [{ kind: 'slider', input: 'c', label: 'C', domain: { tags: { kind: '3d' } } }],
    });
    s.trajectory_sets.s = { ...s.trajectory_sets.s!, trajectories: 2, tags: { kind: '3d', fam: 'x' }, parameters: { C: { array: 'c1' } } };
    s.trajectory_sets.u = { frame: 'a', trajectories: 2, offsets: 'off', positions: 'pos', tags: { kind: '3d', fam: 'y' }, parameters: { C: { array: 'c2' } } };
    return s;
  };
  const data = () =>
    new MemoryStore()
      .add('off', [0, 2, 4], 'uint32')
      .add('pos', [
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
      ])
      .add('time', [0, 1, 0, 1])
      .add('c1', [3, 1])
      .add('c2', [2, 3]);
  it('are the distinct parameter values of the matched trajectory sets, in increasing order', () => {
    const s = scene();
    const scope = { scene: s, state: s.initial, panel: s.initial.panels.p1! };
    const control = s.controls![0] as Extract<NonNullable<Scene['controls']>[number], { kind: 'slider' }>;
    expect(sliderStops(scope, new SetCache(s, data()), control)).toEqual([1, 2, 3]);
    control.domain = { tags: { fam: { input: 'fam' } } };
    expect(sliderStops(scope, new SetCache(s, data()), control)).toEqual([1, 3]);
    const none = { ...scope, state: withInput(s, s.initial, 'fam', 'none') };
    expect(sliderStops(none, new SetCache(s, data()), control)).toEqual([]);
  });
  it('are kept while the values of the matched trajectory sets stay, so that a move of the slider does not sort them again', () => {
    const s = scene();
    const scope = { scene: s, state: s.initial, panel: s.initial.panels.p1! };
    const control = s.controls![0] as Extract<NonNullable<Scene['controls']>[number], { kind: 'slider' }>;
    const sets = new SetCache(s, data());
    const stops = sliderStops(scope, sets, control);
    expect(sliderStops(scope, sets, control)).toBe(stops);
    expect(sliderStops(scope, new SetCache(s, data()), control)).not.toBe(stops);
  });
  it('stop at every member number of the matched trajectory sets for a parameter input on @index', () => {
    const s = scene();
    s.inputs!.k = { kind: 'parameter', parameter: '@index', default: 0 };
    const scope = { scene: s, state: s.initial, panel: s.initial.panels.p1! };
    const control = { kind: 'slider', input: 'k', label: 'member', domain: { tags: { kind: '3d' } } } as const;
    expect(sliderStops(scope, new SetCache(s, data()), control)).toEqual([0, 1]);
  });
  it('nearestStop picks the nearest stop, the lowest index winning a tie', () => {
    expect(nearestStop([1, 2, 3], 2.9)).toBe(2);
    expect(nearestStop([1, 2, 3], 1.5)).toBe(0);
    expect(nearestStop([], 1)).toBe(-1);
  });
});

describe('wall time to loop position', () => {
  const at = (start: number, ms: number, speed = 1, seconds = 8) => loopPosition(start, ms, 1000, 64, speed, seconds);
  it('runs a revolution in 8 s at speed 1, and a loop of n revolutions in 8 n s', () => {
    expect(REVOLUTION_SECONDS).toBe(8);
    expect(loopSeconds({ mode: 'fraction', channels: ['@index'], frame_count: 64 })).toBe(8);
    expect(loopSeconds({ mode: 'fraction', channels: ['@index'], frame_count: 4320, revolutions: 9 })).toBe(72);
    expect(at(0, 1000)).toBe(8);
    expect(at(0, 1000, 0.5)).toBe(4);
    expect(at(0, 1000, 1, 72)).toBeCloseTo(64 / 72, 15);
    expect(at(3, -50)).toBe(3);
  });
  it('runs a loop in the seconds of the clock when it gives them, whatever its revolutions', () => {
    expect(loopSeconds({ mode: 'epoch', channels: ['time'], frame_count: 960, range: [-8, 11], seconds: 24 })).toBe(24);
    expect(loopSeconds({ mode: 'fraction', channels: ['@index'], frame_count: 4320, revolutions: 9, seconds: 30 })).toBe(30);
  });
  it('lies between two frame indices, the index its integer part and the progress its exact place', () => {
    const x = at(0, 1062.5, 0.25);
    expect(x).toBe(2.125);
    expect([positionIndex(x, 64), positionProgress(x, 64)]).toEqual([2, 2.125 / 64]);
    expect([positionIndex(at(5, 8000), 64), positionProgress(at(5, 8000), 64)]).toEqual([5, 5 / 64]);
  });
  it('wraps past the end of the loop and below its start, as stepping back from frame 0 does', () => {
    expect([positionIndex(at(60, 1000), 64), positionProgress(at(60, 1000), 64)]).toEqual([4, 4 / 64]);
    expect([positionIndex(-1, 64), positionProgress(-1, 64)]).toEqual([63, 63 / 64]);
    expect([positionIndex(-0.5, 64), positionProgress(-0.5, 64)]).toEqual([63, 63.5 / 64]);
    expect([positionIndex(-129.25, 64), positionProgress(-129.25, 64)]).toEqual([62, 62.75 / 64]);
    expect(positionProgress(-1e-17, 64)).toBe(0);
  });
});

describe('tiles', () => {
  const layout: Layout = {
    kind: 'split',
    dir: 'row',
    ratio: 0.25,
    a: { kind: 'panel', id: 'p1' },
    b: { kind: 'split', dir: 'col', ratio: 0.5, a: { kind: 'panel', id: 'p2' }, b: { kind: 'panel', id: 'p3' } },
  };
  it('splits the stage by the ratios, less the gutters, in whole pixels', () => {
    const t = tile(layout, { x: 0, y: 0, w: 406, h: 206 }, 6);
    expect(t.panels.get('p1')).toEqual({ x: 0, y: 0, w: 100, h: 206 });
    expect(t.panels.get('p2')).toEqual({ x: 106, y: 0, w: 300, h: 100 });
    expect(t.panels.get('p3')).toEqual({ x: 106, y: 106, w: 300, h: 100 });
    expect(t.gutters.map((g) => [g.path, g.rect])).toEqual([
      ['', { x: 100, y: 0, w: 6, h: 206 }],
      ['b', { x: 106, y: 100, w: 300, h: 6 }],
    ]);
  });
  it('sets a ratio by path', () => {
    const next = withRatio(layout, 'b', 0.8);
    expect(next.kind === 'split' && next.b.kind === 'split' && next.b.ratio).toBe(0.8);
    expect(next.kind === 'split' && next.a).toBe((layout as Extract<Layout, { kind: 'split' }>).a);
  });
});

describe('colors', () => {
  it('parses and mixes hex colors', () => {
    expect(hexRgb('#ff8000')).toEqual([1, 128 / 255, 0]);
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
  it('places a value on a colormap through its range and clip', () => {
    expect(colormapPosition(5, [0, 10])).toBe(0.5);
    expect(colormapPosition(-5, [0, 10])).toBe(0);
    expect(colormapPosition(5, [0, 10], [0.5, 1])).toBe(0.75);
    expect(colormapPosition(3, [3, 3])).toBe(0.5);
  });
});

describe('the colormaps of the runtime', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const ENDS = {
    turbo: ['#30123b', '#36aaf9', '#72fe5e', '#7a0403'],
    acton: ['#260d40', '#5d5884', '#d586aa', '#f0eafa'],
    batlow: ['#011959', '#26635f', '#d29343', '#faccfa'],
  } as const;
  const AT = { turbo: [0, 2 / 9, 4 / 9, 1], acton: [0, 4 / 15, 10 / 15, 1], batlow: [0, 4 / 15, 10 / 15, 1] };
  const css = (hex: string): string => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')})`;

  for (const name of ['turbo', 'acton', 'batlow'] as const) {
    it(`contain ${name}`, () => {
      expect(isColormap(name)).toBe(true);
      expect(AT[name].map((t) => colormapCss(name, t))).toEqual(ENDS[name].map(css));
    });
  }

  it('are the names of the schema, and each name is accepted in a scene', () => {
    const schema = JSON.parse(readFileSync(join(root, 'spec/scene.schema.json'), 'utf8')) as { $defs: { colormapName: { enum: string[] } } };
    const names = schema.$defs.colormapName.enum;
    expect(names).toEqual(expect.arrayContaining(['turbo', 'acton', 'batlow']));
    expect(names.filter((name) => !isColormap(name))).toEqual([]);
    const corpus = readFileSync(join(root, 'spec/conformance/legend-toggles/scene.tys'), 'utf8');
    for (const name of names) {
      const scene = JSON.parse(corpus) as Scene;
      (scene.overlays![0] as { entries: object[] }).entries.push({ label: name, colormap: name });
      expect(() => validate(scene), name).not.toThrow();
    }
  });

  describe('on the background of a theme', () => {
    const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const luminance = (rgb: number[]) => 0.2126 * linear(rgb[0]!) + 0.7152 * linear(rgb[1]!) + 0.0722 * linear(rgb[2]!);
    const contrast = (a: number[], b: number[]) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    const hue = (rgb: number[]) => {
      const [r, g, b] = rgb.map(linear) as [number, number, number];
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      return Math.atan2(0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s);
    };
    const at = Array.from({ length: 101 }, (_, k) => k / 100);
    const { dark, light } = PALETTES;

    it.each<[string, number, ColormapName[]]>([
      [light.background, 2, ['viridis', 'plasma', 'magma', 'cividis', 'blues', 'reds', 'turbo']],
      [dark.background, 4, ['plasma', 'magma']],
    ])('can be read on %s, with a contrast of at least %d', (background, least, names) => {
      for (const name of names)
        expect(Math.min(...at.map((t) => contrast(colormap(name, t, undefined, background), hexRgb(background)))), name).toBeGreaterThan(least - 0.02);
    });

    it('make only the colors darker that cannot be read, with their hue kept', () => {
      const pale = colormap('turbo', 0.6, undefined, light.background);
      const given = colormap('turbo', 0.6);
      expect(luminance(pale)).toBeLessThan(luminance(given));
      expect(hue(pale)).toBeCloseTo(hue(given), 1);
      colormap('turbo', 0.1, undefined, light.background).forEach((c, i) => expect(c).toBeCloseTo(colormap('turbo', 0.1)[i]!, 12));
    });

    it('keep acton, batlow, and a list of colors as they are', () => {
      for (const id of ['acton', 'batlow', ['#ffffff', '#fffff0']] as const)
        expect(at.map((t) => colormapCss(id, t, light.background))).toEqual(at.map((t) => colormapCss(id, t, dark.background)));
    });
  });

  it.each<ColorSpec>([
    { channel: 'e', colormap: 'plasma' },
    { parameter: 'e', colormap: 'plasma' },
  ])('are looked up as often for a thousand trajectories as for one by %o', (spec) => {
    const lookups = (count: number): number => {
      const values = Float32Array.from({ length: count }, (_, i) => i / count);
      const one = { samples: count, trajectories: count, channel: () => values, parameter: () => values, start: (t: number) => t, count: () => 1 };
      const get = vi.spyOn(Map.prototype, 'get');
      coloring(spec, one as unknown as SetData, DEFAULT_THEME);
      const calls = get.mock.calls.length;
      get.mockRestore();
      return calls;
    };
    lookups(1);
    expect(lookups(1000)).toBe(lookups(1));
  });
  it('are stored once, in the runtime', () => {
    const sources = execFileSync('git', ['ls-files', 'web/src', 'observer', 'src', 'examples'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(ts|js|py|html|css)$/.test(file) && existsSync(join(root, file)));
    expect(sources).toContain('observer/catalog/page.js');
    const copies = Object.values(ENDS).map(([, second]) => sources.filter((file) => readFileSync(join(root, file), 'utf8').toLowerCase().includes(second)));
    expect(copies).toEqual(Object.keys(ENDS).map(() => ['web/src/runtime/colormaps.ts']));
  });
});

describe('a colormap given as a list of colors', () => {
  const teal = ['#004552', '#005b68', '#00717d', '#008993', '#00a1a8', '#00babd', '#56d0cc', '#95e1da', '#ccf1eb'];
  it('places its colors at equal steps and interpolates between them as a named colormap is', () => {
    expect(colormapCss(teal, 0)).toBe('rgb(0,69,82)');
    expect(colormapCss(teal, 1 / 8)).toBe('rgb(0,91,104)');
    expect(colormapCss(teal, 1)).toBe('rgb(204,241,235)');
    expect(colormapCss(teal, 2)).toBe('rgb(204,241,235)');
    expect(colormap(['#000000', '#ffffff'], 0.25)).toEqual([0.25, 0.25, 0.25]);
    expect(colormapCss(['#ff0000', '#0000ff'], 0.5)).toBe('rgb(128,0,128)');
  });
  it('gives the colorbar the gradient of its list, reversed by a truncate with a > b', () => {
    const scale = {
      ...{ id: teal, name: 'e', perTrajectory: true, values: [0, 1], background: '#000000' },
      ...{ range: [0, 1] as [number, number], truncate: [0, 1] as [number, number] },
    };
    expect(gradientStops(scale, 9).map(([, css]) => css)).toEqual(teal.map((_, i) => colormapCss(teal, i / 8)));
    const reversed = gradientStops({ ...scale, truncate: [1, 0.5] }, 2);
    expect(reversed).toEqual([
      [0, 'rgb(204,241,235)'],
      [1, 'rgb(0,161,168)'],
    ]);
  });
});

describe('the title of a colorbar', () => {
  const set = {
    frame: 'a',
    trajectories: 1,
    offsets: 'off',
    positions: 'pos',
    channels: { t: { array: 'time', unit: 'TU' }, s: { start: 0, step: 1 } },
    parameters: { e: { array: 'e', label: 'eccentricity', unit: 'rad' }, C: { array: 'C' } },
  };
  it('appends the unit of its channel to the name of a channel', () => {
    expect(colorScaleTitle(set, { name: 't', perTrajectory: false })).toBe('t [TU]');
    expect(colorScaleTitle(set, { name: 's', perTrajectory: false })).toBe('s');
  });
  it('is the label and the unit of a parameter, or its bare name', () => {
    expect(colorScaleTitle(set, { name: 'e', perTrajectory: true })).toBe('eccentricity [rad]');
    expect(colorScaleTitle(set, { name: 'C', perTrajectory: true })).toBe('C');
  });
  it('does not read a parameter for a channel of the same name, nor a name inherited from Object', () => {
    expect(colorScaleTitle({ ...set, channels: { e: { array: 'x' } } }, { name: 'e', perTrajectory: false })).toBe('e');
    expect(colorScaleTitle(set, { name: 'toString', perTrajectory: false })).toBe('toString');
    expect(colorScaleTitle(set, { name: 'toString', perTrajectory: true })).toBe('toString');
  });
});

describe('the axis titles of a frame (rule `timeline-parts`)', () => {
  it('are static texts, i.e. strings or lists of strings and sub and sup parts', () => {
    const data = new MemoryStore()
      .add('off', [0, 2], 'uint32')
      .add('pos', [
        [0, 0],
        [1, 0],
      ])
      .add('time', [0, 1]);
    const scene = (axes: unknown) => baseScene({ frames: { a: { axes } } as Scene['frames'] });
    expect(() => validate(scene(['C', ['initial x', { sub: '0' }], ['t', { sup: '2' }]]), data)).not.toThrow();
    expect(() => validate(scene(['C', ['t = ', { clock: 'value' }], 'z']), data)).toThrow(/^\[frame\] frame a has an axis title/);
    expect(() => validate(scene(['C', [{ sub: '0', sup: '1' }], 'z']), data)).toThrow(/^\[frame\]/);
    expect(() => validate(scene(['C', 7, 'z']), data)).toThrow(/^\[frame\]/);
  });
});

describe('readouts (section 2.9)', () => {
  const corpus = () => {
    const c = loadCorpus('two-panels');
    const parts: Readout['parts'] = [
      'e=',
      { parameter: 'e', digits: 3 },
      ' d=',
      { attr: 'd', factor: 2, offset: 1 },
      ' t=',
      { channel: 't', digits: 4 },
      ' i=',
      { clock: 'frame_index' },
      '/',
      { clock: 'frame_count' },
      ' ',
      { input: 'frame' },
      ' ',
      { input: 'e' },
    ];
    c.scene.readouts = [{ place: 'panel', parts }];
    validate(c.scene, c.data);
    return { ...c, parts, geometry: new GeometryCache(c.scene, c.data) };
  };
  it('reads the reference trajectory, its channel at the reading, the clock, and the inputs', () => {
    const c = corpus();
    const st = c.scene.initial;
    const set = c.geometry.sets.get('orbits');
    const e = set.parameter('e')[1]!;
    const tc = c.geometry.readings('orbits', 't').clocks[1]!;
    const t = set.channel('t');
    const s = set.start(1);
    const { k, w } = tc.locate(2 / 6);
    const tv = (1 - w) * t[s + k]! + w * t[s + k + 1]!;
    const text = readoutText({ scene: c.scene, geometry: c.geometry, state: st, panel: 'p1', frameIndex: 8 }, c.parts);
    expect(text).toBe(`e=${formatNumber(e, 3)} d=2 t=${formatNumber(tv, 4)} i=2/6 shift ${formatNumber(0.2, 6)}`);
  });
  it('gives nothing for a part that a reference trajectory without a matching trajectory set cannot give', () => {
    const c = corpus();
    const st = withInput(c.scene, c.scene.initial, 'group', 'absent');
    const text = readoutText({ scene: c.scene, geometry: c.geometry, state: st, panel: 'p2', frameIndex: 0 }, c.parts);
    expect(text).toBe('e= d= t= i=0/6 tilt 0.200000');
  });
  it('shows a choice by its label and a toggle as on or off', () => {
    const s = baseScene({
      inputs: { f: { kind: 'choice', values: ['a', 'b'], labels: ['first', 'second'], default: 'b' }, show: { kind: 'toggle', default: true } },
    });
    const data = new MemoryStore()
      .add('off', [0, 2], 'uint32')
      .add('pos', [
        [0, 0],
        [1, 0],
      ])
      .add('time', [0, 1]);
    const text = readoutText({ scene: s, geometry: new GeometryCache(s, data), state: state(), panel: 'p1', frameIndex: 0 }, [
      { input: 'f' },
      ' ',
      { input: 'show' },
    ]);
    expect(text).toBe('second on');
  });
  it("reads a channel in the reference trajectory's revolution (revolutions)", () => {
    const c = loadCorpus('revolutions');
    c.scene.readouts = [{ place: 'panel', parts: [{ channel: 'a' }] }];
    validate(c.scene, c.data);
    const geometry = new GeometryCache(c.scene, c.data);
    const read = (channel: string, frameIndex: number) =>
      readoutText({ scene: c.scene, geometry, state: { ...c.scene.initial, clock: { channel } }, panel: 'p1', frameIndex }, c.scene.readouts![0]!.parts);
    expect([4, 8, 12, 16, 20, 21, 22, 23].map((i) => read('@index', i))).toEqual(['1', '2.50000', '3.50000', '5', '6', '6.25000', '6.50000', '7']);
    for (const i of [17, 20, 23]) expect(read('a', i)).toBe(formatNumber((7.5 * i) / 24, Number.isInteger((7.5 * i) / 24) ? undefined : 6));
    const parts: Readout['parts'] = [{ channel: 'a' }, ' at ', { clock: 'frame_index' }];
    const st = { ...c.scene.initial, clock: { channel: '@index' } };
    expect(readoutText({ scene: c.scene, geometry, state: st, panel: 'p1', frameIndex: 20, progress: 20.5 / 24 }, parts)).toBe('6.12500 at 20');
  });
});
