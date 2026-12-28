import { describe, expect, it } from 'vitest';
import { type BrowserWindow, PageHistory } from '../src/runtime/history';

function browser() {
  const entries: unknown[] = [{ page: 'before' }, null];
  const addresses = ['', ''];
  let index = 1;
  let left = 0;
  const listeners: [string, (ev: Event) => void][] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const send = (type: string) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), { state: entries[index] });
    let stopped = false;
    ev.stopImmediatePropagation = () => void (stopped = true);
    for (const [on, listener] of listeners) if (on === type && !stopped) listener(ev);
  };
  const arrive = (from: string) => {
    send('popstate');
    if (addresses[index] !== from) send('hashchange');
  };
  const push = (state: unknown, address: string) => {
    entries.splice(index + 1, Infinity, state);
    addresses.splice(index + 1, Infinity, address);
    index += 1;
  };
  const win: BrowserWindow = {
    history: {
      get state() {
        return entries[index];
      },
      pushState: (state) => push(state, addresses[index]!),
      replaceState(state) {
        entries[index] = state;
      },
      go(delta) {
        queueMicrotask(() => {
          const to = index + delta;
          const from = addresses[index]!;
          if (to < 1) {
            left += 1;
            index = 0;
            return;
          }
          if (to >= entries.length) return;
          index = to;
          arrive(from);
        });
      },
      scrollRestoration: 'auto',
    },
    addEventListener: (type, listener) => void listeners.push([type, listener]),
    removeEventListener: () => {},
    setTimeout: (run) => (timers.set(nextTimer, run), nextTimer++),
    clearTimeout: (handle) => void timers.delete(handle),
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const back = async () => {
    win.history.go(-1);
    await settle();
  };
  const forward = async () => {
    win.history.go(1);
    await settle();
  };
  const link = async (address: string) => {
    const from = addresses[index]!;
    if (address === from) entries[index] = null;
    else {
      push(null, address);
      arrive(from);
    }
    await settle();
  };
  return { win, entries, back, forward, link, settle, index: () => index, left: () => left, address: () => addresses[index]! };
}

function counter(h: PageHistory, scope?: string, label = 'k') {
  const value = { at: 0 };
  const set = (to: number) => {
    const from = value.at;
    value.at = to;
    h.record({ scope, label, undo: () => (value.at = from), redo: () => (value.at = to) });
  };
  return { value, set };
}

