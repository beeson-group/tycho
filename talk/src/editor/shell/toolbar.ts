import type { App } from '../app.ts';
import type { Command } from '../commands.ts';
import { onSlides } from '../commands/slide.ts';
import { entering } from '../inspector/controls.ts';
import { injectStyle, make, PHONE, wire } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { closeMenus, commandKeys, menuItems, openMenu } from '../ui/menu.ts';

const CSS = `
.beeson-edit-top { display: flex; align-items: center; gap: 2px; }
.beeson-edit-top .group { display: flex; align-items: center; gap: 2px; }
.beeson-edit-top .group + .group::before { content: ''; flex: none; width: 1px; height: 18px; margin: 0 6px; background: var(--ed-line); }
.beeson-edit-top button .arrow { display: flex; }
.beeson-edit-top button[aria-expanded="true"] .arrow svg { transform: rotate(90deg); }
.beeson-edit-top button.insert { padding: 0 9px; }
.beeson-edit-titlebar button.present { height: 32px; margin-left: 4px; padding: 0 12px 0 10px; background: var(--ed-ink); color: var(--ed-on-ink); font-weight: 600; }
.beeson-edit-titlebar button.present:not(:disabled):is(:hover, [aria-pressed="true"]) { background: color-mix(in srgb, var(--ed-ink) 85%, var(--ed-panel)); }
.beeson-edit-titlebar button.present:disabled { opacity: 0.4; }
@media (max-width: 819.98px) {
  .beeson-edit-titlebar button.present { min-width: 34px; padding: 0; }
  .beeson-edit-titlebar button.present .label, .beeson-edit-titlebar .beeson-edit-top button.insert .label { display: none; }
}
@media ${PHONE} {
  .beeson-edit-titlebar button.present { min-width: 40px; height: 40px; margin: 0; background: transparent; color: inherit; }
  .beeson-edit-bottom .beeson-edit-top { flex: 1; justify-content: center; }
  .beeson-edit-bottom .beeson-edit-top .group, .beeson-edit-bottom .beeson-edit-top { gap: 4px; }
  .beeson-edit-bottom .beeson-edit-top .group + .group::before, .beeson-edit-bottom .beeson-edit-top button.direct { display: none; }
}
`;

export function install(app: App): void {
  injectStyle('toolbar', CSS);
  const top = make('div', 'beeson-edit-top');
  top.setAttribute('role', 'toolbar');
  top.setAttribute('aria-label', 'Toolbar');
  const fail = (e: unknown) => app.fail(e);
  const shown: { c: Command; el: HTMLButtonElement }[] = [];

  const button = (c: Command, labelled = false): HTMLButtonElement => {
    const b = make('button');
    b.type = 'button';
    b.dataset.command = c.id;
    const label = c.toolbar!.label ?? app.commands.label(c.id);
    b.setAttribute('aria-label', label);
    b.append(icon(c.toolbar!.icon, labelled ? 16 : 20));
    if (labelled) b.append(make('span', 'label', label));
    const kept = (a: Element | null) => !!a && ((a as HTMLElement).isContentEditable || entering.has(a) || onSlides(app));
    if (c.toolbar!.group === 'history') b.addEventListener('mousedown', (ev) => void (kept(document.activeElement) && ev.preventDefault()));
    wire(b, () => app.commands.run(c.id), fail);
    shown.push({ c, el: b });
    return b;
  };

  const insert = make('button', 'insert');
  insert.type = 'button';
  insert.title = 'Insert';
  insert.setAttribute('aria-label', 'Insert');
  insert.setAttribute('aria-haspopup', 'menu');
  insert.setAttribute('aria-expanded', 'false');
  const arrow = make('span', 'arrow');
  arrow.append(icon('chevron-right', 14));
  insert.append(icon('media'), make('span', 'label', 'Insert'), arrow);
  const open = (keyboard: boolean) => openMenu(app, menuItems(app, 'Insert'), { anchor: insert.getBoundingClientRect(), placement: 'below', owner: insert, keyboard, label: 'Insert' });
  insert.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    if (insert.getAttribute('aria-expanded') === 'true') closeMenus();
    else open(false);
  });
  insert.addEventListener('click', (ev) => {
    if (ev.detail === 0) open(true);
  });

  for (const { group, commands } of app.commands.forToolbar()) {
    if (group === 'present') {
      for (const c of commands) {
        const b = button(c, true);
        b.classList.add('present');
        document.querySelector('.beeson-edit-titlebar .right')!.append(b);
      }
      continue;
    }
    const el = make('div', 'group');
    el.dataset.group = group;
    el.append(...commands.map((c) => button(c)));
    if (group === 'insert') {
      for (const b of el.children) b.classList.add('direct');
      el.append(insert);
    }
    top.append(el);
  }

  const items = (): HTMLButtonElement[] => [...top.querySelectorAll('button')].filter((b) => !b.disabled && b.checkVisibility());
  const rove = (to: HTMLButtonElement) => {
    for (const b of items()) b.tabIndex = b === to ? 0 : -1;
  };

  function update(): void {
    for (const { c, el } of shown) {
      const s = app.commands.state(c.id);
      el.disabled = !s.enabled;
      const keys = commandKeys(c, app.platform);
      el.title = keys ? `${s.label} (${keys})` : s.label;
      if (s.checked === null) el.removeAttribute('aria-pressed');
      else el.setAttribute('aria-pressed', String(s.checked));
    }
    insert.disabled = app.readOnly;
    const stops = items();
    const stop = stops.find((b) => b.tabIndex === 0) ?? stops[0];
    if (stop) rove(stop);
  }

  top.addEventListener('keydown', (ev) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowRight: (at + 1) % list.length, ArrowLeft: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[ev.key];
    if (at < 0 || to === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    rove(list[to]);
    list[to].focus();
  });
  top.addEventListener('focusin', (ev) => {
    if (ev.target instanceof HTMLButtonElement && items().includes(ev.target)) rove(ev.target);
  });

  app.listen('history', update);
  app.listen('report', update);
  app.onRefresh(['content', 'selection', 'slide', 'structure', 'layout'], update);
  for (const type of ['keyup', 'pointerup']) window.addEventListener(type, () => requestAnimationFrame(update), true);

  const narrow = matchMedia(PHONE);
  const place = () => {
    if (narrow.matches) document.querySelector('.beeson-edit-bottom .count')!.after(top);
    else document.querySelector('.beeson-edit-titlebar .lead')!.after(top);
  };
  narrow.addEventListener('change', place);
  place();
  update();
}
