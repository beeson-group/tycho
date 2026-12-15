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

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BEFORE = 'data:text/html,<title>before</title>';

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage?.undo.history || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  window.snap = () => {
    const slider = document.querySelector('#first tycho-slider[name=period]');
    const buttons = document.querySelector('tycho-history-buttons').shadowRoot;
    return {
      thumb: String(slider.low),
      range: JSON.stringify(catalogPage.slot.ranges.period ?? null),
      members: catalogPage.slot.members.length,
      table: catalogPage.ui.table.rows.length,
      undo: !buttons.querySelector('[name=undo]').disabled,
      redo: !buttons.querySelector('[name=redo]').disabled,
    };
  };
  await settle();
})()`;

const META = 4;
const CTRL = 2;
const SHIFT = 8;

describe.skipIf(chromePath === null || !buildable)('undo and redo on the page of the periodic orbit catalog', { timeout: 90_000 }, () => {
  let chrome: Chrome;
  let dir: string;
  let page: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-catalog-undo-'));
    execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', dir], { cwd: root, stdio: 'pipe' });
    page = `file://${join(dir, 'catalog', 'periodic-orbit-catalog.html')}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  interface Snap {
    thumb: string;
    range: string;
    members: number;
    table: number;
    undo: boolean;
    redo: boolean;
  }
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const snap = (): Promise<Snap> => run('await settle(); return snap();');

  async function open(agent: string): Promise<void> {
    await chrome.send('Emulation.setUserAgentOverride', { userAgent: agent });
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: BEFORE });
    expect(await address()).toBe(BEFORE);
    const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: 'sessionStorage.clear();' })) as { identifier: string };
    await chrome.send('Page.navigate', { url: page });
    await chrome.evaluate(READY);
    await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }

  async function dragThumb(): Promise<void> {
    const box = await run<{ x: number; y: number; w: number }>(`
      document.querySelector('#first button[name=filters]').click();
      await settle();
      const slider = document.querySelector('#first tycho-slider[name=period]');
      const t = slider.shadowRoot.querySelector('.thumb.low').getBoundingClientRect();
      const r = slider.shadowRoot.querySelector('.rail').getBoundingClientRect();
      return { x: t.left + t.width / 2, y: t.top + t.height / 2, w: r.width };`);
    const mouse = (type: string, x: number) => chrome.send('Input.dispatchMouseEvent', { type, x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mousePressed', box.x);
    for (let k = 1; k <= 8; k++) await mouse('mouseMoved', box.x + (box.w * 0.6 * k) / 8);
    await mouse('mouseReleased', box.x + box.w * 0.6);
  }

  async function key(text: string, modifiers: number): Promise<void> {
    const code = `Key${text.toUpperCase()}`;
    const keyCode = text.toUpperCase().charCodeAt(0);
    const key = modifiers & SHIFT ? text.toUpperCase() : text;
    await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
  }

  async function travel(by: number): Promise<void> {
    const { currentIndex, entries } = (await chrome.send('Page.getNavigationHistory')) as { currentIndex: number; entries: { id: number }[] };
    await chrome.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex + by]!.id });
  }

  async function address(): Promise<string> {
    for (let t = 0; t < 100; t++) {
      try {
        const href = await chrome.evaluate<string>('location.href');
        if (!href.startsWith('file:')) return href;
      } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    return chrome.evaluate<string>('location.href');
  }

  it('undoes a drag of a filter slider in one step with Cmd+Z, with its value and its result, and redoes it with Cmd+Shift+Z', async () => {
    await open(MAC);
    const first = await snap();
    expect([first.undo, first.redo]).toEqual([false, false]);
    await dragThumb();
    const dragged = await snap();
    expect(dragged.thumb).not.toBe(first.thumb);
    expect(dragged.members).toBeLessThan(first.members);
    expect([dragged.undo, dragged.redo]).toEqual([true, false]);
    await key('z', META);
    expect(await snap()).toEqual({ ...first, redo: true });
    await key('z', META | SHIFT);
    expect(await snap()).toEqual(dragged);
  });

  it('undoes with Ctrl+Z and redoes with Ctrl+Shift+Z and Ctrl+Y on a user agent other than a Mac', async () => {
    await open(WINDOWS);
    const first = await snap();
    await dragThumb();
    const dragged = await snap();
    await key('z', CTRL);
    expect(await snap()).toEqual({ ...first, redo: true });
    await key('z', CTRL | SHIFT);
    expect(await snap()).toEqual(dragged);
    await key('z', CTRL);
    await key('y', CTRL);
    expect(await snap()).toEqual(dragged);
  });

  it('undoes and redoes with the buttons in its header', async () => {
    await open(MAC);
    const first = await snap();
    await dragThumb();
    const dragged = await snap();
    await run(`document.querySelector('tycho-history-buttons').shadowRoot.querySelector('[name=undo]').click();`);
    expect(await snap()).toEqual({ ...first, redo: true });
    await run(`document.querySelector('tycho-history-buttons').shadowRoot.querySelector('[name=redo]').click();`);
    expect(await snap()).toEqual(dragged);
  });

  it('undoes a toggle of a part on the bar of the viewer in one step, back to the page state before it', async () => {
    await open(MAC);
    const state = `return [JSON.stringify(catalogPage.view.shown), catalogPage.slot.member, catalogPage.undo.history.can('undo')];`;
    const first = await run<[string, number, boolean]>(state);
    await run(
      `document.querySelector('tycho-viewer').dispatchEvent(new CustomEvent('tycho-input', { detail: { id: 'show-family', value: false } })); await settle();`,
    );
    expect((await run<[string, number, boolean]>(state))[0]).not.toBe(first[0]);
    await run(`catalogPage.undo.history.undo(); await settle();`);
    expect(await run(state)).toEqual(first);
  });

  it('undoes a walk through the branches of a system without propagating an orbit again', async () => {
    await open(MAC);
    const actions = await run<number>(`
      const proto = Object.getPrototypeOf(catalogPage.slot.branch);
      const orbit = proto.orbit;
      window.orbits = 0;
      proto.orbit = function (...args) {
        window.orbits += 1;
        return orbit.apply(this, args);
      };
      const start = catalogPage.slot.record;
      const others = [...catalogPage.catalog.records.values()].filter((r) => r.system === start.system && r.key !== start.key).slice(0, 6);
      let actions = 0;
      for (const target of others) {
        for (const name of ['family', 'libr', 'branch']) {
          const control = document.querySelector('#menus select[name=' + name + ']');
          const value = String(target[name]);
          if (control.value === value || ![...control.options].some((o) => o.value === value)) continue;
          control.value = value;
          control.dispatchEvent(new Event('change'));
          await settle();
          actions += 1;
        }
      }
      return actions;`);
    expect(actions).toBeGreaterThanOrEqual(4);
    const undone = await run<[number, string, boolean]>(`
      window.orbits = 0;
      for (let k = 0; k < ${actions}; k++) {
        catalogPage.undo.history.undo();
        await settle();
      }
      return [window.orbits, catalogPage.slot.record.key, catalogPage.undo.history.can('undo')];`);
    expect(undone).toEqual([0, expect.any(String), false]);
  });

  it('undoes with Back until nothing is left, redoes with Forward, and then leaves the page with Back', async () => {
    await open(MAC);
    const choose = (name: string, value: string) =>
      run(
        `const c = document.querySelector('#first [name=${name}]'); c.value = '${value}'; c.dispatchEvent(new Event('change', { bubbles: true })); await settle();`,
      );
    const color = () => run<string>(`return catalogPage.view.colormapVariable + ' ' + catalogPage.view.count;`);
    expect(await color()).toBe('jacobi 30');
    await choose('color', 'period');
    await choose('preview', '50');
    expect(await color()).toBe('period 50');
    await travel(-1);
    expect(await run('await settle(); return catalogPage.view.colormapVariable + " " + catalogPage.view.count;')).toBe('period 30');
    await travel(1);
    expect(await run('await settle(); return catalogPage.view.colormapVariable + " " + catalogPage.view.count;')).toBe('period 50');
    await travel(-1);
    await run('await settle();');
    await travel(-1);
    expect(await run('await settle(); return [catalogPage.view.colormapVariable, catalogPage.view.count, document.querySelector("#f-color").value];')).toEqual([
      'jacobi',
      30,
      'jacobi',
    ]);
    await travel(-1);
    expect(await address()).toBe(BEFORE);
  });
});
