// Tests in a headless Google Chrome that a colorbar selects a member on a page that gives its arrays to the viewer with loadArrays. The
// page of input-page.ts hears the event `tycho-input` and answers each with updateArrays. The bar is worked with a mouse, with the keys,
// and on a phone with a finger. The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { INPUT_PAGE } from './input-page';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the input events needs Google Chrome, which CI provides at /usr/bin/google-chrome');

interface Told {
  id: string;
  value: number;
  panel: string | null;
  frameNo: number;
}

describe.skipIf(chromePath === null)('a page that hears the inputs of a viewer shown arrays from memory', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-input-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    writeFileSync(join(dir, 'page.html'), INPUT_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  /** Loads the page at 900 by 600 px with a mouse, or as a phone held upright with a touch screen. */
  async function open(phone = false): Promise<void> {
    await chrome.send(
      'Emulation.setDeviceMetricsOverride',
      phone ? { width: 390, height: 760, deviceScaleFactor: 3, mobile: true } : { width: 900, height: 600, deviceScaleFactor: 1, mobile: false },
    );
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready.then(() => { bar().kept = true; })`);
  }

  const frames = (count = 2): Promise<void> => chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await frame(); })()`);
  /** The events `tycho-input` that the page heard since the last call. */
  const told = (): Promise<Told[]> => chrome.evaluate<Told[]>(`log.splice(0)`);
  /** The point of the page at the share `t` of the bar, from its lower end. */
  const along = (t: number): Promise<{ x: number; y: number }> =>
    chrome.evaluate(`(() => { const r = bar().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - ${t} * r.height }; })()`);
  const mouse = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', t: number): Promise<void> => {
    const { x, y } = await along(t);
    await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await frames();
  };
  const key = async (name: string, code: number): Promise<void> => {
    for (const type of ['rawKeyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
    await frames();
  };
  /** The value of the input `r`, the radius of the rosette that the page gave last, the value on the bar, and whether the bar is the element it was. */
  const shown = (): Promise<{ r: number | undefined; drawn: number; now: number; kept: boolean }> =>
    chrome.evaluate(`({ r: viewer.state.inputs?.r, drawn: drawn(), now: Number(bar().getAttribute('aria-valuenow')), kept: bar().kept === true })`);

  it('makes the colorbar a slider of the shared input over the parameter by which the layer is colored', async () => {
    await open();
    const attributes = await chrome.evaluate<(string | null)[]>(
      `['role', 'aria-label', 'aria-orientation', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) => bar().getAttribute(a))`,
    );
    expect(attributes).toEqual(['slider', 'r', 'vertical', '0.2', '1', '0.2', '0']);
    expect(await told()).toEqual([]);
  });

  /** Expects the values of the events since the last call to be near `want`, to the precision of a pixel of the bar. */
  const toldNear = async (want: number[]): Promise<void> => {
    const values = (await told()).map((e) => e.value);
    expect(values).toHaveLength(want.length);
    values.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 2));
  };
  /** Expects the input, the bar, and the rosette that the page drew to show `r`, to the precision of a pixel of the bar. */
  const showsNear = async (r: number): Promise<void> => {
    const s = await shown();
    expect(s.r).toBeCloseTo(r, 2);
    expect([s.now, s.drawn, s.kept]).toEqual([s.r, expect.closeTo(s.r!, 12), true]);
  };

  it('tells the page the value under a drag of the mouse, between the members, and goes on while the page answers with updateArrays', async () => {
    await open();
    await mouse('mousePressed', 0.5);
    expect((await told()).map(({ id, panel }) => ({ id, panel }))).toEqual([{ id: 'r', panel: null }]);
    await showsNear(0.6);
    await mouse('mouseMoved', 0.53);
    await mouse('mouseMoved', 0.56);
    await mouse('mouseMoved', 1.4);
    await toldNear([0.624, 0.648, 1]);
    expect((await shown()).r).toBe(1);
    await mouse('mouseMoved', -0.2);
    await mouse('mouseReleased', -0.2);
    expect((await told()).map((e) => e.value)).toEqual([0.2]);
    // the drag is over, hence a move of the released mouse does not set the input
    await mouse('mouseMoved', 0.5);
    expect(await told()).toEqual([]);
    await showsNear(0.2);
  });

  it('marks the value of the input on the bar, as the thumb of a range input, and highlights the member nearest it', async () => {
    await open();
    await mouse('mousePressed', 0.53);
    await mouse('mouseReleased', 0.53);
    await toldNear([0.624]);
    const marked = await chrome.evaluate<number>(`parseFloat(bar().querySelector('i').style.bottom)`);
    expect(marked).toBeCloseTo(53, 0);
    expect(await chrome.evaluate<number>(`viewer.renderer.colorbars('p1')[0].marker`)).toBeCloseTo(0.5, 12);
  });

  it('writes the unit of the parameter in brackets after the label of the bar, which sets the input', async () => {
    await open();
    expect(await chrome.evaluate<string>(`viewer.shadowRoot.querySelector('.cbar-t').textContent`)).toBe('radius [DU]');
    expect(await chrome.evaluate<string>(`viewer.renderer.colorbars('p1')[0].label`)).toBe('radius [DU]');
    expect(await chrome.evaluate<boolean>(`bar().classList.contains('live')`)).toBe(true);
  });

  it('fires the event at most once per animation frame during a drag', async () => {
    await open();
    await mouse('mousePressed', 0.02);
    await toldNear([0.216]);
    // fifteen moves within one task of the page, up the bar. Chrome sends the moves of a real pointer once per animation frame
    await chrome.evaluate(`(() => {
      const r = bar().getBoundingClientRect();
      for (let i = 6; i <= 20; i++) {
        const at = { clientX: r.left + 2, clientY: r.bottom - (i / 20) * r.height, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 };
        bar().dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true, composed: true }));
      }
    })()`);
    await frames(3);
    const events = await told();
    expect(events.map((e) => e.value)).toEqual([expect.closeTo(0.44, 9), 1]);
    expect(events[1]!.frameNo).toBeGreaterThan(events[0]!.frameNo);
    await mouse('mouseReleased', 1);
    await showsNear(1);
  });

  it('leaves the input as it is under a drag with the right button, which zooms the panel and does not open the context menu', async () => {
    await open();
    await chrome.evaluate(`window.menus = []; window.addEventListener('contextmenu', (e) => menus.push(e.defaultPrevented))`);
    const width = (): Promise<number> => chrome.evaluate<number>(`(() => { const p = viewer.panelView('p1'); return p.x1 - p.x0; })()`);
    const before = await width();
    const { x, y } = await along(0.5);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
    for (let i = 1; i <= 5; i++) {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y - 20 * i, button: 'right', buttons: 2 });
      await frames(1);
    }
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y - 100, button: 'right', buttons: 0, clickCount: 1 });
    await frames();
    expect(await told()).toEqual([]);
    expect((await shown()).now).toBe(0.2);
    expect(await chrome.evaluate('menus')).toEqual([true]);
    expect(before / (await width())).toBeCloseTo(2, 2);
  });

  it('tells the page each member that a key of the bar reaches', async () => {
    await open();
    await mouse('mousePressed', 0.5);
    await mouse('mouseReleased', 0.5);
    await told();
    await key('ArrowUp', 38);
    await key('End', 35);
    await key('End', 35);
    await key('ArrowDown', 40);
    await key('Home', 36);
    expect((await told()).map((e) => e.value)).toEqual([0.7, 1, 0.9, 0.2]);
    expect(await shown()).toEqual({ r: 0.2, drawn: expect.closeTo(0.2, 12), now: 0.2, kept: true });
  });

  it('does not fire the event for a value that the page sets, and shows this value on the bar', async () => {
    await open();
    await chrome.evaluate(`viewer.setInput('r', 0.5)`);
    await frames();
    expect(await told()).toEqual([]);
    expect(await shown()).toMatchObject({ r: 0.5, now: 0.5, kept: true });
    expect(await chrome.evaluate(`(() => { try { viewer.setInput('r', 'wide'); } catch (e) { return e.rule; } })()`)).toBe('input');
  });

  it('tells the page the value that a finger reaches on the bar of a phone', async () => {
    await open(true);
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', t?: number): Promise<void> => {
      const points = t === undefined ? [] : [{ ...(await along(t)), id: 0 }];
      await chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      await frames();
    };
    await touch('touchStart', 0.5);
    await touch('touchMove', 0.76);
    await touch('touchMove', 1.3);
    await touch('touchEnd');
    await toldNear([0.6, 0.808, 1]);
    await showsNear(1);
  });
});
