import type { App } from '../app.ts';
import { captionHeight, heightSet, positionOf, resizable, selectedTargets, sizeOf, sizedTarget, targetsOf } from '../commands/align.ts';
import { lockedSelection } from '../commands/order.ts';
import { injectStyle, make } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { group, iconButton, icons, keepFocus, kept, numberField, row, type Control, type Run } from './controls.ts';

const CSS = `
.beeson-edit-inspector .ed-arrange { padding: 8px 16px 0; }
.beeson-edit-inspector [data-pane]:first-child > .ed-arrange { padding-top: 4px; }
.beeson-edit-inspector .ed-fold { display: flex; align-items: center; gap: 6px; height: 34px; margin: 0 -8px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ed-text); font: 600 13px/18px var(--ed-font); cursor: default; }
.beeson-edit-inspector .ed-fold:hover { background: var(--ed-hover); }
.beeson-edit-inspector .ed-fold .beeson-icon { color: var(--ed-faint); }
.beeson-edit-inspector .ed-fold[aria-expanded="true"] .beeson-icon { rotate: 90deg; }
.beeson-edit-inspector .ed-places { display: grid; grid-template-columns: 1fr 1fr; column-gap: 24px; margin-top: 4px; }
.beeson-edit-inspector .ed-places .ed-line { margin: 0 -4px; padding: 0 4px; }
@media (hover: none) { .beeson-edit-inspector .ed-fold { height: 44px; } }
`;

const shared = (values: number[]): number | null => (values.length && values.every((v) => Math.round(v) === Math.round(values[0])) ? values[0] : null);

function rows(app: App, run: Run): Control[] {
  const els = targetsOf(app);
  const selected = selectedTargets(app);
  const live = () => els.filter((el) => el.isConnected);
  const whole = (el: Element) => (selected.includes(el) ? el : sizedTarget(el));
  const place = (label: string, of: (el: Element) => number, commit: (v: number) => unknown, enabled: () => boolean, min?: number) => {
    const value = () => shared(live().map(of));
    return kept(numberField(app, { label, value, commit, enabled, min }), () => value() !== null);
  };
  const set = (label: string, of: string, names: string[], glyph = of) => icons(app, run, names.map((name) => ({ command: `arrange.${of}.${name}`, icon: `${glyph}-${name}` })), label);
  return [
    row([set('Align horizontally', 'align', ['left', 'center', 'right']), set('Align vertically', 'align', ['top', 'middle', 'bottom'])]),
    ...(app.selection.elements().length > 2
      ? [row([icons(app, run, [
          { command: 'arrange.distribute.horizontal', icon: 'distribute-h' },
          { command: 'arrange.distribute.vertical', icon: 'distribute-v' },
          { command: 'arrange.distribute.evenly', icon: 'distribute-e' },
        ], 'Distribute')])]
      : []),
    row([
      set('Order', 'order', ['back', 'backward', 'forward', 'front']),
      iconButton(app, run, { command: 'arrange.toggleLock', icon: 'lock', title: 'Lock', pressed: () => lockedSelection(app) }),
    ]),
    group(make('div', 'ed-places'), [
      place('Width', (el) => sizeOf(el).w, (w) => run('arrange.setSize', { w, els: live() }), () => resizable(live()), 1),
      place('X', (el) => positionOf(app, el).x, (x) => run('arrange.setPosition', { x, els: live() }), () => live().length > 0),
      place('Height', (el) => sizeOf(el).h + captionHeight(app, whole(el)), (h) => run('arrange.setSize', { h, els: live().map(whole) }), () => heightSet(live()), 1),
      place('Y', (el) => positionOf(app, el).y, (y) => run('arrange.setPosition', { y, els: live() }), () => live().length > 0),
    ]),
  ];
}

let opened = false;
export const openArrange = (): void => {
  opened = true;
};

export function arrangePane(app: App, run: Run, alone: boolean, after: () => void): Control[] {
  injectStyle('inspector-arrange', CSS);
  const el = make('div', 'ed-arrange');
  const head = make('button', 'ed-fold');
  const body = make('div');
  body.id = 'beeson-edit-rows-arrange';
  head.type = 'button';
  head.setAttribute('aria-controls', body.id);
  head.append(make('span', '', 'Arrange'), icon('chevron-right', 12));
  keepFocus(head);
  if (!alone) el.append(head);
  el.append(body);
  let parts: Control[] = [];
  const flush = () => parts.forEach((p) => p.flush?.());
  const sync = () => {
    const open = alone || opened;
    head.setAttribute('aria-expanded', String(open));
    if (open === !!parts.length) return parts.forEach((p) => p.sync());
    flush();
    parts = open ? rows(app, run) : [];
    body.replaceChildren(...parts.map((p) => p.el));
  };
  head.addEventListener('click', () => {
    opened = !opened;
    after();
    if (opened) body.scrollIntoView({ block: 'nearest' });
  });
  sync();
  return [{ el, sync, flush }];
}
