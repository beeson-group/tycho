import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlsTokens, DEFAULT_THEME, PALETTES } from '../src/runtime/colors';
import { oncePerFrame, TychoViewerElement } from '../src/runtime/element';
import { sliderDecimals } from '../src/runtime/readouts';
import { GeometryCache } from '../src/runtime/geometry';
import { PanelAreaRenderer } from '../src/runtime/renderer';
import {
  colorbarLink,
  formatNumber,
  historyKey,
  fpsText,
  FrameMeter,
  keyAction,
  readoutPieces,
  readoutText,
  sliderStops,
  barEnds,
  barValue,
} from '../src/runtime/readouts';
import { type Colorbar } from '../src/runtime/overlay';
import { loopSeconds } from '../src/evaluate/timeline';
import { withAdd, withDrop } from '../src/runtime/state';
import type { Control, Readout, Scene, State } from '../src/scene';
import { validate } from '../src/validate';
import { loadCorpus } from './corpus';
import { byClass, byTag, FakeDocument, FakeElement, installDom } from './dom-shim';

describe('readout tiles', () => {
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
  it('counts the frames presented in the last second, with the late ones and the refresh interval', () => {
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

  it('turn the view of an 3d camera by 90 degrees with Shift on a German or an Italian keyboard, on which the two keys then give ":" and ";"', () => {
    expect(keyAction(':', true, 480, 'Period')).toEqual({ kind: 'turn', degrees: 90 });
    expect(keyAction(';', true, 480, 'Comma')).toEqual({ kind: 'turn', degrees: -90 });
  });

  it('take the side of an axis from Shift alone, so that Caps Lock does not change it', () => {
    expect(keyAction('X', false, 480)).toEqual({ kind: 'view', axis: 'x', sign: 1 });
    expect(keyAction('z', true, 480)).toEqual({ kind: 'view', axis: 'z', sign: -1 });
  });
});

function subscribeAsStartDoes(v: { unsubscribe: unknown; store: { subscribe(f: (c: string) => void): unknown }; onChange(c: string): void }): void {
  v.unsubscribe = v.store.subscribe((c) => v.onChange(c));
  v.onChange('state');
}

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
  it('takes the value under the pointer, clamped to the bar, as a range input does', () => {
    expect(barValue(0, 0.5, 0.45)).toBe(0.225);
    expect(barValue(0.2, 1, 0.5)).toBeCloseTo(0.6, 15);
    expect(barValue(0.2, 1, -3)).toBe(0.2);
    expect(barValue(0.2, 1, 7)).toBe(1);
    expect(barValue(3, 3, 0.4)).toBe(3);
  });
  it('writes the two ends of a bar with one count of decimals, at least two, and as many as show three digits and their difference', () => {
    for (const hi of [9.999, 10, 10.001]) expect(barEnds(0, hi)).toEqual(['0.00', '10.00']);
    expect(barEnds(0, 1)).toEqual(['0.00', '1.00']);
    expect(barEnds(0, 0)).toEqual(['0.00', '0.00']);
    expect(barEnds(-5, 12)).toEqual(['−5.00', '12.00']);
    expect(barEnds(0, 259200)).toEqual(['0.00', '259200.00']);
    expect(barEnds(0, 0.9)).toEqual(['0.000', '0.900']);
    expect(barEnds(0, 2e-8)).toEqual(['0.00', '2.00e−8']);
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

  async function live(attributes: Record<string, string> = {}, text = dressedBroucke().text) {
    const { bytes } = dressedBroucke();
    const { v, host } = viewer(attributes);
    await v.load(text, bytes);
    subscribeAsStartDoes(v);
    v.renderer = {
      connected: true,
      live: true,
      release() {},
      onChange() {},
      setTheme: vi.fn(),
      renderAt: () => new Map(),
      refitAll: () => undefined,
      flightOf: () => null,
      plane: () => null,
    };
    v.syncShown();
    return { v, host };
  }

  const titled = (title: string) => JSON.stringify({ ...dressedBroucke().scene, title });
  const titleOf = (v: { titleEl: { textContent: string } }) => v.titleEl.textContent;
  const loaded = (v: { scene: unknown }) => vi.waitFor(() => expect(v.scene).not.toBeNull());

  describe('theme', () => {
    it('recolors a live viewer when the attribute changes, without loading the scene again', async () => {
      const { v, host } = await live();
      const { scene, geometry, store } = v;
      expect(host.style['--bg']).toBe(sceneThemeBackground(scene));
      host.setAttribute('theme', 'light');
      v.attributeChangedCallback();
      expect(v.renderer.setTheme).toHaveBeenLastCalledWith(expect.objectContaining(PALETTES.light));
      expect(host.style['--bg']).toBe('#faf8f3');
      expect(host.style['--fg']).toBe('#141413');
      expect(host.style['--highlight']).toBe('#141413');
      expect(host.style['--accent']).toBe('#141413');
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
    it('falls back to the blocks with the old ids, with or without the selectors that older pages have', async () => {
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

    it('does not paint while the element is out of the viewport or the page is hidden', async () => {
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
  });

  describe('stages (rule `steps`)', () => {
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
      subscribeAsStartDoes(v);
      v.renderer = { setTheme: vi.fn(), renderAt: () => new Map(), refitAll: () => undefined, flightOf: () => null, plane: () => null };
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
    it('shows the frame index with the count of digits of the frame count', async () => {
      const { v, steps } = await staged(undefined, (scene) => {
        scene.clock.frame_count = 720;
      });
      v.renderer = { ...v.renderer, connected: true, live: true, colorbars: () => [] };
      v.panelAreaSize = { w: 400, h: 300 };
      const shown = (index: number) => {
        v.seekFrame(index);
        v.draw();
        return byClass(v.footer as unknown as FakeElement, 'frame')[0]!.textContent;
      };
      expect([0, 5, steps - 1].map(shown)).toEqual(['000 / 720', '005 / 720', '719 / 720']);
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
    it('reaches the next step where rounding places the step just below a whole frame index', async () => {
      const { v } = await staged(undefined, (scene) => {
        scene.clock.frame_count = 47337120;
        scene.clock.seconds = 900.0136892539357;
        scene.steps = [
          { id: 'a', at: 1.7008898015058178 },
          { id: 'b', at: 12.624914442162902 },
          { id: 'c', at: 20 },
        ];
      });
      v.seek(0);
      for (const { id, at } of v.steps) {
        expect(v.next()).toBe(id);
        v.tick(v.anchor.time + 1000 * at);
        expect([v.playing, v.currentStep]).toEqual([false, id]);
        expect(v.time).toBeCloseTo(at, 9);
      }
    });
    it('shows the next step at once, paused, and fires tycho-step, when next is called while the clock plays', async () => {
      const { v, L } = await staged();
      v.goto('a');
      v.play();
      expect(v.next()).toBe('b');
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(L / 4, 6);
      expect(v.currentStep).toBe('b');
      expect(v.dispatchEvent.mock.calls.at(-1)[0].detail).toEqual({ id: 'b', index: 1, at: L / 4 });
      expect(v.next()).toBe('c');
      expect(v.playing).toBe(true);
      expect(v.next()).toBe('c');
      expect(v.playing).toBe(false);
      expect(v.time).toBeCloseTo(L / 2, 6);
      expect(v.next()).toBeNull();
    });
    it('fires tycho-step-choose once at each press of a step button and each choice in the list, and not by playback, goto, next, previous, or seek', async () => {
      const { v, L } = await staged();
      const chosen = () => v.dispatchEvent.mock.calls.filter(([e]: [Event]) => e.type === 'tycho-step-choose').map(([e]: [CustomEvent]) => e.detail);
      const { prev, next, select } = v.stepsCap;
      v.goto('a');
      v.next();
      v.next();
      v.previous();
      v.seek(0);
      v.playTo('c');
      v.tick(v.anchor.time + 1000 * L);
      expect(v.currentStep).toBe('c');
      expect(chosen()).toEqual([]);
      v.goto('a');
      next.click();
      expect([v.playing, v.currentStep]).toEqual([true, 'a']);
      expect(chosen()).toEqual([{ id: 'b' }]);
      v.tick(v.anchor.time + 1000 * L);
      expect([v.playing, v.currentStep]).toEqual([false, 'b']);
      expect(chosen()).toEqual([{ id: 'b' }]);
      prev.click();
      select.value = 'c';
      select.dispatchEvent({ type: 'change' });
      expect(chosen()).toEqual([{ id: 'b' }, { id: 'a' }, { id: 'c' }]);
      next.click();
      expect(chosen()).toHaveLength(3);
    });
    it('stays at the end of the loop under "end": "stop", rather than starting the next', async () => {
      const { v, L, steps } = await staged('stop');
      v.goto('c');
      v.play();
      v.tick(v.anchor.time + 5000 * L);
      expect(v.playing).toBe(false);
      expect(v.store.frame).toBe(steps - 1);
      expect(v.time).toBeCloseTo(L, 6);
    });
    it('plays again from the start once a clock with "end": "stop" is at its end', async () => {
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

  describe('the event tycho-input and setInput', () => {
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
      const events = (): unknown[] => {
        const fired = (v.dispatchEvent.mock.calls as [CustomEvent][]).map(([ev]) => ev).filter((ev) => ev.type === 'tycho-input');
        v.dispatchEvent.mockClear();
        return fired.map((ev) => ev.detail);
      };
      const root = byClass(v.shadowRoot as FakeElement, 'root')[0]!;
      const field = (label: string) => byClass(byClass(root, 'vars')[0]!, 'field').find((f) => byClass(f, 'k')[0]!.textContent === label)!;
      const slider = () =>
        byTag(byClass(root, 'vars')[0]!, 'tycho-slider')[0]! as unknown as Omit<FakeElement, 'value'> & { value: number; format: (i: number) => string };
      return { v, scene, stops, events, root, field, slider };
    }

    it('tells the page of a value that a tab, a toggle, a slider, a colorbar, or a key of the slider set, and does not repeat a value', async () => {
      const { v, stops, events, field, slider } = await told();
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

      const range = slider();
      range.value = 1;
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
      const { v, stops, events, field, slider } = await told();
      v.setInput('e', stops[2]);
      v.setInput('family', '8');
      v.setInput('faint', true);
      v.setInput('frame', 'inertial-m1', 'pulsating');
      const state = v.state as State;
      expect(state.inputs).toEqual({ e: stops[2], family: '8', faint: true });
      expect([state.panels.pulsating!.inputs!.frame, state.panels.inertial!.inputs!.frame]).toEqual(['inertial-m1', 'barycentric-inertial']);
      expect(slider().format(slider().value)).toBe(formatNumber(stops[2]!));
      expect(byTag(field('faint'), 'input')[0]!.checked).toBe(true);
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
      expect(press(host, 'k', button)).toEqual({ stopped: true, prevented: true });
      expect(v.playing).toBe(true);
      press(host, 'k', button);
      expect(v.playing).toBe(false);
      v.store.setFrame(5);
      expect(press(host, '0', button)).toEqual({ stopped: true, prevented: true });
      expect(v.store.frame).toBe(0);
      expect(press(host, 'n', button).stopped).toBe(false);
    });
    it('read Ctrl+Z and Cmd+Z as undo, Ctrl+Shift+Z, Cmd+Shift+Z, and Ctrl+Y as redo, and no other chord of these keys', () => {
      const read = (key: string, ...held: ('ctrl' | 'meta' | 'shift' | 'alt')[]) =>
        historyKey(key, held.includes('ctrl'), held.includes('meta'), held.includes('shift'), held.includes('alt'));
      expect([read('z', 'ctrl'), read('z', 'meta'), read('Z', 'ctrl')]).toEqual(['undo', 'undo', 'undo']);
      expect([read('z', 'ctrl', 'shift'), read('Z', 'meta', 'shift'), read('y', 'ctrl'), read('Y', 'ctrl')]).toEqual(['redo', 'redo', 'redo', 'redo']);
      expect([read('z'), read('z', 'shift'), read('y'), read('z', 'ctrl', 'alt'), read('z', 'ctrl', 'meta')]).toEqual([null, null, null, null, null]);
      expect([read('y', 'meta'), read('y', 'ctrl', 'shift'), read('x', 'ctrl'), read('Escape', 'ctrl')]).toEqual([null, null, null, null]);
    });
  });
});

function sceneThemeBackground(scene: Scene): string {
  return controlsTokens({ ...DEFAULT_THEME, ...(scene.theme ?? {}) })['--bg']!;
}

it('the runtime does not use innerHTML', () => {
  for (const f of ['element.ts', 'icons.ts', 'readouts.ts', 'state.ts', 'colors.ts']) {
    expect(readFileSync(new URL(`../src/runtime/${f}`, import.meta.url), 'utf8')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  }
});
