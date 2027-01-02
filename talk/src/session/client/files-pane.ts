import { filesPanel, type Listing, type MenuEntry, type Point } from '../../files/panel.ts';
import type { OpenMenu } from '../../editor/ui/menu.ts';
import type { Client } from './client.ts';
import type { Column } from './column.ts';
import { fitClass, make, style } from './dom.ts';
import type { Rename } from './renames.ts';

const CSS = `
html.beeson-editor body > .beeson-file-tree { z-index: 51; }
html.beeson-editor body > .beeson-file-tree.sheet { z-index: 65; }
html.beeson-history body > .beeson-file-tree { opacity: 0.45; pointer-events: none; }
`;

const MB = 1024 * 1024;
const HOST_MAX = 64 * MB;
const RELAY_MAX = 16 * MB;
const STOPPED = 'The edit command does not answer. Start it again, then try once more.';

export type FilesPane = { place(): void };
export type FilesTools = { keepRename(rename: Rename, from: string, to: string, folder: boolean): Promise<void>; zip(folder: string): Promise<{ name: string; blob: Blob }>; unanswered(e: unknown): boolean };
export type FilesEntry = { install(client: Client, column: Column, tools: FilesTools): FilesPane };

const pathUrl = (path: string) => new URL(path.split('/').map(encodeURIComponent).join('/'), document.baseURI).href;

function follow(href: string, set: (a: HTMLAnchorElement) => void): void {
  const a = make('a');
  a.href = href;
  set(a);
  document.body.append(a);
  a.click();
  a.remove();
}

function install(client: Client, column: Column, tools: FilesTools): FilesPane {
  style('files', CSS);
  let listing: Listing = { files: [], folders: [] };
  let menu: { anchor: HTMLElement; open: OpenMenu } | null = null;

  const answered = <T>(work: Promise<T>): Promise<T> =>
    work.catch((e: unknown) => {
      throw tools.unanswered(e) ? new Error(STOPPED) : e;
    });
  const change = (body: object) => answered(client.transport.post('files', { token: client.token, ...body }));
  const refresh = async () => {
    listing = await answered(client.transport.get<Listing>('files', { token: client.token }));
    panel.update({ files: listing.files, folders: listing.folders });
  };
  const rename = (path: string, to: string, folder: boolean) => change({ op: 'rename', path, to, folder });
  const siblings = (path: string) => {
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    return listing.files.map((f) => f.path).filter((p) => p.startsWith(folder) && !p.slice(folder.length).includes('/'));
  };

  const panel = filesPanel(
    {
      framed: false,
      async write(path, body, fresh) {
        if (body.size > HOST_MAX) throw new Error(`${path} is larger than ${HOST_MAX / MB} MB, the largest file that the edit command takes`);
        await answered(client.transport.put(`files/${path.split('/').map(encodeURIComponent).join('/')}`, { token: client.token, ...(fresh ? { new: '1' } : {}) }, body));
      },
      makeFolder: (path) => change({ op: 'make', path }),
      async rename(path, to, folder) {
        await rename(path, to, folder);
        void tools.keepRename((...move) => rename(...move).then(refresh), path, to, folder);
      },
      remove: (path, folder) => change({ op: 'delete', path, folder }),
      changed: refresh,
      save(path, folder) {
        if (folder)
          return tools.zip(path).then(({ name, blob }) => {
            const url = URL.createObjectURL(blob);
            follow(url, (a) => (a.download = name));
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
          });
        const size = listing.files.find((f) => f.path === path)?.size ?? 0;
        if (!client.host && size > RELAY_MAX) return Promise.reject(new Error(`${path} is larger than ${RELAY_MAX / MB} MB, the largest file that a guest can download`));
        follow(pathUrl(path), (a) => (a.download = path.slice(path.lastIndexOf('/') + 1)));
      },
      open(path) {
        if (path === 'index.html') {
          if (column.sheet) column.show(false);
          return;
        }
        follow(pathUrl(path), (a) => {
          a.target = '_blank';
          a.rel = 'noopener';
        });
      },
      close: () => column.show(false),
      insert(path: string, at: Point | null) {
        const sheet = column.sheet;
        if (sheet) column.show(false);
        return client.shell.tree.insert(path, siblings(path), at).catch((e: unknown) => {
          if (sheet) client.app.fail(e);
          throw e;
        });
      },
      hint: (path, at) => client.shell.tree.hint(path, at),
      menu(anchor: HTMLElement, items: MenuEntry[], label: string, asked = false) {
        const before = menu;
        before?.open.close();
        if (before?.anchor === anchor) return;
        const open = client.shell.menu(
          items.map((item) => (item ? { label: item.label, run: item.onSelect, danger: item.danger } : { rule: true })),
          {
            anchor: anchor.getBoundingClientRect(),
            placement: 'below',
            owner: anchor,
            keyboard: anchor.matches(':focus-visible'),
            asked,
            label,
            onClose: () => {
              if (menu?.open === open) menu = null;
            },
          },
        );
        menu = { anchor, open };
      },
      async ask(title, act, names) {
        const list = make('ul');
        for (const name of names) list.append(make('li', '', name));
        const dialog = client.shell.dialog({
          title,
          body: names.length ? list : undefined,
          className: fitClass(),
          buttons: [
            { label: 'Cancel', value: 'cancel' },
            { label: act, value: 'act', danger: true },
          ],
        });
        const answer = await dialog.open('cancel');
        dialog.el.remove();
        return answer === 'act';
      },
    },
    new Set(),
  );

  let shown = false;
  const place = () => {
    const rect = column.sheet ? null : column.rects()?.rect;
    const on = column.files && (column.sheet || !!rect);
    const { style } = panel.el;
    for (const [name, value] of [['left', rect?.x], ['top', rect?.y], ['width', rect?.width], ['height', rect?.height]] as const) style[name] = value === undefined ? '' : `${value}px`;
    if (on !== shown) {
      shown = on;
      if (!on) return panel.el.remove();
      document.body.append(panel.el);
    }
    if (!on) return;
    if (panel.el.classList.contains('sheet') !== column.sheet || !loaded) panel.update({ sheet: column.sheet, canEdit: client.host, canInsert: !client.readOnly });
    if (!loaded) reload();
  };
  let loaded = false;
  const reload = () => {
    if (!shown || !client.token) return;
    loaded = true;
    refresh().catch(() => (loaded = false));
  };
  let host = client.host;
  client.on('state', () => {
    if (!shown || client.connection !== 'online' || (loaded && host === client.host)) return;
    host = client.host;
    panel.update({ canEdit: host });
    reload();
  });
  client.on('figures', reload);
  window.addEventListener('focus', reload);
  return { place };
}

(window as { BeesonFiles?: FilesEntry }).BeesonFiles = { install };
