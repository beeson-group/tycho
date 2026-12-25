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

const SLOTS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 12px; background: #05070a; color-scheme: dark; font-family: system-ui, sans-serif; }</style>
<script src="tycho.js"></script></head><body><div style="max-width: 480px"><tycho-member-strip>
<button type="button" slot="start" aria-label="Continue before first">B</button><button type="button" slot="end" aria-label="Continue past last">P</button>
</tycho-member-strip></div><script>document.querySelector('tycho-member-strip').count = 12;</script></body></html>`;

const NARROW_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font-family: system-ui, sans-serif; }</style><script src="tycho.js"></script></head>
<body><tycho-member-strip></tycho-member-strip><script>document.querySelector('tycho-member-strip').count = 9999;</script></body></html>`;

const COUNT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 12px; background: #05070a; color: #e9e6df; color-scheme: dark; font-family: system-ui, sans-serif; }
.bar { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: "strip count act"; align-items: center; gap: 10px 14px; max-width: 760px; }
tycho-member-strip { grid-area: strip; } tycho-member-count { grid-area: count; } button { grid-area: act; }
@media (max-width: 760px) { .bar { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "strip strip" "count act"; } tycho-member-count { text-align: left; } }</style>
<script src="tycho.js"></script></head><body><div class="bar"><tycho-member-count for="member"></tycho-member-count><tycho-member-strip id="member"></tycho-member-strip>
<button type="button">Correct</button></div>
<script>
const strip = document.getElementById('member');
const count = document.querySelector('tycho-member-count');
strip.count = 12;
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 800, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
  { size: 'phone 320 px wide', width: 320, height: 568, mobile: true },
] as const;

const frames = `for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));`;

