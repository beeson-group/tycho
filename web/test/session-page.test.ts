import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the tab store needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const ORBIT = {
  kind: 'periodic-orbit',
  recipe: {
    model: 'cr3bp/1',
    mass_ratio: 0.01215058560962404,
    state: [-0.4145618480314011, 0, 0.9075312043329507, 0, 1.4076145460136695, 0],
    period: 3.123314392276159,
  },
};

const HOOKS = `
window.__beforeunload = 0;
const add = window.addEventListener.bind(window);
const remove = window.removeEventListener.bind(window);
window.addEventListener = (type, ...rest) => {
  if (type === 'beforeunload') __beforeunload++;
  return add(type, ...rest);
};
window.removeEventListener = (type, ...rest) => {
  if (type === 'beforeunload') __beforeunload--;
  return remove(type, ...rest);
};
add('pageshow', (event) => {
  window.__persisted = event.persisted;
  sessionStorage.setItem('shows', String(Number(sessionStorage.getItem('shows') ?? 0) + 1));
});
const late = sessionStorage.getItem('late');
if (late !== null) {
  const open = indexedDB.open.bind(indexedDB);
  const wait = window.setTimeout.bind(window);
  window.__waits = [];
  window.setTimeout = (run, ms) => {
    if (ms >= 2000) __waits.push(ms);
    return wait(run, ms >= 2000 ? ms / 10 : ms);
  };
  indexedDB.open = (...asked) => {
    const answer = {};
    if (late !== 'never') wait(() => {
      const real = open(...asked);
      for (const type of ['onupgradeneeded', 'onsuccess', 'onerror']) real[type] = () => {
        answer.result = real.result;
        answer[type]?.();
      };
    }, Number(late) / 10);
    return answer;
  };
}`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><a id="next" href="../b/">next</a><script src="/tycho.js"></script></body></html>`;

const CHAIN = ['start', 'catalog', 'propagator', 'optimizer'];
const chained = (at: number) => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<a id="next" href="../${CHAIN[at + 1] ?? CHAIN[0]}/">next</a><script src="/tycho.js"></script><script>void tycho.session.load('a');</script></body></html>`;

const FRAMED = `<!doctype html><html><head><meta charset="utf-8"></head><body><a id="next" href="../a/">next</a><iframe id="live" src="../b/"></iframe><script src="/tycho.js"></script></body></html>`;

const STORED = `(async () => {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('tycho-session', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pages');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const t = db.transaction('pages', 'readonly');
  const all = await new Promise((resolve) => {
    const r = t.objectStore('pages').getAllKeys();
    r.onsuccess = () => resolve(r.result);
  });
  db.close();
  return all;
})()`;

const PUT = (entries: Record<string, unknown>) => `(async () => {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('tycho-session', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pages');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const t = db.transaction('pages', 'readwrite');
  for (const [k, v] of Object.entries(${JSON.stringify(entries)})) t.objectStore('pages').put(v, k);
  await new Promise((resolve) => (t.oncomplete = resolve));
  db.close();
})()`;

