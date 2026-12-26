import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArrayInput } from '../src/container';
import { TychoError } from '../src/errors';
import { TychoViewerElement } from '../src/runtime/element';
import { loopSeconds } from '../src/runtime/readouts';
import type { Scene } from '../src/scene';
import { byClass, byTag, FakeDocument, FakeElement, installDom } from './dom-shim';
import { baseScene, encodeTyd } from './helpers';

const arrays = (n = 3): Record<string, ArrayInput> => ({
  off: Uint32Array.of(0, n),
  pos: { data: Float64Array.from({ length: 3 * n }, (_, i) => (i % 3 === 0 ? i / 3 : 0)), shape: [n, 3] },
  time: Float64Array.from({ length: n }, (_, i) => i),
});

const tyd = (): Uint8Array =>
  encodeTyd([
    { name: 'off', dtype: 'uint32', shape: [2], values: [0, 3] },
    { name: 'pos', dtype: 'float64', shape: [3, 3], values: [0, 0, 0, 1, 0, 0, 2, 0, 0] },
    { name: 'time', dtype: 'float64', shape: [3], values: [0, 1, 2] },
  ]);

function scene(over: Partial<Scene> = {}): Scene {
  const base = baseScene();
  return {
    ...base,
    title: 'first',
    clock: { ...base.clock, frame_count: 8 },
    inputs: { faint: { kind: 'toggle', default: false } },
    controls: [{ kind: 'playback' }, { kind: 'toggle', input: 'faint', label: 'Faint' }],
    panels: { main: base.panels.main!, side: { ...base.panels.main!, label: 'Side' } },
    ...over,
  };
}

const rejection = async (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'no error',
    (e: unknown) => e,
  );

