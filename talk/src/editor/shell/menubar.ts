import type { App, Warning } from '../app.ts';
import { fileName } from '../file/files.ts';
import { keepFocus } from '../inspector/controls.ts';
import { sentences } from '../text/sentences.ts';
import { injectStyle, make, PHONE, wire } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { closeMenus, menuItems, openMenu, type MenuItem } from '../ui/menu.ts';
import { hostBar, shownMenus } from './menu-data.ts';

const MIN_STATE = 96;

const CSS = `
.beeson-edit-titlebar { display: grid; grid-template-columns: minmax(0, 1fr) max-content minmax(max-content, 1fr); align-items: center; column-gap: 12px; height: var(--ed-top-row); padding: 0 10px; box-sizing: border-box; font: 13px/1 var(--ed-font); color: var(--ed-text); user-select: none; -webkit-user-select: none; }
.beeson-edit-titlebar .lead { display: flex; align-items: center; gap: 8px; min-width: 0; }
.beeson-edit-menubar { flex: none; display: flex; }
.beeson-edit-titlebar button { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 34px; height: 34px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: inherit; font: 500 13px/1 var(--ed-font); cursor: default; white-space: nowrap; }
.beeson-edit-titlebar button::after { content: ''; position: absolute; inset: -5px 0; }
.beeson-edit-titlebar button:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-titlebar button:is([aria-expanded="true"], [aria-pressed="true"]) { background: var(--ed-pressed); }
.beeson-edit-titlebar button:disabled { color: var(--ed-faint); }
.beeson-edit-titlebar button[hidden] { display: none; }
.beeson-edit-titlebar button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-titlebar .doc { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; column-gap: 12px; height: 20px; overflow: hidden; line-height: 20px; white-space: nowrap; }
.beeson-edit-titlebar .file { flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.beeson-edit-titlebar .state { flex: 1 1 ${MIN_STATE}px; min-width: ${MIN_STATE}px; overflow: hidden; text-overflow: ellipsis; color: var(--ed-muted); font-size: 12px; }
.beeson-edit-titlebar .file:empty + .state { display: none; }
.beeson-edit-titlebar .state.warn { color: var(--ed-guide); }
.beeson-edit-titlebar .right { display: flex; justify-content: flex-end; align-items: center; gap: 4px; }
.beeson-edit-titlebar .people { display: flex; align-items: center; gap: 4px; }
.beeson-edit-titlebar .people:empty { display: none; }
.beeson-edit-titlebar button.which { color: var(--ed-guide); }
@media ${PHONE} {
  .beeson-edit-titlebar { grid-template-columns: minmax(0, 1fr) max-content; column-gap: 8px; padding: 0 6px; }
  .beeson-edit-titlebar button { min-width: 40px; height: 40px; }
  .beeson-edit-titlebar .state { position: absolute; width: 1px; min-width: 0; height: 1px; clip-path: inset(50%); }
}
.beeson-edit-note { grid-area: canvas; align-self: end; justify-self: center; position: relative; z-index: 56; display: flex; align-items: flex-start; max-width: min(720px, calc(100% - 16px)); max-height: 30%; margin: 0 8px 4px; box-sizing: border-box; border: 1px solid var(--ed-menu-line); border-radius: 8px; background: var(--ed-menu); color: var(--ed-guide); font: 12px/1.35 var(--ed-font); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2); }
.beeson-edit-note > span { min-width: 0; max-height: 100%; padding: 8px 0 8px 10px; box-sizing: border-box; align-self: stretch; overflow-y: auto; overflow-wrap: anywhere; }
.beeson-edit-note button.close { flex: none; order: 1; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-edit-note button.close:hover { background: var(--ed-hover); }
.beeson-edit-note button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-note[hidden] { display: none; }
`;

const HOME = 'app.home';

export function install(app: App): void {
  injectStyle('menubar', CSS);
  const row = make('div', 'beeson-edit-titlebar');
  const bar = make('div', 'beeson-edit-menubar');
  const menu = make('button');
  menu.type = 'button';
  menu.title = 'Menus';
  menu.setAttribute('aria-label', 'Menus');
  menu.setAttribute('aria-haspopup', 'menu');
  menu.setAttribute('aria-expanded', 'false');
  menu.append(icon('menu'));
  bar.append(menu);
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
  which.append(icon('warning', 16));
  right.append(which, make('div', 'people'));
  const lead = make('div', 'lead');
  const home = make('button');
  home.type = 'button';
  home.hidden = true;
  home.append(icon('home'));
  lead.append(hostBar() ? home : bar);
  lead.append(doc);
  row.append(lead, right);

  const show = (keyboard: boolean) => {
    const home: MenuItem[] = app.commands.get(HOME) ? [{ command: HOME }, { rule: true }] : [];
    const filled = new Set(app.commands.list().map((c) => c.menu?.bar));
    const menus = shownMenus().map((name): MenuItem => ({ label: name, items: () => menuItems(app, name), disabled: !filled.has(name) }));
    openMenu(app, [{ search: { bars: shownMenus() } }, ...home, ...menus], { anchor: menu.getBoundingClientRect(), placement: 'below', owner: menu, keyboard, label: 'Menus', className: 'main' });
  };
  menu.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    if (menu.getAttribute('aria-expanded') === 'true') closeMenus();
    else show(false);
  });
  menu.addEventListener('click', (ev) => {
    if (ev.detail === 0) show(true);
  });
  menu.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    show(true);
  });

  const isCut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;
  const isRead = () => stateEl.getClientRects().length > 0 && stateEl.offsetTop === fileEl.offsetTop && !isCut(stateEl);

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
    const read = !!app.pairing && isRead();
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
  wire(home, () => app.commands.run(HOME), fail);
  wire(which, () => app.files.showProblems(), fail);
  keepFocus(shut);
  wire(shut, close, fail);
  app.listen('report', () => {
    fileEl.textContent = app.title ?? app.handle?.name ?? fileName();
    home.hidden = !app.commands.get(HOME);
    home.title = app.commands.label(HOME);
    home.setAttribute('aria-label', home.title);
    which.hidden = !app.pairing?.problems.length;
    stateEl.setAttribute('aria-live', app.session?.warning ? 'off' : 'polite');
    stateEl.textContent = app.line.state;
    stateEl.classList.toggle('warn', app.line.lasting.length > 0 || !!app.session?.warning);
    stateEl.title = app.line.title || (isCut(stateEl) ? app.line.state : '');
    warn();
  });
  new ResizeObserver(warn).observe(row);
  const header = document.querySelector('.beeson-edit-header');
  if (header) header.prepend(row);
  else document.body.append(row);
  document.body.append(note);
}
