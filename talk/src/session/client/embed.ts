import type { Client } from './client.ts';
import { Column, defineTree } from './column.ts';
import { style } from './dom.ts';
import { connectGit, openHistory } from './history.ts';
import { keepRename } from './renames.ts';

const CSS = `
.beeson-session-file .beeson-edit-titlebar :is(.beeson-edit-top, .primary), .beeson-session-file .beeson-edit-bottom > :not(.dock.left) { opacity: 0.4; }
`;

const RENEW_WAIT = 15_000;

type Item = { id: string; label: string; order: number; group?: string; submenu?: string };

const ITEMS: Item[] = [
  { id: 'template', label: 'Save as Template', order: 22, group: 'save' },
  { id: 'slides', label: 'Import Slide From…', order: 37 },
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
    const chrome = +getComputedStyle(document.querySelector('.beeson-edit-header')!).zIndex;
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
  tell();
  client.shell.define({ id: 'app.home', label: 'Back to the talks', run: () => post({ type: 'slides:back' }) });
  defineTree(client, column);
  for (const item of ITEMS) {
    client.shell.define({
      id: `app.${item.id}`,
      label: item.label,
      get menu() {
        return state.shown.has(item.id) ? { bar: 'File', group: item.group ?? 'project', order: item.order, submenu: item.submenu } : undefined;
      },
      run: () => post({ type: 'slides:command', id: item.id, inserts: true }),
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
    if (ev.data?.type === 'slides:open-history') return openHistory();
    if (ev.data?.type === 'slides:insert-hint') return client.shell.tree.hint(String(ev.data.path), pointOf(ev.data.at));
    if (ev.data?.type === 'slides:insert') {
      const { id, path, near, slide } = ev.data as { id?: unknown; path?: unknown; near?: unknown; slide?: unknown };
      const reply = (answer: object) => post({ type: 'slides:insert', id, ...answer });
      const inserted = typeof slide === 'string' ? client.shell.slides.insert(slide) : client.shell.tree.insert(String(path), [...strings(near)], pointOf(ev.data.at));
      void inserted.then(
        () => reply({ ok: true }),
        (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return;
    }
    if (ev.data?.type === 'slides:files') {
      if (typeof ev.data.open === 'boolean') {
        document.documentElement.classList.toggle('beeson-session-file', ev.data.open);
        for (const part of document.querySelectorAll<HTMLElement>('.beeson-edit-top, .beeson-edit-titlebar .primary, .beeson-edit-bottom > :not(.dock.left)')) part.inert = ev.data.open;
      }
      if (typeof ev.data.shown === 'boolean') column.show(ev.data.shown);
      return;
    }
    if (ev.data?.type !== 'slides:app') return;
    const { title, shown, sheet, share, showPlace, exportTo } = ev.data as { title?: unknown; shown?: unknown; sheet?: unknown; share?: unknown; showPlace?: unknown; exportTo?: unknown };
    if (typeof showPlace === 'string') {
      client.app.showPlace = showPlace;
      client.app.secondScreen = () => (screen as Screen & { isExtended?: boolean }).isExtended === true;
    }
    if (exportTo === true) client.app.exportTo = (format, mode) => post({ type: 'slides:export', format, mode });
    state.title = typeof title === 'string' ? title : '';
    column.sheet = sheet === true;
    state.shown = strings(shown);
    if (state.shown.has('git')) connectGit(call);
    column.enable(state.shown.has('files'));
    const shareButton = client.shell.bar.querySelector<HTMLElement>('.beeson-session-share');
    if (shareButton && share === false) shareButton.hidden = true;
    named();
    tell();
  });
  post({ type: 'slides:ready', poster: !!document.body.dataset.paper });
}
