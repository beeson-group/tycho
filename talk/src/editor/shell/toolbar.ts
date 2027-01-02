import type { App } from '../app.ts';
import type { Command } from '../commands.ts';
import { onSlides } from '../commands/slide.ts';
import { entering } from '../inspector/controls.ts';
import { injectStyle, make, wire } from '../ui/dom.ts';
import { icon, itemIcon } from '../ui/icons.ts';
import { playing } from '../commands/preview.ts';
import { closeMenus, commandKeys, menuItems, openMenu, splitButton, type MenuItem } from '../ui/menu.ts';
import { ZOOMS } from './canvas.ts';
import { TOOLBAR_H } from './places.ts';

const POPUPS = new Set(['toolbar.zoom']);
const percent = (z: number) => `${Math.round(z * 100)}%`;

const CSS = `
.beeson-edit-top { display: flex; align-items: center; gap: 2px; height: ${TOOLBAR_H}px; padding: 0 10px; box-sizing: border-box; font: 11px/1.2 var(--ed-font); color: var(--ed-text); user-select: none; -webkit-user-select: none; }
.beeson-edit-top .group { display: flex; align-items: center; gap: 2px; }
.beeson-edit-top .group + .group::before { content: ''; align-self: center; width: 1px; height: 28px; margin: 0 4px; background: var(--ed-line); }
.beeson-edit-top .group.right { margin-left: auto; }
.beeson-edit-top .group.right ~ .group.right { margin-left: 0; }
.beeson-edit-top .group[hidden] { display: none; }
.beeson-edit-top .tb { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-width: 56px; height: 44px; padding: 3px 6px 2px; box-sizing: border-box; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-top .tb .beeson-icon { flex: none; }
.beeson-edit-top .tb .readout { display: flex; align-items: center; height: 20px; font: 500 12px/1 var(--ed-font); font-variant-numeric: tabular-nums; }
.beeson-edit-top .tb .readout::after { content: ''; width: 5px; height: 5px; margin: -3px 0 0 5px; border: solid currentColor; border-width: 0 1.25px 1.25px 0; transform: rotate(45deg); opacity: 0.7; }
.beeson-edit-top .tb:hover:not(:disabled) { background: var(--ed-hover); }
.beeson-edit-top .tb:active:not(:disabled), .beeson-edit-top .tb[aria-pressed="true"] { background: var(--ed-pressed); }
.beeson-edit-top .tb[aria-pressed="true"] .beeson-icon { color: var(--ed-text); }
.beeson-edit-top .tb.on .beeson-icon { color: var(--ed-text); }
.beeson-edit-top .tb:disabled { color: var(--ed-faint); }
.beeson-edit-top .tb:focus-visible, .beeson-edit-split .more:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-split { display: inline-flex; align-items: stretch; border-radius: 6px; }
.beeson-edit-split .tb { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.beeson-edit-split .more { width: 16px; height: 44px; padding: 0; border: 0; border-radius: 0 6px 6px 0; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-edit-split .more:hover, .beeson-edit-split .more[aria-expanded="true"] { background: var(--ed-hover); }
.beeson-edit-top.compact .tb .label { display: none; }
.beeson-edit-top.compact .tb { min-width: 36px; }
`;

type Item = { c: Command; variants: Command[] };
type Box = { group: string; items: Item[]; right: boolean };

const toolbarLabel = (app: App, c: Command): string => c.toolbar!.label ?? app.commands.label(c.id);

function rowOf(app: App): Box[] {
  const groups = app.commands.forToolbar();
  const present = groups.findIndex((g) => g.commands.some((c) => c.id === 'file.present'));
  return groups.map((g, i) => {
    const splitAs = (c: Command) => g.commands.filter((x) => x.toolbar!.split === c.toolbar!.split);
    const items = g.commands.filter((c) => !c.toolbar!.split || splitAs(c)[0] === c).map((c) => ({ c, variants: c.toolbar!.split ? splitAs(c) : [c] }));
    return { group: g.group, items, right: present >= 0 ? i === present + 1 : items.some(({ c }) => c.id === 'shell.format') };
  });
}

