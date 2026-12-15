import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the Object menu needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const ORBIT = {
  kind: 'periodic-orbit',
  recipe: {
    model: 'cr3bp/1',
    mass_ratio: 0.01215058560962404,
    state: [-0.4145618480314011, 0, 0.9075312043329507, 0, 1.4076145460136695, 0],
    period: 3.123314392276159,
  },
};

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, mobile: false },
  { name: 'a phone', width: 390, height: 844, mobile: true },
];

const TOOL = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font: 14px system-ui; } header { display: flex; align-items: center; gap: 8px; padding: 8px; } h1 { margin: 0; font-size: 16px; flex: 1; }
main { padding: 8px; } p { margin: 0 0 8px; }</style></head>
<body><header><h1 id="title">Astrodynamics propagator</h1><tycho-object-menu id="menu"></tycho-object-menu><button id="after" type="button">Units</button></header>
<main><p id="text">An initial state, propagated over a duration.</p><button id="below" type="button">Propagate</button></main>
<script src="/tycho.js"></script>
<script>
  window.events = [];
  const menu = document.getElementById('menu');
  for (const type of ['tycho-object-save', 'tycho-object-load', 'tycho-object-send', 'tycho-object-copy-image', 'tycho-object-contribute', 'tycho-object-error']) {
    document.addEventListener(type, (event) => {
      if (type === 'tycho-object-save') event.preventDefault();
      window.events.push({ type, detail: event.detail });
    });
  }
  menu.object = ${JSON.stringify(ORBIT)};
  menu.offers = ['save', 'load', 'catalog', 'copy-image', 'contribute'];
  menu.targets = [{ id: 'differential-corrector', label: 'Differential corrector' }, { id: 'object', label: 'Single object' }];
</script></body></html>`;

const CATALOG = `<!doctype html><html><head><meta charset="utf-8"></head><body><p id="status">catalog</p>
<script src="/tycho.js"></script>
<script>
  const request = tycho.pickRequest();
  const asked = new URL(location.href).searchParams;
  const reply = { type: 'tycho-pick', role: request?.role };
  if (asked.has('close')) window.close();
  else if (asked.has('bounce')) location.assign(asked.get('bounce') + '?pick=' + request.role + '&tool=tool');
  else if (asked.has('shape')) {
    tycho.write([${JSON.stringify(ORBIT)}]).text().then((tyo) => {
      opener.postMessage({ ...reply, tyo, ...JSON.parse(asked.get('shape')) }, '*');
      setTimeout(() => window.close(), 300);
    });
  } else if (request) tycho.returnPick(${JSON.stringify(ORBIT)}, request, asked.has('ref') ? JSON.parse(asked.get('ref')) : null);
