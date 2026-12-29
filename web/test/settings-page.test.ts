import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the settings of a page needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, mobile: false },
  { name: 'a phone', width: 390, height: 844, mobile: true },
  { name: 'a phone 320 px wide', width: 320, height: 640, mobile: true },
];

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font: 14px system-ui; height: 3000px; } header { display: flex; align-items: center; gap: 8px; width: 240px; padding: 8px; } h1 { margin: 0 auto 0 0; font-size: 16px; }</style></head>
<body><header><h1 id="title">Page</h1><tycho-settings id="settings"><label id="row"><input type="checkbox" autocomplete="off"><span>Always show bodies at true size</span></label></tycho-settings></header>
<p id="text">The content of the page.</p><script src="/tycho.js"></script></body></html>`;

describe.skipIf(chromePath === null)('the settings of a page', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    const bundle = readFileSync(inject('tychoBundle'));
    server = createServer((req, res) => {
      if (req.url === '/tycho.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle);
      else res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);

  async function open({ width, height, mobile }: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Page.navigate', { url: origin });
    await run(`
      const t0 = Date.now();
      while (!document.getElementById('settings')?.shadowRoot) {
        if (Date.now() - t0 > 20000) throw new Error('the settings are not registered');
        await new Promise((r) => setTimeout(r, 20));
      }
      window.s = document.getElementById('settings');
      window.cog = s.shadowRoot.querySelector('button');
      window.popup = s.shadowRoot.querySelector('[role=group]');
      window.frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
      window.shown = () => document.getElementById('row').getClientRects().length > 0;
      window.places = () => ['title', 'settings', 'text'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(' '); });`);
  }

  for (const size of SIZES)
    it(`opens the controls of the page below the cog, inside the window and with every other part in place, on ${size.name}`, async () => {
      await open(size);
      const seen = await run<Record<string, unknown>>(`
        const before = places();
        const out = { name: [cog.title, cog.getAttribute('aria-label'), popup.getAttribute('aria-label')], closed: [shown(), cog.getAttribute('aria-expanded')] };
        cog.click();
        await frames();
        const [p, c] = [popup.getBoundingClientRect(), cog.getBoundingClientRect()];
        out.open = [shown(), cog.getAttribute('aria-expanded')];
        out.inside = p.left >= 0 && p.right <= innerWidth && p.top > c.bottom && p.bottom <= innerHeight;
        out.line = document.querySelector('#row span').getClientRects().length;
        out.moved = places().filter((place, k) => place !== before[k]);
        const row = document.getElementById('row').getBoundingClientRect();
        out.hit = document.elementFromPoint(row.left + 4, row.top + row.height / 2)?.closest('label')?.id;
        cog.click();
        out.again = [shown(), cog.getAttribute('aria-expanded')];
        return out;`);
      expect(seen).toEqual({
        name: ['Settings', 'Settings', 'Settings'],
        closed: [false, 'false'],
        open: [true, 'true'],
        inside: true,
        line: 1,
        moved: [],
        hit: 'row',
        again: [false, 'false'],
      });
    }, 60000);

  it('displays the checkbox of a page in the color of the text, in the light and the dark theme', async () => {
    await open(SIZES[0]!);
    const seen = await run<string[][]>(`
      cog.click();
      return ['light', 'dark'].map((scheme) => {
        document.documentElement.style.colorScheme = scheme;
        return [getComputedStyle(document.querySelector('#row input')).accentColor, getComputedStyle(s).color];
      });`);
    for (const [accent, text] of seen) expect(accent).toBe(text);
    expect(seen[0]).not.toEqual(seen[1]);
  }, 60000);

  it('stays open while a control is used, and is closed by a press outside and by Escape, which puts the focus on the cog', async () => {
    await open(SIZES[0]!);
    const seen = await run<unknown[]>(`
      const press = (e) => e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      cog.click();
      const box = document.querySelector('#row input');
      press(box);
      box.click();
      const out = [shown(), box.checked];
      press(document.getElementById('text'));
      out.push(shown());
      cog.click();
      box.focus();
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
      out.push(shown(), s.shadowRoot.activeElement === cog);
      return out;`);
    expect(seen).toEqual([true, true, false, false, true]);
  }, 60000);

  it('stays below the cog while the page is scrolled', async () => {
    await open(SIZES[1]!);
    const gaps = await run<number[]>(`
      const gap = () => Math.round(popup.getBoundingClientRect().top - cog.getBoundingClientRect().bottom);
      cog.click();
      await frames();
      const out = [gap()];
      scrollTo(0, 20);
      await frames();
      out.push(gap());
      return out;`);
    expect(gaps).toEqual([4, 4]);
  }, 60000);
});
