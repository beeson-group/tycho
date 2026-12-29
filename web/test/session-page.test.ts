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
  const reload = async () => {
    await moved('location.reload()');
    await run(`await tycho.session.load('a')`);
  };
  const unsavedPage = async () => {
    await fresh('/b/');
    await go('/a/#one');
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    return { dialogs, off };
  };

  it('keeps a change of the fragment after a press, goes back and forward between the fragments, and leaves an unsaved page with one more Back and no dialog', async () => {
    const { dialogs, off } = await unsavedPage();
    await press();
    expect(await lands(`location.hash = 'two'`)).toBe('/a/#two');
    await press();
    expect(await lands(`location.hash = 'one'`)).toBe('/a/#one');
    expect(await lands('history.back()')).toBe('/a/#two');
    expect(await lands('history.back()')).toBe('/a/#one');
    await press();
    expect(await lands('history.forward()')).toBe('/a/#two');
    expect(await lands('history.back()')).toBe('/a/#one');
    await moved('history.back()');
    off();
    expect(await run(`return location.pathname`)).toBe('/b/');
    expect(dialogs).toEqual([]);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a');`);
  });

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

  it('opens the page before with each Back after three pages were opened with a pressed link', async () => {
    await fresh('/start/');
    const { x, y } = await run<{ x: number; y: number }>(
      `const r = document.getElementById('next').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`,
    );
    const path = () => run<string>('return location.pathname');
    for (const name of CHAIN.slice(1)) {
      const before = await shows();
      for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      for (const t0 = Date.now(); (await shows()) <= before;) {
        if (Date.now() - t0 > 10_000) throw new Error(`the page ${name} was not opened`);
        await new Promise((r) => setTimeout(r, 30));
      }
      await ready();
      expect(await path()).toBe(`/${name}/`);
    }
    await moved('history.back()');
    expect(await path()).toBe('/propagator/');
    await moved('history.back()');
    expect(await path()).toBe('/catalog/');
  });

  it('undoes a change made after Redo with one Back, also when the page was left and opened again with Forward before the Redo', async () => {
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
    const state = () => run<unknown[]>(`return [location.pathname, shown]`);
    const settled = (action: string) => run(`${action}; await new Promise((r) => setTimeout(r, 200));`);
    await press();
    await settled('show(1)');
    await settled('history.back()');
    expect(await state()).toEqual(['/a/', 0]);
    await moved('history.back()');
    expect(await run(`return location.pathname`)).toBe('/b/');
    await moved('history.forward()');
    expect(await run(`return [__persisted, undoHistory.can('redo')]`)).toEqual([true, true]);
    await press();
    await settled('undoHistory.redo()');
    expect(await state()).toEqual(['/a/', 1]);
    await press();
    await settled('show(2)');
    await settled('history.back()');
    expect(await state()).toEqual(['/a/', 1]);
    await settled('history.back()');
    expect(await state()).toEqual(['/a/', 0]);
    await moved('history.back()');
    expect(await run(`return location.pathname`)).toBe('/b/');
  });

  it('undoes a change made after Redo with one Back, also when the first change was made without a press', async () => {
    await fresh('/b/');
    await go('/a/');
    await run(`await tycho.session.load('a');
      window.undoHistory = tycho.history.create();
      window.undone = [];
      window.act = (name) => undoHistory.record({ label: name, undo: () => undone.push(name), redo: () => undone.pop() });`);
    const undone = (action: string) => run<string[]>(`${action}; await new Promise((r) => setTimeout(r, 200)); return undone;`);
    await undone(`act('one')`);
    expect(await undone('history.back()')).toEqual(['one']);
    await press();
    expect(await undone('undoHistory.redo()')).toEqual([]);
    await press();
    await undone(`act('two')`);
    expect(await undone('history.back()')).toEqual(['two']);
    expect(await undone('history.back()')).toEqual(['two', 'one']);
    await moved('history.back()');
    expect(await run(`return location.pathname`)).toBe('/b/');
  });

  it('redoes with one Forward, and leaves an unsaved page with one Back and no dialog, after the page was left and opened again with Forward', async () => {
    const { dialogs, off } = await unsavedPage();
    await run(`window.undoHistory = tycho.history.create();
      window.undone = [];
      window.act = (name) => undoHistory.record({ label: name, undo: () => undone.push(name), redo: () => undone.pop() });`);
    const undone = (action: string) => run<string[]>(`${action}; await new Promise((r) => setTimeout(r, 200)); return undone;`);
    await press();
    await undone(`act('one')`);
    await undone('history.back()');
    await moved('history.back()');
    await moved('history.forward()');
    expect(await undone('')).toEqual(['one']);
    expect(await undone('history.forward()')).toEqual([]);
    expect(await undone('history.back()')).toEqual(['one']);
    await press();
    await undone(`act('two')`);
    expect(await undone('history.back()')).toEqual(['one', 'two']);
    await press();
    await moved('history.back()');
    off();
    expect(await run(`return location.pathname`)).toBe('/b/');
    expect(dialogs).toEqual([]);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a');`);
  });

  it('stays on a page that is the first one of its tab when it is opened again with Back from a page opened after an undo', async () => {
    await fresh();
    await chrome.send('Page.resetNavigationHistory');
    await run(`await tycho.session.load('a');
      window.undone = 0;`);
    await press();
    await run(`tycho.history.create().record({ label: 'step', undo: () => window.undone++, redo: () => {} });`);
    await lands('history.back()');
    expect(await run('return undone')).toBe(1);
    await lands('history.back()');
    await press();
    await moved(`document.getElementById('next').click()`);
    await moved('history.back()');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await run('return [location.pathname, __persisted]')).toEqual(['/a/', true]);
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

  it.each(['/a/', '/based/'])(
    'tells the page %s the address of a link that is redone after it was left with Back and opened with Forward, so that a later change is kept over a reload',
    async (path) => {
      await fresh('/b/');
      await go(path);
      const listen = `await tycho.session.load('a');
      window.undoHistory = tycho.history.create();
      window.shown = '';
      window.reached = location.hash;
      window.keep = () => reached === location.hash && tycho.session.save('a', { tyo: shown, view: { address: location.hash } });
      window.set = (to, opens) => {
        const from = shown;
        shown = to;
        undoHistory.record({ label: 'set', opens, undo: () => (shown = from), redo: () => (shown = to) });
      };
      undoHistory.openLinks((address) => {
        set(address, true);
        reached = address;
      });
      addEventListener('popstate', () => {
        reached = null;
        setTimeout(() => (reached = location.hash));
      });`;
      await run(listen);
      const settled = (action: string) => run(`${action}; await new Promise((r) => setTimeout(r, 300));`);
      const state = () => run(`return [location.pathname + location.hash, shown, reached]`);
      await press();
      await settled(`location.hash = '#tyo=A'`);
      expect(await state()).toEqual([`${path}#tyo=A`, '#tyo=A', '#tyo=A']);
      await settled('history.back()');
      await moved('history.back()');
      expect(await run(`return location.pathname`)).toBe('/b/');
      await moved('history.forward()');
      expect(await run('return __persisted')).toBe(true);
      await press();
      await settled('undoHistory.redo()');
      expect(await state()).toEqual([`${path}#tyo=A`, '#tyo=A', '#tyo=A']);
      await settled('history.back()');
      expect(await state()).toEqual([path, '', '']);
      await settled('history.forward()');
      expect(await state()).toEqual([`${path}#tyo=A`, '#tyo=A', '#tyo=A']);
      await settled(`set('changed'); await keep()`);
      await moved('location.reload()');
      expect(await run(`return [location.hash, (await tycho.session.load('a'))?.tyo]`)).toEqual(['#tyo=A', 'changed']);
      await run(`tycho.session.markSaved('a')`);
    },
  );

  it('shows the leave dialog on a reload of an unsaved page after a Back that stays on it, since it is the first page of its tab', async () => {
    await fresh();
    await chrome.send('Page.resetNavigationHistory');
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await press();
    await lands('history.back()');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await run('return [location.pathname, await tycho.session.unsaved()]')).toEqual(['/a/', ['a']]);
    await reload();
    off();
    expect(dialogs).toEqual(['beforeunload']);
    await run(`tycho.session.markSaved('a')`);
  });

  it('shows the leave dialog on a reload after Back to an earlier fragment of the same page', async () => {
    const { dialogs, off } = await unsavedPage();
    await press();
    expect(await lands(`location.hash = 'two'`)).toBe('/a/#two');
    await reload();
    await press();
    expect(await lands('history.back()')).toBe('/a/#one');
    expect(dialogs).toHaveLength(1);
    await reload();
    off();
    expect(dialogs).toHaveLength(2);
    await run(`tycho.session.markSaved('a')`);
  });

  it.each([
    { from: 'the first fragment', act: '' },
    { from: 'an undo step', act: `tycho.history.create().record({ label: 'step', undo: () => {}, redo: () => {} });` },
  ])('leaves an unsaved page with one Back and no dialog after a reload at $from, once the steps recorded since are undone', async ({ act }) => {
    const { dialogs, off } = await unsavedPage();
    await press();
    await run(act);
    await reload();
    expect(dialogs).toHaveLength(1);
    await run(`window.undone = 0; tycho.history.create().record({ label: 'step', undo: () => window.undone++, redo: () => {} });`);
    await press();
    expect(await lands('history.back()')).toBe('/a/#one');
    expect(await run(`return window.undone`)).toBe(1);
    await moved('history.back()');
    off();
    expect(await run(`return location.pathname`)).toBe('/b/');
    expect(dialogs).toHaveLength(1);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a');`);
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

  it('skips the leave dialog when a pick is returned to the tool and when the catalog is opened in place of the page', async () => {
    await fresh();
    await run(`tycho.session.save('a', { tyo: 'first', view: null }); await tycho.session.save('a', { tyo: 'changed', view: null });`);
    const dialogs: string[] = [];
    const off = chrome.on('Page.javascriptDialogOpening', (params) => {
      dialogs.push(String(params.type));
      void chrome.send('Page.handleJavaScriptDialog', { accept: true });
    });
    const activate = async () => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', buttons: 0, clickCount: 1 });
    };
    await activate();
    await moved(`window.open = () => null; tycho.pickFromCatalog('departure', { catalog: '../a/', tool: 'b' })`);
    expect(await run(`return location.pathname + location.search`)).toBe('/a/?pick=departure&tool=b');
    await activate();
    await moved(`tycho.returnPick(${JSON.stringify(ORBIT)})`);
    off();
    expect(await run(`return location.pathname`)).toBe('/b/');
    expect(dialogs).toEqual([]);
    await run(`await tycho.session.load('a'); tycho.session.markSaved('a');`);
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

  it('sends nothing and stays on the page when the tab store cannot keep the objects', async () => {
    await fresh();
    const before = await run<string>(`return location.pathname`);
    expect(await run(`indexedDB.open = () => { throw new Error('refused'); }; return tycho.session.send('../b/', [${JSON.stringify(ORBIT)}])`)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await run<string>(`return location.pathname`)).toBe(before);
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

  it('loads the kept state of a tab when IndexedDB opens after more than 2 s', async () => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    await reloadLate('5000');
    expect(await kept()).toEqual({ tyo: '', view: 'kept' });
  });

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

  it.each([
    ['keeps the state of a page opened with a link of objects', true, false, 'linked'],
    ['keeps the state that could not be loaded when the link of the page cannot be read', false, false, 'kept'],
    ['keeps the state that could not be loaded when a page with a link of objects is loaded again', true, true, 'kept'],
  ])('%s, after a load without an answer', async (_, readable, again, view) => {
    await fresh();
    await run(`await tycho.session.save('a', { tyo: '', view: 'kept' })`);
    const link = readable ? await run<string>(`return tycho.encodeLink([${JSON.stringify(ORBIT)}])`) : '#tyo=unreadable';
    if (again) await moved(`location.href = '/b/${link}'`);
    await moved(`sessionStorage.setItem('late', '15000'); ${again ? 'location.reload()' : `location.href = '/b/${link}'`}`);
    expect(await kept()).toBeNull();
    await run(`${answered} await tycho.session.save('a', { tyo: 'example', view: 'linked' }); ${pointerdown}`);
    await moved(`sessionStorage.removeItem('late'); location.href = '/a/'`);
    expect(await kept()).toMatchObject({ view });
  });

  it('keeps the last of two states that wait for a database that does not open', async () => {
    await fresh();
    await reloadLate('never');
    await run(`const first = tycho.session.save('a', { tyo: '', view: 1 });
      await new Promise((r) => setTimeout(r, 550));
      void tycho.session.save('a', { tyo: '', view: 2 });
      await first;
      await new Promise((r) => setTimeout(r, 1000));`);
    await reloadLate(null);
    expect(await kept()).toEqual({ tyo: '', view: 2 });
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

  it('loads nothing in a frame when the page around it left a pending state', async () => {
    await fresh('/framed/');
    const inFrame = (code: string) => run(`const live = document.querySelector('iframe').contentWindow; ${code}`);
    await inFrame(`while (!live.tycho) await new Promise((r) => setTimeout(r, 20));
      sessionStorage.setItem('tycho:answered', '');
      sessionStorage.setItem('tycho:pending:a', JSON.stringify({ tyo: 'changed', view: 1, saved: 'first', seen: Date.now() }));`);
    expect(await inFrame(`return [await live.tycho.session.load('a'), await live.tycho.session.unsaved(), live.__beforeunload]`)).toEqual([null, [], 0]);
    await inFrame(
      `await live.tycho.session.save('a', { tyo: 'frame', view: 2 }); live.tycho.session.markSaved('a'); live.dispatchEvent(new PageTransitionEvent('pagehide'));`,
    );
    expect(await kept()).toEqual({ tyo: 'changed', view: 1 });
  });

  it('waits 2 s in each load of a tab in which IndexedDB never answers, and loads the state that was pending when the page was left', async () => {
    await fresh();
    await reloadLate('never');
    expect(await kept()).toBeNull();
    expect(await run('return __waits')).toEqual([2000]);
    await run(`await tycho.session.save('a', { tyo: '', view: 'left' })`);
    await moved('location.reload()');
    expect(await kept()).toEqual({ tyo: '', view: 'left' });
    expect(await run('return __waits')).toEqual([2000]);
  });

  it('tells at once whether the tab store can keep objects, after the first use of the tab store', async () => {
    await fresh();
    await run(`await tycho.session.unsaved()`);
    expect(await run(`return tycho.session.usable()`)).toBe(true);
    await fresh();
    expect(await run(`indexedDB.open = () => { throw new Error('refused'); }; await tycho.session.unsaved(); return tycho.session.usable()`)).toBe(false);
  });

  it('drops objects sent to another page when a page of the tab loads', async () => {
    await fresh();
    await moved(`tycho.session.send('../b/', [${JSON.stringify(ORBIT)}])`);
    await moved('history.back()');
    await run(`await tycho.session.load('a')`);
    await moved('history.forward()');
    expect(await run(`return tycho.session.received('b')`)).toBeNull();
  });
});
