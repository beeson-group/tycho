import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { PALETTES } from '../src/runtime/colors';
import { CONTRAST } from '../src/runtime/icons';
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
const VIDEO = fileURLToPath(new URL('../scripts/video.mjs', import.meta.url));
const FONT_FILE = fileURLToPath(new URL('../../talk/theme/vendor/latin-modern/latin-modern-roman-400-normal.woff2', import.meta.url));
const BOLD_FILE = FONT_FILE.replace('400-normal', '500-normal');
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

  it('is that of its builder on every device', async () => {
    await open('built');
    expect(await shown()).toEqual(inTheme('light'));
    await open('own');
    expect(await shown()).toEqual(inTheme('dark', '#102030'));
    await device('light');
    await open('own');
    expect(await shown()).toEqual(inTheme('dark', '#102030'));
    expect(await chrome.evaluate('first'), 'before the scene is read').toBe('rgb(16, 32, 48)');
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

  it('shows the same phase of the Moon on the toggle in both modes', async () => {
    await open('page');
    const paths = `[...toggle.querySelectorAll('svg path')].map((p) => [p.getAttribute('d'), p.getAttribute('fill')])`;
    const moon = [...CONTRAST.d.map((d) => [d, null]), ...CONTRAST.filled.map((d) => [d, 'currentColor'])];
    expect(await chrome.evaluate(paths)).toEqual(moon);
    expect(await shown('toggle.click()')).toEqual(inTheme('light'));
    expect(await chrome.evaluate(paths)).toEqual(moon);
  }, 60000);

  it.each(['page', 'bare'])(
    'has no toggle, and no row for it, in a frame that shows the Page %s as it was saved from the browser',
    async (name) => {
      const header = `v.shadowRoot.querySelector('header').getBoundingClientRect().height`;
      await open(`framed-${name}`);
      const height = await chrome.evaluate<number>(header);
      await open(name);
      writeFileSync(join(dir, 'saved.html'), await chrome.evaluate<string>('document.documentElement.outerHTML'));
      frame('saved');
      await open('framed-saved');
      expect(await chrome.evaluate(`[toggle === null, ${header}]`)).toEqual([true, height]);
    },
    60000,
  );

  it.each(['page', 'untitled'])(
    'is not changed by a tap at the upper edge of the row below the toggle, on a phone, on the Page %s',
    async (name) => {
      await open(name, 'phone');
      const [x, y] = await chrome.evaluate<[number, number]>(`(() => {
        v.shadowRoot.querySelector('.vars').style.justifyContent = 'end';
        const tabs = [...v.shadowRoot.querySelectorAll('.vars button')].map((tab) => [tab, tab.getBoundingClientRect()]);
        const top = Math.min(...tabs.map(([, r]) => r.top));
        const [tab, r] = tabs.filter(([, r]) => r.top === top).at(-1);
        addEventListener('click', (ev) => (window.reached = ev.composedPath().includes(tab)), { capture: true });
        return [r.right - 4, r.top + 0.5];
      })()`);
      expect(x, 'a tab below the area of 44 px').toBeGreaterThan(390 - 10 - 12 - 22);
      await chrome.touchTap(x, y);
      expect(await chrome.evaluate('window.reached')).toBe(true);
      expect(await shown()).toEqual(inTheme('dark'));
      const wide = `(() => {
        const r = toggle.getBoundingClientRect();
        const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
        return [[x - 21, y], [x + 21, y], [x, 1], [x, r.bottom]].map((at) => document.elementFromPoint(...at) === toggle);
      })()`;
      expect(await chrome.evaluate(wide)).toEqual([true, true, true, true]);
    },
    60000,
  );

  it('is changed by a toggle with the focus ring of the other controls', async () => {
    await open('page');
    const rings = await chrome.evaluate<string[]>(`[toggle, v.shadowRoot.querySelector('.pheader button')].map((control) => {
      control.focus();
      const { outline, outlineOffset } = getComputedStyle(control);
      return outline + ' ' + outlineOffset;
    })`);
    expect(rings[0]).toMatch(/^2px solid .* 2px$/);
    expect(rings[0]).toBe(rings[1]);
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

  it('opens as a circle from the toggle, or at once for a person who asked for less motion', async () => {
    await device('dark', 'no-preference');
    await open('page');
    const flips = await chrome.evaluate<string[]>(`(async () => {
      const root = document.documentElement;
      const r = toggle.getBoundingClientRect();
      const isAtToggle = (clip) => {
        const [x, y] = clip.match(/[-.\\d]+px/g).slice(1).map(parseFloat);
        return Math.hypot(x - r.left - r.width / 2, y - r.top - r.height / 2) < 1;
      };
      const out = [];
      for (const view of ['::view-transition-new(root)', '::view-transition-old(root)']) {
        toggle.click();
        let flip;
        for (const t0 = Date.now(); !flip && Date.now() - t0 < 5000; await new Promise((r) => requestAnimationFrame(r)))
          flip = root.getAnimations({ subtree: true }).find((a) => a.effect.pseudoElement === view);
        flip.pause();
        const clip = (time) => ((flip.currentTime = time), getComputedStyle(root, view).clipPath);
        const [start, end] = [clip(0), clip(flip.effect.getComputedTiming().endTime)];
        flip.finish();
        while (root.matches('.to-dark, .to-light')) await new Promise((r) => requestAnimationFrame(r));
        out.push([start, end].map((c) => (c.startsWith('circle(0px') ? 'closed ' : 'open ') + (isAtToggle(c) ? 'at the toggle' : c)).join(', '));
      }
      return out;
    })()`);
    expect(flips).toEqual(['closed at the toggle, open at the toggle', 'open at the toggle, closed at the toggle']);
    await device('dark');
    expect(await chrome.evaluate(`(toggle.click(), document.documentElement.matches('.to-light'))`)).toBe(false);
  }, 60000);

  it.each(['desktop', 'phone'] as const)(
    'moves the shadow on the Moon through half a lunation during each switch, on a %s',
    async (size) => {
      await device('dark', 'no-preference');
      await open('page', size);
      const { rest, boxes, switches } = await chrome.evaluate<{ rest: string; boxes: string[]; switches: Record<string, unknown>[] }>(`(async () => {
      const root = document.documentElement;
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const path = () => toggle.querySelector('path:last-child').getAttribute('d');
      const places = () => JSON.stringify([toggle, ...v.shadowRoot.querySelectorAll('header *, .panel-area, footer, footer *')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
      const ink = () => getComputedStyle(toggle).color;
      const rest = path();
      const boxes = new Set([places()]);
      const switches = [];
      for (let k = 0; k < 2; k++) {
        const before = ink();
        toggle.click();
        const live = new Set();
        const lifted = new Set();
        let last;
        for (const t0 = performance.now(); performance.now() - t0 < 5000 && !(live.size > 1 && path() === rest && !root.matches('.to-dark, .to-light')); await frame()) {
          live.add(path());
          const moon = document.querySelector('.theme-moon');
          if (moon) {
            lifted.add(moon.lastElementChild.getAttribute('d'));
            last = [getComputedStyle(moon).color === before, ink() !== before];
          }
          if (live.size > 1) boxes.add(places());
        }
        switches.push({ live: live.size > 3, lifted: lifted.size > 3, inks: last, end: path(), left: document.querySelectorAll('.theme-moon').length, named: toggle.style.cssText });
      }
      return { rest, boxes: [...boxes], switches };
    })()`);
      expect(rest).toBe(CONTRAST.filled[0]);
      expect(switches).toEqual([
        { live: true, lifted: false, end: rest, left: 0, named: '' },
        { live: true, lifted: true, inks: [true, true], end: rest, left: 0, named: '' },
      ]);
      expect(boxes).toHaveLength(1);
      await device('dark');
      expect(
        await chrome.evaluate(`(toggle.click(), [toggle.querySelector('path:last-child').getAttribute('d'), document.querySelector('.theme-moon')])`),
      ).toEqual([rest, null]);
    },
    60000,
  );

  it('keeps its colors on a phone whose browser darkens web pages', async () => {
    const colors = async (darkens: boolean) => {
      await chrome.send('Emulation.setAutoDarkModeOverride', { enabled: darkens });
      await open('built', 'phone');
      const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
      return chrome.evaluate<number[][]>(`(async () => {
        const image = await createImageBitmap(await (await fetch('data:image/png;base64,${data}')).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
        g.drawImage(image, 0, 0);
        const middle = (e) => { const r = e.getBoundingClientRect(); return [r.left + 4, r.top + r.height / 2]; };
        const places = [[2, 2], middle(v.shadowRoot.querySelector('footer .btn')), middle(v.shadowRoot.querySelector('.seg button'))];
        return places.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
      })()`);
    };
    try {
      expect(await colors(true)).toEqual(await colors(false));
    } finally {
      await chrome.send('Emulation.setAutoDarkModeOverride', {});
    }
  }, 60000);

  it.each(['kiosk', 'framed-page', 'embedded'])(
    'has no toggle, and does not read the choice made on another Page, on the page %s',
    async (name) => {
      await chrome.evaluate(`localStorage.setItem('tycho-theme', 'light')`);
      await open(name);
      expect(await chrome.evaluate('toggle === null')).toBe(true);
      if (name !== 'embedded') expect(await shown()).toEqual(inTheme('dark'));
    },
    60000,
  );

  it('is that of an exported image, in which there is no toggle', async () => {
    await open('page');
    const found = await chrome.evaluate<{ pixel: number[]; toggles: number[] }>(`(async () => {
      toggle.click();
      const toggles = [];
      const watch = new MutationObserver(() => {
        const twin = v.shadowRoot.querySelector('tycho-viewer');
        if (twin !== null) toggles.push(twin.querySelectorAll('.theme-toggle').length + twin.shadowRoot.querySelectorAll('.theme-toggle').length);
      });
      watch.observe(v.shadowRoot, { subtree: true, childList: true });
      const image = await createImageBitmap(await v.exportImage({ width: 640, height: 360 }));
      watch.disconnect();
      const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
      g.drawImage(image, 0, 0);
      return { pixel: [...g.getImageData(3, image.height - 3, 1, 1).data], toggles: [...new Set(toggles)] };
    })()`);
    expect(found).toEqual({ pixel: [250, 248, 243, 255], toggles: [0] });
  }, 60000);

  const frameOf = async (name: string, options: string[], shot = name) => {
    const env = { ...process.env, CHROME: chromePath!, PATH: `${dir}${delimiter}${process.env.PATH}` };
    await promisify(execFile)(process.execPath, [VIDEO, join(dir, `${name}.html`), join(dir, `${shot}.mp4`), '--theme', 'light', '--fps', '1', ...options], {
      env,
      timeout: 50000,
    });
    return readFileSync(join(dir, `${shot}.png`)).toString('base64');
  };

  it('has no toggle, and no row for it, in a video of the minimal page', async () => {
    writeFileSync(join(dir, 'bare-embedded.html'), readFileSync(join(dir, 'bare.html'), 'utf-8').replace(/ data-tycho-page="[^"]*"/, ''));
    const [page, embedded] = await Promise.all(['bare', 'bare-embedded'].map((name) => frameOf(name, ['--page', 'minimal'])));
    expect(page === embedded, 'the frame is that of a page without the toggle').toBe(true);
  }, 60000);

  it.each(['panels', 'minimal', 'full'])(
    'has every label of a video in the font given for it, in a video of the %s',
    async (mode) => {
      const options = mode === 'panels' ? [] : ['--page', mode];
      const face = (file: string, weight: string) =>
        `@font-face { font-family: Given; font-weight: ${weight}; src: url(data:font/woff2;base64,${readFileSync(file).toString('base64')}); }`;
      const own = `<style>${face(FONT_FILE, 'normal')} ${face(BOLD_FILE, 'bold')} html body { font-family: Given; --tycho-font: Given; }</style></head>`;
      writeFileSync(join(dir, `given-${mode}.html`), readFileSync(join(dir, 'page.html'), 'utf-8').replace('</head>', own));
      const shots = [
        await frameOf('page', [...options, '--font', FONT_FILE, '--font-bold', BOLD_FILE], `filmed-${mode}`),
        await frameOf('page', options, `plain-${mode}`),
        await frameOf(`given-${mode}`, options),
      ];
      const { blank, differing } = await chrome.evaluate<{ blank: (string | null)[]; differing: number[] }>(`(async () => {
      const stills = await Promise.all(${JSON.stringify(shots)}.map(async (shot) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + shot;
        await image.decode();
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
        g.drawImage(image, 0, 0);
        return g.getImageData(0, 0, image.width, image.height).data;
      }));
      const [filmed, ...others] = stills;
      return {
        blank: stills.map((still) => (still.every((value, i) => value === still[i % 4]) ? still.slice(0, 4).join() : null)),
        differing: others.map((other) => filmed.reduce((n, value, i) => n + (Math.abs(value - other[i]) > 64), 0)),
      };
    })()`);
      const [fromPlain, fromGiven] = differing;
      expect(blank, 'a still has one color only').toEqual([null, null, null]);
      expect(fromPlain, 'the font of the page is left').toBeGreaterThan(1000);
      expect(fromGiven, 'the frame is not that of a page in this font').toBe(0);
    },
    60000,
  );
});
