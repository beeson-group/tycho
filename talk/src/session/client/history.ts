import type { AsideInfo, Restored } from '../protocol.ts';
import { logo } from './agents.ts';
import type { Client } from './client.ts';
import { bdi, make, style } from './dom.ts';
import { stopFollowing } from './follow.ts';
import { personOf, whenOf } from './labels.ts';
import { disc } from './people.ts';
import { presenceOf } from './presence.ts';
import { mountToasts, toast } from './toast.ts';
import { undoable } from './undoable.ts';

export type GitCalls = <T>(op: string, args?: object) => Promise<T>;
export type HistoryHost = { toast: typeof toast; stopFollowing: typeof stopFollowing; presenceOf: typeof presenceOf; disc: typeof disc; logo: typeof logo; undoable: typeof undoable; git(): GitCalls | null; onGit(fn: () => void): void };
export type HistoryPane = { open(aside?: string): void; close(): void; defer(): Promise<void> | null };
export type HistoryEntry = { install(client: Client, host: HistoryHost): HistoryPane };

const PRELOAD_AFTER_JOIN = 3000;

const CSS = `
.beeson-edit-titlebar .right button.beeson-session-clock { position: relative; }
.beeson-edit-titlebar .right button.beeson-session-clock::after { content: ''; position: absolute; inset: -5px -2px; }
.beeson-edit-titlebar .right button.beeson-session-clock svg { flex: none; color: var(--ed-muted); }
.beeson-edit-titlebar .right button.beeson-session-clock[aria-pressed="true"] svg { color: var(--ed-text); }
.beeson-edit-titlebar.narrow .right button.beeson-session-clock { margin-left: auto; }
`;

let current: Client | null = null;
let opener: ((aside?: string) => void) | null = null;
let git: GitCalls | null = null;
let onGit = () => {};

export function connectGit(calls: GitCalls): void {
  if (git) return;
  git = calls;
  onGit();
}

export const openHistory = (): void => opener?.();

export async function setAside(text: string, reason: string): Promise<AsideInfo> {
  const client = current;
  if (!client?.token) throw new Error('The page is not in a session');
  const aside = await client.transport.post<AsideInfo>('aside', { token: client.token, text });
  toast(reason ? `${reason} It is kept under Set aside in History.` : 'Your text is kept under Set aside in History.', { label: 'Show', run: () => opener?.(aside.id) });
  return aside;
}

export function install(client: Client): void {
  current = client;
  const shell = client.shell.history;
  let pane: HistoryPane | null = null;
  let loading: Promise<HistoryPane> | null = null;

  const loadPane = (): Promise<HistoryPane> =>
    (loading ??= shell.load().then(() => {
      const entry = (window as { BeesonHistory?: HistoryEntry }).BeesonHistory;
      if (!entry) throw new Error('theme/session-history.js did not start');
      return (pane = entry.install(client, { toast, stopFollowing, presenceOf, disc, logo, undoable, git: () => git, onGit: (fn) => void (onGit = fn) }));
    }).catch((e: unknown) => {
      loading = null;
      throw e;
    }));

  function open(aside?: string): void {
    if (client.connection === 'ended') return;
    if (pane) return pane.open(aside);
    loadPane().then(
      (p) => p.open(aside),
      (e: unknown) => {
        const d = client.shell.dialog({ title: 'History could not be loaded', text: e instanceof Error ? e.message : String(e), buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        void d.open().then(() => d.el.remove());
      },
    );
  }

  mountToasts();
  style('clock', CSS);
  const button = make('button', 'beeson-session-clock');
  button.type = 'button';
  button.title = 'History';
  button.setAttribute('aria-label', 'History');
  button.append(client.shell.icon('clock', 14));
  client.shell.bar.append(button);
  const toggle = () => (shell.tab.shown() ? pane?.close() : open());
  button.addEventListener('click', toggle);
  const press = () => button.setAttribute('aria-pressed', String(shell.tab.shown()));
  shell.tab.onShown(press);
  press();
  client.on('ended', () => button.remove());
  shell.onCommand(toggle);
  opener = open;
  client.hooks.defer = () => pane?.defer() ?? null;
  client.on('hello', () => void setTimeout(() => void loadPane().catch(() => {}), PRELOAD_AFTER_JOIN));
  client.on('restored', (r: Restored) => {
    if (r.by === client.person) return;
    toast([bdi(personOf(client, r.by)?.name ?? 'Someone'), ` restored ${r.slide ? 'a slide of ' : ''}the version of ${whenOf(r.time)}`]);
  });
  client.on('overwritten', () => toast('index.html was changed outside the editor, and text of this session was replaced. This text is kept in History.', { label: 'Show', run: () => open() }));
}
