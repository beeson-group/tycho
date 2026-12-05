import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the date page test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const corpus = join(root, 'spec/conformance/date');
const MINUTES = 1440;

function page(attributes: string): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', readFileSync(join(corpus, 'scene.tys')))}${block('data', readFileSync(join(corpus, 'data.tyd')))}</tycho-viewer>
</body></html>`;
}

const CROSSINGS = [
  {
    name: 'the end of a month',
    from: 31 * MINUTES - 1,
    to: 31 * MINUTES,
    texts: [
      ['2000-01-31', '2000-01-31 23:59'],
      ['2000-02-01', '2000-02-01 00:00'],
    ],
  },
  {
    name: 'the end of a year',
    from: 366 * MINUTES - 1,
    to: 366 * MINUTES,
    texts: [
      ['2000-12-31', '2000-12-31 23:59'],
      ['2001-01-01', '2001-01-01 00:00'],
    ],
  },
  {
    name: 'a month to a later month',
    from: 0,
    to: 305 * MINUTES + 11 * 60 + 11,
    texts: [
      ['2000-01-01', '2000-01-01 00:00'],
      ['2000-11-01', '2000-11-01 11:11'],
    ],
  },
];

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

interface Seen {
  texts: string[];
  widths: number[];
  moved: { element: string }[];
}

describe.skipIf(chromePath === null)('a date in a page (date)', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-date-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    writeFileSync(join(dir, 'plain.html'), page(''));
    writeFileSync(join(dir, 'kiosk.html'), page(' kiosk'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function cross(name: string, s: (typeof SIZES)[number], from: number, to: number): Promise<[Seen, Seen]> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    return chrome.evaluate<[Seen, Seen]>(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      const v = document.querySelector('tycho-viewer');
      const audit = ${AUDIT};
      const frames = async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); };
      const values = () => [...v.shadowRoot.querySelectorAll('.readout b')].filter((b) => b.getClientRects().length > 0);
      const seen = (moved) => ({ texts: values().map((b) => b.textContent), widths: values().map((b) => b.getBoundingClientRect().width), moved });
      v.pause();
      await document.fonts.ready;
      v.store.setFrame(${from});
      await frames();
      await new Promise((r) => setTimeout(r, 100));
      audit.snap();
      const before = seen([]);
      v.store.setFrame(${to});
      await frames();
      return [before, seen(audit.diff())];
    })()`);
  }

  for (const s of SIZES)
    for (const c of CROSSINGS)
      it(`keeps the other parts in place while the clock crosses ${c.name}, at the size of a ${s.size}`, async () => {
        const [before, after] = await cross('plain.html', s, c.from, c.to);
        expect([before.texts, after.texts]).toEqual(c.texts);
        expect(after.widths).toEqual(before.widths);
        expect(after.moved).toEqual([]);
      }, 60000);

  it('shows the date of a panel readout on a kiosk page', async () => {
    const [, after] = await cross('kiosk.html', SIZES[0], 0, 31 * MINUTES);
    expect(after.texts).toEqual(['2000-02-01']);
    expect(after.moved).toEqual([]);
  }, 60000);
});
