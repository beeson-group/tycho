import type { MenuItem, OpenMenu } from '../../editor/ui/menu.ts';
import { nameKey, type AgentInfo, type Person } from '../protocol.ts';
import type { Client } from './client.ts';
import { fitClass, make, style } from './dom.ts';
import { askTaken, claimOnReload, initials, nameField, rename } from './join.ts';
import { toneOf } from './labels.ts';

export { initials };

export type Someone = { person: string; name: string; color: number; host: boolean; pages: Person[]; agent?: AgentInfo };

export type Badge = { initials: string; tone: string; ink: string };

const HOLD = 500;
const SLOP = 10;
const HERE = typeof document === 'undefined' ? '' : ((document.currentScript as HTMLScriptElement | null)?.src ?? '');
const OTHERS = 4;
const OTHERS_NARROW = 2;
const SAY_GAP = 1000;
const SAID = 8;

const CSS = `
.beeson-session-people { display: inline-flex; align-items: center; gap: 10px; flex: none; }
.beeson-edit-titlebar .right button.beeson-session-avatar { position: relative; justify-content: center; width: 22px; min-width: 22px; padding: 0; border-radius: 11px; background: var(--tone); color: var(--ink); font: 600 11px/1 var(--ed-font); letter-spacing: -0.2px; -webkit-touch-callout: none; touch-action: manipulation; }
.beeson-edit-titlebar .right button.beeson-session-avatar.long { font-size: 9px; letter-spacing: -0.3px; }
.beeson-edit-titlebar .right button.beeson-session-avatar:hover { background: var(--tone); filter: brightness(1.08); }
.beeson-edit-titlebar .right button.beeson-session-avatar.more { width: auto; padding: 0 6px; background: var(--ed-pressed); color: var(--ed-text); }
.beeson-edit-titlebar .right button.beeson-session-avatar.me { box-shadow: 0 0 0 1.5px var(--ed-bg), 0 0 0 3px var(--tone); }
.beeson-edit-titlebar .right button.beeson-session-avatar.agent { background: var(--ed-panel, #2c2c2e); color: var(--ed-text, #f5f5f7); border: 1px solid var(--ed-line, rgba(255,255,255,0.2)); }
.beeson-edit-titlebar .right button.beeson-session-avatar.agent .agent-glyph { width: 13px; height: 13px; display: block; filter: invert(1); }
html[data-theme="light"] .beeson-edit-titlebar .right button.beeson-session-avatar.agent .agent-glyph { filter: none; }
.beeson-edit-titlebar .right button.beeson-session-avatar.agent .agent-owner-dot { position: absolute; right: -2px; bottom: -2px; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); box-shadow: 0 0 0 1.5px var(--ed-bg); }
.beeson-edit-titlebar .right button.beeson-session-avatar:focus-visible { outline-offset: 3px; }
.beeson-edit-titlebar .right button.beeson-session-avatar::after { content: ''; position: absolute; inset: -5px; }
.beeson-edit-titlebar .right button.beeson-session-avatar.more[data-fit="narrow"] { display: none; }
.beeson-edit-titlebar.narrow .right button.beeson-session-avatar.more[data-fit="wide"], .beeson-edit-titlebar.narrow .right button.beeson-session-avatar.extra { display: none; }
.beeson-edit-titlebar.narrow .right button.beeson-session-avatar.more[data-fit="narrow"] { display: inline-flex; }
.beeson-edit-titlebar.beeson-session-bar.narrow { grid-template-columns: minmax(0, 1fr); grid-template-rows: 28px auto; height: auto; overflow: visible; }
.beeson-edit-titlebar.beeson-session-bar.narrow .doc { display: none; }
.beeson-edit-titlebar.beeson-session-bar.narrow .beeson-edit-menubar { min-width: 0; overflow-x: auto; scrollbar-width: none; }
.beeson-edit-titlebar.beeson-session-bar.narrow .beeson-edit-menubar::-webkit-scrollbar { display: none; }
.beeson-edit-titlebar.beeson-session-bar.narrow .right { grid-row: 2; min-width: 0; flex-wrap: wrap; padding: 7px 0; }
.beeson-edit-titlebar.beeson-session-bar.narrow .right button.beeson-session-state { flex: 0 1 auto; min-width: 32px; line-height: normal; }
.beeson-edit-titlebar.beeson-session-bar.narrow .right button.beeson-session-state .name { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.beeson-session-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;

const morePeople = (n: number) => `${n} more ${n === 1 ? 'person' : 'people'}`;

export const inkOf = (color: number): string => (((color % 4) + 4) % 4 === 2 ? '#fff' : '#1d1d1f');

export function everyone(client: Client): Someone[] {
  const out = new Map<string, Someone>();
  for (const page of client.people) {
    const one = out.get(page.person);
    if (one) {
      one.pages.push(page);
      one.host ||= page.host;
      if (page.agent) one.agent = page.agent;
    } else out.set(page.person, { person: page.person, name: page.name, color: page.color, host: page.host, pages: [page], ...(page.agent ? { agent: page.agent } : {}) });
  }
  return [...out.values()];
}

export function badge(client: Client, person: string): Badge {
  const present = everyone(client);
  const known = present.find((p) => p.person === person) ?? client.known.find((p) => p.person === person);
  const name = known?.name ?? (person === client.person ? client.name : '');
  const color = known?.color ?? (person === client.person ? client.color : 0);
  let letters = initials(name) || '?';
  const twins = present.filter((p) => p.color === color && initials(p.name) === initials(name));
  const at = twins.findIndex((p) => p.person === person);
  if (at > 0) letters += String(at + 1);
  return { initials: letters, tone: toneOf(color), ink: inkOf(color) };
}

export function disc(client: Client, person: string, size = 22): HTMLElement {
  const b = badge(client, person);
  const el = make('span', 'beeson-session-disc', b.initials);
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = `display: inline-grid; place-items: center; flex: none; width: ${size}px; height: ${size}px; border-radius: 50%; background: ${b.tone}; color: ${b.ink}; font: 600 ${b.initials.length > 2 ? 9 : 11}px/1 var(--ed-font, system-ui); letter-spacing: -0.2px;`;
  return el;
}

const extras: ((someone: Someone) => MenuItem[])[] = [];

export function addPersonItems(fn: (someone: Someone) => MenuItem[]): void {
  extras.push(fn);
}

export function personItems(someone: Someone): MenuItem[] {
  return [{ note: someone.name }, ...extras.flatMap((fn) => fn(someone))];
}

let press: ((person: string) => void) | null = null;

export function onPersonPress(fn: ((person: string) => void) | null): void {
  press = fn;
}

let openOwner: HTMLElement | null = null;
let openMenu: OpenMenu | null = null;

function showMenu(client: Client, owner: HTMLElement, items: () => MenuItem[], keyboard: boolean): void {
  const menu = client.shell.menu(items(), {
    anchor: owner.getBoundingClientRect(),
    placement: 'below',
    owner,
    keyboard,
    label: owner.getAttribute('aria-label') ?? undefined,
    className: 'beeson-session-avatar-menu',
    onClose: () => {
      if (openMenu === menu) openMenu = openOwner = null;
    },
  });
  openMenu = menu;
  openOwner = owner;
}

export function wireMenu(client: Client, owner: HTMLElement, items: () => MenuItem[], act?: () => void): void {
  if (!act) {
    owner.setAttribute('aria-haspopup', 'menu');
    owner.setAttribute('aria-expanded', 'false');
  }
  const isOpen = () => openOwner === owner && !!openMenu;
  const toggle = (keyboard: boolean) => {
    if (isOpen()) openMenu!.close();
    else showMenu(client, owner, items, keyboard);
  };
  let pointer = '';
  let timer = 0;
  let held = false;
  let from: { x: number; y: number } | null = null;
  const stop = () => {
    clearTimeout(timer);
    from = null;
  };
  owner.addEventListener('pointerdown', (ev) => {
    pointer = ev.pointerType;
    if (ev.pointerType === 'mouse') {
      if (ev.button !== 0) return;
      ev.preventDefault();
      if (!act) toggle(false);
      return;
    }
    held = false;
    from = { x: ev.clientX, y: ev.clientY };
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      from = null;
      held = true;
      if (!isOpen()) showMenu(client, owner, items, false);
    }, HOLD);
  });
  owner.addEventListener('pointermove', (ev) => {
    if (from && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > SLOP) stop();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) owner.addEventListener(type, stop);
  owner.addEventListener('click', (ev) => {
    if (ev.detail === 0) return act ? act() : toggle(true);
    if (pointer === 'mouse') return act?.();
    if (held) {
      held = false;
      return;
    }
    if (act) act();
    else toggle(false);
  });
  owner.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!isOpen()) showMenu(client, owner, items, false);
  });
  owner.addEventListener('keydown', (ev) => {
    const menuKey = ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey);
    if (act && !menuKey && (ev.key === 'Enter' || ev.key === ' ')) return;
    if (!(menuKey || ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown')) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!isOpen()) showMenu(client, owner, items, true);
  });
}

async function changeName(client: Client): Promise<void> {
  const field = nameField(client.name);
  field.swatch.style.setProperty('--tone', toneOf(client.color));
  field.swatch.style.setProperty('--ink', inkOf(client.color));
  const dialog = client.shell.dialog({
    title: 'Change your name',
    text: 'The others see this name on your avatar, your edits, and your comments.',
    body: field.body,
    className: `beeson-session-rename ${fitClass()}`,
    stay: ['change'],
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Change name', value: 'change', primary: true },
    ],
    onButton: (value) => {
      if (value === 'change') void submit();
    },
  });
  const change = dialog.buttons.get('change')!;
  const submit = async () => {
    const name = field.input.value;
    if (!name.trim()) {
      field.note.textContent = 'Type a name first.';
      field.input.focus();
      return;
    }
    change.disabled = true;
    try {
      if ((await rename(client, name)) === 'renamed') {
        dialog.close('change');
        return;
      }
      const holder = client.known.find((p) => nameKey(p.name) === nameKey(name))?.name ?? name.trim();
      if (await askTaken(client, holder)) {
        claimOnReload(holder);
        await Promise.race([client.flush().catch(() => {}), new Promise((done) => setTimeout(done, 2000))]);
        location.reload();
        return;
      }
      field.note.textContent = '';
    } catch (e) {
      field.note.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      change.disabled = false;
    }
    field.input.focus();
    field.input.select();
  };
  const opened = dialog.open();
  field.input.select();
  const off = client.on('state', () => client.connection === 'ended' && dialog.close('cancel'));
  await opened;
  off();
  dialog.el.remove();
}

let leaving = false;

export const isLeaving = (): boolean => leaving;

async function leave(client: Client): Promise<void> {
  if (leaving) return;
  leaving = true;
  client.emit('state');
  await Promise.race([client.flush().catch(() => {}), new Promise((done) => setTimeout(done, 2000))]);
  if (client.ended) return;
  const acked = client.acked();
  const text = client.port.text();
  client.leave();
  const lines = ['The deck stays open in this page, and your changes no longer reach the others.'];
  if (!acked) lines.push('Your last changes did not reach the host.');
  const dialog = client.shell.dialog({
    title: 'You left the session',
    text: lines.join(' '),
    className: `beeson-session-left ${fitClass()}`,
    buttons: [
      { label: 'Download a copy', value: 'download' },
      { label: 'Close', value: 'close' },
      { label: 'Join again', value: 'join', primary: true },
    ],
    stay: ['download'],
    onButton: (value) => {
      if (value === 'download') client.shell.download(text);
      if (value !== 'join') return;
      client.app.dirty = false;
      location.reload();
    },
  });
  void dialog.open('join').then((value) => value !== 'join' && dialog.el.remove());
}

export function install(client: Client): void {
  style('people', CSS);
  const bar = client.shell.bar;
  const row = bar.closest('.beeson-edit-titlebar');
  row?.classList.add('beeson-session-bar');
  const box = make('span', 'beeson-session-people');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'People in this session');
  bar.insertBefore(box, bar.querySelector('.beeson-session-state'));
  const region = () => {
    const el = make('div', 'beeson-session-live');
    el.setAttribute('role', 'status');
    return el;
  };
  const live = region();
  document.body.append(live);
  const modals: HTMLDialogElement[] = [];
  const opened = new MutationObserver((records) => {
    for (const { target: d } of records) {
      if (!(d instanceof HTMLDialogElement)) continue;
      modals.splice(modals.indexOf(d) >>> 0, 1);
      if (!d.open || !d.matches(':modal')) continue;
      modals.push(d);
      if (!d.querySelector(':scope > .beeson-session-live')) d.append(region());
    }
  });
  opened.observe(document.body, { subtree: true, attributeFilter: ['open'] });

  const avatars = new Map<string, HTMLButtonElement>();
  const avatar = (person: string): HTMLButtonElement => {
    let b = avatars.get(person);
    if (!b) {
      const el = (b = make('button', 'beeson-session-avatar'));
      el.type = 'button';
      el.dataset.person = person;
      wireMenu(client, el, () => {
        if (person === client.person) return ownItems();
        const someone = everyone(client).find((p) => p.person === person);
        return someone ? personItems(someone) : [];
      }, press && person !== client.person ? () => press?.(person) : undefined);
      avatars.set(person, el);
    }
    return b;
  };
  const more = (fit: 'wide' | 'narrow'): HTMLButtonElement => {
    const b = make('button', 'beeson-session-avatar more');
    b.type = 'button';
    b.dataset.fit = fit;
    wireMenu(client, b, () => {
      const shown = fit === 'wide' ? OTHERS : OTHERS_NARROW;
      return others().slice(shown).map((p) => ({ label: p.name, items: () => personItems(p) }));
    });
    return b;
  };
  const moreWide = more('wide');
  const moreNarrow = more('narrow');
  const ownItems = (): MenuItem[] => [
    { note: client.name },
    { label: 'Change Name…', run: () => void changeName(client).catch((e) => client.app.fail(e)) },
    ...(client.host || leaving ? [] : [{ label: 'Leave Session', run: () => void leave(client) }]),
  ];
  const others = () => everyone(client).filter((p) => p.person !== client.person);

  let said: string[] = [];
  let saidAt = 0;
  const say = (lines: string[]) => {
    const now = performance.now();
    said = (now - saidAt < SAY_GAP ? [...said, ...lines] : lines).slice(-SAID);
    saidAt = now;
    const top = modals.filter((d) => d.isConnected && d.open).at(-1)?.querySelector<HTMLElement>(':scope > .beeson-session-live') ?? live;
    for (const el of document.querySelectorAll<HTMLElement>('.beeson-session-live')) if (el !== top) el.textContent = '';
    top.textContent = said.join(' ');
  };

  let seen: Map<string, string> | null = null;
  const announce = (all: Someone[]) => {
    const now = new Map(all.filter((p) => p.person !== client.person).map((p) => [p.person, p.name]));
    if (seen) {
      const lines: string[] = [];
      for (const [person, name] of now) if (!seen.has(person)) lines.push(`${name} joined the session.`);
      for (const [person, name] of seen) if (!now.has(person)) lines.push(`${name} left the session.`);
      if (lines.length) say(lines);
    }
    seen = now;
  };

  const paint = (b: HTMLButtonElement, person: string, name: string, label: string, agent?: AgentInfo) => {
    const look = badge(client, person);
    b.classList.toggle('agent', !!agent);
    if (agent) {
      const icon = agent.vendor === 'anthropic' || agent.vendor === 'openai' || agent.vendor === 'google' ? agent.vendor : 'agent';
      const sig = `${icon}:${agent.ownerColor}`;
      if (b.dataset.agentSig !== sig) {
        b.dataset.agentSig = sig;
        const img = make('img', 'agent-glyph') as HTMLImageElement;
        img.src = HERE ? new URL(`vendor/agent-icons/${icon}.svg`, HERE).href : `theme/vendor/agent-icons/${icon}.svg`;
        img.alt = '';
        const dot = make('span', 'agent-owner-dot');
        b.replaceChildren(img, dot);
      }
      const full = `${agent.model} · ${agent.harness} · ${agent.owner} · ${agent.phase}`;
      b.style.setProperty('--tone', toneOf(agent.ownerColor));
      b.style.setProperty('--ink', inkOf(agent.ownerColor));
      b.setAttribute('aria-label', full);
      b.title = full;
      return;
    }
    delete b.dataset.agentSig;
    if (b.textContent !== look.initials) b.textContent = look.initials;
    b.classList.toggle('long', look.initials.length > 2);
    b.style.setProperty('--tone', look.tone);
    b.style.setProperty('--ink', look.ink);
    b.setAttribute('aria-label', label);
    b.title = name;
  };

  const draw = () => {
    if (client.connection === 'ended') return teardown();
    if (!client.person) return;
    const all = everyone(client);
    announce(all);
    const rest = all.filter((p) => p.person !== client.person);
    const list: HTMLButtonElement[] = [];
    rest.slice(0, OTHERS).forEach((p, i) => {
      const b = avatar(p.person);
      paint(b, p.person, p.name, p.name, p.agent);
      b.classList.toggle('extra', i >= OTHERS_NARROW);
      list.push(b);
    });
    if (rest.length > OTHERS_NARROW) {
      moreNarrow.textContent = `+${rest.length - OTHERS_NARROW}`;
      moreNarrow.setAttribute('aria-label', morePeople(rest.length - OTHERS_NARROW));
      list.push(moreNarrow);
    }
    if (rest.length > OTHERS) {
      moreWide.textContent = `+${rest.length - OTHERS}`;
      moreWide.setAttribute('aria-label', morePeople(rest.length - OTHERS));
      list.push(moreWide);
    }
    const me = avatar(client.person);
    paint(me, client.person, client.name, `${client.name}, you`);
    me.classList.add('me');
    list.push(me);
    for (const el of [...box.children]) if (!list.includes(el as HTMLButtonElement)) el.remove();
    list.forEach((el, i) => {
      if (box.children[i] !== el) box.insertBefore(el, box.children[i] ?? null);
    });
    for (const [person, el] of avatars) if (!el.isConnected) avatars.delete(person);
  };

  const watch = new ResizeObserver(() => client.app.report());
  watch.observe(bar);

  let done = false;
  const teardown = () => {
    if (done) return;
    done = true;
    watch.disconnect();
    opened.disconnect();
    if (openOwner && box.contains(openOwner)) openMenu?.close();
    box.remove();
    for (const el of document.querySelectorAll('.beeson-session-live')) el.remove();
    row?.classList.remove('beeson-session-bar');
    client.app.report();
  };
  client.on('people', draw);
  client.on('known', draw);
  client.on('me', draw);
  client.on('state', () => client.connection === 'ended' && teardown());
  draw();
}
