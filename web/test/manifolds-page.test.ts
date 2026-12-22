import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the manifolds needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, mobile: false },
  { name: 'a phone of 320 px', width: 320, height: 640, mobile: true },
] as const;
const THEMES = ['dark', 'light'] as const;

const PAGE = (theme: 'dark' | 'light', camera: '2d' | '3d') => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { color-scheme: ${theme}; }
html, body { margin: 0; height: 100%; background: Canvas; color: CanvasText; font: 13px/1.4 system-ui, sans-serif; }
body { display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
tycho-viewer { display: block; min-width: 0; height: 100vh; }
aside { box-sizing: border-box; height: 100vh; overflow-y: auto; padding: 8px 12px; display: grid; align-content: start; gap: 8px; }
@media (max-width: 600px) { body { grid-template-columns: minmax(0, 1fr); grid-template-rows: 45vh 55vh; } tycho-viewer, aside { height: auto; min-height: 0; } }
</style>
<script src="tycho.js"></script></head><body>
<tycho-viewer theme="${theme}"></tycho-viewer>
<aside><h2 class="above">Orbit</h2><tycho-slider class="above" label="Member" min="0" max="40" step="1" value="12"></tycho-slider>
<tycho-manifolds></tycho-manifolds><p class="below">Below the section</p></aside>
<script>
const v = document.querySelector('tycho-viewer');
const m = document.querySelector('tycho-manifolds');
const SAMPLES = 241;
const BRANCH = ['Ws+', 'Ws-', 'Wu+', 'Wu-'];
const arcs = [];
BRANCH.forEach((branch, b) => {
  for (let k = 0; k < 2; k++) {
    const time = new Float64Array(SAMPLES);
    const states = new Float64Array(6 * SAMPLES);
    const y0 = (b * 2 + k) * 0.25 - 0.875;
    for (let i = 0; i < SAMPLES; i++) {
      const t = (6 * i) / (SAMPLES - 1);
      time[i] = branch[1] === 's' ? -t : t;
      states[6 * i] = -1.5 + t / 2;
      states[6 * i + 1] = y0;
      states[6 * i + 3] = 0.5;
    }
    arcs.push({ branch, time, states });
  }
});
const orbit = new Float64Array(3 * 2 * 65);
for (let i = 0; i < 65; i++) { const th = (2 * Math.PI * i) / 64; orbit[3 * i] = 0.2 * Math.cos(th); orbit[3 * i + 1] = 1.2 + 0.1 * Math.sin(th); }
let picked = null;
let shown = '';
const sceneOf = (packed) => ({
  format: 'tycho-scene', version: tycho.SCENE_MAJOR + '.' + tycho.SCENE_MINOR,
  frames: { rotating: {} },
  trajectory_sets: {
    orbit: { frame: 'rotating', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } },
    ...Object.fromEntries(Object.entries(packed.sets).map(([k, s]) => [k, { frame: 'rotating', ...s }])),
  },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'rotating',
      reference: { sets: { set: 'orbit' }, member: { index: 0 } },
      camera: ${camera === '2d' ? `{ kind: '2d', keyframes: [{ at: 0, center: [0, 0], width: 4 }] }` : `{ kind: '3d', keyframes: [{ at: 0, center: [0, 0, 0], width: 4, azimuth: -90, elevation: 90 }] }`},
      layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', fit: false, width: 2 }, ...tycho.manifoldLayers('${theme}', Object.keys(packed.sets))],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
});
const orbitArrays = { 'orbit/offsets': Uint32Array.of(0, 65), 'orbit/positions': { data: orbit.slice(0, 195), shape: [65, 3] }, 'orbit/time': Float64Array.from({ length: 65 }, (_, i) => i) };
async function show() {
  const value = m.value;
  const chosen = arcs.map((a, i) => i).filter((i) => value.branches[arcs[i].branch]);
  const packed = tycho.manifoldArrays(chosen.map((i) => arcs[i]), value.duration * m.period, picked === null ? null : chosen.indexOf(picked));
  window.packed = { packed, chosen };
  const key = JSON.stringify(Object.entries(packed.sets).map(([k, s]) => [k, s.trajectories]));
  if (key === shown) await v.updateArrays(packed.arrays);
  else await v.loadArrays(sceneOf(packed), { ...orbitArrays, ...packed.arrays }, { keepView: shown !== '' });
  shown = key;
}
window.events = [];
m.addEventListener('input', (e) => { events.push(['input', e.detail.key]); if (e.detail.key === 'branches' || e.detail.key === 'duration') show(); });
m.addEventListener('change', (e) => events.push(['change', e.detail.key]));
v.addEventListener('click', (e) => {
  const hit = v.trajectoryAt(e.clientX, e.clientY, ['manifold-stable', 'manifold-unstable']);
  if (hit === null) return;
  picked = window.packed.chosen[window.packed.packed.members[hit.set][hit.member]];
  const a = arcs[picked];
  m.arc = { phase: 0.25 * picked, state: Array.from(a.states.slice(0, 6)), stop: 'escape' };
  show();
});
m.sources = [{ value: 'member', label: 'Member' }, ...[1, 2, 3, 4, 5].map((k) => ({ value: 'L' + k, label: 'L' + k, disabled: k > 3 }))];
m.period = 2.5;
m.targets = [{ id: 'corrector', label: 'Corrector' }];
const frame = () => new Promise((r) => requestAnimationFrame(r));
window.audit = ${AUDIT};
const ready = (async () => {
  await show();
  v.pause();
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) await frame();
})();
</script></body></html>`;

const KM = `{ length: 384400, lengthUnit: 'km', velocity: 1.0183, velocityUnit: 'km/s', time: 4.3425, timeUnit: 'days' }`;
const part = (sel: string) => `m.shadowRoot.querySelector('${sel}')`;
const thumb = (key: string) => `${part(`tycho-slider[data-key=${key}]`)}.shadowRoot.querySelector('.thumb')`;
const press = (key: string, k: string) =>
  `${thumb(key)}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true }));`;
const figures = (texts: string[]) => texts.map((t) => t.replace(/ /g, '\u2007'));
const ARC = `m.arc = { phase: 1.2345, state: [-0.8361, 0.0123, 0.0, 0.0021, -0.2634, 0.0], stop: 'secondary' }; m.object = { kind: 'trajectory' };`;

interface Change {
  name: string;
  setup?: string;
  act: string;
}

const CHANGES: Change[] = [
  ...['Ws+', 'Ws-', 'Wu+', 'Wu-'].map((b) => ({ name: `toggle ${b}`, act: `${part(`.chip[data-branch="${b}"]`)}.click();` })),
  { name: 'step N', act: press('count', 'ArrowRight') },
  { name: 'step N to its end', act: press('count', 'End') },
  { name: 'step the offset', act: press('offset', 'ArrowLeft') },
  { name: 'step the duration', act: press('duration', 'ArrowLeft') },
  { name: 'pick another source', act: `const s = ${part('select')}; s.value = 'L2'; s.dispatchEvent(new Event('change', { bubbles: true }));` },
  { name: 'show a status', act: `m.status = { label: 'Computing 037/096' };` },
  { name: 'change the status', setup: `m.status = { label: 'Computing 001/096' };`, act: `m.status = { label: 'Computing 096/096' };` },
  {
    name: 'show a status with an info icon',
    setup: `m.status = { label: 'Computing 001/096' };`,
    act: `m.status = { label: 'Krein quartet', info: 'Four multipliers of the orbit are complex and off the unit circle.' };`,
  },
  {
    name: 'clear the status',
    setup: `m.status = { label: 'Krein quartet', info: 'Four complex multipliers.' };`,
    act: `m.status = null;`,
  },
  { name: 'pick an arc', act: ARC },
  { name: 'clear the arc', setup: ARC, act: `m.arc = null; m.object = null;` },
  { name: 'switch to km and days', act: `m.units = ${KM};` },
  { name: 'switch to km and days with an arc', setup: ARC, act: `m.units = ${KM};` },
  { name: 'set a new period', act: `m.period = 11.7;` },
  ...(['collinear', 'spiral', 'mobius', 'none'] as const).map((k) => ({ name: `switch to the kind ${k}`, act: `m.kind = '${k}';` })),
  { name: 'switch back to the kind orbit', setup: `m.kind = 'none';`, act: `m.kind = 'orbit';` },
];

describe.skipIf(chromePath === null)('the section <tycho-manifolds>', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-manifolds-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const theme of THEMES) for (const camera of ['2d', '3d'] as const) writeFileSync(join(dir, `${theme}-${camera}.html`), PAGE(theme, camera));
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = `for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));`;

  async function open(size: (typeof SIZES)[number], theme: (typeof THEMES)[number], camera: '2d' | '3d' = '2d', opened = true): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.mobile, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: size.mobile ? 'coarse' : 'fine' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${theme}-${camera}.html`)}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`(async () => { await ready; ${opened ? `${part('.head')}.click();` : ''} ${frames} })()`);
  }

  async function offenders(size: (typeof SIZES)[number], theme: (typeof THEMES)[number], c: Change): Promise<string[]> {
    await open(size, theme);
    await chrome.evaluate(`(async () => { ${c.setup ?? ''} ${frames} await new Promise((r) => setTimeout(r, 50)); ${frames} audit.snap(); })()`);
    await chrome.evaluate(`(async () => { ${c.act} })()`);
    const out = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
      `(async () => { ${frames} return audit.diff(); })()`,
    );
    return out.map((o) => `${c.name}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
  }

  for (const size of SIZES) {
    for (const theme of THEMES) {
      it(`moves only what is below the section when it is opened or closed, on ${size.name} in the ${theme} theme`, async () => {
        await open(size, theme, '2d', false);
        for (const step of ['open', 'close']) {
          await chrome.evaluate(`(async () => { ${frames} audit.snap(); ${part('.head')}.click(); })()`);
          const out = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
            `(async () => { ${frames} return audit.diff(); })()`,
          );
          const allowed = out.filter(
            (o) =>
              (o.element.includes('p.below') && o.dx === 0 && o.dw === 0 && o.dh === 0) ||
              (o.element.endsWith('tycho-manifolds') && o.dx === 0 && o.dy === 0 && o.dw === 0),
          );
          expect(
            out.filter((o) => !allowed.includes(o)),
            step,
          ).toEqual([]);
          expect(allowed.length, step).toBeGreaterThan(0);
          expect(await chrome.evaluate<string>(`${part('.head')}.getAttribute('aria-expanded')`)).toBe(step === 'open' ? 'true' : 'false');
        }
        expect(await chrome.evaluate('events')).toEqual([
          ['input', 'open'],
          ['change', 'open'],
          ['input', 'open'],
          ['change', 'open'],
        ]);
      }, 60000);

      it(`does not move any part when a control, the status, the arc, the units, or the kind changes, apart from the info icon that follows a changed label, on ${size.name} in the ${theme} theme`, async () => {
        const found: string[] = [];
        for (const c of CHANGES) found.push(...(await offenders(size, theme, c)));
        expect(found).toEqual([]);
      }, 300000);
    }

    it(`shows the select Source between the button and the status only while the section is open, as wide as its widest source, with every status whole and in place, on ${size.name}`, async () => {
      await open(size, 'dark', '2d', false);
      const row = `(async () => {
        ${frames}
        const box = (q) => { const r = m.shadowRoot.querySelector(q).getBoundingClientRect(); return [r.left, r.right, Math.round(r.top + r.height / 2)]; };
        const text = ${part('.status span')};
        const select = ${part('select')};
        return {
          shown: select.checkVisibility({ visibilityProperty: true }),
          head: box('.head'), select: box('select'), status: box('.status'), text: box('.status span'),
          whole: text.scrollWidth <= text.clientWidth,
        };
      })()`;
      interface Row {
        shown: boolean;
        head: number[];
        select: number[];
        status: number[];
        text: number[];
        whole: boolean;
      }
      await chrome.evaluate(`m.status = { label: 'Computing 037/096' };`);
      const closed = await chrome.evaluate<Row>(row);
      await chrome.evaluate(`${part('.head')}.click();`);
      const opened = await chrome.evaluate<Row>(row);
      await chrome.evaluate(`${part('.head')}.click();`);
      const again = await chrome.evaluate<Row>(row);
      expect([closed.shown, opened.shown, again.shown]).toEqual([false, true, false]);
      expect([closed.status, closed.text, again.status, again.text]).toEqual([opened.status, opened.text, opened.status, opened.text]);
      const { head, select, status } = opened;
      expect(select[0]).toBeGreaterThan(head[1]!);
      expect(status[0]).toBeGreaterThan(select[1]!);
      expect([select[2], status[2]]).toEqual([head[2], head[2]]);
      expect(
        await chrome.evaluate<number>(
          `(() => { const g = document.createElement('canvas').getContext('2d'); g.font = getComputedStyle(${part('select')}).font; return g.measureText('Member').width; })()`,
        ),
      ).toBeGreaterThan(select[1]! - select[0]! - 44);
      await chrome.evaluate(`${part('.head')}.click();`);
      for (const status of [
        `{ label: 'Computing 037/096' }`,
        ...['krein', 'stable', 'unconverged', 'empty', 'computing'].map((k) => `tycho.MANIFOLD_STATUS.${k}`),
        `{ ...tycho.MANIFOLD_STATUS.failed, label: 'Failed 003/096' }`,
      ]) {
        for (const font of ['', 'Verdana, "DejaVu Sans"']) {
          await chrome.evaluate(`m.style.setProperty('--tycho-font', '${font}'); m.status = null;`);
          const width = await chrome.evaluate<number>(`(async () => { ${frames} return m.getBoundingClientRect().width; })()`);
          await chrome.evaluate(`m.status = ${status};`);
          expect((await chrome.evaluate<Row>(row)).whole, `${status} ${font}`).toBe(true);
          expect(await chrome.evaluate<number>('m.getBoundingClientRect().width'), `${status} ${font}`).toBe(width);
        }
      }
    }, 60000);

    it(`leaves out the selected manifold arc and its Object menu when not pickable, and moves only what is below, on ${size.name}`, async () => {
      await open(size, 'dark');
      expect(await chrome.evaluate('m.pickable')).toBe(true);
      await chrome.evaluate(`(async () => { ${ARC} ${frames} audit.snap(); m.pickable = false; })()`);
      const out = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
        `(async () => { ${frames} return audit.diff(); })()`,
      );
      const allowed = out.filter(
        (o) =>
          (o.element.includes('p.below') && o.dx === 0 && o.dy < 0 && o.dw === 0 && o.dh === 0) ||
          (o.element.endsWith('tycho-manifolds') && o.dx === 0 && o.dy === 0 && o.dw === 0 && o.dh < 0),
      );
      expect(out.filter((o) => !allowed.includes(o))).toEqual([]);
      expect(allowed.length).toBe(2);
      const parts = `['.arc', 'tycho-readouts', 'tycho-object-menu'].map((s) => m.shadowRoot.querySelector(s) !== null)`;
      expect(await chrome.evaluate(`[m.pickable, m.shadowRoot.textContent.includes('Selected manifold arc'), ...${parts}]`)).toEqual([
        false,
        false,
        false,
        false,
        false,
      ]);
    }, 60000);

    it(`fires input and change with the key of each control, and keeps the value in DU and periods, on ${size.name}`, async () => {
      await open(size, 'dark');
      await chrome.evaluate(`(async () => {
        events.length = 0;
        ${part('.chip[data-branch="Ws-"]')}.click();
        ${press('count', 'ArrowRight')}
        ${press('offset', 'Home')}
        m.units = ${KM};
        ${press('duration', 'End')}
        const s = ${part('select')}; s.value = 'L3'; s.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      expect(await chrome.evaluate('events')).toEqual([
        ['input', 'branches'],
        ['change', 'branches'],
        ['input', 'count'],
        ['change', 'count'],
        ['input', 'offset'],
        ['change', 'offset'],
        ['input', 'duration'],
        ['change', 'duration'],
        ['input', 'source'],
        ['change', 'source'],
      ]);
      const value = await chrome.evaluate<Record<string, unknown>>('m.value');
      expect(value).toMatchObject({ open: true, source: 'L3', branches: { 'Ws+': true, 'Ws-': false, 'Wu+': true, 'Wu-': true }, count: 25 });
      expect(value.offset as number).toBeCloseTo(1e-8, 12);
      expect(value.duration as number).toBeCloseTo(6, 9);
      expect(await chrome.evaluate(`[...${part('select')}.options].map((o) => o.disabled)`)).toEqual([false, false, false, false, true, true]);
    }, 60000);

    it(`has a stop at each period up to the longest duration, with at most six names that do not overlap, moves no part when the longest duration changes, and clamps the duration to it, on ${size.name}`, async () => {
      await open(size, 'dark');
      const seen = await chrome.evaluate<{ names: string[]; apart: number; moved: string[]; clamped: number; back: number }[]>(`(async () => {
        const out = [];
        const slider = ${part('tycho-slider[data-key=duration]')};
        for (const periods of [6, 11, 14, 15, 8]) {
          m.periods = 15;
          m.value = { ...m.value, duration: 15 };
          ${frames}
          audit.snap();
          m.periods = periods;
          ${frames}
          const moved = audit.diff().filter((o) => !o.element.includes('tycho-slider')).map((o) => o.element);
          const names = [...slider.shadowRoot.querySelectorAll('.below span')].filter((s) => s.textContent !== '');
          const boxes = names.map((s) => s.getBoundingClientRect()).sort((a, b) => a.left - b.left);
          const clamped = m.value.duration;
          m.periods = 15;
          out.push({
            names: names.map((s) => s.textContent),
            apart: Math.min(...boxes.slice(1).map((b, k) => b.left - boxes[k].right)),
            moved,
            clamped,
            back: m.value.duration,
          });
        }
        return out;
      })()`);
      expect(seen.map((s) => s.names)).toEqual([
        ['1T', '2T', '3T', '4T', '5T', '6T'],
        ['1T', '3T', '5T', '7T', '9T', '11T'],
        ['2T', '5T', '8T', '11T', '14T'],
        ['3T', '6T', '9T', '12T', '15T'],
        ['2T', '4T', '6T', '8T'],
      ]);
      expect(seen.map((s) => s.clamped)).toEqual([6, 11, 14, 15, 8]);
      expect(seen.map((s) => s.back)).toEqual([6, 11, 14, 15, 8]);
      expect(seen.flatMap((s) => s.moved)).toEqual([]);
      for (const s of seen) expect(s.apart, s.names.join(' ')).toBeGreaterThan(4);
      expect(await chrome.evaluate(`[0, 3.2, 40, NaN].map((p) => { m.periods = p; return m.periods; })`)).toEqual([6, 6, 15, 6]);
    }, 60000);

    it(`disables in place the controls that do not apply to each kind, on ${size.name}`, async () => {
      await open(size, 'dark');
      const state = `(() => ({
        chips: [...m.shadowRoot.querySelectorAll('.chip')].map((c) => (c.disabled ? '-' : '') + c.textContent.replace(/\\s/g, '')),
        sliders: [...m.shadowRoot.querySelectorAll('tycho-slider')].map((s) => s.disabled),
        source: ${part('select')}.disabled,
      }))()`;
      const seen: Record<string, unknown> = {};
      for (const kind of ['orbit', 'collinear', 'spiral', 'mobius', 'none'])
        seen[kind] = await chrome.evaluate(`(() => { m.kind = '${kind}'; return ${state}; })()`);
      expect(seen).toEqual({
        orbit: { chips: ['Ws+', 'Ws−', 'Wu+', 'Wu−'], sliders: [false, false, false], source: false },
        collinear: { chips: ['Ws+', 'Ws−', 'Wu+', 'Wu−'], sliders: [true, false, false], source: false },
        spiral: { chips: ['Ws', '-Ws−', 'Wu', '-Wu−'], sliders: [false, false, false], source: false },
        mobius: { chips: ['Ws', '-Ws−', 'Wu', '-Wu−'], sliders: [false, false, false], source: false },
        none: { chips: ['-Ws+', '-Ws−', '-Wu+', '-Wu−'], sliders: [true, true, true], source: false },
      });
    }, 60000);

    it(`writes the selected manifold arc in fixed digits in DU or in km, and blank without an arc, on ${size.name}`, async () => {
      await open(size, 'dark');
      const values = `[...m.shadowRoot.querySelector('tycho-readouts').shadowRoot.querySelectorAll('dd b')].map((b) => b.textContent)`;
      expect(await chrome.evaluate(values)).toEqual(['', '', '', '', '', '', '', '']);
      await chrome.evaluate(ARC);
      expect(await chrome.evaluate(values)).toEqual(
        figures([' 1.2345', 'Secondary', '‒0.836100', ' 0.002100', ' 0.012300', '‒0.263400', ' 0.000000', ' 0.000000']),
      );
      await chrome.evaluate(`m.units = ${KM};`);
      expect(await chrome.evaluate(values)).toEqual(
        figures(['  5.361', 'Secondary', ' ‒321396.8', '  0.00214', '    4728.1', ' ‒0.26822', '       0.0', '  0.00000']),
      );
      expect(
        await chrome.evaluate(`[...m.shadowRoot.querySelector('tycho-readouts').shadowRoot.querySelectorAll('dt > span')].map((s) => s.textContent)`),
      ).toEqual(['Phase, τ [days]', 'Stop', 'x [km]', 'vx [km/s]', 'y [km]', 'vy [km/s]', 'z [km]', 'vz [km/s]']);
      expect(await chrome.evaluate(`[...m.shadowRoot.querySelectorAll('tycho-slider')].map((s) => s.shadowRoot.querySelector('.label').textContent)`)).toEqual([
        'Number of arcs',
        'Offset [km]',
        'Duration [days]',
      ]);
    }, 60000);

    it(`places the sliders of the arc count and the offset side by side in one row with their tracks level, and the duration below them across the section, with each label on as many lines in DU as in km, and on one line in a section 351 px wide as on a phone 375 px wide, on ${size.name}`, async () => {
      await open(size, 'dark');
      const rows = `(async () => { ${frames} const box = (e) => e.getBoundingClientRect(); const section = box(${part('.sliders')}); return ['count', 'offset', 'duration'].map((k) => { const s = ${part('.sliders')}.querySelector('[data-key=' + k + ']'); const r = box(s); const rail = box(s.shadowRoot.querySelector('.rail')); return { left: Math.round(r.left - section.left), right: Math.round(section.right - r.right), rail: Math.round(rail.top), lines: ((l) => Math.round(box(l).height / parseFloat(getComputedStyle(l).lineHeight)))(s.shadowRoot.querySelector('.label')) }; }); })()`;
      const lines: number[][] = [];
      for (const units of [`{ length: 1, lengthUnit: 'DU', velocity: 1, velocityUnit: 'DU/TU', time: 1, timeUnit: 'TU' }`, KM]) {
        await chrome.evaluate(`m.units = ${units};`);
        const [count, offset, duration] = await chrome.evaluate<{ left: number; right: number; rail: number; lines: number }[]>(rows);
        expect(count!.rail, units).toBe(offset!.rail);
        expect(count!.left, units).toBe(0);
        expect(offset!.right, units).toBe(0);
        expect(count!.right, units).toBeGreaterThan(0);
        expect(duration!.rail, units).toBeGreaterThan(count!.rail);
        expect([duration!.left, duration!.right], units).toEqual([0, 0]);

        lines.push([count!.lines, offset!.lines, duration!.lines]);
      }
      expect(lines[1]).toEqual(lines[0]);
      expect(lines[0]![0]).toBe(1);
      expect(lines[0]![2]).toBe(1);
      await chrome.evaluate(`m.style.width = '351px';`);
      const wide = await chrome.evaluate<{ rail: number; lines: number }[]>(rows);
      await chrome.evaluate(`m.style.width = '';`);
      expect(wide.map((w) => w.lines)).toEqual([1, 1, 1]);
      expect(wide[0]!.rail).toBe(wide[1]!.rail);
    }, 60000);

    it(`keeps the info icons of the readouts in place when the units change, on ${size.name}`, async () => {
      await open(size, 'dark');
      const icons = `(async () => { ${frames} return [...${part('tycho-readouts')}.shadowRoot.querySelectorAll('tycho-info')].map((i) => { const r = i.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round); }); })()`;
      await chrome.evaluate(`(async () => { ${ARC} })()`);
      const before = await chrome.evaluate<number[][]>(icons);
      await chrome.evaluate(`m.units = ${KM};`);
      expect(before).toHaveLength(2);
      expect(await chrome.evaluate<number[][]>(icons)).toEqual(before);
    }, 60000);

    it(`shows the status in the header row, right of the disclosure, with its info icon after the text, and hides it in place while closed, on ${size.name}`, async () => {
      await open(size, 'dark');
      const rows = await chrome.evaluate<
        { label: string; row: number[]; head: number[]; text: number[]; icon: number[]; clipped: boolean; info: boolean; right: number }[]
      >(`(async () => {
        const out = [];
        const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((x) => Math.round(x)); };
        const statuses = [
          { label: 'Computing 096/096' },
          { label: 'No member in range' },
          { label: 'Linearly stable', info: 'Every multiplier of the orbit is within 1e-3 of the unit circle.' },
          { label: 'Not converged', info: 'The state transition matrix is not symplectic within 1e-6.' },
          { label: 'Failed 006/096', info: 'The step of the integrator became too small away from both bodies.' },
          null,
        ];
        for (const st of statuses) {
          m.status = st;
          ${frames}
          const text = ${part('.status span')};
          out.push({
            label: text.textContent,
            row: box(${part('.top')}),
            head: box(${part('.head')}),
            text: box(text),
            icon: box(${part('.status tycho-info')}),
            clipped: text.scrollWidth > text.clientWidth,
            info: st?.info !== undefined,
            right: Math.round(document.querySelector('aside').getBoundingClientRect().right),
          });
        }
        return out;
      })()`);
      const [first] = rows;
      for (const r of rows) {
        expect(r.row, r.label).toEqual(first!.row);
        expect(r.head, r.label).toEqual(first!.head);
        expect(r.icon, r.label).toEqual(first!.icon);
        expect(r.clipped, r.label).toBe(false);
        expect(r.row[2], r.label).toBeLessThanOrEqual(r.right);
        expect(r.row[3] - r.row[1], r.label).toBe(r.head[3] - r.head[1]);
        if (r.label === '') continue;
        expect(r.text[0], r.label).toBeGreaterThan(r.head[2]);
        expect(r.text[2], r.label).toBeLessThanOrEqual(r.info ? r.icon[0] : r.row[2]);
        expect(r.text[1], r.label).toBeGreaterThanOrEqual(r.row[1]);
        expect(r.text[3], r.label).toBeLessThanOrEqual(r.row[3]);
      }
      const closed = await chrome.evaluate<string[]>(`(async () => {
        m.status = { label: 'Computing 037/096' };
        ${frames}
        const before = ${part('.status span')}.getBoundingClientRect();
        ${part('.head')}.click();
        ${frames}
        const after = ${part('.status span')}.getBoundingClientRect();
        return [getComputedStyle(${part('.status')}).visibility, String(before.left === after.left && before.top === after.top && before.width === after.width)];
      })()`);
      expect(closed).toEqual(['hidden', 'true']);
    }, 60000);

    it(`writes the values in the formats of the units, with every value inside its box, on ${size.name}`, async () => {
      await open(size, 'dark');
      const formats = `{ phase: { decimals: 3, integers: 6 }, length: { decimals: 1, integers: 10, signed: true }, duration: { decimals: 3, integers: 7 } }`;
      const seen = await chrome.evaluate<{ values: string[]; duration: string; clipped: string[] }>(`(async () => {
        m.period = 4263.19;
        m.units = { length: 208321281.7, lengthUnit: 'km', velocity: 25.24, velocityUnit: 'km/s', time: 95.53, timeUnit: 'days', formats: ${formats} };
        m.value = { ...m.value, duration: 6 };
        m.arc = { phase: 4263.0, state: [-4.99, 4.99, -4.99, 0.1, -0.2, 0.0], stop: 'escape' };
        ${frames}
        const values = [...m.shadowRoot.querySelector('tycho-readouts').shadowRoot.querySelectorAll('dd b')];
        const box = ${part('tycho-slider[data-key=duration]')}.shadowRoot.querySelector('input.box:not(.low)');
        return {
          values: values.map((b) => b.textContent),
          duration: box.value,
          clipped: [...values, box].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent || e.value),
        };
      })()`);
      expect(seen.values.slice(0, 3)).toEqual(figures(['407244.390', 'Escape', '‒1039523195.7']));
      expect(seen.duration).toMatch(/^\d{7}\.\d{3}$/);
      expect(seen.clipped).toEqual([]);
      expect(await chrome.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(size.width);
    }, 60000);

    it(`gives the controls touch targets of 44 px on a coarse pointer and 30 px otherwise, within the width of the side panel, on ${size.name}`, async () => {
      await open(size, 'light');
      const boxes = await chrome.evaluate<{ h: number; right: number; aside: number }[]>(`(() => {
        const aside = document.querySelector('aside').getBoundingClientRect().right;
        return [${part('.head')}, ${part('select')}, ...m.shadowRoot.querySelectorAll('.chip')].map((e) => ({ h: e.getBoundingClientRect().height, right: e.getBoundingClientRect().right, aside }));
      })()`);
      for (const b of boxes) {
        expect(b.h).toBeGreaterThanOrEqual(size.mobile ? 44 : 30);
        expect(b.right).toBeLessThanOrEqual(b.aside);
      }
      expect(await chrome.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(size.width);
    }, 60000);
  }

  for (const camera of ['2d', '3d'] as const) {
    it(`finds the arc under a click with trajectoryAt under a ${camera} camera, and none beyond the reach`, async () => {
      await open(SIZES[0], 'dark', camera);
      const at = (x: number, y: number) => `(() => {
        const r = v.shadowRoot.querySelector('.panel .pbody').getBoundingClientRect();
        const s = r.width / 4;
        return [r.left + r.width / 2 + ${x} * s, r.top + r.height / 2 - ${y} * s];
      })()`;
      const hit = async (x: number, y: number, dy = 0, reach?: number) => {
        const [cx, cy] = await chrome.evaluate<[number, number]>(at(x, y));
        return chrome.evaluate(`v.trajectoryAt(${cx}, ${cy + dy}, ['manifold-stable', 'manifold-unstable']${reach === undefined ? '' : `, ${reach}`})`);
      };
      expect(await hit(-1, -0.875)).toEqual({ set: 'manifold-stable', member: 0 });
      expect(await hit(-0.5, -0.625)).toEqual({ set: 'manifold-stable', member: 1 });
      expect(await hit(0, 0.125)).toEqual({ set: 'manifold-unstable', member: 0 });
      expect(await hit(0, 0.875, 10)).toEqual({ set: 'manifold-unstable', member: 3 });
      expect(await hit(0, 1.2)).toBeNull();
      expect(await hit(0, 0.875, -30)).toBeNull();
      expect(await hit(0, 0.875, -30, 40)).toEqual({ set: 'manifold-unstable', member: 3 });
      expect(await hit(1.9, 0.875)).toBeNull();
      const [cx, cy] = await chrome.evaluate<[number, number]>(at(-1, 0.375));
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
      await chrome.evaluate(`(async () => { ${frames} })()`);
      expect(await chrome.evaluate('[m.arc?.state?.[1], Object.keys(window.packed.packed.sets)]')).toEqual([
        0.375,
        ['manifold-stable', 'manifold-unstable', 'manifold-arc'],
      ]);
    }, 60000);
  }

  it('trims the arcs when the duration is dragged, without moving the view', async () => {
    await open(SIZES[0], 'dark');
    const samples = () => chrome.evaluate<number>(`window.packed.packed.arrays['manifold-stable/time'].length`);
    expect(await samples()).toBe(4 * 201);
    const rail = await chrome.evaluate<[number, number, number]>(`(() => {
      const r = ${part('tycho-slider[data-key=duration]')}.shadowRoot.querySelector('.rail').getBoundingClientRect();
      return [r.left, r.right, r.top + r.height / 2];
    })()`);
    const [left, right, y] = rail;
    const view = () => chrome.evaluate(`JSON.stringify(v.panelView('p1'))`);
    const before = await view();
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: right - 20, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= 8; k++)
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: right - 20 - (k * (right - left)) / 12, y, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: left + (right - left) / 3, y, button: 'left', buttons: 0, clickCount: 1 });
    await chrome.evaluate(`(async () => { await new Promise((r) => setTimeout(r, 100)); ${frames} })()`);
    const duration = await chrome.evaluate<number>('m.value.duration');
    expect(duration).toBeLessThan(2);
    expect(await samples()).toBe(4 * (Math.floor((duration * 2.5 * 240) / 6 + 1e-9) + 1));
    expect(await chrome.evaluate<number>(`events.filter(([t, k]) => t === 'input' && k === 'duration').length`)).toBeGreaterThan(3);
    expect(await view()).toBe(before);
  }, 60000);
});