describe('the undo history of a page', () => {
  it('undoes the newest action of a scope and skips the newer actions of the page', () => {
    const h = new PageHistory();
    const page = counter(h, undefined, 'mu');
    const sketch = counter(h, 'sketch', 'sketch');
    sketch.set(1);
    page.set(5);
    expect(h.undo('sketch')).toBe(true);
    expect([sketch.value.at, page.value.at]).toEqual([0, 5]);
    expect(h.can('undo', 'sketch')).toBe(false);
    expect(h.undo()).toBe(true);
    expect(page.value.at).toBe(0);
    expect(h.redo('sketch')).toBe(true);
    expect([sketch.value.at, page.value.at]).toEqual([1, 0]);
  });

  it('folds every action of a gesture into one, with the undo of the first and the redo of the last', () => {
    const h = new PageHistory();
    const mu = counter(h, undefined, 'mu');
    const g = h.gesture(undefined, 'mu');
    for (const v of [1, 2, 3]) mu.set(v);
    g.end();
    expect(h.can('undo')).toBe(true);
    h.undo();
    expect(mu.value.at).toBe(0);
    expect(h.can('undo')).toBe(false);
    h.redo();
    expect(mu.value.at).toBe(3);
  });

  it('keeps each action of a gesture with another label, and undoes them in reverse', () => {
    const h = new PageHistory();
    const order: string[] = [];
    const g = h.gesture();
    h.record({ label: 'a', undo: () => order.push('undo a'), redo: () => order.push('redo a') });
    h.record({ label: 'b', undo: () => order.push('undo b'), redo: () => order.push('redo b') });
    g.end({ undo: () => order.push('undo end'), redo: () => order.push('redo end') });
    h.undo();
    h.redo();
    expect(order).toEqual(['undo end', 'undo b', 'undo a', 'redo a', 'redo b', 'redo end']);
    expect(h.can('undo')).toBe(true);
    h.undo();
    expect(h.can('undo')).toBe(false);
  });

  it('records the entry given to the end of a gesture without other actions', () => {
    const h = new PageHistory();
    let at = 0;
    const g = h.gesture('sketch', 'drag');
    g.end({ undo: () => (at = 0), redo: () => (at = 1) });
    expect(h.can('undo', 'sketch')).toBe(true);
    g.end({ undo: () => (at = 5), redo: () => (at = 6) });
    h.undo('sketch');
    expect(at).toBe(0);
    expect(h.can('undo')).toBe(false);
  });

  it('drops every redo at a new action, of any scope', () => {
    const h = new PageHistory();
    const page = counter(h);
    const sketch = counter(h, 'sketch');
    page.set(1);
    sketch.set(1);
    h.undo('sketch');
    h.undo();
    expect([h.can('redo'), h.can('redo', 'sketch')]).toEqual([true, true]);
    page.set(2);
    expect([h.can('redo'), h.can('redo', 'sketch')]).toEqual([false, false]);
  });

  it('keeps the newest 100 actions', () => {
    const h = new PageHistory();
    const page = counter(h);
    for (let v = 1; v <= 120; v++) page.set(v);
    let undone = 0;
    while (h.undo()) undone++;
    expect(undone).toBe(100);
    expect(page.value.at).toBe(20);
  });

  it('sends change after each record, undo, and redo', () => {
    const h = new PageHistory();
    let changes = 0;
    h.addEventListener('change', () => changes++);
    counter(h).set(1);
    h.undo();
    h.redo();
    expect(changes).toBe(3);
  });

  it('gives the newest 30 actions an entry in the history of the browser, undoes them with Back, and then leaves the page', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    for (let v = 1; v <= 40; v++) page.set(v);
    expect(b.index()).toBe(31);
    for (let k = 0; k < 30; k++) await b.back();
    expect(page.value.at).toBe(10);
    expect(b.left()).toBe(0);
    await b.back();
    expect(b.left()).toBe(1);
    expect(page.value.at).toBe(10);
  });

  it('redoes with Forward and moves the browser with the keys and the buttons', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    page.set(1);
    page.set(2);
    await b.back();
    expect(page.value.at).toBe(1);
    await b.forward();
    expect(page.value.at).toBe(2);
    h.undo();
    h.undo();
    await b.settle();
    expect([page.value.at, b.index()]).toEqual([0, 1]);
    h.redo();
    await b.settle();
    expect([page.value.at, b.index()]).toEqual([1, 2]);
    await b.forward();
    expect(page.value.at).toBe(2);
  });

  it('keeps a redo that follows an undo before the browser has moved for the undo', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    page.set(1);
    page.set(2);
    let changes = 0;
    h.addEventListener('change', () => (changes += 1));
    h.undo();
    await Promise.resolve();
    h.redo();
    await b.settle();
    expect(page.value.at).toBe(2);
    expect(changes).toBe(2);
    expect(b.win.history.state).toEqual({ tychoUndo: 2 });
    h.undo();
    h.redo();
    h.undo();
    await b.settle();
    expect(page.value.at).toBe(1);
    expect(b.win.history.state).toEqual({ tychoUndo: 1 });
  });

  it('gives an action recorded while the browser moves for an undo its own entry', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    page.set(1);
    page.set(2);
    let changes = 0;
    h.addEventListener('change', () => (changes += 1));
    h.undo();
    await Promise.resolve();
    page.set(5);
    await b.settle();
    expect([page.value.at, changes]).toEqual([5, 2]);
    expect(b.win.history.state).toEqual({ tychoUndo: 2 });
    expect(h.can('redo')).toBe(false);
    await b.back();
    expect(page.value.at).toBe(1);
    await b.back();
    expect(page.value.at).toBe(0);
  });

  it('returns the browser to the entry of the page state when Forward reaches entries without an action to redo', async () => {
    const b = browser();
    const first = new PageHistory({}, b.win);
    const page = counter(first);
    page.set(1);
    page.set(2);
    page.set(3);
    b.win.history.go(-3);
    await b.settle();
    first.dispose();
    const h = new PageHistory({}, b.win);
    const again = counter(h);
    b.win.history.go(2);
    await b.settle();
    expect(b.index()).toBe(1);
    again.set(7);
    await b.back();
    expect(again.value.at).toBe(0);
    expect(b.left()).toBe(0);
  });

  it('skips the entries of the browser left by an earlier load of the page with Back, since it has nothing to undo', async () => {
    const b = browser();
    const first = new PageHistory({}, b.win);
    const page = counter(first);
    page.set(1);
    page.set(2);
    first.dispose();
    new PageHistory({}, b.win);
    await b.back();
    await b.settle();
    expect(b.left()).toBe(1);
  });

  it('gives the actions of a page loaded on an entry past the newest 30 their own entries, and undoes them on these entries', async () => {
    const b = browser();
    b.win.history.replaceState({ tychoUndo: 0 }, '');
    for (let n = 1; n <= 31; n++) b.win.history.pushState({ tychoUndo: n }, '');
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    page.set(1);
    await b.settle();
    expect(b.index()).toBe(33);
    h.undo();
    await b.settle();
    expect([page.value.at, b.index()]).toEqual([0, 32]);
  });

  it('undoes the opening of a link in the page with the first Back, redoes it with Forward, and leaves the page with the next Back', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    await b.link('#tyo=a');
    page.set(1);
    await b.back();
    expect([page.value.at, b.address(), b.left()]).toEqual([0, '', 0]);
    await b.forward();
    expect([page.value.at, b.address()]).toEqual([1, '#tyo=a']);
    await b.back();
    await b.back();
    expect([page.value.at, b.left()]).toEqual([0, 1]);
  });

  it('undoes one action with each Back when links are opened between the actions, also when a link is opened twice or past the newest 30 actions', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    for (let v = 1; v <= 30; v++) page.set(v);
    await b.link('#tyo=a');
    page.set(31);
    await b.back();
    expect(page.value.at).toBe(30);
    await b.back();
    expect(page.value.at).toBe(29);
    await b.link('#tyo=b');
    page.set(40);
    await b.link('#tyo=b');
    page.set(41);
    for (const v of [40, 29, 28]) {
      await b.back();
      expect(page.value.at).toBe(v);
    }
  });

  it('goes back to the address before a link that is refused, without an undo, and keeps the undo and the redo of the actions before it', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    const opened: string[] = [];
    b.win.addEventListener('hashchange', () => opened.push(b.address()));
    page.set(1);
    page.set(2);
    await b.link('#tyo=refused');
    await b.back();
    expect([page.value.at, b.address(), opened]).toEqual([2, '', ['#tyo=refused', '']]);
    h.undo();
    await b.settle();
    await b.link('#tyo=refused');
    h.redo();
    await b.settle();
    expect(page.value.at).toBe(2);
    page.set(3);
    for (const v of [2, 1, 0]) {
      await b.back();
      expect(page.value.at).toBe(v);
    }
    expect(b.left()).toBe(0);
  });

  it('does not let a page open the link of its address again when an action is undone or redone, by Back, Forward, or a key', async () => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h);
    b.win.addEventListener('hashchange', () => page.set({ '#tyo=a': 10, '#tyo=b': 20 }[b.address()] ?? 0));
    await b.link('#tyo=a');
    page.set(11);
    await b.link('#tyo=b');
    expect(page.value.at).toBe(20);
    await b.back();
    expect([page.value.at, b.address()]).toEqual([11, '#tyo=a']);
    await b.forward();
    expect([page.value.at, b.address()]).toEqual([20, '#tyo=b']);
    h.undo();
    await b.settle();
    expect([page.value.at, b.address()]).toEqual([11, '#tyo=a']);
    h.redo();
    await b.settle();
    expect([page.value.at, b.address(), h.can('redo')]).toEqual([20, '#tyo=b', false]);
    for (const v of [11, 10, 0]) {
      await b.back();
      expect(page.value.at).toBe(v);
    }
  });
});
