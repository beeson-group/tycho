import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { PALETTES } from '../src/runtime/colors';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';
import { testScene } from './layout-shift';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the theme of a Page needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const TEMPLATE = readFileSync(fileURLToPath(new URL('../../src/pytycho/template.html', import.meta.url)), 'utf-8');
const SIZES = {
  desktop: { width: 1280, height: 720, mobile: false },
  narrow: { width: 900, height: 720, mobile: false },
  phone: { width: 390, height: 844, mobile: true },
  sideways: { width: 844, height: 390, mobile: true },
} as const;
type Theme = 'dark' | 'light';

describe.skipIf(chromePath === null)('the theme of a Page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-theme-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const write = (name: string, shown: Scene, attributes = '') => {
      const viewer = `<tycho-viewer${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(shown)))}${block('data', data)}</tycho-viewer>`;
      const colors = JSON.stringify(shown.theme ?? {}).replaceAll('"', '&quot;');
      const first = `<script>window.first = getComputedStyle(document.documentElement).backgroundColor;</script>`;
      const page = TEMPLATE.replace('{{TITLE}}', name)
        .replace('{{COLORS}}', colors)
        .replace('{{VIEWER}}', viewer + first)
        .replace('<script>{{RUNTIME}}', '<script src="tycho.js">');
      writeFileSync(join(dir, `${name}.html`), page);
      return page;
    };
    const plain: Scene = { ...scene };
    delete plain.theme;
    const page = write('page', plain);
    writeFileSync(join(dir, 'embedded.html'), page.replace(/ data-tycho-page="[^"]*"/, ''));
    write('built', plain, ' theme="light"');
    write('own', { ...plain, theme: { background: '#102030' } });
    write('long', { ...plain, title: `${'The invariant manifolds of a periodic orbit '.repeat(3)}` });
    write('untitled', { ...plain, title: '' });
    write('bare', { ...plain, title: '', controls: [], readouts: [], steps: [] }, ' minimal');
    write('kiosk', plain, ' kiosk');
    writeFileSync(join(dir, 'ffmpeg'), '#!/bin/sh\nexec cat > /dev/null\n');
    chmodSync(join(dir, 'ffmpeg'), 0o755);
    frame('page');
    frame('bare');
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frame = (name: string) =>
    writeFileSync(
      join(dir, `framed-${name}.html`),
      `<!doctype html><body style="margin: 0"><iframe src="${name}.html" style="width: 100vw; height: 90vh"></iframe>`,
    );

  const device = (theme: Theme, motion = 'reduce') =>
    chrome.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: theme },
        { name: 'prefers-reduced-motion', value: motion },
      ],
    });

  async function open(name: string, size: keyof typeof SIZES = 'desktop'): Promise<void> {
    const { width, height, mobile } = SIZES[size];
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${name}.html`)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      const page = () => document.querySelector('iframe')?.contentDocument ?? document;
      while (!page().querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = page().querySelector('tycho-viewer');
      window.toggle = page().querySelector('.theme-toggle');
      window.settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r)); };
      await document.fonts.ready;
      await settle();
    })()`);
  }

  const SHOWN = `(() => {
    const probe = document.createElement('i');
    v.shadowRoot.querySelector('.root').append(probe);
    probe.style.cssText = 'color: var(--fg); background: var(--bg)';
    const { color, backgroundColor } = probe.ownerDocument.defaultView.getComputedStyle(probe);
    probe.remove();
    const code = (rgb) => '#' + rgb.match(/\\d+/g).map((c) => Number(c).toString(16).padStart(2, '0')).join('');
    const root = getComputedStyle(v.ownerDocument.documentElement);
    return { foreground: code(color), background: code(backgroundColor), around: code(root.backgroundColor), scheme: root.colorScheme.replace(/ ?only ?/, '') };
  })()`;
  const shown = (after = '') => chrome.evaluate<object>(`(async () => { ${after}; await settle(); return ${SHOWN}; })()`);
  const inTheme = (theme: Theme, own?: string) => ({
    foreground: PALETTES[theme].foreground,
    background: PALETTES[theme].background,
    around: PALETTES[theme].background,
    scheme: theme,
    ...(own === undefined ? {} : { foreground: '#d8d8d8', background: own, around: own }),
  });

  beforeEach(async () => {
    await device('dark');
    await open('embedded');
    await chrome.evaluate('localStorage.clear()');
  });

  it('is that of the device, also when the device is changed, where the builder says nothing', async () => {
    await device('light');
    await open('page');
    expect(await shown()).toEqual(inTheme('light'));
    await device('dark');
    expect(await shown()).toEqual(inTheme('dark'));
    await open('page');
    expect(await shown()).toEqual(inTheme('dark'));
  }, 60000);

  it('is changed by the one toggle of a Page that was saved from the browser', async () => {
    await open('page');
    await shown('toggle.click()');
    writeFileSync(join(dir, 'saved.html'), await chrome.evaluate<string>('document.documentElement.outerHTML'));
    await open('saved');
    expect(await chrome.evaluate(`document.querySelectorAll('.theme-toggle').length`)).toBe(1);
    expect(await shown('toggle.click()')).toEqual(inTheme('dark'));
    expect(
      await chrome.evaluate(`(async () => { v.replaceWith(v.cloneNode(true)); await settle(); return document.querySelectorAll('.theme-toggle').length; })()`),
    ).toBe(1);
  }, 60000);

  it.each(['page', 'built', 'own'])(
    'is changed by the toggle and kept after a reload, on the Page %s',
    async (name) => {
      await open(name);
      const [first, second] = name === 'built' ? (['light', 'dark'] as const) : (['dark', 'light'] as const);
      const own = name === 'own' ? '#102030' : undefined;
      expect(await chrome.evaluate(`toggle.getAttribute('aria-label')`)).toBe(`Switch to ${second} mode`);
      expect(await shown('toggle.click()')).toEqual(inTheme(second));
      expect(await chrome.evaluate(`toggle.getAttribute('aria-label')`)).toBe(`Switch to ${first} mode`);
      await open(name);
      expect(await shown()).toEqual(inTheme(second));
      expect(await shown('toggle.click()')).toEqual(inTheme(first, own));
      await device('light');
      await open(name);
      expect(await shown()).toEqual(inTheme(first, own));
    },
    60000,
  );

  const PLACES = `(() => {
    const out = [];
    const walk = (root) => {
      for (const e of root.querySelectorAll('*')) {
        const r = e.getBoundingClientRect();
        out.push(e.tagName + '.' + (e.getAttribute('class') ?? '') + ' ' + [r.left, r.top, r.width, r.height].map((n) => Math.round(10 * n) / 10).join(' '));
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    };
    walk(document.body);
    return out;
  })()`;

  for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[])
    it.each(['page', 'long', 'bare'])(
      `moves no part when it is changed, with the toggle at the top right, at the size ${size}, on the Page %s`,
      async (name) => {
        await open(name, size);
        const before = await chrome.evaluate<string[]>(PLACES);
        await shown('toggle.click()');
        expect(await chrome.evaluate<string[]>(PLACES)).toEqual(before);
        await shown('toggle.click()');
        expect(await chrome.evaluate<string[]>(PLACES)).toEqual(before);
        const at = await chrome.evaluate<{ box: number[]; header: number[]; line: number; hit: boolean; width: number; panel: number }>(`(() => {
        const r = toggle.getBoundingClientRect();
        const header = v.shadowRoot.querySelector('header').getBoundingClientRect();
        const title = document.createRange();
        title.selectNodeContents(v.shadowRoot.querySelector('h1'));
        const first = title.getClientRects()[0];
        return {
          box: [r.left, r.top, r.right, r.bottom],
          header: [header.left, header.top, header.right, header.bottom],
          line: first === undefined ? (header.top + header.bottom) / 2 : (first.top + first.bottom) / 2,
          hit: document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2) === toggle,
          width: innerWidth,
          panel: v.shadowRoot.querySelector('.panel-area').getBoundingClientRect().width,
        };
      })()`);
        const [left, top, right, bottom] = at.box as [number, number, number, number];
        expect([right - left, bottom - top, at.hit]).toEqual([24, 24, true]);
        expect(at.width - right).toBe(SIZES[size].mobile ? 10 : 14);
        expect(top).toBeGreaterThanOrEqual(at.header[1]! + 2);
        expect(bottom).toBeLessThanOrEqual(at.header[3]! - 2);
        expect(Math.abs((top + bottom) / 2 - at.line)).toBeLessThanOrEqual(1.5);
        if (name === 'bare') expect(at.panel).toBe(at.width);
      },
      60000,
    );
});