describe.skipIf(chromePath === null)('the member strip', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-member-strip-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'strip.html'), STRIP_PAGE);
    writeFileSync(join(dir, 'narrow.html'), NARROW_PAGE);
    writeFileSync(join(dir, 'slots.html'), SLOTS_PAGE);
    writeFileSync(join(dir, 'count.html'), COUNT_PAGE);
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
  const text = (count: string) => chrome.evaluate(`${count}.shadowRoot.querySelector('span').textContent`) as Promise<string>;
  const ownCount = `document.querySelector('tycho-member-strip').shadowRoot.querySelector('.count')`;

  async function press(at: { x: number; y: number }, touch: boolean): Promise<void> {
    if (touch) return chrome.touchTap(at.x, at.y);
    for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  }

  const end = (k: 0 | 1) => `(() => {
    const track = document.querySelector('tycho-member-strip').shadowRoot.querySelector('tycho-slider').shadowRoot.querySelector('.track');
    const r = track.getBoundingClientRect();
    return { x: ${k} === 0 ? r.left + 1 : r.right - 1, y: r.top + r.height / 2 };
  })()`;

  it('puts the buttons of a page in its slots start and end at its two ends, in the style of its own buttons, and has no First and Last buttons', async () => {
    await open('slots.html', SIZES[0]);
    expect(
      await chrome.evaluate(`(() => {
        const strip = document.querySelector('tycho-member-strip');
        const parts = [...strip.shadowRoot.querySelectorAll('button, tycho-slider, .count, slot')].flatMap((e) => (e.localName === 'slot' ? e.assignedElements() : [e]));
        const named = parts.map((e) => e.getAttribute('aria-label') ?? e.localName ?? e.className);
        const lefts = parts.map((e) => e.getBoundingClientRect().left);
        const look = (e) => { const c = getComputedStyle(e); return [c.width, c.height, c.borderRadius, c.borderTopColor, c.backgroundColor].join(' '); };
        return { named, ordered: lefts.every((x, k) => k === 0 || x > lefts[k - 1]), same: look(parts[0]) === look(strip.shadowRoot.querySelector('button[name="previous"]')) };
      })()`),
    ).toEqual({
      named: ['Continue before first', 'Previous member', 'tycho-slider', 'Next member', 'Continue past last', 'tycho-member-count'],
      ordered: true,
      same: true,
    });
  }, 60000);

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

  it('moves by a tenth of the family with Page Up and Page Down, and by at least one member, without moving another part', async () => {
    await open('strip.html', SIZES[0]);
    const press = (key: string) =>
      `strip.shadowRoot.querySelector('tycho-slider').shadowRoot.querySelector('.thumb').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, composed: true, cancelable: true }));`;
    await chrome.evaluate(`(strip.count = 1500, 0)`);
    expect(await moved(press('PageUp'))).toEqual([]);
    expect(await text(ownCount)).toBe('member 0151 of 1500');
    expect(await moved(press('PageDown'))).toEqual([]);
    expect(await text(ownCount)).toBe('member 0001 of 1500');
    await chrome.evaluate(`(strip.count = 5, 0)`);
    expect(await moved(press('PageUp'))).toEqual([]);
    expect(await text(ownCount)).toBe('member 2 of 5');
    expect(await moved(press('PageDown'))).toEqual([]);
    expect(await text(ownCount)).toBe('member 1 of 5');
  }, 60000);

  for (const s of SIZES) {
    it(`steps the member strip from the first to the last member without moving a part, and goes to the first or the last member by a press on an end of its slider, at the size of a ${s.size}`, async () => {
      await open('strip.html', s);
      const button = (name: string) => `document.querySelector('tycho-member-strip').shadowRoot.querySelector('button[name="${name}"]')`;
      expect(await chrome.evaluate(`${button('previous')}.disabled`)).toBe(true);
      for (let k = 1; k < 12; k++) expect(await moved(click(button('next')))).toEqual([]);
      expect(await chrome.evaluate(`${button('next')}.disabled`)).toBe(true);
      expect(await text(ownCount)).toBe('member 12 of 12');
      expect(
        await chrome.evaluate(
          `document.querySelector('tycho-member-strip').shadowRoot.querySelector('tycho-slider').shadowRoot.querySelectorAll('.dk').length`,
        ),
      ).toBe(0);
      await press(await chrome.evaluate(end(0)), s.mobile);
      expect(await text(ownCount)).toBe('member 01 of 12');
      expect(await chrome.evaluate('events.at(-1)')).toEqual(['change', 0]);
      expect(await moved(`strip.count = 1500;`)).toEqual([]);
      await press(await chrome.evaluate(end(1)), s.mobile);
      expect(await chrome.evaluate('events.at(-1)')).toEqual(['change', 1499]);
      expect(
        await chrome.evaluate(`document.querySelector('tycho-member-strip').shadowRoot.querySelectorAll('button[name="first"], button[name="last"]').length`),
      ).toBe(0);
      expect(await chrome.evaluate(`${button('next')}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(24);
      expect(await moved(`strip.count = 0;`)).toEqual([]);
      expect((await text(ownCount)).trim()).toBe('');
    }, 120000);

    it(`shows the count of a strip in a <tycho-member-count> placed by the page, leaves the count of the strip out, and moves no part while the member or the count of members changes, at the size of a ${s.size}`, async () => {
      await open('count.html', s);
      const next = `strip.shadowRoot.querySelector('button[name="next"]')`;
      expect(await chrome.evaluate(`getComputedStyle(strip.shadowRoot.querySelector('.count')).display`)).toBe('none');
      expect(await text('count')).toBe('member 01 of 12');
      const width = await chrome.evaluate(`count.getBoundingClientRect().width`);
      for (let k = 1; k < 12; k++) expect(await moved(click(next))).toEqual([]);
      expect(await text('count')).toBe('member 12 of 12');
      expect(await moved(`strip.value = 3;`)).toEqual([]);
      expect(await text('count')).toBe('member 04 of 12');
      expect(await moved(`strip.count = 1500;`)).toEqual([]);
      expect(await text('count')).toBe('member 0004 of 1500');
      expect(await chrome.evaluate(`count.getBoundingClientRect().width`)).toBe(width);
      const ends = () =>
        chrome.evaluate(
          `[...count.shadowRoot.querySelectorAll('.word, .numbers')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right].map(Math.round); })`,
        );
      const placed = await ends();
      for (const n of [775, 18, 9999]) {
        await chrome.evaluate(`strip.count = ${n};`);
        expect(await ends()).toEqual(placed);
      }
      expect(await moved(`strip.count = 0;`)).toEqual([]);
      expect((await text('count')).trim()).toBe('');
      if (s.mobile) {
        const place = await chrome.evaluate(`(() => { const r = (e) => e.getBoundingClientRect(); return {
          below: r(count).top >= r(strip).bottom, left: Math.abs(r(count).left - r(strip).left) < 1 }; })()`);
        expect(place).toEqual({ below: true, left: true });
      }
    }, 120000);
  }

  it('gives a strip its own count back when its <tycho-member-count> is removed or names another id, and links a count whose for is set later', async () => {
    await open('count.html', SIZES[0]);
    const shown = () => chrome.evaluate(`getComputedStyle(strip.shadowRoot.querySelector('.count')).display !== 'none'`);
    await chrome.evaluate(`strip.value = 4;`);
    expect(await shown()).toBe(false);
    await chrome.evaluate(`count.htmlFor = 'other';`);
    expect({ shown: await shown(), text: (await text('count')).trim() }).toEqual({ shown: true, text: '' });
    expect(await text(ownCount)).toBe('member 05 of 12');
    await chrome.evaluate(`count.htmlFor = 'member';`);
    expect({ shown: await shown(), text: await text('count') }).toEqual({ shown: false, text: 'member 05 of 12' });
    await chrome.evaluate(`count.remove();`);
    expect(await shown()).toBe(true);
    await chrome.evaluate(`document.body.append(count);`);
    expect(await shown()).toBe(false);
  }, 60000);
});