</script></body></html>`;

const REF = { system: 'earth-moon', family: 'lyapunov', point: 1, branch: null, member: 42 };

const PLACES = `(() => ['title', 'menu', 'after', 'text', 'below'].map((id) => {
  const r = document.getElementById(id).getBoundingClientRect();
  return [id, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' ');
}))()`;

describe.skipIf(chromePath === null)('the Object menu of a page', () => {
  let chrome: Chrome;
  let server: Server;
  let other: Server;
  let origin: string;
  let otherOrigin: string;

  beforeAll(async () => {
    const bundle = readFileSync(inject('tychoBundle'));
    const serve = (req: IncomingMessage, res: ServerResponse) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/tycho.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle);
      else if (path === '/tool/') res.writeHead(200, { 'content-type': 'text/html' }).end(TOOL);
      else if (path === '/catalog/') res.writeHead(200, { 'content-type': 'text/html' }).end(CATALOG);
      else res.writeHead(404).end();
    };
    const listen = async (made: Server): Promise<string> => {
      await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve));
      const address = made.address();
      return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    };
    server = createServer(serve);
    other = createServer(serve);
    origin = await listen(server);
    otherOrigin = await listen(other);
    chrome = await Chrome.launch(chromePath!, ['--disable-popup-blocking']);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    for (const made of [server, other]) {
      made?.closeAllConnections();
      await new Promise((resolve) => made?.close(resolve));
    }
  });

  const frames = () => chrome.evaluate(`(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);

  async function open(size = SIZES[0]!, path = '/tool/'): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: origin + path });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.getElementById('menu')?.shadowRoot) {
        if (Date.now() - t0 > 20000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.m = document.getElementById('menu');
      window.q = (s) => m.shadowRoot.querySelector(s);
      window.qa = (s) => [...m.shadowRoot.querySelectorAll(s)];
      await document.fonts.ready;
    })()`);
    await frames();
  }

  const center = (expr: string) =>
    chrome.evaluate<[number, number]>(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const click = async ([x, y]: [number, number]) => {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await frames();
  };
  const tap = async ([x, y]: [number, number]) => {
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] });
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await chrome.evaluate('new Promise((r) => setTimeout(r, 300))');
    await frames();
  };
  const press = async (key: string) => {
    const codes: Record<string, [string, number]> = {
      Escape: ['Escape', 27],
      ArrowDown: ['ArrowDown', 40],
      ArrowUp: ['ArrowUp', 38],
      End: ['End', 35],
      Tab: ['Tab', 9],
    };
    const [code, windowsVirtualKeyCode] = codes[key]!;
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    await frames();
  };
  const places = () => chrome.evaluate<string[]>(PLACES);
  const item = (label: string) => `qa('.menu button').find((b) => b.textContent === ${JSON.stringify(label)})`;

  it.each(SIZES)('shows only the icon of the Object menu on its button, with an accessible name and a target of at least 24 px, on $name', async (size) => {
    await open(size);
    const button = await chrome.evaluate<{ text: string; label: string | null; icon: boolean; w: number; h: number; popup: string | null }>(`(() => {
      const b = q('button.open'), r = b.getBoundingClientRect();
      return { text: b.textContent, label: b.getAttribute('aria-label'), icon: !!b.querySelector('svg.i-object'), w: r.width, h: r.height, popup: b.getAttribute('aria-haspopup') };
    })()`);
    expect(button).toMatchObject({ text: '', label: 'Object', icon: true, popup: 'menu' });
    expect(Math.min(button.w, button.h)).toBeGreaterThanOrEqual(24);
  });

  it.each(SIZES)('opens and closes in place, without moving the other parts of the page, on $name', async (size) => {
    await open(size);
    const before = await places();
    await (size.mobile ? tap : click)(await center(`q('button.open')`));
    expect(await chrome.evaluate('m.isOpen')).toBe(true);
    expect(await places()).toEqual(before);
    const menu = await chrome.evaluate<{ left: number; right: number; bottom: number; heights: number[] }>(`(() => {
      const r = q('.menu').getBoundingClientRect();
      return { left: r.left, right: r.right, bottom: r.bottom, heights: qa('.menu button').map((b) => b.getBoundingClientRect().height) };
    })()`);
    expect(menu.left).toBeGreaterThanOrEqual(0);
    expect(menu.right).toBeLessThanOrEqual(size.width);
    expect(menu.bottom).toBeLessThanOrEqual(size.height);
    expect(Math.min(...menu.heights)).toBeGreaterThanOrEqual(24);
    await (size.mobile ? tap : click)(await center(`document.getElementById('text')`));
    expect(await chrome.evaluate('m.isOpen')).toBe(false);
    expect(await places()).toEqual(before);
  });

  it.each(SIZES)(
    'shows a refusal in a note below its button, in the window, without moving the other parts, and closes it with a press, on $name',
    async (size) => {
      await open(size);
      const before = await places();
      const reason =
        'The periodic orbit 4k7z2m0q has the mass ratio 0.0400000, and it is not of a pair of this page, e.g. the Earth and the Moon with 0.0121506.';
      await chrome.evaluate(`m.refuse(${JSON.stringify(reason)})`);
      await frames();
      const note = await chrome.evaluate<{
        refusal: string;
        text: string;
        role: string | null;
        left: number;
        right: number;
        top: number;
        below: number;
      }>(`(() => {
      const n = q('.note'), r = n.getBoundingClientRect(), b = q('button.open').getBoundingClientRect();
      return { refusal: m.refusal, text: n.textContent, role: n.getAttribute('role'), left: r.left, right: r.right, top: r.top, below: b.bottom };
    })()`);
      expect(note).toMatchObject({ refusal: reason, text: reason, role: 'status' });
      expect(note.top).toBeGreaterThanOrEqual(note.below);
      expect(note.left).toBeGreaterThanOrEqual(0);
      expect(note.right).toBeLessThanOrEqual(size.width);
      expect(await places()).toEqual(before);
      await (size.mobile ? tap : click)(await center(`document.getElementById('text')`));
      expect(await chrome.evaluate('[m.refusal, q(".note").hidden]')).toEqual([null, true]);
      expect(await places()).toEqual(before);
      await chrome.evaluate(`m.refuse('Another reason.')`);
      await press('Escape');
      expect(await chrome.evaluate('m.refusal')).toBeNull();
      await chrome.evaluate(`m.refuse('A third reason.')`);
      await (size.mobile ? tap : click)(await center(`q('button.open')`));
      expect(await chrome.evaluate('[m.refusal, m.isOpen]')).toEqual([null, true]);
      await press('Escape');
    },
  );

  it.each(SIZES)('keeps every entry in its place when an entry is disabled and enabled while the menu is open, on $name', async (size) => {
    await open(size);
    await click(await center(`q('button.open')`));
    const entries = `qa('.menu > *').map((e) => { const r = e.getBoundingClientRect(); return [e.textContent, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); })`;
    const before = [await places(), await chrome.evaluate<string[]>(entries)];
    await chrome.evaluate(
      `m.disabled = ['save', 'catalog']; m.targets = [{ id: 'differential-corrector', label: 'Differential corrector', disabled: true }, { id: 'object', label: 'Single object' }]`,
    );
    await frames();
    expect(await chrome.evaluate(`[${item('.tyo file')}.disabled, ${item('Catalog')}.disabled, ${item('Differential corrector')}.disabled]`)).toEqual([
      true,
      true,
      true,
    ]);
    expect([await places(), await chrome.evaluate<string[]>(entries)]).toEqual(before);
    await chrome.evaluate(
      `m.disabled = []; m.targets = [{ id: 'differential-corrector', label: 'Differential corrector' }, { id: 'object', label: 'Single object' }]`,
    );
    await frames();
    expect([await places(), await chrome.evaluate<string[]>(entries)]).toEqual(before);
  });

  it('fits the window of a phone in landscape and scrolls its own entries, with the last one in reach of a tap', async () => {
    const landscape = { name: 'a phone in landscape', width: 844, height: 390, mobile: true };
    await open(landscape);
    await chrome.evaluate(`m.targets = ['Astrodynamics propagator', 'Differential corrector', 'Transfer optimizer, departure', 'Transfer optimizer, arrival', 'Single object']
      .map((label) => ({ id: label, label }))`);
    await tap(await center(`q('button.open')`));
    const menu = await chrome.evaluate<{ top: number; bottom: number; scrolls: boolean }>(`(() => {
      const r = q('.menu').getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, scrolls: q('.menu').scrollHeight > q('.menu').clientHeight };
    })()`);
    expect(menu.top).toBeGreaterThanOrEqual(0);
    expect(menu.bottom).toBeLessThanOrEqual(landscape.height);
    expect(menu.scrolls).toBe(true);
    const [x, y] = await center(`q('.menu')`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 600 });
    await chrome.evaluate('new Promise((r) => setTimeout(r, 300))');
    await frames();
    const last = await chrome.evaluate<{ open: boolean; inside: boolean }>(`(() => {
      const r = ${item('Contribute')}.getBoundingClientRect(), box = q('.menu').getBoundingClientRect();
      return { open: m.isOpen, inside: r.top >= box.top && r.bottom <= box.bottom };
    })()`);
    expect(last).toEqual({ open: true, inside: true });
    await tap(await center(item('Contribute')));
    expect(await chrome.evaluate(`events.map((e) => e.type)`)).toEqual(['tycho-object-contribute']);
  });

  it('groups the entries under Save, Load, and Send to, each with its icon at the left', async () => {
    await open();
    await click(await center(`q('button.open')`));
    const rows = await chrome.evaluate<string[]>(
      `qa('.menu > *').map((e) => e.tagName === 'BUTTON' ? e.querySelector('svg').getAttribute('class').split(' ')[1] + ' ' + e.textContent : e.tagName + ' ' + e.textContent)`,
    );
    expect(rows).toEqual([
      'H3 Save',
      'i-download .tyo file',
      'H3 Load',
      'i-upload .tyo file',
      'i-library Catalog',
      'H3 Send to',
      'i-send Differential corrector',
      'i-send Single object',
      'HR ',
      'i-image Copy image',
      'i-contribute Contribute',
    ]);
    const firstChild = await chrome.evaluate<string[]>(`qa('.menu button').map((b) => b.firstElementChild.tagName)`);
    expect(new Set(firstChild)).toEqual(new Set(['svg']));
  });

  it('opens from the keyboard, moves between the entries with the arrow keys, and closes with Escape back on its button', async () => {
    await open();
    await chrome.evaluate(`q('button.open').focus()`);
    await press('ArrowDown');
    expect(await chrome.evaluate(`[m.isOpen, q('button.open').getAttribute('aria-expanded'), m.shadowRoot.activeElement.getAttribute('aria-label')]`)).toEqual([
      true,
      'true',
      'Save .tyo file',
    ]);
    await press('ArrowDown');
    expect(await chrome.evaluate(`m.shadowRoot.activeElement.getAttribute('aria-label')`)).toBe('Load .tyo file');
    await press('End');
    expect(await chrome.evaluate(`m.shadowRoot.activeElement.textContent`)).toBe('Contribute');
    await press('ArrowDown');
    expect(await chrome.evaluate(`m.shadowRoot.activeElement.getAttribute('aria-label')`)).toBe('Save .tyo file');
    await press('Escape');
    expect(await chrome.evaluate(`[m.isOpen, m.shadowRoot.activeElement === q('button.open'), q('button.open').getAttribute('aria-expanded')]`)).toEqual([
      false,
      true,
      'false',
    ]);
  });

  it('writes the Object with write on Save, under the name of its identifier', async () => {
    await open();
    await click(await center(`q('button.open')`));
    await click(await center(item('.tyo file')));
    const saved = await chrome.evaluate<{ type: string; filename: string; same: boolean; id: string }>(`(async () => {
      const e = events.at(-1);
      const [object] = await tycho.read(e.detail.blob);
      return { type: e.type, filename: e.detail.filename, same: JSON.stringify(object) === JSON.stringify(m.object), id: tycho.identifier(m.object) };
    })()`);
    expect(saved).toEqual({ type: 'tycho-object-save', filename: `${saved.id}.tyo`, same: true, id: saved.id });
  });

  it('lists one entry under Save for each of saves, in place of .tyo file, each sending its id, and keeps every part in place', async () => {
    await open();
    await click(await center(`q('button.open')`));
    const entries = `qa('.menu > *').map((e) => { const r = e.getBoundingClientRect(); return [e.textContent, Math.round(r.top), Math.round(r.height)].join(' '); })`;
    await chrome.evaluate(`m.saves = [{ id: 'member', label: 'Member .tyo' }, { id: 'family', label: 'Family .tyo', disabled: true }]`);
    await frames();
    const before = [await places(), await chrome.evaluate<string[]>(entries)];
    const listed = await chrome.evaluate<[string, string | null, boolean][]>(
      `qa('.menu button').slice(0, 2).map((b) => [b.textContent, b.getAttribute('aria-label'), b.disabled])`,
    );
    expect(listed).toEqual([
      ['Member .tyo', 'Save Member .tyo', false],
      ['Family .tyo', 'Save Family .tyo', true],
    ]);
    await chrome.evaluate(`m.saves = [{ id: 'member', label: 'Member .tyo' }, { id: 'family', label: 'Family .tyo' }]`);
    await frames();
    expect([await places(), await chrome.evaluate<string[]>(entries)]).toEqual(before);
    await chrome.evaluate(`addEventListener('tycho-object-save', (e) => e.preventDefault(), { once: true })`);
    await click(await center(item('Family .tyo')));
    const saved = await chrome.evaluate<[string, string]>(`[events.at(-1).type, events.at(-1).detail.id]`);
    expect(saved).toEqual(['tycho-object-save', 'family']);
    await chrome.evaluate(`m.saves = []`);
  });

  it.each([320, 390])(
    'keeps the menu inside a phone of %i px and in place when a long label under Save arrives while it is open, cut with an ellipsis',
    async (width) => {
      await open({ name: 'a phone', width, height: 844, mobile: true });
      const long = 'Earth–Moon departure to distant circular orbit with a 30 degree phase offset';
      const shape = `(() => { const r = q('.menu').getBoundingClientRect(), b = qa('.menu button'), text = b[0].querySelector('span');
      return { left: r.left, right: r.right, rows: b.slice(1).map((x) => Math.round(x.getBoundingClientRect().left) + ' ' + Math.round(x.getBoundingClientRect().top)),
        heights: b.map((x) => x.getBoundingClientRect().height), cut: text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow === 'ellipsis', label: b[0].getAttribute('aria-label') }; })()`;
      type Shape = { left: number; right: number; rows: string[]; heights: number[]; cut: boolean; label: string | null };
      await chrome.evaluate(`m.saves = [{ id: 'transfer', label: 'Transfer' }, { id: 'departure', label: 'Departure orbit' }]`);
      await tap(await center(`q('button.open')`));
      const before = await chrome.evaluate<Shape>(shape);
      await chrome.evaluate(`m.saves = [{ id: 'transfer', label: ${JSON.stringify(long)} }, { id: 'departure', label: 'Departure orbit' }]`);
      await frames();
      const late = await chrome.evaluate<Shape>(shape);
      expect([late.left, late.right, late.rows]).toEqual([before.left, before.right, before.rows]);
      expect(late.cut).toBe(true);
      expect(late.label).toBe(`Save ${long}`);
      await tap(await center(`q('button.open')`));
      await tap(await center(`q('button.open')`));
      const reopened = await chrome.evaluate<Shape>(shape);
      expect(reopened.left).toBeGreaterThanOrEqual(8);
      expect(reopened.right).toBeLessThanOrEqual(width - 8);
      expect(new Set(reopened.heights)).toEqual(new Set([32]));
      expect(reopened.cut).toBe(true);
      await tap(await center(`q('button.open')`));
      await chrome.evaluate(`m.saves = []`);
    },
  );

  it('reads a loaded .tyo file with read, and sends an error for a file that is not one, which it refuses in its note', async () => {
    await open();
    const good = JSON.stringify({ format: 'tycho-objects', version: '1.0', objects: [ORBIT] });
    for (const text of [good, '{"format": "tycho-objects"}']) {
      await chrome.evaluate(`(async () => {
        const input = q('input[type=file]'), files = new DataTransfer(), n = events.length;
        files.items.add(new File([${JSON.stringify(text)}], 'orbit.tyo'));
        input.files = files.files;
        input.dispatchEvent(new Event('change'));
        for (const t0 = Date.now(); events.length === n && Date.now() - t0 < 5000; ) await new Promise((r) => setTimeout(r, 20));
      })()`);
    }
    const got = await chrome.evaluate<[string, string, number, string][]>(
      `events.map((e) => [e.type, e.detail.source ?? '', e.detail.objects?.length ?? 0, e.detail.error?.rule ?? ''])`,
    );
    expect(got).toEqual([
      ['tycho-object-load', 'file', 1, ''],
      ['tycho-object-error', '', 0, 'object-envelope'],
    ]);
    expect(await chrome.evaluate('m.refusal')).toBe('The file orbit.tyo is not a .tyo file of valid objects.');
  });

  it('sends one event per tool of Send to, and none for a disabled tool or while the Object is missing', async () => {
    await open();
    await click(await center(`q('button.open')`));
    await click(await center(item('Differential corrector')));
    await chrome.evaluate(`m.targets = [{ id: 'differential-corrector', label: 'Differential corrector', disabled: true }]`);
    await click(await center(`q('button.open')`));
    await click(await center(item('Differential corrector')));
    await chrome.evaluate(`m.close(); m.targets = [{ id: 'differential-corrector', label: 'Differential corrector' }]; m.object = null`);
    await click(await center(`q('button.open')`));
    expect(await chrome.evaluate(`[${item('Differential corrector')}.disabled, qa('.menu button')[0].disabled, ${item('Catalog')}.disabled]`)).toEqual([
      true,
      true,
      false,
    ]);
    expect(await chrome.evaluate(`events.map((e) => [e.type, e.detail.id, e.detail.object.kind])`)).toEqual([
      ['tycho-object-send', 'differential-corrector', 'periodic-orbit'],
    ]);
  });

  it('asks for a new tab on Send after a Cmd-click, a Ctrl-click outside macOS, or a middle click, and for the same tab after a plain click', async () => {
    await open();
    const send = async (button: 'left' | 'middle', modifiers: number) => {
      await click(await center(`q('button.open')`));
      const [x, y] = await center(item('Differential corrector'));
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'left' ? 1 : 4, clickCount: 1, modifiers });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1, modifiers });
      await frames();
    };
    await send('left', 0);
    await send('left', 4);
    if (process.platform !== 'darwin') await send('left', 2);
    await send('middle', 0);
    expect(await chrome.evaluate(`events.map((e) => [e.type, e.detail.id, e.detail.newTab])`)).toEqual([
      ['tycho-object-send', 'differential-corrector', false],
      ...Array(process.platform === 'darwin' ? 2 : 3).fill(['tycho-object-send', 'differential-corrector', true]),
    ]);
  });

  it('loads a member picked in the catalog, which is opened in a new window and posts it back to its opener', async () => {
    await open();
    const picked = await chrome.evaluate<{ kind: string; same: boolean }>(`(async () => {
      const object = await tycho.pickFromCatalog('departure', { catalog: '../catalog/' });
      return { kind: object.kind, same: tycho.identifier(object) === tycho.identifier(${JSON.stringify(ORBIT)}) };
    })()`);
    expect(picked).toEqual({ kind: 'periodic-orbit', same: true });
  });

  it('sends tycho-object-load from the entry Catalog', async () => {
    await open();
    await click(await center(`q('button.open')`));
    await click(await center(item('Catalog')));
    await chrome.evaluate(
      `(async () => { const t0 = Date.now(); while (events.length === 0 && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 20)); })()`,
    );
    expect(await chrome.evaluate(`events.map((e) => [e.type, e.detail.source, e.detail.objects[0].kind])`)).toEqual([
      ['tycho-object-load', 'catalog', 'periodic-orbit'],
    ]);
  });

  it('takes a pick and its member from a catalog of another origin, e.g. the catalog of tycho.observer for a tool saved as HTML', async () => {
    await open();
    const picked = await chrome.evaluate<{ same: boolean; ref: unknown; plain: unknown }>(`(async () => {
      const object = await tycho.pickFromCatalog('departure', { catalog: '${otherOrigin}/catalog/?ref=' + encodeURIComponent('${JSON.stringify(REF)}') });
      const plain = await tycho.pickFromCatalog('departure', { catalog: '${otherOrigin}/catalog/' });
      return { same: tycho.identifier(object) === tycho.identifier(${JSON.stringify(ORBIT)}), ref: tycho.pickedRef(object), plain: tycho.pickedRef(plain) };
    })()`);
    expect(picked).toEqual({ same: true, ref: REF, plain: null });
  });

  it('refuses a pick from an origin other than the one of the catalog, even from the window that it opened', async () => {
    await open();
    expect(
      await chrome.evaluate(`tycho.pickFromCatalog('departure', { catalog: '${otherOrigin}/catalog/?bounce=' + encodeURIComponent('${origin}/catalog/') })`),
    ).toBeNull();
  }, 30_000);

  for (const [shape, extra] of [
    ['a key that the catalog does not send', { extra: 1 }],
    ['a member with a key that the catalog does not send', { ref: { ...REF, extra: 1 } }],
    ['a member with a malformed system', { ref: { ...REF, system: '../x' } }],
    ['a member with a negative index', { ref: { ...REF, member: -1 } }],
    ['another role', { role: 'arrival' }],
    ['an Object that is not text', { tyo: 1 }],
  ] as const) {
    it(`refuses a pick of the catalog with ${shape}`, async () => {
      await open();
      const shaped = encodeURIComponent(JSON.stringify(extra));
      expect(await chrome.evaluate(`tycho.pickFromCatalog('departure', { catalog: '${otherOrigin}/catalog/?shape=${shaped}' })`)).toBeNull();
    }, 30_000);
  }

  it('resolves with null when the window of the catalog is closed without a pick', async () => {
    await open();
    expect(await chrome.evaluate(`tycho.pickFromCatalog('arrival', { catalog: '../catalog/?close=1' })`)).toBeNull();
  });

  it('reads the request of the pick mode from the address of the catalog', async () => {
    await open();
    expect(
      await chrome.evaluate(`[
        tycho.pickRequest('https://tycho.observer/catalog/?pick=arrival&tool=transfer-optimizer'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=object'),
        tycho.pickRequest('https://tycho.observer/catalog/'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=arrival&tool=..'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=arrival&tool=a%2F..%2Fb'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=%3Cb%3E&tool=transfer-optimizer'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=arrival&tool=transfer-optimizer&system=earth-moon&family=lyapunov&point=2&member=7'),
        tycho.pickRequest('https://tycho.observer/catalog/?pick=arrival&system=Earth%2Fx&family=halo&point=9&branch=N&member=-1'),
      ]`),
    ).toEqual([
      { role: 'arrival', tool: 'transfer-optimizer', ref: {} },
      { role: 'object', tool: null, ref: {} },
      null,
      { role: 'arrival', tool: null, ref: {} },
      { role: 'arrival', tool: null, ref: {} },
      null,
      { role: 'arrival', tool: 'transfer-optimizer', ref: { system: 'earth-moon', family: 'lyapunov', point: 2, member: 7 } },
      { role: 'arrival', tool: null, ref: { family: 'halo', branch: 'N' } },
    ]);
  });

  it('goes to the tool with the role and the Object in its address when the catalog has no opener', async () => {
    await chrome.send('Page.navigate', { url: `${origin}/catalog/?pick=arrival&tool=tool&ref=${encodeURIComponent(JSON.stringify(REF))}` });
    for (let t0 = Date.now(); Date.now() - t0 < 10000; await new Promise((r) => setTimeout(r, 50))) {
      const hash = await chrome.evaluate<string>('location.pathname + location.hash').catch(() => '');
      if (hash.startsWith('/tool/#tyo=') && (await chrome.evaluate('typeof tycho').catch(() => '')) === 'object') break;
    }
    const back = await chrome.evaluate<{ path: string; role: string | null; kind: string; ref: unknown }>(`(async () => ({
      path: location.pathname, role: new URL(location.href).searchParams.get('role'), kind: (await tycho.decodeLink(location.hash))[0].kind, ref: tycho.catalogRef(),
    }))()`);
    expect(back).toEqual({ path: '/tool/', role: 'arrival', kind: 'periodic-orbit', ref: { system: 'earth-moon', family: 'lyapunov', point: 1, member: 42 } });
  });
});
