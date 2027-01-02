import { describe, expect, it } from 'vitest';
import { type BrowserWindow, PageHistory } from '../src/runtime/history';

type SecondClick = 'keeps the state' | 'clears the state without an event' | 'clears the state';

async function turns(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await Promise.resolve();
}

const ORIGIN = 'https://page.example/';
const times = (count: number, step: string): string[] => Array<string>(count).fill(step);
const OTHER = { page: 'opened from a link' };

function browser(second: SecondClick = 'clears the state without an event') {
  const entries: unknown[] = [{ page: 'before' }, null];
  const addresses = ['', ''];
  let index = 1;
  let left = 0;
  let missed = 0;
  const listeners: [string, (ev: Event) => void][] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const send = (type: string) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), { state: entries[index], persisted: true });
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
    location: {
      get hash() {
        return addresses[index]!;
      },
      get href() {
        return ORIGIN + addresses[index];
      },
    },
    history: {
      get state() {
        return entries[index];
      },
      pushState(state, _, address = ORIGIN + addresses[index]) {
        const to = new URL(address, 'https://base.example/');
        if (to.origin !== new URL(ORIGIN).origin) throw new Error('another origin');
        push(state, to.hash);
      },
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
          if (to >= entries.length) return void (missed += 1);
          index = to;
          if (entries[to] === OTHER) return void (left += 1);
          arrive(from);
        });
      },
      scrollRestoration: 'auto',
    },
    addEventListener: (type, listener) => void listeners.push([type, listener]),
    removeEventListener: (type, listener) => {
      const at = listeners.findIndex(([on, l]) => on === type && l === listener);
      if (at >= 0) listeners.splice(at, 1);
    },
    setTimeout: (run, ms) => {
      if (ms < 500) void turns(ms === 0 ? 1 : 3).then(run);
      else timers.set(nextTimer, run);
      return nextTimer++;
    },
    clearTimeout: (handle) => void timers.delete(handle),
    dispatchEvent(ev) {
      for (const [on, listener] of [...listeners]) if (on === ev.type) listener(ev);
      return true;
    },
  };
  const settle = () => turns(20);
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
    send('click');
    if (address === from) {
      if (second === 'clears the state without an event') await turns(2);
      if (second !== 'keeps the state') entries[index] = null;
      if (second !== 'clears the state without an event') send('popstate');
    } else {
      push(null, address);
      arrive(from);
    }
    await settle();
  };
  const visit = async () => {
    entries.splice(index + 1, Infinity, OTHER);
    addresses.splice(index + 1, Infinity, '');
    send('pageshow');
    await settle();
  };
  return {
    win,
    entries,
    visit,
    back,
    forward,
    link,
    settle,
    index: () => index,
    left: () => left,
    missed: () => missed,
    reached: () => addresses.slice(1, index + 1),
    address: () => addresses[index]!,
  };
}

