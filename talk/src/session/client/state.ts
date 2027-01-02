import { BLOCKED, type Client } from './client.ts';
import { keptLine, restoredLine } from './copy.ts';
import { make, style } from './dom.ts';
import { timeOf } from './labels.ts';
import { failedLine, lostLine, retry as retryUpload } from './media.ts';
import { STORAGE_FULL } from '../refused.ts';
import type { FigureState } from '../protocol.ts';
import { isLeaving } from './people.ts';

const CSS = `
.beeson-edit-note button.beeson-session-action { position: relative; }
.beeson-edit-note button.beeson-session-action::after { content: ''; position: absolute; inset: -5px -2px; }
.beeson-edit-note button.beeson-session-action { flex: none; height: 22px; margin: 5px 0 5px 8px; padding: 0 8px; border: 1px solid var(--ed-control-line); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); font: 12px/1 var(--ed-font); cursor: default; white-space: nowrap; }
.beeson-edit-note button.beeson-session-action:hover { background: var(--ed-hover); }
.beeson-edit-note:not(.own) button.beeson-session-action, .beeson-edit-note button.beeson-session-action[hidden] { display: none; }
`;

type Action = 'retry' | 'reload' | 'upload' | null;
type View = { text: string; warn: boolean; action: Action; key?: string };
type Compile = { name: string; at: number } | null;

function figuresLine(state: FigureState | null, done: Compile): string | null {
  if (!state) return null;
  if (state.compiling) return `Compiling ${state.compiling}.tex`;
  if (state.uncompiled) return `${state.uncompiled} ${state.uncompiled === 1 ? 'figure is' : 'figures are'} not compiled`;
  return done && `Compiled ${done.name}.tex at ${timeOf(done.at)}`;
}

function view(client: Client, done: Compile): View {
  const retry: Action = client.retryAt === null ? null : 'retry';
  if (client.blocked) return { text: BLOCKED, warn: true, action: 'reload' };
  if (client.reloadPending) return { text: 'Script updated in deck', warn: true, action: 'reload' };
  if (isLeaving()) return { text: 'Leaving…', warn: false, action: null };
  if (client.storageFull && !client.acked()) return { text: STORAGE_FULL, warn: true, action: retry };
  switch (client.connection) {
    case 'joining':
      return { text: 'Joining…', warn: false, action: retry };
    case 'offline': {
      const kept = keptLine(client);
      if (kept) return { ...kept, warn: true, action: retry };
      const left = client.retryAt === null ? 0 : Math.max(0, Math.ceil((client.retryAt - Date.now()) / 1000));
      if (client.full) return { text: `The session is full. ${left ? `Trying again in ${left} s` : 'Trying again…'}`, warn: true, action: retry, key: 'full' };
      return { text: `Offline. ${left ? `Reconnecting in ${left} s` : 'Reconnecting…'}`, warn: true, action: retry, key: 'offline' };
    }
    case 'no-host':
      return { text: "The host's edit command is not running", warn: true, action: retry };
    default:
      if (client.warning) return { text: client.warning, warn: true, action: null };
      const failed = failedLine(client);
      if (failed) return { text: failed, warn: true, action: 'upload' };
      const lost = lostLine(client);
      if (lost) return { text: lost, warn: true, action: null };
      if (client.saving) return { text: 'Saving…', warn: false, action: null };
      const figures = figuresLine(client.figures, done);
      if (figures) return { text: figures, warn: false, action: null };
      const restored = restoredLine(client);
      if (restored) return { text: restored, warn: false, action: null };
      if (client.readOnly) return { text: 'View only (can comment)', warn: false, action: null };
      return { text: client.host ? 'Saved to index.html' : 'Saved', warn: false, action: null };
  }
}

const ACTIONS = { retry: ['Try now', 'Reconnect now'], reload: ['Reload', 'Reload the page'], upload: ['Try again', 'Send the file again'] } as const;

export function install(client: Client): void {
  style('state', CSS);
  const action = make('button', 'beeson-session-action');
  action.type = 'button';
  action.hidden = true;
  const label = make('span');
  action.append(label);
  document.querySelector('.beeson-edit-note')?.append(action);

  let shown = '';
  let doing: Action = null;
  let told: Record<string, number> | null = null;
  let done: Compile = null;
  const draw = () => {
    if (client.connection === 'ended') {
      action.remove();
      return;
    }
    const v = view(client, done);
    action.hidden = !v.action;
    if (v.action && v.action !== doing) [label.textContent, action.title] = ACTIONS[v.action];
    doing = v.action;
    if (v.text === shown) return;
    shown = v.text;
    client.port.setStatus(shown, v.warn ? { key: v.key ?? shown, text: shown } : null);
  };
  action.addEventListener('click', () => {
    if (doing === 'reload') client.reloadNow();
    else if (doing === 'upload') retryUpload(client);
    else client.tryNow();
  });
  client.on('state', draw);
  client.on('me', draw);
  client.on('figures', (state) => {
    if (told) for (const [name, at] of Object.entries(state.compiled)) if (at !== told[name] && (!done || at >= done.at)) done = { name, at };
    told = state.compiled;
    draw();
  });
  client.app.listen('history', () => {
    if (!done) return;
    done = null;
    draw();
  });
  draw();
}
