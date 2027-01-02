import type { App, Warning } from '../app.ts';
import { canWrite, fileName } from '../file/files.ts';
import { keepFocus } from '../inspector/controls.ts';
import { sentences } from '../text/sentences.ts';
import { injectStyle, make, wire } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { closeMenus, menuOpen, openMenu, type MenuItem, type OpenMenu } from '../ui/menu.ts';
import { shownMenus, hostBar, menuOf, type BarEntry } from './menu-data.ts';
import { inSession, PEOPLE_H, TITLE_H, TWO_ROWS } from './places.ts';

const MIN_TITLE = 40;
const MIN_STATE = 120;
const GAP = 12;
const BUTTON_H = 22;

const CSS = `
.beeson-edit-titlebar { display: grid; grid-template-columns: minmax(max-content, 1fr) minmax(0, max-content) minmax(max-content, 1fr); align-items: center; column-gap: ${GAP}px; height: ${TITLE_H}px; padding: 0 8px 0 6px; box-sizing: border-box; font: 13px/1 var(--ed-font); color: var(--ed-text); user-select: none; -webkit-user-select: none; }
.beeson-edit-titlebar .lead { display: flex; align-items: center; gap: 4px; min-width: 0; }
.beeson-edit-menubar { display: flex; align-items: center; }
.beeson-edit-menubar [role=menuitem] { height: 22px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: inherit; font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-menubar [role=menuitem]:first-child { font-weight: 600; }
.beeson-edit-menubar [role=menuitem]:hover, .beeson-edit-menubar [role=menuitem][aria-expanded="true"] { background: var(--ed-pressed); }
.beeson-edit-menubar [role=menuitem][aria-disabled="true"] { color: var(--ed-faint); }
.beeson-edit-menubar [role=menuitem]:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-titlebar .doc { position: relative; min-width: 0; display: flex; white-space: nowrap; line-height: normal; }
.beeson-edit-titlebar .file { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.beeson-edit-titlebar .doc.tight .state { display: none; }
.beeson-edit-titlebar .doc.gone { visibility: hidden; }
.beeson-edit-titlebar .state { position: absolute; top: 0; left: calc(100% + ${GAP}px); overflow: hidden; text-overflow: ellipsis; color: var(--ed-muted); }
.beeson-edit-titlebar .file:empty + .state { display: none; }
.beeson-edit-titlebar .state.warn { color: var(--ed-guide); }
.beeson-edit-titlebar .right { display: flex; justify-content: flex-end; align-items: center; gap: 10px; }
.beeson-edit-titlebar .right button { display: inline-flex; align-items: center; gap: 6px; height: ${BUTTON_H}px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: inherit; font: 12px/1 var(--ed-font); cursor: default; white-space: nowrap; }
.beeson-edit-titlebar .right button:hover { background: var(--ed-hover); }
.beeson-edit-titlebar .right button[hidden] { display: none; }
.beeson-edit-titlebar .right button:disabled { color: var(--ed-faint); }
.beeson-edit-titlebar .right button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-titlebar button.which { color: var(--ed-guide); }
.beeson-edit-titlebar .track { position: relative; width: 26px; height: 15px; border-radius: 8px; background: var(--ed-control-line); transition: background 120ms; }
.beeson-edit-titlebar .track::after { content: ''; position: absolute; top: 2px; left: 2px; width: 11px; height: 11px; border-radius: 50%; background: #fff; box-shadow: 0 0.5px 1.5px rgba(0, 0, 0, 0.3); transition: transform 120ms; }
.beeson-edit-titlebar button[aria-pressed="true"] .track { background: var(--ed-select); }
.beeson-edit-titlebar button[aria-pressed="true"] .track::after { transform: translateX(11px); }
html.beeson-in-session .beeson-edit-titlebar.narrow { grid-template-columns: minmax(0, 1fr); grid-template-rows: ${TITLE_H}px minmax(var(--ed-people-row), auto); height: auto; overflow: visible; }
html.beeson-in-session .beeson-edit-titlebar.narrow .doc { display: none; }
html.beeson-in-session .beeson-edit-titlebar.narrow .beeson-edit-menubar { min-width: 0; overflow-x: auto; scrollbar-width: none; }
html.beeson-in-session .beeson-edit-titlebar.narrow .beeson-edit-menubar::-webkit-scrollbar { display: none; }
html.beeson-in-session .beeson-edit-titlebar.narrow .right { grid-row: 2; min-width: 0; flex-wrap: wrap; padding: ${(PEOPLE_H - BUTTON_H) / 2}px 0; }
@media (max-width: 899px) { .beeson-edit-titlebar .doc .state { display: none; } }
.beeson-edit-titlebar.narrow { overflow: hidden; }
.beeson-edit-titlebar.narrow .beeson-edit-menubar [role=menuitem] { padding: 0 4px; }
.beeson-edit-titlebar.narrow .right .name { display: none; }
.beeson-edit-note { grid-area: canvas; align-self: end; justify-self: center; position: relative; z-index: 56; display: flex; align-items: flex-start; max-width: min(480px, calc(100% - 16px)); max-height: 30%; margin: 0 8px 8px; box-sizing: border-box; border: 1px solid var(--ed-menu-line); border-radius: 8px; background: var(--ed-menu); color: var(--ed-guide); font: 12px/1.35 var(--ed-font); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2); }
.beeson-edit-note > span { min-width: 0; max-height: 100%; padding: 8px 0 8px 10px; box-sizing: border-box; align-self: stretch; overflow-y: auto; overflow-wrap: anywhere; }
.beeson-edit-note button.close { flex: none; order: 1; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-edit-note button.close:hover { background: var(--ed-hover); }
.beeson-edit-note button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-note[hidden] { display: none; }
`;