function linkPage(b: ReturnType<typeof browser>, backDepth?: number, scope?: string) {
  const h = new PageHistory({ backDepth }, b.win);
  const read: string[] = [];
  const waiting: (() => void)[] = [];
  let shown = b.address();
  let late = false;
  let drops = false;
  const put = (to: string, opens = false) => {
    const from = shown;
    shown = to;
    h.record({ scope: opens ? scope : undefined, label: opens ? 'link' : 'setting', opens, undo: () => (shown = from), redo: () => (shown = to) });
  };
  h.openLinks(async (address) => {
    read.push(address);
    const before = shown;
    if (late) await new Promise<void>((done) => waiting.push(done));
    if (address !== '#tyo=refused' && !(drops && shown !== before)) put(address, true);
  });
  return {
    h,
    read,
    now: () => [b.address(), shown],
    change: (to: string) => put(`${shown}${to}`),
    open: (to: string) => put(to, true),
    delay: (on = true) => (late = on),
    drop: () => (drops = true),
    waits: () => waiting.length > 0,
    arrive: async () => {
      waiting.shift()!();
      await b.settle();
    },
  };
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

  it('undoes and redoes the newest action of the page in a scope when an object was opened after the last action of the scope', () => {
    const h = new PageHistory();
    const page = counter(h);
    const sketch = counter(h, 'sketch');
    let opened = false;
    const now = () => [sketch.value.at, opened, page.value.at, h.can('undo', 'sketch'), h.can('redo', 'sketch')];
    sketch.set(1);
    opened = true;
    h.record({ label: 'open', opens: true, undo: () => (opened = false), redo: () => (opened = true) });
    page.set(5);
    const states = [
      [1, true, 5, true, false],
      [1, true, 0, true, true],
      [1, false, 0, true, true],
      [0, false, 0, false, true],
    ];
    expect(now()).toEqual(states[0]);
    for (const state of states.slice(1)) {
      h.undo('sketch');
      expect(now()).toEqual(state);
    }
    for (const state of states.slice(0, -1).reverse()) {
      h.redo('sketch');
      expect(now()).toEqual(state);
    }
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

  it.each([undefined, 'sketch'])('passes over the actions whose object is gone, in the scope %s', async (scope) => {
    const b = browser();
    const h = new PageHistory({}, b.win);
    const page = counter(h, 'sketch', 'page');
    let gone = false;
    let steps = 0;
    const step = () => void (steps += 1);
    page.set(1);
    for (let k = 0; k < 2; k++) h.record({ scope: 'sketch', label: 'Sketch', undo: step, redo: step, gone: () => gone });
    gone = true;
    expect([h.undo(scope), page.value.at, h.can('undo', scope), h.can('redo', scope)]).toEqual([true, 0, false, true]);
    await b.settle();
    expect([h.redo(scope), page.value.at, h.can('undo', scope), h.can('redo', scope)]).toEqual([true, 1, true, false]);
    await b.settle();
    expect([steps, b.left()]).toEqual([0, 0]);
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

  describe('with the links of the page opened by the history', () => {
    const A = '#tyo=a';
    const B = '#tyo=b';
    const C = '#tyo=c';
    const at = (address: string, change = '') => [address, `${address}${change}`];

    it('undoes and redoes the opening of each link with one press, without reading a link again', async () => {
      const b = browser();
      const page = linkPage(b);
      await b.link(A);
      page.change('+1');
      await b.link(B);
      for (const [press, expected] of [
        [b.back, at(A, '+1')],
        [b.back, at(A)],
        [b.back, at('')],
        [b.forward, at(A)],
        [b.forward, at(A, '+1')],
        [b.forward, at(B)],
      ] as const) {
        await press();
        expect(page.now()).toEqual(expected);
      }
      expect(page.read).toEqual([A, B]);
    });

    it('displays the object of each address after two links are opened right after each other', async () => {
      const b = browser();
      const page = linkPage(b);
      await b.link(A);
      page.delay();
      await b.link(B);
      await b.link(C);
      await page.arrive();
      await page.arrive();
      expect(page.now()).toEqual(at(C));
      for (const [press, expected] of [
        [b.back, at(B)],
        [b.back, at(A)],
        [b.back, at('')],
        [b.forward, at(A)],
        [b.forward, at(B)],
        [b.forward, at(C)],
      ] as const) {
        await press();
        expect(page.now()).toEqual(expected);
      }
    });

    it('returns to the object before a link when Back or an undo is pressed before the link has opened, and brings the link with Forward', async () => {
      for (const press of ['back', 'undo'] as const) {
        const b = browser();
        const page = linkPage(b);
        await b.link(A);
        page.delay();
        await b.link(B);
        if (press === 'undo') page.h.undo();
        await (press === 'undo' ? b.settle() : b.back());
        await page.arrive();
        expect([page.now(), page.h.can('redo')]).toEqual([at(A), true]);
        await b.forward();
        expect([page.now(), page.read]).toEqual([at(B), [A, B]]);
        await b.back();
        await b.back();
        expect(page.now()).toEqual(at(''));
      }
    });

    it('keeps a change that is made after Back, before the link has opened', async () => {
      const b = browser();
      const page = linkPage(b);
      await b.link(A);
      page.delay();
      await b.link(B);
      await b.back();
      page.change('+1');
      await page.arrive();
      expect(page.now()).toEqual(at(A, '+1'));
      page.h.undo();
      await b.settle();
      expect(page.now()).toEqual(at(A));
      page.h.redo();
      await b.settle();
      expect(page.now()).toEqual(at(A, '+1'));
    });

    it('goes back from a refused link without an undo, and offers nothing to undo for it', async () => {
      const b = browser();
      const page = linkPage(b);
      await b.link('#tyo=refused');
      expect([page.now(), page.h.can('undo')]).toEqual([['#tyo=refused', ''], false]);
      await b.back();
      expect([page.now(), page.h.can('redo')]).toEqual([at(''), false]);
      await b.link(A);
      page.change('+1');
      await b.link('#tyo=refused');
      page.h.undo();
      await b.settle();
      expect(page.now()).toEqual(at(A));
      page.h.redo();
      await b.settle();
      expect(page.now()[1]).toBe(`${A}+1`);
    });

    const reloaded = async (links: string[], load: (b: ReturnType<typeof browser>) => Promise<void> = async () => {}, backDepth?: number) => {
      const b = browser();
      const before = linkPage(b);
      for (const link of links) {
        await b.link(link);
        if (link === A) before.change('+0');
      }
      await load(b);
      before.h.dispose();
      return { b, page: linkPage(b, backDepth) };
    };

    it('opens each link again that is reached after a reload, and keeps the change made after the reload', async () => {
      const { b, page } = await reloaded([B, C]);
      page.change('+1');
      for (const [press, expected] of [
        [b.back, at(C)],
        [b.back, at(B)],
        [b.forward, at(C)],
        [b.forward, at(C, '+1')],
        [b.back, at(C)],
        [b.back, at(B)],
      ] as const) {
        await press();
        expect(page.now()).toEqual(expected);
      }
      expect(page.read).toEqual([B]);
    });

    it('keeps the object at its address after a reload, Back, Undo, and Redo', async () => {
      const { b, page } = await reloaded(['#tyo=0', B, C]);
      await b.back();
      expect(page.now()).toEqual(at(B));
      page.h.undo();
      await b.settle();
      expect(page.now()).toEqual(at(B));
      page.h.redo();
      await b.settle();
      expect(page.now()).toEqual(at(C));
      await b.back();
      await b.back();
      expect(page.now()).toEqual(at('#tyo=0'));
    });

    it('passes the changes of an earlier load with Back and Forward, and leaves the page before its first link', async () => {
      const { b, page } = await reloaded([A, B]);
      await b.back();
      expect(page.now()).toEqual(at(A));
      await b.forward();
      expect(page.now()).toEqual(at(B));
      const next = await reloaded([A, B], async (tab) => {
        tab.win.history.go(-2);
        await tab.settle();
      });
      expect(next.b.index()).toBe(2);
      await next.b.forward();
      expect(next.page.now()).toEqual(at(B));
      await next.b.back();
      expect(next.page.now()).toEqual(at(A));
      await next.b.back();
      expect(next.b.left()).toBe(1);
    });

    it.each(['back', 'undo'] as const)(
      'keeps the opening of a link when a second object is opened before the promise of the link is settled, with %s',
      async (press) => {
        const b = browser();
        const page = linkPage(b);
        const steps = { back: b.back, undo: () => page.h.undo(), forward: b.forward, redo: () => page.h.redo() };
        let settled = () => {};
        page.h.openLinks((address) => {
          page.open(address);
          return new Promise<void>((done) => (settled = done));
        });
        await b.link(A);
        page.open('file');
        settled();
        await b.settle();
        const states = [['', ''], at(A), [A, 'file']];
        expect(page.now()).toEqual(states[2]);
        for (const state of [states[1], states[0]]) {
          await steps[press]();
          await b.settle();
          expect(page.now()).toEqual(state);
        }
        expect(page.h.can('undo')).toBe(false);
        for (const state of states.slice(1)) {
          await steps[press === 'back' ? 'forward' : 'redo']();
          await b.settle();
          expect(page.now()).toEqual(state);
        }
      },
    );

    it('displays the object of a slow link after Forward only, when the link was left by Back and another object was opened before it arrived', async () => {
      const b = browser();
      const page = linkPage(b);
      page.delay();
      await b.link(A);
      await b.back();
      page.open('file');
      await b.settle();
      await page.arrive();
      expect([page.now(), page.h.can('undo'), page.h.can('redo')]).toEqual([['', ''], false, true]);
      await b.forward();
      expect(page.now()).toEqual(at(A));
    });

    it('undoes and redoes one action with each press when more actions were made than get an entry, each at the address of its link', async () => {
      for (const [undo, redo] of [
        ['back', 'forward'],
        ['undo', 'redo'],
        ['undo', 'forward'],
        ['back', 'redo'],
      ] as const) {
        const b = browser();
        const page = linkPage(b, 3);
        const press = { back: b.back, forward: b.forward, undo: () => page.h.undo(), redo: () => page.h.redo() };
        const states = [page.now()];
        const keep = () => states.push(page.now());
        for (let k = 0; k < 5; k++) {
          page.change('+1');
          keep();
        }
        for (const link of [A, B]) {
          await b.link(link);
          keep();
          for (let k = 0; k < 5; k++) {
            page.change('+1');
            keep();
          }
        }
        const undone = [];
        for (let k = 0; k < 17 - (undo === 'back' ? 2 : 0); k++) {
          await press[undo]();
          await b.settle();
          undone.push(page.now());
        }
        expect(undone, undo).toEqual(states.slice(0, -1).reverse().slice(0, undone.length));
        const redone = [];
        const again = states.slice(-undone.length, redo === 'forward' ? -5 : undefined);
        for (let k = 0; k < again.length; k++) {
          await press[redo]();
          await b.settle();
          redone.push(page.now());
        }
        expect(redone, `${undo}, ${redo}`).toEqual(again);
      }
    });

    it.each([undefined, 'sketch'])('undoes a link and a later change of the page before an earlier sketch, with the link in the scope %s', async (scope) => {
      const b = browser();
      const page = linkPage(b, undefined, scope);
      const sketch = counter(page.h, 'sketch');
      const setting = counter(page.h);
      const now = () => [sketch.value.at, setting.value.at, ...page.now()];
      sketch.set(1);
      await b.link(A);
      setting.set(1);
      const states = [
        [1, 1, A, A],
        [1, 0, A, A],
        [1, 0, '', ''],
        [0, 0, '', ''],
      ];
      for (const state of states.slice(1)) {
        page.h.undo('sketch');
        await b.settle();
        expect(now()).toEqual(state);
      }
      for (const state of states.slice(0, -1).reverse()) {
        page.h.redo('sketch');
        await b.settle();
        expect(now()).toEqual(state);
      }
    });

    it('opens the next link after a link whose opening failed', async () => {
      const b = browser();
      const h = new PageHistory({}, b.win);
      const read: string[] = [];
      h.openLinks(async (address) => {
        await b.settle();
        read.push(address);
        if (address === A) throw new Error('failed');
      });
      const first = b.link(A);
      await Promise.all([first, b.link(B)]);
      await b.settle();
      await b.settle();
      expect(read).toEqual([A, B]);
    });

    const seconds: SecondClick[] = ['keeps the state', 'clears the state without an event', 'clears the state'];

    const follow = async (second: SecondClick, backDepth: number, steps: string[], name: string) => {
      const b = browser(second);
      let page = linkPage(b, backDepth);
      page.delay();
      let reloaded = false;
      const arrived = async () => {
        while (page.waits()) await page.arrive();
      };
      const presses: Record<string, () => unknown> = {
        change: () => page.change('+1'),
        back: b.back,
        forward: b.forward,
        undo: () => page.h.undo(),
        redo: () => page.h.redo(),
        'two back': () => b.win.history.go(-2),
        'two forward': () => b.win.history.go(2),
        arrive: () => page.waits() && page.arrive(),
        visit: b.visit,
        'undo and two redo': async () => {
          page.h.undo();
          await Promise.resolve();
          page.h.redo();
          page.h.redo();
        },
        reload: async () => {
          reloaded = true;
          await arrived();
          page.h.dispose();
          page = linkPage(b, backDepth);
          page.delay();
        },
        gesture: () => page.h.gesture(),
        release: () => page.h.gesture().end(),
        sketch: () => page.h.record({ scope: 'sketch', label: 'Sketch', undo: () => undefined, redo: () => undefined }),
        'undo sketch': () => page.h.undo('sketch'),
        'redo sketch': () => page.h.redo('sketch'),
      };
      let checks = 0;
      for (const [k, step] of steps.entries()) {
        if (b.index() <= { back: 1, 'two back': 2 }[step]!) continue;
        const missed = b.missed();
        await (presses[step] ?? (() => b.link(step)))();
        await b.settle();
        if (k === steps.length - 1) await arrived();
        const inPage = ['undo', 'redo', 'arrive', 'undo and two redo', 'undo sketch', 'redo sketch'].includes(step);
        const moves = `${name}, ${backDepth} entries, the page is left or an entry is missing: ${steps.slice(0, k + 1).join(', ')}`;
        expect(inPage && (b.left() > 0 || b.missed() > missed), moves).toBe(false);
        if (b.left() > 0) break;
        if (page.waits()) continue;
        page.h.gesture().end();
        await b.settle();
        const [address, shown] = page.now();
        const passed = reloaded || b.reached().some((at) => at !== '' && shown!.startsWith(at));
        const right = [A, B, C, '#tyo=0'].includes(address!) ? shown!.startsWith(address!) : !shown!.includes('#') || (address !== '' && passed);
        expect(right, `${name}, ${backDepth} entries, ${address} displays ${shown}: ${steps.slice(0, k + 1).join(', ')}`).toBe(true);
        checks += 1;
      }
      return checks;
    };

    it.each<[string, number, string[]]>([
      [
        'a link that was left is reached again under a later change',
        3,
        [C, A, 'change', C, 'undo', 'arrive', 'undo', 'back', 'arrive', 'forward', 'two forward', 'arrive'],
      ],
      ['a link opens after the later link that is displayed', 30, [A, B, C, 'arrive', 'two back', 'back', 'arrive', 'redo', 'two forward', 'back', 'forward']],
      ['a link opens during a gesture that follows a change', 3, [A, 'change', 'gesture', 'change', 'arrive', 'undo']],
      ['a link opens two Backs after a change that was undone', 2, [B, 'change', 'two back', 'arrive', 'redo', 'redo']],
      [
        'a link is redone after the next link was dropped',
        2,
        [C, '#tyo=refused', 'change', A, 'arrive', 'arrive', B, 'undo', 'two back', 'arrive', 'arrive', 'redo'],
      ],
      ['a link opens while a later link is left', 1, ['#tyo=refused', C, B, 'change', 'arrive', 'change', C, 'back', 'arrive', 'arrive', 'back', 'forward']],
      [
        'two entries of links are passed at once by Forward',
        2,
        ['change', '#tyo=refused', B, A, C, A, 'back', 'two back', 'change', 'two forward', 'back', 'redo', 'change', B, 'two back'],
      ],
      ['two entries of the same link are passed at once by Forward', 1, [B, A, C, B, C, 'two back', 'change', 'two forward']],
      [
        'a link is opened again at an address that is not a link',
        3,
        [A, C, '#other', 'back', 'two back', 'arrive', 'arrive', 'redo', 'two forward', C, 'two back', '#tyo=refused', 'undo'],
      ],
      [
        'a link is opened again after the next link was displayed',
        1,
        ['change', A, 'change', B, 'two back', 'back', 'arrive', 'arrive', 'forward', 'two forward', 'arrive', 'back', 'arrive', 'back', 'forward', 'forward'],
      ],
      ['a link is redone after a change before it was undone', 3, [B, A, 'change', 'arrive', 'undo', 'arrive', 'redo']],
      [
        'a link opens under the next link, which was undone',
        2,
        ['change', C, A, 'undo', 'two back', 'arrive', 'redo', 'redo', 'arrive', 'arrive', 'redo', 'back'],
      ],
      ['a link that was dropped opens', 1, [B, 'back', C, 'change', 'back', 'undo', 'arrive', 'redo']],
      ['a link opens after its Redo on a page that was left', 30, ['change', B, 'back', 'back', 'visit', 'redo', 'arrive', 'redo', 'back']],
      ['a link that was left is redone on a page that was left', 30, [C, 'arrive', B, 'back', 'back', 'arrive', 'redo', 'visit', 'redo', 'arrive']],
      ['Redo is pressed twice during an Undo on a page that was left', 30, [A, 'arrive', B, 'arrive', 'back', 'visit', 'undo and two redo']],
      ['a link of an earlier load is redone on a page that was left', 30, [A, B, 'reload', C, 'arrive', 'two back', 'arrive', 'visit', 'redo', 'arrive']],
      [
        'a link is redone after a refused link and an Undo of a sketch on a page that was left',
        30,
        ['sketch', '#tyo=refused', 'arrive', A, 'arrive', 'back', 'arrive', 'undo sketch', 'visit', 'redo', 'redo'],
      ],
      [
        'more changes than entries and a link are redone at a link of an earlier load on a page that was left',
        30,
        [A, C, 'reload', ...times(30, 'change'), B, 'arrive', ...times(31, 'undo'), 'back', 'arrive', 'visit', ...times(32, 'redo'), 'change', 'undo', 'back'],
      ],
      [
        'a link is redone together with a change that was folded into the link before it',
        1,
        [A, 'change', C, 'arrive', 'back', 'back', 'redo', 'redo', 'back'],
      ],
      ['a link of an earlier load is redone', 30, [A, 'undo', 'reload', 'forward', 'back', 'redo', 'arrive']],
      [
        'a link of an earlier load that was left is reached over its changes',
        30,
        [A, B, 'change', C, 'reload', 'back', 'back', 'forward', 'forward', 'change', 'arrive', 'arrive', 'back', 'two back'],
      ],
    ])('displays the object of the address when %s', async (name, backDepth, steps) => {
      for (const second of seconds) expect(await follow(second, backDepth, steps, name)).toBeGreaterThan(0);
    });

    it('redoes and undoes the same states at the same addresses after another page was opened from the page and left with Back', async () => {
      const states = async (visits: boolean) => {
        const b = browser();
        const page = linkPage(b, 2);
        for (const link of [A, B, '#other']) await b.link(link);
        page.change('+1');
        for (let k = 0; k < 4; k++) await b.back();
        if (visits) await b.visit();
        const passed = [page.now()];
        for (const change of ['redo', 'redo', 'redo', 'undo', 'undo', 'redo', 'redo'] as const) {
          page.h[change]();
          await b.settle();
          passed.push(page.now());
        }
        return [passed, b.left()];
      };
      const [passed, left] = await states(false);
      expect((passed as unknown[]).slice(0, 4)).toEqual([['', ''], at(A), at(B), ['#other', `${B}+1`]]);
      expect(await states(true)).toEqual([passed, left]);
    });

    it.each(seconds)('displays the object of the address after 1000 random sequences in a browser that on a second click %s', async (second) => {
      const links = [A, B, C, A, B, C, '#tyo=refused', '#other'];
      const others = [
        'change',
        'change',
        'back',
        'back',
        'forward',
        'undo',
        'redo',
        'two back',
        'two forward',
        'arrive',
        'arrive',
        'reload',
        'gesture',
        'release',
        'visit',
        'undo and two redo',
        'sketch',
        'undo sketch',
        'redo sketch',
      ];
      let checks = 0;
      for (let seed = 1; seed <= 1000; seed++) {
        let state = seed * 7919;
        const pick = <T>(list: T[]) => list[Math.floor(((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32) * list.length)]!;
        const backDepth = pick([1, 2, 3, 30]);
        const steps = Array.from({ length: 40 }, () => pick(pick([links, others, others, others, others])));
        checks += await follow(second, backDepth, steps, `${seed}`);
      }
      expect(checks).toBeGreaterThan(9000);
    });
  });
});
