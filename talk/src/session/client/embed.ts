import type { Client } from './client.ts';
import { Column } from './column.ts';
import { make, style } from './dom.ts';
import type { GitEntry } from './git-pane.ts';
import { keepRename } from './renames.ts';
import { loadScript, SCRIPT } from './script.ts';
import { addStateItem } from './state.ts';

const CSS = `
.beeson-edit-titlebar .lead button.beeson-session-back { display: inline-flex; flex: none; align-items: center; gap: 8px; height: 22px; padding: 0 6px 0 4px; border: 0; border-radius: 5px; background: transparent; color: inherit; font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-titlebar .lead button.beeson-session-back:hover { background: var(--ed-hover); }
.beeson-edit-titlebar .lead button.beeson-session-back:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-titlebar .lead button.beeson-session-back svg { flex: none; color: var(--ed-muted); }
.beeson-edit-titlebar .lead button.beeson-session-back .logo { display: block; width: 20px; height: 20px; border-radius: 50%; }
.beeson-edit-titlebar .lead button.beeson-session-back .name { font: 400 15px/1 'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', 'URW Palladio L', Georgia, serif; letter-spacing: 0.02em; }
.beeson-edit-titlebar .lead button.beeson-session-back .home { display: none; color: var(--ed-text); }
.beeson-edit-titlebar .lead button.beeson-session-back:is(:hover, :focus-visible):has(.logo) .logo { display: none; }
.beeson-edit-titlebar .lead button.beeson-session-back:is(:hover, :focus-visible):has(.logo) .home { display: block; }
@media (min-width: 800px) and (max-width: 1119.98px) {
  .beeson-edit-titlebar .lead button.beeson-session-back { padding-right: 2px; }
  .beeson-edit-titlebar .beeson-edit-menubar [role=menuitem] { padding: 0 3px; }
}
.beeson-session-file :is(.beeson-edit-top, .beeson-edit-bottom) { opacity: 0.4; }
`;

const RENEW_WAIT = 15_000;

type Item = { id: string; label: string; order: number; group?: string; submenu?: string };

const ITEMS: Item[] = [
  { id: 'slides', label: 'Import Slide From…', order: 37 },
  { id: 'files', label: 'Files', order: 37.1 },
  { id: 'theme', label: 'Update Theme…', order: 37.4 },
  { id: 'exports', label: 'On the Server…', order: 45, group: 'server', submenu: 'Export To' },
];

type State = { title: string; shown: Set<string> };

const pointOf = (v: unknown): { x: number; y: number } | null => {
  const p = v as { x?: unknown; y?: unknown } | null;
  return p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
};

type Viewer = HTMLElement & { readonly renderer?: { release(): void } | null };
function releaseUnshownViewers(): void {
  for (const v of document.querySelectorAll<Viewer>('.reveal .slides tycho-viewer')) if (!v.offsetWidth) v.renderer?.release();
}

const strings = (value: unknown): Set<string> => new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

export function install(client: Client): void {
  if (!client.managed || window.parent === window) return;
  style('embed', CSS);
  const state: State = { title: '', shown: new Set() };
  const post = (message: object) => window.parent.postMessage(message, '*');
  const back = make('button', 'beeson-session-back');
  back.type = 'button';
  back.title = 'Back to the talks';
  back.setAttribute('aria-label', 'Back to the talks');
  const logo = make('img', 'logo');
  logo.alt = '';
  logo.addEventListener('error', () => logo.replaceWith(client.shell.icon('chevron-left', 20)), { once: true });
  logo.src = SCRIPT ? new URL('../brand/logo.png', SCRIPT).href : new URL('brand/logo.png', document.baseURI).href;
  const home = client.shell.icon('home', 20);
  home.classList.add('home');
  back.append(logo, home, make('span', 'name', 'tycho.talk'));
  back.addEventListener('click', () => post({ type: 'slides:back' }));
  client.shell.lead.prepend(back);
  const named = () => client.port.title(client.connection === 'joining' && client.retryAt === null ? '' : state.title || null);
  named();
  client.on('state', named);
  let told = '';
  let framed = 0;
  const soon = () => (framed ||= requestAnimationFrame(tell));
  const layers = new MutationObserver(soon);
  const tell = () => {
    framed = 0;
    const { rect = null, main = null } = column.rects() ?? {};
    const chrome = +getComputedStyle(client.shell.lead.closest('header')!).zIndex;
    const above = (el: Element) => el.matches(':modal,.beeson-edit-sorter') || +getComputedStyle(el).zIndex > chrome;
    const covers = column.files ? [...document.querySelectorAll('body>*,.beeson-edit-menus>*')].filter(above).map((el) => el.getBoundingClientRect()) : [];
    const message = JSON.stringify({ type: 'slides:files', shown: column.files, rect, main, covers });
    if (message === told) return;
    told = message;
    post(JSON.parse(message));
  };
  const column = new Column(client, () => {
    if (column.files) layers.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    else layers.disconnect();
    tell();
  });
  column.start();
  for (const item of ITEMS) {
    client.shell.define({
      id: `app.${item.id}`,
      label: item.label,
      get menu() {
        return state.shown.has(item.id) ? { bar: 'File', group: item.group ?? 'project', order: item.order, submenu: item.submenu } : undefined;
      },
      run: () => (item.id === 'files' ? column.show(!column.files) : post({ type: 'slides:command', id: item.id })),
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
    (git ??= loadScript('session-git.js').then(() => {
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
    if (ev.data?.type === 'slides:covered') return releaseUnshownViewers();
    if (ev.data?.type === 'slides:git') {
      const { id, ok, value, error } = ev.data as { id?: unknown; ok?: unknown; value?: unknown; error?: unknown };
      const w = typeof id === 'number' ? waiting.get(id) : undefined;
      if (!w) return;
      waiting.delete(id as number);
      return ok === true ? w.done(value) : w.fail(new Error(typeof error === 'string' && error ? error : 'That did not work'));
    }
    if (ev.data?.type === 'slides:renamed') {
      const { path, to, folder } = ev.data as { path?: unknown; to?: unknown; folder?: unknown };
      return void keepRename(client.app, (from, to, folder) => call('rename', { path: from, to, folder }), String(path), String(to), folder === true);
    }
    if (ev.data?.type === 'slides:history') return void client.app.commands.run(ev.data.redo === true ? 'edit.redo' : 'edit.undo').catch((e: unknown) => client.app.fail(e));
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
      if (typeof ev.data.shown === 'boolean') column.show(ev.data.shown);
      return;
    }
    if (ev.data?.type !== 'slides:app') return;
    const { title, shown, sheet, share, showPlace } = ev.data as { title?: unknown; shown?: unknown; sheet?: unknown; share?: unknown; showPlace?: unknown };
    if (typeof showPlace === 'string') {
      client.app.showPlace = showPlace;
      client.app.secondScreen = () => (screen as Screen & { isExtended?: boolean }).isExtended === true;
    }
    state.title = typeof title === 'string' ? title : '';
    column.sheet = sheet === true;
    state.shown = strings(shown);
    if (state.shown.has('git') && !gitItem) {
      gitItem = true;
      addStateItem({ label: 'Git and GitHub', run: openGit });
    }
    column.switcher.hidden = !state.shown.has('files');
    const shareButton = client.shell.bar.querySelector<HTMLElement>('.beeson-session-share');
    if (shareButton && share === false) shareButton.hidden = true;
    named();
    tell();
  });
  post({ type: 'slides:ready' });
}
