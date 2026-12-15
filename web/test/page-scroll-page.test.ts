import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the attribute pagescroll needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: 100%; height: 400px; }
.gap { height: 200px; }
.tail { height: 2400px; }
</style><script src="tycho.js"></script></head><body>
<div class="gap"></div>
<tycho-viewer id="scrolled" theme="dark" kiosk pagescroll></tycho-viewer>
<div class="gap"></div>
<tycho-viewer id="plain" theme="dark" kiosk></tycho-viewer>
<div class="tail"></div>
<script>
const SAMPLES = 91;
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'One circle in two panels',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    space: { frame: 'a', camera: { kind: '3d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }] },
    plane: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }] },
  },
  initial: {
    clock: { channel: 'time' },
    panels: { space: { panel: 'space' }, plane: { panel: 'plane' } },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'space' }, b: { kind: 'panel', id: 'plane' } },
  },
};
function orbit() {
  const positions = new Float64Array(3 * SAMPLES), time = new Float64Array(SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const th = (2 * Math.PI * i) / (SAMPLES - 1);
    positions[3 * i] = Math.cos(th);
    positions[3 * i + 1] = Math.sin(th);
    time[i] = i;
  }
  return { 'orbit/offsets': Uint32Array.of(0, SAMPLES), 'orbit/positions': { data: positions, shape: [SAMPLES, 3] }, 'orbit/time': time };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
const viewers = [...document.querySelectorAll('tycho-viewer')];
const body = (id, pid) => document.getElementById(id).shadowRoot.querySelector('.panel[data-id="' + pid + '"] .pbody');
const cameras = (id) => JSON.stringify([...document.getElementById(id).renderer.panels.values()].map((p) => [...p.camera.position.toArray(), p.camera.zoom].map((x) => +x.toPrecision(9))));
const pressedPanels = () => viewers.flatMap((v) => [...v.shadowRoot.querySelectorAll('.panel.pressed')].map((p) => v.id + ' ' + p.dataset.id));
const ready = (async () => {
  for (const v of viewers) await v.loadArrays(scene, orbit());
  while (viewers.some((v) => body(v.id, 'plane') === null || v.renderer.panels.size < 2)) await frame();
  for (const v of viewers) v.pause();
  await frame();
  window.audit = ${AUDIT};
})();
</script></body></html>`;

const SIZES = [
  { name: 'a desktop', width: 1000, height: 700, phone: false },
  { name: 'a phone', width: 390, height: 760, phone: true },
] as const;
const PANELS = ['space', 'plane'] as const;

interface Seen {
  scroll: number;
  cameras: string;
  pressed: string[];
}

describe.skipIf(chromePath === null)('a viewer with the attribute pagescroll on a page that scrolls', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-page-scroll-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate('ready');
  }

  const settled = () =>
    chrome.evaluate(`(async () => {
      for (let still = 0, last = scrollY; still < 6; last = scrollY) {
        await frame();
        still = scrollY === last ? still + 1 : 0;
      }
    })()`);
  const seen = async (id = 'scrolled'): Promise<Seen> => {
    await settled();
    return chrome.evaluate<Seen>(`({ scroll: scrollY, cameras: cameras(${JSON.stringify(id)}), pressed: pressedPanels() })`);
  };
  const center = (id: string, pid: string) =>
    chrome.evaluate<{ x: number; y: number }>(
      `(() => { const r = body(${JSON.stringify(id)}, ${JSON.stringify(pid)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
    );
  const scrollBy = (s: (typeof SIZES)[number], at: { x: number; y: number }) =>
    s.phone
      ? chrome.touchDrag(at.x, at.y, -120)
      : chrome.send('Input.synthesizeScrollGesture', { ...at, yDistance: -120, gestureSourceType: 'mouse', speed: 1200 });
  const press = async (s: (typeof SIZES)[number], at: { x: number; y: number }) => {
    if (s.phone) await chrome.touchTap(at.x, at.y);
    else
      for (const type of ['mousePressed', 'mouseReleased'])
        await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    await settled();
  };
  const outside = { x: 60, y: 30 };

  for (const s of SIZES) {
    const gesture = s.phone ? 'a drag of one finger' : 'the wheel';

    for (const pid of PANELS)
      it(`scrolls the page and moves no camera with ${gesture} over the panel ${pid} that was not pressed, on ${s.name}`, async () => {
        await open(s);
        const before = await seen();
        await scrollBy(s, await center('scrolled', pid));
        const after = await seen();
        expect(after.scroll - before.scroll).toBeGreaterThan(60);
        expect(after.cameras).toBe(before.cameras);
        expect(after.pressed).toEqual([]);
      });

    for (const pid of PANELS)
      it(`moves the camera of the panel ${pid} and does not scroll the page with ${gesture} after the panel was pressed, on ${s.name}`, async () => {
        await open(s);
        const at = await center('scrolled', pid);
        await press(s, at);
        const before = await seen();
        await scrollBy(s, at);
        const after = await seen();
        expect(before.pressed).toEqual([`scrolled ${pid}`]);
        expect(after.scroll).toBe(before.scroll);
        expect(after.cameras).not.toBe(before.cameras);
        expect(after.pressed).toEqual([`scrolled ${pid}`]);
      });

    it(`scrolls the page with ${gesture} over the panel beside the pressed panel, and the pressed panel is released by this scroll, on ${s.name}`, async () => {
      await open(s);
      await press(s, await center('scrolled', 'space'));
      const before = await seen();
      await scrollBy(s, await center('scrolled', 'plane'));
      const after = await seen();
      expect(before.pressed).toEqual(['scrolled space']);
      expect(after.scroll - before.scroll).toBeGreaterThan(60);
      expect(after.cameras).toBe(before.cameras);
      expect(after.pressed).toEqual([]);
    });

    it(`passes the wheel and the drags from one pressed panel to the next pressed panel, and releases the panel at a press outside the viewer, on ${s.name}`, async () => {
      await open(s);
      await press(s, await center('scrolled', 'space'));
      await press(s, await center('scrolled', 'plane'));
      const second = await seen();
      await press(s, outside);
      const released = await seen();
      await scrollBy(s, await center('scrolled', 'plane'));
      const after = await seen();
      expect(second.pressed).toEqual(['scrolled plane']);
      expect(released.pressed).toEqual([]);
      expect(after.scroll - released.scroll).toBeGreaterThan(60);
      expect(after.cameras).toBe(released.cameras);
    });

    it(`does not display a line around the pressed panel when the page sets --tycho-panel-pressed-line to 0, as the landing page of tycho.observer does, on ${s.name}`, async () => {
      await open(s);
      await chrome.evaluate(`document.getElementById('scrolled').style.setProperty('--tycho-panel-pressed-line', '0')`);
      await press(s, await center('scrolled', 'space'));
      const width = await chrome.evaluate<string>(`getComputedStyle(body('scrolled', 'space').parentElement).outlineWidth`);
      await chrome.evaluate(`document.getElementById('scrolled').style.removeProperty('--tycho-panel-pressed-line')`);
      expect(width).toBe('0px');
    });

    it(`displays a line around the pressed panel, and moves no part of the page when the panel is pressed and when it is released, on ${s.name}`, async () => {
      await open(s);
      const line = () =>
        chrome.evaluate<string[]>(
          `['space', 'plane'].map((pid) => { const c = getComputedStyle(body('scrolled', pid).parentElement); return c.outlineStyle === 'none' ? 'none' : c.outlineStyle + ' ' + c.outlineWidth; })`,
        );
      const idle = await line();
      await chrome.evaluate('audit.snap()');
      await press(s, await center('scrolled', 'space'));
      const lined = await line();
      const movedByThePress = await chrome.evaluate('audit.diff()');
      await chrome.evaluate('audit.snap()');
      await press(s, outside);
      const movedByTheRelease = await chrome.evaluate('audit.diff()');
      expect(idle).toEqual(['none', 'none']);
      expect(lined).toEqual(['solid 1px', 'none']);
      expect(await line()).toEqual(idle);
      expect(movedByThePress).toEqual([]);
      expect(movedByTheRelease).toEqual([]);
    });

    it(`moves the camera at once with ${gesture} over a viewer without the attribute, on ${s.name}`, async () => {
      await open(s);
      await chrome.evaluate(`document.getElementById('plain').scrollIntoView({ block: 'center' })`);
      const before = await seen('plain');
      await scrollBy(s, await center('plain', 'space'));
      const after = await seen('plain');
      expect(after.scroll).toBe(before.scroll);
      expect(after.cameras).not.toBe(before.cameras);
      expect(after.pressed).toEqual([]);
    });
  }

  it('releases the pressed panel when Escape is pressed, also while the viewer does not have the focus', async () => {
    await open(SIZES[0]);
    await press(SIZES[0], await center('scrolled', 'space'));
    const held = await seen();
    await chrome.evaluate('document.activeElement?.blur()');
    for (const type of ['rawKeyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const released = await seen();
    await scrollBy(SIZES[0], await center('scrolled', 'space'));
    const after = await seen();
    expect(held.pressed).toEqual(['scrolled space']);
    expect(released.pressed).toEqual([]);
    expect(after.scroll - released.scroll).toBeGreaterThan(60);
    expect(after.cameras).toBe(released.cameras);
  });

  it('turns the camera of a panel that was not pressed with a drag of the mouse, which presses the panel', async () => {
    await open(SIZES[0]);
    const at = await center('scrolled', 'space');
    const before = await seen();
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 });
    for (const dx of [20, 40, 60]) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + dx, y: at.y, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x + 60, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
    const after = await seen();
    expect(after.cameras).not.toBe(before.cameras);
    expect(after.pressed).toEqual(['scrolled space']);
    expect(after.scroll).toBe(before.scroll);
  });

  it('lets the browser pan and zoom the page from a panel that was not pressed, and takes every touch on the pressed panel', async () => {
    await open(SIZES[1]);
    const action = () => chrome.evaluate<string[]>(`['space', 'plane'].map((pid) => getComputedStyle(body('scrolled', pid)).touchAction)`);
    const idle = await action();
    await press(SIZES[1], await center('scrolled', 'plane'));
    expect(idle).toEqual(['manipulation', 'manipulation']);
    expect(await action()).toEqual(['manipulation', 'none']);
    expect(await chrome.evaluate(`getComputedStyle(body('plain', 'space')).touchAction`)).toBe('none');
  });
});
