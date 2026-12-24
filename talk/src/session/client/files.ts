import type { FilesEntry, FilesPane } from './files-pane.ts';
import type { Client } from './client.ts';
import { Column } from './column.ts';
import { keepRename } from './renames.ts';
import { loadScript } from './script.ts';
import { Failure } from './transport.ts';
import { folderZip } from './zip.ts';

const PHONE = '(max-width: 599.98px)';

export function install(client: Client): void {
  if (client.managed) return;
  let pane: FilesPane | null = null;
  let loading: Promise<void> | null = null;
  const column = new Column(client, () => {
    if (pane) pane.place();
    else if (column.files) load();
  });
  const load = () =>
    (loading ??= loadScript('session-files.js')
      .then(() => {
        const entry = (window as { BeesonFiles?: FilesEntry }).BeesonFiles;
        if (!entry) throw new Error('theme/session-files.js did not start');
        pane = entry.install(client, column, { keepRename: (...move) => keepRename(client.app, ...move), zip: (folder) => folderZip(client, folder), unanswered: (e) => e instanceof Failure && e.status === 0 });
        pane.place();
      })
      .catch((e: unknown) => {
        loading = null;
        column.show(false);
        const d = client.shell.dialog({ title: 'The File Tree could not be loaded', text: e instanceof Error ? e.message : String(e), buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        void d.open().then(() => d.el.remove());
      }));
  const phone = matchMedia(PHONE);
  const follow = () => {
    column.sheet = phone.matches;
    pane?.place();
  };
  phone.addEventListener('change', follow);
  follow();
  column.start();
  client.shell.define({ id: 'app.files', label: 'Files', menu: { bar: 'File', group: 'project', order: 37.1 }, run: () => column.show(!column.files) });
}
