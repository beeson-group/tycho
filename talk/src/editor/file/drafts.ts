import type { App, Drafts } from '../app.ts';
import { store, stored } from '../ui/dom.ts';
import { pageKey } from '../../session/client/page-key.ts';
import { Dialog } from '../ui/dialog.ts';
import { canWrite, download, fileName, folder, pickTarget, write } from './files.ts';
import { run } from './recent.ts';

type Draft = { at: number; text: string };
type Row = { at: number; text: Blob };

const DRAFT_KEY = `beeson-draft:${pageKey()}`;
const EARLIER_KEY = `beeson-draft:${location.href.split(/[?#]/)[0]}`;
const DROPPED_KEY = `beeson-draft-dropped:${pageKey()}`;
const DRAFT_DELAY = 900;
const PIECE = 1_000_000;

const splitsPair = (text: string, at: number): boolean => (text.charCodeAt(at - 1) & 0xfc00) === 0xd800;

async function inPieces(text: string, current: () => boolean): Promise<Blob | null> {
  const pieces: Blob[] = [];
  for (let at = 0; at < text.length; ) {
    const end = at + PIECE + (splitsPair(text, at + PIECE) ? 1 : 0);
    if (!document.hidden) await new Promise((done) => setTimeout(done));
    if (!current()) return null;
    pieces.push(new Blob([text.slice(at, end)]));
    at = end;
  }
  return new Blob(pieces);
}

function readLocal(): Draft | null {
  const raw = stored(DRAFT_KEY) ?? stored(EARLIER_KEY);
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw) as Partial<Draft>;
    return typeof draft.text === 'string' && typeof draft.at === 'number' ? { at: draft.at, text: draft.text } : null;
  } catch {
    return null;
  }
}

function clearLocal(): void {
  for (const key of [DRAFT_KEY, EARLIER_KEY, DROPPED_KEY]) store(key, null);
}

async function readRow(): Promise<Row | null> {
  const row = await run<Row | undefined>('readonly', (s) => s.get(DRAFT_KEY));
  return row && row.at > Number(stored(DROPPED_KEY)) ? row : null;
}

export function install(app: App): void {
  const fail = (e: unknown) => app.fail(e);
  const actions: Record<string, () => unknown> = { restore: () => restore(), copy: () => copy(), discard: () => discard() };

  const recover = new Dialog({
    title: 'Edits that were not saved were found',
    text: '',
    buttons: [
      { label: 'Restore and save', title: 'Write the edits into the file and show the page again', value: 'restore', primary: true },
      { label: 'Download a copy', title: 'Put a copy of the file with the edits into your downloads', value: 'copy' },
      { label: 'Discard', title: 'Forget the edits', value: 'discard', danger: true },
    ],
    className: 'recover',
    dismissable: false,
    stay: ['restore', 'copy', 'discard'],
    onButton: (value) => void Promise.resolve().then(actions[value]).catch(fail),
  });

  let draftTimer = 0;
  let turn = 0;
  let has = false;
  let unread = false;
  let last: Promise<unknown> = Promise.resolve();
  let asked: Promise<void> = Promise.resolve();

  function next<T>(step: () => Promise<T>): Promise<T> {
    const done = last.then(step);
    last = done.catch(() => {});
    return done;
  }

  const found = next(async () => (has = (readLocal() ?? (await readRow())) !== null)).catch(() => true);

  function tell(e: unknown): void {
    app.note = { text: `The edits could not be kept in this browser: ${e instanceof Error ? e.message : String(e)}`, warn: true };
    app.report();
  }

  async function keepDraft(): Promise<void> {
    await asked;
    if (unread) {
      unread = false;
      await (asked = offer().catch(() => {}));
    }
    if (!app.dirty || !app.source || !app.pairing || app.session || !recover.el.hidden) return;
    const mine = ++turn;
    const current = () => mine === turn;
    try {
      const text = app.files.render();
      const blob = await inPieces(text, current);
      await next(async () => {
        if (!blob || !current()) return;
        const at = Date.now();
        const kept = await run('readwrite', (s) => s.put({ at, text: blob } satisfies Row, DRAFT_KEY)).then(() => true, () => false);
        if (!current()) return;
        if (kept) clearLocal();
        else localStorage.setItem(DRAFT_KEY, JSON.stringify({ at, text } satisfies Draft));
        has = true;
      });
    } catch (e) {
      tell(e);
    }
  }

  async function readDraft(): Promise<Draft | null> {
    const local = readLocal();
    try {
      const row = await next(readRow);
      if (row && row.at > (local?.at ?? 0)) return { at: row.at, text: await row.text.text() };
    } catch (e) {
      if (!local) throw e;
    }
    return local;
  }

  function stop(): void {
    window.clearTimeout(draftTimer);
    turn++;
  }

  function drop(): Promise<void> {
    stop();
    has = false;
    clearLocal();
    store(DROPPED_KEY, String(Date.now()));
    const mine = turn;
    return next(async () => {
      await run('readwrite', (s) => s.delete(DRAFT_KEY));
      if (mine === turn) store(DROPPED_KEY, null);
    }).catch(() => undefined);
  }

  async function offer(): Promise<void> {
    if (app.session) return;
    const source = app.source;
    const draft = await readDraft();
    if (app.session || app.source !== source) return;
    if (!draft || !source || draft.text === source.text) {
      if (draft) void drop();
      recover.close(null);
      if (app.dirty) keepSoon();
      return;
    }
    const when = new Date(draft.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    recover.text.textContent = `Edits of ${fileName()} from ${when} were kept in this browser and not saved. Restore writes the file with them and shows it again, a copy goes to your downloads, and Discard forgets them.`;
    void recover.open('restore');
  }

  async function restore(): Promise<void> {
    const draft = await readDraft();
    if (!draft) {
      recover.close(null);
      return;
    }
    if (!app.handle && canWrite() && !(await pickTarget(app))) return;
    if (app.handle) {
      await write(app.handle, draft.text);
      await drop();
      location.reload();
      return;
    }
    await copy();
  }

  async function copy(): Promise<void> {
    const draft = await readDraft();
    if (draft) download(fileName(), draft.text);
    forget();
    app.note = { text: `A copy of ${fileName()} with the edits is in your downloads. Replace ${fileName()} in ${folder()} with it and open it again`, warn: false };
    app.report();
  }

  function discard(): void {
    forget();
    app.report();
  }

  function forget(): void {
    void drop();
    recover.close(null);
    if (app.dirty) keepSoon();
  }

  function keepSoon(): void {
    window.clearTimeout(draftTimer);
    if (!app.session) draftTimer = window.setTimeout(() => void keepDraft(), DRAFT_DELAY);
  }

  const drafts: Drafts = {
    keepSoon,
    drop,
    found,
    hasDraft: () => has,
    offer: () => {
      asked = offer().catch((e) => {
        unread = true;
        tell(e);
      });
    },
    offered: () => !recover.el.hidden,
    restore,
  };
  app.drafts = drafts;
  app.listen('dirty', keepSoon);
  app.listen('session', () => {
    if (!app.session) return;
    stop();
    recover.close(null);
  });
}
