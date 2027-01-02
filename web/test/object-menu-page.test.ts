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
<body><header><h1 id="title">Propagator</h1><tycho-object-menu id="menu"></tycho-object-menu><button id="after" type="button">Units</button></header>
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
  menu.targets = [{ id: 'corrector', label: 'Corrector' }, { id: 'object', label: 'Single object' }];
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
      for (const shape of JSON.parse(asked.get('shape'))) opener.postMessage({ ...reply, tyo, ...shape }, '*');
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
    await chrome.touchTap(x, y);
    await frames();
  };
  const places = () => chrome.evaluate<string[]>(PLACES);
  const item = (label: string) => `qa('.menu button').find((b) => b.textContent === ${JSON.stringify(label)})`;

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

  it('fits the window of a phone in landscape and scrolls its own entries, with the last one in reach of a tap', async () => {
    const landscape = { name: 'a phone in landscape', width: 844, height: 390, mobile: true };
    await open(landscape);
    await chrome.evaluate(`m.targets = ['Propagator', 'Corrector', 'Transfer optimizer as departure', 'Transfer optimizer as arrival', 'Single object']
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
    await chrome.evaluate(`(async () => {
      const menu = q('.menu');
      for (const t0 = Date.now(); menu.scrollTop + menu.clientHeight < menu.scrollHeight - 1 && Date.now() - t0 < 10000; )
        await new Promise((r) => requestAnimationFrame(r));
    })()`);
    await frames();
    const last = await chrome.evaluate<{ open: boolean; inside: boolean }>(`(() => {
      const r = ${item('Contribute')}.getBoundingClientRect(), box = q('.menu').getBoundingClientRect();
      return { open: m.isOpen, inside: r.top >= box.top && r.bottom <= box.bottom };
    })()`);
    expect(last).toEqual({ open: true, inside: true });
    await tap(await center(item('Contribute')));
    expect(await chrome.evaluate(`events.map((e) => e.type)`)).toEqual(['tycho-object-contribute']);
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
    await click(await center(item('Corrector')));
    await chrome.evaluate(`m.targets = [{ id: 'corrector', label: 'Corrector', disabled: true }]`);
    await click(await center(`q('button.open')`));
    await click(await center(item('Corrector')));
    await chrome.evaluate(`m.close(); m.targets = [{ id: 'corrector', label: 'Corrector' }]; m.object = null`);
    await click(await center(`q('button.open')`));
    expect(await chrome.evaluate(`[${item('Corrector')}.disabled, qa('.menu button')[0].disabled, ${item('Catalog')}.disabled]`)).toEqual([true, true, false]);
    expect(await chrome.evaluate(`events.map((e) => [e.type, e.detail.id, e.detail.object.kind])`)).toEqual([
      ['tycho-object-send', 'corrector', 'periodic-orbit'],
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

  it('refuses a pick of the catalog with an unknown key, a malformed member, another role, or an Object that is not text', async () => {
    await open();
    const shapes = [
      { extra: 1 },
      { ref: { ...REF, extra: 1 } },
      { ref: { ...REF, system: '../x' } },
      { ref: { ...REF, member: -1 } },
      { role: 'arrival' },
      { tyo: 1 },
    ];
    const shape = encodeURIComponent(JSON.stringify(shapes));
    expect(await chrome.evaluate(`tycho.pickFromCatalog('departure', { catalog: '${otherOrigin}/catalog/?shape=${shape}' })`)).toBeNull();
  }, 30_000);
});