const itemsOf = (entries: NonNullable<BarEntry['submenu']>): MenuItem[] => entries.map((e) => {
  if ('separator' in e) return { rule: true };
  if (e.submenu) return { label: e.label, items: itemsOf(e.submenu), disabled: !e.enabled };
  return { command: e.id, arg: e.arg, label: e.label, enabled: e.enabled, checked: e.checked };
});

export function install(app: App): void {
  injectStyle('menubar', CSS);
  const row = make('div', 'beeson-edit-titlebar');
  const bar = make('div', 'beeson-edit-menubar');
  bar.setAttribute('role', 'menubar');
  bar.setAttribute('aria-label', 'Menus');
  const doc = make('div', 'doc');
  const fileEl = make('span', 'file');
  const stateEl = make('span', 'state');
  stateEl.setAttribute('aria-live', 'polite');
  doc.append(fileEl, stateEl);
  const right = make('div', 'right');
  const which = make('button', 'which');
  which.type = 'button';
  which.title = 'List the texts that cannot be edited';
  which.setAttribute('aria-label', which.title);
  which.hidden = true;
  which.append(icon('warning', 14));
  const autosave = make('button', 'autosave');
  autosave.type = 'button';
  autosave.title = 'Save the edits into the file after each change';
  autosave.setAttribute('aria-label', 'Autosave');
  autosave.append(make('span', 'name', 'Autosave'), make('span', 'track'));
  if (!canWrite()) {
    autosave.disabled = true;
    autosave.title = 'Autosave is available where the file can be written in place, i.e. in Chrome or Edge';
  }
  right.append(which, autosave);
  const lead = make('div', 'lead');
  if (!hostBar()) lead.append(bar);
  row.append(lead, doc, right);

  const titles = shownMenus().map((name, i) => {
    const b = make('button', '', name);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', 'false');
    b.tabIndex = i === 0 ? 0 : -1;
    bar.append(b);
    return b;
  });

  let open: { title: HTMLButtonElement; menu: OpenMenu } | null = null;
  const empty = (name: string) => !app.commands.list().some((c) => c.menu?.bar === name);
  const dim = () => titles.forEach((t) => t.setAttribute('aria-disabled', String(empty(t.textContent ?? ''))));
  const rove = (to: HTMLButtonElement) => {
    for (const t of titles) t.tabIndex = t === to ? 0 : -1;
  };

  function show(title: HTMLButtonElement, keyboard: boolean): void {
    const name = title.textContent ?? '';
    rove(title);
    if (empty(name)) {
      closeMenus();
      if (keyboard) title.focus();
      return;
    }
    const help = name === 'Help';
    const items = itemsOf(menuOf(app, name).submenu);
    const menu = openMenu(app, help ? [{ search: { bars: shownMenus() } }, { rule: true }, ...items] : items, {
      anchor: title.getBoundingClientRect(),
      placement: 'below',
      owner: title,
      keyboard,
      label: name,
      className: help ? 'bar help' : 'bar',
      onClose: () => {
        if (open?.menu === menu) open = null;
      },
      onSibling: (step) => sibling(title, step, true),
    });
    open = { title, menu };
  }

  function sibling(from: HTMLButtonElement, step: 1 | -1, opening: boolean): void {
    let i = titles.indexOf(from);
    for (let n = 0; n < titles.length; n++) {
      i = (i + step + titles.length) % titles.length;
      if (!opening || !empty(titles[i].textContent ?? '')) break;
    }
    const to = titles[i];
    if (opening) show(to, true);
    else {
      rove(to);
      to.focus();
    }
  }

  for (const title of titles) {
    title.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (open?.title === title && menuOpen()) closeMenus();
      else show(title, false);
    });
    title.addEventListener('pointerenter', () => {
      if (open && open.title !== title && menuOpen()) show(title, false);
    });
    title.addEventListener('click', (ev) => {
      if (ev.detail === 0) show(title, true);
    });
    title.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') sibling(title, ev.key === 'ArrowRight' ? 1 : -1, false);
      else if (ev.key === 'Home' || ev.key === 'End') {
        const to = ev.key === 'Home' ? titles[0] : titles[titles.length - 1];
        rove(to);
        to.focus();
      } else if (ev.key === 'ArrowDown' || ev.key === 'Enter' || ev.key === ' ') show(title, true);
      else if (ev.key === 'Escape') title.blur();
      else return;
      ev.preventDefault();
      ev.stopPropagation();
    });
  }
  bar.addEventListener('focusin', dim);

  const isCut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;
  function fit(): void {
    doc.classList.remove('tight', 'gone');
    const two = inSession() && matchMedia(TWO_ROWS).matches;
    row.classList.toggle('narrow', two);
    if (two) return;
    const next = [...right.children].find((el) => el.getClientRects().length) ?? right;
    const room = next.getBoundingClientRect().left - doc.getBoundingClientRect().right - 2 * GAP;
    stateEl.style.maxWidth = `${Math.max(0, room)}px`;
    if (!isCut(fileEl) && room >= MIN_STATE) return;
    doc.classList.add('tight');
    if (isCut(fileEl) && doc.clientWidth < MIN_TITLE) doc.classList.add('gone');
    if (row.scrollWidth > row.clientWidth) row.classList.add('narrow');
  }

  const note = make('div', 'beeson-edit-note');
  note.setAttribute('aria-live', 'polite');
  note.hidden = true;
  const reason = make('span');
  const shut = make('button', 'close');
  shut.type = 'button';
  shut.title = 'Close';
  shut.setAttribute('aria-label', 'Close');
  shut.append(icon('close', 16));
  note.append(reason, shut);
  let closed = new Set<Warning['key']>();
  let told: Warning[] = [];
  function warn(): void {
    const { session, line } = app;
    const said = app.note?.warn ? app.note : null;
    const all = [session?.warning, said && { key: said, text: said.text }, ...line.lasting].filter((w) => !!w);
    closed = new Set(all.map((w) => w.key).filter((k) => closed.has(k)));
    const read = !!app.pairing && stateEl.getClientRects().length > 0 && !isCut(stateEl);
    told = all.filter((w) => !closed.has(w.key) && !(read && line.lasting.includes(w)));
    const text = sentences(told.map((w) => w.text));
    note.hidden = !text;
    note.classList.toggle('own', !!session?.warning && told.includes(session.warning));
    if (text && reason.textContent !== text) reason.textContent = text;
  }
  function close(): void {
    for (const w of told) closed.add(w.key);
    if (app.note?.warn && app.pairing) app.note = null;
    app.report();
  }

  const fail = (e: unknown) => app.fail(e);
  wire(which, () => app.files.showProblems(), fail);
  wire(autosave, () => app.commands.run('file.autosave'), fail);
  keepFocus(shut);
  wire(shut, close, fail);
  app.listen('report', () => {
    fileEl.textContent = app.title ?? app.handle?.name ?? fileName();
    autosave.hidden = !!app.session;
    autosave.setAttribute('aria-pressed', String(app.autosave));
    autosave.classList.toggle('on', app.autosave);
    which.hidden = !app.pairing?.problems.length;
    stateEl.setAttribute('aria-live', app.session?.warning ? 'off' : 'polite');
    stateEl.textContent = app.line.state;
    stateEl.classList.toggle('warn', app.line.lasting.length > 0 || !!app.session?.warning);
    fit();
    stateEl.title = app.line.title || (isCut(stateEl) ? app.line.state : '');
    warn();
  });
  new ResizeObserver(() => {
    fit();
    warn();
  }).observe(row);
  app.onRefresh(['content', 'selection', 'slide', 'structure', 'layout'], dim);
  const header = document.querySelector('.beeson-edit-header');
  if (header) header.prepend(row);
  else document.body.append(row);
  document.body.append(note);
}
