import type { App } from '../app.ts';
import type { Entry } from '../../session/client/handover.ts';
import { download, fileName } from '../file/files.ts';
import { changedSlides, onSlides, slidesAt } from '../file/follow.ts';
import { media } from '../media/store.ts';
import { treeHooks } from '../media/tree.ts';
import { Dialog, modePicker } from '../ui/dialog.ts';
import { icon } from '../ui/icons.ts';
import { openMenu } from '../ui/menu.ts';
import { script } from '../ui/script.ts';
import { fetchedText } from '../scenes.ts';
import { commentsShell } from './comments-shell.ts';
import { historyShell } from './history-mode.ts';
import { hooks } from './presence.ts';
import { slideHooks } from './slides.ts';
import { loadEngine, type Port } from './port.ts';

async function downloadFull(app: App, text: string): Promise<void> {
  try {
    download(fileName(), await fetchedText(text));
  } catch (e) {
    app.fail(new Error(`The scenes of the deck could not be read, hence it was not downloaded: ${(e as Error).message}`));
  }
}

export function load(app: App, port: Port): () => Promise<boolean> {
  if (!new URLSearchParams(location.search).has('session')) return async () => false;
  const given = (window as { BeesonSession?: Entry }).BeesonSession;
  if (!given && location.protocol === 'file:') {
    port.served(false);
    return async () => false;
  }
  const existing = document.querySelector<HTMLScriptElement>('script[data-slides-session]');
  const passed =
    !!existing &&
    existing.defer &&
    !!document.currentScript &&
    !!(existing.compareDocumentPosition(document.currentScript) & Node.DOCUMENT_POSITION_FOLLOWING);
  const loaded = given
    ? Promise.resolve(given)
    : existing
      ? passed
        ? Promise.resolve(null)
        : new Promise<Entry | null>((done) => {
            const check = () => done((window as { BeesonSession?: Entry }).BeesonSession ?? null);
            existing.addEventListener('load', check, { once: true });
            existing.addEventListener('error', () => done(null), { once: true });
          })
      : script('session.js').then(() => (window as { BeesonSession?: Entry }).BeesonSession ?? null, () => null);
  const engine = loadEngine();
  return async () => {
    const [entry, installed] = await Promise.all([loaded, engine]);
    if (!entry || !installed) {
      const failed = [!entry && 'theme/session.js', !installed && 'theme/editor-session.js'].filter(Boolean).join(' and ');
      void new Dialog({ title: 'The session could not start', text: `${failed} could not be loaded. Load the page again to join the session.`, buttons: [{ label: 'Load again', value: 'reload', primary: true }], dismissable: false, onButton: () => location.reload() }).open('reload');
      return new Promise(() => {});
    }
    const bar = document.querySelector<HTMLElement>('.beeson-edit-titlebar .right') ?? document.body;
    const lead = document.querySelector<HTMLElement>('.beeson-edit-titlebar .lead') ?? document.body;
    return entry.start({ app, port, dialog: (o) => new Dialog(o), modePicker, icon, bar, lead, download: (text) => void downloadFull(app, text), define: (command) => (app.commands.extend(command), app.invalidate()), menu: (items, options) => openMenu(app, items, options), slidesAt, changedSlides, onSlides, media, tree: treeHooks(app), presence: hooks(app), slides: slideHooks(app), history: historyShell(app), comments: commentsShell(app) });
  };
}
