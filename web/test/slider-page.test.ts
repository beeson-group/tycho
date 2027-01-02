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

  it('carries the attributes with which password managers skip its box, the same that tycho.ignoreAutofill sets on a field', async () => {
    await open(SIZES[0]!);
    const IGNORED = {
      autocomplete: 'off',
      'data-np-skip': '',
      'data-1p-ignore': '',
      'data-lpignore': 'true',
      'data-bwignore': '',
      'data-form-type': 'other',
      'data-protonpass-ignore': 'true',
    };
    const read = (field: string) => `Object.fromEntries(${JSON.stringify(Object.keys(IGNORED))}.map((k) => [k, ${field}.getAttribute(k)]))`;
    for (const id of ['mass', 'a', 'scrub']) expect(await chrome.evaluate(read(part(id, '.box')))).toEqual(IGNORED);
    expect(await chrome.evaluate(`(() => { const f = tycho.ignoreAutofill(document.createElement('input')); return ${read('f')}; })()`)).toEqual(IGNORED);
  }, 60000);

  it.each(SIZES)('has 16 px text in the fields on a touch screen, below which Safari zooms the page on a tap, at the size of a $size', async (s) => {
    await open(s);
    const sizes = await chrome.evaluate<string[]>(`(() => {
      const field = document.createElement('input');
      field.style.font = '14px Arial';
      document.body.append(tycho.ignoreAutofill(field));
      return [${part('a', '.box')}, ${part('span', '.box')}, ${part('span', '.box.low')}, field].map((e) => getComputedStyle(e).fontSize);
    })()`);
    expect(sizes).toEqual(s.mobile ? ['16px', '16px', '16px', '16px'] : ['12px', '12px', '12px', '14px']);
  });

  it('has a box on a touch screen that is only as wide as its longest number, and keeps its width when the value changes', async () => {
    for (const [page, ids] of [
      ['slider.html', ['mass', 'a', 'crowd', 'span']],
      ['forms.html', ['ga', 'ge', 'gw', 'sigma', 'mu', 'member']],
    ] as const) {
      await open(SIZES[1], page);
      const boxes = await chrome.evaluate<{ id: string; widths: number[]; cut: number; spare: number }[]>(`(async () => {
        const out = [];
        for (const id of ${JSON.stringify(ids)}) {
          const slider = document.getElementById(id), box = slider.shadowRoot.querySelector('.box:not(.low)');
          const ruler = box.cloneNode();
          ruler.style.cssText = 'position: absolute; width: 100ch; min-width: 0; padding: 0; border: 0; font-size: 16px;';
          box.after(ruler);
          const digit = ruler.getBoundingClientRect().width / 100;
          ruler.remove();
          if (slider.range) slider.values = [slider.min, slider.max];
          const widths = new Set();
          const steps = Array.from({ length: 17 }, (_, i) => i / 16);
          const values = steps.map((t) => (slider.scale === 'log' ? slider.min * (slider.max / slider.min) ** t : slider.min + (slider.max - slider.min) * t));
          let longest = 0, cut = 0;
          for (const value of [...values, ...slider.stops.map((stop) => stop.value)]) {
            slider.value = value;
            await new Promise((r) => requestAnimationFrame(r));
            widths.add(box.getBoundingClientRect().width);
            cut = Math.max(cut, box.scrollWidth - box.clientWidth);
            longest = Math.max(longest, box.value.length);
          }
          out.push({ id, widths: [...widths], cut, spare: Math.max(...widths) - Math.max(longest * digit, box.offsetHeight) });
        }
        return out;
      })()`);
      for (const box of boxes) {
        expect(box, box.id).toMatchObject({ widths: [expect.any(Number)], cut: 0 });
        expect(box.spare, box.id).toBeLessThanOrEqual(10.5);
      }
    }
  });

  it('has the two boxes of a range under the track in a slider without room for them beside it', async () => {
    await open(SIZES[1]);
    const places = (width: number) =>
      chrome.evaluate<{ track: number; inside: boolean; under: boolean[]; apart: boolean; tall: number }>(`(async () => {
        document.getElementById('span').style.width = '${width}px';
        ${frames}
        const r = (e) => e.getBoundingClientRect();
        const [host, rail, low, high] = [r(document.getElementById('span')), r(${part('span', '.rail')}), r(${part('span', '.box.low')}), r(${part('span', '.box:not(.low)')})];
        return {
          track: rail.width, inside: [rail, low, high].every((b) => b.left >= host.left - 0.5 && b.right <= host.right + 0.5),
          under: [low, high].map((b) => b.top >= rail.bottom), apart: low.right < high.left, tall: low.height,
        };
      })()`);
    expect(await places(340)).toMatchObject({ inside: true, under: [false, false], apart: true });
    expect(await places(200)).toEqual({ track: 200, inside: true, under: [true, true], apart: true, tall: 30 });
    expect(await places(340)).toMatchObject({ inside: true, under: [false, false], apart: true });
  });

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

  it.each(['auto auto', 'minmax(0, 2fr) minmax(0, 1fr)'])(
    'keeps the form and the place of a slider on every frame while the text of a slider beside it changes its length, in columns %s',
    async (columns) => {
      await open(SIZES[0]!);
      await chrome.evaluate(`(async () => {
        const row = document.createElement('div');
        row.id = 'row';
        row.style.cssText = 'display: grid; grid-template-columns: ${columns}; gap: 16px; width: 1100px; padding: 0 16px;';
        const mu = document.createElement('tycho-slider');
        mu.id = 'rmu';
        mu.format = (v) => (v < 1e-3 ? v.toExponential(3) : String(Number(v.toPrecision(4))));
        Object.assign(mu, { label: 'Mass ratio, μ', min: 1e-9, max: 0.5, scale: 'log', value: 0.002679, stacked: true, stops: [
          { value: 2.7e-8, label: 'Mars–Phobos' }, { value: 1.9e-7, label: 'Saturn–Enceladus' }, { value: 2.5e-5, label: 'Jupiter–Europa' },
          { value: 2.366e-4, label: 'Saturn–Titan' }, { value: 0.01215, label: 'Earth–Moon' }, { value: 0.10878, label: 'Pluto–Charon' },
        ] });
        const sigma = document.createElement('tycho-slider');
        sigma.id = 'rsigma';
        Object.assign(sigma, { label: 'Secondary parameter, σ', min: 0, max: 1, step: 0.001, value: 1, stops: [{ value: 0, label: 'S2BP' }, { value: 1, label: 'CR3BP' }] });
        row.append(mu, sigma);
        document.body.prepend(row);
        ${frames}
        window.seen = [];
        new MutationObserver((list) => { for (const m of list) seen.push('attribute ' + m.attributeName); }).observe(sigma, { attributes: true, attributeFilter: ['narrow'] });
        const look = () => {
          const r = sigma.getBoundingClientRect();
          const names = [...sigma.shadowRoot.querySelectorAll('.below > span')].map((e) => Math.round(e.getBoundingClientRect().left));
          return [r.left, r.top, r.width, r.height].map(Math.round).join(' ') + ' | ' + names.join(' ');
        };
        window.first = look();
        window.texts = new Set();
        mu.addEventListener('input', () => texts.add(${part('rmu', '.box')}.value.length));
        const watch = () => { const now = look(); if (now !== first) seen.push(now); if (!window.done) requestAnimationFrame(watch); };
        requestAnimationFrame(watch);
      })()`);
      const b = await chrome.evaluate<{ left: number; right: number; y: number }>(
        `(() => { const r = ${part('rmu', '.rail')}.getBoundingClientRect(); return { left: r.left, right: r.right, y: r.top + r.height / 2 }; })()`,
      );
      const mouse = (t: string, x: number, buttons: number) =>
        chrome.send('Input.dispatchMouseEvent', { type: t, x, y: b.y, button: 'left', buttons, clickCount: 1 });
      const x0 = b.left + (b.right - b.left) * 0.66;
      await mouse('mousePressed', x0, 1);
      for (let k = 1; k <= 20; k++) {
        await mouse('mouseMoved', x0 - (b.right - b.left) * 0.12 * Math.sin(k / 3), 1);
        await chrome.evaluate(`new Promise((r) => requestAnimationFrame(() => r()))`);
      }
      await mouse('mouseReleased', x0, 0);
      const seen = await chrome.evaluate<[number, ...string[]]>(
        `(async () => { ${frames} window.done = true; document.getElementById('row').remove(); return [texts.size, first, ...seen]; })()`,
      );
      expect(seen[0]).toBeGreaterThan(1);
      expect(seen.slice(2)).toEqual([]);
    },
    60000,
  );

  it('places a stop that gives its place there, and the others at even distances between their neighbors', async () => {
    await open(SIZES[0]!);
    await chrome.evaluate(`(async () => {
      const e = document.createElement('tycho-slider');
      e.id = 'placed';
      Object.assign(e, { label: 'Eccentricity', min: 0, max: 0.75, decimals: 4, value: 0.5, stops: [{ value: 0.0167, label: 'Earth', at: 0.25 }] });
      document.querySelector('main').prepend(e);
      e.addEventListener('input', (ev) => events.push(ev.detail.stop?.label ?? null));
      ${frames}
    })()`);
    const b = await rail('placed');
    const value = () => chrome.evaluate<number>(`document.getElementById('placed').value`);
    const centers = (sel: string) =>
      chrome.evaluate<number[]>(`[...document.getElementById('placed').shadowRoot.querySelectorAll('${sel}')].map((e) => {
        const r = e.getBoundingClientRect();
        return r.left + r.width / 2;
      })`);
    for (const sel of ['.dk', '.below > span']) {
      const found = await centers(sel);
      expect(found.length, sel).toBe(1);
      expect(Math.abs(found[0]! - xOf(b, 0.25, 1)), sel).toBeLessThan(1);
    }
    const shifts = await moved(() => drag(xOf(b, 0.5, 1), xOf(b, 0.25, 1) + 3, b.y));
    expect(shifts).toEqual([]);
    expect(await value()).toBe(0.0167);
    expect(await chrome.evaluate('events.at(-1)')).toBe('Earth');
    await drag(xOf(b, 0.25, 1), xOf(b, 0.125, 1), b.y);
    expect(await value()).toBeCloseTo(0.0167 / 2, 3);
    await drag(xOf(b, 0.125, 1), xOf(b, 0.625, 1), b.y);
    expect(await value()).toBeCloseTo((0.0167 + 0.75) / 2, 2);
    expect(Math.abs((await centers('.thumb'))[0]! - xOf(b, 0.625, 1))).toBeLessThan(1);
    const before = await value();
    await chrome.evaluate(key('placed', 'ArrowRight'));
    expect(await value()).toBeCloseTo(before + (0.75 - 0.0167) / 75, 3);

    const even = async (stops: string) => {
      await chrome.evaluate(`(async () => { document.getElementById('placed').stops = ${stops}; ${frames} })()`);
      return (await centers('.dk')).map((x) => Number(((x - b.left - b.r) / (b.right - b.left - 2 * b.r)).toFixed(2)));
    };
    expect(await even('[{ value: 0.1 }, { value: 0.2, at: 0.6 }, { value: 0.3 }]')).toEqual([0.3, 0.6, 0.8]);
    for (const at of ['0', '1', '-2', 'NaN', '7'])
      expect(await even(`[{ value: 0.1, at: ${at} }, { value: 0.2 }, { value: 0.3 }]`), at).toEqual([0.25, 0.5, 0.75]);
    expect(await even('[{ value: 0.1, at: 0.6 }, { value: 0.2, at: 0.4 }, { value: 0.3 }]')).toEqual([0.6, 0.73, 0.87]);
  }, 60000);

  it('draws a focus ring around the thumb for a key and not for a drag, and keeps the color of the name of a stop', async () => {
    await open(SIZES[0]!);
    const seen = await chrome.evaluate<{ rings: string[]; names: string[] }>(`(async () => {
      const e = document.createElement('tycho-slider');
      Object.assign(e, { label: 'Stops', min: 0, max: 1, value: 0.5, stops: [{ value: 0.2, label: 'A' }] });
      document.querySelector('main').append(e);
      ${frames}
      const [rail, thumb, name] = ['.rail', '.thumb', '.below > span'].map((q) => e.shadowRoot.querySelector(q));
      rail.setPointerCapture = () => {};
      const ring = () => getComputedStyle(thumb).outlineStyle;
      const key = (key) => thumb.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const names = [getComputedStyle(name).color];
      thumb.focus();
      const rings = [ring()];
      const r = rail.getBoundingClientRect();
      rail.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', clientX: r.x + 0.8 * r.width, clientY: r.y + 9, bubbles: true }));
      rings.push(ring());
      key('PageDown');
      rings.push(ring());
      names.push(String(e.value), getComputedStyle(name).color);
      e.remove();
      return { rings, names };
    })()`);
    expect(seen.rings).toEqual(['solid', 'none', 'solid']);
    expect(seen.names).toEqual([seen.names[0], '0.2', seen.names[0]]);
  }, 60000);

  it.each(['plain', 'colormap', 'stacked'])(
    'displays a passed stop of a %s slider in one look that does not follow the value',
    async (form) => {
      await open(SIZES[0]!);
      const looks = await chrome.evaluate<string[][]>(`(async () => {
      const e = document.createElement('tycho-slider');
      Object.assign(e, { label: 'Stops', min: 0, max: 1, step: 0.001, value: 0.5, stops: [{ value: 0.2, label: 'A' }, { value: 0.4, label: 'B' }, { value: 0.8, label: 'C' }] });
      if (${JSON.stringify(form)} === 'colormap') e.colormap = { name: 'plasma' };
      if (${JSON.stringify(form)} === 'stacked') e.stacked = true;
      document.querySelector('main').append(e);
      const look = () => [...e.shadowRoot.querySelectorAll('.dk b')].map((b) => {
        const c = getComputedStyle(b);
        return c.borderTopColor + ' ' + c.backgroundColor;
      });
      const at = async (v) => { e.value = v; ${frames} return look(); };
      const out = [await at(0.5), await at(0.7), await at(0.1)];
      e.remove();
      return out;
    })()`);
      expect(looks[0]![0]).toBe(looks[1]![0]);
      expect(looks[0]![1]).toBe(looks[1]![1]);
      expect(looks[0]![0]).toBe(looks[2]![0]);
    },
    60000,
  );

  it('paints a slider that was made while hidden in its form, with its names in their places, from the first frame in which it is shown', async () => {
    await open(SIZES[0]!);
    const painted = await chrome.evaluate<{ narrow: boolean; names: number[]; rail: number[] }>(`(async () => {
      const box = document.createElement('div');
      box.id = 'hidden-box';
      box.style.cssText = 'display: none; width: 600px;';
      const sigma = document.createElement('tycho-slider');
      box.append(sigma);
      document.body.prepend(box);
      Object.assign(sigma, { label: 'Secondary parameter, σ', min: 0, max: 1, step: 0.001, value: 1, stops: [{ value: 0, label: 'S2BP' }, { value: 1, label: 'CR3BP' }] });
      ${frames}
      box.style.display = 'block';
      const seen = await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const rail = sigma.shadowRoot.querySelector('.rail').getBoundingClientRect();
        done({
          narrow: sigma.hasAttribute('narrow'),
          names: [...sigma.shadowRoot.querySelectorAll('.below > span')].map((e) => Math.round(e.getBoundingClientRect().left - rail.left)),
          rail: [Math.round(rail.left), Math.round(rail.width)],
        });
      })));
      box.remove();
      return seen;
    })()`);
    expect(painted.narrow).toBe(false);
    expect(painted.names[0]).toBeLessThan(10);
    expect(painted.names[1]).toBeGreaterThan(painted.rail[1] - 60);
  }, 60000);

  it('lays out a slider that was set up before it was connected in the first frame after it is connected, as it is once settled', async () => {
    await open(SIZES[0]!);
    const shape = `(() => { const r = (sel) => mu.shadowRoot.querySelector(sel).getBoundingClientRect();
      return { narrow: mu.hasAttribute('narrow'), height: Math.round(mu.getBoundingClientRect().height), below: Math.round(r('.below').height),
        names: [...mu.shadowRoot.querySelectorAll('.below > span')].map((e) => [Math.round(e.getBoundingClientRect().left - r('.rail').left), Math.round(e.getBoundingClientRect().top - r('.rail').top)]) }; })()`;
    const [first, settled] = await chrome.evaluate<unknown[]>(`(async () => {
      const box = document.createElement('div');
      box.style.cssText = 'width: 520px;';
      window.mu = document.createElement('tycho-slider');
      Object.assign(mu, { label: 'Mass ratio, μ', min: 1e-9, max: 0.5, scale: 'log', stacked: true, stops: [
        { value: 2.7e-8, label: 'Mars–Phobos' }, { value: 1.9e-7, label: 'Saturn–Enceladus' }, { value: 2.5e-5, label: 'Jupiter–Europa' },
        { value: 2.366e-4, label: 'Saturn–Titan' }, { value: 0.01215, label: 'Earth–Moon' }, { value: 0.10878, label: 'Pluto–Charon' },
      ] });
      mu.value = 0.01215;
      box.append(mu);
      document.body.prepend(box);
      const first = await new Promise((done) => requestAnimationFrame(() => done(${shape})));
      ${frames}
      const settled = ${shape};
      box.remove();
      return [first, settled];
    })()`);
    expect(first).toEqual(settled);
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

      it('keeps a typed value with all its digits when it is exact, and rounds only a drag and a key to the step', async () => {
        await open(s);
        const a = `document.getElementById('a')`;
        const shown = `[${a}.value, ${part('a', '.box')}.value]`;
        await chrome.evaluate(`Object.assign(${a}, { exact: true, step: 0.001, decimals: 5 });`);
        expect(await moved(() => chrome.evaluate(type('a', '2.28512')))).toEqual([]);
        expect(await chrome.evaluate(shown)).toEqual([2.28512, '2.28512']);
        expect(await moved(() => chrome.evaluate(type('a', '2.285123456')))).toEqual([]);
        expect(await chrome.evaluate(shown)).toEqual([2.285123456, '2.28512']);
        await chrome.evaluate('events.length = 0');
        await chrome.evaluate(type('a', '2.28512', 'blur'));
        expect(await chrome.evaluate(`[events.length, ...${shown}]`)).toEqual([0, 2.285123456, '2.28512']);
        await chrome.evaluate(`${a}.max = 6`);
        expect(await chrome.evaluate(`${a}.value`)).toBe(2.285123456);
        await chrome.evaluate(key('a', 'ArrowRight'));
        expect(await chrome.evaluate(shown)).toEqual([2.286, '2.28600']);
        await chrome.evaluate(`${a}.value = 3.14159265`);
        expect(await chrome.evaluate(shown)).toEqual([3.14159265, '3.14159']);
        const b = await rail('a');
        await drag(xOf(b, 0.3, 1), xOf(b, 0.437, 1), b.y);
        const dragged = await chrome.evaluate<number>(`${a}.value`);
        expect(dragged).toBeGreaterThan(2);
        expect(dragged).toBeLessThan(3);
        expect(dragged).toBe(Number(dragged.toFixed(3)));
        const [min, max] = await chrome.evaluate<number[]>(`[${a}.min, ${a}.max]`);
        for (const [typed, kept] of [
          [min + 0.000001, min + 0.000001],
          [max - 0.000001, max - 0.000001],
          [max + 1, max],
          [min - 1, min],
        ]) {
          await chrome.evaluate(type('a', String(typed)));
          expect(await chrome.evaluate(`${a}.value`)).toBe(kept);
        }
        await chrome.evaluate(`Object.assign(${a}, { range: true, step: 0, decimals: 3 }); ${a}.values = [${min}, ${max}];`);
        await chrome.evaluate(type('a', '2.1234567', 'Enter', '.box.low'));
        await chrome.evaluate(type('a', '3.1234567', 'Enter', '.box:not(.low)'));
        expect(await chrome.evaluate(`${a}.values`)).toEqual([2.1234567, 3.1234567]);
      }, 60000);

      it('displays a range with a box for each value, the lower at the left of the track and the upper at the right', async () => {
        await open(s);
        const look = await chrome.evaluate<{ boxes: string[]; low: number[]; rail: number[]; high: number[]; thumbs: number; values: number[] }>(`(() => {
          const x = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), Math.round(b.top + b.height / 2)]; };
          return { boxes: [${part('span', '.box.low')}.value, ${part('span', '.box:not(.low)')}.value], low: x(${part('span', '.box.low')}),
            rail: x(${part('span', '.rail')}), high: x(${part('span', '.box:not(.low)')}), thumbs: ${part('span', '.rail')}.querySelectorAll('.thumb').length,
            values: span.values };
        })()`);
        expect(look.boxes).toEqual(['2.000', '8.000']);
        expect(look.values).toEqual([2, 8]);
        expect(look.thumbs).toBe(2);
        expect(look.low[1]).toBeLessThanOrEqual(look.rail[0]);
        expect(look.high[0]).toBeGreaterThanOrEqual(look.rail[1]);
        expect(Math.abs(look.low[2] - look.rail[2])).toBeLessThanOrEqual(1);
        expect(Math.abs(look.high[2] - look.rail[2])).toBeLessThanOrEqual(1);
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

      it('steps each thumb of a range with the keys, and stops a thumb at the other one', async () => {
        await open(s);
        const press = (sel: string, k: string) =>
          chrome.evaluate(`${part('span', sel)}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true }))`);
        await press('.thumb.low', 'ArrowRight');
        expect(await chrome.evaluate('span.values')).toEqual([2.01, 8]);
        await press('.thumb:not(.low)', 'ArrowLeft');
        expect(await chrome.evaluate('span.values')).toEqual([2.01, 7.99]);
        expect(await moved(() => press('.thumb.low', 'End'))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([7.99, 7.99]);
        await press('.thumb:not(.low)', 'Home');
        expect(await chrome.evaluate('span.values')).toEqual([7.99, 7.99]);
        await press('.thumb.low', 'Home');
        await press('.thumb:not(.low)', 'End');
        expect(await chrome.evaluate('span.values')).toEqual([0, 10]);
        expect(await chrome.evaluate(`${part('span', '.thumb.low')}.getAttribute('aria-valuetext')`)).toBe('0.000 TU');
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

      it('takes the value that a box of a range without a step shows, after a typed value and after a drag', async () => {
        await open(s);
        await chrome.evaluate(`span.step = 0; span.values = [2, 8];`);
        await chrome.evaluate(`{
          const b = ${part('span', '.box.low')}; b.focus(); b.value = '3.456'; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }`);
        expect(await chrome.evaluate(`[span.low, ${part('span', '.box.low')}.value]`)).toEqual([3.456, '3.456']);
        const b = await rail('span');
        await drag(xOf(b, 8, 10), xOf(b, 6.789, 10), b.y);
        const [value, shown] = await chrome.evaluate<[number, string]>(`[span.value, ${part('span', '.box:not(.low)')}.value]`);
        expect(value).toBe(Number(shown));
        expect(await chrome.evaluate('spans.at(-1)')).toEqual(['change', 3.456, value]);
      }, 60000);

      it('compares a typed value with the bounds as the box shows it, and snaps a value shown as an end to the end', async () => {
        await open(s);
        await chrome.evaluate(`span.step = 0; span.values = [1.0004, 7.9996];`);
        const typed = (sel: string, text: string) => `{
          const b = ${part('span', sel)}; b.focus(); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }`;
        const events = await chrome.evaluate<number>('spans.length');
        await chrome.evaluate(typed('.box:not(.low)', '8.00'));
        await chrome.evaluate(typed('.box.low', '1.0'));
        expect(await chrome.evaluate('[...span.values, spans.length]')).toEqual([1.0004, 7.9996, events]);
        await chrome.evaluate(typed('.box:not(.low)', '9.9996'));
        await chrome.evaluate(typed('.box.low', '0.000'));
        expect(await chrome.evaluate('span.values')).toEqual([0, 10]);
      }, 60000);

      it('steps a bound by one unit of the last digit that its box shows with ArrowUp and ArrowDown in the box', async () => {
        await open(s);
        await chrome.evaluate(`span.step = 0; span.values = [2, 8];`);
        const key = (sel: string, k: string) => `{
          const b = ${part('span', sel)}; b.focus();
          b.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }));
        }`;
        expect(await moved(() => chrome.evaluate(key('.box:not(.low)', 'ArrowUp')))).toEqual([]);
        await chrome.evaluate(key('.box.low', 'ArrowDown'));
        expect(await chrome.evaluate(`[...span.values, ${part('span', '.box.low')}.value, ${part('span', '.box:not(.low)')}.value]`)).toEqual([
          1.999,
          8.001,
          '1.999',
          '8.001',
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

      it('moves a slider without stops between its ends by a tenth of its track with Page Up and Page Down, without moving another part', async () => {
        await open(s);
        const value = (id: string) => chrome.evaluate<number>(`document.getElementById('${id}').value`);
        expect(await moved(() => chrome.evaluate(key('a', 'PageUp')))).toEqual([]);
        expect(await value('a')).toBeCloseTo(0.798, 9);
        expect(await moved(() => chrome.evaluate(key('a', 'PageDown')))).toEqual([]);
        expect(await value('a')).toBeCloseTo(0.3, 9);
        await chrome.evaluate(key('a', 'PageDown'));
        expect(await value('a')).toBe(0.02);
        await chrome.evaluate(`Object.assign(document.getElementById('a'), { min: 0, max: 4, step: 1, value: 1 })`);
        await chrome.evaluate(key('a', 'PageUp'));
        expect(await value('a')).toBe(2);
        await chrome.evaluate(key('a', 'PageDown'));
        expect(await value('a')).toBe(1);
        await chrome.evaluate(`Object.assign(document.getElementById('a'), { min: 1e-6, max: 1, step: 0, scale: 'log', value: 1e-3 })`);
        await chrome.evaluate(key('a', 'PageUp'));
        expect(Math.log10(await value('a'))).toBeCloseTo(-2.4, 6);
        const thumb = (k: number, name: string) =>
          `document.getElementById('span').shadowRoot.querySelectorAll('.thumb')[${k}].dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true, composed: true, cancelable: true }));`;
        expect(await moved(() => chrome.evaluate(thumb(0, 'PageUp') + thumb(1, 'PageDown')))).toEqual([]);
        expect(await chrome.evaluate('span.values')).toEqual([3, 7]);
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

      it('displays a slider without stops in one row, with the tracks of a group starting at one place, and no docking dot or name at its ends', async () => {
        await open(s, 'forms.html');
        const rows = await chrome.evaluate<{ name: number; rail: number; box: number; left: number; right: number; dots: number; below: string }[]>(
          `['ga', 'ge', 'gw'].map((id) => {
            const r = (sel) => document.getElementById(id).shadowRoot.querySelector(sel).getBoundingClientRect();
            const mid = (b) => Math.round(b.top + b.height / 2);
            return { name: mid(r('.name')), rail: mid(r('.rail')), box: mid(r('.box')), left: Math.round(r('.rail').left), right: Math.round(r('.box').right),
              dots: document.getElementById(id).shadowRoot.querySelectorAll('.dk').length, below: getComputedStyle(document.getElementById(id).shadowRoot.querySelector('.below')).display };
          })`,
        );
        for (const r of rows) {
          expect(Math.abs(r.name - r.rail)).toBeLessThanOrEqual(1);
          expect(Math.abs(r.box - r.rail)).toBeLessThanOrEqual(1);
          expect(r).toMatchObject({ left: rows[0]!.left, right: rows[0]!.right, dots: 0, below: 'none' });
        }
        expect(await chrome.evaluate(`document.getElementById('group').hasAttribute('narrow')`)).toBe(false);
        const info = await chrome.evaluate<{ label: number; info: [number, number]; rail: number }>(`(() => {
          const g = document.getElementById('gw');
          const i = g.querySelector('tycho-info').getBoundingClientRect();
          return { label: g.shadowRoot.querySelector('.label').getBoundingClientRect().right, info: [i.left, i.right], rail: g.shadowRoot.querySelector('.rail').getBoundingClientRect().left };
        })()`);
        expect(info.info[0]).toBeGreaterThanOrEqual(info.label);
        expect(info.info[1]).toBeLessThanOrEqual(info.rail);
        expect(await moved(() => chrome.evaluate(`${key('ga', 'End')} ${key('ge', 'End')} ${key('gw', 'Home')}`))).toEqual([]);
      }, 60000);

      it('puts the label and the box of each slider of a group above its track when the row is too narrow, without cutting a label, by the width only', async () => {
        await open(s, 'forms.html');
        await chrome.evaluate(`document.getElementById('group').style.width = '200px'`);
        await chrome.evaluate(`(async () => { ${frames} })()`);
        const forms = await chrome.evaluate<{ narrow: boolean; below: boolean; cut: boolean; full: boolean }[]>(
          `['ga', 'ge', 'gw'].map((id) => {
            const e = document.getElementById(id);
            const r = (sel) => e.shadowRoot.querySelector(sel).getBoundingClientRect();
            const label = e.shadowRoot.querySelector('.label');
            return { narrow: e.hasAttribute('narrow'), below: r('.rail').top >= r('.box').bottom - 1, cut: label.scrollWidth > label.clientWidth + 0.5,
              full: Math.abs(r('.rail').width - e.getBoundingClientRect().width) < 1 };
          })`,
        );
        for (const f of forms) expect(f).toEqual({ narrow: true, below: true, cut: false, full: true });
        expect(await moved(() => chrome.evaluate(`${key('ga', 'End')} ${key('gw', 'Home')}`))).toEqual([]);
        expect(await chrome.evaluate(`document.getElementById('group').hasAttribute('narrow')`)).toBe(true);
        await chrome.evaluate(`document.getElementById('group').style.width = ''`);
        await chrome.evaluate(`(async () => { ${frames} })()`);
        expect(await chrome.evaluate(`document.getElementById('ga').hasAttribute('narrow')`)).toBe(false);
      }, 60000);

      it('gives an end a docking dot and a name only when a stop is given there', async () => {
        await open(s, 'forms.html');
        const names = `[...document.getElementById('sigma').shadowRoot.querySelectorAll('.below > span')].map((e) => e.textContent)`;
        expect(await chrome.evaluate(`document.getElementById('sigma').shadowRoot.querySelectorAll('.dk').length`)).toBe(2);
        expect(await chrome.evaluate(names)).toEqual(['S2BP', 'Earth–Moon']);
        expect(await moved(() => chrome.evaluate(key('sigma', 'Home')))).toEqual([]);
        const sigma = await chrome.evaluate<{ name: number; rail: number }>(
          `(() => { const r = (sel) => document.getElementById('sigma').shadowRoot.querySelector(sel).getBoundingClientRect(); return { name: r('.name').top + r('.name').height / 2, rail: r('.rail').top + r('.rail').height / 2 }; })()`,
        );
        expect(Math.abs(sigma.name - sigma.rail)).toBeLessThanOrEqual(1);
      }, 60000);

      it('names a docked end in aria-valuetext and in the stop of its input and change events', async () => {
        await open(s, 'forms.html');
        const seen = await chrome.evaluate<unknown[]>(`(() => {
          const sigma = document.getElementById('sigma');
          const seen = [];
          for (const t of ['input', 'change']) sigma.addEventListener(t, (e) => seen.push([t, e.detail.stop]));
          const text = () => ${part('sigma', '.thumb')}.getAttribute('aria-valuetext');
          seen.push(text());
          ${key('sigma', 'Home')}
          seen.push(text());
          ${key('sigma', 'End')}
          seen.push(text());
          return seen;
        })()`);
        expect(seen).toEqual([
          '1.000 (Earth–Moon)',
          ['input', { value: 0, label: 'S2BP', index: 0 }],
          ['change', { value: 0, label: 'S2BP', index: 0 }],
          '0.000 (S2BP)',
          ['input', { value: 1, label: 'Earth–Moon', index: 1 }],
          ['change', { value: 1, label: 'Earth–Moon', index: 1 }],
          '1.000 (Earth–Moon)',
        ]);
      }, 60000);

      it('displays a stacked slider with its label and box above a track of the full width, and the names of its stops under it', async () => {
        await open(s, 'forms.html');
        const mu = await chrome.evaluate<{ below: boolean; full: boolean; names: number; dots: number }>(`(() => {
          const e = document.getElementById('mu');
          const r = (sel) => e.shadowRoot.querySelector(sel).getBoundingClientRect();
          return { below: r('.rail').top >= r('.box').bottom - 1 && r('.below').top >= r('.rail').bottom - 1, full: Math.abs(r('.rail').width - e.getBoundingClientRect().width) < 1,
            names: e.shadowRoot.querySelectorAll('.below > span').length, dots: e.shadowRoot.querySelectorAll('.dk').length };
        })()`);
        expect(mu).toEqual({ below: true, full: true, names: 6, dots: 6 });
        expect(await moved(() => chrome.evaluate(`${key('mu', 'End')} ${key('mu', 'Home')}`))).toEqual([]);
      }, 60000);

      it('displays the filled track of a slider with a colormap in that colormap, and a white thumb at every value', async () => {
        await open(s, 'forms.html');
        const look = `(() => { const e = document.getElementById('member'); return [getComputedStyle(e.shadowRoot.querySelector('.thumb')).backgroundColor, getComputedStyle(e.shadowRoot.querySelector('.fill')).backgroundImage]; })()`;
        const [low, image] = await chrome.evaluate<[string, string]>(look);
        expect(low).toBe('rgb(255, 255, 255)');
        const ends = await chrome.evaluate<string[]>(`[0, 1].map((t) => tycho.colormapCss('plasma', t, '#050505').replace(/,/g, ', '))`);
        expect(image.startsWith(`linear-gradient(to right, ${ends[0]}`)).toBe(true);
        expect(image.endsWith(`${ends[1]})`)).toBe(true);
        expect(await moved(() => chrome.evaluate(key('member', 'End')))).toEqual([]);
        expect((await chrome.evaluate<[string, string]>(look))[0]).toBe(low);
        await chrome.evaluate(`document.getElementById('member').disabled = true`);
        expect((await chrome.evaluate<[string, string]>(look))[1]).toBe('none');
      }, 60000);

      it.each(['alone', 'in a group'])(
        'wraps a long label of a narrow slider %s onto further lines in the width the box leaves, and keeps the wrap when the value changes',
        async (where) => {
          await open(s, 'forms.html');
          const drawn = await chrome.evaluate<{ narrow: boolean; lines: number[]; gap: number[]; cut: boolean }>(`(async () => {
            const e = document.createElement('tycho-slider');
            Object.assign(e, { label: 'Semi-major axis of the osculating orbit at epoch, a', unit: 'km', min: 0, max: 384400, decimals: 4, value: 1 });
            const host = ${JSON.stringify(where)} === 'alone' ? e : document.createElement('tycho-slider-group');
            if (host !== e) host.append(e);
            host.style.width = '366px';
            document.querySelector('main').style.width = 'auto';
            document.querySelector('main').append(host);
            ${frames}
            const label = e.shadowRoot.querySelector('.label');
            const box = e.shadowRoot.querySelector('.box');
            const look = () => [label.getBoundingClientRect(), box.getBoundingClientRect()];
            const [l0, b0] = look();
            e.value = 384400;
            ${frames}
            const [l1, b1] = look();
            const result = { narrow: e.hasAttribute('narrow'), lines: [l0.height, l1.height], gap: [b0.left - l0.right, b1.left - l1.right], cut: label.scrollWidth > label.clientWidth };
            host.remove();
            return result;
          })()`);
          expect(drawn.narrow).toBe(true);
          expect(drawn.lines[0]).toBeGreaterThan(20);
          expect(drawn.lines[1]).toBe(drawn.lines[0]);
          for (const g of drawn.gap) expect(g).toBeGreaterThanOrEqual(0);
          expect(drawn.cut).toBe(false);
        },
        60000,
      );

      it('displays a colormap given as a long list of colors with a color every 2 px of the track, so that no band of the list is skipped', async () => {
        await open(s, 'forms.html');
        const drawn = await chrome.evaluate<{ track: number; stops: number; bands: number; seen: number }>(`(async () => {
          const colors = Array.from({ length: 1000 }, (_, i) => (Math.floor(i / 25) % 2 ? '#0000ff' : '#ff0000'));
          const e = document.createElement('tycho-slider');
          Object.assign(e, { label: 'Member', min: 0, max: 999, step: 1, value: 958 });
          document.querySelector('main').append(e);
          e.colormap = { name: colors };
          ${frames}
          const ramp = e.shadowRoot.querySelector('.rail').style.getPropertyValue('--ramp');
          const stops = ramp.match(/rgb\\([^)]*\\)/g);
          const track = e.shadowRoot.querySelector('.track').clientWidth;
          const t = (k) => k / (stops.length - 1);
          const bands = new Set(stops.map((_, k) => Math.floor((t(k) * 999) / 25)));
          e.remove();
          return { track, stops: stops.length, bands: 40, seen: bands.size };
        })()`);
        expect(drawn.stops - 1).toBe(Math.min(999, Math.ceil(drawn.track / 2)));
        expect(drawn.seen).toBe(drawn.bands);
      }, 60000);

      it('gives the track and the typed value a touch target of at least 24 px, with the role slider', async () => {
        await open(s);
        const sizes = await chrome.evaluate<number[]>(
          `[${part('a', '.rail')}.offsetHeight, ${part('a', '.box')}.offsetHeight, ${part('scrub', '.rail')}.offsetHeight]`,
        );
        if (s.mobile) for (const n of sizes) expect(n).toBeGreaterThanOrEqual(24);
        expect(await chrome.evaluate(`${part('a', '.thumb')}.getAttribute('role')`)).toBe('slider');
        expect(await chrome.evaluate(`${part('a', '.label')}.textContent`)).toBe('Semi-major axis, a [DU]');
        expect(await chrome.evaluate(`[getComputedStyle(${part('scrub', '.name')}).display, getComputedStyle(${part('scrub', '.box')}).display]`)).toEqual([
          'none',
          'none',
        ]);
      }, 60000);
    });
  }
});