export function install(app: App): void {
  injectStyle('toolbar', CSS);
  const top = make('div', 'beeson-edit-top');
  top.setAttribute('role', 'toolbar');
  top.setAttribute('aria-label', 'Toolbar');
  let shown: (Item & { el: HTMLButtonElement })[] = [];
  let late: Box[] = [];
  const more = make('button', 'tb more-groups');
  more.type = 'button';
  more.setAttribute('aria-label', 'More');
  more.setAttribute('aria-haspopup', 'menu');
  more.title = 'More';
  more.append(icon('more'), make('span', 'label', 'More'));
  const fail = (e: unknown) => app.fail(e);

  const zoomText = () => percent(app.stage?.zoom ?? app.stage?.fitScale() ?? 1);
  const popupItems = (): MenuItem[] => {
    const zoom = app.stage.zoom;
    return [
      { label: 'Fit Slide', checked: zoom === null, run: () => app.stage.setZoom(null) },
      { command: 'zoom.actual' },
      { rule: true },
      ...ZOOMS.map((z): MenuItem => ({ label: percent(z), checked: zoom !== null && Math.abs(zoom - z) < 0.005, run: () => app.stage.setZoom(z) })),
    ];
  };
  const openPopup = (id: string, b: HTMLElement | null, keyboard: boolean) => {
    const owner = b ?? top.querySelector<HTMLElement>(`[data-command="${id}"]`);
    if (!owner?.getClientRects().length) return;
    openMenu(app, popupItems(), { anchor: owner.getBoundingClientRect(), placement: 'below', owner, keyboard, label: 'Zoom', className: 'select' });
  };
  app.commands.define({
    id: 'toolbar.view',
    label: 'View',
    toolbar: { group: 'view', order: 1, icon: 'navigator', split: 'View' },
    enabled: (a) => a.commands.enabled('view.navigator'),
    checked: (a) => a.commands.get('view.navigator')?.checked?.(a) === true,
    run: (a) => a.commands.run('view.navigator'),
  });
  app.commands.define({ id: 'toolbar.zoom', label: 'Zoom', toolbar: { group: 'view', order: 2, icon: 'fit' }, run: () => openPopup('toolbar.zoom', null, document.activeElement?.matches('[data-command="toolbar.zoom"]') ?? false) });

  const button = (c: Command): HTMLButtonElement => {
    const b = make('button', 'tb');
    b.type = 'button';
    b.dataset.command = c.id;
    const label = toolbarLabel(app, c);
    const face = c.id === 'toolbar.zoom' ? make('span', 'readout', zoomText()) : icon(c.toolbar!.icon);
    b.append(face, make('span', 'label', label));
    if (!POPUPS.has(c.id)) {
      const kept = (a: Element | null) => !!a && ((a as HTMLElement).isContentEditable || entering.has(a) || onSlides(app));
      if (c.toolbar?.group === 'history') b.addEventListener('mousedown', (ev) => void (kept(document.activeElement) && ev.preventDefault()));
      wire(b, () => app.commands.run(c.id), fail);
      return b;
    }
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      if (b.getAttribute('aria-expanded') === 'true') closeMenus();
      else openPopup(c.id, b, false);
    });
    b.addEventListener('click', (ev) => {
      if (ev.detail === 0) openPopup(c.id, b, true);
    });
    return b;
  };

  const splitItems = (first: Command, variants: Command[]): MenuItem[] => {
    const out: MenuItem[] = [];
    const subs = new Set<string>();
    let last: string | undefined;
    for (const v of variants.length > 1 ? variants : []) {
      const sub = v.menu?.submenu !== first.toolbar?.split ? v.menu?.submenu : undefined;
      if (sub && subs.has(sub)) continue;
      if (out.length && v.menu?.group !== last) out.push({ rule: true });
      last = v.menu?.group;
      if (sub) subs.add(sub);
      out.push(sub ? { label: sub, items: () => menuItems(app, v.menu!.bar, sub) } : { command: v.id, icon: itemIcon(v.id) });
    }
    let sub = first.menu && first.toolbar?.split ? menuItems(app, first.menu.bar, first.toolbar.split) : [];
    if (sub.every((i) => 'rule' in i || ('command' in i && variants.some((v) => v.id === i.command)))) sub = [];
    return out.length && sub.length ? [...out, { rule: true }, ...sub] : [...out, ...sub];
  };

  const row = rowOf(app);
  const fixed = (box: Box) => box.items.some(({ c }) => c.id === 'shell.format');
  const spaced = row.findIndex((box) => box.right);
  const before = spaced < 0 ? row : row.slice(0, spaced), after = spaced < 0 ? [] : row.slice(spaced);
  const foldable = [...after.filter((box) => !fixed(box)).reverse(), ...before.filter((box) => !fixed(box)).slice(1).reverse()];

  function draw(folded: Set<Box>): void {
    shown = [];
    late = [];
    const parts: HTMLElement[] = [];
    const kept: HTMLElement[] = [];
    let right = false;
    for (const box of row) {
      right ||= box.right;
      if (folded.has(box)) {
        late.push(box);
        continue;
      }
      const el = make('div', 'group');
      el.dataset.group = box.group;
      if (right) el.classList.add('right');
      right = false;
      for (const { c, variants } of box.items) {
        const b = button(c);
        shown.push({ c, el: b, variants });
        if (c.toolbar!.split) el.append(splitButton(app, b, () => (c.id === 'toolbar.view' ? [{ command: 'view.lightTable' }] : splitItems(c, variants)), `${toolbarLabel(app, c)} options`));
        else el.append(b);
      }
      (late.length && fixed(box) ? kept : parts).push(el);
    }
    if (late.length) {
      const box = make('div', 'group');
      if (!parts.some((p) => p.classList.contains('right'))) box.classList.add('right');
      kept.forEach((k) => k.classList.remove('right'));
      box.append(more);
      parts.push(box);
    }
    parts.push(...kept);
    top.replaceChildren(...parts);
  }

  function render(): void {
    const over = () => top.isConnected && top.scrollWidth > top.clientWidth + 0.5;
    const fold = () => {
      draw(new Set());
      const folded = new Set<Box>();
      for (const box of foldable) {
        if (!over()) return;
        folded.add(box);
        draw(folded);
      }
    };
    top.classList.remove('compact');
    fold();
    if (over()) {
      top.classList.add('compact');
      fold();
    }
    update();
  }

  const write = (el: Element | null, text: string) => {
    if (el && el.textContent !== text) el.textContent = text;
  };

  function update(): void {
    for (const { c, el, variants } of shown) {
      const s = app.commands.state(c.id);
      el.disabled = !s.enabled;
      const keys = commandKeys(c, app.platform);
      el.title = keys ? `${s.label} (${keys})` : s.label;
      const on = variants.map((v) => app.commands.state(v.id).checked);
      if (on.some((x) => x !== null)) el.setAttribute('aria-pressed', String(on.some((x) => x === true)));
      else el.removeAttribute('aria-pressed');
      if (c.id === 'file.save') el.classList.toggle('on', app.dirty);
      if (c.id === 'preview.slide') {
        const on = playing();
        const face = on ? 'pause' : c.toolbar!.icon;
        const svg = el.querySelector<SVGSVGElement>(':scope > svg');
        if (svg && svg.dataset.face !== face) {
          const g = icon(face);
          g.dataset.face = face;
          svg.replaceWith(g);
        }
        write(el.querySelector('.label'), on ? 'Stop' : toolbarLabel(app, c));
        if (on) el.title = 'Stop';
        if (on) el.setAttribute('aria-pressed', 'true');
      }
      if (c.id === 'toolbar.zoom') write(el.querySelector('.readout'), zoomText());
    }
    const stops = items();
    if (!stops.some((b) => b.tabIndex === 0)) stops.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
    else stops.forEach((b) => b.tabIndex === 0 || (b.tabIndex = -1));
  }

  const items = (): HTMLButtonElement[] => [...top.querySelectorAll('button')].filter((b) => !b.disabled && b.checkVisibility());

  top.addEventListener('keydown', (ev) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let to = -1;
    if (ev.key === 'ArrowRight') to = (at + 1) % list.length;
    else if (ev.key === 'ArrowLeft') to = (at - 1 + list.length) % list.length;
    else if (ev.key === 'Home') to = 0;
    else if (ev.key === 'End') to = list.length - 1;
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    list.forEach((b, i) => (b.tabIndex = i === to ? 0 : -1));
    list[to].focus();
  });
  top.addEventListener('focusin', (ev) => {
    if (!(ev.target instanceof HTMLButtonElement) || !items().includes(ev.target)) return;
    for (const b of items()) b.tabIndex = b === ev.target ? 0 : -1;
  });

  const folded = ({ c, variants }: Item): MenuItem => {
    const label = toolbarLabel(app, c);
    if (!c.toolbar!.split) return { command: c.id, label };
    const list = (): MenuItem[] => {
      const items = splitItems(c, variants).map((i) => ('command' in i && i.command === 'preview.slide' && playing() ? { ...i, label: 'Stop' } : i));
      return items.some((i) => 'command' in i && i.command === c.id) ? items : [{ command: c.id }, { rule: true }, ...items];
    };
    const items = list();
    if (!items.some((i) => !('rule' in i))) return { command: c.id, label };
    const can = (i: MenuItem) => ('command' in i ? app.commands.enabled(i.command) : ('run' in i || 'items' in i) && !i.disabled);
    return { label, items: list, disabled: !items.some(can) };
  };

  const openMore = (keyboard: boolean) => {
    const out: MenuItem[] = [];
    for (const box of late) {
      if (out.length) out.push({ rule: true });
      out.push(...box.items.map(folded));
    }
    openMenu(app, out, { anchor: more.getBoundingClientRect(), placement: 'below', owner: more, keyboard, label: 'More' });
  };
  more.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    if (more.getAttribute('aria-expanded') === 'true') closeMenus();
    else openMore(false);
  });
  more.addEventListener('click', (ev) => {
    if (ev.detail === 0) openMore(true);
  });

  app.listen('history', update);
  app.listen('report', update);
  app.onRefresh(['content', 'selection', 'slide', 'structure', 'layout'], update);
  let width = 0;
  new ResizeObserver(() => {
    if (top.clientWidth === width) return;
    width = top.clientWidth;
    render();
  }).observe(top);
  for (const type of ['keyup', 'pointerup']) window.addEventListener(type, () => requestAnimationFrame(update), true);
  render();
  document.body.append(top);
}
