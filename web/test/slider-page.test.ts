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
<tycho-slider id="span" range label="Period" unit="TU" min="0" max="10" step="0.01"></tycho-slider><div class="mark"></div>
</main><script>
const mass = document.getElementById('mass');
Object.assign(mass, { label: 'Mass ratio', min: 1e-6, max: 0.5, scale: 'log', value: 0.01215, stops: [
  { value: 3.0035e-6, label: 'Sun–Earth' }, { value: 2.366e-4, label: 'Saturn–Titan' }, { value: 0.01215, label: 'Earth–Moon' }, { value: 0.10878, label: 'Pluto–Charon' },
] });
const crowd = document.getElementById('crowd');
Object.assign(crowd, { label: 'Crowded', min: 0, max: 1, value: 0.5, decimals: 2,
  stops: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((value, i) => ({ value, label: 'Stop number ' + (i + 1) })) });
span.values = [2, 8];
window.spans = [];
for (const type of ['input', 'change']) span.addEventListener(type, (e) => spans.push([type, e.detail.low, e.detail.value]));
window.events = [];
for (const s of document.querySelectorAll('tycho-slider')) for (const type of ['input', 'change']) s.addEventListener(type, (e) => events.push([s.id, type, e.detail.value, e.detail.stop?.label ?? null]));
</script></body></html>`;

const FORMS = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; background: #050505; color: #f2f2ef; color-scheme: dark; font-family: Arial, sans-serif; }
main { display: grid; gap: 12px; padding: 16px; width: 360px; max-width: calc(100vw - 32px); box-sizing: border-box; }
</style><script src="tycho.js"></script></head><body><main>
<tycho-slider-group id="group">
  <tycho-slider id="ga" label="a" unit="DU" min="0.02" max="5" step="0.0001" value="0.3"></tycho-slider>
  <tycho-slider id="ge" label="e" min="0" max="0.95" step="0.01" value="0.2"></tycho-slider>
  <tycho-slider id="gw" label="ω" unit="deg" min="0" max="360" step="1" value="120"><tycho-info slot="info" text="The argument of periapsis."></tycho-info></tycho-slider>
</tycho-slider-group>
<tycho-slider id="sigma" label="Secondary parameter, σ" min="0" max="1" step="0.001" value="1"></tycho-slider>
<tycho-slider id="mu" stacked></tycho-slider>
<tycho-slider id="member" label="Member" min="0" max="9" step="1" value="0" colormap="plasma"></tycho-slider>
</main><script>
sigma.stops = [{ value: 0, label: 'S2BP' }, { value: 1, label: 'Earth–Moon' }];
Object.assign(mu, { label: 'Mass ratio, μ', min: 1e-9, max: 0.5, scale: 'log', value: 0.01215, stops: [
  { value: 2.7e-8, label: 'Mars–Phobos' }, { value: 1.9e-7, label: 'Saturn–Enceladus' }, { value: 2.5e-5, label: 'Jupiter–Europa' },
  { value: 2.366e-4, label: 'Saturn–Titan' }, { value: 0.01215, label: 'Earth–Moon' }, { value: 0.10878, label: 'Pluto–Charon' },
] });
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 800, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

const frames = `for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));`;
const part = (id: string, sel: string) => `document.getElementById('${id}').shadowRoot.querySelector('${sel}')`;
const key = (id: string, k: string) =>
  `${part(id, '.thumb')}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true }));`;
const type = (id: string, text: string, end = 'Enter', box = '.box') => `{
  const b = ${part(id, box)}; b.focus(); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  ${end === 'blur' ? 'b.blur();' : `b.dispatchEvent(new KeyboardEvent('keydown', { key: '${end}', bubbles: true, cancelable: true }));`}
}`;

describe.skipIf(chromePath === null)('the slider', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-slider-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'slider.html'), PAGE);
    writeFileSync(join(dir, 'forms.html'), FORMS);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: (typeof SIZES)[number], page = 'slider.html'): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, page)}` });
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

  it('keeps its value under a vertical swipe or a cancelled touch, and takes a tap and a horizontal drag of a finger', async () => {
    await open(SIZES[1]!);
    await chrome.evaluate(`scrub.value = 0; events.length = 0;`);
    const touch = (type: string, x: number, y: number) =>
      chrome.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    let b = await rail('scrub');
    await touch('touchStart', xOf(b, 100, 127), b.y);
    for (let k = 1; k <= 8; k++) await touch('touchMove', xOf(b, 100, 127) + k, b.y - 6 * k);
    await touch('touchEnd', xOf(b, 100, 127) + 8, b.y - 48);
    await chrome.evaluate(`window.scrollTo(0, 0)`);
    b = await rail('scrub');
    await touch('touchStart', xOf(b, 100, 127), b.y);
    await touch('touchCancel', xOf(b, 100, 127), b.y);
    expect(await chrome.evaluate('[scrub.value, events]')).toEqual([0, []]);
    await touch('touchStart', xOf(b, 100, 127), b.y);
    await touch('touchEnd', xOf(b, 100, 127), b.y);
    expect(await chrome.evaluate('[scrub.value, events.map((e) => e.slice(0, 3))]')).toEqual([
      100,
      [
        ['scrub', 'input', 100],
        ['scrub', 'change', 100],
      ],
    ]);
    await chrome.evaluate(`events.length = 0;`);
    await touch('touchStart', xOf(b, 30, 127), b.y);
    for (let k = 1; k <= 8; k++) await touch('touchMove', xOf(b, 30 + (30 * k) / 8, 127), b.y + (k % 2));
    await touch('touchEnd', xOf(b, 60, 127), b.y);
    const events = await chrome.evaluate<[string, string, number][]>('events');
    expect(await chrome.evaluate('scrub.value')).toBe(60);
    expect(events.filter(([, t]) => t === 'input').length).toBeGreaterThan(1);
    expect(events.filter(([, t]) => t === 'change')).toEqual([['scrub', 'change', 60, null]]);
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

      it('emits one change on release after a drag away from its value and back, and none after a press that does not move it', async () => {
        await open(s);
        await chrome.evaluate(`scrub.value = 0; events.length = 0;`);
        const b = await rail('scrub');
        const mouse = (t: string, x: number, buttons: number) =>
          chrome.send('Input.dispatchMouseEvent', { type: t, x, y: b.y, button: 'left', buttons, clickCount: 1 });
        await drag(b.left + b.r, b.left - 20, b.y);
        expect(await chrome.evaluate('events')).toEqual([]);
        const mid = (b.left + b.right) / 2;
        await mouse('mousePressed', b.left + b.r, 1);
        await mouse('mouseMoved', mid, 1);
        await mouse('mouseMoved', b.left - 20, 1);
        await mouse('mouseReleased', b.left - 20, 0);
        const events = await chrome.evaluate<[string, string, number][]>('events');
        expect(await chrome.evaluate('scrub.value')).toBe(0);
        expect(events.filter(([, t]) => t === 'input').length).toBeGreaterThan(0);
        expect(events.filter(([, t]) => t === 'change')).toEqual([['scrub', 'change', 0, null]]);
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

      it('drags each thumb of a range without moving another part, and the thumbs do not cross', async () => {
        await open(s);
        const b = await rail('span');
        expect(await moved(() => drag(xOf(b, 2, 10), xOf(b, 4, 10), b.y))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([4, 8]);
        expect(await moved(() => drag(xOf(b, 8, 10), xOf(b, 6, 10), b.y))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([4, 6]);
        expect(await chrome.evaluate('spans.at(-1)')).toEqual(['change', 4, 6]);
        expect(await moved(() => drag(xOf(b, 4, 10), xOf(b, 9, 10), b.y))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([6, 6]);
        expect(await chrome.evaluate(`[${part('span', '.box.low')}.value, ${part('span', '.box:not(.low)')}.value]`)).toEqual(['6.000', '6.000']);
        await drag(xOf(b, 6, 10) - 1, xOf(b, 1, 10), b.y);
        await drag(xOf(b, 6, 10) + 1, xOf(b, 9, 10), b.y);
        expect(await chrome.evaluate('span.values')).toEqual([1, 9]);
      }, 60000);

      it('takes a typed value into each box of a range, and clamps it at the other value', async () => {
        await open(s);
        const typed = (sel: string, text: string) => `{
          const b = ${part('span', sel)}; b.focus(); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }`;
        expect(await moved(() => chrome.evaluate(typed('.box.low', '3.5')))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([3.5, 8]);
        expect(await chrome.evaluate('spans')).toEqual([
          ['input', 3.5, 8],
          ['change', 3.5, 8],
        ]);
        await chrome.evaluate(typed('.box:not(.low)', '1'));
        expect(await chrome.evaluate('span.values')).toEqual([3.5, 3.5]);
        expect(await chrome.evaluate(`${part('span', '.box:not(.low)')}.value`)).toBe('3.500');
        await chrome.evaluate(typed('.box.low', '12'));
        expect(await chrome.evaluate('span.values')).toEqual([3.5, 3.5]);
        const attributes = await chrome.evaluate<string[][]>(`[...${part('span', '.rail')}.getRootNode().querySelectorAll('.box')].map((b) =>
          [...b.attributes].map((a) => a.name).filter((n) => n !== 'class' && n !== 'style' && n !== 'aria-label').sort())`);
        expect(attributes[0]).toEqual(attributes[1]);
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
    });
  }
});
