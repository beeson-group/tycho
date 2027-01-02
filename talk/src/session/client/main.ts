import type { Entry, Handover } from './handover.ts';
import { canEdit, type HelloAnswer, type Role } from '../protocol.ts';
import type { Dialog } from '../../editor/ui/dialog.ts';
import { install as activity } from './activity.ts';
import { Client, RETRY } from './client.ts';
import { install as comments } from './comments-pane.ts';
import { install as conflicts } from './conflicts.ts';
import { install as copy, restore } from './copy.ts';
import { install as dots } from './dots.ts';
import { install as end } from './end.ts';
import { install as history } from './history.ts';
import { join, rename } from './join.ts';
import { install as figures } from './figures.ts';
import { install as floor } from './floor.ts';
import { install as follow, followOf } from './follow.ts';
import { install as layer } from './layer.ts';
import { install as media } from './media.ts';
import { install as people } from './people.ts';
import { install as presence, presenceOf } from './presence.ts';
import { install as share, pageLink } from './share.ts';
import { install as state } from './state.ts';
import { withClass } from './dom.ts';
import { timing } from './toast.ts';
import { install as zip } from './zip.ts';
import { install as embed } from './embed.ts';
import { install as files } from './files.ts';
import { mayRetry } from './transport.ts';

const PARTS: ((client: Client) => void)[] = [state, end, copy, conflicts, media, history, comments, presence, layer, floor, people, share, embed, files, zip, follow, dots, activity, figures];

let current: Client | null = null;

async function fetchPage(handover: Handover): Promise<Response> {
  let dialog: Dialog | null = null;
  let wake = () => {};
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(location.href.split('#')[0], { cache: 'no-store' }).catch(() => null);
    if (response && !mayRetry(response.status)) {
      dialog?.close(null);
      dialog?.el.remove();
      return response;
    }
    if (!dialog) {
      dialog = handover.dialog({
        title: "The host's edit command is not running",
        text: 'This link works again once the host starts it.',
        buttons: [{ label: 'Try now', value: 'retry', primary: true }],
        dismissable: false,
        stay: ['retry'],
        onButton: () => wake(),
      });
      void dialog.open('retry');
    }
    const delay = RETRY[Math.min(attempt, RETRY.length - 1)] * 1000;
    await new Promise<void>((done) => {
      const timer = setTimeout(done, delay);
      wake = () => (clearTimeout(timer), done());
    });
  }
}

function loadAgain(handover: Handover, title: string, text: string): Promise<never> {
  const dialog = handover.dialog({ title, text, buttons: [{ label: 'Load again', value: 'reload', primary: true }], dismissable: false, onButton: () => location.reload() });
  void dialog.open('reload');
  return new Promise(() => {});
}

type SessionBoot = { v: string; role: Role | null; managed: boolean; text: string; hello?: HelloAnswer };

function takeBoot(): SessionBoot | null {
  const el = document.getElementById('beeson-session-boot');
  if (!el) return null;
  el.remove();
  try {
    const parsed = JSON.parse(el.textContent ?? '') as SessionBoot;
    return parsed && typeof parsed.v === 'string' && typeof parsed.text === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

async function start(given: Handover): Promise<boolean> {
  const handover = { ...given, dialog: withClass(given.dialog) };
  const { app, port } = handover;
  const boot = takeBoot();
  let v: string | null;
  let text: string;
  let managed: boolean;
  let role: Role | null;
  let bootHello: HelloAnswer | null = null;
  if (boot) {
    port.served(true);
    v = boot.v;
    text = boot.text;
    managed = boot.managed;
    role = boot.role === 'owner' || boot.role === 'editor' || boot.role === 'viewer' || boot.role === 'show' ? boot.role : null;
    bootHello = boot.hello ?? null;
  } else {
    const response = await fetchPage(handover);
    if (response.status === 409) {
      location.replace(pageLink() + location.hash);
      return new Promise(() => {});
    }
    v = response.headers.get('x-session-version');
    if (!response.ok) return loadAgain(handover, 'This page cannot join the session', `The edit command answered ${response.status}. Load the page again, or open the address that the host shared.`);
    const served = response.headers.has('x-edit-command');
    port.served(served);
    if (!v) {
      const dialog = handover.dialog({
        title: served ? 'This page is not the deck of the session' : 'This page is not served by an edit command',
        text: served
          ? 'In a session, index.html of the talk folder is edited. This deck is edited without a session.'
          : 'The deck is edited without a session. Double-click run-macos.command (macOS), run-windows.cmd (Windows), or run-linux.sh (Linux) in the talk folder, or run node theme/edit.mjs there, and open the address that it prints.',
        buttons: [{ label: 'OK', value: 'ok', primary: true }],
      });
      void dialog.open().then(() => dialog.el.remove());
      return false;
    }
    text = await response.text();
    managed = response.headers.get('x-slides-managed') === '1';
    const header = response.headers.get('x-slides-role') as Role | null;
    role = header === 'owner' || header === 'editor' || header === 'viewer' || header === 'show' ? header : null;
  }
  const readOnly = managed && role !== null && !canEdit(role);
  if (readOnly) port.viewOnly();
  port.begin();
  app.files.open(text);
  const client = new Client(handover);
  client.managed = managed;
  client.role = role;
  port.managed(managed);
  if (readOnly) {
    document.documentElement.classList.add('beeson-viewer');
    const refuse = (ev: Event) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (target?.closest('.beeson-session-comments, dialog, input, textarea')) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };
    for (const type of ['beforeinput', 'cut', 'paste', 'drop']) window.addEventListener(type, refuse, true);
  }
  current = client;
  for (const install of PARTS) install(client);
  port.figures({ state: () => client.figures, token: () => client.token, on: (fn) => void client.on('figures', fn) });
  void restore(client)
    .then((kept) => join(client, text, v, kept, bootHello))
    .catch((e) => app.fail(e));
  return true;
}

const entry: Entry & { client(): Client | null; rename: typeof rename; presence(): ReturnType<typeof presenceOf> | null; follow: typeof followOf; toasts: typeof timing } = {
  start,
  client: () => current,
  rename,
  presence: () => (current && presenceOf(current)) ?? null,
  follow: followOf,
  toasts: timing,
};
(window as { BeesonSession?: Entry }).BeesonSession = entry;
