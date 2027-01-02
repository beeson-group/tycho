import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import type { Scene, View } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the views control test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const FRAME_COUNT = 47335680;
const SECONDS = 900;

async function tenViews(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/views');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Ten views';
  scene.clock = { ...scene.clock, frame_count: FRAME_COUNT, seconds: SECONDS };
  const views: View[] = [
    { panel: 'full', body: 'sun' },
    { panel: 'planet', body: 'planet' },
  ];
  for (let k = 2; k < 10; k++) {
    scene.bodies![`b${k}`] = { frame: 'ecl', position: [0, 0, 0], image: k % 2 === 0 ? 'sun/image' : 'planet/image' };
    scene.panels[`p${k}`] = { ...scene.panels.planet!, label: `Planet number ${'x'.repeat(k)}`, speed: 1 / k };
    views.push({ panel: `p${k}`, body: `b${k}` });
  }
  scene.controls = [{ kind: 'views', label: 'View', views: views as [View, View, ...View[]] }, { kind: 'playback' }];
  validate(scene, await Container.parse(data));
  return { scene, data };
}

function page(scene: Scene, data: Uint8Array, attributes: string): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`;
}

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false, rows: 1 },
  { size: 'phone', width: 390, height: 844, mobile: true, rows: 2 },
] as const;

const buttons = `[...v.shadowRoot.querySelectorAll('.views button')]`;
const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;

describe.skipIf(chromePath === null)('the views control, which cuts between views under reduced motion', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-views-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await tenViews();
    writeFileSync(join(dir, 'plain.html'), page(scene, data, ''));
    writeFileSync(join(dir, 'kiosk.html'), page(scene, data, ' kiosk'));
    writeFileSync(join(dir, 'kiosk-views.html'), page(scene, data, ' kiosk="views"'));
    writeFileSync(join(dir, 'kiosk-views-camera.html'), page({ ...scene, light: 'sun' }, data, ' kiosk="views camera"'));
    const all = (scene.controls![0] as { views: View[] }).views;
    const two: Scene = {
      ...scene,
      controls: [
        { kind: 'views', label: 'Inner', views: all.slice(0, 5) as [View, View, ...View[]] },
        { kind: 'views', label: 'Outer', views: all.slice(5) as [View, View, ...View[]] },
        { kind: 'playback' },
      ],
    };
    writeFileSync(join(dir, 'kiosk-two-views.html'), page(two, data, ' kiosk="views"'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(name: string, s: { width: number; height: number; mobile: boolean }): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.audit = ${AUDIT};
      localStorage.clear();
      v.pause();
      await document.fonts.ready;
      ${frames}
    })()`);
  }

  const shown = `v.state.panels[Object.keys(v.state.panels)[0]].panel`;
  const pressed = `${buttons}.map((b) => b.getAttribute('aria-pressed') === 'true')`;

  for (const s of SIZES) {
    for (const name of ['plain.html', 'kiosk-views-camera.html']) {
      it(`does not move the other parts of ${name} when each button is pressed, at the size of a ${s.size}`, async () => {
        await open(name, s);
        const found: string[] = [];
        for (let i = 1; i < 10; i++) {
          await chrome.evaluate(`(async () => { ${buttons}[${i - 1}].click(); ${frames} audit.snap(); })()`);
          const moved = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
            `(async () => { ${buttons}[${i}].click(); ${frames} ${frames} return audit.diff(); })()`,
          );
          for (const o of moved) found.push(`button ${i}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
          expect(await chrome.evaluate(shown)).toBe(i === 1 ? 'planet' : `p${i}`);
          expect(await chrome.evaluate(pressed)).toEqual(Array.from({ length: 10 }, (_, k) => k === i));
        }
        expect(found).toEqual([]);
      }, 120000);
    }
  }

  for (const s of SIZES) {
    for (const name of ['plain.html', 'kiosk-views-camera.html']) {
      it(`shows the text of the attribute status below the header of the first panel of ${name}, clear of the other parts and of the place of the mark of the light, and without moving the other parts, at the size of a ${s.size}`, async () => {
        await open(name, s);
        const said = await chrome.evaluate<{
          texts: string[];
          dim: boolean;
          clear: boolean;
          inside: boolean;
          unmarked: boolean;
          moved: unknown[];
          after: string[];
          back: unknown[];
        }>(`(async () => {
          const root = v.shadowRoot;
          const lines = () => [...root.querySelectorAll('.perror')];
          const seen = (e) => e.getClientRects().length > 0;
          const probe = document.createElement('i');
          probe.style.color = 'var(--dim)';
          root.querySelector('.root').append(probe);
          const dim = getComputedStyle(probe).color;
          probe.remove();
          audit.snap();
          v.setAttribute('status', 'Earth is loading…');
          ${frames}
          const line = lines().find((e) => e.textContent !== '');
          const range = document.createRange();
          range.selectNodeContents(line);
          const text = range.getBoundingClientRect();
          const area = root.querySelector('.panel-area').getBoundingClientRect();
          const host = line.closest('.panel').getBoundingClientRect();
          const { header, strip = 0 } = v.renderer.panels.get(line.closest('.panel').dataset.id).clearance;
          const others = [...root.querySelectorAll('.pheader > *, .pheader .tools > *, .preadout, .views, .follow, tycho-tool-strip')].filter(
            (e) => seen(e) && !e.classList.contains('sp') && !e.classList.contains('tools'),
          );
          const result = {
            texts: lines().map((e) => e.textContent),
            dim: getComputedStyle(line).color === dim,
            clear: others.every((e) => {
              const o = e.getBoundingClientRect();
              return o.right <= text.left || text.right <= o.left || o.bottom <= text.top || text.bottom <= o.top;
            }),
            unmarked: text.top >= host.top + header + 18 && text.left >= host.left + strip + 18 && text.right <= host.right - 18,
            inside: text.width > 0 && text.left >= area.left && text.right <= area.right && text.top >= area.top && text.bottom <= area.bottom,
            moved: audit.diff(),
          };
          audit.snap();
          v.removeAttribute('status');
          ${frames}
          return { ...result, after: lines().map((e) => e.textContent), back: audit.diff() };
        })()`);
        expect(said).toEqual({ texts: ['Earth is loading…'], dim: true, clear: true, unmarked: true, inside: true, moved: [], after: [''], back: [] });
      }, 60000);
    }
  }

  it('is pressed with Enter and Space from the keyboard and with a tap on a phone', async () => {
    await open('plain.html', SIZES[1]);
    const key = async (key: string, code: number, text: string) => {
      for (const type of ['keyDown', 'keyUp'])
        await chrome.send('Input.dispatchKeyEvent', {
          type,
          key,
          code: key === ' ' ? 'Space' : key,
          windowsVirtualKeyCode: code,
          text: type === 'keyDown' ? text : undefined,
        });
    };
    await chrome.evaluate(`${buttons}[3].focus()`);
    await key('Enter', 13, '\r');
    expect(await chrome.evaluate(shown)).toBe('p3');
    await chrome.evaluate(`${buttons}[4].focus()`);
    await key(' ', 32, ' ');
    expect(await chrome.evaluate(shown)).toBe('p4');
    const at = await chrome.evaluate<{ x: number; y: number }>(
      `(() => { const r = ${buttons}[1].getBoundingClientRect(); return { x: r.left + 16, y: r.top + 16 }; })()`,
    );
    await chrome.touchTap(at.x, at.y);
    await chrome.evaluate(`(async () => { ${frames} })()`);
    expect(await chrome.evaluate(shown)).toBe('planet');
  });

  it('advances the clock at the speed of the shown panel, with a frame count of 4.7e7', async () => {
    await open('plain.html', SIZES[0]);
    const perSecond = async (button: number) =>
      chrome.evaluate<number>(`(async () => {
        ${buttons}[${button}].click();
        v.store.setFrame(1000);
        v.play();
        ${frames}
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const t0 = await frame(), f0 = v.store.frame;
        for (let k = 0; k < 10; k++) await frame();
        const t1 = await frame(), f1 = v.store.frame;
        v.pause();
        return (f1 - f0) / ((t1 - t0) / 1000);
      })()`);
    const full = await perSecond(0);
    const planet = await perSecond(1);
    const tenth = await perSecond(9);
    expect(full / (FRAME_COUNT / SECONDS)).toBeCloseTo(1, 1);
    expect(planet / full).toBeCloseTo(0.25, 1);
    expect(tenth / full).toBeCloseTo(1 / 9, 1);
  });

  it('scrubs, steps, and refuses an export too long for its limits with a message, with a frame count of 4.7e7', async () => {
    await open('plain.html', SIZES[0]);
    const got = await chrome.evaluate<{ last: number; next: number; info: string; disabled: boolean }>(`(async () => {
      const scrub = v.clock.shadowRoot.querySelector('input');
      scrub.value = scrub.max;
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
      const last = v.store.frame;
      v.store.setFrame(1000);
      v.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, composed: true }));
      const next = v.store.frame;
      v.shadowRoot.querySelector('.disclose').click();
      ${frames}
      return { last, next, info: v.shadowRoot.querySelector('.exportbar').textContent, disabled: v.shadowRoot.querySelector('.exportbar .btn.primary').disabled };
    })()`);
    expect([got.last, got.next, got.disabled]).toEqual([FRAME_COUNT - 1, 1001, true]);
    expect(got.info).toContain('more than the 2000 an export may have');
  });
});
