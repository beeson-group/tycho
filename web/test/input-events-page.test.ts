import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { INPUT_PAGE } from './input-page';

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
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), INPUT_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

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
  const told = (): Promise<Told[]> => chrome.evaluate<Told[]>(`log.splice(0)`);
  const along = (t: number): Promise<{ x: number; y: number }> =>
    chrome.evaluate(
      `(() => { const g = bar(); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + g.clientTop + (1 - ${t}) * g.clientHeight }; })()`,
    );
  const mouse = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', t: number): Promise<void> => {
    const { x, y } = await along(t);
    await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await frames();
  };
  const key = async (name: string, code: number): Promise<void> => {
    for (const type of ['rawKeyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
    await frames();
  };
  const shown = (): Promise<{ r: number | undefined; drawn: number; now: number; kept: boolean }> =>
    chrome.evaluate(`({ r: viewer.state.inputs?.r, drawn: drawn(), now: Number(bar().getAttribute('aria-valuenow')), kept: bar().kept === true })`);

  const toldNear = async (want: number[]): Promise<void> => {
    const values = (await told()).map((e) => e.value);
    expect(values).toHaveLength(want.length);
    values.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 2));
  };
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
    await mouse('mouseMoved', 0.5);
    expect(await told()).toEqual([]);
    await showsNear(0.2);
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
