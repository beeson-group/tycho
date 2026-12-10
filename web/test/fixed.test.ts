import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fixedChars, formatFixed, type FixedFormat } from '../src/runtime/fixed';
import { PART_CSS } from '../src/runtime/tokens';
import { Chrome, findChrome } from './chrome-driver';

const FORMATS: FixedFormat[] = [
  { decimals: 4 },
  { decimals: 4, signed: true },
  { decimals: 2, integers: 3, signed: true },
  { decimals: 0, integers: 4 },
  { digits: 4 },
  { digits: 3, exponent: 2, signed: true },
  { digits: 2, exponent: 3 },
];

function valuesFor(f: FixedFormat): number[] {
  const out: number[] = [0, -0];
  const power = 'decimals' in f ? 0 : Math.min(300, 10 ** (f.exponent ?? 2) - 1);
  const top = 'decimals' in f ? 10 ** (f.integers ?? 1) - 1 : 10 ** power;
  const low = 'decimals' in f ? 10 ** -f.decimals : 10 ** -power;
  for (let k = 0; k < 400; k++) {
    const x = Math.exp(Math.log(1.5 * low) + ((Math.log(0.95 * top) - Math.log(1.5 * low)) * k) / 399);
    out.push(x);
    if (f.signed === true) out.push(-x);
  }
  return out;
}

describe('formatFixed', () => {
  it('pads a number with zeros to its count of decimals', () => {
    expect(formatFixed(0.5, { decimals: 4 })).toBe('0.5000');
    expect(formatFixed(3, { decimals: 2 })).toBe('3.00');
    expect(formatFixed(7, { decimals: 0, integers: 3 })).toBe('  7');
  });
  it('keeps a place for the sign, with a figure dash for a negative number and a figure space otherwise', () => {
    expect(formatFixed(-0.5, { decimals: 2, signed: true })).toBe('‒0.50');
    expect(formatFixed(0.5, { decimals: 2, signed: true })).toBe(' 0.50');
    expect(formatFixed(-0.001, { decimals: 2, signed: true })).toBe(' 0.00');
    expect(formatFixed(-12.3, { decimals: 2, integers: 3, signed: true })).toBe(' ‒12.30');
  });
  it('writes a number in scientific form with a fixed count of exponent digits', () => {
    expect(formatFixed(1.6e-14, { digits: 2 })).toBe('1.6e−14');
    expect(formatFixed(0.5, { digits: 4 })).toBe('5.000e−01');
    expect(formatFixed(1e-6, { digits: 3 })).toBe('1.00e−06');
    expect(formatFixed(-123456, { digits: 3, signed: true })).toBe('‒1.23e+05');
    expect(formatFixed(2, { digits: 1, exponent: 3 })).toBe('2e+000');
  });
  it('writes a number that is not finite as an empty string, so that nothing is shown', () => {
    expect(formatFixed(NaN, { decimals: 4 })).toBe('');
    expect(formatFixed(Infinity, { digits: 2, signed: true })).toBe('');
    expect(formatFixed(-Infinity, { digits: 2, signed: true })).toBe('');
  });
  it('writes every value of a format with the count of characters of the format', () => {
    for (const f of FORMATS) for (const x of valuesFor(f)) expect([f, x, formatFixed(x, f).length]).toEqual([f, x, fixedChars(f)]);
  });
});

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the width test of formatFixed needs Google Chrome, which CI provides at /usr/bin/google-chrome');

describe.skipIf(chromePath === null)('the width of a number written by formatFixed', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-fixed-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(
      join(dir, 'page.html'),
      `<!doctype html><html><head><meta charset="utf-8"><style>${PART_CSS.replace(':host', 'body')} span { white-space: pre; font-size: 40px; }</style>
<script src="tycho.js"></script></head><body></body></html>`,
    );
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => (document.readyState === 'complete' ? r() : addEventListener('load', r)))`);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it('is the same for every value of a format, in tabular figures in the font of the parts', async () => {
    for (const f of FORMATS) {
      const widths = await chrome.evaluate<[string, number][]>(`(() => {
        const values = ${JSON.stringify(valuesFor(f).map((x) => (Number.isFinite(x) ? x : String(x))))}.map(Number);
        return values.map((x) => {
          const s = document.createElement('span');
          s.textContent = tycho.formatFixed(x, ${JSON.stringify(f)});
          document.body.append(s);
          const w = s.getBoundingClientRect().width;
          s.remove();
          return [s.textContent, w];
        });
      })()`);
      const first = widths[0]![1];
      expect(first).toBeGreaterThan(0);
      for (const [text, w] of widths) expect([f, text, w]).toEqual([f, text, first]);
    }
  });
});
