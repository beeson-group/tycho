import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the tests of the symbols need Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 8px; background: #fff; color: #111; font: 13px/1.4 "Helvetica Neue", Arial, sans-serif; } p { margin: 0; }</style>
<script src="tycho.js"></script></head><body>
<tycho-slider-group><tycho-slider min="0" max="5" step="0.01" value="1"></tycho-slider></tycho-slider-group>
<tycho-readouts></tycho-readouts>
<tycho-table></tycho-table>
<tycho-info></tycho-info>
<p id="label"></p><p id="after">after</p>
<canvas width="400" height="40"></canvas>
<script>
const [slider, readouts, table, info] = ['slider', 'readouts', 'table', 'info'].map((name) => document.querySelector('tycho-' + name));
Object.assign(slider, { label: 'Initial $x$-velocity, $\\\\dot{x}_0$', units: ['DU/TU', 'km/s'], unit: 'DU/TU' });
slider.stops = [{ value: 1, label: '$2T$' }];
window.items = (unit) => (readouts.items = [
  { key: 'period', label: 'Period, $T$', unit, units: ['TU', 'days'], format: { decimals: 4, integers: 2 }, info: 'The period $T$' },
  { key: 'mu', label: 'Mass ratio, $\\\\mu$', format: { decimals: 6 } },
]);
items('TU');
table.columns = [{ key: 'c', label: '$C$', format: { decimals: 4 } }, { key: 'x', label: '$x_0$ [DU]', format: { decimals: 4 } }];
table.rows = [{ id: '1', values: { c: 3.1, x: 0.8 } }];
info.setAttribute('text', 'The largest singular value $\\\\sigma_\\\\max$');
info.setAttribute('label', 'About $\\\\sigma$');
</script></body></html>`;

describe.skipIf(chromePath === null)('the symbols of a label', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-math-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (width: number) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 2, mobile: width < 700 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`(async () => {
      while (document.readyState !== 'complete' || !customElements.get('tycho-slider')) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
  };

  it('are set in the embedded font, and the words, numbers, and units beside them are not', async () => {
    await open(1000);
    const seen = await chrome.evaluate<{ loaded: string[]; runs: Record<string, [string, boolean][]>; plain: Record<string, string | null> }>(`(async () => {
      const runs = (e) => {
        const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        const out = [];
        while (walk.nextNode()) out.push([walk.currentNode.data, getComputedStyle(walk.currentNode.parentElement).fontFamily.includes('Tycho Math')]);
        return out;
      };
      info.focus();
      info.shadowRoot.querySelector('button').click();
      return {
        loaded: [...document.fonts].filter((f) => f.family.includes('Tycho Math')).map((f) => f.style + ' ' + f.status),
        runs: {
          slider: runs(slider.shadowRoot.querySelector('.label')),
          stop: runs(slider.shadowRoot.querySelector('.below')),
          period: runs(readouts.shadowRoot.querySelector('[data-key=period] dt')),
          mu: runs(readouts.shadowRoot.querySelector('[data-key=mu] dt')),
          head: [...table.shadowRoot.querySelectorAll('thead th')].flatMap(runs),
          tip: runs(document.querySelector('#tycho-tip')),
        },
        plain: {
          slider: slider.shadowRoot.querySelector('.thumb').getAttribute('aria-label'),
          stop: slider.shadowRoot.querySelector('.thumb').getAttribute('aria-valuetext'),
          info: readouts.shadowRoot.querySelector('tycho-info').getAttribute('label'),
          head: [...table.shadowRoot.querySelectorAll('thead th')].at(-1).title,
          button: info.shadowRoot.querySelector('button').getAttribute('aria-label'),
          description: info.shadowRoot.querySelector('button').getAttribute('aria-description'),
        },
      };
    })()`);
    expect(seen.loaded.sort()).toEqual(['italic loaded', 'normal loaded']);
    expect(seen.runs).toEqual({
      slider: [
        ['Initial ', false],
        ['x', true],
        ['-velocity, ', false],
        ['ẋ', true],
        ['₀', true],
        [' [DU/TU]', false],
      ],
      stop: [
        ['2', true],
        ['T', true],
      ],
      period: [
        ['Period, ', false],
        ['T', true],
        [' ', false],
        ['[TU]', false],
      ],
      mu: [
        ['Mass ratio, ', false],
        ['μ', true],
      ],
      head: [
        ['C', true],
        ['x', true],
        ['₀', true],
        [' [DU]', false],
      ],
      tip: [
        ['The largest singular value ', false],
        ['σ', true],
        ['ₘₐₓ', true],
      ],
    });
    expect(seen.plain).toEqual({
      slider: 'Initial x-velocity, ẋ₀ [DU/TU]',
      stop: '1.00 DU/TU (2T)',
      info: 'About Period, T',
      head: 'x₀ [DU]',
      button: 'About σ',
      description: 'The largest singular value σₘₐₓ',
    });
  });

  it('are read as plain text in the unit of a slider, by a screen reader and in a number typed into its box', async () => {
    await open(1000);
    const seen = await chrome.evaluate<{ told: string; value: number }>(`(async () => {
      slider.unit = '$T$';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const told = slider.shadowRoot.querySelector('.thumb').getAttribute('aria-valuetext');
      const box = slider.shadowRoot.querySelector('input');
      box.focus();
      box.value = '2.5 T';
      box.dispatchEvent(new InputEvent('input', { bubbles: true }));
      box.blur();
      return { told, value: slider.value };
    })()`);
    expect(seen).toEqual({ told: '1.00 T (2T)', value: 2.5 });
  });

  it.each([320, 375, 390, 1440])(
    'take no more lines or height than plain text in a window of %i px, and no part moves when the units change',
    async (width) => {
      await open(width);
      const seen = await chrome.evaluate<{ heights: [string, number, number][]; moved: string[] }>(`(async () => {
      const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const label = document.querySelector('#label');
      const heights = [];
      for (const text of ['Initial $x$-velocity, $\\\\dot{x}_0$ [DU/TU]', 'Stability index, $\\\\frac{1}{2}(|\\\\lambda_\\\\max| + 1/|\\\\lambda_\\\\max|)$', '$T^2$', 'Horizon, $\\\\Delta t$ [$T$]']) {
        label.textContent = tycho.plainLabel(text);
        const plain = label.getBoundingClientRect().height;
        tycho.writeLabel(label, text);
        heights.push([text, plain, label.getBoundingClientRect().height]);
        label.replaceChildren();
        tycho.writeLabel(label, '');
      }
      const audit = ${AUDIT};
      audit.snap();
      slider.unit = 'km/s';
      items('days');
      await frames();
      const moved = audit.diff().map((o) => JSON.stringify(o));
      return { heights, moved };
    })()`);
      for (const [text, plain, height] of seen.heights) expect(height, text).toBe(plain);
      expect(seen.moved).toEqual([]);
    },
  );

  it.each([1, 2, 3])(
    'are not run together in a fraction, on the page and on a canvas, upright and turned, at %i device pixels per pixel',
    async (deviceScaleFactor) => {
      await open(390);
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor, mobile: true });
      await chrome.evaluate(`(async () => {
      const at = (left, top, turned) => 'position: absolute; background: #fff; left: ' + left + 'px; top: ' + top + 'px; width: 40px; height: 40px; line-height: 40px; text-align: center; font-size: 12px;' + (turned ? 'transform: rotate(-90deg);' : '');
      document.body.replaceChildren(
        ...[false, true].map((turned, i) => {
          const e = document.createElement('div');
          e.style.cssText = at(40 * i, 0, turned);
          tycho.writeLabel(e, '$\\\\frac{1}{2}$');
          return e;
        }),
        ...[false, true].map((turned, i) => {
          const c = document.createElement('canvas');
          c.style.cssText = at(80 + 40 * i, 0, false);
          c.width = c.height = 40 * devicePixelRatio;
          const g = c.getContext('2d');
          g.scale(devicePixelRatio, devicePixelRatio);
          g.translate(20, 20);
          if (turned) g.rotate(-Math.PI / 2);
          g.fillStyle = '#111';
          tycho.paintLabel(g, '$\\\\frac{1}{2}$', 0, 0, { align: 'center', baseline: 'middle', size: 12 });
          return c;
        }),
      );
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
      const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 160, height: 40, scale: 1 } })) as {
        data: string;
      };
      const parts = await chrome.evaluate<number[]>(`(async () => {
      const image = new Image();
      image.src = 'data:image/png;base64,${data}';
      await image.decode();
      const c = document.createElement('canvas');
      [c.width, c.height] = [image.width, image.height];
      const g = c.getContext('2d');
      g.drawImage(image, 0, 0);
      const n = image.height;
      return [0, 1, 2, 3].map((k) => {
        const { data } = g.getImageData(k * n, 0, n, n);
        const dark = (along, across) => data[4 * (k % 2 === 0 ? n * along + across : n * across + along)];
        const rows = Array.from({ length: n }, (_, i) => Math.min(...Array.from({ length: n }, (_, j) => dark(i, j))));
        const paper = Math.max(...rows);
        return rows.filter((v, i) => v < paper - 40 && !(rows[i - 1] < paper - 40)).length;
      });
    })()`);
      expect(parts).toEqual([3, 3, 3, 3]);
    },
  );

  it('are condensed together with the words of a title on a canvas that is wider than its place', async () => {
    await open(1000);
    const seen = await chrome.evaluate<{ full: number; ends: number[] }>(`(async () => {
      const canvas = document.querySelector('canvas');
      const g = canvas.getContext('2d');
      const title = 'Local stability, $\\\\ln\\\\sigma_\\\\max(\\\\Phi(t+\\\\Delta t, t))/\\\\Delta t$ [TU⁻¹]';
      const inked = (style) => {
        g.clearRect(0, 0, 400, 40);
        tycho.paintLabel(g, title, 200, 20, { align: 'center', baseline: 'middle', ...style });
        const { data } = g.getImageData(0, 0, 400, 40);
        const columns = Array.from({ length: 400 }, (_, x) => x).filter((x) => Array.from({ length: 40 }, (_, y) => data[4 * (400 * y + x) + 3]).some((a) => a > 60));
        return [columns[0], columns.at(-1)];
      };
      return { full: tycho.paintedWidth(g, title), ends: [...inked({}), ...inked({ maxWidth: 120 })] };
    })()`);
    const [left, right, from, to] = seen.ends as [number, number, number, number];
    expect(right - left).toBeGreaterThan(seen.full - 6);
    expect(to - from).toBeLessThanOrEqual(121);
    expect(to - from).toBeGreaterThan(112);
    expect(Math.abs((from + to) / 2 - 200)).toBeLessThan(3);
  });
});
