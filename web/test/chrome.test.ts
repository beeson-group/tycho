// Tests the viewer's controls (its chrome), first the pure helpers behind them, then the shell built under Node on the DOM
// stand-in of dom-shim.ts, without a renderer, since WebGL is not available under Node.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlsTokens, chosenColormap, cssColorHex, DEFAULT_THEME, hostTheme, PALETTES, themed } from '../src/runtime/colors';
import { buildHandle, buildReadout, dropText, fillReadout, oncePerFrame, sliderDecimals, TychoViewerElement } from '../src/runtime/element';
import { GeometryCache } from '../src/runtime/geometry';
import { PanelAreaRenderer } from '../src/runtime/renderer';
import { GLYPHS, icon } from '../src/runtime/icons';
import {
  colorbarLink,
  controlUsesKey,
  formatNumber,
  fpsText,
  fpsTitle,
  FrameMeter,
  keyAction,
  readoutPieces,
  readoutText,
  readoutTiles,
  sliderStops,
  barEnds,
  barValue,
} from '../src/runtime/readouts';
import { mergeColorbars, type Colorbar } from '../src/runtime/overlay';
import { loopSeconds } from '../src/evaluate/timeline';
import { withAdd, withDrop } from '../src/runtime/state';
import type { Control, Readout, Scene, State } from '../src/scene';
import { validate } from '../src/validate';
import { loadCorpus } from './corpus';
import { byClass, byTag, FakeDocument, FakeElement, installDom } from './dom-shim';

const BROUCKE_CAPTION: Readout['parts'] = [
  'e = ',
  { parameter: 'eccentricity', digits: 4 },
  ', period ',
  { parameter: 'period', digits: 5 },
  ' rad, closure error ',
  { parameter: 'closure_error', digits: 2 },
  ' DU, mu = ',
  { attr: 'mu', digits: 6 },
];

describe('readout tiles', () => {
  it('split the Broucke caption into the tiles e, period in rad, closure error in DU, and mu', () => {
    expect(readoutTiles(BROUCKE_CAPTION)).toEqual([
      { label: 'e', part: 1, unit: '', width: null },
      { label: 'period', part: 3, unit: 'rad', width: null },
      { label: 'closure error', part: 5, unit: 'DU', width: null },
      { label: 'mu', part: 7, unit: '', width: null },
    ]);
  });
  it('put scene constants last, take ":" as well as "=", and give a width to what changes during playback, i.e. a clock or a channel', () => {
    const parts: Readout['parts'] = ['mu: ', { attr: 'mu' }, ', frame ', { clock: 'frame_index' }, ', t = ', { channel: 't' }, ' TU'];
    expect(readoutTiles(parts)).toEqual([
      { label: 'frame', part: 3, unit: '', width: 5 },
      { label: 't', part: 5, unit: 'TU', width: 11 },
      { label: 'mu', part: 1, unit: '', width: null },
    ]);
  });
  it('fail, for the line to show instead, when the text does not have a comma to split at or would be left over', () => {
    expect(readoutTiles(['frame ', { clock: 'frame_index' }, ' of ', { clock: 'frame_count' }])).toBeNull();
    expect(readoutTiles(['a, b = ', { parameter: 'x' }])).toBeNull();
    expect(readoutTiles(['x = ', { parameter: 'x' }, ' km, then'])).toBeNull();
    expect(readoutTiles(['x = ', { parameter: 'x' }, ', more, y ', { parameter: 'y' }])).toBeNull();
    expect(readoutTiles([{ parameter: 'x' }])).toBeNull();
    expect(readoutTiles(['just text'])).toBeNull();
    expect(readoutTiles([', = ', { parameter: 'x' }])).toBeNull();
  });
  it('read the same values the line reads, part by part', () => {
    const c = loadCorpus('two-panels');
    const parts: Readout['parts'] = ['e = ', { parameter: 'e', digits: 3 }, ', t = ', { channel: 't', digits: 4 }, ', ', { input: 'frame' }];
    c.scene.readouts = [{ place: 'panel', parts }];
    validate(c.scene, c.data);
    const ctx = { scene: c.scene, geometry: new GeometryCache(c.scene, c.data), state: c.scene.initial, panel: 'p1', frameIndex: 3 };
    const pieces = readoutPieces(ctx, parts);
    expect(pieces).toHaveLength(parts.length);
    expect(pieces.join('')).toBe(readoutText(ctx, parts));
    expect(readoutPieces({ ...ctx, panel: 'nope' }, parts)).toEqual([]);
  });
  it('pad the frame index and the step count to the width of the part (rule `timeline-parts`)', () => {
    const c = loadCorpus('two-panels');
    const ctx = { scene: c.scene, geometry: new GeometryCache(c.scene, c.data), state: c.scene.initial, panel: 'p1', frameIndex: 3 };
    expect(readoutText(ctx, [{ clock: 'frame_index', width: 4 }, '/', { clock: 'frame_count', width: 6 }])).toBe(
      `   3/${String(c.scene.clock.frame_count).padStart(6)}`,
    );
  });
});

describe('frame rate', () => {
  it('counts the draws presented in the last second, with the late ones and the refresh interval', () => {
    const m = new FrameMeter();
    expect(m.report(0)).toBeNull();
    const step = 1000 / 120;
    let now = 0;
    for (let i = 0; i < 130; i++) {
      now = i * step;
      m.note(now);
      if (i < 108) expect(m.report(now)).toBeNull();
    }
    const r = m.report(now)!;
    expect(r.drawn).toBe(121);
    expect(r.late).toBe(0);
    expect(r.refresh).toBeCloseTo(step);
    expect(fpsText(r)).toBe('121 fps');
    expect(fpsTitle(r)).toBe('121 frames drawn in the last second, 0 of them late during playback, on a display refreshing about 120 times a second');
  });
  it('sees a dropped refresh among smooth ones, which an average would hide', () => {
    const m = new FrameMeter();
    const step = 1000 / 120;
    let now = 0;
    for (let i = 0; i < 120; i++) {
      now += i % 5 === 4 ? 2 * step : step;
      m.note(now);
    }
    const r = m.report(now)!;
    expect(r.refresh).toBeCloseTo(step);
    expect(r.late).toBeGreaterThanOrEqual(19);
    expect(r.drawn).toBeLessThan(110);
  });
  it('shows dashes while paused, before a second has passed, after a stall, and after a reset', () => {
    const m = new FrameMeter();
    expect(fpsText(null)).toBe('–– fps');
    for (let i = 0; i < 60; i++) m.note(i * 10);
    expect(m.report(590)).toBeNull();
    for (let i = 60; i < 120; i++) m.note(i * 10);
    expect(m.report(1190)).not.toBeNull();
    expect(m.report(2500)).toBeNull();
    m.reset();
    expect(m.report(1190)).toBeNull();
  });
  it('counts late draws only during playback, since a draw on demand, e.g. during a drag, waits for the pointer', () => {
    const m = new FrameMeter();
    const step = 1000 / 60;
    let now = 0;
    // a drag that stops for 300 ms halfway
    for (let i = 0; i < 70; i++) {
      now += i === 35 ? 300 : step;
      m.note(now);
    }
    expect(m.report(now, true)!.late).toBe(1);
    const r = m.report(now, false)!;
    expect([r.drawn, r.late]).toEqual([m.report(now, true)!.drawn, 0]);
    expect(fpsTitle(null)).toBe('Frames drawn per second, counting every draw, e.g. during playback or a drag');
    expect(fpsTitle(r)).toBe(`${r.drawn} frames drawn in the last second, 0 of them late during playback, on a display refreshing about 60 times a second`);
  });
});

describe('keys', () => {
  it('map as in common video players', () => {
    expect(keyAction(' ', false, 480)).toEqual({ kind: 'toggle' });
    expect(keyAction('k', false, 480)).toEqual({ kind: 'toggle' });
    expect(keyAction('ArrowRight', false, 480)).toEqual({ kind: 'step', by: 1 });
    expect(keyAction('ArrowLeft', true, 480)).toEqual({ kind: 'step', by: -10 });
    expect(keyAction('Home', false, 480)).toEqual({ kind: 'seek', frame: 0 });
    expect(keyAction('0', false, 480)).toEqual({ kind: 'seek', frame: 0 });
    expect(keyAction('1', false, 480)).toEqual({ kind: 'seek', frame: 48 });
    expect(keyAction('9', false, 64)).toEqual({ kind: 'seek', frame: 58 });
    expect(keyAction('f', false, 480)).toEqual({ kind: 'fit' });
    expect(keyAction('F', true, 480)).toEqual({ kind: 'fit' });
    expect(keyAction('ArrowUp', false, 480)).toEqual({ kind: 'slider', by: 1 });
    expect(keyAction('ArrowDown', true, 480)).toEqual({ kind: 'slider', by: -10 });
    expect(keyAction('q', false, 480)).toBeNull();
    expect(keyAction('End', false, 480)).toBeNull();
  });

  it('show the view of an 3d camera from an axis, and turn it about its up axis', () => {
    expect(keyAction('x', false, 480)).toEqual({ kind: 'view', axis: 'x', sign: 1 });
    expect(keyAction('z', false, 480)).toEqual({ kind: 'view', axis: 'z', sign: 1 });
    expect(keyAction('Y', true, 480)).toEqual({ kind: 'view', axis: 'y', sign: -1 });
    expect(keyAction('.', false, 480, 'Period')).toEqual({ kind: 'turn', degrees: 15 });
    expect(keyAction(',', false, 480, 'Comma')).toEqual({ kind: 'turn', degrees: -15 });
    expect(keyAction('[', false, 480, 'BracketLeft')).toBeNull();
  });

  it('turn the view of an 3d camera by 90 degrees with Shift, whichever character the layout then gives', () => {
    // a US keyboard
    expect(keyAction('>', true, 480, 'Period')).toEqual({ kind: 'turn', degrees: 90 });
    expect(keyAction('<', true, 480, 'Comma')).toEqual({ kind: 'turn', degrees: -90 });
    // a German or an Italian keyboard, on which Shift with the two keys gives ":" and ";"
    expect(keyAction(':', true, 480, 'Period')).toEqual({ kind: 'turn', degrees: 90 });
    expect(keyAction(';', true, 480, 'Comma')).toEqual({ kind: 'turn', degrees: -90 });
    // the same characters from other keys of a US keyboard do not turn the view
    expect(keyAction(':', true, 480, 'Semicolon')).toBeNull();
    expect(keyAction(';', false, 480, 'Semicolon')).toBeNull();
  });

  it('take the side of an axis from Shift alone, so that Caps Lock does not change it', () => {
    // under Caps Lock, x arrives as "X" without Shift, and Shift with x as "x"
    expect(keyAction('X', false, 480)).toEqual({ kind: 'view', axis: 'x', sign: 1 });
    expect(keyAction('z', true, 480)).toEqual({ kind: 'view', axis: 'z', sign: -1 });
  });
});

