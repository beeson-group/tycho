import { BLOCKED, type Client } from './client.ts';
import { keptLine, restoredLine } from './copy.ts';
import { make, style } from './dom.ts';
import { timeOf } from './labels.ts';
import { failedLine, lostLine, retry as retryUpload } from './media.ts';
import type { FigureState } from '../protocol.ts';
import type { MenuItem, OpenMenu } from '../../editor/ui/menu.ts';
import { isLeaving } from './people.ts';

const ITEMS: MenuItem[] = [];
export const addStateItem = (item: MenuItem): void => void ITEMS.push(item);

const CSS = `
@media (min-width: 900px) { .beeson-edit-titlebar:has(.doc:not(.tight) .state) .right button.beeson-session-state .name { display: none; } }
.beeson-edit-titlebar .right button.beeson-session-state, .beeson-edit-note button.beeson-session-action { position: relative; }
.beeson-edit-titlebar .right button.beeson-session-state::after, .beeson-edit-note button.beeson-session-action::after { content: ''; position: absolute; inset: -5px -2px; }
.beeson-edit-titlebar .right button.beeson-session-state svg { flex: none; color: var(--ed-muted); }
.beeson-edit-titlebar .right button.beeson-session-state.warn svg { color: var(--ed-guide); }
.beeson-edit-titlebar:not(.narrow) .right button.beeson-session-state .name { width: 17ch; overflow: hidden; text-overflow: ellipsis; text-align: start; line-height: normal; }
@media (max-width: 899px) {
  .beeson-edit-titlebar:not(.narrow) .right button.beeson-session-state { flex-grow: 1; max-width: 27ch; }
  .beeson-edit-titlebar:not(.narrow) .right button.beeson-session-state .name { flex-grow: 1; width: calc(100vw - 780px); max-width: 17ch; }
}
@media (max-width: 859px) { .beeson-edit-titlebar:not(.narrow) .right button.beeson-session-state .name { display: none; } }
.beeson-edit-note button.beeson-session-action { flex: none; height: 22px; margin: 5px 0 5px 8px; padding: 0 8px; border: 1px solid var(--ed-control-line); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); font: 12px/1 var(--ed-font); cursor: default; white-space: nowrap; }
.beeson-edit-note button.beeson-session-action:hover { background: var(--ed-hover); }
.beeson-edit-note:not(.own) button.beeson-session-action, .beeson-edit-note button.beeson-session-action[hidden] { display: none; }
`;

type Action = 'retry' | 'reload' | 'upload' | null;
type View = { text: string; icon: string; warn: boolean; action: Action; key?: string };
type Compile = { name: string; at: number } | null;

function figuresLine(state: FigureState | null, done: Compile): string | null {
  if (!state) return null;
  if (state.compiling) return `Compiling ${state.compiling}.tex`;
  if (state.uncompiled) return `${state.uncompiled} ${state.uncompiled === 1 ? 'figure is' : 'figures are'} not compiled`;
  return done && `Compiled ${done.name}.tex at ${timeOf(done.at)}`;
}

function view(client: Client, done: Compile): View {
  const retry: Action = client.retryAt === null ? null : 'retry';
  if (client.blocked) return { text: BLOCKED, icon: 'warning', warn: true, action: 'reload' };
  if (client.reloadPending) return { text: 'Script updated in deck', icon: 'warning', warn: true, action: 'reload' };
  if (isLeaving()) return { text: 'Leaving…', icon: 'cloud', warn: false, action: null };
  switch (client.connection) {
    case 'joining':
      return { text: 'Joining…', icon: 'cloud', warn: false, action: retry };
    case 'offline': {
      const kept = keptLine(client);
      if (kept) return { ...kept, icon: 'cloud-off', warn: true, action: retry };
      const left = client.retryAt === null ? 0 : Math.max(0, Math.ceil((client.retryAt - Date.now()) / 1000));
      if (client.full) return { text: `The session is full. ${left ? `Trying again in ${left} s` : 'Trying again…'}`, icon: 'cloud-off', warn: true, action: retry, key: 'full' };
      return { text: `Offline. ${left ? `Reconnecting in ${left} s` : 'Reconnecting…'}`, icon: 'cloud-off', warn: true, action: retry, key: 'offline' };
    }
    case 'no-host':
      return { text: "The host's edit command is not running", icon: 'warning', warn: true, action: retry };
    default:
      if (client.warning) return { text: client.warning, icon: 'warning', warn: true, action: null };
      const failed = failedLine(client);
      if (failed) return { text: failed, icon: 'warning', warn: true, action: 'upload' };
      const lost = lostLine(client);
      if (lost) return { text: lost, icon: 'warning', warn: true, action: null };
      if (client.saving) return { text: 'Saving…', icon: 'cloud', warn: false, action: null };
      const figures = figuresLine(client.figures, done);
      if (figures) return { text: figures, icon: 'cloud', warn: false, action: null };
      const restored = restoredLine(client);
      if (restored) return { text: restored, icon: 'cloud', warn: false, action: null };
      if (client.readOnly) return { text: 'View only (can comment)', icon: 'cloud', warn: false, action: null };
      return { text: client.host ? 'Saved to index.html' : 'Saved', icon: 'cloud', warn: false, action: null };
  }
}

const ACTIONS = { retry: ['Try now', 'Reconnect now'], reload: ['Load again', 'Load the page again'], upload: ['Try again', 'Send the file again'] } as const;

export function install(client: Client): void {
  style('state', CSS);
  const button = make('button', 'beeson-session-state');
  button.type = 'button';
  const name = make('span', 'name');
  const action = make('button', 'beeson-session-action');
  action.type = 'button';
  action.hidden = true;
  const label = make('span');
  action.append(label);
  client.shell.bar.append(button);
  document.querySelector('.beeson-edit-note')?.append(action);

  let shown = '';
  let icon = '';
  let doing: Action = null;
  let told: Record<string, number> | null = null;
  let done: Compile = null;
  const draw = () => {
    if (client.connection === 'ended') {
      button.remove();
      action.remove();
      return;
    }
    const v = view(client, done);
    if (v.icon !== icon) {
      icon = v.icon;
      button.replaceChildren(client.shell.icon(icon, 14), name);
    }
    button.classList.toggle('warn', v.warn);
    button.hidden = client.connection === 'joining' && !v.action;
    action.hidden = !v.action;
    if (v.action && v.action !== doing) [label.textContent, action.title] = ACTIONS[v.action];
    doing = v.action;
    if (v.text === shown) return;
    shown = v.text;
    name.textContent = shown;
    button.setAttribute('aria-label', shown);
    button.title = shown;
    client.port.setStatus(shown, v.warn ? { key: v.key ?? shown, text: shown } : null);
  };
  button.setAttribute('aria-haspopup', 'menu');
  let menu: OpenMenu | null = null;
  button.addEventListener('click', (ev) => {
    if (menu) return menu.close();
    const items = client.retryAt === null ? ITEMS : [{ label: 'Try Now', run: () => client.tryNow() }, ...ITEMS];
    if (doing === 'reload') client.reloadNow();
    else if (doing === 'upload') retryUpload(client);
    else if (items.length) {
      const m = client.shell.menu(items, {
        anchor: button.getBoundingClientRect(),
        placement: 'below',
        owner: button,
        keyboard: ev.detail === 0,
        label: button.getAttribute('aria-label') ?? undefined,
        onClose: () => {
          if (menu === m) menu = null;
        },
      });
      menu = m;
    } else void client.flush().catch(() => {});
  });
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