describe('a viewer shown arrays from memory, under a DOM stand-in', () => {
  let doc: FakeDocument;
  let uninstall: () => void;
  beforeEach(() => {
    ({ doc, uninstall } = installDom() as { doc: FakeDocument; uninstall: () => void });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    uninstall();
  });

  function viewer() {
    const host = new FakeElement(doc as never, 'tycho-viewer');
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
    return v;
  }

  function attach(v: any) {
    v.unsubscribe = v.store.subscribe((c: string) => v.onChange(c));
    v.onChange('state');
    v.renderer = {
      connected: true,
      live: true,
      release() {},
      onChange() {},
      dispose() {},
      bind: vi.fn(),
      setClearance() {},
      setTheme() {},
      setScene: vi.fn(),
      refit() {},
      renderAt: () => new Map(),
      flightOf: () => null,
    };
    return v.renderer as { setScene: ReturnType<typeof vi.fn>; bind: ReturnType<typeof vi.fn> };
  }

  async function shown(first: Scene | string = scene()) {
    const v = viewer();
    await v.loadArrays(first, arrays());
    return { v, renderer: attach(v) };
  }

  const panelTitles = (v: any) => byClass(v.shadowRoot as FakeElement, 'pheader').map((h) => byClass(h, 't')[0]!.textContent);

  it('shows a scene given as an object or as its JSON text, in its initial state', async () => {
    for (const given of [scene(), JSON.stringify(scene())]) {
      const { v } = await shown(given);
      expect(v.scene.title).toBe('first');
      expect(v.sceneText).toBe(JSON.stringify(scene()));
      expect(v.state).toEqual(scene().initial);
      expect(v.statusEl.hidden).toBe(true);
      expect(v.titleEl.textContent).toBe('first');
      expect(panelTitles(v)).toEqual(['main']);
      expect(v.geometry.sets.get('s').count(0)).toBe(3);
    }
  });

  it('does not find a trajectory while it was never attached and does not show a scene', () => {
    expect(viewer().trajectoryAt(10, 10, ['s'])).toBeNull();
  });

  it('reads the arrays where they are', async () => {
    const given = arrays();
    const { v } = await shown();
    await v.loadArrays(scene(), given);
    expect(v.geometry.data.array('time').data).toBe(given.time);
    expect(v.geometry.data.array('pos').data).toBe((given.pos as { data: Float64Array }).data);
  });

  it('rejects an invalid scene or invalid arrays with a TychoError, and keeps the scene, the state, and the panels shown before', async () => {
    const { v, renderer } = await shown();
    v.store.setFrame(5);
    v.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    const before = { scene: v.scene, text: v.sceneText, geometry: v.geometry, state: v.state, hosts: byClass(v.shadowRoot as FakeElement, 'panel') };
    const cases: [unknown, unknown, string][] = [
      ['{', arrays(), 'scene'],
      [undefined, arrays(), 'scene'],
      [{ ...scene(), format: 'other' }, arrays(), 'scene'],
      [{ ...scene(), panels: {} }, arrays(), 'state'],
      [scene({ title: 'second' }), { ...arrays(), pos: new Float64Array(9) }, 'trajectory-set'],
      [scene(), { ...arrays(), time: Float64Array.of(0, 2, 1) }, 'monotone-clock-channel'],
      [scene(), { ...arrays(), time: [0, 1, 2] }, 'array-dtype'],
      [scene(), null, 'container'],
    ];
    for (const [s, a, rule] of cases) {
      const e = await rejection(v.loadArrays(s, a));
      expect(e, `${rule}: ${String(e)}`).toBeInstanceOf(TychoError);
      expect((e as TychoError).rule).toBe(rule);
    }
    for (const [a, rule] of [
      [{ off: Uint32Array.of(0, 1) }, 'two-samples'],
      [{ time: Float64Array.of(0, 1) }, 'trajectory-set'],
      [{ time: [0, 1, 2] }, 'array-dtype'],
    ] as const) {
      const e = await rejection(v.updateArrays(a));
      expect(e, `${rule}: ${String(e)}`).toBeInstanceOf(TychoError);
      expect((e as TychoError).rule).toBe(rule);
    }
    expect(v.scene).toBe(before.scene);
    expect(v.sceneText).toBe(before.text);
    expect(v.geometry).toBe(before.geometry);
    expect(v.state).toBe(before.state);
    expect(v.store.frame).toBe(5);
    expect(byClass(v.shadowRoot as FakeElement, 'panel')).toEqual(before.hosts);
    expect(v.statusEl.hidden).toBe(true);
    expect(renderer.setScene).not.toHaveBeenCalled();
  });

  it('keeps the state, the frame index, the playing clock, and the controls across calls with the text of the scene shown', async () => {
    const { v, renderer } = await shown();
    v.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    v.store.setFrame(5);
    v.play();
    const before = { scene: v.scene, state: v.state, footer: [...v.footer.children], hosts: byClass(v.shadowRoot as FakeElement, 'panel') };
    await v.loadArrays(JSON.stringify(scene()), arrays(6), { keepView: true });
    expect(v.scene).toBe(before.scene);
    expect(v.state).toBe(before.state);
    expect(v.store.frame).toBe(5);
    expect(v.playing).toBe(true);
    expect(v.footer.children).toEqual(before.footer);
    expect(byClass(v.shadowRoot as FakeElement, 'panel')).toEqual(before.hosts);
    expect(v.geometry.sets.get('s').count(0)).toBe(6);
    expect(renderer.setScene).toHaveBeenLastCalledWith(v.scene, v.geometry, true);
    await v.loadArrays(scene(), arrays());
    expect(renderer.setScene).toHaveBeenLastCalledWith(v.scene, v.geometry, false);
  });

  it('keeps the controls and the panels of a scene that differs only in its trajectory sets and in the layers of its panels', async () => {
    const { v, renderer } = await shown();
    v.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    v.store.setFrame(5);
    v.play();
    const before = { footer: [...v.footer.children], vars: [...v.varsEl.children], hosts: byClass(v.shadowRoot as FakeElement, 'panel') };
    const next = scene();
    next.trajectory_sets.t = { ...next.trajectory_sets.s! };
    next.panels.main = { ...next.panels.main!, layers: [...next.panels.main!.layers, { kind: 'label', text: 'two', at: { screen: [0.1, 0.1] } } as never] };
    await v.loadArrays(next, arrays(4), { keepView: true });
    expect(v.scene.panels.main.layers).toHaveLength(2);
    expect(v.state).toEqual({
      inputs: { faint: true },
      clock: { channel: 'time' },
      panels: { p1: { panel: 'main', inputs: {} } },
      layout: { kind: 'panel', id: 'p1' },
    });
    expect(v.store.frame).toBe(5);
    expect(v.playing).toBe(true);
    expect(v.footer.children).toEqual(before.footer);
    expect(v.varsEl.children).toEqual(before.vars);
    expect(byClass(v.shadowRoot as FakeElement, 'panel')).toEqual(before.hosts);
    expect(renderer.bind).not.toHaveBeenCalled();
    expect(renderer.setScene).toHaveBeenLastCalledWith(v.scene, v.geometry, true);
  });

  const relabeled = () => {
    const base = scene();
    return scene({ panels: { main: base.panels.main!, side: { ...base.panels.main!, label: 'Side, 2 periods' } } });
  };
  it.each([
    ['a new panel label', relabeled],
    ['new seconds of the clock', () => scene({ clock: { ...scene().clock, seconds: 12 } })],
    ['a new title', () => scene({ title: 'second' })],
  ])('writes %s in place, and keeps the panels, the top bar, and the footer', async (change, next) => {
    const { v } = await shown();
    v.store.update((s: any) => ({
      ...s,
      panels: { p1: { panel: 'main', inputs: {} }, p2: { panel: 'side', inputs: {} } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    }));
    v.store.setFrame(5);
    v.play();
    const nodes = () => [...byClass(v.shadowRoot as FakeElement, 'panel'), ...v.footer.children, ...v.varsEl.children, v.addButton];
    const before = nodes();
    v.openMenu(v.addButton, [{ label: 'Split', run() {} }]);
    await v.loadArrays(next(), arrays(), { keepView: true });
    expect(v.menu === null).toBe(change === 'a new panel label');
    const after = nodes();
    expect(after).toHaveLength(before.length);
    after.forEach((node, i) => expect(node).toBe(before[i]));
    expect(v.scene).toEqual(next());
    expect(v.titleEl.textContent).toBe(next().title);
    expect(panelTitles(v)).toEqual(['main', next().panels.side!.label]);
    v.closeMenu(false);
    (v.addButton as FakeElement).click();
    expect(byTag(byClass(v.shadowRoot as FakeElement, 'menu')[0]!, 'button').map((b) => b.textContent)).toEqual(['main', next().panels.side!.label]);
    expect(v.playing).toBe(true);
  });

  it('hides an empty panel label, and shows the label that is written later in its place', async () => {
    const base = scene();
    const labeled = (label: string) => scene({ panels: { main: base.panels.main!, side: { ...base.panels.main!, label } } });
    const { v } = await shown(labeled(''));
    v.store.update((s: any) => ({
      ...s,
      panels: { p1: { panel: 'main', inputs: {} }, p2: { panel: 'side', inputs: {} } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    }));
    const shownTitles = () => byClass(v.shadowRoot as FakeElement, 'pheader').map((h) => (byClass(h, 't')[0]!.hidden ? null : byClass(h, 't')[0]!.textContent));
    expect(shownTitles()).toEqual(['main', null]);
    await v.loadArrays(labeled('Side'), arrays(), { keepView: true });
    expect(shownTitles()).toEqual(['main', 'Side']);
  });

  it('builds the controls again for a scene that differs elsewhere, and repairs the kept state against it', async () => {
    const { v } = await shown();
    v.store.update((s: any) => ({
      inputs: { faint: true },
      clock: s.clock,
      panels: { p1: { panel: 'main', inputs: {} }, p2: { panel: 'side', inputs: {} } },
      layout: { kind: 'split', dir: 'row', ratio: 0.3, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    }));
    v.store.setFrame(5);
    expect(panelTitles(v)).toEqual(['main', 'Side']);
    const footer = [...v.footer.children];
    const base = scene();
    const next = scene({
      title: 'second',
      inputs: {},
      controls: [{ kind: 'playback' }],
      panels: { main: base.panels.main! },
      clock: { ...base.clock, frame_count: 4 },
    });
    await v.loadArrays(next, arrays());
    expect(v.titleEl.textContent).toBe('second');
    expect(v.state).toEqual({ inputs: {}, clock: { channel: 'time' }, panels: { p1: { panel: 'main', inputs: {} } }, layout: { kind: 'panel', id: 'p1' } });
    expect(panelTitles(v)).toEqual(['main']);
    expect(v.store.frame).toBe(0);
    expect(v.footer.children).not.toEqual(footer);
    expect(byTag(v.footer as FakeElement, 'tycho-clock')[0]!.max).toBe(3);
    v.store.setFrame(7);
    expect(v.store.frame).toBe(3);
  });

  it('keeps the inputs and the layout across a scene without the clock channel of the state, whose initial channel it takes', async () => {
    const { v } = await shown();
    const layout = { kind: 'split', dir: 'row', ratio: 0.3, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } };
    v.store.update(() => ({
      inputs: { faint: true },
      clock: { channel: 'time' },
      panels: { p1: { panel: 'main', inputs: {} }, p2: { panel: 'side', inputs: {} } },
      layout,
    }));
    const base = scene();
    await v.loadArrays(scene({ clock: { ...base.clock, channels: ['@index'] }, initial: { ...base.initial, clock: { channel: '@index' } } }), arrays());
    expect(v.state).toEqual({
      inputs: { faint: true },
      clock: { channel: '@index' },
      panels: { p1: { panel: 'main', inputs: {} }, p2: { panel: 'side', inputs: {} } },
      layout,
    });
  });

  it('replaces the named arrays of the scene shown, whose lengths may change, and keeps the state', async () => {
    const { v, renderer } = await shown();
    v.store.setFrame(5);
    const before = { scene: v.scene, state: v.state, time: v.geometry.data.array('time') };
    const pos = Float64Array.from({ length: 15 }, (_, i) => i);
    await v.updateArrays({ off: Uint32Array.of(0, 5), pos: { data: pos, shape: [5, 3] }, time: Float64Array.of(0, 1, 2, 3, 4) });
    expect(v.geometry.sets.get('s').count(0)).toBe(5);
    expect(v.geometry.data.array('pos').data).toBe(pos);
    expect(v.scene).toBe(before.scene);
    expect(v.state).toBe(before.state);
    expect(v.store.frame).toBe(5);
    expect(renderer.setScene).toHaveBeenLastCalledWith(v.scene, v.geometry, true);
    const time = Float64Array.of(0, 10, 20, 30, 40);
    await v.updateArrays({ time });
    expect(v.geometry.data.array('pos').data).toBe(pos);
    expect(v.geometry.data.array('time').data).toBe(time);
  });

  it('rejects updateArrays on a viewer that does not show a scene loaded from memory', async () => {
    const empty = viewer();
    expect(((await rejection(empty.updateArrays(arrays()))) as TychoError).rule).toBe('scene');
    expect(empty.scene).toBeNull();
    const loaded = viewer();
    await loaded.load(JSON.stringify(scene()), tyd());
    const e = await rejection(loaded.updateArrays(arrays()));
    expect(e).toBeInstanceOf(TychoError);
    expect((e as TychoError).message).toMatch(/loadArrays/);
  });

  it('rejects with a TychoError of rule scene when the arrays throw an error of another type, or a value that is not an error or has no text', async () => {
    const { v, renderer } = await shown();
    const before = v.geometry;
    const thrower = (thrown: unknown): Record<string, ArrayInput> =>
      Object.defineProperty({ ...arrays() }, 'pos', {
        enumerable: true,
        get: () => {
          throw thrown;
        },
      });
    for (const [thrown, message] of [
      [new RangeError('the memory is gone'), /the memory is gone/],
      [null, /null/],
      ['gone', /gone/],
      [Object.create(null), /cannot be read: a value was thrown that has no text/],
      [Object.assign(new Error(), { message: Symbol('gone') }), /cannot be read: a value was thrown that has no text/],
    ] as const) {
      for (const call of [v.loadArrays(scene(), thrower(thrown)), v.updateArrays(thrower(thrown))]) {
        const e = await rejection(call);
        expect(e).toBeInstanceOf(TychoError);
        expect((e as TychoError).rule).toBe('scene');
        expect((e as TychoError).message).toMatch(message);
      }
    }
    expect(v.geometry).toBe(before);
    expect(renderer.setScene).not.toHaveBeenCalled();
  });

  it('keeps the state of a scene shown by load when loadArrays follows it, and shows the bytes of a later load', async () => {
    const v = viewer();
    await v.load(JSON.stringify(scene()), tyd());
    attach(v);
    v.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    await v.loadArrays(scene(), arrays(7));
    expect(v.state.inputs).toEqual({ faint: true });
    expect(v.geometry.sets.get('s').count(0)).toBe(7);
    await v.load(JSON.stringify(scene({ title: 'loaded' })), tyd());
    expect(v.scene.title).toBe('loaded');
    expect(v.geometry.sets.get('s').count(0)).toBe(3);
  });

  it('does not write the state of a scene loaded from memory to localStorage, and does not remove a stored state', async () => {
    vi.useFakeTimers();
    const set = vi.spyOn(localStorage, 'setItem');
    const remove = vi.spyOn(localStorage, 'removeItem');
    const { v } = await shown();
    v.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    vi.advanceTimersByTime(1000);
    await v.updateArrays({ time: Float64Array.of(0, 5, 6) });
    v.reset();
    vi.advanceTimersByTime(1000);
    v.flushSave();
    expect(v.state).toEqual(scene().initial);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    const loaded = viewer();
    await loaded.load(JSON.stringify(scene()), tyd());
    attach(loaded);
    loaded.store.update((s: any) => ({ ...s, inputs: { faint: true } }));
    await loaded.loadArrays(scene({ title: 'second' }), arrays());
    expect(set).toHaveBeenCalledTimes(1);
    expect(JSON.parse(set.mock.calls[0]![1] as string).inputs).toEqual({ faint: true });
    loaded.store.update((s: any) => ({ ...s, inputs: {} }));
    vi.advanceTimersByTime(1000);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('writes each distinct warning to the console once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { v } = await shown({ ...scene(), extra: 1 } as never);
    await v.loadArrays({ ...scene(), extra: 2 } as never, arrays());
    await v.loadArrays({ ...scene(), extra: 3, other: 1 } as never, arrays());
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'TyCHO: the scene has a top-level key "extra" that this reader does not know',
      'TyCHO: the scene has a top-level key "other" that this reader does not know',
    ]);
  });

  it('writes at most 100 distinct warnings to the console, however many scenes it is shown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { v } = await shown();
    for (let k = 0; k < 130; k++) await v.loadArrays({ ...scene(), [`extra${k}`]: 1 } as never, arrays());
    expect(warn).toHaveBeenCalledTimes(100);
    expect(v.warned.size).toBe(100);
    await v.loadArrays({ ...scene(), extra0: 1 } as never, arrays());
    expect(warn).toHaveBeenCalledTimes(100);
    expect(v.scene.extra0).toBe(1);
  });

  it('takes precedence over a load that is still read, unless it is rejected', async () => {
    const v = viewer();
    const first = v.load(JSON.stringify(scene({ title: 'loaded' })), tyd());
    await v.loadArrays(scene({ title: 'from memory' }), arrays());
    await first;
    expect(v.scene.title).toBe('from memory');
    expect(v.titleEl.textContent).toBe('from memory');

    const w = viewer();
    const second = w.load(JSON.stringify(scene({ title: 'loaded' })), tyd());
    expect(await rejection(w.loadArrays('{', arrays()))).toBeInstanceOf(TychoError);
    await second;
    expect(w.scene.title).toBe('loaded');
  });

  it('takes precedence over a call made by a getter of the arrays, which is the later call', async () => {
    const { v } = await shown();
    const newer = scene({ title: 'newer' });
    const nesting = (): Record<string, ArrayInput> =>
      Object.defineProperty({ ...arrays() }, 'time', {
        enumerable: true,
        get: () => {
          void v.loadArrays(newer, arrays());
          return arrays().time;
        },
      });
    for (const call of [() => v.updateArrays(nesting()), () => v.loadArrays(scene({ title: 'outer' }), nesting())]) {
      await v.loadArrays(scene(), arrays());
      await call();
      expect(v.scene.title).toBe('newer');
      expect(v.sceneText).toBe(JSON.stringify(newer));
      expect(v.titleEl.textContent).toBe('newer');
    }
  });

  it('replaces the arrays in the call of updateArrays itself', async () => {
    const { v } = await shown();
    void v.updateArrays({ time: Float64Array.of(0, 2, 4) });
    expect([...v.geometry.data.array('time').data]).toEqual([0, 2, 4]);
  });

  it.each([false, true])('keeps the arrays of the last call when updateArrays is not awaited, during a flight: %s', async (flying) => {
    const { v } = await shown();
    v.flying = () => flying;
    const time = (k: number): ArrayInput => Float64Array.of(0, k, 2 * k);
    const shownTime = (): number[] => [...v.geometry.data.array('time').data];
    const outer = Object.defineProperty({}, 'time', {
      enumerable: true,
      get: () => {
        void v.updateArrays({ time: time(5) });
        return time(4);
      },
    });

    await Promise.all([v.updateArrays({ time: time(2) }), v.loadArrays(scene({ title: 'second' }), { ...arrays(), time: time(3) })]);
    expect([v.scene.title, ...shownTime()]).toEqual(['second', 0, 3, 6]);
    await Promise.all([v.updateArrays({ time: time(6) }), v.updateArrays({ time: time(7) })]);
    expect(shownTime()).toEqual([0, 7, 14]);
    await v.updateArrays(outer);
    await v.updateArrays({});
    expect(shownTime()).toEqual([0, 5, 10]);
  });

  it.each([false, true])('resolves an updateArrays that is not awaited when the next scene has other arrays, during a flight: %s', async (flying) => {
    const { v } = await shown();
    v.flying = () => flying;
    const time = Float64Array.of(0, 2, 4);
    await Promise.all([v.updateArrays({ time }), v.loadArrays(scene({ title: 'longer' }), arrays(5))]);
    expect([v.scene.title, v.geometry.data.array('time').data.length]).toEqual(['longer', 5]);
    await v.loadArrays(scene(), arrays());
    await Promise.all([v.updateArrays({ time }), v.load(JSON.stringify(scene({ title: 'loaded' })), tyd())]);
    expect([v.scene.title, ...v.geometry.data.array('time').data]).toEqual(['loaded', 0, 1, 2]);
  });

  it('shows the scene of a call that the getter of keepView or a warning of load made, which is the later call', async () => {
    const { v } = await shown();
    const newer = scene({ title: 'newer' });
    const options = {
      get keepView() {
        void v.loadArrays(newer, arrays());
        return true;
      },
    };
    await v.loadArrays(scene({ title: 'outer' }), arrays(), options);
    expect(v.scene.title).toBe('newer');
    expect(v.titleEl.textContent).toBe('newer');

    const w = viewer();
    vi.spyOn(console, 'warn').mockImplementationOnce(() => void w.loadArrays(newer, arrays()));
    await w.load(JSON.stringify({ ...scene({ title: 'loaded' }), extra: 1 }), tyd());
    expect(w.scene.title).toBe('newer');
    expect(w.titleEl.textContent).toBe('newer');
  });

  it('does not show the error of the scene and the data of its attributes once loadArrays showed a scene', async () => {
    const v = viewer();
    v.getAttribute = (k: string) => (k === 'scene' ? 'old/scene.tys' : k === 'data' ? 'old/data.tyd' : null);
    const fetches: ((e: Error) => void)[] = [];
    vi.stubGlobal('fetch', () => new Promise((_, reject) => fetches.push(reject)));
    try {
      const sources = v.loadFromSources();
      await v.loadArrays(scene(), arrays());
      expect(fetches).toHaveLength(2);
      for (const reject of fetches) reject(new Error('old source unavailable'));
      await sources;
      expect(v.statusEl.hidden).toBe(true);
      expect(v.scene.title).toBe('first');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('cancels a stop of playTo at a step that the new scene does not have, and stops at a step that it has at the same time', async () => {
    const L = loopSeconds(scene().clock);
    const { v } = await shown(scene({ steps: [{ id: 'old', at: L / 4 }] }));
    v.dispatchEvent = vi.fn();
    v.playTo('old');
    await v.loadArrays(scene({ steps: [{ id: 'new', at: 0.75 * L }] }), arrays(), { keepView: true });
    v.tick(v.anchor.time + 500 * L);
    expect(v.playing).toBe(true);
    expect(v.dispatchEvent).not.toHaveBeenCalled();

    await v.loadArrays(scene({ steps: [{ id: 'old', at: L / 4 }] }), arrays(), { keepView: true });
    v.seek(0);
    v.playTo('old');
    await v.loadArrays(
      scene({
        steps: [
          { id: 'first', at: 0.1 * L },
          { id: 'old', at: L / 4 },
        ],
      }),
      arrays(),
      { keepView: true },
    );
    v.tick(v.anchor.time + 500 * L);
    expect(v.playing).toBe(false);
    expect(v.time).toBeCloseTo(L / 4, 6);
    expect(v.dispatchEvent.mock.calls.map((c: [CustomEvent]) => c[0].detail)).toEqual([{ id: 'old', index: 1, at: L / 4 }]);
  });

  it('pauses at the step of a playTo in the loop under way when the controls are built again after the clock wrapped', async () => {
    const L = loopSeconds(scene().clock);
    const steps = [{ id: 'old', at: 0.2 * L }];
    const { v } = await shown(scene({ steps }));
    v.dispatchEvent = vi.fn();
    v.seek(0.9 * L);
    v.playTo('old');
    const began = v.anchor.time;
    v.tick(began + 150 * L);
    expect(v.time).toBeCloseTo(0.05 * L, 6);
    const footer = [...v.footer.children];
    await v.loadArrays(scene({ controls: [{ kind: 'playback' }], steps }), arrays(), { keepView: true });
    expect(v.footer.children[0]).not.toBe(footer[0]);
    v.tick(began + 320 * L);
    expect(v.playing).toBe(false);
    expect(v.time).toBeCloseTo(0.2 * L, 6);
    expect(v.dispatchEvent.mock.calls.map((c: [CustomEvent]) => c[0].detail)).toEqual([{ id: 'old', index: 0, at: 0.2 * L }]);
  });

  it('does not stop at the step of a playTo that was under way when load showed a scene or failed, and shows the scene of a later loadArrays', async () => {
    const L = loopSeconds(scene().clock);
    for (const text of [JSON.stringify(scene({ title: 'loaded' })), '{']) {
      const { v } = await shown(scene({ steps: [{ id: 'old', at: L / 4 }] }));
      v.playTo('old');
      await v.load(text, tyd());
      for (const title of ['second', 'third']) {
        expect(await rejection(v.loadArrays(scene({ title }), arrays()))).toBe('no error');
        expect(v.scene.title).toBe(title);
        attach(v);
      }
      v.play();
      v.tick(v.anchor.time + 500 * L);
      expect(v.playing).toBe(true);
    }
  });

  it('shows a scene after a load that failed', async () => {
    const v = viewer();
    await v.load('{', tyd());
    expect(v.statusEl.hidden).toBe(false);
    await v.loadArrays(scene(), arrays());
    expect(v.statusEl.hidden).toBe(true);
    expect(v.scene.title).toBe('first');
  });
});