describe('chrome tokens', () => {
  it('give the palette of the controls on the default theme', () => {
    const t = controlsTokens(DEFAULT_THEME);
    expect(t).toMatchObject({
      '--bg': '#000000',
      '--surface': '#0b0b0b',
      '--raised': '#272727',
      '--line': '#2b2b2b',
      '--fg': '#d8d8d8',
      '--dim': '#9a9a9a',
      '--accent': '#f0a050',
      '--accent-hover': '#ffb366',
      '--accent-press': '#d98a3a',
      '--accent-tint': '#302316',
      '--accent-2': '#c050f0',
      '--accent-2-text': '#d98cff',
      '--accent-2-tint': '#c050f029',
      '--track': '#5c5c5c',
      '--error': '#ff7a7a',
      '--highlight': '#ffffff',
    });
  });
  it('follow a light theme, and pass only colors', () => {
    const t = controlsTokens({ background: '#ffffff', foreground: '#000000', grid: '#cccccc' });
    expect(t['--highlight']).toBe('#000000');
    expect(t['--surface']).toBe('#f2f2f2');
    const bad = controlsTokens({ background: 'red;}x{', foreground: '#000000', grid: '#cccccc' });
    for (const v of Object.values(bad)) expect(v).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
  });
});

/** The broucke-mini scene dressed as examples/broucke is, with controls, readouts, a colormap by eccentricity, and two panels. */
function dressedBroucke(): { scene: Scene; text: string; bytes: Uint8Array } {
  const c = loadCorpus('broucke-mini');
  const scene = structuredClone(c.scene);
  scene.title = 'Broucke families, mini';
  const tags = { family: { input: 'family' }, branch: { input: 'branch' } };
  const trajectory = scene.panels.main!.layers[0] as Extract<Scene['panels'][string], object>['layers'][number] & { kind: 'trajectories' };
  scene.panels.main!.layers[0] = { ...trajectory, color: { colormap: 'viridis', parameter: 'eccentricity' }, highlight: { input: 'e' } };
  scene.controls = [
    { kind: 'tabs', input: 'family', label: 'family' },
    { kind: 'tabs', input: 'branch', label: 'branch' },
    { kind: 'slider', input: 'e', label: 'eccentricity', domain: { tags } },
    { kind: 'tabs', input: 'frame', label: 'frame' },
    { kind: 'playback' },
  ];
  scene.readouts = [
    { place: 'caption', parts: ['e = ', { parameter: 'eccentricity', digits: 4 }, ', mu = ', { attr: 'mu', digits: 6 }] },
    { place: 'panel', parts: ['true anomaly = ', { channel: 'true_anomaly', digits: 3 }, ' rad'] },
  ];
  scene.initial = {
    inputs: {},
    clock: { channel: 'true_anomaly' },
    panels: {
      pulsating: { panel: 'main', inputs: { frame: 'rotating-pulsating' } },
      inertial: { panel: 'main', inputs: { frame: 'barycentric-inertial' } },
    },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'pulsating' }, b: { kind: 'panel', id: 'inertial' } },
  };
  validate(scene, c.data);
  const bytes = new Uint8Array(readFileSync(new URL('../../spec/conformance/broucke-mini/data.tyd', import.meta.url)));
  return { scene, text: JSON.stringify(scene), bytes };
}

describe('a colorbar as a slider', () => {
  it('drives the shared parameter input over the parameter the layer is colored by, with the slider stops', () => {
    const { scene } = dressedBroucke();
    const view = scene.panels.main!;
    const link = colorbarLink(scene, view, 'eccentricity');
    expect(link).toEqual({ input: 'e', label: 'eccentricity', domain: (scene.controls![2] as Extract<Control, { kind: 'slider' }>).domain });
    expect(colorbarLink(scene, view, 'period')).toBeNull();
    const noSlider = { ...scene, controls: [] };
    expect(colorbarLink(noSlider, view, 'eccentricity')).toEqual({ input: 'e', label: 'e', domain: (view.layers[0] as { sets: unknown }).sets });
    const panelScoped = structuredClone(scene);
    panelScoped.inputs!.e = { ...panelScoped.inputs!.e!, scope: 'per_panel' } as never;
    expect(colorbarLink(panelScoped, view, 'eccentricity')).toBeNull();
  });
  it('is linked to its input through a label with the unit of the parameter in brackets', () => {
    const { scene } = dressedBroucke();
    for (const set of Object.values(scene.trajectory_sets)) set!.parameters!.eccentricity = { ...set!.parameters!.eccentricity!, unit: 'rad' };
    const view = scene.panels.main!;
    expect(colorbarLink(scene, view, 'eccentricity [rad]')?.input).toBe('e');
    expect(colorbarLink(scene, view, 'eccentricity, rad')).toBeNull();
  });
  it('shows one bar for layers that share a scale, with the first marker and the first kernel band any of them has', () => {
    const bar = { label: 'eccentricity', gradient: 'g', stops: [], lo: 0, hi: 0.5, marker: null, band: null };
    const merged = mergeColorbars([bar, { ...bar, marker: 0.2 }, { ...bar, marker: 0.4, band: [0.3, 0.5] }, { ...bar, gradient: 'h' }]);
    expect(merged).toEqual([
      { ...bar, marker: 0.2, band: [0.3, 0.5] },
      { ...bar, gradient: 'h' },
    ]);
  });
  it('names the colormap a choice picks, falling back to the first entry', () => {
    const byFrame = { input: 'frame', map: { rotating: 'blues' as const, inertial: 'plasma' as const } };
    expect(chosenColormap('cividis')).toBe('cividis');
    expect(chosenColormap(byFrame, (v) => (v === 'frame' ? 'inertial' : undefined))).toBe('plasma');
    expect(chosenColormap(byFrame, () => 'other')).toBe('blues');
    expect(chosenColormap(byFrame)).toBe('blues');
    const teal = ['#004552', '#ccf1eb'] as [string, string];
    expect(chosenColormap(teal)).toBe(teal);
    expect(chosenColormap({ input: 'frame', map: { rotating: teal } })).toBe(teal);
  });
  it('takes the value under the pointer, clamped to the bar, as a range input does', () => {
    expect(barValue(0, 0.5, 0.45)).toBe(0.225);
    expect(barValue(0.2, 1, 0.5)).toBeCloseTo(0.6, 15);
    expect(barValue(0.2, 1, -3)).toBe(0.2);
    expect(barValue(0.2, 1, 7)).toBe(1);
    expect(barValue(3, 3, 0.4)).toBe(3);
  });
  it('writes the two ends of a bar with as many significant digits as show their difference, and at least three', () => {
    expect(barEnds(0, 1)).toEqual(['0', '1']);
    expect(barEnds(0, 0.9)).toEqual(['0.00', '0.900']);
    expect(barEnds(3.000034, 3.000132)).toEqual(['3.00003', '3.00013']);
    expect(barEnds(-1.0000001, -1)).toEqual(['−1.0000001', '−1.0000000']);
    expect(barEnds(3.00004, 3.00006)).toEqual(['3.00004', '3.00006']);
    expect(barEnds(0.0123, 0.0124)).toEqual(['0.0123', '0.0124']);
    expect(barEnds(2.9999951, 3.0000049)).toEqual(['2.999995', '3.000005']);
    expect(barEnds(0.5, 0.5)).toEqual(['0.500', '0.500']);
  });
});

