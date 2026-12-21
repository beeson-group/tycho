import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import type { GitEntry } from './git-pane.ts';
import { addStateItem } from './state.ts';

const CSS = `
.beeson-edit-titlebar .lead button.beeson-session-back { display: inline-flex; align-items: center; gap: 2px; height: 22px; padding: 0 8px 0 2px; border: 0; border-radius: 5px; background: transparent; color: inherit; font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-titlebar .lead button.beeson-session-back:hover { background: var(--ed-hover); }
.beeson-edit-titlebar .lead button.beeson-session-back:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-titlebar .lead button.beeson-session-back svg { flex: none; color: var(--ed-muted); }
.beeson-edit-titlebar .lead button.beeson-session-back .logo { display: block; width: 18px; height: 18px; border-radius: 50%; }
.beeson-edit-titlebar .lead button.beeson-session-back:has(.logo) { padding: 0 4px; }
.beeson-edit-titlebar.narrow .lead button.beeson-session-back { padding: 0 2px; }
.beeson-edit-titlebar.narrow .lead button.beeson-session-back .name { display: none; }
.beeson-edit-titlebar .lead button.beeson-session-back .home { display: none; color: var(--ed-text); }
.beeson-edit-titlebar .lead button.beeson-session-back:is(:hover, :focus-visible):has(.logo) .logo { display: none; }
.beeson-edit-titlebar .lead button.beeson-session-back:is(:hover, :focus-visible):has(.logo) .home { display: block; }
.beeson-edit-nav .beeson-session-switch { flex: none; display: flex; margin: 8px 8px 2px; padding: 2px; border-radius: 7px; background: var(--ed-pressed); }
.beeson-edit-nav .beeson-session-switch[hidden] { display: none; }
.beeson-edit-nav .beeson-session-switch button { flex: 1; min-width: 0; padding: 3px 0; border: 0; border-radius: 5px; background: transparent; color: var(--ed-text); font: 500 12px/1.3 var(--ed-font); cursor: default; }
.beeson-edit-nav .beeson-session-switch button[aria-pressed="true"] { background: var(--ed-segment); box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.2); }
.beeson-edit-nav .beeson-session-switch button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
.beeson-edit-nav.beeson-session-files > :not(.beeson-session-switch) { visibility: hidden; }
.beeson-session-file :is(.beeson-edit-top, .beeson-edit-bottom) { opacity: 0.4; }
`;

type Rect = { x: number; y: number; width: number; height: number };

const RENEW_WAIT = 15_000;
const SCRIPT = (document.currentScript as HTMLScriptElement | null)?.src ?? '';

type Item = { id: string; label: string; order: number; group?: string; submenu?: string };

const ITEMS: Item[] = [
  { id: 'slides', label: 'Import Slide From…', order: 37 },
  { id: 'files', label: 'Files', order: 37.1 },
  { id: 'theme', label: 'Update Theme…', order: 37.4 },
  { id: 'exports', label: 'On the Server…', order: 45, group: 'server', submenu: 'Export To' },
];

type State = { title: string; shown: Set<string>; files: boolean; sheet: boolean };

const pointOf = (v: unknown): { x: number; y: number } | null => {
  const p = v as { x?: unknown; y?: unknown } | null;
  return p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
};

const strings = (value: unknown): Set<string> => new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

