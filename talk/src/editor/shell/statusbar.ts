import type { App } from '../app.ts';
import { button, injectStyle, make, wire } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { STATUS_H } from './places.ts';
import { isHidden, showPlaces } from '../navigator/navigator.ts';

const CSS = `
.beeson-edit-bottom { grid-area: status; position: relative; z-index: 60; display: flex; align-items: center; gap: 6px; height: ${STATUS_H}px; padding: 0 8px; box-sizing: border-box; background: var(--ed-bg); border-top: 1px solid var(--ed-line); color: var(--ed-muted); font: 12px/1 var(--ed-font); user-select: none; -webkit-user-select: none; }
.beeson-edit-bottom button { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 20px; padding: 0 7px; border: 0; border-radius: 4px; background: transparent; color: var(--ed-text); font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-bottom button:hover { background: var(--ed-hover); }
.beeson-edit-bottom button.on, .beeson-edit-bottom button[aria-pressed="true"] { background: var(--ed-pressed); }
.beeson-edit-bottom button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -1px; }
.beeson-edit-bottom .count { display: inline-grid; justify-items: center; white-space: nowrap; min-width: 9ch; color: var(--ed-text); font-variant-numeric: tabular-nums; }
.beeson-edit-bottom .count::before { content: attr(data-widest); height: 0; visibility: hidden; }
.beeson-edit-bottom .rule { width: 1px; height: 14px; background: var(--ed-line); flex: none; }
.beeson-edit-bottom .gap { flex: 1; }
`;

export function install(app: App): void {
  injectStyle('statusbar', CSS);
  const bottom = make('div', 'beeson-edit-bottom beeson-edit-region');
  const prevButton = button('‹', 'Previous slide', 'Previous slide');
  const countEl = make('span', 'count');
  const nextButton = button('›', 'Next slide', 'Next slide');

  const modeButton = button('', 'Flip the slide between dark and light mode, D', 'Flip the mode of the slide');
  modeButton.append(icon('contrast', 14));

  bottom.append(prevButton, countEl, nextButton, make('span', 'gap'), app.notes.button, make('span', 'rule'), modeButton);
  const fail = (e: unknown) => app.fail(e);
  wire(prevButton, () => app.commands.run('navigate.previous'), fail);
  wire(nextButton, () => app.commands.run('navigate.next'), fail);
  wire(app.notes.button, () => app.commands.run('view.notes'), fail);
  wire(modeButton, () => {
    const r = modeButton.getBoundingClientRect();
    document.querySelector('.theme-switch')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  }, fail);

  const show = (n: number, total: number) => {
    countEl.textContent = `Slide ${n} of ${total}`;
    countEl.dataset.widest = `Slide ${total} of ${total}`;
  };
  const count = () => {
    const d = app.deck();
    if (!d) return;
    const slides = [...app.slides().querySelectorAll(':scope > section')];
    const cur = app.current();
    const i = cur ? slides.indexOf(cur) : -1;
    if (i < 0) {
      const top = cur ? slides.findIndex((s) => s.contains(cur)) : -1;
      const before = slides.slice(0, Math.max(top, 0)).filter(isHidden).length;
      show(d.getSlidePastCount() + 1 - before, d.getTotalSlides() - slides.filter(isHidden).length);
      return;
    }
    const n = showPlaces(slides)[i];
    const total = slides.filter((s) => !isHidden(s)).length;
    if (!isHidden(slides[i])) show(n, total);
    else if (n > 1) countEl.textContent = `Hidden slide, after slide ${n - 1} of ${total}`;
    else countEl.textContent = total ? `Hidden slide, before slide 1 of ${total}` : 'Hidden slide, no slide in the show';
  };
  app.listen('slide', count);
  app.listen('history', count);
  app.listen('resize', () => app.stage.live || count());
  document.body.append(bottom);
}