describe('a drag that sets an input', () => {
  it('passes the first move of an animation frame on at once, and the last of its later moves in the next frame', () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    try {
      const seen: number[] = [];
      const pass = oncePerFrame((value: number) => void seen.push(value));
      for (const value of [1, 2, 3]) pass(value);
      expect(seen).toEqual([1]);
      frames.shift()!();
      expect(seen).toEqual([1, 3]);
      pass(4);
      expect(seen).toEqual([1, 3]);
      frames.shift()!();
      expect(seen).toEqual([1, 3, 4]);
      frames.shift()!();
      expect(frames).toEqual([]);
      pass(5);
      expect(seen).toEqual([1, 3, 4, 5]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('adding a declared panel', () => {
  const { scene } = dressedBroucke();
  const payload = { kind: 'declared' as const, panel: 'main' };
  it('is a state transition, in which a split copies the target, a replace by the declared panel it shows changes nothing, and an add splits the largest panel', () => {
    const st = scene.initial;
    const split = withDrop(scene, st, 'inertial', 'bottom', payload, 8);
    expect(Object.keys(split.panels)).toEqual(['pulsating', 'inertial', 'p3']);
    expect(split.panels.p3).toEqual({ panel: 'main', inputs: { frame: 'barycentric-inertial' } });
    expect(split.layout).toEqual({
      kind: 'split',
      dir: 'row',
      ratio: 0.5,
      a: { kind: 'panel', id: 'pulsating' },
      b: { kind: 'split', dir: 'col', ratio: 0.5, a: { kind: 'panel', id: 'inertial' }, b: { kind: 'panel', id: 'p3' } },
    });
    expect(withDrop(scene, st, 'pulsating', 'centre', payload, 8)).toBe(st);
    // with equal areas, the first panel in layout order counts as the largest, and it is split below when it is tall
    const added = withAdd(scene, st, payload, 8, (id) => id === 'pulsating');
    expect(added.panels.p3).toEqual({ panel: 'main', inputs: { frame: 'rotating-pulsating' } });
    expect(added.layout.kind === 'split' && added.layout.a).toEqual({
      kind: 'split',
      dir: 'col',
      ratio: 0.5,
      a: { kind: 'panel', id: 'pulsating' },
      b: { kind: 'panel', id: 'p3' },
    });
    expect(withAdd(scene, st, payload, 2, () => false)).toBe(st);
  });
});

describe('the DOM stand-in', () => {
  it('cancels on uninstall the timers that were set through its window, which would fire without a window', async () => {
    const { uninstall } = installDom();
    const fired = vi.fn();
    window.setTimeout(fired, 0);
    uninstall();
    await new Promise((done) => setTimeout(done, 5));
    expect(fired).not.toHaveBeenCalled();
  });
});

describe('the chrome under a DOM stand-in', () => {
  let uninstall: () => void = () => undefined;
  beforeEach(() => {
    uninstall = installDom().uninstall;
  });
  afterEach(() => uninstall());

  it('draws icons as inline SVG from path strings, the Lucide ones on 24 px with a stroke and the transport ones filled on 16 px', () => {
    const house = icon('house') as unknown as FakeElement;
    expect(house.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(house.getAttribute('viewBox')).toBe('0 0 24 24');
    expect([house.getAttribute('fill'), house.getAttribute('stroke'), house.getAttribute('stroke-width')]).toEqual(['none', 'currentColor', '2']);
    expect(house.getAttribute('aria-hidden')).toBe('true');
    expect(byTag(house, 'path').map((p) => p.getAttribute('d'))).toEqual(GLYPHS.house.d);
    const play = icon('play') as unknown as FakeElement;
    expect([play.getAttribute('viewBox'), play.getAttribute('fill'), play.getAttribute('stroke')]).toEqual(['0 0 16 16', 'currentColor', 'none']);
    for (const g of Object.values(GLYPHS)) for (const d of g.d) expect(d).toMatch(/^[Mm][-0-9.,\sMmLlHhVvCcSsQqTtAaZz]+$/);
  });

  it('builds a handle, a readout as tiles or a line, and names a drop', () => {
    const handle = buildHandle('rotating', false);
    const root = handle.root as unknown as FakeElement;
    expect(root.textContent).toBe('rotating');
    expect(byClass(root, 'grip')).toHaveLength(1);
    expect([handle.select, byClass(root, 'caret').length]).toEqual([null, 0]);
    const framed = buildHandle('x', true);
    expect(framed.select).not.toBeNull();
    expect(byClass(framed.root as unknown as FakeElement, 'caret')).toHaveLength(1);

    const tiles = buildReadout(BROUCKE_CAPTION, 'wide');
    const dts = byTag(tiles.root as unknown as FakeElement, 'dt').map((d) => d.textContent);
    expect(dts).toEqual(['e', 'period', 'closure error', 'mu']);
    fillReadout(tiles, ['e = ', '0.3000', ', period ', '6.2832', ' rad, closure error ', '9.4e−13', ' DU, mu = ', '0.0121550']);
    expect(tiles.values.map((b) => b.textContent)).toEqual(['0.3000', '6.2832', '9.4e−13', '0.0121550']);
    expect(byClass(tiles.root as unknown as FakeElement, 'u').map((u) => u.textContent)).toEqual(['rad', 'DU']);
    expect(tiles.values[0]!.style.minWidth).toBeUndefined();
    fillReadout(tiles, { error: 'no set matches' });
    expect([tiles.list!.hidden, tiles.line.hidden, tiles.line.textContent]).toEqual([true, false, 'no set matches']);

    const line = buildReadout(['frame ', { clock: 'frame_index' }, ' of ', { clock: 'frame_count' }], 'wide');
    expect(line.list).toBeNull();
    fillReadout(line, ['frame ', '3', ' of ', '64']);
    expect(line.line.textContent).toBe('frame 3 of 64');

    expect([
      dropText({ kind: 'declared' }, 'right'),
      dropText({ kind: 'declared' }, 'centre'),
      dropText({ kind: 'panel' }, 'centre'),
      dropText({ kind: 'panel' }, 'bottom'),
    ]).toEqual(['split right', 'replace', 'swap', 'move below']);
  });

  it('builds the shell of a scene: top bar, Add panel group, panel headers, stat tiles, capsules, and the export disclosure', async () => {
    const g = globalThis as Record<string, unknown>;
    g.VideoEncoder = class {};
    g.VideoFrame = class {};
    try {
      const { scene, text, bytes } = dressedBroucke();
      const doc = g.document as { activeElement: unknown };
      const hostEvents = new FakeElement(g.document as never, 'tycho-viewer');
      const v = new TychoViewerElement() as any;
      Object.assign(v, {
        shadowRoot: null,
        isConnected: false,
        style: hostEvents.style,
        hasAttribute: () => false,
        getAttribute: () => null,
        addEventListener: hostEvents.addEventListener.bind(hostEvents),
        dispatchEvent: () => true,
        attachShadow: () => {
          const r = new FakeElement(g.document as never, '#shadow-root');
          Object.defineProperty(r, 'activeElement', { get: () => doc.activeElement });
          v.shadowRoot = r;
          return r;
        },
      });
      await v.load(text, bytes);
      // the next two lines do what start() does once a renderer exists
      v.unsubscribe = v.store.subscribe((c: string) => v.onChange(c));
      v.onChange('state');
      const shadow = v.shadowRoot as FakeElement;
      const root = byClass(shadow, 'root')[0]!;
      const one = (cls: string, under: FakeElement = root) => {
        const found = byClass(under, cls);
        expect(found, cls).toHaveLength(1);
        return found[0]!;
      };
      expect(hostEvents.style['--accent']).toBe('#f0a050');

      // the top bar holds the title, the scene inputs as label and control, then Add panel
      const header = byTag(root, 'header')[0]!;
      expect(header.childNodes.map((c) => (c.tagName === 'H1' ? 'h1' : c.className))).toEqual(['h1', 'vars', 'add']);
      expect(byTag(header, 'h1')[0]!.textContent).toBe('Broucke families, mini');
      const vars = one('vars');
      expect(vars.getAttribute('aria-label')).toBe('Scene');
      expect(byClass(vars, 'field').map((f) => byClass(f, 'k')[0]!.textContent)).toEqual(['family', 'branch', 'eccentricity']);
      const add = one('add');
      expect(add.getAttribute('aria-label')).toBe('Add panel');
      expect(byClass(add, 'k')[0]!.textContent).toBe('Add panel');
      const handles = byClass(add, 'handle');
      expect(handles.map((c) => byClass(c, 'lbl')[0]!.textContent)).toEqual(['main']);
      expect(handles.every((c) => byClass(c, 'body')[0]!.getAttribute('role') === 'button' && byClass(c, 'caret').length === 0)).toBe(true);

      // a panel header holds the frame handle with its value list over the caret, reset view, and close, and it does not show a title when the scene declares one panel
      const panels = byClass(root, 'panel');
      expect(panels.map((p) => p.dataset.id)).toEqual(['pulsating', 'inertial']);
      const pheader = one('pheader', panels[0]);
      expect(one('t', pheader).hidden).toBe(true);
      const frameHandle = one('handle', pheader);
      // the label is followed by a hidden sizer for each value, so that the handle is as wide as the widest label
      const [shown, ...sizers] = byClass(frameHandle, 'lbl');
      expect(shown!.textContent).toBe('rotating-pulsating');
      expect(sizers.every((l) => l.getAttribute('aria-hidden') === 'true')).toBe(true);
      expect(sizers).toHaveLength(5);
      const select = byTag(frameHandle, 'select')[0]!;
      expect([select.getAttribute('aria-label'), select.value, select.options.length]).toEqual(['frame', 'rotating-pulsating', 5]);
      expect(byClass(pheader, 'icon').map((b) => b.getAttribute('aria-label'))).toEqual(['Reset view', 'Close panel']);
      expect(byClass(pheader, 'seg')).toHaveLength(0);
      select.value = 'inertial-m1';
      select.dispatchEvent({ type: 'change' });
      expect(v.state.panels.pulsating.inputs.frame).toBe('inertial-m1');
      expect(shown!.textContent).toBe('inertial-m1');
      const preadout = one('stack', panels[0]);
      expect(byTag(preadout, 'dt').map((d) => d.textContent)).toEqual(['true anomaly']);
      expect(one('u', preadout).textContent).toBe('rad');

      // the caption shows as stat tiles, with the constant last
      const stats = one('stats');
      expect(byTag(stats, 'dt').map((d) => d.textContent)).toEqual(['e', 'mu']);
      fillReadout(v.captions[0], v.pieces('pulsating', v.captions[0].parts));
      expect(byTag(stats, 'b').map((b) => b.textContent)).toEqual([
        formatNumber(Number(byTag(stats, 'b')[0]!.textContent.replace('−', '-')), 4),
        formatNumber(0.012155, 6),
      ]);

      // the footer holds the Playback, View, and Export capsules and does not have step buttons. the frame-rate counter shows dashes while paused
      const caps = byClass(root, 'cap');
      expect(caps.map((c) => c.getAttribute('aria-label'))).toEqual(['Playback', 'View', 'Export']);
      const play = one('play', caps[0]);
      expect(play.getAttribute('aria-label')).toBe('Play (k)');
      expect(byTag(caps[0]!, 'input').map((i) => i.type)).toEqual(['range']);
      expect(one('fps', caps[0]).textContent).toBe('–– fps');
      // the frame counter reserves "dd / dd" for 64 steps, so that its width stays the same once the index reaches two digits
      expect([scene.clock.frame_count, one('frame', caps[0]).style.minWidth]).toEqual([64, '7ch']);
      expect(byTag(caps[0]!, 'button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Play (k)', 'true_anomaly', 'time', '@index']);
      expect(byTag(caps[1]!, 'button').map((b) => b.getAttribute('aria-label'))).toEqual(['Reset every view', 'Reset scene']);
      expect(byClass(caps[1]!, 'i-house')).toHaveLength(1);

      // k plays, a digit seeks to as many tenths of the loop, and Shift with the right arrow steps ten frames and pauses
      const key = (k: string, shiftKey = false) =>
        v.onKey({ key: k, shiftKey, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {}, stopPropagation() {}, composedPath: () => [v] });
      key('k');
      expect(v.store.playing).toBe(true);
      expect([play.getAttribute('aria-label'), play.classList.contains('on'), byClass(play, 'i-pause').length]).toEqual(['Pause (k)', true, 1]);
      key('5');
      expect(v.store.frame).toBe(32);
      key('ArrowRight', true);
      expect([v.store.frame, v.store.playing]).toEqual([42, false]);
      expect(one('fps', caps[0]).textContent).toBe('–– fps');

      // the export controls sit behind a disclosure that keeps its label and closes by its x button or by Esc
      const disclose = one('disclose', caps[2]);
      const bar = one('exportbar');
      // a closed dropdown shows a chevron that points right, and every select of the viewer is drawn with one in place of the browser's arrow
      expect([byClass(disclose, 'i-chevronRight').length, byClass(one('add'), 'i-chevronRight').length, byClass(root, 'i-chevronDown').length]).toEqual([
        1, 1, 0,
      ]);
      for (const s of byTag(root, 'select')) {
        const holder = s.parentNode!;
        expect(
          ['sel', 'caret', 'cam'].some((c) => holder.classList.contains(c)),
          s.getAttribute('aria-label') ?? '',
        ).toBe(true);
        expect(byClass(holder, 'i-chevronRight')).toHaveLength(1);
      }
      expect([disclose.textContent, disclose.getAttribute('aria-expanded'), disclose.getAttribute('aria-controls'), bar.id, bar.hidden]).toEqual([
        'Export video',
        'false',
        'xbar',
        'xbar',
        true,
      ]);
      disclose.click();
      expect([disclose.textContent, disclose.getAttribute('aria-expanded'), bar.hidden]).toEqual(['Export video', 'true', false]);
      // the export opens at one loop and the highest rate that fits, and both are chosen again after a change of speed
      const [fpsSelect, loopsSelect] = byTag(bar, 'select').filter((s) => ['Frame rate', 'Loops'].includes(s.getAttribute('aria-label')!));
      expect([fpsSelect!.value, loopsSelect!.value]).toEqual(['60', '1']);
      expect(one('info', bar).textContent).toMatch(/^480 frames, 8\.0 s at 1× speed$/);
      fpsSelect!.value = '24';
      loopsSelect!.value = '3';
      const speedSelect = byTag(caps[0]!, 'select').find((s) => s.getAttribute('aria-label') === 'Playback speed')!;
      speedSelect.value = '4';
      speedSelect.dispatchEvent({ type: 'change' });
      expect([fpsSelect!.value, loopsSelect!.value, one('info', bar).textContent]).toEqual(['60', '1', '120 frames, 2.0 s at 4× speed']);
      speedSelect.value = '1';
      speedSelect.dispatchEvent({ type: 'change' });
      byClass(bar, 'icon')
        .find((b) => b.getAttribute('aria-label') === 'Close export options')!
        .click();
      expect([disclose.getAttribute('aria-expanded'), bar.hidden]).toEqual(['false', true]);
      disclose.click();
      key('Escape');
      expect([disclose.getAttribute('aria-expanded'), bar.hidden]).toEqual(['false', true]);

      // a single panel handle cannot wrap, hence it stays in place of the Add panel menu button
      v.fitAddGroup();
      const fallback = byTag(add, 'button').find((b) => b.className === 'btn')!;
      expect([one('handles', add).hidden, fallback.hidden]).toEqual([false, true]);
      // the Add panel menu button lists the declared panels, and an item adds its panel where there is most room
      fallback.click();
      expect(fallback.getAttribute('aria-expanded')).toBe('true');
      const items = byTag(one('menu'), 'button');
      expect(items.map((b) => [b.textContent, b.getAttribute('role')])).toEqual([['main', 'menuitem']]);
      items[0]!.click();
      expect([byClass(root, 'menu').length, fallback.getAttribute('aria-expanded')]).toEqual([0, 'false']);
      expect(Object.keys((v.state as State).panels).sort()).toEqual(['inertial', 'p3', 'pulsating']);
      fallback.click();
      key('Escape');
      expect(byClass(root, 'menu')).toHaveLength(0);

      // dragging a colorbar keyed on eccentricity, or using the keyboard on it, sets the shared eccentricity parameter input `e`
      const bars: Colorbar[] = [{ label: 'eccentricity', gradient: 'linear-gradient(red, blue)', stops: [], lo: 0, hi: 1, marker: 0.5, band: [0.4, 0.65] }];
      v.renderer = { colorbars: () => bars, refit() {}, refitAll() {}, bind() {}, dispose() {} };
      const dom = v.panelDom.get('pulsating');
      v.syncBars('pulsating', dom);
      const grad = one('cbar-g', panels[0]);
      expect([grad.classList.contains('live'), grad.getAttribute('role'), grad.getAttribute('aria-label')]).toEqual([true, 'slider', 'eccentricity']);
      // the ends of the bar are written as integers when both are integers, as for an iterate count, and to three significant digits otherwise
      const ticks = one('cbar-n', panels[0]);
      expect(ticks.children.map((c: FakeElement) => c.textContent)).toEqual(['1', '0']);
      bars[0]!.hi = 0.9;
      v.syncBars('pulsating', dom);
      expect(ticks.children.map((c: FakeElement) => c.textContent)).toEqual(['0.900', '0.00']);
      // the ends of a narrow range read differently
      [bars[0]!.lo, bars[0]!.hi] = [3.000034, 3.000132];
      v.syncBars('pulsating', dom);
      expect(ticks.children.map((c: FakeElement) => c.textContent)).toEqual(['3.00013', '3.00003']);
      [bars[0]!.lo, bars[0]!.hi] = [0, 1];
      v.syncBars('pulsating', dom);
      // the kernel's band is shaded over the bar, and the marker sits above it
      const band = one('cbar-k', grad);
      expect(grad.children.map((c: FakeElement) => c.tagName.toLowerCase())).toEqual(['span', 'i']);
      expect([band.hidden, band.style.bottom, band.style.height]).toEqual([false, '40.00%', '25.00%']);
      bars[0]!.band = null;
      v.syncBars('pulsating', dom);
      expect(band.hidden).toBe(true);
      bars[0]!.band = [0, 0.1];
      v.syncBars('pulsating', dom);
      expect([band.hidden, band.style.bottom, band.style.height]).toEqual([false, '0.00%', '10.00%']);
      const pstate = v.state as State;
      const stops = sliderStops(
        { scene, state: pstate, panel: pstate.panels.pulsating! },
        v.geometry.sets,
        scene.controls![2] as Extract<Control, { kind: 'slider' }>,
      );
      expect(stops.length).toBeGreaterThan(1);
      // a drag sets the value under the pointer, between the stops, and a key steps to the next stop
      v.setFromBar(dom.barDom[0], 0.37);
      expect((v.state as State).inputs!.e).toBe(0.37);
      // the marker of a bar that sets an input sits at the value of the input, as the thumb of a range input
      v.syncBars('pulsating', dom);
      expect(one('cbar-g', panels[0]).children[1]!.style.bottom).toBe('37.00%');
      v.setFromBar(dom.barDom[0], 1);
      expect((v.state as State).inputs!.e).toBe(1);
      grad.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
      expect((v.state as State).inputs!.e).toBe(stops[stops.length - 2]);
      grad.dispatchEvent({ type: 'keydown', key: 'Home' });
      expect((v.state as State).inputs!.e).toBe(stops[0]);
      bars[0]!.label = 'something else';
      v.syncBars('pulsating', dom);
      expect([grad.classList.contains('live'), grad.getAttribute('role')]).toEqual([false, null]);
      v.stop();
    } finally {
      delete g.VideoEncoder;
      delete g.VideoFrame;
    }
  });

  it('shows a shared tabs control as a compact select in the top bar from eight choices on', async () => {
    const g = globalThis as Record<string, unknown>;
    const viewerWith = async (count: number) => {
      const { scene, bytes } = dressedBroucke();
      const values = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].slice(0, count) as [string, ...string[]];
      scene.inputs = { ...scene.inputs, mode: { kind: 'choice', values, default: 'a', scope: 'shared' } } as Scene['inputs'];
      scene.controls = [{ kind: 'tabs', input: 'mode', label: 'mode' }, ...(scene.controls ?? [])];
      const text = JSON.stringify(scene);
      const doc = g.document as { activeElement: unknown };
      const hostEvents = new FakeElement(g.document as never, 'tycho-viewer');
      const v = new TychoViewerElement() as any;
      Object.assign(v, {
        shadowRoot: null,
        isConnected: false,
        style: hostEvents.style,
        hasAttribute: () => false,
        getAttribute: () => null,
        addEventListener: hostEvents.addEventListener.bind(hostEvents),
        dispatchEvent: () => true,
        attachShadow: () => {
          const r = new FakeElement(g.document as never, '#shadow-root');
          Object.defineProperty(r, 'activeElement', { get: () => doc.activeElement });
          v.shadowRoot = r;
          return r;
        },
      });
      await v.load(text, bytes);
      v.unsubscribe = v.store.subscribe((c: string) => v.onChange(c));
      v.onChange('state');
      const root = byClass(v.shadowRoot as FakeElement, 'root')[0]!;
      const vars = byClass(root, 'vars')[0]!;
      const modeField = byClass(vars, 'field').find((f) => byClass(f, 'k')[0]!.textContent === 'mode')!;
      expect(modeField).toBeDefined();
      return { v, modeField };
    };
    const seven = await viewerWith(7);
    expect(byTag(seven.modeField, 'select')).toHaveLength(0);
    expect(byClass(seven.modeField, 'seg')).toHaveLength(1);
    for (const count of [8, 9]) {
      const { v, modeField } = await viewerWith(count);
      const selects = byTag(modeField, 'select');
      expect(selects).toHaveLength(1);
      expect(byClass(modeField, 'seg')).toHaveLength(0);
      expect(selects[0]!.value).toBe('a');
      selects[0]!.value = 'd';
      selects[0]!.dispatchEvent({ type: 'change' });
      expect(v.state.inputs.mode).toBe('d');
    }
  });
});

// every node the shell builds is an element. scene strings thus reach the DOM as text and never as markup
describe('a viewer embedded on a page, under a DOM stand-in', () => {
  const g = globalThis as Record<string, unknown>;
  let doc: FakeDocument;
  let uninstall: () => void;
  beforeEach(() => {
    ({ doc, uninstall } = installDom() as { doc: FakeDocument; uninstall: () => void });
  });
  afterEach(() => {
    delete g.getComputedStyle;
    vi.unstubAllGlobals();
    uninstall();
  });

  const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64');

  function block(attributes: Record<string, string>, payload: Uint8Array | string): FakeElement {
    const b = new FakeElement(doc as never, 'script');
    for (const [k, v] of Object.entries(attributes)) b.setAttribute(k, v);
    b.textContent = base64(payload);
    return b;
  }

  /** A viewer on the stand-in, without a renderer. `connected` stays false, hence start() leaves the canvas out. */
  function viewer(attributes: Record<string, string> = {}, children: FakeElement[] = []) {
    const host = new FakeElement(doc as never, 'tycho-viewer');
    for (const [k, v] of Object.entries(attributes)) host.setAttribute(k, v);
    host.append(...children);
    const v = new TychoViewerElement() as any;
    Object.assign(v, {
      shadowRoot: null,
      isConnected: false,
      style: host.style,
      children: host.children,
      hasAttribute: (k: string) => host.hasAttribute(k),
      getAttribute: (k: string) => host.getAttribute(k),
      addEventListener: host.addEventListener.bind(host),
      dispatchEvent: () => true,
      getRootNode: () => doc,
      attachShadow: () => {
        v.shadowRoot = new FakeElement(doc as never, '#shadow-root');
        return v.shadowRoot;
      },
    });
    return { v, host };
  }

  /** A loaded viewer with a stand-in for its renderer, which holds a live WebGL context, and the subscription that start() makes. */
  async function live(attributes: Record<string, string> = {}, text = dressedBroucke().text) {
    const { bytes } = dressedBroucke();
    const { v, host } = viewer(attributes);
    await v.load(text, bytes);
    v.unsubscribe = v.store.subscribe((c: string) => v.onChange(c));
    v.onChange('state');
    v.renderer = { connected: true, live: true, release() {}, onChange() {}, setTheme: vi.fn(), renderAt: () => new Map(), refitAll: () => undefined };
    v.syncShown();
    return { v, host };
  }

  it('stands one Add panel menu button in for the panel handles of the declared panels when they would wrap on a narrow bar', async () => {
    const { scene } = dressedBroucke();
    const { v } = await live({}, JSON.stringify({ ...scene, panels: { ...scene.panels, sketch: { ...scene.panels.main!, label: 'sketch' } } }));
    const add = byClass(v.shadowRoot as FakeElement, 'add')[0]!;
    const handles = byClass(add, 'handle');
    expect(handles.map((c) => byClass(c, 'lbl')[0]!.textContent)).toEqual(['main', 'sketch']);
    handles[1]!.offsetTop = 30;
    handles[0]!.offsetHeight = 24;
    v.fitAddGroup();
    const fallback = byTag(add, 'button').find((b) => b.className === 'btn')!;
    expect([byClass(add, 'handles')[0]!.hidden, fallback.hidden, fallback.textContent]).toEqual([true, false, 'Add panel']);
    fallback.click();
    const items = byTag(byClass(v.shadowRoot as FakeElement, 'menu')[0]!, 'button');
    expect(items.map((b) => b.textContent)).toEqual(['main', 'sketch']);
    v.renderer = { ...v.renderer, bind() {}, refit() {}, dispose() {} };
    items[1]!.click();
    expect(Object.values((v.state as State).panels).map((p) => p!.panel)).toEqual(['main', 'main', 'sketch']);
  });

  it('hides the title of a panel header that repeats the label of the frame of the panel', async () => {
    const { scene } = dressedBroucke();
    const panels = {
      rotating: { ...scene.panels.main!, frame: 'rotating', label: 'rotating' },
      sketch: { ...scene.panels.main!, frame: 'rotating', label: 'sketch' },
    };
    const initial = {
      ...scene.initial,
      panels: { rotating: { panel: 'rotating' }, sketch: { panel: 'sketch' } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'rotating' }, b: { kind: 'panel', id: 'sketch' } },
    };
    const { v } = await live({}, JSON.stringify({ ...scene, panels, initial }));
    const titles = byClass(v.shadowRoot as FakeElement, 'pheader').map((h) => byClass(h, 't')[0]!);
    expect(titles.map((t) => [t.textContent, t.hidden])).toEqual([
      ['rotating', true],
      ['sketch', false],
    ]);
  });

  const titled = (title: string) => JSON.stringify({ ...dressedBroucke().scene, title });
  const titleOf = (v: { titleEl: { textContent: string } }) => v.titleEl.textContent;
  const loaded = (v: { scene: unknown }) => vi.waitFor(() => expect(v.scene).not.toBeNull());

  describe('theme', () => {
    it('takes a palette in place of the scene theme, and a custom property of the host over both', () => {
      const none = () => '';
      const scene = { background: '#102030', foreground: '#405060', grid: '#708090' };
      // the theme keeps the scene's own foreground and background, which the colors equal to them follow
      const own = { sceneForeground: '#405060', sceneBackground: '#102030' };
      expect(hostTheme(scene, null, none)).toEqual({ ...scene, ...own });
      expect(hostTheme(scene, 'sepia', none)).toEqual({ ...scene, ...own });
      expect(hostTheme(scene, 'dark', none)).toEqual({ background: '#050505', foreground: '#f2f2ef', grid: '#232320', ...own });
      expect(hostTheme(scene, 'light', none)).toEqual({ background: '#faf8f3', foreground: '#141413', grid: '#e3e0d8', ...own });
      const set = (p: string) => (p === '--tycho-grid' ? ' #ABC ' : '');
      expect(hostTheme(scene, 'light', set)).toEqual({ ...PALETTES.light, grid: '#aabbcc', ...own });
      expect(hostTheme(scene, null, set)).toEqual({ ...scene, grid: '#aabbcc', ...own });
      expect(themed('#405060', hostTheme(scene, 'dark', none))).toBe('#f2f2ef');
      expect(themed('#102030', hostTheme(scene, 'dark', none))).toBe('#050505');
      expect(themed('#123456', hostTheme(scene, 'dark', none))).toBe('#123456');
    });
    it('takes the color of sketches and pulls from the custom property --tycho-sketch of the host, and does not have one without it', () => {
      const scene = { background: '#102030', foreground: '#405060', grid: '#708090' };
      expect(hostTheme(scene, 'dark', (p) => (p === '--tycho-sketch' ? ' #0AF ' : ''))).toMatchObject({ ...PALETTES.dark, sketch: '#00aaff' });
      expect(hostTheme(scene, null, (p) => (p === '--tycho-sketch' ? '#123456' : ''))).toMatchObject({ ...scene, sketch: '#123456' });
      expect(hostTheme(scene, 'dark', () => '')).not.toHaveProperty('sketch');
    });
    it('takes the color of what the pointer or the keyboard touches from the custom property --tycho-accent-2 of the host', () => {
      const scene = { background: '#102030', foreground: '#405060', grid: '#708090' };
      const theme = hostTheme(scene, 'dark', (p) => (p === '--tycho-accent-2' ? ' #D6D3D1 ' : ''));
      expect(theme).toMatchObject({ ...PALETTES.dark, accent2: '#d6d3d1' });
      expect(controlsTokens(theme)).toMatchObject({ '--accent-2': '#d6d3d1', '--accent-2-text': '#d6d3d1', '--accent-2-tint': '#d6d3d129' });
      expect(hostTheme(scene, 'dark', () => '')).not.toHaveProperty('accent2');
    });
    it('reads a form of a color it cannot parse only through a canvas, and ignores what is not a color', () => {
      expect(cssColorHex('#AbCdEf')).toBe('#abcdef');
      expect(cssColorHex('')).toBeNull();
      expect(cssColorHex('rgb(1, 2, 3)')).toBeNull();
    });
    it('recolors a live viewer when the attribute changes, without loading the scene again', async () => {
      const { v, host } = await live();
      const { scene, geometry, store } = v;
      expect(host.style['--bg']).toBe(sceneThemeBackground(scene));
      const accent = host.style['--accent'];
      host.setAttribute('theme', 'light');
      v.attributeChangedCallback();
      expect(v.renderer.setTheme).toHaveBeenLastCalledWith(expect.objectContaining(PALETTES.light));
      expect(host.style['--bg']).toBe('#faf8f3');
      expect(host.style['--fg']).toBe('#141413');
      expect(host.style['--highlight']).toBe('#000000');
      expect(host.style['--accent']).toBe(accent);
      expect(v.dirty).toBe(true);
      host.setAttribute('theme', 'dark');
      v.attributeChangedCallback();
      expect(host.style['--bg']).toBe('#050505');
      host.removeAttribute('theme');
      v.attributeChangedCallback();
      expect(host.style['--bg']).toBe(sceneThemeBackground(scene));
      expect([v.scene, v.geometry, v.store]).toEqual([scene, geometry, store]);
      expect(v.geometry).toBe(geometry);
    });
    it('lets the custom properties of the host win, read when the attribute changes', async () => {
      const { v, host } = await live({ theme: 'dark' });
      g.getComputedStyle = () => ({ getPropertyValue: (p: string) => (p === '--tycho-background' ? '#123456' : '') });
      host.setAttribute('theme', 'light');
      v.attributeChangedCallback();
      expect(host.style['--bg']).toBe('#123456');
      expect(host.style['--fg']).toBe('#141413');
    });
    it('reads --tycho-accent-2 of the host again when the attribute changes', async () => {
      const { v, host } = await live({ theme: 'dark' });
      const touch = (p: string) => (p === '--tycho-accent-2' ? (host.getAttribute('theme') === 'light' ? '#57534e' : '#d6d3d1') : '');
      g.getComputedStyle = () => ({ getPropertyValue: touch });
      host.setAttribute('theme', 'light');
      v.attributeChangedCallback();
      expect([host.style['--accent-2'], host.style['--accent-2-text'], host.style['--accent-2-tint']]).toEqual(['#57534e', '#57534e', '#57534e29']);
      host.setAttribute('theme', 'dark');
      v.attributeChangedCallback();
      expect([host.style['--accent-2'], host.style['--accent-2-text'], host.style['--accent-2-tint']]).toEqual(['#d6d3d1', '#d6d3d1', '#d6d3d129']);
    });
    it('observes the attribute and does not need a scene to be set', () => {
      expect(TychoViewerElement.observedAttributes).toEqual(['theme', 'noexport']);
      expect(() => viewer({ theme: 'dark' }).v.attributeChangedCallback()).not.toThrow();
      expect(() => viewer({ noexport: '' }).v.attributeChangedCallback('noexport', null, '')).not.toThrow();
    });
  });

  describe('loading', () => {
    it('gives two viewers on one page the scene and the data of their own blocks', async () => {
      const { bytes } = dressedBroucke();
      const own = (title: string) => [block({ 'data-tycho': 'scene' }, titled(title)), block({ 'data-tycho': 'data' }, bytes)];
      const a = viewer({}, own('first')).v;
      const b = viewer({}, own('second')).v;
      a.connectedCallback();
      b.connectedCallback();
      await Promise.all([loaded(a), loaded(b)]);
      expect([titleOf(a), titleOf(b)]).toEqual(['first', 'second']);
    });
    it('prefers its own blocks to the attributes and to the blocks of an older page', async () => {
      const { bytes } = dressedBroucke();
      doc.body.append(block({ id: 'tycho-scene' }, titled('page')), block({ id: 'tycho-data' }, bytes));
      const { v } = viewer({ scene: '#tycho-scene', data: '#tycho-data' }, [
        block({ 'data-tycho': 'scene' }, titled('own')),
        block({ 'data-tycho': 'data' }, bytes),
      ]);
      v.connectedCallback();
      await loaded(v);
      expect(titleOf(v)).toBe('own');
    });
    it('falls back to the blocks with the old ids, with or without the selectors that older pages hold', async () => {
      const { bytes } = dressedBroucke();
      doc.body.append(block({ id: 'tycho-scene' }, titled('old page')), block({ id: 'tycho-data' }, bytes));
      for (const attributes of [{}, { scene: '#tycho-scene', data: '#tycho-data' }] as Record<string, string>[]) {
        const { v } = viewer(attributes);
        v.connectedCallback();
        await loaded(v);
        expect(titleOf(v)).toBe('old page');
      }
    });
    it('fetches the attributes that are URLs', async () => {
      const { bytes } = dressedBroucke();
      const files: Record<string, Uint8Array> = { 'https://x.test/a.tys': new TextEncoder().encode(titled('fetched')), './a.tyd': bytes };
      const fetched = vi.fn(async (url: string) => ({ ok: true, status: 200, arrayBuffer: async () => files[url]!.slice().buffer }));
      vi.stubGlobal('fetch', fetched);
      const { v } = viewer({ scene: 'https://x.test/a.tys', data: './a.tyd' });
      v.connectedCallback();
      await loaded(v);
      expect(titleOf(v)).toBe('fetched');
      expect(fetched).toHaveBeenCalledTimes(2);
    });
    it('shows the reason when a file is missing, and stays empty for a caller of load() when the page gives neither', async () => {
      const shown = (v: { statusEl: FakeElement }) => v.statusEl.textContent;
      vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
      const missing = viewer({ scene: 'a.tys', data: 'a.tyd' }).v;
      missing.connectedCallback();
      await vi.waitFor(() => expect(shown(missing)).toBe('the scene did not load: a.tys answered 404'));
      const selector = viewer({ scene: '#nope', data: '#nope' }).v;
      selector.connectedCallback();
      await vi.waitFor(() => expect(shown(selector)).toContain('the scene selector #nope does not match an element'));
      const half = viewer({}, [block({ 'data-tycho': 'scene' }, titled('half'))]).v;
      half.connectedCallback();
      await vi.waitFor(() => expect(shown(half)).toContain('the data is missing'));
      const empty = viewer().v;
      empty.connectedCallback();
      await Promise.resolve();
      expect(shown(empty)).toBe('loading…');
      expect(empty.loading).toBe(false);
    });
  });

  describe('the clock', () => {
    const steps = (v: { scene: Scene }) => v.scene.clock.frame_count;

    it('does not draw while the element is out of the viewport or the page is hidden', async () => {
      const raf = vi.fn(() => 7);
      g.requestAnimationFrame = raf;
      const { v } = await live();
      v.play();
      expect(v.raf).toBe(7);
      v.intersecting = false;
      v.syncShown();
      expect(v.raf).toBe(0);
      raf.mockClear();
      v.invalidate();
      expect(raf).not.toHaveBeenCalled();
      v.intersecting = true;
      doc.hidden = true;
      v.syncShown();
      v.invalidate();
      expect(raf).not.toHaveBeenCalled();
      doc.hidden = false;
      v.syncShown();
      expect(raf).toHaveBeenCalledTimes(1);
    });
    it('resumes from where it paused, however long the element was away', async () => {
      const { v } = await live();
      v.play();
      v.reached = 0.25 * steps(v);
      v.intersecting = false;
      v.syncShown();
      expect(v.playing).toBe(true);
      const before = performance.now();
      v.intersecting = true;
      v.syncShown();
      expect(v.anchor.index).toBeCloseTo(0.25 * steps(v));
      expect(v.anchor.time).toBeGreaterThanOrEqual(before);
    });
    it('resumes from a frame sought while away, rather than from the progress before it', async () => {
      const { v } = await live();
      v.play();
      v.reached = 0.25 * steps(v);
      v.intersecting = false;
      v.syncShown();
      v.seekFrame(5);
      v.intersecting = true;
      v.syncShown();
      expect(v.anchor.index).toBe(5);
    });
    it('plays on load with autoplay, and not without it', async () => {
      expect((await live({ autoplay: '' })).v.playing).toBe(true);
      expect((await live()).v.playing).toBe(false);
    });
    it('does not autoplay under reduced motion, keeps the first frame, and still plays on request', async () => {
      (window as unknown as Record<string, unknown>).matchMedia = (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' });
      for (const attributes of [{ autoplay: '' }, { kiosk: '' }] as Record<string, string>[]) {
        const { v } = await live(attributes);
        expect(v.playing).toBe(false);
        expect(v.store.frame).toBe(0);
        v.play();
        expect(v.playing).toBe(true);
        v.pause();
        expect(v.playing).toBe(false);
      }
    });
    it('reports false before a scene loads', () => {
      expect(viewer().v.playing).toBe(false);
    });
    it('carries the class minimal with the attribute, and keeps the scrubber and the speed menu, which a script of a page may set', async () => {
      const { v } = await live({ minimal: '' });
      expect(v.root.className).toBe('root minimal');
      expect(byClass(v.footer as unknown as FakeElement, 'scrub')).toHaveLength(1);
      expect(byClass(v.footer as unknown as FakeElement, 'speed')).toHaveLength(1);
      expect((await live()).v.root.className).toBe('root');
    });
    it('keeps the Add panel group and the icons of the panel headers under minimal="panels", for a slide on which panels are added by hand', async () => {
      expect((await live({ minimal: 'panels' })).v.root.className).toBe('root minimal keep-panels');
      expect((await live({ minimal: 'slide' })).v.root.className).toBe('root minimal slide');
      expect((await live({ minimal: 'panels slide' })).v.root.className).toBe('root minimal keep-panels slide');
      expect((await live({ minimal: 'controls' })).v.root.className).toBe('root minimal');
    });
    it('leaves the export capsule, its bar, and its note out of the footer under noexport, and follows a later change of the attribute', async () => {
      const exportParts = (v: any) => ['export', 'exportbar', 'why'].flatMap((c) => byClass(v.footer as FakeElement, c));
      const captions = (v: any) => byClass(v.footer as FakeElement, 'cap').map((c) => c.getAttribute('aria-label'));
      const plain = (await live()).v;
      expect(captions(plain)).toEqual(['Playback', 'View', 'Export']);
      expect(exportParts(plain).length).toBeGreaterThan(1);
      const { v, host } = await live({ noexport: '' });
      expect([captions(v), exportParts(v)]).toEqual([['Playback', 'View'], []]);
      host.removeAttribute('noexport');
      v.attributeChangedCallback('noexport', '', null);
      expect(captions(v)).toEqual(['Playback', 'View', 'Export']);
      expect(exportParts(v).map((e) => e.className)).toEqual(exportParts(plain).map((e) => e.className));
      host.setAttribute('noexport', '');
      v.attributeChangedCallback('noexport', null, '');
      expect([captions(v), exportParts(v), v.closeExport]).toEqual([['Playback', 'View'], [], null]);
      expect(typeof v.exportVideo).toBe('function');
    });
    it('cancels a running export when noexport removes its capsule, whose Cancel button is then gone', async () => {
      const g = globalThis as Record<string, unknown>;
      g.VideoEncoder = class {};
      g.VideoFrame = class {};
      try {
        const { v, host } = await live();
        let signal: AbortSignal | undefined;
        v.exportVideo = (options: { signal: AbortSignal }) => {
          signal = options.signal;
          return new Promise(() => undefined);
        };
        const footer = v.footer as FakeElement;
        byClass(footer, 'disclose')[0]!.click();
        byTag(footer, 'button')
          .find((b) => b.textContent === 'Start')!
          .click();
        expect(signal?.aborted).toBe(false);
        host.setAttribute('noexport', '');
        v.attributeChangedCallback('noexport', null, '');
        expect(signal?.aborted).toBe(true);
      } finally {
        delete g.VideoEncoder;
        delete g.VideoFrame;
      }
    });
    it('links a colorbar to its parameter input in kiosk mode too, so that a click on the bar of a kiosk page sets the eccentricity', async () => {
      const { v } = await live({ kiosk: '' });
      const bars: Colorbar[] = [{ label: 'eccentricity', gradient: 'linear-gradient(red, blue)', stops: [], lo: 0, hi: 1, marker: 0.5, band: null }];
      v.renderer = { ...v.renderer, colorbars: () => bars };
      const dom = v.panelDom.get('pulsating');
      v.syncBars('pulsating', dom);
      const grad = dom.barDom[0].grad;
      expect([grad.classList.contains('live'), grad.getAttribute('role'), grad.getAttribute('aria-label')]).toEqual([true, 'slider', 'eccentricity']);
    });
    it('writes the height of a panel header into a property that is not a color token, so that the header keeps its background', async () => {
      const { v } = await live();
      v.renderer = { ...v.renderer, setClearance: vi.fn() };
      const [pid, dom] = [...v.panelDom.entries()][0];
      dom.header.offsetHeight = 30;
      v.measureOverlay(pid, dom);
      const written = Object.keys(dom.host.style).filter((k) => k.startsWith('--'));
      expect(written.map((k) => dom.host.style[k])).toContain('30px');
      const tokens = controlsTokens(DEFAULT_THEME);
      expect(written.filter((k) => k in tokens)).toEqual([]);
      const css = readFileSync(new URL('../src/runtime/element.ts', import.meta.url), 'utf8');
      const background = /\.pheader \{[^}]*background: var\((--[\w-]+)\)/.exec(css)?.[1];
      expect(background !== undefined && background in tokens).toBe(true);
    });
  });

  describe('stages (rule `steps`)', () => {
    /** A live viewer of the dressed Broucke scene with three stages, at 0, a quarter, and a half of its loop. */
    async function staged(end?: 'stop', edit: (scene: Scene, L: number) => void = () => {}) {
      const { scene, bytes } = dressedBroucke();
      const L = loopSeconds(scene.clock);
      scene.steps = [
        { id: 'a', at: 0 },
        { id: 'b', at: L / 4 },
        { id: 'c', at: L / 2 },
      ];
      if (end !== undefined) scene.clock.end = end;
      edit(scene, L);
      const { v } = viewer();
      await v.load(JSON.stringify(scene), bytes);
      v.unsubscribe = v.store.subscribe((c: string) => v.onChange(c));
      v.onChange('state');
      v.renderer = { setTheme: vi.fn(), renderAt: () => new Map(), refitAll: () => undefined };
      v.dispatchEvent = vi.fn();
      v.syncShown();
      return { v, L, steps: scene.clock.frame_count };
    }
    it('seeks a time paused, between two frame indices, and names the stage at or before it', async () => {
      const { v, L, steps } = await staged();
      expect(v.steps.map((st: { id: string }) => st.id)).toEqual(['a', 'b', 'c']);
      v.seek(0.3 * L);
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(0.3 * L, 9);
      expect(v.store.frame).toBe(Math.floor(0.3 * steps));
      expect(v.currentStep).toBe('b');
      v.seek(-1);
      expect(v.currentStep).toBe('a');
    });
    it('goes to a stage by id or index, and refuses one it does not have', async () => {
      const { v, L } = await staged();
      v.goto('c');
      expect(v.time).toBeCloseTo(L / 2, 9);
      v.goto(1);
      expect(v.currentStep).toBe('b');
      expect(() => v.goto('nope')).toThrow(/step/);
      expect(() => v.goto(7)).toThrow(/step/);
    });
    it('plays to a stage and pauses on it, and fires tycho-stage there', async () => {
      const { v, L } = await staged();
      v.goto('a');
      v.playTo('c');
      expect(v.playing).toBe(true);
      v.tick(v.anchor.time + 1000 * L);
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(L / 2, 6);
      expect(v.dispatchEvent).toHaveBeenCalledTimes(1);
      expect(v.dispatchEvent.mock.calls[0][0].detail).toEqual({ id: 'c', index: 2, at: L / 2 });
    });
    it('steps with next and previous', async () => {
      const { v, L } = await staged();
      v.goto('a');
      expect(v.next()).toBe('b');
      v.tick(v.anchor.time + 1000 * L);
      expect(v.currentStep).toBe('b');
      expect(v.previous()).toBe('a');
      expect(v.time).toBe(0);
      v.goto('c');
      expect(v.next()).toBeNull();
    });
    it('holds the end of the loop under "end": "stop", rather than starting the next', async () => {
      const { v, L, steps } = await staged('stop');
      v.goto('c');
      v.play();
      v.tick(v.anchor.time + 5000 * L);
      expect(v.playing).toBe(false);
      expect(v.store.frame).toBe(steps - 1);
      expect(v.time).toBeCloseTo(L, 6);
    });
    it('plays again from the start once a clock with "end": "stop" holds its end', async () => {
      const { v, L } = await staged('stop');
      v.goto('c');
      v.play();
      v.tick(v.anchor.time + 5000 * L);
      expect(v.playing).toBe(false);
      v.play();
      v.tick(v.anchor.time + 100 * L);
      expect(v.playing).toBe(true);
      expect(v.time).toBeCloseTo(0.1 * L, 6);
    });
    it('plays to a stage from a later loop of playback, without jumping to it', async () => {
      const { v, L } = await staged();
      const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
      v.goto('a');
      v.play();
      // playback is in its third loop, at a tenth of it
      now.mockReturnValue(1000 + 2100 * L);
      v.tick(1000 + 2100 * L);
      v.playTo('c');
      v.tick(1000 + 2200 * L);
      expect(v.playing).toBe(true);
      expect(v.time).toBeCloseTo(0.2 * L, 6);
      v.tick(1000 + 2600 * L);
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(L / 2, 6);
      expect(v.dispatchEvent.mock.calls.at(-1)[0].detail).toEqual({ id: 'c', index: 2, at: L / 2 });
      now.mockRestore();
    });
    // a new anchor of playback is taken when the speed changes, when the viewer comes back into the viewport, and when it is put back on the page
    const anchoredAgain: [string, (v: any) => void][] = [
      [
        'the speed changes',
        (v) => {
          const speed = byTag(v.footer as unknown as FakeElement, 'select').find((s) => s.getAttribute('aria-label') === 'Playback speed')!;
          speed.value = '2';
          speed.dispatchEvent({ type: 'change' });
        },
      ],
      [
        'the viewer leaves the viewport and comes back',
        (v) => {
          v.intersecting = false;
          v.syncShown();
          v.intersecting = true;
          v.syncShown();
        },
      ],
      [
        'the viewer is taken out of the page and put back',
        (v) => {
          const renderer = { ...v.renderer, dispose() {} };
          v.renderer = renderer;
          v.disconnectedCallback();
          vi.stubGlobal(
            'ResizeObserver',
            class {
              observe() {}
              unobserve() {}
              disconnect() {}
            },
          );
          // start() makes a renderer, whose texture of a disc is drawn on a 2d canvas, and binds the panels to it
          const make = doc.createElement.bind(doc);
          vi.spyOn(doc, 'createElement').mockImplementation((tag: string) =>
            Object.assign(make(tag), { getContext: () => new Proxy({}, { get: () => () => undefined }) }),
          );
          vi.spyOn(PanelAreaRenderer.prototype, 'bind').mockImplementation(() => undefined);
          v.isConnected = true;
          v.connectedCallback();
          v.renderer = renderer;
        },
      ],
    ];
    for (const [what, anchorAgain] of anchoredAgain)
      it(`pauses at the stage of a playTo in the loop under way when ${what} after the clock wrapped`, async () => {
        const { v, L } = await staged();
        const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
        v.seek(0.9 * L);
        v.playTo('b');
        v.tick(1000 + 150 * L);
        expect(v.time).toBeCloseTo(0.05 * L, 6);
        now.mockReturnValue(1000 + 150 * L);
        anchorAgain(v);
        expect(v.playing).toBe(true);
        v.tick(1000 + 150 * L + 300 * L);
        expect(v.playing).toBe(false);
        expect(v.time).toBeCloseTo(L / 4, 6);
        expect(v.dispatchEvent.mock.calls.map((c: [CustomEvent]) => c[0].detail)).toEqual([{ id: 'b', index: 1, at: L / 4 }]);
        now.mockRestore();
      });
    it('seeks backward numeric action targets directly under "end": "stop"', async () => {
      const { v, L } = await staged('stop');
      v.runAction(0.75 * L, 0.25 * L);
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(0.25 * L, 6);
    });
    it('shows a stage behind the start of an action at once under "end": "stop", as it shows a time behind it', async () => {
      const { v } = await staged('stop');
      v.runAction('c', 'a');
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(0, 6);
    });
    it('a click on an action button goes to its start from anywhere, plays, and pauses at its target', async () => {
      const { v, L } = await staged(undefined, (scene, L) => scene.controls!.push({ kind: 'action', label: 'Replay', from: 'b', to: L / 2 }));
      v.seek(0.9 * L);
      byTag(v.varsEl as unknown as FakeElement, 'button')
        .find((b) => b.textContent === 'Replay')!
        .click();
      expect(v.playing).toBe(true);
      expect(v.time).toBeCloseTo(L / 4, 6);
      expect(v.currentStep).toBe('b');
      v.tick(v.anchor.time + 1000 * L);
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(L / 2, 6);
      // a time is not a stage, hence the viewer does not announce one
      expect(v.dispatchEvent).not.toHaveBeenCalled();
    });
    it('shows a control only while the timeline lies in its show_range (rule `control`), and keeps its place otherwise', async () => {
      const { v, L } = await staged(undefined, (scene, L) =>
        scene.controls!.push({ kind: 'action', label: 'Late', from: 0, to: 1, show_range: [L / 4, L / 2] }),
      );
      v.renderer = { ...v.renderer, connected: true, live: true, colorbars: () => [] };
      v.panelAreaSize = { w: 400, h: 300 };
      const late = byTag(v.varsEl as unknown as FakeElement, 'button').find((b) => b.textContent === 'Late')!;
      for (const [t, hidden] of [
        [0.1 * L, true],
        [0.25 * L, false],
        [0.4 * L, false],
        [0.6 * L, true],
      ] as const) {
        v.seek(t);
        v.draw();
        expect(late.classList.contains('out')).toBe(hidden);
        expect(late.hidden).toBe(false);
      }
    });
    it('writes the readout of a number slider with the decimals of its step, or else of a hundredth of its range', () => {
      expect(sliderDecimals(0.25, 2, 0.05)).toBe(2);
      expect(sliderDecimals(0, 10, 1)).toBe(0);
      expect(sliderDecimals(0, 1, 0.25)).toBe(2);
      expect(sliderDecimals(0.001, 0.01, 0.0005)).toBe(4);
      expect(sliderDecimals(0, 1)).toBe(2);
      expect(sliderDecimals(0.001, 0.01)).toBe(5);
      expect(sliderDecimals(0, 500)).toBe(0);
    });
  });

  describe('the frame rate and the event tycho-fps', () => {
    afterEach(() => vi.useRealTimers());

    /** A live, paused viewer with fake timers, a record of the events `tycho-fps` it fired, and a function that draws it at the time given. */
    async function metered(attributes: Record<string, string> = {}) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { v } = await live(attributes);
      v.renderer = { ...v.renderer, colorbars: () => [] };
      v.panelAreaSize = { w: 400, h: 300 };
      v.dispatchEvent = vi.fn();
      const root = byClass(v.shadowRoot as FakeElement, 'root')[0]!;
      const fps = byClass(root, 'fps')[0]!;
      /** The events `tycho-fps` fired since the last call. */
      const events = (): CustomEvent[] => {
        const fired = (v.dispatchEvent.mock.calls as [CustomEvent][]).map(([ev]) => ev).filter((ev) => ev.type === 'tycho-fps');
        v.dispatchEvent.mockClear();
        return fired;
      };
      /** Draws once on demand, as a move of a drag does, `ms` after the last draw. */
      const drag = (ms: number) => {
        vi.advanceTimersByTime(ms);
        v.invalidate();
        v.tick(performance.now());
      };
      return { v, fps, events, drag };
    }

    it('counts the draws of a drag outside playback, and fires tycho-fps when the text of the rate changes', async () => {
      const { v, fps, events, drag } = await metered();
      expect(v.store.playing).toBe(false);
      for (let i = 0; i < 51; i++) drag(20);
      expect(fps.textContent).toBe('51 fps');
      const fired = events();
      expect(fired.map((ev) => [ev.bubbles, ev.composed])).toContainEqual([true, true]);
      expect(fired.at(-1)!.detail).toEqual({ drawn: 51, late: 0, refresh: 20 });
      expect(fps.title).toBe('51 frames drawn in the last second, 0 of them late during playback, on a display refreshing about 50 times a second');
      // another draw at the same rate leaves the text, hence the event is not fired again
      drag(20);
      expect(events()).toEqual([]);
    });

    it('fires tycho-fps under minimal, which hides the rate', async () => {
      const { events, drag } = await metered({ minimal: '' });
      for (let i = 0; i < 51; i++) drag(20);
      expect(events().at(-1)!.detail).toMatchObject({ drawn: 51, late: 0 });
    });

    it('shows dashes and fires tycho-fps with null one second after the last draw, by one timer', async () => {
      const { fps, events, drag } = await metered();
      for (let i = 0; i < 51; i++) drag(20);
      events();
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(999);
      expect([fps.textContent, events()]).toEqual(['51 fps', []]);
      vi.advanceTimersByTime(1);
      expect(fps.textContent).toBe('–– fps');
      expect(fps.title).toBe('Frames drawn per second, counting every draw, e.g. during playback or a drag');
      expect(events().map((ev) => ev.detail)).toEqual([null]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not count a pause in a drag as a late draw', async () => {
      const { events, drag } = await metered();
      for (let i = 0; i < 25; i++) drag(20);
      drag(300);
      for (let i = 0; i < 25; i++) drag(20);
      // the pause of 300 ms lies in the last second, and it would be a late draw during playback
      expect(events().at(-1)!.detail).toMatchObject({ late: 0 });
    });

    it('counts the draws of a page over the viewer with countDraw, and a frame drawn by both of them once', async () => {
      const { v, fps, events, drag } = await metered();
      for (let i = 0; i < 51; i++) {
        vi.advanceTimersByTime(20);
        v.countDraw(performance.now());
      }
      expect(fps.textContent).toBe('51 fps');
      // the callbacks of requestAnimationFrame in one frame are given the same time
      for (let i = 0; i < 51; i++) {
        drag(20);
        v.countDraw(performance.now());
      }
      v.countDraw(performance.now() - 5);
      expect(fps.textContent).toBe('51 fps');
      expect(events().at(-1)!.detail).toEqual({ drawn: 51, late: 0, refresh: 20 });
    });
  });

  describe('the event tycho-input and setInput', () => {
    /** A live viewer of the dressed Broucke scene with a toggle, one colorbar over the eccentricity, and a record of the events it fired. */
    async function told() {
      const { scene } = dressedBroucke();
      scene.inputs = { ...scene.inputs, faint: { kind: 'toggle', default: false } };
      scene.controls = [...scene.controls!, { kind: 'toggle', input: 'faint', label: 'faint' }];
      const { v } = await live({}, JSON.stringify(scene));
      const bars: Colorbar[] = [{ label: 'eccentricity', gradient: 'linear-gradient(red, blue)', stops: [], lo: 0, hi: 1, marker: 0.5, band: null }];
      v.renderer = { ...v.renderer, colorbars: () => bars, refit() {}, bind() {}, dispose() {} };
      v.syncBars('pulsating', v.panelDom.get('pulsating'));
      v.dispatchEvent = vi.fn();
      const state = v.state as State;
      const stops = sliderStops({ scene, state, panel: state.panels.pulsating! }, v.geometry.sets, scene.controls![2] as Extract<Control, { kind: 'slider' }>);
      /** The details of the events `tycho-input` fired since the last call. */
      const events = (): unknown[] => {
        const fired = (v.dispatchEvent.mock.calls as [CustomEvent][]).map(([ev]) => ev).filter((ev) => ev.type === 'tycho-input');
        v.dispatchEvent.mockClear();
        return fired.map((ev) => ev.detail);
      };
      const root = byClass(v.shadowRoot as FakeElement, 'root')[0]!;
      const field = (label: string) => byClass(byClass(root, 'vars')[0]!, 'field').find((f) => byClass(f, 'k')[0]!.textContent === label)!;
      return { v, scene, stops, events, root, field };
    }

    it('tells the page of a value that a tab, a toggle, a slider, a colorbar, or a key of the slider set, and does not repeat a value', async () => {
      const { v, stops, events, field } = await told();
      expect(stops.length).toBeGreaterThan(2);
      const tab = (label: string) => byTag(field('family'), 'button').find((b) => b.textContent === label)!;
      tab('8').click();
      const [first] = v.dispatchEvent.mock.calls[0] as [CustomEvent];
      expect([first.type, first.bubbles, first.composed]).toEqual(['tycho-input', true, true]);
      expect(events()).toEqual([{ id: 'family', value: '8', panel: null }]);
      tab('8').click();
      expect(events()).toEqual([]);
      tab('7').click();
      expect(events()).toEqual([{ id: 'family', value: '7', panel: null }]);

      const box = byTag(field('faint'), 'input')[0]!;
      box.checked = true;
      box.dispatchEvent({ type: 'change' });
      expect(events()).toEqual([{ id: 'faint', value: true, panel: null }]);

      const range = byTag(field('eccentricity'), 'input')[0]!;
      range.value = '1';
      range.dispatchEvent({ type: 'input' });
      expect(events()).toEqual([{ id: 'e', value: stops[1], panel: null }]);

      const bar = v.panelDom.get('pulsating').barDom[0];
      v.setFromBar(bar, 0.37);
      expect(events()).toEqual([{ id: 'e', value: 0.37, panel: null }]);
      v.setFromBar(bar, 1);
      expect(events()).toEqual([{ id: 'e', value: 1, panel: null }]);
      v.setFromBar(bar, 1);
      expect(events()).toEqual([]);
      bar.grad.dispatchEvent({ type: 'keydown', key: 'Home' });
      expect(events()).toEqual([{ id: 'e', value: stops[0], panel: null }]);

      v.onKey({
        key: 'ArrowUp',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        preventDefault() {},
        stopPropagation() {},
        composedPath: () => [v],
      });
      expect(events()).toEqual([{ id: 'e', value: stops[1], panel: null }]);
      expect((v.state as State).inputs!.e).toBe(stops[1]);
    });

    it('names the shown panel of an input that is kept per panel', async () => {
      const { v, events, root } = await told();
      const select = byTag(byClass(byClass(root, 'panel')[1]!, 'pheader')[0]!, 'select')[0]!;
      select.value = 'inertial-m2';
      select.dispatchEvent({ type: 'change' });
      expect(events()).toEqual([{ id: 'frame', value: 'inertial-m2', panel: 'inertial' }]);
      expect((v.state as State).panels.pulsating!.inputs!.frame).toBe('rotating-pulsating');
    });

    it('tells the page of every input that the Reset scene button returned to its initial value', async () => {
      const { v, stops, events, root } = await told();
      v.setInput('e', stops[2]);
      v.setInput('frame', 'rotating', 'inertial');
      byTag(root, 'button')
        .find((b) => b.getAttribute('aria-label') === 'Reset scene')!
        .click();
      expect(events()).toEqual([
        { id: 'frame', value: 'barycentric-inertial', panel: 'inertial' },
        { id: 'e', value: 0, panel: null },
      ]);
    });

    it('sets a shared input and an input of a shown panel from the page, shows them in the controls, and does not fire the event', async () => {
      const { v, stops, events, field } = await told();
      v.setInput('e', stops[2]);
      v.setInput('family', '8');
      v.setInput('faint', true);
      v.setInput('frame', 'inertial-m1', 'pulsating');
      const state = v.state as State;
      expect(state.inputs).toEqual({ e: stops[2], family: '8', faint: true });
      expect([state.panels.pulsating!.inputs!.frame, state.panels.inertial!.inputs!.frame]).toEqual(['inertial-m1', 'barycentric-inertial']);
      expect(byTag(field('eccentricity'), 'output')[0]!.textContent).toBe(formatNumber(stops[2]!));
      expect(byTag(field('faint'), 'input')[0]!.checked).toBe(true);
      // a value between two members is kept as given, and the member nearest to it is shown
      v.setInput('e', (stops[0]! + stops[1]!) / 2);
      expect((v.state as State).inputs!.e).toBe((stops[0]! + stops[1]!) / 2);
      v.reset();
      expect((v.state as State).inputs).toEqual({});
      expect(events()).toEqual([]);
    });

    it('throws a TychoError, and keeps the state, for an input or a value that the scene does not have', async () => {
      const { v, events } = await told();
      const before = v.state;
      const rule = (set: () => void): string => {
        try {
          set();
        } catch (e) {
          return (e as { rule: string }).rule;
        }
        return 'no error';
      };
      expect(rule(() => v.setInput('nowhere', 1))).toBe('input');
      expect(rule(() => v.setInput('e', 'high'))).toBe('input');
      expect(rule(() => v.setInput('family', '9'))).toBe('input');
      expect(rule(() => v.setInput('frame', 'rotating'))).toBe('input-scope');
      expect(rule(() => v.setInput('frame', 'rotating', 'closed'))).toBe('input-scope');
      expect(v.state).toBe(before);
      expect(events()).toEqual([]);
      expect(rule(() => viewer().v.setInput('e', 0.1))).toBe('scene');
    });
  });

  describe('the camera keys of the timeline (rule `camera-keyframes`)', () => {
    it('a panel moved off its camera keys offers to follow them again, and F returns every panel to them', async () => {
      let off = true;
      const { v, host } = await live({ kiosk: '' });
      const renderer = { ...v.renderer, colorbars: () => [], offKeys: () => off, refit: vi.fn(), refitAll: vi.fn() };
      v.renderer = renderer;
      v.panelAreaSize = { w: 400, h: 300 };
      const [pid, dom] = [...v.panelDom.entries()][0];
      v.draw();
      expect(dom.follow.hidden).toBe(false);
      renderer.refit.mockImplementation(() => (off = false));
      dom.follow.click();
      expect(renderer.refit).toHaveBeenCalledWith(pid);
      v.draw();
      expect(dom.follow.hidden).toBe(true);
      off = true;
      v.draw();
      expect(dom.follow.hidden).toBe(false);
      renderer.refitAll.mockImplementation(() => (off = false));
      host.dispatchEvent({ type: 'keydown', key: 'f', stopPropagation() {}, preventDefault() {}, composedPath: () => [host] });
      expect(renderer.refitAll).toHaveBeenCalledTimes(1);
      v.draw();
      expect(dom.follow.hidden).toBe(true);
    });
  });

  describe('keys', () => {
    const press = (host: FakeElement, key: string, target: unknown = host, more: object = {}) => {
      const stopPropagation = vi.fn();
      const preventDefault = vi.fn();
      host.dispatchEvent({ type: 'keydown', key, stopPropagation, preventDefault, composedPath: () => [target], ...more });
      return { stopped: stopPropagation.mock.calls.length > 0, prevented: preventDefault.mock.calls.length > 0 };
    };

    it('do nothing when they are typed elsewhere on the page, since the viewer does not listen there', async () => {
      const onWindow = vi.spyOn(window, 'addEventListener');
      const { v } = await live();
      expect(doc.listening).not.toContain('keydown');
      expect(onWindow.mock.calls.map((c) => c[0])).not.toContain('keydown');
      const elsewhere = new FakeElement(doc as never, 'input');
      doc.body.appendChild(elsewhere);
      elsewhere.dispatchEvent({ type: 'keydown', key: 'k' });
      expect(v.playing).toBe(false);
    });
    it('that the viewer uses do not reach the page, and the other keys do', async () => {
      const { v, host } = await live();
      expect(press(host, 'k')).toEqual({ stopped: true, prevented: true });
      expect(v.playing).toBe(true);
      expect(press(host, ' ').stopped).toBe(true);
      expect(v.playing).toBe(false);
      expect(press(host, 'ArrowRight').stopped).toBe(true);
      expect(v.store.frame).toBe(1);
      expect(press(host, 'f').stopped).toBe(true);
      expect(press(host, 'ArrowUp').stopped).toBe(true);
      for (const key of ['n', 'b', 'Escape', 'PageDown', 'Tab']) expect(press(host, key), key).toEqual({ stopped: false, prevented: false });
      expect(press(host, 'k', host, { metaKey: true }).stopped).toBe(false);
    });
    it('reach the page when the scene gives the key nothing to do', async () => {
      const { text, bytes } = dressedBroucke();
      const scene = { ...JSON.parse(text), controls: [] };
      const { v, host } = viewer();
      await v.load(JSON.stringify(scene), bytes);
      for (const key of ['ArrowUp', 'ArrowRight', ' ']) expect(press(host, key).stopped, key).toBe(false);
      expect(press(host, 'f').stopped).toBe(true);
    });
    it('that a focused control takes do not reach the page, and the viewer acts on the others, so that 0 rewinds after a click on a tab', async () => {
      const { v, host } = await live();
      const range = new FakeElement(doc as never, 'input');
      range.type = 'range';
      expect(press(host, 'ArrowRight', range)).toEqual({ stopped: true, prevented: false });
      expect(v.store.frame).toBe(0);
      const button = new FakeElement(doc as never, 'button');
      expect(press(host, ' ', button)).toEqual({ stopped: true, prevented: false });
      expect(press(host, 'Enter', button).stopped).toBe(true);
      expect(v.playing).toBe(false);
      // a tab of a control is a button, and a key that a button does not take acts on the viewer
      expect(press(host, 'k', button)).toEqual({ stopped: true, prevented: true });
      expect(v.playing).toBe(true);
      press(host, 'k', button);
      expect(v.playing).toBe(false);
      v.store.setFrame(5);
      expect(press(host, '0', button)).toEqual({ stopped: true, prevented: true });
      expect(v.store.frame).toBe(0);
      expect(press(host, 'n', button).stopped).toBe(false);
    });
    it('know what each form control takes', () => {
      expect(controlUsesKey('INPUT', 'range', 'PageUp')).toBe(true);
      expect(controlUsesKey('INPUT', 'range', 'n')).toBe(false);
      expect(controlUsesKey('INPUT', 'checkbox', ' ')).toBe(true);
      expect(controlUsesKey('INPUT', 'checkbox', 'ArrowLeft')).toBe(false);
      expect(controlUsesKey('INPUT', 'number', 'n')).toBe(true);
      expect(controlUsesKey('SELECT', 'select-one', 'n')).toBe(true);
      expect(controlUsesKey('SELECT', 'select-one', 'Tab')).toBe(false);
      expect(controlUsesKey('TEXTAREA', 'textarea', 'n')).toBe(true);
    });
    it('reach a focusable element that does not take focus on load, and that keeps a tabindex of the page', async () => {
      const { v } = await live();
      expect(v.tabIndex).toBe(0);
      expect(doc.activeElement).toBeNull();
      const kept = viewer({ tabindex: '-1' }).v;
      kept.connectedCallback();
      expect(kept.tabIndex).toBeUndefined();
    });
  });

  it('keeps the pole-zero pad when the viewer leaves the page and comes back, and builds one pad per load', async () => {
    const c = loadCorpus('complex-domains');
    const text = JSON.stringify({ ...c.scene, controls: [{ kind: 'points_2d', input: 'poles', secondary_input: 'zeros', label: 'Poles and zeros' }] });
    const bytes = new Uint8Array(readFileSync(new URL('../../spec/conformance/complex-domains/data.tyd', import.meta.url)));
    const { v } = viewer();
    await v.load(text, bytes);
    const pads = () => byClass(v.shadowRoot as FakeElement, 'picker').length;
    expect([v.statusEl.hidden, pads()]).toEqual([true, 1]);
    v.disconnectedCallback();
    v.connectedCallback();
    expect(pads()).toBe(1);
    await v.load(text, bytes);
    expect(pads()).toBe(1);
  });

  it('inherits the font of the host in the chrome, with a fixed size for legibility', () => {
    const css = readFileSync(new URL('../src/runtime/element.ts', import.meta.url), 'utf8');
    expect(css).toMatch(/:host \{[^}]*font-family: inherit;[^}]*font-size: 13px;/);
    expect(css).toMatch(/:host \{[^}]*text-align: left;/);
    expect(css).not.toMatch(/ui-monospace|Helvetica/);
  });
});

/** The background of the chrome for a scene without a `theme` attribute. */
function sceneThemeBackground(scene: Scene): string {
  return controlsTokens({ ...DEFAULT_THEME, ...(scene.theme ?? {}) })['--bg']!;
}

it('the runtime does not use innerHTML', () => {
  for (const f of ['element.ts', 'icons.ts', 'readouts.ts', 'state.ts', 'colors.ts']) {
    expect(readFileSync(new URL(`../src/runtime/${f}`, import.meta.url), 'utf8')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  }
});
