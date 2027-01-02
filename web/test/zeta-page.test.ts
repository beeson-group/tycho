import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
const buildable = existsSync(join(root, 'src/pytycho/_static/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const HOOKS = `
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.message ?? e.reason)));
for (const kind of ['error', 'warn']) {
  const say = console[kind];
  console[kind] = (...a) => {
    __errors.push(kind + ': ' + a.map(String).join(' '));
    say.apply(console, a);
  };
}`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!document.querySelector('tycho-viewer')?.clock) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  window.places = () =>
    [...document.querySelectorAll('header, header *, tycho-viewer')]
      .map((e) => [e.tagName, e.className, ...Object.values(e.getBoundingClientRect().toJSON()).map((v) => Math.round(v * 10) / 10)].join(' '));
  window.seek = async (fraction) => {
    const scrub = document.querySelector('tycho-viewer').clock.shadowRoot.querySelector('input');
    scrub.value = String(Math.floor(Number(scrub.max) * fraction));
    scrub.dispatchEvent(new Event('input'));
    for (let k = 0; k < 5; k++) await new Promise((r) => requestAnimationFrame(r));
  };
})()`;

const DEVICES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

describe.skipIf(chromePath === null || !buildable)('the page of the Riemann zeta function', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-zeta-'));
    execFileSync('uv', ['run', 'python', 'examples/zeta/build.py', '--out', dir], { cwd: root, stdio: 'pipe' });
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);

  for (const { name, width, height, phone } of DEVICES) {
    describe(`on ${name}`, () => {
      beforeAll(async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `file://${join(dir, 'zeta.html')}` });
        await chrome.evaluate(READY);
      }, 60_000);

      it('shows the viewer with a zeta morph, the label of the truncation order, and no error', async () => {
        const at = await run<{ maps: unknown[]; label: string; value: string; overflow: number; errors: string[] }>(`
          const v = document.querySelector('tycho-viewer');
          const layers = Object.values(v.scene.panels).flatMap((p) => p.layers);
          return {
            maps: layers.filter((l) => l.kind === 'morph').map((l) => [l.map, l.terms]),
            label: document.querySelector('.terms span').textContent,
            value: document.querySelector('.terms output').textContent,
            overflow: document.documentElement.scrollWidth - innerWidth,
            errors: __errors,
          };`);
        expect(at.maps).toEqual([['zeta', 40]]);
        expect(at.label).toBe('Truncation order, n [terms]');
        expect(at.value).toBe('40');
        expect(at.overflow).toBeLessThanOrEqual(0);
        expect(at.errors).toEqual([]);
      });
    });
  }
});
