import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the member strip tests need Google Chrome, which CI provides at /usr/bin/google-chrome');

const STRIP_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 12px; background: #05070a; color: #e9e6df; color-scheme: dark; font-family: system-ui, sans-serif; }
.card { display: flex; flex-direction: column; gap: 8px; max-width: 480px; } .mark { height: 12px; background: #333; }</style>
<script src="tycho.js"></script></head><body><div class="card"><div class="mark"></div><tycho-member-strip></tycho-member-strip><div class="mark"></div></div>
<script>
const strip = document.querySelector('tycho-member-strip');
strip.count = 12;
window.events = [];
for (const t of ['input', 'change']) strip.addEventListener(t, (e) => events.push([t, e.detail.index]));
</script></body></html>`;

const NARROW_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font-family: system-ui, sans-serif; }</style><script src="tycho.js"></script></head>
<body><tycho-member-strip></tycho-member-strip><script>document.querySelector('tycho-member-strip').count = 9999;</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 800, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
  { size: 'phone 320 px wide', width: 320, height: 568, mobile: true },
] as const;

const frames = `for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => setTimeout(r, 200));`;

describe.skipIf(chromePath === null)('the member strip', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-member-strip-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'strip.html'), STRIP_PAGE);
    writeFileSync(join(dir, 'narrow.html'), NARROW_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(page: string, s: { width: number; height: number; mobile: boolean }): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, page)}` });
    await chrome.evaluate(`(async () => {
      for (let t = 0; t < 200 && document.readyState !== 'complete'; t++) await new Promise((r) => setTimeout(r, 25));
      while (!customElements.get('tycho-member-strip')) await new Promise((r) => setTimeout(r, 20));
      window.audit = ${AUDIT};
      await document.fonts.ready;
      ${frames}
    })()`);
  }

  async function moved(act: string): Promise<unknown[]> {
    await chrome.evaluate(`(async () => { ${frames} audit.snap(); })()`);
    await chrome.evaluate(`(async () => { ${act} })()`);
    return chrome.evaluate(`(async () => { ${frames} return audit.diff(); })()`);
  }

  const click = (sel: string) => `${sel}.click();`;

  it('fits a phone 320 px wide with a family of 9999 members, its slider included', async () => {
    await open('narrow.html', SIZES[2]);
    expect(
      await chrome.evaluate(`(() => {
        const strip = document.querySelector('tycho-member-strip');
        const parts = [...strip.shadowRoot.children].filter((e) => e.localName !== 'style').map((e) => e.getBoundingClientRect());
        return { right: Math.max(...parts.map((r) => Math.round(r.right))) <= 320, overflow: strip.scrollWidth <= strip.clientWidth,
          slider: Math.round(strip.shadowRoot.querySelector('tycho-slider').getBoundingClientRect().width) >= 56 };
      })()`),
    ).toEqual({ right: true, overflow: true, slider: true });
  }, 60000);

  for (const s of SIZES) {
    it(`steps the member strip from the first to the last member without moving a part, at the size of a ${s.size}`, async () => {
      await open('strip.html', s);
      const button = (name: string) => `document.querySelector('tycho-member-strip').shadowRoot.querySelector('button[name="${name}"]')`;
      expect(await chrome.evaluate(`${button('previous')}.disabled`)).toBe(true);
      for (let k = 1; k < 12; k++) expect(await moved(click(button('next')))).toEqual([]);
      expect(await chrome.evaluate(`${button('next')}.disabled`)).toBe(true);
      expect(await chrome.evaluate(`document.querySelector('tycho-member-strip').shadowRoot.querySelector('.count').textContent`)).toBe('member 12 of 12');
      expect(await moved(click(button('first')))).toEqual([]);
      expect(await chrome.evaluate(`document.querySelector('tycho-member-strip').shadowRoot.querySelector('.count').textContent`)).toBe('member 01 of 12');
      expect(await moved(`strip.count = 1500;`)).toEqual([]);
      expect(await moved(click(button('last')))).toEqual([]);
      expect(await chrome.evaluate('events.at(-1)')).toEqual(['change', 1499]);
      expect(await chrome.evaluate(`${button('first')}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(24);
    }, 120000);
  }
});
