import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the slider test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; background: #050505; color: #f2f2ef; color-scheme: dark; font-family: Arial, sans-serif; }
main { display: grid; gap: 12px; padding: 16px; max-width: 520px; }
.mark { height: 10px; background: #333; }
</style><script src="tycho.js"></script></head><body><main>
<tycho-slider id="mass"></tycho-slider><div class="mark"></div>
<tycho-slider id="a" label="Semi-major axis, a" unit="DU" min="0.02" max="5" value="0.3" step="0.001"></tycho-slider><div class="mark"></div>
<tycho-slider id="crowd" style="--tone: #00b9bc"></tycho-slider><div class="mark"></div>
<tycho-slider id="scrub" compact label="Frame" min="0" max="127" step="1"></tycho-slider><div class="mark"></div>
</main><script>
const mass = document.getElementById('mass');
Object.assign(mass, { label: 'Mass ratio', min: 1e-6, max: 0.5, scale: 'log', value: 0.01215, stops: [
  { value: 3.0035e-6, label: 'Sun–Earth' }, { value: 2.366e-4, label: 'Saturn–Titan' }, { value: 0.01215, label: 'Earth–Moon' }, { value: 0.10878, label: 'Pluto–Charon' },
] });
const crowd = document.getElementById('crowd');
Object.assign(crowd, { label: 'Crowded', min: 0, max: 1, value: 0.5, decimals: 2,
  stops: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((value, i) => ({ value, label: 'Stop number ' + (i + 1) })) });
window.events = [];
for (const s of document.querySelectorAll('tycho-slider')) for (const type of ['input', 'change']) s.addEventListener(type, (e) => events.push([s.id, type, e.detail.value, e.detail.stop?.label ?? null]));
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 800, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

const frames = `for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => setTimeout(r, 250));`;
const part = (id: string, sel: string) => `document.getElementById('${id}').shadowRoot.querySelector('${sel}')`;
const key = (id: string, k: string) =>
  `${part(id, '.thumb')}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true }));`;
const type = (id: string, text: string, end = 'Enter') => `{
  const b = ${part(id, '.box')}; b.focus(); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  ${end === 'blur' ? 'b.blur();' : `b.dispatchEvent(new KeyboardEvent('keydown', { key: '${end}', bubbles: true, cancelable: true }));`}
}`;

describe.skipIf(chromePath === null)('the slider', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-slider-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'slider.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'slider.html')}` });
    await chrome.evaluate(`(async () => {
      while (!customElements.get('tycho-slider')) await new Promise((r) => setTimeout(r, 20));
      window.audit = ${AUDIT};
      await document.fonts.ready;
      ${frames}
    })()`);
  }

  async function rail(id: string): Promise<{ left: number; right: number; y: number; r: number }> {
    return chrome.evaluate(`(() => {
      const b = ${part(id, '.rail')}.getBoundingClientRect();
      const r = ${part(id, '.thumb')}.offsetWidth / 2;
      return { left: b.left, right: b.right, y: b.top + b.height / 2, r };
    })()`);
  }

  async function drag(from: number, to: number, y: number): Promise<void> {
    const mouse = (t: string, x: number, buttons: number) => chrome.send('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', buttons, clickCount: 1 });
    await mouse('mousePressed', from, 1);
    for (let k = 1; k <= 8; k++) await mouse('mouseMoved', from + ((to - from) * k) / 8, 1);
    await mouse('mouseReleased', to, 0);
  }

  const xOf = (b: { left: number; right: number; r: number }, q: number, end: number) => b.left + b.r + ((b.right - b.left - 2 * b.r) * q) / end;

  async function moved(act: () => Promise<unknown>): Promise<unknown[]> {
    await chrome.evaluate(`(async () => { ${frames} audit.snap(); })()`);
    await act();
    return chrome.evaluate(`(async () => { ${frames} return audit.diff(); })()`);
  }

  it('reaches both bounds with End and Home, and rounds to the step, when the step is finer than 12 significant digits', async () => {
    await open(SIZES[0]!);
    await chrome.evaluate(`(() => {
      const fine = document.createElement('tycho-slider');
      fine.id = 'fine';
      Object.assign(fine, { label: 'Fine', min: 1, max: 1.0000000000002, step: 1e-13, value: 1 });
      document.querySelector('main').append(fine);
    })()`);
    const at = async (k: string) => {
      await chrome.evaluate(key('fine', k));
      return chrome.evaluate<number>(`document.getElementById('fine').value`);
    };
    expect(await at('End')).toBe(1.0000000000002);
    expect(await at('ArrowLeft')).toBe(1.0000000000001);
    expect(await at('Home')).toBe(1);
    expect(await at('ArrowRight')).toBe(1.0000000000001);
    await chrome.evaluate(`document.getElementById('a').max = 5.0005`);
    expect(await chrome.evaluate(`(async () => { ${key('a', 'End')} return document.getElementById('a').value; })()`)).toBe(5.0005);
    expect(await chrome.evaluate(`(() => { const a = document.getElementById('a'); a.value = 0.30049999; return a.value; })()`)).toBe(0.3);
  }, 60000);

  for (const s of SIZES) {
    describe(`at the size of a ${s.size}`, () => {
      it('moves no other part when the thumb is dragged across a stop', async () => {
        await open(s);
        const b = await rail('mass');
        const shifts = await moved(() => drag(xOf(b, 0.5, 5), xOf(b, 3.5, 5), b.y));
        expect(shifts).toEqual([]);
        const events = await chrome.evaluate<[string, string, number][]>('events');
        expect(events.some(([id, t]) => id === 'mass' && t === 'change')).toBe(true);
      }, 60000);

      it('snaps onto a stop within the snap distance, without moving another part', async () => {
        await open(s);
        const b = await rail('mass');
        const shifts = await moved(() => drag(xOf(b, 0.5, 5), xOf(b, 2, 5) + 5, b.y));
        expect(shifts).toEqual([]);
        expect(await chrome.evaluate('mass.value')).toBe(2.366e-4);
        expect(await chrome.evaluate(`${part('mass', '.thumb')}.getAttribute('aria-valuetext')`)).toContain('(Saturn–Titan)');
        expect(await chrome.evaluate('events.at(-1)')).toEqual(['mass', 'change', 2.366e-4, 'Saturn–Titan']);
      }, 60000);

      it('takes a typed value, without moving another part', async () => {
        await open(s);
        expect(await moved(() => chrome.evaluate(type('a', '2.5')))).toEqual([]);
        expect(await chrome.evaluate(`[document.getElementById('a').value, ${part('a', '.box')}.value]`)).toEqual([2.5, '2.500']);
        expect(await chrome.evaluate('events.map((e) => e.slice(0, 3))')).toEqual([
          ['a', 'input', 2.5],
          ['a', 'change', 2.5],
        ]);
      }, 60000);

      it('clamps a typed value out of range, reverts a text that is not a number, and reverts on Escape', async () => {
        await open(s);
        const a = `document.getElementById('a')`;
        await chrome.evaluate(type('a', '12'));
        expect(await chrome.evaluate(`${a}.value`)).toBe(5);
        await chrome.evaluate(type('a', 'many'));
        expect(await chrome.evaluate(`[${a}.value, ${part('a', '.box')}.value]`)).toEqual([5, '5.000']);
        await chrome.evaluate(type('a', '1', 'Escape'));
        expect(await chrome.evaluate(`[${a}.value, ${part('a', '.box')}.value]`)).toEqual([5, '5.000']);
        await chrome.evaluate(type('a', '3×10⁻²', 'blur'));
        expect(await chrome.evaluate(`${a}.value`)).toBe(0.03);
        await chrome.evaluate(type('mass', '0.01215'));
        expect(await chrome.evaluate(`${part('mass', '.thumb')}.getAttribute('aria-valuetext')`)).toContain('(Earth–Moon)');
      }, 60000);

      it('goes to either end with Home and End, and to the next stop with Page Up and Page Down, without moving another part', async () => {
        await open(s);
        expect(await moved(() => chrome.evaluate(key('mass', 'End')))).toEqual([]);
        expect(await chrome.evaluate('mass.value')).toBe(0.5);
        expect(await moved(() => chrome.evaluate(key('mass', 'Home')))).toEqual([]);
        expect(await chrome.evaluate('mass.value')).toBe(1e-6);
        await chrome.evaluate(key('mass', 'PageUp'));
        expect(await chrome.evaluate('mass.value')).toBe(3.0035e-6);
        await chrome.evaluate(key('mass', 'PageUp'));
        await chrome.evaluate(key('mass', 'ArrowRight'));
        await chrome.evaluate(key('mass', 'PageDown'));
        expect(await chrome.evaluate('mass.value')).toBe(2.366e-4);
        await chrome.evaluate(key('a', 'ArrowRight'));
        expect(await chrome.evaluate(`document.getElementById('a').value`)).toBe(0.301);
      }, 60000);

      it('keeps its row and its place when it is disabled and enabled', async () => {
        await open(s);
        expect(await moved(() => chrome.evaluate(`document.getElementById('a').disabled = true`))).toEqual([]);
        expect(await chrome.evaluate(`[${part('a', '.thumb')}.tabIndex, ${part('a', '.box')}.disabled]`)).toEqual([-1, true]);
        const b = await rail('a');
        await drag(xOf(b, 0.2, 1), xOf(b, 0.9, 1), b.y);
        expect(await chrome.evaluate(`document.getElementById('a').value`)).toBe(0.3);
        expect(await moved(() => chrome.evaluate(`document.getElementById('a').disabled = false`))).toEqual([]);
      }, 60000);

      it('staggers the labels of its stops so that none overlap, and moves no other part when its value changes', async () => {
        await open(s);
        const boxes = await chrome.evaluate<{ l: number; r: number; t: number; b: number }[]>(
          `[...document.getElementById('crowd').shadowRoot.querySelectorAll('.below > span')].map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; })`,
        );
        const overlaps = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((c) => a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b));
        expect(overlaps).toEqual([]);
        expect(new Set(boxes.map((x) => x.t)).size).toBeGreaterThan(1);
        const below = await chrome.evaluate<{ bottom: number; last: number }>(
          `(() => { const b = ${part('crowd', '.below')}.getBoundingClientRect(); return { bottom: b.bottom, last: Math.max(...[...document.getElementById('crowd').shadowRoot.querySelectorAll('.below > span')].map((e) => e.getBoundingClientRect().bottom)) }; })()`,
        );
        expect(below.last).toBeLessThanOrEqual(below.bottom + 0.5);
        expect(await moved(() => chrome.evaluate(key('crowd', 'End')))).toEqual([]);
        expect(await moved(() => chrome.evaluate(`crowd.value = 0.123`))).toEqual([]);
      }, 60000);

      it('gives the thumb, the track, and the typed value a touch target of at least 24 px, with the role slider', async () => {
        await open(s);
        const sizes = await chrome.evaluate<number[]>(
          `[${part('a', '.thumb')}.offsetHeight, ${part('a', '.rail')}.offsetHeight, ${part('a', '.box')}.offsetHeight, ${part('scrub', '.rail')}.offsetHeight]`,
        );
        if (s.mobile) for (const n of sizes) expect(n).toBeGreaterThanOrEqual(24);
        expect(await chrome.evaluate(`${part('a', '.thumb')}.getAttribute('role')`)).toBe('slider');
        expect(await chrome.evaluate(`${part('a', '.label')}.textContent`)).toBe('Semi-major axis, a [DU]');
        expect(await chrome.evaluate(`getComputedStyle(${part('scrub', '.row')}).display`)).toBe('none');
      }, 60000);
    });
  }
});