export function install(client: Client): void {
  if (!client.managed || window.parent === window) return;
  style('embed', CSS);
  const state: State = { title: '', shown: new Set(), files: false, sheet: false };
  const post = (message: object) => window.parent.postMessage(message, '*');
  const back = make('button', 'beeson-session-back');
  back.type = 'button';
  back.title = 'Back to the talks';
  back.setAttribute('aria-label', 'Back to the talks');
  back.hidden = true;
  const logo = make('img', 'logo');
  logo.alt = '';
  logo.addEventListener('error', () => logo.replaceWith(client.shell.icon('chevron-left', 16), make('span', 'name', 'Talks')), { once: true });
  logo.src = SCRIPT ? new URL('../brand/logo.png', SCRIPT).href : new URL('brand/logo.png', document.baseURI).href;
  const home = client.shell.icon('home', 18);
  home.classList.add('home');
  back.append(logo, home);
  back.addEventListener('click', () => post({ type: 'slides:back' }));
  client.shell.lead.prepend(back);
  const nav = client.app.nav;
  const switcher = make('div', 'beeson-session-switch');
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', 'Show');
  switcher.hidden = true;
  const slidesButton = make('button', '', 'Slides');
  const filesButton = make('button', '', 'Files');
  switcher.append(slidesButton, filesButton);
  nav.pane.prepend(switcher);
  let told = '';
  let framed = 0;
  const soon = () => (framed ||= requestAnimationFrame(tell));
  const layers = new MutationObserver(soon);
  const tell = () => {
    framed = 0;
    const box = nav.pane.getBoundingClientRect();
    const top = switcher.getBoundingClientRect().bottom;
    const laid = nav.pane.getClientRects().length && !switcher.hidden;
    const rect: Rect | null = laid ? { x: box.left + nav.pane.clientLeft, y: top, width: nav.pane.clientWidth, height: Math.max(0, box.bottom - top) } : null;
    const main: Rect | null = laid ? { x: box.right, y: box.top, width: Math.max(0, document.documentElement.clientWidth - box.right), height: box.height } : null;
    const chrome = +getComputedStyle(client.shell.lead.closest('header')!).zIndex;
    const above = (el: Element) => el.matches(':modal,.beeson-edit-sorter') || +getComputedStyle(el).zIndex > chrome;
    const covers = state.files ? [...document.querySelectorAll('body>*,.beeson-edit-menus>*')].filter(above).map((el) => el.getBoundingClientRect()) : [];
    const message = JSON.stringify({ type: 'slides:files', shown: state.files, rect, main, covers });
    if (message === told) return;
    told = message;
    post(JSON.parse(message));
  };
  const showFiles = (on: boolean) => {
    state.files = on;
    nav.pane.classList.toggle('beeson-session-files', on);
    slidesButton.setAttribute('aria-pressed', String(!on));
    filesButton.setAttribute('aria-pressed', String(on));
    if (on && !nav.shown && !state.sheet) nav.toggle();
    if (on) layers.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    else layers.disconnect();
    tell();
  };
  for (const [button, on] of [
    [slidesButton, false],
    [filesButton, true],
  ] as const) {
    button.type = 'button';
    button.addEventListener('click', () => showFiles(on));
  }
  showFiles(false);
  const watch = new ResizeObserver(tell);
  watch.observe(nav.pane);
  watch.observe(document.documentElement);
  for (const item of ITEMS) {
    client.shell.define({
      id: `app.${item.id}`,
      label: item.label,
      get menu() {
        return state.shown.has(item.id) ? { bar: 'File', group: item.group ?? 'project', order: item.order, submenu: item.submenu } : undefined;
      },
      run: () => (item.id === 'files' ? showFiles(!state.files) : post({ type: 'slides:command', id: item.id })),
    });
  }
  let asked = 0;
  const waiting = new Map<number, { done(value: unknown): void; fail(e: Error): void }>();
  const call = <T>(op: string, args?: object) =>
    new Promise<T>((done, fail) => {
      const id = ++asked;
      waiting.set(id, { done: done as (value: unknown) => void, fail });
      post({ type: 'slides:git', id, op, args });
    });
  let git: Promise<{ open(): void }> | null = null;
  const loadGit = () =>
    (git ??= new Promise<void>((done, fail) => {
      const s = make('script');
      s.src = SCRIPT ? new URL('session-git.js', SCRIPT).href : new URL('theme/session-git.js', document.baseURI).href;
      s.onload = () => done();
      s.onerror = () => fail(new Error('theme/session-git.js is not found next to theme/session.js'));
      document.head.append(s);
    }).then(() => {
      const entry = (window as { BeesonGit?: GitEntry }).BeesonGit;
      if (!entry) throw new Error('theme/session-git.js did not start');
      return entry.install({ call, relayout: () => client.app.relayout(), back: () => document.querySelector('.beeson-session-state') });
    }).catch((e: unknown) => {
      git = null;
      throw e;
    }));
  let gitItem = false;
  const openGit = () =>
    void loadGit().then(
      (pane) => pane.open(),
      (e: unknown) => {
        const d = client.shell.dialog({ title: 'Git and GitHub could not be loaded', text: e instanceof Error ? e.message : String(e), buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        void d.open().then(() => d.el.remove());
      },
    );
  let renewing: Promise<boolean> | null = null;
  let answer: (ticket: unknown) => void = () => {};
  const cookie = (ticket: unknown): Promise<boolean> => {
    if (typeof ticket !== 'string' || !ticket) return Promise.resolve(false);
    const url = new URL('.auth', location.href);
    url.searchParams.set('ticket', ticket);
    return fetch(url.href, { cache: 'no-store', redirect: 'manual' }).then(
      () => true,
      () => false,
    );
  };
  client.transport.renew = () =>
    (renewing ??= new Promise<unknown>((done) => {
      answer = done;
      setTimeout(() => done(null), RENEW_WAIT);
      post({ type: 'slides:renew' });
    })
      .then(cookie)
      .finally(() => {
        renewing = null;
        answer = () => {};
      }));
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    if (ev.data?.type === 'slides:ticket') return answer(ev.data.ticket);
    if (ev.data?.type === 'slides:git') {
      const { id, ok, value, error } = ev.data as { id?: unknown; ok?: unknown; value?: unknown; error?: unknown };
      const w = typeof id === 'number' ? waiting.get(id) : undefined;
      if (!w) return;
      waiting.delete(id as number);
      return ok === true ? w.done(value) : w.fail(new Error(typeof error === 'string' && error ? error : 'That did not work'));
    }
    if (ev.data?.type === 'slides:insert-hint') return client.shell.tree.hint(String(ev.data.path), pointOf(ev.data.at));
    if (ev.data?.type === 'slides:insert') {
      const { id, path, near } = ev.data as { id?: unknown; path?: unknown; near?: unknown };
      const reply = (answer: object) => post({ type: 'slides:insert', id, ...answer });
      void client.shell.tree.insert(String(path), [...strings(near)], pointOf(ev.data.at)).then(
        () => reply({ ok: true }),
        (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return;
    }
    if (ev.data?.type === 'slides:files') {
      if (typeof ev.data.open === 'boolean') {
        document.documentElement.classList.toggle('beeson-session-file', ev.data.open);
        for (const part of document.querySelectorAll<HTMLElement>('.beeson-edit-top, .beeson-edit-bottom')) part.inert = ev.data.open;
      }
      if (typeof ev.data.shown === 'boolean') showFiles(ev.data.shown);
      return;
    }
    if (ev.data?.type !== 'slides:app') return;
    const { title, shown, sheet } = ev.data as { title?: unknown; shown?: unknown; sheet?: unknown };
    state.title = typeof title === 'string' ? title : '';
    state.sheet = sheet === true;
    state.shown = strings(shown);
    if (state.shown.has('git') && !gitItem) {
      gitItem = true;
      addStateItem({ label: 'Git and GitHub', run: openGit });
    }
    back.hidden = false;
    switcher.hidden = !state.shown.has('files');
    client.port.title(state.title || null);
    tell();
  });
  post({ type: 'slides:ready' });
}