describe.skipIf(chromePath === null)('the tab store, tycho.session', { timeout: 30_000 }, () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    const bundle = readFileSync(inject('tychoBundle'));
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/tycho.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle);
      else if (path === '/a/' || path === '/b/') res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
      else if (path === '/based/')
        res
          .writeHead(200, { 'content-type': 'text/html' })
          .end(PAGE.replace('</head>', '<base href="https://other.example/a/"></head>').replace('/tycho.js', `http://${req.headers.host}/tycho.js`));
      else if (path === '/framed/') res.writeHead(200, { 'content-type': 'text/html' }).end(FRAMED);
      else if (CHAIN.includes(path.slice(1, -1))) res.writeHead(200, { 'content-type': 'text/html' }).end(chained(CHAIN.indexOf(path.slice(1, -1))));
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  }, 30_000);

  let target = '';
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const loadFired = () =>
    new Promise<void>((resolve) => {
      const off = chrome.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
    });
  const ready = () => run(`while (!window.tycho) await new Promise((r) => setTimeout(r, 20));`);

  async function fresh(path = '/a/'): Promise<void> {
    if (target !== '') await chrome.send('Target.closeTarget', { targetId: target }, '');
    const { targetId } = (await chrome.send('Target.createTarget', { url: 'about:blank' }, '')) as { targetId: string };
    const { sessionId } = (await chrome.send('Target.attachToTarget', { targetId, flatten: true }, '')) as { sessionId: string };
    chrome.session = sessionId;
    target = targetId;
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
    await go(path);
  }

  async function go(path: string): Promise<void> {
    const loaded = loadFired();
    await chrome.send('Page.navigate', { url: origin + path });
    await loaded;
    await ready();
  }

  const shows = () => chrome.evaluate<number>(`Number(sessionStorage.getItem('shows') ?? 0)`).catch(() => -1);

  async function moved(action: string): Promise<void> {
    const before = await shows();
    await chrome.evaluate(`setTimeout(() => { ${action} }, 0)`);
    const t0 = Date.now();
    while ((await shows()) <= before) {
      if (Date.now() - t0 > 10_000) throw new Error(`the page was not shown again after ${action}`);
      await new Promise((r) => setTimeout(r, 30));
    }
    await ready();
  }

  it('loads the state saved by a page after a reload and after a visit to another page, and null in a new tab', async () => {
    await fresh();
    expect(await run(`return tycho.session.load('a')`)).toBeNull();
    await run(`await tycho.session.save('a', { tyo: 'one', view: { count: 50, window: [0.25, 0.75] } })`);
    await moved('location.reload()');
    expect(await run(`return tycho.session.load('a')`)).toEqual({ tyo: 'one', view: { count: 50, window: [0.25, 0.75] } });
    await moved(`document.getElementById('next').click()`);
    await moved('history.back()');
    expect(await run(`return tycho.session.load('a')`)).toEqual({ tyo: 'one', view: { count: 50, window: [0.25, 0.75] } });
    await fresh();
    expect(await run(`return tycho.session.load('a')`)).toBeNull();
  });

  it('writes the last state 500 ms after the last save, and the pending state when the page is hidden', async () => {
    await fresh();
    const waited = await run<number>(`
      tycho.session.save('a', { tyo: '', view: 1 });
      const t0 = performance.now();
      await tycho.session.save('a', { tyo: '', view: 2 });
      return performance.now() - t0;`);
    expect(waited).toBeGreaterThanOrEqual(450);
    await run(`tycho.session.save('a', { tyo: '', view: 3 })`);
    await moved(`document.getElementById('next').click()`);
    await moved('history.back()');
    expect(await run(`return (await tycho.session.load('a')).view`)).toBe(3);
  });

  it('keeps a state saved while the page is left, also by a listener added after those of the session', async () => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 1 });
      addEventListener('pagehide', () => void tycho.session.save('a', { tyo: '', view: 2 }), true);`);
    await moved(`document.getElementById('next').click()`);
    await moved('history.back()');
    expect(await run(`return (await tycho.session.load('a')).view`)).toBe(2);
  });

  it('deletes the entries of tabs not seen for 7 days, and keeps those of tabs seen since', async () => {
    await fresh();
    const day = 24 * 3600 * 1000;
    const now = Date.now();
    await chrome.evaluate(
      PUT({
        'old:catalog': { tyo: '', view: null, saved: '', seen: now - 8 * day },
        'old:optimizer': { tyo: '', view: null, saved: '', seen: now - 9 * day },
        'recent:catalog': { tyo: '', view: null, saved: '', seen: now - 6 * day },
        'mixed:catalog': { tyo: '', view: null, saved: '', seen: now - 30 * day },
        'mixed:optimizer': { tyo: '', view: null, saved: '', seen: now - day },
      }),
    );
    await moved('location.reload()');
    await run(`await tycho.session.load('a')`);
    const keys = await chrome.evaluate<string[]>(STORED);
    expect(keys.filter((k) => !k.includes(':a'))).toEqual(['mixed:catalog', 'mixed:optimizer', 'recent:catalog']);
  });

  it('counts a page as unsaved while its tyo differs from the first one or the one at the last markSaved, and attaches beforeunload only then', async () => {
    await fresh();
    const seen = await run<unknown[]>(`
      const out = [];
      const look = async () => out.push([await tycho.session.unsaved(), __beforeunload]);
      await look();
      tycho.session.save('a', { tyo: 'first', view: null });
      await look();
      tycho.session.save('a', { tyo: 'changed', view: null });
      await look();
      tycho.session.markSaved('a');
      await look();
      tycho.session.save('a', { tyo: 'again', view: null });
      await look();
      tycho.session.save('a', { tyo: 'changed', view: null });
      await look();
      return out;`);
    expect(seen).toEqual([
      [[], 0],
      [[], 0],
      [['a'], 1],
      [[], 0],
      [['a'], 1],
      [[], 0],
    ]);
  });

  it('keeps a page unsaved on the other pages of the tab, and skips the leave dialog for navigate and for a link of tycho.observer', async () => {
    await fresh();
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    const activate = async () => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', buttons: 0, clickCount: 1 });
    };
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await activate();
    await moved(`document.getElementById('next').click()`);
    expect(await run(`return [location.pathname, await tycho.session.unsaved(), __beforeunload]`)).toEqual(['/b/', ['a'], 1]);
    await activate();
    await moved(`tycho.session.navigate(-1)`);
    expect(await run(`return [location.pathname, await tycho.session.unsaved(), __beforeunload]`)).toEqual(['/a/', ['a'], 1]);
    await activate();
    await moved(`tycho.session.navigate('../b/')`);
    expect(dialogs).toEqual([]);
    await run(`await tycho.session.unsaved()`);
    await activate();
    await moved(`location.reload()`);
    off();
    expect(dialogs).toEqual(['beforeunload']);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a'); return tycho.session.unsaved();`);
  });

  it('leaves for the previous page with one Back and no dialog while a page is unsaved, after the undo steps, and keeps the dialog for a reload', async () => {
    await fresh('/b/');
    await go('/a/');
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    const activate = async () => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', buttons: 0, clickCount: 1 });
    };
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await activate();
    await moved(`history.back()`);
    expect(await run(`return location.pathname`)).toBe('/b/');
    await moved(`tycho.session.navigate('../a/')`);
    await activate();
    const { currentIndex, entries } = (await chrome.send('Page.getNavigationHistory')) as { currentIndex: number; entries: { id: number }[] };
    const before = await shows();
    await chrome.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id });
    for (const t0 = Date.now(); (await shows()) <= before;) {
      if (Date.now() - t0 > 10_000) throw new Error('the page was not left by Back');
      await new Promise((r) => setTimeout(r, 30));
    }
    await ready();
    expect(await run(`return location.pathname`)).toBe('/b/');
    await moved(`tycho.session.navigate('../a/')`);
    await activate();
    await run(`window.undone = 0; tycho.history.create().record({ label: 'step', undo: () => window.undone++, redo: () => {} });`);
    await run(
      `history.back(); while (window.undone === 0) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`,
    );
    expect(await run(`return [location.pathname, window.undone]`)).toEqual(['/a/', 1]);
    await moved(`history.back()`);
    expect(await run(`return location.pathname`)).toBe('/b/');
    expect(dialogs).toEqual([]);
    expect(await run(`return [await tycho.session.unsaved(), __beforeunload]`)).toEqual([['a'], 1]);
    await activate();
    await moved(`location.reload()`);
    off();
    expect(dialogs).toEqual(['beforeunload']);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a');`);
  });

  const press = async () => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await chrome.send('Input.dispatchMouseEvent', { type, x: 300, y: 300, button: 'left', clickCount: 1 });
  };
  const lands = (action: string) =>
    run<string>(`await new Promise((done) => { addEventListener('popstate', done, { once: true }); ${action}; });
      await new Promise((r) => setTimeout(r, 200));
      return location.pathname + location.hash;`);

  it('undoes one step with each Back in a page that opens the link of its address, does not open the link again, and leaves the page with one more Back', async () => {
    await fresh('/b/');
    await go('/a/');
    await run(`await tycho.session.load('a');
      window.events = [];
      addEventListener('popstate', () => events.push('popstate'));
      const { replaceState } = window.history;
      window.history.replaceState = (...args) => (events.push('numbered'), replaceState.apply(window.history, args));
      const history = tycho.history.create();
      window.shown = 'example';
      window.show = (to) => {
        const from = shown;
        window.shown = to;
        history.record({ label: 'show', undo: () => (window.shown = from), redo: () => (window.shown = to) });
      };
      addEventListener('hashchange', () => {
        events.push('hashchange with ' + typeof window.history.state.tychoUndo);
        show(location.hash);
      });`);
    const shown = (action: string) => lands(action).then(() => run<string>('return shown'));
    await press();
    await run('events.length = 0');
    expect(await shown(`location.hash = 'one'`)).toBe('#one');
    expect(await run('return events')).toEqual(['popstate', 'numbered', 'hashchange with number', 'numbered']);
    await run(`show('#one, adjusted')`);
    expect(await shown(`location.hash = 'two'`)).toBe('#two');
    expect(await shown('history.back()')).toBe('#one, adjusted');
    expect(await shown('history.forward()')).toBe('#two');
    expect(await shown('history.back()')).toBe('#one, adjusted');
    expect(await shown('history.back()')).toBe('#one');
    expect(await shown('history.back()')).toBe('example');
    expect(await run(`return events.filter((event) => event.startsWith('hashchange')).length`)).toBe(2);
    await moved('history.back()');
    expect(await run(`return location.pathname`)).toBe('/b/');
  });

  it('redoes a change on the same page after another page was opened from a link and left with Back, and undoes it with one Back', async () => {
    await fresh('/b/');
    await go('/a/');
    await run(`await tycho.session.load('a');
      window.undoHistory = tycho.history.create();
      window.shown = 0;
      window.show = (to) => {
        const from = shown;
        window.shown = to;
        undoHistory.record({ label: 'show ' + to, undo: () => (window.shown = from), redo: () => (window.shown = to) });
      };`);
    const state = () => run<unknown[]>(`return [location.pathname, window.shown, window.undoHistory?.can('redo')]`);
    const settled = (action: string) => run(`${action}; await new Promise((r) => setTimeout(r, 300));`);
    await press();
    await settled('show(1)');
    await settled('show(2)');
    await settled('history.back()');
    await settled('history.back()');
    await moved(`document.getElementById('next').click()`);
    await moved('history.back()');
    expect([await run('return __persisted'), await state()]).toEqual([true, ['/a/', 0, true]]);
    await press();
    await chrome.evaluate('void setTimeout(() => undoHistory.redo())');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await state()).toEqual(['/a/', 1, true]);
    await settled('undoHistory.redo()');
    expect(await state()).toEqual(['/a/', 2, false]);
    await settled('history.back()');
    expect(await state()).toEqual(['/a/', 1, true]);
    await settled('history.forward()');
    expect(await state()).toEqual(['/a/', 2, false]);
    await settled('history.back()');
    await settled('history.back()');
    expect(await state()).toEqual(['/a/', 0, true]);
    await moved('history.back()');
    expect(await run(`return location.pathname`)).toBe('/b/');
  });

  it('keeps nothing and attaches no guard in a page in a frame, and a link of the page around it opens no dialog', async () => {
    await fresh();
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    await moved(`location.assign('../framed/')`);
    await run(`const f = document.getElementById('live').contentWindow; while (!f.tycho) await new Promise((r) => setTimeout(r, 20));`);
    const framed = await run<unknown[]>(`
      const f = document.getElementById('live').contentWindow;
      const loaded = await f.tycho.session.load('a');
      f.tycho.session.save('b', { tyo: 'demo', view: null });
      await f.tycho.session.save('b', { tyo: 'demo changed', view: null });
      return [loaded, await f.tycho.session.unsaved(), f.__beforeunload];`);
    expect(framed).toEqual([null, [], 0]);
    expect((await chrome.evaluate<string[]>(STORED)).filter((k) => k.endsWith(':b'))).toEqual([]);
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 300, button: 'left', buttons: 1, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 300, button: 'left', buttons: 0, clickCount: 1 });
    await moved(`document.getElementById('next').click()`);
    off();
    expect(dialogs).toEqual([]);
    expect(await run(`return [location.pathname, await tycho.session.load('a'), await tycho.session.unsaved()]`)).toEqual([
      '/a/',
      { tyo: 'changed', view: null },
      ['a'],
    ]);
    await run(`tycho.session.markSaved('a')`);
  });

  it('sends objects to the page at the target in the same tab, which receives them once', async () => {
    await fresh();
    await run(`tycho.session.save('a', { tyo: '', view: 'kept' })`);
    const history = await run<number>(`return history.length`);
    await moved(`tycho.session.send('../b/?role=arrival', [${JSON.stringify(ORBIT)}])`);
    expect(await run(`return [location.pathname + location.search, history.length]`)).toEqual(['/b/?role=arrival', history + 1]);
    expect(await run(`return tycho.session.received('b')`)).toEqual([ORBIT]);
    expect(await run(`return tycho.session.received('b')`)).toBeNull();
    await moved('history.back()');
    expect(await run(`return [await tycho.session.received('a'), (await tycho.session.load('a')).view]`)).toEqual([null, 'kept']);
  });

  it('drops sent objects that cannot be read, so that they are refused once', async () => {
    await fresh();
    await moved(`tycho.session.send('../b/', [${JSON.stringify(ORBIT)}])`);
    const sent = await run<{
      key: string;
      entry: { text: string };
    }>(`const db = await new Promise((resolve) => { const r = indexedDB.open('tycho-session', 1); r.onsuccess = () => resolve(r.result); });
      const store = db.transaction('pages', 'readonly').objectStore('pages');
      const keys = await new Promise((resolve) => { const r = store.getAllKeys(); r.onsuccess = () => resolve(r.result); });
      const key = keys.find((k) => k.endsWith(':@sent'));
      const entry = await new Promise((resolve) => { const r = db.transaction('pages', 'readonly').objectStore('pages').get(key); r.onsuccess = () => resolve(r.result); });
      db.close();
      return { key, entry };`);
    await run(PUT({ [sent.key]: { ...sent.entry, text: 'not a tyo file' } }));
    expect(await run(`return tycho.session.received('b').then(() => 'read', () => 'refused')`)).toBe('refused');
    expect(await run(`return ${STORED}`)).not.toContain(sent.key);
    expect(await run(`return tycho.session.received('b')`)).toBeNull();
  });

  it('loads null when IndexedDB does not answer within 2 s, as behind a page in the back/forward cache that holds the first open of the store, and keeps the state once it answers', async () => {
    await fresh();
    const queued = await run<{ state: unknown; asked: number[] }>(`
      const held = await new Promise((resolve) => {
        const r = indexedDB.open('tycho-session', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('pages');
        r.onsuccess = () => resolve(r.result);
      });
      indexedDB.deleteDatabase('tycho-session');
      const wait = window.setTimeout;
      const asked = [];
      window.setTimeout = (run, ms) => (asked.push(ms), wait(run, 0));
      const state = await tycho.session.load('a');
      window.setTimeout = wait;
      held.close();
      while (!tycho.session.usable()) await new Promise((r) => setTimeout(r, 20));
      return { state, asked };`);
    expect(queued.state).toBeNull();
    expect(queued.asked).toEqual([2000]);
    await run(`await tycho.session.save('a', { tyo: 'one', view: 1 })`);
    expect(await run(`return tycho.session.load('a')`)).toEqual({ tyo: 'one', view: 1 });
  });

  const reloadLate = async (late: string | null) => {
    await run(late === null ? `sessionStorage.removeItem('late')` : `sessionStorage.setItem('late', '${late}')`);
    await moved('location.reload()');
  };
  const kept = () => run(`return tycho.session.load('a')`);
  const answered = `while (!tycho.session.usable()) await new Promise((r) => setTimeout(r, 20));`;

  it.each([
    ['written', `${answered} await tycho.session.save('a', { tyo: '', view: 'empty' });`],
    ['pending', `void tycho.session.save('a', { tyo: '', view: 'empty' });`],
  ])('keeps the state that could not be loaded when the page was not changed and its own state is %s as the page is left', async (_, save) => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await reloadLate('15000');
    expect(await kept()).toBeNull();
    await run(save);
    await reloadLate(null);
    expect(await kept()).toEqual({ tyo: '', view: 'kept' });
  });

  it.each([
    ['written', `${answered} await tycho.session.save('a', { tyo: '', view: 'changed' });`],
    ['pending', `void tycho.session.save('a', { tyo: '', view: 'changed' });`],
  ])('keeps a change of the person after a state could not be loaded, when it is %s as the page is left', async (_, save) => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await reloadLate('15000');
    expect(await kept()).toBeNull();
    await run(`tycho.history.create().record({ label: 'change', undo: () => {}, redo: () => {} }); ${save}`);
    await reloadLate(null);
    expect(await kept()).toEqual({ tyo: '', view: 'changed' });
  });

  const pointerdown = `dispatchEvent(new PointerEvent('pointerdown'));`;
  const record = `tycho.history.create().record({ label: 'change', undo: () => {}, redo: () => {} });`;
  it.each([
    ['keeps a state saved before the action of its drag was recorded', `await tycho.session.save('a', { tyo: '', view: 'dragged' }); ${record}`, 'dragged'],
    [
      'keeps an object made after a press, also when no action was recorded',
      `await tycho.session.save('a', { tyo: 'example', view: 0 }); ${pointerdown} await tycho.session.save('a', { tyo: 'made', view: 'made' });`,
      'made',
    ],
    [
      'keeps the first object of the page when it is made again after another object was stored',
      `await tycho.session.save('a', { tyo: 'example', view: 0 }); ${pointerdown} await tycho.session.save('a', { tyo: 'made', view: 'made' });
      await tycho.session.save('a', { tyo: 'example', view: 'again' });`,
      'again',
    ],
    [
      'keeps the state that could not be loaded when the first object of the page was only written after its first save, and the page was only pressed',
      `await tycho.session.save('a', { tyo: '', view: 0 }); await tycho.session.save('a', { tyo: 'example', view: 0 }); ${pointerdown}
      await tycho.session.save('a', { tyo: 'example', view: 1 });`,
      'kept',
    ],
  ])('%s', async (_, code, view) => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await reloadLate('15000');
    expect(await kept()).toBeNull();
    await run(`${answered} ${code}`);
    await reloadLate(null);
    expect(await kept()).toMatchObject({ view });
  });

  it('keeps a state that waits for the database when the page is left', async () => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await reloadLate('never');
    await run(`void tycho.session.save('a', { tyo: '', view: 'waits' }); await new Promise((r) => setTimeout(r, 600));`);
    await reloadLate(null);
    expect(await kept()).toEqual({ tyo: '', view: 'waits' });
  });

  it('stores a state that is pending while the page is loaded again and again, and still stores later ones when such a load gets no answer', async () => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await moved('location.reload()');
    expect(
      await run(`await tycho.session.load('a');
      void tycho.session.save('a', { tyo: '', view: 'later' });
      for (let k = 0; k < 40; k++) {
        if ((await tycho.session.load('a')).view === 'later') return 'stored';
        await new Promise((r) => setTimeout(r, 50));
      }`),
    ).toBe('stored');
    await run(`const open = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = () => { throw new Error('refused'); };
      const refused = await tycho.session.load('a');
      IDBDatabase.prototype.transaction = open;
      if (refused !== null) throw new Error('the state was loaded');
      await tycho.session.save('a', { tyo: '', view: 'last' });`);
    await moved('location.reload()');
    expect(await kept()).toEqual({ tyo: '', view: 'last' });
  });

  it('keeps the newer state when a page left while its store was opening is shown again from the back/forward cache', async () => {
    await fresh();
    await run(`await tycho.session.load('a')`);
    await moved(`sessionStorage.setItem('late', '9000'); location.href = '/b/'`);
    await run(
      `const wait = window.setTimeout; window.setTimeout = (act, ms) => wait(act, ms >= 2000 ? ms * 10 : ms); sessionStorage.setItem('tycho:pending:a', JSON.stringify({ tyo: '', view: 1, saved: '', seen: Date.now() })); void tycho.session.unsaved();`,
    );
    await moved(`sessionStorage.removeItem('late'); location.href = '/a/'`);
    expect(await kept()).toEqual({ tyo: '', view: 1 });
    await run(`await tycho.session.save('a', { tyo: '', view: 2 })`);
    await moved('history.back()');
    expect(await run('return [location.pathname, __persisted]')).toEqual(['/b/', true]);
    await run('await new Promise((r) => setTimeout(r, 2000))');
    await moved(`location.href = '/a/'`);
    expect(await kept()).toEqual({ tyo: '', view: 2 });
  });

  it.each([
    ['moved', `sessionStorage.setItem('tycho:pending:a', copy(1)); await tycho.session.unsaved();`],
    ['saved', `await tycho.session.unsaved(); sessionStorage.setItem('tycho:pending:a', copy(1)); await tycho.session.save('a', { tyo: '', view: 1 });`],
    [
      'saved after an older one',
      `await tycho.session.unsaved(); sessionStorage.setItem('tycho:pending:a', copy(0)); await tycho.session.save('a', { tyo: '', view: 1 });`,
    ],
  ])('removes the copy of a state that was %s into the store, and keeps a copy written during this', async (_, store) => {
    for (const newer of [false, true]) {
      await fresh();
      const left = await run(`const copy = (view) => JSON.stringify({ tyo: '', view, saved: '', seen: Date.now() });
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, ...rest) {
          if (${newer} && value.view === 1) sessionStorage.setItem('tycho:pending:a', copy(2));
          return put.call(this, value, ...rest);
        };
        ${store}
        return JSON.parse(sessionStorage.getItem('tycho:pending:a'))?.view ?? null;`);
      expect(left).toBe(newer ? 2 : null);
    }
  });
});
