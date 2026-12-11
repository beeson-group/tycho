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
`;

const RENEW_WAIT = 15_000;
const HERE = (document.currentScript as HTMLScriptElement | null)?.src || location.href;

type Item = { id: string; label: string; order: number; group?: string; submenu?: string };

const ITEMS: Item[] = [
  { id: 'slides', label: 'Import Slide From…', order: 37 },
  { id: 'files', label: 'Files…', order: 37.1 },
  { id: 'theme', label: 'Update Theme…', order: 37.4 },
  { id: 'exports', label: 'On the Server…', order: 45, group: 'server', submenu: 'Export To' },
];

type State = { title: string; shown: Set<string> };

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
  back.hidden = true;
  const logo = make('img', 'logo');
  logo.alt = '';
  logo.addEventListener('error', () => logo.replaceWith(client.shell.icon('chevron-left', 16), make('span', 'name', 'Talks')), { once: true });
  logo.src = new URL('brand/logo.png', document.baseURI).href;
  back.append(logo);
  back.addEventListener('click', () => post({ type: 'slides:back' }));
  client.shell.lead.prepend(back);
  for (const item of ITEMS) {
    client.shell.define({
      id: `app.${item.id}`,
      label: item.label,
      get menu() {
        return state.shown.has(item.id) ? { bar: 'File', group: item.group ?? 'project', order: item.order, submenu: item.submenu } : undefined;
      },
      run: () => post({ type: 'slides:command', id: item.id }),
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
      s.src = new URL('session-git.js', HERE).href;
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
    if (ev.data?.type !== 'slides:app') return;
    const { title, shown } = ev.data as { title?: unknown; shown?: unknown };
    state.title = typeof title === 'string' ? title : '';
    state.shown = strings(shown);
    if (state.shown.has('git') && !gitItem) {
      gitItem = true;
      addStateItem({ label: 'Git and GitHub', run: openGit });
    }
    back.hidden = false;
    client.port.title(state.title || null);
  });
  post({ type: 'slides:ready' });
}
