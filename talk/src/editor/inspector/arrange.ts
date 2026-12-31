import type { App } from '../app.ts';
import { captionHeight, groupBoxOf, groupFrameOf, heightSet, positionOf, resizable, selectedTargets, sizeOf, sizedTarget, targetsOf } from '../commands/align.ts';
import { angleOf, attachedLines, groupAngle } from '../commands/order.ts';
import { imageOf, viewerOf } from '../commands/figure.ts';
import { turnable } from '../canvas/hit.ts';
import { button, checkbox, note, numberField, row, section, segmented, type Control, type Run } from './controls.ts';

const shared = (values: number[]): number | null => (values.length && values.every((v) => Math.round(v) === Math.round(values[0])) ? values[0] : null);

function flipRow(app: App, run: Run): Control {
  const r = row([
    button(app, run, { command: 'arrange.flipHorizontal', icon: 'flip-h', text: 'Flip Horizontal' }),
    button(app, run, { command: 'arrange.flipVertical', icon: 'flip-v', text: 'Flip Vertical' }),
  ]);
  const sync = () => {
    r.el.style.display = imageOf(app) ? '' : 'none';
    r.sync();
  };
  sync();
  return { el: r.el, sync };
}

export function arrangePane(app: App, run: Run): Control[] {
  const els = targetsOf(app);
  const turned = selectedTargets(app);
  const live = () => els.filter((el) => el.isConnected);
  const liveTurned = () => turned.filter((el) => el.isConnected);
  const group = () => groupBoxOf(app, live());
  const frame = () => groupFrameOf(app, live())?.box;
  const sized = () => !group() && resizable(live());
  const whole = (el: Element) => (turned.includes(el) ? el : sizedTarget(el));
  const field = (label: string, value: () => number | null, commit: (v: number) => unknown, enabled: () => boolean, min?: number) =>
    numberField(app, { label, value, commit, enabled, min });
  return [
    ...(viewerOf(app) ? [section('Playback', [checkbox(app, run, 'figure.startOnClick', 'Start on a click')])] : []),
    section('Align', [
      row([
        segmented(app, run, [
          { command: 'arrange.align.left', icon: 'align-left' },
          { command: 'arrange.align.center', icon: 'align-center' },
          { command: 'arrange.align.right', icon: 'align-right' },
        ], 'Align horizontally'),
        segmented(app, run, [
          { command: 'arrange.align.top', icon: 'align-top' },
          { command: 'arrange.align.middle', icon: 'align-middle' },
          { command: 'arrange.align.bottom', icon: 'align-bottom' },
        ], 'Align vertically'),
      ]),
      row([segmented(app, run, [
        { command: 'arrange.alignTo.slide', text: 'Slide' },
        { command: 'arrange.alignTo.selection', text: 'Selection' },
      ], 'Align to')], 'Align to'),
    ]),
    section('Distribute', [
      row([
        button(app, run, { command: 'arrange.distribute.horizontal', icon: 'distribute-h', text: 'Horizontally' }),
        button(app, run, { command: 'arrange.distribute.vertical', icon: 'distribute-v', text: 'Vertically' }),
      ]),
      row([button(app, run, { command: 'arrange.distribute.evenly', icon: 'distribute-e', text: 'Evenly' })]),
    ]),
    section('Size', [
      row([
        field('Width', () => frame()?.width ?? shared(live().map((el) => sizeOf(el).w)), (w) => run('arrange.setSize', { w, els: live() }), () => !!group() || sized(), 1),
        field('Height', () => frame()?.height ?? shared(live().map((el) => sizeOf(el).h + captionHeight(app, whole(el)))), (h) => run('arrange.setSize', { h, els: group() ? live() : live().map(whole) }), () => !!group() || heightSet(live()), 1),
      ]),
      note(() => (!els.length || sized() || group() ? '' : 'Set in the layout of the slide.')),
      row([checkbox(app, run, 'arrange.constrainProportions', 'Constrain Proportions')]),
      note(() => (sized() && !app.commands.applies('arrange.constrainProportions') ? 'Only the width is written, and the height follows the aspect or the layout.' : '')),
      row([button(app, run, { command: 'arrange.resetSize', icon: 'reset', text: 'Reset Size' })]),
    ]),
    section('Position', [
      row([
        field('X', () => (group() ? Math.round(frame()!.left) : shared(live().map((el) => positionOf(app, el).x))), (x) => run('arrange.setPosition', { x, els: live() }), () => live().length > 0),
        field('Y', () => (group() ? Math.round(frame()!.top) : shared(live().map((el) => positionOf(app, el).y))), (y) => run('arrange.setPosition', { y, els: live() }), () => live().length > 0),
      ]),
      note(() => (group() ? 'The upper left corner of the group on the slide.' : 'The upper left corner of the element on the slide.')),
      row([button(app, run, { command: 'arrange.resetPosition', icon: 'reset', text: 'Reset Position' })]),
    ]),
    section('Rotate', [
      row([
        numberField(app, {
          label: 'Angle',
          unit: '°',
          value: () => (group() ? groupAngle(app, live()) : shared(liveTurned().map(angleOf))),
          commit: (deg) => run('arrange.setRotation', { deg, els: group() ? live() : liveTurned() }),
          enabled: () => (group() ? live() : liveTurned()).some(turnable) && !attachedLines(liveTurned()),
          why: () => (attachedLines(liveTurned()) ? 'Detach the line to turn it' : ''),
        }),
      ]),
      row([button(app, run, { command: 'arrange.resetRotation', icon: 'reset', text: 'Reset Rotation' })]),
      flipRow(app, run),
    ]),
    section('Arrange', [
      row([segmented(app, run, [
        { command: 'arrange.order.back', icon: 'order-back' },
        { command: 'arrange.order.backward', icon: 'order-backward' },
        { command: 'arrange.order.forward', icon: 'order-forward' },
        { command: 'arrange.order.front', icon: 'order-front' },
      ], 'Order')], 'Order'),
      row([
        button(app, run, { command: 'arrange.group', icon: 'group', text: 'Group' }),
        button(app, run, { command: 'arrange.ungroup', icon: 'ungroup', text: 'Ungroup' }),
      ]),
      row([
        button(app, run, { command: 'arrange.lock', icon: 'lock', text: 'Lock' }),
        button(app, run, { command: 'arrange.unlock', icon: 'unlock', text: 'Unlock' }),
      ]),
      row([checkbox(app, run, 'arrange.faint', 'Faint')]),
    ]),
  ];
}
