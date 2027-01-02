import type { App } from '../app.ts';
import { ALPHAS, BRANCHES, COLORMAPS, FAMILIES, FRAMES, LABELS, NAMES, PLANES, PLANE_NAMES, SYSTEMS, SYSTEM_NAMES, brouckePick, colormapName, dottedDrawing, drawnBy, entryName, isBroucke, labeledDrawing, library, liveOf, planePick, probeLibrary, selectedBackdrop, startStep, startSteps, systemPick, toriPick, WITH_THE_SLIDE, type Pick } from '../commands/backdrop.ts';
import type { MenuItem } from '../ui/menu.ts';
import { button, checkbox, dropdown, numberField, row, rows, shownWhen, type Control, type Run } from './controls.ts';

export function backdropPane(app: App, run: Run): Control[] {
  const el = selectedBackdrop(app);
  const live = () => liveOf(el);
  const view = () => live()?.view ?? null;
  const on = () => !!el?.isConnected && !!live() && !el.hasAttribute('data-locked');
  const file = () => !!el?.hasAttribute('data-trajectories');
  const field = (label: string, key: 'cx' | 'cy' | 'half', id: string) => numberField(app, {
    label, unit: '', step: 0.01, min: key === 'half' ? 0.01 : -100, max: 100,
    value: () => view()?.[key] ?? null,
    enabled: on,
    commit: (value) => run(`backdrop.${id}`, { value, el }),
  });
  const drawing = dropdown(app, {
    label: 'Backdrop',
    value: () => (el ? entryName(el) : ''),
    items: () => probeLibrary(app).catch(() => {}).then(() => library(app).map((e) => ({
      label: e.name,
      checked: !!el && drawnBy(e, el),
      disabled: !!e.missing,
      run: () => run('backdrop.builtIn', { value: e.key, el }),
    }))),
    enabled: on,
  });
  const popup = (label: string, value: () => string, items: () => MenuItem[], enabled = on) => dropdown(app, { label, value, items, enabled });
  const brouckePopup = (label: string, key: keyof Pick, values: string[]) => popup(label, () => brouckePick(el)?.[key] ?? NAMES.custom, () => values.map((v) => ({
    label: v,
    checked: brouckePick(el)?.[key] === v,
    run: () => run(`backdrop.${key}`, { value: v, el }),
  })), () => on() && (key === 'family' || !!brouckePick(el)));
  const choicePopup = (label: string, command: string, values: string[], names: Record<string, string>, now: () => string) => popup(label, () => names[now()], () => values.map((v) => ({
    label: names[v],
    checked: now() === v,
    run: () => run(command, { value: v, el }),
  })));
  const torusBox = (n: number) => checkbox(app, run, 'backdrop.torus', `α = ${ALPHAS[n]}`, () => toriPick(el)[n], { value: ALPHAS[n], el });
  const only = (shown: () => boolean, parts: Control[]) => parts.map((c) => shownWhen(c, shown));
  const broucke = () => file() && isBroucke(el);
  return [
    rows([drawing, row([button(app, run, { command: 'backdrop.choose', text: 'Replace Backdrop…' })])]),
    rows([
      row([field('Center X', 'cx', 'cx'), field('Center Y', 'cy', 'cy')]),
      field('Half Height', 'half', 'half'),
      row([button(app, run, { command: 'backdrop.zoomIn', arg: { el }, text: 'Zoom In' }), button(app, run, { command: 'backdrop.zoomOut', arg: { el }, text: 'Zoom Out' })]),
    ]),
    rows([
      checkbox(app, run, 'backdrop.live', 'Live'),
      numberField(app, {
        label: 'Duration', unit: 's', step: 1, min: 0, max: 600,
        value: () => (el?.hasAttribute('data-duration') ? Number(el.getAttribute('data-duration')) : null),
        enabled: on,
        commit: (value) => run('backdrop.duration', { value, el }),
      }),
      startRow(app, run, el, on),
    ]),
    rows([
      ...only(() => !dottedDrawing(el), [row([button(app, run, { command: 'backdrop.addLabel', arg: { el }, text: 'Add Label' })])]),
      ...only(() => labeledDrawing(el), [LABELS.slice(0, 2), LABELS.slice(2)].map((pair) => row(pair.map((l) => labelBox(app, run, el, l.at, l.name))))),
      ...only(() => dottedDrawing(el) === 'poincare', [choicePopup('System', 'backdrop.system', SYSTEMS, SYSTEM_NAMES, () => systemPick(el))]),
      ...only(() => dottedDrawing(el) === 'tori', [
        choicePopup('Plane', 'backdrop.plane', PLANES, PLANE_NAMES, () => planePick(el)),
        checkbox(app, run, 'backdrop.tori', 'All Tori', () => toriPick(el).every(Boolean), { el }),
        ...Array.from({ length: ALPHAS.length / 2 }, (_, i) => row([torusBox(2 * i), torusBox(2 * i + 1)])),
      ]),
      ...only(file, [popup('Colormap', () => colormapName(el?.getAttribute('data-trajectories-colormap') ?? null), () => [null, ...COLORMAPS].map((c) => ({
        label: colormapName(c),
        checked: (el?.getAttribute('data-trajectories-colormap') ?? null) === c,
        run: () => run('backdrop.colormap', { value: c, el }),
      })))]),
      ...only(broucke, [brouckePopup('Family', 'family', FAMILIES), brouckePopup('Frame', 'frame', FRAMES)]),
      ...only(() => broucke() && brouckePick(el)?.family === '7', [brouckePopup('Branch', 'branch', BRANCHES)]),
    ]),
  ];
}

function startRow(app: App, run: Run, el: HTMLElement | null, on: () => boolean): Control {
  return dropdown(app, {
    label: 'Start',
    value: () => startStep(app, el)?.label ?? WITH_THE_SLIDE,
    items: () => {
      const now = startStep(app, el)?.step ?? null;
      return [
        { label: WITH_THE_SLIDE, checked: now === null, run: () => run('backdrop.start', { value: null, el }) },
        { rule: true },
        ...startSteps(app, el).map((o) => ({ label: o.label, checked: o.step === now, run: () => run('backdrop.start', { value: o.step, el }) })),
      ];
    },
    enabled: () => on() && startSteps(app, el).length > 0,
  });
}

function labelBox(app: App, run: Run, el: HTMLElement | null, at: string, name: string): Control {
  return checkbox(app, run, 'backdrop.label', name, () => !!el && [...el.querySelectorAll(':scope > .label')].some((l) => l.getAttribute('data-at') === at), { at, el });
}
